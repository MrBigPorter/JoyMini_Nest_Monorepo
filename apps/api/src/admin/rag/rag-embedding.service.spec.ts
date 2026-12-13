// 依赖链会加载 meilisearch 与 p-limit（都是 ESM 包，jest 不转译 node_modules），
// 先占位替掉。p-limit 这里退化成「直接执行」，本用例只关心调用顺序。
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));
jest.mock('p-limit', () => ({
  __esModule: true,
  default: (_n: number) => (fn: () => any) => fn(),
}));

import { RagEmbeddingService } from './rag-embedding.service';

/**
 * 缺陷 A 的第二半：重试补不上 Meili。
 *
 * embedDocument({ force: false }) 只处理 embedding IS NULL 的 chunk。
 * 如果先写向量、后写 Meili，一旦 Meili 失败，chunk 已经有向量了，
 * 下次重试它不再进入处理集 —— Meili 那条索引永久缺失。
 *
 * 所以顺序必须是：先 Meili，后向量。
 */
describe('RagEmbeddingService 索引顺序（缺陷 A）', () => {
  const build = () => {
    const calls: string[] = [];

    const prisma = {
      $queryRawUnsafe: jest
        .fn()
        .mockResolvedValue([
          { id: 'chunk_1', chunk_index: 0, content: '退款政策' },
        ]),
      $executeRawUnsafe: jest.fn().mockImplementation(async () => {
        calls.push('vector');
        return 1;
      }),
      knowledgeDocument: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'doc_1',
          title: '退款政策',
          domain: 'wallet',
          docId: 'refund-policy',
          keywords: ['refund'],
          autoKeywords: [],
          priority: 'P0',
          contentType: 'policy',
          locale: 'zh',
          isActive: true,
        }),
      },
    };

    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]),
    };

    const meilisearchService = {
      indexChunk: jest.fn().mockImplementation(async () => {
        calls.push('meili');
      }),
    };

    const service = new RagEmbeddingService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
    );

    return { service, calls, prisma, aiService, meilisearchService };
  };

  it('先写 Meili 再写向量，保证 Meili 失败时重试能补上', async () => {
    const { service, calls } = build();

    await service.embedDocument('doc_1');

    expect(calls).toEqual(['meili', 'vector']);
  });

  it('索引 Meili 时把 autoKeywords 合并进有效关键词', async () => {
    const { service, prisma } = build();
    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      id: 'doc_1',
      title: '退款政策',
      domain: 'wallet',
      docId: 'refund-policy',
      keywords: ['refund'],
      autoKeywords: ['Refund', 'payout'],
      priority: 'P0',
      contentType: 'policy',
      locale: 'zh',
      isActive: true,
    });
    const meili = (service as any).meilisearchService;
    meili.indexChunk = jest.fn().mockResolvedValue(undefined);

    await service.embedDocument('doc_1');

    expect(meili.indexChunk.mock.calls[0][0].keywords).toEqual([
      'refund',
      'payout',
    ]);
  });

  it('向量输入带 headingPath，且 Meili 同时写入章节字段', async () => {
    const { service, prisma, aiService, meilisearchService } = build();
    prisma.$queryRawUnsafe.mockResolvedValue([
      {
        id: 'chunk_1',
        chunk_index: 0,
        content: '拒收违禁品的处罚',
        document_version: 2,
        section_id: 'sec_1',
        section_index: 3,
        heading_path: 'Platform Rules > Prohibited Items',
      },
    ]);

    await service.embedDocument('doc_1');

    expect(aiService.generateEmbedding).toHaveBeenCalledWith(
      'Platform Rules > Prohibited Items\n拒收违禁品的处罚',
      { task: 'retrieval.passage' },
    );
    expect(meilisearchService.indexChunk).toHaveBeenCalledWith(
      expect.objectContaining({
        sectionId: 'sec_1',
        sectionIndex: 3,
        headingPath: 'Platform Rules > Prohibited Items',
        documentVersion: 2,
      }),
    );
  });

  it('旧版切分没有 headingPath 时向量输入就是 chunk 正文', async () => {
    const { service, aiService } = build();

    await service.embedDocument('doc_1');

    expect(aiService.generateEmbedding).toHaveBeenCalledWith('退款政策', {
      task: 'retrieval.passage',
    });
  });

  it('Meili 失败时不计成功，向量也不写（留给重试）', async () => {
    const { service, prisma } = build();
    const meili = (service as any).meilisearchService;
    meili.indexChunk = jest.fn().mockRejectedValue(new Error('meili down'));

    const result = await service.embedDocument('doc_1');

    expect(result.successCount).toBe(0);
    expect(result.failCount).toBe(1);
    // 关键：向量不能写下去。写了的话，下次重试 `embedding IS NULL` 就漏掉它，
    // Meili 那条索引永久缺失。
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
  });
});

describe('RagEmbeddingService 复用行补索引', () => {
  const build = (rows: any[]) => {
    const prisma = {
      $queryRawUnsafe: jest.fn().mockResolvedValue(rows),
      knowledgeDocument: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'doc_1',
          title: '退款政策',
          domain: 'wallet',
          docId: 'refund-policy',
          keywords: ['refund'],
          autoKeywords: ['Refund'],
          priority: 'P0',
          contentType: 'policy',
          locale: 'zh',
          isActive: true,
        }),
      },
    };
    const meilisearchService = {
      indexChunk: jest.fn().mockResolvedValue(1),
      indexSections: jest.fn().mockResolvedValue(undefined),
    };
    const service = new RagEmbeddingService(
      prisma as any,
      { generateEmbedding: jest.fn() } as any,
      meilisearchService as any,
    );
    return { service, prisma, meilisearchService };
  };

  it('把该版本所有已有向量的 chunk 幂等写回 Meili（含复用行）', async () => {
    const { service, meilisearchService } = build([
      {
        id: 'chunk_1',
        chunk_index: 0,
        content: '退款政策',
        document_version: 4,
        section_id: 'sec_1',
        section_index: 0,
        heading_path: '退款',
      },
      {
        id: 'chunk_2',
        chunk_index: 1,
        content: '退款时效',
        document_version: 4,
        section_id: 'sec_1',
        section_index: 0,
        heading_path: '退款',
      },
    ]);

    const count = await service.indexVersionChunks('doc_1', 4);

    expect(count).toBe(2);
    expect(meilisearchService.indexChunk).toHaveBeenCalledTimes(2);
    expect(meilisearchService.indexChunk).toHaveBeenCalledWith(
      expect.objectContaining({
        chunkId: 'chunk_2',
        documentVersion: 4,
        isActiveVersion: false,
        keywords: ['refund'],
      }),
    );
  });

  it('该版本没有已向量化 chunk 时不写索引', async () => {
    const { service, prisma, meilisearchService } = build([]);

    const count = await service.indexVersionChunks('doc_1', 4);

    expect(count).toBe(0);
    expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('embedding IS NOT NULL'),
      'doc_1',
      4,
    );
    expect(meilisearchService.indexChunk).not.toHaveBeenCalled();
  });

  it('对账补写 chunk 时可保持 active 标记（不翻成不可见）', async () => {
    const { service, meilisearchService } = build([
      {
        id: 'chunk_1',
        chunk_index: 0,
        content: '退款政策',
        document_version: 4,
        section_id: 'sec_1',
        section_index: 0,
        heading_path: '退款',
      },
    ]);

    await service.indexVersionChunks('doc_1', 4, { isActiveVersion: true });

    expect(meilisearchService.indexChunk).toHaveBeenCalledWith(
      expect.objectContaining({
        chunkId: 'chunk_1',
        documentVersion: 4,
        isActiveVersion: true,
      }),
    );
  });

  it('indexVersionSections 只写已有摘要的章节，并可保持 active 标记', async () => {
    const { service, prisma, meilisearchService } = build([
      {
        id: 'sec_1',
        section_index: 0,
        heading_path: '退款',
        title: '退款',
        summary: '退款 5 个工作日到账',
      },
    ]);

    const count = await service.indexVersionSections('doc_1', 4, {
      isActiveVersion: true,
    });

    expect(count).toBe(1);
    expect(prisma.$queryRawUnsafe.mock.calls[0][0]).toContain(
      'summary IS NOT NULL',
    );
    expect(meilisearchService.indexSections).toHaveBeenCalledWith([
      expect.objectContaining({
        sectionId: 'sec_1',
        documentVersion: 4,
        isActiveVersion: true,
      }),
    ]);
  });
});

describe('RagEmbeddingService 章节摘要', () => {
  const hashOf = (headingPath: string, contentHash: string) =>
    require('crypto')
      .createHash('sha256')
      .update(`${headingPath}${contentHash}`)
      .digest('hex');

  const sectionRow = (overrides: Record<string, any> = {}) => ({
    id: 'sec_1',
    section_index: 0,
    heading_path: '平台规则 > 违禁商品',
    title: '违禁商品',
    content: '禁止销售仿牌与危险品。',
    content_hash: 'content-a',
    summary: null,
    summary_hash: null,
    has_embedding: false,
    ...overrides,
  });

  const build = (rows: any[]) => {
    const prisma = {
      $queryRawUnsafe: jest.fn().mockResolvedValue(rows),
      $executeRawUnsafe: jest.fn().mockResolvedValue(1),
      knowledgeDocument: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'doc_1',
          title: '平台规则',
          domain: 'common',
          docId: 'platform-rules',
          keywords: ['规则'],
          autoKeywords: [],
          priority: 'P0',
          contentType: 'policy',
          locale: 'zh',
          isActive: true,
        }),
      },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]),
      generateText: jest.fn().mockResolvedValue(null),
    };
    const meilisearchService = {
      indexChunk: jest.fn(),
      indexSections: jest.fn().mockResolvedValue(undefined),
    };
    const service = new RagEmbeddingService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
    );
    return { service, prisma, aiService, meilisearchService };
  };

  it('hash 未变且向量已存在时全部复用，不调模型也不写库', async () => {
    const row = sectionRow({
      summary: '已有摘要',
      summary_hash: hashOf('平台规则 > 违禁商品', 'content-a'),
      has_embedding: true,
    });
    const { service, prisma, aiService } = build([row]);

    const result = await service.summarizeDocumentSections('doc_1', 2);

    expect(result.reused).toBe(1);
    expect(result.generated).toBe(0);
    expect(aiService.generateText).not.toHaveBeenCalled();
    expect(aiService.generateEmbedding).not.toHaveBeenCalled();
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
  });

  it('每文档一次批量调用，按 sectionIndex 写回摘要与向量', async () => {
    const rows = [
      sectionRow(),
      sectionRow({
        id: 'sec_2',
        section_index: 1,
        heading_path: '平台规则 > 处罚',
        content: '首次违规警告。',
      }),
    ];
    const { service, prisma, aiService, meilisearchService } = build(rows);
    aiService.generateText.mockResolvedValue(
      '```json\n[{"sectionIndex":0,"summary":"禁止仿牌"},{"sectionIndex":1,"summary":"首次违规警告"}]\n```',
    );

    const result = await service.summarizeDocumentSections('doc_1', 2);

    expect(aiService.generateText).toHaveBeenCalledTimes(1);
    expect(result.generated).toBe(2);
    expect(result.extractive).toBe(0);
    // 2 次摘要写入 + 2 次向量写入
    expect(prisma.$executeRawUnsafe).toHaveBeenCalledTimes(4);
    const summaryWrite = prisma.$executeRawUnsafe.mock.calls[0];
    expect(summaryWrite[0]).toContain('IS DISTINCT FROM');
    expect(summaryWrite[1]).toBe('禁止仿牌');
    expect(aiService.generateEmbedding).toHaveBeenCalledWith(
      '平台规则 > 违禁商品\n禁止仿牌',
      { task: 'retrieval.passage' },
    );

    // section 索引：id 用 sectionId，暂存期 isActiveVersion=false
    expect(meilisearchService.indexSections).toHaveBeenCalledTimes(1);
    expect(meilisearchService.indexSections.mock.calls[0][0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sectionId: 'sec_1',
          documentVersion: 2,
          headingPath: '平台规则 > 违禁商品',
          summary: '禁止仿牌',
          isActiveVersion: false,
        }),
      ]),
    );
  });

  it('模型失败时回退 extractive，仍写摘要与向量', async () => {
    const { service, prisma, aiService } = build([sectionRow()]);
    aiService.generateText.mockResolvedValue(null);

    const result = await service.summarizeDocumentSections('doc_1', 2);

    expect(result.extractive).toBe(1);
    expect(result.generated).toBe(1);
    expect(prisma.$executeRawUnsafe.mock.calls[0][1]).toBe(
      '平台规则 > 违禁商品：禁止销售仿牌与危险品。',
    );
    expect(aiService.generateEmbedding).toHaveBeenCalledTimes(1);
  });

  it('仅缺向量时复用已存摘要，不重新调模型', async () => {
    const row = sectionRow({
      summary: '已有摘要',
      summary_hash: hashOf('平台规则 > 违禁商品', 'content-a'),
      has_embedding: false,
    });
    const { service, prisma, aiService } = build([row]);

    const result = await service.summarizeDocumentSections('doc_1', 2);

    expect(aiService.generateText).not.toHaveBeenCalled();
    expect(prisma.$executeRawUnsafe).toHaveBeenCalledTimes(1);
    expect(prisma.$executeRawUnsafe.mock.calls[0][0]).toContain(
      'summary_embedding',
    );
    expect(aiService.generateEmbedding).toHaveBeenCalledWith(
      '平台规则 > 违禁商品\n已有摘要',
      { task: 'retrieval.passage' },
    );
    expect(result.reused).toBe(0);
  });

  it('同一 section 重复投递时第二次不再调模型', async () => {
    const state = [sectionRow()];
    const prisma = {
      $queryRawUnsafe: jest.fn().mockImplementation(async () => state),
      $executeRawUnsafe: jest
        .fn()
        .mockImplementation(async (sql: string, ...params: any[]) => {
          if (sql.includes('summary_embedding')) {
            const row = state.find((item) => item.id === params[1]);
            if (row) row.has_embedding = true;
          } else {
            const row = state.find((item) => item.id === params[2]);
            if (row) {
              row.summary = params[0];
              row.summary_hash = params[1];
            }
          }
          return 1;
        }),
      knowledgeDocument: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'doc_1',
          title: '平台规则',
          domain: 'common',
          docId: 'platform-rules',
          keywords: ['规则'],
          autoKeywords: [],
          priority: 'P0',
          contentType: 'policy',
          locale: 'zh',
          isActive: true,
        }),
      },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1]),
      generateText: jest
        .fn()
        .mockResolvedValue('[{"sectionIndex":0,"summary":"LLM 摘要"}]'),
    };
    const meilisearchService = {
      indexChunk: jest.fn(),
      indexSections: jest.fn().mockResolvedValue(undefined),
    };
    const service = new RagEmbeddingService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
    );

    await service.summarizeDocumentSections('doc_1', 2);
    const second = await service.summarizeDocumentSections('doc_1', 2);

    expect(aiService.generateText).toHaveBeenCalledTimes(1);
    expect(aiService.generateEmbedding).toHaveBeenCalledTimes(1);
    expect(second.reused).toBe(1);
    expect(second.generated).toBe(0);
  });

  it('章节内容变化导致 hash 变化时重新生成', async () => {
    const staleHash = hashOf('平台规则 > 违禁商品', 'old-content');
    const row = sectionRow({
      summary: '旧摘要',
      summary_hash: staleHash,
      has_embedding: true,
    });
    const { service, aiService } = build([row]);
    aiService.generateText.mockResolvedValue(
      '[{"sectionIndex":0,"summary":"新摘要"}]',
    );

    const result = await service.summarizeDocumentSections('doc_1', 2);

    expect(result.generated).toBe(1);
    expect(result.reused).toBe(0);
    expect(aiService.generateText).toHaveBeenCalledTimes(1);
  });

  it('没有 section 的版本直接返回空结果，不报错', async () => {
    const { service, prisma } = build([]);

    const result = await service.summarizeDocumentSections('doc_1', 2);

    expect(result.total).toBe(0);
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
  });
});
