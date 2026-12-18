import { Injectable } from '@nestjs/common';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { sha256 } from '@api/common/crypto.util';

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

export interface AnswerPlan {
  planId: string;
  questionFingerprint: string;
  knowledgeVersionId: string;
  factIds: string[];
  facts: AnswerPlanFact[];
}

/** 检索命中的最小信息；不包含任何评测参照字段。 */
export interface AnswerPlanRetrievalHit {
  chunkId: string;
  documentId: string;
  resultKind?: 'chunk' | 'document';
  includedSections?: string[];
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
 * - chunk 形态：fact.sourceChunkId 必须命中本轮 chunkId；
 * - document 形态（broad 整篇装配）：命中文档且在 includedSections 内
 *   （无 includedSections 时取该文档全部 ready 事实）。
 * - 无命中返回空数组，由调用方走既有 no_evidence 降级。
 */
export function selectAnswerPlanFacts(
  hits: AnswerPlanRetrievalHit[],
  activeFactSets: ActiveFactSetRow[],
): AnswerPlanFact[] {
  if (hits.length === 0 || activeFactSets.length === 0) return [];

  const hitChunkIds = new Set<string>();
  const broadDocSections = new Map<string, Set<string>>();
  const chunkDocIds = new Set<string>();

  for (const hit of hits) {
    if (!hit?.documentId) continue;
    if (hit.resultKind === 'document') {
      const existing = broadDocSections.get(hit.documentId) ?? new Set();
      for (const section of hit.includedSections ?? []) {
        if (typeof section === 'string' && section.trim()) {
          existing.add(section.trim());
        }
      }
      broadDocSections.set(hit.documentId, existing);
    } else {
      if (hit.chunkId) hitChunkIds.add(hit.chunkId);
      chunkDocIds.add(hit.documentId);
    }
  }

  const picked: AnswerPlanFact[] = [];
  for (const factSet of activeFactSets) {
    const broad = broadDocSections.get(factSet.documentId);
    const isChunkDoc = chunkDocIds.has(factSet.documentId);
    if (!broad && !isChunkDoc) continue;

    for (const fact of factSet.facts ?? []) {
      const chunkHit = hitChunkIds.has(fact.sourceChunkId);
      const broadHit =
        !!broad &&
        (broad.size === 0 ||
          (fact.sourceSectionPath != null &&
            broad.has(fact.sourceSectionPath.trim())));
      if (!chunkHit && !broadHit) continue;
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
  constructor(private readonly prisma: PrismaService) {}

  async planForQuestion(input: {
    question: string;
    retrievedHits: AnswerPlanRetrievalHit[];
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

    const facts = selectAnswerPlanFacts(hits, activeFactSets);
    if (facts.length === 0) return null;
    return buildAnswerPlan({
      question,
      knowledgeVersionId: knowledgeVersionIdFor(activeFactSets),
      facts,
    });
  }
}
