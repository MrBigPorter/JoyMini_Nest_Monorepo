// 依赖链会加载 meilisearch、p-limit、uuid 等 ESM 包（jest 不转译 node_modules）。
// 本用例只测 uploadFile 的写入路径，不走向量化 / 上传 / AI，
// 所以把这些协作者整条 mock 掉，只保留被测服务本身。
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));
jest.mock('p-limit', () => ({
  __esModule: true,
  default: (_n: number) => (fn: () => any) => fn(),
}));
jest.mock('./rag-embedding.service', () => ({ RagEmbeddingService: class {} }));
jest.mock('./rag-quality.service', () => ({ RagQualityService: class {} }));
jest.mock('@api/common/upload/upload.service', () => ({
  UploadService: class {},
}));
jest.mock('@api/common/ai/ai.service', () => ({ AiService: class {} }));
jest.mock('@api/common/prisma/prisma.service', () => ({
  PrismaService: class {},
}));
// PDF 提取链路：Unstructured 不可用（快速失败），pdf-parse 返回可控页数。
jest.mock('axios', () => ({
  __esModule: true,
  default: {
    post: jest.fn().mockRejectedValue(new Error('unstructured down')),
  },
}));
jest.mock('pdf-parse', () => ({
  PDFParse: class {
    async getText() {
      return { text: 'PDF body', total: 3 };
    }
  },
}));

const mockConfig: { values: Record<string, unknown> } = { values: {} };
jest.mock('../ai-config/ai-config.runtime', () => ({
  getAiConfig: (key: string) => mockConfig.values[key],
}));

import { UnprocessableEntityException } from '@nestjs/common';
import { RagSyncService } from './rag-sync.service';
import { RagFileValidationService } from './rag-file-validation.service';
import { sha256 } from '@api/common/crypto.util';

/**
 * Task 4：更新文档时不再删旧 chunk，改为「追加新版本」。
 *
 * 旧 chunk 一旦被删，检索在这个窗口里就查不到任何东西（用户得到"没有相关政策"）。
 * 保留旧版本 + 新版本并存，由 activeVersion 决定读哪一份。
 */
describe('RagSyncService 更新路径改为追加（Task 4）', () => {
  const build = (existingDoc: any = { id: 'doc_1', version: 2 }) => {
    const prisma: any = {
      knowledgeDocument: {
        findUnique: jest.fn().mockResolvedValue(existingDoc),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({
          id: 'doc_1',
          version: data?.version ?? 2,
          domain: 'wallet',
          content: data?.content ?? '退款 5 个工作日到账',
          contentHash:
            data?.contentHash ?? sha256(data?.content ?? '退款 5 个工作日到账'),
        })),
        create: jest.fn().mockImplementation(async ({ data }: any) => ({
          id: 'doc_new',
          version: 1,
          ...data,
        })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      knowledgeDocumentVersion: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      documentChunk: {
        deleteMany: jest.fn().mockResolvedValue({ count: 3 }),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    prisma.$transaction = jest.fn(async (fn: (tx: any) => unknown) =>
      fn(prisma),
    );

    const ragChunkService = {
      chunkForIngest: jest.fn().mockResolvedValue({
        sections: [],
        chunks: [{ index: 0, content: '退款 5 个工作日', tokenCount: 10 }],
      }),
    };
    const ragQualityService = {
      check: jest
        .fn()
        .mockReturnValue({ passed: true, overallScore: 90, flags: [] }),
    };
    const queue = { add: jest.fn().mockResolvedValue({ id: 'job-1' }) };
    const documentPersistence = {
      persistVersion: jest
        .fn()
        .mockResolvedValue({ sectionCount: 0, chunkCount: 1 }),
    };

    const service = new RagSyncService(
      prisma as any,
      ragChunkService as any,
      {} as any, // ragEmbeddingService
      ragQualityService as any,
      documentPersistence as any,
      new RagFileValidationService(),
      {} as any, // uploadService
      { resolve: jest.fn(async (domain: string) => domain) } as any, // knowledgeDomainService
      queue as any,
    );

    return { service, prisma, queue, documentPersistence };
  };

  const file = {
    originalname: 'refund.md',
    buffer: Buffer.from(
      '---\ntitle: 退款政策\ndomain: wallet\ndocId: refund-policy\n---\n\n退款 5 个工作日到账\n',
      'utf-8',
    ),
  } as any;

  it('不删除旧版本 chunk（旧版本要留给回滚和读请求）', async () => {
    const { service, prisma } = build();

    await service.uploadFile(file);

    expect(prisma.documentChunk.deleteMany).not.toHaveBeenCalled();
  });

  it('新 chunk 带新版本号，且入队任务携带 targetVersion', async () => {
    const { service, prisma, queue, documentPersistence } = build();

    await service.uploadFile(file);

    // section 与 chunk 走统一持久化入口，版本号取递增后的 3。
    expect(documentPersistence.persistVersion).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'doc_1', version: 3 }),
      expect.objectContaining({ chunks: expect.any(Array) }),
      3,
    );

    // 上传覆盖同样要在历史里留下这一版。
    expect(prisma.knowledgeDocumentVersion.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ version: 3, source: 'upload' })],
      }),
    );

    expect(queue.add).toHaveBeenCalledWith(
      'embed',
      {
        documentId: 'doc_1',
        targetVersion: 3,
        force: false,
        trigger: 'upload',
      },
      { jobId: 'rag-doc-doc_1-v3' },
    );
  });

  it('上传写入的 contentHash 等于正文 sha256', async () => {
    const { service, prisma } = build();

    await service.uploadFile(file);

    const [updateArgs] = prisma.knowledgeDocument.update.mock.calls[0];
    expect(updateArgs.data.contentHash).toBe(sha256(updateArgs.data.content));
  });

  it('新建文档时 activeVersion 从 0 开始，首轮激活才会真正翻标记', async () => {
    const { service, prisma } = build(null);

    await service.uploadFile(file);

    const [createArgs] = prisma.knowledgeDocument.create.mock.calls[0];
    // version=1 且 activeVersion=1 会让 activate 走 already-active 短路，
    // 而那时 chunk 的 isActiveVersion 还是 false —— 文档将永远搜不到。
    expect(createArgs.data.activeVersion).toBe(0);
  });

  it('命中回收站文档时上传复活：清删除标记与失败字段', async () => {
    const { service, prisma } = build({
      id: 'doc_1',
      version: 2,
      deletedAt: new Date('2026-01-01T00:00:00Z'),
      processError: 'redis down',
      processFailedStage: 'enqueue',
      processAttempts: 2,
    });

    await service.uploadFile(file);

    const [updateArgs] = prisma.knowledgeDocument.update.mock.calls[0];
    expect(updateArgs.data).toMatchObject({
      deletedAt: null,
      processError: null,
      processFailedAt: null,
      processFailedStage: null,
      processAttempts: 0,
    });
    // 复活走的是 update 同一条业务键记录，不会新建重复文档。
    expect(prisma.knowledgeDocument.create).not.toHaveBeenCalled();
  });

  it('入队失败持久化 enqueue 失败并返回 503，不假装上传成功', async () => {
    const { service, prisma, queue } = build();
    queue.add.mockRejectedValue(new Error('redis down'));

    await expect(service.uploadFile(file)).rejects.toMatchObject({
      status: 503,
    });

    // 文件与分块已落库，但入队失败必须如实回报；失败字段供页面提示重试。
    expect(prisma.knowledgeDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc_1', deletedAt: null },
      data: expect.objectContaining({
        processStatus: 'failed',
        processFailedStage: 'enqueue',
        processError: 'redis down',
        processAttempts: { increment: 1 },
      }),
    });
  });
});

/**
 * 入库健壮性：校验、解析失败落库、解析元数据。
 */
describe('RagSyncService 入库健壮性', () => {
  const build = (existingDoc: any = { id: 'doc_1', version: 2 }) => {
    const prisma: any = {
      knowledgeDocument: {
        findUnique: jest.fn().mockResolvedValue(existingDoc),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({
          id: 'doc_1',
          version: data?.version ?? 2,
          domain: 'wallet',
          content: data?.content ?? '',
        })),
        create: jest.fn().mockImplementation(async ({ data }: any) => ({
          id: 'doc_new',
          version: 1,
          ...data,
        })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      knowledgeDocumentVersion: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      documentChunk: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    prisma.$transaction = jest.fn(async (fn: (tx: any) => unknown) =>
      fn(prisma),
    );

    const service = new RagSyncService(
      prisma as any,
      {
        chunkForIngest: jest.fn().mockResolvedValue({
          sections: [],
          chunks: [{ index: 0, content: '正文', tokenCount: 10 }],
        }),
      } as any,
      {} as any,
      {
        check: jest
          .fn()
          .mockReturnValue({ passed: true, overallScore: 90, flags: [] }),
      } as any,
      {
        persistVersion: jest
          .fn()
          .mockResolvedValue({ sectionCount: 0, chunkCount: 1 }),
      } as any,
      new RagFileValidationService(),
      {} as any,
      { resolve: jest.fn(async (domain: string) => domain) } as any,
      { add: jest.fn().mockResolvedValue({ id: 'job-1' }) } as any,
    );

    return { service, prisma };
  };

  const badMd = {
    originalname: 'broken.md',
    size: 10,
    buffer: Buffer.from('no frontmatter here', 'utf-8'),
  } as any;
  const goodMd = {
    originalname: 'refund.md',
    size: 40,
    buffer: Buffer.from(
      '---\ntitle: 退款\ndomain: wallet\ndocId: refund-policy\n---\n\n退款 5 个工作日到账\n',
      'utf-8',
    ),
  } as any;
  const pdf = {
    originalname: 'policy.pdf',
    size: 20,
    buffer: Buffer.from('%PDF-1.7\nbody', 'latin1'),
    mimetype: 'application/pdf',
  } as any;

  beforeEach(() => {
    mockConfig.values = {};
  });

  it('解析失败（已有文档）只更新失败字段，返回 422 带 documentId', async () => {
    const { service, prisma } = build();

    await expect(service.uploadFile(badMd)).rejects.toMatchObject({
      status: 422,
    });

    expect(prisma.knowledgeDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc_1', deletedAt: null },
      data: expect.objectContaining({
        processStatus: 'failed',
        processFailedStage: 'parse',
        processAttempts: { increment: 1 },
      }),
    });
    // 正文与版本绝对不能被失败路径改写。
    expect(prisma.knowledgeDocument.update).not.toHaveBeenCalled();
  });

  it('解析失败且无文档：可确定 domain 时建不可检索 stub', async () => {
    const { service, prisma } = build(null);

    await expect(
      service.uploadFile(badMd, { domain: 'wallet' }),
    ).rejects.toMatchObject({
      status: 422,
      response: expect.objectContaining({ documentId: 'doc_new' }),
    });

    expect(prisma.knowledgeDocument.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          isActive: false,
          activeVersion: 0,
          processFailedStage: 'parse',
        }),
      }),
    );
  });

  it('解析失败且无法确定 domain：不建 stub，返回 persisted=false', async () => {
    const { service, prisma } = build(null);

    await expect(service.uploadFile(badMd)).rejects.toMatchObject({
      status: 422,
      response: expect.objectContaining({ persisted: false }),
    });
    expect(prisma.knowledgeDocument.create).not.toHaveBeenCalled();
  });

  it('解析超时按 parse 失败落库，不无限等待', async () => {
    const { service, prisma } = build();
    mockConfig.values['ingest.parseTimeoutMs'] = 10;
    (service as any).extractors = [
      { canHandle: () => true, extract: () => new Promise(() => {}) },
    ];

    await expect(service.uploadFile(goodMd)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(prisma.knowledgeDocument.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ processFailedStage: 'parse' }),
      }),
    );
  });

  it('Markdown 上传写入解析来源元数据（pageCount 为 null）', async () => {
    const { service, prisma } = build();

    await service.uploadFile(goodMd);

    const [updateArgs] = prisma.knowledgeDocument.update.mock.calls[0];
    expect(updateArgs.data).toMatchObject({
      sourceFormat: 'md',
      mimeType: 'text/markdown',
      fileSize: goodMd.buffer.length,
      pageCount: null,
      parser: 'markdown',
    });
  });

  it('PDF 上传记录页数、格式与解析器', async () => {
    const { service, prisma } = build(null);

    await service.uploadFile(pdf, { domain: 'wallet' });

    const [createArgs] = prisma.knowledgeDocument.create.mock.calls[0];
    expect(createArgs.data).toMatchObject({
      sourceFormat: 'pdf',
      mimeType: 'application/pdf',
      pageCount: 3,
      parser: 'pdf-parse',
    });
  });
});
