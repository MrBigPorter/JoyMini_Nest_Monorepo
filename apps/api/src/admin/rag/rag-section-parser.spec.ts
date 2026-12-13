import {
  parseMarkdownSections,
  parseSectionBlocks,
} from './rag-section-parser';

/**
 * 章节解析的边界用例。
 *
 * 这些用例锁住 design.md 的解析规则：代码围栏里的 `#` 不是标题、
 * H3 归属 H2、重复 headingPath 加后缀、无标题文档有 fallback section。
 */
describe('parseMarkdownSections', () => {
  it('H2 为 section 单元，H3 保留在所属 H2 的正文里', () => {
    const markdown = [
      '# Platform Rules',
      '',
      'These rules apply to every user on the platform.',
      '',
      '## Account Suspension',
      '',
      '### Grounds',
      '',
      'Sellers may be suspended for fraudulent chargebacks.',
      '',
      '## How to Appeal',
      '',
      'Contact support within 7 days.',
    ].join('\n');

    const sections = parseMarkdownSections(markdown, 'Platform Rules');

    expect(sections.map((section) => section.headingPath)).toEqual([
      'Platform Rules',
      'Platform Rules > Account Suspension',
      'Platform Rules > How to Appeal',
    ]);
    expect(sections[1].headingLevel).toBe(2);
    expect(sections[1].content).toContain('### Grounds');
    expect(sections[2].headingLevel).toBe(2);
  });

  it('代码块里的 `#` 不被识别为标题', () => {
    const markdown = [
      '## Setup',
      '',
      '```bash',
      '# this is a shell comment, not a heading',
      'echo ok',
      '```',
      '',
      'Done.',
    ].join('\n');

    const sections = parseMarkdownSections(markdown, 'Setup Guide');

    expect(sections).toHaveLength(1);
    expect(sections[0].headingPath).toBe('Setup');
    expect(sections[0].content).toContain('# this is a shell comment');
  });

  it('CRLF 换行与 LF 解析结果一致', () => {
    const lf = ['# Doc', '', '## A', '', 'Body A.', '', '## B', '', 'Body B.'];
    const crlf = lf.join('\r\n');

    const lfSections = parseMarkdownSections(lf.join('\n'), 'Doc');
    const crlfSections = parseMarkdownSections(crlf, 'Doc');

    expect(crlfSections.map((section) => section.headingPath)).toEqual(
      lfSections.map((section) => section.headingPath),
    );
    expect(crlfSections.map((section) => section.content)).toEqual(
      lfSections.map((section) => section.content),
    );
  });

  it('重复 headingPath 追加 #2、#3 后缀', () => {
    const markdown = [
      '# FAQ',
      '',
      '## Contact',
      '',
      'First contact section.',
      '',
      '## Contact',
      '',
      'Second contact section.',
      '',
      '## Contact',
      '',
      'Third contact section.',
    ].join('\n');

    const sections = parseMarkdownSections(markdown, 'FAQ');

    expect(sections.map((section) => section.sectionKey)).toEqual([
      'faq > contact',
      'faq > contact#2',
      'faq > contact#3',
    ]);
  });

  it('无标题文档整篇作为一个 fallback section', () => {
    const sections = parseMarkdownSections(
      'Plain text without any markdown heading.',
      'Refund Policy',
    );

    expect(sections).toHaveLength(1);
    expect(sections[0].headingLevel).toBe(0);
    expect(sections[0].headingPath).toBe('Refund Policy');
    expect(sections[0].title).toBe('Refund Policy');
    expect(sections[0].content).toBe('Plain text without any markdown heading.');
  });

  it('首个标题前的内容进入 fallback section', () => {
    const markdown = [
      'Intro paragraph before the first heading.',
      '',
      '# Platform Rules',
      '',
      '## Penalties',
      '',
      'Suspension for 7 days.',
    ].join('\n');

    const sections = parseMarkdownSections(markdown, 'Platform Rules');

    expect(sections.map((section) => section.headingPath)).toEqual([
      'Platform Rules',
      'Platform Rules > Penalties',
    ]);
    expect(sections[0].headingLevel).toBe(0);
  });

  it('只有标题没有正文的空 section 被丢弃，sectionIndex 连续', () => {
    const markdown = [
      '## Empty',
      '',
      '## Filled',
      '',
      'Real content lives here.',
    ].join('\n');

    const sections = parseMarkdownSections(markdown, 'Doc');

    expect(sections).toHaveLength(1);
    expect(sections[0].headingPath).toBe('Filled');
    expect(sections[0].sectionIndex).toBe(0);
  });

  it('开头 YAML frontmatter 被剥离', () => {
    const markdown = [
      '---',
      'title: Platform Rules',
      'docId: platform-rules',
      '---',
      '# Platform Rules',
      '',
      '## Penalties',
      '',
      'Suspension for 7 days.',
    ].join('\n');

    const sections = parseMarkdownSections(markdown, 'Platform Rules');

    expect(sections.map((section) => section.headingPath)).toEqual([
      'Platform Rules > Penalties',
    ]);
    expect(sections[0].content).not.toContain('docId');
  });
});

describe('parseSectionBlocks', () => {
  it('表格、代码块、列表各自成为原子块，偏移可回切原文', () => {
    const content = [
      'Intro paragraph.',
      '',
      '| Signal | Penalty |',
      '| --- | --- |',
      '| Fraud | Suspension |',
      '',
      '```ts',
      'const a = 1;',
      '```',
      '',
      '- first item',
      '- second item',
    ].join('\n');

    const blocks = parseSectionBlocks(content);

    expect(blocks.map((block) => block.kind)).toEqual([
      'paragraph',
      'table',
      'code',
      'list',
    ]);
    for (const block of blocks) {
      expect(content.slice(block.start, block.end)).toBe(block.text);
    }
    expect(blocks[1].text).toContain('| Fraud | Suspension |');
    expect(blocks[2].text).toBe('```ts\nconst a = 1;\n```');
    expect(blocks[3].text).toBe('- first item\n- second item');
  });
});
