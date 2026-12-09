import { ConflictException, NotFoundException } from '@nestjs/common';
import { RagDocumentVersionService } from './rag-document-version.service';

const DOC = {
  id: 'doc-1',
  version: 3,
  deletedAt: null,
  title: 'Refund policy',
  domain: 'order',
  locale: 'en',
  keywords: ['refund'],
  contentType: 'policy',
  priority: 'P1',
  content: 'current content',
  contentHash: 'hash-current',
};

const SNAPSHOT_V2 = {
  id: 'ver-2',
  documentId: 'doc-1',
  version: 2,
  content: 'old content',
  contentHash: 'hash-v2',
  title: 'Refund policy v2',
  domain: 'order',
  locale: 'en',
  keywords: ['refund', 'return'],
  contentType: 'policy',
  priority: 'P1',
  source: 'update',
  restoredFromVersion: null,
  createdBy: 'admin-1',
  createdAt: new Date('2026-12-01T00:00:00Z'),
};

function buildService(
  overrides: {
    updateCount?: number[];
    enqueueReject?: Error;
  } = {},
) {
  const updateCounts = [...(overrides.updateCount ?? [1])];
  const tx = {
    knowledgeDocument: {
      updateMany: jest.fn(async () => ({
        count: updateCounts.length > 1 ? updateCounts.shift() : updateCounts[0],
      })),
      findUniqueOrThrow: jest.fn(async () => ({ ...DOC, version: 4 })),
    },
    documentChunk: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    knowledgeDocumentVersion: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const prisma = {
    knowledgeDocument: {
      findUnique: jest.fn().mockResolvedValue(DOC),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    knowledgeDocumentVersion: {
      findUnique: jest.fn().mockResolvedValue(SNAPSHOT_V2),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest
      .fn()
      .mockImplementation(async (fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  const chunkService = {
    chunkForIngest: jest.fn().mockResolvedValue({
      sections: [],
      chunks: [{ index: 0, content: 'old content', tokenCount: 2 }],
    }),
  };
  const qualityService = {
    check: jest.fn().mockReturnValue({
      overallScore: 88,
      flags: [],
      checks: { emptyContent: { passed: true } },
    }),
    computeDiff: jest
      .fn()
      .mockReturnValue({ contentMatch: false, diffRanges: [], wer: 0.5 }),
  };
  const queue = {
    add: overrides.enqueueReject
      ? jest.fn().mockRejectedValue(overrides.enqueueReject)
      : jest.fn().mockResolvedValue({ id: 'job-1' }),
  };
  const auditLog = { recordTx: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
  const documentPersistence = {
    persistVersion: jest
      .fn()
      .mockResolvedValue({ sectionCount: 0, chunkCount: 1 }),
  };

  const service = new RagDocumentVersionService(
    prisma as never,
    chunkService as never,
    qualityService as never,
    documentPersistence as never,
    queue as never,
    auditLog as never,
  );

  return {
    service,
    prisma,
    tx,
    chunkService,
    qualityService,
    documentPersistence,
    queue,
    auditLog,
  };
}

describe('RagDocumentVersionService', () => {
  it('列表不返回正文，只给长度，并按版本倒序游标分页', async () => {
    const { service, prisma } = buildService();
    prisma.knowledgeDocumentVersion.findMany.mockResolvedValue([
      { ...SNAPSHOT_V2, version: 3, content: 'latest' },
      { ...SNAPSHOT_V2, version: 2 },
    ]);

    const result = await service.listVersions('doc-1', {
      cursor: 4,
      pageSize: 1,
    });

    expect(prisma.knowledgeDocumentVersion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { documentId: 'doc-1', version: { lt: 4 } },
        take: 2,
      }),
    );
    expect(result.list).toHaveLength(1);
    expect(result.list[0]).not.toHaveProperty('content');
    expect(result.list[0].contentLength).toBe('latest'.length);
    expect(result.nextCursor).toBe(3);
  });

  it('单版本不存在时返回 404', async () => {
    const { service, prisma } = buildService();
    prisma.knowledgeDocumentVersion.findUnique.mockResolvedValue(null);

    await expect(service.getVersion('doc-1', 9)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('diff 以目标快照正文为 from、当前正文为 to', async () => {
    const { service, qualityService } = buildService();

    const result = await service.diffVersion('doc-1', 2);

    expect(qualityService.computeDiff).toHaveBeenCalledWith(
      'old content',
      'current content',
    );
    expect(result).toMatchObject({ fromVersion: 2, toVersion: 3 });
  });

  it('回滚创建新版本：正文快照、chunks、审计同事务，入队成功 queued=true', async () => {
    const { service, tx, chunkService, documentPersistence, auditLog, queue } =
      buildService();

    const result = await service.rollback(
      'doc-1',
      2,
      { expectedVersion: 3, reason: '误改' },
      'admin-9',
    );

    expect(tx.knowledgeDocument.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'doc-1', version: 3, deletedAt: null },
        data: expect.objectContaining({ content: 'old content' }),
      }),
    );
    expect(chunkService.chunkForIngest).toHaveBeenCalledWith(
      'old content',
      'Refund policy v2',
    );
    // 回滚同样走统一持久化入口，section 与 chunk 按新版本 4 写入。
    expect(documentPersistence.persistVersion).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ id: 'doc-1', version: 4 }),
      expect.objectContaining({ chunks: expect.any(Array) }),
      4,
    );
    expect(tx.knowledgeDocumentVersion.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            version: 4,
            source: 'rollback',
            restoredFromVersion: 2,
            createdBy: 'admin-9',
          }),
        ],
      }),
    );
    expect(auditLog.recordTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ from: 'v3', to: 'v4', reason: '误改' }),
    );
    expect(queue.add).toHaveBeenCalled();
    expect(result).toMatchObject({
      restoredFromVersion: 2,
      newVersion: 4,
      queued: true,
    });
  });

  it('同一 expectedVersion 的并发回滚只有一个成功，另一个 409 且不入队', async () => {
    const { service, queue } = buildService({ updateCount: [1, 0] });

    const first = await service.rollback('doc-1', 2, { expectedVersion: 3 });
    expect(first.queued).toBe(true);

    await expect(
      service.rollback('doc-1', 2, { expectedVersion: 3 }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('目标版本等于当前最新版本时拒绝回滚', async () => {
    const { service, prisma } = buildService();
    prisma.knowledgeDocumentVersion.findUnique.mockResolvedValue({
      ...SNAPSHOT_V2,
      version: 3,
    });
    await expect(
      service.rollback('doc-1', 3, { expectedVersion: 3 }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('入队失败不回滚已恢复的正文，返回 queued=false 并持久化失败阶段', async () => {
    const { service, prisma } = buildService({
      enqueueReject: new Error('redis down'),
    });

    const result = await service.rollback('doc-1', 2, {
      expectedVersion: 3,
    });

    expect(result.queued).toBe(false);
    expect(prisma.knowledgeDocument.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          processStatus: 'failed',
          processFailedStage: 'enqueue',
        }),
      }),
    );
  });
});
