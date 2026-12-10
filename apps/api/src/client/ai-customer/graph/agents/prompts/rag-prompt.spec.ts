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
