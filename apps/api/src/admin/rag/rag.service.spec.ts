import { RagService } from './rag.service';
import { sha256 } from '@api/common/crypto.util';

jest.mock('meilisearch', () => ({ Meilisearch: class {} }));
// p-limit 是 ESM-only 依赖，jest 默认不转换；这里只关心 delete 路径，给个直通实现即可。
jest.mock('p-limit', () => ({
  __esModule: true,
  default:
    () =>
    <T>(fn: () => Promise<T>) =>
      fn(),
}));

function buildService() {
  const prisma = {
    knowledgeDocument: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'doc-1',
        title: 't',
        docId: 'refund-policy',
        locale: 'en',
        deletedAt: null,
        activeVersion: 2,
        version: 3,
      }),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(),
      update: jest.fn().mockImplementation(async ({ data }: any) => ({
        id: 'doc-1',
        title: 't',
        ...data,
      })),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue(null),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        id: 'doc-1',
        title: 't',
        version: 3,
      }),
      delete: jest.fn().mockReturnValue('delete-doc'),
    },
    aiEvalRun: { findMany: jest.fn().mockResolvedValue([]) },
    kbGenerationCandidate: { deleteMany: jest.fn().mockReturnValue('cands') },
    kbGenerationRun: { deleteMany: jest.fn().mockReturnValue('runs') },
    kbSyntheticGolden: { deleteMany: jest.fn().mockReturnValue('golden') },
    documentChunk: { findMany: jest.fn().mockResolvedValue([]) },
    documentSection: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn().mockResolvedValue([]),
  };
  const meilisearch = {
    deleteChunksByDocument: jest.fn().mockResolvedValue(true),
  };
  const queue = { add: jest.fn().mockResolvedValue({ id: 'job-1' }) };
  const auditLog = { record: jest.fn().mockResolvedValue(undefined) };

  const documentPersistence = {
    persistVersion: jest
      .fn()
      .mockResolvedValue({ sectionCount: 0, chunkCount: 1 }),
  };

  const service = new RagService(
    prisma as any,
    {} as any,
    {} as any,
    {} as any,
    meilisearch as any,
    {} as any,
    documentPersistence as any,
    queue as any,
    auditLog as any,
  );

  return { service, prisma, meilisearch, queue, auditLog };
}

describe('RagService.delete 软删除', () => {
  it('只写 deletedAt，保留候选/运行/黄金数据，清 Meili 并写审计', async () => {
    const { service, prisma, meilisearch, auditLog } = buildService();

    await service.delete('doc-1');

    expect(prisma.knowledgeDocument.update).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      data: { deletedAt: expect.any(Date) },
    });
    // 子表必须保留：恢复后直接重建索引，不再重新生成候选。
    expect(prisma.kbGenerationCandidate.deleteMany).not.toHaveBeenCalled();
    expect(prisma.kbGenerationRun.deleteMany).not.toHaveBeenCalled();
    expect(prisma.kbSyntheticGolden.deleteMany).not.toHaveBeenCalled();
    expect(prisma.knowledgeDocument.delete).not.toHaveBeenCalled();
    expect(meilisearch.deleteChunksByDocument).toHaveBeenCalledWith('doc-1');
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        module: 'knowledge-base',
        action: 'delete',
        target: 'doc-1',
        from: 'active',
        to: 'deleted',
      }),
    );
  });

  it('已删文档重复删除是幂等的：不刷新时间、不重复写审计', async () => {
    const { service, prisma, meilisearch, auditLog } = buildService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      id: 'doc-1',
      docId: 'refund-policy',
      locale: 'en',
      deletedAt: new Date('2026-01-01T00:00:00Z'),
    });

    const result = await service.delete('doc-1');

    expect(result.deletedAt).toEqual(new Date('2026-01-01T00:00:00Z'));
    expect(prisma.knowledgeDocument.update).not.toHaveBeenCalled();
    expect(meilisearch.deleteChunksByDocument).not.toHaveBeenCalled();
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('Meili 删除失败不阻断软删', async () => {
    const { service, prisma, meilisearch } = buildService();
    meilisearch.deleteChunksByDocument.mockRejectedValue(
      new Error('meili down'),
    );

    await expect(service.delete('doc-1')).resolves.toBeDefined();
    expect(prisma.knowledgeDocument.update).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      data: { deletedAt: expect.any(Date) },
    });
  });

  it('文档不存在时报 404，不写任何数据', async () => {
    const { service, prisma, meilisearch, auditLog } = buildService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue(null);

    await expect(service.delete('nope')).rejects.toThrow('not found');
    expect(meilisearch.deleteChunksByDocument).not.toHaveBeenCalled();
    expect(prisma.knowledgeDocument.update).not.toHaveBeenCalled();
    expect(auditLog.record).not.toHaveBeenCalled();
  });
});

describe('RagService.restore 恢复', () => {
  const deletedDoc = {
    id: 'doc-1',
    docId: 'refund-policy',
    locale: 'en',
    deletedAt: new Date('2026-01-01T00:00:00Z'),
    activeVersion: 2,
    version: 5,
  };

  it('清删除标记与失败字段，目标版本取最后已激活版本', async () => {
    const { service, prisma, queue, auditLog } = buildService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue(deletedDoc);

    const result = await service.restore('doc-1');

    expect(prisma.knowledgeDocument.update).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      data: expect.objectContaining({
        deletedAt: null,
        processStatus: 'chunked',
        processError: null,
        processFailedAt: null,
        processFailedStage: null,
        processAttempts: 0,
      }),
    });
    expect(queue.add).toHaveBeenCalledWith(
      'embed',
      {
        documentId: 'doc-1',
        force: false,
        targetVersion: 2,
        trigger: 'reindex',
      },
      { jobId: 'rag-doc-doc-1-v2' },
    );
    expect(result.reindexQueued).toBe(true);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'restore',
        target: 'doc-1',
        from: 'deleted',
        to: 'active(v2)',
      }),
    );
  });

  it('从未激活过时退回到最新写入版本', async () => {
    const { service, prisma, queue } = buildService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      ...deletedDoc,
      activeVersion: 0,
    });

    await service.restore('doc-1');

    expect(queue.add).toHaveBeenCalledWith(
      'embed',
      expect.objectContaining({ targetVersion: 5 }),
      { jobId: 'rag-doc-doc-1-v5' },
    );
  });

  it('入队失败时持久化 enqueue 失败并返回未入队，不抛 500', async () => {
    const { service, prisma, queue } = buildService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue(deletedDoc);
    queue.add.mockRejectedValue(new Error('redis down'));

    const result = await service.restore('doc-1');

    expect(result.reindexQueued).toBe(false);
    expect(prisma.knowledgeDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-1', deletedAt: null },
      data: expect.objectContaining({
        processFailedStage: 'enqueue',
        processError: 'redis down',
      }),
    });
  });

  it('对未删除文档是空操作', async () => {
    const { service, prisma, queue } = buildService();

    const result = await service.restore('doc-1');

    expect(result.reindexQueued).toBe(false);
    expect(prisma.knowledgeDocument.update).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });
});

describe('RagService 读取路径排除已删', () => {
  it('getById 对已删文档默认返回 404', async () => {
    const { service, prisma } = buildService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      id: 'doc-1',
      deletedAt: new Date(),
    });

    await expect(service.getById('doc-1')).rejects.toThrow('已被删除');
  });

  it('includeDeleted 才能读到回收站文档', async () => {
    const { service, prisma } = buildService();
    const doc = { id: 'doc-1', deletedAt: new Date() };
    prisma.knowledgeDocument.findUnique.mockResolvedValue(doc);

    await expect(
      service.getById('doc-1', { includeDeleted: true }),
    ).resolves.toBe(doc);
  });

  it('列表默认只查未删除文档', async () => {
    const { service, prisma } = buildService();

    await service.list({} as any);

    const [countArgs] = prisma.knowledgeDocument.count.mock.calls[0];
    expect(countArgs.where).toMatchObject({ deletedAt: null });
  });

  it('deleted 只看回收站，all 不过滤删除状态', async () => {
    const { service, prisma } = buildService();

    await service.list({ status: 'deleted' } as any);
    expect(
      prisma.knowledgeDocument.count.mock.calls[0][0].where.deletedAt,
    ).toEqual({ not: null });

    await service.list({ status: 'all' } as any);
    expect(
      prisma.knowledgeDocument.count.mock.calls[1][0].where,
    ).not.toHaveProperty('deletedAt');
  });

  it('禁用但未删除的文档仍出现在默认列表', async () => {
    const { service, prisma } = buildService();

    await service.list({ isActive: false } as any);

    expect(prisma.knowledgeDocument.count.mock.calls[0][0].where).toMatchObject(
      {
        isActive: false,
        deletedAt: null,
      },
    );
  });

  it('质量统计、全量重建与域列表默认排除已删文档', async () => {
    const { service, prisma } = buildService();

    await service.getQualityStats();
    expect(
      prisma.knowledgeDocument.findMany.mock.calls[0][0].where,
    ).toMatchObject({ deletedAt: null });

    await service.reindexAll();
    expect(
      prisma.knowledgeDocument.findMany.mock.calls[1][0].where,
    ).toMatchObject({ deletedAt: null });

    await service.getDomains();
    expect(
      prisma.knowledgeDocument.findMany.mock.calls[2][0].where,
    ).toMatchObject({ isActive: true, deletedAt: null });

    await service.getDomains('deleted');
    expect(
      prisma.knowledgeDocument.findMany.mock.calls[3][0].where.deletedAt,
    ).toEqual({ not: null });
  });
});

describe('RagService 入队与失败可见', () => {
  it('processStepEmbed 入队成功不提前写 embedded', async () => {
    const { service, prisma, queue } = buildService();

    await service.processStepEmbed('doc-1');

    expect(queue.add).toHaveBeenCalledWith(
      'embed',
      {
        documentId: 'doc-1',
        force: false,
        targetVersion: 3,
        trigger: 'manual',
      },
      { jobId: 'rag-doc-doc-1-v3' },
    );
    // 入队 ≠ 向量化完成；状态由 processor 在真实完成后推进。
    const writes = prisma.knowledgeDocument.updateMany.mock.calls.map(
      ([args]: any[]) => args.data,
    );
    expect(writes.some((d: any) => d.processStatus === 'embedded')).toBe(false);
  });

  it('processStepEmbed 入队失败：持久化 enqueue 并返回 503', async () => {
    const { service, prisma, queue } = buildService();
    queue.add.mockRejectedValue(new Error('redis down'));

    await expect(service.processStepEmbed('doc-1')).rejects.toMatchObject({
      status: 503,
    });
    expect(prisma.knowledgeDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-1', deletedAt: null },
      data: expect.objectContaining({
        processFailedStage: 'enqueue',
        processError: 'redis down',
        processAttempts: { increment: 1 },
      }),
    });
  });

  it('getChunksByDocId 排除已删文档', async () => {
    const { service, prisma } = buildService();

    await service.getChunksByDocId('refund-policy');

    const [args] = prisma.knowledgeDocument.findFirst.mock.calls[0];
    expect(args.where).toMatchObject({
      docId: 'refund-policy',
      isActive: true,
      deletedAt: null,
    });
  });

  it('getChunksByDocId 只取 activeVersion 的 chunk', async () => {
    const { service, prisma } = buildService();
    prisma.knowledgeDocument.findFirst.mockResolvedValue({
      id: 'doc-1',
      title: 't',
      docId: 'refund-policy',
      activeVersion: 2,
    });
    prisma.documentChunk.findMany.mockResolvedValue([
      {
        chunkIndex: 0,
        content: 'active chunk',
        documentVersion: 2,
      },
    ]);

    await service.getChunksByDocId('refund-policy');

    const [docArgs] = prisma.knowledgeDocument.findFirst.mock.calls[0];
    expect(docArgs.select).toMatchObject({ activeVersion: true });
    const [chunkArgs] = prisma.documentChunk.findMany.mock.calls[0];
    expect(chunkArgs.where).toMatchObject({
      documentId: 'doc-1',
      documentVersion: 2,
    });
  });

  it('getChunksByDocId activeVersion 非法时返回空且不查 chunk', async () => {
    const { service, prisma } = buildService();
    prisma.knowledgeDocument.findFirst.mockResolvedValue({
      id: 'doc-1',
      title: 't',
      docId: 'refund-policy',
      activeVersion: 0,
    });

    await expect(service.getChunksByDocId('refund-policy')).resolves.toEqual(
      [],
    );
    expect(prisma.documentChunk.findMany).not.toHaveBeenCalled();
  });

  it('getChunksByIds 按 id 去重后查询，只保留激活文档', async () => {
    const { service, prisma } = buildService();
    prisma.documentChunk.findMany.mockResolvedValue([]);

    await service.getChunksByIds(['c1', 'c1', '', 'c2']);

    expect(prisma.documentChunk.findMany).toHaveBeenCalledTimes(1);
    const [args] = prisma.documentChunk.findMany.mock.calls[0];
    expect(args.where).toMatchObject({
      id: { in: ['c1', 'c2'] },
      document: { locale: 'en', isActive: true, deletedAt: null },
    });
  });

  it('getChunksByIds 过滤过期版本的 chunk', async () => {
    const { service, prisma } = buildService();
    prisma.documentChunk.findMany.mockResolvedValue([
      {
        chunkIndex: 0,
        content: 'current',
        documentVersion: 2,
        document: { docId: 'd1', title: 't1', activeVersion: 2 },
      },
      {
        chunkIndex: 1,
        content: 'stale',
        documentVersion: 1,
        document: { docId: 'd1', title: 't1', activeVersion: 2 },
      },
    ]);

    await expect(service.getChunksByIds(['c1', 'c2'])).resolves.toEqual([
      {
        docId: 'd1',
        title: 't1',
        content: 'current',
        chunkIndex: 0,
        documentVersion: 2,
      },
    ]);
  });

  it('getChunksByIds 空 id 列表不查库', async () => {
    const { service, prisma } = buildService();

    await expect(service.getChunksByIds([])).resolves.toEqual([]);
    expect(prisma.documentChunk.findMany).not.toHaveBeenCalled();
  });
});

describe('RagService 正文写入与版本保留', () => {
  const oldContent = 'old content';

  function buildContentService() {
    const doc = {
      id: 'doc-1',
      docId: 'refund-policy',
      locale: 'en',
      version: 2,
      content: oldContent,
      contentHash: sha256(oldContent),
      activeVersion: 2,
      title: 't',
      processStatus: 'indexed',
      processAttempts: 0,
    };

    // 用可变状态模拟真实行：CAS 之后 getById 必须读到新版本，
    // 否则 staging 版本号会与数据库里的实际值不一致。
    const state: any = { ...doc };

    const prisma: any = {
      knowledgeDocument: {
        findUnique: jest.fn(async () => ({ ...state })),
        create: jest.fn().mockImplementation(async ({ data }: any) => {
          const created = {
            id: 'doc-1',
            version: 1,
            processAttempts: 0,
            ...data,
          };
          Object.assign(state, created);
          return created;
        }),
        update: jest.fn().mockImplementation(async ({ data }: any) => {
          const { version, ...rest } = data;
          if (version?.increment) state.version += version.increment;
          Object.assign(state, rest);
          return { ...state };
        }),
        updateMany: jest
          .fn()
          .mockImplementation(async ({ where, data }: any) => {
            // 版本 CAS：where 里带了旧版本而当前版本已变，说明另一个任务抢先了。
            if (
              where.version !== undefined &&
              where.version !== state.version
            ) {
              return { count: 0 };
            }
            const { version, ...rest } = data;
            if (version !== undefined) state.version = version;
            Object.assign(state, rest);
            return { count: 1 };
          }),
      },
      knowledgeDocumentVersion: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      documentChunk: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      documentSection: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    prisma.$transaction = jest.fn(async (arg: any) =>
      typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
    );
    const chunkService = {
      chunkForIngest: jest.fn().mockResolvedValue({
        sections: [],
        chunks: [{ index: 0, content: 'chunk', tokenCount: 5 }],
      }),
    };
    const qualityService = {
      check: jest.fn().mockReturnValue({ overallScore: 90, flags: [] }),
    };
    const meilisearch = {
      deleteChunksByDocument: jest.fn().mockResolvedValue(true),
      deleteChunkVersion: jest.fn().mockResolvedValue(undefined),
    };
    const queue = { add: jest.fn().mockResolvedValue({ id: 'job-1' }) };
    const domains = { resolve: jest.fn(async (domain: string) => domain) };
    const auditLog = { record: jest.fn().mockResolvedValue(undefined) };
    const documentPersistence = {
      persistVersion: jest
        .fn()
        .mockResolvedValue({ sectionCount: 0, chunkCount: 1 }),
    };

    const service = new RagService(
      prisma as any,
      chunkService as any,
      {} as any,
      qualityService as any,
      meilisearch as any,
      domains as any,
      documentPersistence as any,
      queue as any,
      auditLog as any,
    );

    return {
      service,
      prisma,
      chunkService,
      meilisearch,
      queue,
      auditLog,
      documentPersistence,
      doc,
    };
  }

  it('create 写入正文 sha256，而不是只写正文', async () => {
    const { service, prisma } = buildContentService();
    // 业务键无冲突，走正常创建路径。
    prisma.knowledgeDocument.findUnique.mockResolvedValue(null);
    const content = '# 退款\n5 个工作日到账';

    await service.create({
      title: '退款政策',
      domain: 'wallet',
      docId: 'refund-policy',
      content,
    } as any);

    const [args] = prisma.knowledgeDocument.create.mock.calls[0];
    expect(args.data.contentHash).toBe(sha256(content));
    expect(prisma.knowledgeDocumentVersion.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            version: 1,
            source: 'create',
            content,
          }),
        ],
      }),
    );
  });

  it('create 自动切片并入队，运营不需要再手动重建', async () => {
    const { service, prisma, chunkService, documentPersistence, queue } =
      buildContentService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue(null);

    const result = await service.create({
      title: '退款政策',
      domain: 'wallet',
      docId: 'refund-policy',
      content: '# 退款\n5 个工作日到账',
    } as any);

    expect(chunkService.chunkForIngest).toHaveBeenCalled();
    // section 与 chunk 由统一持久化入口写入，版本取新建文档的 version。
    expect(documentPersistence.persistVersion).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'doc-1' }),
      expect.objectContaining({ chunks: expect.any(Array) }),
      1,
    );
    expect(queue.add).toHaveBeenCalledWith(
      'embed',
      expect.objectContaining({
        documentId: 'doc-1',
        targetVersion: 1,
        trigger: 'create',
      }),
      { jobId: 'rag-doc-doc-1-v1' },
    );
    expect(result.processStatus).toBe('chunked');
  });

  it('create 入队失败：文档保留并写失败字段，不把创建判失败', async () => {
    const { service, prisma, queue } = buildContentService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue(null);
    queue.add.mockRejectedValue(new Error('redis down'));

    const result = await service.create({
      title: '退款政策',
      domain: 'wallet',
      docId: 'refund-policy',
      content: '# 退款\n5 个工作日到账',
    } as any);

    expect(result.processStatus).toBe('failed');
    expect(result.processFailedStage).toBe('enqueue');
    expect(prisma.knowledgeDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-1', deletedAt: null },
      data: expect.objectContaining({
        processStatus: 'failed',
        processFailedStage: 'enqueue',
      }),
    });
  });

  it('getDiff 在审核结果里写入版本与时间戳', async () => {
    const { service, prisma, doc } = buildContentService();
    (service as any).ragQualityService = {
      check: jest.fn(),
      computeDiff: jest.fn().mockReturnValue({
        contentMatch: false,
        diffRanges: [],
        numberErrors: [],
        wer: 0.1,
      }),
    };
    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      ...doc,
      rawContent: '旧文本',
    });

    const result = await service.getDiff('doc-1');

    expect(result.documentVersion).toBe(2);
    expect(typeof result.auditedAt).toBe('string');
    const [updateArgs] = prisma.knowledgeDocument.update.mock.calls[0];
    expect(updateArgs.data.auditResult).toMatchObject({
      documentVersion: 2,
      auditedAt: result.auditedAt,
    });
  });

  it('纯元数据编辑不写正文、也不改写 contentHash', async () => {
    const { service, prisma } = buildContentService();

    await service.update('doc-1', { title: '新标题' });

    const [args] = prisma.knowledgeDocument.update.mock.calls[0];
    expect(args.data).not.toHaveProperty('content');
    expect(args.data).not.toHaveProperty('contentHash');
    expect(args.data.title).toBe('新标题');
  });

  it('创建后修改 docId 或 locale 都会被拒绝', async () => {
    const { service, prisma } = buildContentService();

    await expect(
      service.update('doc-1', { docId: 'other-doc' }),
    ).rejects.toThrow('docId 创建后不可修改');
    await expect(service.update('doc-1', { locale: 'zh' })).rejects.toThrow(
      'locale 创建后不可修改',
    );
    expect(prisma.knowledgeDocument.update).not.toHaveBeenCalled();
  });

  it('updateContent 刷新哈希、追加新版本分块且不删旧版本', async () => {
    const { service, prisma, queue, auditLog, documentPersistence } =
      buildContentService();
    const newContent = '# 新退款政策\n7 个工作日到账';

    await service.updateContent('doc-1', newContent);

    const [updateArgs] = prisma.knowledgeDocument.update.mock.calls[0];
    expect(updateArgs.data.contentHash).toBe(sha256(newContent));
    expect(updateArgs.data.version).toEqual({ increment: 1 });
    expect(updateArgs.data.processStatus).toBe('chunked');

    // 旧版本必须保留，供切换前读取与保留期内回滚。
    expect(prisma.documentChunk.deleteMany).not.toHaveBeenCalled();

    // section 与 chunk 由统一入口同事务写入，版本取递增后的 3。
    expect(documentPersistence.persistVersion).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'doc-1', version: 3 }),
      expect.objectContaining({ chunks: expect.any(Array) }),
      3,
    );

    // 正文与快照同事务：新版本必须在历史里可查。
    expect(prisma.knowledgeDocumentVersion.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            version: 3,
            source: 'update',
            content: newContent,
          }),
        ],
      }),
    );

    expect(queue.add).toHaveBeenCalledWith(
      'embed',
      {
        documentId: 'doc-1',
        force: false,
        targetVersion: 3,
        trigger: 'manual',
      },
      { jobId: 'rag-doc-doc-1-v3' },
    );

    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'update-content',
        target: 'doc-1',
        from: 'v2',
        to: 'v3',
      }),
    );
  });

  it('reindex 走 build-first：新版本先写入，旧版本分块与索引都保留', async () => {
    const { service, prisma, meilisearch, auditLog, documentPersistence } =
      buildContentService();

    await service.reindex('doc-1');

    // 旧 activeVersion 在激活前继续服务：不删它的分块，也不删它的索引。
    expect(meilisearch.deleteChunkVersion).not.toHaveBeenCalled();
    expect(meilisearch.deleteChunksByDocument).not.toHaveBeenCalled();
    expect(prisma.documentChunk.deleteMany).not.toHaveBeenCalled();

    // CAS 版本 +1：staging 版本从 2 提升到 3。
    expect(documentPersistence.persistVersion).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'doc-1', version: 3 }),
      expect.objectContaining({ chunks: expect.any(Array) }),
      3,
    );

    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'reindex',
        target: 'doc-1',
        from: 'chunks=0',
        to: 'chunks=1',
      }),
    );
  });

  it('reindex 返回 queued/chunksCreated/documentVersion，且状态回落 chunked', async () => {
    const { service, prisma, queue } = buildContentService();

    const result = await service.reindex('doc-1');

    expect(result).toEqual({
      queued: true,
      chunksCreated: 1,
      documentVersion: 3,
    });
    expect(queue.add).toHaveBeenCalledWith(
      'embed',
      expect.objectContaining({ documentId: 'doc-1', targetVersion: 3 }),
      { jobId: 'rag-doc-doc-1-v3' },
    );
    expect(prisma.knowledgeDocument.update).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      data: expect.objectContaining({ processStatus: 'chunked' }),
    });
  });

  it('reindex 复用已有 staging 版本：只清该版本，不另起新版本', async () => {
    const { service, prisma, documentPersistence, queue, doc } =
      buildContentService();
    // version 3 尚未激活（activeVersion 仍是 2），说明上一轮重建中断了。
    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      ...doc,
      version: 3,
    });

    await service.reindex('doc-1');

    // 只清 staging 自己的行，不触碰 activeVersion 及更旧的版本。
    expect(prisma.documentChunk.deleteMany).toHaveBeenCalledWith({
      where: { documentId: 'doc-1', documentVersion: 3 },
    });
    expect(prisma.documentSection.deleteMany).toHaveBeenCalledWith({
      where: { documentId: 'doc-1', documentVersion: 3 },
    });
    // 复用已有 staging：不再走 CAS 递增（clearProcessFailure 的清理调用不算）。
    expect(prisma.knowledgeDocument.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ version: expect.any(Number) }),
      }),
    );
    expect(documentPersistence.persistVersion).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'doc-1', version: 3 }),
      expect.objectContaining({ chunks: expect.any(Array) }),
      3,
    );
    expect(queue.add).toHaveBeenCalledWith(
      'embed',
      expect.objectContaining({ targetVersion: 3 }),
      { jobId: 'rag-doc-doc-1-v3' },
    );
  });

  it('并发 reindex：CAS 抢输返回 409 且不写新版本', async () => {
    const { service, prisma, documentPersistence } = buildContentService();
    // 另一个任务已经把版本从 2 推到 3，本次 CAS 期望 2 就会落空。
    prisma.knowledgeDocument.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.reindex('doc-1')).rejects.toMatchObject({
      status: 409,
    });
    expect(documentPersistence.persistVersion).not.toHaveBeenCalled();
  });

  it('processStepChunk 写 staging 版本，不按 documentId 跨版本删除', async () => {
    const { service, prisma, documentPersistence } = buildContentService();

    const result = await service.processStepChunk('doc-1');

    expect(result.chunksCreated).toBe(1);
    expect(prisma.documentChunk.deleteMany).not.toHaveBeenCalled();
    expect(documentPersistence.persistVersion).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'doc-1', version: 3 }),
      expect.objectContaining({ chunks: expect.any(Array) }),
      3,
    );
  });

  it('reindex 入队失败：持久化 enqueue 并返回 503', async () => {
    const { service, prisma, queue } = buildContentService();
    queue.add.mockRejectedValue(new Error('redis down'));

    await expect(service.reindex('doc-1')).rejects.toMatchObject({
      status: 503,
    });
    expect(prisma.knowledgeDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-1', deletedAt: null },
      data: expect.objectContaining({ processFailedStage: 'enqueue' }),
    });
  });

  it('updateContent 入队失败：正文仍保存，失败字段随返回值带出', async () => {
    const { service, queue } = buildContentService();
    queue.add.mockRejectedValue(new Error('redis down'));

    const result = await service.updateContent('doc-1', '# 新退款政策\n7 天');

    expect(result.id).toBe('doc-1');
    expect(result.processFailedStage).toBe('enqueue');
    expect(result.processError).toBe('redis down');
    expect(result.processAttempts).toBeGreaterThanOrEqual(1);
  });

  it('手工创建撞业务键返回 409，活跃与软删分别给提示', async () => {
    const { service, prisma } = buildContentService();
    const dto = {
      title: '退款政策',
      domain: 'wallet',
      docId: 'refund-policy',
      content: '内容',
    } as any;

    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      id: 'doc-1',
      deletedAt: null,
    });
    await expect(service.create(dto)).rejects.toThrow('已存在');

    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      id: 'doc-1',
      deletedAt: new Date(),
    });
    await expect(service.create(dto)).rejects.toThrow('回收站');
    expect(prisma.knowledgeDocument.create).not.toHaveBeenCalled();
  });

  it('已删文档的更新、重索引与内容更新都被拒绝', async () => {
    const { service, prisma, meilisearch } = buildContentService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      ...buildContentService().doc,
      deletedAt: new Date(),
    });

    await expect(service.update('doc-1', { title: 'x' })).rejects.toThrow(
      '已被删除',
    );
    await expect(service.reindex('doc-1')).rejects.toThrow('已被删除');
    await expect(service.updateContent('doc-1', '新正文')).rejects.toThrow(
      '已被删除',
    );
    expect(prisma.knowledgeDocument.update).not.toHaveBeenCalled();
    expect(meilisearch.deleteChunkVersion).not.toHaveBeenCalled();
  });
});

describe('RagService.getChunksDiff', () => {
  function chunk(documentVersion: number, chunkIndex: number, content: string) {
    return {
      id: `c-${documentVersion}-${chunkIndex}`,
      chunkIndex,
      content,
      tokenCount: content.length,
      documentVersion,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }

  it('按两版本 chunkIndex 并集分类新增/删除/修改', async () => {
    const { service, prisma } = buildService();
    prisma.documentChunk.findMany.mockResolvedValue([
      chunk(2, 0, '相同'),
      chunk(2, 1, '改后'),
      chunk(2, 2, '新增'),
      chunk(1, 0, '相同'),
      chunk(1, 1, '改前'),
      chunk(1, 3, '已删'),
    ]);

    const diff = await service.getChunksDiff('doc-1');

    expect(diff.currentVersion).toBe(2);
    expect(diff.previousVersion).toBe(1);
    expect(diff.changes.map((row) => [row.chunkIndex, row.change])).toEqual([
      [0, 'unchanged'],
      [1, 'modified'],
      [2, 'added'],
      [3, 'removed'],
    ]);
    expect(diff.summary).toEqual({
      added: 1,
      removed: 1,
      modified: 1,
      unchanged: 1,
    });
  });

  it('只有一个版本时没有可对比项，但仍返回版本号', async () => {
    const { service, prisma } = buildService();
    prisma.documentChunk.findMany.mockResolvedValue([chunk(3, 0, '唯一版本')]);

    const diff = await service.getChunksDiff('doc-1');

    expect(diff).toEqual({
      currentVersion: 3,
      previousVersion: null,
      changes: [],
      summary: { added: 0, removed: 0, modified: 0, unchanged: 0 },
    });
  });

  it('getChunks 默认只查 activeVersion，避免混入 staging 版本', async () => {
    const { service, prisma } = buildService();
    prisma.documentChunk.findMany.mockResolvedValue([chunk(2, 0, 'a')]);

    const chunks = await service.getChunks('doc-1');

    expect(Array.isArray(chunks)).toBe(true);
    expect(chunks).toHaveLength(1);
    expect(prisma.documentChunk.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { documentId: 'doc-1', documentVersion: 2 },
      }),
    );
  });

  it('从未激活的文档回落到 version，处理中的版本也能查看', async () => {
    const { service, prisma } = buildService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      id: 'doc-1',
      activeVersion: 0,
      version: 3,
      deletedAt: null,
    });

    await service.getChunks('doc-1');

    expect(prisma.documentChunk.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { documentId: 'doc-1', documentVersion: 3 },
      }),
    );
  });

  it('显式 version 参数优先，用于回滚排障', async () => {
    const { service, prisma } = buildService();

    await service.getChunks('doc-1', 1);

    expect(prisma.documentChunk.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { documentId: 'doc-1', documentVersion: 1 },
      }),
    );
  });
});

describe('RagService.getSections 章节清单', () => {
  it('只返回 activeVersion 的有序章节', async () => {
    const { service, prisma } = buildService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      id: 'doc-1',
      activeVersion: 2,
      version: 3,
      deletedAt: null,
    });
    prisma.documentSection.findMany.mockResolvedValue([
      { sectionIndex: 0, sectionKey: 'refund', headingPath: 'Refund' },
      { sectionIndex: 1, sectionKey: 'faq', headingPath: 'FAQ' },
    ]);

    const result = await service.getSections('doc-1');

    expect(prisma.documentSection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { documentId: 'doc-1', documentVersion: 2 },
        orderBy: { sectionIndex: 'asc' },
      }),
    );
    expect(result.documentVersion).toBe(2);
    expect(result.sections).toHaveLength(2);
  });

  it('activeVersion = 0 时返回空清单并说明原因', async () => {
    const { service, prisma } = buildService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      id: 'doc-1',
      activeVersion: 0,
      version: 1,
      deletedAt: null,
    });

    const result = await service.getSections('doc-1');

    expect(result).toEqual({
      documentVersion: null,
      sections: [],
      reason: expect.stringContaining('暂无'),
    });
    expect(prisma.documentSection.findMany).not.toHaveBeenCalled();
  });

  it('软删文档按未找到处理', async () => {
    const { service, prisma } = buildService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      id: 'doc-1',
      activeVersion: 2,
      version: 3,
      deletedAt: new Date(),
    });

    await expect(service.getSections('doc-1')).rejects.toThrow('已被删除');
  });
});

describe('RagService.getQualityStats 解析质量与有效性', () => {
  const checks = (failing: string[] = []) => ({
    truncation: {
      passed: !failing.includes('truncation'),
      detail: failing.includes('truncation') ? '疑似截断' : '结尾完整',
    },
    retentionRate: {
      passed: !failing.includes('retentionRate'),
      rate: 100,
      detail: '保留率正常',
    },
    encoding: {
      passed: !failing.includes('encoding'),
      detail: '无乱码',
    },
    emptyContent: {
      passed: !failing.includes('emptyContent'),
      detail: '内容非空',
    },
  });

  it('拆分解析通过/未通过/未采集，有效性未采集不伪造 0', async () => {
    const { service, prisma } = buildService();
    prisma.knowledgeDocument.findMany.mockResolvedValue([
      {
        id: 'doc-pass',
        title: '通过文档',
        qualityScore: 100,
        qualityFlags: null,
        parseChecks: checks(),
        activeVersion: 2,
        version: 3,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-03T00:00:00Z'),
      },
      {
        id: 'doc-fail',
        title: '截断文档',
        qualityScore: 75,
        qualityFlags: 'truncation',
        parseChecks: checks(['truncation']),
        activeVersion: 1,
        version: 1,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-02T00:00:00Z'),
      },
      {
        id: 'doc-legacy',
        title: '旧数据',
        qualityScore: null,
        qualityFlags: null,
        parseChecks: null,
        activeVersion: 0,
        version: 1,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-01T00:00:00Z'),
      },
    ]);

    const stats = await service.getQualityStats();

    expect(stats.parseQuality).toEqual({
      collected: 2,
      passed: 1,
      failed: 1,
      notCollected: 1,
    });
    expect(stats.effectiveness).toMatchObject({
      status: 'pendingMetric',
      collected: false,
    });
    // 版本语义分开：activeVersion 是生效版本，version 是最新写入版本。
    const passDoc = stats.recentUpdated.find(
      (doc) => doc.documentId === 'doc-pass',
    );
    expect(passDoc).toMatchObject({ activeVersion: 2, version: 3 });
    expect(passDoc?.parseChecks?.truncation.passed).toBe(true);
    const legacyDoc = stats.recentUpdated.find(
      (doc) => doc.documentId === 'doc-legacy',
    );
    expect(legacyDoc?.parseChecks).toBeNull();
  });

  it('从最近已完成评测采集检索命中与引用正确率', async () => {
    const { service, prisma } = buildService();
    prisma.aiEvalRun.findMany.mockResolvedValue([
      {
        id: 'run-1',
        finishedAt: new Date('2026-12-18T00:00:00Z'),
        results: [
          {
            case: { expected: ['doc-a'], metadata: {} },
            retrievalEvidence: {
              chunks: [{ documentId: 'doc-a' }, { documentId: 'doc-x' }],
            },
          },
          {
            case: { expected: ['doc-b'], metadata: {} },
            retrievalEvidence: {
              chunks: [
                { documentId: 'doc-x' },
                { documentId: 'doc-y' },
                { documentId: 'doc-z' },
                { documentId: 'doc-b' },
              ],
            },
          },
          {
            case: { expected: ['doc-c'], metadata: {} },
            retrievalEvidence: { chunks: [{ documentId: 'doc-x' }] },
          },
          // 无期望文档或旧结果无证据 → 不进分母
          {
            case: { expected: [], metadata: {} },
            retrievalEvidence: { chunks: [{ documentId: 'doc-x' }] },
          },
          {
            case: { expected: ['doc-d'], metadata: {} },
            retrievalEvidence: null,
          },
        ],
      },
    ]);

    const stats = await service.getQualityStats();

    expect(stats.effectiveness).toMatchObject({
      status: 'collected',
      collected: true,
      runId: 'run-1',
      sampleCount: 3,
      retrievalHits: 1,
      citationCorrect: 2,
    });
    expect(stats.effectiveness.retrievalHitRate).toBeCloseTo(1 / 3, 4);
    expect(stats.effectiveness.citationCorrectRate).toBeCloseTo(2 / 3, 4);
    expect(stats.effectiveness.note).toContain('检索命中');
    expect(stats.effectiveness.note).toContain('引用正确');
  });

  it('harness 用例的期望文档 key 会解析成文档 ID 再参与比对', async () => {
    const { service, prisma } = buildService();
    prisma.aiEvalRun.findMany.mockResolvedValue([
      {
        id: 'run-external',
        finishedAt: new Date('2026-12-19T00:00:00Z'),
        results: [
          {
            case: { expected: ['contact-support'], metadata: {} },
            retrievalEvidence: {
              chunks: [
                { documentId: 'doc-contact-id' },
                { documentId: 'doc-other' },
              ],
            },
          },
          {
            case: { expected: ['platform-rules'], metadata: {} },
            retrievalEvidence: {
              chunks: [
                { documentId: 'doc-other' },
                { documentId: 'doc-other-2' },
                { documentId: 'doc-other-3' },
                { documentId: 'doc-rules-id' },
              ],
            },
          },
        ],
      },
    ]);
    prisma.knowledgeDocument.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'doc-contact-id', docId: 'contact-support' },
        { id: 'doc-rules-id', docId: 'platform-rules' },
      ]);

    const stats = await service.getQualityStats();

    expect(prisma.knowledgeDocument.findMany).toHaveBeenCalledWith({
      where: {
        docId: {
          in: expect.arrayContaining(['contact-support', 'platform-rules']),
        },
      },
      select: { id: true, docId: true },
    });
    expect(stats.effectiveness).toMatchObject({
      status: 'collected',
      runId: 'run-external',
      sampleCount: 2,
      retrievalHits: 1,
      citationCorrect: 2,
    });
  });

  it('期望文档 key 解析失败时降级为原始值匹配，不影响其它统计', async () => {
    const { service, prisma } = buildService();
    prisma.aiEvalRun.findMany.mockResolvedValue([
      {
        id: 'run-fallback',
        finishedAt: new Date('2026-12-19T00:00:00Z'),
        results: [
          {
            case: { expected: ['doc-a'], metadata: {} },
            retrievalEvidence: { chunks: [{ documentId: 'doc-a' }] },
          },
        ],
      },
    ]);
    prisma.knowledgeDocument.findMany
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('db down'));

    const stats = await service.getQualityStats();

    expect(stats.effectiveness).toMatchObject({
      status: 'collected',
      runId: 'run-fallback',
      sampleCount: 1,
      retrievalHits: 1,
      citationCorrect: 1,
    });
  });

  it('重算质量清除旧复核并写审计', async () => {
    const { service, prisma, auditLog } = buildService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      id: 'doc-1',
      title: 't',
      content: '正常内容',
      fileSize: 16,
      qualityScore: 75,
      qualityFlags: 'truncation',
      version: 3,
      deletedAt: null,
      activeVersion: 3,
      docId: 'refund-policy',
      locale: 'en',
    });
    const ragQuality = {
      check: jest.fn().mockReturnValue({
        passed: true,
        overallScore: 100,
        checks: {
          truncation: { passed: true, detail: 'ok' },
          retentionRate: { passed: true, rate: 100, detail: 'ok' },
          encoding: { passed: true, detail: 'ok' },
          emptyContent: { passed: true, detail: 'ok' },
        },
        flags: [],
      }),
    };
    (service as any).ragQualityService = ragQuality;

    await service.recomputeQuality('doc-1', 'admin-1');

    expect(ragQuality.check).toHaveBeenCalledWith('正常内容', 16);
    expect(prisma.knowledgeDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-1', version: 3, deletedAt: null },
      data: expect.objectContaining({
        qualityScore: 100,
        qualityFlags: null,
        qualityReviewedAt: null,
        qualityReviewedBy: null,
        qualityReviewedVersion: null,
        qualityReviewNote: null,
      }),
    });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'quality-recompute',
        target: 'doc-1',
        actorId: 'admin-1',
      }),
    );
  });

  it('标记复核绑定当前版本；版本已被更新时返回 409', async () => {
    const { service, prisma, auditLog } = buildService();
    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      id: 'doc-1',
      version: 4,
      deletedAt: null,
      docId: 'refund-policy',
      locale: 'en',
    });

    await service.reviewQuality('doc-1', 'admin-1', '  已确认无误  ');

    expect(prisma.knowledgeDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-1', version: 4, deletedAt: null },
      data: expect.objectContaining({
        qualityReviewedBy: 'admin-1',
        qualityReviewedVersion: 4,
        qualityReviewNote: '已确认无误',
      }),
    });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'quality-review',
        target: 'doc-1',
        to: 'reviewed:已确认无误',
      }),
    );

    prisma.knowledgeDocument.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.reviewQuality('doc-1', 'admin-1')).rejects.toThrow(
      '文档正文已更新，请刷新后重试',
    );
  });

  it('复核后的文档不再计入待复核；新版本自动失效', async () => {
    const { service, prisma } = buildService();
    const base = {
      title: 't',
      qualityScore: 75,
      qualityFlags: 'truncation',
      parseChecks: null,
      activeVersion: 1,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-02T00:00:00Z'),
    };
    prisma.knowledgeDocument.findMany.mockResolvedValue([
      {
        ...base,
        id: 'doc-reviewed',
        version: 2,
        qualityReviewedAt: new Date('2026-01-02T00:00:00Z'),
        qualityReviewedBy: 'admin-1',
        qualityReviewedVersion: 2,
        qualityReviewNote: null,
      },
      {
        ...base,
        id: 'doc-stale',
        version: 3,
        qualityReviewedAt: new Date('2026-01-02T00:00:00Z'),
        qualityReviewedBy: 'admin-1',
        qualityReviewedVersion: 2,
        qualityReviewNote: null,
      },
    ]);

    const stats = await service.getQualityStats();

    expect(stats.reviewed).toBe(1);
    expect(stats.needReview).toBe(1);
    expect(
      stats.recentUpdated.find((doc) => doc.documentId === 'doc-reviewed'),
    ).toMatchObject({ reviewed: true, reviewedBy: 'admin-1' });
    expect(
      stats.recentUpdated.find((doc) => doc.documentId === 'doc-stale'),
    ).toMatchObject({ reviewed: false, reviewedAt: null });
  });
});
