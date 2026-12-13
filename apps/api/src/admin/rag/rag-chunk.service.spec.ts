import {
  mergeChunkFragments,
  MIN_CHUNK_CHARS,
  RagChunkService,
} from './rag-chunk.service';

/**
 * 2026-12-10 人工校准发现的切块缺陷回归测试。
 *
 * 缺陷现场：
 * - 「假卖家举报」只召回到 28 字的纯标题块（report-seller 0/1/2）；
 * - 「平台规则」的处罚表被切断在两块之间，判官只拿到前半块，
 *   把真实存在的后半行判成「编造」；
 * - 文档尾部留下 20–30 字的孤立块。
 *
 * 这些用例锁住 mergeChunkFragments 的三条规则，一旦被改回不合并，
 * 标题块、短碎片、断表格会立刻重新出现在库里。
 */
describe('mergeChunkFragments', () => {
  it('纯标题块并进下一块（用空行分隔，保留段落结构）', () => {
    const merged = mergeChunkFragments([
      '# Report a Seller or Listing',
      'Use the in-app report button on the listing page and choose the reason.',
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0]).toContain('# Report a Seller or Listing');
    expect(merged[0]).toContain('Use the in-app report button');
    expect(merged[0]).toContain('\n\n');
  });

  it('多级标题串只算一个标题块，连续并进首个正文块', () => {
    const merged = mergeChunkFragments([
      '# Platform Rules',
      '## Penalties',
      '## Appeals',
      'Sellers who violate the rules may be suspended for 7 days.',
    ]);

    expect(merged).toHaveLength(1);
    expect(
      merged[0].endsWith(
        'Sellers who violate the rules may be suspended for 7 days.',
      ),
    ).toBe(true);
  });

  it(`短于 ${MIN_CHUNK_CHARS} 字符的碎片并进下一块`, () => {
    const merged = mergeChunkFragments([
      'Short tail.',
      'The main content of the next section is long enough to survive alone.',
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0].startsWith('Short tail.')).toBe(true);
  });

  it('末块是碎片时并回上一块，不留下孤立短块', () => {
    const merged = mergeChunkFragments([
      'The main content of this chunk is long enough to stand on its own.',
      'Refund policy.',
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0].endsWith('Refund policy.')).toBe(true);
  });

  it('被切断的表格用单换行接回（不插空行，否则表格解析失败）', () => {
    const merged = mergeChunkFragments([
      '| Signal | Penalty |\n| --- | --- |\n| Fraudulent chargebacks | Suspension |',
      '| Multiple accounts | Permanent ban |',
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0]).toContain(
      '| Fraudulent chargebacks | Suspension |\n| Multiple accounts | Permanent ban |',
    );
    expect(merged[0]).not.toContain('Suspension |\n\n| Multiple accounts');
  });

  it('表格续接超过 MAX_TABLE_MERGE_CHARS 时停止续接，避免并成巨块', () => {
    const tableChunk = (start: number) =>
      Array.from(
        { length: 20 },
        (_, index) => `| Rule ${start + index} | ${'x'.repeat(40)} |`,
      ).join('\n');
    const first = tableChunk(1);
    const second = tableChunk(21);

    // 前提：两块都在短碎片下限之上，但相加已超续接上限。
    expect(first.length).toBeGreaterThan(MIN_CHUNK_CHARS);

    const merged = mergeChunkFragments([first, second], MIN_CHUNK_CHARS);

    expect(merged).toHaveLength(2);
    expect(merged[0]).not.toContain('Rule 21');
  });

  it('表格续接时剥掉 chunkOverlap 重复的边界行（不产生重复行）', () => {
    const merged = mergeChunkFragments([
      '| Benefit | Bronze |\n| --- | --- |\n| Extra Discount | ❌ |\n| Cashback Rate | 0.5% |',
      '| Cashback Rate | 0.5% |\n| Free Return Shipping | ❌ |',
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0].match(/\| Cashback Rate \| 0\.5% \|/g)).toHaveLength(1);
    expect(merged[0]).toContain(
      '| Cashback Rate | 0.5% |\n| Free Return Shipping | ❌ |',
    );
  });

  it('标题碎片合并时同样剥掉重复标题', () => {
    const merged = mergeChunkFragments([
      '## Tier Benefits',
      '## Tier Benefits\n| Benefit | Bronze |',
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0].match(/## Tier Benefits/g)).toHaveLength(1);
  });

  it('末块回并上一块时也剥掉重复行', () => {
    const merged = mergeChunkFragments([
      'A paragraph long enough to survive on its own without merging at all.\nRefund policy.',
      'Refund policy.',
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0].match(/Refund policy\./g)).toHaveLength(1);
  });

  it('正常块原样保留', () => {
    const first =
      'First paragraph that is comfortably longer than the minimum chunk length.';
    const second =
      'Second paragraph that is also comfortably longer than the minimum.';

    expect(mergeChunkFragments([first, second])).toEqual([first, second]);
  });

  it('纯空白块被丢弃', () => {
    const merged = mergeChunkFragments([
      'A paragraph long enough to survive on its own without being merged.',
      '   \n\n  ',
      'Another paragraph long enough to survive on its own as well.',
    ]);

    expect(merged).toHaveLength(2);
  });
});

describe('RagChunkService.chunkDocument 章节级切分', () => {
  const service = new RagChunkService();

  it('短章节整节一个 chunk，内容以 headingPath 开头且偏移可回切', async () => {
    const markdown = [
      '# Platform Rules',
      '',
      'These rules apply to every user on the platform.',
      '',
      '## Penalties',
      '',
      'Sellers who violate the rules may be suspended for 7 days.',
    ].join('\n');

    const { sections, chunks } = await service.chunkDocument(
      markdown,
      'Platform Rules',
    );

    expect(sections.map((section) => section.headingPath)).toEqual([
      'Platform Rules',
      'Platform Rules > Penalties',
    ]);
    expect(chunks).toHaveLength(2);
    expect(chunks.every((chunk) => chunk.headingPath !== null)).toBe(true);
    expect(chunks[1].sectionIndex).toBe(1);

    const section = sections[1];
    const body = chunks[1].content.slice(
      `${chunks[1].headingPath}\n`.length,
    );
    expect(body).toBe(
      section.content.slice(chunks[1].charStart!, chunks[1].charEnd!),
    );
    expect(chunks[1].charStart).toBe(0);
    expect(chunks[1].charEnd).toBe(section.content.length);
  });

  it('长章节二次切分：每块不超上限，节内相邻块有回退且不重叠到上一节', async () => {
    const longLines = Array.from(
      { length: 60 },
      (_, index) =>
        `Rule ${index + 1}: sellers must provide accurate tracking information and respond to buyer messages within the required window.`,
    );
    const markdown = [
      '# Platform Rules',
      '',
      'Intro paragraph for the document.',
      '',
      '## Penalties',
      '',
      ...longLines,
      '',
      '## Appeals',
      '',
      'Appeal within 7 days.',
    ].join('\n');

    const { sections, chunks } = await service.chunkDocument(
      markdown,
      'Platform Rules',
    );

    const penaltyChunks = chunks.filter(
      (chunk) => chunk.headingPath === 'Platform Rules > Penalties',
    );
    expect(penaltyChunks.length).toBeGreaterThan(1);

    for (const chunk of penaltyChunks) {
      expect(chunk.tokenCount).toBeLessThanOrEqual(900);
      expect(chunk.headingPath).toBe('Platform Rules > Penalties');
      expect(chunk.sectionIndex).toBe(1);
    }

    const penaltySection = sections[1];
    for (let index = 0; index < penaltyChunks.length - 1; index += 1) {
      expect(penaltyChunks[index + 1].charStart!).toBeLessThanOrEqual(
        penaltyChunks[index].charEnd!,
      );
      expect(penaltyChunks[index + 1].charStart!).toBeGreaterThan(
        penaltyChunks[index].charStart!,
      );
      expect(penaltyChunks[index].charEnd!).toBeLessThanOrEqual(
        penaltySection.content.length,
      );
    }
  });

  it('超长表格按行切分且每块重复表头，偏移仍落在原文内', async () => {
    const rows = Array.from(
      { length: 80 },
      (_, index) =>
        `| Violation ${index + 1} | Sellers face a suspension of ${index + 1} days for repeated violations |`,
    );
    const markdown = [
      '## Penalties',
      '',
      '| Signal | Penalty |',
      '| --- | --- |',
      ...rows,
    ].join('\n');

    const { sections, chunks } = await service.chunkDocument(
      markdown,
      'Platform Rules',
    );

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.content).toContain('| Signal | Penalty |');
      expect(chunk.content).toContain('| --- | --- |');
      expect(chunk.charStart!).toBeGreaterThanOrEqual(0);
      expect(chunk.charEnd!).toBeLessThanOrEqual(sections[0].content.length);
    }
  });

  it('关闭 sectionIndex 时退回旧版切分，只产出 chunk', async () => {
    const { sections, chunks } = await service.chunkDocument(
      '# Refund Policy\n\nRefunds are processed within 7 working days after approval.',
      'Refund Policy',
      { sectionIndexEnabled: false },
    );

    expect(sections).toHaveLength(0);
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((chunk) => chunk.sectionIndex === null)).toBe(true);
    expect(chunks.every((chunk) => chunk.headingPath === null)).toBe(true);
  });

  it('chunkIndex 跨章节连续重编号', async () => {
    const markdown = [
      '# Doc',
      '',
      '## A',
      '',
      'Content A is long enough to survive on its own.',
      '',
      '## B',
      '',
      'Content B is long enough to survive on its own.',
    ].join('\n');

    const { chunks } = await service.chunkDocument(markdown, 'Doc');

    expect(chunks.map((chunk) => chunk.index)).toEqual(
      chunks.map((_, index) => index),
    );
    expect(new Set(chunks.map((chunk) => chunk.contentHash)).size).toBe(
      chunks.length,
    );
  });
});

describe('RagChunkService.chunkText 切块后处理', () => {
  const service = new RagChunkService();

  const nonEmptyLines = (chunk: string) =>
    chunk
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

  const isHeadingOnly = (chunk: string) =>
    nonEmptyLines(chunk).every((line) => line.startsWith('#'));

  const isTableRow = (line: string) =>
    line.startsWith('|') && line.endsWith('|');

  it('大表格文档不会产出标题-only 块、短碎片或跨块的断表格', async () => {
    // 表格控制在 MAX_TABLE_MERGE_CHARS 以内，续接后应整块保留。
    const rows = Array.from(
      { length: 24 },
      (_, index) =>
        `| Rule ${index + 1} | Sellers must follow rule ${index + 1} or face suspension |`,
    );

    const text = [
      '# Platform Rules',
      '',
      'These rules apply to every seller and buyer on the platform.',
      '',
      '## Penalties',
      '',
      '| Signal | Consequence |',
      '| --- | --- |',
      ...rows,
      '',
      '## Appeals',
      '',
      'If you believe a penalty was applied by mistake, contact support within 7 days to appeal the decision.',
    ].join('\n');

    const chunks = await service.chunkText(text);

    expect(chunks.length).toBeGreaterThan(0);

    for (const chunk of chunks) {
      expect(chunk.content.trim().length).toBeGreaterThanOrEqual(
        MIN_CHUNK_CHARS,
      );
      expect(isHeadingOnly(chunk.content)).toBe(false);
    }

    for (let index = 0; index < chunks.length - 1; index += 1) {
      const lastLine = nonEmptyLines(chunks[index].content).pop() ?? '';
      const firstLine = nonEmptyLines(chunks[index + 1].content)[0] ?? '';
      expect(isTableRow(lastLine) && isTableRow(firstLine)).toBe(false);
    }
  });

  it('短文档（只有标题 + 一段正文）产出单块且包含正文', async () => {
    const chunks = await service.chunkText(
      '# Refund Policy\n\nRefunds are processed within 7 working days after approval.',
    );

    expect(chunks).toHaveLength(1);
    expect(chunks[0].index).toBe(0);
    expect(chunks[0].content).toContain(
      'Refunds are processed within 7 working days',
    );
  });

  it('索引在合并后连续重新编号', async () => {
    const text = [
      '# Section A',
      '',
      'Content A is a paragraph long enough to live in its own chunk without merging.',
      '',
      '## Section B',
      '',
      'Content B is another paragraph long enough to live in its own chunk.',
    ].join('\n');

    const chunks = await service.chunkText(text);

    expect(chunks.map((chunk) => chunk.index)).toEqual(
      chunks.map((_, index) => index),
    );
  });
});
