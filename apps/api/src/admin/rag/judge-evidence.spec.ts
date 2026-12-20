import {
  JudgeEvidenceChunk,
  JudgeEvidenceRag,
  resolveJudgeEvidence,
} from './judge-evidence';

function mockRag(
  byDoc: Record<string, JudgeEvidenceChunk[]>,
  byChunk: Record<string, JudgeEvidenceChunk> = {},
): jest.Mocked<JudgeEvidenceRag> {
  return {
    getChunksByDocId: jest.fn(async (docId: string) => byDoc[docId] ?? []),
    getChunksByIds: jest.fn(async (ids: string[]) =>
      ids.map((id) => byChunk[id]).filter(Boolean),
    ),
  };
}

describe('judge-evidence 角色证据装配', () => {
  it('golden 整篇解析，cited 精确 chunk 优先并回退文档', async () => {
    const rag = mockRag(
      {
        golden: [
          { docId: 'golden', chunkId: 'g1', content: 'golden-1' },
          { docId: 'golden', chunkId: 'g2', content: 'golden-2' },
        ],
        citedDoc: [{ docId: 'citedDoc', chunkId: 'd1', content: 'doc-c' }],
      },
      {
        c1: { docId: 'other', chunkId: 'c1', content: 'cited-1' },
      },
    );

    const resolved = await resolveJudgeEvidence(rag, {
      expectedDocIds: ['golden'],
      citedChunkIds: ['c1', 'doc:citedDoc'],
    });

    expect(resolved.goldenRequested).toBe(true);
    expect(resolved.golden.map((s) => s.chunkId)).toEqual(['g1', 'g2']);
    expect(resolved.cited.map((s) => s.chunkId)).toEqual(['c1', 'd1']);
    expect(resolved.missingCitedSources).toBe(0);
  });

  it('cited 同时给出 chunkId 与 docId 时展开整篇文档，不只保留命中的单块', async () => {
    const rag = mockRag(
      {
        golden: [{ docId: 'golden', chunkId: 'g1', content: 'golden-1' }],
        troubleshooting: [
          { docId: 'troubleshooting', chunkId: 'd1', content: 'login-issues' },
          {
            docId: 'troubleshooting',
            chunkId: 'd2',
            content: 'account-security',
          },
        ],
      },
      {
        d1: {
          docId: 'troubleshooting',
          chunkId: 'd1',
          content: 'login-issues',
        },
      },
    );

    const resolved = await resolveJudgeEvidence(rag, {
      expectedDocIds: ['golden'],
      citedChunkIds: ['d1'],
      citedDocIds: ['troubleshooting'],
    });

    expect(resolved.cited.map((s) => s.chunkId)).toEqual(['d1', 'd2']);
    expect(resolved.missingCitedSources).toBe(0);
  });

  it('同一 chunk 与 golden 文档下的引用不重复进入 cited', async () => {
    const rag = mockRag(
      {
        golden: [{ docId: 'golden', chunkId: 'g1', content: 'golden-1' }],
      },
      {
        g1: { docId: 'golden', chunkId: 'g1', content: 'golden-1' },
        c1: { docId: 'golden', chunkId: 'c1', content: 'golden-extra' },
        c2: { docId: 'other', chunkId: 'c2', content: 'other' },
      },
    );

    const resolved = await resolveJudgeEvidence(rag, {
      expectedDocIds: ['golden'],
      citedChunkIds: ['g1', 'c1', 'c2', 'c2'],
    });

    expect(resolved.golden).toHaveLength(1);
    expect(resolved.cited.map((s) => s.chunkId)).toEqual(['c2']);
  });

  it('cited 解析失败计入 missingCitedSources 而不抛错', async () => {
    const rag = mockRag(
      { golden: [{ docId: 'golden', chunkId: 'g1', content: 'golden-1' }] },
      { c1: { docId: 'other', chunkId: 'c1', content: 'cited' } },
    );
    rag.getChunksByDocId.mockImplementation(async (docId: string) => {
      if (docId === 'golden') {
        return [{ docId: 'golden', chunkId: 'g1', content: 'golden-1' }];
      }
      if (docId === 'gone') return [];
      return [];
    });

    const resolved = await resolveJudgeEvidence(rag, {
      expectedDocIds: ['golden'],
      citedChunkIds: ['c1', 'missingChunk'],
      citedDocIds: ['gone'],
    });

    expect(resolved.cited.map((s) => s.chunkId)).toEqual(['c1']);
    expect(resolved.missingCitedSources).toBe(2);
  });

  it('golden 读取失败视为空证据但仍标记 goldenRequested', async () => {
    const rag = mockRag({});
    rag.getChunksByDocId.mockRejectedValue(new Error('db down'));

    const resolved = await resolveJudgeEvidence(rag, {
      expectedDocIds: ['golden'],
    });

    expect(resolved.golden).toEqual([]);
    expect(resolved.goldenRequested).toBe(true);
  });

  it('旧调用方传 sources 时视为 cited，并过滤 golden 文档', async () => {
    const rag = mockRag({
      golden: [{ docId: 'golden', chunkId: 'g1', content: 'golden-1' }],
    });

    const resolved = await resolveJudgeEvidence(rag, {
      expectedDocIds: ['golden'],
      sources: [
        { docId: 'golden', chunkId: 'g1', content: 'golden-1' },
        { docId: 'help', chunkId: 'c1', content: 'help-1' },
      ],
    });

    expect(resolved.golden).toHaveLength(1);
    expect(resolved.cited.map((s) => s.chunkId)).toEqual(['c1']);
    expect(resolved.missingCitedSources).toBe(0);
  });
});
