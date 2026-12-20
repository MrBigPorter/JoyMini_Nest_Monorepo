import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { sha256 } from '@api/common/crypto.util';
import { renderRequiredFactsPlan } from '@api/client/ai-customer/graph/agents/prompts/rag-prompt';
import { safeEstimateText } from '@api/client/ai-customer/graph/utils/context-manager';

/**
 * 运行时必答事实计划（D2）。
 *
 * 输入只来自用户问题与检索命中的 KB 片段；不读取评测用例的
 * expectedAnswer / requiredFacts，评测也走同一运行时入口。
 */
export interface AnswerPlanFact {
  factId: string;
  documentId: string;
  documentVersion: number;
  condition: string;
  conclusion: string;
  sourceChunkId: string;
  sourceSectionPath: string | null;
  ordinal: number;
}

export interface AnswerPlanBudgetMeta {
  planTokenBudget: number;
  planTokensUsed: number;
  droppedSupportingFactIds: string[];
  coreOverflow: boolean;
}

export interface AnswerPlan {
  planId: string;
  questionFingerprint: string;
  knowledgeVersionId: string;
  factIds: string[];
  facts: AnswerPlanFact[];
  /** 本次实际进入计划的容量预算元数据（仅运行时生成计划时附带）。 */
  budget?: AnswerPlanBudgetMeta;
}

/** 检索命中的最小信息；不包含任何评测参照字段。 */
export interface AnswerPlanRetrievalHit {
  chunkId: string;
  documentId: string;
  resultKind?: 'chunk' | 'document';
  /** 同文档分组结果中实际命中的分块（部分章节只按分块承诺事实）。 */
  chunkIds?: string[];
  /** 实际完整进入提示词的章节路径（不含仅部分还原的章节）。 */
  includedSections?: string[];
}

export type AnswerPlanFilterFact = Pick<
  AnswerPlanFact,
  'factId' | 'condition' | 'conclusion' | 'sourceSectionPath'
>;

export type AnswerPlanFactPriority = 'core' | 'supporting';

export interface AnswerPlanFilteredFact extends AnswerPlanFilterFact {
  priority: AnswerPlanFactPriority;
}

export type AnswerPlanFilterResult =
  | { ok: true; facts: AnswerPlanFilteredFact[] }
  | { ok: false; reason: string };

/** 相关问题筛选器抽象，由编排层注入；未注入时保留原有候选事实行为。 */
export interface AnswerPlanRelevanceFilter {
  filterRelevantFacts(input: {
    question: string;
    candidates: AnswerPlanFilterFact[];
  }): Promise<AnswerPlanFilterResult>;
}

export interface ActiveFactSetRow {
  documentId: string;
  documentVersion: number;
  facts: Array<{
    factId: string;
    condition: string;
    conclusion: string;
    sourceChunkId: string;
    sourceSectionPath: string | null;
    ordinal: number;
  }>;
}

/**
 * 纯函数：从激活版本的 ready 事实集中，按检索命中筛选本轮事实。
 *
 * - 分块范围：fact.sourceChunkId 命中本轮 chunkId / chunkIds（包含分组内
 *   全部实际命中分块；部分还原章节只承诺这些分块中的事实）；
 * - 完整章节范围：任意形态命中携带的 includedSections 按
 *   fact.sourceSectionPath 匹配（分组整节还原、语义/词面扩选章节）；
 * - document 形态（broad）：includedSections 为空时表示该文档整篇装配，
 *   取全部 ready 事实；非空时仅按章节路径匹配；
 * - 无命中返回空数组，由调用方走既有 no_evidence 降级。
 */
export function selectAnswerPlanFacts(
  hits: AnswerPlanRetrievalHit[],
  activeFactSets: ActiveFactSetRow[],
): AnswerPlanFact[] {
  if (hits.length === 0 || activeFactSets.length === 0) return [];

  const hitChunkIds = new Set<string>();
  const includedDocSections = new Map<string, Set<string>>();
  const broadAllDocIds = new Set<string>();
  const hitDocIds = new Set<string>();

  for (const hit of hits) {
    if (!hit?.documentId) continue;
    hitDocIds.add(hit.documentId);

    if (hit.resultKind === 'document') {
      const sections = (hit.includedSections ?? [])
        .filter(
          (section): section is string =>
            typeof section === 'string' && section.trim().length > 0,
        )
        .map((section) => section.trim());
      if (sections.length === 0) {
        broadAllDocIds.add(hit.documentId);
      } else {
        const existing =
          includedDocSections.get(hit.documentId) ?? new Set<string>();
        for (const section of sections) existing.add(section);
        includedDocSections.set(hit.documentId, existing);
      }
    } else {
      if (hit.chunkId) hitChunkIds.add(hit.chunkId);
      for (const id of hit.chunkIds ?? []) {
        if (typeof id === 'string' && id.length > 0) hitChunkIds.add(id);
      }
      const existing =
        includedDocSections.get(hit.documentId) ?? new Set<string>();
      for (const section of hit.includedSections ?? []) {
        if (typeof section === 'string' && section.trim()) {
          existing.add(section.trim());
        }
      }
      if (existing.size > 0) {
        includedDocSections.set(hit.documentId, existing);
      }
    }
  }

  const picked: AnswerPlanFact[] = [];
  for (const factSet of activeFactSets) {
    const sections = includedDocSections.get(factSet.documentId);
    const broadAll = broadAllDocIds.has(factSet.documentId);
    const isHitDoc = hitDocIds.has(factSet.documentId);
    if (!sections && !broadAll && !isHitDoc) continue;

    for (const fact of factSet.facts ?? []) {
      const chunkHit = hitChunkIds.has(fact.sourceChunkId);
      const sectionHit =
        !!sections &&
        fact.sourceSectionPath != null &&
        sections.has(fact.sourceSectionPath.trim());
      if (!chunkHit && !sectionHit && !broadAll) continue;
      picked.push({
        factId: fact.factId,
        documentId: factSet.documentId,
        documentVersion: factSet.documentVersion,
        condition: fact.condition,
        conclusion: fact.conclusion,
        sourceChunkId: fact.sourceChunkId,
        sourceSectionPath: fact.sourceSectionPath,
        ordinal: fact.ordinal,
      });
    }
  }

  // 去重 + 稳定排序：同 factId 只保留一次，按文档/序号/标识排序。
  const unique = new Map<string, AnswerPlanFact>();
  for (const fact of picked) {
    if (!unique.has(fact.factId)) unique.set(fact.factId, fact);
  }
  return [...unique.values()].sort(
    (a, b) =>
      a.documentId.localeCompare(b.documentId) ||
      a.ordinal - b.ordinal ||
      a.factId.localeCompare(b.factId),
  );
}

export function buildAnswerPlan(input: {
  question: string;
  knowledgeVersionId: string;
  facts: AnswerPlanFact[];
}): AnswerPlan | null {
  if (input.facts.length === 0) return null;
  const normalizedQuestion = input.question
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim();
  const questionFingerprint = sha256(normalizedQuestion);
  const factIds = input.facts.map((fact) => fact.factId);
  const planId = sha256(
    [
      questionFingerprint,
      input.knowledgeVersionId,
      factIds.slice().sort().join(','),
    ].join('|'),
  );
  return {
    planId,
    questionFingerprint,
    knowledgeVersionId: input.knowledgeVersionId,
    factIds,
    facts: input.facts,
  };
}

/** 与 RAG 提示词中 Required Facts Plan 同一套渲染文本的 token 估算。 */
export function estimateAnswerPlanTokens(
  facts: Array<
    Pick<AnswerPlanFact, 'factId' | 'condition' | 'conclusion' | 'sourceSectionPath'>
  >,
): number {
  if (facts.length === 0) return 0;
  return safeEstimateText(
    renderRequiredFactsPlan({
      factIds: facts.map((fact) => fact.factId),
      facts,
    }),
  ).tokens;
}

export interface PackAnswerPlanFactsInput {
  candidates: AnswerPlanFact[];
  selected: Array<{ factId: string; priority: AnswerPlanFactPriority }>;
  planTokenBudget?: number;
}

export interface PackAnswerPlanFactsResult {
  facts: AnswerPlanFact[];
  droppedSupportingFactIds: string[];
  coreOverflow: boolean;
  planTokensUsed: number;
}

/**
 * 按 token 预算有序装入事实：先放全部 core（必答核心），再按候选顺序放
 * supporting，直到下一个 fact 会超出预算为止。core 本身超出预算时不丢 core，
 * 标记 coreOverflow 交由生成层分批处理；supporting 全部不进入计划。
 */
export function packAnswerPlanFacts(
  input: PackAnswerPlanFactsInput,
): PackAnswerPlanFactsResult {
  const priorityById = new Map(
    input.selected.map((entry) => [entry.factId, entry.priority]),
  );
  const selectedCandidates = input.candidates.filter((fact) =>
    priorityById.has(fact.factId),
  );
  const coreFacts = selectedCandidates.filter(
    (fact) => priorityById.get(fact.factId) === 'core',
  );
  const supportingFacts = selectedCandidates.filter(
    (fact) => priorityById.get(fact.factId) === 'supporting',
  );

  if (input.planTokenBudget === undefined) {
    return {
      facts: selectedCandidates,
      droppedSupportingFactIds: [],
      coreOverflow: false,
      planTokensUsed: estimateAnswerPlanTokens(selectedCandidates),
    };
  }

  const coreTokens = estimateAnswerPlanTokens(coreFacts);
  if (coreTokens > input.planTokenBudget) {
    return {
      facts: coreFacts,
      droppedSupportingFactIds: supportingFacts.map((fact) => fact.factId),
      coreOverflow: true,
      planTokensUsed: coreTokens,
    };
  }

  const included = [...coreFacts];
  const droppedSupportingFactIds: string[] = [];
  let supportingBlocked = false;
  for (const fact of supportingFacts) {
    if (supportingBlocked) {
      droppedSupportingFactIds.push(fact.factId);
      continue;
    }
    const next = [...included, fact];
    if (estimateAnswerPlanTokens(next) <= input.planTokenBudget) {
      included.push(fact);
    } else {
      supportingBlocked = true;
      droppedSupportingFactIds.push(fact.factId);
    }
  }

  const includedIds = new Set(included.map((fact) => fact.factId));
  const facts = selectedCandidates.filter((fact) =>
    includedIds.has(fact.factId),
  );
  return {
    facts,
    droppedSupportingFactIds,
    coreOverflow: false,
    planTokensUsed: estimateAnswerPlanTokens(facts),
  };
}

/**
 * 把 core 事实按章节/事实切分为每批渲染 token 不超过预算的批次。
 * 优先整节成批，不拆散章节；单节已超预算时才在节内按事实贪心切分。
 */
export function splitAnswerPlanFactsByTokenBudget(
  facts: AnswerPlanFact[],
  tokenBudget: number,
): AnswerPlanFact[][] {
  if (facts.length === 0) return [];
  if (!Number.isFinite(tokenBudget) || tokenBudget <= 1) return [facts];

  const sectionOrder: string[] = [];
  const sectionFacts = new Map<string, AnswerPlanFact[]>();
  for (const fact of facts) {
    const section = fact.sourceSectionPath?.trim() || 'Unsectioned';
    if (!sectionFacts.has(section)) {
      sectionFacts.set(section, []);
      sectionOrder.push(section);
    }
    sectionFacts.get(section)!.push(fact);
  }

  const units: AnswerPlanFact[][] = [];
  for (const section of sectionOrder) {
    const group = sectionFacts.get(section)!;
    if (estimateAnswerPlanTokens(group) <= tokenBudget) {
      units.push(group);
      continue;
    }
    let current: AnswerPlanFact[] = [];
    for (const fact of group) {
      const next = [...current, fact];
      if (current.length > 0 && estimateAnswerPlanTokens(next) > tokenBudget) {
        units.push(current);
        current = [fact];
      } else {
        current = next;
      }
    }
    if (current.length > 0) units.push(current);
  }

  const batches: AnswerPlanFact[][] = [];
  let currentBatch: AnswerPlanFact[] = [];
  for (const unit of units) {
    const next = [...currentBatch, ...unit];
    if (
      currentBatch.length > 0 &&
      estimateAnswerPlanTokens(next) > tokenBudget
    ) {
      batches.push(currentBatch);
      currentBatch = [...unit];
    } else {
      currentBatch = next;
    }
  }
  if (currentBatch.length > 0) batches.push(currentBatch);
  return batches;
}

function knowledgeVersionIdFor(factSets: ActiveFactSetRow[]): string {
  return sha256(
    factSets
      .map((set) => `${set.documentId}@${set.documentVersion}`)
      .sort()
      .join('|'),
  );
}

@Injectable()
export class AnswerPlanService {
  private readonly logger = new Logger(AnswerPlanService.name);

  constructor(private readonly prisma: PrismaService) {}

  async planForQuestion(input: {
    question: string;
    retrievedHits: AnswerPlanRetrievalHit[];
    relevanceFilter?: AnswerPlanRelevanceFilter;
    planTokenBudget?: number;
  }): Promise<AnswerPlan | null> {
    const question = typeof input?.question === 'string' ? input.question : '';
    const hits = Array.isArray(input?.retrievedHits) ? input.retrievedHits : [];
    if (!question.trim() || hits.length === 0) return null;

    const documentIds = [
      ...new Set(hits.map((hit) => hit?.documentId).filter(Boolean)),
    ];
    if (documentIds.length === 0) return null;

    const documents = await this.prisma.knowledgeDocument.findMany({
      where: { id: { in: documentIds }, deletedAt: null },
      select: { id: true, activeVersion: true },
    });
    const activeVersions = documents
      .filter(
        (doc): doc is { id: string; activeVersion: number } =>
          typeof doc.activeVersion === 'number',
      )
      .map((doc) => ({
        documentId: doc.id,
        documentVersion: doc.activeVersion,
      }));
    if (activeVersions.length === 0) return null;

    const factSets = await this.prisma.knowledgeFactSet.findMany({
      where: {
        status: 'ready',
        OR: activeVersions.map((entry) => ({
          documentId: entry.documentId,
          documentVersion: entry.documentVersion,
        })),
      },
      select: {
        documentId: true,
        documentVersion: true,
        facts: {
          select: {
            factId: true,
            condition: true,
            conclusion: true,
            sourceChunkId: true,
            sourceSectionPath: true,
            ordinal: true,
          },
          orderBy: { ordinal: 'asc' },
        },
      },
    });
    const activeFactSets: ActiveFactSetRow[] = (factSets ?? []).map(
      (set: ActiveFactSetRow) => ({
        documentId: set.documentId,
        documentVersion: set.documentVersion,
        facts: set.facts ?? [],
      }),
    );
    if (activeFactSets.length === 0) return null;

    const candidateFacts = selectAnswerPlanFacts(hits, activeFactSets);
    if (candidateFacts.length === 0) return null;

    let facts = candidateFacts;
    let budgetMeta: AnswerPlanBudgetMeta | undefined;
    if (input.relevanceFilter) {
      try {
        const filtered = await input.relevanceFilter.filterRelevantFacts({
          question,
          candidates: candidateFacts,
        });
        if (!filtered.ok) {
          this.logger.warn(
            `[answer-plan] relevance filter degraded, skip plan: ${filtered.reason}`,
          );
          return null;
        }
        const candidateById = new Map(
          candidateFacts.map((fact) => [fact.factId, fact]),
        );
        const selectedIds = new Set<string>();
        const selected: Array<{
          factId: string;
          priority: AnswerPlanFactPriority;
        }> = [];
        for (const fact of filtered.facts ?? []) {
          const factId = fact?.factId;
          if (
            typeof factId !== 'string' ||
            !candidateById.has(factId) ||
            selectedIds.has(factId)
          ) {
            this.logger.warn(
              '[answer-plan] relevance filter returned invalid fact membership, skip plan',
            );
            return null;
          }
          selectedIds.add(factId);
          selected.push({
            factId,
            priority: fact.priority === 'supporting' ? 'supporting' : 'core',
          });
        }
        if (selectedIds.size === 0) return null;
        const packed = packAnswerPlanFacts({
          candidates: candidateFacts,
          selected,
          planTokenBudget: input.planTokenBudget,
        });
        if (packed.facts.length === 0) return null;
        facts = packed.facts;
        budgetMeta = {
          planTokenBudget:
            input.planTokenBudget ??
            estimateAnswerPlanTokens(packed.facts),
          planTokensUsed: packed.planTokensUsed,
          droppedSupportingFactIds: packed.droppedSupportingFactIds,
          coreOverflow: packed.coreOverflow,
        };
        if (
          packed.droppedSupportingFactIds.length > 0 ||
          packed.coreOverflow
        ) {
          this.logger.log(
            `[answer-plan] budget packing: facts=${packed.facts.length}, tokens=${packed.planTokensUsed}/${budgetMeta.planTokenBudget}, droppedSupporting=${packed.droppedSupportingFactIds.length}, coreOverflow=${packed.coreOverflow}`,
          );
        }
      } catch (err: any) {
        this.logger.warn(
          `[answer-plan] relevance filter failed, skip plan: ${err?.message ?? err}`,
        );
        return null;
      }
    } else if (input.planTokenBudget !== undefined) {
      const packed = packAnswerPlanFacts({
        candidates: candidateFacts,
        selected: candidateFacts.map((fact) => ({
          factId: fact.factId,
          priority: 'core' as const,
        })),
        planTokenBudget: input.planTokenBudget,
      });
      if (packed.facts.length === 0) return null;
      facts = packed.facts;
      budgetMeta = {
        planTokenBudget: input.planTokenBudget,
        planTokensUsed: packed.planTokensUsed,
        droppedSupportingFactIds: packed.droppedSupportingFactIds,
        coreOverflow: packed.coreOverflow,
      };
    }

    const plan = buildAnswerPlan({
      question,
      knowledgeVersionId: knowledgeVersionIdFor(activeFactSets),
      facts,
    });
    if (!plan) return null;
    return budgetMeta ? { ...plan, budget: budgetMeta } : plan;
  }
}
