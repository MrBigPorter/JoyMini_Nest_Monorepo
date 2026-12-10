import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { MeilisearchService } from '@api/common/meilisearch/meilisearch.service';
import { RagEmbeddingService } from './rag-embedding.service';

/** 单个索引某一侧的核对结果。 */
export interface ReconcileIndexSide {
  /** PG active 版本中「可进索引」的行数（chunk 需有向量，section 需有摘要） */
  pg: number;
  /** 对账前 Meili 中该文档该版本的条目数 */
  meili: number;
  /** 删除的孤儿条目数（Meili 有、PG 没有） */
  deleted: number;
  /** 补写的缺失条目数（PG 有、Meili 没有） */
  added: number;
  /** PG 有但当前进不了索引的行数（无向量 / 无摘要），只报告不补写 */
  skipped: number;
}

export interface ReconcileDocumentResult {
  documentId: string;
  /** 对账依据的对外版本；软删或无 active 版本时为 null */
  activeVersion: number | null;
  /** true = 该文档不参与检索，两个索引已按 documentId 清空 */
  cleared: boolean;
  chunks: ReconcileIndexSide;
  sections: ReconcileIndexSide;
}

const EMPTY_SIDE: ReconcileIndexSide = {
  pg: 0,
  meili: 0,
  deleted: 0,
  added: 0,
  skipped: 0,
};

/**
 * RagIndexReconcileService — Meili 两个索引与 PG active 版本的对账。
 *
 * 为什么需要它：
 *   - 版本切换失败后补偿不完整、Meili 任务超时、手工改库，都会让
 *     `document_chunks` / `document_sections` 与 Meili 出现漂移；
 *   - 漂移有两种：Meili 残留孤儿（检索命中已不存在的内容）和 Meili 缺条目
 *     （向量层能查到、BM25 层查不到）。
 *
 * 契约：
 *   - 以 PG 的 activeVersion 为准，只处理该文档该版本；
 *   - 不改变 activeVersion，也不生成摘要/向量（缺摘要的 section 只报告）；
 *   - Meili 不可用或任一读写失败 → 抛错，由调用方决定阻断或记 warning；
 *   - 幂等：第二次对账 deleted=0、added=0。
 */
@Injectable()
export class RagIndexReconcileService {
  private readonly logger = new Logger(RagIndexReconcileService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly meilisearchService: MeilisearchService,
    private readonly ragEmbeddingService: RagEmbeddingService,
  ) {}

  async reconcileDocument(
    documentId: string,
  ): Promise<ReconcileDocumentResult> {
    const doc = await this.loadDocument(documentId);
    if (!doc) {
      throw new NotFoundException(`document ${documentId} not found`);
    }

    // 回收站文档与失败 stub（activeVersion=0）不参与检索：两个索引都清空。
    if (doc.deletedAt || doc.activeVersion == null || doc.activeVersion <= 0) {
      return this.clearDocument(documentId);
    }

    const version = doc.activeVersion;

    const chunkRows = await this.prisma.$queryRawUnsafe<
      { id: string; has_embedding: boolean }[]
    >(
      `SELECT id, (embedding IS NOT NULL) AS has_embedding
         FROM document_chunks
        WHERE document_id = $1 AND document_version = $2`,
      documentId,
      version,
    );
    const sectionRows = await this.prisma.$queryRawUnsafe<
      { id: string; has_summary: boolean }[]
    >(
      `SELECT id, (summary IS NOT NULL) AS has_summary
         FROM document_sections
        WHERE document_id = $1 AND document_version = $2`,
      documentId,
      version,
    );

    const indexableChunkIds = chunkRows
      .filter((row) => row.has_embedding)
      .map((row) => row.id);
    const indexableSectionIds = sectionRows
      .filter((row) => row.has_summary)
      .map((row) => row.id);

    const meiliChunkIds = await this.meilisearchService.listChunkIdsByVersion(
      documentId,
      version,
    );
    const meiliSectionIds =
      await this.meilisearchService.listSectionIdsByVersion(
        documentId,
        version,
      );

    const chunks = await this.reconcileSide({
      indexableIds: indexableChunkIds,
      meiliIds: meiliChunkIds,
      skipped: chunkRows.length - indexableChunkIds.length,
      reindex: () =>
        this.ragEmbeddingService.indexVersionChunks(documentId, version, {
          // 补写的是已经 active 的版本，必须保持可检索。
          isActiveVersion: true,
        }),
      deleteByIds: (ids) => this.meilisearchService.deleteChunksByIds(ids),
    });

    const sections = await this.reconcileSide({
      indexableIds: indexableSectionIds,
      meiliIds: meiliSectionIds,
      skipped: sectionRows.length - indexableSectionIds.length,
      reindex: () =>
        this.ragEmbeddingService.indexVersionSections(documentId, version, {
          isActiveVersion: true,
        }),
      deleteByIds: (ids) => this.meilisearchService.deleteSectionsByIds(ids),
    });

    const result: ReconcileDocumentResult = {
      documentId,
      activeVersion: version,
      cleared: false,
      chunks,
      sections,
    };
    this.logger.log(
      `[reconcile] doc=${documentId} v${version} ` +
        `chunks(pg=${chunks.pg} meili=${chunks.meili} -${chunks.deleted} +${chunks.added} skip=${chunks.skipped}) ` +
        `sections(pg=${sections.pg} meili=${sections.meili} -${sections.deleted} +${sections.added} skip=${sections.skipped})`,
    );
    return result;
  }

  /**
   * 单个索引的 diff + 修复。先补缺失、再删孤儿：
   * 两步集合不相交，顺序不影响结果；先补可以缩短「索引缺条目」的窗口。
   */
  private async reconcileSide(params: {
    indexableIds: string[];
    meiliIds: string[];
    skipped: number;
    reindex: () => Promise<number>;
    deleteByIds: (ids: string[]) => Promise<void>;
  }): Promise<ReconcileIndexSide> {
    const pgSet = new Set(params.indexableIds);
    const meiliSet = new Set(params.meiliIds);

    const missing = params.indexableIds.filter((id) => !meiliSet.has(id));
    const orphans = params.meiliIds.filter((id) => !pgSet.has(id));

    if (missing.length > 0) {
      await params.reindex();
    }
    if (orphans.length > 0) {
      await params.deleteByIds(orphans);
    }

    return {
      pg: params.indexableIds.length,
      meili: params.meiliIds.length,
      deleted: orphans.length,
      added: missing.length,
      skipped: params.skipped,
    };
  }

  /** 清空一篇文档在两个索引里的全部条目（软删 / 无 active 版本）。 */
  private async clearDocument(
    documentId: string,
  ): Promise<ReconcileDocumentResult> {
    const chunkIds =
      await this.meilisearchService.listChunkIdsByDocument(documentId);
    const sectionIds =
      await this.meilisearchService.listSectionIdsByDocument(documentId);

    await this.meilisearchService.deleteChunksByIds(chunkIds);
    await this.meilisearchService.deleteSectionsByIds(sectionIds);

    this.logger.log(
      `[reconcile] doc=${documentId} cleared: chunks -${chunkIds.length}, ` +
        `sections -${sectionIds.length}`,
    );
    return {
      documentId,
      activeVersion: null,
      cleared: true,
      chunks: {
        ...EMPTY_SIDE,
        meili: chunkIds.length,
        deleted: chunkIds.length,
      },
      sections: {
        ...EMPTY_SIDE,
        meili: sectionIds.length,
        deleted: sectionIds.length,
      },
    };
  }

  /** 文档查询；非法 UUID 与不存在统一返回 null（对账接口统一 404）。 */
  private async loadDocument(documentId: string): Promise<{
    id: string;
    activeVersion: number;
    deletedAt: Date | null;
  } | null> {
    try {
      return await this.prisma.knowledgeDocument.findUnique({
        where: { id: documentId },
        select: { id: true, activeVersion: true, deletedAt: true },
      });
    } catch {
      return null;
    }
  }
}
