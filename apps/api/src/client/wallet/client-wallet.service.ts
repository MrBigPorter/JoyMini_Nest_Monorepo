import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { WalletService } from '@api/client/wallet/wallet.service';
import { ApplyWithdrawDto } from '@api/client/wallet/dto/apply-withdraw.dto';
import { Prisma } from '@prisma/client';
import {
  BizPrefix,
  CODE_TYPE,
  KYC_STATUS,
  OrderNoHelper,
  RECHARGE_STATUS,
  RelatedType,
  WITHDRAW_STATUS,
} from '@lucky/shared';
import { OtpService } from '@api/client/otp/otp.service';
import { incCounter } from '@api/common/metrics/metrics';
import { CreateRechargeDto } from '@api/client/wallet/dto/create-recharge.dto';
import { WithdrawalHistoryQueryDto } from '@api/client/wallet/dto/withdrawal-history-query.dto';
import { PaymentService } from '@api/common/payment/payment.service';
import { GetRechargeHistoryDto } from '@api/client/wallet/dto/recharge.dto';
import {
  WithdrawOutcome,
  WithdrawSettlementService,
} from '@api/client/wallet/withdraw-settlement.service';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** 在途提现状态：同一用户同一时间只允许存在一笔。 */
const ACTIVE_WITHDRAW_STATUSES = [
  WITHDRAW_STATUS.PENDING_AUDIT,
  WITHDRAW_STATUS.APPROVED,
  WITHDRAW_STATUS.PROCESSING,
] as const;

const ACTIVE_WITHDRAW_CONFLICT_MESSAGE =
  'Active withdrawal request already exists';

const ACTIVE_WITHDRAW_UNIQUE_INDEX = 'withdraw_orders_one_active_per_user_idx';

/**
 * 判断 Prisma 唯一约束冲突是否来自「同一用户一笔在途提现」部分唯一索引。
 * 其他唯一冲突（如 withdraw_no 碰撞）必须原样抛出，不能被误翻译为在途冲突。
 */
function isActiveWithdrawUniqueConflict(error: unknown): boolean {
  if (!isRecord(error) || error.code !== 'P2002') return false;
  const meta = isRecord(error.meta) ? error.meta : undefined;
  const target = meta?.target;
  const targetList = Array.isArray(target)
    ? target.map(String)
    : typeof target === 'string'
      ? [target]
      : [];
  const message = typeof error.message === 'string' ? error.message : '';
  const constraint =
    typeof meta?.constraint === 'string' ? meta.constraint : '';
  if (
    [constraint, ...targetList, message].some((text) =>
      text.includes(ACTIVE_WITHDRAW_UNIQUE_INDEX),
    )
  ) {
    return true;
  }
  return targetList.includes('user_id');
}

type InvoiceWebhookPayload = {
  external_id: string;
  status: string;
  amount: number | string;
  id: string;
};

type PayoutWebhookPayload = {
  reference_id: string;
  status: string;
  failure_code?: string;
};

@Injectable()
export class ClientWalletService {
  private logger = new Logger(ClientWalletService.name);
  constructor(
    private paymentService: PaymentService,
    private prismaService: PrismaService,
    private walletService: WalletService,
    private withdrawSettlementService: WithdrawSettlementService,
    private otpService: OtpService,
  ) {}

  async handleUniversalWebhook(payload: unknown) {
    if (!isRecord(payload)) {
      this.logger.warn(`[Webhook Router] Unknown payload format, ignored.`);
      return { status: 'IGNORED', reason: 'Unknown Format' };
    }

    // 诊断日志: 打印 payload 顶层 key 和 event 字段值
    const topKeys = Object.keys(payload).join(', ');
    const eventVal = typeof payload.event === 'string' ? payload.event : 'N/A';
    this.logger.log(
      `[Webhook Router] Entry: keys=[${topKeys}], event="${eventVal}"`,
    );

    const event = typeof payload.event === 'string' ? payload.event : null;

    //  判定逻辑 1: 是否为代付/提现 (Payout)
    // 依据：Xendit Payout V2 API 回调一定包含 event 字段，且以 'payout.' 开头
    if (event && event.startsWith('payout.')) {
      this.logger.log(
        `[Webhook Router] Identified as PAYOUT (Event: ${event})`,
      );
      return this.handlePayoutWebhook(payload.data);
    }

    // 判定逻辑 2: Invoice V2 (Xendit Invoice V2 API 回调)
    // 依据：event 字段以 'invoice.' 开头，数据在 payload.data 中
    if (event && event.startsWith('invoice.')) {
      this.logger.log(
        `[Webhook Router] Identified as INVOICE V2 (Event: ${event})`,
      );
      if (isRecord(payload.data)) {
        // 诊断日志: 记录 V2 data 的顶层 key
        const dataKeys = Object.keys(payload.data).join(', ');
        this.logger.log(`[Webhook Router] INVOICE V2 data keys=[${dataKeys}]`);
        return this.handleInvoiceWebhook(payload.data);
      }
      this.logger.warn(
        `[Webhook Router] INVOICE V2 event without data, ignored.`,
      );
      return { status: 'IGNORED', reason: 'Missing data field' };
    }

    // 判定逻辑 3: 依据 external_id (V1 扁平格式)
    if (typeof payload.external_id === 'string') {
      this.logger.log(
        `[Webhook Router] Identified as INVOICE V1 (Order: ${payload.external_id})`,
      );
      return this.handleInvoiceWebhook(payload);
    }

    // 诊断日志: 兜底逻辑——记录完整 payload 以便排查未知格式
    this.logger.warn(
      `[Webhook Router] Unknown payload format, ignored. Full payload: ${JSON.stringify(payload)}`,
    );
    return { status: 'IGNORED', reason: 'Unknown Format' };
  }

  /**
   * Handle recharge webhook from payment gateway
   * @param payload
   */
  private async handleInvoiceWebhook(payload: unknown) {
    if (!isRecord(payload)) {
      return { status: 'IGNORED', message: 'Invalid Payload' };
    }

    // 注意：Xendit V2 API 使用 camelCase (externalId)，V1 使用 snake_case (external_id)
    const orderNo =
      typeof payload.external_id === 'string'
        ? payload.external_id
        : typeof payload.externalId === 'string'
          ? payload.externalId
          : null;
    const status = typeof payload.status === 'string' ? payload.status : null;
    const amount = payload.amount;
    const transactionId = typeof payload.id === 'string' ? payload.id : null;

    if (!orderNo || !status || !transactionId) {
      // 诊断日志: 记录实际接收到的字段值，帮助排查字段名不匹配问题
      this.logger.warn(
        `[Invoice] Missing Required Fields: orderNo=${orderNo}, status=${status}, transactionId=${transactionId}, payload_keys=[${Object.keys(payload).join(', ')}]`,
      );
      return { status: 'IGNORED', message: 'Missing Required Fields' };
    }

    if (typeof amount !== 'number' && typeof amount !== 'string') {
      return { status: 'IGNORED', message: 'Invalid Amount' };
    }

    const invoicePayload: InvoiceWebhookPayload = {
      external_id: orderNo,
      status,
      amount,
      id: transactionId,
    };

    // double check prefix
    if (!orderNo || !orderNo.startsWith(BizPrefix.DEPOSIT)) {
      this.logger.warn(`[Invoice] Invalid OrderNo prefix: ${orderNo}`);
      return { status: 'IGNORED', message: 'Invalid Prefix' };
    }

    this.logger.log(`[Invoice Logic] Processing ${orderNo}, Status: ${status}`);

    // Ignore non-successful statuses
    if (status !== 'PAID' && status !== 'SETTLED' && status !== 'SUCCESS') {
      return { status: 'IGNORED', message: `Status is ${status}` };
    }

    const amountDecimal = new Prisma.Decimal(invoicePayload.amount);

    return this.prismaService.$transaction(async (ctx) => {
      //状态抢先更新，防止并发问题
      const updateResult = await ctx.rechargeOrder.updateMany({
        where: {
          rechargeNo: orderNo,
          rechargeStatus: RECHARGE_STATUS.PENDING, // only update if still pending
          rechargeAmount: amountDecimal, // double check amount
        },
        data: {
          rechargeStatus: RECHARGE_STATUS.SUCCESS,
          thirdPartyOrderNo: invoicePayload.id,
          paidAt: new Date(),
          callbackData: invoicePayload,
        },
      });

      // 如果 count 为 0，说明被抢占了，或者订单有问题
      if (updateResult.count === 0) {
        // 做个简单的查库，返回具体原因，方便日志排查
        const order = await this.prismaService.rechargeOrder.findUnique({
          where: { rechargeNo: orderNo },
        });
        if (!order) {
          throw new InternalServerErrorException(
            `Recharge order not found during update: ${orderNo}`,
          );
        }
        if (order.rechargeStatus === RECHARGE_STATUS.SUCCESS) {
          return {
            status: 'SUCCESS',
            message: 'Idempotent: Already Processed',
          };
        }
        throw new InternalServerErrorException(
          'Failed to update recharge order status, possible concurrency issue',
        );
      }

      // check if order exists
      const order = await ctx.rechargeOrder.findUnique({
        where: { rechargeNo: orderNo },
        select: {
          rechargeId: true,
          userId: true,
        },
      });

      if (!order) {
        throw new InternalServerErrorException(
          `Recharge order not found after update: ${orderNo}`,
        );
      }

      // Credit user's wallet
      await this.walletService.creditCash(
        {
          userId: order.userId,
          amount: amountDecimal,
          related: {
            id: order.rechargeId,
            type: RelatedType.RECHARGE,
          },
          desc: `Recharge via Xendit. Txn: ${invoicePayload.id}`,
        },
        ctx,
      );

      return { status: 'SUCCESS', message: 'Recharge processed successfully' };
    });
  }

  /**
   * Handle disbursement (withdrawal) webhook from payment gateway
   * @param payload
   */
  private async handlePayoutWebhook(payload: unknown) {
    if (!isRecord(payload)) {
      return { status: 'IGNORED', message: 'Invalid Payload' };
    }

    const orderNo =
      typeof payload.reference_id === 'string' ? payload.reference_id : null;
    const status = typeof payload.status === 'string' ? payload.status : null;
    const failureCode =
      typeof payload.failure_code === 'string'
        ? payload.failure_code
        : undefined;

    if (!orderNo || !status) {
      return { status: 'IGNORED', message: 'Missing Required Fields' };
    }

    const payoutPayload: PayoutWebhookPayload = {
      reference_id: orderNo,
      status,
      failure_code: failureCode,
    };

    // double check prefix
    if (!orderNo.startsWith(BizPrefix.WITHDRAW)) {
      this.logger.warn(`[Payout] Invalid OrderNo prefix: ${orderNo}`);
      return { status: 'IGNORED', message: 'Invalid Prefix' };
    }

    this.logger.log(`[Payout Logic] Processing ${orderNo}, Status: ${status}`);

    // Xendit 回执状态映射：只有明确的成功/失败才落终态，
    // PENDING / ACCEPTED 等中间态一律不落定，等后续回调或补单任务。
    const outcome: WithdrawOutcome | null =
      status === 'SUCCEEDED' || status === 'COMPLETED'
        ? 'SUCCESS'
        : status === 'FAILED'
          ? 'FAILED'
          : null;

    if (!outcome) {
      this.logger.log(
        `[Payout] ${orderNo} status=${status}, awaiting final state`,
      );
      return { status: 'IGNORED', xendit_status: status };
    }

    if (outcome === 'FAILED') {
      this.logger.warn(
        `Disbursement Failed for ${orderNo}: ${payoutPayload.failure_code ?? 'UNKNOWN'}`,
      );
    }

    // 结算统一交给 WithdrawSettlementService：落终态 + 动钱包在同一事务，
    // 并以订单状态做原子抢占，重复回调只会结算一次（见 #95 §4）。
    const result = await this.prismaService.$transaction(async (ctx) => {
      const order = await ctx.withdrawOrder.findUnique({
        where: { withdrawNo: orderNo },
      });
      if (!order) {
        throw new NotFoundException(`Withdrawal order not found: ${orderNo}`);
      }

      return this.withdrawSettlementService.settleWithdrawal({
        withdrawId: order.withdrawId,
        outcome,
        reason: payoutPayload.failure_code,
        tx: ctx,
      });
    });

    if (!result.settled) {
      this.logger.log(`[Payout] ${orderNo} already settled, ignored`);
      return {
        status: 'IGNORED',
        message: 'Withdrawal order already processed',
      };
    }

    return { status: 'PROCESSED', xendit_status: status };
  }

  /**
   * Get recharge order details
   * @param userId
   * @param rechargeNo
   */
  async getRechargeDetail(userId: string, rechargeNo: string) {
    if (!rechargeNo) throw new BadRequestException('rechargeNo is required');

    const order = await this.prismaService.rechargeOrder.findUnique({
      where: { rechargeNo },
      select: {
        userId: true,
        rechargeNo: true,
        rechargeAmount: true,
        rechargeStatus: true,
        createdAt: true,
      },
    });

    if (!order) {
      throw new NotFoundException(`Recharge order not found: ${rechargeNo}`);
    }

    // 越权校验：只能查自己的订单
    if (order.userId !== userId) {
      throw new ForbiddenException('Invalid order permission');
    }

    // 转换状态给前端 (前端期望 'SUCCESS', 'FAILED', 'PROCESSING')
    let statusStr = 'PROCESSING';
    if (order.rechargeStatus === RECHARGE_STATUS.SUCCESS) {
      statusStr = 'SUCCESS';
    } else if (order.rechargeStatus !== RECHARGE_STATUS.PENDING) {
      // 只要不是 PENDING 和 SUCCESS，统统认为是 FAILED
      // (兼容未来可能增加的 CANCELLED / REFUNDED 等状态)
      statusStr = 'FAILED';
    }

    return {
      orderNo: order.rechargeNo,
      amount: order.rechargeAmount,
      status: statusStr,
      createdAt: order.createdAt,
    };
  }

  /**
   * 公开提现入口：必须携带短信验证码（App 提现页 / 任何非卡片路径）。
   *
   * WITHDRAW_OTP_ENFORCE 灰度开关：
   *   - 开启：缺少 otpCode 直接拒绝；
   *   - 关闭：放行旧版客户端，但记录「未携带 OTP」计数，观察期满再转强制。
   *
   * 验码是 OTP 原子核销，重放同一验证码会失败，因此这里天然防重放。
   */
  async applyWithdraw(userId: string, dto: ApplyWithdrawDto) {
    const enforce = process.env.WITHDRAW_OTP_ENFORCE === 'true';
    const otpCode = dto.otpCode?.trim();

    if (!otpCode) {
      if (enforce) {
        throw new BadRequestException('OTP code is required for withdrawal');
      }
      incCounter('withdraw_otp_missing_total');
      return this.applyWithdrawVerified(userId, dto);
    }

    const user = await this.prismaService.user.findUnique({
      where: { id: userId },
      select: { phone: true },
    });
    if (!user || !user.phone) {
      throw new BadRequestException('User phone not found');
    }

    const isValidOtp = await this.otpService.verify({
      phone: user.phone,
      codeType: CODE_TYPE.WITHDRAW,
      code: otpCode,
    });
    if (!isValidOtp) {
      throw new BadRequestException('Invalid OTP code');
    }

    return this.applyWithdrawVerified(userId, dto);
  }

  /**
   * 提现唯一执行点（内部）：不做 OTP 校验，只做渠道/金额校验与冻结。
   *
   * 两个调用方：
   *   - 公开入口 applyWithdraw（已验码后调用）
   *   - AI 卡片路径 confirmWithdrawOtp（OTP 已在确认端点核销后调用）
   * 任何新入口都必须先完成验证，再调用本方法。
   */
  async applyWithdrawVerified(userId: string, dto: ApplyWithdrawDto) {
    const { amount: amountNum, account, accountName } = dto;

    // 实名认证是提现的前置条件。AI 卡片路径不会真正执行工具，
    // 因此工具里的 KYC 检查不会自动发生，必须在这里兜住。
    // 直接读表而不注入 KycService：避免把上传/加密模块拖进钱包服务的依赖链。
    const kyc = await this.prismaService.kycRecord.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: { kycStatus: true },
    });
    if (!kyc || kyc.kycStatus !== KYC_STATUS.APPROVED) {
      throw new BadRequestException(
        'KYC not approved. Please complete identity verification first.',
      );
    }

    // check channel existence
    const channel = await this.prismaService.paymentChannel.findUnique({
      where: { id: dto.channelId, status: 1 },
    });

    if (!channel) {
      throw new NotFoundException('Payment channel not found or inactive');
    }
    // type: 1=充值 / 2=提现。充值渠道金额与费率语义都不对，
    // 不能因为 status=1 就允许提现（AI 模型可能传错 channelId）。
    if (channel.type !== 2) {
      throw new BadRequestException('Not a withdrawal channel');
    }

    //检验提现金额是否在允许范围内
    if (channel.minAmount && amountNum < channel.minAmount.toNumber()) {
      throw new NotFoundException(
        `Withdrawal amount is below the minimum of ${channel.minAmount.toString()}`,
      );
    }

    if (channel.maxAmount && amountNum > channel.maxAmount.toNumber()) {
      throw new NotFoundException(
        `Withdrawal amount exceeds the maximum of ${channel.maxAmount.toString()}`,
      );
    }

    const withdrawAmount = new Prisma.Decimal(amountNum);

    // 4. 核心修改：计算手续费
    // 逻辑：提现金额 100，手续费 5块，实际到账 95块。冻结用户 100块。
    const feeRate = channel.feeRate || new Prisma.Decimal(0);
    const feeFixed = channel.feeFixed || new Prisma.Decimal(0);

    // Fee = (Amount * Rate) + Fixed
    const calcFee = withdrawAmount.mul(feeRate).add(feeFixed);

    // Actual = Amount - Fee
    // 兜底逻辑：如果算出来实际到账小于0，这笔单不能提
    const actualAmount = withdrawAmount.sub(calcFee);

    if (actualAmount.lessThanOrEqualTo(0)) {
      throw new InternalServerErrorException(
        'Calculated actual amount is zero or negative due to fees',
      );
    }

    try {
      return await this.prismaService.$transaction(async (ctx) => {
        // 同一用户串行化：事务级 advisory lock 跨实例生效，随事务提交/回滚释放。
        // 必须在在途查询之前获取，否则并发请求都查不到对方尚未提交的订单。
        await ctx.$queryRawUnsafe(
          'SELECT pg_advisory_xact_lock(hashtext($1))::text',
          `withdraw:${userId}`,
        );

        const activeOrder = await ctx.withdrawOrder.findFirst({
          where: {
            userId,
            withdrawStatus: { in: [...ACTIVE_WITHDRAW_STATUSES] },
          },
          select: { withdrawId: true },
        });
        if (activeOrder) {
          throw new ConflictException(ACTIVE_WITHDRAW_CONFLICT_MESSAGE);
        }

        const order = await ctx.withdrawOrder.create({
          data: {
            withdrawNo: OrderNoHelper.generate(BizPrefix.WITHDRAW),
            userId,
            withdrawAmount: withdrawAmount,
            actualAmount: actualAmount,
            feeAmount: calcFee,
            withdrawStatus: WITHDRAW_STATUS.PENDING_AUDIT,
            accountName,
            withdrawAccount: account,
            channelCode: channel.code, // 'PH_GCASH'
            // 1. 复用 withdrawMethod 存类型 (假设 channel.type 也是 Int)
            withdrawMethod: channel.type,
            // 2. 复用 bankName 存 "GCash" / "BDO" 这种名字
            // 这样前端历史记录直接读 bankName 显示即可
            bankName: channel.name,
          },
        });

        await this.walletService.freezeCash(
          {
            userId,
            amount: withdrawAmount,
            related: {
              id: order.withdrawId,
              type: RelatedType.WITHDRAWAL,
            },
            desc: ` Apply for withdrawal, freeze amount `,
          },
          ctx,
        );

        return order;
      });
    } catch (error) {
      // 数据库部分唯一索引兜底：绕过服务层或锁外写入时，仍翻译为同一冲突错误。
      if (isActiveWithdrawUniqueConflict(error)) {
        throw new ConflictException(ACTIVE_WITHDRAW_CONFLICT_MESSAGE);
      }
      throw error;
    }
  }

  /** Create a recharge order
   *
   * @param userId
   * @param dto
   */
  async createRecharge(userId: string, dto: CreateRechargeDto) {
    const amount = new Prisma.Decimal(dto.amount);
    const { redirectUrl } = dto;

    //  1. 核心逻辑：先校验渠道是否存在、是否可用
    const channel = await this.prismaService.paymentChannel.findUnique({
      where: { id: dto.channelId, status: 1 },
    });
    if (!channel) {
      throw new NotFoundException('Payment channel not found or inactive');
    }

    //检验充值金额是否在允许范围内
    if (channel.minAmount && amount.lessThan(channel.minAmount)) {
      throw new NotFoundException(
        `Recharge amount is below the minimum of ${channel.minAmount.toString()}`,
      );
    }

    if (channel.maxAmount && amount.greaterThan(channel.maxAmount)) {
      throw new NotFoundException(
        `Recharge amount exceeds the maximum of ${channel.maxAmount.toString()}`,
      );
    }

    // Generate a unique recharge order number
    const rechargeNo = OrderNoHelper.generate(BizPrefix.DEPOSIT);

    // Create the recharge pending order in the database
    const order = await this.prismaService.rechargeOrder.create({
      data: {
        rechargeNo,
        userId,
        rechargeAmount: amount,
        actualAmount: amount,
        rechargeStatus: RECHARGE_STATUS.PENDING,
        //  2. 记录渠道信息
        // RechargeOrder 表里最好加一个 channelId 字段来关联
        // 如果没有，暂时可以用 paymentMethod 存 channel.type
        // 建议：在 rechargeOrder 表加 channelId Int
        paymentMethod: channel.type, // EWallet online
        channelCode: channel.code,
        channelId: channel.id,
        paymentChannel: channel.name,
      },
    });

    // Create payment link via payment gateway ,get xendit invoice url
    const paymentUrl = await this.paymentService.createRechargeLink(
      order.rechargeNo,
      amount.toNumber(),
      redirectUrl,
      channel.code,
    );

    return {
      rechargeNo: order.rechargeNo,
      rechargeAmount: order.rechargeAmount.toString(),
      payUrl: paymentUrl,
      rechargeStatus: order.rechargeStatus,
      channelId: channel.id,
    };
  }

  /**
   * Get recharge history
   * @param userId
   * @param dto
   */
  async getRechargeHistory(userId: string, dto: GetRechargeHistoryDto) {
    const { page = 1, pageSize = 10, status } = dto;
    const skip = (page - 1) * pageSize;

    const whereConditions: Prisma.RechargeOrderWhereInput = {
      userId,
    };

    if (status) {
      whereConditions.rechargeStatus = status;
    }

    const [list, total] = await this.prismaService.$transaction([
      this.prismaService.rechargeOrder.findMany({
        where: whereConditions,
        skip,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        select: {
          rechargeNo: true,
          rechargeAmount: true,
          actualAmount: true,
          rechargeStatus: true,
          paymentMethod: true,
          createdAt: true,
          paidAt: true,
          channelCode: true,
          paymentChannel: true,
        },
      }),
      this.prismaService.rechargeOrder.count({
        where: whereConditions,
      }),
    ]);

    return {
      total,
      page,
      pageSize,
      list,
    };
  }

  /** Get withdrawal history
   *
   * @param userId
   * @param dto
   */
  async getWithdrawalHistory(userId: string, dto: WithdrawalHistoryQueryDto) {
    const { page = 1, pageSize = 10, status } = dto;
    const skip = (page - 1) * pageSize;

    const whereConditions: Prisma.WithdrawOrderWhereInput = {};

    if (status) {
      whereConditions.withdrawStatus = status;
    }

    const [list, total] = await this.prismaService.$transaction([
      this.prismaService.withdrawOrder.findMany({
        where: { userId, ...whereConditions },
        skip,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        select: {
          withdrawNo: true,
          withdrawAmount: true, // 申请金额
          actualAmount: true, // 实际到账
          feeAmount: true, // 手续费
          withdrawStatus: true,
          accountName: true,
          withdrawAccount: true,
          createdAt: true,
          completedAt: true,
          rejectReason: true,
          bankName: true,
          channelCode: true,
        },
      }),
      this.prismaService.withdrawOrder.count({
        where: { userId, ...whereConditions },
      }),
    ]);

    const formattedList = list.map((item) => ({
      ...item,
      channelName: item.bankName, // 把存进去的 "GCash" 拿出来
    }));

    return {
      total,
      page,
      pageSize,
      list: formattedList,
    };
  }
}
