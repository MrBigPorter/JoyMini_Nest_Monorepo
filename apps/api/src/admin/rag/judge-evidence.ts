/**
 * 判官证据装配（角色感知）。
 *
 * golden 文档（expectedDocIds）是参照证据，优先解析并整篇保留；
 * 回答实际引用的 chunk（citedChunkIds/citedDocIds/sources）作为补充证据。
 * 同一 chunk 或同一 golden 文档下的引用不会重复进入 cited 角色。
 * 本模块只做解析与角色归类，预算截断与脱敏由 judge-input-spec 负责。
 */
import {
  DOCUMENT_CHUNK_PREFIX,
  JudgeSource,
  resolveJudgeChunkIds,
  resolveJudgeDocIds,
} from './judge-input-spec';

export interface JudgeEvidenceChunk {
  docId: string;
  title?: string;
  content: string;
  chunkId?: string;
}

export interface JudgeEvidenceRag {
  getChunksByDocId(docId: string): Promise<JudgeEvidenceChunk[]>;
  getChunksByIds(chunkIds: string[]): Promise<JudgeEvidenceChunk[]>;
}

export interface JudgeEvidenceParams {
  sources?: JudgeSource[];
  expectedDocIds?: string[];
  citedDocIds?: string[];
  citedChunkIds?: string[];
}

export interface JudgeEvidenceResolution {
  golden: JudgeSource[];
  cited: JudgeSource[];
  goldenRequested: boolean;
  /** 回答引用证据中解析失败或缺失的条数；不中断判定。 */
  missingCitedSources: number;
}

const MAX_JUDGE_DOCS = 10;

function toJudgeSource(
  chunk: JudgeEvidenceChunk,
  chunkId?: string,
): JudgeSource {
  return {
    docId: chunk.docId,
    title: chunk.title,
    chunkId: chunk.chunkId ?? chunkId,
    content: chunk.content,
  };
}

function chunkKey(source: JudgeSource): string {
  return source.chunkId
    ? `chunk:${source.chunkId}`
    : `doc:${source.docId ?? ''}::${source.content}`;
}

export async function resolveJudgeEvidence(
  rag: JudgeEvidenceRag,
  params: JudgeEvidenceParams,
  maxDocs = MAX_JUDGE_DOCS,
): Promise<JudgeEvidenceResolution> {
  const expectedDocIds = resolveJudgeDocIds(
    params.expectedDocIds,
    [],
    maxDocs,
  );
  const golden: JudgeSource[] = [];
  for (const docId of expectedDocIds) {
    const chunks = await rag.getChunksByDocId(docId).catch(() => []);
    for (const chunk of chunks) {
      golden.push(toJudgeSource(chunk));
    }
  }
  const goldenDocIds = new Set(
    golden
      .map((source) => source.docId)
      .filter((docId): docId is string => typeof docId === 'string'),
  );
  const goldenKeys = new Set(golden.map(chunkKey));

  // 旧调用方直接传 sources：在 v6 里视为回答引用证据（cited）。
  if (Array.isArray(params.sources) && params.sources.length > 0) {
    const seen = new Set(goldenKeys);
    const cited: JudgeSource[] = [];
    for (const source of params.sources) {
      if (source.docId && goldenDocIds.has(source.docId)) continue;
      const key = chunkKey(source);
      if (seen.has(key)) continue;
      seen.add(key);
      cited.push({ ...source });
    }
    return {
      golden,
      cited,
      goldenRequested: expectedDocIds.length > 0,
      missingCitedSources: 0,
    };
  }

  const cited: JudgeSource[] = [];
  const seenCited = new Set(goldenKeys);
  let missingCitedSources = 0;

  const citedChunkIds = resolveJudgeChunkIds(params.citedChunkIds);
  const preciseChunkIds: string[] = [];
  const documentModeDocIds: string[] = [];
  for (const chunkId of citedChunkIds) {
    if (chunkId.startsWith(DOCUMENT_CHUNK_PREFIX)) {
      documentModeDocIds.push(chunkId.slice(DOCUMENT_CHUNK_PREFIX.length));
    } else {
      preciseChunkIds.push(chunkId);
    }
  }

  const coveredDocIds = new Set<string>();
  if (preciseChunkIds.length > 0) {
    const chunks = await rag
      .getChunksByIds(preciseChunkIds)
      .catch(() => [] as JudgeEvidenceChunk[]);
    const resolvedIds = new Set(
      chunks
        .map((chunk) => chunk.chunkId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    );
    for (const chunk of chunks) {
      coveredDocIds.add(chunk.docId);
      if (chunk.docId && goldenDocIds.has(chunk.docId)) continue;
      const source = toJudgeSource(chunk);
      const key = chunkKey(source);
      if (seenCited.has(key)) continue;
      seenCited.add(key);
      cited.push(source);
    }
    missingCitedSources += preciseChunkIds.filter(
      (chunkId) => !resolvedIds.has(chunkId),
    ).length;
  }

  const citedDocIds = resolveJudgeDocIds(
    [],
    [...documentModeDocIds, ...(params.citedDocIds ?? [])],
    maxDocs,
  ).filter(
    (docId) => !goldenDocIds.has(docId) && !coveredDocIds.has(docId),
  );
  const expandedDocIds = new Set<string>();
  for (const docId of citedDocIds) {
    if (expandedDocIds.has(docId)) continue;
    expandedDocIds.add(docId);
    const chunks = await rag.getChunksByDocId(docId).catch(() => []);
    if (chunks.length === 0) {
      missingCitedSources += 1;
      continue;
    }
    for (const chunk of chunks) {
      if (chunk.docId && goldenDocIds.has(chunk.docId)) continue;
      const source = toJudgeSource(chunk);
      const key = chunkKey(source);
      if (seenCited.has(key)) continue;
      seenCited.add(key);
      cited.push(source);
    }
  }

  return {
    golden,
    cited,
    goldenRequested: expectedDocIds.length > 0,
    missingCitedSources,
  };
}
