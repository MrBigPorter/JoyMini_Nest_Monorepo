/**
 * 评测结果的检索证据：把一轮回答「用了哪些知识片段」压缩成可落库的元数据。
 *
 * 只存归因字段（chunk id / 文档 / 标题 / 分数），不存正文：
 * 失败用例要能回答「是没检索、检索了没命中、还是命中了但没被采纳」，
 * 正文预览已经存在于 ChatMessage.meta，不在结果行重复一份。
 */
import type {
  RagCitation,
  RetrievalMeta,
} from '@api/client/ai-customer/graph/state';

/** 单条结果最多留存的片段数；超出部分不影响 hitCount。 */
export const MAX_EVIDENCE_CHUNKS = 10;

export interface RetrievalEvidenceChunk {
  chunkId: string;
  documentId: string;
  title: string;
  domain: string;
  score: number;
}

export interface RetrievalEvidence {
  /** 本轮是否发起过检索 */
  attempted: boolean;
  /** 未检索时由链路给出的原因；检索过则为 null */
  skipReason: string | null;
  /** 检索发出但收尾没等到结果 */
  timedOut: boolean;
  /** 命中总数（可能大于留存条数） */
  hitCount: number;
  chunks: RetrievalEvidenceChunk[];
}

function toChunk(source: RagCitation): RetrievalEvidenceChunk {
  return {
    chunkId: source.chunkId ?? '',
    documentId: source.documentId ?? '',
    title: source.title ?? '',
    domain: source.domain ?? '',
    score:
      typeof source.score === 'number' && Number.isFinite(source.score)
        ? Number(source.score.toFixed(4))
        : 0,
  };
}

/**
 * 证据构建对缺失输入保持宽容：老链路不传 meta 时，
 * 有命中就视为「检索过」，无命中则 `attempted=false` 且不臆造原因。
 */
export function buildRetrievalEvidence(
  sources: RagCitation[] | null | undefined,
  meta: RetrievalMeta | null | undefined,
): RetrievalEvidence {
  const list = Array.isArray(sources) ? sources : [];
  return {
    attempted: meta?.attempted ?? list.length > 0,
    skipReason: meta?.skipReason ?? null,
    timedOut: meta?.timedOut === true,
    hitCount: list.length,
    chunks: list.slice(0, MAX_EVIDENCE_CHUNKS).map(toChunk),
  };
}
