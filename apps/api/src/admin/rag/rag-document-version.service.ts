import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { sha256 } from '@api/common/crypto.util';
import { RagChunkService } from './rag-chunk.service';
import { RagQualityService } from './rag-quality.service';
import { DocumentPersistenceService } from './document-persistence.service';
import { RAG_EMBEDDING_QUEUE } from './rag-embedding-queue.constants';
import { enqueueDocumentProcessing } from './rag-enqueue.util';
import { writeDocumentSnapshot } from './knowledge-version.util';

export interface ListVersionsOptions {
  /** 从该版本号之后开始取（不含），按版本倒序。 */
  cursor?: number;
  pageSize?: number;
}

export interface RollbackVersionInput {
  expectedVersion: number;
  reason?: string;
}

class CasConflictError extends Error {}

/**
 * 知识正文版本快照与恢复。
 *
 * 快照在 create / upload / updateContent 写入路径上随业务事务落库；
 * 回滚不直接指回旧 chunk，而是「以旧正文创建一个新版本」：
 * 重切 → 重向量化 → 激活。这样正文、chunks、activeVersion 始终一致，
 * 旧 chunk 过了保留期也不影响恢复能力。
 */
@Injectable()
export class RagDocumentVersionService {
  private readonly logger = new Logger(RagDocumentVersionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ragChunkService: RagChunkService,
    private readonly ragQualityService: RagQualityService,
    private readonly documentPersistence: DocumentPersistenceService,
    @InjectQueue(RAG_EMBEDDING_QUEUE)
    private readonly ragEmbeddingQueue: Queue,
    private readonly auditLog: AuditLogService,
  ) {}

  async listVersions(documentId: string, opts: ListVersionsOptions = {}) {
    await this.assertDocument(documentId, { includeDeleted: true });

    const pageSize = Math.min(Math.max(opts.pageSize ?? 20, 1), 100);
    const rows = await this.prisma.knowledgeDocumentVersion.findMany({
      where: {
        documentId,
        ...(opts.cursor ? { version: { lt: opts.cursor } } : {}),
      },
      orderBy: { version: 'desc' },
      take: pageSize + 1,
    });

    const hasMore = rows.length > pageSize;
    const page = hasMore ? rows.slice(0, pageSize) : rows;
    const list = page.map(({ content, ...rest }) => ({
      ...rest,
      contentLength: content.length,
    }));

    return {
      list,
      nextCursor: hasMore ? list[list.length - 1].version : null,
    };
  }

  async getVersion(documentId: string, version: number) {
    const snapshot = await this.prisma.knowledgeDocumentVersion.findUnique({
      where: { documentId_version: { documentId, version } },
    });
    if (!snapshot) {
      throw new NotFoundException(
        `Document ${documentId} has no version v${version}`,
      );
    }
    return snapshot;
  }

  /** 对比「目标快照正文」与「当前正文」，供运营确认回滚影响。 */
  async diffVersion(documentId: string, version: number) {
    const doc = await this.assertDocument(documentId);
    const snapshot = await this.getVersion(documentId, version);

    const diff = this.ragQualityService.computeDiff(
      snapshot.content,
      doc.content,
    );

    return {
      documentId,
      fromVersion: version,
      toVersion: doc.version,
      ...diff,
    };
  }

  async rollback(
    documentId: string,
    toVersion: number,
    input: RollbackVersionInput,
    actorId?: string,
  ) {
    const doc = await this.assertDocument(documentId);
    const snapshot = await this.getVersion(documentId, toVersion);

    if (snapshot.version === doc.version) {
      throw new ConflictException(
        `目标版本 v${toVersion} 已是当前最新版本，无需回滚`,
      );
    }

    const chunked = await this.ragChunkService.chunkForIngest(
      snapshot.content,
      snapshot.title,
    );
    const quality = this.ragQualityService.check(
      snapshot.content,
      Buffer.byteLength(snapshot.content, 'utf8'),
    );

    let updated: Awaited<
      ReturnType<typeof this.prisma.knowledgeDocument.update>
    >;
    try {
      updated = await this.prisma.$transaction(async (tx) => {
        // CAS：只有「当前版本仍是运营看到的那一版」才允许回滚，
        // 两个并发回滚只有一个能成功，另一个拿到 409。
        const { count } = await tx.knowledgeDocument.updateMany({
          where: {
            id: documentId,
            version: input.expectedVersion,
            deletedAt: null,
          },
          data: {
            content: snapshot.content,
            contentHash: snapshot.contentHash ?? sha256(snapshot.content),
            title: snapshot.title,
            domain: snapshot.domain,
            keywords: snapshot.keywords,
            contentType: snapshot.contentType,
            priority: snapshot.priority,
            qualityScore: quality.overallScore,
            qualityFlags:
              quality.flags.length > 0 ? quality.flags.join(',') : null,
            parseChecks: quality.checks as unknown as object,
            version: { increment: 1 },
            processStatus: 'chunked',
            sectionCount:
              chunked.sections.length > 0 ? chunked.sections.length : null,
            processError: null,
            processFailedAt: null,
            processFailedStage: null,
            processAttempts: 0,
          },
        });
        if (count !== 1) throw new CasConflictError();

        const next = await tx.knowledgeDocument.findUniqueOrThrow({
          where: { id: documentId },
        });

        await this.documentPersistence.persistVersion(
          tx,
          next,
          chunked,
          next.version,
        );

        await writeDocumentSnapshot(tx, next, {
          source: 'rollback',
          restoredFromVersion: toVersion,
          createdBy: actorId ?? null,
        });

        await this.auditLog.recordTx(tx, {
          module: AUDIT_MODULE.KNOWLEDGE,
          action: AUDIT_ACTION.KNOWLEDGE_ROLLBACK,
          target: documentId,
          from: `v${input.expectedVersion}`,
          to: `v${next.version}`,
          reason: input.reason,
        });

        return next;
      });
    } catch (error) {
      if (error instanceof CasConflictError) {
        throw new ConflictException(
          `文档已被其他操作更新（期望 v${input.expectedVersion}），请刷新后重试`,
        );
      }
      throw error;
    }

    let queued = false;
    try {
      await enqueueDocumentProcessing(this.ragEmbeddingQueue, {
        documentId,
        targetVersion: updated.version,
        trigger: 'manual',
      });
      queued = true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `[version.rollback] enqueue failed for ${documentId} (v${updated.version}): ${message}`,
      );
      await this.prisma.knowledgeDocument.updateMany({
        where: { id: documentId, deletedAt: null },
        data: {
          processStatus: 'failed',
          processError: message.slice(0, 500),
          processFailedAt: new Date(),
          processFailedStage: 'enqueue',
          processAttempts: { increment: 1 },
        },
      });
    }

    return {
      document: updated,
      restoredFromVersion: toVersion,
      newVersion: updated.version,
      queued,
    };
  }

  private async assertDocument(
    documentId: string,
    opts: { includeDeleted?: boolean } = {},
  ) {
    const doc = await this.prisma.knowledgeDocument.findUnique({
      where: { id: documentId },
    });
    if (!doc) throw new NotFoundException(`Document ${documentId} not found`);
    if (doc.deletedAt && !opts.includeDeleted) {
      throw new NotFoundException(`Document ${documentId} 已被删除，请先恢复`);
    }
    return doc;
  }
}
