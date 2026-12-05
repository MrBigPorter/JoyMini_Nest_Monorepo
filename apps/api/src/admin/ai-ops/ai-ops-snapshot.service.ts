import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AI_CONVERSATION_TYPES,
  SIMULATION_TRAFFIC,
  UtcRange,
  handoffDenominatorWhere,
  handoffNumeratorWhere,
  ratioOrNull,
} from '@api/common/ai/handoff-rate';
import {
  ACCEPTANCE_TRAFFIC,
  BUSINESS_TRAFFIC,
} from '@api/common/ai/traffic-source';
import { PrismaService } from '@api/common/prisma/prisma.service';

const DAY_MS = 24 * 60 * 60 * 1000;

/** 动作终态：只有这些状态才进入动作成功率的分母。 */
const ACTION_EXECUTED = 'EXECUTED';
const ACTION_OTHER_TERMINAL = [
  'EXPIRED',
  'CANCELLED',
  'FAILED',
  'TRANSFERRED',
] as const;

/** 运营关注的失败归因；EXPECTED_TRANSFER 是正常转人工，不计入异常。 */
const FEEDBACK_KINDS = [
  'MODEL_ERROR',
  'SERVICE_ERROR',
  'UNEXPECTED_TRANSFER',
] as const;

/** SLA / 用量没有会话关联，无法按 acceptance 隔离，必须显式标注。 */
const UNAVAILABLE_ISOLATION_META = {
  isolation: 'unavailable',
  reason: 'acceptance-not-attributable',
} satisfies Record<string, string>;

type MetricRow = Prisma.AiOpsMetricDailyCreateManyInput;

export interface SnapshotDayResult {
  day: string;
  rows: number;
}

export interface SnapshotRecentResult {
  day: string;
  ok: boolean;
  rows?: number;
  error?: string;
}

/**
 * 每日运营指标快照。
 *
 * 口径（全部 UTC 自然日）：
 * - session_volume：当日创建的 SUPPORT/AI 会话，按业务口径排除 acceptance、保留 real+sim
 * - session_volume_sim：模拟流量单列，避免评测抬高运营曲线
 * - handoff_rate：分子 transferredAt 落在当日，分母当日创建或当日转人工；业务口径同上
 * - action_success_rate：EXECUTED/executedAt 为分子；EXECUTED 用 executedAt、
 *   其余终态用 updatedAt 构成分母；非终态（REQUESTED/CONFIRM_CREATED/CONFIRMED）不入分母；
 *   属于 acceptance 会话的动作排除
 * - feedback_*：AiAnswerFeedback.failureKind 计数，acceptance 会话排除
 * - feedback_pending：截至快照执行时仍 PENDING 且创建于当日结束前的积压量，acceptance 会话排除
 * - sla_*：SupportSlaSnapshot.bucket 分钟桶的峰值与超时比例；无会话关联，标注不可隔离
 * - token_total/request_count：AiUsageDaily 当日求和；无会话关联，标注不可隔离
 * - latency_p50/p95：AiTrace.latencyMs 的当日分位数（source=production），acceptance 会话排除
 * - intent_*：当日有意图的 production trace 占比，acceptance 会话排除
 * - acceptance_excluded_*：诊断行，记录被排除的 acceptance 会话/事件数
 *
 * 分母为 0 的比例写 null，绝不写 0——0 是一个真实观测值，null 是「没有样本」。
 */
@Injectable()
export class AiOpsSnapshotService {
  private readonly logger = new Logger(AiOpsSnapshotService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** 重算一个完整 UTC 日；同一天重复执行会整体替换该日结果。 */
  async snapshotDay(day: string): Promise<SnapshotDayResult> {
    const start = utcDayStart(day);
    const endExclusive = new Date(start.getTime() + DAY_MS);

    if (endExclusive.getTime() > Date.now()) {
      throw new BadRequestException(
        `day ${day} is not a complete UTC day (today/future is excluded)`,
      );
    }

    const range: UtcRange = {
      gte: start,
      lte: new Date(endExclusive.getTime() - 1),
    };
    const rows = await this.computeRows(start, range, endExclusive);

    await this.prisma.$transaction([
      this.prisma.aiOpsMetricDaily.deleteMany({ where: { day: start } }),
      this.prisma.aiOpsMetricDaily.createMany({ data: rows }),
    ]);

    return { day, rows: rows.length };
  }

  /**
   * 重算最近 N 个完整日，默认 3 天，用于吸收迟到的动作终态。
   * 单日失败只记录，不阻断其他日期。
   */
  async snapshotRecentDays(days = 3): Promise<SnapshotRecentResult[]> {
    const todayStart = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS);
    const results: SnapshotRecentResult[] = [];

    for (let offset = 1; offset <= days; offset += 1) {
      const dayDate = new Date(todayStart.getTime() - offset * DAY_MS);
      const day = dayDate.toISOString().slice(0, 10);
      try {
        const result = await this.snapshotDay(day);
        results.push({ day, ok: true, rows: result.rows });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`ops snapshot failed for ${day}: ${message}`);
        results.push({ day, ok: false, error: message });
      }
    }

    return results;
  }

  /**
   * 当日需要排除的 acceptance 会话集合：当日创建的 + 当日有 trace 的并集。
   * acceptance 是低量 e2e 流量，集合规模可控。
   */
  private async getAcceptanceConversationIds(
    range: UtcRange,
  ): Promise<string[]> {
    const [createdInRange, tracedInRange] = await Promise.all([
      this.prisma.conversation.findMany({
        where: { AND: [ACCEPTANCE_TRAFFIC, { createdAt: range }] },
        select: { id: true },
      }),
      this.prisma.aiTrace.findMany({
        where: { createdAt: range },
        select: { conversationId: true },
        distinct: ['conversationId'],
      }),
    ]);

    const ids = new Set(createdInRange.map((row) => row.id));
    if (tracedInRange.length > 0) {
      const tracedAcceptance = await this.prisma.conversation.findMany({
        where: {
          AND: [
            ACCEPTANCE_TRAFFIC,
            { id: { in: tracedInRange.map((row) => row.conversationId) } },
          ],
        },
        select: { id: true },
      });
      for (const row of tracedAcceptance) ids.add(row.id);
    }

    return [...ids];
  }

  private async computeRows(
    day: Date,
    range: UtcRange,
    endExclusive: Date,
  ): Promise<MetricRow[]> {
    const acceptanceIds = await this.getAcceptanceConversationIds(range);
    const hasAcceptance = acceptanceIds.length > 0;
    const excludeAcceptance = hasAcceptance
      ? { conversationId: { notIn: acceptanceIds } }
      : {};

    const excludedActions = hasAcceptance
      ? this.prisma.aiActionRequest.count({
          where: {
            conversationId: { in: acceptanceIds },
            OR: [
              { status: ACTION_EXECUTED, executedAt: range },
              {
                status: { in: [...ACTION_OTHER_TERMINAL] },
                updatedAt: range,
              },
            ],
          },
        })
      : Promise.resolve(0);
    const excludedFeedback = hasAcceptance
      ? this.prisma.aiAnswerFeedback.count({
          where: {
            conversationId: { in: acceptanceIds },
            createdAt: range,
            failureKind: { in: [...FEEDBACK_KINDS] },
          },
        })
      : Promise.resolve(0);
    const excludedTraces = hasAcceptance
      ? this.prisma.aiTrace.count({
          where: {
            conversationId: { in: acceptanceIds },
            createdAt: range,
          },
        })
      : Promise.resolve(0);

    const [
      sessionVolume,
      simulationVolume,
      handoffNumerator,
      handoffDenominator,
      executedActions,
      terminalActions,
      feedbackByKind,
      pendingFeedback,
      slaAggregate,
      breachedMinutes,
      usage,
      latencyRows,
      intents,
      excludedActionCount,
      excludedFeedbackCount,
      excludedTraceCount,
    ] = await Promise.all([
      this.prisma.conversation.count({
        where: {
          createdAt: range,
          type: AI_CONVERSATION_TYPES,
          ...BUSINESS_TRAFFIC,
        },
      }),
      this.prisma.conversation.count({
        where: {
          createdAt: range,
          type: AI_CONVERSATION_TYPES,
          ...SIMULATION_TRAFFIC,
        },
      }),
      this.prisma.conversation.count({
        where: handoffNumeratorWhere(range, BUSINESS_TRAFFIC),
      }),
      this.prisma.conversation.count({
        where: handoffDenominatorWhere(range, BUSINESS_TRAFFIC),
      }),
      this.prisma.aiActionRequest.count({
        where: {
          status: ACTION_EXECUTED,
          executedAt: range,
          ...excludeAcceptance,
        },
      }),
      this.prisma.aiActionRequest.count({
        where: {
          OR: [
            { status: ACTION_EXECUTED, executedAt: range },
            {
              status: { in: [...ACTION_OTHER_TERMINAL] },
              updatedAt: range,
            },
          ],
          ...excludeAcceptance,
        },
      }),
      this.prisma.aiAnswerFeedback.groupBy({
        by: ['failureKind'],
        where: {
          createdAt: range,
          failureKind: { in: [...FEEDBACK_KINDS] },
          ...excludeAcceptance,
        },
        _count: { id: true },
      }),
      this.prisma.aiAnswerFeedback.count({
        where: {
          reviewStatus: 'PENDING',
          createdAt: { lt: endExclusive },
          ...excludeAcceptance,
        },
      }),
      this.prisma.supportSlaSnapshot.aggregate({
        where: { bucket: range },
        _max: { waiting: true, longestWait: true },
        _count: { _all: true },
      }),
      this.prisma.supportSlaSnapshot.count({
        where: { bucket: range, breached: { gt: 0 } },
      }),
      this.prisma.aiUsageDaily.aggregate({
        where: { date: { gte: day, lt: endExclusive } },
        _sum: { totalTokens: true, requests: true },
      }),
      this.prisma.$queryRaw<
        Array<{ p50: number | null; p95: number | null; sample: bigint }>
      >`
        SELECT
          percentile_cont(0.5) WITHIN GROUP (ORDER BY "latency_ms") AS "p50",
          percentile_cont(0.95) WITHIN GROUP (ORDER BY "latency_ms") AS "p95",
          COUNT(*)::bigint AS "sample"
        FROM "ai_traces"
        WHERE "source" = 'production'
          AND "latency_ms" IS NOT NULL
          AND "created_at" >= ${range.gte}
          AND "created_at" <= ${range.lte}
          ${
            hasAcceptance
              ? Prisma.sql`AND "conversation_id" NOT IN (${Prisma.join(
                  acceptanceIds,
                )})`
              : Prisma.empty
          }
      `,
      this.prisma.aiTrace.groupBy({
        by: ['intent'],
        where: {
          source: 'production',
          createdAt: range,
          intent: { not: null },
          ...excludeAcceptance,
        },
        _count: { id: true },
      }),
      excludedActions,
      excludedFeedback,
      excludedTraces,
    ]);

    const base = {
      day,
      dimension: 'ALL',
      dimensionValue: 'ALL',
    } satisfies Partial<MetricRow>;

    const countRow = (
      metric: string,
      count: number,
      meta?: Record<string, string>,
    ): MetricRow => ({
      ...base,
      metric,
      numerator: count,
      denominator: 1,
      value: count,
      sampleSize: count,
      ...(meta ? { meta } : {}),
    });

    const ratioRow = (
      metric: string,
      numerator: number,
      denominator: number,
      meta?: Record<string, string>,
    ): MetricRow => ({
      ...base,
      metric,
      numerator,
      denominator,
      value: ratioOrNull(numerator, denominator),
      sampleSize: denominator,
      ...(meta ? { meta } : {}),
    });

    const valueRow = (
      metric: string,
      value: number | null,
      sampleSize: number,
      meta?: Record<string, string>,
    ): MetricRow => ({
      ...base,
      metric,
      numerator: 0,
      denominator: 0,
      value,
      sampleSize,
      ...(meta ? { meta } : {}),
    });

    const diagnosticRow = (
      metric: string,
      count: number,
      reason: string,
    ): MetricRow => ({
      ...base,
      metric,
      dimension: 'source',
      dimensionValue: 'acceptance',
      numerator: count,
      denominator: 1,
      value: count,
      sampleSize: count,
      meta: { kind: 'diagnostic', reason },
    });

    const countByFailureKind = (kind: string) =>
      feedbackByKind.find((row) => row.failureKind === kind)?._count.id ?? 0;

    const slaMinutes = slaAggregate._count._all;
    const waitingPeak = slaAggregate._max.waiting ?? null;
    const longestWait = slaAggregate._max.longestWait ?? null;
    const latency = latencyRows[0];
    const latencySample = Number(latency?.sample ?? 0);

    const tokenTotal = usage._sum.totalTokens ?? 0;
    const requestCount = usage._sum.requests ?? 0;

    const intentTotal = intents.reduce((sum, row) => sum + row._count.id, 0);
    const intentRows: MetricRow[] = intents
      .filter((row): row is typeof row & { intent: string } =>
        Boolean(row.intent),
      )
      .map((row) => ({
        ...base,
        metric: `intent_${row.intent}`.slice(0, 48),
        dimension: 'intent',
        dimensionValue: row.intent.slice(0, 50),
        numerator: row._count.id,
        denominator: intentTotal,
        value: ratioOrNull(row._count.id, intentTotal),
        sampleSize: intentTotal,
      }));

    return [
      countRow('session_volume', sessionVolume),
      countRow('session_volume_sim', simulationVolume),
      ratioRow('handoff_rate', handoffNumerator, handoffDenominator),
      ratioRow('action_success_rate', executedActions, terminalActions),
      countRow('feedback_model_error', countByFailureKind('MODEL_ERROR')),
      countRow('feedback_service_error', countByFailureKind('SERVICE_ERROR')),
      countRow(
        'feedback_unexpected_transfer',
        countByFailureKind('UNEXPECTED_TRANSFER'),
      ),
      countRow('feedback_pending', pendingFeedback),
      valueRow(
        'sla_waiting_peak',
        waitingPeak,
        slaMinutes,
        UNAVAILABLE_ISOLATION_META,
      ),
      ratioRow(
        'sla_breached_ratio',
        breachedMinutes,
        slaMinutes,
        UNAVAILABLE_ISOLATION_META,
      ),
      valueRow(
        'sla_longest_wait',
        longestWait,
        slaMinutes,
        UNAVAILABLE_ISOLATION_META,
      ),
      {
        ...base,
        metric: 'token_total',
        numerator: tokenTotal,
        denominator: 1,
        value: tokenTotal,
        sampleSize: requestCount,
        meta: UNAVAILABLE_ISOLATION_META,
      },
      countRow('request_count', requestCount, UNAVAILABLE_ISOLATION_META),
      valueRow('latency_p50', latency?.p50 ?? null, latencySample),
      valueRow('latency_p95', latency?.p95 ?? null, latencySample),
      ...intentRows,
      diagnosticRow(
        'acceptance_excluded_conversations',
        acceptanceIds.length,
        'acceptance conversations created or traced in day',
      ),
      diagnosticRow(
        'acceptance_excluded_events',
        excludedActionCount + excludedFeedbackCount + excludedTraceCount,
        'acceptance-linked action/feedback/trace rows excluded',
      ),
    ];
  }
}

/** 严格解析 YYYY-MM-DD，拒绝 2026-02-31 这类会被 Date 自动进位的日期。 */
function utcDayStart(day: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new BadRequestException(`day must be YYYY-MM-DD, got ${day}`);
  }
  const date = new Date(`${day}T00:00:00.000Z`);
  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== day
  ) {
    throw new BadRequestException(`invalid calendar day ${day}`);
  }
  return date;
}
