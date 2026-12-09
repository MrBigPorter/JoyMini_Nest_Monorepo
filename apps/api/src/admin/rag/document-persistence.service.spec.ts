import { DocumentPersistenceService } from './document-persistence.service';
import { ChunkedDocument } from './rag-chunk.service';

/**
 * 统一写入入口的核心契约：
 * 1. section 必须先写，chunk 才能回填 sectionId；
 * 2. section 与 chunk 使用同一个事务客户端，任一失败整体回滚；
 * 3. 旧版切分（无 section）时 chunk 的 sectionId 为 null，不凭空造章节。
 */
describe('DocumentPersistenceService.persistVersion', () => {
  function buildTx() {
    const tx = {
      documentSection: {
        createManyAndReturn: jest.fn().mockResolvedValue([
          { id: 'sec-a', sectionIndex: 0 },
          { id: 'sec-b', sectionIndex: 1 },
        ]),
      },
      documentChunk: {
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
    };
    return tx;
  }

  const chunked: ChunkedDocument = {
    sections: [
      {
        sectionIndex: 0,
        sectionKey: 'refund',
        headingPath: 'Refund Policy',
        headingLevel: 1,
        title: 'Refund Policy',
        content: '退款 5 个工作日到账',
        contentHash: 'hash-a',
        tokenCount: 8,
      },
      {
        sectionIndex: 1,
        sectionKey: 'refund#2',
        headingPath: 'Refund Policy#2',
        headingLevel: 1,
        title: 'Refund Policy',
        content: '退款 7 个工作日到账',
        contentHash: 'hash-b',
        tokenCount: 8,
      },
    ],
    chunks: [
      {
        index: 0,
        content: 'Refund Policy\n退款 5 个工作日到账',
        tokenCount: 10,
        sectionIndex: 0,
        headingPath: 'Refund Policy',
        charStart: 0,
        charEnd: 10,
        contentHash: 'chunk-a',
      },
      {
        index: 1,
        content: 'Refund Policy#2\n退款 7 个工作日到账',
        tokenCount: 10,
        sectionIndex: 1,
        headingPath: 'Refund Policy#2',
        charStart: 0,
        charEnd: 10,
        contentHash: 'chunk-b',
      },
    ],
  };

  it('先写 section，再用其 id 回填 chunk.sectionId', async () => {
    const service = new DocumentPersistenceService();
    const tx = buildTx();

    const result = await service.persistVersion(
      tx as any,
      { id: 'doc-1' },
      chunked,
      3,
    );

    expect(result).toEqual({ sectionCount: 2, chunkCount: 2 });

    // section 先落库，且写入版本号为传入值。
    expect(tx.documentSection.createManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            documentId: 'doc-1',
            documentVersion: 3,
            sectionIndex: 0,
          }),
          expect.objectContaining({
            documentId: 'doc-1',
            documentVersion: 3,
            sectionIndex: 1,
          }),
        ],
      }),
    );

    const [chunkArgs] = tx.documentChunk.createMany.mock.calls[0];
    expect(chunkArgs.data).toEqual([
      expect.objectContaining({
        documentId: 'doc-1',
        documentVersion: 3,
        chunkIndex: 0,
        sectionId: 'sec-a',
        sectionIndex: 0,
        headingPath: 'Refund Policy',
        charStart: 0,
        charEnd: 10,
      }),
      expect.objectContaining({
        documentVersion: 3,
        chunkIndex: 1,
        sectionId: 'sec-b',
        sectionIndex: 1,
        headingPath: 'Refund Policy#2',
      }),
    ]);

    // 顺序契约：chunk 的写入必须发生在 section 落库之后。
    expect(
      tx.documentSection.createManyAndReturn.mock.invocationCallOrder[0],
    ).toBeLessThan(tx.documentChunk.createMany.mock.invocationCallOrder[0]);
  });

  it('section 写入失败时不再写 chunk，让外层事务整体回滚', async () => {
    const service = new DocumentPersistenceService();
    const tx = buildTx();
    tx.documentSection.createManyAndReturn.mockRejectedValue(
      new Error('section insert failed'),
    );

    await expect(
      service.persistVersion(tx as any, { id: 'doc-1' }, chunked, 1),
    ).rejects.toThrow('section insert failed');

    expect(tx.documentChunk.createMany).not.toHaveBeenCalled();
  });

  it('旧版切分无 section 时 chunk.sectionId 为 null', async () => {
    const service = new DocumentPersistenceService();
    const tx = buildTx();

    const result = await service.persistVersion(
      tx as any,
      { id: 'doc-1' },
      {
        sections: [],
        chunks: [
          {
            index: 0,
            content: 'legacy chunk',
            tokenCount: 3,
            sectionIndex: null,
            headingPath: null,
            charStart: null,
            charEnd: null,
            contentHash: 'legacy-hash',
          },
        ],
      },
      1,
    );

    expect(result).toEqual({ sectionCount: 0, chunkCount: 1 });
    expect(tx.documentSection.createManyAndReturn).not.toHaveBeenCalled();
    const [chunkArgs] = tx.documentChunk.createMany.mock.calls[0];
    expect(chunkArgs.data[0]).toEqual(
      expect.objectContaining({
        sectionId: null,
        sectionIndex: null,
        headingPath: null,
      }),
    );
  });

  it('chunk 引用了未返回的 section 时 sectionId 退化为 null，不写入悬空外键', async () => {
    const service = new DocumentPersistenceService();
    const tx = buildTx();
    tx.documentSection.createManyAndReturn.mockResolvedValue([
      { id: 'sec-a', sectionIndex: 0 },
    ]);

    await service.persistVersion(tx as any, { id: 'doc-1' }, chunked, 1);

    const [chunkArgs] = tx.documentChunk.createMany.mock.calls[0];
    expect(chunkArgs.data[1].sectionId).toBeNull();
  });
});
