import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { IntentExamplesService } from '@api/admin/intent-examples/intent-examples.service';
import { IntentDomainService } from '@api/admin/intent-domains/intent-domains.service';
import { KbGenerationService } from './kb-generation.service';
import { KbKeywordAutoApplyService } from './kb-keyword-auto-apply.service';
import { hashCandidateText } from './kb-candidate-text.util';
import {
  ApproveKbCandidateDto,
  BatchKbCandidatesDto,
  ListKbCandidatesDto,
  RetargetKbCandidateDto,
  UndoApproveKbCandidateDto,
} from './dto/kb-candidate.dto';

const GROWTH_LIMIT = 0.1;
/** 非关键词候选的撤销窗口：批准后 7 天内可撤回（关键词走自身 30 天窗口）。 */
const UNDO_APPROVE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** 聚合审计里最多列出的目标 id 数，超出只写数量，避免 details 膨胀。 */
const MAX_AUDIT_TARGET_IDS = 50;
const MAX_AUDIT_TARGET_LENGTH = 500;

function summarizeIds(ids: string[]): string {
  const limited = ids.slice(0, MAX_AUDIT_TARGET_IDS);
  const suffix =
    ids.length > MAX_AUDIT_TARGET_IDS
      ? `...(+${ids.length - MAX_AUDIT_TARGET_IDS})`
      : '';
  return `${limited.join(',')}${suffix}`.slice(0, MAX_AUDIT_TARGET_LENGTH);
}

@Injectable()
export class KbCandidatesService {
  private readonly logger = new Logger(KbCandidatesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly intentExamplesService: IntentExamplesService,
    private readonly intentDomainService: IntentDomainService,
    private readonly keywordAutoApply: KbKeywordAutoApplyService,
    private readonly generationService: KbGenerationService,
    private readonly auditLog: AuditLogService,
  ) {}

  async list(query: ListKbCandidatesDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;

    const where: Prisma.KbGenerationCandidateWhereInput = {};
    if (query.kind) where.kind = query.kind;
    if (query.status) where.status = query.status;
    if (query.targetDomain) where.targetDomain = query.targetDomain;
    if (query.documentId) where.documentId = query.documentId;
    if (query.needsReview !== undefined) where.needsReview = query.needsReview;
    if (query.search) {
      where.text = { contains: query.search, mode: 'insensitive' };
    }

    const statsWhere: Prisma.KbGenerationCandidateWhereInput = { ...where };
    delete statsWhere.status;

    const [items, total, byStatus, byKind] = await Promise.all([
      this.prisma.kbGenerationCandidate.findMany({
        where,
        orderBy: [{ needsReview: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.kbGenerationCandidate.count({ where }),
      this.prisma.kbGenerationCandidate.groupBy({
        by: ['status'],
        where: statsWhere,
        _count: { _all: true },
      }),
      this.prisma.kbGenerationCandidate.groupBy({
        by: ['kind'],
        where: statsWhere,
        _count: { _all: true },
      }),
    ]);

    return {
      items,
      total,
      page,
      pageSize,
      stats: {
        byStatus: Object.fromEntries(
          byStatus.map((row) => [row.status, row._count._all]),
        ),
        byKind: Object.fromEntries(
          byKind.map((row) => [row.kind, row._count._all]),
        ),
        pendingTotal:
          byStatus.find((row) => row.status === 'PENDING')?._count._all ?? 0,
      },
    };
  }

  async get(id: string) {
    const candidate = await this.prisma.kbGenerationCandidate.findUnique({
      where: { id },
    });
    if (!candidate) {
      throw new NotFoundException('Candidate not found');
    }

    const document = await this.prisma.knowledgeDocument.findUnique({
      where: { id: candidate.documentId },
      select: {
        id: true,
        title: true,
        docId: true,
        domain: true,
        version: true,
      },
    });

    return { ...candidate, document };
  }

  async approve(id: string, dto: ApproveKbCandidateDto, actorId: string) {
    const candidate = await this.prisma.kbGenerationCandidate.findUnique({
      where: { id },
    });
    if (!candidate) {
      throw new NotFoundException('Candidate not found');
    }
    if (candidate.status !== 'PENDING') {
      throw new BadRequestException(
        `Only PENDING candidates can be approved (current: ${candidate.status})`,
      );
    }

    const text = (dto.text ?? candidate.text).trim();
    if (text.length < 2) {
      throw new BadRequestException('Candidate text is too short');
    }
    const targetDomain = dto.targetDomain ?? candidate.targetDomain;

    try {
      switch (candidate.kind) {
        case 'KEYWORD':
          return await this.applyKeyword(candidate, text, actorId);
        case 'INTENT_EXAMPLE':
          return await this.applyIntentExample(
            candidate,
            text,
            targetDomain,
            actorId,
          );
        case 'GOLDEN_QUERY':
          return await this.applyGoldenQuery(candidate, text, actorId);
        default:
          throw new BadRequestException(
            `Approval for kind ${candidate.kind} is not supported yet`,
          );
      }
    } catch (error) {
      // 校验类错误（域不存在等）保持 PENDING 让审核者改派；
      // 只有真正的应用失败才落 FAILED。
      if (error instanceof BadRequestException) {
        throw error;
      }
      // 应用失败：候选不能停在 PENDING 假装没发生，也不能假装生效。
      await this.prisma.kbGenerationCandidate.update({
        where: { id: candidate.id },
        data: {
          status: 'FAILED',
          rejectReason:
            error instanceof Error
              ? error.message.slice(0, 200)
              : 'apply_failed',
        },
      });
      throw error;
    }
  }

  async reject(id: string, reason: string, actorId: string) {
    const result = await this.prisma.kbGenerationCandidate.updateMany({
      where: { id, status: 'PENDING' },
      data: {
        status: 'REJECTED',
        rejectReason: reason,
        reviewedBy: actorId,
        reviewedAt: new Date(),
        needsReview: false,
      },
    });
    if (!result.count) {
      throw new BadRequestException('Only PENDING candidates can be rejected');
    }
    return this.get(id);
  }

  /**
   * 撤销一次已批准的候选，让候选回到待审。
   *
   * KEYWORD 走关键词自身的 30 天回滚窗口；INTENT_EXAMPLE 删除来源例句并
   * 生成新的 few-shot 快照；GOLDEN_QUERY 只停用并保留溯源。三条路径都写审计。
   */
  async undoApprove(
    id: string,
    dto: UndoApproveKbCandidateDto,
    actorId: string,
  ) {
    const candidate = await this.prisma.kbGenerationCandidate.findUnique({
      where: { id },
    });
    if (!candidate) {
      throw new NotFoundException('Candidate not found');
    }

    switch (candidate.kind) {
      case 'KEYWORD':
        return this.undoKeywordCandidate(candidate, dto.reason, actorId);
      case 'INTENT_EXAMPLE':
        return this.undoIntentExampleCandidate(candidate, dto.reason, actorId);
      case 'GOLDEN_QUERY':
        return this.undoGoldenQueryCandidate(candidate, dto.reason, actorId);
      default:
        throw new BadRequestException(
          `Undo for kind ${candidate.kind} is not supported`,
        );
    }
  }

  /** 已拒绝的候选回到待审，允许重新判断。 */
  async reopen(id: string, actorId: string) {
    const result = await this.prisma.kbGenerationCandidate.updateMany({
      where: { id, status: 'REJECTED' },
      data: {
        status: 'PENDING',
        rejectReason: null,
        reviewedBy: null,
        reviewedAt: null,
        needsReview: true,
      },
    });
    if (!result.count) {
      throw new BadRequestException('Only REJECTED candidates can be reopened');
    }

    await this.auditLog.record({
      module: AUDIT_MODULE.KB_CANDIDATES,
      action: AUDIT_ACTION.KB_CANDIDATE_REOPEN,
      target: id,
      from: 'REJECTED',
      to: 'PENDING',
      actorId,
    });
    return this.get(id);
  }

  async retarget(id: string, dto: RetargetKbCandidateDto) {
    const candidate = await this.prisma.kbGenerationCandidate.findUnique({
      where: { id },
    });
    if (!candidate) {
      throw new NotFoundException('Candidate not found');
    }
    if (candidate.kind !== 'INTENT_EXAMPLE') {
      throw new BadRequestException(
        `Only INTENT_EXAMPLE candidates can be retargeted (current: ${candidate.kind})`,
      );
    }
    await this.intentDomainService.assertEnabled(dto.targetDomain);

    const result = await this.prisma.kbGenerationCandidate.updateMany({
      where: { id, status: 'PENDING' },
      data: { targetDomain: dto.targetDomain },
    });
    if (!result.count) {
      throw new BadRequestException(
        'Only PENDING candidates can be retargeted',
      );
    }
    return this.get(id);
  }

  async batch(dto: BatchKbCandidatesDto, actorId: string) {
    if (!dto.confirm) {
      throw new BadRequestException('Batch requires confirm=true');
    }
    if (dto.action === 'reject' && !dto.reason?.trim()) {
      throw new BadRequestException('Batch reject requires a reason');
    }

    const ids = Array.from(new Set(dto.ids));
    const candidates = await this.prisma.kbGenerationCandidate.findMany({
      where: { id: { in: ids } },
    });
    if (candidates.length !== ids.length) {
      throw new BadRequestException('Some candidate IDs do not exist');
    }

    const kinds = new Set(candidates.map((candidate) => candidate.kind));
    if (kinds.size > 1) {
      throw new BadRequestException(
        'Batch operations cannot mix candidate kinds',
      );
    }

    const eligible = candidates.filter(
      (candidate) =>
        candidate.status === 'PENDING' &&
        // 「重点复核」只是批准的前置：驳回本来就是把可疑候选清掉，不需要再加一道门槛。
        (dto.action === 'reject' ||
          dto.includeNeedsReview ||
          !candidate.needsReview),
    );
    const skipped = candidates.length - eligible.length;

    let created: { id: string } | undefined;

    if (dto.action === 'approve') {
      await this.assertBatchGrowth(eligible, dto.allowDomainGrowth ?? false);

      // 高风险：批量批准先写聚合审计，写不进去就不执行任何批准（fail-closed）。
      // 关键词走 Meili、例句走向量队列，这些外部副作用无法随数据库回滚，
      // 所以把门放在执行前：审计不可用时业务状态一行不改。
      created = await this.prisma.$transaction((tx) =>
        this.auditLog.recordTx(tx, {
          module: AUDIT_MODULE.KB_CANDIDATES,
          action: AUDIT_ACTION.KB_CANDIDATE_BATCH_APPROVE,
          target: summarizeIds(eligible.map((candidate) => candidate.id)),
          from: `pending=${eligible.length}`,
          to: 'processing',
        }),
      );
    }

    const failed: Array<{ id: string; error: string }> = [];
    let applied = 0;
    let rejected = 0;

    for (const candidate of eligible) {
      try {
        if (dto.action === 'approve') {
          await this.approve(candidate.id, {}, actorId);
          applied += 1;
        } else {
          await this.reject(candidate.id, dto.reason!.trim(), actorId);
          rejected += 1;
        }
      } catch (error) {
        failed.push({
          id: candidate.id,
          error: error instanceof Error ? error.message : 'unknown',
        });
      }
    }

    if (created) {
      // 收尾补上真实结果；fail-open —— 预检记录已落库，收尾失败不撤销已执行的批准。
      await this.auditLog.finalizeDetails(created.id, {
        to: `applied=${applied},rejected=${rejected},failed=${failed.length}`,
      });
    }

    return { applied, rejected, skipped, failed };
  }

  async runs(documentId: string) {
    return this.prisma.kbGenerationRun.findMany({
      where: { documentId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
  }

  async regenerate(documentId: string) {
    return this.generationService.regenerate(documentId);
  }

  // ── apply handlers ────────────────────────────────────────────

  private async applyKeyword(
    candidate: { id: string; text: string },
    text: string,
    actorId: string,
  ) {
    if (text !== candidate.text) {
      await this.prisma.kbGenerationCandidate.update({
        where: { id: candidate.id },
        data: { text, normalizedHash: hashCandidateText(text) },
      });
    }

    const result = await this.keywordAutoApply.applyPendingCandidate(
      candidate.id,
      actorId,
    );
    if (result.outcome === 'pending') {
      // 直接把是哪道护栏告诉你：配额满了要删词、文档没索引要先跑索引。
      throw new BadRequestException(
        result.reason ?? 'Keyword did not pass apply guards',
      );
    }
    if (result.outcome === 'failed') {
      throw new BadRequestException(
        result.reason ??
          'Meilisearch update failed; candidate marked FAILED for retry',
      );
    }
    return this.get(candidate.id);
  }

  private async applyIntentExample(
    candidate: {
      id: string;
      locale: string;
      normalizedHash: string;
    },
    text: string,
    targetDomain: string,
    actorId: string,
  ) {
    await this.intentDomainService.assertEnabled(targetDomain);

    const normalizedHash = hashCandidateText(text);
    const applied = await this.intentExamplesService.appendCandidateExample(
      targetDomain,
      text,
      {
        id: candidate.id,
        locale: candidate.locale,
        normalizedHash,
      },
      actorId,
    );

    await this.prisma.kbGenerationCandidate.update({
      where: { id: candidate.id },
      data: {
        status: 'APPLIED',
        targetDomain,
        text,
        normalizedHash,
        appliedRef: candidate.id,
        appliedAt: new Date(),
        appliedBy: actorId,
        reviewedBy: actorId,
        reviewedAt: new Date(),
        needsReview: false,
      },
    });

    this.logger.log(
      `[kb-candidates] approved example=${candidate.id} → ${targetDomain} ` +
        `(embedding jobs: ${applied.count})`,
    );
    return this.get(candidate.id);
  }

  private async applyGoldenQuery(
    candidate: {
      id: string;
      documentId: string;
      documentVersion: number;
      locale: string;
      payload: Prisma.JsonValue | null;
    },
    text: string,
    actorId: string,
  ) {
    const document = await this.prisma.knowledgeDocument.findUnique({
      where: { id: candidate.documentId },
      select: { id: true, docId: true, domain: true, deletedAt: true },
    });
    if (!document || document.deletedAt) {
      throw new BadRequestException(
        'Source document no longer exists; cannot create a golden query',
      );
    }

    const expectedDocIds = this.expectedDocIds(
      candidate.payload,
      document.docId,
    );
    const normalizedHash = hashCandidateText(text);
    const payload = (candidate.payload ?? {}) as Record<string, unknown>;

    const golden = await this.prisma.kbSyntheticGolden.create({
      data: {
        candidateId: candidate.id,
        documentId: candidate.documentId,
        query: text,
        normalizedHash,
        expectedDocIds,
        domain: document.domain,
        lang:
          typeof payload.lang === 'string' ? payload.lang : candidate.locale,
        sourceType: 'synthetic',
        enabled: true,
        approvedBy: actorId,
        approvedAt: new Date(),
      },
    });

    await this.prisma.kbGenerationCandidate.update({
      where: { id: candidate.id },
      data: {
        status: 'APPLIED',
        text,
        normalizedHash,
        appliedRef: golden.id,
        appliedAt: new Date(),
        appliedBy: actorId,
        reviewedBy: actorId,
        reviewedAt: new Date(),
        needsReview: false,
      },
    });

    return this.get(candidate.id);
  }

  // ── undo handlers ─────────────────────────────────────────────

  private async undoKeywordCandidate(
    candidate: {
      id: string;
      text: string;
      status: string;
      autoApplied: boolean;
    },
    reason: string | undefined,
    actorId: string,
  ) {
    if (candidate.status !== 'AUTO_APPLIED' || !candidate.autoApplied) {
      throw new BadRequestException(
        'Only applied keyword candidates can be undone',
      );
    }

    const rollback = await this.keywordAutoApply.rollbackKeyword(
      candidate.id,
      actorId,
    );

    // rollbackKeyword 把状态写成 ROLLED_BACK；撤销批准后回到待审，
    // 让审核队列重新看到它，而不是停在一个无法再处理的终态。
    await this.prisma.kbGenerationCandidate.update({
      where: { id: candidate.id },
      data: {
        status: 'PENDING',
        appliedAt: null,
        appliedBy: null,
        appliedRef: null,
        rejectReason: null,
        reviewedBy: null,
        reviewedAt: null,
        rollbackableUntil: null,
        needsReview: true,
      },
    });

    await this.auditLog.record({
      module: AUDIT_MODULE.KB_CANDIDATES,
      action: AUDIT_ACTION.KB_CANDIDATE_UNDO_APPROVE,
      target: candidate.id,
      from: 'AUTO_APPLIED',
      to: 'PENDING',
      reason,
      actorId,
    });

    return { ...rollback, status: 'PENDING' };
  }

  private async undoIntentExampleCandidate(
    candidate: {
      id: string;
      text: string;
      status: string;
      targetDomain: string;
      appliedAt: Date | null;
    },
    reason: string | undefined,
    actorId: string,
  ) {
    if (candidate.status !== 'APPLIED') {
      throw new BadRequestException(
        'Only applied example candidates can be undone',
      );
    }
    this.assertUndoWindow(candidate.appliedAt, candidate.id);

    // 先移除例句与写新快照（自身事务），再把候选状态改回待审。
    // 第二步失败时删除是幂等的，重试撤销即可收敛。
    const removal = await this.intentExamplesService.removeCandidateExample(
      candidate.targetDomain,
      { id: candidate.id, text: candidate.text },
      actorId,
    );

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.kbGenerationCandidate.updateMany({
        where: { id: candidate.id, status: 'APPLIED' },
        data: {
          status: 'PENDING',
          appliedAt: null,
          appliedBy: null,
          appliedRef: null,
          reviewedBy: null,
          reviewedAt: null,
          needsReview: true,
        },
      });
      if (!updated.count) {
        throw new ConflictException(
          'Candidate was changed by another operator',
        );
      }

      await this.auditLog.recordTx(tx, {
        module: AUDIT_MODULE.KB_CANDIDATES,
        action: AUDIT_ACTION.KB_CANDIDATE_UNDO_APPROVE,
        target: candidate.id,
        from: `APPLIED (domain=${candidate.targetDomain}, v${removal.newVersion})`,
        to: 'PENDING',
        reason,
      });
    });

    this.logger.log(
      `[kb-candidates] undid example=${candidate.id} domain=${candidate.targetDomain} ` +
        `removed=${removal.removed} newVersion=${removal.newVersion}`,
    );

    return { ...(await this.get(candidate.id)), undo: removal };
  }

  private async undoGoldenQueryCandidate(
    candidate: {
      id: string;
      status: string;
      appliedRef: string | null;
      appliedAt: Date | null;
    },
    reason: string | undefined,
    actorId: string,
  ) {
    if (candidate.status !== 'APPLIED' || !candidate.appliedRef) {
      throw new BadRequestException(
        'Only applied golden query candidates can be undone',
      );
    }
    this.assertUndoWindow(candidate.appliedAt, candidate.id);

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.kbGenerationCandidate.updateMany({
        where: { id: candidate.id, status: 'APPLIED' },
        data: {
          status: 'PENDING',
          appliedAt: null,
          appliedBy: null,
          appliedRef: null,
          reviewedBy: null,
          reviewedAt: null,
          needsReview: true,
        },
      });
      if (!updated.count) {
        throw new ConflictException(
          'Candidate was changed by another operator',
        );
      }

      // 保留 golden 记录与 candidateId 溯源，只停用参与评测。
      await tx.kbSyntheticGolden.updateMany({
        where: { candidateId: candidate.id, enabled: true },
        data: { enabled: false },
      });

      await this.auditLog.recordTx(tx, {
        module: AUDIT_MODULE.KB_CANDIDATES,
        action: AUDIT_ACTION.KB_CANDIDATE_UNDO_APPROVE,
        target: candidate.id,
        from: `APPLIED (golden=${candidate.appliedRef})`,
        to: 'PENDING',
        reason,
      });
    });

    this.logger.log(
      `[kb-candidates] undid golden=${candidate.appliedRef} candidate=${candidate.id} by=${actorId}`,
    );

    return this.get(candidate.id);
  }

  private assertUndoWindow(appliedAt: Date | null, id: string): void {
    if (!appliedAt) {
      throw new BadRequestException('Candidate has no applied time to undo');
    }
    if (Date.now() - appliedAt.getTime() > UNDO_APPROVE_WINDOW_MS) {
      throw new ConflictException(
        `Undo window (${UNDO_APPROVE_WINDOW_MS / 24 / 60 / 60 / 1000} days) ` +
          `has expired for candidate ${id}`,
      );
    }
  }

  private expectedDocIds(
    payload: Prisma.JsonValue | null,
    fallbackDocId: string,
  ): string[] {
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const value = (payload as Record<string, unknown>).expectedDocIds;
      if (Array.isArray(value)) {
        const ids = value.filter(
          (item): item is string => typeof item === 'string' && item.length > 0,
        );
        if (ids.length > 0) return ids;
      }
    }
    return [fallbackDocId];
  }

  private async assertBatchGrowth(
    candidates: Array<{ kind: string; targetDomain: string }>,
    allowGrowth: boolean,
  ): Promise<void> {
    if (allowGrowth) return;

    const examples = candidates.filter(
      (candidate) => candidate.kind === 'INTENT_EXAMPLE',
    );
    if (examples.length === 0) return;

    const perDomain = new Map<string, number>();
    for (const candidate of examples) {
      perDomain.set(
        candidate.targetDomain,
        (perDomain.get(candidate.targetDomain) ?? 0) + 1,
      );
    }

    for (const [domain, incoming] of perDomain) {
      const existing = await this.prisma.intentExample.count({
        where: { domain },
      });
      if (existing > 0 && incoming / existing > GROWTH_LIMIT) {
        throw new BadRequestException(
          `Approving ${incoming} example(s) would grow "${domain}" by more than 10% ` +
            `(existing: ${existing}). Pass allowDomainGrowth=true to override.`,
        );
      }
    }
  }
}
