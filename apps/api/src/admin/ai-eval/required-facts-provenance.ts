import {
  EvalRequiredFactEssentiality,
  expectedDocIdsOfCase,
  hasNonEmptyRequiredFacts,
  isKnowledgeEvalCase,
  validateRequiredFactsV2,
} from './required-facts';

export interface RequiredFactsPublishCase {
  id: string;
  expectedAnswer?: string | null;
  requiredFacts?: unknown;
  tags?: unknown;
  metadata?: unknown;
  expected?: unknown;
  expectedDocIds?: unknown;
}

export interface RequiredFactsPublishIssue {
  caseId: string;
  factId?: string;
  field: string;
  path: string;
  code: string;
  reason: string;
}

export interface KnowledgeProvenanceDb {
  knowledgeDocument: {
    findMany(args: Record<string, unknown>): Promise<unknown[]>;
  };
  knowledgeDocumentVersion: {
    findMany(args: Record<string, unknown>): Promise<unknown[]>;
  };
  documentChunk: {
    findMany(args: Record<string, unknown>): Promise<unknown[]>;
  };
}

interface PendingRef {
  caseId: string;
  factId: string;
  refIndex: number;
  refPath: string;
  docKey: string;
  documentVersionId: string;
  chunkId: string;
  sectionPath: string;
  expectedDocIds: string[];
  essentiality: EvalRequiredFactEssentiality;
}

interface DocumentRow {
  id: string;
  docId: string;
  activeVersion: number;
  deletedAt?: Date | null;
  isActive?: boolean;
}

interface VersionRow {
  id: string;
  documentId: string;
  version: number;
}

interface ChunkRow {
  id: string;
  documentId: string;
  documentVersion: number;
  headingPath?: string | null;
}

const PROVENANCE_BATCH_SIZE = 500;
const EXACT_FIELDS = ['documentVersionId', 'chunkId', 'sectionPath'] as const;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const trimmed = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

const normalizeSectionPath = (value: string): string =>
  value.trim().replace(/\s+/g, ' ');

const chunks = <T>(items: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
};

async function batchedFindMany<T>(
  ids: string[],
  query: (batch: string[]) => Promise<unknown[]>,
): Promise<T[]> {
  if (ids.length === 0) return [];
  const results: T[] = [];
  for (const batch of chunks(ids, PROVENANCE_BATCH_SIZE)) {
    const rows = await query(batch);
    results.push(...(rows as T[]));
  }
  return results;
}

/**
 * 发布闸门：契约 v2 结构校验 + 知识库来源批量解析。
 * 只读、无 LLM；所有查询按 ID 集合分批执行，查询次数与用例/来源数量无关地有界。
 */
export async function collectRequiredFactsPublishIssues(
  cases: RequiredFactsPublishCase[],
  db: KnowledgeProvenanceDb,
): Promise<RequiredFactsPublishIssue[]> {
  const issues: RequiredFactsPublishIssue[] = [];
  const pending: PendingRef[] = [];

  for (const row of cases) {
    const knowledge = isKnowledgeEvalCase(row);
    if (knowledge && !hasNonEmptyRequiredFacts(row.requiredFacts)) {
      issues.push({
        caseId: row.id,
        field: 'requiredFacts',
        path: 'requiredFacts',
        code: 'required',
        reason: '知识用例必须登记结构化必答事实 requiredFacts',
      });
      continue;
    }
    if (!Array.isArray(row.requiredFacts) || row.requiredFacts.length === 0) {
      continue;
    }

    const expectedDocIds = expectedDocIdsOfCase(row);
    const expectedSet = new Set(expectedDocIds);
    for (const issue of validateRequiredFactsV2(
      row.requiredFacts,
      'requiredFacts',
      { expectedDocIds },
    )) {
      issues.push({
        caseId: row.id,
        field: issue.field,
        path: issue.path,
        code: issue.code,
        reason: issue.reason,
      });
    }

    row.requiredFacts.forEach((fact, factIndex) => {
      if (!isPlainObject(fact)) return;
      const essentiality = fact.essentiality;
      if (essentiality !== 'must_have' && essentiality !== 'supporting') {
        return;
      }
      const factId = trimmed(fact.factId);
      const refs = Array.isArray(fact.sourceRefs) ? fact.sourceRefs : [];
      refs.forEach((rawRef, refIndex) => {
        if (!isPlainObject(rawRef)) return;
        const refPath = `requiredFacts[${factIndex}].sourceRefs[${refIndex}]`;
        const docKey = trimmed(rawRef.docKey);
        const documentVersionId = trimmed(rawRef.documentVersionId);
        const chunkId = trimmed(rawRef.chunkId);
        const sectionPath = trimmed(rawRef.sectionPath);
        const hasAnyExact = EXACT_FIELDS.some(
          (field) => trimmed(rawRef[field]).length > 0,
        );
        // supporting 仅 docKey 等非精确来源只要求结构合法。
        if (essentiality === 'supporting' && !hasAnyExact) return;
        if (!hasAnyExact) return;

        if (!docKey || !documentVersionId || !chunkId || !sectionPath) {
          issues.push({
            caseId: row.id,
            ...(factId ? { factId } : {}),
            field: refPath,
            path: refPath,
            code: 'exact_source_incomplete',
            reason:
              '精确来源必须同时填写 documentVersionId、docKey、chunkId 与 sectionPath',
          });
          return;
        }
        if (
          essentiality === 'supporting' &&
          expectedDocIds.length > 0 &&
          !expectedSet.has(docKey)
        ) {
          issues.push({
            caseId: row.id,
            ...(factId ? { factId } : {}),
            field: `${refPath}.docKey`,
            path: `${refPath}.docKey`,
            code: 'doc_not_in_expected_doc_ids',
            reason: `来源文档 ${docKey} 不在用例 expectedDocIds 中`,
          });
          return;
        }
        pending.push({
          caseId: row.id,
          factId,
          refIndex,
          refPath,
          docKey,
          documentVersionId,
          chunkId,
          sectionPath,
          expectedDocIds,
          essentiality,
        });
      });
    });
  }

  if (pending.length === 0) return issues;

  const docKeys = [...new Set(pending.map((item) => item.docKey))];
  const versionIds = [
    ...new Set(pending.map((item) => item.documentVersionId)),
  ];
  const chunkIds = [...new Set(pending.map((item) => item.chunkId))];

  const [rawDocs, rawVersions, rawChunks] = await Promise.all([
    batchedFindMany<DocumentRow>(docKeys, (batch) =>
      db.knowledgeDocument.findMany({
        where: { docId: { in: batch }, deletedAt: null, isActive: true },
        select: {
          id: true,
          docId: true,
          activeVersion: true,
          deletedAt: true,
          isActive: true,
        },
      }),
    ),
    batchedFindMany<VersionRow>(versionIds, (batch) =>
      db.knowledgeDocumentVersion.findMany({
        where: { id: { in: batch } },
        select: { id: true, documentId: true, version: true },
      }),
    ),
    batchedFindMany<ChunkRow>(chunkIds, (batch) =>
      db.documentChunk.findMany({
        where: { id: { in: batch } },
        select: {
          id: true,
          documentId: true,
          documentVersion: true,
          headingPath: true,
        },
      }),
    ),
  ]);

  const docs = rawDocs.filter(
    (row) =>
      typeof row?.id === 'string' &&
      typeof row.docId === 'string' &&
      typeof row.activeVersion === 'number' &&
      row.deletedAt == null &&
      row.isActive !== false,
  );
  const versionById = new Map(
    rawVersions
      .filter(
        (row) =>
          typeof row?.id === 'string' && typeof row.documentId === 'string',
      )
      .map((row) => [row.id, row]),
  );
  const chunkById = new Map(
    rawChunks
      .filter(
        (row) =>
          typeof row?.id === 'string' && typeof row.documentId === 'string',
      )
      .map((row) => [row.id, row]),
  );
  const docsByDocKey = new Map<string, DocumentRow[]>();
  for (const doc of docs) {
    const list = docsByDocKey.get(doc.docId) ?? [];
    list.push(doc);
    docsByDocKey.set(doc.docId, list);
  }

  for (const item of pending) {
    const push = (field: string, code: string, reason: string) => {
      issues.push({
        caseId: item.caseId,
        ...(item.factId ? { factId: item.factId } : {}),
        field: `${item.refPath}.${field}`,
        path: `${item.refPath}.${field}`,
        code,
        reason,
      });
    };

    const candidates = docsByDocKey.get(item.docKey) ?? [];
    const version = versionById.get(item.documentVersionId);
    const chunk = chunkById.get(item.chunkId);
    let doc: DocumentRow | undefined;
    if (candidates.length === 1) {
      doc = candidates[0];
    } else if (candidates.length > 1) {
      doc =
        candidates.find(
          (candidate) =>
            version?.documentId === candidate.id ||
            chunk?.documentId === candidate.id,
        ) ?? candidates[0];
    }
    if (!doc) {
      push(
        'docKey',
        'doc_not_found',
        `文档 ${item.docKey} 不存在、未启用或已删除`,
      );
      continue;
    }

    if (!version) {
      push(
        'documentVersionId',
        'document_version_not_found',
        `文档版本 ${item.documentVersionId} 不存在`,
      );
    } else if (version.documentId !== doc.id) {
      push(
        'documentVersionId',
        'document_version_mismatch',
        `文档版本 ${item.documentVersionId} 不属于文档 ${item.docKey}`,
      );
    } else if (version.version !== doc.activeVersion) {
      push(
        'documentVersionId',
        'stale_document_version',
        `文档版本 ${item.documentVersionId}（v${version.version}）不是文档 ${item.docKey} 的激活版本 v${doc.activeVersion}`,
      );
    }

    if (!chunk) {
      push('chunkId', 'chunk_not_found', `分块 ${item.chunkId} 不存在`);
    } else if (chunk.documentId !== doc.id) {
      push(
        'chunkId',
        'chunk_document_mismatch',
        `分块 ${item.chunkId} 不属于文档 ${item.docKey}`,
      );
    } else if (chunk.documentVersion !== doc.activeVersion) {
      push(
        'chunkId',
        'chunk_version_mismatch',
        `分块 ${item.chunkId} 属于文档版本 v${chunk.documentVersion}，不是激活版本 v${doc.activeVersion}`,
      );
    } else {
      const heading = trimmed(chunk.headingPath);
      if (!heading) {
        push(
          'chunkId',
          'chunk_heading_missing',
          `分块 ${item.chunkId} 缺少 headingPath，不能作为精确来源`,
        );
      } else if (
        normalizeSectionPath(heading) !== normalizeSectionPath(item.sectionPath)
      ) {
        push(
          'sectionPath',
          'section_path_mismatch',
          `章节路径不匹配：来源为「${item.sectionPath}」，分块标题路径为「${heading}」`,
        );
      }
    }
  }

  return issues;
}
