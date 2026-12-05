import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { MeilisearchService } from '@api/common/meilisearch/meilisearch.service';
import { OperationLogService } from '../operation-log/operation-log.service';
import {
  RAG_DELETED_PURGE_BATCH_SIZE,
  RAG_DELETED_RETENTION_DAYS,
} from './rag.constants';

/** 事务内发现文档已被恢复（deleteMany 命中 0 行）时用它回滚整笔事务。 */
class RestoredConcurrentlyError extends Error {
  constructor() {
    super('document was restored concurrently');
  }
}

/**
 * 回收站清理：删除超过保留期的已删文档。
 *
 * 顺序是「先 Meili、后数据库」：
 *   1. Meili 删除是异步任务，可能失败；失败就跳过这篇、下轮重试，
 *      文档与分块原样保留，不产生无法定位的孤儿索引。
 *   2. 事务内先删没有 FK 级联的生成数据，再用条件删除
 *      `deleteMany({ id, deletedAt <= cutoff })` 删文档本身。
 *      删除数为 0 说明期间被恢复，抛错回滚，子表数据一并保留。
 *
 * 幂等：重跑只会命中仍然超期且仍处于删除态的文档；删已删过的行返回 0。
 */
@Injectable()
export class RagRecycleService {
  private readonly logger = new Logger(RagRecycleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly meilisearchService: MeilisearchService,
    private readonly operationLog: OperationLogService,
  ) {}

  /** 清理截止时间：now - 保留期。单独抽出便于用固定时间做边界测试。 */
  static cutoffOf(now: Date): Date {
    return new Date(
      now.getTime() - RAG_DELETED_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );
  }

  async purgeExpiredDeleted(
    now: Date = new Date(),
  ): Promise<{ documents: number; skipped: number }> {
    const cutoff = RagRecycleService.cutoffOf(now);

    const docs = await this.prisma.knowledgeDocument.findMany({
      where: { deletedAt: { lte: cutoff } },
      select: { id: true, docId: true, locale: true },
      orderBy: { deletedAt: 'asc' },
      take: RAG_DELETED_PURGE_BATCH_SIZE,
    });

    let documents = 0;
    let skipped = 0;

    for (const doc of docs) {
      // 1. 先清 Meili：删除失败或 client 不可用都跳过，文档留到下轮。
      //    先删索引再删库，避免数据库删掉后 Meili 不可用留下无法定位的孤儿索引。
      let meiliDeleted = false;
      try {
        meiliDeleted = await this.meilisearchService.deleteChunksByDocument(
          doc.id,
        );
      } catch (error) {
        meiliDeleted = false;
        const message =
          error instanceof Error ? error.message : 'Unknown error';
        this.logger.warn(
          `[rag.recycle] skip doc=${doc.id}: Meili delete failed (${message})`,
        );
      }
      if (!meiliDeleted) {
        skipped += 1;
        this.logger.warn(
          `[rag.recycle] skip doc=${doc.id}: Meili unavailable, retry next round`,
        );
        continue;
      }

      // 2. 事务内删子表 + 条件删除文档；恢复竞态整体回滚。
      let purged = 0;
      try {
        purged = await this.prisma.$transaction(
          async (tx) => {
            await tx.kbGenerationCandidate.deleteMany({
              where: { documentId: doc.id },
            });
            await tx.kbGenerationRun.deleteMany({
              where: { documentId: doc.id },
            });
            await tx.kbSyntheticGolden.deleteMany({
              where: { documentId: doc.id },
            });
            const { count } = await tx.knowledgeDocument.deleteMany({
              where: { id: doc.id, deletedAt: { lte: cutoff } },
            });
            if (count === 0) throw new RestoredConcurrentlyError();
            return count;
          },
          { timeout: 30_000 },
        );
      } catch (error) {
        if (error instanceof RestoredConcurrentlyError) {
          skipped += 1;
          this.logger.log(
            `[rag.recycle] doc=${doc.id} restored concurrently, skip`,
          );
          continue;
        }
        skipped += 1;
        const message =
          error instanceof Error ? error.message : 'Unknown error';
        this.logger.error(
          `[rag.recycle] doc=${doc.id} purge failed: ${message}`,
        );
        continue;
      }

      documents += 1;
      this.logger.log(
        `[rag.recycle] purged doc=${doc.id} (${doc.docId}/${doc.locale})`,
      );
      await this.writeOperationLog(doc);
    }

    return { documents, skipped };
  }

  /** 清理属于系统动作；日志失败不影响清理结果。 */
  private async writeOperationLog(doc: {
    id: string;
    docId: string;
    locale: string;
  }): Promise<void> {
    try {
      await this.operationLog.log({
        adminId: 'system',
        adminName: 'system',
        module: 'knowledge-base',
        action: 'purge',
        details: `清理超期已删文档 ${doc.docId}(${doc.locale}) id=${doc.id}`,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[rag.recycle] operation log failed: ${message}`);
    }
  }
}
