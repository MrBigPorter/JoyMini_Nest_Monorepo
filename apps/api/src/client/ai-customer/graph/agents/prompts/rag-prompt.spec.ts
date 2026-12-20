import {
  buildRagFallbackPrompt,
  buildRagPrompt,
  RAG_PROMPT,
} from './rag-prompt';
import { buildGeneralChatPrompt } from './general-chat-prompt';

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
      documents:
        '## Shipping Policy\n\n| Order Type | Processing Time | Shipping Time |',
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

  it('配送时效问句允许附一行物流追踪指引，不把 tracking 全归为无关章节', async () => {
    const messages = await RAG_PROMPT.formatMessages({
      memory: '',
      documents: '## Shipping Policy\n\nTracking number is sent by SMS.',
      input: '这个订单什么时候发货？',
    });

    const system = String(messages[0]?.content ?? '');
    expect(system).toMatch(
      /add one brief line pointing to that tracking channel/i,
    );
    expect(system).toContain('SMS, email, or My Orders');
    expect(system).not.toMatch(/for example, tracking or return clauses/i);
  });
});

describe('buildRagPrompt · AnswerPlan 注入与去冲突', () => {
  const PLAN = {
    factIds: ['f-refund-time', 'f-refund-fee'],
    facts: [
      {
        factId: 'f-refund-time',
        documentId: 'doc-refund',
        documentVersion: 2,
        condition: '退款审核通过后',
        conclusion: '1-3 个工作日原路退回',
        sourceChunkId: 'chunk-refund',
        sourceSectionPath: 'Refund > Timing',
        ordinal: 0,
      },
      {
        factId: 'f-refund-fee',
        documentId: 'doc-refund',
        documentVersion: 2,
        condition: '银行转账退款',
        conclusion: '手续费为 0',
        sourceChunkId: 'chunk-fee',
        sourceSectionPath: null,
        ordinal: 1,
      },
    ],
  };

  it('有计划时注入必答事实清单，并要求逐条覆盖且计划外事实不强制', async () => {
    const messages = await buildRagPrompt(PLAN).formatMessages({
      memory: '',
      documents: '## Refund Policy\n\nRefund arrives in 3-5 business days.',
      input: '退款多久到账？',
    });
    const system = String(messages[0]?.content ?? '');

    expect(system).toContain('## Required Facts Plan');
    expect(system).toContain('Every item below is a mandatory fact');
    expect(system).toContain('[f-refund-time]');
    expect(system).toContain('Condition: 退款审核通过后');
    expect(system).toContain('Conclusion: 1-3 个工作日原路退回');
    expect(system).toContain('section: Refund > Timing');
    expect(system).toContain('[f-refund-fee]');
    expect(system).toMatch(
      /Cover EVERY fact listed in the Required Facts Plan/i,
    );
    expect(system).toMatch(/outside the plan are optional context/i);
    expect(system).not.toMatch(/Cover EVERY key fact in the documents/i);
  });

  it('有计划时同样允许配送时效问句附一行物流追踪指引', async () => {
    const messages = await buildRagPrompt(PLAN).formatMessages({
      memory: '',
      documents: '## Shipping Policy\n\nTracking number is sent by SMS.',
      input: '这个订单什么时候发货？',
    });
    const system = String(messages[0]?.content ?? '');

    expect(system).toMatch(
      /add one brief line pointing to that tracking channel/i,
    );
    expect(system).toContain('SMS, email, or My Orders');
    expect(system).not.toMatch(/for example, tracking or return clauses/i);
  });

  it('无计划时沿用原 RAG_PROMPT，不出现必答事实清单', async () => {
    const messages = await buildRagPrompt(null).formatMessages({
      memory: '',
      documents: '## Shipping Policy\n\nShips in 1 day.',
      input: '多久发货？',
    });
    const system = String(messages[0]?.content ?? '');
    const base = await RAG_PROMPT.formatMessages({
      memory: '',
      documents: '## Shipping Policy\n\nShips in 1 day.',
      input: '多久发货？',
    });

    expect(system).toBe(String(base[0]?.content ?? ''));
    expect(system).not.toContain('Required Facts Plan');
    expect(system).toMatch(/Cover EVERY key fact in the documents/i);
    expect(system).toMatch(/Stay focused on the question/i);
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
    expect(system).toMatch(
      /Do NOT say "I'm sorry, I couldn't find specific information" when the user asks how to ask, contact, report, or submit something/i,
    );
    expect(system).toMatch(/support-contact fallback instruction/i);
    expect(system).toMatch(
      /If your question isn't answered here, please contact support with/i,
    );
    expect(system).toMatch(/list every required item from the document/i);
    expect(system).toMatch(/fallback or escalation instruction/i);
    expect(system).toMatch(/Do NOT say you couldn't find information/i);
  });
});

describe('回答出口注入用户本轮语言指令', () => {
  const PLAN = {
    factIds: ['f-refund-time'],
    facts: [
      {
        factId: 'f-refund-time',
        documentId: 'doc-refund',
        documentVersion: 2,
        condition: '退款审核通过后',
        conclusion: '1-3 个工作日原路退回',
        sourceChunkId: 'chunk-refund',
        sourceSectionPath: 'Refund > Timing',
        ordinal: 0,
      },
    ],
  };

  it('RAG 无计划/有计划都按本轮问句语言回答，并覆盖英文文档默认语言', async () => {
    for (const plan of [null, PLAN]) {
      const zh = await buildRagPrompt(plan, '退款多久到账？').formatMessages({
        memory: '',
        documents: '## Refund Policy\n\nRefund arrives in 3-5 days.',
        input: '退款多久到账？',
      });
      const zhSystem = String(zh[0]?.content ?? '');
      expect(zhSystem).toContain('Reply in Simplified Chinese');
      expect(zhSystem).toContain(
        'even if the policy documents, tool results, or earlier turns are in English',
      );

      const en = await buildRagPrompt(
        plan,
        'How long does a refund take?',
      ).formatMessages({
        memory: '',
        documents: '## Refund Policy\n\nRefund arrives in 3-5 days.',
        input: 'How long does a refund take?',
      });
      expect(String(en[0]?.content ?? '')).toContain('Reply in English');
    }
  });

  it('RAG 无检索兜底也注入语言指令', async () => {
    const messages = await buildRagFallbackPrompt(
      '今天天气怎么样',
    ).formatMessages({
      memory: '',
      input: '今天天气怎么样',
    });
    const system = String(messages[0]?.content ?? '');
    expect(system).toContain('Reply in Simplified Chinese');
  });

  it('General Chat 注入语言指令', async () => {
    const zh = await buildGeneralChatPrompt('你好').formatMessages({
      conversationContext: '',
      input: '你好',
    });
    expect(String(zh[0]?.content ?? '')).toContain(
      'Reply in Simplified Chinese',
    );

    const en = await buildGeneralChatPrompt('Hello').formatMessages({
      conversationContext: '',
      input: 'Hello',
    });
    expect(String(en[0]?.content ?? '')).toContain('Reply in English');
  });
});
