import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { isPrismaUniqueConstraintError } from '@api/common/prisma/prisma-error';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { parseAuditDetails } from '@api/common/audit/audit-log.util';
import { hashCanonical } from './eval-canonical-json';
import { ComparableCase, diffCaseSets, CaseSetDiff } from './eval-case-diff';
import {
  EXTERNAL_METRIC_FAMILY,
  externalMetricFamilyForSpecVersion,
  INTERNAL_METRIC_FAMILY,
} from './judge-spec';
import {
  hasNonEmptyRequiredFacts,
  isKnowledgeEvalCase,
  validateRequiredFacts,
} from './required-facts';

interface DatasetVersionCaseRef {
  caseId: string;
  caseVersion: number;
  /** 仅在用例登记了 requiredFacts 时写入快照，保证旧版本快照与哈希不变。 */
  requiredFacts?: unknown;
}

/** 版本历史中相邻版本的用例变更摘要（按快照 {caseId, caseVersion} 计算）。 */
export interface VersionChangeSummary {
  baseVersion: number | null;
  isFirstVersion: boolean;
  total: number;
  added: number;
  modified: number;
  removed: number;
  unchanged: number;
}

export interface VersionRunMetrics {
  rateKind: 'accuracy' | 'passRate';
  rate: number | null;
  // 外部指标族（answer_accuracy）口径
  judgedCases?: number | null;
  coverage?: number | null;
  correct?: number | null;
  incorrect?: number | null;
  judgeError?: number | null;
  judgeAgreement?: number | null;
  judgeAgreementMeasured?: number | null;
  // 内部指标族（verdict3）口径
  validPassRate?: number | null;
  judged?: number | null;
  total?: number | null;
  judgeErrorRate?: number | null;
  executionErrorRate?: number | null;
}

export interface VersionLatestRun {
  id: string;
  mode: string;
  scope: string | null;
  isBaseline: boolean;
  metricFamily: string;
  judgeModel: string | null;
  judgeVendor: string | null;
  judgeSpecVersion: string | null;
  judgePromptHash: string | null;
  metricSpecVersion: string | null;
  codeVersion: string | null;
  variableMappingVersionId: string | null;
  knowledgeFingerprint: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  metrics: VersionRunMetrics;
}

export interface DatasetVersionHistoryItem {
  [key: string]: unknown;
  publishReason: string | null;
  createdByName: string | null;
  changeSummary: VersionChangeSummary;
  latestRun: VersionLatestRun | null;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const numberOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const stringOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

const timeOf = (value: unknown): number => {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
};

/** 按钉住版本还原后的用例内容。 */
export interface PinnedDatasetCase {
  caseId: string;
  caseVersion: number;
  externalKey: string | null;
  question: string;
  answer: string;
  expect: unknown;
  tags: unknown;
  expected: unknown;
  expectedAnswer: string | null;
  requiredFacts: unknown;
  metadata: unknown;
}

/**
 * 数据集版本服务。
 *
 * 不变式：
 * - 发布即快照：版本行创建后没有任何更新路径，内容 hash 与用例版本列表不变。
 * - 激活/回滚只切换 `AiEvalDataset.activeVersionId`；历史运行按其钉住版本解释。
 * - 同一数据集相同内容只产生一个版本（唯一键 + advisory xact lock 兜底并发）。
 */
@Injectable()
export class EvalDatasetVersionService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly audit?: AuditLogService,
  ) {}

  async listVersions(datasetId: string): Promise<DatasetVersionHistoryItem[]> {
    await this.assertDataset(datasetId);
    const versions = await this.prisma.evalDatasetVersion.findMany({
      where: { datasetId },
      orderBy: { version: 'desc' },
    });
    if (versions.length === 0) return [];

    const sortedDesc = [...versions].sort((a, b) => b.version - a.version);
    const changeByVersionId = new Map<string, VersionChangeSummary>();
    const ascending = [...sortedDesc].reverse();
    for (let i = 0; i < ascending.length; i += 1) {
      const current = ascending[i];
      const previous = i > 0 ? ascending[i - 1] : null;
      changeByVersionId.set(
        current.id,
        this.computeChangeSummary(previous, current),
      );
    }

    const createdByIds = [
      ...new Set(
        sortedDesc
          .map((row) => row.createdBy)
          .filter(
            (id): id is string => typeof id === 'string' && id.length > 0,
          ),
      ),
    ];
    const needAuditReason = sortedDesc.some((row) => !row.reason);
    const versionIds = sortedDesc.map((row) => row.id);

    const [admins, auditLogs, runs] = await Promise.all([
      createdByIds.length > 0
        ? this.prisma.adminUser.findMany({
            where: { id: { in: createdByIds } },
            select: { id: true, username: true },
          })
        : Promise.resolve([]),
      needAuditReason
        ? this.prisma.adminOperationLog.findMany({
            where: {
              module: AUDIT_MODULE.EVAL,
              action: AUDIT_ACTION.EVAL_DATASET_VERSION_PUBLISH,
              details: { contains: datasetId },
            },
            select: { details: true },
            orderBy: { createdAt: 'asc' },
          })
        : Promise.resolve([]),
      this.prisma.aiEvalRun.findMany({
        where: {
          datasetVersionId: { in: versionIds },
          status: 'COMPLETED',
        },
        select: {
          id: true,
          datasetVersionId: true,
          mode: true,
          scope: true,
          isBaseline: true,
          metricFamily: true,
          judgeModel: true,
          judgeVendor: true,
          judgeSpecVersion: true,
          judgePromptHash: true,
          metricSpecVersion: true,
          codeVersion: true,
          variableMappingVersionId: true,
          knowledgeFingerprint: true,
          startedAt: true,
          finishedAt: true,
          summary: true,
        },
      }),
    ]);

    const nameById = new Map<string, string | null>(
      admins.map((row) => [row.id, stringOrNull(row.username)]),
    );
    const auditReasonByVersionId = this.pickPublishReasons(
      datasetId,
      auditLogs,
    );
    const runsByVersionId = new Map<string, Array<Record<string, unknown>>>();
    for (const run of runs as Array<Record<string, unknown>>) {
      const versionId = stringOrNull(run.datasetVersionId);
      if (!versionId || !versionIds.includes(versionId)) continue;
      const list = runsByVersionId.get(versionId) ?? [];
      list.push(run);
      runsByVersionId.set(versionId, list);
    }

    return sortedDesc.map((version) => {
      const persistedReason = stringOrNull(version.reason);
      return {
        ...version,
        publishReason:
          persistedReason ?? auditReasonByVersionId.get(version.id) ?? null,
        createdByName:
          typeof version.createdBy === 'string'
            ? (nameById.get(version.createdBy) ?? null)
            : null,
        changeSummary: changeByVersionId.get(version.id) ?? {
          baseVersion: null,
          isFirstVersion: true,
          total: 0,
          added: 0,
          modified: 0,
          removed: 0,
          unchanged: 0,
        },
        latestRun: this.pickLatestRun(runsByVersionId.get(version.id) ?? []),
      };
    });
  }

  /**
   * 相邻两版字段级差异明细；首版把全部用例列在 added 中。
   * 版本快照须属于当前数据集，否则视为不存在。
   */
  async readVersionChanges(datasetId: string, versionId: string) {
    const version = await this.getVersion(datasetId, versionId);
    const previous = await this.prisma.evalDatasetVersion.findFirst({
      where: { datasetId, version: { lt: version.version } },
      orderBy: { version: 'desc' },
    });
    const [currentCases, previousCases] = await Promise.all([
      this.readPinnedCases(datasetId, version.id),
      previous
        ? this.readPinnedCases(datasetId, previous.id)
        : Promise.resolve([]),
    ]);
    const diff = diffCaseSets(
      previousCases.map((item) => this.toComparableCase(item)),
      currentCases.map((item) => this.toComparableCase(item)),
    );
    return {
      versionId: version.id,
      version: version.version,
      baseVersion: previous?.version ?? null,
      isFirstVersion: !previous,
      summary: diff.summary,
      added: diff.added,
      modified: diff.modified,
      removed: diff.removed,
      unchanged: diff.unchanged,
    };
  }

  private toComparableCase(item: PinnedDatasetCase): ComparableCase {
    return {
      caseId: item.caseId,
      caseVersion: item.caseVersion,
      externalKey: item.externalKey,
      question: item.question,
      answer: item.answer,
      expect: item.expect,
      expected: item.expected,
      expectedAnswer: item.expectedAnswer,
      requiredFacts: item.requiredFacts,
      metadata: item.metadata,
      tags: item.tags,
    };
  }

  private computeChangeSummary(
    previous: any,
    current: any,
  ): VersionChangeSummary {
    const currentRefs = this.parseCaseRefs(current);
    if (!previous) {
      return {
        baseVersion: null,
        isFirstVersion: true,
        total: currentRefs.length,
        added: currentRefs.length,
        modified: 0,
        removed: 0,
        unchanged: 0,
      };
    }
    const previousRefs = this.parseCaseRefs(previous);
    const prevByCaseId = new Map(
      previousRefs.map((ref) => [ref.caseId, ref.caseVersion]),
    );
    const currentIds = new Set(currentRefs.map((ref) => ref.caseId));
    let added = 0;
    let modified = 0;
    let unchanged = 0;
    for (const ref of currentRefs) {
      if (!prevByCaseId.has(ref.caseId)) {
        added += 1;
      } else if (prevByCaseId.get(ref.caseId) === ref.caseVersion) {
        unchanged += 1;
      } else {
        modified += 1;
      }
    }
    const removed = previousRefs.filter(
      (ref) => !currentIds.has(ref.caseId),
    ).length;
    return {
      baseVersion: previous.version,
      isFirstVersion: false,
      total: currentRefs.length,
      added,
      modified,
      removed,
      unchanged,
    };
  }

  private parseCaseRefs(version: any): DatasetVersionCaseRef[] {
    const entries = version.cases as unknown;
    if (!Array.isArray(entries)) {
      throw new BadRequestException('数据集版本快照格式非法');
    }
    return entries as DatasetVersionCaseRef[];
  }

  private pickPublishReasons(
    datasetId: string,
    logs: Array<{ details?: string | null }>,
  ): Map<string, string> {
    const byVersionId = new Map<string, string>();
    for (const log of logs) {
      const details = parseAuditDetails(log.details)?.details;
      if (!details || details.target !== datasetId) continue;
      if (typeof details.to !== 'string') continue;
      const reason =
        typeof details.reason === 'string' ? details.reason.trim() : '';
      if (!reason) continue;
      const separator = details.to.indexOf(':');
      if (separator < 0) continue;
      const versionId = details.to.slice(separator + 1);
      if (!versionId || byVersionId.has(versionId)) continue;
      byVersionId.set(versionId, reason);
    }
    return byVersionId;
  }

  private pickLatestRun(
    runs: Array<Record<string, unknown>>,
  ): VersionLatestRun | null {
    if (runs.length === 0) return null;
    const isFullScope = (run: Record<string, unknown>) => {
      const scope = run.scope;
      return scope == null || scope === '' || scope === 'full';
    };
    const fullRuns = runs.filter(isFullScope);
    if (fullRuns.length === 0) return null;
    const byNewest = (a: Record<string, unknown>, b: Record<string, unknown>) =>
      timeOf(b.finishedAt ?? b.startedAt) - timeOf(a.finishedAt ?? a.startedAt);
    const baselines = fullRuns.filter((run) => run.isBaseline === true);
    const chosen = (
      baselines.length > 0 ? baselines.sort(byNewest) : fullRuns.sort(byNewest)
    )[0];
    return this.normalizeRun(chosen);
  }

  private normalizeRun(run: Record<string, unknown>): VersionLatestRun {
    const summary = asRecord(run.summary);
    const metricFamily =
      stringOrNull(run.metricFamily) ??
      stringOrNull(summary.metricFamily) ??
      (run.mode === 'EXTERNAL'
        ? externalMetricFamilyForSpecVersion(
            stringOrNull(run.metricSpecVersion),
          )
        : INTERNAL_METRIC_FAMILY);
    const isExternal =
      metricFamily === EXTERNAL_METRIC_FAMILY ||
      metricFamily.startsWith('answer_accuracy');
    const metrics: VersionRunMetrics = isExternal
      ? {
          rateKind: 'accuracy',
          rate: numberOrNull(summary.accuracy),
          judgedCases: numberOrNull(summary.judgedCases),
          coverage: numberOrNull(summary.coverage),
          correct: numberOrNull(summary.correct),
          incorrect: numberOrNull(summary.incorrect),
          judgeError: numberOrNull(summary.judgeError),
          judgeAgreement: numberOrNull(summary.judgeAgreement),
          judgeAgreementMeasured: numberOrNull(summary.judgeAgreementMeasured),
        }
      : {
          rateKind: 'passRate',
          rate: numberOrNull(summary.passRate),
          validPassRate: numberOrNull(summary.validPassRate),
          judged: numberOrNull(summary.judged),
          total: numberOrNull(summary.total),
          judgeErrorRate: numberOrNull(summary.judgeErrorRate),
          executionErrorRate: numberOrNull(summary.executionErrorRate),
        };
    return {
      id: String(run.id),
      mode: String(run.mode ?? ''),
      scope: stringOrNull(run.scope),
      isBaseline: run.isBaseline === true,
      metricFamily,
      judgeModel: stringOrNull(run.judgeModel),
      judgeVendor: stringOrNull(run.judgeVendor),
      judgeSpecVersion: stringOrNull(run.judgeSpecVersion),
      judgePromptHash: stringOrNull(run.judgePromptHash),
      metricSpecVersion: stringOrNull(run.metricSpecVersion),
      codeVersion: stringOrNull(run.codeVersion),
      variableMappingVersionId: stringOrNull(run.variableMappingVersionId),
      knowledgeFingerprint: stringOrNull(run.knowledgeFingerprint),
      startedAt: (run.startedAt as Date) ?? null,
      finishedAt: (run.finishedAt as Date) ?? null,
      metrics,
    };
  }

  async getActiveVersion(datasetId: string) {
    const dataset = await this.prisma.aiEvalDataset.findUnique({
      where: { id: datasetId },
      select: { activeVersionId: true },
    });
    if (!dataset) throw new NotFoundException('数据集不存在');
    if (!dataset.activeVersionId) {
      throw new NotFoundException('数据集尚未发布任何版本');
    }
    return this.getVersion(datasetId, dataset.activeVersionId);
  }

  async getVersion(datasetId: string, versionId: string) {
    const version = await this.prisma.evalDatasetVersion.findFirst({
      where: { id: versionId, datasetId },
    });
    if (!version) throw new NotFoundException('数据集版本不存在');
    return version;
  }

  /**
   * 发布当前有效用例为不可变版本，并切换激活指针。
   * 重复发布同一内容不会产生新版本，只把指针指回已有版本。
   */
  async publish(datasetId: string, actorId?: string, reason?: string) {
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        await this.lockKey(tx, datasetId);

        const dataset = await tx.aiEvalDataset.findUnique({
          where: { id: datasetId },
          include: {
            cases: {
              where: { isDeleted: false },
              orderBy: { id: 'asc' },
              select: {
                id: true,
                version: true,
                expectedAnswer: true,
                requiredFacts: true,
                tags: true,
                metadata: true,
              },
            },
          },
        });
        if (!dataset) throw new NotFoundException('数据集不存在');
        if (dataset.deletedAt) {
          throw new BadRequestException('数据集已删除，无法发布版本');
        }

        const snapshot: DatasetVersionCaseRef[] = dataset.cases.map((row) => ({
          caseId: row.id,
          caseVersion: row.version,
          ...(row.requiredFacts != null
            ? { requiredFacts: row.requiredFacts }
            : {}),
        }));
        const contentHash = hashCanonical({
          inputSchema: dataset.inputSchema ?? null,
          expectedOutputSchema: dataset.expectedOutputSchema ?? null,
          cases: snapshot,
        });

        const existing = await tx.evalDatasetVersion.findUnique({
          where: { datasetId_contentHash: { datasetId, contentHash } },
        });
        if (existing) {
          await tx.aiEvalDataset.update({
            where: { id: datasetId },
            data: { activeVersionId: existing.id },
          });
          return { version: existing, created: false };
        }

        // 新版本发布校验：知识用例必须登记结构化必答事实。
        // 外部 harness 的 e2e 快照数据集由采集侧拥有，缺参照时运行期兜底 missing_reference。
        if (!dataset.name?.startsWith('e2e:')) {
          this.assertKnowledgeCasesHaveRequiredFacts(dataset.cases);
        }

        const aggregate = await tx.evalDatasetVersion.aggregate({
          where: { datasetId },
          _max: { version: true },
        });
        const normalizedReason = reason?.trim() || null;
        const version = await tx.evalDatasetVersion.create({
          data: {
            datasetId,
            version: (aggregate._max.version ?? 0) + 1,
            contentHash,
            cases: snapshot as unknown as Prisma.InputJsonValue,
            reason: normalizedReason,
            createdBy: actorId,
          },
        });
        await tx.aiEvalDataset.update({
          where: { id: datasetId },
          data: { activeVersionId: version.id },
        });
        return { version, created: true };
      });
      if (this.audit) {
        await this.audit
          .record({
            module: AUDIT_MODULE.EVAL,
            action: AUDIT_ACTION.EVAL_DATASET_VERSION_PUBLISH,
            target: datasetId,
            to: `v${result.version.version}:${result.version.id}`,
            reason: reason ?? null,
            actorId: actorId ?? null,
          })
          .catch(() => undefined);
      }
      return result;
    } catch (error) {
      if (isPrismaUniqueConstraintError(error)) {
        throw new ConflictException(
          '数据集版本发布冲突，请重试（同一内容只会产生一个版本）',
        );
      }
      throw error;
    }
  }

  /** 发布前校验：知识用例缺 requiredFacts 或结构非法按字段级错误拦截。 */
  private assertKnowledgeCasesHaveRequiredFacts(
    cases: Array<{
      id: string;
      expectedAnswer?: string | null;
      requiredFacts?: unknown;
      tags?: unknown;
      metadata?: unknown;
    }>,
  ): void {
    const issues: Array<{
      caseId: string;
      field: string;
      path: string;
      code: string;
      reason: string;
    }> = [];
    for (const row of cases) {
      if (
        isKnowledgeEvalCase(row) &&
        !hasNonEmptyRequiredFacts(row.requiredFacts)
      ) {
        issues.push({
          caseId: row.id,
          field: 'requiredFacts',
          path: 'requiredFacts',
          code: 'required',
          reason: '知识用例必须登记结构化必答事实 requiredFacts',
        });
        continue;
      }
      for (const issue of validateRequiredFacts(row.requiredFacts)) {
        issues.push({
          caseId: row.id,
          field: issue.field,
          path: issue.path,
          code: issue.code,
          reason: issue.reason,
        });
      }
    }
    if (issues.length === 0) return;
    throw new BadRequestException({
      message: `发布校验失败：${issues
        .slice(0, 20)
        .map((i) => `[${i.caseId}] ${i.path}: ${i.reason}`)
        .join('; ')}`,
      issues: issues.slice(0, 100),
    });
  }

  /** 激活/回滚：只切指针，版本内容与历史运行不动。 */
  async activate(datasetId: string, versionId: string) {
    const version = await this.prisma.evalDatasetVersion.findFirst({
      where: { id: versionId, datasetId },
      select: { id: true },
    });
    if (!version) throw new NotFoundException('数据集版本不存在');
    return this.prisma.aiEvalDataset.update({
      where: { id: datasetId },
      data: { activeVersionId: version.id },
      include: { activeVersion: true },
    });
  }

  /**
   * 按钉住版本读取用例内容。
   * 优先读 `AiEvalCaseVersion` 的历史快照；缺失时回退当前行（仅限版本号一致）。
   */
  async readPinnedCases(
    datasetId: string,
    versionId: string,
  ): Promise<PinnedDatasetCase[]> {
    const version = await this.getVersion(datasetId, versionId);
    const entries = version.cases as unknown as DatasetVersionCaseRef[];
    if (!Array.isArray(entries)) {
      throw new BadRequestException('数据集版本快照格式非法');
    }
    if (entries.length === 0) return [];

    const caseIds = [...new Set(entries.map((entry) => entry.caseId))];
    const versions = [...new Set(entries.map((entry) => entry.caseVersion))];
    const [history, current] = await Promise.all([
      this.prisma.aiEvalCaseVersion.findMany({
        where: { caseId: { in: caseIds }, version: { in: versions } },
      }),
      this.prisma.aiEvalCase.findMany({ where: { id: { in: caseIds } } }),
    ]);

    return entries.map((entry) => {
      const historical = history.find(
        (row) =>
          row.caseId === entry.caseId && row.version === entry.caseVersion,
      );
      const liveRow = current.find((row) => row.id === entry.caseId);
      if (historical) {
        return {
          caseId: historical.caseId,
          caseVersion: historical.version,
          externalKey: liveRow?.externalKey ?? null,
          question: historical.question,
          answer: historical.answer,
          expect: historical.expect,
          tags: historical.tags,
          expected: historical.expected,
          expectedAnswer: historical.expectedAnswer,
          requiredFacts:
            historical.requiredFacts ?? entry.requiredFacts ?? null,
          metadata: historical.metadata,
        };
      }
      const live = current.find(
        (row) => row.id === entry.caseId && row.version === entry.caseVersion,
      );
      if (live) {
        return {
          caseId: live.id,
          caseVersion: live.version,
          externalKey: live.externalKey ?? null,
          question: live.question,
          answer: live.answer,
          expect: live.expect,
          tags: live.tags,
          expected: live.expected,
          expectedAnswer: live.expectedAnswer,
          requiredFacts: live.requiredFacts ?? entry.requiredFacts ?? null,
          metadata: live.metadata,
        };
      }
      throw new NotFoundException(
        `用例 ${entry.caseId} 的 v${entry.caseVersion} 内容不存在，版本快照可能已损坏`,
      );
    });
  }

  private async assertDataset(datasetId: string): Promise<void> {
    const dataset = await this.prisma.aiEvalDataset.findUnique({
      where: { id: datasetId },
      select: { id: true },
    });
    if (!dataset) throw new NotFoundException('数据集不存在');
  }

  /** 同一数据集的版本号分配串行化，避免并发发布拿到同一版本号。 */
  private async lockKey(
    tx: Prisma.TransactionClient,
    datasetId: string,
  ): Promise<void> {
    await tx.$queryRawUnsafe(
      'SELECT pg_advisory_xact_lock(hashtext($1))::text',
      `eval-dataset-version:${datasetId}`,
    );
  }
}
