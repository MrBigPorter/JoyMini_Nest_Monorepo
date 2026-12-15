import { RAG_PROMPT } from './rag-prompt';

describe('RAG_PROMPT · broad 省略章节约束', () => {
  it('明确禁止推断 [omitted: ...] 标注掉的章节', async () => {
    const messages = await RAG_PROMPT.formatMessages({
      memory: '',
      documents:
        '## Platform Rules\n\n### Prohibited Items\n禁止仿牌。\n\n[omitted: Platform Rules > How to Appeal]',
      input: 'ano ang rules ng platform?',
    });

    const system = String(messages[0]?.content ?? '');
    expect(system).toContain('[omitted: ...]');
    expect(system).toMatch(/Do NOT infer/i);
  });
});

describe('RAG_PROMPT · 关键事实覆盖约束', () => {
  it('要求覆盖全部关键事实，包括表格每一列/行与所有渠道步骤', async () => {
    const messages = await RAG_PROMPT.formatMessages({
      memory: '',
      documents: '## Shipping Policy\n\n| Order Type | Processing Time | Shipping Time |',
      input: '一般多久发货？',
    });

    const system = String(messages[0]?.content ?? '');
    expect(system).toMatch(/Cover EVERY key fact/i);
    expect(system).toMatch(/every relevant column and row/i);
    expect(system).toMatch(/every listed channel, step, fee, or condition/i);
  });

  it('要求聚焦问题，不倾倒无关章节', async () => {
    const messages = await RAG_PROMPT.formatMessages({
      memory: '',
      documents: '## Shipping Policy\n\nTracking section...',
      input: '一般多久发货？',
    });

    const system = String(messages[0]?.content ?? '');
    expect(system).toMatch(/Stay focused on the question/i);
    expect(system).toMatch(/Do NOT dump unrelated sections/i);
  });
});

describe('RAG_PROMPT · 文档内兜底指引约束', () => {
  it('禁止在文档含相关兜底/升级指引时误报找不到', async () => {
    const messages = await RAG_PROMPT.formatMessages({
      memory: '',
      documents:
        '## Product FAQ\n\nIf your question is not answered here, contact support with:\n1. The product name or link.\n2. Your specific question.',
      input: 'paano magtanong sa seller?',
    });

    const system = String(messages[0]?.content ?? '');
    expect(system).toMatch(/Do NOT say "I'm sorry, I couldn't find specific information" when the user asks how to ask, contact, report, or submit something/i);
    expect(system).toMatch(/support-contact fallback instruction/i);
    expect(system).toMatch(/If your question isn't answered here, please contact support with/i);
    expect(system).toMatch(/list every required item from the document/i);
    expect(system).toMatch(/fallback or escalation instruction/i);
    expect(system).toMatch(/Do NOT say you couldn't find information/i);
  });
});
