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
  canonicalRequiredFactsV2,
  datasetContractVersionOfSnapshot,
  EvalRequiredFactsContractVersion,
  parseRequiredFactsContractExemption,
  RequiredFactsContractExemption,
  requiredFactsFingerprintOfSnapshot,
  REQUIRED_FACTS_V2_CONTRACT_VERSION,
} from './required-facts';
import { collectRequiredFactsPublishIssues } from './required-facts-provenance';

interface DatasetVersionCaseRef {
  caseId: string;
  caseVersion: number;
  /** 仅在用例登记了 requiredFacts 时写入快照，保证旧版本快照与哈希不变。 */
  requiredFacts?: unknown;
}

export type DatasetVersionContractStatus = 'verified' | 'exempt';

export interface DatasetVersionSnapshotMeta {
  cases: DatasetVersionCaseRef[];
  contractVersion: EvalRequiredFactsContractVersion;
  contractStatus: DatasetVersionContractStatus;
  requiredFactsFingerprint: string | null;
  requiredFactsContractExemption: RequiredFactsContractExemption | null;
}

/**
 * 解析版本快照。历史版本是数组，按 legacy_v1 派生；新版本是带契约元数据的对象。
 * 解析只读，不改写历史内容。
 */
export function parseDatasetVersionSnapshot(
  raw: unknown,
): DatasetVersionSnapshotMeta {
  if (Array.isArray(raw)) {
    const cases = raw as DatasetVersionCaseRef[];
    return {
      cases,
      contractVersion: datasetContractVersionOfSnapshot({ cases }),
      contractStatus: 'verified',
      requiredFactsFingerprint: requiredFactsFingerprintOfSnapshot({ cases }),
      requiredFactsContractExemption: null,
    };
  }
  const record = asRecord(raw);
  const cases = Array.isArray(record.cases)
    ? (record.cases as DatasetVersionCaseRef[])
    : [];
  const contractVersion: EvalRequiredFactsContractVersion =
    record.contractVersion === REQUIRED_FACTS_V2_CONTRACT_VERSION ||
    record.contractVersion === 'legacy_v1'
      ? record.contractVersion
      : datasetContractVersionOfSnapshot({ cases });
  const contractStatus: DatasetVersionContractStatus =
    record.contractStatus === 'exempt' ? 'exempt' : 'verified';
  const rawExemption = record.requiredFactsContractExemption;
  const exemptionParsed = parseRequiredFactsContractExemption({
    requiredFactsContractExemption: rawExemption,
  });
  return {
    cases,
    contractVersion,
    contractStatus,
    requiredFactsFingerprint:
      typeof record.requiredFactsFingerprint === 'string'
        ? record.requiredFactsFingerprint
        : requiredFactsFingerprintOfSnapshot({ cases }),
    requiredFactsContractExemption: exemptionParsed.exemption,
  };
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
      const meta = parseDatasetVersionSnapshot(version.cases);
      return {
        ...version,
        contractVersion: meta.contractVersion,
        contractStatus: meta.contractStatus,
        requiredFactsFingerprint: meta.requiredFactsFingerprint,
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
    const meta = parseDatasetVersionSnapshot(version.cases);
    return {
      versionId: version.id,
      version: version.version,
      baseVersion: previous?.version ?? null,
      isFirstVersion: !previous,
      contractVersion: meta.contractVersion,
      contractStatus: meta.contractStatus,
      requiredFactsFingerprint: meta.requiredFactsFingerprint,
      summary: diff.summary,
      added: diff.added,
      modified: diff.modified,
      removed: diff.removed,
      unchanged: diff.unchanged,
    };
  }

  /**
   * 按数据集版本列出待复核来源：知识库版本更新后，快照里的来源可能不再指向激活版。
   * 只读解析当前激活知识库，不改写历史版本；发布新版本时同类问题会被闸门拦截。
   */
  async listSourceReviewItems(datasetId: string, versionId: string) {
    const version = await this.getVersion(datasetId, versionId);
    const meta = parseDatasetVersionSnapshot(version.cases);
    const pinned = await this.readPinnedCases(datasetId, versionId);
    const issues = await collectRequiredFactsPublishIssues(
      pinned.map((item) => ({
        id: item.caseId,
        expectedAnswer: item.expectedAnswer,
        requiredFacts: item.requiredFacts,
        tags: item.tags,
        metadata: item.metadata,
        expected: item.expected,
      })),
      this.prisma as any,
    );
    const staleCodes = new Set([
      'stale_document_version',
      'chunk_version_mismatch',
      'doc_not_found',
      'document_version_not_found',
      'document_version_mismatch',
      'chunk_not_found',
      'chunk_document_mismatch',
      'chunk_heading_missing',
      'section_path_mismatch',
      'exact_source_incomplete',
    ]);
    const items = issues
      .filter((issue) => issue.path.includes('sourceRefs'))
      .map((issue) => ({
        ...issue,
        stale: staleCodes.has(issue.code),
      }));
    return {
      datasetId,
      versionId: version.id,
      version: version.version,
      contractVersion: meta.contractVersion,
      contractStatus: meta.contractStatus,
      requiredFactsFingerprint: meta.requiredFactsFingerprint,
      items,
      total: items.length,
      staleCount: items.filter((item) => item.stale).length,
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
    if (
      !Array.isArray(entries) &&
      !(entries && typeof entries === 'object' && Array.isArray((entries as any).cases))
    ) {
      throw new BadRequestException('数据集版本快照格式非法');
    }
    return parseDatasetVersionSnapshot(entries).cases;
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
                expected: true,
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

        const exemptionResult = parseRequiredFactsContractExemption(
          dataset.metadata,
        );
        if (exemptionResult.error) {
          throw new BadRequestException({
            message: `发布校验失败：${exemptionResult.error}`,
            issues: [
              {
                field: 'metadata.requiredFactsContractExemption',
                path: 'metadata.requiredFactsContractExemption',
                code: 'invalid_exemption',
                reason: exemptionResult.error,
              },
            ],
          });
        }
        const exemption = exemptionResult.exemption;
        const contractStatus: DatasetVersionContractStatus = exemption
          ? 'exempt'
          : 'verified';
        // 显式豁免跳过必答事实契约校验；名称/前缀不再构成隐式豁免。
        if (!exemption) {
          await this.assertPublishContract(tx, dataset.cases);
        }

        const contractVersion = datasetContractVersionOfSnapshot({
          cases: snapshot,
        });
        const requiredFactsFingerprint =
          requiredFactsFingerprintOfSnapshot({ cases: snapshot });
        const useStructuredSnapshot =
          contractVersion === REQUIRED_FACTS_V2_CONTRACT_VERSION ||
          contractStatus === 'exempt';
        const snapshotPayload = useStructuredSnapshot
          ? {
              contractVersion,
              contractStatus,
              requiredFactsFingerprint,
              ...(exemption
                ? { requiredFactsContractExemption: exemption }
                : {}),
              cases: snapshot,
            }
          : snapshot;
        const hashPayload = useStructuredSnapshot
          ? {
              inputSchema: dataset.inputSchema ?? null,
              expectedOutputSchema: dataset.expectedOutputSchema ?? null,
              cases: {
                contractVersion,
                contractStatus,
                requiredFactsFingerprint,
                ...(exemption
                  ? { requiredFactsContractExemption: exemption }
                  : {}),
                cases: snapshot.map((ref) =>
                  ref.requiredFacts !== undefined
                    ? {
                        ...ref,
                        requiredFacts:
                          canonicalRequiredFactsV2(ref.requiredFacts) ??
                          ref.requiredFacts,
                      }
                    : ref,
                ),
              },
            }
          : {
              inputSchema: dataset.inputSchema ?? null,
              expectedOutputSchema: dataset.expectedOutputSchema ?? null,
              cases: snapshot,
            };
        const contentHash = hashCanonical(hashPayload);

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
            cases: snapshotPayload as unknown as Prisma.InputJsonValue,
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

  /**
   * 发布前校验：契约 v2 结构 + 激活知识库来源解析（同一发布事务、批量查询）。
   * 不调用 LLM；错误按用例/事实/字段路径汇总并截断。
   */
  private async assertPublishContract(
    tx: Prisma.TransactionClient,
    cases: Array<{
      id: string;
      expectedAnswer?: string | null;
      requiredFacts?: unknown;
      tags?: unknown;
      metadata?: unknown;
      expected?: unknown;
    }>,
  ): Promise<void> {
    const issues = await collectRequiredFactsPublishIssues(cases, tx as any);
    if (issues.length === 0) return;
    throw new BadRequestException({
      message: `发布校验失败：${issues
        .slice(0, 20)
        .map(
          (i) =>
            `[${i.caseId}${i.factId ? `/${i.factId}` : ''}] ${i.path}: ${i.reason}`,
        )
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
    const entries = this.parseCaseRefs(version);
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
