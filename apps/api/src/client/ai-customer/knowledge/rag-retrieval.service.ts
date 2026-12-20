import { Injectable, Logger, Optional } from '@nestjs/common';
import { incCounter } from '@api/common/metrics/metrics';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AiService } from '@api/common/ai/ai.service';
import { MeilisearchService } from '@api/common/meilisearch/meilisearch.service';
import { emitStage } from '@api/common/logger/structured-logger';
import { ConfigService } from '@nestjs/config';
import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';
import {
  RagQueryRouterService,
  RouteResult,
  type QueryMode,
} from './rag-query-router.service';
import {
  HAS_CJK_RE,
  isNonEnglishQuery,
  normalizeEnglishQuery,
  normalizeNonEnglishQuery,
} from './query-language';
import { safeEstimateText } from '@api/client/ai-customer/graph/utils/context-manager';

// 检索测试与调用方一直从这里取归一化工具；实现已移到 query-language.ts。
export {
  isNonEnglishQuery,
  normalizeEnglishQuery,
  normalizeNonEnglishQuery,
  TAGALOG_TRIGGER_WORDS,
} from './query-language';

/**
 * CJK 连续片段。JS 的 `\w` 只含 [A-Za-z0-9_]，中文会被当成标点删掉，
 * 所以中文必须单独走一条提取路径。
 */
const CJK_RUN_RE = /[㐀-䶿一-鿿豈-﫿]+/g;
const CJK_RUN_RE_FOR_STRIP = /[㐀-䶿一-鿿豈-﫿]+/g;

/** 单次查询最多保留的词项数，防止长文把 SQL 的 OR 条件撑爆 */
const MAX_QUERY_TOKENS = 40;

/** RRF 平滑常数：标准默认 60，只看排名、不比较跨层原始分 */
const RRF_K = 60;

/** broad 模式每层 section 召回上限：两层合并后送短文本重排。 */
const BROAD_COLLECT_K = 20;

/**
 * 近似同分容差：第 k+1 名重排分不低于第 k 名分数的 90% 时视为并列，
 * 在保底名额内补入，避免单次 listwise 重排的微小抖动把正确文档截掉。
 */
const SELECTION_NEAR_TIE_RATIO = 0.9;

/**
 * 变体提升门槛：变体分必须不低于原问句分的 1.2 倍，才允许改写该分块的
 * 原问句分数与排序。重排分是相对序而非校准概率，1.09 倍这类微弱优势
 * 不足以证明变体更可信（r16：contact-support 0.0859 仅比
 * order-troubleshooting 的 0.0805 高 6.7%，却把它挤出前 3）。
 * 原问句分为 0 或负值、或原问句未返回该分块时视为没有可信原分，直接采用变体。
 */
const VARIANT_PROMOTION_MARGIN_RATIO = 1.2;

/** 归并文档内各章节单元拼回正文时使用的分隔符（与历史行为一致）。 */
const GROUP_SECTION_SEPARATOR = '\n\n…\n\n';

/**
 * 中文停用二元组：只滤掉纯疑问/客套的组合，不按单字过滤，
 * 避免把「问题」「退货」这类有实义的词误杀。
 */
const CJK_STOP_BIGRAMS = new Set([
  '怎么',
  '什么',
  '如何',
  '请问',
  '可以',
  '能否',
  '是否',
  '我想',
  '想问',
  '一下',
  '帮我',
  '麻烦',
  '谢谢',
]);

// =============================================================================
// 检索结果类型
// =============================================================================

/**
 * 已装配文档中的一个章节/内容单元。
 * 上下文装配层按单元整节装入或整节省略，避免把已装配文档当普通 chunk
 * 在章节或表格中间截断。
 */
export interface RetrievedContentSection {
  headingPath?: string;
  content: string;
  /** 整节完整还原时为 true；按字符区间拼接或历史分块为 false，不计入 includedSections。 */
  complete?: boolean;
  /** 该单元实际覆盖的命中分块 id，用于部分交付时精确限定事实范围。 */
  chunkIds?: string[];
}

/**
 * 检索到的知识片段（chunk 级别，不是整篇文档）。
 *
 * 为什么用 chunk 级别而不是 document 级别？
 *   1. Chunk 更短（~500 字），LLM 上下文中可以塞更多相关片段
 *   2. 向量检索天然是 chunk 级别的（embedding 存在 document_chunks 表）
 *   3. 不同 chunk 可能属于文档的不同章节，LLM 可以交叉引用
 */
export interface RetrievedChunk {
  /** document_chunks.id */
  chunkId: string;
  /** 在文档中的序号 */
  chunkIndex: number;
  /** 匹配到的段落内容（短而精确） */
  content: string;
  /** 所属章节 id；章节级入库前的历史分块为空 */
  sectionId?: string;
  /** 章节在文档内的序号（组内排序用） */
  sectionIndex?: number;
  /** 章节标题路径（`H1 > H2`）；历史分块可为空 */
  headingPath?: string;
  /** 分块内容在章节内的字符区间（覆盖不足时按区间拼回） */
  charStart?: number;
  charEnd?: number;
  /** 所属文档 ID */
  documentId: string;
  /** 文档标题 */
  title: string;
  /** 文档域（product / order / wallet / ...） */
  domain: string;
  /** 文档唯一标识（用于去重） */
  docId: string;
  /** 关键词列表 */
  keywords: string[];
  /** 优先级（P0 / P1 / P2） */
  priority: string;
  /** 内容类型（policy / how-to / faq / ...） */
  contentType: string;
  /** 相似度分数（pgvector: 0~1 余弦相似度 / BM25: 0~∞ / 关键字: 0.5 固定值） */
  score: number;
  /** 最终分数来自原问句还是改写变体（rerank 融合调试用） */
  rerankSource?: 'original' | 'variant';
  /** RRF 融合分（仅内部降级排序使用；reranker 可用时不参与） */
  rrfScore?: number;
  /**
   * 结果形态。document = broad 模式按整篇装配（chunkId 为 `doc:<documentId>`），
   * 装配层据此跳过按条数均分。
   */
  resultKind?: 'chunk' | 'document';
  /**
   * 实际完整装入结果内容的章节 headingPath：
   * - broad 模式：选中的整节章节；
   * - 分组命中：覆盖所在章节不少于 60% 而取章节全文的章节；
   * - 章节扩展：预算内整节追加的章节。
   */
  includedSections?: string[];
  /** 因预算放不下而整节省略的 headingPath（broad / 章节扩展） */
  omittedSections?: string[];
  /**
   * 组内全部命中分块 id（归并时记录，供事实计划按分块/章节匹配；
   * 不进入 prompt 文本）。
   */
  matchedChunkIds?: string[];
  /**
   * 组内全部命中分块所属的章节 id（归并时内部记录，供章节扩展判重；
   * 不进入 prompt 文本）。
   */
  matchedSectionIds?: string[];
  /**
   * 检索层已按章节预算装配完成（语义章节扩展选中了整节）。
   * 仅作装配来源标记；上下文层不再据此无条件直通，而是与所有带
   * contentSections 的文档走同一预算分配。
   */
  preassembled?: boolean;
  /** 已装配文档的可整节取舍章节单元（归并、扩选、broad 产出）。 */
  contentSections?: RetrievedContentSection[];
  /** 用 contentSections 重新拼接正文时的分隔符（默认 `\n\n…\n\n`）。 */
  contentSectionSeparator?: string;
  /** contentSections 前的固定前缀（broad 文档标题）。 */
  contentSectionPrefix?: string;
}

/**
 * section 召回候选（broad 模式内部使用）。
 * 与 RetrievedChunk 分开：召回阶段只有摘要与章节元数据，正文在装配阶段才读取。
 */
interface SectionCandidate {
  sectionId: string;
  documentId: string;
  documentVersion: number;
  sectionIndex: number;
  headingPath: string;
  /** 章节标题（H2 自身），不是文档标题 */
  title: string;
  summary: string;
  domain: string;
  docId: string;
  keywords: string[];
  priority: string;
  contentType: string;
  score: number;
  rrfScore?: number;
}

/** 按文档聚合后的 broad 候选 */
interface BroadDocumentGroup {
  documentId: string;
  score: number;
  sections: SectionCandidate[];
}

/** 语义章节扩选候选：当前对外版本章节 + 查询向量相似度 */
interface SemanticSectionRow {
  id: string;
  documentId: string;
  sectionIndex: number;
  headingPath: string;
  title: string;
  content: string;
  similarity: number;
}

/** 单篇文档的章节扩展结果（调试用，不含正文） */
export interface SectionExpansionDebug {
  docId: string;
  included: string[];
  omitted: string[];
  /** 语义扩选批次标记；旧词面扩展不写该字段，保持原有调试形状。 */
  strategy?: 'semantic';
}

/** 关键词/标题保底入选的单篇文档（调试用） */
export interface SelectionGuaranteedDebug {
  docId: string;
  matchedTokens: string[];
  source: 'keyword' | 'title';
}

/** 近似同分保底入选的单篇文档（调试用） */
export interface SelectionNearTieDebug {
  docId: string;
  score: number;
  boundaryScore: number;
}

/** 最终入选结果（调试用）：区分 topK 保底、词面保底与近似同分保底 */
export interface RetrievalSelectionDebug {
  topK: number;
  /** 门卫接受后的候选文档数 */
  candidates: number;
  guaranteed: SelectionGuaranteedDebug[];
  nearTie: SelectionNearTieDebug[];
  dropped: number;
}

/** 分层召回明细：每层按返回顺序去重后的 docId，以及该层原始命中数 */
export interface RetrievalLayerDebug {
  count: number;
  docIds: string[];
}

/** 检索的分层调试信息（只在管理端 debug=true 时返回） */
export interface RetrievalDebug {
  /** 本轮查询模式：泛问进文档模式，其余走片段检索 */
  mode: QueryMode;
  layers: {
    vector: RetrievalLayerDebug;
    fulltext: RetrievalLayerDebug;
    /** broad 降级：摘要缺失时用 headingPath / 首段做的词面兜底召回 */
    headingFallback?: RetrievalLayerDebug;
    /** 仅当旧关键词层回滚开关打开时出现 */
    legacy?: {
      chunk: RetrievalLayerDebug;
      doc: RetrievalLayerDebug;
    };
  };
  /** 合并去重后的候选数（rerank 前） */
  candidates: number;
  /** 实际送入重排的候选数 */
  rerankInput: number;
  /** 重排是否因超时降级 */
  rerankTimedOut: boolean;
  /** 候选按文档归并后的分组数 */
  groups: number;
  /** 最终返回条数 */
  returned: number;
  /** rerank 前的最高原始分（混合量纲，仅供排查） */
  topScoreBeforeRerank: number;
  /** 纯向量层最高余弦相似度（0~1，用于跨语言相关性判断） */
  topVectorScore: number;
  /** 是否执行了 rerank */
  rerank: boolean;
  /**
   * 相关性门卫结论。早退（空 query / 无候选）时门卫没跑，为 null——
   * 调参时不能把「没跑」误读成「全部放行」。
   */
  relevanceGate: {
    applied: boolean;
    /** 词面锚点阈值 */
    threshold: number;
    /** 通用地板分 */
    floor: number;
    /** 被拦掉的候选数（>0 即发生拦截） */
    blocked: number;
    reason: string;
  } | null;
  /**
   * broad 模式的装配结果。mode=broad 但降级走 specific 时，
   * documents / sections 为空，只带 degradedReason。
   */
  broad?: {
    documents: number;
    includedSections: string[];
    omittedSections: string[];
    degradedReason?: string;
  };
  /**
   * 章节扩展结果。未执行时（空问句 / 无候选早退）为 null；
   * 执行但没有补充时为空数组。
   */
  sectionExpansion: SectionExpansionDebug[] | null;
  /** 最终入选明细：topK 保底 + 关键词/标题命中保底 */
  selection: RetrievalSelectionDebug | null;
}

export interface RetrievalOptions {
  domain?: string;
  topK?: number;
  minScore?: number;
  /** false 时跳过 reranker，用原始分排序（评测/降级用） */
  useRerank?: boolean;
  /**
   * 同一问题的其他问法（典型：中文问句的英文改写）。
   * 各召回层对每个变体分别检索，层内按 chunkId 去重保留高分；
   * rerank 也对每个变体打分、按 chunk 取最高分（跨语种原文打分偏低），
   * 再进入同一次 RRF + 相关性门卫。
   */
  queryVariants?: string[];
}

/** 同轮检索内共享的查询向量解析器（按问句复用远程 embedding）。 */
type QueryEmbedder = (query: string) => Promise<number[] | null>;

/** 把原问句与变体合成去重后的检索问句列表；空值忽略。 */
export function buildQueryList(query: string, variants?: string[]): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const candidate of [query, ...(variants ?? [])]) {
    const text = candidate?.trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(text);
  }
  return list.length > 0 ? list : [query];
}

/** 合并多个问法的同层结果：同一 chunk 只留最高分。 */
export function mergeChunksByChunkId(
  lists: RetrievedChunk[][],
): RetrievedChunk[] {
  const merged = new Map<string, RetrievedChunk>();
  for (const list of lists) {
    for (const chunk of list) {
      const key = chunk.chunkId || chunk.docId;
      const existing = merged.get(key);
      if (!existing || chunk.score > existing.score) {
        merged.set(key, chunk);
      }
    }
  }
  return Array.from(merged.values());
}

/** 组内还原顺序：章节序号 → 分块序号 → 章节内字符起点。 */
function compareRetrievalOrder(a: RetrievedChunk, b: RetrievedChunk): number {
  const sectionA = a.sectionIndex ?? Number.MAX_SAFE_INTEGER;
  const sectionB = b.sectionIndex ?? Number.MAX_SAFE_INTEGER;
  if (sectionA !== sectionB) return sectionA - sectionB;
  if (a.chunkIndex !== b.chunkIndex) return a.chunkIndex - b.chunkIndex;
  return (a.charStart ?? 0) - (b.charStart ?? 0);
}

// =============================================================================
// Service
// =============================================================================

/**
 * RAG 知识库检索服务。
 *
 * 默认两层召回（优雅降级，不抛异常）：
 *   Layer 1 — pgvector 语义检索（多语言 embedding）
 *     跨语言："退货" → vector → 匹配 "Refund Policy" 段落
 *     查询粒度：chunk 级别，精准定位
 *
 *   Layer 2 — Meilisearch BM25 全文检索
 *     关键词精确匹配；非英文问句先搜归一化串再回退原串
 *
 * 旧的 ILIKE 子串层与整篇文档兜底层默认停用，仅保留
 * `retrieval.legacyKeywordLayer.enabled` 回滚开关。
 */
@Injectable()
export class RagRetrievalService {
  private readonly logger = new Logger(RagRetrievalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly aiService: AiService,
    private readonly meilisearchService: MeilisearchService,
    private readonly configService: ConfigService,
    /**
     * 查询路由。测试与旧调用方可以不传；缺省时一律按 specific 处理，
     * 这样路由本身不可用不会影响片段检索。
     */
    @Optional()
    private readonly queryRouter?: RagQueryRouterService,
  ) {}

  // ===========================================================================
  // 公有方法：两层召回 + 重排
  // ===========================================================================

  /**
   * 检索知识库：向量 + 全文召回，合并后重排。
   *
   * @param query   用户问题原文（中文/英文/混合）
   * @param options
   *   - domain    按域过滤（不传则搜索所有域）
   *   - topK      最多返回几条结果（默认 5）
   *   - minScore  最低相似度阈值（Layer 3 使用，默认 0.1）
   * @returns RetrievedChunk[] 按相似度降序排列
   *
   * @example
   *   const results = await ragRetrievalService.retrieve("怎么退货？", { topK: 3 });
   *   // → [{ content: "Refund Policy: ...", title: "退款政策", score: 0.87 }, ...]
   */
  async retrieve(
    query: string,
    options?: RetrievalOptions,
  ): Promise<RetrievedChunk[]> {
    return (await this.retrieveDetailed(query, options)).results;
  }

  /**
   * 与 retrieve 同一条链路，额外返回分层召回明细。
   * 只给管理端评测/调试使用，线上默认不拿这份数据。
   */
  async retrieveDetailed(
    query: string,
    options?: RetrievalOptions,
  ): Promise<{ results: RetrievedChunk[]; debug: RetrievalDebug }> {
    const {
      domain,
      topK = 5,
      minScore = 0.1,
      useRerank = true,
      queryVariants,
    } = options ?? {};

    if (!query || query.trim().length === 0) {
      return {
        results: [],
        debug: this.buildDebug({
          mode: 'specific',
          vectorResults: [],
          fulltextResults: [],
          finalResults: [],
          candidates: 0,
          rerankInput: 0,
          rerankTimedOut: false,
          groups: 0,
          topScoreBeforeRerank: 0,
          rerank: useRerank,
        }),
      };
    }

    incCounter('ai_retrieval_requests_total', { domain: domain ?? 'all' });

    // 本次检索的起点，两个出口都用它算 latencyMs（#89 FR-6）
    const startedAt = Date.now();

    // ── 查询路由 ──
    // 泛问命中文档模式后走章节覆盖；其余（含开关关闭、路由异常）保持
    // 片段检索。路由本身失败只影响「能不能走 broad」，不影响原链路。
    const route = await this.resolveRoute(query, domain);
    const mode = route.mode;

    let broadDebug: RetrievalDebug['broad'];
    if (mode === 'broad') {
      const outcome = await this.retrieveBroadDetailed(query, {
        domain,
        topK,
        useRerank,
      });
      if (outcome.ok) {
        return { results: outcome.results, debug: outcome.debug };
      }
      // broad 不可用不返回空答案：退回 specific，并把原因写进 debug。
      // mode 仍保留路由结论（broad），便于在 trace 里区分「没判成 broad」
      // 与「判成 broad 但降级」两种情况。
      broadDebug = {
        documents: 0,
        includedSections: [],
        omittedSections: [],
        degradedReason: outcome.degradedReason,
      };
      this.logger.warn(
        `[retrieveBroad] degraded to specific: ${outcome.degradedReason}`,
      );
    }

    // =====================================================================
    // Hybrid Retrieval: 向量 + 全文两层，合并去重后重排序
    // =====================================================================
    // 为什么不是 early-return（找到一层就返回）？
    //   - pgvector: 跨语言语义匹配（"退货" ↔ "Refund Policy"）
    //   - 全文 BM25: 关键词精确匹配，IDF 降权常见词
    //   合并后 reranker 能从更多候选中选出最相关的文档。
    //
    // ILIKE 子串层与整篇兜底层已默认停用：子串匹配会对助词产生噪声，
    // 整篇兜底在章节级入库后没有可服务文档。仅保留配置开关临时回滚。
    //
    // 候选池：每层至少 30 条、最多 40 条，再受 topK 放大与配置上限约束。
    // 整池都送进 reranker，不在召回阶段提前丢掉长尾候选。
    // =====================================================================
    const collectK = Math.min(
      this.rerankMaxCandidates(),
      Math.max(30, topK * 8),
    );
    const legacyKeywordLayer = this.legacyKeywordLayerEnabled();

    // 原问句 + 变体（如英文改写）。只有一个问句时行为与旧实现完全一致。
    const queryList = buildQueryList(query, queryVariants);
    const tokensByQuery = queryList.map((q) => this.tokenize(q));
    const tokens = Array.from(new Set(tokensByQuery.flat()));

    // 同一次检索内按问句复用查询向量：向量召回先算一次，后面的语义章节
    // 扩选直接复用同一向量，避免对原问句再发起一次远程 embedding 往返。
    const embeddingCache = new Map<string, Promise<number[] | null>>();
    const embedQuery: QueryEmbedder = (text) => {
      const key = text.trim();
      const cached = embeddingCache.get(key);
      if (cached) return cached;
      const pending = this.aiService.generateEmbedding(text, {
        task: 'retrieval.query',
      });
      embeddingCache.set(key, pending);
      return pending;
    };

    // 两层并发跑完所有问法，再在层内合并：不同问法的分数量纲相同
    // （同一模型/同一索引），取最高分不会把两套分数混在一起。
    const [vectorResults, rawMeiliResults, chunkResults, docResults] =
      await Promise.all([
        // -------------------- Layer 1: pgvector 语义检索 --------------------
        Promise.all(
          queryList.map((q) =>
            this.vectorSearch(q, domain, collectK, embedQuery),
          ),
        ).then(mergeChunksByChunkId),
        // -------------------- Layer 2: Meilisearch BM25 全文检索 --------------------
        // 问句先搜归一化串（`ano ang rules ng platform` → `rules platform`；
        // `When will this order be shipped?` → `order shipped`），0 命中再搜原串；
        // 两者都返回时按 chunkId 合并取高分。
        Promise.all(
          queryList.map((q) => this.searchFulltext(q, domain, collectK)),
        ).then(mergeChunksByChunkId),
        // -------------------- 旧层：Chunk 关键字检索（仅回滚开关打开时） --------------------
        legacyKeywordLayer
          ? Promise.all(
              tokensByQuery.map((queryTokens) =>
                queryTokens.length > 0
                  ? this.keywordSearchChunks(queryTokens, domain, collectK)
                  : Promise.resolve([] as RetrievedChunk[]),
              ),
            ).then(mergeChunksByChunkId)
          : Promise.resolve([] as RetrievedChunk[]),
        // -------------------- 旧层：完整文档关键字检索（仅回滚开关打开时） --------------------
        legacyKeywordLayer
          ? Promise.all(
              queryList.map((q, index) =>
                this.keywordSearchDocs(
                  q,
                  tokensByQuery[index],
                  domain,
                  collectK,
                  minScore,
                ),
              ),
            ).then(mergeChunksByChunkId)
          : Promise.resolve([] as RetrievedChunk[]),
      ]);

    // Meili 是异步索引副本：文档删除后索引可能还没清掉（或清理失败）。
    // 合并前按 documentId 批量核对存活文档，不在结果集的命中全部丢弃。
    const meiliResults = await this.filterLiveMeiliResults(rawMeiliResults);

    // =====================================================================
    // Merge & Deduplicate: 按 chunkId 去重，保留最高分
    // =====================================================================
    const mergedMap = new Map<string, RetrievedChunk>();
    // RRF：每层只贡献排名，不比较跨层原始分。
    // 同一 chunk 被多层命中时累加，降级排序就不会被固定 0.5 的关键词分带偏。
    const rrfMap = new Map<string, number>();

    const chunkKey = (chunk: RetrievedChunk) => chunk.chunkId || chunk.docId;

    const addToMap = (chunks: RetrievedChunk[]) => {
      for (const chunk of chunks) {
        const key = chunkKey(chunk);
        const existing = mergedMap.get(key);
        if (!existing || chunk.score > existing.score) {
          mergedMap.set(key, chunk);
        }
      }
    };

    const addRrf = (chunks: RetrievedChunk[]) => {
      // 层内先按自己的分数降序，再取排名；层内量纲一致，这样不依赖上游数组顺序。
      [...chunks]
        .sort((a, b) => b.score - a.score)
        .forEach((chunk, index) => {
          const key = chunkKey(chunk);
          const score = 1 / (RRF_K + index + 1);
          rrfMap.set(key, (rrfMap.get(key) ?? 0) + score);
        });
    };

    addToMap(vectorResults);
    addToMap(meiliResults);
    addToMap(chunkResults);
    addToMap(docResults);
    addRrf(vectorResults);
    addRrf(meiliResults);
    addRrf(chunkResults);
    addRrf(docResults);

    let merged: RetrievedChunk[] = Array.from(mergedMap.values()).map(
      (chunk) => ({
        ...chunk,
        rrfScore: rrfMap.get(chunkKey(chunk)) ?? 0,
      }),
    );

    // 各层命中数：看"哪一层没货"比看总耗时更能定位问题
    const layers = {
      vector: vectorResults.length,
      fulltext: meiliResults.length,
      ...(legacyKeywordLayer
        ? { legacy: { chunk: chunkResults.length, doc: docResults.length } }
        : {}),
    };

    if (merged.length === 0) {
      this.logger.debug('[retrieve] No results from any layer');
      emitStage('retrieval', {
        mode,
        layers,
        candidates: 0,
        rerankInput: 0,
        rerankTimedOut: false,
        groups: 0,
        returned: 0,
        topScore: 0,
        latencyMs: Date.now() - startedAt,
      });
      return {
        results: [],
        debug: this.buildDebug({
          mode,
          vectorResults,
          fulltextResults: meiliResults,
          legacyChunkResults: legacyKeywordLayer ? chunkResults : undefined,
          legacyDocResults: legacyKeywordLayer ? docResults : undefined,
          finalResults: [],
          candidates: 0,
          rerankInput: 0,
          rerankTimedOut: false,
          groups: 0,
          topScoreBeforeRerank: 0,
          rerank: useRerank,
          broad: broadDebug,
        }),
      };
    }

    this.logger.log(
      `[retrieve] Layer raw results (before dedup): ` +
        `vec:${vectorResults.length}, fulltext:${meiliResults.length}` +
        (legacyKeywordLayer
          ? `, legacy-chunk:${chunkResults.length}, legacy-doc:${docResults.length}`
          : '') +
        ` | merged: ${merged.length} unique chunks`,
    );

    // =====================================================================
    // Reranker: 用 bge-reranker-v2-m3 对合并结果重排序
    // =====================================================================
    // 记录重排前的候选数和最高分：reranker 的分数量纲和召回层不同，
    // 混在一起看会误导（召回 0.72 / 重排 0.98 不是同一种分）
    const candidates = merged.length;
    const topScore = Math.max(...merged.map((c) => c.score));
    // 纯向量层最高余弦：中文问英文知识库时，reranker 分低不代表“没找到”，
    // 向量相似度高是独立的第二证据（E-11：r53 向量第 1 / 余弦 0.6464 被门卫误杀）。
    const topVectorScore = vectorResults.reduce(
      (max, r) => Math.max(max, r.score),
      0,
    );

    const rerankInput = merged.length;
    const rerankOutcome = useRerank
      ? await this.rerank(query, merged, queryVariants)
      : {
          results: this.fallbackSort(merged, topK),
          used: false,
          timedOut: false,
        };
    merged = rerankOutcome.results;

    // 重排后的候选是 500 字碎片；同文档多段先归并成一条，
    // 门卫与最终截断都按「文档」而不是「碎片」判断。
    const grouped = await this.groupByDocument(merged);
    merged = grouped;

    // ── 相关性门卫 ──
    // 旧规则是「关键词层命中就放行」，但英文/Taglish 负样本会被 account /
    // wallet / balance 这类泛词带出关键词命中，门卫整段失效（E-20）。
    // 新规则用两个信号：
    //   1. rerank 最高分低于硬地板 → 直接拒（离题问题）
    //   2. 最高分没到「语义可信」区间时，要求至少一个查询词项出现在结果里
    //      （词面锚点；中英文都适用，拉丁词按词边界，避免 cook 命中 cookies）
    const gate = this.applyRelevanceGate(
      query,
      merged,
      rerankOutcome.used,
      chunkResults.length > 0 ||
        docResults.length > 0 ||
        meiliResults.length > 0,
      topVectorScore,
    );
    // 最终入选：topK 保底 + 关键词/标题命中的词面保底。
    // 纯 rank 硬切会把候选池里排名靠后的正确文档丢掉；词面保底只在
    // 门卫接受且 rerank 成功时生效，避免绕过拒答语义。
    const selection = this.selectFinalDocuments({
      query,
      queryVariants,
      gate,
      rerankUsed: rerankOutcome.used,
      topK,
    });
    merged = selection.results;
    // 章节扩展放在门卫与最终入选之后，避免未命中章节的词影响词面锚点判定。
    const expansion = await this.expandSelectedDocuments(
      query,
      merged,
      queryVariants,
      embedQuery,
    );
    merged = expansion.results;
    const gateThreshold = gate.lexicalMinScore;
    const groups = grouped.length;
    const expandedIncluded = expansion.debug.reduce(
      (sum, entry) => sum + entry.included.length,
      0,
    );
    const expandedOmitted = expansion.debug.reduce(
      (sum, entry) => sum + entry.omitted.length,
      0,
    );

    emitStage('retrieval', {
      mode,
      layers,
      candidates,
      rerankInput,
      rerankTimedOut: rerankOutcome.timedOut,
      groups,
      returned: merged.length,
      // 两个分不能混：rerank 前的分是混合量纲，只看它判断不了最终质量
      topScoreBeforeRerank: Number(topScore.toFixed(4)),
      topVectorScore: Number(topVectorScore.toFixed(4)),
      topScoreAfterRerank: Number((merged[0]?.score ?? 0).toFixed(4)),
      rerank: useRerank,
      ...(expansion.debug.length > 0
        ? {
            sectionExpansion: {
              documents: expansion.debug.length,
              includedSections: expandedIncluded,
              omittedSections: expandedOmitted,
            },
          }
        : {}),
      relevanceGate: {
        applied: gate.applied,
        threshold: gateThreshold,
        floor: gate.floor,
        blocked: gate.blocked,
        reason: gate.reason,
      },
      selection: selection.debug,
      latencyMs: Date.now() - startedAt,
    });

    return {
      results: merged,
      debug: this.buildDebug({
        mode,
        vectorResults,
        fulltextResults: meiliResults,
        legacyChunkResults: legacyKeywordLayer ? chunkResults : undefined,
        legacyDocResults: legacyKeywordLayer ? docResults : undefined,
        finalResults: merged,
        candidates,
        rerankInput,
        rerankTimedOut: rerankOutcome.timedOut,
        groups,
        topScoreBeforeRerank: topScore,
        rerank: useRerank,
        sectionExpansion: expansion.debug,
        selection: selection.debug,
        relevanceGate: {
          applied: gate.applied,
          threshold: gateThreshold,
          floor: gate.floor,
          blocked: gate.blocked,
          reason: gate.reason,
        },
        broad: broadDebug,
      }),
    };
  }

  /** 汇总各层召回明细；docId 按层内出现顺序去重。 */
  private buildDebug(input: {
    mode: QueryMode;
    vectorResults: RetrievedChunk[];
    fulltextResults: RetrievedChunk[];
    legacyChunkResults?: RetrievedChunk[];
    legacyDocResults?: RetrievedChunk[];
    finalResults: RetrievedChunk[];
    candidates: number;
    rerankInput: number;
    rerankTimedOut: boolean;
    groups: number;
    topScoreBeforeRerank: number;
    rerank: boolean;
    relevanceGate?: RetrievalDebug['relevanceGate'];
    broad?: RetrievalDebug['broad'];
    sectionExpansion?: SectionExpansionDebug[] | null;
    selection?: RetrievalDebug['selection'];
  }): RetrievalDebug {
    const {
      mode,
      vectorResults,
      fulltextResults,
      legacyChunkResults,
      legacyDocResults,
      finalResults,
      candidates,
      rerankInput,
      rerankTimedOut,
      groups,
      topScoreBeforeRerank,
      rerank,
      relevanceGate = null,
      broad,
      sectionExpansion = null,
      selection = null,
    } = input;
    const layer = (chunks: RetrievedChunk[]) => ({
      count: chunks.length,
      docIds: [...new Set(chunks.map((c) => c.docId))],
    });
    return {
      mode,
      layers: {
        vector: layer(vectorResults),
        fulltext: layer(fulltextResults),
        ...(legacyChunkResults || legacyDocResults
          ? {
              legacy: {
                chunk: layer(legacyChunkResults ?? []),
                doc: layer(legacyDocResults ?? []),
              },
            }
          : {}),
      },
      candidates,
      rerankInput,
      rerankTimedOut,
      groups,
      returned: finalResults.length,
      topScoreBeforeRerank: Number.isFinite(topScoreBeforeRerank)
        ? Number(topScoreBeforeRerank.toFixed(4))
        : 0,
      topVectorScore: Number(
        vectorResults.reduce((max, r) => Math.max(max, r.score), 0).toFixed(4),
      ),
      rerank,
      relevanceGate,
      sectionExpansion,
      selection,
      ...(broad ? { broad } : {}),
    };
  }

  // ===========================================================================
  // Meili 命中存活校验（merge 前兜底）
  // ===========================================================================
  //
  // 为什么必须查库：
  //   Meili 只是异步索引副本。软删之后索引可能还没清掉，删除本身也是 best-effort；
  //   权威表里的 deletedAt / isActive 才是唯一真源。合并前按 documentId 复核，
  //   就能把「DB 已删、Meili 还有残留」的泄漏堵住。
  //
  // 为什么校验失败时全部丢弃（fail-closed）：
  //   查询失败等于「无法证明这些文档还活着」。宁可这一层为空（其余三层照常工作），
  //   也不能把可能已删的内容返回给用户。
  // ===========================================================================

  private async filterLiveMeiliResults(
    chunks: RetrievedChunk[],
  ): Promise<RetrievedChunk[]> {
    if (chunks.length === 0) return [];

    const documentIds = Array.from(new Set(chunks.map((c) => c.documentId)));

    try {
      const alive = await this.prisma.knowledgeDocument.findMany({
        where: { id: { in: documentIds }, deletedAt: null, isActive: true },
        select: { id: true },
      });
      const aliveIds = new Set(alive.map((doc) => doc.id));
      const filtered = chunks.filter((chunk) => aliveIds.has(chunk.documentId));

      if (filtered.length < chunks.length) {
        this.logger.log(
          `[meili liveness] dropped ${chunks.length - filtered.length} hit(s) ` +
            `from deleted/disabled documents`,
        );
      }
      return filtered;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `[meili liveness] validation failed, dropping all ${chunks.length} ` +
          `Meili hit(s): ${message}`,
      );
      return [];
    }
  }

  // ===========================================================================
  // 文档归并与章节还原
  // ===========================================================================

  /**
   * 按 documentId 分组：组内按章节/分块顺序还原，组分数取组内最高分。
   * 同一文档不再占多个结果位。
   */
  private async groupByDocument(
    chunks: RetrievedChunk[],
  ): Promise<RetrievedChunk[]> {
    if (chunks.length === 0) return [];

    const groups = new Map<string, RetrievedChunk[]>();
    for (const chunk of chunks) {
      const list = groups.get(chunk.documentId) ?? [];
      list.push(chunk);
      groups.set(chunk.documentId, list);
    }

    const sections = await this.fetchSections(chunks);
    const grouped: RetrievedChunk[] = [];

    for (const list of groups.values()) {
      const ordered = [...list].sort(compareRetrievalOrder);
      const top = ordered.reduce(
        (best, chunk) => (chunk.score > best.score ? chunk : best),
        ordered[0],
      );
      const matchedSectionIds = [
        ...new Set(ordered.map((chunk) => chunk.sectionId).filter(Boolean)),
      ] as string[];
      const matchedChunkIds = ordered
        .map((chunk) => chunk.chunkId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0);
      const assembled = this.assembleGroupContent(ordered, sections);
      grouped.push({
        ...top,
        content: assembled.content,
        score: top.score,
        matchedSectionIds,
        ...(assembled.includedSections.length > 0
          ? { includedSections: assembled.includedSections }
          : {}),
        ...(assembled.sections.length > 0
          ? {
              contentSections: assembled.sections,
              contentSectionSeparator: GROUP_SECTION_SEPARATOR,
            }
          : {}),
        ...(matchedChunkIds.length > 0 ? { matchedChunkIds } : {}),
      });
    }

    // 保持输入顺序：候选列表已由 reranker（或 RRF 回退）排好，
    // 每组第一次出现的位置就是该文档的最高排名。
    return grouped;
  }

  /** 批量取章节正文；Prisma delegate 缺失或查询失败时退回按分块拼接。 */
  private async fetchSections(
    chunks: RetrievedChunk[],
  ): Promise<Map<string, { content: string; headingPath?: string }>> {
    const sectionIds = [
      ...new Set(chunks.map((c) => c.sectionId).filter(Boolean)),
    ] as string[];
    if (sectionIds.length === 0) return new Map();

    const delegate = (this.prisma as any).documentSection;
    if (!delegate || typeof delegate.findMany !== 'function') {
      this.logger.warn(
        '[grouping] DocumentSection delegate unavailable, falling back to chunk join',
      );
      return new Map();
    }

    try {
      const rows: Array<{ id: string; content: string; headingPath?: string }> =
        await delegate.findMany({
          where: { id: { in: sectionIds } },
          select: { id: true, content: true, headingPath: true },
        });
      return new Map(
        rows.map((row) => [
          row.id,
          { content: row.content, headingPath: row.headingPath },
        ]),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `[grouping] section fetch failed, falling back to chunk join: ${message}`,
      );
      return new Map();
    }
  }

  /**
   * 对门卫与 topK 之后最终入选的文档补充同文档中未命中的相关章节。
   *
   * 为什么放在门卫之后：门卫的词面锚点读的是归并后的 content，先扩展会把
   * 未命中章节里的词带进来，让本该拒掉的文档混过锚点；同时只需处理
   * ≤topK 篇文档。读取失败或开关关闭时返回原文档，行为与「只还原命中章节」
   * 一致，不报错也不丢文档。
   */
  private async expandSelectedDocuments(
    query: string,
    documents: RetrievedChunk[],
    queryVariants?: string[],
    embedQuery?: QueryEmbedder,
  ): Promise<{ results: RetrievedChunk[]; debug: SectionExpansionDebug[] }> {
    if (!this.sectionExpansionEnabled()) {
      return { results: documents, debug: [] };
    }

    const targets = documents.filter(
      (doc) => doc.resultKind !== 'document' && !!doc.documentId,
    );
    if (targets.length === 0) return { results: documents, debug: [] };

    const sectionDelegate = (this.prisma as any).documentSection;
    const documentDelegate = (this.prisma as any).knowledgeDocument;
    if (
      !sectionDelegate ||
      typeof sectionDelegate.findMany !== 'function' ||
      !documentDelegate ||
      typeof documentDelegate.findMany !== 'function'
    ) {
      return { results: documents, debug: [] };
    }

    const documentIds = [...new Set(targets.map((doc) => doc.documentId))];
    // 原问句与改写变体都参与词面兜底匹配：中文问句本身往往匹配不上英文
    // summary/正文，改写后的英文问法才能把 Shipping Timeline 等章节找回。
    const tokens = Array.from(
      new Set(
        buildQueryList(query, queryVariants)
          .flatMap((candidate) => this.tokenize(candidate))
          .map((token) => this.normalizeMatchToken(token)),
      ),
    );
    const budgetTokens = this.sectionExpansionMaxTokens();

    try {
      // 章节必须取「正在对外」的版本：保留的旧版本章节不能混进来。
      const versions: Array<{ id: string; activeVersion: number }> =
        await documentDelegate.findMany({
          where: { id: { in: documentIds } },
          select: { id: true, activeVersion: true },
        });
      const versionById = new Map(
        versions.map((row) => [row.id, row.activeVersion]),
      );

      const rows: Array<{
        id: string;
        documentId: string;
        documentVersion: number;
        sectionIndex: number;
        headingPath: string;
        title: string;
        summary: string | null;
        content: string;
      }> = await sectionDelegate.findMany({
        where: { documentId: { in: documentIds } },
        select: {
          id: true,
          documentId: true,
          documentVersion: true,
          sectionIndex: true,
          headingPath: true,
          title: true,
          summary: true,
          content: true,
        },
        orderBy: { sectionIndex: 'asc' },
      });

      const sectionsByDocument = new Map<string, typeof rows>();
      for (const row of rows) {
        if (row.documentVersion !== versionById.get(row.documentId)) continue;
        const list = sectionsByDocument.get(row.documentId) ?? [];
        list.push(row);
        sectionsByDocument.set(row.documentId, list);
      }

      const patched = new Map<
        string,
        {
          content: string;
          preassembled?: boolean;
          includedSections?: string[];
          contentSections?: RetrievedContentSection[];
        }
      >();
      const debugEntries = new Map<string, SectionExpansionDebug>();

      const semanticByDoc = this.sectionExpansionSemanticEnabled()
        ? await this.fetchSemanticSectionsByDocument(
            query,
            documentIds,
            embedQuery,
          )
        : null;

      if (semanticByDoc) {
        const threshold = this.sectionExpansionSemanticThreshold();
        const sectionCap = this.sectionExpansionSemanticSectionMaxTokens();
        const docCap = this.sectionExpansionSemanticDocMaxTokens();
        const totalBudget = this.sectionExpansionSemanticTotalMaxTokens();
        const contents = new Map(
          targets.map((doc) => [doc.documentId, doc.content ?? '']),
        );
        const docHeader = (doc: RetrievedChunk) =>
          `## ${doc.title} (domain: ${doc.domain}, priority: ${doc.priority})\n`;
        const baseSections = (doc: RetrievedChunk): RetrievedContentSection[] =>
          doc.contentSections && doc.contentSections.length > 0
            ? doc.contentSections
            : [
                {
                  content: doc.content ?? '',
                  complete: false,
                  ...(doc.matchedChunkIds
                    ? { chunkIds: doc.matchedChunkIds }
                    : {}),
                },
              ];
        let usedExpansionTokens = 0;

        for (const doc of targets) {
          const semanticRows = semanticByDoc.get(doc.documentId);
          if (!semanticRows) {
            // 个别文档没有摘要向量时，仍保留旧的词面兜底，不整体丢失扩展能力。
            if (budgetTokens <= 0) continue;
            const lexical = this.selectLexicalExpansion({
              doc,
              sections: sectionsByDocument.get(doc.documentId) ?? [],
              tokens,
              budgetTokens,
            });
            if (!lexical) continue;
            contents.set(doc.documentId, lexical.content);
            patched.set(doc.documentId, {
              content: lexical.content,
              contentSections: [
                ...baseSections(doc),
                ...lexical.appended.map((item) => ({
                  headingPath: item.headingPath,
                  content: item.block,
                  complete: true,
                })),
              ],
              includedSections: [
                ...new Set([
                  ...(doc.includedSections ?? []),
                  ...lexical.included,
                ]),
              ],
            });
            debugEntries.set(doc.documentId, {
              docId: doc.documentId,
              included: lexical.included,
              omitted: lexical.omitted,
            });
            continue;
          }

          const originalContent = doc.content ?? '';
          const matched = new Set(doc.matchedSectionIds ?? []);
          const aboveThreshold = semanticRows
            .filter(
              (row) => !matched.has(row.id) && row.similarity >= threshold,
            )
            .sort(
              (a, b) =>
                b.similarity - a.similarity || a.sectionIndex - b.sectionIndex,
            );
          const omitted: string[] = [];
          const accepted: Array<{
            sectionIndex: number;
            headingPath: string;
            block: string;
          }> = [];

          for (const row of aboveThreshold) {
            const heading = row.headingPath || row.title;
            const sectionTokens = safeEstimateText(
              `## ${row.title}\n${row.content}`,
            ).tokens;
            if (sectionTokens > sectionCap) {
              omitted.push(heading);
              continue;
            }
            const headingTail = heading.replace(/^(.+?)\s*>\s*/, '');
            const block = `### ${headingTail}\n${row.content}`;
            const previous = contents.get(doc.documentId) ?? originalContent;
            const prospective = previous ? `${previous}\n\n${block}` : block;
            if (
              safeEstimateText(`${docHeader(doc)}${prospective}`).tokens >
              docCap
            ) {
              omitted.push(heading);
              continue;
            }
            const addedTokens = safeEstimateText(`\n\n${block}`).tokens;
            if (usedExpansionTokens + addedTokens > totalBudget) {
              omitted.push(heading);
              continue;
            }
            usedExpansionTokens += addedTokens;
            contents.set(doc.documentId, prospective);
            accepted.push({
              sectionIndex: row.sectionIndex,
              headingPath: heading,
              block,
            });
          }

          if (accepted.length === 0) {
            if (omitted.length > 0) {
              debugEntries.set(doc.documentId, {
                docId: doc.documentId,
                included: [],
                omitted,
                strategy: 'semantic',
              });
            }
            continue;
          }
          const sorted = [...accepted].sort(
            (a, b) => a.sectionIndex - b.sectionIndex,
          );
          const finalContent = [
            originalContent,
            ...sorted.map((item) => item.block),
          ]
            .filter(Boolean)
            .join('\n\n');
          contents.set(doc.documentId, finalContent);
          patched.set(doc.documentId, {
            content: finalContent,
            preassembled: true,
            contentSections: [
              ...baseSections(doc),
              ...sorted.map((item) => ({
                headingPath: item.headingPath,
                content: item.block,
                complete: true,
              })),
            ],
            includedSections: [
              ...new Set([
                ...(doc.includedSections ?? []),
                ...sorted.map((item) => item.headingPath),
              ]),
            ],
          });
          debugEntries.set(doc.documentId, {
            docId: doc.documentId,
            included: sorted.map((item) => item.headingPath),
            omitted,
            strategy: 'semantic',
          });
        }
      } else {
        for (const doc of targets) {
          if (budgetTokens <= 0) break;
          const lexical = this.selectLexicalExpansion({
            doc,
            sections: sectionsByDocument.get(doc.documentId) ?? [],
            tokens,
            budgetTokens,
          });
          if (!lexical) continue;
          const base = doc.contentSections?.length
            ? doc.contentSections
            : [{ content: doc.content ?? '', complete: false }];
          patched.set(doc.documentId, {
            content: lexical.content,
            contentSections: [
              ...base,
              ...lexical.appended.map((item) => ({
                headingPath: item.headingPath,
                content: item.block,
                complete: true,
              })),
            ],
            includedSections: [
              ...new Set([
                ...(doc.includedSections ?? []),
                ...lexical.included,
              ]),
            ],
          });
          debugEntries.set(doc.documentId, {
            docId: doc.documentId,
            included: lexical.included,
            omitted: lexical.omitted,
          });
        }
      }

      const debug = targets
        .map((doc) => debugEntries.get(doc.documentId))
        .filter((entry): entry is SectionExpansionDebug => !!entry);
      if (debug.length === 0) return { results: documents, debug: [] };

      this.logger.log(
        `[section-expansion] processed ${debug.length} document(s): ` +
          debug
            .map(
              (d) => `${d.docId}(+${d.included.length},-${d.omitted.length})`,
            )
            .join(', '),
      );
      if (patched.size === 0) return { results: documents, debug };
      return {
        results: documents.map((doc) => {
          const hit = patched.get(doc.documentId);
          return hit
            ? {
                ...doc,
                content: hit.content,
                ...(hit.preassembled ? { preassembled: true } : {}),
                ...(hit.includedSections && hit.includedSections.length > 0
                  ? { includedSections: hit.includedSections }
                  : {}),
                ...(hit.contentSections
                  ? { contentSections: hit.contentSections }
                  : {}),
              }
            : doc;
        }),
        debug,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `[section-expansion] skipped, falling back to matched sections only: ${message}`,
      );
      return { results: documents, debug: [] };
    }
  }

  /**
   * 语义章节候选：用查询向量对比当前对外版本章节的 summary_embedding。
   * 任何失败（embedding 不可用/SQL 异常/没有向量化章节）返回 null，
   * 调用方回退到原词面章节扩展，不报错也不丢已入选文档。
   */
  private async fetchSemanticSectionsByDocument(
    query: string,
    documentIds: string[],
    embedQuery?: QueryEmbedder,
  ): Promise<Map<string, SemanticSectionRow[]> | null> {
    try {
      const vec = await (embedQuery
        ? embedQuery(query)
        : this.aiService.generateEmbedding(query, {
            task: 'retrieval.query',
          }));
      if (!vec || vec.length === 0) {
        this.logger.warn(
          '[section-expansion] semantic embedding unavailable, falling back to lexical',
        );
        return null;
      }

      const vectorStr = `[${vec.join(',')}]`;
      const rows = await this.prisma.$queryRawUnsafe<
        Array<Record<string, any>>
      >(
        `
        SELECT
          ds.id               AS id,
          ds.document_id      AS document_id,
          ds.section_index    AS section_index,
          ds.heading_path     AS heading_path,
          ds.title            AS title,
          ds.content          AS content,
          1 - (ds.summary_embedding <=> $1::vector) AS similarity
        FROM document_sections ds
        JOIN knowledge_documents kd ON kd.id = ds.document_id
        WHERE ds.summary_embedding IS NOT NULL
          AND kd.is_active = true
          AND kd.deleted_at IS NULL
          AND ds.document_version = kd.active_version
          AND kd.id = ANY($2::varchar[])
        `,
        vectorStr,
        documentIds,
      );
      if (!Array.isArray(rows) || rows.length === 0) return null;

      const byDoc = new Map<string, SemanticSectionRow[]>();
      for (const row of rows) {
        const similarity = Number(row.similarity);
        const documentId = String(row.document_id ?? '');
        if (!Number.isFinite(similarity) || !documentId) continue;
        const list = byDoc.get(documentId) ?? [];
        list.push({
          id: String(row.id),
          documentId,
          sectionIndex: Number(row.section_index ?? 0),
          headingPath: row.heading_path ?? '',
          title: row.title ?? '',
          content: row.content ?? '',
          similarity,
        });
        byDoc.set(documentId, list);
      }
      return byDoc.size > 0 ? byDoc : null;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `[section-expansion] semantic selection unavailable, falling back to lexical: ${message}`,
      );
      return null;
    }
  }

  /** 旧的词面章节扩展：单文档按词面相关度整节追加，受单文档预算约束。 */
  private selectLexicalExpansion(input: {
    doc: RetrievedChunk;
    sections: Array<{
      id: string;
      sectionIndex: number;
      headingPath: string;
      title: string;
      summary: string | null;
      content: string;
    }>;
    tokens: string[];
    budgetTokens: number;
  }): {
    content: string;
    included: string[];
    omitted: string[];
    appended: Array<{ headingPath: string; block: string }>;
  } | null {
    const { doc, sections, tokens, budgetTokens } = input;
    if (sections.length === 0) return null;
    const matched = new Set(doc.matchedSectionIds ?? []);
    if (sections.every((section) => matched.has(section.id))) return null;

    const docTitleText = `${doc.title ?? ''} ${
      (sections[0]?.headingPath ?? '').split(/\s*>\s*/)[0] ?? ''
    }`;
    const ranked = sections
      .filter((section) => !matched.has(section.id))
      .map((section) => ({
        section,
        score: this.sectionRelevance(tokens, section, docTitleText),
      }))
      .filter((item) => item.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score || a.section.sectionIndex - b.section.sectionIndex,
      );
    if (ranked.length === 0) return null;

    // 单文档补充预算：按相关度降序整节追加，放不下整节省略。
    let remaining = budgetTokens;
    const included: string[] = [];
    const omitted: string[] = [];
    const parts: string[] = [];
    const appended: Array<{ headingPath: string; block: string }> = [];
    for (const { section } of ranked) {
      const heading = section.headingPath || section.title;
      const sectionTokens =
        safeEstimateText(section.content || heading).tokens + 4;
      if (sectionTokens > remaining) {
        omitted.push(heading);
        continue;
      }
      remaining -= sectionTokens;
      included.push(heading);
      const block = `### ${heading.replace(/^(.+?)\s*>\s*/, '')}\n${section.content}`;
      parts.push(block);
      appended.push({ headingPath: heading, block });
    }
    if (included.length === 0) return null;

    return {
      content: [doc.content, parts.join(GROUP_SECTION_SEPARATOR)].join(
        GROUP_SECTION_SEPARATOR,
      ),
      included,
      omitted,
      appended,
    };
  }

  /**
   * 章节相关度：查询词项在章节标题 / 子标题路径 / 摘要中的命中权重高于正文。
   * 只做词面匹配，不调用 embedding；摘要缺失时只看标题与正文。
   *
   * 过滤噪声（只靠文档级主题词或单个泛化摘要词命中）：
   * - headingPath 首段是文档标题，几乎每个章节都重复，不能单独作为命中依据；
   * - 只命中 1 个词项且该词项出现在文档标题中（或只命中摘要里的单个词）时，
   *   容易把无关章节整节追加进上下文、挤占 turn token 预算。
   * 允许的例外：正文命中 1 个不在文档标题中的实义词项（例如问配送天数的
   * 「几天」只对应 Shipping Timeline 正文里的 business days），此时该章节
   * 往往就是唯一能回答问题的内容，不能因缺少第二个词面信号而丢弃。
   * 因此要求：命中非文档标题词项的章节标题/子路径、正文命中非标题词项，
   * 或至少命中 2 个不同词项。
   */
  private sectionRelevance(
    tokens: string[],
    section: {
      title: string;
      headingPath: string;
      summary: string | null;
      content?: string | null;
    },
    docTitleText = '',
  ): number {
    if (tokens.length === 0) return 0;
    const pathSegments = (section.headingPath ?? '')
      .split(/\s*>\s*/)
      .filter(Boolean);
    const headingTail =
      pathSegments.length > 1 ? pathSegments.slice(1).join(' ') : '';
    const header = `${section.title ?? ''} ${headingTail}`.trim();
    const summary = section.summary ?? '';
    const content = section.content ?? '';
    const matchedTokens = new Set<string>();
    let nonTopicHeaderHit = false;
    let nonTopicContentHit = false;
    let score = 0;
    const isInDocTitle = (token: string) =>
      !!docTitleText.trim() && this.textContainsMatchToken(docTitleText, token);
    for (const token of tokens) {
      if (this.textContainsMatchToken(header, token)) {
        score += 2;
        matchedTokens.add(token);
        if (!isInDocTitle(token)) {
          nonTopicHeaderHit = true;
        }
      } else if (this.textContainsMatchToken(summary, token)) {
        score += 2;
        matchedTokens.add(token);
      } else if (this.textContainsMatchToken(content, token)) {
        score += 1;
        matchedTokens.add(token);
        if (!isInDocTitle(token)) {
          nonTopicContentHit = true;
        }
      }
    }
    if (matchedTokens.size === 0) return 0;
    if (!nonTopicHeaderHit && !nonTopicContentHit && matchedTokens.size < 2) {
      return 0;
    }
    return score;
  }

  /**
   * 轻量词形归一：仅用于词面匹配（章节扩展 / 关键词保底），
   * 不改动全局 tokenize 输出，避免影响召回层 SQL 与 Meilisearch 查询。
   */
  private normalizeMatchToken(token: string): string {
    const aliases: Record<string, string> = {
      shipped: 'ship',
      shipping: 'ship',
      shipment: 'ship',
      shipments: 'ship',
      ships: 'ship',
      delivered: 'deliver',
      delivery: 'deliver',
      deliveries: 'deliver',
      delivering: 'deliver',
      days: 'day',
      tracking: 'track',
      tracked: 'track',
      packages: 'package',
      orders: 'order',
      cancelled: 'cancel',
      canceled: 'cancel',
      cancelling: 'cancel',
      canceling: 'cancel',
      refunded: 'refund',
      refunds: 'refund',
      payments: 'payment',
      returns: 'return',
      returned: 'return',
      arrived: 'arrive',
      arrives: 'arrive',
      received: 'receive',
      receives: 'receive',
    };
    const alias = aliases[token];
    if (alias) return alias;
    if (token.length > 4 && token.endsWith('ies')) {
      return `${token.slice(0, -3)}y`;
    }
    if (
      token.length > 4 &&
      token.endsWith('s') &&
      !token.endsWith('ss') &&
      !token.endsWith('us') &&
      !token.endsWith('is')
    ) {
      return token.slice(0, -1);
    }
    return token;
  }

  /** 单个词项是否出现在文本中：CJK 用包含，拉丁词按词边界并做词形归一。 */
  private textContainsMatchToken(text: string, token: string): boolean {
    const lower = (text ?? '').toLowerCase();
    if (!/^[a-z0-9]+$/.test(token)) {
      return lower.includes(token);
    }
    const words = lower.match(/[a-z0-9]+/g) ?? [];
    return words.some((word) => this.normalizeMatchToken(word) === token);
  }

  /**
   * 最终入选：topK 保底 + 关键词/标题命中的词面保底 + 近似同分保底。
   *
   * 仅在门卫接受且 rerank 成功时启用保底：门卫整体拒绝时仍返回空结果，
   * 不绕过拒答语义；关闭开关时完全回到旧的 slice(0, topK) 行为。
   */
  private selectFinalDocuments(input: {
    query: string;
    queryVariants?: string[];
    gate: { applied: boolean; results: RetrievedChunk[] };
    rerankUsed: boolean;
    topK: number;
  }): { results: RetrievedChunk[]; debug: RetrievalSelectionDebug } {
    const { query, queryVariants, gate, rerankUsed, topK } = input;
    const postGate = gate.results;
    const selected = postGate.slice(0, topK);
    const selectedIds = new Set(selected.map((doc) => doc.documentId));
    const guaranteed: SelectionGuaranteedDebug[] = [];
    const nearTie: SelectionNearTieDebug[] = [];
    const extraDocs: RetrievedChunk[] = [];

    const enabled =
      this.lexicalGuaranteeEnabled() &&
      rerankUsed &&
      gate.applied &&
      postGate.length > 0;
    const maxExtra = enabled ? this.lexicalGuaranteeMaxExtra() : 0;

    if (maxExtra > 0) {
      const tokens = Array.from(
        new Set(
          buildQueryList(query, queryVariants)
            .flatMap((candidate) => this.tokenize(candidate))
            .map((token) => this.normalizeMatchToken(token)),
        ),
      );
      const metadataText = (doc: RetrievedChunk) =>
        `${doc.title ?? ''} ${(doc.keywords ?? []).join(' ')}`;
      // 只有 topK 完全没有词面锚点时才有必要保底：topK 已经有一篇文档
      // 在标题/关键词上命中问句（哪怕只是泛词），再补第 k+1 篇往往只是
      // 相关但次要的文档，会挤占 buildRagDocuments 的共享 turn 预算，
      // 把主文档后段章节截掉，反而丢答案。候选命中必须补上 topK 缺失的
      // 词面信号，而不是重复已有信号。
      const selectedHasLexicalAnchor = selected.some((doc) =>
        tokens.some((token) =>
          this.textContainsMatchToken(metadataText(doc), token),
        ),
      );
      if (tokens.length > 0 && !selectedHasLexicalAnchor) {
        // 词项越罕见，命中的区分度越高：order / 订单 这类泛词在多个
        // 候选文档的关键词里都出现，不能和 shipping / 发货 同权。
        const tokenWeights = new Map<string, number>();
        for (const token of tokens) {
          const df = postGate.reduce(
            (count, doc) =>
              count +
              (this.textContainsMatchToken(metadataText(doc), token) ? 1 : 0),
            0,
          );
          tokenWeights.set(token, 1 / Math.max(1, df));
        }
        const weightOf = (hits: string[]) =>
          hits.reduce((sum, token) => sum + (tokenWeights.get(token) ?? 1), 0);
        const candidates = postGate
          .slice(topK)
          .filter((doc) => !selectedIds.has(doc.documentId))
          .map((doc, index) => {
            const keywordHits = tokens.filter((token) =>
              this.textContainsMatchToken(
                (doc.keywords ?? []).join(' '),
                token,
              ),
            );
            const titleHits = tokens.filter(
              (token) =>
                !keywordHits.includes(token) &&
                this.textContainsMatchToken(doc.title ?? '', token),
            );
            const keywordWeight = weightOf(keywordHits);
            const titleWeight = weightOf(titleHits);
            return {
              doc,
              index,
              keywordHits,
              titleHits,
              // 关键词命中优先于纯标题命中（权重 2:1）。
              strength: keywordWeight * 2 + titleWeight,
              keywordWeight,
            };
          })
          .filter((item) => item.strength > 0)
          .sort(
            (a, b) =>
              b.strength - a.strength ||
              b.keywordWeight - a.keywordWeight ||
              a.index - b.index,
          );

        for (const item of candidates.slice(0, maxExtra)) {
          extraDocs.push(item.doc);
          guaranteed.push({
            docId: item.doc.docId,
            matchedTokens: [...item.keywordHits, ...item.titleHits],
            source: item.keywordHits.length > 0 ? 'keyword' : 'title',
          });
        }
      }

      // 重排分数是相对序而非校准概率：第 k 名与紧随其后的候补分差很小时，
      // 硬切 topK 会因单次 listwise 排序抖动丢掉正确文档。词面保底已占满
      // 名额时不重复补；两者共享开关与 maxExtra 上限。
      if (extraDocs.length < maxExtra && postGate.length > topK) {
        const boundaryScore = postGate[topK - 1]?.score;
        if (typeof boundaryScore === 'number' && boundaryScore > 0) {
          const minNearTieScore = boundaryScore * SELECTION_NEAR_TIE_RATIO;
          for (const doc of postGate.slice(topK)) {
            if (extraDocs.length >= maxExtra) break;
            if (
              typeof doc.score !== 'number' ||
              doc.score <= 0 ||
              doc.score < minNearTieScore
            ) {
              continue;
            }
            if (
              selectedIds.has(doc.documentId) ||
              extraDocs.some((extra) => extra.documentId === doc.documentId)
            ) {
              continue;
            }
            extraDocs.push(doc);
            nearTie.push({
              docId: doc.docId,
              score: doc.score,
              boundaryScore,
            });
          }
        }
      }
    }

    const results = [...selected, ...extraDocs];
    return {
      results,
      debug: {
        topK,
        candidates: postGate.length,
        guaranteed,
        nearTie,
        dropped: Math.max(0, postGate.length - results.length),
      },
    };
  }

  /** 组内按**命中分数**降序拼装，命中节永远排在最前。
   *
   * 下游 `buildRagDocuments` 按每文档预算从头部截断：如果这里按文档顺序拼，
   * 低分的前文先把预算吃掉，真正命中的后段小节会被切掉（退货损坏、退券、
   * COD 拒收都因此丢过答案）。组内排序仍用 `compareRetrievalOrder` 保证
   * 同分时稳定，章节内的分块顺序不受影响。
   */
  private assembleGroupContent(
    ordered: RetrievedChunk[],
    sections: Map<string, { content: string; headingPath?: string }>,
  ): {
    content: string;
    includedSections: string[];
    sections: RetrievedContentSection[];
  } {
    const parts: string[] = [];
    const contentSections: RetrievedContentSection[] = [];
    const emittedSections = new Set<string>();
    const includedSections: string[] = [];
    const byRelevance = [...ordered].sort(
      (a, b) => b.score - a.score || compareRetrievalOrder(a, b),
    );

    for (const chunk of byRelevance) {
      const section = chunk.sectionId
        ? sections.get(chunk.sectionId)
        : undefined;
      if (chunk.sectionId && section) {
        if (emittedSections.has(chunk.sectionId)) continue;
        emittedSections.add(chunk.sectionId);
        // 章节内仍按文档顺序还原，避免同一节里的分块乱序。
        const sectionChunks = ordered.filter(
          (c) => c.sectionId === chunk.sectionId,
        );
        const restored = this.restoreSection(section.content, sectionChunks);
        parts.push(restored.content);
        const headingPath = section.headingPath ?? chunk.headingPath;
        if (
          restored.full &&
          headingPath &&
          !includedSections.includes(headingPath)
        ) {
          includedSections.push(headingPath);
        }
        contentSections.push({
          ...(headingPath ? { headingPath } : {}),
          content: restored.content,
          complete: restored.full,
          chunkIds: sectionChunks
            .map((c) => c.chunkId)
            .filter((id): id is string => typeof id === 'string' && id.length > 0),
        });
        continue;
      }
      parts.push(chunk.content);
      contentSections.push({
        ...(chunk.headingPath ? { headingPath: chunk.headingPath } : {}),
        content: chunk.content,
        complete: false,
        ...(chunk.chunkId ? { chunkIds: [chunk.chunkId] } : {}),
      });
    }

    return {
      content: parts.join(GROUP_SECTION_SEPARATOR),
      includedSections,
      sections: contentSections,
    };
  }

  /**
   * 选中分块覆盖章节 ≥60% 时取章节全文（字符数作为 token 代理）；
   * 否则按 charStart/charEnd 拼接，缺口显式标 `…`。
   */
  private restoreSection(
    sectionContent: string,
    chunks: RetrievedChunk[],
  ): { content: string; full: boolean } {
    if (!sectionContent) {
      return {
        content: chunks.map((c) => c.content).join('\n…\n'),
        full: false,
      };
    }

    const coveredChars = chunks.reduce(
      (sum, chunk) => sum + chunk.content.length,
      0,
    );
    if (coveredChars / sectionContent.length >= 0.6) {
      return { content: sectionContent, full: true };
    }

    const ranges = chunks
      .filter(
        (chunk) =>
          typeof chunk.charStart === 'number' &&
          typeof chunk.charEnd === 'number',
      )
      .map((chunk) => ({
        start: Math.max(0, chunk.charStart as number),
        end: Math.min(sectionContent.length, chunk.charEnd as number),
      }))
      .filter((range) => range.end > range.start)
      .sort((a, b) => a.start - b.start);

    if (ranges.length === 0) {
      return {
        content: chunks.map((chunk) => chunk.content).join('\n…\n'),
        full: false,
      };
    }

    const merged: Array<{ start: number; end: number }> = [];
    for (const range of ranges) {
      const last = merged[merged.length - 1];
      if (last && range.start <= last.end) {
        last.end = Math.max(last.end, range.end);
      } else {
        merged.push({ ...range });
      }
    }

    return {
      content: merged
        .map((range) => sectionContent.slice(range.start, range.end))
        .join('\n…\n'),
      full: false,
    };
  }

  // ===========================================================================
  // Layer 1: pgvector 语义检索
  // ===========================================================================
  //
  // 查询 document_chunks 表，用 pgvector 的 <=> 算子做余弦距离排序。
  // 参考 intent-classifier.ts:209-218 的 pattern。
  //
  // 为什么用 raw SQL 而不是 Prisma？
  //   DocumentChunk.embedding 是 Unsupported("vector(1024)") 类型，
  //   Prisma 不支持在 where / orderBy 中使用 Unsupported 列。
  //   参考 rag-embedding.service.ts:112-118 的说明。
  // ===========================================================================

  private async vectorSearch(
    query: string,
    domain?: string,
    topK: number = 5,
    embedQuery?: QueryEmbedder,
  ): Promise<RetrievedChunk[]> {
    try {
      // 调用 embedding 模型生成查询文本的向量；同轮检索已算过时直接复用
      const vec = await (embedQuery
        ? embedQuery(query)
        : this.aiService.generateEmbedding(query, {
            task: 'retrieval.query',
          }));
      if (!vec || vec.length === 0) {
        this.logger.warn(
          '[vectorSearch] generateEmbedding returned null (Infinity bge-m3 unavailable; set INFINITY_EMBEDDING_BASE_URL)',
        );
        return [];
      }

      // pgvector 格式：方括号包起来的逗号分隔数字
      const vectorStr = `[${vec.join(',')}]`;

      // 构建 SQL 查询
      // 使用 1 - (embedding <=> $1::vector) 计算余弦相似度
      // （<=> 是余弦距离，1 - 距离 = 相似度）
      let sql = `
        SELECT
          dc.id               AS chunk_id,
          dc.chunk_index      AS chunk_index,
          dc.content          AS content,
          dc.section_id       AS section_id,
          dc.section_index    AS section_index,
          dc.heading_path     AS heading_path,
          dc.char_start       AS char_start,
          dc.char_end         AS char_end,
          kd.id               AS document_id,
          kd.title            AS title,
          kd.domain           AS domain,
          kd.doc_id           AS doc_id,
          (kd.keywords || kd.auto_keywords) AS keywords,
          kd.priority         AS priority,
          kd.content_type     AS content_type,
          1 - (dc.embedding <=> $1::vector) AS similarity
        FROM document_chunks dc
        JOIN knowledge_documents kd ON kd.id = dc.document_id
        WHERE dc.embedding IS NOT NULL
          AND kd.is_active = true
          AND kd.deleted_at IS NULL
          AND dc.document_version = kd.active_version
      `;
      const params: any[] = [vectorStr];

      if (domain) {
        params.push(domain);
        sql += ` AND kd.domain = $${params.length}::varchar`;
      }

      sql += ` ORDER BY similarity DESC LIMIT $${params.length + 1}::smallint`;
      params.push(topK);

      const rows: any[] = await this.prisma.$queryRawUnsafe(sql, ...params);

      if (!rows || rows.length === 0) return [];

      this.logger.log(
        `[vectorSearch] ${rows.length} chunks match (top score: ${Number(rows[0].similarity).toFixed(4)})`,
      );

      return rows.map((r) => ({
        chunkId: r.chunk_id,
        chunkIndex: r.chunk_index,
        content: r.content,
        sectionId: r.section_id ?? undefined,
        sectionIndex: r.section_index ?? undefined,
        headingPath: r.heading_path ?? undefined,
        charStart: r.char_start ?? undefined,
        charEnd: r.char_end ?? undefined,
        documentId: r.document_id,
        title: r.title,
        domain: r.domain,
        docId: r.doc_id,
        keywords: this.parsePgArray(r.keywords),
        priority: r.priority,
        contentType: r.content_type,
        score: Number(r.similarity),
      }));
    } catch (error) {
      // 所有异常都被捕获并记录，不会向上传播
      // 这是设计决定：Ollama 宕机时检索应降级，而不是让用户看到 500
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[vectorSearch] pgvector query failed: ${message}`);
      return [];
    }
  }

  /**
   * 全文检索：先搜归一化问句（非英文去 Tagalog 助词、英文去疑问/虚词），
   * 归一化 0 命中才回退原串；无停用词的查询（如带编号）直接搜原串。
   */
  private async searchFulltext(
    query: string,
    domain: string | undefined,
    collectK: number,
  ): Promise<RetrievedChunk[]> {
    const normalized =
      normalizeNonEnglishQuery(query) ?? normalizeEnglishQuery(query);
    if (normalized) {
      const hits = await this.meilisearchService.searchChunks(
        normalized,
        domain,
        collectK,
      );
      if (hits.length > 0) return hits;
      this.logger.debug(
        `[searchFulltext] normalized query "${normalized}" returned 0 hits, retrying original`,
      );
    }
    return this.meilisearchService.searchChunks(query, domain, collectK);
  }

  // ===========================================================================
  // Layer 2: Chunk 关键字检索
  // ===========================================================================
  //
  // 在 document_chunks.content 上用 ILIKE 做模糊匹配。
  // 为什么用 ILIKE 而不是全文索引（tsvector）？
  //   - ILIKE 足够快（知识库 < 1000 篇文档）
  //   - 不需要维护全文索引
  //   - 支持任意语言的子串匹配（中文无需分词）
  // 如果未来知识库增长到 > 10000 条，应该换成 tsvector 或 pg_bigm。
  // ===========================================================================

  private async keywordSearchChunks(
    tokens: string[],
    domain?: string,
    topK: number = 5,
  ): Promise<RetrievedChunk[]> {
    try {
      // 没有词项就不要生成 `WHERE ()`：那会变成 SQL 语法错误，
      // 只能靠 catch 吞掉，看起来像"没命中"，实际是查询根本没执行。
      if (tokens.length === 0) return [];

      // 每个 token 同时匹配分块正文与文档关键词。
      // 现成知识文档正文是英文、keywords 是双语，只查 content 的话
      // 中文 query 永远命不中。
      const conditions = tokens.map(
        (_, i) =>
          `(dc.content ILIKE $${i + 1}::varchar OR array_to_string(kd.keywords || kd.auto_keywords, ' ') ILIKE $${i + 1}::varchar)`,
      );

      // 命中词项越多越靠前；只按 chunk_index 排会让 OR + LIMIT
      // 先返回"任意文档的前几个 chunk"，相关 chunk 反而进不了候选集。
      const hitScore = tokens
        .map(
          (_, i) =>
            `(CASE WHEN dc.content ILIKE $${i + 1}::varchar THEN 1 ELSE 0 END` +
            ` + CASE WHEN array_to_string(kd.keywords || kd.auto_keywords, ' ') ILIKE $${i + 1}::varchar THEN 1 ELSE 0 END)`,
        )
        .join(' + ');

      let sql = `
        SELECT
          dc.id               AS chunk_id,
          dc.chunk_index      AS chunk_index,
          dc.content          AS content,
          dc.section_id       AS section_id,
          dc.section_index    AS section_index,
          dc.heading_path     AS heading_path,
          dc.char_start       AS char_start,
          dc.char_end         AS char_end,
          kd.id               AS document_id,
          kd.title            AS title,
          kd.domain           AS domain,
          kd.doc_id           AS doc_id,
          (kd.keywords || kd.auto_keywords) AS keywords,
          kd.priority         AS priority,
          kd.content_type     AS content_type,
          0.5::float8         AS similarity
        FROM document_chunks dc
        JOIN knowledge_documents kd ON kd.id = dc.document_id
        WHERE (${conditions.join(' OR ')})
          AND kd.is_active = true
          AND kd.deleted_at IS NULL
          AND dc.document_version = kd.active_version
      `;
      // 参数顺序必须与 SQL 占位符严格一致：
      //   $1..$N   → 各 token 的 ILIKE 模式
      //   $N+1     → domain（可选）
      //   最后一位 → LIMIT topK
      const params: any[] = [];

      const likeParams = tokens.map((t) => `%${t}%`);
      params.push(...likeParams);

      if (domain) {
        params.push(domain);
        sql += ` AND kd.domain = $${params.length}::varchar`;
      }

      sql += ` ORDER BY (${hitScore}) DESC, dc.chunk_index ASC LIMIT $${params.length + 1}::smallint`;
      params.push(topK);

      const rows: any[] = await this.prisma.$queryRawUnsafe(sql, ...params);

      if (!rows || rows.length === 0) return [];

      this.logger.log(
        `[keywordSearchChunks] ${rows.length} chunks match keyword (tokens: ${tokens.join(', ')})`,
      );

      return rows.map((r) => ({
        chunkId: r.chunk_id,
        chunkIndex: r.chunk_index,
        content: r.content,
        sectionId: r.section_id ?? undefined,
        sectionIndex: r.section_index ?? undefined,
        headingPath: r.heading_path ?? undefined,
        charStart: r.char_start ?? undefined,
        charEnd: r.char_end ?? undefined,
        documentId: r.document_id,
        title: r.title,
        domain: r.domain,
        docId: r.doc_id,
        keywords: this.parsePgArray(r.keywords),
        priority: r.priority,
        contentType: r.content_type,
        score: 0.5,
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[keywordSearchChunks] failed: ${message}`);
      return [];
    }
  }

  // ===========================================================================
  // Layer 3: 完整文档关键字检索
  // ===========================================================================
  //
  // 原始 Phase 1 retrieve() 逻辑的保留版。
  // 在 KnowledgeDocument 上做全表扫描 + JS 评分。
  // 性能最差但覆盖最全：即使 chunk 完全不存在也能查到。
  //
  // 只兜底「当前版本还没有 chunk」的文档：有 chunk 的文档一律走前三层的
  // 切片检索。整篇正文当一条结果会同时踩两个坑——
  //   1. 和切片抢 topK 名额，长文档后半篇的切片反而进不来；
  //   2. 装配阶段按结果条数均分预算，整篇会被截断（约 1955 字符），
  //      长文档后半篇到不了模型（2026-12-10「平台规则」只答到第 3 步）。
  // ===========================================================================

  private async keywordSearchDocs(
    query: string,
    tokens: string[],
    domain?: string,
    topK: number = 3,
    minScore: number = 0.1,
  ): Promise<RetrievedChunk[]> {
    try {
      // 回收站里的文档不参与检索：deletedAt 非空的整篇正文不得被当作证据返回。
      const where: any = { isActive: true, deletedAt: null };
      if (domain) where.domain = domain;

      const allDocs = await this.prisma.knowledgeDocument.findMany({ where });

      // 版本过滤：这一层读的是 Document.content（最新写入的正文），不是某一版的 chunk。
      // 正在暂存新版本的文档（version > activeVersion）如果参与，就会把还没上线的
      // 正文提前返回给用户——那正是"规则改了但用户看到的是新版/旧版对不上"的另一条路径。
      let docs = allDocs.filter((d) => d.activeVersion === d.version);

      if (docs.length === 0) return [];

      // 有「当前对外版本」chunk 的文档交给切片层，整篇兜底不参与。
      const chunkedDocIds = await this.findDocsWithActiveVersionChunks(docs);
      docs = docs.filter((doc) => !chunkedDocIds.has(doc.id));

      if (docs.length === 0) return [];

      const scored = docs.map((doc) => {
        const keywordsLower = doc.keywords.map((k) => k.toLowerCase());
        const titleLower = doc.title.toLowerCase();
        const contentLower = doc.content.toLowerCase();

        let keywordHits = 0;
        let titleHits = 0;
        let contentHits = 0;

        for (const token of tokens) {
          if (keywordsLower.some((k) => k.includes(token))) keywordHits++;
          if (titleLower.includes(token)) titleHits++;
          if (contentLower.includes(token)) contentHits++;
        }

        const score =
          tokens.length > 0
            ? (keywordHits * 1.0 + titleHits * 0.5 + contentHits * 0.2) /
              tokens.length
            : 0;

        return { doc, score };
      });

      const filtered = scored
        .filter((r) => r.score >= minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);

      if (filtered.length === 0) return [];

      this.logger.log(
        `[keywordSearchDocs] ${filtered.length} docs match (top score: ${filtered[0].score.toFixed(4)})`,
      );

      return filtered.map((r) => ({
        chunkId: '', // 整篇文档不是 chunk
        chunkIndex: -1, // 无 chunk 索引
        content: r.doc.content, // 返回整篇文档内容
        documentId: r.doc.id,
        title: r.doc.title,
        domain: r.doc.domain,
        docId: r.doc.docId,
        keywords: r.doc.keywords,
        priority: r.doc.priority,
        contentType: r.doc.contentType,
        score: r.score,
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[keywordSearchDocs] failed: ${message}`);
      return [];
    }
  }

  /**
   * 找出「当前对外版本已经有 chunk」的文档 id。
   *
   * 判断条件是 chunk.documentVersion === document.activeVersion：
   * 只有这一版 chunk 会被切片层检索到。文档如果只残留旧版本 chunk，
   * 切片层查不到，仍然需要整篇兜底。
   */
  private async findDocsWithActiveVersionChunks(
    docs: Array<{ id: string; activeVersion: number }>,
  ): Promise<Set<string>> {
    const rows = await this.prisma.$queryRawUnsafe<
      Array<{ document_id: string; document_version: number }>
    >(
      `SELECT DISTINCT document_id, document_version
         FROM document_chunks
        WHERE document_id = ANY($1::varchar[])`,
      docs.map((doc) => doc.id),
    );

    const versionsByDoc = new Map<string, Set<number>>();
    for (const row of rows ?? []) {
      const versions = versionsByDoc.get(row.document_id) ?? new Set<number>();
      versions.add(Number(row.document_version));
      versionsByDoc.set(row.document_id, versions);
    }

    return new Set(
      docs
        .filter((doc) => versionsByDoc.get(doc.id)?.has(doc.activeVersion))
        .map((doc) => doc.id),
    );
  }

  // ===========================================================================
  // Reranker: bge-reranker-v2-m3 重排序
  // ===========================================================================
  //
  // 调用 Ollama 的 /api/rerank 端点，用 bge-reranker-v2-m3 模型对候选 chunks
  // 进行交叉编码重排序（cross-encoder），比 embedding 余弦相似度更准确。
  //
  // ── 为什么需要 reranker？ ──
  // 各检索层（pgvector / ES BM25 / ILIKE）各自返回独立排序的结果。
  // 合并后 chunks 的 score 来自不同尺度（余弦相似度 0~1、BM25 0~∞、固定 0.5），
  // 无法直接比较。Reranker 用同一个模型对所有候选重新打分，保证排序一致性。
  //
  // ── 优雅降级 ──
  // 如果 Ollama 不可用或模型未拉取，直接按合并后的原始分数降序返回 topK。
  // 不会让检索失败。
  //
  // ── API 文档 ──
  // POST {baseUrl}/api/rerank
  // {
  //   "model": "bge-reranker-v2-m3",
  //   "query": "user query",
  //   "documents": ["chunk1", "chunk2", ...]
  // }
  // Response: { "results": [{"index": 0, "relevance_score": 0.95}, ...] }
  // ===========================================================================

  /**
   * 相关性门卫：rerank 分数 + 词面锚点双信号。
   *
   * 为什么不能只看分数：
   *   bge reranker 对跨语言/口语问题的绝对分整体偏低（真实问法正样本
   *   top 中位数约 0.18），单一阈值会误杀大量正常问题。
   *
   * 为什么不能只看关键词命中：
   *   英文负样本会被 account / wallet / balance 这类泛词带出命中，
   *   旧规则因此整段绕过门卫（E-20：10/12 负样本返回文档）。
   *
   * 规则（仅 reranker 成功时生效）：
   *   中文：top < floor 且向量低                       → 拒（below_floor；地板下只认向量锚点）
   *   中文：top < cjkFloor 且无关键词命中且向量低       → 拒（below_cjk_floor）
   *   拉丁：top < floor                                → 拒（离题）
   *   拉丁：top < lexicalMin 且无词面锚点              → 拒（没有可解释的匹配依据）
   *   其他                                             → 放行
   *
   * 词面锚点 = query 的任一实词（拉丁词按词边界、CJK 用二元组）
   * 出现在结果标题或正文里。它等价于“至少有一个可解释的命中”，
   * 但按词边界匹配，不会出现 cook → cookies 的子串误命中。
   *
   * 向量锚点 = 纯向量层最高余弦。中文问英文知识库时 rerank 分低是常态，
   * 但语义层若仍把知识库排在第一（余弦 ≥ 0.60），说明问题确实属于知识库，
   * 只是 reranker 不擅长跨语言。校准依据见 `cjkVectorAnchor()`。
   */
  private applyRelevanceGate(
    query: string,
    chunks: RetrievedChunk[],
    rerankUsed: boolean,
    hasKeywordHit: boolean,
    topVectorScore: number,
  ): {
    results: RetrievedChunk[];
    applied: boolean;
    blocked: number;
    floor: number;
    lexicalMinScore: number;
    reason: string;
  } {
    const floor = this.relevanceFloor();
    const lexicalMinScore = this.lexicalAnchorMinScore();
    const cjkFloor = this.cjkRelevanceFloor();
    const tokens = this.tokenize(query);
    const hasLatinToken = tokens.some((t) => /^[a-z0-9]+$/.test(t));
    // 中英文分开校准：中文 query 对英文知识库是跨语言匹配，rerank 分整体
    // 偏低（正常问题 0.13+，离题 0.12-），旧门卫的 0.131 就是这个分界；
    // 拉丁文 query 的分更低，需要靠词面锚点补第二信号。
    const effectiveFloor = hasLatinToken ? floor : cjkFloor;

    if (!rerankUsed || chunks.length === 0) {
      return {
        results: chunks,
        applied: false,
        blocked: 0,
        floor: effectiveFloor,
        lexicalMinScore,
        reason: 'rerank_unavailable',
      };
    }

    const top = chunks.reduce((max, c) => Math.max(max, c.score ?? 0), 0);

    // 中文侧：地板、关键词层命中、向量锚点，满足一个就放行。
    // 中文问英文知识库时 rerank 分整体低，但关键词层（含 keywords 数组）
    // 能提供“这个问题确实属于知识库”的强信号——旧门卫就是靠它保住
    // 「怎么修改登录密码」「商品缺货什么时候补货」这类正常问题。
    // 向量锚点是第三信号：关键词层覆盖不到的近义说法（如「中奖后怎么领奖」
    // 与 keywords 里的「抽奖/领奖」不完全重合）如果向量余弦 ≥ 0.60，
    // 说明语义上确实落在知识库里，不能仅凭 rerank 分低就整批拒掉。
    //
    // 中文分支必须自己兜住通用地板（取 max 防配置漂移）：否则 rerank 分极低的
    // 近义问法会在进入本分支前被通用地板拒掉（r53 实测 Jina 分 0.0010，
    // 而向量余弦 0.6464），向量锚点形同虚设。
    //
    // 反过来，地板以下不能因为关键词命中就放行：n09「1+1 等于几」的 rerank 分
    // 0.0224、向量 0.488，但 token 撞上了文档里的泛词，旧逻辑靠通用地板挡住。
    // 所以地板以下只认向量锚点，地板与 CJK 地板之间才认关键词。
    if (!hasLatinToken) {
      const vectorAnchor = this.cjkVectorAnchor();
      const hasVectorAnchor = topVectorScore >= vectorAnchor;
      const belowFloor = top < floor && !hasVectorAnchor;
      const belowCjkFloor =
        top < cjkFloor && !hasKeywordHit && !hasVectorAnchor;
      if (belowFloor || belowCjkFloor) {
        this.logger.log(
          `[relevanceGate] rejected: CJK top=${top.toFixed(4)} < ` +
            `${belowFloor ? floor : cjkFloor}, keyword=${hasKeywordHit}, ` +
            `vector=${topVectorScore.toFixed(4)} < ${vectorAnchor}`,
        );
        return {
          results: [],
          applied: true,
          blocked: chunks.length,
          floor: belowFloor ? floor : cjkFloor,
          lexicalMinScore,
          reason: belowFloor ? 'below_floor' : 'below_cjk_floor',
        };
      }
      return {
        results: chunks,
        applied: true,
        blocked: 0,
        floor: cjkFloor,
        lexicalMinScore,
        reason: 'accepted',
      };
    }

    // 拉丁文侧：通用地板 + 词面锚点
    if (top < floor) {
      this.logger.log(
        `[relevanceGate] rejected: top=${top.toFixed(4)} < floor=${floor}`,
      );
      return {
        results: [],
        applied: true,
        blocked: chunks.length,
        floor,
        lexicalMinScore,
        reason: 'below_floor',
      };
    }

    // 中文二元组对英文知识库覆盖不足，词面锚点只用于拉丁文查询。
    if (top < lexicalMinScore && !this.hasLexicalAnchor(tokens, chunks)) {
      this.logger.log(
        `[relevanceGate] rejected: top=${top.toFixed(4)} < lexicalMin=${lexicalMinScore} and no lexical anchor`,
      );
      return {
        results: [],
        applied: true,
        blocked: chunks.length,
        floor,
        lexicalMinScore,
        reason: 'no_lexical_anchor',
      };
    }

    return {
      results: chunks,
      applied: true,
      blocked: 0,
      floor,
      lexicalMinScore,
      reason: 'accepted',
    };
  }

  /**
   * 拉丁文查询地板：默认 0.03。
   * 真实问法校准：离题负样本 top ≤0.016，正样本最低 0.036。
   */
  private relevanceFloor(): number {
    const configured = getAiConfig('retrieval.relevanceFloor');
    if (typeof configured === 'number') return configured;
    const raw = Number(
      this.configService.get<string>('RAG_RELEVANCE_FLOOR', '0.03'),
    );
    return Number.isFinite(raw) && raw >= 0 ? raw : 0.03;
  }

  /**
   * 中文查询的向量锚点：默认 0.60。
   *
   * 2026-11-23 用 129 题的分层数据校准（`--debug` 报告
   * `20261123-151722.json`，向量分数不受 reranker 影响）：
   *   - 63 条纯中文正样本：最低 0.560，58 条 ≥ 0.60
   *   - 16 条纯中文负样本：最高 0.598，0 条 ≥ 0.60
   * 0.60 是唯一能把两侧完全分开的整数阈值；再低会放进
   * 「如何减肥 / 讲个故事 / 推荐一部电影」这类话题相近的离题问题。
   *
   * 注意：这不是“语义可信”的通用阈值，只在 rerank 分低于 CJK 地板
   * 且关键词层没命中时作为第三证据使用。
   */
  private cjkVectorAnchor(): number {
    const configured = getAiConfig('retrieval.cjkVectorAnchor');
    if (typeof configured === 'number') return configured;
    const raw = Number(
      this.configService.get<string>('RAG_CJK_VECTOR_ANCHOR', '0.6'),
    );
    return Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : 0.6;
  }

  /**
   * 中文查询地板：默认 0.131（沿用 2026-11-20 的 20 负样本校准）。
   * 中文问英文知识库属于跨语言匹配，分数量纲和拉丁文不同，不能共用 0.03。
   */
  private cjkRelevanceFloor(): number {
    const configured = getAiConfig('retrieval.cjkRelevanceFloor');
    if (typeof configured === 'number') return configured;
    const raw = Number(
      this.configService.get<string>('RAG_CJK_RELEVANCE_FLOOR', '0.131'),
    );
    return Number.isFinite(raw) && raw >= 0 ? raw : 0.131;
  }

  /**
   * 语义可信线：top 低于它时必须能指出词面依据。
   * 默认 0.15：真实问法正样本 p25 约 0.114，且有词面锚点；
   * 负样本在这个区间里的基本都是“有话题词、但不是知识库问题”。
   */
  private lexicalAnchorMinScore(): number {
    const configured = getAiConfig('retrieval.lexicalMinScore');
    if (typeof configured === 'number') return configured;
    const raw = Number(
      this.configService.get<string>('RAG_LEXICAL_MIN_SCORE', '0.15'),
    );
    return Number.isFinite(raw) && raw >= 0 ? raw : 0.15;
  }

  /** query 的任一实词是否出现在结果标题/正文/关键词中（拉丁词按词边界）。 */
  private hasLexicalAnchor(
    tokens: string[],
    chunks: RetrievedChunk[],
  ): boolean {
    if (tokens.length === 0) return true; // 没有可判断的词，不据此拒绝

    const haystacks = chunks.map((c) =>
      `${c.title} ${c.headingPath ?? ''} ${c.content} ${c.keywords.join(' ')}`.toLowerCase(),
    );
    return tokens.some((token) => {
      if (!/^[a-z0-9]+$/.test(token)) {
        return haystacks.some((text) => text.includes(token));
      }
      const pattern = new RegExp(`\\b${token}\\b`);
      return haystacks.some((text) => pattern.test(text));
    });
  }

  /**
   * 用「原问句 + 同义问法（典型：英文改写）」打分。
   *
   * 跨语种问句用原文打分整体偏低（他加禄原文对正确文档只有 0.037，英文改写
   * 是 0.389），而相关性门卫看的正是这个分数——只拿原文打分会让正确文档
   * 在门卫处被整批拒掉（rz06）。
   *
   * 变体只作为原文不可信时的降级：原问句 top 分达到语义可信线
   * （lexicalAnchorMinScore）时完全采用原文分数与排序，不再调用变体——
   * 否则改写句的高分会把无关文档（r21 return-shipping-faq 0.995）抬到
   * 正确文档之前，并打乱同文档章节顺序。只有原文 top 低于可信线（或原文
   * 失败/超时）才用变体，并按 chunk 取最高分。无变体时行为与旧实现一致。
   */
  private async rerank(
    query: string,
    chunks: RetrievedChunk[],
    variants: string[] = [],
  ): Promise<{ results: RetrievedChunk[]; used: boolean; timedOut: boolean }> {
    if (chunks.length === 0) {
      return { results: chunks, used: false, timedOut: false };
    }

    // 标题、章节路径与文档关键词给 reranker 更多上下文：单看 500 字碎片，
    // 同一文档里的相似小节很难区分；文档级 keywords 承载了人工标注的
    // 问法词（如 shipping / delivery / 发货），能补上正文未出现的同义词。
    const documents = chunks.map((c) =>
      [c.title, c.headingPath, (c.keywords ?? []).join(', '), c.content]
        .filter(Boolean)
        .join('\n'),
    );

    const timeoutMs = this.rerankTimeoutMs();
    const queries = buildQueryList(query, variants);

    const rerankOne = async (
      candidate: string,
    ): Promise<{
      status: 'ok' | 'timeout' | 'error';
      results: Awaited<ReturnType<AiService['rerank']>> | null;
      error?: string;
    }> => {
      let timedOut = false;
      let timer: NodeJS.Timeout | undefined;
      try {
        const results = await Promise.race([
          this.aiService.rerank(candidate, documents),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => {
              timedOut = true;
              resolve(null);
            }, timeoutMs);
          }),
        ]);
        if (timedOut) return { status: 'timeout', results: null };
        return { status: 'ok', results };
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unknown error';
        return { status: 'error', results: null, error: message };
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    const originalOutcome = await rerankOne(queries[0]);
    const originalResults = originalOutcome.results ?? [];
    const originalSucceeded =
      originalOutcome.status === 'ok' && originalResults.length > 0;
    const originalTop = originalSucceeded
      ? originalResults.reduce(
          (max, item) => Math.max(max, item.relevance_score ?? 0),
          -Infinity,
        )
      : -Infinity;
    // 原文已达语义可信线：变体高分不能改写排序（r21 回归）。
    // 但该可信线只适用于 CJK/英文校准过的原文分：Tagalog/Taglish 等
    // 拉丁字母非英文问句的 reranker 原文分不可靠（rz51 原文 0.1626 过线，
    // 却把正确答案压到第 5），这类问句有变体时始终走变体加分。
    const latinNonEnglish = !HAS_CJK_RE.test(query) && isNonEnglishQuery(query);
    const originalTrusted =
      originalSucceeded &&
      originalTop >= this.lexicalAnchorMinScore() &&
      !latinNonEnglish;

    let outcomes = [originalOutcome];
    let selection: 'original_trusted' | 'variant_boost' | 'single_query' =
      queries.length === 1 ? 'single_query' : 'original_trusted';
    if (!originalTrusted && queries.length > 1) {
      const variantOutcomes = await Promise.all(
        queries.slice(1).map((candidate) => rerankOne(candidate)),
      );
      outcomes = [originalOutcome, ...variantOutcomes];
      selection = 'variant_boost';
    }

    const anyTimeout = outcomes.some((o) => o.status === 'timeout');
    const succeeded = outcomes.filter(
      (o) => o.status === 'ok' && (o.results?.length ?? 0) > 0,
    );

    if (succeeded.length === 0) {
      if (anyTimeout) {
        this.logger.warn(
          `[rerank] timed out after ${timeoutMs}ms with ${chunks.length} candidates, falling back to RRF order`,
        );
        return {
          results: this.fallbackSort(chunks),
          used: false,
          timedOut: true,
        };
      }
      const failed = outcomes.find((o) => o.error);
      this.logger.warn(
        `[rerank] reranker failed, falling back to RRF order: ${
          failed?.error ?? 'empty response'
        }`,
      );
      return {
        results: this.fallbackSort(chunks),
        used: false,
        timedOut: false,
      };
    }

    // 每个问法都返回 { index, relevance_score }，index 指向同一份 documents。
    // 原问句排序为主：变体只有在原分不可用、或相对原分有明确优势时才可
    // 提升/改写该分块；差异不显著的变体高分不参与排序，避免单次 listwise
    // 抖动改写原问句已排定的中段顺序（r16）。
    const originalScores = new Map<number, number>();
    if (originalSucceeded) {
      for (const item of originalResults) {
        if (item.index < 0 || item.index >= chunks.length) continue;
        originalScores.set(item.index, item.relevance_score ?? 0);
      }
    }
    const variantScores = new Map<number, number>();
    for (const outcome of succeeded) {
      if (outcome === originalOutcome) continue;
      for (const item of outcome.results ?? []) {
        if (item.index < 0 || item.index >= chunks.length) continue;
        const score = item.relevance_score ?? 0;
        const previous = variantScores.get(item.index);
        if (previous === undefined || score > previous) {
          variantScores.set(item.index, score);
        }
      }
    }

    // 候选顺序：先按原问句返回顺序，再追加变体独有的索引，保证同分时
    // 排序稳定且可复现。
    const indexOrder: number[] = [];
    const seenIndexes = new Set<number>();
    for (const outcome of [originalOutcome, ...outcomes.slice(1)]) {
      for (const item of outcome.results ?? []) {
        if (item.index < 0 || item.index >= chunks.length) continue;
        if (seenIndexes.has(item.index)) continue;
        seenIndexes.add(item.index);
        indexOrder.push(item.index);
      }
    }

    let variantPromoted = 0;
    const fused = indexOrder
      .map((index) => {
        const originalScore = originalScores.get(index);
        const variantScore = variantScores.get(index);
        let score = originalScore ?? -Infinity;
        let source: 'original' | 'variant' = 'original';
        if (
          variantScore !== undefined &&
          (originalScore === undefined ||
            this.shouldPromoteWithVariant(originalScore, variantScore))
        ) {
          score = variantScore;
          source = 'variant';
          variantPromoted += 1;
        }
        return { index, score, source };
      })
      .filter((entry) => Number.isFinite(entry.score))
      .sort((a, b) => b.score - a.score);

    const reranked = fused.map(({ index, score, source }) => ({
      ...chunks[index],
      score, // 用 reranker 分数覆盖原始分数
      rerankSource: source,
    }));

    this.logger.log(
      `[rerank] Reranker re-ranked ${chunks.length} chunks → ${reranked.length} candidates ` +
        `(top score: ${reranked[0]?.score.toFixed(4) ?? 'N/A'}` +
        `, selection: ${selection}` +
        `${queries.length > 1 ? `, queries: ${outcomes.length}` : ''}` +
        `, variantPromoted: ${variantPromoted})`,
    );

    return { results: reranked, used: true, timedOut: anyTimeout };
  }

  /**
   * 变体是否足以改写原问句对某分块的打分。
   * 原分不可用/非正时直接接受变体；否则要求达到明确优势倍数。
   */
  private shouldPromoteWithVariant(
    originalScore: number,
    variantScore: number,
  ): boolean {
    if (!Number.isFinite(variantScore)) return false;
    if (!Number.isFinite(originalScore)) return true;
    if (variantScore <= originalScore) return false;
    if (originalScore <= 0) return true;
    return variantScore >= originalScore * VARIANT_PROMOTION_MARGIN_RATIO;
  }

  /** 重排超时：默认 1800ms，超时回退 RRF 顺序。 */
  private rerankTimeoutMs(): number {
    const configured = getAiConfig('retrieval.rerankTimeoutMs');
    return typeof configured === 'number' ? configured : 1800;
  }

  /** 章节扩展开关：默认开启；异常时置 false 回到「只还命中章节」。 */
  private sectionExpansionEnabled(): boolean {
    return getAiConfig('retrieval.sectionExpansion.enabled') !== false;
  }

  /** 单文档章节扩展预算：默认 800 token。 */
  private sectionExpansionMaxTokens(): number {
    const configured = getAiConfig('retrieval.sectionExpansion.maxTokens');
    if (typeof configured === 'number' && Number.isFinite(configured)) {
      return Math.max(0, Math.floor(configured));
    }
    return 800;
  }

  /** 语义章节扩选开关：默认开启；关闭或 embedding 不可用时回退词面扩展。 */
  private sectionExpansionSemanticEnabled(): boolean {
    return getAiConfig('retrieval.sectionExpansion.semanticEnabled') !== false;
  }

  /** 语义章节相似度阈值：默认 0.45，范围 0–1。 */
  private sectionExpansionSemanticThreshold(): number {
    const configured = getAiConfig(
      'retrieval.sectionExpansion.semanticThreshold',
    );
    if (typeof configured === 'number' && Number.isFinite(configured)) {
      return Math.min(1, Math.max(0, configured));
    }
    return 0.45;
  }

  /** 语义扩选单节 token 上限：默认 700。 */
  private sectionExpansionSemanticSectionMaxTokens(): number {
    const configured = getAiConfig(
      'retrieval.sectionExpansion.semanticSectionMaxTokens',
    );
    if (typeof configured === 'number' && Number.isFinite(configured)) {
      return Math.max(0, Math.floor(configured));
    }
    return 700;
  }

  /** 语义扩选单文档总 token 上限：默认 2000。 */
  private sectionExpansionSemanticDocMaxTokens(): number {
    const configured = getAiConfig(
      'retrieval.sectionExpansion.semanticDocMaxTokens',
    );
    if (typeof configured === 'number' && Number.isFinite(configured)) {
      return Math.max(0, Math.floor(configured));
    }
    return 2000;
  }

  /** 语义扩选整轮「新增补充章节」token 上限：默认 2500；原文档内容不计入此预算。 */
  private sectionExpansionSemanticTotalMaxTokens(): number {
    const configured = getAiConfig(
      'retrieval.sectionExpansion.semanticTotalMaxTokens',
    );
    if (typeof configured === 'number' && Number.isFinite(configured)) {
      return Math.max(0, Math.floor(configured));
    }
    return 2500;
  }

  /** 关键词/标题保底入选开关：默认开启，关闭后回退到纯 topK。 */
  private lexicalGuaranteeEnabled(): boolean {
    return getAiConfig('retrieval.lexicalGuarantee.enabled') !== false;
  }

  /** 词面保底最多额外补入几篇文档：默认 1，范围 0–2。 */
  private lexicalGuaranteeMaxExtra(): number {
    const configured = getAiConfig('retrieval.lexicalGuarantee.maxExtra');
    if (typeof configured === 'number' && Number.isFinite(configured)) {
      return Math.min(2, Math.max(0, Math.floor(configured)));
    }
    return 1;
  }

  /**
   * 旧 ILIKE 关键词层回滚开关，默认关闭。
   * 子串匹配对菲语助词（ang/ng）会产生噪声命中，配置中心可临时打开。
   */
  private legacyKeywordLayerEnabled(): boolean {
    return getAiConfig('retrieval.legacyKeywordLayer.enabled') === true;
  }

  /**
   * 泛问题文档模式总开关，默认开启。
   * 关闭后所有查询都走片段检索，用于一键回退。
   */
  private broadModeEnabled(): boolean {
    return getAiConfig('retrieval.broadMode.enabled') !== false;
  }

  /**
   * 解析本轮查询模式。任何异常都收敛为 specific：
   * 泛问判定不可靠时，宁可回答得窄一点，也不能因为路由把检索打空。
   */
  private async resolveRoute(
    query: string,
    domain?: string,
  ): Promise<RouteResult> {
    if (!this.broadModeEnabled()) {
      return { mode: 'specific', reason: 'broad_mode_disabled', signals: [] };
    }
    if (!this.queryRouter) {
      return { mode: 'specific', reason: 'router_unavailable', signals: [] };
    }
    return this.queryRouter.route(query, domain);
  }

  // ===========================================================================
  // broad 模式：section 召回 → 短文本重排 → 按文档聚合 → H2 aspect → 整节装配
  // ===========================================================================
  //
  // 泛问题要的是「覆盖」，不是「最相似的 500 字」。所以这里换一套取数单元：
  //   召回层：section 摘要 BM25 + 摘要向量（都是短文本，权重稳定）
  //   选择层：按文档聚合，选 1–2 篇；文档内按 H2 aspect 展开整节
  //   装配层：整省或整省省略，绝不切半张表
  //
  // 任一环节不可用都返回 degradedReason，由调用方退回 specific，不返回空答案。
  // ===========================================================================

  private async retrieveBroadDetailed(
    query: string,
    options: { domain?: string; topK: number; useRerank: boolean },
  ): Promise<
    | { ok: true; results: RetrievedChunk[]; debug: RetrievalDebug }
    | { ok: false; degradedReason: string }
  > {
    const { domain, topK, useRerank } = options;
    const startedAt = Date.now();

    const [fulltext, vector] = await Promise.all([
      this.searchSectionFulltext(query, domain, BROAD_COLLECT_K),
      this.sectionVectorSearch(query, domain, BROAD_COLLECT_K),
    ]);

    const merged = this.mergeSectionCandidates([fulltext, vector]);
    let degradedReason: string | undefined;
    let headingFallback: SectionCandidate[] = [];
    if (merged.length === 0) {
      // 摘要缺失（或 section 索引尚未建好）时的兜底召回：
      // 直接用 headingPath / 标题 / 首段做词面匹配，保证本轮仍有证据可用。
      headingFallback = await this.sectionHeadingFallbackSearch(
        query,
        domain,
        BROAD_COLLECT_K,
      );
      if (headingFallback.length === 0) {
        return { ok: false, degradedReason: 'section_recall_empty' };
      }
      merged.push(...this.mergeSectionCandidates([headingFallback]));
      degradedReason = 'summary_missing_fallback';
    }

    // Meili / 向量结果可能来自已删或停用文档，按权威表复核后再用。
    const live = await this.filterLiveSectionCandidates(merged);
    if (live.length === 0) {
      return { ok: false, degradedReason: 'section_docs_unavailable' };
    }

    const topScoreBeforeRerank = Math.max(...live.map((c) => c.score));
    const topVectorScore = vector.reduce(
      (max, item) => Math.max(max, item.score),
      0,
    );

    const rerankOutcome = useRerank
      ? await this.rerankSections(query, live)
      : {
          results: this.sortSectionsByRrf(live),
          used: false,
          timedOut: false,
        };
    if (rerankOutcome.timedOut) {
      // 非致命降级：仍用 RRF 顺序装配，但把原因带进 debug。
      degradedReason = 'rerank_timeout';
    }
    const ranked = rerankOutcome.results;

    const groups = this.groupSectionsByDocument(ranked);
    const selected = this.selectBroadDocuments(
      groups,
      this.broadMaxDocuments(),
      this.broadLeadThreshold(),
      topK,
    );

    const results: RetrievedChunk[] = [];
    for (const group of selected) {
      const assembled = await this.assembleBroadDocument(group);
      if (assembled) results.push(assembled);
    }

    if (results.length === 0) {
      return { ok: false, degradedReason: 'section_content_missing' };
    }

    const includedSections = results.flatMap(
      (result) => result.includedSections ?? [],
    );
    const omittedSections = results.flatMap(
      (result) => result.omittedSections ?? [],
    );

    const layerSummary = {
      vector: { count: vector.length, docIds: this.sectionDocIds(vector) },
      fulltext: {
        count: fulltext.length,
        docIds: this.sectionDocIds(fulltext),
      },
      ...(headingFallback.length > 0
        ? {
            headingFallback: {
              count: headingFallback.length,
              docIds: this.sectionDocIds(headingFallback),
            },
          }
        : {}),
    };

    emitStage('retrieval', {
      mode: 'broad',
      layers: layerSummary,
      candidates: merged.length,
      rerankInput: live.length,
      rerankTimedOut: rerankOutcome.timedOut,
      groups: selected.length,
      returned: results.length,
      topScoreBeforeRerank: Number(topScoreBeforeRerank.toFixed(4)),
      topVectorScore: Number(topVectorScore.toFixed(4)),
      topScoreAfterRerank: Number((results[0]?.score ?? 0).toFixed(4)),
      rerank: useRerank,
      broad: {
        documents: results.length,
        included: includedSections.length,
        omitted: omittedSections.length,
        ...(degradedReason ? { degradedReason } : {}),
      },
      latencyMs: Date.now() - startedAt,
    });

    return {
      ok: true,
      results,
      debug: {
        mode: 'broad',
        layers: layerSummary,
        candidates: merged.length,
        rerankInput: live.length,
        rerankTimedOut: rerankOutcome.timedOut,
        groups: selected.length,
        returned: results.length,
        topScoreBeforeRerank: Number.isFinite(topScoreBeforeRerank)
          ? Number(topScoreBeforeRerank.toFixed(4))
          : 0,
        topVectorScore: Number(topVectorScore.toFixed(4)),
        rerank: useRerank,
        relevanceGate: null,
        // broad 模式已按整篇章节装配，不再做 specific 的章节扩展。
        sectionExpansion: null,
        selection: null,
        broad: {
          documents: results.length,
          includedSections,
          omittedSections,
          ...(degradedReason ? { degradedReason } : {}),
        },
      },
    };
  }

  /**
   * section 全文召回：沿用非英文归一化，先搜归一化串，0 命中再搜原串。
   * 索引方法不存在（旧装配 / 测试替身）时返回空，由调用方降级。
   */
  private async searchSectionFulltext(
    query: string,
    domain: string | undefined,
    topK: number,
  ): Promise<SectionCandidate[]> {
    const service = this.meilisearchService as unknown as {
      searchSections?: (q: string, d?: string, k?: number) => Promise<any[]>;
    };
    if (typeof service.searchSections !== 'function') return [];

    const toCandidates = (hits: any[]): SectionCandidate[] =>
      (hits ?? []).map((hit) => ({
        sectionId: hit.sectionId || hit.id || '',
        documentId: hit.documentId || '',
        documentVersion: Number(hit.documentVersion ?? 1),
        sectionIndex: Number(hit.sectionIndex ?? 0),
        headingPath: hit.headingPath || '',
        title: hit.title || '',
        summary: hit.summary || '',
        domain: hit.domain || '',
        docId: hit.docId || '',
        keywords: Array.isArray(hit.keywords) ? hit.keywords : [],
        priority: hit.priority || '',
        contentType: hit.contentType || '',
        score: typeof hit.score === 'number' ? hit.score : 0,
      }));

    try {
      const normalized = normalizeNonEnglishQuery(query);
      if (normalized) {
        const hits = await service.searchSections(normalized, domain, topK);
        if (hits.length > 0) return toCandidates(hits);
      }
      const hits = await service.searchSections(query, domain, topK);
      return toCandidates(hits);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[broad] section fulltext failed: ${message}`);
      return [];
    }
  }

  /**
   * summary 向量召回：只查当前对外版本、未删除且有摘要向量的 section。
   * 失败返回空，由另一层与降级路径兜住。
   */
  private async sectionVectorSearch(
    query: string,
    domain: string | undefined,
    topK: number,
  ): Promise<SectionCandidate[]> {
    try {
      const vec = await this.aiService.generateEmbedding(query, {
        task: 'retrieval.query',
      });
      if (!vec || vec.length === 0) return [];

      const vectorStr = `[${vec.join(',')}]`;
      let sql = `
        SELECT
          ds.id               AS section_id,
          ds.section_index    AS section_index,
          ds.heading_path     AS heading_path,
          ds.title            AS title,
          ds.summary          AS summary,
          ds.document_id      AS document_id,
          ds.document_version AS document_version,
          kd.domain           AS domain,
          kd.doc_id           AS doc_id,
          (kd.keywords || kd.auto_keywords) AS keywords,
          kd.priority         AS priority,
          kd.content_type     AS content_type,
          1 - (ds.summary_embedding <=> $1::vector) AS similarity
        FROM document_sections ds
        JOIN knowledge_documents kd ON kd.id = ds.document_id
        WHERE ds.summary_embedding IS NOT NULL
          AND kd.is_active = true
          AND kd.deleted_at IS NULL
          AND ds.document_version = kd.active_version
      `;
      const params: any[] = [vectorStr];

      if (domain) {
        params.push(domain);
        sql += ` AND kd.domain = $${params.length}::varchar`;
      }

      sql += ` ORDER BY similarity DESC LIMIT $${params.length + 1}::smallint`;
      params.push(topK);

      const rows: any[] = await this.prisma.$queryRawUnsafe(sql, ...params);
      return (rows ?? []).map((row) => ({
        sectionId: row.section_id,
        documentId: row.document_id,
        documentVersion: Number(row.document_version),
        sectionIndex: Number(row.section_index ?? 0),
        headingPath: row.heading_path ?? '',
        title: row.title ?? '',
        summary: row.summary ?? '',
        domain: row.domain ?? '',
        docId: row.doc_id ?? '',
        keywords: this.parsePgArray(row.keywords),
        priority: row.priority ?? '',
        contentType: row.content_type ?? '',
        score: Number(row.similarity),
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[broad] section vector search failed: ${message}`);
      return [];
    }
  }

  /**
   * 摘要缺失时的词面兜底召回：直接查 PG 的 section 行，
   * 用 headingPath / 标题 / 正文前 300 字匹配查询词。
   *
   * 为什么需要它：section 索引只收录有摘要的行（indexSections 会跳过
   * 无摘要 section），新库/摘要失败时 broad 会一层都召不回。兜底层保证
   * 这种状态下本轮仍能按章节覆盖回答，而不是整轮降级成片段检索。
   */
  private async sectionHeadingFallbackSearch(
    query: string,
    domain: string | undefined,
    topK: number,
  ): Promise<SectionCandidate[]> {
    const tokens = this.tokenize(query);
    if (tokens.length === 0) return [];

    try {
      const patterns = tokens.map((token) => `%${token}%`);
      // 命中词项越多越靠前；同分按 sectionIndex，保持章节顺序。
      const hitScore = tokens
        .map(
          (_, i) =>
            `(CASE WHEN ds.heading_path ILIKE $${i + 1}::varchar THEN 1 ELSE 0 END` +
            ` + CASE WHEN ds.title ILIKE $${i + 1}::varchar THEN 1 ELSE 0 END` +
            ` + CASE WHEN left(ds.content, 300) ILIKE $${i + 1}::varchar THEN 0.5 ELSE 0 END)`,
        )
        .join(' + ');
      const conditions = tokens
        .map(
          (_, i) =>
            `(ds.heading_path ILIKE $${i + 1}::varchar OR ds.title ILIKE $${i + 1}::varchar OR left(ds.content, 300) ILIKE $${i + 1}::varchar)`,
        )
        .join(' OR ');

      let sql = `
        SELECT
          ds.id               AS section_id,
          ds.section_index    AS section_index,
          ds.heading_path     AS heading_path,
          ds.title            AS title,
          COALESCE(ds.summary, left(ds.content, 300)) AS summary,
          ds.document_id      AS document_id,
          ds.document_version AS document_version,
          kd.domain           AS domain,
          kd.doc_id           AS doc_id,
          (kd.keywords || kd.auto_keywords) AS keywords,
          kd.priority         AS priority,
          kd.content_type     AS content_type,
          0.5::float8         AS similarity
        FROM document_sections ds
        JOIN knowledge_documents kd ON kd.id = ds.document_id
        WHERE (${conditions})
          AND kd.is_active = true
          AND kd.deleted_at IS NULL
          AND ds.document_version = kd.active_version
      `;
      const params: any[] = [...patterns];

      if (domain) {
        params.push(domain);
        sql += ` AND kd.domain = $${params.length}::varchar`;
      }

      sql += ` ORDER BY (${hitScore}) DESC, ds.section_index ASC LIMIT $${params.length + 1}::smallint`;
      params.push(topK);

      const rows: any[] = await this.prisma.$queryRawUnsafe(sql, ...params);
      this.logger.log(
        `[broad.fallback] ${rows?.length ?? 0} section(s) matched by heading/first paragraph`,
      );
      return (rows ?? []).map((row) => ({
        sectionId: row.section_id,
        documentId: row.document_id,
        documentVersion: Number(row.document_version),
        sectionIndex: Number(row.section_index ?? 0),
        headingPath: row.heading_path ?? '',
        title: row.title ?? '',
        summary: row.summary ?? '',
        domain: row.domain ?? '',
        docId: row.doc_id ?? '',
        keywords: this.parsePgArray(row.keywords),
        priority: row.priority ?? '',
        contentType: row.content_type ?? '',
        score: 0.5,
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[broad.fallback] heading search failed: ${message}`);
      return [];
    }
  }

  /**
   * 两层 section 候选按 sectionId 合并：分数取 max，RRF 分累加。
   * 与 chunk 层同口径：层内量纲一致，跨层只比排名。
   */
  private mergeSectionCandidates(
    lists: SectionCandidate[][],
  ): SectionCandidate[] {
    const merged = new Map<string, SectionCandidate>();
    const rrf = new Map<string, number>();

    for (const list of lists) {
      [...list]
        .sort((a, b) => b.score - a.score)
        .forEach((candidate, index) => {
          const key =
            candidate.sectionId ||
            `${candidate.documentId}:${candidate.sectionIndex}`;
          rrf.set(key, (rrf.get(key) ?? 0) + 1 / (RRF_K + index + 1));
          const existing = merged.get(key);
          if (!existing || candidate.score > existing.score) {
            merged.set(key, candidate);
          }
        });
    }

    return Array.from(merged.entries()).map(([key, candidate]) => ({
      ...candidate,
      rrfScore: rrf.get(key) ?? 0,
    }));
  }

  /** 与 chunk 层同样的存活校验：Meili / 向量结果必须对应未删除、启用的文档。 */
  private async filterLiveSectionCandidates(
    candidates: SectionCandidate[],
  ): Promise<SectionCandidate[]> {
    const documentIds = Array.from(
      new Set(candidates.map((c) => c.documentId).filter(Boolean)),
    );
    if (documentIds.length === 0) return [];

    try {
      const alive = await this.prisma.knowledgeDocument.findMany({
        where: { id: { in: documentIds }, deletedAt: null, isActive: true },
        select: { id: true },
      });
      const aliveIds = new Set(alive.map((doc) => doc.id));
      return candidates.filter((c) => aliveIds.has(c.documentId));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `[broad] section liveness check failed, dropping all: ${message}`,
      );
      return [];
    }
  }

  /**
   * 对 section 摘要做短文本重排；超时或失败回退 RRF 顺序。
   * rerank 输入只含标题路径 + 摘要：泛问题看的是「这一节讲什么」，
   * 不需要 500 字正文。
   */
  private async rerankSections(
    query: string,
    sections: SectionCandidate[],
  ): Promise<{
    results: SectionCandidate[];
    used: boolean;
    timedOut: boolean;
  }> {
    if (sections.length === 0) {
      return { results: sections, used: false, timedOut: false };
    }

    const documents = sections.map((section) =>
      [section.title, section.headingPath, section.summary]
        .filter(Boolean)
        .join('\n'),
    );

    const timeoutMs = this.rerankTimeoutMs();
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    let results: Awaited<ReturnType<AiService['rerank']>> | null = null;

    try {
      results = await Promise.race([
        this.aiService.rerank(query, documents),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => {
            timedOut = true;
            resolve(null);
          }, timeoutMs);
        }),
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `[broad.rerank] failed, falling back to RRF order: ${message}`,
      );
      return {
        results: this.sortSectionsByRrf(sections),
        used: false,
        timedOut: false,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (timedOut) {
      this.logger.warn(
        `[broad.rerank] timed out after ${timeoutMs}ms, falling back to RRF order`,
      );
      return {
        results: this.sortSectionsByRrf(sections),
        used: true,
        timedOut: true,
      };
    }

    if (!results || results.length === 0) {
      return {
        results: this.sortSectionsByRrf(sections),
        used: false,
        timedOut: false,
      };
    }

    const reranked = results
      .filter((r) => r.index >= 0 && r.index < sections.length)
      .sort((a, b) => b.relevance_score - a.relevance_score)
      .map((r) => ({
        ...sections[r.index],
        score: r.relevance_score,
      }));

    return { results: reranked, used: true, timedOut: false };
  }

  private sortSectionsByRrf(sections: SectionCandidate[]): SectionCandidate[] {
    return [...sections].sort(
      (a, b) => (b.rrfScore ?? b.score) - (a.rrfScore ?? a.score),
    );
  }

  /** 按文档聚合：组分数取组内最高 section 分数。 */
  private groupSectionsByDocument(
    sections: SectionCandidate[],
  ): BroadDocumentGroup[] {
    const groups = new Map<string, BroadDocumentGroup>();
    for (const section of sections) {
      const group = groups.get(section.documentId) ?? {
        documentId: section.documentId,
        score: 0,
        sections: [],
      };
      group.sections.push(section);
      group.score = Math.max(group.score, section.score);
      groups.set(section.documentId, group);
    }
    return Array.from(groups.values()).sort((a, b) => b.score - a.score);
  }

  /**
   * 选 1–2 篇：第一名领先第二名超过阈值时只选 1 篇，否则再选第二篇。
   * 始终不超过配置上限与调用方 topK。
   */
  private selectBroadDocuments(
    groups: BroadDocumentGroup[],
    maxDocuments: number,
    leadThreshold: number,
    topK: number,
  ): BroadDocumentGroup[] {
    if (groups.length === 0) return [];

    const limit = Math.max(
      1,
      Math.min(maxDocuments, Math.floor(topK) || 1, groups.length),
    );
    let count = 1;
    if (
      limit > 1 &&
      groups.length > 1 &&
      groups[0].score - groups[1].score <= leadThreshold
    ) {
      count = 2;
    }
    return groups.slice(0, Math.min(count, limit));
  }

  /**
   * 装配一篇文档：读 active 版本全部 section，按 H2 分组选 aspect，
   * 按分数顺序整节装入，超预算整节省略。
   */
  private async assembleBroadDocument(
    group: BroadDocumentGroup,
  ): Promise<RetrievedChunk | null> {
    const delegate = (this.prisma as any).documentSection;
    if (!delegate || typeof delegate.findMany !== 'function') return null;

    const top = group.sections[0];
    if (!top) return null;

    // Prisma 模型字段是 camelCase（列名由 @map 映射），这里不能用 SQL 列名。
    let rows: Array<{
      id: string;
      sectionIndex: number;
      headingLevel: number;
      headingPath: string;
      title: string;
      content: string;
    }>;
    try {
      rows = await delegate.findMany({
        where: {
          documentId: group.documentId,
          documentVersion: top.documentVersion,
        },
        select: {
          id: true,
          sectionIndex: true,
          headingLevel: true,
          headingPath: true,
          title: true,
          content: true,
        },
        orderBy: { sectionIndex: 'asc' },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `[broad] section content fetch failed for ${group.documentId}: ${message}`,
      );
      return null;
    }
    if (!rows || rows.length === 0) return null;

    const documentTitle = await this.fetchDocumentTitle(
      group,
      rows[0].headingPath,
    );
    const scoreById = new Map(
      group.sections.map((section) => [section.sectionId, section.score]),
    );

    // H2 aspect 分组：H2 独立成组；更深的标题归入最近的 H1/H2。
    // 当前 parser 只产出 H1/H2 行，这里的分支是给未来结构留的口子。
    const aspects: Array<{
      headingPath: string;
      content: string;
      score: number;
      firstIndex: number;
    }> = [];
    let current: (typeof aspects)[number] | null = null;
    for (const row of rows) {
      if (current && row.headingLevel >= 3) {
        current.content = [current.content, row.content]
          .filter(Boolean)
          .join('\n\n');
        current.score = Math.max(current.score, scoreById.get(row.id) ?? 0);
        continue;
      }
      current = {
        headingPath: row.headingPath || row.title,
        content: row.content ?? '',
        score: scoreById.get(row.id) ?? 0,
        firstIndex: row.sectionIndex,
      };
      aspects.push(current);
    }

    aspects.sort((a, b) => b.score - a.score || a.firstIndex - b.firstIndex);

    const budget = this.broadBudgetTokens();
    let used = 0;
    const included: Array<{ headingPath: string; content: string }> = [];
    const omitted: string[] = [];

    for (const aspect of aspects) {
      const tokens =
        safeEstimateText(aspect.content || aspect.headingPath).tokens + 4;
      // 整节省略：不切半张表，也不留下无正文的空标题。
      if (used + tokens > budget) {
        omitted.push(aspect.headingPath);
        continue;
      }
      used += tokens;
      included.push({
        headingPath: aspect.headingPath,
        content: aspect.content,
      });
    }

    if (included.length === 0) return null;

    const parts = [`## ${documentTitle}`];
    for (const section of included) {
      const heading = section.headingPath.replace(/^(.+?)\s*>\s*/, '');
      parts.push(`### ${heading}\n${section.content}`);
    }
    if (omitted.length > 0) {
      parts.push(`[omitted: ${omitted.join('；')}]`);
    }

    return {
      chunkId: `doc:${group.documentId}`,
      chunkIndex: -1,
      content: parts.join('\n\n'),
      documentId: group.documentId,
      title: documentTitle,
      domain: top.domain,
      docId: top.docId,
      keywords: top.keywords,
      priority: top.priority,
      contentType: top.contentType,
      score: group.score,
      resultKind: 'document',
      includedSections: included.map((section) => section.headingPath),
      omittedSections: omitted,
      contentSectionPrefix: `## ${documentTitle}`,
      contentSectionSeparator: '\n\n',
      contentSections: included.map((section) => ({
        headingPath: section.headingPath,
        content: `### ${section.headingPath.replace(/^(.+?)\s*>\s*/, '')}\n${section.content}`,
        complete: true,
      })),
    };
  }

  /** 文档标题：优先查库，失败时退回 headingPath 的根 / docId。 */
  private async fetchDocumentTitle(
    group: BroadDocumentGroup,
    headingPath: string,
  ): Promise<string> {
    const delegate = (this.prisma as any).knowledgeDocument;
    if (delegate && typeof delegate.findUnique === 'function') {
      try {
        const doc = await delegate.findUnique({
          where: { id: group.documentId },
          select: { title: true },
        });
        if (doc?.title) return doc.title;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unknown error';
        this.logger.warn(
          `[broad] document title fetch failed for ${group.documentId}: ${message}`,
        );
      }
    }
    const root = headingPath?.split('>')[0]?.trim();
    return root || group.sections[0]?.docId || 'Document';
  }

  private sectionDocIds(candidates: SectionCandidate[]): string[] {
    return [...new Set(candidates.map((c) => c.docId).filter(Boolean))];
  }

  /** broad 预算：默认 2200 token（轮次 2500 预留 manifest 开销）。 */
  private broadBudgetTokens(): number {
    const configured = getAiConfig('retrieval.broadBudgetTokens');
    return typeof configured === 'number' && configured > 0 ? configured : 2200;
  }

  /** broad 最多返回几篇文档：默认 2。 */
  private broadMaxDocuments(): number {
    const configured = getAiConfig('retrieval.broadMaxDocuments');
    return typeof configured === 'number' && configured > 0
      ? Math.floor(configured)
      : 2;
  }

  /** 第一名领先阈值：默认 0.15，超过则只选一篇。 */
  private broadLeadThreshold(): number {
    const configured = getAiConfig('retrieval.broadLeadThreshold');
    return typeof configured === 'number' && configured >= 0
      ? configured
      : 0.15;
  }

  /** 重排候选上限：默认 40，配置中心可调。 */
  private rerankMaxCandidates(): number {
    const configured = getAiConfig('retrieval.rerankMaxCandidates');
    return typeof configured === 'number' ? configured : 40;
  }

  /**
   * fallbackSort — reranker 不可用时的降级排序
   *
   * 优先用 RRF 分：各层原始分量纲不同（余弦 0~1、BM25 0~∞、关键词固定 0.5），
   * 直接比大小会让关键词候选压过更相关的向量候选。
   * 没有 RRF 分时（直接调用/旧数据）才退回原始分。
   */
  private fallbackSort(
    chunks: RetrievedChunk[],
    topK?: number,
  ): RetrievedChunk[] {
    const sorted = [...chunks].sort((a, b) => {
      const diff = (b.rrfScore ?? b.score) - (a.rrfScore ?? a.score);
      if (diff !== 0) return diff;
      return (a.chunkId || a.docId || '').localeCompare(
        b.chunkId || b.docId || '',
      );
    });
    return topK === undefined ? sorted : sorted.slice(0, topK);
  }

  // ===========================================================================
  // Helper: 分词
  // ===========================================================================

  private tokenize(text: string): string[] {
    const STOPWORDS = new Set([
      'the',
      'a',
      'an',
      'is',
      'are',
      'what',
      'how',
      'can',
      'do',
      'does',
      'my',
      'your',
      'i',
      'me',
      'to',
      'for',
      'of',
      'in',
      'on',
      'with',
      'and',
      'or',
      'not',
      'if',
      'then',
      'else',
      'when',
      'where',
      'why',
      'which',
      'who',
      'this',
      'that',
      'it',
      'its',
      'be',
      'have',
      'has',
      'had',
      'will',
      'would',
      'could',
      'should',
      'may',
      'might',
      'shall',
      'need',
      'must',
      'let',
      'please',
      'thanks',
      'thank',
      'help',
    ]);

    // ── Latin 词项：保持变更前行为 ──
    // 先把 CJK 片段替换成空格，再走原来的标点清理 + split + 停用词过滤。
    // 这样纯英文 query 的词项集合与改动前完全一致。
    const cjkRuns = text.match(CJK_RUN_RE) ?? [];
    const latinTokens = text
      .replace(CJK_RUN_RE_FOR_STRIP, ' ')
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 1 && !STOPWORDS.has(t));

    // ── CJK 词项：二元组为主，单字兜底 ──
    // 为什么不用按字切分：单字「退」会命中「退休」，「款」会命中「款式」，
    // 误召回比二元组多；二元组能覆盖「退货」「邮费」这类 FAQ 关键词。
    const cjkTokens: string[] = [];
    for (const run of cjkRuns) {
      if (run.length === 1) {
        cjkTokens.push(run);
        continue;
      }
      for (let i = 0; i < run.length - 1; i++) {
        const bigram = run.slice(i, i + 2);
        if (!CJK_STOP_BIGRAMS.has(bigram)) {
          cjkTokens.push(bigram);
        }
      }
    }

    // 去重（保持出现顺序）+ 上限：长 query 不能让 SQL 的 OR 条件无限增长
    const seen = new Set<string>();
    const tokens: string[] = [];
    for (const token of [...latinTokens, ...cjkTokens]) {
      if (seen.has(token)) continue;
      seen.add(token);
      tokens.push(token);
      if (tokens.length >= MAX_QUERY_TOKENS) break;
    }
    return tokens;
  }

  // ===========================================================================
  // Helper: PostgreSQL 数组解析
  // ===========================================================================
  //
  // PostgreSQL text[] 列在 $queryRawUnsafe 中返回的格式因驱动版本而异：
  //   - 可能是字符串 "{kw1,kw2,kw3}"
  //   - 可能是原生 JS 数组
  // 这个函数兼容两种格式。
  // ===========================================================================

  private parsePgArray(value: any): string[] {
    if (!value) return [];
    if (Array.isArray(value)) return value.map((s) => String(s));
    if (typeof value === 'string') {
      const str = value.replace(/^{|}$/g, '');
      if (!str) return [];
      return str.split(',').map((s) => s.trim().replace(/^["']|["']$/g, ''));
    }
    return [];
  }
}
