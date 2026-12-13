// 依赖链会加载 meilisearch、p-limit 等 ESM 包（jest 不转译 node_modules），先占位替掉。
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));
jest.mock('p-limit', () => ({
  __esModule: true,
  default:
    () =>
    <T>(fn: () => Promise<T>) =>
      fn(),
}));

import { RagRecycleService } from './rag-recycle.service';

/**
 * 回收站清理：超过保留期（30 天）的软删文档才物理删除。
 * 顺序固定为「先 Meili、后事务」，恢复竞态用条件删除 + 回滚兜底。
 */
describe('RagRecycleService.purgeExpiredDeleted', () => {
  const NOW = new Date('2026-03-01T00:00:00Z');
  const DAY = 24 * 60 * 60 * 1000;

  function build(docs: Array<Record<string, unknown>> = []) {
    const tx = {
      kbGenerationCandidate: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      kbGenerationRun: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      kbSyntheticGolden: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      knowledgeDocument: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const prisma = {
      knowledgeDocument: { findMany: jest.fn().mockResolvedValue(docs) },
      $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    };
    const meilisearch = {
      deleteChunksByDocument: jest.fn().mockResolvedValue(true),
    };
    const auditLog = { recordTx: jest.fn().mockResolvedValue(undefined) };

    const service = new RagRecycleService(
      prisma as any,
      meilisearch as any,
      auditLog as any,
    );
    return { service, prisma, tx, meilisearch, auditLog };
  }

  const doc = { id: 'doc-1', docId: 'refund-policy', locale: 'en' };

  it('只取 deletedAt 早于 now-30 天的文档', async () => {
    const { service, prisma } = build([]);

    await service.purgeExpiredDeleted(NOW);

    const [args] = prisma.knowledgeDocument.findMany.mock.calls[0];
    expect(args.where.deletedAt.lte).toEqual(
      new Date(NOW.getTime() - 30 * DAY),
    );
    expect(args.take).toBe(100);
  });

  it('先删 Meili，再在事务内删子表、文档并写聚合审计', async () => {
    const { service, tx, meilisearch, auditLog } = build([doc]);

    const result = await service.purgeExpiredDeleted(NOW);

    expect(result).toEqual({ documents: 1, skipped: 0 });
    expect(meilisearch.deleteChunksByDocument).toHaveBeenCalledWith('doc-1');

    // 三张生成表显式清理（没有 FK 级联）。
    expect(tx.kbGenerationCandidate.deleteMany).toHaveBeenCalledWith({
      where: { documentId: 'doc-1' },
    });
    expect(tx.kbGenerationRun.deleteMany).toHaveBeenCalledWith({
      where: { documentId: 'doc-1' },
    });
    expect(tx.kbSyntheticGolden.deleteMany).toHaveBeenCalledWith({
      where: { documentId: 'doc-1' },
    });
    // 条件删除：只有仍处于删除态且仍超期才删。
    expect(tx.knowledgeDocument.deleteMany).toHaveBeenCalledWith({
      where: {
        id: 'doc-1',
        deletedAt: { lte: new Date(NOW.getTime() - 30 * DAY) },
      },
    });
    // 永久删除不可撤销：审计必须与删除在同一事务里写。
    expect(auditLog.recordTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        module: 'knowledge-base',
        action: 'purge',
        target: 'doc-1',
      }),
    );

    // Meili 必须先于事务执行，避免删掉数据库后 Meili 不可用留下孤儿索引。
    const meiliOrder =
      meilisearch.deleteChunksByDocument.mock.invocationCallOrder[0];
    const txOrder = tx.knowledgeDocument.deleteMany.mock.invocationCallOrder[0];
    expect(meiliOrder).toBeLessThan(txOrder);
  });

  it('判定后被恢复（条件删除命中 0）：整笔事务回滚，不删数据', async () => {
    const { service, tx, auditLog } = build([doc]);
    tx.knowledgeDocument.deleteMany.mockResolvedValue({ count: 0 });

    const result = await service.purgeExpiredDeleted(NOW);

    expect(result).toEqual({ documents: 0, skipped: 1 });
    expect(auditLog.recordTx).not.toHaveBeenCalled();
  });

  it('审计写失败时整笔回滚：文档保留，计数为跳过', async () => {
    const { service, auditLog } = build([doc]);
    auditLog.recordTx.mockRejectedValue(new Error('audit down'));

    const result = await service.purgeExpiredDeleted(NOW);

    expect(result).toEqual({ documents: 0, skipped: 1 });
  });

  it('Meili 不可用时跳过该文档，保留数据等下次重试', async () => {
    const { service, prisma, meilisearch, auditLog } = build([doc]);
    meilisearch.deleteChunksByDocument.mockRejectedValue(
      new Error('meili down'),
    );

    const result = await service.purgeExpiredDeleted(NOW);

    expect(result).toEqual({ documents: 0, skipped: 1 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(auditLog.recordTx).not.toHaveBeenCalled();
  });

  it('Meili client 不可用（返回 false）同样跳过，不删数据库', async () => {
    const { service, prisma, meilisearch } = build([doc]);
    meilisearch.deleteChunksByDocument.mockResolvedValue(false);

    const result = await service.purgeExpiredDeleted(NOW);

    expect(result).toEqual({ documents: 0, skipped: 1 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('重跑幂等：没有超期文档时什么都不做', async () => {
    const { service, prisma, meilisearch } = build([]);

    await expect(service.purgeExpiredDeleted(NOW)).resolves.toEqual({
      documents: 0,
      skipped: 0,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(meilisearch.deleteChunksByDocument).not.toHaveBeenCalled();
  });
});
