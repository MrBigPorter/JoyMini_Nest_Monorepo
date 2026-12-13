import {
  buildExtractiveSummary,
  truncateSummary,
} from './rag-section-summary';

describe('rag-section-summary — extractive 兜底', () => {
  it('取 headingPath + 首段', () => {
    const summary = buildExtractiveSummary({
      headingPath: 'Platform Rules > Prohibited Items',
      content: '禁止销售以下商品：\n\n- 仿牌\n- 危险品',
    });

    expect(summary).toBe(
      'Platform Rules > Prohibited Items：禁止销售以下商品：',
    );
  });

  it('首块是表格时取表头与第一条数据行', () => {
    const summary = buildExtractiveSummary({
      headingPath: '违规处罚',
      content: [
        '| 违规类型 | 处罚 |',
        '| --- | --- |',
        '| 首次违规 | 警告 |',
        '| 二次违规 | 封禁 7 天 |',
      ].join('\n'),
    });

    expect(summary).toContain('违规类型 / 处罚');
    expect(summary).toContain('首次违规 / 警告');
    expect(summary).not.toContain('二次违规');
  });

  it('首块是列表时取首项', () => {
    const summary = buildExtractiveSummary({
      headingPath: '申诉流程',
      content: '1. 进入帮助中心\n2. 提交申诉工单',
    });

    expect(summary).toBe('申诉流程：进入帮助中心');
  });

  it('空正文且无 headingPath 时返回空串', () => {
    expect(buildExtractiveSummary({ content: '' })).toBe('');
    expect(buildExtractiveSummary({ content: '\n\n  \n' })).toBe('');
  });

  it('空正文但有 headingPath 时只保留标题路径', () => {
    expect(
      buildExtractiveSummary({ headingPath: '账号封禁', content: '\n\n' }),
    ).toBe('账号封禁');
  });

  it('超长段落被截断并带省略号', () => {
    const summary = buildExtractiveSummary({
      content: '这是一段很长的说明。'.repeat(80),
      maxChars: 60,
    });

    expect(summary.length).toBeLessThanOrEqual(61);
    expect(summary.endsWith('…')).toBe(true);
  });

  it('跳过正文里误带的标题行', () => {
    const summary = buildExtractiveSummary({
      content: '## 小标题\n\n真正的内容',
    });

    expect(summary).toBe('真正的内容');
  });

  it('truncateSummary 拉丁词回退到空格处', () => {
    expect(truncateSummary('refund policy requires original receipt', 22)).toBe(
      'refund policy requires…',
    );
    expect(truncateSummary('short text', 20)).toBe('short text');
  });

  it('纯表格没有数据行时只保留表头', () => {
    const summary = buildExtractiveSummary({
      content: '| 项目 | 说明 |\n| --- | --- |',
    });

    expect(summary).toBe('项目 / 说明');
  });
});
