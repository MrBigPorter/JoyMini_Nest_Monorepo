jest.mock('meilisearch', () => ({ Meilisearch: class {} }));
jest.mock(
  '@api/client/ai-customer/graph/config/intent-domain-registry',
  () => ({
    getIntentDomains: jest.fn(),
  }),
);

import { NotFoundException } from '@nestjs/common';
import { IntentExamplesService } from './intent-examples.service';

const { getIntentDomains } = jest.requireMock(
  '@api/client/ai-customer/graph/config/intent-domain-registry',
) as { getIntentDomains: jest.Mock };

function build(
  options: {
    domains?: { label: string; type?: string }[];
    existingSentences?: string[];
    config?: Record<string, any> | null;
  } = {},
) {
  const prisma: any = {
    $queryRawUnsafe: jest.fn(async (sql: string) => {
      if (sql.includes('SELECT COUNT(*)')) {
        return [{ cnt: options.existingSentences?.length ?? 0 }];
      }
      return (options.existingSentences ?? []).map((sentence) => ({
        sentence,
      }));
    }),
    $executeRawUnsafe: jest.fn(async () => 1),
    intentExampleConfig: {
      findUnique: jest.fn(async () => options.config ?? null),
      findUniqueOrThrow: jest.fn(async () => ({
        ...(options.config ?? {}),
        version: (options.config?.version ?? 1) + 1,
      })),
      create: jest.fn(async ({ data }: any) => ({ version: 1, ...data })),
      update: jest.fn(async () => ({
        version: (options.config?.version ?? 1) + 1,
      })),
      updateMany: jest.fn(async () => ({ count: 1 })),
      upsert: jest.fn(async () => ({})),
    },
    intentExampleVersion: {
      createMany: jest.fn(async () => ({ count: 1 })),
      findUnique: jest.fn(),
      findMany: jest.fn(async () => []),
    },
    intentExample: {
      count: jest.fn(async () => options.existingSentences?.length ?? 0),
    },
    kbGenerationCandidate: {
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
  };
  prisma.$transaction = jest.fn(async (fn: (tx: any) => unknown) => fn(prisma));

  const meilisearchService = {
    indexIntentExamples: jest.fn(async () => ({})),
  } as any;

  const embeddingQueue = {
    add: jest.fn(async () => ({ id: 'job-1' })),
  } as any;

  const auditLog = {
    record: jest.fn(async () => undefined),
    recordTx: jest.fn(async () => ({ id: 'audit-1' })),
  } as any;

  const service = new IntentExamplesService(
    prisma,
    {} as any,
    meilisearchService,
    { get: jest.fn(() => 'local') } as any,
    embeddingQueue,
    auditLog,
  );

  return { service, prisma, meilisearchService, embeddingQueue, auditLog };
}

beforeEach(() => {
  getIntentDomains.mockReset();
  getIntentDomains.mockResolvedValue([{ label: 'rag', type: 'general' }]);
});

describe('IntentExamplesService.appendCandidateExample', () => {
  it('creates a config row when the domain has no admin override', async () => {
    const { service, prisma, embeddingQueue } = build({
      existingSentences: ['existing question'],
      config: null,
    });

    await service.appendCandidateExample(
      'rag',
      'how long do refunds take?',
      { id: 'cand-1', locale: 'en', normalizedHash: 'h1' },
      'admin-1',
    );

    // 双写：运行表通过 embedding job 写入；配置层必须同时有行，
    // 否则 reindexDomain 会用 TS 种子覆盖掉候选。
    expect(prisma.intentExampleConfig.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        domain: 'rag',
        updatedBy: 'admin-1',
      }),
    });
    const created = prisma.intentExampleConfig.create.mock.calls[0][0].data;
    expect(JSON.parse(created.sentences).flat).toEqual([
      'existing question',
      'how long do refunds take?',
    ]);

    expect(embeddingQueue.add).toHaveBeenCalledWith(
      'embed-sentence',
      expect.objectContaining({
        domain: 'rag',
        sentence: 'how long do refunds take?',
        source: 'KB_CANDIDATE',
        candidateId: 'cand-1',
        locale: 'en',
        normalizedHash: 'h1',
      }),
      expect.any(Object),
    );
  });

  it('merges into the existing config sections', async () => {
    const { service, prisma } = build({
      existingSentences: ['existing question'],
      config: {
        domain: 'rag',
        sentences: JSON.stringify({
          flat: ['existing question'],
          sections: [{ section: 'General', sentences: ['existing question'] }],
        }),
      },
    });

    await service.appendCandidateExample('rag', 'where is my parcel?', {
      id: 'cand-2',
    });

    expect(prisma.intentExampleConfig.update).toHaveBeenCalled();
    const updateArgs = prisma.intentExampleConfig.update.mock.calls[0][0];
    expect(updateArgs.where).toEqual({ domain: 'rag' });
    const parsed = JSON.parse(updateArgs.data.sentences);
    expect(parsed.flat).toContain('where is my parcel?');
    expect(parsed.flat).toContain('existing question');
  });

  it('refreshes the BM25 index with the union of old and new sentences', async () => {
    const { service, meilisearchService } = build({
      existingSentences: ['existing question'],
    });

    await service.appendCandidateExample('rag', 'how long do refunds take?', {
      id: 'cand-3',
    });

    expect(meilisearchService.indexIntentExamples).toHaveBeenCalledWith('rag', [
      'existing question',
      'how long do refunds take?',
    ]);
  });

  it('skips duplicates without touching config or queue', async () => {
    const { service, prisma, embeddingQueue } = build({
      existingSentences: ['how long do refunds take?'],
    });

    const result = await service.appendCandidateExample(
      'rag',
      'how long do refunds take?',
      { id: 'cand-4' },
    );

    expect(result.count).toBe(0);
    expect(prisma.intentExampleConfig.create).not.toHaveBeenCalled();
    expect(prisma.intentExampleConfig.update).not.toHaveBeenCalled();
    expect(embeddingQueue.add).not.toHaveBeenCalled();
  });

  it('rejects an unregistered domain', async () => {
    getIntentDomains.mockResolvedValue([{ label: 'order', type: 'business' }]);
    const { service } = build();

    await expect(
      service.appendCandidateExample('rag', 'hello?', { id: 'cand-5' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('IntentExamplesService.reindexDomain', () => {
  it('re-embeds every sentence in the config, including approved candidates', async () => {
    const { service, embeddingQueue } = build({
      config: {
        domain: 'rag',
        sentences: JSON.stringify({
          flat: ['existing question', 'approved candidate question'],
          sections: [
            {
              section: 'General',
              sentences: ['existing question', 'approved candidate question'],
            },
          ],
        }),
      },
    });

    await service.reindexDomain('rag');

    const submitted = embeddingQueue.add.mock.calls.map(
      (call: any[]) => call[1].sentence,
    );
    expect(submitted).toEqual([
      'existing question',
      'approved candidate question',
    ]);
    // reindex 不携带候选溯源：它是全量重建，不是一次候选应用。
    expect(embeddingQueue.add.mock.calls[0][1].candidateId).toBeUndefined();
  });

  it('records the reindex action with sentence counts', async () => {
    const { service, auditLog } = build({
      existingSentences: ['existing question', 'approved candidate question'],
      config: {
        domain: 'rag',
        sentences: JSON.stringify({
          flat: ['existing question', 'approved candidate question'],
        }),
      },
    });

    await service.reindexDomain('rag');

    expect(auditLog.record).toHaveBeenCalledWith({
      module: 'ai-intent-examples',
      action: 'reindex',
      target: 'rag',
      from: 'sentences=2',
      to: 'sentences=2',
    });
  });
});

describe('IntentExamplesService audit', () => {
  it('records replace with before/after sentence counts', async () => {
    const { service, auditLog } = build({
      existingSentences: ['old-1', 'old-2', 'old-3'],
    });

    await service.updateDomain('rag', ['new-1', 'new-2'], 'replace');

    expect(auditLog.record).toHaveBeenCalledWith({
      module: 'ai-intent-examples',
      action: 'replace',
      target: 'rag',
      from: 'sentences=3',
      to: 'sentences=2',
    });
  });

  it('records append with the resulting sentence count', async () => {
    const { service, auditLog } = build({
      existingSentences: ['old-1', 'old-2'],
    });

    await service.updateDomain('rag', ['new-1'], 'append');

    expect(auditLog.record).toHaveBeenCalledWith({
      module: 'ai-intent-examples',
      action: 'append',
      target: 'rag',
      from: 'sentences=2',
      to: 'sentences=3',
    });
  });

  it('does not add a second audit when the append comes from candidate approval', async () => {
    const { service, auditLog } = build({
      existingSentences: ['old-1'],
    });

    await service.appendCandidateExample('rag', 'candidate-1', {
      id: 'cand-9',
    });

    expect(auditLog.record).not.toHaveBeenCalled();
  });
});

describe('IntentExamplesService.removeCandidateExample', () => {
  it('移除候选例句、写 undo-candidate 快照并保留其余例句', async () => {
    const { service, prisma, embeddingQueue, meilisearchService } = build({
      config: {
        domain: 'rag',
        version: 3,
        sentences: JSON.stringify({
          flat: ['keep', 'cand'],
          sections: [{ section: 'General', sentences: ['keep', 'cand'] }],
        }),
      },
    });

    const result = await service.removeCandidateExample(
      'rag',
      { id: 'cand-1', text: 'cand' },
      'admin-1',
    );

    expect(prisma.$executeRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('sentence = $2'),
      'rag',
      'cand',
    );
    expect(prisma.intentExampleVersion.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            mode: 'undo-candidate',
            source: 'kb-candidate',
            candidateId: 'cand-1',
            version: 4,
          }),
        ],
      }),
    );
    // 其余句子的向量本就在表里，撤销只删候选那一行，不再全量重嵌
    // （否则旧 hash 的行不删，整域会多出一份重复副本）。
    expect(embeddingQueue.add).not.toHaveBeenCalled();
    expect(meilisearchService.indexIntentExamples).toHaveBeenCalledWith('rag', [
      'keep',
    ]);
    expect(result).toMatchObject({ removed: 1, count: 1, newVersion: 4 });
  });
});

describe('IntentExamplesService 版本快照与回滚', () => {
  const v1Sentences = JSON.stringify({
    flat: ['refund how long', 'refund status'],
    sections: [
      { section: 'General', sentences: ['refund how long', 'refund status'] },
    ],
  });

  it('替换写入新版本快照，版本号来自配置行', async () => {
    const { service, prisma } = build({
      existingSentences: ['old'],
      config: { domain: 'rag', version: 4, sentences: '{}' },
    });

    await service.updateDomain('rag', ['new one'], 'replace', 'admin-1', 4);

    expect(prisma.intentExampleConfig.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { domain: 'rag', version: 4 },
        data: expect.objectContaining({ version: { increment: 1 } }),
      }),
    );
    expect(prisma.intentExampleVersion.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ version: 5, mode: 'replace' })],
      }),
    );
  });

  it('expectedVersion 不匹配时返回 409，且不写快照', async () => {
    const { service, prisma } = build({
      existingSentences: ['old'],
      config: { domain: 'rag', version: 7, sentences: '{}' },
    });

    await expect(
      service.updateDomain('rag', ['new one'], 'replace', undefined, 4),
    ).rejects.toMatchObject({ status: 409 });
    expect(prisma.intentExampleVersion.createMany).not.toHaveBeenCalled();
  });

  it('回滚按快照写新版本并重建向量', async () => {
    const { service, prisma, embeddingQueue, meilisearchService, auditLog } =
      build({
        existingSentences: ['current'],
        config: { domain: 'rag', version: 2, sentences: '{}' },
      });
    prisma.intentExampleVersion.findUnique.mockResolvedValue({
      id: 'ver-1',
      domain: 'rag',
      version: 1,
      sentences: v1Sentences,
      configHash: 'hash-v1',
      mode: 'replace',
    });

    const result = await service.rollback(
      'rag',
      1,
      { expectedVersion: 2, reason: '误替换' },
      'admin-1',
    );

    expect(prisma.intentExampleConfig.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { domain: 'rag', version: 2 },
        data: expect.objectContaining({
          sentences: v1Sentences,
          configHash: 'hash-v1',
        }),
      }),
    );
    expect(prisma.intentExampleVersion.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            version: 3,
            mode: 'rollback',
            source: 'v1',
          }),
        ],
      }),
    );
    expect(auditLog.recordTx).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({ from: 'v2', to: 'v3', reason: '误替换' }),
    );
    expect(embeddingQueue.add).toHaveBeenCalledTimes(2);
    expect(meilisearchService.indexIntentExamples).toHaveBeenCalledWith('rag', [
      'refund how long',
      'refund status',
    ]);
    expect(result).toMatchObject({ newVersion: 3, restoredFromVersion: 1 });
  });

  it('回滚并发写：CAS 失败返回 409 且不入队', async () => {
    const { service, prisma, embeddingQueue } = build({
      config: { domain: 'rag', version: 2, sentences: '{}' },
    });
    prisma.intentExampleVersion.findUnique.mockResolvedValue({
      domain: 'rag',
      version: 1,
      sentences: v1Sentences,
      configHash: 'hash-v1',
    });
    prisma.intentExampleConfig.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.rollback('rag', 1, { expectedVersion: 2 }),
    ).rejects.toMatchObject({ status: 409 });
    expect(embeddingQueue.add).not.toHaveBeenCalled();
  });

  it('回滚后同步候选状态：配置外的标 SUPERSEDED，回到配置的恢复 APPLIED', async () => {
    const { service, prisma } = build({
      config: { domain: 'rag', version: 2, sentences: '{}' },
    });
    prisma.intentExampleVersion.findUnique.mockResolvedValue({
      domain: 'rag',
      version: 1,
      sentences: v1Sentences,
      configHash: 'hash-v1',
    });
    prisma.kbGenerationCandidate.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 2 });

    await service.rollback('rag', 1, { expectedVersion: 2 });

    expect(prisma.kbGenerationCandidate.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        kind: 'INTENT_EXAMPLE',
        status: 'APPLIED',
        targetDomain: 'rag',
        text: { notIn: ['refund how long', 'refund status'] },
      },
      data: { status: 'SUPERSEDED' },
    });
    expect(prisma.kbGenerationCandidate.updateMany).toHaveBeenNthCalledWith(2, {
      where: {
        kind: 'INTENT_EXAMPLE',
        status: 'SUPERSEDED',
        targetDomain: 'rag',
        appliedAt: { not: null },
        text: { in: ['refund how long', 'refund status'] },
      },
      data: { status: 'APPLIED' },
    });
  });

  it('替换后把配置外的已生效候选标成 SUPERSEDED', async () => {
    const { service, prisma } = build({ existingSentences: ['old'] });

    await service.updateDomain('rag', ['new one'], 'replace');

    expect(prisma.kbGenerationCandidate.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          kind: 'INTENT_EXAMPLE',
          status: 'APPLIED',
          targetDomain: 'rag',
          text: { notIn: ['new one'] },
        }),
        data: { status: 'SUPERSEDED' },
      }),
    );
  });

  it('版本列表不返回句子正文，只给数量', async () => {
    const { service, prisma } = build();
    prisma.intentExampleVersion.findMany.mockResolvedValue([
      { domain: 'rag', version: 2, sentences: v1Sentences, configHash: 'h2' },
    ]);

    const result = await service.listVersions('rag', { pageSize: 10 });

    expect(result.list[0]).not.toHaveProperty('sentences');
    expect(result.list[0]).toMatchObject({ version: 2, sentenceCount: 2 });
  });
});
