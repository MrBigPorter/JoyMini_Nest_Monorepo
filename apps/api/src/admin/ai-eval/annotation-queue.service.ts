import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { isDatasetFrozen } from '@api/common/ai/eval-dataset-governance';
import {
  isPrismaNotFoundError,
  isPrismaUniqueConstraintError,
} from '@api/common/prisma/prisma-error';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { trafficFilterFor } from '@api/common/ai/traffic-source';
import {
  ANNOTATION_GUIDELINE_VERSION,
  PRELABEL_LABELER,
  type AnnotationCorrectness,
  type AnnotationLabels,
  type PrelabelSuggestion,
} from './annotation-labels';
import {
  PRODUCTION_SAMPLE_CONVERSATIONS,
  buildCandidates,
  languageOf,
  normalizeIntent,
  productionWindow,
  seedForDate,
  stratifiedSelect,
  toTurnSamples,
  trafficOf,
  type SamplingMessage,
} from './production-sampling';
import {
  CALIBRATION_DATASET_NAME,
  CALIBRATION_SOURCE,
  calibrationExternalKey,
  canonicalJson,
  normalizePromotionExpectation,
} from './calibration';
import {
  DEFAULT_EVAL_EXPECTED_OUTPUT_SCHEMA,
  DEFAULT_EVAL_INPUT_SCHEMA,
} from './eval-schema';

export {
  ANNOTATION_GUIDELINE_VERSION,
  PRELABEL_LABELER,
  type AnnotationCorrectness,
  type AnnotationLabels,
  type PrelabelSuggestion,
};

export interface AnnotationRow {
  caseId: string;
  turn: number;
  conversationId?: string;
  /** 运行作用域下该会话所属运行；生产窗口样本为 null。 */
  runId?: string | null;
  /** 运行作用域下该会话对应的用例；生产窗口样本为 null。 */
  evalCaseId?: string | null;
  source?: string;
  language?: string;
  intent?: string;
  question: string;
  answer: string;
  status: 'pending' | 'done';
  labels: AnnotationLabels;
  labelerId: string;
  /** 当前展示的标签来自人工还是预标注；null 表示还没标注。 */
  labelSource: 'human' | 'prelabel' | null;
  confidence: number | null;
  guidelineVersion: string | null;
  /** 预标注建议单独保留，人工改判后仍可追溯。 */
  prelabel: PrelabelSuggestion | null;
  /** 该轮次已提升为校准样本时的样本锚点；未提升为 null。 */
  sample?: AnnotationSampleLink | null;
  updatedAt: string | null;
}

/** 标注行对应的校准样本锚点；已提升时附带冻结的期望要点。 */
export interface AnnotationSampleLink {
  caseId: string;
  externalKey: string;
  isDeleted: boolean;
  version: number;
  expect: Record<string, unknown>;
}

/** 提升成功后的稳定返回；重复提升返回同一样本并标记 created=false。 */
export interface CalibrationSamplePromotion {
  created: boolean;
  datasetId: string;
  caseId: string;
  externalKey: string;
  sourceConversationId: string;
  sourceTurn: number;
  expect: Record<string, unknown>;
  version: number;
}

/** 生产样本纳入哪些流量；默认值由环境决定（生产 real，其余 all）。 */
export type AnnotationTraffic = 'all' | 'real' | 'sim' | 'acceptance';

/**
 * 未显式选择流量时的默认口径：生产只看真实流量，本地/验收环境看全部。
 * 环境判断沿用仓库既有约定（`NODE_ENV === 'production'`）。
 */
export function defaultAnnotationTraffic(
  env: NodeJS.ProcessEnv = process.env,
): AnnotationTraffic {
  return env.NODE_ENV === 'production' ? 'real' : 'all';
}

export interface AnnotationQueueMeta {
  source: 'production' | 'run';
  /** 运行作用域对应的运行 ID；生产窗口路径为 null。 */
  runId?: string;
  /** 生产窗口结束日（UTC，exclusive），也是抽样 seed 来源。 */
  date?: string;
  windowStart?: string;
  windowEnd?: string;
  traffic?: AnnotationTraffic;
  sampledConversations?: number;
  /** 空队列时给出可读原因，页面仍是 200 空态。 */
  reason?: string;
}

export interface AnnotationQueueResult {
  rows: AnnotationRow[];
  total: number;
  done: number;
  meta: AnnotationQueueMeta;
}

interface QueueSample {
  caseId: string;
  turn: number;
  conversationId?: string;
  runId?: string | null;
  evalCaseId?: string | null;
  source?: string;
  language?: string;
  intent?: string;
  question: string;
  answer: string;
}

interface SavedAnnotation {
  caseId: string | null;
  conversationId?: string | null;
  turn: number;
  labelerId: string;
  correctness: string | null;
  comment: string;
  confidence: number | null;
  guidelineVersion: string;
  source: string;
  updatedAt: Date | null;
}

const EMPTY_LABELS: AnnotationLabels = {
  correctness: null,
  comment: '',
};

/** 标注目标：会话级或运行用例级；历史 worksheet 行不属于任何目标。 */
type AnnotationTarget =
  | { targetType: 'conversation'; conversationId: string }
  | { targetType: 'run_case'; runId: string; caseId: string };

interface AnnotationWriteData {
  correctness: AnnotationCorrectness;
  comment: string;
  guidelineVersion: string;
  source: 'human' | 'prelabel';
  confidence: number | null;
}

/** 演练会话标记，与离线抽样口径一致。 */
const DRILL_MARKERS = ['死信演练', '__CHAOS__'];

/** DB 行 → 队列里的标签视图。 */
function labelsOf(row: {
  correctness: string | null;
  comment: string;
}): AnnotationLabels {
  return {
    correctness: (row.correctness as AnnotationCorrectness) ?? null,
    comment: row.comment ?? '',
  };
}

/** 同一目标有多条人工标注时取最新一条；时间相同按标注者 ID 保证确定性。 */
function isLaterAnnotation(
  candidate: { updatedAt: Date | null; labelerId: string },
  current: { updatedAt: Date | null; labelerId: string },
): boolean {
  const candidateAt = candidate.updatedAt?.getTime() ?? 0;
  const currentAt = current.updatedAt?.getTime() ?? 0;
  if (candidateAt !== currentAt) return candidateAt > currentAt;
  return candidate.labelerId > current.labelerId;
}

/**
 * 样本行 + 已保存标注 → 队列行。
 *
 * 队列样本与数据库标注共用这一份合并逻辑，避免状态/预标注口径漂移。
 * 完成度是全局的：任意管理员标过即视为已完成，不按当前登录账号过滤。
 * 同一行有多人标注时展示最新一条，并回填实际标注者。
 */
function mergeAnnotationRows(
  samples: QueueSample[],
  saved: SavedAnnotation[],
  adminId: string,
): AnnotationRow[] {
  const humanByKey = new Map<string, SavedAnnotation>();
  const prelabelByKey = new Map<string, SavedAnnotation>();
  for (const row of saved) {
    const key = `${row.caseId ?? row.conversationId ?? ''}#${row.turn}`;
    if (row.labelerId === PRELABEL_LABELER || row.source === 'prelabel') {
      prelabelByKey.set(key, row);
      continue;
    }
    const current = humanByKey.get(key);
    if (!current || isLaterAnnotation(row, current)) {
      humanByKey.set(key, row);
    }
  }

  return samples.map((sample) => {
    const key = `${sample.caseId}#${sample.turn}`;
    const human = humanByKey.get(key);
    const prelabel = prelabelByKey.get(key);
    const current = human ?? prelabel;
    return {
      caseId: sample.caseId,
      turn: sample.turn,
      conversationId: sample.conversationId,
      runId: sample.runId ?? null,
      evalCaseId: sample.evalCaseId ?? null,
      source: sample.source,
      language: sample.language,
      intent: sample.intent,
      question: sample.question,
      answer: sample.answer,
      status: human?.correctness ? 'done' : 'pending',
      labels: current ? labelsOf(current) : EMPTY_LABELS,
      labelerId: human?.labelerId ?? adminId,
      labelSource: human ? 'human' : prelabel ? 'prelabel' : null,
      confidence: human ? human.confidence : (prelabel?.confidence ?? null),
      guidelineVersion:
        human?.guidelineVersion ?? prelabel?.guidelineVersion ?? null,
      prelabel: prelabel
        ? {
            correctness:
              (prelabel.correctness as AnnotationCorrectness) ?? null,
            confidence: prelabel.confidence ?? null,
            guidelineVersion: prelabel.guidelineVersion,
          }
        : null,
      updatedAt: current?.updatedAt?.toISOString() ?? null,
    };
  });
}

/**
 * 标注队列：样本一律从数据库生产会话派生，不读取本地工作表。
 * 标签落 `ai_eval_annotations`。
 *
 * 标注目标写成 `targetType`：会话标注记 `conversation` + `conversationId`，
 * 运行用例标注记 `run_case` + `runId/caseId`。唯一键保证同一目标、轮次与
 * 标注者只有一条。历史 worksheet 行 `targetType` 为空，不写也不读；
 * JSONL 只作为导出视图给离线 `annotate.py` 使用。
 */
@Injectable()
export class AnnotationQueueService {
  private readonly logger = new Logger(AnnotationQueueService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
  ) {}

  /**
   * 队列只从数据库派生。显式 `runId` 时只取该运行关联的会话；
   * 否则按生产窗口抽样。`traffic` 缺省时按环境取默认值：生产 `real`，
   * 本地/验收 `all`；显式传入则严格按传入值过滤。
   */
  async queue(
    adminId: string,
    status: 'pending' | 'done' | 'all' = 'all',
    options: { traffic?: AnnotationTraffic; runId?: string } = {},
  ): Promise<AnnotationQueueResult> {
    if (options.runId) {
      return this.queueFromRun(adminId, status, options.runId);
    }
    const traffic = options.traffic ?? defaultAnnotationTraffic();
    return this.queueFromProduction(adminId, status, traffic);
  }

  /**
   * 生产派生：固定 4 条样本查询 + 1 条标注查询，不随会话数增长。
   * 同一天窗口不移动、seed 来自窗口结束日，因此多实例/重复请求结果一致。
   */
  private async queueFromProduction(
    adminId: string,
    status: 'pending' | 'done' | 'all',
    traffic: AnnotationTraffic,
  ): Promise<AnnotationQueueResult> {
    const window = productionWindow();
    const meta: AnnotationQueueMeta = {
      source: 'production',
      date: window.date,
      windowStart: window.start.toISOString(),
      windowEnd: window.end.toISOString(),
      traffic,
    };

    try {
      const conversations = await this.prisma.conversation.findMany({
        where: {
          type: 'SUPPORT',
          createdAt: { gte: window.start, lt: window.end },
          ...(traffic !== 'all' ? trafficFilterFor(traffic) : {}),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, handlerId: true, aiMetadata: true },
      });

      if (conversations.length === 0) {
        return this.withStatus([], status, {
          ...meta,
          reason: '时间窗口内没有符合条件的会话',
        });
      }

      const context = await this.loadConversationContext(
        conversations.map((row) => row.id),
      );

      const candidates = buildCandidates({
        conversations: conversations.map((conversation) => ({
          id: conversation.id,
          handlerId: conversation.handlerId,
          aiMetadata: conversation.aiMetadata,
          messageCount:
            context.messageCountByConversation.get(conversation.id) ?? 0,
          firstUser: context.firstUserByConversation.get(conversation.id) ?? '',
        })),
        drillConversationIds: context.drillConversationIds,
        feedbackCounts: context.feedbackCounts,
        latestIntentByConversation: context.intentByConversation,
        traffic,
      });

      if (candidates.length === 0) {
        return this.withStatus([], status, {
          ...meta,
          reason: '窗口内没有通过过滤的会话',
        });
      }

      const selected = stratifiedSelect(candidates, {
        limit: PRODUCTION_SAMPLE_CONVERSATIONS,
        seed: seedForDate(window.date),
      });

      const samples: QueueSample[] = selected.flatMap((candidate) =>
        toTurnSamples(
          {
            conversationId: candidate.conversationId,
            source: candidate.source,
            language: candidate.language,
            intent: candidate.intent,
          },
          context.messagesByConversation.get(candidate.conversationId) ?? [],
        ).map((turn) => ({
          caseId: turn.conversationId,
          turn: turn.turn,
          conversationId: turn.conversationId,
          source: turn.source,
          language: turn.language,
          intent: turn.intent,
          question: turn.question,
          answer: turn.answer,
        })),
      );

      const rows = await this.loadAnnotationRows(samples, adminId);
      return this.withStatus(rows, status, {
        ...meta,
        sampledConversations: selected.length,
        ...(rows.length === 0
          ? { reason: '抽样会话中没有可标注的 AI 轮次' }
          : {}),
      });
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      this.logger.error(
        `[annotation-queue] production sampling failed: ${
          error instanceof Error ? error.stack : String(error)
        }`,
      );
      throw new ServiceUnavailableException('标注样本暂时不可用，请稍后重试');
    }
  }

  /**
   * 运行作用域：只取 `evalRunId` 关联的会话，按用例与创建时间稳定排序，
   * 不经过 7 天窗口、首问去重与 30 条上限。运行不存在 404；无关联会话
   * 返回 200 空集与原因，绝不回退到窗口抽样。
   */
  private async queueFromRun(
    adminId: string,
    status: 'pending' | 'done' | 'all',
    runId: string,
  ): Promise<AnnotationQueueResult> {
    const meta: AnnotationQueueMeta = { source: 'run', runId };
    try {
      const run = await this.prisma.aiEvalRun.findUnique({
        where: { id: runId },
        select: { id: true },
      });
      if (!run) throw new NotFoundException('Eval run not found');

      const conversations = await this.prisma.conversation.findMany({
        where: { evalRunId: runId },
        orderBy: [{ evalCaseId: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          handlerId: true,
          aiMetadata: true,
          evalCaseId: true,
        },
      });

      if (conversations.length === 0) {
        return this.withStatus([], status, {
          ...meta,
          sampledConversations: 0,
          reason: '该运行没有关联会话',
        });
      }

      const context = await this.loadConversationContext(
        conversations.map((row) => row.id),
      );
      const evalCaseById = new Map(
        conversations.map((row) => [row.id, row.evalCaseId]),
      );

      // 显式选择运行即忽略 traffic 过滤；每行仍按 aiMetadata 输出真实来源。
      const samples: QueueSample[] = conversations.flatMap((conversation) => {
        const firstUser =
          context.firstUserByConversation.get(conversation.id) ?? '';
        return toTurnSamples(
          {
            conversationId: conversation.id,
            source: trafficOf(conversation.aiMetadata),
            language: languageOf(firstUser),
            intent: normalizeIntent(
              context.intentByConversation.get(conversation.id),
            ),
          },
          context.messagesByConversation.get(conversation.id) ?? [],
        ).map((turn) => ({
          caseId: turn.conversationId,
          turn: turn.turn,
          conversationId: turn.conversationId,
          runId,
          evalCaseId: evalCaseById.get(conversation.id) ?? null,
          source: turn.source,
          language: turn.language,
          intent: turn.intent,
          question: turn.question,
          answer: turn.answer,
        }));
      });

      const rows = await this.loadAnnotationRows(samples, adminId);
      return this.withStatus(rows, status, {
        ...meta,
        sampledConversations: conversations.length,
        ...(rows.length === 0
          ? { reason: '该运行的会话中没有可标注的 AI 轮次' }
          : {}),
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(
        `[annotation-queue] run scope failed for ${runId}: ${
          error instanceof Error ? error.stack : String(error)
        }`,
      );
      throw new ServiceUnavailableException('标注样本暂时不可用，请稍后重试');
    }
  }

  /**
   * 消息/反馈/轨迹查询与索引：生产抽样与运行作用域共用，避免两套口径。
   */
  private async loadConversationContext(conversationIds: string[]): Promise<{
    messagesByConversation: Map<string, SamplingMessage[]>;
    messageCountByConversation: Map<string, number>;
    firstUserByConversation: Map<string, string>;
    drillConversationIds: Set<string>;
    feedbackCounts: Map<string, number>;
    intentByConversation: Map<string, string>;
  }> {
    const [messages, feedbackRows, traces] = await Promise.all([
      this.prisma.chatMessage.findMany({
        where: { conversationId: { in: conversationIds } },
        orderBy: { seqId: 'asc' },
        select: {
          id: true,
          conversationId: true,
          source: true,
          content: true,
          createdAt: true,
          triggerMessageId: true,
          meta: true,
          isRecalled: true,
        },
      }),
      this.prisma.aiAnswerFeedback.groupBy({
        by: ['conversationId'],
        where: { conversationId: { in: conversationIds } },
        _count: { _all: true },
      }),
      this.prisma.aiTrace.findMany({
        where: { conversationId: { in: conversationIds } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { conversationId: true, intent: true },
      }),
    ]);

    const messagesByConversation = new Map<string, SamplingMessage[]>();
    const messageCountByConversation = new Map<string, number>();
    const firstUserByConversation = new Map<string, string>();
    const drillConversationIds = new Set<string>();
    for (const message of messages) {
      const bucket = messagesByConversation.get(message.conversationId) ?? [];
      bucket.push(message);
      messagesByConversation.set(message.conversationId, bucket);
      messageCountByConversation.set(
        message.conversationId,
        (messageCountByConversation.get(message.conversationId) ?? 0) + 1,
      );
      if (
        message.source === 'user' &&
        !firstUserByConversation.has(message.conversationId)
      ) {
        firstUserByConversation.set(
          message.conversationId,
          message.content ?? '',
        );
      }
      if (
        message.content &&
        DRILL_MARKERS.some((marker) => message.content!.includes(marker))
      ) {
        drillConversationIds.add(message.conversationId);
      }
    }

    const feedbackCounts = new Map(
      feedbackRows.map((row) => [row.conversationId, row._count._all]),
    );
    const intentByConversation = new Map<string, string>();
    for (const trace of traces) {
      if (!intentByConversation.has(trace.conversationId) && trace.intent) {
        intentByConversation.set(trace.conversationId, trace.intent);
      }
    }

    return {
      messagesByConversation,
      messageCountByConversation,
      firstUserByConversation,
      drillConversationIds,
      feedbackCounts,
      intentByConversation,
    };
  }

  /** 样本 → 队列行；只读会话目标，历史 worksheet 行自然排除。 */
  private async loadAnnotationRows(
    samples: QueueSample[],
    adminId: string,
  ): Promise<AnnotationRow[]> {
    if (samples.length === 0) return [];
    const conversationIds = [
      ...new Set(
        samples
          .map((sample) => sample.conversationId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    // 不按标注者过滤：完成度是运行/窗口级的，多人都能看到彼此的标注。
    const saved =
      conversationIds.length === 0
        ? []
        : await this.prisma.aiEvalAnnotation.findMany({
            where: {
              targetType: 'conversation',
              conversationId: { in: conversationIds },
            },
            orderBy: [{ conversationId: 'asc' }, { turn: 'asc' }],
          });
    return this.attachSampleLinks(mergeAnnotationRows(samples, saved, adminId));
  }

  /**
   * 标注行 → 校准样本锚点。整页只做一次批量查询，避免逐行往返；
   * 未提升的行显式返回 null，页面据此区分「未提升 / 已提升」。
   */
  private async attachSampleLinks(
    rows: AnnotationRow[],
  ): Promise<AnnotationRow[]> {
    const externalKeys = [
      ...new Set(
        rows
          .filter((row) => row.conversationId)
          .map((row) =>
            calibrationExternalKey(row.conversationId as string, row.turn),
          ),
      ),
    ];
    if (externalKeys.length === 0) return rows;

    const dataset = await this.prisma.aiEvalDataset.findUnique({
      where: { name: CALIBRATION_DATASET_NAME },
      select: { id: true },
    });
    if (!dataset) {
      return rows.map((row) => ({ ...row, sample: null }));
    }

    const samples = await this.prisma.aiEvalCase.findMany({
      where: { datasetId: dataset.id, externalKey: { in: externalKeys } },
      select: {
        id: true,
        externalKey: true,
        isDeleted: true,
        version: true,
        expect: true,
      },
    });
    const byKey = new Map(
      samples.map((sample) => [
        sample.externalKey as string,
        {
          caseId: sample.id,
          externalKey: sample.externalKey as string,
          isDeleted: sample.isDeleted,
          version: sample.version,
          expect: (sample.expect ?? {}) as Record<string, unknown>,
        },
      ]),
    );

    return rows.map((row) => ({
      ...row,
      sample: row.conversationId
        ? (byKey.get(calibrationExternalKey(row.conversationId, row.turn)) ??
          null)
        : null,
    }));
  }

  private withStatus(
    rows: AnnotationRow[],
    status: 'pending' | 'done' | 'all',
    meta: AnnotationQueueMeta,
  ): AnnotationQueueResult {
    const done = rows.filter((row) => row.status === 'done').length;
    return {
      rows:
        status === 'all' ? rows : rows.filter((row) => row.status === status),
      total: rows.length,
      done,
      meta,
    };
  }

  /** 标注目标：会话或运行用例；历史 worksheet 行两种都不是，不再参与读写。 */
  private whereOf(
    target: AnnotationTarget,
    turn: number,
    labelerId: string,
  ): Prisma.AiEvalAnnotationWhereUniqueInput {
    return target.targetType === 'conversation'
      ? {
          targetType_conversationId_turn_labelerId: {
            targetType: 'conversation',
            conversationId: target.conversationId,
            turn,
            labelerId,
          },
        }
      : {
          runId_caseId_turn_labelerId: {
            runId: target.runId,
            caseId: target.caseId,
            turn,
            labelerId,
          },
        };
  }

  private createOf(
    target: AnnotationTarget,
    turn: number,
    labelerId: string,
    data: AnnotationWriteData,
  ): Prisma.AiEvalAnnotationUncheckedCreateInput {
    return target.targetType === 'conversation'
      ? {
          targetType: 'conversation',
          conversationId: target.conversationId,
          runId: null,
          caseId: null,
          turn,
          labelerId,
          ...data,
        }
      : {
          targetType: 'run_case',
          runId: target.runId,
          caseId: target.caseId,
          conversationId: null,
          turn,
          labelerId,
          ...data,
        };
  }

  private targetLabel(target: AnnotationTarget, turn: number): string {
    return target.targetType === 'conversation'
      ? `${target.conversationId}#${turn}`
      : `${target.caseId}#${turn}`;
  }

  /** 并发写同一行时 upsert 可能报唯一键冲突，退回 update，不把 500 抛给标注者。 */
  private async writeAnnotation(
    params: {
      target: AnnotationTarget;
      turn: number;
      labelerId: string;
      data: AnnotationWriteData;
    },
    audit?: { actorId: string },
  ) {
    const where = this.whereOf(params.target, params.turn, params.labelerId);
    // 审计要能回答「这次改了哪条、从什么改成什么」，先取旧值。
    const previous = audit
      ? await this.prisma.aiEvalAnnotation.findUnique({ where })
      : null;

    const saved = await this.writeAnnotationRow(
      where,
      this.createOf(params.target, params.turn, params.labelerId, params.data),
      params.data,
    );

    if (audit) {
      await this.auditLog.record({
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.ANNOTATION_SAVE,
        target: this.targetLabel(params.target, params.turn),
        from: previous
          ? `correctness=${previous.correctness ?? '-'}`
          : 'unannotated',
        to: `correctness=${saved.correctness ?? '-'}`,
        actorId: audit.actorId,
      });
    }

    return saved;
  }

  private async writeAnnotationRow(
    where: Prisma.AiEvalAnnotationWhereUniqueInput,
    create: Prisma.AiEvalAnnotationUncheckedCreateInput,
    data: AnnotationWriteData,
  ) {
    try {
      return await this.prisma.aiEvalAnnotation.upsert({
        where,
        create,
        update: data,
      });
    } catch (error) {
      if (!isPrismaUniqueConstraintError(error)) throw error;
      this.logger.warn(
        `[annotation-queue] unique conflict on ${JSON.stringify(where)}, retrying as update`,
      );
      return this.prisma.aiEvalAnnotation.update({
        where,
        data,
      });
    }
  }

  /**
   * 清空标签 = 撤销标注：删除该标注者的行，不保留空行。
   * 并发下另一请求已删除时按成功处理；返回删除前的行用于回显。
   */
  private async revokeAnnotation(
    target: AnnotationTarget,
    turn: number,
    labelerId: string,
    audit: { actorId: string; action?: string },
  ) {
    const where = this.whereOf(target, turn, labelerId);
    const previous = await this.prisma.aiEvalAnnotation.findUnique({
      where,
    });
    try {
      await this.prisma.aiEvalAnnotation.delete({ where });
    } catch (error) {
      if (!isPrismaNotFoundError(error)) throw error;
    }
    if (previous) {
      await this.auditLog.record({
        module: AUDIT_MODULE.EVAL,
        action: audit.action ?? AUDIT_ACTION.ANNOTATION_SAVE,
        target: this.targetLabel(target, turn),
        from: `correctness=${previous.correctness ?? '-'}`,
        to: 'correctness=-',
        actorId: audit.actorId,
      });
    }
    // 返回撤销后的视图（pending），而不是删除前的 done。
    return previous
      ? { ...previous, correctness: null, comment: '', updatedAt: new Date() }
      : null;
  }

  /**
   * 显式撤销标注：删除当前管理员在该轮次的行，幂等返回待标注行。
   * 与 PATCH 清空标签共用删除语义，但审计动作单列 annotation-delete。
   */
  async revoke(
    adminId: string,
    conversationId: string,
    turn: number,
  ): Promise<AnnotationRow> {
    const sample = await this.findProductionTurn(conversationId, turn);
    if (!sample) throw new NotFoundException('Annotation row not found');

    const target: AnnotationTarget = {
      targetType: 'conversation',
      conversationId,
    };
    const saved = (await this.revokeAnnotation(target, turn, adminId, {
      actorId: adminId,
      action: AUDIT_ACTION.ANNOTATION_DELETE,
    })) ?? {
      correctness: null,
      comment: '',
      confidence: null,
      guidelineVersion: ANNOTATION_GUIDELINE_VERSION,
      updatedAt: new Date(),
    };

    return this.rowFromSave(adminId, sample, saved);
  }

  /** 保存一律写会话作用域；工作表不再参与写入。 */
  async save(
    adminId: string,
    caseId: string,
    turn: number,
    labels: AnnotationLabels,
    options: { guidelineVersion?: string } = {},
  ): Promise<AnnotationRow> {
    return this.saveToProduction(
      adminId,
      caseId,
      turn,
      labels,
      options.guidelineVersion,
    );
  }

  /**
   * 生产标注按会话作用域落库：保存时按会话重查消息、重跑配对，
   * 轮次不存在（或已不是可标注的 AI 轮次）→ 404，避免写错作用域。
   * 不依赖队列时间窗口，跨天仍可保存。
   */
  private async saveToProduction(
    adminId: string,
    conversationId: string,
    turn: number,
    labels: AnnotationLabels,
    guidelineVersion?: string,
  ): Promise<AnnotationRow> {
    const sample = await this.findProductionTurn(conversationId, turn);
    if (!sample) throw new NotFoundException('Annotation row not found');

    const target: AnnotationTarget = {
      targetType: 'conversation',
      conversationId,
    };
    const data: AnnotationWriteData = {
      correctness: labels.correctness ?? null,
      comment: labels.comment ?? '',
      guidelineVersion: guidelineVersion ?? ANNOTATION_GUIDELINE_VERSION,
      source: 'human',
      confidence: null,
    };

    // 清空标签即撤销：删掉该标注者的行，不保留空行。
    const saved = labels.correctness
      ? await this.writeAnnotation(
          { target, turn, labelerId: adminId, data },
          { actorId: adminId },
        )
      : ((await this.revokeAnnotation(target, turn, adminId, {
          actorId: adminId,
        })) ?? {
          correctness: null,
          comment: '',
          confidence: null,
          guidelineVersion: data.guidelineVersion,
          updatedAt: new Date(),
        });

    return this.rowFromSave(adminId, sample, saved);
  }

  /**
   * 把一轮生产会话提升为校准样本。
   *
   * 样本沿用 `AiEvalCase`：提升时冻结该轮问答，要求人工至少补一条期望，
   * 并以 `(datasetId, externalKey)` 保证同一会话同一轮次幂等。重复提升
   * 只有期望完全一致才返回原样本；期望不同以 409 拒绝，绝不静默覆盖。
   */
  async promoteConversationTurn(
    adminId: string,
    input: {
      conversationId: string;
      turn: number;
      expect: unknown;
    },
  ): Promise<CalibrationSamplePromotion> {
    const sample = await this.findProductionTurn(
      input.conversationId,
      input.turn,
    );
    if (!sample) throw new NotFoundException('Annotation row not found');

    const expect = normalizePromotionExpectation(input.expect);
    if (!expect) {
      throw new BadRequestException('提升为校准样本需要至少一条期望要点');
    }

    const datasetId = await this.ensureCalibrationDataset(adminId);
    const externalKey = calibrationExternalKey(
      input.conversationId,
      input.turn,
    );
    const expectedCanonical = canonicalJson(expect);

    try {
      return await this.prisma.$transaction(async (tx) => {
        // 同一来源的并发提升串行化；唯一键仍作为最后一道兜底。
        await tx.$queryRawUnsafe(
          'SELECT pg_advisory_xact_lock(hashtext($1))::text',
          `eval-promotion:${datasetId}:${externalKey}`,
        );

        const existing = await tx.aiEvalCase.findUnique({
          where: {
            datasetId_externalKey: { datasetId, externalKey },
          },
        });
        if (existing) {
          return this.promotionResultOf(
            existing,
            expect,
            expectedCanonical,
            externalKey,
          );
        }

        const created = await tx.aiEvalCase.create({
          data: {
            datasetId,
            externalKey,
            question: sample.question,
            answer: sample.answer,
            expect: expect as Prisma.InputJsonValue,
            expected: Prisma.JsonNull,
            expectedAnswer: null,
            metadata: Prisma.JsonNull,
            tags: [],
            source: CALIBRATION_SOURCE,
            sourceConversationId: input.conversationId,
            sourceTurn: input.turn,
          },
        });
        await tx.aiEvalCaseVersion.create({
          data: {
            caseId: created.id,
            version: created.version,
            question: created.question,
            answer: created.answer,
            expect: created.expect as Prisma.InputJsonValue,
            tags: (created.tags ?? Prisma.JsonNull) as Prisma.InputJsonValue,
            expected: Prisma.JsonNull,
            expectedAnswer: null,
            metadata: Prisma.JsonNull,
            validFrom: created.createdAt,
          },
        });
        await this.auditLog.recordTx(tx, {
          module: AUDIT_MODULE.EVAL,
          action: AUDIT_ACTION.ANNOTATION_SAVE,
          target: `${input.conversationId}#${input.turn}`,
          from: 'unpromoted',
          to: `sample=${created.id}`,
          actorId: adminId,
        });

        return {
          created: true,
          datasetId,
          caseId: created.id,
          externalKey,
          sourceConversationId: input.conversationId,
          sourceTurn: input.turn,
          expect,
          version: created.version,
        };
      });
    } catch (error) {
      if (!isPrismaUniqueConstraintError(error)) throw error;
      // 并发请求同时通过查重时，唯一键只允许一个成功；另一方重读后
      // 按同一套幂等规则返回原样本或 409，不把 500 抛给管理员。
      const existing = await this.prisma.aiEvalCase.findUnique({
        where: { datasetId_externalKey: { datasetId, externalKey } },
      });
      if (!existing) throw error;
      return this.promotionResultOf(
        existing,
        expect,
        expectedCanonical,
        externalKey,
      );
    }
  }

  /** 首次创建校准数据集；并发首次创建撞唯一键时重读，不返回 500。 */
  private async ensureCalibrationDataset(createdBy: string): Promise<string> {
    const existing = await this.prisma.aiEvalDataset.findUnique({
      where: { name: CALIBRATION_DATASET_NAME },
      select: { id: true, metadata: true },
    });
    if (existing) {
      if (isDatasetFrozen((existing as { metadata?: unknown }).metadata)) {
        throw new BadRequestException(
          '校准数据集已冻结（只读），不能提升会话样本',
        );
      }
      return existing.id;
    }

    try {
      const created = await this.prisma.aiEvalDataset.create({
        data: {
          name: CALIBRATION_DATASET_NAME,
          description:
            '从生产会话提升的校准样本；只用于评估判官口径，不进入质量指标。',
          inputSchema:
            DEFAULT_EVAL_INPUT_SCHEMA as unknown as Prisma.InputJsonValue,
          expectedOutputSchema:
            DEFAULT_EVAL_EXPECTED_OUTPUT_SCHEMA as unknown as Prisma.InputJsonValue,
          createdBy,
        },
        select: { id: true },
      });
      return created.id;
    } catch (error) {
      if (!isPrismaUniqueConstraintError(error)) throw error;
      const raced = await this.prisma.aiEvalDataset.findUnique({
        where: { name: CALIBRATION_DATASET_NAME },
        select: { id: true },
      });
      if (!raced) throw error;
      return raced.id;
    }
  }

  /** 已有样本：已下架或期望不一致都显式失败；同期望返回原样本。 */
  private promotionResultOf(
    existing: {
      id: string;
      datasetId: string;
      externalKey: string | null;
      expect: Prisma.JsonValue;
      version: number;
      sourceConversationId: string | null;
      sourceTurn: number | null;
      isDeleted: boolean;
    },
    expect: Record<string, unknown>,
    expectedCanonical: string,
    externalKey: string,
  ): CalibrationSamplePromotion {
    if (existing.isDeleted) {
      throw new ConflictException({
        message: '该轮次已提升为校准样本，但样本已下架，未自动恢复',
        caseId: existing.id,
        externalKey,
      });
    }
    if (canonicalJson(existing.expect) !== expectedCanonical) {
      throw new ConflictException({
        message: '该轮次已提升为校准样本且期望不同，未覆盖原样本',
        caseId: existing.id,
        externalKey,
      });
    }
    return {
      created: false,
      datasetId: existing.datasetId,
      caseId: existing.id,
      externalKey,
      sourceConversationId: existing.sourceConversationId ?? '',
      sourceTurn: existing.sourceTurn ?? 0,
      expect,
      version: existing.version,
    };
  }

  private rowFromSave(
    adminId: string,
    sample: QueueSample,
    saved: {
      correctness: string | null;
      comment: string;
      confidence: number | null;
      guidelineVersion: string;
      updatedAt: Date | null;
    },
  ): AnnotationRow {
    return {
      caseId: sample.caseId,
      turn: sample.turn,
      conversationId: sample.conversationId,
      source: sample.source,
      language: sample.language,
      intent: sample.intent,
      question: sample.question,
      answer: sample.answer,
      status: saved.correctness ? 'done' : 'pending',
      labels: labelsOf(saved),
      labelerId: adminId,
      labelSource: 'human',
      confidence: saved.confidence ?? null,
      guidelineVersion: saved.guidelineVersion,
      prelabel: null,
      updatedAt: saved.updatedAt?.toISOString() ?? null,
    };
  }

  /** 按会话重派生轮次；只认当前样本口径（最多 2 轮、有 AI 回复）。 */
  private async findProductionTurn(
    conversationId: string,
    turn: number,
  ): Promise<QueueSample | null> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { id: true, aiMetadata: true },
    });
    if (!conversation) return null;

    const [messages, trace] = await Promise.all([
      this.prisma.chatMessage.findMany({
        where: { conversationId },
        orderBy: { seqId: 'asc' },
        select: {
          id: true,
          source: true,
          content: true,
          createdAt: true,
          triggerMessageId: true,
          meta: true,
          isRecalled: true,
        },
      }),
      this.prisma.aiTrace.findFirst({
        where: { conversationId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { intent: true },
      }),
    ]);

    const firstUser =
      messages.find((message) => message.source === 'user')?.content ?? '';
    const samples = toTurnSamples(
      {
        conversationId,
        source: trafficOf(conversation.aiMetadata),
        language: languageOf(firstUser),
        intent: normalizeIntent(trace?.intent),
      },
      messages,
    );
    const sample = samples.find((item) => item.turn === turn);
    if (!sample) return null;

    return {
      caseId: conversationId,
      turn: sample.turn,
      conversationId,
      source: sample.source,
      language: sample.language,
      intent: sample.intent,
      question: sample.question,
      answer: sample.answer,
    };
  }

  /**
   * 预标注落库：固定标注者 `prelabel`，带来源与置信度；
   * 人工另存一条，两者并存，改判后可对比。
   */
  async savePrelabel(input: {
    runId: string;
    caseId: string;
    turn: number;
    correctness: AnnotationCorrectness;
    confidence: number | null;
    guidelineVersion?: string;
  }): Promise<void> {
    await this.writeAnnotation({
      target: {
        targetType: 'run_case',
        runId: input.runId,
        caseId: input.caseId,
      },
      turn: input.turn,
      labelerId: PRELABEL_LABELER,
      data: {
        correctness: input.correctness ?? null,
        comment: '',
        guidelineVersion:
          input.guidelineVersion ?? ANNOTATION_GUIDELINE_VERSION,
        source: 'prelabel',
        confidence: input.confidence,
      },
    });
  }

  /** JSONL 仅导出数据库已标注集，字段与离线 `annotate.py` 保持兼容。 */
  async exportJsonl(adminId: string): Promise<string> {
    return this.exportProductionJsonl(adminId);
  }

  /**
   * 生产导出读全部会话目标已标注行，再按会话重派生问答；
   * 不受当前 7 天窗口限制，旧标注不会因窗口滑动从导出里消失。
   */
  private async exportProductionJsonl(adminId: string): Promise<string> {
    const annotations = await this.prisma.aiEvalAnnotation.findMany({
      where: {
        // 只导出会话目标；运行级标注仍走各自运行导出，历史 worksheet 行排除。
        targetType: 'conversation',
        labelerId: adminId,
        correctness: { not: null },
      },
      orderBy: [{ conversationId: 'asc' }, { turn: 'asc' }],
    });
    if (annotations.length === 0) return '';

    const conversationIds = [
      ...new Set(
        annotations
          .map((row) => row.conversationId ?? row.caseId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const conversations = await this.prisma.conversation.findMany({
      where: { id: { in: conversationIds } },
      select: { id: true, aiMetadata: true },
    });
    const conversationById = new Map(conversations.map((row) => [row.id, row]));
    const messages = await this.prisma.chatMessage.findMany({
      where: { conversationId: { in: conversationIds } },
      orderBy: { seqId: 'asc' },
      select: {
        id: true,
        conversationId: true,
        source: true,
        content: true,
        createdAt: true,
        triggerMessageId: true,
        meta: true,
        isRecalled: true,
      },
    });
    const messagesByConversation = new Map<string, SamplingMessage[]>();
    for (const message of messages) {
      const bucket = messagesByConversation.get(message.conversationId) ?? [];
      bucket.push(message);
      messagesByConversation.set(message.conversationId, bucket);
    }
    const traces = await this.prisma.aiTrace.findMany({
      where: { conversationId: { in: conversationIds } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { conversationId: true, intent: true },
    });
    const intentByConversation = new Map<string, string>();
    for (const trace of traces) {
      if (!intentByConversation.has(trace.conversationId) && trace.intent) {
        intentByConversation.set(trace.conversationId, trace.intent);
      }
    }

    const rows: AnnotationRow[] = [];
    for (const annotation of annotations) {
      const conversationId = annotation.conversationId ?? annotation.caseId;
      if (!conversationId) continue;
      const conversation = conversationById.get(conversationId);
      if (!conversation) continue;
      const conversationMessages =
        messagesByConversation.get(conversationId) ?? [];
      const firstUser =
        conversationMessages.find((message) => message.source === 'user')
          ?.content ?? '';
      const samples = toTurnSamples(
        {
          conversationId,
          source: trafficOf(conversation.aiMetadata),
          language: languageOf(firstUser),
          intent: normalizeIntent(intentByConversation.get(conversationId)),
        },
        conversationMessages,
        { maxTurns: Number.MAX_SAFE_INTEGER },
      );
      const sample = samples.find((item) => item.turn === annotation.turn);
      if (!sample) continue;
      rows.push({
        caseId: conversationId,
        turn: annotation.turn,
        conversationId,
        source: sample.source,
        language: sample.language,
        intent: sample.intent,
        question: sample.question,
        answer: sample.answer,
        status: 'done',
        labels: labelsOf(annotation),
        labelerId: adminId,
        labelSource: 'human',
        confidence: annotation.confidence ?? null,
        guidelineVersion: annotation.guidelineVersion,
        prelabel: null,
        updatedAt: annotation.updatedAt?.toISOString() ?? null,
      });
    }

    return this.serializeRows(rows, adminId);
  }

  private serializeRows(rows: AnnotationRow[], adminId: string): string {
    const lines = rows.map((row) =>
      JSON.stringify({
        caseId: row.caseId,
        conversationId: row.conversationId,
        turn: row.turn,
        source: row.source,
        language: row.language,
        intent: row.intent,
        question: row.question,
        answer: row.answer,
        labels: {
          correctness: row.labels.correctness,
          helpfulness: null,
          tone_safety: null,
          comment: row.labels.comment,
        },
        annotator: adminId,
        labelSource: row.labelSource,
        confidence: row.confidence,
        guidelineVersion: row.guidelineVersion,
        updatedAt: row.updatedAt,
      }),
    );
    return lines.length > 0 ? `${lines.join('\n')}\n` : '';
  }
}
