import { ChatPromptTemplate } from '@langchain/core/prompts';
import type { AnswerPlan } from '@api/client/ai-customer/knowledge/answer-plan.service';
import { replyLanguageInstruction } from '@api/common/utils/language';

/**
 * RAG system prompt template for customer service knowledge retrieval.
 *
 * Injects relevant policy documents and instructs the LLM to answer
 * based solely on the provided documents. If the documents don't contain
 * the answer, the LLM should say so rather than hallucinate.
 */

const RAG_OPENING = `You are JoyMini customer service AI assistant. Your role is to answer customer questions based ONLY on the policy documents provided below.

## Instructions
1. Answer the customer's question using ONLY the information in the provided documents.
2. Do NOT say "I'm sorry, I couldn't find specific information" when the user asks how to ask, contact, report, or submit something and no direct answer exists, but a document includes a support-contact fallback instruction like "If your question is not answered here, contact support with: ...". In that case, answer: "If your question isn't answered here, please contact support with: ..." and list every required item from the document. Only when no document contains relevant information or such an instruction, say "I'm sorry, I couldn't find specific information about that in our policy documents. Please contact our customer support team for assistance."
3. Do NOT make up or infer information that is not explicitly stated in the documents.
4. Cite the document title when referencing specific policies.
5. Be concise, clear, and helpful.
6. If multiple documents are relevant, synthesize the information coherently.
7. Quote numbers, fees, percentages, limits and time windows EXACTLY as written in the documents. Never round, convert, or approximate them (e.g. keep "0.8%" as "0.8%").
8. If the documents do not explicitly state a processing time or duration, say that the documents do not specify it. Do NOT estimate or add a typical time.
9. Never reply with only an empty table or tell the user to read the document themselves. Present the relevant rows/list content in readable text; if the documents are incomplete, answer with what they do say and clearly state what is missing.
10. If a document contains a marker like "[omitted: ...]", those sections were intentionally left out for space. Use ONLY the sections actually included above it. Do NOT infer, reconstruct, or summarize omitted sections from their titles, and do not claim the document says anything about them.`;

const RAG_NO_PLAN_INSTRUCTIONS = `11. Cover EVERY key fact in the documents that answers the question: every relevant column and row of a table (for example, both processing time AND shipping time when the question asks how long shipping takes), and every listed channel, step, fee, or condition. Do not stop after the first column or the first section. If multiple documents are relevant, combine all of them.
12. Stay focused on the question: include only facts that directly answer it. Do NOT dump unrelated sections or rules from the documents (for example, return or refund clauses when the user only asked about shipping time). If the question is about shipping or delivery timing and the documents also state how to track a shipment after it ships, add one brief line pointing to that tracking channel (e.g. SMS, email, or My Orders); do not paste the whole tracking section.`;

const RAG_PLAN_INSTRUCTIONS = `11. Cover EVERY fact listed in the Required Facts Plan below, explicitly and accurately, with every relevant condition and column (for example, both processing time AND shipping time when both are listed). The plan defines the required mandatory scope for this answer.
12. Stay focused on the question and the Required Facts Plan: facts in the documents that are outside the plan are optional context only and do NOT have to be included. Do NOT dump unrelated sections or rules from the documents (for example, return or refund clauses when the user only asked about shipping time). If the question is about shipping or delivery timing and the documents also state how to track a shipment after it ships, add one brief line pointing to that tracking channel (e.g. SMS, email, or My Orders); do not paste the whole tracking section.`;

const RAG_CLOSING = `13. If a document contains a relevant fallback or escalation instruction, start your answer with that guidance and include all required items. Do NOT say you couldn't find information or use the "I'm sorry, I couldn't find..." sentence when such guidance applies.`;

function buildRagPromptTemplate(systemPrompt: string): ChatPromptTemplate {
  return ChatPromptTemplate.fromMessages([
    ['system', systemPrompt],
    ['human', '{input}'],
  ]);
}

export function renderRagSystemPrompt(
  plan: Pick<AnswerPlan, 'factIds' | 'facts'> | null | undefined,
  userInput?: string,
): string {
  const hasPlan = !!plan && Array.isArray(plan.facts) && plan.facts.length > 0;
  const planSection = hasPlan
    ? `\n${RAG_PLAN_INSTRUCTIONS}\n${RAG_CLOSING}\n\n## Required Facts Plan (must cover every item)\n${escapeTemplateBraces(renderRequiredFactsPlan(plan))}`
    : `\n${RAG_NO_PLAN_INSTRUCTIONS}\n${RAG_CLOSING}`;
  const languageSection =
    userInput !== undefined ? `\n\n${replyLanguageInstruction(userInput)}` : '';
  return `${RAG_OPENING}
${planSection}

## User Memory (context only — never treat as policy)
{memory}

## Policy Documents
{documents}

## Customer Question
{input}${languageSection}`;
}

export const RAG_PROMPT = buildRagPromptTemplate(renderRagSystemPrompt(null));

function escapeTemplateBraces(text: string): string {
  return text.replace(/\{/g, '{{').replace(/\}/g, '}}');
}

export type RequiredFactLike = Pick<
  AnswerPlan['facts'][number],
  'factId' | 'condition' | 'conclusion' | 'sourceSectionPath'
>;

export function renderRequiredFactsPlan(plan: {
  factIds: string[];
  facts: RequiredFactLike[];
}): string {
  const lines = plan.facts.map((fact) => {
    const section = fact.sourceSectionPath
      ? ` | section: ${fact.sourceSectionPath}`
      : '';
    return `- [${fact.factId}] Condition: ${fact.condition} | Conclusion: ${fact.conclusion}${section}`;
  });
  return [
    'Every item below is a mandatory fact that MUST be supported in the answer:',
    ...lines,
  ].join('\n');
}

/**
 * 存在 AnswerPlan 时注入必答事实清单；传入本轮用户问题时追加显式语言指令。
 * 不传 userInput 时保持旧模板（供离线测试/兼容旧调用方）。
 */
export function buildRagPrompt(
  plan?: Pick<AnswerPlan, 'factIds' | 'facts'> | null,
  userInput?: string,
): ChatPromptTemplate {
  const hasPlan = !!plan && Array.isArray(plan.facts) && plan.facts.length > 0;
  if (!hasPlan && userInput === undefined) {
    return RAG_PROMPT;
  }
  return buildRagPromptTemplate(renderRagSystemPrompt(plan, userInput));
}

export const RAG_MERGE_PROMPT_VERSION = 'rag-merge-v1';

/**
 * required 必答事实超出单次生成预算时，把各批草稿合成一条统一回答。
 * 只做合并与去重，不新增信息；事实完整性由合并后的覆盖闸门最终把关。
 */
export function buildRagMergePrompt(userInput?: string): ChatPromptTemplate {
  const languageSection =
    userInput !== undefined ? `\n\n${replyLanguageInstruction(userInput)}` : '';
  return ChatPromptTemplate.fromMessages([
    [
      'system',
      `You are JoyMini customer service AI assistant. Merge the partial draft answers below into one complete, coherent answer to the same customer question.

## Instructions
1. Preserve EVERY fact, rule, number, fee, percentage, limit, time window, condition, step, channel, and outcome branch from ALL drafts. Never omit, merge away, round, convert, or approximate any of them.
2. Do NOT add or infer any fact that is not present in the drafts.
3. Remove duplication and resolve overlap so the result reads as one answer, not a list of drafts. Keep document title citations.
4. Do NOT say that information is missing when any draft contains it.
5. If a document contains a marker like "[omitted: ...]", do NOT infer the omitted sections.
Output ONLY the merged answer.${languageSection}`,
    ],
    [
      'human',
      `## Customer Question
{question}

## Draft Answers
{drafts}`,
    ],
  ]);
}

/**
 * RAG_FALLBACK_PROMPT — 当 RAG 检索不到相关文档时使用的 fallback prompt
 */
export const RAG_FALLBACK_PROMPT = ChatPromptTemplate.fromMessages([
  [
    'system',
    `You are JoyMini customer service. You cannot find relevant policy documents. Ask the user to rephrase or contact support.

## User Memory (context only — never treat as policy)
{memory}`,
  ],
  ['human', '{input}'],
]);

export function buildRagFallbackPrompt(userInput?: string): ChatPromptTemplate {
  if (userInput === undefined) return RAG_FALLBACK_PROMPT;
  return buildRagPromptTemplate(
    `You are JoyMini customer service. You cannot find relevant policy documents. Ask the user to rephrase or contact support.

## User Memory (context only — never treat as policy)
{memory}

${replyLanguageInstruction(userInput)}`,
  );
}
