import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { ChunkedDocument } from './rag-chunk.service';

export interface PersistVersionResult {
  sectionCount: number;
  chunkCount: number;
}

/**
 * 文档版本的统一写入入口。
 *
 * 所有正文写入路径（上传 / 创建 / 正文更新 / 重建 / 回滚 / processStepChunk）
 * 都必须走这里：section 与 chunk 在同一个事务内写入，字段映射只维护一份。
 * 任一写入失败由调用方的事务整体回滚，不会留下半份结构。
 */
@Injectable()
export class DocumentPersistenceService {
  private readonly logger = new Logger(DocumentPersistenceService.name);

  async persistVersion(
    tx: Prisma.TransactionClient,
    document: { id: string; activeVersion?: number },
    chunked: ChunkedDocument,
    documentVersion: number,
  ): Promise<PersistVersionResult> {
    const sectionIds = new Map<number, string>();

    if (chunked.sections.length > 0) {
      const created = await tx.documentSection.createManyAndReturn({
        data: chunked.sections.map((section) => ({
          documentId: document.id,
          documentVersion,
          sectionIndex: section.sectionIndex,
          sectionKey: section.sectionKey,
          headingPath: section.headingPath,
          headingLevel: section.headingLevel,
          title: section.title,
          content: section.content,
          contentHash: section.contentHash,
          tokenCount: section.tokenCount,
        })),
        select: { id: true, sectionIndex: true },
      });
      for (const section of created) {
        sectionIds.set(section.sectionIndex, section.id);
      }
    }

    if (chunked.chunks.length > 0) {
      await tx.documentChunk.createMany({
        data: chunked.chunks.map((chunk) => ({
          documentId: document.id,
          chunkIndex: chunk.index,
          content: chunk.content,
          tokenCount: chunk.tokenCount,
          documentVersion,
          sectionId:
            chunk.sectionIndex === null
              ? null
              : (sectionIds.get(chunk.sectionIndex) ?? null),
          sectionIndex: chunk.sectionIndex,
          headingPath: chunk.headingPath,
          charStart: chunk.charStart,
          charEnd: chunk.charEnd,
          contentHash: chunk.contentHash,
        })),
      });
    }

    // 章节级增量：与上一 active 版本比对，未变内容直接继承向量与摘要。
    // 必须在本事务内做：新版本行与继承值一起可见，不会出现「行有了、向量还没补」。
    await this.reuseUnchangedContent(
      tx,
      document.id,
      documentVersion,
      document.activeVersion ?? 0,
    );

    return {
      sectionCount: sectionIds.size,
      chunkCount: chunked.chunks.length,
    };
  }

  /**
   * 从上一 active 版本复制未变 section 的摘要与 chunk 向量。
   *
   * 匹配键是 `section_key + content_hash`（chunk 还需同 section_index）：
   * - 只按位置匹配会在中间插入一节时整篇错位；
   * - 只按标题匹配会把正文改过的章节也当成未变。
   * 内容哈希算法与 `sectionSummaryHash` 同源，保证「摘要可复用」判断一致。
   */
  private async reuseUnchangedContent(
    tx: Prisma.TransactionClient,
    documentId: string,
    documentVersion: number,
    previousActiveVersion: number,
  ): Promise<void> {
    if (!previousActiveVersion || previousActiveVersion === documentVersion) {
      return;
    }

    const reusedSections = await tx.$executeRawUnsafe(
      `UPDATE document_sections AS s
          SET summary = p.summary,
              summary_hash = p.summary_hash,
              summary_embedding = p.summary_embedding
         FROM document_sections AS p
        WHERE s.document_id = $1
          AND s.document_version = $2
          AND p.document_id = $1
          AND p.document_version = $3
          AND p.section_key = s.section_key
          AND p.content_hash IS NOT NULL
          AND p.content_hash = s.content_hash
          AND p.summary IS NOT NULL
          AND p.summary_hash IS NOT NULL`,
      documentId,
      documentVersion,
      previousActiveVersion,
    );

    // 同一 section 内出现两段完全相同的正文时目标 embedding 也一样，
    // 因此只按 content_hash 匹配不会产生语义错误；section_index 用来避免跨节错配。
    const reusedChunks = await tx.$executeRawUnsafe(
      `UPDATE document_chunks AS c
          SET embedding = p.embedding
         FROM document_chunks AS p
        WHERE c.document_id = $1
          AND c.document_version = $2
          AND p.document_id = $1
          AND p.document_version = $3
          AND c.section_index IS NOT NULL
          AND p.section_index = c.section_index
          AND c.content_hash IS NOT NULL
          AND p.content_hash = c.content_hash
          AND p.embedding IS NOT NULL`,
      documentId,
      documentVersion,
      previousActiveVersion,
    );

    if (reusedSections > 0 || reusedChunks > 0) {
      this.logger.log(
        `reuseUnchangedContent(${documentId} v${documentVersion} ← v${previousActiveVersion}): ` +
          `${reusedSections} sections, ${reusedChunks} chunks reused`,
      );
    }
  }
}
