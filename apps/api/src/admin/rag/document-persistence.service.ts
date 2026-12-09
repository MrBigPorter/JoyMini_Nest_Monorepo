import { Injectable } from '@nestjs/common';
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
  async persistVersion(
    tx: Prisma.TransactionClient,
    document: { id: string },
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

    return {
      sectionCount: sectionIds.size,
      chunkCount: chunked.chunks.length,
    };
  }
}
