import { RagEmbeddingProcessor } from './rag-embedding.processor';

// RagEmbeddingService 会连带加载 meilisearch（ESM，jest 不转译 node_modules）。
// 这里测的是 processor 的状态语义，不需要真实服务，直接 mock 掉整条依赖链。
jest.mock('./rag-embedding.service', () => ({ RagEmbeddingService: class {} }));
jest.mock('./rag-index-reconcile.service', () => ({
  RagIndexReconcileService: class {},
}));
jest.mock('@api/client/ai-customer/knowledge/kb-version.service', () => ({
  KbVersionService: class {},
}));

interface EmbedResult {
  successCount: number;
  failCount: number;
  errors: { chunkIndex: number; reason: string }[];
  durationMs: number;
}

/**
 * 任务 5.1：处理状态必须如实反映进度。
 *
 *   - 已删/不存在文档 → 任务 no-op
 *   - 全部 chunk 向量化成功 → 先写 embedded，激活成功后才写 indexed
 *   - 激活失败 → 持久化 activate 失败，状态留在 embedded，不重跑向量化
 *   - 向量化失败 → 只在最后一次重试落库原因
 */
describe('RagEmbeddingProcessor 状态语义', () => {
  const ok = (): EmbedResult => ({
    successCount: 3,
    failCount: 0,
    errors: [],
    durationMs: 10,
  });

  const makeJob = (attemptsMade = 0, data: Record<string, unknown> = {}) =>
    ({
      id: 'job-1',
      data: { documentId: 'doc-1', ...data },
      opts: { attempts: 3 },
      attemptsMade,
    }) as any;

  const makeProcessor = (
    opts: {
      result?: EmbedResult;
      doc?: { version: number; deletedAt: Date | null } | null;
      activate?: jest.Mock;
      reconcile?: jest.Mock;
    } = {},
  ) => {
    const embedding = {
      embedDocument: jest.fn().mockResolvedValue(opts.result ?? ok()),
      indexVersionChunks: jest.fn().mockResolvedValue(3),
      summarizeDocumentSections: jest.fn().mockResolvedValue({
        total: 2,
        reused: 0,
        generated: 2,
        extractive: 0,
        embeddingFailures: 0,
        durationMs: 1,
      }),
    };
    const prisma = {
      knowledgeDocument: {
        findUnique: jest
          .fn()
          .mockResolvedValue(
            opts.doc === undefined ? { version: 3, deletedAt: null } : opts.doc,
          ),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const kbVersion = {
      activate:
        opts.activate ?? jest.fn().mockResolvedValue({ switched: true }),
    };
    const reconcile = {
      reconcileDocument:
        opts.reconcile ??
        jest.fn().mockResolvedValue({
          documentId: 'doc-1',
          activeVersion: 3,
          cleared: false,
          chunks: { pg: 3, meili: 3, deleted: 0, added: 0, skipped: 0 },
          sections: { pg: 1, meili: 1, deleted: 0, added: 0, skipped: 0 },
        }),
    };
    const knowledgeFacts = {
      extractForVersion: jest.fn().mockResolvedValue({
        status: 'ready',
        factSetId: 'fs-1',
        reused: false,
        factCount: 2,
      }),
    };
    const processor = new RagEmbeddingProcessor(
      embedding as any,
      prisma as any,
      kbVersion as any,
      reconcile as any,
      knowledgeFacts as any,
    );
    return {
      processor,
      prisma,
      kbVersion,
      embedding,
      reconcile,
      knowledgeFacts,
    };
  };

  const statusWrites = (prisma: any) =>
    prisma.knowledgeDocument.updateMany.mock.calls.map(
      ([args]: any[]) => args.data.processStatus,
    );

  it('文档已被删除：任务直接 no-op，不向量化、不改状态', async () => {
    const { processor, prisma, embedding } = makeProcessor({
      doc: { version: 3, deletedAt: new Date() },
    });

    await processor.process(makeJob());

    expect(embedding.embedDocument).not.toHaveBeenCalled();
    expect(prisma.knowledgeDocument.updateMany).not.toHaveBeenCalled();
  });

  it('文档不存在：任务直接 no-op', async () => {
    const { processor, embedding } = makeProcessor({ doc: null });

    await processor.process(makeJob());

    expect(embedding.embedDocument).not.toHaveBeenCalled();
  });

  it('有失败 chunk：抛异常交给重试，不写任何完成状态', async () => {
    const { processor, prisma } = makeProcessor({
      result: {
        successCount: 2,
        failCount: 1,
        errors: [{ chunkIndex: 3, reason: '429 rate limited' }],
        durationMs: 10,
      },
    });

    await expect(processor.process(makeJob())).rejects.toThrow(
      '1 chunk(s) failed embedding for doc-1',
    );

    expect(prisma.knowledgeDocument.updateMany).not.toHaveBeenCalled();
  });

  it('全部成功：先记 embedded，激活成功后记 indexed 并清空失败字段', async () => {
    const { processor, prisma } = makeProcessor();

    await processor.process(makeJob());

    const calls = prisma.knowledgeDocument.updateMany.mock.calls;
    expect(calls[0][0]).toEqual({
      where: { id: 'doc-1', deletedAt: null },
      data: { processStatus: 'embedded' },
    });
    expect(calls[1][0].data).toMatchObject({
      processStatus: 'indexed',
      processError: null,
      processFailedAt: null,
      processFailedStage: null,
      processAttempts: 0,
    });
  });

  it('带 targetVersion：成功后尝试切换指定的对外版本', async () => {
    const { processor, kbVersion } = makeProcessor();

    await processor.process(makeJob(0, { targetVersion: 4 }));

    expect(kbVersion.activate).toHaveBeenCalledWith('doc-1', 4, {
      trigger: 'upload',
    });
  });

  it('不带 targetVersion（reindex/updateContent 等老路径）：用文档当前版本激活', async () => {
    const { processor, kbVersion } = makeProcessor();

    await processor.process(makeJob());

    // 这些路径照样会写出 isActiveVersion=false 的条目；不激活的话
    // BM25 层就永久空着。回退到 document.version 是唯一安全的兜底。
    expect(kbVersion.activate).toHaveBeenCalledWith('doc-1', 3, {
      trigger: 'upload',
    });
  });

  it('切换被门挡下：状态留 embedded，持久化 activate 失败，任务不抛', async () => {
    const { processor, prisma, reconcile } = makeProcessor({
      activate: jest.fn().mockResolvedValue({
        switched: false,
        reason: 'chunks-not-ready',
      }),
    });

    await expect(processor.process(makeJob())).resolves.toBeUndefined();

    expect(statusWrites(prisma)).toEqual(['embedded']);
    const [, failure] = prisma.knowledgeDocument.updateMany.mock.calls;
    expect(failure[0].data).toMatchObject({
      processFailedStage: 'activate',
      processAttempts: { increment: 1 },
    });
    expect(failure[0].data.processError).toContain('chunks-not-ready');
    // 没激活就没有「对外版本」，不做对账。
    expect(reconcile.reconcileDocument).not.toHaveBeenCalled();
  });

  it('切换抛错：同样只记 activate 失败，不抛给 BullMQ 重跑向量化', async () => {
    const { processor, prisma } = makeProcessor({
      activate: jest.fn().mockRejectedValue(new Error('meili down')),
    });

    await expect(processor.process(makeJob())).resolves.toBeUndefined();

    expect(statusWrites(prisma)).toEqual(['embedded']);
    expect(
      prisma.knowledgeDocument.updateMany.mock.calls[1][0].data,
    ).toMatchObject({
      processFailedStage: 'activate',
      processError: 'meili down',
    });
  });

  it('向量化后按目标版本补索引，覆盖 force=false 跳过的复用行', async () => {
    const { processor, embedding } = makeProcessor();

    await processor.process(makeJob(0, { targetVersion: 7 }));

    expect(embedding.indexVersionChunks).toHaveBeenCalledWith('doc-1', 7);
    // 补索引必须在摘要与激活之前完成，否则 indexed 状态会先于索引完整性。
    expect(
      embedding.indexVersionChunks.mock.invocationCallOrder[0],
    ).toBeLessThan(
      embedding.summarizeDocumentSections.mock.invocationCallOrder[0],
    );
  });

  it('激活成功后 best-effort 对账两个索引', async () => {
    const { processor, reconcile } = makeProcessor();

    await processor.process(makeJob());

    expect(reconcile.reconcileDocument).toHaveBeenCalledWith('doc-1');
  });

  it('对账失败只记 warning：状态保持 indexed、不写失败字段、不抛给 BullMQ', async () => {
    const { processor, prisma, reconcile } = makeProcessor({
      reconcile: jest.fn().mockRejectedValue(new Error('meili down')),
    });

    await expect(processor.process(makeJob())).resolves.toBeUndefined();

    // 只有 embedded、indexed 两次状态写入；没有 activate 失败落库。
    expect(statusWrites(prisma)).toEqual(['embedded', 'indexed']);
    expect(reconcile.reconcileDocument).toHaveBeenCalled();
  });

  it('onFailed 非最后一次尝试：只记日志，不落库', async () => {
    const { processor, prisma } = makeProcessor();

    await processor.onFailed(makeJob(1), new Error('boom'));

    expect(prisma.knowledgeDocument.updateMany).not.toHaveBeenCalled();
  });

  it('onFailed 最后一次尝试：持久化 embedding 失败并截断原因', async () => {
    const { processor, prisma } = makeProcessor();
    const longMessage = 'x'.repeat(800);

    await processor.onFailed(makeJob(3), new Error(longMessage));

    const [args] = prisma.knowledgeDocument.updateMany.mock.calls[0];
    expect(args.where).toEqual({ id: 'doc-1', deletedAt: null });
    expect(args.data.processFailedStage).toBe('embedding');
    expect(args.data.processError).toHaveLength(500);
    expect(args.data.processAttempts).toEqual({ increment: 1 });
  });
});
