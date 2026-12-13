// meilisearch 是 ESM 包，jest 默认不转译 node_modules。这里只测本服务的逻辑，
// 用 class 占位替掉真实客户端，避免 import 阶段就炸。
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));

import { MeilisearchService } from './meilisearch.service';

/**
 * 缺陷 B：知识库更新时 PG 的 chunk 被删了，但 Meili 里旧版本的条目没人删。
 * 结果是 BM25 层永远能命中旧内容——文档改得越多，旧内容堆得越厚。
 *
 * deleteChunksByDocument 是唯一出口：按 documentId 一次性删掉该文档在
 * Meili 的全部条目，不依赖 PG 里还查不查得到旧 chunk id。
 */
describe('MeilisearchService.deleteChunksByDocument（缺陷 B）', () => {
  /** 用 mock 替代 ConfigService 与私有 client，不启 Nest 容器 */
  const makeService = (client: any) => {
    const service = new MeilisearchService({
      get: jest.fn().mockReturnValue(undefined),
    } as any);
    (service as any).client = client;
    return service;
  };

  it('按 documentId 过滤删除该文档在 Meili 的全部 chunk，并等任务完成', async () => {
    const deleteDocuments = jest.fn().mockResolvedValue({ taskUid: 1 });
    const waitForTask = jest.fn().mockResolvedValue({});
    const service = makeService({
      index: () => ({ deleteDocuments }),
      tasks: { waitForTask },
    });

    await expect(service.deleteChunksByDocument('doc_1')).resolves.toBe(true);

    expect(deleteDocuments).toHaveBeenCalledWith({
      filter: 'documentId = "doc_1"',
    });
    // 删除是异步任务：不等完成就返回，检索仍可能命中残留条目。
    expect(waitForTask).toHaveBeenCalledWith(1);
  });

  it('Meili 删除失败时抛错，不静默留孤儿', async () => {
    const deleteDocuments = jest
      .fn()
      .mockRejectedValue(new Error('meili down'));
    const service = makeService({ index: () => ({ deleteDocuments }) });

    await expect(service.deleteChunksByDocument('doc_1')).rejects.toThrow(
      'meili down',
    );
  });

  it('client 不可用（本地未部署 Meili）时返回 false，调用方可据此跳过', async () => {
    const service = makeService(null);

    await expect(service.deleteChunksByDocument('doc_1')).resolves.toBe(false);
  });
});

describe('MeilisearchService.deleteChunkVersion', () => {
  const makeService = (client: any) => {
    const service = new MeilisearchService({
      get: jest.fn().mockReturnValue(undefined),
    } as any);
    (service as any).client = client;
    return service;
  };

  it('client 不可用时抛错，避免旧 id 条目继续被 BM25 命中', async () => {
    const service = makeService(null);

    await expect(service.deleteChunkVersion('doc_1', 3)).rejects.toThrow(
      'Meilisearch client unavailable',
    );
  });
});

/**
 * 缺陷 A：indexChunk 的 catch 只打 warn 不抛，失败也照样 successCount++，
 * 于是 processStatus 被标成 indexed——但 Meili 里根本没这条内容。
 *
 * 另外 addDocuments 返回的是 taskUid，Meilisearch 异步建索引，
 * 提交成功 ≠ 已经能被搜到。要真就绪必须 waitForTask。
 */
describe('MeilisearchService.indexChunk（缺陷 A）', () => {
  const makeService = (client: any) => {
    const service = new MeilisearchService({
      get: jest.fn().mockReturnValue(undefined),
    } as any);
    (service as any).client = client;
    return service;
  };

  const chunkData = () => ({
    chunkId: 'chunk_1',
    chunkIndex: 0,
    content: '退款 5 个工作日到账',
    documentId: 'doc_1',
    title: '退款政策',
    domain: 'wallet',
    docId: 'refund-policy',
    keywords: ['refund'],
    priority: 'P0',
    contentType: 'policy',
    locale: 'zh',
    isActive: true,
  });

  it('client 不可用时抛错，不能假装索引成功', async () => {
    const service = makeService(null);

    // 静默返回会让 embedSingleChunk 记 successCount++，文档被标 indexed，
    // 而 Meili 里什么都没有——门就撒谎了。
    await expect(service.indexChunk(chunkData())).rejects.toThrow();
  });

  it('索引失败时抛错，交给上层记失败（不能只 warn）', async () => {
    const addDocuments = jest.fn().mockRejectedValue(new Error('meili down'));
    const service = makeService({ index: () => ({ addDocuments }) });

    await expect(service.indexChunk(chunkData())).rejects.toThrow('meili down');
  });

  it('写入版本字段：documentVersion 与 isActiveVersion 必须进索引体', async () => {
    const addDocuments = jest.fn().mockResolvedValue({ taskUid: 7 });
    const service = makeService({
      index: () => ({ addDocuments }),
      tasks: { waitForTask: jest.fn().mockResolvedValue({}) },
    });

    await service.indexChunk({
      ...chunkData(),
      documentVersion: 3,
      isActiveVersion: false,
    });

    const [doc] = addDocuments.mock.calls[0][0];
    expect(doc.documentVersion).toBe(3);
    expect(doc.isActiveVersion).toBe(false);
  });

  it('写入章节字段，供检索按 section 聚合与过滤', async () => {
    const addDocuments = jest.fn().mockResolvedValue({ taskUid: 9 });
    const service = makeService({
      index: () => ({ addDocuments }),
      tasks: { waitForTask: jest.fn().mockResolvedValue({}) },
    });

    await service.indexChunk({
      ...chunkData(),
      sectionId: 'sec_1',
      sectionIndex: 3,
      headingPath: 'Platform Rules > Prohibited Items',
    });

    const [doc] = addDocuments.mock.calls[0][0];
    expect(doc.sectionId).toBe('sec_1');
    expect(doc.sectionIndex).toBe(3);
    expect(doc.headingPath).toBe('Platform Rules > Prohibited Items');
  });

  it('缺省 isActiveVersion = true，保证老调用点写入的条目仍可被检索', async () => {
    const addDocuments = jest.fn().mockResolvedValue({ taskUid: 8 });
    const service = makeService({
      index: () => ({ addDocuments }),
      tasks: { waitForTask: jest.fn().mockResolvedValue({}) },
    });

    await service.indexChunk(chunkData());

    const [doc] = addDocuments.mock.calls[0][0];
    expect(doc.isActiveVersion).toBe(true);
  });

  it('searchChunks 只返回当前对外版本的条目（Task 5）', async () => {
    const search = jest.fn().mockResolvedValue({ hits: [] });
    const service = makeService({ index: () => ({ search }) });

    await service.searchChunks('退款多久到账');

    expect(search.mock.calls[0][1].filter).toEqual(['isActiveVersion = true']);
  });

  it('searchChunks 带 domain 时版本条件与域条件同时生效', async () => {
    const search = jest.fn().mockResolvedValue({ hits: [] });
    const service = makeService({ index: () => ({ search }) });

    await service.searchChunks('退款多久到账', 'wallet');

    expect(search.mock.calls[0][1].filter).toEqual([
      'isActiveVersion = true',
      'domain = "wallet"',
    ]);
  });

  it('searchChunks 搜索标题、关键词、章节路径与正文，并启用排名分与宽松匹配', async () => {
    const search = jest.fn().mockResolvedValue({ hits: [] });
    const service = makeService({ index: () => ({ search }) });

    await service.searchChunks('退货运费谁出');

    const params = search.mock.calls[0][1];
    expect(params.attributesToSearchOn).toEqual([
      'title',
      'keywords',
      'headingPath',
      'content',
    ]);
    expect(params.matchingStrategy).toBe('last');
    expect(params.showRankingScore).toBe(true);
  });

  it('searchChunks 命中映射带出章节字段，缺失时保持 undefined', async () => {
    const search = jest.fn().mockResolvedValue({
      hits: [
        {
          chunkId: 'c1',
          chunkIndex: 0,
          content: 'content',
          documentId: 'd1',
          title: 'Platform Rules',
          domain: 'common',
          docId: 'platform-rules',
          keywords: [],
          priority: 'P0',
          contentType: 'policy',
          sectionId: 'sec_1',
          sectionIndex: 2,
          headingPath: 'Platform Rules > Prohibited Items',
          _rankingScore: 0.9,
        },
        {
          chunkId: 'c2',
          chunkIndex: 1,
          content: 'legacy content',
          documentId: 'd2',
          title: 'Legacy',
          domain: 'common',
          docId: 'legacy',
          keywords: [],
          priority: 'P1',
          contentType: 'faq',
        },
      ],
    });
    const service = makeService({ index: () => ({ search }) });

    const [withSection, legacy] = await service.searchChunks('rules');

    expect(withSection.sectionId).toBe('sec_1');
    expect(withSection.sectionIndex).toBe(2);
    expect(withSection.headingPath).toBe('Platform Rules > Prohibited Items');
    expect(legacy.sectionId).toBeUndefined();
    expect(legacy.headingPath).toBeUndefined();
  });

  it('提交后等索引任务真正完成才返回', async () => {
    const addDocuments = jest.fn().mockResolvedValue({ taskUid: 42 });
    // waitForTask 在 client.tasks 上，不在 index 上（meilisearch@0.59）
    const waitForTask = jest.fn().mockResolvedValue({});
    const service = makeService({
      index: () => ({ addDocuments }),
      tasks: { waitForTask },
    });

    await service.indexChunk(chunkData());

    expect(waitForTask).toHaveBeenCalledWith(42);
  });
});

describe('MeilisearchService.ensureIndex（设置幂等收敛）', () => {
  const makeSettingsClient = () => {
    const updateSettings = jest.fn().mockResolvedValue({ taskUid: 11 });
    const addDocuments = jest.fn();
    const waitForTask = jest.fn().mockResolvedValue({});
    const client = {
      index: () => ({
        getRawInfo: jest.fn().mockResolvedValue({ uid: 'document_chunks' }),
        updateSettings,
        addDocuments,
      }),
      tasks: { waitForTask },
    };
    return { client, updateSettings, addDocuments, waitForTask };
  };

  it('一次写入全部设置，并等任务落地', async () => {
    const { client, updateSettings, waitForTask } = makeSettingsClient();
    const service = new MeilisearchService({
      get: jest.fn().mockReturnValue(undefined),
    } as any);
    (service as any).client = client;

    await (service as any).ensureIndex();

    expect(updateSettings).toHaveBeenCalledTimes(1);
    const settings = updateSettings.mock.calls[0][0];
    expect(settings.searchableAttributes).toEqual([
      'title',
      'keywords',
      'headingPath',
      'content',
    ]);
    expect(settings.synonyms.rules).toContain('patakaran');
    expect(settings.typoTolerance.disableOnNumbers).toBe(true);
    expect(settings).not.toHaveProperty('stopWords');
    expect(waitForTask).toHaveBeenCalledWith(11);
  });

  it('重复初始化不重复建索引、不重复写文档，设置保持一致', async () => {
    const { client, updateSettings, addDocuments } = makeSettingsClient();
    const service = new MeilisearchService({
      get: jest.fn().mockReturnValue(undefined),
    } as any);
    (service as any).client = client;

    await (service as any).ensureIndex();
    await (service as any).ensureIndex();

    // 索引已存在时不再插初始化文档
    expect(addDocuments).not.toHaveBeenCalled();
    // 两次写入内容完全一致（幂等）
    expect(updateSettings).toHaveBeenCalledTimes(2);
    expect(updateSettings.mock.calls[0][0]).toEqual(
      updateSettings.mock.calls[1][0],
    );
  });
});

describe('MeilisearchService.indexIntentExamples（删除必须按 id）', () => {
  const makeService = (index: any) => {
    const service = new MeilisearchService({
      get: jest.fn().mockReturnValue(undefined),
    } as any);
    (service as any).client = { index: () => index };
    return service;
  };

  it('按 domain_i 批量删除旧文档，再写入新文档', async () => {
    const deleteDocuments = jest.fn().mockResolvedValue({ taskUid: 1 });
    const addDocuments = jest.fn().mockResolvedValue({ taskUid: 2 });
    const service = makeService({ deleteDocuments, addDocuments });

    await service.indexIntentExamples('order', ['订单状态', '查物流']);

    // 关键：不能依赖 filterable attribute；必须按固定 id 删除，
    // 否则已删除的句子会留在索引里被 BM25 继续命中
    const ids = deleteDocuments.mock.calls[0][0] as string[];
    expect(ids).toHaveLength(200);
    expect(ids[0]).toBe('order_0');
    expect(ids[199]).toBe('order_199');

    expect(addDocuments).toHaveBeenCalledWith([
      { id: 'order_0', domain: 'order', text: '订单状态' },
      { id: 'order_1', domain: 'order', text: '查物流' },
    ]);
  });

  it('空列表只删除、不写入', async () => {
    const deleteDocuments = jest.fn().mockResolvedValue({ taskUid: 1 });
    const addDocuments = jest.fn().mockResolvedValue({ taskUid: 2 });
    const service = makeService({ deleteDocuments, addDocuments });

    await service.indexIntentExamples('order', []);

    expect(deleteDocuments).toHaveBeenCalled();
    expect(addDocuments).not.toHaveBeenCalled();
  });
});

describe('MeilisearchService.updateChunkMetadata（关键词自动生效）', () => {
  const makeService = (client: any) => {
    const service = new MeilisearchService({
      get: jest.fn().mockReturnValue(undefined),
    } as any);
    (service as any).client = client;
    return service;
  };

  it('按 chunk id 合并 keywords 字段并等待任务完成', async () => {
    const updateDocuments = jest.fn().mockResolvedValue({ taskUid: 7 });
    const waitForTask = jest.fn().mockResolvedValue({});
    const service = makeService({
      index: () => ({ updateDocuments }),
      tasks: { waitForTask },
    });

    await service.updateChunkMetadata(['c1', 'c2'], {
      keywords: ['refund', 'refund window'],
    });

    expect(updateDocuments).toHaveBeenCalledWith([
      { id: 'c1', keywords: ['refund', 'refund window'] },
      { id: 'c2', keywords: ['refund', 'refund window'] },
    ]);
    expect(waitForTask).toHaveBeenCalledWith(7);
  });

  it('Meili 不可用时抛错，让调用方把候选标 FAILED', async () => {
    const service = makeService(null);

    await expect(
      service.updateChunkMetadata(['c1'], { keywords: ['refund'] }),
    ).rejects.toThrow('Meilisearch client unavailable');
  });

  it('空 id 列表直接返回，不调用客户端', async () => {
    const updateDocuments = jest.fn();
    const service = makeService({ index: () => ({ updateDocuments }) });

    await expect(service.updateChunkMetadata([], {})).resolves.toBeUndefined();
    expect(updateDocuments).not.toHaveBeenCalled();
  });
});

describe('MeilisearchService.ensureSectionIndex（章节摘要索引）', () => {
  const makeSettingsClient = (exists: boolean) => {
    const updateSettings = jest.fn().mockResolvedValue({ taskUid: 21 });
    const addDocuments = jest.fn().mockResolvedValue({ taskUid: 20 });
    const deleteDocument = jest.fn().mockResolvedValue({ taskUid: 22 });
    const waitForTask = jest.fn().mockResolvedValue({});
    const client = {
      index: () => ({
        getRawInfo: exists
          ? jest.fn().mockResolvedValue({ uid: 'document_sections' })
          : jest.fn().mockRejectedValue(new Error('not found')),
        updateSettings,
        addDocuments,
        deleteDocument,
      }),
      tasks: { waitForTask },
    };
    return { client, updateSettings, addDocuments, deleteDocument, waitForTask };
  };

  const makeService = (client: any) => {
    const service = new MeilisearchService({
      get: jest.fn().mockReturnValue(undefined),
    } as any);
    (service as any).client = client;
    return service;
  };

  it('searchable 只包含 headingPath / title / summary / keywords', async () => {
    const { client, updateSettings } = makeSettingsClient(true);
    const service = makeService(client);

    await (service as any).ensureSectionIndex();

    expect(updateSettings).toHaveBeenCalledTimes(1);
    const settings = updateSettings.mock.calls[0][0];
    expect(settings.searchableAttributes).toEqual([
      'headingPath',
      'title',
      'summary',
      'keywords',
    ]);
    expect(settings.filterableAttributes).toEqual(
      expect.arrayContaining([
        'domain',
        'documentId',
        'documentVersion',
        'isActiveVersion',
        'sectionIndex',
      ]),
    );
  });

  it('索引不存在时创建一次，重复初始化不重复建索引', async () => {
    const { client, addDocuments, deleteDocument, updateSettings } =
      makeSettingsClient(false);
    const service = makeService(client);

    await (service as any).ensureSectionIndex();

    expect(addDocuments).toHaveBeenCalledWith([{ id: '__init__' }]);
    expect(deleteDocument).toHaveBeenCalledWith('__init__');
    expect(updateSettings).toHaveBeenCalledTimes(1);
  });

  it('重复调用写入的 section 设置完全一致（幂等）', async () => {
    const { client, updateSettings } = makeSettingsClient(true);
    const service = makeService(client);

    await (service as any).ensureSectionIndex();
    await (service as any).ensureSectionIndex();

    expect(updateSettings.mock.calls[0][0]).toEqual(
      updateSettings.mock.calls[1][0],
    );
  });
});

describe('MeilisearchService.searchSections / setSectionActiveFlags', () => {
  const makeService = (client: any) => {
    const service = new MeilisearchService({
      get: jest.fn().mockReturnValue(undefined),
    } as any);
    (service as any).client = client;
    return service;
  };

  it('searchSections 只查当前版本并按 rankingScore 映射分数', async () => {
    const search = jest.fn().mockResolvedValue({
      hits: [
        {
          id: 'sec_1',
          sectionId: 'sec_1',
          sectionIndex: 2,
          headingPath: 'Platform Rules > How to Appeal',
          title: 'How to Appeal',
          summary: '7 天内可在帮助中心申诉',
          documentId: 'doc_1',
          documentVersion: 3,
          domain: 'common',
          docId: 'platform-rules',
          keywords: ['appeal'],
          priority: 'P0',
          contentType: 'policy',
          _rankingScore: 0.82,
        },
      ],
    });
    const service = makeService({
      index: () => ({ search }),
      tasks: { waitForTask: jest.fn() },
    });

    const hits = await service.searchSections('ano ang rules ng platform', 'common');

    expect(search).toHaveBeenCalledWith(
      'ano ang rules ng platform',
      expect.objectContaining({
        limit: 20,
        filter: ['isActiveVersion = true', 'domain = "common"'],
        matchingStrategy: 'last',
        showRankingScore: true,
      }),
    );
    expect(hits[0]).toEqual(
      expect.objectContaining({
        sectionId: 'sec_1',
        sectionIndex: 2,
        documentVersion: 3,
        score: 0.82,
      }),
    );
  });

  it('setSectionActiveFlags 用 updateDocuments 并等任务完成', async () => {
    const updateDocuments = jest.fn().mockResolvedValue({ taskUid: 7 });
    const waitForTask = jest.fn().mockResolvedValue({});
    const service = makeService({
      index: () => ({ updateDocuments }),
      tasks: { waitForTask },
    });

    await service.setSectionActiveFlags([
      { sectionId: 'sec_1', isActiveVersion: true },
    ]);

    expect(updateDocuments).toHaveBeenCalledWith([
      { id: 'sec_1', isActiveVersion: true },
    ]);
    expect(waitForTask).toHaveBeenCalledWith(7);
  });

  it('client 不可用时 setSectionActiveFlags 必须抛', async () => {
    const service = makeService(null);
    await expect(
      service.setSectionActiveFlags([{ sectionId: 'sec_1', isActiveVersion: true }]),
    ).rejects.toThrow('Meilisearch client unavailable');
  });
});

describe('MeilisearchService 索引对账读写', () => {
  const makeService = (client: any) => {
    const service = new MeilisearchService({
      get: jest.fn().mockReturnValue(undefined),
    } as any);
    (service as any).client = client;
    return service;
  };

  it('listChunkIdsByVersion 按 documentId + documentVersion 过滤，只取 id', async () => {
    const search = jest.fn().mockResolvedValue({
      hits: [{ id: 'c1' }, { id: 'c2' }],
    });
    const service = makeService({ index: () => ({ search }) });

    await expect(service.listChunkIdsByVersion('doc_1', 4)).resolves.toEqual([
      'c1',
      'c2',
    ]);

    expect(search).toHaveBeenCalledWith('', {
      filter: ['documentId = "doc_1"', 'documentVersion = 4'],
      limit: 1000,
      offset: 0,
      attributesToRetrieve: ['id'],
    });
  });

  it('listSectionIdsByDocument 不带版本条件，用于软删清理', async () => {
    const search = jest.fn().mockResolvedValue({ hits: [{ id: 's1' }] });
    const service = makeService({ index: () => ({ search }) });

    await expect(service.listSectionIdsByDocument('doc_1')).resolves.toEqual([
      's1',
    ]);
    expect(search.mock.calls[0][1].filter).toEqual(['documentId = "doc_1"']);
  });

  it('client 不可用时列表必须抛，不能返回空数组假装没有孤儿', async () => {
    const service = makeService(null);

    await expect(service.listChunkIdsByVersion('doc_1', 1)).rejects.toThrow(
      'Meilisearch client unavailable',
    );
  });

  it('deleteChunksByIds / deleteSectionsByIds 按 id 删除并等任务完成', async () => {
    const deleteDocuments = jest.fn().mockResolvedValue({ taskUid: 9 });
    const waitForTask = jest.fn().mockResolvedValue({});
    const service = makeService({
      index: () => ({ deleteDocuments }),
      tasks: { waitForTask },
    });

    await service.deleteChunksByIds(['c1', 'c2']);
    await service.deleteSectionsByIds(['s1']);

    expect(deleteDocuments).toHaveBeenNthCalledWith(1, ['c1', 'c2']);
    expect(deleteDocuments).toHaveBeenNthCalledWith(2, ['s1']);
    expect(waitForTask).toHaveBeenCalledTimes(2);
  });

  it('空 id 列表直接返回，不调用客户端', async () => {
    const deleteDocuments = jest.fn();
    const service = makeService({ index: () => ({ deleteDocuments }) });

    await service.deleteChunksByIds([]);

    expect(deleteDocuments).not.toHaveBeenCalled();
  });
});
