import {
  buildRetrievalEvidence,
  MAX_EVIDENCE_CHUNKS,
} from './eval-retrieval-evidence';

function source(index: number, overrides: Record<string, any> = {}) {
  return {
    chunkId: `chk-${index}`,
    documentId: `doc-${index}`,
    docId: `doc-${index}`,
    title: `文档 ${index}`,
    domain: 'refund',
    score: 0.5 + index / 100,
    content: `正文 ${index}`,
    ...overrides,
  };
}

describe('buildRetrievalEvidence', () => {
  it('保留命中数与 chunk 元数据，丢弃正文预览', () => {
    const evidence = buildRetrievalEvidence(
      [source(1, { score: 0.812345 })],
      { attempted: true, skipReason: null },
    );

    expect(evidence).toEqual({
      attempted: true,
      skipReason: null,
      timedOut: false,
      hitCount: 1,
      chunks: [
        {
          chunkId: 'chk-1',
          documentId: 'doc-1',
          title: '文档 1',
          domain: 'refund',
          score: 0.8123,
        },
      ],
    });
  });

  it('命中数超过上限时 hitCount 保留真实值，chunks 截断', () => {
    const list = Array.from({ length: MAX_EVIDENCE_CHUNKS + 5 }, (_, i) =>
      source(i),
    );

    const evidence = buildRetrievalEvidence(list, {
      attempted: true,
      skipReason: null,
    });

    expect(evidence.hitCount).toBe(MAX_EVIDENCE_CHUNKS + 5);
    expect(evidence.chunks).toHaveLength(MAX_EVIDENCE_CHUNKS);
  });

  it('未检索时保留跳过原因', () => {
    const evidence = buildRetrievalEvidence([], {
      attempted: false,
      skipReason: 'not_knowledge_question',
    });

    expect(evidence).toEqual({
      attempted: false,
      skipReason: 'not_knowledge_question',
      timedOut: false,
      hitCount: 0,
      chunks: [],
    });
  });

  it('老链路不传 meta 时有命中即视为检索过，无命中不臆造原因', () => {
    expect(buildRetrievalEvidence([source(1)], undefined)).toMatchObject({
      attempted: true,
      skipReason: null,
      hitCount: 1,
    });
    expect(buildRetrievalEvidence(undefined, undefined)).toMatchObject({
      attempted: false,
      skipReason: null,
      hitCount: 0,
    });
  });

  it('超时标记透传', () => {
    const evidence = buildRetrievalEvidence([], {
      attempted: true,
      skipReason: null,
      timedOut: true,
    });

    expect(evidence.timedOut).toBe(true);
    expect(evidence.attempted).toBe(true);
  });
});
