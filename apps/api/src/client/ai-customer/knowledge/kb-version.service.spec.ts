// 依赖链会加载 meilisearch（ESM 包），先占位替掉。
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));

import { KbVersionService } from './kb-version.service';

/**
 * Task 6：切换（激活）与回滚。
 *
 * 门 = 这一版的所有 chunk 都已向量化 + Meili 标记翻转成功。
 * 任一步不满足 → 不切换，旧版本继续服务（失败等于没发生）。
 */
describe('KbVersionService（Task 6）', () => {
  const build = (opts: {
    total?: number;
    ready?: number;
    activeVersion?: number;
    casCount?: number;
    meiliRejects?: boolean;
    sectionRejects?: boolean;
  }) => {
    const prisma: any = {
      knowledgeDocument: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'doc_1',
          version: 4,
          activeVersion: opts.activeVersion ?? 3,
        }),
        updateMany: jest.fn().mockResolvedValue({ count: opts.casCount ?? 1 }),
        findMany: jest.fn().mockResolvedValue([
          { id: 'c_old', documentVersion: 3 },
          { id: 'c_new', documentVersion: 4 },
        ]),
      },
      documentChunk: {
        count: jest.fn().mockResolvedValue(opts.total ?? 2),
        findMany: jest.fn().mockResolvedValue([
          { id: 'c_old', documentVersion: 3 },
          { id: 'c_new', documentVersion: 4 },
        ]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      documentSection: {
        findMany: jest.fn().mockResolvedValue([
          { id: 's_old', documentVersion: 3 },
          { id: 's_new', documentVersion: 4 },
        ]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      $queryRawUnsafe: jest
        .fn()
        .mockResolvedValue([{ count: opts.ready ?? 2 }]),
    };
    prisma.$transaction = jest.fn(async (fn: (tx: unknown) => Promise<void>) =>
      fn(prisma),
    );

    const meilisearch = {
      setChunkActiveFlags: opts.meiliRejects
        ? jest.fn().mockRejectedValue(new Error('meili down'))
        : jest.fn().mockResolvedValue(undefined),
      setSectionActiveFlags: opts.sectionRejects
        ? jest.fn().mockRejectedValue(new Error('section index down'))
        : jest.fn().mockResolvedValue(undefined),
      deleteChunksByDocument: jest.fn().mockResolvedValue(undefined),
      deleteChunkVersionsBelow: jest.fn().mockResolvedValue(undefined),
      deleteSectionVersionsBelow: jest.fn().mockResolvedValue(undefined),
    };

    const redis = { set: jest.fn().mockResolvedValue('OK') };
    const auditLog = { recordTx: jest.fn().mockResolvedValue(undefined) };

    const service = new KbVersionService(
      prisma as any,
      meilisearch as any,
      auditLog as any,
      redis as any,
    );
    return { service, prisma, meilisearch, redis, auditLog };
  };

  it('有 chunk 还没向量化 → 不切换，旧版本继续服务', async () => {
    const { service, prisma, meilisearch } = build({ total: 2, ready: 1 });

    const result = await service.activate('doc_1', 4);

    expect(result.switched).toBe(false);
    expect(result.reason).toBe('chunks-not-ready');
    expect(meilisearch.setChunkActiveFlags).not.toHaveBeenCalled();
    expect(prisma.knowledgeDocument.updateMany).not.toHaveBeenCalled();
  });

  it('全部就绪 → 先翻 Meili 标记，再 CAS 写 activeVersion', async () => {
    const { service, prisma, meilisearch } = build({ total: 2, ready: 2 });

    const result = await service.activate('doc_1', 4);

    expect(result.switched).toBe(true);
    // 只有目标版本翻成 true，旧版本翻成 false
    expect(meilisearch.setChunkActiveFlags).toHaveBeenCalledWith([
      { chunkId: 'c_old', isActiveVersion: false },
      { chunkId: 'c_new', isActiveVersion: true },
    ]);
    // 章节索引与正文索引成对翻：两侧只返回新版本。
    expect(meilisearch.setSectionActiveFlags).toHaveBeenCalledWith([
      { sectionId: 's_old', isActiveVersion: false },
      { sectionId: 's_new', isActiveVersion: true },
    ]);
    // CAS 以「当前 activeVersion」为条件，防并发切换
    expect(prisma.knowledgeDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc_1', activeVersion: 3 },
      data: { activeVersion: 4, activeVersionAt: expect.any(Date) },
    });
  });

  it('Meili 翻标记失败 → 不写 PG，抛给上层重试', async () => {
    const { service, prisma } = build({
      total: 2,
      ready: 2,
      meiliRejects: true,
    });

    await expect(service.activate('doc_1', 4)).rejects.toThrow('meili down');
    expect(prisma.knowledgeDocument.updateMany).not.toHaveBeenCalled();
  });

  it('章节索引翻标记失败 → 两侧一起补偿回旧版本，不写 PG', async () => {
    const { service, prisma, meilisearch } = build({
      total: 2,
      ready: 2,
      sectionRejects: true,
    });

    await expect(service.activate('doc_1', 4)).rejects.toThrow(
      'section index down',
    );
    expect(prisma.knowledgeDocument.updateMany).not.toHaveBeenCalled();
    // chunk 已经翻到新版，失败后必须补偿回旧版，避免两本索引版本不一致。
    expect(meilisearch.setChunkActiveFlags).toHaveBeenLastCalledWith([
      { chunkId: 'c_old', isActiveVersion: true },
      { chunkId: 'c_new', isActiveVersion: false },
    ]);
  });

  it('CAS 抢输（别人刚切过）→ 回滚 Meili 标记，返回未切换', async () => {
    const { service, meilisearch } = build({ total: 2, ready: 2, casCount: 0 });

    const result = await service.activate('doc_1', 4);

    expect(result.switched).toBe(false);
    expect(result.reason).toBe('cas-failed');
    // 补偿：把标记翻回切换前的状态（两侧一起）
    expect(meilisearch.setChunkActiveFlags).toHaveBeenLastCalledWith([
      { chunkId: 'c_old', isActiveVersion: true },
      { chunkId: 'c_new', isActiveVersion: false },
    ]);
    expect(meilisearch.setSectionActiveFlags).toHaveBeenLastCalledWith([
      { sectionId: 's_old', isActiveVersion: true },
      { sectionId: 's_new', isActiveVersion: false },
    ]);
  });

  it('回滚到旧版本：把标记翻回去，不需要重建索引，并在同事务写审计', async () => {
    const { service, prisma, meilisearch, auditLog } = build({
      total: 2,
      ready: 2,
      activeVersion: 4,
    });

    const result = await service.rollback('doc_1', 3);

    expect(result.switched).toBe(true);
    expect(meilisearch.setChunkActiveFlags).toHaveBeenCalledWith([
      { chunkId: 'c_old', isActiveVersion: true },
      { chunkId: 'c_new', isActiveVersion: false },
    ]);
    // 回滚后 chunk 与 section 两侧都要回到旧版本，否则 broad 检索仍命中新版。
    expect(meilisearch.setSectionActiveFlags).toHaveBeenCalledWith([
      { sectionId: 's_old', isActiveVersion: true },
      { sectionId: 's_new', isActiveVersion: false },
    ]);
    expect(prisma.knowledgeDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc_1', activeVersion: 4 },
      data: { activeVersion: 3, activeVersionAt: expect.any(Date) },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(auditLog.recordTx).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        module: 'knowledge-base',
        action: 'rollback',
        target: 'doc_1',
        from: 'v4',
        to: 'v3',
      }),
    );
  });

  it('回滚审计写失败：切换失败（fail-closed）并补偿 Meili 标记', async () => {
    const { service, meilisearch, auditLog } = build({
      total: 2,
      ready: 2,
      activeVersion: 4,
    });
    auditLog.recordTx.mockRejectedValue(new Error('audit down'));

    await expect(service.rollback('doc_1', 3)).rejects.toThrow('audit down');

    // 事务未提交，Meili 必须翻回切换前的状态。
    expect(meilisearch.setChunkActiveFlags).toHaveBeenLastCalledWith([
      { chunkId: 'c_old', isActiveVersion: false },
      { chunkId: 'c_new', isActiveVersion: true },
    ]);
    // section 索引与 chunk 成对补偿，避免只回滚了一半。
    expect(meilisearch.setSectionActiveFlags).toHaveBeenLastCalledWith([
      { sectionId: 's_old', isActiveVersion: false },
      { sectionId: 's_new', isActiveVersion: true },
    ]);
  });

  it('切换成功 → 记录知识库纪元（供跨版本告知）', async () => {
    const { service, redis } = build({ total: 2, ready: 2 });

    await service.activate('doc_1', 4);

    expect(redis.set).toHaveBeenCalledWith(
      'kb:version:epoch',
      expect.any(String),
    );
  });

  it('目标版本就是当前版本 → 幂等返回，不翻标记', async () => {
    const { service, meilisearch } = build({ activeVersion: 4 });

    const result = await service.activate('doc_1', 4);

    expect(result.switched).toBe(true);
    expect(result.reason).toBe('already-active');
  });

  it('已经是当前版本也要重刷标记（reindex 等「同版本重建」靠它恢复）', async () => {
    const { service, prisma, meilisearch } = build({ activeVersion: 4 });

    await service.activate('doc_1', 4);

    // reindex 会删掉全部 chunk 再按同一版本号重建，此时 activeVersion 早就等于
    // 目标版本；如果这里短路不翻标记，重建出来的条目全是 isActiveVersion=false，
    // BM25 层会永久空掉。
    expect(meilisearch.setChunkActiveFlags).toHaveBeenCalledWith([
      { chunkId: 'c_old', isActiveVersion: false },
      { chunkId: 'c_new', isActiveVersion: true },
    ]);
    // 章节索引同样要按同一版本重刷，否则 broad 侧仍读不到新版本。
    expect(meilisearch.setSectionActiveFlags).toHaveBeenCalledWith([
      { sectionId: 's_old', isActiveVersion: false },
      { sectionId: 's_new', isActiveVersion: true },
    ]);
    expect(prisma.knowledgeDocument.updateMany).not.toHaveBeenCalled();
  });

  it('已删文档拒绝激活与回滚：不翻标记、不写版本', async () => {
    const { service, prisma, meilisearch } = build({ total: 2, ready: 2 });
    prisma.knowledgeDocument.findUnique.mockResolvedValue({
      id: 'doc_1',
      version: 4,
      activeVersion: 3,
      deletedAt: new Date(),
    });

    const activateResult = await service.activate('doc_1', 4);
    expect(activateResult).toEqual({ switched: false, reason: 'deleted' });

    const rollbackResult = await service.rollback('doc_1', 2);
    expect(rollbackResult).toEqual({ switched: false, reason: 'deleted' });

    expect(meilisearch.setChunkActiveFlags).not.toHaveBeenCalled();
    expect(prisma.knowledgeDocument.updateMany).not.toHaveBeenCalled();
  });
});

/**
 * Task 7：保留期 = 回滚窗口。
 *
 * 旧版本 chunk 不能切完就删——回滚要用它们。只有「切换后稳定 N 天」才清，
 * 而且 PG 与 Meili 两侧一起清（只清一侧，回滚后那一层就是空的）。
 */
describe('KbVersionService.purgeStaleVersions（Task 7）', () => {
  const DAY = 24 * 60 * 60 * 1000;

  const build = (opts: {
    staleDocs: Array<{ id: string; activeVersion: number }>;
    deleteRejects?: boolean;
  }) => {
    const prisma = {
      knowledgeDocument: {
        findMany: jest.fn().mockResolvedValue(opts.staleDocs),
        updateMany: jest.fn(),
      },
      documentChunk: {
        count: jest.fn(),
        findMany: jest.fn(),
        deleteMany: opts.deleteRejects
          ? jest.fn().mockRejectedValue(new Error('db down'))
          : jest.fn().mockResolvedValue({ count: 3 }),
      },
      documentSection: {
        deleteMany: opts.deleteRejects
          ? jest.fn().mockRejectedValue(new Error('db down'))
          : jest.fn().mockResolvedValue({ count: 2 }),
      },
      $queryRawUnsafe: jest.fn(),
    };
    const meilisearch = {
      setChunkActiveFlags: jest.fn(),
      setSectionActiveFlags: jest.fn(),
      deleteChunkVersionsBelow: jest.fn().mockResolvedValue(undefined),
      deleteSectionVersionsBelow: jest.fn().mockResolvedValue(undefined),
      deleteChunksByDocument: jest.fn(),
    };
    const service = new KbVersionService(
      prisma as any,
      meilisearch as any,
      {} as any,
    );
    return { service, prisma, meilisearch };
  };

  it('切换已稳定超过 7 天：两侧都清理旧版本', async () => {
    const { service, prisma, meilisearch } = build({
      staleDocs: [{ id: 'doc_1', activeVersion: 4 }],
    });

    const result = await service.purgeStaleVersions(new Date());

    expect(prisma.knowledgeDocument.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        // 回收站文档保留全部分块，不在这里提前清旧版本。
        where: {
          activeVersionAt: { lt: expect.any(Date) },
          deletedAt: null,
        },
      }),
    );
    expect(prisma.documentChunk.deleteMany).toHaveBeenCalledWith({
      where: { documentId: 'doc_1', documentVersion: { lt: 4 } },
    });
    // section 与 chunk 成对清理：版本条件完全一致。
    expect(prisma.documentSection.deleteMany).toHaveBeenCalledWith({
      where: { documentId: 'doc_1', documentVersion: { lt: 4 } },
    });
    expect(meilisearch.deleteChunkVersionsBelow).toHaveBeenCalledWith(
      'doc_1',
      4,
    );
    // Meili 的章节索引同样按版本清理，两侧保留期一致。
    expect(meilisearch.deleteSectionVersionsBelow).toHaveBeenCalledWith(
      'doc_1',
      4,
    );
    expect(result.documents).toBe(1);
  });

  it('只清旧版本：activeVersion 与 staging 版本不在删除范围内', async () => {
    const { service, prisma } = build({
      staleDocs: [{ id: 'doc_1', activeVersion: 4 }],
    });

    await service.purgeStaleVersions(new Date());

    const expected = { documentId: 'doc_1', documentVersion: { lt: 4 } };
    expect(prisma.documentChunk.deleteMany).toHaveBeenCalledWith({
      where: expected,
    });
    expect(prisma.documentSection.deleteMany).toHaveBeenCalledWith({
      where: expected,
    });
  });

  it('没有到保留期的文档：什么都不做', async () => {
    const { service, prisma, meilisearch } = build({ staleDocs: [] });

    const result = await service.purgeStaleVersions(new Date());

    expect(result).toEqual({ documents: 0, chunks: 0 });
    expect(prisma.documentChunk.deleteMany).not.toHaveBeenCalled();
    expect(meilisearch.deleteChunkVersionsBelow).not.toHaveBeenCalled();
  });

  it('清理失败不抛异常（不能因为清理把主流程带崩）', async () => {
    const { service } = build({
      staleDocs: [{ id: 'doc_1', activeVersion: 4 }],
      deleteRejects: true,
    });

    await expect(service.purgeStaleVersions(new Date())).resolves.toBeDefined();
  });
});
