// 依赖链会加载 meilisearch（ESM 包），先占位替掉。
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));

import {
  buildQueryList,
  isNonEnglishQuery,
  mergeChunksByChunkId,
  normalizeEnglishQuery,
  normalizeNonEnglishQuery,
  RagRetrievalService,
} from './rag-retrieval.service';
import { setAiConfigRuntime } from '@api/admin/ai-config/ai-config.runtime';
import { safeEstimateText } from '../graph/utils/context-manager';

/**
 * Task 5：检索必须只看「当前对外版本」。
 *
 * 更新文档后新旧版本 chunk 并存（Task 4），如果检索不加版本过滤，
 * 用户会同时命中新旧两份内容——这正是"更新期间用户看到旧规则"的根因。
 */
describe('RagRetrievalService 版本过滤（Task 5）', () => {
  const build = () => {
    const prisma = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      knowledgeDocument: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]),
    };
    const meilisearchService = {
      searchChunks: jest.fn().mockResolvedValue([]),
      isAvailable: true,
    };
    const configService = { get: jest.fn().mockReturnValue(undefined) };

    const service = new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      configService as any,
    );

    return { service, prisma };
  };

  it('向量层只查 activeVersion 那一版（同文档新旧并存时不会命中旧版）', async () => {
    const { service, prisma } = build();

    await (service as any).vectorSearch('退款多久到账', undefined, 5);

    const [sql] = prisma.$queryRawUnsafe.mock.calls[0];
    expect(sql).toContain('dc.document_version = kd.active_version');
    // 回收站里的文档不得参与检索。
    expect(sql).toContain('kd.deleted_at IS NULL');
  });

  it('chunk 关键字层同样按 activeVersion 过滤，并排除已删文档', async () => {
    const { service, prisma } = build();

    await (service as any).keywordSearchChunks(['退款'], undefined, 5);

    const [sql] = prisma.$queryRawUnsafe.mock.calls[0];
    expect(sql).toContain('dc.document_version = kd.active_version');
    expect(sql).toContain('kd.deleted_at IS NULL');
  });

  it('整文档兜底层跳过「正在暂存新版本」的文档', async () => {
    const { service, prisma } = build();
    prisma.knowledgeDocument.findMany.mockResolvedValue([
      // 已切换：activeVersion === version → 可参与
      {
        id: 'd1',
        version: 3,
        activeVersion: 3,
        title: '退款政策',
        content: '退款 5 个工作日到账',
        keywords: ['退款'],
        priority: 'P0',
        domain: 'wallet',
        docId: 'refund',
        language: 'zh',
      },
      // 暂存中：新版本还没过门 → 不能返回（否则提前泄漏新版内容）
      // 内容同样命中「退款」，唯一的区分点是 activeVersion !== version
      {
        id: 'd2',
        version: 4,
        activeVersion: 3,
        title: '退款政策（新版，尚未上线）',
        content: '退款 3 个工作日到账',
        keywords: ['退款'],
        priority: 'P0',
        domain: 'wallet',
        docId: 'refund',
        language: 'zh',
      },
    ]);

    const results = await (service as any).keywordSearchDocs(
      '退款',
      ['退款'],
      undefined,
      5,
    );

    // 已删文档在查询条件层就被排除，不依赖后续过滤。
    const [args] = prisma.knowledgeDocument.findMany.mock.calls[0];
    expect(args.where).toEqual({ isActive: true, deletedAt: null });

    const ids = results.map((r: any) => r.documentId);
    expect(ids).toContain('d1');
    expect(ids).not.toContain('d2');
  });

  it('当前版本已有 chunk 的文档不再走整篇兜底（避免整篇挤占 topK 后被截断）', async () => {
    const { service, prisma } = build();
    const doc = (overrides: Record<string, any>) => ({
      version: 2,
      activeVersion: 2,
      priority: 'P0',
      domain: 'rag',
      language: 'zh',
      ...overrides,
    });
    prisma.knowledgeDocument.findMany.mockResolvedValue([
      // 有当前版本 chunk → 切片层能查到，不该再返回整篇
      doc({
        id: 'chunked',
        title: '平台规则',
        content: '平台规则 退款 7 个工作日',
        keywords: ['平台规则'],
        docId: 'platform-rules',
      }),
      // 完全没有 chunk → 仍需要整篇兜底
      doc({
        id: 'no-chunk',
        title: '新文档',
        content: '退款 5 个工作日到账',
        keywords: ['退款'],
        docId: 'refund',
      }),
      // 只有旧版本 chunk（activeVersion 那一版没切块）→ 切片层查不到，仍需兜底
      doc({
        id: 'stale-chunk',
        title: '旧块文档',
        content: '退款 3 个工作日到账',
        keywords: ['退款'],
        docId: 'refund-old',
      }),
    ]);
    prisma.$queryRawUnsafe.mockResolvedValue([
      { document_id: 'chunked', document_version: 2 },
      { document_id: 'stale-chunk', document_version: 1 },
    ]);

    const results = await (service as any).keywordSearchDocs(
      '退款',
      ['退款'],
      undefined,
      5,
    );

    const ids = results.map((r: any) => r.documentId);
    expect(ids).not.toContain('chunked');
    expect(ids).toContain('no-chunk');
    expect(ids).toContain('stale-chunk');

    const [, queriedIds] = prisma.$queryRawUnsafe.mock.calls[0];
    expect(queriedIds).toEqual(
      expect.arrayContaining(['chunked', 'no-chunk', 'stale-chunk']),
    );
  });
});

/**
 * Task 4.2：Meili 是异步索引副本，删除后可能残留命中。
 * 合并前必须按 documentId 复核存活文档，校验失败时 fail-closed。
 */
describe('RagRetrievalService Meili 命中存活校验', () => {
  const build = () => {
    const prisma = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      knowledgeDocument: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]),
      rerank: jest.fn().mockResolvedValue(null),
    };
    const meilisearchService = {
      searchChunks: jest.fn().mockResolvedValue([]),
      isAvailable: true,
    };
    const service = new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      { get: jest.fn().mockReturnValue(undefined) } as any,
    );
    jest.spyOn(service as any, 'vectorSearch').mockResolvedValue([]);
    jest.spyOn(service as any, 'keywordSearchChunks').mockResolvedValue([]);
    jest.spyOn(service as any, 'keywordSearchDocs').mockResolvedValue([]);
    return { service: service as any, prisma, meilisearchService };
  };

  const hit = (documentId: string) => ({
    chunkId: `${documentId}-c1`,
    chunkIndex: 0,
    content: `${documentId} content`,
    documentId,
    title: documentId,
    domain: 'common',
    docId: documentId,
    keywords: [],
    priority: 'P0',
    contentType: 'faq',
    score: 0.8,
  });

  it('批量校验后只保留仍存活（未删且启用）的文档命中', async () => {
    const { service, prisma, meilisearchService } = build();
    meilisearchService.searchChunks.mockResolvedValue([
      hit('alive-doc'),
      hit('deleted-doc'),
    ]);
    // 权威表只返回仍存活的文档；deleted-doc 是残留索引。
    prisma.knowledgeDocument.findMany.mockResolvedValue([{ id: 'alive-doc' }]);

    const results = await service.retrieve('退款');

    const [args] = prisma.knowledgeDocument.findMany.mock.calls[0];
    expect(args.where).toEqual({
      id: { in: expect.arrayContaining(['alive-doc', 'deleted-doc']) },
      deletedAt: null,
      isActive: true,
    });
    const docIds = results.map((r: any) => r.documentId);
    expect(docIds).toEqual(['alive-doc']);
  });

  it('存活校验查询失败 → 丢弃全部 Meili 命中（fail-closed）', async () => {
    const { service, prisma, meilisearchService } = build();
    meilisearchService.searchChunks.mockResolvedValue([
      hit('doc-a'),
      hit('doc-b'),
    ]);
    prisma.knowledgeDocument.findMany.mockRejectedValue(new Error('db down'));

    const { results, debug } = await service.retrieveDetailed('退款');

    expect(debug.layers.fulltext.docIds).toEqual([]);
    expect(results).toEqual([]);
  });
});

describe('RagRetrievalService rerank 开关', () => {
  const chunk = (id: string, score: number) => ({
    chunkId: id,
    chunkIndex: 0,
    content: `content-${id}`,
    documentId: `doc-${id}`,
    title: `title-${id}`,
    domain: 'order',
    docId: `doc-${id}`,
    keywords: [],
    priority: 'P0',
    contentType: 'policy',
    score,
  });

  const build = () => {
    const prisma = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      knowledgeDocument: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]),
      rerank: jest.fn().mockResolvedValue([]),
    };
    const meilisearchService = {
      searchChunks: jest.fn().mockResolvedValue([]),
      isAvailable: true,
    };
    const service = new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      { get: jest.fn().mockReturnValue(undefined) } as any,
    );
    const chunks = [chunk('low', 0.2), chunk('high', 0.9)];
    jest.spyOn(service as any, 'vectorSearch').mockResolvedValue(chunks);
    return { service, aiService, chunks };
  };

  it('useRerank=false 时不调用 reranker，按原始分降序', async () => {
    const { service, aiService } = build();

    const results = await service.retrieve('退款', {
      topK: 2,
      useRerank: false,
    });

    expect(aiService.rerank).not.toHaveBeenCalled();
    expect(results.map((r) => r.chunkId)).toEqual(['high', 'low']);
  });

  it('默认启用 reranker，并用 relevance_score 覆盖原始分', async () => {
    const { service, aiService, chunks } = build();
    aiService.rerank.mockResolvedValue([
      { index: 0, relevance_score: 0.1 },
      { index: 1, relevance_score: 0.99 },
    ]);

    const results = await service.retrieve('退款', { topK: 2 });

    expect(aiService.rerank).toHaveBeenCalledTimes(1);
    // top=0.99 高于语义可信线，两个候选都保留；0.1 只是排序靠后
    expect(results.map((r) => r.chunkId)).toEqual(['high', 'low']);
    expect(results[0].score).toBe(0.99);
    expect(chunks).toHaveLength(2);
  });

  it('有英文改写时按两种问法打分，同一 chunk 取最高分（rz06）', async () => {
    const { service, aiService } = build();
    aiService.rerank.mockImplementation(async (q: string) =>
      q === 'wrong item received'
        ? [
            { index: 0, relevance_score: 0.3892 },
            { index: 1, relevance_score: 0.05 },
          ]
        : [
            { index: 0, relevance_score: 0.0371 },
            { index: 1, relevance_score: 0.02 },
          ],
    );

    const { results } = await service.retrieveDetailed(
      'mali ang item na natanggap ko',
      { topK: 2, queryVariants: ['wrong item received'] },
    );

    expect(aiService.rerank).toHaveBeenCalledTimes(2);
    expect(results.map((r) => r.chunkId)).toEqual(['low', 'high']);
    expect(results[0].score).toBeCloseTo(0.3892, 4);
  });

  it('原文分数低于可信线且改写打分超时时，仍用原文结果并标记 rerankTimedOut', async () => {
    const { service, aiService, chunks } = build();
    jest.spyOn(service as any, 'rerankTimeoutMs').mockReturnValue(10);
    aiService.rerank.mockImplementation((q: string) =>
      q === 'wrong item received'
        ? new Promise(() => undefined)
        : Promise.resolve([
            { index: 1, relevance_score: 0.12 },
            { index: 0, relevance_score: 0.01 },
          ]),
    );

    const outcome = await (service as any).rerank(
      'mali ang item na natanggap ko',
      chunks,
      ['wrong item received'],
    );

    expect(outcome.results.map((r: any) => r.chunkId)).toEqual(['high', 'low']);
    expect(outcome.timedOut).toBe(true);
    expect(outcome.used).toBe(true);
    expect(aiService.rerank).toHaveBeenCalledTimes(2);
  });

  it('原文分数达到语义可信线时不调用变体，避免改写句高分抢占排序（r21）', async () => {
    const { service, aiService } = build();
    aiService.rerank.mockImplementation(async (q: string) =>
      q === 'How long does shipping take?'
        ? [
            { index: 0, relevance_score: 0.995 },
            { index: 1, relevance_score: 0.982 },
          ]
        : [
            { index: 1, relevance_score: 0.324 },
            { index: 0, relevance_score: -0.02 },
          ],
    );

    const { results, debug } = await service.retrieveDetailed(
      '一般多久发货？',
      {
        topK: 2,
        queryVariants: ['How long does shipping take?'],
      },
    );

    expect(aiService.rerank).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.chunkId)).toEqual(['high', 'low']);
    expect(results[0].score).toBeCloseTo(0.324, 3);
    expect(debug.rerankTimedOut).toBe(false);
  });

  it('Tagalog 原文过可信线仍使用变体加分（rz51）', async () => {
    const { service, aiService } = build();
    aiService.rerank.mockImplementation(async (q: string) =>
      q === 'deposit not credited'
        ? [
            { index: 1, relevance_score: 0.488 },
            { index: 0, relevance_score: 0.305 },
          ]
        : [
            { index: 1, relevance_score: 0.1626 },
            { index: 0, relevance_score: -0.063 },
          ],
    );

    const { results } = await service.retrieveDetailed(
      'hindi pumasok ang deposit ko',
      { topK: 2, queryVariants: ['deposit not credited'] },
    );

    expect(aiService.rerank).toHaveBeenCalledTimes(2);
    expect(results.map((r) => r.chunkId)).toEqual(['high', 'low']);
    expect(results[0].score).toBeCloseTo(0.488, 3);
    expect(results[1].score).toBeCloseTo(0.305, 3);
  });

  it('弱变体优势不改写原问句中段排序（r16）', async () => {
    const { service, aiService } = build();
    jest
      .spyOn(service as any, 'vectorSearch')
      .mockResolvedValue([
        chunk('refund-policy', 0.14994),
        chunk('order-troubleshooting', 0.08047),
        chunk('contact-support', 0.078),
        chunk('other', 0.04),
      ]);
    aiService.rerank.mockImplementation(async (q: string) =>
      q === '退款多久到账'
        ? [
            { index: 0, relevance_score: 0.14994 },
            { index: 1, relevance_score: 0.08047 },
            { index: 2, relevance_score: 0.078 },
            { index: 3, relevance_score: 0.04 },
          ]
        : [
            { index: 0, relevance_score: 0.09 },
            { index: 1, relevance_score: 0.06 },
            // 0.08586 仅为原分 0.078 的 1.1 倍，低于 1.2 提升门槛。
            { index: 2, relevance_score: 0.08586 },
            { index: 3, relevance_score: 0.03 },
          ],
    );

    const { results, debug } = await service.retrieveDetailed('退款多久到账', {
      topK: 3,
      queryVariants: ['when will refund arrive'],
    });

    expect(aiService.rerank).toHaveBeenCalledTimes(2);
    expect(results.map((r) => r.chunkId)).toEqual([
      'refund-policy',
      'order-troubleshooting',
      'contact-support',
    ]);
    expect(results.every((r) => r.rerankSource === 'original')).toBe(true);
    expect(debug.rerankTimedOut).toBe(false);
  });

  it('变体分达到原分 1.2 倍时提升并标记来源', async () => {
    const { service, aiService } = build();
    jest
      .spyOn(service as any, 'vectorSearch')
      .mockResolvedValue([
        chunk('first', 0.145),
        chunk('second', 0.08),
      ]);
    aiService.rerank.mockImplementation(async (q: string) =>
      q === '退款多久到账'
        ? [
            { index: 0, relevance_score: 0.145 },
            { index: 1, relevance_score: 0.08 },
          ]
        : [
            { index: 0, relevance_score: 0.18 },
            { index: 1, relevance_score: 0.08 },
          ],
    );

    const { results } = await service.retrieveDetailed('退款多久到账', {
      topK: 2,
      queryVariants: ['when will refund arrive'],
    });

    expect(results.map((r) => r.chunkId)).toEqual(['first', 'second']);
    expect(results[0].score).toBeCloseTo(0.18, 4);
    expect(results[0].rerankSource).toBe('variant');
    expect(results[1].score).toBeCloseTo(0.08, 4);
    expect(results[1].rerankSource).toBe('original');
  });

  it('原文打分失败时改用变体打分（rz06 降级路径）', async () => {
    const { service, aiService } = build();
    aiService.rerank.mockImplementation(async (q: string) => {
      if (q === 'wrong item received') {
        return [
          { index: 0, relevance_score: 0.3892 },
          { index: 1, relevance_score: 0.05 },
        ];
      }
      throw new Error('original failed');
    });

    const { results } = await service.retrieveDetailed(
      'mali ang item na natanggap ko',
      { topK: 2, queryVariants: ['wrong item received'] },
    );

    expect(aiService.rerank).toHaveBeenCalledTimes(2);
    expect(results.map((r) => r.chunkId)).toEqual(['low', 'high']);
  });
});

describe('RagRetrievalService 全池重排', () => {
  const chunk = (id: string, score: number, headingPath?: string) => ({
    chunkId: `c-${id}`,
    chunkIndex: 0,
    content: `content-${id}`,
    documentId: `doc-${id}`,
    title: `title-${id}`,
    domain: 'common',
    docId: `doc-${id}`,
    keywords: [],
    priority: 'P0',
    contentType: 'policy',
    headingPath,
    score,
  });

  const build = () => {
    const prisma = {
      $queryRawUnsafe: jest.fn(),
      knowledgeDocument: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1]),
      rerank: jest.fn(),
    };
    const meilisearchService = {
      searchChunks: jest.fn().mockResolvedValue([]),
      isAvailable: true,
    };
    return new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      { get: jest.fn().mockReturnValue(undefined) } as any,
    );
  };

  it('topK=3 时候选池不少于 30 条，且整池送进重排（含标题与章节路径）', async () => {
    const service: any = build();
    const pool = Array.from({ length: 35 }, (_, i) =>
      chunk(String(i), 0.8 - i * 0.01, 'H1 > H2'),
    );
    const vectorSearch = jest
      .spyOn(service, 'vectorSearch')
      .mockResolvedValue(pool);
    service.aiService.rerank.mockResolvedValue([]);

    await service.retrieve('退款', { topK: 3 });

    expect(vectorSearch.mock.calls[0][2]).toBe(30);
    const [query, documents] = service.aiService.rerank.mock.calls[0];
    expect(query).toBe('退款');
    expect(documents).toHaveLength(35);
    expect(documents[0]).toBe('title-0\nH1 > H2\ncontent-0');
  });

  it('rerank 文档文本包含文档 keywords（空关键词时不增加空行）', async () => {
    const service: any = build();
    const pool = [
      {
        ...chunk('0', 0.8, 'H1 > H2'),
        keywords: ['shipping', 'shipping time', '发货'],
      },
    ];
    jest.spyOn(service, 'vectorSearch').mockResolvedValue(pool);
    service.aiService.rerank.mockResolvedValue([]);

    await service.retrieve('退款', { topK: 3 });

    const [, documents] = service.aiService.rerank.mock.calls[0];
    expect(documents[0]).toBe(
      'title-0\nH1 > H2\nshipping, shipping time, 发货\ncontent-0',
    );
  });

  it('重排超时 → 回退 RRF 排序并标记 rerankTimedOut', async () => {
    const service: any = build();
    jest
      .spyOn(service, 'vectorSearch')
      .mockResolvedValue([chunk('a', 0.8), chunk('b', 0.6)]);
    jest.spyOn(service, 'rerankTimeoutMs').mockReturnValue(10);
    service.aiService.rerank.mockReturnValue(new Promise(() => undefined));

    const { results, debug } = await service.retrieveDetailed('退款', {
      topK: 3,
    });

    expect(debug.rerankTimedOut).toBe(true);
    expect(debug.rerank).toBe(true);
    expect(debug.rerankInput).toBe(2);
    expect(debug.relevanceGate.applied).toBe(false);
    expect(debug.relevanceGate.reason).toBe('rerank_unavailable');
    expect(results.map((r: any) => r.docId)).toEqual(['doc-a', 'doc-b']);
  });

  it('重排超时与 reranker 失败语义一致：都按 rerank_unavailable 放行 RRF 结果', async () => {
    const timedOutService: any = build();
    jest
      .spyOn(timedOutService, 'vectorSearch')
      .mockResolvedValue([
        { ...chunk('noise', 0.01), content: 'unrelated content' },
      ]);
    jest.spyOn(timedOutService, 'rerankTimeoutMs').mockReturnValue(10);
    timedOutService.aiService.rerank.mockReturnValue(
      new Promise(() => undefined),
    );
    const timedOut = await timedOutService.retrieveDetailed(
      'what is the weather today',
      { topK: 3 },
    );

    const failedService: any = build();
    jest
      .spyOn(failedService, 'vectorSearch')
      .mockResolvedValue([
        { ...chunk('noise', 0.01), content: 'unrelated content' },
      ]);
    failedService.aiService.rerank.mockResolvedValue(null);
    const failed = await failedService.retrieveDetailed(
      'what is the weather today',
      { topK: 3 },
    );

    expect(timedOut.debug.rerankTimedOut).toBe(true);
    expect(failed.debug.rerankTimedOut).toBe(false);
    expect(timedOut.debug.relevanceGate.reason).toBe('rerank_unavailable');
    expect(failed.debug.relevanceGate.reason).toBe('rerank_unavailable');
    expect(timedOut.results.map((r: any) => r.docId)).toEqual(
      failed.results.map((r: any) => r.docId),
    );
  });

  it('fallbackSort 同 RRF 分时按 chunkId 稳定排序', () => {
    const service: any = build();
    const mk = (chunkId: string) => ({
      ...chunk(chunkId, 0.5),
      rrfScore: 0.1,
    });
    const input = [mk('c'), mk('a'), mk('b')];
    const sorted = service.fallbackSort(input);
    expect(sorted.map((r: any) => r.chunkId)).toEqual(
      input.map((r: any) => r.chunkId).sort(),
    );
  });

  it('门卫按候选最高分判断，不受排序首条低分影响', () => {
    const service: any = build();
    const gate = service.applyRelevanceGate(
      'refund policy',
      [
        { ...chunk('low', 0.01), content: 'unrelated content' },
        { ...chunk('high', 0.9), content: 'refund policy details' },
      ],
      true,
      false,
      0,
    );
    expect(gate.applied).toBe(true);
    expect(gate.reason).toBe('accepted');
    expect(gate.results).toHaveLength(2);
  });
});

describe('RagRetrievalService 文档归并', () => {
  const chunk = (input: {
    id: string;
    documentId: string;
    content: string;
    score: number;
    sectionId?: string;
    sectionIndex?: number;
    chunkIndex?: number;
    charStart?: number;
    charEnd?: number;
    headingPath?: string;
  }) => ({
    chunkId: input.id,
    chunkIndex: input.chunkIndex ?? 0,
    content: input.content,
    sectionId: input.sectionId,
    sectionIndex: input.sectionIndex,
    headingPath: input.headingPath,
    charStart: input.charStart,
    charEnd: input.charEnd,
    documentId: input.documentId,
    title: `${input.documentId}-title`,
    domain: 'common',
    docId: input.documentId,
    keywords: [],
    priority: 'P0',
    contentType: 'policy',
    score: input.score,
  });

  const build = () => {
    const prisma = {
      $queryRawUnsafe: jest.fn(),
      knowledgeDocument: { findMany: jest.fn().mockResolvedValue([]) },
      documentSection: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1]),
      rerank: jest.fn().mockResolvedValue([]),
    };
    const meilisearchService = {
      searchChunks: jest.fn().mockResolvedValue([]),
      isAvailable: true,
    };
    return new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      { get: jest.fn().mockReturnValue(undefined) } as any,
    );
  };

  it('vectorSearch 映射章节字段，历史分块缺字段不报错', async () => {
    const service: any = build();
    service.prisma.$queryRawUnsafe.mockResolvedValue([
      {
        chunk_id: 'c1',
        chunk_index: 1,
        content: 'body',
        section_id: 'sec_1',
        section_index: 2,
        heading_path: 'H1 > H2',
        char_start: 10,
        char_end: 40,
        document_id: 'd1',
        title: 'Doc',
        domain: 'common',
        doc_id: 'doc-1',
        keywords: ['k'],
        priority: 'P0',
        content_type: 'policy',
        similarity: 0.7,
      },
      {
        chunk_id: 'c2',
        chunk_index: 2,
        content: 'legacy',
        section_id: null,
        section_index: null,
        heading_path: null,
        char_start: null,
        char_end: null,
        document_id: 'd1',
        title: 'Doc',
        domain: 'common',
        doc_id: 'doc-1',
        keywords: [],
        priority: 'P0',
        content_type: 'policy',
        similarity: 0.6,
      },
    ]);

    const rows = await service.vectorSearch('退款');

    expect(rows[0]).toMatchObject({
      sectionId: 'sec_1',
      sectionIndex: 2,
      headingPath: 'H1 > H2',
      charStart: 10,
      charEnd: 40,
    });
    expect(rows[1].sectionId).toBeUndefined();
    expect(rows[1].headingPath).toBeUndefined();
  });

  it('同文档 3 段合并为 1 条，覆盖 ≥60% 时取章节全文', async () => {
    const service: any = build();
    const sectionContent = 'A'.repeat(300);
    jest.spyOn(service, 'vectorSearch').mockResolvedValue([
      chunk({
        id: 'c3',
        documentId: 'doc-1',
        content: 'C'.repeat(100),
        score: 0.7,
        sectionId: 'sec_1',
        sectionIndex: 1,
        chunkIndex: 2,
        charStart: 200,
        charEnd: 300,
      }),
      chunk({
        id: 'c1',
        documentId: 'doc-1',
        content: 'A'.repeat(100),
        score: 0.9,
        sectionId: 'sec_1',
        sectionIndex: 1,
        chunkIndex: 0,
        charStart: 0,
        charEnd: 100,
      }),
      chunk({
        id: 'c2',
        documentId: 'doc-1',
        content: 'B'.repeat(100),
        score: 0.8,
        sectionId: 'sec_1',
        sectionIndex: 1,
        chunkIndex: 1,
        charStart: 100,
        charEnd: 200,
      }),
    ]);
    service.prisma.documentSection.findMany.mockResolvedValue([
      {
        id: 'sec_1',
        content: sectionContent,
        headingPath: '退款 > 流程',
      },
    ]);

    const { results, debug } = await service.retrieveDetailed('退款', {
      topK: 3,
    });

    expect(results).toHaveLength(1);
    expect(results[0].content).toBe(sectionContent);
    expect(results[0].score).toBe(0.9);
    expect(results[0].matchedChunkIds?.slice().sort()).toEqual([
      'c1',
      'c2',
      'c3',
    ]);
    expect(results[0].includedSections).toEqual(['退款 > 流程']);
    expect(results[0].contentSections).toEqual([
      {
        headingPath: '退款 > 流程',
        content: sectionContent,
        complete: true,
        chunkIds: ['c1', 'c2', 'c3'],
      },
    ]);
    expect(debug.groups).toBe(1);
  });

  it('同文档命中多个章节 → 记录全部命中 sectionId，供章节扩展跳过已命中节', async () => {
    const service: any = build();
    jest.spyOn(service, 'vectorSearch').mockResolvedValue([
      chunk({
        id: 'c1',
        documentId: 'doc-1',
        content: 'A'.repeat(100),
        score: 0.9,
        sectionId: 'sec_1',
        sectionIndex: 0,
      }),
      chunk({
        id: 'c2',
        documentId: 'doc-1',
        content: 'B'.repeat(100),
        score: 0.8,
        sectionId: 'sec_2',
        sectionIndex: 1,
      }),
      chunk({
        id: 'c3',
        documentId: 'doc-1',
        content: 'C'.repeat(100),
        score: 0.7,
        sectionId: 'sec_2',
        sectionIndex: 1,
      }),
    ]);
    service.prisma.documentSection.findMany.mockResolvedValue([
      { id: 'sec_1', content: 'A'.repeat(100) },
      { id: 'sec_2', content: 'B'.repeat(100) },
    ]);

    const { results } = await service.retrieveDetailed('退款', { topK: 1 });

    expect(results).toHaveLength(1);
    expect([...(results[0].matchedSectionIds ?? [])].sort()).toEqual([
      'sec_1',
      'sec_2',
    ]);
  });

  it('覆盖不足时按字符区间拼接并显式标缺口', async () => {
    const service: any = build();
    const sectionContent = `${'A'.repeat(100)}${'B'.repeat(100)}${'C'.repeat(100)}`;
    jest.spyOn(service, 'vectorSearch').mockResolvedValue([
      chunk({
        id: 'c1',
        documentId: 'doc-1',
        content: 'A'.repeat(100),
        score: 0.9,
        sectionId: 'sec_1',
        sectionIndex: 1,
        chunkIndex: 0,
        charStart: 0,
        charEnd: 100,
      }),
      chunk({
        id: 'c2',
        documentId: 'doc-1',
        content: 'C'.repeat(20),
        score: 0.8,
        sectionId: 'sec_1',
        sectionIndex: 1,
        chunkIndex: 2,
        charStart: 280,
        charEnd: 300,
      }),
    ]);
    service.prisma.documentSection.findMany.mockResolvedValue([
      {
        id: 'sec_1',
        content: sectionContent,
        headingPath: '退款 > 流程',
      },
    ]);

    const { results } = await service.retrieveDetailed('退款', { topK: 3 });

    expect(results).toHaveLength(1);
    expect(results[0].content).toBe(`${'A'.repeat(100)}\n…\n${'C'.repeat(20)}`);
    expect(results[0].matchedChunkIds?.slice().sort()).toEqual(['c1', 'c2']);
    // 仅部分还原的章节不能进入 includedSections，事实计划只按分块承诺。
    expect(results[0].includedSections).toBeUndefined();
    expect(results[0].contentSections).toEqual([
      {
        headingPath: '退款 > 流程',
        content: `${'A'.repeat(100)}\n…\n${'C'.repeat(20)}`,
        complete: false,
        chunkIds: ['c1', 'c2'],
      },
    ]);
  });

  it('无 sectionId 的历史分块按顺序拼接', async () => {
    const service: any = build();
    jest.spyOn(service, 'vectorSearch').mockResolvedValue([
      chunk({
        id: 'c2',
        documentId: 'doc-1',
        content: 'second',
        score: 0.7,
        chunkIndex: 1,
      }),
      chunk({
        id: 'c1',
        documentId: 'doc-1',
        content: 'first',
        score: 0.9,
        chunkIndex: 0,
      }),
    ]);

    const { results } = await service.retrieveDetailed('退款', { topK: 3 });

    expect(results).toHaveLength(1);
    expect(results[0].content).toBe('first\n\n…\n\nsecond');
  });

  it('同一文档按命中分数排序：后段高分节排到最前，避免被预算截掉', async () => {
    const service: any = build();
    jest.spyOn(service, 'vectorSearch').mockResolvedValue([
      chunk({
        id: 'c1',
        documentId: 'doc-1',
        content: 'early low relevance',
        score: 0.2,
        chunkIndex: 0,
      }),
      chunk({
        id: 'c2',
        documentId: 'doc-1',
        content: 'late high relevance',
        score: 0.9,
        chunkIndex: 1,
      }),
    ]);

    const { results } = await service.retrieveDetailed('退款', { topK: 3 });

    expect(results).toHaveLength(1);
    expect(results[0].content).toBe(
      'late high relevance\n\n…\n\nearly low relevance',
    );
  });

  it('两文档五命中 + topK=3 → 返回 2 条且同文档不重复', async () => {
    const service: any = build();
    const mk = (doc: string, i: number, score: number) =>
      chunk({
        id: `${doc}-${i}`,
        documentId: doc,
        content: `${doc} piece ${i}`,
        score,
        chunkIndex: i,
      });
    jest
      .spyOn(service, 'vectorSearch')
      .mockResolvedValue([
        mk('docA', 0, 0.9),
        mk('docB', 0, 0.8),
        mk('docA', 1, 0.7),
        mk('docB', 1, 0.6),
        mk('docA', 2, 0.5),
      ]);

    const { results } = await service.retrieveDetailed('退款', { topK: 3 });

    expect(results).toHaveLength(2);
    expect(results.map((r: any) => r.documentId)).toEqual(['docA', 'docB']);
  });

  it('含编号的英文查询不做非英文归一化', () => {
    expect(normalizeNonEnglishQuery('order #A123 delivery')).toBeNull();
    expect(normalizeNonEnglishQuery('How much is shipping?')).toBeNull();
    expect(isNonEnglishQuery('How much is shipping?')).toBe(false);
  });
});

/**
 * E-20：相关性门卫用「rerank 分数 + 词面锚点」双信号。
 *
 * 旧规则「关键词层命中就放行」会被 account / wallet / balance 这类泛词绕过，
 * 导致英文/Taglish 离题问题也返回知识库文档。
 */
describe('RagRetrievalService 相关性门卫', () => {
  const chunk = (id: string, score: number, content: string) => ({
    chunkId: id,
    chunkIndex: 0,
    content,
    documentId: `doc-${id}`,
    title: `title-${id}`,
    domain: 'wallet',
    docId: `doc-${id}`,
    keywords: [],
    priority: 'P0',
    contentType: 'policy',
    score,
  });

  const build = (
    chunks: Array<{ chunkId: string; score: number; content: string }>,
    scores: number[],
  ) => {
    const prisma = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      knowledgeDocument: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]),
      rerank: jest
        .fn()
        .mockResolvedValue(
          scores.map((score, index) => ({ index, relevance_score: score })),
        ),
    };
    const meilisearchService = {
      searchChunks: jest.fn().mockResolvedValue([]),
      isAvailable: true,
    };
    const service = new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      { get: jest.fn().mockReturnValue(undefined) } as any,
    );
    jest.spyOn(service as any, 'vectorSearch').mockResolvedValue(chunks as any);
    return service;
  };

  it('rerank 最高分低于硬地板 → 全部拒绝（离题问题）', async () => {
    const service = build(
      [chunk('a', 0.01, 'wallet policy'), chunk('b', 0.005, 'shipping')],
      [0.01, 0.005],
    );

    const results = await service.retrieve('Ano ang weather bukas?', {
      topK: 2,
    });

    expect(results).toEqual([]);
  });

  it('分数在可信线以下且没有任何词面锚点 → 拒绝', async () => {
    const service = build(
      [chunk('a', 0.1, 'wallet policy'), chunk('b', 0.08, 'shipping')],
      [0.1, 0.08],
    );

    const results = await service.retrieve('How do I cook adobo?', {
      topK: 2,
    });

    expect(results).toEqual([]);
  });

  it('分数低于可信线但命中查询实词 → 放行（跨语言/口语正样本）', async () => {
    const service = build(
      [chunk('a', 0.12, 'frozen balance policy'), chunk('b', 0.08, 'wallet')],
      [0.12, 0.08],
    );

    const results = await service.retrieve('magkano ang frozen balance', {
      topK: 2,
    });

    expect(results.map((r) => r.chunkId)).toEqual(['a', 'b']);
  });

  it('分数高于可信线时不需要词面锚点', async () => {
    const service = build(
      [chunk('a', 0.6, '退款政策'), chunk('b', 0.2, '其他')],
      [0.6, 0.2],
    );

    const results = await service.retrieve('可以退吗', { topK: 2 });

    expect(results).toHaveLength(2);
  });

  it('拉丁词按词边界匹配：cook 不命中 cookies', () => {
    const service = build([], []);
    const chunks = [chunk('a', 0.1, 'browser cookies policy')];
    const tokensOf = (q: string) => (service as any).tokenize(q);

    expect(
      (service as any).hasLexicalAnchor(
        tokensOf('How do I cook pasta?'),
        chunks,
      ),
    ).toBe(false);
    expect(
      (service as any).hasLexicalAnchor(
        tokensOf('How do I clear cookies?'),
        chunks,
      ),
    ).toBe(true);
  });

  it('中文查询高于 0.131 地板即可保留（不强制词面锚点）', async () => {
    const service = build([chunk('a', 0.14, '补货周期为 7 天')], [0.14]);

    const results = await service.retrieve('没货了什么时候补', { topK: 2 });

    expect(results.map((r) => r.chunkId)).toEqual(['a']);
  });

  it('中文查询低于 0.131 地板 → 拒绝（离题问题）', async () => {
    const service = build([chunk('a', 0.12, 'contact support')], [0.12]);

    const results = await service.retrieve('今天天气怎么样', { topK: 2 });

    expect(results).toEqual([]);
  });

  it('中文 rerank 分低且关键词未命中，但向量余弦 ≥ 0.60 → 放行（向量锚点）', async () => {
    // E-11：r53「中奖后怎么领奖」向量第 1（0.6464），rerank 分低于 0.131，
    // 关键词层没命中“中奖/领奖”，旧门卫整批拒掉。
    const service = build(
      [chunk('a', 0.6464, 'Lucky draw prize rules')],
      [0.05],
    );

    const results = await service.retrieve('中奖后怎么领奖', { topK: 2 });

    expect(results.map((r) => r.chunkId)).toEqual(['a']);
  });

  it('中文 rerank 分低于通用地板 0.03，但向量余弦 ≥ 0.60 → 仍放行', async () => {
    // 线上实测（Jina v3）：r53 的 rerank 分只有 0.0010，若先套通用地板
    // 0.03 就直接拒了，向量锚点永远没机会生效。中文分支必须自己兜住地板。
    const service = build(
      [chunk('a', 0.6464, 'Lucky draw prize rules')],
      [0.001],
    );

    const results = await service.retrieve('中奖后怎么领奖', { topK: 2 });

    expect(results.map((r) => r.chunkId)).toEqual(['a']);
  });

  it('中文 rerank 分低于通用地板，即使关键词命中也不放行（n09 回归）', async () => {
    // 129 题复跑发现：n09「1+1 等于几」top=0.0224、向量 0.488，
    // token 撞上文档里的泛词，靠通用地板挡住。地板以下只认向量锚点。
    const service = build([chunk('a', 0.0224, '优惠券 等于 什么')], [0.0224]);
    jest
      .spyOn(service as any, 'keywordSearchChunks')
      .mockResolvedValue([chunk('a', 0.5, '优惠券 等于 什么')] as any);

    const results = await service.retrieve('1+1 等于几', { topK: 2 });

    expect(results).toEqual([]);
  });

  it('中文 rerank 分低、关键词未命中、向量余弦 < 0.60 → 仍拒绝', async () => {
    // 与负样本最高分 0.598 对齐：话题相近但不在知识库内。
    const service = build([chunk('a', 0.598, 'health advice')], [0.05]);

    const results = await service.retrieve('如何减肥', { topK: 2 });

    expect(results).toEqual([]);
  });

  it('reranker 不可用时不套门卫（RRF 分数不可比）', async () => {
    const service = build(
      [chunk('a', 0.01, 'anything'), chunk('b', 0.005, 'else')],
      [],
    );
    (service as any).aiService.rerank = jest.fn().mockResolvedValue(null);

    const results = await service.retrieve('weather?', { topK: 2 });

    expect(results).toHaveLength(2);
  });
});

/**
 * 回归：Layer 2（keywordSearchChunks）的 SQL 占位符必须从 $1 开始，
 * 且与 params 数组一一对应。曾经用 `$i + 2` 生成条件，首个占位符变成 $2，
 * 而 params 从 $1 开始，最终 PostgreSQL 报参数不匹配，被 catch 吞掉返回 []，
 * 导致 Layer 2 永久失效。
 */
describe('RagRetrievalService Layer 2 SQL 参数绑定回归', () => {
  const build = () => {
    const prisma = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      knowledgeDocument: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]),
    };
    const meilisearchService = {
      searchChunks: jest.fn().mockResolvedValue([]),
      isAvailable: true,
    };
    const configService = { get: jest.fn().mockReturnValue(undefined) };

    const service = new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      configService as any,
    );

    return { service, prisma };
  };

  /** 按出现顺序取出 SQL 中的 $n 占位符编号 */
  const placeholderRefs = (sql: string): number[] =>
    Array.from(sql.matchAll(/\$(\d+)/g), (m) => Number(m[1]));

  it('无 domain：占位符 $1..$N 与 params 顺序一致', async () => {
    const { service, prisma } = build();

    await (service as any).keywordSearchChunks(['退款', '到账'], undefined, 5);

    const [sql, ...params] = prisma.$queryRawUnsafe.mock.calls[0];

    // params 顺序：token 模式 → LIMIT topK
    expect(params).toEqual(['%退款%', '%到账%', 5]);

    // 条件从 $1 开始，domain 不存在，LIMIT 顺延到 $3
    expect(sql).toContain('dc.content ILIKE $1::varchar');
    expect(sql).toContain('dc.content ILIKE $2::varchar');
    expect(sql).toContain('LIMIT $3::smallint');

    // 同一个 token 会在条件与排序表达式里各引用一次；
    // 去重后必须恰好覆盖 1..params.length，且整体升序
    const refs = placeholderRefs(sql);
    expect([...new Set(refs)]).toEqual([1, 2, 3]);
    expect(refs.every((n) => n >= 1 && n <= params.length)).toBe(true);
  });

  it('有 domain：$N+1 归 domain，LIMIT 再顺延', async () => {
    const { service, prisma } = build();

    await (service as any).keywordSearchChunks(['退款'], 'wallet', 3);

    const [sql, ...params] = prisma.$queryRawUnsafe.mock.calls[0];

    // params 顺序：token 模式 → domain → LIMIT topK
    expect(params).toEqual(['%退款%', 'wallet', 3]);

    expect(sql).toContain('dc.content ILIKE $1::varchar');
    expect(sql).toContain('kd.domain = $2::varchar');
    expect(sql).toContain('LIMIT $3::smallint');

    const refs = placeholderRefs(sql);
    expect([...new Set(refs)]).toEqual([1, 2, 3]);
    expect(refs.every((n) => n >= 1 && n <= params.length)).toBe(true);
  });

  it('同时匹配正文与 keywords，并按命中数排序', async () => {
    const { service, prisma } = build();

    await (service as any).keywordSearchChunks(['退货'], undefined, 5);

    const [sql] = prisma.$queryRawUnsafe.mock.calls[0];
    expect(sql).toContain(
      "array_to_string(kd.keywords || kd.auto_keywords, ' ') ILIKE $1::varchar",
    );
    expect(sql).toMatch(/ORDER BY \(.*\) DESC, dc\.chunk_index ASC/);
  });

  it('空 tokens：直接返回空，不执行 SQL', async () => {
    const { service, prisma } = build();

    const results = await (service as any).keywordSearchChunks(
      [],
      undefined,
      5,
    );

    expect(results).toEqual([]);
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it('查询成功时返回 chunk（不再被参数错位异常吞掉）', async () => {
    const { service, prisma } = build();
    prisma.$queryRawUnsafe.mockResolvedValue([
      {
        chunk_id: 'c1',
        chunk_index: 0,
        content: '退款 5 个工作日到账',
        document_id: 'd1',
        title: '退款政策',
        domain: 'wallet',
        doc_id: 'refund',
        keywords: '{退款,到账}',
        priority: 'P0',
        content_type: 'policy',
      },
    ]);

    const results = await (service as any).keywordSearchChunks(
      ['退款'],
      'wallet',
      5,
    );

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      chunkId: 'c1',
      chunkIndex: 0,
      content: '退款 5 个工作日到账',
      documentId: 'd1',
      docId: 'refund',
      domain: 'wallet',
      keywords: ['退款', '到账'],
      score: 0.5,
    });
  });
});

/**
 * T2-3：中文分词。
 *
 * 变更前 `tokenize()` 用 `/[^\w\s]/`，JS 的 `\w` 不含 CJK，
 * 「怎么退货」会得到空数组 → Layer 2 跳过、Layer 3 恒空。
 */
describe('RagRetrievalService 中文分词', () => {
  const build = () => {
    const prisma = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      knowledgeDocument: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]),
    };
    const meilisearchService = {
      searchChunks: jest.fn().mockResolvedValue([]),
      isAvailable: true,
    };
    const configService = { get: jest.fn().mockReturnValue(undefined) };
    return new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      configService as any,
    );
  };

  it('纯中文：产生二元组，疑问词被过滤', () => {
    const tokens = (build() as any).tokenize('怎么退货？');
    expect(tokens.length).toBeGreaterThan(0);
    expect(tokens).toContain('退货');
    expect(tokens).not.toContain('怎么');
  });

  it('中英混排：中文二元组与 Latin 词项同时保留', () => {
    const tokens = (build() as any).tokenize('退货 refund 怎么申请');
    expect(tokens).toContain('退货');
    expect(tokens).toContain('refund');
  });

  it('纯标点 / 空输入：返回空数组', () => {
    expect((build() as any).tokenize('？！。')).toEqual([]);
    expect((build() as any).tokenize('')).toEqual([]);
  });

  it('单字中文保留，作为兜底', () => {
    expect((build() as any).tokenize('退')).toEqual(['退']);
  });

  it('纯英文词项与变更前一致（停用词、长度过滤不变）', () => {
    expect((build() as any).tokenize('Where is my refund?')).toEqual([
      'refund',
    ]);
  });

  it('去重：重复片段不会重复出现', () => {
    const tokens = (build() as any).tokenize('退货退货');
    expect(new Set(tokens).size).toBe(tokens.length);
  });

  it('上限：长输入词项数不超过 40', () => {
    const long = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
    const tokens = (build() as any).tokenize(long);
    expect(tokens.length).toBeLessThanOrEqual(40);
    expect(tokens.length).toBeGreaterThan(0);
  });
});

/**
 * T2-3 / 3.1：debug=true 时返回分层召回明细，默认不改变 retrieve 的返回类型。
 */
describe('RagRetrievalService 分层 debug', () => {
  const chunk = (docId: string, score: number, chunkId = `${docId}-c1`) => ({
    chunkId,
    chunkIndex: 0,
    content: `${docId} content`,
    documentId: `${docId}-d`,
    title: docId,
    domain: 'common',
    docId,
    keywords: [],
    priority: 'P0',
    contentType: 'faq',
    score,
  });

  const build = () => {
    const prisma = {
      $queryRawUnsafe: jest.fn(),
      knowledgeDocument: { findMany: jest.fn() },
    };
    const aiService = { generateEmbedding: jest.fn().mockResolvedValue([0.1]) };
    const meilisearchService = { searchChunks: jest.fn(), isAvailable: true };
    const configService = { get: jest.fn().mockReturnValue(undefined) };
    return new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      configService as any,
    );
  };

  it('默认只跑向量与全文两层，返回 docId 与 rerank 前后分数', async () => {
    const service: any = build();
    jest.spyOn(service, 'vectorSearch').mockResolvedValue([chunk('v', 0.8)]);
    const keywordChunks = jest
      .spyOn(service, 'keywordSearchChunks')
      .mockResolvedValue([chunk('k', 0.5)]);
    const keywordDocs = jest
      .spyOn(service, 'keywordSearchDocs')
      .mockResolvedValue([]);
    service.meilisearchService.searchChunks.mockResolvedValue([
      chunk('m', 0.7),
    ]);
    // Meili 命中合并前要按 documentId 复核存活文档。
    service.prisma.knowledgeDocument.findMany.mockResolvedValue([
      { id: 'm-d' },
    ]);
    service.rerank = jest.fn(async (_q: string, c: any[]) => ({
      results: c.slice(0, 2).map((x) => ({ ...x, score: 0.9 })),
      used: true,
      timedOut: false,
    }));

    const { results, debug } = await service.retrieveDetailed('退货运费谁出');

    expect(keywordChunks).not.toHaveBeenCalled();
    expect(keywordDocs).not.toHaveBeenCalled();
    expect(results).toHaveLength(2);
    expect(debug.layers.vector.docIds).toEqual(['v']);
    expect(debug.layers.fulltext.docIds).toEqual(['m']);
    expect(debug.layers.legacy).toBeUndefined();
    expect(debug.candidates).toBe(2);
    expect(debug.rerankInput).toBe(2);
    expect(debug.rerankTimedOut).toBe(false);
    expect(debug.returned).toBe(2);
    expect(debug.rerank).toBe(true);
    expect(debug.topScoreBeforeRerank).toBe(0.8);
    // 检索调试必须带上门卫结论，否则调参时只能看到日志。
    // blocked 与 emitStage 同口径，是被拦掉的候选数（>0 即拦截），不是布尔。
    expect(debug.relevanceGate).toMatchObject({
      applied: expect.any(Boolean),
      blocked: expect.any(Number),
      threshold: expect.any(Number),
      floor: expect.any(Number),
    });
  });

  it('回滚开关打开时恢复旧关键词两层并计入 debug', async () => {
    const service: any = build();
    jest.spyOn(service, 'legacyKeywordLayerEnabled').mockReturnValue(true);
    jest.spyOn(service, 'vectorSearch').mockResolvedValue([chunk('v', 0.8)]);
    jest
      .spyOn(service, 'keywordSearchChunks')
      .mockResolvedValue([chunk('k', 0.5)]);
    jest
      .spyOn(service, 'keywordSearchDocs')
      .mockResolvedValue([chunk('d', 0.3)]);
    service.meilisearchService.searchChunks.mockResolvedValue([
      chunk('m', 0.7),
    ]);
    service.prisma.knowledgeDocument.findMany.mockResolvedValue([
      { id: 'm-d' },
    ]);
    service.rerank = jest.fn(async (_q: string, c: any[]) => ({
      results: c.slice(0, 2).map((x) => ({ ...x, score: 0.9 })),
      used: true,
      timedOut: false,
    }));

    const { debug } = await service.retrieveDetailed('退货运费谁出');

    expect(debug.layers.legacy?.chunk.docIds).toEqual(['k']);
    expect(debug.layers.legacy?.doc.docIds).toEqual(['d']);
    expect(debug.candidates).toBe(4);
  });

  it('retrieve 仍只返回数组（默认行为不变）', async () => {
    const service: any = build();
    jest.spyOn(service, 'vectorSearch').mockResolvedValue([chunk('v', 0.8)]);
    jest.spyOn(service, 'keywordSearchChunks').mockResolvedValue([]);
    jest.spyOn(service, 'keywordSearchDocs').mockResolvedValue([]);
    service.meilisearchService.searchChunks.mockResolvedValue([]);
    service.rerank = jest.fn(async (_q: string, c: any[]) => ({
      results: c,
      used: true,
    }));

    const results = await service.retrieve('退货');
    expect(Array.isArray(results)).toBe(true);
    expect(results[0].docId).toBe('v');
  });
});

/**
 * RRF 降级排序：reranker 不可用时，按各层排名融合，
 * 而不是把余弦/BM25/固定 0.5 混在一起比大小。
 */
describe('RagRetrievalService RRF 降级', () => {
  const chunk = (docId: string, score: number, chunkId = `${docId}-c1`) => ({
    chunkId,
    chunkIndex: 0,
    content: `${docId} content`,
    documentId: `${docId}-d`,
    title: docId,
    domain: 'common',
    docId,
    keywords: [],
    priority: 'P0',
    contentType: 'faq',
    score,
  });

  const build = () => {
    const prisma = {
      $queryRawUnsafe: jest.fn(),
      knowledgeDocument: { findMany: jest.fn() },
    };
    const aiService = { generateEmbedding: jest.fn().mockResolvedValue([0.1]) };
    const meilisearchService = { searchChunks: jest.fn(), isAvailable: true };
    const configService = { get: jest.fn().mockReturnValue(undefined) };
    return new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      configService as any,
    );
  };

  it('低原始分但两层命中的 chunk 排到第一', async () => {
    const service: any = build();
    const a = chunk('vector-only', 0.9);
    const b = chunk('multi-layer', 0.3);
    // b 在向量层排第 2、全文层排第 1；RRF 累加后应超过只在向量层排第 1 的 a。
    jest.spyOn(service, 'vectorSearch').mockResolvedValue([a, b]);
    service.meilisearchService.searchChunks.mockResolvedValue([b]);
    service.prisma.knowledgeDocument.findMany.mockResolvedValue([
      { id: 'multi-layer-d' },
    ]);
    service.aiService.rerank = jest.fn().mockResolvedValue(null);

    const results = await service.retrieve('退款', { topK: 5 });

    expect(results[0].docId).toBe('multi-layer');
  });

  it('reranker 可用时保留 reranker 顺序，RRF 不生效', async () => {
    const service: any = build();
    const a = chunk('vector-only', 0.9);
    const b = chunk('multi-layer', 0.3);
    jest.spyOn(service, 'vectorSearch').mockResolvedValue([a]);
    service.meilisearchService.searchChunks.mockResolvedValue([b]);
    service.prisma.knowledgeDocument.findMany.mockResolvedValue([
      { id: 'multi-layer-d' },
    ]);
    jest.spyOn(service, 'keywordSearchChunks').mockResolvedValue([b]);
    jest.spyOn(service, 'keywordSearchDocs').mockResolvedValue([]);
    service.aiService.rerank = jest.fn().mockResolvedValue([
      { index: 0, relevance_score: 0.9 },
      { index: 1, relevance_score: 0.1 },
    ]);

    const results = await service.retrieve('退款', { topK: 5 });

    expect(results[0].docId).toBe('vector-only');
  });
});

describe('RagRetrievalService 相关性门卫', () => {
  const chunk = (docId: string, score: number) => ({
    chunkId: `${docId}-c1`,
    chunkIndex: 0,
    content: `${docId} content`,
    documentId: `${docId}-d`,
    title: docId,
    domain: 'common',
    docId,
    keywords: [],
    priority: 'P0',
    contentType: 'faq',
    score,
  });
  const build = () => {
    const prisma = {
      $queryRawUnsafe: jest.fn(),
      knowledgeDocument: { findMany: jest.fn() },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1]),
      rerank: jest.fn(),
    };
    const meilisearchService = { searchChunks: jest.fn(), isAvailable: true };
    const configService = { get: jest.fn().mockReturnValue(undefined) };
    return new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      configService as any,
    );
  };

  it('无关键词命中且 rerank 分数低于阈值 → 返回空（域外问题拒答）', async () => {
    const service: any = build();
    // 向量余弦取真实负样本水平（n01 ≈ 0.49），不能高于 CJK 向量锚点 0.60
    jest
      .spyOn(service, 'vectorSearch')
      .mockResolvedValue([chunk('irrelevant', 0.49)]);
    service.meilisearchService.searchChunks.mockResolvedValue([]);
    jest.spyOn(service, 'keywordSearchChunks').mockResolvedValue([]);
    jest.spyOn(service, 'keywordSearchDocs').mockResolvedValue([]);
    service.aiService.rerank.mockResolvedValue([
      { index: 0, relevance_score: 0.05 },
    ]);

    const results = await service.retrieve('今天天气怎么样', { topK: 3 });
    expect(results).toEqual([]);
  });

  it('全文层命中且结果含查询实词 → 即使 rerank 分低也保留', async () => {
    const service: any = build();
    jest.spyOn(service, 'vectorSearch').mockResolvedValue([]);
    service.meilisearchService.searchChunks.mockResolvedValue([
      chunk('refund', 0.5),
    ]);
    service.prisma.knowledgeDocument.findMany.mockResolvedValue([
      { id: 'refund-d' },
    ]);
    service.aiService.rerank.mockResolvedValue([
      { index: 0, relevance_score: 0.1 },
    ]);

    const results = await service.retrieve('refund status', { topK: 3 });
    expect(results.map((r: any) => r.docId)).toEqual(['refund']);
  });

  it('全文层命中但结果里没有查询实词 → 仍拒绝（泛词命中不再放行）', async () => {
    const service: any = build();
    jest.spyOn(service, 'vectorSearch').mockResolvedValue([]);
    service.meilisearchService.searchChunks.mockResolvedValue([
      chunk('refund', 0.5),
    ]);
    service.prisma.knowledgeDocument.findMany.mockResolvedValue([
      { id: 'refund-d' },
    ]);
    service.aiService.rerank.mockResolvedValue([
      { index: 0, relevance_score: 0.1 },
    ]);

    const results = await service.retrieve("what's the weather today", {
      topK: 3,
    });
    expect(results).toEqual([]);
  });

  it('中文全文层命中 → 低于 0.131 也保留（正常操作问题）', async () => {
    const service: any = build();
    jest.spyOn(service, 'vectorSearch').mockResolvedValue([]);
    service.meilisearchService.searchChunks.mockResolvedValue([
      chunk('account', 0.5),
    ]);
    service.prisma.knowledgeDocument.findMany.mockResolvedValue([
      { id: 'account-d' },
    ]);
    service.aiService.rerank.mockResolvedValue([
      { index: 0, relevance_score: 0.1 },
    ]);

    const results = await service.retrieve('怎么修改登录密码', { topK: 3 });
    expect(results.map((r: any) => r.docId)).toEqual(['account']);
  });

  it('reranker 不可用 → 不套用阈值，保留 RRF 结果', async () => {
    const service: any = build();
    jest.spyOn(service, 'vectorSearch').mockResolvedValue([chunk('v', 0.2)]);
    service.meilisearchService.searchChunks.mockResolvedValue([]);
    jest.spyOn(service, 'keywordSearchChunks').mockResolvedValue([]);
    jest.spyOn(service, 'keywordSearchDocs').mockResolvedValue([]);
    service.aiService.rerank.mockResolvedValue(null);

    const results = await service.retrieve('无关问题', { topK: 3 });
    expect(results.map((r: any) => r.docId)).toEqual(['v']);
  });
});

/**
 * 双语检索：同一问题可以有多个问法（原句 + 英文改写）。
 * 要求是「变体命中也能进候选」且「同一 chunk 不重复」，排序口径不变。
 */
describe('RagRetrievalService 多问法检索', () => {
  const chunk = (docId: string, score: number, chunkId = `${docId}-c1`) => ({
    chunkId,
    chunkIndex: 0,
    content: `${docId} content`,
    documentId: `${docId}-d`,
    title: docId,
    domain: 'common',
    docId,
    keywords: [],
    priority: 'P0',
    contentType: 'faq',
    score,
  });

  const build = () => {
    const prisma = {
      $queryRawUnsafe: jest.fn(),
      knowledgeDocument: { findMany: jest.fn() },
    };
    const aiService = { generateEmbedding: jest.fn().mockResolvedValue([0.1]) };
    const meilisearchService = { searchChunks: jest.fn(), isAvailable: true };
    const configService = { get: jest.fn().mockReturnValue(undefined) };
    return new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      configService as any,
    );
  };

  it('buildQueryList 去重并保留顺序', () => {
    expect(buildQueryList('抽奖券怎么获得', ['how to get tickets'])).toEqual([
      '抽奖券怎么获得',
      'how to get tickets',
    ]);
    expect(
      buildQueryList('抽奖券怎么获得', ['抽奖券怎么获得', '  ', 'how to get']),
    ).toEqual(['抽奖券怎么获得', 'how to get']);
  });

  it('mergeChunksByChunkId 只留最高分', () => {
    const merged = mergeChunksByChunkId([
      [chunk('a', 0.4, 'same')],
      [chunk('a', 0.8, 'same'), chunk('b', 0.2, 'b-1')],
    ]);
    expect(merged).toHaveLength(2);
    expect(merged.find((r) => r.chunkId === 'same')?.score).toBe(0.8);
  });

  it('变体命中、原问句不命中时仍能取到文档', async () => {
    const service: any = build();
    jest
      .spyOn(service, 'vectorSearch')
      .mockImplementation(async (q: unknown) =>
        q === 'how to get lucky draw tickets' ? [chunk('lucky', 0.8)] : [],
      );
    service.meilisearchService.searchChunks.mockResolvedValue([]);
    jest.spyOn(service, 'keywordSearchChunks').mockResolvedValue([]);
    jest.spyOn(service, 'keywordSearchDocs').mockResolvedValue([]);
    service.rerank = jest.fn(async (_q: string, c: any[]) => ({
      results: c,
      used: true,
    }));

    const results = await service.retrieve('抽奖券怎么获得', {
      topK: 3,
      queryVariants: ['how to get lucky draw tickets'],
    });

    expect(service.vectorSearch).toHaveBeenCalledTimes(2);
    expect(results.map((r: any) => r.docId)).toEqual(['lucky']);
  });

  it('两个问句命中同一 chunk 时只保留一条', async () => {
    const service: any = build();
    jest
      .spyOn(service, 'vectorSearch')
      .mockResolvedValue([chunk('lucky', 0.8, 'lucky-c1')]);
    service.meilisearchService.searchChunks.mockResolvedValue([]);
    jest.spyOn(service, 'keywordSearchChunks').mockResolvedValue([]);
    jest.spyOn(service, 'keywordSearchDocs').mockResolvedValue([]);
    service.rerank = jest.fn(async (_q: string, c: any[]) => ({
      results: c,
      used: true,
    }));

    const results = await service.retrieve('抽奖券怎么获得', {
      topK: 3,
      queryVariants: ['how to get lucky draw tickets'],
    });

    expect(results).toHaveLength(1);
  });
});

describe('RagRetrievalService 非英文查询归一化', () => {
  const build = () => {
    const prisma = { $queryRawUnsafe: jest.fn().mockResolvedValue([]) };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]),
    };
    const meilisearchService = {
      searchChunks: jest.fn().mockResolvedValue([]),
      isAvailable: true,
    };
    const configService = { get: jest.fn().mockReturnValue(undefined) };
    const service = new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      configService as any,
    );
    return { service, meilisearchService };
  };

  it('菲语问句识别为非英文，纯英文不触发', () => {
    expect(isNonEnglishQuery('ano ang rules ng platform')).toBe(true);
    expect(isNonEnglishQuery('hello how are you')).toBe(false);
    // at 是英文常用词，不能作为 Tagalog 触发器
    expect(isNonEnglishQuery('meet me at the counter')).toBe(false);
  });

  it('归一化移除助词，保留实词', () => {
    expect(normalizeNonEnglishQuery('ano ang rules ng platform')).toBe(
      'rules platform',
    );
  });

  it('纯英文与中文短句不产生归一化查询', () => {
    expect(normalizeNonEnglishQuery('Where is my refund?')).toBeNull();
    expect(normalizeNonEnglishQuery('怎么退货')).toBeNull();
  });

  it('归一化保留数字、编号与产品名', () => {
    expect(normalizeNonEnglishQuery('magkano ang order 12345')).toBe(
      'order 12345',
    );
  });

  it('纯英文问句归一化移除助词，保留实词', () => {
    expect(normalizeEnglishQuery('When will this order be shipped?')).toBe(
      'order shipped',
    );
    expect(normalizeEnglishQuery('Where is my refund?')).toBe('refund');
    // 非英文归一化契约保持不变：纯英文仍返回 null。
    expect(normalizeNonEnglishQuery('When will this order be shipped?')).toBe(
      null,
    );
  });

  it('纯英文物流问句移除疑问填充词，保留检索实词', () => {
    expect(normalizeEnglishQuery('How much is shipping?')).toBe('shipping');
    expect(normalizeEnglishQuery('How long does delivery take?')).toBe(
      'delivery',
    );
    expect(
      normalizeEnglishQuery('How long does it usually take to ship?'),
    ).toBe('ship');
    // 非英文归一化契约保持不变：纯英文仍返回 null。
    expect(normalizeNonEnglishQuery('How much is shipping?')).toBeNull();
  });

  it('无停用词的英文查询（如带编号）不做归一化', () => {
    expect(normalizeEnglishQuery('order #A123 delivery')).toBeNull();
    expect(normalizeEnglishQuery('怎么退货')).toBeNull();
  });

  it('归一化命中时不再搜原串', async () => {
    const { service, meilisearchService } = build();
    meilisearchService.searchChunks.mockResolvedValue([
      { chunkId: 'c1', score: 0.8 },
    ] as any);

    await (service as any).searchFulltext(
      'ano ang rules ng platform',
      undefined,
      30,
    );

    expect(meilisearchService.searchChunks).toHaveBeenCalledTimes(1);
    expect(meilisearchService.searchChunks.mock.calls[0][0]).toBe(
      'rules platform',
    );
  });

  it('归一化 0 命中时回退原串', async () => {
    const { service, meilisearchService } = build();
    meilisearchService.searchChunks
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ chunkId: 'c1', score: 0.5 }] as any);

    await (service as any).searchFulltext(
      'ano ang rules ng platform',
      undefined,
      30,
    );

    expect(meilisearchService.searchChunks).toHaveBeenCalledTimes(2);
    expect(meilisearchService.searchChunks.mock.calls[1][0]).toBe(
      'ano ang rules ng platform',
    );
  });

  it('纯英文问句先搜归一化串，命中后不再搜原串', async () => {
    const { service, meilisearchService } = build();
    meilisearchService.searchChunks.mockResolvedValue([
      { chunkId: 'c1', score: 0.8 },
    ] as any);

    await (service as any).searchFulltext(
      'When will this order be shipped?',
      undefined,
      30,
    );

    expect(meilisearchService.searchChunks).toHaveBeenCalledTimes(1);
    expect(meilisearchService.searchChunks.mock.calls[0][0]).toBe(
      'order shipped',
    );
  });

  it('纯英文归一化 0 命中时回退原串', async () => {
    const { service, meilisearchService } = build();
    meilisearchService.searchChunks
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ chunkId: 'c1', score: 0.5 }] as any);

    await (service as any).searchFulltext(
      'When will this order be shipped?',
      undefined,
      30,
    );

    expect(meilisearchService.searchChunks).toHaveBeenCalledTimes(2);
    expect(meilisearchService.searchChunks.mock.calls[0][0]).toBe(
      'order shipped',
    );
    expect(meilisearchService.searchChunks.mock.calls[1][0]).toBe(
      'When will this order be shipped?',
    );
  });

  it('无停用词的英文查询只搜原串一次', async () => {
    const { service, meilisearchService } = build();

    await (service as any).searchFulltext(
      'order #A123 delivery',
      undefined,
      30,
    );

    expect(meilisearchService.searchChunks).toHaveBeenCalledTimes(1);
    expect(meilisearchService.searchChunks.mock.calls[0][0]).toBe(
      'order #A123 delivery',
    );
  });
});

describe('RagRetrievalService 查询路由接入', () => {
  const chunk = (id: string) => ({
    chunkId: `c-${id}`,
    chunkIndex: 0,
    content: `content-${id}`,
    documentId: `doc-${id}`,
    title: `title-${id}`,
    domain: 'common',
    docId: `doc-${id}`,
    keywords: [],
    priority: 'P0',
    contentType: 'policy',
    score: 0.9,
  });

  const build = (routeResult?: {
    mode: 'specific' | 'broad';
    reason: string;
  }) => {
    const prisma = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      knowledgeDocument: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1]),
      rerank: jest.fn().mockResolvedValue([]),
    };
    const meilisearchService = {
      searchChunks: jest.fn().mockResolvedValue([]),
      isAvailable: true,
    };
    const router = routeResult
      ? { route: jest.fn().mockResolvedValue({ signals: [], ...routeResult }) }
      : undefined;
    const service = new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      { get: jest.fn().mockReturnValue(undefined) } as any,
      router as any,
    );
    jest.spyOn(service as any, 'vectorSearch').mockResolvedValue([chunk('a')]);
    return { service, router };
  };

  afterEach(() => {
    setAiConfigRuntime(null);
  });

  it('开关默认开启时，泛问被路由为 broad 并写入 debug', async () => {
    const { service, router } = build({
      mode: 'broad',
      reason: 'title_anchor',
    });

    const { debug } = await service.retrieveDetailed(
      'ano ang rules ng platform?',
    );

    expect(router?.route).toHaveBeenCalledWith(
      'ano ang rules ng platform?',
      undefined,
    );
    expect(debug.mode).toBe('broad');
  });

  it('开关关闭时全部按 specific 处理，路由不被调用', async () => {
    setAiConfigRuntime({
      getEntrySync: (key) =>
        key === 'retrieval.broadMode.enabled'
          ? ({ value: false } as any)
          : undefined,
    });
    const { service, router } = build({
      mode: 'broad',
      reason: 'title_anchor',
    });

    const { debug } = await service.retrieveDetailed(
      'ano ang rules ng platform?',
    );

    expect(router?.route).not.toHaveBeenCalled();
    expect(debug.mode).toBe('specific');
  });

  it('具体问题始终 specific', async () => {
    const { service } = build({ mode: 'specific', reason: 'specific_marker' });

    const { debug } = await service.retrieveDetailed('magkano ang shipping?');

    expect(debug.mode).toBe('specific');
  });

  it('未注入路由时退回 specific，不影响检索', async () => {
    const { service } = build();

    const { results, debug } = await service.retrieveDetailed('退款政策');

    expect(debug.mode).toBe('specific');
    expect(results).toHaveLength(1);
  });
});

/**
 * Change 3 / Task 4：broad 文档模式。
 *
 * 泛问题的取数单元是 section 摘要（BM25 + 向量），选择目标是「覆盖」：
 * 先选文档、再按 H2 aspect 整节装配；放不下的整节省略并显式标注。
 */
describe('RagRetrievalService broad 文档模式', () => {
  const sectionHit = (overrides: Record<string, any>) => ({
    sectionId: 's1',
    documentId: 'd1',
    documentVersion: 2,
    sectionIndex: 0,
    headingPath: 'Platform Rules > Prohibited Items',
    title: 'Prohibited Items',
    summary: '列出禁止销售的商品类别。',
    domain: 'common',
    docId: 'platform-rules',
    keywords: ['平台规则'],
    priority: 'P0',
    contentType: 'policy',
    score: 0.9,
    ...overrides,
  });

  const build = (
    opts: {
      hits?: any[];
      vectorRows?: any[];
      rows?: Record<string, any[]>;
      titles?: Record<string, string>;
      rerank?: jest.Mock;
      config?: Record<string, unknown>;
    } = {},
  ) => {
    const prisma = {
      $queryRawUnsafe: jest.fn().mockResolvedValue(opts.vectorRows ?? []),
      knowledgeDocument: {
        findMany: jest
          .fn()
          .mockImplementation(({ where }: any) =>
            Promise.resolve(
              (where?.id?.in ?? []).map((id: string) => ({ id })),
            ),
          ),
        findUnique: jest.fn().mockImplementation(({ where }: any) =>
          Promise.resolve({
            title: opts.titles?.[where.id] ?? 'Platform Rules',
          }),
        ),
      },
      documentSection: {
        findMany: jest
          .fn()
          .mockImplementation(({ where }: any) =>
            Promise.resolve(opts.rows?.[where.documentId] ?? []),
          ),
      },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]),
      rerank:
        opts.rerank ??
        jest.fn().mockImplementation((_q: string, documents: string[]) =>
          Promise.resolve(
            documents.map((_d, index) => ({
              index,
              relevance_score: 1 - index * 0.1,
            })),
          ),
        ),
    };
    const meilisearchService = {
      searchChunks: jest.fn().mockResolvedValue([]),
      searchSections: jest.fn().mockResolvedValue(opts.hits ?? []),
      isAvailable: true,
    };
    const router = {
      route: jest.fn().mockResolvedValue({
        mode: 'broad',
        reason: 'title_anchor',
        signals: ['anchor:platform'],
      }),
    };
    const config = opts.config ?? {};
    setAiConfigRuntime({
      getEntrySync: (key: string) =>
        key in config ? ({ value: config[key] } as any) : undefined,
    });

    const service = new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      { get: jest.fn().mockReturnValue(undefined) } as any,
      router as any,
    );
    return { service, prisma, aiService, meilisearchService };
  };

  afterEach(() => {
    setAiConfigRuntime(null);
  });

  it('两层 section 召回按 sectionId 合并，短文本重排后按文档装配整节', async () => {
    const { service } = build({
      hits: [sectionHit({ sectionId: 's1', score: 0.9 })],
      vectorRows: [
        {
          section_id: 's2',
          document_id: 'd1',
          document_version: 2,
          section_index: 1,
          heading_path: 'Platform Rules > Account Suspension',
          title: 'Account Suspension',
          summary: '封禁情形与理由。',
          domain: 'common',
          doc_id: 'platform-rules',
          keywords: ['平台规则'],
          priority: 'P0',
          content_type: 'policy',
          similarity: 0.8,
        },
      ],
      rows: {
        d1: [
          {
            id: 's1',
            sectionIndex: 0,
            headingLevel: 2,
            headingPath: 'Platform Rules > Prohibited Items',
            title: 'Prohibited Items',
            content: '禁止销售仿牌商品。',
          },
          {
            id: 's2',
            sectionIndex: 1,
            headingLevel: 2,
            headingPath: 'Platform Rules > Account Suspension',
            title: 'Account Suspension',
            content: '| 情形 | 处理 |\n| --- | --- |\n| 售假 | 封禁 |',
          },
        ],
      },
    });

    const { results, debug } = await service.retrieveDetailed(
      'ano ang rules ng platform?',
    );

    // 两层各命中一条，合并后是 2 个 section 候选。
    expect(debug.layers.vector.count).toBe(1);
    expect(debug.layers.fulltext.count).toBe(1);
    expect(debug.candidates).toBe(2);
    expect(debug.rerankInput).toBe(2);

    // 每文档一条结果，chunkId 用 doc:<documentId> 合成。
    expect(results).toHaveLength(1);
    expect(results[0].resultKind).toBe('document');
    expect(results[0].chunkId).toBe('doc:d1');
    expect(results[0].content).toContain('## Platform Rules');
    expect(results[0].content).toContain('### Prohibited Items');
    expect(results[0].content).toContain('### Account Suspension');
    // 表格整表进入装配，不被切断。
    expect(results[0].content).toContain('| 售假 | 封禁 |');

    expect(debug.mode).toBe('broad');
    expect(debug.broad?.documents).toBe(1);
    expect(debug.broad?.includedSections).toEqual([
      'Platform Rules > Prohibited Items',
      'Platform Rules > Account Suspension',
    ]);
    expect(debug.broad?.omittedSections).toEqual([]);
  });

  it('重排超时 → 回退 RRF 顺序，仍返回文档级结果', async () => {
    const { service } = build({
      hits: [sectionHit({ score: 0.9 })],
      rows: {
        d1: [
          {
            id: 's1',
            sectionIndex: 0,
            headingLevel: 2,
            headingPath: 'Platform Rules > Prohibited Items',
            title: 'Prohibited Items',
            content: '禁止销售仿牌商品。',
          },
        ],
      },
      // 永不 resolve，触发超时路径。
      rerank: jest.fn().mockImplementation(() => new Promise(() => undefined)),
      config: { 'retrieval.rerankTimeoutMs': 5 },
    });

    const { results, debug } = await service.retrieveDetailed(
      'ano ang rules ng platform?',
    );

    expect(results).toHaveLength(1);
    expect(results[0].resultKind).toBe('document');
    expect(debug.rerankTimedOut).toBe(true);
    // 超时不是致命失败：仍用 RRF 装配，并把降级原因写进 debug。
    expect(debug.broad?.degradedReason).toBe('rerank_timeout');
  });

  it('两层都无候选 → 降级 specific，记录降级原因而不是返回空', async () => {
    const { service, prisma } = build({ hits: [], vectorRows: [] });
    // specific 兜底路径给一条 chunk，证明降级后仍能回答。
    jest.spyOn(service as any, 'vectorSearch').mockResolvedValue([
      {
        chunkId: 'c1',
        chunkIndex: 0,
        content: '退款 5 个工作日到账',
        documentId: 'd9',
        title: '退款政策',
        domain: 'wallet',
        docId: 'refund',
        keywords: [],
        priority: 'P0',
        contentType: 'policy',
        score: 0.9,
      },
    ]);

    const { results, debug } = await service.retrieveDetailed(
      'ano ang rules ng platform?',
    );

    expect(results).toHaveLength(1);
    expect(results[0].chunkId).toBe('c1');
    // mode 保留路由结论，降级原因放在 broad.degradedReason。
    expect(debug.mode).toBe('broad');
    expect(debug.broad?.degradedReason).toBe('section_recall_empty');
    expect(prisma.knowledgeDocument.findUnique).not.toHaveBeenCalled();
  });

  it('section 索引不可用（抛错）→ 退回 specific，不返回空答案', async () => {
    const { service, meilisearchService } = build({ hits: [], vectorRows: [] });
    meilisearchService.searchSections.mockRejectedValue(
      new Error('section index down'),
    );
    jest.spyOn(service as any, 'vectorSearch').mockResolvedValue([
      {
        chunkId: 'c1',
        chunkIndex: 0,
        content: '退款 5 个工作日到账',
        documentId: 'd9',
        title: '退款政策',
        domain: 'wallet',
        docId: 'refund',
        keywords: [],
        priority: 'P0',
        contentType: 'policy',
        score: 0.9,
      },
    ]);

    const { results, debug } = await service.retrieveDetailed(
      'ano ang rules ng platform?',
    );

    expect(results).toHaveLength(1);
    expect(debug.broad?.degradedReason).toBe('section_recall_empty');
  });

  it('摘要缺失 → heading / 首段兜底召回，本轮仍按章节装配', async () => {
    const { service, prisma } = build({
      hits: [],
      rows: {
        d1: [
          {
            id: 's1',
            sectionIndex: 0,
            headingLevel: 2,
            headingPath: 'Platform Rules > Prohibited Items',
            title: 'Prohibited Items',
            content: '禁止销售仿牌商品。',
          },
        ],
      },
    });
    // 向量层无命中；只有兜底 SQL（含 left(ds.content, 300)）返回一条。
    prisma.$queryRawUnsafe.mockImplementation((sql: string) =>
      Promise.resolve(
        sql.includes('left(ds.content, 300)')
          ? [
              {
                section_id: 's1',
                document_id: 'd1',
                document_version: 2,
                section_index: 0,
                heading_path: 'Platform Rules > Prohibited Items',
                title: 'Prohibited Items',
                summary: '禁止销售仿牌商品。',
                domain: 'common',
                doc_id: 'platform-rules',
                keywords: ['平台规则'],
                priority: 'P0',
                content_type: 'policy',
                similarity: 0.5,
              },
            ]
          : [],
      ),
    );

    const { results, debug } = await service.retrieveDetailed(
      'ano ang rules ng platform?',
    );

    expect(results).toHaveLength(1);
    expect(results[0].content).toContain('### Prohibited Items');
    expect(debug.broad?.degradedReason).toBe('summary_missing_fallback');
    expect(debug.layers.headingFallback?.count).toBe(1);
  });

  it('第一名领先超过阈值 → 只选一篇；分数接近 → 最多两篇', async () => {
    const close = build({
      hits: [
        sectionHit({ sectionId: 's1', documentId: 'd1', score: 0.9 }),
        sectionHit({ sectionId: 's2', documentId: 'd2', score: 0.88 }),
        sectionHit({ sectionId: 's3', documentId: 'd3', score: 0.6 }),
      ],
      rows: {
        d1: [
          {
            id: 's1',
            sectionIndex: 0,
            headingLevel: 2,
            headingPath: 'A > one',
            title: 'one',
            content: 'doc one body',
          },
        ],
        d2: [
          {
            id: 's2',
            sectionIndex: 0,
            headingLevel: 2,
            headingPath: 'B > two',
            title: 'two',
            content: 'doc two body',
          },
        ],
        d3: [
          {
            id: 's3',
            sectionIndex: 0,
            headingLevel: 2,
            headingPath: 'C > three',
            title: 'three',
            content: 'doc three body',
          },
        ],
      },
    });
    const closeResult = await close.service.retrieveDetailed(
      'ano ang rules ng platform?',
      { useRerank: false },
    );
    expect(closeResult.results).toHaveLength(2);
    expect(closeResult.debug.broad?.documents).toBe(2);

    const lead = build({
      hits: [
        sectionHit({ sectionId: 's1', documentId: 'd1', score: 0.95 }),
        sectionHit({ sectionId: 's2', documentId: 'd2', score: 0.3 }),
      ],
      rows: {
        d1: [
          {
            id: 's1',
            sectionIndex: 0,
            headingLevel: 2,
            headingPath: 'A > one',
            title: 'one',
            content: 'doc one body',
          },
        ],
        d2: [
          {
            id: 's2',
            sectionIndex: 0,
            headingLevel: 2,
            headingPath: 'B > two',
            title: 'two',
            content: 'doc two body',
          },
        ],
      },
    });
    const leadResult = await lead.service.retrieveDetailed(
      'ano ang rules ng platform?',
      { useRerank: false },
    );
    expect(leadResult.results).toHaveLength(1);
    expect(leadResult.results[0].documentId).toBe('d1');
  });

  it('超预算 → 整节省略并写入 omitted，不输出半个章节', async () => {
    const longA = 'A'.repeat(200);
    const longB = 'REASON TABLE CONTENT ' + 'B'.repeat(200);
    const { service } = build({
      hits: [
        sectionHit({
          sectionId: 's1',
          sectionIndex: 0,
          headingPath: 'Platform Rules > First',
          title: 'First',
          score: 0.9,
        }),
        sectionHit({
          sectionId: 's2',
          sectionIndex: 1,
          headingPath: 'Platform Rules > Second',
          title: 'Second',
          score: 0.8,
        }),
      ],
      rows: {
        d1: [
          {
            id: 's1',
            sectionIndex: 0,
            headingLevel: 2,
            headingPath: 'Platform Rules > First',
            title: 'First',
            content: longA,
          },
          {
            id: 's2',
            sectionIndex: 1,
            headingLevel: 2,
            headingPath: 'Platform Rules > Second',
            title: 'Second',
            content: longB,
          },
        ],
      },
      // 200 字符约 88 token，100 只够装下第一节。
      config: { 'retrieval.broadBudgetTokens': 100 },
    });

    const { results, debug } = await service.retrieveDetailed(
      'ano ang rules ng platform?',
    );

    expect(results).toHaveLength(1);
    expect(debug.broad?.includedSections).toEqual(['Platform Rules > First']);
    expect(debug.broad?.omittedSections).toEqual(['Platform Rules > Second']);
    expect(results[0].content).toContain('A'.repeat(200));
    // 被省略的章节正文一个字都不能出现。
    expect(results[0].content).not.toContain('REASON TABLE CONTENT');
    expect(results[0].content).toContain('[omitted: Platform Rules > Second]');
  });
});

describe('RagRetrievalService 长文档章节扩展', () => {
  const chunk = (
    id: string,
    score: number,
    extra: Record<string, unknown> = {},
  ) => ({
    chunkId: `c-${id}`,
    chunkIndex: 0,
    content: `content-${id}`,
    documentId: 'doc-a',
    title: '订单问题',
    domain: 'order',
    docId: 'doc-a',
    keywords: [],
    priority: 'P0',
    contentType: 'policy',
    score,
    ...extra,
  });

  const section = (
    id: string,
    index: number,
    title: string,
    content: string,
    summary: string | null = null,
  ) => ({
    id,
    documentId: 'doc-a',
    documentVersion: 1,
    sectionIndex: index,
    headingPath: `订单 > ${title}`,
    title,
    summary,
    content,
  });

  const semanticRow = (
    id: string,
    index: number,
    title: string,
    content: string,
    similarity: number,
  ) => ({
    id,
    document_id: 'doc-a',
    section_index: index,
    heading_path: `订单 > ${title}`,
    title,
    content,
    similarity,
  });

  const build = (opts?: {
    chunks?: any[];
    sections?: any[];
    sectionRows?: (() => Promise<any[]>) | any[];
    semanticRows?: any[];
    config?: Record<string, unknown>;
  }) => {
    const sections = opts?.sections ?? [];
    const prisma = {
      $queryRawUnsafe: jest
        .fn()
        .mockImplementation(async () => opts?.semanticRows ?? []),
      knowledgeDocument: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'doc-a', activeVersion: 1 }]),
      },
      documentSection: {
        findMany: jest.fn().mockImplementation(async (args: any) => {
          const where = args?.where ?? {};
          if (where.id?.in) {
            const ids = where.id.in as string[];
            return sections
              .filter((row) => ids.includes(row.id))
              .map((row) => ({ id: row.id, content: row.content }));
          }
          if (typeof opts?.sectionRows === 'function') {
            return opts.sectionRows();
          }
          if (Array.isArray(opts?.sectionRows)) return opts.sectionRows;
          return sections;
        }),
      },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1]),
      rerank: jest.fn().mockResolvedValue([]),
    };
    const meilisearchService = {
      searchChunks: jest.fn().mockResolvedValue([]),
      isAvailable: true,
    };
    const config = opts?.config ?? {};
    setAiConfigRuntime({
      getEntrySync: (key: string) =>
        key in config ? ({ value: config[key] } as any) : undefined,
    });
    const service = new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      { get: jest.fn().mockReturnValue(undefined) } as any,
    );
    jest.spyOn(service as any, 'vectorSearch').mockResolvedValue(
      opts?.chunks ?? [
        chunk('c1', 0.9, {
          sectionId: 's1',
          sectionIndex: 0,
          headingPath: '订单 > 收到错误商品',
        }),
      ],
    );
    return { service, prisma, aiService };
  };

  afterEach(() => {
    setAiConfigRuntime(null);
  });

  it('配置默认：扩展开启，单文档预算 800 token，语义扩选开启', () => {
    const { service } = build();
    expect((service as any).sectionExpansionEnabled()).toBe(true);
    expect((service as any).sectionExpansionMaxTokens()).toBe(800);
    expect((service as any).sectionExpansionSemanticEnabled()).toBe(true);
    expect((service as any).sectionExpansionSemanticThreshold()).toBe(0.45);
    expect((service as any).sectionExpansionSemanticSectionMaxTokens()).toBe(
      700,
    );
    expect((service as any).sectionExpansionSemanticDocMaxTokens()).toBe(2000);
    expect((service as any).sectionExpansionSemanticTotalMaxTokens()).toBe(
      2500,
    );
  });

  it('语义扩选：按摘要向量补回未命中整节并标记直通', async () => {
    const { service, aiService, prisma } = build({
      semanticRows: [
        semanticRow('s1', 0, '收到错误商品', '错货处理流程', 0.9),
        semanticRow('s2', 1, '退款时效', '退货审核 24 小时内完成', 0.7),
        semanticRow('s3', 2, '配送说明', '配送范围仅限本地', 0.1),
      ],
    });

    const { results, debug } = await service.retrieveDetailed('退款时效', {
      topK: 2,
    });

    expect(aiService.generateEmbedding).toHaveBeenCalledWith(
      '退款时效',
      expect.objectContaining({ task: 'retrieval.query' }),
    );
    expect(prisma.$queryRawUnsafe).toHaveBeenCalled();
    expect(results[0].content).toContain('### 退款时效');
    expect(results[0].content).toContain('退货审核 24 小时内完成');
    expect(results[0].content).not.toContain('配送范围仅限本地');
    expect(results[0].preassembled).toBe(true);
    expect(results[0].includedSections).toEqual(['订单 > 退款时效']);
    expect(results[0].contentSections).toEqual([
      {
        headingPath: '订单 > 收到错误商品',
        content: 'content-c1',
        complete: false,
        chunkIds: ['c-c1'],
      },
      {
        headingPath: '订单 > 退款时效',
        content: '### 退款时效\n退货审核 24 小时内完成',
        complete: true,
      },
    ]);
    expect(debug.sectionExpansion).toEqual([
      {
        docId: 'doc-a',
        included: ['订单 > 退款时效'],
        omitted: [],
        strategy: 'semantic',
      },
    ]);
  });

  it('语义扩选复用召回阶段的查询向量：原问句只生成一次 embedding', async () => {
    const { service, aiService, prisma } = build({
      chunks: [
        chunk('c1', 0.9, {
          sectionId: 's1',
          sectionIndex: 0,
          headingPath: '订单 > 收到错误商品',
        }),
      ],
      sections: [section('s1', 0, '收到错误商品', '错货处理流程')],
      semanticRows: [
        semanticRow('s2', 1, '退款时效', '退货审核 24 小时内完成', 0.7),
      ],
    });
    // 走真实 vectorSearch，验证召回阶段生成的查询向量被语义扩选复用。
    (service as any).vectorSearch.mockRestore();
    prisma.$queryRawUnsafe.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM document_chunks')) {
        return [
          {
            chunk_id: 'c-c1',
            chunk_index: 0,
            content: 'content-c1',
            section_id: 's1',
            section_index: 0,
            heading_path: '订单 > 收到错误商品',
            char_start: 0,
            char_end: 10,
            document_id: 'doc-a',
            title: '订单问题',
            domain: 'order',
            doc_id: 'doc-a',
            keywords: [],
            priority: 'P0',
            content_type: 'policy',
            similarity: 0.9,
          },
        ];
      }
      if (sql.includes('FROM document_sections')) {
        return [
          {
            id: 's2',
            document_id: 'doc-a',
            section_index: 1,
            heading_path: '订单 > 退款时效',
            title: '退款时效',
            content: '退货审核 24 小时内完成',
            similarity: 0.7,
          },
        ];
      }
      return [];
    });

    const { results } = await service.retrieveDetailed('退款时效', {
      topK: 2,
      useRerank: false,
      queryVariants: ['refund timing'],
    });

    // 原问句与变体各生成一次向量；语义扩选复用原问句向量，不发起第三次远程调用。
    expect(aiService.generateEmbedding).toHaveBeenCalledTimes(2);
    expect(
      aiService.generateEmbedding.mock.calls.map((call: any[]) => call[0]),
    ).toEqual(['退款时效', 'refund timing']);
    expect(results[0].content).toContain('### 退款时效');
  });

  it('语义扩选：命中整节与补入章节合并进入 includedSections', async () => {
    const { service } = build({
      chunks: [
        chunk('c1', 0.9, {
          content: '错货处理流程',
          sectionId: 's1',
          sectionIndex: 0,
          headingPath: '订单 > 收到错误商品',
        }),
      ],
      sections: [section('s1', 0, '收到错误商品', '错货处理流程')],
      semanticRows: [
        semanticRow('s1', 0, '收到错误商品', '错货处理流程', 0.9),
        semanticRow('s2', 1, '退款时效', '退货审核 24 小时内完成', 0.7),
      ],
    });

    const { results } = await service.retrieveDetailed('退款时效', {
      topK: 2,
    });

    expect(results[0].matchedChunkIds).toEqual(['c-c1']);
    expect(results[0].includedSections).toEqual([
      '订单 > 收到错误商品',
      '订单 > 退款时效',
    ]);
  });

  it('语义扩选：低于阈值不补章节，也不回退词面噪声', async () => {
    const { service } = build({
      sections: [
        section('s1', 0, '收到错误商品', '错货处理流程'),
        section('s2', 1, '退款时效', '退款 退款 退款'),
      ],
      semanticRows: [
        semanticRow('s1', 0, '收到错误商品', '错货处理流程', 0.9),
        semanticRow('s2', 1, '退款时效', '退款 退款 退款', 0.2),
      ],
    });

    const { results, debug } = await service.retrieveDetailed('退款时效', {
      topK: 2,
    });

    expect(results[0].content).not.toContain('### 退款时效');
    expect(results[0].preassembled).toBeUndefined();
    expect(debug.sectionExpansion).toEqual([]);
  });

  it('语义扩选失败：embedding 不可用时回退词面扩展', async () => {
    const { service, aiService } = build({
      sections: [
        section('s1', 0, '收到错误商品', '错货处理流程'),
        section('s2', 1, '退款时效', '退货审核 24 小时内完成'),
      ],
    });
    aiService.generateEmbedding.mockResolvedValue(null);

    const { results, debug } = await service.retrieveDetailed('退款时效', {
      topK: 2,
    });

    expect(results[0].content).toContain('### 退款时效');
    expect(results[0].preassembled).toBeUndefined();
    expect(results[0].includedSections).toEqual([
      '订单 > 收到错误商品',
      '订单 > 退款时效',
    ]);
    expect(debug.sectionExpansion?.[0].strategy).toBeUndefined();
  });

  it('语义扩选失败：摘要相似度查询异常时回退词面扩展', async () => {
    const { service, prisma } = build({
      sections: [
        section('s1', 0, '收到错误商品', '错货处理流程'),
        section('s2', 1, '退款时效', '退货审核 24 小时内完成'),
      ],
    });
    prisma.$queryRawUnsafe.mockRejectedValue(new Error('vector query down'));

    const { results } = await service.retrieveDetailed('退款时效', {
      topK: 2,
    });

    expect(results[0].content).toContain('### 退款时效');
    expect(results[0].preassembled).toBeUndefined();
  });

  it('语义扩选：超单节上限整节省略并记录，命中节不重复', async () => {
    const longContent = '很长的章节'.repeat(20);
    const { service } = build({
      semanticRows: [
        semanticRow('s1', 0, '收到错误商品', '错货处理流程', 0.9),
        semanticRow('s2', 1, '退款到账', longContent, 0.8),
        semanticRow('s3', 2, '退款时效', '退货审核 24 小时内完成', 0.7),
      ],
      config: {
        'retrieval.sectionExpansion.semanticSectionMaxTokens': 20,
      },
    });

    const { results, debug } = await service.retrieveDetailed('退款', {
      topK: 2,
    });

    expect(results[0].content).toContain('### 退款时效');
    expect(results[0].content).not.toContain(longContent);
    expect(debug.sectionExpansion).toEqual([
      {
        docId: 'doc-a',
        included: ['订单 > 退款时效'],
        omitted: ['订单 > 退款到账'],
        strategy: 'semantic',
      },
    ]);
  });

  it('语义扩选：原文已超总预算仍可补入符合条件的未命中章节', async () => {
    const longOriginal = '原文内容'.repeat(1000);
    const { service } = build({
      chunks: [chunk('c1', 0.9, { content: longOriginal })],
      sections: [section('s2', 1, '退款时效', '退货审核 24 小时内完成')],
      semanticRows: [
        semanticRow('s2', 1, '退款时效', '退货审核 24 小时内完成', 0.7),
      ],
      config: {
        'retrieval.sectionExpansion.semanticDocMaxTokens': 10000,
      },
    });

    const { results, debug } = await service.retrieveDetailed('退款时效', {
      topK: 2,
    });

    expect(results[0].content).toContain('### 退款时效');
    expect(results[0].preassembled).toBe(true);
    expect(debug.sectionExpansion).toEqual([
      {
        docId: 'doc-a',
        included: ['订单 > 退款时效'],
        omitted: [],
        strategy: 'semantic',
      },
    ]);
  });

  it('语义扩选：新增章节合计超总预算 → 保留先装入章节，后续整节省略并记录', async () => {
    const block = '退款时效说明'.repeat(10);
    const oneBlockTokens = safeEstimateText(
      `\n\n### 退款时效\n${block}`,
    ).tokens;
    const { service } = build({
      sections: [
        section('s2', 1, '退款时效', block),
        section('s3', 2, '退款到账', block),
      ],
      semanticRows: [
        semanticRow('s2', 1, '退款时效', block, 0.8),
        semanticRow('s3', 2, '退款到账', block, 0.7),
      ],
      config: {
        'retrieval.sectionExpansion.semanticTotalMaxTokens':
          oneBlockTokens + Math.floor(oneBlockTokens / 2),
      },
    });

    const { results, debug } = await service.retrieveDetailed('退款', {
      topK: 2,
    });

    expect(results[0].content).toContain('### 退款时效');
    expect(results[0].content).not.toContain('### 退款到账');
    expect(debug.sectionExpansion).toEqual([
      {
        docId: 'doc-a',
        included: ['订单 > 退款时效'],
        omitted: ['订单 > 退款到账'],
        strategy: 'semantic',
      },
    ]);
  });

  it('语义扩选：原文加新增超单文档上限 → 整节省略并输出 omitted', async () => {
    const { service } = build({
      chunks: [chunk('c1', 0.9, { content: '原文内容'.repeat(50) })],
      sections: [section('s2', 1, '退款时效', '退货审核 24 小时内完成')],
      semanticRows: [
        semanticRow('s2', 1, '退款时效', '退货审核 24 小时内完成', 0.7),
      ],
      config: {
        'retrieval.sectionExpansion.semanticDocMaxTokens': 20,
      },
    });

    const { results, debug } = await service.retrieveDetailed('退款', {
      topK: 2,
    });

    expect(results[0].content).not.toContain('### 退款时效');
    expect(results[0].preassembled).toBeUndefined();
    expect(results[0].includedSections).toBeUndefined();
    expect(debug.sectionExpansion).toEqual([
      {
        docId: 'doc-a',
        included: [],
        omitted: ['订单 > 退款时效'],
        strategy: 'semantic',
      },
    ]);
  });

  it('关闭语义扩选 → 回退旧词面扩展', async () => {
    const { service, aiService } = build({
      sections: [
        section('s1', 0, '收到错误商品', '错货处理流程'),
        section('s2', 1, '退款时效', '退货审核 24 小时内完成'),
      ],
      semanticRows: [
        semanticRow('s1', 0, '收到错误商品', '错货处理流程', 0.9),
        semanticRow('s2', 1, '退款时效', '退货审核 24 小时内完成', 0.7),
      ],
      config: { 'retrieval.sectionExpansion.semanticEnabled': false },
    });

    const { results, debug } = await service.retrieveDetailed('退款时效', {
      topK: 2,
    });

    expect(aiService.generateEmbedding).not.toHaveBeenCalled();
    expect(results[0].content).toContain('### 退款时效');
    expect(debug.sectionExpansion?.[0].strategy).toBeUndefined();
  });

  it('长文档命中 1 节 → 补充相关未命中节，命中节不重复', async () => {
    const { service } = build({
      sections: [
        section('s1', 0, '收到错误商品', '错货处理流程'),
        section('s2', 1, '退款时效', '退货审核 24 小时内完成'),
        section('s3', 2, '配送说明', '配送范围仅限本地'),
      ],
    });

    const { results, debug } = await service.retrieveDetailed('退款时效', {
      topK: 2,
    });

    expect(results).toHaveLength(1);
    expect(results[0].content).toContain('### 退款时效');
    expect(results[0].content).toContain('退货审核 24 小时内完成');
    // 命中节已在归并内容里，不能以扩展形式重复出现。
    expect(results[0].content).not.toContain('### 收到错误商品');
    expect(debug.sectionExpansion).toEqual([
      {
        docId: 'doc-a',
        included: ['订单 > 退款时效'],
        omitted: [],
      },
    ]);
  });

  it('补充超出单文档预算 → 整节省略并记录', async () => {
    const { service } = build({
      sections: [
        section('s1', 0, '收到错误商品', '错货处理流程'),
        section('s2', 1, '退款时效', '退款审核'),
        section('s3', 2, '退款到账', '退款'.repeat(100)),
      ],
      config: { 'retrieval.sectionExpansion.maxTokens': 30 },
    });

    const { results, debug } = await service.retrieveDetailed('退款', {
      topK: 2,
    });

    expect(results[0].content).toContain('退款审核');
    expect(results[0].content).not.toContain('退款'.repeat(100));
    expect(debug.sectionExpansion?.[0].omitted).toContain('订单 > 退款到账');
  });

  it('全部章节已命中 → 不增加内容', async () => {
    const { service } = build({
      sections: [section('s1', 0, '退款时效', '退款审核 24 小时内完成')],
    });

    const { results, debug } = await service.retrieveDetailed('退款时效', {
      topK: 2,
    });

    expect(results[0].content).not.toContain('###');
    expect(debug.sectionExpansion).toEqual([]);
  });

  it('章节读取失败 → 退回仅命中章节，不报错', async () => {
    const { service } = build({
      sections: [section('s1', 0, '收到错误商品', '错货处理流程')],
      sectionRows: () => Promise.reject(new Error('db down')),
    });

    const { results, debug } = await service.retrieveDetailed('退款时效', {
      topK: 2,
    });

    expect(results[0].content).toBe('错货处理流程');
    expect(debug.sectionExpansion).toEqual([]);
  });

  it('章节 delegate 缺失 → 退回仅命中章节', async () => {
    const { service, prisma } = build({
      sections: [section('s1', 0, '收到错误商品', '错货处理流程')],
    });
    delete (prisma as any).documentSection;

    const { results, debug } = await service.retrieveDetailed('退款时效', {
      topK: 2,
    });

    // delegate 缺失时，归并层的章节还原也一并退化为 chunk 原样拼接；
    // 扩展层不得在这种退化结果上再补任何内容。
    expect(results[0].content).toBe('content-c1');
    expect(debug.sectionExpansion).toEqual([]);
  });

  it('关闭开关 → 扩展完全 no-op', async () => {
    const { service } = build({
      sections: [
        section('s1', 0, '收到错误商品', '错货处理流程'),
        section('s2', 1, '退款时效', '退货审核 24 小时内完成'),
      ],
      config: { 'retrieval.sectionExpansion.enabled': false },
    });

    const { results, debug } = await service.retrieveDetailed('退款时效', {
      topK: 2,
    });

    expect(results[0].content).not.toContain('### 退款时效');
    expect(debug.sectionExpansion).toEqual([]);
  });

  it('英文改写变体 + 词形归一 + 正文匹配 → 找回 Shipping Timeline / Shipping Partners', async () => {
    const { service } = build({
      chunks: [
        chunk('c1', 0.9, {
          documentId: 'doc-shipping',
          docId: 'shipping-policy',
          title: 'Shipping Policy',
          sectionId: 's1',
          sectionIndex: 1,
          headingPath: 'Shipping Policy > Tracking',
          content: '发货后可在订单页查看追踪号',
        }),
      ],
      sections: [
        {
          ...section(
            's1',
            1,
            'Tracking',
            '发货后可在订单页查看追踪号',
            '发货后追踪号',
          ),
          documentId: 'doc-shipping',
          headingPath: 'Shipping Policy > Tracking',
        },
        {
          ...section(
            's0',
            0,
            'Shipping Timeline',
            'Orders are shipped within 1-2 business days.',
            '标准订单处理需1-2个工作日',
          ),
          documentId: 'doc-shipping',
          headingPath: 'Shipping Policy > Shipping Timeline',
        },
        {
          ...section(
            's2',
            2,
            'Shipping Partners',
            'We ship via J&T Express and LBC.',
            '订单发货后由 J&T / LBC 配送',
          ),
          documentId: 'doc-shipping',
          headingPath: 'Shipping Policy > Shipping Partners',
        },
        {
          ...section(
            's3',
            3,
            'Processing Schedule',
            'Orders are shipped within 1-2 business days.',
            null,
          ),
          documentId: 'doc-shipping',
          headingPath: 'Shipping Policy > Processing Schedule',
        },
      ],
    });
    // build() 默认把 documentSection 查文档绑定在 doc-a，这里改为多文档兼容。
    (service as any).prisma.knowledgeDocument.findMany.mockResolvedValue([
      { id: 'doc-shipping', activeVersion: 1 },
    ]);

    const { results, debug } = await service.retrieveDetailed(
      '这个订单什么时候发货？',
      {
        topK: 2,
        queryVariants: ['When will this order be shipped?'],
      },
    );

    const entry = debug.sectionExpansion?.[0];
    expect(entry?.included).toEqual(
      expect.arrayContaining([
        'Shipping Policy > Shipping Timeline',
        'Shipping Policy > Shipping Partners',
        'Shipping Policy > Processing Schedule',
      ]),
    );
    expect(results[0].content).toContain('### Shipping Timeline');
    expect(results[0].content).toContain('### Shipping Partners');
    expect(results[0].content).not.toContain('### Tracking');
  });

  it('正文单个非标题命中仍补回 Shipping Timeline（宿务/几天问句）', async () => {
    const shippingSections = [
      {
        ...section(
          'timeline',
          0,
          'Shipping Timeline',
          '| Order Type | Processing Time | Shipping Time (Metro Manila) | Shipping Time (Provincial) |\n|:-----------|:----------------|:----------------------------|:---------------------------|\n| Standard | 1-2 business days | 2-4 business days | 5-8 business days |',
          '标准订单处理需1-2个工作日，大马尼拉配送2-4个工作日，外省5-8个工作日。',
        ),
        documentId: 'doc-shipping',
        headingPath: 'Shipping Policy > Shipping Timeline',
      },
      {
        ...section(
          'partners',
          2,
          'Shipping Partners',
          '- **J&T Express** — Standard delivery (nationwide)\n- **2GO** — Palawan, Visayas, Mindanao remote areas',
          '配送合作伙伴包括：J&T Express负责全国标准配送，2GO负责巴拉望、米沙鄢和棉兰老偏远地区。',
        ),
        documentId: 'doc-shipping',
        headingPath: 'Shipping Policy > Shipping Partners',
      },
      {
        ...section(
          'tracking',
          4,
          'Tracking',
          '- Tracking number will be sent via **SMS** and **email** once shipped.\n- If no tracking update for **7 days**, contact our support team.',
          '发货后追踪号将通过短信和邮件发送；若7天内无追踪更新，请联系客服团队。',
        ),
        documentId: 'doc-shipping',
        headingPath: 'Shipping Policy > Tracking',
      },
    ];
    const { service } = build({
      chunks: [
        chunk('c1', 0.9, {
          documentId: 'doc-shipping',
          docId: 'shipping-policy',
          title: 'Shipping Policy',
          sectionId: 'tracking',
          sectionIndex: 4,
          headingPath: 'Shipping Policy > Tracking',
          content:
            '- Tracking number will be sent via **SMS** and **email** once shipped.\n- If no tracking update for **7 days**, contact our support team.',
        }),
      ],
      sections: shippingSections,
    });
    (service as any).prisma.knowledgeDocument.findMany.mockResolvedValue([
      { id: 'doc-shipping', activeVersion: 1 },
    ]);

    const { results, debug } = await service.retrieveDetailed(
      '能送到宿务吗？大概几天？',
      {
        topK: 2,
        queryVariants: ['Can it be delivered to Cebu? About how many days?'],
      },
    );

    const entry = debug.sectionExpansion?.[0];
    expect(entry?.included).toEqual(
      expect.arrayContaining([
        'Shipping Policy > Shipping Timeline',
        'Shipping Policy > Shipping Partners',
      ]),
    );
    expect(results[0].content).toContain('### Shipping Timeline');
    expect(results[0].content).toContain('5-8 business days');
    expect(results[0].content).not.toContain('### Tracking');
  });

  it('文档标题重复词不单独触发章节扩展', async () => {
    const { service } = build({
      chunks: [
        chunk('c1', 0.9, {
          documentId: 'doc-wd',
          docId: 'withdrawal-guide',
          title: 'Withdrawal Guide',
          sectionId: 's2',
          sectionIndex: 2,
          headingPath: 'Withdrawal Guide > Withdrawal Status',
          content: 'Pending audit means waiting for review or processing.',
        }),
      ],
      sections: [
        {
          ...section(
            's2',
            2,
            'Withdrawal Status',
            'Pending audit means waiting for review or processing.',
            'Pending audit 表示等待审核',
          ),
          documentId: 'doc-wd',
          headingPath: 'Withdrawal Guide > Withdrawal Status',
        },
        {
          ...section(
            's0',
            0,
            'Withdrawal Methods',
            'Withdrawal methods are configured in the App.',
            '提现方式在 App 查看',
          ),
          documentId: 'doc-wd',
          headingPath: 'Withdrawal Guide > Withdrawal Methods',
        },
        {
          ...section(
            's1',
            1,
            'Withdrawal Fee and Actual Payout',
            'Each withdrawal channel has its own fee.',
            '每个提现渠道有各自费率',
          ),
          documentId: 'doc-wd',
          headingPath: 'Withdrawal Guide > Withdrawal Fee and Actual Payout',
        },
      ],
    });
    (service as any).prisma.knowledgeDocument.findMany.mockResolvedValue([
      { id: 'doc-wd', activeVersion: 1 },
    ]);

    const { results, debug } = await service.retrieveDetailed(
      'bakit pending ang withdrawal ko?',
      {
        topK: 2,
        queryVariants: ['why is my withdrawal pending?'],
      },
    );

    expect(debug.sectionExpansion).toEqual([]);
    expect(results[0].content).not.toContain('###');
  });

  it('仅命中单个泛化摘要词不触发章节扩展', async () => {
    const { service } = build({
      chunks: [
        chunk('c1', 0.9, {
          documentId: 'doc-support',
          docId: 'contact-support',
          title: 'Contact Support',
          sectionId: 's0',
          sectionIndex: 0,
          headingPath: 'Contact Support > How to Reach Us',
          content: 'In-App Chat is available 24/7.',
        }),
      ],
      sections: [
        {
          ...section(
            's0',
            0,
            'How to Reach Us',
            'In-App Chat is available 24/7.',
            '客服渠道包括应用内聊天',
          ),
          documentId: 'doc-support',
          headingPath: 'Contact Support > How to Reach Us',
        },
        {
          ...section(
            's1',
            1,
            'What to Prepare',
            'When contacting support, please have the following ready: order number.',
            '联系客服前需准备：订单号、付款凭证',
          ),
          documentId: 'doc-support',
          headingPath: 'Contact Support > What to Prepare',
        },
      ],
    });
    (service as any).prisma.knowledgeDocument.findMany.mockResolvedValue([
      { id: 'doc-support', activeVersion: 1 },
    ]);

    const { results, debug } = await service.retrieveDetailed(
      'KYC 需要准备什么证件？',
      {
        topK: 2,
        queryVariants: ['What documents are needed for KYC?'],
      },
    );

    expect(debug.sectionExpansion).toEqual([]);
    expect(results[0].content).not.toContain('###');
  });
});

describe('RagRetrievalService 关键词保底入选', () => {
  const chunk = (
    id: string,
    score: number,
    extra: Record<string, unknown> = {},
  ) => ({
    chunkId: `c-${id}`,
    chunkIndex: 0,
    content: `content-${id}`,
    documentId: `doc-${id}`,
    title: `Service ${id}`,
    domain: 'order',
    docId: `doc-${id}`,
    keywords: [],
    priority: 'P0',
    contentType: 'policy',
    score,
    ...extra,
  });

  const build = (
    chunks: any[],
    scores: number[],
    config: Record<string, unknown> = {},
  ) => {
    const prisma = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      knowledgeDocument: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const aiService = {
      generateEmbedding: jest.fn().mockResolvedValue([0.1]),
      rerank: jest.fn().mockImplementation(async () =>
        scores.map((relevance_score, index) => ({
          index,
          relevance_score,
        })),
      ),
    };
    const meilisearchService = {
      searchChunks: jest.fn().mockResolvedValue([]),
      isAvailable: true,
    };
    setAiConfigRuntime({
      getEntrySync: (key: string) =>
        key in config ? ({ value: config[key] } as any) : undefined,
    });
    const service = new RagRetrievalService(
      prisma as any,
      aiService as any,
      meilisearchService as any,
      { get: jest.fn().mockReturnValue(undefined) } as any,
    );
    jest.spyOn(service as any, 'vectorSearch').mockResolvedValue(chunks);
    return { service, aiService };
  };

  // shipping-policy 排第 12 名：前 11 篇分数更高，最后 1 篇更低。
  // 其中两篇也命中泛词 order，用于验证词项区分度优先于列表顺序。
  const pool = () => [
    ...Array.from({ length: 11 }, (_, i) =>
      i === 3 || i === 4
        ? chunk(String(i), 0.9 - i * 0.01, {
            title: 'Order Management',
            keywords: ['order', '订单'],
          })
        : chunk(String(i), 0.9 - i * 0.01),
    ),
    chunk('lowest', 0.1),
    chunk('shipping', 0.9, {
      documentId: 'doc-shipping',
      docId: 'shipping-policy',
      title: 'Shipping Policy',
      keywords: ['shipping', 'delivery', 'shipping time', '发货'],
    }),
  ];
  const scores = () => [
    0.5, 0.4, 0.3, 0.2, 0.1, 0.0, -0.01, -0.02, -0.03, -0.04, -0.05, -0.09,
    -0.084,
  ];

  afterEach(() => {
    setAiConfigRuntime(null);
  });

  it('rerank 后第 12 名但关键词命中 → 保底入选并记录 selection 调试信息', async () => {
    const { service } = build(pool(), scores());

    const { results, debug } = await service.retrieveDetailed(
      'When will this order be shipped?',
      { topK: 3 },
    );

    expect(results).toHaveLength(4);
    expect(results.map((r) => r.docId)).toContain('shipping-policy');
    expect(debug.selection).toEqual({
      topK: 3,
      candidates: 13,
      guaranteed: [
        {
          docId: 'shipping-policy',
          matchedTokens: ['ship'],
          source: 'keyword',
        },
      ],
      nearTie: [],
      dropped: 9,
    });
  });

  it('topK 已有词面锚点时不再额外补入：避免次要文档挤占 turn 预算', async () => {
    const chunks = pool().map((doc, index) =>
      index === 0
        ? chunk('0', 0.9, {
            title: 'Order Management',
            keywords: ['order', '订单'],
          })
        : doc,
    );
    const { service } = build(chunks, scores());

    const { results, debug } = await service.retrieveDetailed(
      'When will this order be shipped?',
      { topK: 3 },
    );

    expect(results).toHaveLength(3);
    expect(results.map((r) => r.docId)).not.toContain('shipping-policy');
    expect(debug.selection).toEqual({
      topK: 3,
      candidates: 13,
      guaranteed: [],
      nearTie: [],
      dropped: 10,
    });
  });

  it('第 k+1 名与第 k 名近似同分 → 近似同分保底入选并记录 selection 调试信息', async () => {
    const chunks = [
      chunk('anchor', 0.9, {
        documentId: 'doc-shipping',
        docId: 'shipping-policy',
        title: 'Shipping Policy',
        keywords: ['shipping', '发货'],
      }),
      chunk('second', 0.8),
      chunk('third', 0.7),
      chunk('near', 0.6, {
        documentId: 'doc-troubleshooting',
        docId: 'order-troubleshooting',
        title: 'Order Troubleshooting',
      }),
      chunk('far', 0.2),
    ];
    const { service } = build(chunks, [0.5, 0.4, 0.3, 0.28, 0.1]);

    const { results, debug } = await service.retrieveDetailed(
      'When will this order be shipped?',
      { topK: 3 },
    );

    expect(results.map((r) => r.docId)).toEqual([
      'shipping-policy',
      'doc-second',
      'doc-third',
      'order-troubleshooting',
    ]);
    expect(debug.selection).toEqual({
      topK: 3,
      candidates: 5,
      guaranteed: [],
      nearTie: [
        {
          docId: 'order-troubleshooting',
          score: 0.28,
          boundaryScore: 0.3,
        },
      ],
      dropped: 1,
    });
  });

  it('第 k+1 名低于近似同分容差 → 不补入', async () => {
    const chunks = [
      chunk('anchor', 0.9, {
        documentId: 'doc-shipping',
        docId: 'shipping-policy',
        title: 'Shipping Policy',
        keywords: ['shipping', '发货'],
      }),
      chunk('second', 0.8),
      chunk('third', 0.7),
      chunk('far', 0.2, {
        documentId: 'doc-troubleshooting',
        docId: 'order-troubleshooting',
      }),
    ];
    const { service } = build(chunks, [0.5, 0.4, 0.3, 0.26]);

    const { results, debug } = await service.retrieveDetailed(
      'When will this order be shipped?',
      { topK: 3 },
    );

    expect(results.map((r) => r.docId)).toEqual([
      'shipping-policy',
      'doc-second',
      'doc-third',
    ]);
    expect(debug.selection).toEqual({
      topK: 3,
      candidates: 4,
      guaranteed: [],
      nearTie: [],
      dropped: 1,
    });
  });

  it('原问句 + 改写变体合并匹配：罕见词与多词命中压过泛词与 return shipping', async () => {
    const chunks = pool().map((doc, index) =>
      index === 5
        ? chunk('5', 0.85, {
            documentId: 'doc-return',
            docId: 'return-shipping-faq',
            title: 'Return Shipping FAQ',
            keywords: ['return shipping', 'return fee'],
          })
        : doc,
    );
    const { service } = build(chunks, scores());

    const { results, debug } = await service.retrieveDetailed(
      '这个订单什么时候发货？',
      {
        topK: 3,
        queryVariants: ['When will this order be shipped?'],
      },
    );

    expect(results).toHaveLength(4);
    expect(results.map((r) => r.docId)).toContain('shipping-policy');
    expect(debug.selection?.guaranteed).toHaveLength(1);
    expect(debug.selection?.guaranteed[0]).toMatchObject({
      docId: 'shipping-policy',
      source: 'keyword',
    });
    expect(debug.selection?.guaranteed[0].matchedTokens).toEqual(
      expect.arrayContaining(['发货', 'ship']),
    );
  });

  it('相关性门卫整体拒绝时保底不生效', async () => {
    const { service } = build(
      pool(),
      Array.from({ length: 13 }, () => 0.01),
    );

    const { results, debug } = await service.retrieveDetailed(
      'When will this order be shipped?',
      { topK: 3 },
    );

    expect(results).toEqual([]);
    expect(debug.selection).toEqual({
      topK: 3,
      candidates: 0,
      guaranteed: [],
      nearTie: [],
      dropped: 0,
    });
  });

  it('关闭关键词保底开关 → 回到纯 topK 截断', async () => {
    const { service } = build(pool(), scores(), {
      'retrieval.lexicalGuarantee.enabled': false,
    });

    const { results, debug } = await service.retrieveDetailed(
      'When will this order be shipped?',
      { topK: 3 },
    );

    expect(results).toHaveLength(3);
    expect(results.map((r) => r.docId)).not.toContain('shipping-policy');
    expect(debug.selection?.guaranteed).toEqual([]);
    expect(debug.selection?.nearTie).toEqual([]);
  });
});
