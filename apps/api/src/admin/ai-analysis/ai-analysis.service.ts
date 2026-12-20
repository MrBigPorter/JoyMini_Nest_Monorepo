import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { RedisLockService } from '@api/common/redis/redis-lock.service';
import { redactPiiText } from '@api/common/utils/pii-redaction';
import { AiEvalDatasetService } from '@api/admin/ai-eval/ai-eval-dataset.service';
import { AiService } from '@api/common/ai/ai.service';
import {
  trafficKindOf,
  type TrafficSource,
} from '@api/common/ai/traffic-source';
import {
  classifyIntent,
  isRetrievalAttempted,
  type IntentClass,
} from './intent-class';
import {
  AuditLogService,
  type AuditRecordParams,
} from '@api/common/audit/audit-log.service';
import {
  AUDIT_ACTION,
  AUDIT_MODULE,
} from '@api/common/audit/audit-log.constants';

export type TrafficScope = 'business' | 'acceptance' | 'all';
export const TRAFFIC_SCOPE_VALUES: readonly TrafficScope[] = [
  'business',
  'acceptance',
  'all',
];
export const DEFAULT_TRAFFIC_SCOPE: TrafficScope = 'business';

/** 统一解析流量范围：缺省为 business，非法值返回 400。 */
export function parseTrafficScope(value?: string | null): TrafficScope {
  if (value === undefined || value === null || value.trim() === '') {
    return DEFAULT_TRAFFIC_SCOPE;
  }
  const trimmed = value.trim();
  if ((TRAFFIC_SCOPE_VALUES as readonly string[]).includes(trimmed)) {
    return trimmed as TrafficScope;
  }
  throw new BadRequestException(
    'trafficScope must be business, acceptance, or all',
  );
}

export type ProblemEventType =
  | 'EXPLICIT_NEGATIVE'
  | 'SERVICE_ERROR'
  | 'ZERO_HIT'
  | 'REPEATED_QUESTION'
  | 'USER_ABANDONED'
  | 'UNEXPECTED_TRANSFER'
  | 'EVAL_UNSOLVED'
  | 'SECURITY_HIT';

interface EventDraft {
  occurredAt: Date;
  type: ProblemEventType;
  severity: number;
  confidence: number;
  source: string;
  sourceId: string;
  conversationId?: string | null;
  messageId?: string | null;
  traceId?: string | null;
  intent?: string | null;
  domain?: string | null;
  failureKind?: string | null;
  metadata?: Record<string, unknown> | null;
}

interface MetricDraft {
  metric: string;
  dimension: 'ALL' | 'INTENT' | 'INTENT_CLASS';
  dimensionValue: string;
  numerator: number;
  denominator: number;
}

/** 本窗口解析出的验收流量与排除计数。 */
interface AcceptanceResolution {
  conversationIds: Set<string>;
  traces: number;
  conversations: number;
}

/** 零命中按意图类拆分的分子/分母桶（只统计实际尝试检索的 trace）。 */
interface IntentClassStats {
  ragByClass: Record<IntentClass, number>;
  zeroByClass: Record<IntentClass, number>;
}

/** 窗口内会话的流量分类解析结果。 */
interface TrafficResolution {
  kinds: Map<string, TrafficSource>;
}

interface TrafficCounts {
  real: number;
  sim: number;
  acceptance: number;
}

interface ScopeCounts {
  trafficScope: TrafficScope;
  included: {
    events: number;
    traces: number;
    conversations: number;
    byTraffic: TrafficCounts;
  };
  excluded: {
    events: number;
    draftsFiltered: number;
    traces: number;
    conversations: number;
    byTraffic: TrafficCounts;
  };
}

interface CollectedEvents {
  events: EventDraft[];
  acceptance: AcceptanceResolution;
  traffic: TrafficResolution;
  intentClass: IntentClassStats;
  excludedEvents: number;
  scopeCounts: ScopeCounts;
}

interface ClusterInputEvent {
  key: string;
  type: string;
  intent?: string | null;
  domain?: string | null;
  severity: number;
  occurredAt: Date;
  metadata?: unknown;
}

interface SignatureClusterPlan {
  signature: string;
  representativeText: string;
  severity: number;
  intent?: string;
  domain?: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  suggestedCause: string;
  embedding: number[] | null;
  eventKeys: string[];
}

interface ExistingClusterTarget {
  severity: number;
  lastSeenAt: Date;
  eventKeys: string[];
}

interface ClusterPlan {
  trafficScope: TrafficScope;
  groupCount: number;
  existingTargets: Map<string, ExistingClusterTarget>;
  signatureClusters: SignatureClusterPlan[];
}

const ACCEPTANCE_EXCLUDED_REASON = 'acceptance_traffic_excluded';

function emptyTrafficCounts(): TrafficCounts {
  return { real: 0, sim: 0, acceptance: 0 };
}

function eventKey(event: { type: string; sourceId: string }): string {
  return `${event.type}\u0000${event.sourceId}`;
}

/** pgvector 余弦距离（0~2）；向量异常时返回 Infinity 防止误合并。 */
function cosineDistance(a: number[], b: number[]): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return Number.POSITIVE_INFINITY;
  return 1 - dot / Math.sqrt(normA * normB);
}

@Injectable()
export class AiAnalysisService {
  private readonly logger = new Logger(AiAnalysisService.name);

  /** 与 document_chunks / intent_examples 保持一致的 embedding 维度。 */
  private static readonly CLUSTER_EMBEDDING_DIM = 1024;

  constructor(
    private readonly prisma: PrismaService,
    private readonly locks: RedisLockService,
    private readonly evalDatasets: AiEvalDatasetService,
    private readonly aiService: AiService,
    private readonly audit: AuditLogService,
  ) {}

  /** 手动/定时跑一个 UTC 日窗口；幂等，可重跑覆盖同一窗口同一范围。 */
  async runWindow(
    date?: string,
    createdBy?: string,
    trafficScopeInput?: string | TrafficScope,
  ) {
    const trafficScope = parseTrafficScope(trafficScopeInput);
    const window = this.resolveWindow(date);
    try {
      return await this.locks.runWithLock(
        `ai:analysis:${window.start.toISOString()}:${trafficScope}`,
        30 * 60 * 1000,
        () => this.executeWindow(window, createdBy, trafficScope),
        true,
      );
    } catch (err: any) {
      if (String(err?.message ?? '').startsWith('Lock busy')) {
        throw new ConflictException('Another analysis run is in progress');
      }
      throw err;
    }
  }

  private async executeWindow(
    window: { start: Date; end: Date },
    createdBy: string | undefined,
    trafficScope: TrafficScope,
  ) {
    const run = await this.prisma.aiAnalysisRun.upsert({
      where: {
        jobType_windowStart_trafficScope: {
          jobType: 'EVENT_BUILD',
          windowStart: window.start,
          trafficScope,
        },
      },
      create: {
        jobType: 'EVENT_BUILD',
        windowStart: window.start,
        windowEnd: window.end,
        trafficScope,
        status: 'RUNNING',
        metadata: { createdBy: createdBy ?? null, trafficScope },
      },
      update: {
        status: 'RUNNING',
        startedAt: new Date(),
        finishedAt: null,
        error: null,
        processed: 0,
        createdEvents: 0,
      },
    });

    try {
      // 先算后写：采集、embedding/最近邻查询与指标分母都在事务外完成。
      const collected = await this.collectEvents(
        window.start,
        window.end,
        trafficScope,
      );
      const clusterInputs: ClusterInputEvent[] = collected.events.map(
        (event) => ({
          key: eventKey(event),
          type: event.type,
          intent: event.intent,
          domain: event.domain,
          severity: event.severity,
          occurredAt: event.occurredAt,
          metadata: event.metadata,
        }),
      );
      const clusterPlan = await this.computeClusterPlan(
        clusterInputs,
        trafficScope,
      );
      const metrics = await this.collectMetrics(
        window.start,
        window.end,
        collected.events,
        collected.acceptance,
        collected.intentClass,
        trafficScope,
      );

      let deletedTrafficEvents = 0;
      await this.prisma.$transaction(
        async (tx) => {
          const persisted = await this.reconcileEventsInTx(
            tx,
            window.start,
            trafficScope,
            collected.events,
            collected.acceptance,
            collected.traffic,
          );
          deletedTrafficEvents = persisted.deletedTrafficEvents;
          const touched = new Set<string>(persisted.affectedClusters);
          await this.applyClusterPlanInTx(
            tx,
            clusterPlan,
            persisted.eventIds,
            window.start,
            touched,
          );
          await this.persistMetricsInTx(
            tx,
            window.start,
            trafficScope,
            metrics,
          );
          if (trafficScope === 'business') {
            await this.evaluateAlerts(window.start, metrics, tx, trafficScope);
          }
        },
        { timeout: 60_000 },
      );

      const scopeCounts: ScopeCounts = {
        ...collected.scopeCounts,
        included: {
          ...collected.scopeCounts.included,
          events: collected.events.length,
        },
        excluded: {
          ...collected.scopeCounts.excluded,
          events: deletedTrafficEvents,
        },
      };
      const baseMetadata =
        run.metadata && typeof run.metadata === 'object'
          ? (run.metadata as Record<string, unknown>)
          : {};
      const metadata: Record<string, unknown> = {
        ...baseMetadata,
        createdBy: createdBy ?? 'system',
        trafficScope,
        scopeCounts,
      };
      if (trafficScope === 'business') {
        metadata.excludedAcceptance = {
          events: deletedTrafficEvents,
          draftsFiltered: collected.excludedEvents,
          traces: collected.acceptance.traces,
          conversations: collected.acceptance.conversations,
        };
        metadata.excludedReason = ACCEPTANCE_EXCLUDED_REASON;
      }
      return await this.prisma.aiAnalysisRun.update({
        where: { id: run.id },
        data: {
          status: 'COMPLETED',
          finishedAt: new Date(),
          processed: collected.events.length,
          createdEvents: collected.events.length,
          createdClusters: clusterPlan.groupCount,
          metadata: metadata as never,
        },
      });
    } catch (err: any) {
      await this.prisma.aiAnalysisRun.update({
        where: { id: run.id },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          error: String(err?.message ?? err).slice(0, 1000),
        },
      });
      throw err;
    }
  }

  /** 每天 02:00 UTC 跑前一天；拿不到锁直接跳过。 */
  @Cron('0 2 * * *', { timeZone: 'UTC' })
  async dailyRun() {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    try {
      await this.runWindow(yesterday, 'system');
    } catch (err: any) {
      this.logger.warn(`[analysis] daily run failed: ${err?.message ?? err}`);
    }
  }

  async listRuns(limit = 20, trafficScopeInput?: string | TrafficScope) {
    const trafficScope = parseTrafficScope(trafficScopeInput);
    return this.prisma.aiAnalysisRun.findMany({
      where: { trafficScope },
      orderBy: { windowStart: 'desc' },
      take: Math.min(Math.max(limit, 1), 100),
    });
  }

  async listMetrics(date?: string, trafficScopeInput?: string | TrafficScope) {
    const trafficScope = parseTrafficScope(trafficScopeInput);
    const window = date
      ? this.resolveWindow(date)
      : await this.latestWindow(trafficScope);
    if (!window) {
      return {
        windowStart: null,
        trafficScope,
        metrics: [],
        excluded: null,
        scopeCounts: null,
      };
    }
    const [metrics, run] = await Promise.all([
      this.prisma.aiMetricWindow.findMany({
        where: {
          windowStart: window.start,
          windowType: 'DAY',
          trafficScope,
        },
        orderBy: [{ metric: 'asc' }, { dimension: 'asc' }],
      }),
      this.prisma.aiAnalysisRun.findUnique({
        where: {
          jobType_windowStart_trafficScope: {
            jobType: 'EVENT_BUILD',
            windowStart: window.start,
            trafficScope,
          },
        },
        select: { metadata: true },
      }),
    ]);
    return {
      windowStart: window.start,
      trafficScope,
      metrics,
      excluded:
        trafficScope === 'business' ? this.exclusionInfo(run?.metadata) : null,
      scopeCounts: this.scopeCountsInfo(run?.metadata),
    };
  }

  private scopeCountsInfo(metadata: unknown): ScopeCounts | null {
    const record = metadata as Record<string, unknown> | null;
    const counts = record?.scopeCounts as ScopeCounts | undefined;
    return counts ?? null;
  }

  /** 从 run metadata 读取验收流量排除计数；旧 run 没有字段时返回 null（未知）。 */
  private exclusionInfo(metadata: unknown): {
    acceptance: {
      events: number;
      draftsFiltered: number;
      traces: number;
      conversations: number;
    };
    reason: string;
  } | null {
    const record = metadata as Record<string, unknown> | null;
    const counts = record?.excludedAcceptance as
      | {
          events?: number;
          draftsFiltered?: number;
          traces?: number;
          conversations?: number;
        }
      | undefined;
    if (!counts) return null;
    return {
      acceptance: {
        events: counts.events ?? 0,
        draftsFiltered: counts.draftsFiltered ?? 0,
        traces: counts.traces ?? 0,
        conversations: counts.conversations ?? 0,
      },
      reason:
        (record?.excludedReason as string | undefined) ??
        ACCEPTANCE_EXCLUDED_REASON,
    };
  }

  async listEvents(input: {
    date?: string;
    type?: string;
    page?: number;
    pageSize?: number;
    trafficScope?: string | TrafficScope;
  }) {
    const trafficScope = parseTrafficScope(input.trafficScope);
    const window = input.date
      ? this.resolveWindow(input.date)
      : await this.latestWindow(trafficScope);
    if (!window) {
      return {
        windowStart: null,
        trafficScope,
        list: [],
        total: 0,
        page: Math.max(1, input.page ?? 1),
        pageSize: Math.min(100, Math.max(1, input.pageSize ?? 20)),
      };
    }
    const page = Math.max(1, input.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 20));
    const where = {
      windowStart: window.start,
      trafficScope,
      ...(input.type ? { type: input.type } : {}),
    };
    const [list, total] = await Promise.all([
      this.prisma.aiProblemEvent.findMany({
        where,
        orderBy: [{ severity: 'desc' }, { occurredAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.aiProblemEvent.count({ where }),
    ]);
    return {
      windowStart: window.start,
      trafficScope,
      list,
      total,
      page,
      pageSize,
    };
  }

  private resolveWindow(date?: string) {
    const day = date?.trim() || new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      throw new BadRequestException('date must be YYYY-MM-DD');
    }
    const start = new Date(`${day}T00:00:00.000Z`);
    if (Number.isNaN(start.getTime())) {
      throw new BadRequestException('invalid date');
    }
    return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
  }

  private async latestWindow(
    trafficScope: TrafficScope = DEFAULT_TRAFFIC_SCOPE,
  ) {
    const latest = await this.prisma.aiAnalysisRun.findFirst({
      where: { status: 'COMPLETED', trafficScope },
      orderBy: { windowStart: 'desc' },
      select: { windowStart: true },
    });
    return latest ? { start: latest.windowStart } : null;
  }

  private async collectEvents(
    start: Date,
    end: Date,
    trafficScope: TrafficScope = DEFAULT_TRAFFIC_SCOPE,
  ): Promise<CollectedEvents> {
    const events: EventDraft[] = [];
    const intentClass: IntentClassStats = {
      ragByClass: { knowledge: 0, tool: 0, unknown: 0 },
      zeroByClass: { knowledge: 0, tool: 0, unknown: 0 },
    };

    const feedback = await this.prisma.aiAnswerFeedback.findMany({
      where: { createdAt: { gte: start, lt: end } },
      select: {
        id: true,
        conversationId: true,
        messageId: true,
        traceId: true,
        source: true,
        verdict: true,
        signal: true,
        failureKind: true,
        input: true,
        createdAt: true,
      },
    });
    const feedbackTraceIds = new Set<string>();
    for (const row of feedback) {
      if (row.traceId) feedbackTraceIds.add(row.traceId);
      const preview = redactPiiText(row.input)?.slice(0, 200) ?? null;
      const base = {
        occurredAt: row.createdAt,
        source: 'feedback',
        sourceId: row.id,
        conversationId: row.conversationId,
        messageId: row.messageId ?? null,
        traceId: row.traceId ?? null,
        failureKind: row.failureKind ?? null,
        metadata: preview ? { questionPreview: preview } : null,
      };
      if (row.failureKind === 'SERVICE_ERROR') {
        events.push({
          ...base,
          type: 'SERVICE_ERROR',
          severity: 3,
          confidence: 0.95,
        });
        continue;
      }
      if (row.source === 'explicit' && row.verdict === 'incorrect') {
        events.push({
          ...base,
          type: 'EXPLICIT_NEGATIVE',
          severity: 3,
          confidence: 0.9,
        });
        continue;
      }
      if (row.signal === 'repeated_question') {
        events.push({
          ...base,
          type: 'REPEATED_QUESTION',
          severity: 2,
          confidence: 0.6,
        });
        continue;
      }
      if (row.signal === 'abandoned') {
        events.push({
          ...base,
          type: 'USER_ABANDONED',
          severity: 1,
          confidence: 0.6,
        });
        continue;
      }
      if (row.failureKind === 'UNEXPECTED_TRANSFER') {
        events.push({
          ...base,
          type: 'UNEXPECTED_TRANSFER',
          severity: 2,
          confidence: 0.7,
        });
      }
    }

    const traces = await this.prisma.aiTrace.findMany({
      where: { createdAt: { gte: start, lt: end } },
      select: {
        id: true,
        conversationId: true,
        triggerMessageId: true,
        intent: true,
        status: true,
        input: true,
        metadata: true,
        createdAt: true,
        spans: { select: { type: true, output: true } },
      },
    });

    // 流量分类解析必须在所有来源取完之后做：把 feedback/trace/security/
    // 既有问题事件的会话与「窗口内创建的会话」取并集，一次查出各会话流量类型。
    const security = await this.prisma.aiSecurityEvent.findMany({
      where: { createdAt: { gte: start, lt: end }, status: 'NEW' },
      select: {
        id: true,
        conversationId: true,
        type: true,
        createdAt: true,
      },
    });
    const priorEvents = await this.prisma.aiProblemEvent.findMany({
      where: { windowStart: start },
      select: { conversationId: true },
    });
    const referencedConversationIds = new Set<string>();
    for (const row of feedback)
      referencedConversationIds.add(row.conversationId);
    for (const trace of traces) {
      referencedConversationIds.add(trace.conversationId);
    }
    for (const row of security) {
      if (row.conversationId) referencedConversationIds.add(row.conversationId);
    }
    for (const row of priorEvents) {
      if (row.conversationId) referencedConversationIds.add(row.conversationId);
    }

    const conversationRows = await this.prisma.conversation.findMany({
      where: {
        OR: [
          { id: { in: [...referencedConversationIds] } },
          { createdAt: { gte: start, lt: end } },
        ],
      },
      select: { id: true, createdAt: true, aiMetadata: true },
    });
    const trafficKinds = new Map<string, TrafficSource>();
    for (const row of conversationRows) {
      trafficKinds.set(row.id, trafficKindOf(row.aiMetadata));
    }
    const acceptanceIds = new Set<string>();
    for (const [id, kind] of trafficKinds) {
      if (kind === 'acceptance') acceptanceIds.add(id);
    }
    const traffic: TrafficResolution = { kinds: trafficKinds };
    const windowConversationCounts = emptyTrafficCounts();
    for (const row of conversationRows) {
      if (row.createdAt < start || row.createdAt >= end) continue;
      const kind = trafficKindOf(row.aiMetadata);
      windowConversationCounts[kind] += 1;
    }
    const windowTraceCounts = emptyTrafficCounts();
    for (const trace of traces) {
      const kind = trafficKinds.get(trace.conversationId) ?? 'real';
      windowTraceCounts[kind] += 1;
    }

    for (const trace of traces) {
      const preview = redactPiiText(trace.input)?.slice(0, 200) ?? null;
      const base = {
        occurredAt: trace.createdAt,
        source: 'trace',
        sourceId: trace.id,
        conversationId: trace.conversationId,
        messageId: trace.triggerMessageId ?? null,
        traceId: trace.id,
        intent: trace.intent ?? null,
        metadata: preview ? { questionPreview: preview } : null,
      };
      if (trace.status === 'ERROR' && !feedbackTraceIds.has(trace.id)) {
        events.push({
          ...base,
          type: 'SERVICE_ERROR',
          severity: 3,
          confidence: 0.95,
        });
      }
      const rag = trace.spans.find((span) => span.type === 'rag');
      if (!rag || !isRetrievalAttempted(trace.metadata)) continue;
      // 各范围仍走一遍事件构造，最后按会话流量类型过滤，这样 excludedEvents
      // 能如实反映被排除的草稿数；指标桶只统计当前范围的轨迹。
      const traceKind = trafficKinds.get(trace.conversationId) ?? 'real';
      const traceInScope = this.inTrafficScope(traceKind, trafficScope);
      const intentClassOfTrace = classifyIntent(trace.intent);
      if (traceInScope) {
        intentClass.ragByClass[intentClassOfTrace] += 1;
      }

      const sourceCount = (rag.output as Record<string, unknown> | null)
        ?.sourceCount;
      if (typeof sourceCount === 'number' && sourceCount === 0) {
        if (traceInScope) {
          intentClass.zeroByClass[intentClassOfTrace] += 1;
        }
        // 只有知识型零命中落事件；工具/未知只在 INTENT_CLASS 指标行可见，
        // 从源头保证它们不会被聚类成 KNOWLEDGE_GAP。
        if (intentClassOfTrace === 'knowledge') {
          events.push({
            ...base,
            type: 'ZERO_HIT',
            severity: 1,
            confidence: 0.7,
          });
        }
      }
    }

    for (const row of security) {
      events.push({
        occurredAt: row.createdAt,
        type: 'SECURITY_HIT',
        severity: 2,
        confidence: 0.4,
        source: 'security',
        sourceId: row.id,
        conversationId: row.conversationId ?? null,
        metadata: { securityType: row.type },
      });
    }

    const evalResults = await this.prisma.aiEvalResult.findMany({
      where: {
        createdAt: { gte: start, lt: end },
        verdict: 'unsolved',
      },
      select: {
        id: true,
        runId: true,
        caseId: true,
        createdAt: true,
        case: { select: { expect: true, expected: true } },
      },
    });
    for (const row of evalResults) {
      const hasExpectation =
        this.hasKeys(row.case?.expect) ||
        (typeof row.case?.expected === 'string' &&
          row.case.expected.trim().length > 0) ||
        this.hasKeys(row.case?.expected);
      if (!hasExpectation) continue;
      events.push({
        occurredAt: row.createdAt,
        type: 'EVAL_UNSOLVED',
        severity: 2,
        confidence: 0.7,
        source: 'eval',
        sourceId: row.id,
        metadata: { runId: row.runId, caseId: row.caseId },
      });
    }

    const kept = events.filter((event) => {
      if (trafficScope === 'all') return true;
      if (!event.conversationId) return trafficScope === 'business';
      const kind = trafficKinds.get(event.conversationId) ?? null;
      return this.inTrafficScope(kind, trafficScope);
    });
    const acceptance: AcceptanceResolution = {
      conversationIds: acceptanceIds,
      traces: windowTraceCounts.acceptance,
      conversations: windowConversationCounts.acceptance,
    };
    const includedByTraffic = emptyTrafficCounts();
    const excludedByTraffic = emptyTrafficCounts();
    for (const kind of ['real', 'sim', 'acceptance'] as const) {
      if (this.inTrafficScope(kind, trafficScope)) {
        includedByTraffic[kind] = windowConversationCounts[kind];
      } else {
        excludedByTraffic[kind] = windowConversationCounts[kind];
      }
    }
    const includedTraces = (['real', 'sim', 'acceptance'] as const)
      .filter((kind) => this.inTrafficScope(kind, trafficScope))
      .reduce((sum, kind) => sum + windowTraceCounts[kind], 0);
    const includedConversations = (['real', 'sim', 'acceptance'] as const)
      .filter((kind) => this.inTrafficScope(kind, trafficScope))
      .reduce((sum, kind) => sum + windowConversationCounts[kind], 0);
    const totalTraces = traces.length;
    const totalConversations = (['real', 'sim', 'acceptance'] as const).reduce(
      (sum, kind) => sum + windowConversationCounts[kind],
      0,
    );
    const scopeCounts: ScopeCounts = {
      trafficScope,
      included: {
        events: kept.length,
        traces: includedTraces,
        conversations: includedConversations,
        byTraffic: includedByTraffic,
      },
      excluded: {
        events: 0,
        draftsFiltered: events.length - kept.length,
        traces: totalTraces - includedTraces,
        conversations: totalConversations - includedConversations,
        byTraffic: excludedByTraffic,
      },
    };
    return {
      events: kept,
      acceptance,
      traffic,
      intentClass,
      excludedEvents: events.length - kept.length,
      scopeCounts,
    };
  }

  private inTrafficScope(
    kind: TrafficSource | null | undefined,
    trafficScope: TrafficScope,
  ): boolean {
    if (trafficScope === 'all') return true;
    if (trafficScope === 'business') return kind !== 'acceptance';
    return kind === 'acceptance';
  }

  /**
   * 重跑对账：本轮 drafts 是唯一真源。仅对当前 (windowStart, trafficScope)
   * 清理不在保留集里的事件，再 upsert 本轮 drafts，二者同事务。
   * 保留该方法作为独立事务入口，executeWindow 使用 reconcileEventsInTx。
   */
  private async persistEvents(
    windowStart: Date,
    events: EventDraft[],
    acceptance: AcceptanceResolution,
    trafficScope: TrafficScope = DEFAULT_TRAFFIC_SCOPE,
    traffic?: TrafficResolution,
  ) {
    return this.prisma.$transaction(
      (tx) =>
        this.reconcileEventsInTx(
          tx,
          windowStart,
          trafficScope,
          events,
          acceptance,
          traffic,
        ),
      { timeout: 60_000 },
    );
  }

  private async reconcileEventsInTx(
    tx: any,
    windowStart: Date,
    trafficScope: TrafficScope,
    events: EventDraft[],
    acceptance: AcceptanceResolution,
    traffic?: TrafficResolution,
  ): Promise<{
    affectedClusters: string[];
    deletedTrafficEvents: number;
    deletedAcceptanceEvents: number;
    eventIds: Map<string, string>;
  }> {
    const keep = new Set(events.map((event) => eventKey(event)));
    const existing: Array<{
      id: string;
      type: string;
      sourceId: string;
      conversationId: string | null;
      clusterId: string | null;
    }> = await tx.aiProblemEvent.findMany({
      where: { windowStart, trafficScope },
      select: {
        id: true,
        type: true,
        sourceId: true,
        conversationId: true,
        clusterId: true,
      },
    });
    const stale = existing.filter((row) => !keep.has(eventKey(row)));
    const deletedTrafficEvents = stale.filter((row) =>
      this.isStaleEventExcludedByTraffic(
        row.conversationId,
        trafficScope,
        acceptance,
        traffic,
      ),
    ).length;
    if (stale.length > 0) {
      await tx.aiProblemEvent.deleteMany({
        where: { id: { in: stale.map((row) => row.id) } },
      });
    }
    const eventIds = await this.upsertEventsInTx(
      tx,
      windowStart,
      trafficScope,
      events,
    );
    const affectedClusters: string[] = [
      ...new Set(
        stale
          .map((row) => row.clusterId)
          .filter((id): id is string => typeof id === 'string'),
      ),
    ];
    return {
      affectedClusters,
      deletedTrafficEvents,
      deletedAcceptanceEvents:
        trafficScope === 'business' ? deletedTrafficEvents : 0,
      eventIds,
    };
  }

  private isStaleEventExcludedByTraffic(
    conversationId: string | null | undefined,
    trafficScope: TrafficScope,
    acceptance: AcceptanceResolution,
    traffic?: TrafficResolution,
  ): boolean {
    if (trafficScope === 'all') return false;
    if (!conversationId) return trafficScope === 'acceptance';
    const kind = traffic?.kinds.get(conversationId);
    if (trafficScope === 'business') {
      return kind
        ? kind === 'acceptance'
        : acceptance.conversationIds.has(conversationId);
    }
    if (kind) return kind !== 'acceptance';
    return !acceptance.conversationIds.has(conversationId);
  }

  private async upsertEventsInTx(
    tx: any,
    windowStart: Date,
    trafficScope: TrafficScope,
    events: EventDraft[],
  ): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    for (const chunk of this.chunk(events, 100)) {
      const results = await Promise.all(
        chunk.map((event) =>
          tx.aiProblemEvent.upsert({
            where: {
              trafficScope_type_sourceId: {
                trafficScope,
                type: event.type,
                sourceId: event.sourceId,
              },
            },
            create: {
              occurredAt: event.occurredAt,
              windowStart,
              windowType: 'DAY',
              trafficScope,
              type: event.type,
              severity: event.severity,
              confidence: event.confidence,
              source: event.source,
              sourceId: event.sourceId,
              conversationId: event.conversationId ?? null,
              messageId: event.messageId ?? null,
              traceId: event.traceId ?? null,
              intent: event.intent ?? null,
              domain: event.domain ?? null,
              failureKind: event.failureKind ?? null,
              metadata: (event.metadata ?? undefined) as never,
            },
            update: {
              occurredAt: event.occurredAt,
              severity: event.severity,
              confidence: event.confidence,
              conversationId: event.conversationId ?? null,
              messageId: event.messageId ?? null,
              traceId: event.traceId ?? null,
              intent: event.intent ?? null,
              domain: event.domain ?? null,
              failureKind: event.failureKind ?? null,
              metadata: (event.metadata ?? undefined) as never,
            },
          }),
        ),
      );
      chunk.forEach((event, index) => {
        const id = results[index]?.id;
        if (typeof id === 'string') ids.set(eventKey(event), id);
      });
    }
    return ids;
  }

  private async collectMetrics(
    start: Date,
    end: Date,
    events: EventDraft[],
    acceptance: AcceptanceResolution,
    intentClass: IntentClassStats,
    trafficScope: TrafficScope = DEFAULT_TRAFFIC_SCOPE,
  ): Promise<MetricDraft[]> {
    const acceptanceIds = [...acceptance.conversationIds];
    const traceTrafficWhere =
      trafficScope === 'business'
        ? { conversationId: { notIn: acceptanceIds } }
        : trafficScope === 'acceptance'
          ? { conversationId: { in: acceptanceIds } }
          : {};
    const conversationTrafficWhere =
      trafficScope === 'business'
        ? { id: { notIn: acceptanceIds } }
        : trafficScope === 'acceptance'
          ? { id: { in: acceptanceIds } }
          : {};
    const [replies, conversations, tracesByIntent] = await Promise.all([
      this.prisma.aiTrace.count({
        where: {
          createdAt: { gte: start, lt: end },
          ...traceTrafficWhere,
        },
      }),
      this.prisma.conversation.count({
        where: {
          createdAt: { gte: start, lt: end },
          ...conversationTrafficWhere,
        },
      }),
      this.prisma.aiTrace.groupBy({
        by: ['intent'],
        where: {
          createdAt: { gte: start, lt: end },
          intent: { not: null },
          ...traceTrafficWhere,
        },
        _count: { id: true },
      }),
    ]);

    const counts = this.countByType(events);
    const rows: MetricDraft[] = [];
    const add = (
      metric: string,
      dimension: MetricDraft['dimension'],
      dimensionValue: string,
      numerator: number,
      denominator: number,
    ) =>
      rows.push({ metric, dimension, dimensionValue, numerator, denominator });

    add('problem_rate', 'ALL', 'ALL', events.length, replies);
    add('service_error_rate', 'ALL', 'ALL', counts.SERVICE_ERROR ?? 0, replies);
    add(
      'zero_hit_rate',
      'ALL',
      'ALL',
      intentClass.zeroByClass.knowledge,
      intentClass.ragByClass.knowledge,
    );
    add(
      'explicit_negative_rate',
      'ALL',
      'ALL',
      counts.EXPLICIT_NEGATIVE ?? 0,
      replies,
    );
    add(
      'repeat_rate',
      'ALL',
      'ALL',
      counts.REPEATED_QUESTION ?? 0,
      conversations,
    );

    for (const cls of ['knowledge', 'tool', 'unknown'] as const) {
      add(
        'zero_hit_rate',
        'INTENT_CLASS',
        cls,
        intentClass.zeroByClass[cls],
        intentClass.ragByClass[cls],
      );
    }

    const eventsByIntent = new Map<string, number>();
    for (const event of events) {
      if (!event.intent) continue;
      eventsByIntent.set(
        event.intent,
        (eventsByIntent.get(event.intent) ?? 0) + 1,
      );
    }
    for (const row of tracesByIntent) {
      if (!row.intent) continue;
      const denominator = row._count.id;
      add(
        'problem_rate',
        'INTENT',
        row.intent,
        eventsByIntent.get(row.intent) ?? 0,
        denominator,
      );
    }
    return rows;
  }

  private async persistMetrics(
    windowStart: Date,
    metrics: MetricDraft[],
    trafficScope: TrafficScope = DEFAULT_TRAFFIC_SCOPE,
  ): Promise<void> {
    await this.persistMetricsInTx(
      this.prisma,
      windowStart,
      trafficScope,
      metrics,
    );
  }

  private async persistMetricsInTx(
    client: any,
    windowStart: Date,
    trafficScope: TrafficScope,
    metrics: MetricDraft[],
  ): Promise<void> {
    await client.aiMetricWindow.deleteMany({
      where: { windowStart, windowType: 'DAY', trafficScope },
    });
    if (metrics.length === 0) return;
    await client.aiMetricWindow.createMany({
      data: metrics.map((row) => ({
        windowStart,
        windowType: 'DAY',
        trafficScope,
        metric: row.metric,
        dimension: row.dimension,
        dimensionValue: row.dimensionValue,
        numerator: row.numerator,
        denominator: row.denominator,
        value:
          row.denominator > 0
            ? Number((row.numerator / row.denominator).toFixed(4))
            : 0,
        sampleSize: row.denominator,
      })),
    });
  }

  /** 每小时刷新当天窗口，让问题簇/指标不必等到第二天。 */
  @Cron('5 * * * *', { timeZone: 'UTC' })
  async hourlyRun(): Promise<void> {
    const today = new Date().toISOString().slice(0, 10);
    try {
      await this.runWindow(today, 'system');
    } catch (err: any) {
      this.logger.warn(`[analysis] hourly run failed: ${err?.message ?? err}`);
    }
  }

  /**
   * 聚类：先按签名精确分组，再对每组代表文本做 embedding 语义合并。
   *
   * - 语义命中（余弦距离 <= AI_CLUSTER_DISTANCE_THRESHOLD）时并入最近簇，
   *   代表问题保留已有文本，事件改挂到目标簇；
   * - 未命中或 embedding 不可用时回退到 signature 精确聚类（原有行为）；
   * - 重跑同一窗口只按事件重算计数，不累加。
   */
  private async clusterWindow(
    windowStart: Date,
    trafficScope: TrafficScope = DEFAULT_TRAFFIC_SCOPE,
  ): Promise<number> {
    const rows = await this.prisma.aiProblemEvent.findMany({
      where: { windowStart, trafficScope },
      select: {
        id: true,
        type: true,
        intent: true,
        domain: true,
        severity: true,
        occurredAt: true,
        metadata: true,
        clusterId: true,
      },
    });

    // 事件在本窗口重跑时可能从旧簇移走，也要重算这些旧簇的计数。
    const touchedClusterIds = new Set<string>();
    for (const row of rows) {
      if (row.clusterId) touchedClusterIds.add(row.clusterId);
    }

    const inputs: ClusterInputEvent[] = rows.map((row) => ({
      key: row.id,
      type: row.type,
      intent: row.intent,
      domain: row.domain,
      severity: row.severity,
      occurredAt: row.occurredAt,
      metadata: row.metadata,
    }));
    const plan = await this.computeClusterPlan(inputs, trafficScope);
    const eventIds = new Map<string, string>(
      rows.map((row) => [row.id, row.id]),
    );
    await this.prisma.$transaction(
      async (tx) => {
        await this.applyClusterPlanInTx(
          tx,
          plan,
          eventIds,
          windowStart,
          touchedClusterIds,
        );
      },
      { timeout: 60_000 },
    );
    return plan.groupCount;
  }

  /**
   * 只读计算聚类计划：按签名精确分组，再对每组代表文本做 embedding 语义合并。
   * 不在事务内写库，最近的 pgvector 查询也按 trafficScope 隔离。
   */
  private async computeClusterPlan(
    events: ClusterInputEvent[],
    trafficScope: TrafficScope,
  ): Promise<ClusterPlan> {
    const groups = new Map<
      string,
      {
        preview: string;
        keys: string[];
        types: Set<string>;
        severity: number;
        intent?: string;
        domain?: string;
        first: Date;
        last: Date;
      }
    >();

    for (const event of events) {
      const metadata = event.metadata as Record<string, unknown> | null;
      const raw = metadata?.questionPreview;
      if (typeof raw !== 'string') continue;
      const preview = raw.trim();
      if (!preview) continue;
      const normalized = preview.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
      if (!normalized) continue;
      const signature = createHash('sha256')
        .update(normalized)
        .digest('hex')
        .slice(0, 64);
      const existing = groups.get(signature);
      if (existing) {
        existing.keys.push(event.key);
        existing.types.add(event.type);
        existing.severity = Math.max(existing.severity, event.severity);
        existing.intent = existing.intent ?? event.intent ?? undefined;
        existing.domain = existing.domain ?? event.domain ?? undefined;
        if (event.occurredAt < existing.first)
          existing.first = event.occurredAt;
        if (event.occurredAt > existing.last) existing.last = event.occurredAt;
      } else {
        groups.set(signature, {
          preview,
          keys: [event.key],
          types: new Set([event.type]),
          severity: event.severity,
          intent: event.intent ?? undefined,
          domain: event.domain ?? undefined,
          first: event.occurredAt,
          last: event.occurredAt,
        });
      }
    }

    const threshold = this.clusterDistanceThreshold();
    // embedding 不可用时整窗回退，且只记一次日志，避免刷屏。
    let embeddingAvailable = true;
    let embeddingFallbackLogged = false;

    const existingTargets = new Map<string, ExistingClusterTarget>();
    const signatureClusters: SignatureClusterPlan[] = [];
    const plannedBySignature = new Map<string, SignatureClusterPlan>();

    for (const [signature, group] of groups) {
      let embedding: number[] | null = null;
      if (embeddingAvailable) {
        embedding = await this.aiService.generateEmbedding(group.preview);
        if (
          !embedding ||
          embedding.length !== AiAnalysisService.CLUSTER_EMBEDDING_DIM
        ) {
          embedding = null;
          embeddingAvailable = false;
          if (!embeddingFallbackLogged) {
            embeddingFallbackLogged = true;
            this.logger.warn(
              '[analysis] cluster embedding unavailable or dimension mismatch; falling back to exact signature',
            );
          }
        }
      }

      if (embedding) {
        const vectorStr = `[${embedding.join(',')}]`;
        // 原生查询失败（例如迁移尚未应用）不能拖垮整个分析窗口：
        // 退回签名聚类，下次窗口再尝试语义合并。
        const nearest = await this.findNearestCluster(
          vectorStr,
          trafficScope,
        ).catch((err: any) => {
          this.logger.warn(
            `[analysis] nearest cluster lookup failed; falling back to signature: ${
              err?.message ?? err
            }`,
          );
          return null;
        });

        let bestDb: {
          id: string;
          distance: number;
          severity: number;
          lastSeenAt: Date;
        } | null = nearest && nearest.distance <= threshold ? nearest : null;
        let bestPlanned: {
          cluster: SignatureClusterPlan;
          distance: number;
        } | null = null;
        for (const planned of plannedBySignature.values()) {
          if (!planned.embedding) continue;
          const distance = cosineDistance(embedding, planned.embedding);
          if (
            distance <= threshold &&
            (!bestPlanned || distance < bestPlanned.distance)
          ) {
            bestPlanned = { cluster: planned, distance };
          }
        }
        if (
          bestPlanned &&
          (!bestDb || bestPlanned.distance < bestDb.distance)
        ) {
          bestDb = null;
        } else {
          bestPlanned = null;
        }

        if (bestPlanned) {
          const target = bestPlanned.cluster;
          target.eventKeys.push(...group.keys);
          target.severity = Math.max(target.severity, group.severity);
          if (group.last > target.lastSeenAt) target.lastSeenAt = group.last;
          continue;
        }
        if (bestDb) {
          // 语义命中：代表问题保留目标簇已有文本，不覆盖人工编辑过的内容。
          const existing = existingTargets.get(bestDb.id);
          if (existing) {
            existing.eventKeys.push(...group.keys);
            existing.severity = Math.max(existing.severity, group.severity);
            if (group.last > existing.lastSeenAt) {
              existing.lastSeenAt = group.last;
            }
          } else {
            existingTargets.set(bestDb.id, {
              severity: Math.max(bestDb.severity, group.severity),
              lastSeenAt:
                group.last > bestDb.lastSeenAt ? group.last : bestDb.lastSeenAt,
              eventKeys: [...group.keys],
            });
          }
          continue;
        }
      }

      const planned: SignatureClusterPlan = {
        signature,
        representativeText: group.preview,
        severity: group.severity,
        intent: group.intent,
        domain: group.domain,
        firstSeenAt: group.first,
        lastSeenAt: group.last,
        suggestedCause: this.suggestCause(group.types),
        embedding,
        eventKeys: [...group.keys],
      };
      signatureClusters.push(planned);
      plannedBySignature.set(signature, planned);
    }

    return {
      trafficScope,
      groupCount: groups.size,
      existingTargets,
      signatureClusters,
    };
  }

  /** 在调用方事务内落聚类计划，并按事件重算受影响簇的计数与当日计数。 */
  private async applyClusterPlanInTx(
    tx: any,
    plan: ClusterPlan,
    eventIds: Map<string, string>,
    windowStart: Date,
    touchedClusterIds: Set<string>,
  ): Promise<void> {
    for (const [clusterId, target] of plan.existingTargets) {
      await tx.aiProblemCluster.update({
        where: { id: clusterId },
        data: {
          severity: target.severity,
          lastSeenAt: target.lastSeenAt,
        },
      });
      const ids = target.eventKeys
        .map((key) => eventIds.get(key))
        .filter((id): id is string => typeof id === 'string');
      if (ids.length > 0) {
        await tx.aiProblemEvent.updateMany({
          where: { id: { in: ids } },
          data: { clusterId },
        });
      }
      touchedClusterIds.add(clusterId);
    }

    for (const planned of plan.signatureClusters) {
      const cluster = await tx.aiProblemCluster.upsert({
        where: {
          trafficScope_signature: {
            trafficScope: plan.trafficScope,
            signature: planned.signature,
          },
        },
        create: {
          trafficScope: plan.trafficScope,
          signature: planned.signature,
          representativeText: planned.representativeText,
          count: 0,
          severity: planned.severity,
          intent: planned.intent ?? null,
          domain: planned.domain ?? null,
          suggestedCause: planned.suggestedCause,
          firstSeenAt: planned.firstSeenAt,
          lastSeenAt: planned.lastSeenAt,
        },
        update: {
          severity: planned.severity,
          lastSeenAt: planned.lastSeenAt,
          suggestedCause: planned.suggestedCause,
          ...(planned.intent ? { intent: planned.intent } : {}),
          ...(planned.domain ? { domain: planned.domain } : {}),
        },
      });

      if (planned.embedding) {
        await this.writeClusterEmbedding(cluster.id, planned.embedding, tx);
      }

      const ids = planned.eventKeys
        .map((key) => eventIds.get(key))
        .filter((id): id is string => typeof id === 'string');
      if (ids.length > 0) {
        await tx.aiProblemEvent.updateMany({
          where: { id: { in: ids } },
          data: { clusterId: cluster.id },
        });
      }
      touchedClusterIds.add(cluster.id);
    }

    for (const clusterId of touchedClusterIds) {
      await this.refreshClusterStats(clusterId, windowStart, tx);
    }
  }

  /** 环境变量 AI_CLUSTER_DISTANCE_THRESHOLD，默认 0.15（≈ 余弦相似度 0.85）。 */
  private clusterDistanceThreshold(): number {
    const raw = process.env.AI_CLUSTER_DISTANCE_THRESHOLD?.trim();
    if (!raw) return 0.15;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0 || value > 2) return 0.15;
    return value;
  }

  /** 找到同 trafficScope 内 embedding 最近的已有簇；distance 为 pgvector 余弦距离（0~2）。 */
  private async findNearestCluster(
    vectorStr: string,
    trafficScope: TrafficScope = DEFAULT_TRAFFIC_SCOPE,
  ): Promise<{
    id: string;
    distance: number;
    severity: number;
    lastSeenAt: Date;
  } | null> {
    const rows = await this.prisma.$queryRawUnsafe<
      Array<{
        id: string;
        distance: number | string;
        severity: number;
        last_seen_at: Date | string;
      }>
    >(
      `SELECT id,
              (embedding <=> $1::vector) AS distance,
              severity,
              last_seen_at
         FROM ai_problem_clusters
        WHERE embedding IS NOT NULL
          AND traffic_scope = $2
          AND status NOT IN ('CLOSED', 'IGNORED')
        ORDER BY embedding <=> $1::vector
        LIMIT 1`,
      vectorStr,
      trafficScope,
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      distance: Number(row.distance),
      severity: row.severity,
      lastSeenAt: new Date(row.last_seen_at),
    };
  }

  /** Prisma 不支持 vector 列，写入必须走原生 SQL。 */
  private async writeClusterEmbedding(
    clusterId: string,
    embedding: number[],
    client: any = this.prisma,
  ): Promise<void> {
    const vectorStr = `[${embedding.join(',')}]`;
    try {
      await client.$executeRawUnsafe(
        `UPDATE ai_problem_clusters SET embedding = $1::vector WHERE id = $2`,
        vectorStr,
        clusterId,
      );
    } catch (err: any) {
      // 向量写失败不影响签名聚类；下次窗口会重试。
      this.logger.warn(
        `[analysis] failed to persist cluster embedding ${clusterId}: ${
          err?.message ?? err
        }`,
      );
    }
  }

  /** count 取全量事件数，当日 count 取本窗口事件数，均从事件重算。 */
  private async refreshClusterStats(
    clusterId: string,
    windowStart: Date,
    client: any = this.prisma,
  ): Promise<void> {
    const total = await client.aiProblemEvent.count({
      where: { clusterId },
    });
    await client.aiProblemCluster.update({
      where: { id: clusterId },
      data: { count: total },
    });

    const dayCount = await client.aiProblemEvent.count({
      where: { clusterId, windowStart },
    });
    if (dayCount > 0) {
      await client.aiProblemClusterDay.upsert({
        where: { clusterId_day: { clusterId, day: windowStart } },
        create: { clusterId, day: windowStart, count: dayCount },
        update: { count: dayCount },
      });
    } else {
      // 语义重分配后该簇在本窗口已无事件，清掉当天计数。
      await client.aiProblemClusterDay.deleteMany({
        where: { clusterId, day: windowStart },
      });
    }
  }

  private suggestCause(types: Set<string>): string {
    if (types.has('SERVICE_ERROR')) return 'SERVICE';
    if (types.has('ZERO_HIT')) return 'KNOWLEDGE_GAP';
    if (types.has('UNEXPECTED_TRANSFER')) return 'ROUTING';
    if (types.has('EVAL_UNSOLVED')) return 'MODEL';
    if (types.has('SECURITY_HIT')) return 'SECURITY';
    if (types.has('USER_ABANDONED') || types.has('REPEATED_QUESTION')) {
      return 'UX';
    }
    if (types.has('EXPLICIT_NEGATIVE')) return 'MODEL';
    return 'UNKNOWN';
  }

  /** 与过去 7 天同指标均值比较；只在显著高于基线且达到绝对水位时告警。告警仅基于业务流量。 */
  private async evaluateAlerts(
    windowStart: Date,
    metrics: MetricDraft[],
    client: any = this.prisma,
    trafficScope: TrafficScope = DEFAULT_TRAFFIC_SCOPE,
  ): Promise<void> {
    if (trafficScope !== 'business') return;
    const candidates = metrics.filter(
      (row) => row.dimension === 'ALL' && row.denominator >= 5,
    );
    const alertKey = (row: {
      metric: string;
      dimension: string;
      dimensionValue: string;
    }) => `${row.metric}\u0000${row.dimension}\u0000${row.dimensionValue}`;
    const kept = new Set<string>();
    for (const row of candidates) {
      const previous: Array<{ value: number }> =
        await client.aiMetricWindow.findMany({
          where: {
            metric: row.metric,
            dimension: row.dimension,
            dimensionValue: row.dimensionValue,
            windowStart: { lt: windowStart },
            windowType: 'DAY',
            trafficScope: 'business',
          },
          orderBy: { windowStart: 'desc' },
          take: 7,
          select: { value: true },
        });
      if (previous.length < 3) continue;
      const baseline =
        previous.reduce((sum, item) => sum + item.value, 0) / previous.length;
      const value = row.denominator > 0 ? row.numerator / row.denominator : 0;
      if (value <= 0.05) continue;
      if (value <= baseline * 1.5 || value < 0.2) continue;
      kept.add(alertKey(row));
      const severity = value > Math.max(baseline * 2, 0.3) ? 'HIGH' : 'MEDIUM';
      const deltaPp = ((value - baseline) * 100).toFixed(1);
      const message = `${row.metric} ${(value * 100).toFixed(1)}% 高于近 7 天基线 ${(baseline * 100).toFixed(1)}%（+${deltaPp} 个百分点，样本 ${row.denominator}）`;
      await client.aiAnalysisAlert.upsert({
        where: {
          windowStart_metric_dimension_dimensionValue: {
            windowStart,
            metric: row.metric,
            dimension: row.dimension,
            dimensionValue: row.dimensionValue,
          },
        },
        create: {
          windowStart,
          metric: row.metric,
          dimension: row.dimension,
          dimensionValue: row.dimensionValue,
          value,
          baseline,
          sampleSize: row.denominator,
          severity,
          message,
        },
        update: {
          value,
          baseline,
          sampleSize: row.denominator,
          severity,
          message,
        },
      });
    }

    // 对账：本轮不再满足条件的旧告警必须撤销，避免重跑后继续可见。
    const existing: Array<{
      id: string;
      metric: string;
      dimension: string;
      dimensionValue: string;
    }> = await client.aiAnalysisAlert.findMany({
      where: { windowStart },
      select: { id: true, metric: true, dimension: true, dimensionValue: true },
    });
    const staleIds = existing
      .filter((row) => !kept.has(alertKey(row)))
      .map((row) => row.id);
    if (staleIds.length > 0) {
      await client.aiAnalysisAlert.deleteMany({
        where: { id: { in: staleIds } },
      });
    }
  }

  async listClusters(input: {
    status?: string;
    /** 调试用：包含 count=0 的空簇；默认不展示。 */
    includeEmpty?: boolean;
    page?: number;
    pageSize?: number;
    trafficScope?: string | TrafficScope;
  }) {
    const trafficScope = parseTrafficScope(input.trafficScope);
    const page = Math.max(1, input.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 20));
    const where = {
      trafficScope,
      ...(input.status ? { status: input.status } : {}),
      ...(input.includeEmpty ? {} : { count: { gt: 0 } }),
    };
    const [list, total] = await Promise.all([
      this.prisma.aiProblemCluster.findMany({
        where,
        orderBy: [{ severity: 'desc' }, { count: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.aiProblemCluster.count({ where }),
    ]);
    return { list, total, page, pageSize, trafficScope };
  }

  async getCluster(id: string) {
    const cluster = await this.prisma.aiProblemCluster.findUnique({
      where: { id },
    });
    if (!cluster) throw new NotFoundException('Cluster not found');
    const days = await this.prisma.aiProblemClusterDay.findMany({
      where: { clusterId: id },
      orderBy: { day: 'asc' },
      take: 30,
    });
    return { ...cluster, days };
  }

  async updateCluster(
    id: string,
    input: {
      status?: string;
      ownerAdminId?: string | null;
      fixType?: string | null;
      suggestedCause?: string | null;
    },
    actorId?: string,
  ) {
    const allowedStatus = [
      'NEW',
      'ASSIGNED',
      'FIXING',
      'VERIFYING',
      'CLOSED',
      'IGNORED',
    ];
    if (input.status && !allowedStatus.includes(input.status)) {
      throw new BadRequestException('invalid cluster status');
    }
    const existing = await this.prisma.aiProblemCluster.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        ownerAdminId: true,
        fixType: true,
      },
    });
    if (!existing) throw new NotFoundException('Cluster not found');
    await this.prisma.aiProblemCluster.update({
      where: { id },
      data: {
        ...(input.status ? { status: input.status } : {}),
        ...(input.ownerAdminId !== undefined
          ? { ownerAdminId: input.ownerAdminId }
          : {}),
        ...(input.fixType !== undefined ? { fixType: input.fixType } : {}),
        ...(input.suggestedCause !== undefined
          ? { suggestedCause: input.suggestedCause }
          : {}),
      },
    });

    const audits: Array<Promise<void>> = [];
    if (input.status && input.status !== existing.status) {
      audits.push(
        this.auditSafely({
          module: AUDIT_MODULE.CLUSTERS,
          action: AUDIT_ACTION.CLUSTER_UPDATE_STATUS,
          target: id,
          from: existing.status,
          to: input.status,
          actorId,
        }),
      );
    }
    if (
      input.ownerAdminId !== undefined &&
      input.ownerAdminId !== existing.ownerAdminId
    ) {
      audits.push(
        this.auditSafely({
          module: AUDIT_MODULE.CLUSTERS,
          action: AUDIT_ACTION.CLUSTER_ASSIGN_OWNER,
          target: id,
          from: existing.ownerAdminId,
          to: input.ownerAdminId,
          actorId,
        }),
      );
    }
    if (input.fixType !== undefined && input.fixType !== existing.fixType) {
      audits.push(
        this.auditSafely({
          module: AUDIT_MODULE.CLUSTERS,
          action: AUDIT_ACTION.CLUSTER_SET_FIX_TYPE,
          target: id,
          from: existing.fixType,
          to: input.fixType,
          actorId,
        }),
      );
    }
    await Promise.allSettled(audits);

    return this.getCluster(id);
  }

  async createRegressionFromCluster(
    id: string,
    datasetId: string,
    expected: string,
    actorId?: string,
  ) {
    const cluster = await this.prisma.aiProblemCluster.findUnique({
      where: { id },
      select: { id: true, representativeText: true, count: true },
    });
    if (!cluster) throw new NotFoundException('Cluster not found');
    if (cluster.count <= 0) {
      throw new BadRequestException('cluster has no problem events');
    }
    if (!expected.trim()) {
      throw new BadRequestException('expected answer is required');
    }
    await this.evalDatasets.addCases(datasetId, {
      cases: [
        {
          question: cluster.representativeText,
          answer: '',
          expect: { mustMention: [expected.trim()] },
          expected: expected.trim(),
          source: 'cluster',
          metadata: { clusterId: id },
          tags: ['from-cluster'],
        },
      ],
    });
    await this.prisma.aiProblemCluster.update({
      where: { id },
      data: { status: 'FIXING' },
    });
    await this.auditSafely({
      module: AUDIT_MODULE.CLUSTERS,
      action: AUDIT_ACTION.CLUSTER_CREATE_REGRESSION,
      target: id,
      to: datasetId,
      actorId,
    });
    return this.getCluster(id);
  }

  async listAlerts(input: {
    status?: string;
    page?: number;
    pageSize?: number;
  }) {
    const page = Math.max(1, input.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 20));
    const where = input.status ? { status: input.status } : {};
    const [list, total] = await Promise.all([
      this.prisma.aiAnalysisAlert.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.aiAnalysisAlert.count({ where }),
    ]);
    return { list, total, page, pageSize };
  }

  async ackAlert(id: string, actorId?: string) {
    const existing = await this.prisma.aiAnalysisAlert.findUnique({
      where: { id },
      select: { id: true, status: true },
    });
    if (!existing) throw new BadRequestException('Alert not found');
    const updated = await this.prisma.aiAnalysisAlert.update({
      where: { id },
      data: { status: 'ACK' },
    });
    await this.auditSafely({
      module: AUDIT_MODULE.ALERTS,
      action: AUDIT_ACTION.ALERT_ACK,
      target: id,
      from: existing.status,
      to: 'ACK',
      actorId,
    });
    return updated;
  }

  /**
   * 审计是 best-effort：AuditLogService 自身已吞掉写失败并计数，这里再兜一层，
   * 保证任何意外异常都不会回滚已经提交的簇/告警操作。
   */
  private auditSafely(params: AuditRecordParams): Promise<void> {
    return this.audit.record(params).catch(() => undefined);
  }

  /** Phase 5：事件 180 天、运行 90 天、簇日 365 天、告警 180 天。 */
  @Cron('0 4 * * *', { timeZone: 'UTC' })
  async purgeExpired(): Promise<void> {
    const now = Date.now();
    const daysAgo = (days: number) =>
      new Date(now - days * 24 * 60 * 60 * 1000);
    try {
      await this.prisma.aiProblemEvent.deleteMany({
        where: { occurredAt: { lt: daysAgo(180) } },
      });
      await this.prisma.aiAnalysisRun.deleteMany({
        where: { startedAt: { lt: daysAgo(90) } },
      });
      await this.prisma.aiProblemClusterDay.deleteMany({
        where: { day: { lt: daysAgo(365) } },
      });
      // 重跑对账可能留下 count=0 的簇；保留 30 天供追溯后清理。
      await this.prisma.aiProblemCluster.deleteMany({
        where: { count: 0, updatedAt: { lt: daysAgo(30) } },
      });
      await this.prisma.aiAnalysisAlert.deleteMany({
        where: { createdAt: { lt: daysAgo(180) } },
      });
    } catch (err: any) {
      this.logger.warn(
        `[analysis] retention purge failed: ${err?.message ?? err}`,
      );
    }
  }

  private countByType(
    events: EventDraft[],
  ): Partial<Record<ProblemEventType, number>> {
    const counts: Partial<Record<ProblemEventType, number>> = {};
    for (const event of events) {
      counts[event.type] = (counts[event.type] ?? 0) + 1;
    }
    return counts;
  }

  private hasKeys(value: unknown): boolean {
    return (
      !!value &&
      typeof value === 'object' &&
      Object.keys(value as Record<string, unknown>).length > 0
    );
  }

  private chunk<T>(items: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
      chunks.push(items.slice(i, i + size));
    }
    return chunks;
  }
}
