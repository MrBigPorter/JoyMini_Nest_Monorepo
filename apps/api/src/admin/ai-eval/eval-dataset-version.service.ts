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
import { hashCanonical } from './eval-canonical-json';

interface DatasetVersionCaseRef {
  caseId: string;
  caseVersion: number;
}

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

  async listVersions(datasetId: string) {
    await this.assertDataset(datasetId);
    return this.prisma.evalDatasetVersion.findMany({
      where: { datasetId },
      orderBy: { version: 'desc' },
    });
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
              select: { id: true, version: true },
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

        const aggregate = await tx.evalDatasetVersion.aggregate({
          where: { datasetId },
          _max: { version: true },
        });
        const version = await tx.evalDatasetVersion.create({
          data: {
            datasetId,
            version: (aggregate._max.version ?? 0) + 1,
            contentHash,
            cases: snapshot as unknown as Prisma.InputJsonValue,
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
