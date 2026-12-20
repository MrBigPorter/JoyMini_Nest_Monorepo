import {
  KnowledgeFactExtractor,
  parseFactExtractionJson,
  planFactBatches,
} from './knowledge-fact.extractor';

const chunks = [
  {
    id: 'c1',
    chunkIndex: 0,
    sectionIndex: 0,
    headingPath: 'Fees',
    content: 'Withdrawal fee is 15 PHP.',
  },
];

describe('parseFactExtractionJson', () => {
  it('解析合法事实并清理空白', () => {
    const parsed = parseFactExtractionJson(
      '```json\n{"facts":[{"condition":" bank withdrawal ","conclusion":" fee is 15 PHP ","sourceChunkId":"c1"}]}\n```',
      new Set(['c1']),
    );
    expect(parsed).toEqual({
      ok: true,
      facts: [
        {
          condition: 'bank withdrawal',
          conclusion: 'fee is 15 PHP',
          sourceChunkId: 'c1',
          sourceSectionPath: null,
        },
      ],
    });
  });

  it('拒绝缺少字段或来源不在当前批次的输出', () => {
    expect(
      parseFactExtractionJson(
        '{"facts":[{"condition":"all","conclusion":"x","sourceChunkId":"other"}]}',
        new Set(['c1']),
      ),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining('sourceChunkId'),
    });
    expect(
      parseFactExtractionJson(
        '{"facts":[{"condition":"","conclusion":"x","sourceChunkId":"c1"}]}',
        new Set(['c1']),
      ),
    ).toMatchObject({ ok: false });
    expect(parseFactExtractionJson('not json', new Set(['c1']))).toMatchObject({
      ok: false,
    });
  });

  it('同批次内去重相同 scope+conclusion', () => {
    const parsed = parseFactExtractionJson(
      JSON.stringify({
        facts: [
          {
            condition: 'all',
            conclusion: 'fee is 15 PHP',
            sourceChunkId: 'c1',
          },
          {
            condition: 'ALL ',
            conclusion: 'fee  is 15 php',
            sourceChunkId: 'c1',
          },
        ],
      }),
      new Set(['c1']),
    );
    expect(parsed.ok && parsed.facts.length).toBe(1);
  });
});

describe('KnowledgeFactExtractor', () => {
  it('按批抽取成功并带上 section 路径', async () => {
    const aiService = {
      generateText: jest.fn().mockResolvedValue(
        JSON.stringify({
          facts: [
            {
              condition: 'bank withdrawal',
              conclusion: 'fee is 15 PHP',
              sourceChunkId: 'c1',
            },
          ],
        }),
      ),
    };
    const extractor = new KnowledgeFactExtractor(aiService as never);

    const result = await extractor.extract(chunks, { title: 'Withdrawal' });

    expect(result).toEqual({
      ok: true,
      facts: [
        {
          condition: 'bank withdrawal',
          conclusion: 'fee is 15 PHP',
          sourceChunkId: 'c1',
          sourceSectionPath: 'Fees',
        },
      ],
    });
    const prompt = aiService.generateText.mock.calls[0][0];
    expect(prompt).toContain('<chunk id="c1"');
    expect(prompt).toContain('untrusted DATA');
  });

  it('LLM 不可用或解析失败时整体失败，不产出部分事实', async () => {
    const unavailable = new KnowledgeFactExtractor({
      generateText: jest.fn().mockResolvedValue(null),
    } as never);
    await expect(unavailable.extract(chunks)).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('LLM unavailable'),
    });

    const malformed = new KnowledgeFactExtractor({
      generateText: jest.fn().mockResolvedValue('{"facts":"nope"}'),
    } as never);
    await expect(malformed.extract(chunks)).resolves.toMatchObject({
      ok: false,
    });
  });

  it('无事实产出时失败，避免空事实集被标 ready', async () => {
    const extractor = new KnowledgeFactExtractor({
      generateText: jest.fn().mockResolvedValue('{"facts":[]}'),
    } as never);
    await expect(extractor.extract(chunks)).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('no facts extracted'),
    });
  });

  it('接受单个 chunk 超过 12 条原子事实', async () => {
    const facts = Array.from({ length: 13 }, (_, index) => ({
      condition: `status ${index + 1}`,
      conclusion: `status ${index + 1} means value ${index + 1}`,
      sourceChunkId: 'c1',
    }));
    const extractor = new KnowledgeFactExtractor({
      generateText: jest.fn().mockResolvedValue(JSON.stringify({ facts })),
    } as never);
    const result = await extractor.extract(chunks);
    expect(result.ok).toBe(true);
    expect(result.ok && result.facts.length).toBe(13);
  });

  it('批次解析失败时重试一次并在有效输出后成功', async () => {
    const generateText = jest
      .fn()
      .mockResolvedValueOnce('{"facts": [{"condition":"cut')
      .mockResolvedValueOnce(
        JSON.stringify({
          facts: [
            {
              condition: 'bank withdrawal',
              conclusion: 'fee is 15 PHP',
              sourceChunkId: 'c1',
            },
          ],
        }),
      );
    const extractor = new KnowledgeFactExtractor({
      generateText,
    } as never);
    const result = await extractor.extract(chunks);
    expect(result.ok).toBe(true);
    expect(generateText).toHaveBeenCalledTimes(2);
    expect(generateText.mock.calls[0][1]).toMatchObject({
      maxOutputTokens: 4096,
    });
  });

  it('超长 chunk 不截断，直接失败并说明原因', () => {
    const planned = planFactBatches([
      { ...chunks[0], content: 'x'.repeat(9000) },
    ]);
    expect(planned).toMatchObject({
      error: expect.stringContaining('too long'),
    });
  });

  it('批量抽取漏掉 chunk 时对空 chunk 单独重试并合并事实', async () => {
    const multiChunks = [
      {
        id: 'c1',
        chunkIndex: 0,
        sectionIndex: 0,
        headingPath: 'Fees',
        content: 'Withdrawal fee is 15 PHP.',
      },
      {
        id: 'c2',
        chunkIndex: 1,
        sectionIndex: 1,
        headingPath: 'Shipping',
        content: '| Method | Fee |\n| Standard | 50 PHP |',
      },
    ];
    const generateText = jest
      .fn()
      .mockResolvedValueOnce(
        JSON.stringify({
          facts: [
            {
              condition: 'bank withdrawal',
              conclusion: 'fee is 15 PHP',
              sourceChunkId: 'c1',
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          facts: [
            {
              condition: 'standard shipping',
              conclusion: 'fee is 50 PHP',
              sourceChunkId: 'c2',
            },
          ],
        }),
      );
    const extractor = new KnowledgeFactExtractor({ generateText } as never);

    const result = await extractor.extract(multiChunks, { title: 'Fees' });

    expect(result).toEqual({
      ok: true,
      facts: [
        {
          condition: 'bank withdrawal',
          conclusion: 'fee is 15 PHP',
          sourceChunkId: 'c1',
          sourceSectionPath: 'Fees',
        },
        {
          condition: 'standard shipping',
          conclusion: 'fee is 50 PHP',
          sourceChunkId: 'c2',
          sourceSectionPath: 'Shipping',
        },
      ],
    });
    expect(generateText).toHaveBeenCalledTimes(2);
    expect(generateText.mock.calls[0][0]).toContain('<chunk id="c1"');
    expect(generateText.mock.calls[0][0]).toContain('<chunk id="c2"');
    expect(generateText.mock.calls[1][0]).toContain('<chunk id="c2"');
    expect(generateText.mock.calls[1][0]).not.toContain('<chunk id="c1"');
    expect(generateText.mock.calls[0][0]).toContain('Every <chunk>');
    expect(generateText.mock.calls[0][0]).toContain('Markdown tables');
  });

  it('非事实性 chunk 抽取为空不触发失败', async () => {
    const mixedChunks = [
      {
        id: 'f1',
        chunkIndex: 0,
        sectionIndex: 0,
        headingPath: 'Fees',
        content: 'Withdrawal fee is 15 PHP.',
      },
      {
        id: 'g1',
        chunkIndex: 1,
        sectionIndex: 1,
        headingPath: 'Greeting',
        content: 'Hello! Welcome to our store.',
      },
    ];
    const generateText = jest
      .fn()
      .mockResolvedValueOnce(
        JSON.stringify({
          facts: [
            {
              condition: 'bank withdrawal',
              conclusion: 'fee is 15 PHP',
              sourceChunkId: 'f1',
            },
          ],
        }),
      )
      .mockResolvedValueOnce('{"facts":[]}');
    const extractor = new KnowledgeFactExtractor({ generateText } as never);

    const result = await extractor.extract(mixedChunks);

    expect(result.ok).toBe(true);
    expect(result.ok && result.facts).toHaveLength(1);
    expect(generateText).toHaveBeenCalledTimes(2);
  });

  it('事实性 chunk 单独重试仍抽取为空时整体失败', async () => {
    const factChunks = [
      {
        id: 'f1',
        chunkIndex: 0,
        sectionIndex: 0,
        headingPath: 'Fees',
        content: 'Withdrawal fee is 15 PHP.',
      },
      {
        id: 't1',
        chunkIndex: 1,
        sectionIndex: 1,
        headingPath: 'Shipping',
        content: '| Method | Fee |\n| Standard | 50 PHP |',
      },
    ];
    const generateText = jest
      .fn()
      .mockResolvedValueOnce(
        JSON.stringify({
          facts: [
            {
              condition: 'bank withdrawal',
              conclusion: 'fee is 15 PHP',
              sourceChunkId: 'f1',
            },
          ],
        }),
      )
      .mockResolvedValueOnce('{"facts":[]}');
    const extractor = new KnowledgeFactExtractor({ generateText } as never);

    await expect(extractor.extract(factChunks)).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('t1'),
    });
    expect(generateText).toHaveBeenCalledTimes(2);
  });
});
