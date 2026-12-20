import {
  buildFactContentHash,
  buildFactId,
  KnowledgeFactService,
} from './knowledge-fact.service';
import {
  KNOWLEDGE_FACT_EXTRACTOR_VERSION,
  KnowledgeFactChunkInput,
} from './knowledge-fact.extractor';

const CHUNKS: KnowledgeFactChunkInput[] = [
  {
    id: 'chunk-1',
    chunkIndex: 0,
    sectionIndex: 0,
    headingPath: 'Refund > Timing',
    content: 'Refund arrives in 3-5 business days after approval.',
  },
  {
    id: 'chunk-2',
    chunkIndex: 1,
    sectionIndex: 1,
    headingPath: 'Refund > Fees',
    content: 'Refund fee is 0 for bank transfer.',
  },
];

const EXTRACTED_FACTS = [
  {
    condition: 'after refund approval',
    conclusion: 'refund arrives in 3-5 business days',
    sourceChunkId: 'chunk-1',
    sourceSectionPath: 'Refund > Timing',
  },
  {
    condition: 'bank transfer refund',
    conclusion: 'refund fee is 0',
    sourceChunkId: 'chunk-2',
    sourceSectionPath: 'Refund > Fees',
  },
];

function makeService(
  opts: {
    existing?: Record<string, unknown> | null;
    createdConflict?: boolean;
    chunks?: KnowledgeFactChunkInput[];
    extraction?: unknown;
    txThrows?: boolean;
    docActiveVersion?: number | null;
    versionFactSets?: Record<number, Record<string, unknown> | null>;
  } = {},
) {
  let existing = opts.existing ?? null;
  const create = jest.fn(async ({ data }: any) => {
    if (opts.createdConflict) {
      const error = new Error('unique') as Error & { code?: string };
      error.code = 'P2002';
      throw error;
    }
    existing = {
      id: 'fs-1',
      ...data,
      error: null,
      readyAt: null,
      updatedAt: new Date(),
    };
    return { id: 'fs-1', status: 'pending' };
  });
  const findUnique = jest.fn(async ({ where }: any) => {
    if (where.id) return existing;
    const key = where.documentId_documentVersion;
    if (opts.versionFactSets) {
      return opts.versionFactSets[key.documentVersion] ?? null;
    }
    if (
      existing &&
      (existing as any).documentId === key.documentId &&
      (existing as any).documentVersion === key.documentVersion
    ) {
      return existing;
    }
    return null;
  });
  const updateMany = jest.fn(async ({ where, data }: any) => {
    if (opts.txThrows && data.status === 'ready') return { count: 0 };
    if (existing && (where.id === undefined || where.id === existing.id)) {
      if (
        where.status !== undefined &&
        (existing as any).status !== where.status
      ) {
        return { count: 0 };
      }
      if (
        where.updatedAt !== undefined &&
        (existing as any).updatedAt?.getTime() !== where.updatedAt.getTime()
      ) {
        return { count: 0 };
      }
      existing = { ...existing, ...data };
    }
    return { count: 1 };
  });
  const deleteMany = jest.fn().mockResolvedValue({ count: 0 });
  const createMany = jest.fn().mockResolvedValue({ count: 2 });
  const count = jest.fn().mockResolvedValue(EXTRACTED_FACTS.length);
  const tx = {
    knowledgeFact: { deleteMany, createMany },
    knowledgeFactSet: {
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (opts.txThrows) throw new Error('write failed');
        return updateMany({ where, data });
      }),
    },
  };
  const prisma = {
    knowledgeFactSet: { findUnique, create, updateMany },
    knowledgeFact: { count },
    documentChunk: {
      findMany: jest.fn().mockResolvedValue(opts.chunks ?? CHUNKS),
    },
    knowledgeDocument: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          opts.docActiveVersion === undefined
            ? { activeVersion: 1, deletedAt: null }
            : opts.docActiveVersion === null
              ? null
              : { activeVersion: opts.docActiveVersion, deletedAt: null },
        ),
    },
    $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  const extractor = {
    extract: jest.fn().mockResolvedValue(
      opts.extraction ?? {
        ok: true,
        facts: EXTRACTED_FACTS,
      },
    ),
  };
  const service = new KnowledgeFactService(prisma as never, extractor as never);
  return {
    service,
    prisma,
    extractor,
    tx,
    create,
    findUnique,
    updateMany,
    deleteMany,
    createMany,
    getExisting: () => existing,
  };
}

describe('KnowledgeFactService 事实抽取与幂等', () => {
  it('成功抽取：事务内写事实并把事实集置 ready，factId 稳定唯一', async () => {
    const { service, extractor, createMany, updateMany, create } =
      makeService();

    const result = await service.extractForVersion('doc-1', 2);

    expect(result).toMatchObject({
      status: 'ready',
      factSetId: 'fs-1',
      reused: false,
      factCount: 2,
    });
    expect(extractor.extract).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          documentId: 'doc-1',
          documentVersion: 2,
          status: 'pending',
          extractorVersion: KNOWLEDGE_FACT_EXTRACTOR_VERSION,
        }),
      }),
    );

    const rows = createMany.mock.calls[0][0].data as any[];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      condition: 'after refund approval',
      conclusion: 'refund arrives in 3-5 business days',
      sourceChunkId: 'chunk-1',
      sourceSectionPath: 'Refund > Timing',
      ordinal: 0,
    });
    expect(rows[0].factId).toBe(
      buildFactId({
        documentId: 'doc-1',
        documentVersion: 2,
        sourceChunkId: 'chunk-1',
        condition: 'after refund approval',
        conclusion: 'refund arrives in 3-5 business days',
      }),
    );
    expect(new Set(rows.map((row) => row.factId)).size).toBe(2);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'fs-1', status: 'pending' },
        data: expect.objectContaining({ status: 'ready', error: null }),
      }),
    );
  });

  it('抽取失败：事实集置 failed 并记录原因，事务不写任何事实', async () => {
    const { service, tx, updateMany } = makeService({
      extraction: { ok: false, error: 'batch 0: unparseable output' },
    });

    const result = await service.extractForVersion('doc-1', 2);

    expect(result).toMatchObject({
      status: 'failed',
      factSetId: 'fs-1',
      reused: false,
      factCount: 0,
      error: 'batch 0: unparseable output',
    });
    expect(tx.knowledgeFact.createMany).not.toHaveBeenCalled();
    expect(tx.knowledgeFactSet.updateMany).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'fs-1', status: 'pending' },
        data: expect.objectContaining({
          status: 'failed',
          error: 'batch 0: unparseable output',
        }),
      }),
    );
  });

  it('落库事务失败：不会留下 ready 事实集，置 failed 并记录原因', async () => {
    const { service, updateMany } = makeService({ txThrows: true });

    const result = await service.extractForVersion('doc-1', 2);

    expect(result.status).toBe('failed');
    expect(result.error).toContain('persist failed');
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'fs-1', status: 'pending' },
        data: expect.objectContaining({ status: 'failed' }),
      }),
    );
  });

  it('已有 ready 事实集：重复处理直接复用，不再次调用抽取', async () => {
    const ready = {
      id: 'fs-existing',
      documentId: 'doc-1',
      documentVersion: 2,
      status: 'ready',
      extractorVersion: KNOWLEDGE_FACT_EXTRACTOR_VERSION,
      contentHash: 'hash',
      error: null,
      readyAt: new Date(),
      updatedAt: new Date(),
    };
    const { service, extractor } = makeService({ existing: ready });

    const result = await service.extractForVersion('doc-1', 2);

    expect(result).toMatchObject({
      status: 'ready',
      factSetId: 'fs-existing',
      reused: true,
      factCount: 2,
    });
    expect(extractor.extract).not.toHaveBeenCalled();
  });

  it('force=true 时重新抽取已 ready 的事实集，不复用旧结果', async () => {
    const ready = {
      id: 'fs-existing',
      documentId: 'doc-1',
      documentVersion: 2,
      status: 'ready',
      extractorVersion: 'knowledge-facts-v1',
      contentHash: 'hash',
      error: null,
      readyAt: new Date(),
      updatedAt: new Date(),
    };
    const { service, extractor } = makeService({ existing: ready });

    const result = await service.extractForVersion('doc-1', 2, {
      force: true,
    });

    expect(result).toMatchObject({
      status: 'ready',
      factSetId: 'fs-existing',
      reused: false,
      factCount: 2,
    });
    expect(extractor.extract).toHaveBeenCalledTimes(1);
  });

  it('force=true 时遇到其它实例的活跃 pending 仍让出', async () => {
    const otherPending = {
      id: 'fs-other',
      documentId: 'doc-1',
      documentVersion: 2,
      status: 'pending',
      extractorVersion: KNOWLEDGE_FACT_EXTRACTOR_VERSION,
      contentHash: 'hash',
      error: null,
      readyAt: null,
      updatedAt: new Date(),
    };
    const { service, extractor } = makeService({ existing: otherPending });

    const result = await service.extractForVersion('doc-1', 2, {
      force: true,
    });

    expect(result).toMatchObject({
      status: 'pending',
      factSetId: 'fs-other',
      reused: false,
    });
    expect(extractor.extract).not.toHaveBeenCalled();
  });

  it('并发入库：唯一约束冲突后看到其它实例的活跃 pending，让出且不重复抽取', async () => {
    const otherPending = {
      id: 'fs-other',
      documentId: 'doc-1',
      documentVersion: 2,
      status: 'pending',
      extractorVersion: KNOWLEDGE_FACT_EXTRACTOR_VERSION,
      contentHash: 'hash',
      error: null,
      readyAt: null,
      updatedAt: new Date(),
    };
    const { service, extractor } = makeService({
      createdConflict: true,
      existing: otherPending,
    });

    const result = await service.extractForVersion('doc-1', 2);

    expect(result).toMatchObject({
      status: 'pending',
      factSetId: 'fs-other',
      reused: false,
    });
    expect(extractor.extract).not.toHaveBeenCalled();
  });

  it('过期 pending：CAS 抢占失败时让出，不覆盖其它实例的抽取', async () => {
    const stalePending = {
      id: 'fs-old',
      documentId: 'doc-1',
      documentVersion: 2,
      status: 'pending',
      extractorVersion: KNOWLEDGE_FACT_EXTRACTOR_VERSION,
      contentHash: 'hash',
      error: null,
      readyAt: null,
      updatedAt: new Date(Date.now() - 30 * 60 * 1000),
    };
    const { service, prisma, extractor } = makeService({
      existing: stalePending,
    });
    prisma.knowledgeFactSet.updateMany.mockResolvedValueOnce({ count: 0 });

    const result = await service.extractForVersion('doc-1', 2);

    expect(result.status).toBe('pending');
    expect(extractor.extract).not.toHaveBeenCalled();
  });
});

describe('结构化事实标识稳定与版本隔离', () => {
  it('相同内容重复生成 factId 一致，空白差异不影响', () => {
    const a = buildFactId({
      documentId: 'doc-1',
      documentVersion: 2,
      sourceChunkId: 'chunk-1',
      condition: 'after  approval ',
      conclusion: '3-5   business days',
    });
    const b = buildFactId({
      documentId: 'doc-1',
      documentVersion: 2,
      sourceChunkId: 'chunk-1',
      condition: 'after approval',
      conclusion: '3-5 business days',
    });
    expect(a).toBe(b);
  });

  it('不同文档版本不复用同一 factId', () => {
    const v1 = buildFactId({
      documentId: 'doc-1',
      documentVersion: 1,
      sourceChunkId: 'chunk-1',
      condition: 'after approval',
      conclusion: '3-5 business days',
    });
    const v2 = buildFactId({
      documentId: 'doc-1',
      documentVersion: 2,
      sourceChunkId: 'chunk-1',
      condition: 'after approval',
      conclusion: '3-5 business days',
    });
    expect(v1).not.toBe(v2);
  });

  it('内容哈希对 chunk 顺序不敏感、随内容变化', () => {
    const base = buildFactContentHash({
      documentId: 'doc-1',
      documentVersion: 2,
      extractorVersion: KNOWLEDGE_FACT_EXTRACTOR_VERSION,
      chunks: CHUNKS,
    });
    const reversed = buildFactContentHash({
      documentId: 'doc-1',
      documentVersion: 2,
      extractorVersion: KNOWLEDGE_FACT_EXTRACTOR_VERSION,
      chunks: [...CHUNKS].reverse(),
    });
    const changed = buildFactContentHash({
      documentId: 'doc-1',
      documentVersion: 2,
      extractorVersion: KNOWLEDGE_FACT_EXTRACTOR_VERSION,
      chunks: [CHUNKS[0], { ...CHUNKS[1], content: 'Refund fee is 10.' }],
    });
    expect(base).toBe(reversed);
    expect(base).not.toBe(changed);
  });
});

describe('版本回滚与状态查询', () => {
  const readySet = (version: number, factId: string) => ({
    id: `fs-v${version}`,
    documentId: 'doc-1',
    documentVersion: version,
    status: 'ready',
    extractorVersion: KNOWLEDGE_FACT_EXTRACTOR_VERSION,
    contentHash: `hash-v${version}`,
    error: null,
    readyAt: new Date(),
    facts: [
      {
        factId,
        condition: 'scope',
        conclusion: `conclusion-v${version}`,
        sourceChunkId: `chunk-v${version}`,
        sourceSectionPath: null,
        ordinal: 0,
      },
    ],
  });

  it('回滚只改 activeVersion 指针：读到旧版本事实集，旧事实集保持不变', async () => {
    const v1 = readySet(1, 'fact-v1');
    const v2 = readySet(2, 'fact-v2');
    const { service, findUnique } = makeService({
      docActiveVersion: 1,
      versionFactSets: { 1: v1, 2: v2 },
    });

    const active = await service.getActiveVersionFacts('doc-1');
    expect(active.activeVersion).toBe(1);
    expect(active.factSet?.facts.map((f) => f.factId)).toEqual(['fact-v1']);

    // 模拟回滚到 v1 之前/v2 激活时的视图
    findUnique.mockClear();
    const v1Again = await service.getVersionFacts('doc-1', 1);
    expect(v1Again).toMatchObject({
      status: 'ready',
      facts: [{ factId: 'fact-v1', conclusion: 'conclusion-v1' }],
    });
  });

  it('failed 事实集可查询状态与失败原因，但不返回任何事实', async () => {
    const failed = {
      id: 'fs-failed',
      documentId: 'doc-1',
      documentVersion: 2,
      status: 'failed',
      extractorVersion: KNOWLEDGE_FACT_EXTRACTOR_VERSION,
      contentHash: null,
      error: 'LLM unavailable',
      readyAt: null,
      facts: [{ factId: 'should-not-leak' }],
    };
    const { service } = makeService({
      versionFactSets: { 2: failed },
    });

    const view = await service.getVersionFacts('doc-1', 2);

    expect(view).toMatchObject({
      status: 'failed',
      error: 'LLM unavailable',
      facts: [],
    });
  });

  it('文档不存在时 active 查询返回空', async () => {
    const { service } = makeService({ docActiveVersion: null });
    await expect(service.getActiveVersionFacts('doc-1')).resolves.toEqual({
      activeVersion: null,
      factSet: null,
    });
  });
});
