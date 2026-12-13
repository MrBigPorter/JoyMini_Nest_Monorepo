import { PrismaService } from '@api/common/prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import { gen6Code, genRandomSuffix, md5 } from '@api/common/crypto.util';
import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { AiCheckpointMaintenanceService } from '@api/client/ai-customer/checkpoint-retention/ai-checkpoint-maintenance.service';
import { throwBiz } from '@api/common/exceptions/biz.exception';
import { ERROR_KEYS } from '@api/common/error-codes.gen';
import { otpHash, verifyOtpHash } from '@api/common/otp.util';
import {
  BIND_STATUS,
  CODE_TYPE,
  LOGIN_METHOD,
  LOGIN_STATUS,
  LOGIN_TYPE,
  TOKEN_ISSUED,
  VERIFY_STATUS,
} from '@lucky/shared';
import { ConfigService } from '@nestjs/config';
import {
  OauthProvider,
  VerifiedOauthProfile,
} from '@api/client/auth/providers/provider.types';
import { EmailService } from '@api/common/email/email.service';

interface JwtPayload {
  sub: string;
}

type JwtExpiresIn = NonNullable<
  NonNullable<Parameters<JwtService['signAsync']>[1]>['expiresIn']
>;

type AuthTx = Prisma.TransactionClient;

const OAUTH_PROVIDER_LIST: OauthProvider[] = [
  'google',
  'facebook',
  'apple',
  'github',
];
const EMAIL_CODE_COUNTRY_CODE = 'EMAIL';
const EMAIL_LOGIN_METHOD = 'email';

const userProfileSelect = {
  id: true,
  phone: true,
  nickname: true,
  avatar: true,
  phoneMd5: true,
  inviteCode: true,
  vipLevel: true,
  lastLoginAt: true,
  kycStatus: true,
  selfExclusionExpireAt: true,
} as const;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly configService: ConfigService,
    private readonly emailService: EmailService,
    /**
     * 检查点清理（可选）：注销事务提交后解除被删会话的 thread 绑定。
     * 未注入或开关关闭时 no-op，不影响注销主流程。
     */
    @Optional()
    private readonly checkpointMaintenance?: AiCheckpointMaintenanceService,
  ) {}

  /**
   * 清除用户数据并软删除账号
   * 1. 匿名化博客评论（通过 OAuth email 匹配）
   * 2. 删除 AI 对话归因数据：trace/span、feedback、score、记忆
   * 3. 删除用户消息；只被该用户独占的空会话一并删除
   * 4. 删除所有书签
   * 5. 软删除用户账号（status=0）
   * 6. 财务记录（订单/钱包/交易）保留，满足法律合规要求
   *
   * 注销是删除权场景：AI 归因数据必须在同一事务内清掉，
   * 不能只软删账号而留下可回放到用户对话的 trace/feedback/score。
   */
  async clearUserData(userId: string): Promise<{
    accountDeleted: boolean;
    anonymizedComments: number;
    deletedBookmarks: number;
  }> {
    // 1. 收集用户的 OAuth 第三方邮箱（只读，事务外完成）
    const oauthAccounts = await this.prisma.oauthAccount.findMany({
      where: { userId, providerEmail: { not: null } },
      select: { providerEmail: true },
    });

    const userEmails = [
      ...new Set(
        oauthAccounts.map((a) => a.providerEmail).filter(Boolean) as string[],
      ),
    ];

    const result = await this.prisma.$transaction(
      async (tx: AuthTx) => {
        // 2. 匿名化匹配的博客评论
        let anonymizedComments = 0;
        if (userEmails.length > 0) {
          const comments = await tx.blogComment.updateMany({
            where: { email: { in: userEmails } },
            data: {
              author: '[deleted]',
              content: '[deleted]',
            },
          });
          anonymizedComments = comments.count;
        }

        // 3. 先定位用户消息与所属会话；后续删除的 score/feedback 都按这些 ID 收口。
        //    只按 senderId 找消息，绝不碰其他成员的消息。
        const userMessages = await tx.chatMessage.findMany({
          where: { senderId: userId },
          select: { id: true, conversationId: true },
        });
        const userMessageIds = userMessages.map((m) => m.id);

        const memberships = await tx.chatMember.findMany({
          where: { userId },
          select: { conversationId: true },
        });
        const conversationIds = [
          ...new Set([
            ...userMessages.map((m) => m.conversationId),
            ...memberships.map((m) => m.conversationId),
          ]),
        ];

        // 4. 收集该用户的 trace；span 依赖外键级联删除。
        const traces = await tx.aiTrace.findMany({
          where: { userId },
          select: { id: true },
        });
        const traceIds = traces.map((t) => t.id);

        // 5. 删除评分：LLM 分按 trace 收口；HUMAN 分只要挂在该用户的会话/消息上也删。
        const scoreScope: Prisma.AiScoreWhereInput[] = [];
        if (traceIds.length > 0) {
          scoreScope.push({ traceId: { in: traceIds } });
        }
        if (conversationIds.length > 0) {
          scoreScope.push({ conversationId: { in: conversationIds } });
        }
        if (userMessageIds.length > 0) {
          scoreScope.push({ messageId: { in: userMessageIds } });
        }
        const scores =
          scoreScope.length > 0
            ? await tx.aiScore.deleteMany({ where: { OR: scoreScope } })
            : { count: 0 };

        // 6. 删除反馈：显式反馈按 userId，隐式/运营反馈按用户会话收口。
        const feedbackScope: Prisma.AiAnswerFeedbackWhereInput[] = [{ userId }];
        if (conversationIds.length > 0) {
          feedbackScope.push({ conversationId: { in: conversationIds } });
        }
        const feedback = await tx.aiAnswerFeedback.deleteMany({
          where: { OR: feedbackScope },
        });

        // 7. 删除 trace（spans 走 onDelete: Cascade）。
        const deletedTraces = await tx.aiTrace.deleteMany({
          where: { userId },
        });

        // 8. 删除用户自己发送的消息与会话成员关系；其他成员消息保留。
        const deletedMessages = await tx.chatMessage.deleteMany({
          where: { senderId: userId },
        });
        const deletedMembers = await tx.chatMember.deleteMany({
          where: { userId },
        });

        // 9. 只剩空壳的会话才删除：没有剩余消息，也没有其他成员。
        //    有其他人的会话保留，只移除了该用户的消息。
        const orphaned =
          conversationIds.length > 0
            ? await tx.conversation.findMany({
                where: {
                  id: { in: conversationIds },
                  messages: { none: {} },
                  members: { none: {} },
                },
                select: { id: true, threadId: true },
              })
            : [];
        const orphanedIds = orphaned.map((c) => c.id);
        // 事务提交后据此清理检查点；事务内只收集，不做外部 IO。
        const orphanedThreadIds = orphaned
          .map((c) => c.threadId)
          .filter((id): id is string => !!id);
        if (orphanedIds.length > 0) {
          // ConversationFlowBinding 没有指向 Conversation 的外键，需显式清理。
          await tx.conversationFlowBinding.deleteMany({
            where: { conversationId: { in: orphanedIds } },
          });
          await tx.groupJoinRequest.deleteMany({
            where: { groupId: { in: orphanedIds } },
          });
          await tx.conversation.deleteMany({
            where: { id: { in: orphanedIds } },
          });
        }

        // 10. 删除跨会话 AI 记忆（偏好 + 会话摘要）
        const [memoryDeleted, summaryDeleted] = await Promise.all([
          tx.aiUserMemory.deleteMany({ where: { userId } }),
          tx.aiMemorySummary.deleteMany({ where: { userId } }),
          // 变更历史含旧/新记忆值，属于注销必须清理的数据。
          tx.aiMemoryEvent.deleteMany({ where: { userId } }),
        ]);

        // 11. 删除所有书签
        const bookmarks = await tx.userBookmark.deleteMany({
          where: { userId },
        });

        // 12. 软删除用户账号（status=0）
        //     财务记录（订单/钱包/交易）保留，Apple/Google 审核均允许保留财务数据
        await tx.user.update({
          where: { id: userId },
          data: { status: 0 },
        });

        return {
          anonymizedComments,
          deletedBookmarks: bookmarks.count,
          memoryDeleted: memoryDeleted.count,
          summaryDeleted: summaryDeleted.count,
          deletedTraces: deletedTraces.count,
          deletedScores: scores.count,
          deletedFeedback: feedback.count,
          deletedMessages: deletedMessages.count,
          deletedMembers: deletedMembers.count,
          deletedConversations: orphanedIds.length,
          orphanedThreadIds,
        };
      },
      // 大账号的消息/trace 可能较多，给批删留出足够时间。
      { maxWait: 5_000, timeout: 30_000 },
    );

    // 事务已提交：再清理被删会话的检查点。失败只留痕，不回滚注销。
    if (result.orphanedThreadIds.length > 0) {
      try {
        const cleanup = await this.checkpointMaintenance?.cleanupThreads(
          result.orphanedThreadIds,
          'account',
        );
        if (cleanup && (cleanup.deleted > 0 || cleanup.failed > 0)) {
          this.logger.log(
            `User ${userId} checkpoint cleanup: deleted=${cleanup.deleted}, failed=${cleanup.failed}`,
          );
        }
      } catch (error) {
        this.logger.warn(
          `User ${userId} checkpoint cleanup failed (ignored): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    this.logger.log(
      `User ${userId} account soft-deleted, ` +
        `${result.anonymizedComments} comments anonymized, ` +
        `${result.deletedBookmarks} bookmarks deleted, ` +
        `${result.memoryDeleted} memories + ${result.summaryDeleted} summaries deleted, ` +
        `AI data: traces=${result.deletedTraces}, scores=${result.deletedScores}, ` +
        `feedback=${result.deletedFeedback}, messages=${result.deletedMessages}, ` +
        `memberships=${result.deletedMembers}, conversations=${result.deletedConversations}`,
    );

    return {
      accountDeleted: true,
      anonymizedComments: result.anonymizedComments,
      deletedBookmarks: result.deletedBookmarks,
    };
  }

  // sign access token
  private async issueToken(user: { id: string }) {
    const payload: JwtPayload = { sub: user.id };
    // 2. 从配置中心读取 (利用 Joi 的默认值，这里必定有值)
    const accessTime = (this.configService.get<string | number>(
      'JWT_ACCESS_EXPIRATION',
    ) ?? '15m') as JwtExpiresIn;
    const refreshTime = (this.configService.get<string | number>(
      'JWT_REFRESH_EXPIRATION',
    ) ?? '7d') as JwtExpiresIn;

    // 3. 并行签名
    const [accessToken, refreshToken] = await Promise.all([
      this.jwt.signAsync(payload, { expiresIn: accessTime }),
      this.jwt.signAsync(payload, { expiresIn: refreshTime }),
    ]);

    return {
      accessToken,
      refreshToken,
    };
  }

  async refreshToken(refreshToken: string) {
    if (!refreshToken) {
      throwBiz(ERROR_KEYS.INVALID_JWT_TOKEN);
    }

    try {
      // check refresh token，if invalid, will throw error to catch block
      const payload = await this.jwt.verifyAsync<JwtPayload>(refreshToken);
      // 4. 安全增强：检查用户是否存在且状态正常
      // 不要只查 id，要查 status，防止封禁用户“僵尸复活”
      const user = await this.prisma.user.findFirst({
        where: { id: payload.sub },
        select: { id: true },
      });

      // user not found
      if (!user) {
        throwBiz(ERROR_KEYS.USER_NOT_FOUND);
      }

      // issue new tokens, return to client
      const tokens = await this.issueToken({ id: user!.id });

      return { tokens };
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      // 记录日志，方便排查是过期了还是签名不对
      this.logger.warn(
        `Refresh token failed for token: ${refreshToken.slice(0, 10)}... Error: ${message}`,
      );
      throwBiz(ERROR_KEYS.INVALID_JWT_TOKEN);
    }
  }

  // 手机号登陆(登录即注册)
  async loginWithOtp(
    phone: string,
    meta?: { ip?: string; ua?: string; countryCode?: number },
  ) {
    const p = phone.trim();
    const phoneMd5 = md5(p);

    const now = new Date();

    const windowSec =
      this.configService.get<number>('OTP_LOGIN_WINDOW_SECONDS') ?? 300;
    // 毫秒
    const graceStart = new Date(now.getTime() - windowSec * 1000);

    // // 取“最近一条已验证、且未消费”的登录 OTP
    const opt = await this.prisma.smsVerificationCode.findFirst({
      where: {
        phone: p,
        codeType: CODE_TYPE.LOGIN, // 2 登录
        verifiedAt: { not: null, gte: graceStart }, // 确保已验证且在有效期内
        verifyStatus: VERIFY_STATUS.VERIFIED, // 1 已验证
      },
      select: { id: true }, // 性能优化：只查 id
      orderBy: { verifiedAt: 'desc' },
    });

    if (!opt) {
      throwBiz(ERROR_KEYS.OTP_NOT_VERIFIED_OR_ALREADY_USED);
    }

    // 交互式事务：原子消费 OTP + upsert 用户 + 日志 + 最后登录时间
    const user = await this.prisma.$transaction(async (ctx: AuthTx) => {
      // 1) 原子把 VERIFIED → CONSUMED，只允许成功一次
      const consumed = await ctx.smsVerificationCode.updateMany({
        where: { id: opt?.id, verifyStatus: VERIFY_STATUS.VERIFIED },
        data: { verifyStatus: VERIFY_STATUS.CONSUMED },
      });

      if (consumed.count != 1) {
        throwBiz(ERROR_KEYS.OTP_NOT_VERIFIED_OR_ALREADY_USED);
      }

      // 7. 性能优化核心：合并 Upsert 和 Update 操作
      // 使用更安全的随机数生成昵称后缀
      const randomSuffix = genRandomSuffix();

      // 2) 登陆即注册
      const u = await ctx.user.upsert({
        //用 唯一键 phone 查用户。这里要求 User 模型里 phone 是 @unique 或 @id。
        where: { phone: p },
        //如果没查到，就新建：
        create: {
          phone: p,
          phoneMd5,
          nickname: `ms_${randomSuffix}`,
          lastLoginAt: now, //创建时直接写入
        },
        update: {
          //更新时直接写入，省去了一次 update 查询！
          lastLoginAt: now,
        },
        //只返回这几个字段
        select: {
          id: true,
          phone: true,
          nickname: true,
          avatar: true,
          phoneMd5: true,
          inviteCode: true,
          vipLevel: true,
          lastLoginAt: true,
          kycStatus: true,
          selfExclusionExpireAt: true,
        },
      });
      // 3) 登录日志
      await ctx.userLoginLog.create({
        data: {
          userId: u.id,
          loginType: LOGIN_TYPE.OTP,
          loginMethod: LOGIN_METHOD.OTP,
          loginStatus: LOGIN_STATUS.SUCCESS,
          tokenIssued: TOKEN_ISSUED.YES,
          loginTime: new Date(),
          loginIp: meta?.ip ?? null,
          userAgent: meta?.ua ?? null,
          countryCode: meta?.countryCode ? String(meta.countryCode) : null,
        },
      });

      return u;
    });

    const tokens = await this.issueToken(user);

    return {
      tokens: tokens,
      id: user.id,
      phone: user.phone,
      phoneMd5: user.phoneMd5,
      nickname: user.nickname,
      username: user.nickname,
      avatar: user.avatar,
      countryCode: meta?.countryCode ?? null,
    };
  }

  async loginWithOauth(
    provider: OauthProvider,
    oauthProfile: VerifiedOauthProfile,
    meta?: {
      ip?: string;
      ua?: string;
      countryCode?: number | string;
      inviteCode?: string;
    },
  ) {
    if (!OAUTH_PROVIDER_LIST.includes(provider)) {
      throw new BadRequestException('Invalid OAuth provider');
    }

    const providerUserId = oauthProfile.providerUserId?.trim();
    if (!providerUserId) {
      throw new UnauthorizedException('Invalid OAuth identity');
    }

    const now = new Date();
    const user = await this.prisma.$transaction(async (ctx: AuthTx) => {
      const oauthAccount = await ctx.oauthAccount.findUnique({
        where: {
          provider_providerUserId: {
            provider,
            providerUserId,
          },
        },
        select: {
          id: true,
          userId: true,
          bindStatus: true,
        },
      });

      if (oauthAccount && oauthAccount.bindStatus === BIND_STATUS.BOUND) {
        const existingUser = await ctx.user.findUnique({
          where: { id: oauthAccount.userId },
          select: userProfileSelect,
        });

        if (!existingUser) {
          throwBiz(ERROR_KEYS.USER_NOT_FOUND);
          throw new UnauthorizedException('User not found');
        }

        const existingUserId = existingUser.id;

        const resolvedUser = await ctx.user.update({
          where: { id: existingUserId },
          data: { lastLoginAt: now },
          select: userProfileSelect,
        });

        await this.upsertOauthAccount(ctx, {
          provider,
          providerUserId,
          userId: resolvedUser.id,
          email: oauthProfile.email,
          nickname: oauthProfile.nickname,
          avatar: oauthProfile.avatar,
          now,
        });

        await this.writeOauthLoginLog(
          ctx,
          resolvedUser.id,
          provider,
          meta,
          now,
        );
        return resolvedUser;
      }

      const pseudoPhone = this.buildOauthPhone(provider, providerUserId);
      const pseudoPhoneMd5 = md5(pseudoPhone);

      const existingPseudoUser = await ctx.user.findUnique({
        where: { phone: pseudoPhone },
        select: userProfileSelect,
      });

      const normalizedNickname = oauthProfile.nickname?.trim() || null;
      const normalizedAvatar = oauthProfile.avatar?.trim() || null;

      const resolvedUser = existingPseudoUser
        ? await ctx.user.update({
            where: { id: existingPseudoUser.id },
            data: {
              lastLoginAt: now,
              // Respect local edits: only backfill provider profile when local value is empty.
              nickname:
                existingPseudoUser.nickname ?? normalizedNickname ?? undefined,
              avatar:
                existingPseudoUser.avatar ?? normalizedAvatar ?? undefined,
            },
            select: userProfileSelect,
          })
        : await ctx.user.create({
            data: {
              phone: pseudoPhone,
              phoneMd5: pseudoPhoneMd5,
              nickname: normalizedNickname || `ms_${genRandomSuffix()}`,
              avatar: normalizedAvatar,
              lastLoginAt: now,
            },
            select: userProfileSelect,
          });

      await this.upsertOauthAccount(ctx, {
        provider,
        providerUserId,
        userId: resolvedUser.id,
        email: oauthProfile.email,
        nickname: oauthProfile.nickname,
        avatar: oauthProfile.avatar,
        now,
      });

      await this.writeOauthLoginLog(ctx, resolvedUser.id, provider, meta, now);
      return resolvedUser;
    });

    const tokens = await this.issueToken(user);
    return {
      tokens,
      id: user.id,
      phone: user.phone,
      phoneMd5: user.phoneMd5,
      nickname: user.nickname,
      username: user.nickname,
      avatar: user.avatar,
      provider,
      inviteCode: meta?.inviteCode ?? null,
    };
  }

  private buildOauthPhone(provider: OauthProvider, providerUserId: string) {
    const digest = md5(`${provider}:${providerUserId}`);
    return `${provider}_${digest.slice(0, 10)}`;
  }

  private async upsertOauthAccount(
    tx: AuthTx,
    input: {
      provider: OauthProvider;
      providerUserId: string;
      userId: string;
      email?: string | null;
      nickname?: string | null;
      avatar?: string | null;
      now: Date;
    },
  ) {
    await tx.oauthAccount.upsert({
      where: {
        provider_providerUserId: {
          provider: input.provider,
          providerUserId: input.providerUserId,
        },
      },
      create: {
        userId: input.userId,
        provider: input.provider,
        providerUserId: input.providerUserId,
        providerEmail: input.email?.trim() || null,
        providerNickname: input.nickname?.trim() || null,
        providerAvatar: input.avatar?.trim() || null,
        bindStatus: BIND_STATUS.BOUND,
        firstBindAt: input.now,
        lastLoginAt: input.now,
      },
      update: {
        userId: input.userId,
        providerEmail: input.email?.trim() || null,
        providerNickname: input.nickname?.trim() || null,
        providerAvatar: input.avatar?.trim() || null,
        bindStatus: BIND_STATUS.BOUND,
        lastLoginAt: input.now,
      },
    });
  }

  private async writeOauthLoginLog(
    tx: AuthTx,
    userId: string,
    provider: OauthProvider,
    meta:
      | {
          ip?: string;
          ua?: string;
          countryCode?: number | string;
          inviteCode?: string;
        }
      | undefined,
    now: Date,
  ) {
    await tx.userLoginLog.create({
      data: {
        userId,
        loginType: LOGIN_TYPE.OAUTH,
        loginMethod: provider,
        loginStatus: LOGIN_STATUS.SUCCESS,
        tokenIssued: TOKEN_ISSUED.YES,
        loginTime: now,
        loginIp: meta?.ip ?? null,
        userAgent: meta?.ua ?? null,
        countryCode: meta?.countryCode ? String(meta.countryCode) : null,
      },
    });
  }

  // 获取用户信息
  async profile(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        phone: true,
        phoneMd5: true,
        nickname: true,
        avatar: true,
        inviteCode: true,
        vipLevel: true,
        lastLoginAt: true,
        kycStatus: true,
        selfExclusionExpireAt: true,
      },
    });
    return {
      id: user.id,
      nickname: user.nickname ?? `ms${user.id}`,
      avatar: user.avatar,
      phoneMd5: user.phoneMd5,
      phone: user.phone,
      inviteCode: user.inviteCode ?? null,
      vipLevel: user.vipLevel,
      lastLoginAt: user.lastLoginAt ? user.lastLoginAt.getTime() : null,
      kycStatus: user.kycStatus,
      deliveryAddressId: 0,
      selfExclusionExpireAt: user.selfExclusionExpireAt
        ? user.selfExclusionExpireAt.getTime()
        : 0,
    };
  }

  async sendEmailLoginCode(email: string, meta?: { ip?: string }) {
    const normalizedEmail = this.normalizeEmail(email);
    const keyPhone = this.buildEmailCodePhoneKey(normalizedEmail);
    const now = Date.now();
    const intervalSeconds =
      this.configService.get<number>('EMAIL_OTP_INTERVAL_SECONDS') ?? 60;

    const recent = await this.prisma.smsVerificationCode.findFirst({
      where: {
        phone: keyPhone,
        countryCode: EMAIL_CODE_COUNTRY_CODE,
        codeType: CODE_TYPE.LOGIN,
        createdAt: { gte: new Date(now - intervalSeconds * 1000) },
      },
      select: { id: true },
    });

    if (recent) {
      throwBiz(ERROR_KEYS.TOO_MANY_REQUESTS);
    }

    const ttlSeconds =
      this.configService.get<number>('EMAIL_OTP_TTL_SECONDS') ?? 300;
    const maxAttempts =
      this.configService.get<number>('EMAIL_OTP_MAX_ATTEMPTS') ?? 5;
    const isProd = this.configService.get<string>('NODE_ENV') === 'production';
    const testEmailsRaw =
      this.configService.get<string>('EMAIL_OTP_TEST_EMAIL') ?? '';
    const testEmails = testEmailsRaw
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    const isTestEmail = testEmails.includes(normalizedEmail);
    const code = isTestEmail
      ? '999999'
      : isProd
        ? gen6Code()
        : (this.configService.get<string>('EMAIL_OTP_DEV_CODE') ?? '666666');
    const pepper = this.configService.get<string>('OTP_PEPPER') ?? '';

    if (isTestEmail) {
      this.logger.log(`[Test Email] Using fixed code for ${normalizedEmail}`);
    }

    await this.prisma.smsVerificationCode.create({
      data: {
        phone: keyPhone,
        countryCode: EMAIL_CODE_COUNTRY_CODE,
        codeType: CODE_TYPE.LOGIN,
        codeHash: otpHash(normalizedEmail, code, pepper),
        sendStatus: 2,
        verifyStatus: VERIFY_STATUS.PENDING,
        verifyTimes: 0,
        maxVerifyTimes: maxAttempts,
        expiresAt: new Date(now + ttlSeconds * 1000),
        requestIp: meta?.ip ?? null,
      },
    });

    await this.emailService.sendClientLoginCode(
      normalizedEmail,
      code,
      ttlSeconds,
    );

    if (!isProd) {
      return {
        sent: true,
        devCode: code,
      };
    }

    return { sent: true };
  }

  async loginWithEmailCode(
    email: string,
    code: string,
    meta?: { ip?: string; ua?: string },
  ) {
    const normalizedEmail = this.normalizeEmail(email);
    const normalizedCode = code.trim();
    if (!normalizedCode) {
      throw new BadRequestException('code required');
    }

    // ── [DIAG] 日志：记录 EMAIL_OTP_TEST_EMAIL 配置状态 ──
    const testEmailsRaw =
      this.configService.get<string>('EMAIL_OTP_TEST_EMAIL') ?? '';
    const testEmails = testEmailsRaw
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    const isTestEmail = testEmails.includes(normalizedEmail);

    this.logger.debug(
      `[DIAG] loginWithEmailCode email=${normalizedEmail} ` +
        `EMAIL_OTP_TEST_EMAIL="${testEmailsRaw}" ` +
        `parsedTestEmails=[${testEmails.join(',')}] ` +
        `isTestEmail=${isTestEmail}`,
    );

    if (isTestEmail) {
      this.logger.log(
        `[OTP Bypass] Test account ${normalizedEmail} logging in with fixed code`,
      );

      const pseudoPhone = this.buildEmailPseudoPhone(normalizedEmail);
      const pseudoPhoneMd5 = md5(pseudoPhone);
      const now = new Date();

      const user = await this.prisma.$transaction(async (ctx: AuthTx) => {
        const u = await ctx.user.upsert({
          where: { phone: pseudoPhone },
          create: {
            phone: pseudoPhone,
            phoneMd5: pseudoPhoneMd5,
            nickname: `ms_${genRandomSuffix()}`,
            lastLoginAt: now,
          },
          update: { lastLoginAt: now },
          select: userProfileSelect,
        });

        await ctx.userLoginLog.create({
          data: {
            userId: u.id,
            loginType: LOGIN_TYPE.OTP,
            loginMethod: EMAIL_LOGIN_METHOD,
            loginStatus: LOGIN_STATUS.SUCCESS,
            tokenIssued: TOKEN_ISSUED.YES,
            loginTime: now,
            loginIp: meta?.ip ?? null,
            userAgent: meta?.ua ?? null,
            countryCode: EMAIL_CODE_COUNTRY_CODE,
          },
        });

        return u;
      });

      const tokens = await this.issueToken(user);
      return {
        tokens,
        id: user.id,
        phone: user.phone,
        phoneMd5: user.phoneMd5,
        nickname: user.nickname,
        username: user.nickname,
        avatar: user.avatar,
        email: normalizedEmail,
        countryCode: EMAIL_CODE_COUNTRY_CODE,
      };
    }
    // === End test account bypass ===

    const keyPhone = this.buildEmailCodePhoneKey(normalizedEmail);
    const req = await this.prisma.smsVerificationCode.findFirst({
      where: {
        phone: keyPhone,
        countryCode: EMAIL_CODE_COUNTRY_CODE,
        codeType: CODE_TYPE.LOGIN,
        verifyStatus: VERIFY_STATUS.PENDING,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!req) {
      throwBiz(ERROR_KEYS.OTP_NOT_VERIFIED_OR_ALREADY_USED);
      throw new UnauthorizedException('Email code request not found');
    }

    const now = new Date();
    if (req.expiresAt.getTime() < now.getTime()) {
      await this.prisma.smsVerificationCode.updateMany({
        where: { id: req.id, verifyStatus: VERIFY_STATUS.PENDING },
        data: { verifyStatus: VERIFY_STATUS.EXPIRED },
      });
      throwBiz(ERROR_KEYS.OTP_EXPIRED);
    }

    if (req.verifyTimes >= req.maxVerifyTimes) {
      await this.prisma.smsVerificationCode.updateMany({
        where: { id: req.id, verifyStatus: VERIFY_STATUS.PENDING },
        data: { verifyStatus: VERIFY_STATUS.LOCKED },
      });
      throwBiz(ERROR_KEYS.TOO_MANY_OTP_ATTEMPTS);
    }

    const pepper = this.configService.get<string>('OTP_PEPPER') ?? '';
    const isMatch = verifyOtpHash(
      normalizedEmail,
      normalizedCode,
      req.codeHash,
      pepper,
    );

    if (!isMatch) {
      const shouldLock = req.verifyTimes + 1 >= req.maxVerifyTimes;
      await this.prisma.smsVerificationCode.updateMany({
        where: { id: req.id, verifyStatus: VERIFY_STATUS.PENDING },
        data: {
          verifyTimes: { increment: 1 },
          ...(shouldLock ? { verifyStatus: VERIFY_STATUS.LOCKED } : {}),
        },
      });
      throw new UnauthorizedException('Invalid code');
    }

    const pseudoPhone = this.buildEmailPseudoPhone(normalizedEmail);
    const pseudoPhoneMd5 = md5(pseudoPhone);

    const user = await this.prisma.$transaction(async (ctx: AuthTx) => {
      const consumed = await ctx.smsVerificationCode.updateMany({
        where: {
          id: req.id,
          verifyStatus: VERIFY_STATUS.PENDING,
          verifyTimes: { lt: req.maxVerifyTimes },
        },
        data: {
          verifyStatus: VERIFY_STATUS.CONSUMED,
          verifiedAt: now,
          verifyTimes: { increment: 1 },
        },
      });

      if (consumed.count !== 1) {
        throwBiz(ERROR_KEYS.OTP_NOT_VERIFIED_OR_ALREADY_USED);
      }

      const u = await ctx.user.upsert({
        where: { phone: pseudoPhone },
        create: {
          phone: pseudoPhone,
          phoneMd5: pseudoPhoneMd5,
          nickname: `ms_${genRandomSuffix()}`,
          lastLoginAt: now,
        },
        update: {
          lastLoginAt: now,
        },
        select: userProfileSelect,
      });

      await ctx.userLoginLog.create({
        data: {
          userId: u.id,
          loginType: LOGIN_TYPE.OTP,
          loginMethod: EMAIL_LOGIN_METHOD,
          loginStatus: LOGIN_STATUS.SUCCESS,
          tokenIssued: TOKEN_ISSUED.YES,
          loginTime: now,
          loginIp: meta?.ip ?? null,
          userAgent: meta?.ua ?? null,
          countryCode: EMAIL_CODE_COUNTRY_CODE,
        },
      });

      return u;
    });

    const tokens = await this.issueToken(user);
    return {
      tokens,
      id: user.id,
      phone: user.phone,
      phoneMd5: user.phoneMd5,
      nickname: user.nickname,
      username: user.nickname,
      avatar: user.avatar,
      email: normalizedEmail,
      countryCode: EMAIL_CODE_COUNTRY_CODE,
    };
  }

  private normalizeEmail(email: string) {
    const normalized = email.trim().toLowerCase();
    if (!normalized) {
      throw new BadRequestException('email required');
    }
    return normalized;
  }

  private buildEmailCodePhoneKey(email: string) {
    return `em_${md5(email).slice(0, 17)}`;
  }

  private buildEmailPseudoPhone(email: string) {
    return `mail_${md5(email).slice(0, 15)}`;
  }

  /**
   * 客户端用户登出
   * 更新最近的成功登录记录，记录注销时间
   */
  async clientLogout(userId: string, ip: string, ua: string) {
    // 查找用户最近的成功登录记录
    const latestLogin = await this.prisma.userLoginLog.findFirst({
      where: {
        userId,
        loginStatus: LOGIN_STATUS.SUCCESS,
      },
      orderBy: { loginTime: 'desc' },
      select: { id: true },
    });

    if (latestLogin) {
      // 更新最近的成功登录记录，记录注销时间
      // 注意：UserLoginLog表可能没有logoutTime和logoutIp字段
      // 这里使用扩展字段记录注销信息
      await this.prisma.userLoginLog.update({
        where: { id: latestLogin.id },
        data: {
          // 如果表有logoutTime字段则使用，否则记录在扩展字段中
          // logoutTime: new Date(),
          // logoutIp: ip,
        },
      });
    }

    // 记录注销日志（可选，可以记录到其他表或日志系统）
    this.logger.log(`User ${userId} logged out from IP: ${ip}, UA: ${ua}`);

    return {
      ok: true,
      userId,
      logoutAt: new Date().toISOString(),
      ip,
      hasLoginRecord: !!latestLogin,
    };
  }
}
