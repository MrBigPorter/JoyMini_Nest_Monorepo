// 依赖链会加载 meilisearch 与 p-limit（都是 ESM 包，jest 不转译 node_modules）。
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));
jest.mock('p-limit', () => ({
  __esModule: true,
  default: (_n: number) => (fn: () => any) => fn(),
}));

import { NotFoundException } from '@nestjs/common';
import { RagIndexReconcileService } from './rag-index-reconcile.service';

/**
 * 索引对账契约：
 *   - 以 PG active 版本为准，删 Meili 孤儿、补 Meili 缺失；
 *   - 幂等：第二次运行 deleted=0、added=0；
 *   - 软删 / 无 active 版本的文档清空两个索引；
 *   - Meili 失败必须抛，可观测；对账不写 PG 文档行（activeVersion 不变）。
 */
describe('RagIndexReconcileService', () => {
  const build = (
    opts: {
      doc?: {
        id: string;
        activeVersion: number;
        deletedAt: Date | null;
      } | null;
      chunks?: Array<{ id: string; has_embedding: boolean }>;
      sections?: Array<{ id: string; has_summary: boolean }>;
      meiliChunks?: string[];
      meiliSections?: string[];
      chunkIndexer?: jest.Mock;
      sectionIndexer?: jest.Mock;
    } = {},
  ) => {
    const doc =
      opts.doc === undefined
        ? { id: 'doc-1', activeVersion: 3, deletedAt: null }
        : opts.doc;
    // 对账可能被重复调用（幂等测试），按 SQL 区分返回而不是 Once。
    const chunkRows = opts.chunks ?? [{ id: 'c1', has_embedding: true }];
    const sectionRows = opts.sections ?? [{ id: 's1', has_summary: true }];
    const prisma = {
      knowledgeDocument: {
        findUnique: jest.fn().mockResolvedValue(doc),
        // 对账绝不应写文档行（尤其 activeVersion）。
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      $queryRawUnsafe: jest
        .fn()
        .mockImplementation(async (sql: string) =>
          sql.includes('document_chunks') ? chunkRows : sectionRows,
        ),
    };
    const meilisearch = {
      listChunkIdsByVersion: jest
        .fn()
        .mockResolvedValue(opts.meiliChunks ?? ['c1']),
      listSectionIdsByVersion: jest
        .fn()
        .mockResolvedValue(opts.meiliSections ?? ['s1']),
      listChunkIdsByDocument: jest.fn().mockResolvedValue([]),
      listSectionIdsByDocument: jest.fn().mockResolvedValue([]),
      deleteChunksByIds: jest.fn().mockResolvedValue(undefined),
      deleteSectionsByIds: jest.fn().mockResolvedValue(undefined),
    };
    const embedding = {
      indexVersionChunks: opts.chunkIndexer ?? jest.fn().mockResolvedValue(1),
      indexVersionSections:
        opts.sectionIndexer ?? jest.fn().mockResolvedValue(1),
    };
    const service = new RagIndexReconcileService(
      prisma as any,
      meilisearch as any,
      embedding as any,
    );
    return { service, prisma, meilisearch, embedding };
  };

  it('删除 Meili 中 PG 已不存在的孤儿 chunk，并报告两侧计数', async () => {
    const { service, prisma, meilisearch, embedding } = build({
      chunks: [
        { id: 'c1', has_embedding: true },
        { id: 'c2', has_embedding: false },
      ],
      sections: [{ id: 's1', has_summary: true }],
      meiliChunks: ['c1', 'stale-chunk'],
      meiliSections: ['s1'],
    });

    const result = await service.reconcileDocument('doc-1');

    expect(meilisearch.deleteChunksByIds).toHaveBeenCalledWith(['stale-chunk']);
    // 没有缺失条目 → 不触发重写索引。
    expect(embedding.indexVersionChunks).not.toHaveBeenCalled();
    expect(result.chunks).toEqual({
      pg: 1,
      meili: 2,
      deleted: 1,
      added: 0,
      // c2 没有向量，进不了索引，只报告。
      skipped: 1,
    });
    expect(result.sections).toEqual({
      pg: 1,
      meili: 1,
      deleted: 0,
      added: 0,
      skipped: 0,
    });
    expect(result.cleared).toBe(false);
    // 对账不写文档行，activeVersion 不变。
    expect(prisma.knowledgeDocument.updateMany).not.toHaveBeenCalled();
    expect(prisma.knowledgeDocument.update).not.toHaveBeenCalled();
  });

  it('补写 Meili 缺失条目时保持 active 版本的可见标记', async () => {
    const { service, meilisearch, embedding } = build({
      meiliChunks: [],
      meiliSections: [],
    });

    const result = await service.reconcileDocument('doc-1');

    expect(embedding.indexVersionChunks).toHaveBeenCalledWith('doc-1', 3, {
      isActiveVersion: true,
    });
    expect(embedding.indexVersionSections).toHaveBeenCalledWith('doc-1', 3, {
      isActiveVersion: true,
    });
    expect(result.chunks.added).toBe(1);
    expect(result.sections.added).toBe(1);
    expect(meilisearch.deleteChunksByIds).not.toHaveBeenCalled();
    expect(meilisearch.deleteSectionsByIds).not.toHaveBeenCalled();
  });

  it('幂等：第二次对账 deleted=0、added=0，不再写索引', async () => {
    let chunkIndex = ['c1', 'stale-chunk'];
    const { service, meilisearch, embedding } = build({
      meiliChunks: ['c1', 'stale-chunk'],
      meiliSections: ['s1'],
    });
    meilisearch.listChunkIdsByVersion.mockImplementation(async () =>
      chunkIndex.slice(),
    );
    meilisearch.deleteChunksByIds.mockImplementation(async (ids: string[]) => {
      chunkIndex = chunkIndex.filter((id) => !ids.includes(id));
    });

    await service.reconcileDocument('doc-1');
    const second = await service.reconcileDocument('doc-1');

    expect(second.chunks.deleted).toBe(0);
    expect(second.chunks.added).toBe(0);
    expect(second.chunks.meili).toBe(1);
    expect(embedding.indexVersionChunks).not.toHaveBeenCalled();
  });

  it('Meili 抛错时对账失败可观测，且不写任何索引', async () => {
    const { service, meilisearch, embedding } = build();
    meilisearch.listChunkIdsByVersion.mockRejectedValue(
      new Error('meili down'),
    );

    await expect(service.reconcileDocument('doc-1')).rejects.toThrow(
      'meili down',
    );

    expect(embedding.indexVersionChunks).not.toHaveBeenCalled();
    expect(embedding.indexVersionSections).not.toHaveBeenCalled();
    expect(meilisearch.deleteChunksByIds).not.toHaveBeenCalled();
  });

  it('软删文档清空两个索引，不改 activeVersion', async () => {
    const { service, prisma, meilisearch } = build({
      doc: { id: 'doc-1', activeVersion: 3, deletedAt: new Date() },
    });
    meilisearch.listChunkIdsByDocument.mockResolvedValue(['c1', 'c2']);
    meilisearch.listSectionIdsByDocument.mockResolvedValue(['s1']);

    const result = await service.reconcileDocument('doc-1');

    expect(meilisearch.deleteChunksByIds).toHaveBeenCalledWith(['c1', 'c2']);
    expect(meilisearch.deleteSectionsByIds).toHaveBeenCalledWith(['s1']);
    expect(result).toMatchObject({
      cleared: true,
      activeVersion: null,
      chunks: { meili: 2, deleted: 2 },
      sections: { meili: 1, deleted: 1 },
    });
    expect(prisma.knowledgeDocument.updateMany).not.toHaveBeenCalled();
  });

  it('无 active 版本的失败 stub 同样清空两侧索引', async () => {
    const { service, meilisearch } = build({
      doc: { id: 'doc-1', activeVersion: 0, deletedAt: null },
    });

    const result = await service.reconcileDocument('doc-1');

    expect(result.cleared).toBe(true);
    expect(meilisearch.listChunkIdsByDocument).toHaveBeenCalledWith('doc-1');
    expect(meilisearch.listSectionIdsByDocument).toHaveBeenCalledWith('doc-1');
  });

  it('文档不存在（含非法 UUID）返回 404，不触发任何索引操作', async () => {
    const { service, meilisearch, embedding } = build({ doc: null });

    await expect(service.reconcileDocument('doc-x')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    expect(meilisearch.listChunkIdsByVersion).not.toHaveBeenCalled();
    expect(embedding.indexVersionChunks).not.toHaveBeenCalled();
  });
});
