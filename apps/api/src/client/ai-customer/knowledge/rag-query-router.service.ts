import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@api/common/prisma/prisma.service';

/**
 * 查询模式判定：specific（默认）或 broad（整篇文档覆盖）。
 *
 * 为什么是规则而不是 LLM：
 *   路由在每次检索前都要跑，多一次模型调用就是多一次超时与成本；
 *   规则可单测、可在 trace 里逐条解释，误判时也能用开关一键回到 specific。
 */
export type QueryMode = 'specific' | 'broad';

export interface RouterCatalogDocument {
  documentId: string;
  title: string;
  keywords: string[];
  /** 文档的 H2 标题（不含 H1 路径前缀） */
  headings: string[];
}

export interface RouteResult {
  mode: QueryMode;
  /** broad 且能锁定唯一文档时给出，便于排查 */
  targetDocumentId?: string;
  reason: string;
  /** 命中的信号，写日志/trace 用 */
  signals: string[];
}

/** CJK 连续片段；与检索侧的分词范围保持一致。 */
const CJK_RUN_RE = /[㐀-䶿一-鿿豈-﫿]+/g;

/** 具体问题标记：命中任意一个就优先判 specific。 */
const SPECIFIC_MARKERS: RegExp[] = [
  /\b(?:order|ord|sku|inv)[-_ ]?[a-z0-9]{4,}\b/i,
  /\b\d{8,}\b/,
  /(?:₱|php|peso[s]?|usd|\$)\s*\d/i,
  /\d+(?:\.\d+)?\s*(?:php|peso[s]?|usd|dollars?|₱)/i,
  /\bhow\s+much\b/i,
  /\bmagkano\b/i,
  /\bkailan\b/i,
  /\bwhen\s+(?:is|will|does|do|can|should)\b/i,
  /\bmy\s+order\b/i,
  /\b(?:order|tracking)\s+(?:number|status|id)\b/i,
  /\bhow\s+(?:to|do|can|does)\b/i,
  /\bstep[- ]by[- ]step\b/i,
  /\bpaano\b/i,
  /\bsaan\b/i,
  /(?:怎么|如何|步骤|流程|多少|几点|什么时候|在哪里|我的订单|订单号)/,
];

/** 泛问法：中 / 英 / 菲三种问句都要能识别。 */
const BROAD_EN_RE =
  /\b(?:what|which|tell|explain|list|all|about)\b[\s\S]*\b(?:rules?|polic(?:y|ies)|guidelines?|requirements?|terms|regulations?|faqs?)\b/i;
const BROAD_EN_REVERSED_RE =
  /\b(?:rules?|polic(?:y|ies)|guidelines?|requirements?|terms|regulations?|faqs?)\b[\s\S]*\b(?:what|which|all|about|for)\b/i;
const BROAD_TL_RE =
  /\bano\s+(?:ang\s+)?(?:mga\s+)?[\s\S]*\b(?:rules?|polic(?:y|ies)|patakaran|guidelines?|requirements?|tuntunin)\b/i;
const BROAD_ZH_RE =
  /(?:有哪些|有什么|哪些|是什么|什么)[\s\S]*(?:规则|政策|规定|要求|条款|指南|制度)/;

/** 英文与菲语助词/疑问词：不参与锚点匹配。 */
const ROUTER_STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'am',
  'do',
  'does',
  'did',
  'what',
  'which',
  'who',
  'whom',
  'whose',
  'when',
  'where',
  'why',
  'how',
  'about',
  'for',
  'of',
  'in',
  'on',
  'at',
  'to',
  'from',
  'with',
  'and',
  'or',
  'not',
  'no',
  'all',
  'any',
  'can',
  'could',
  'should',
  'would',
  'will',
  'shall',
  'may',
  'might',
  'must',
  'tell',
  'explain',
  'list',
  'rules',
  'rule',
  'policy',
  'policies',
  'guideline',
  'guidelines',
  'requirement',
  'requirements',
  'terms',
  'regulation',
  'regulations',
  'faq',
  'faqs',
  'ang',
  'ng',
  'mga',
  'sa',
  'na',
  'at',
  'ay',
  'si',
  'ni',
  'ko',
  'mo',
  'niya',
  'ito',
  'para',
  'ano',
  'sino',
  'paano',
  'saan',
  'kailan',
  'bakit',
  'magkano',
  'patakaran',
  'tuntunin',
  'bukas',
  'naman',
  'lang',
  'po',
  'opo',
]);

/** 判断查询是否命中具体问题标记。 */
export function hasSpecificMarker(query: string): boolean {
  const normalized = query.trim();
  if (!normalized) return false;
  return SPECIFIC_MARKERS.some((re) => re.test(normalized));
}

/** 判断查询是否使用泛问法。 */
export function hasBroadPhrase(query: string): boolean {
  const normalized = query.trim();
  if (!normalized) return false;
  return (
    BROAD_EN_RE.test(normalized) ||
    BROAD_EN_REVERSED_RE.test(normalized) ||
    BROAD_TL_RE.test(normalized) ||
    BROAD_ZH_RE.test(normalized)
  );
}

/**
 * 提取锚点词：拉丁词按小写整词，CJK 取二元组。
 * `rules / policy` 这类泛问词本身不算锚点，否则所有文档都会被标题命中。
 */
export function extractAnchorTokens(query: string): string[] {
  const tokens = new Set<string>();

  const latin = query
    .replace(CJK_RUN_RE, ' ')
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 1 && !ROUTER_STOPWORDS.has(token));
  for (const token of latin) tokens.add(token);

  const cjkRuns = query.match(CJK_RUN_RE) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 2) {
      tokens.add(run);
      continue;
    }
    for (let i = 0; i + 2 <= run.length; i += 1) {
      tokens.add(run.slice(i, i + 2));
    }
  }

  return Array.from(tokens);
}

/** 拉丁词按词边界，CJK 按子串。 */
function textMatchesToken(text: string, token: string): boolean {
  if (!token) return false;
  if (/^[a-z0-9]+$/.test(token)) {
    return new RegExp(`\\b${token}\\b`, 'i').test(text);
  }
  return text.includes(token);
}

/**
 * 纯函数分类：不查库、不发请求，方便单测覆盖全部信号组合。
 */
export function classifyQuery(
  query: string,
  catalog: RouterCatalogDocument[],
): RouteResult {
  const trimmed = query.trim();
  if (!trimmed) {
    return { mode: 'specific', reason: 'empty_query', signals: [] };
  }

  if (hasSpecificMarker(trimmed)) {
    return { mode: 'specific', reason: 'specific_marker', signals: [] };
  }

  if (!hasBroadPhrase(trimmed)) {
    return { mode: 'specific', reason: 'not_broad_phrase', signals: [] };
  }

  const tokens = extractAnchorTokens(trimmed);
  if (tokens.length === 0) {
    return {
      mode: 'specific',
      reason: 'no_anchor_token',
      signals: ['broad_phrase'],
    };
  }

  let best:
    | {
        documentId: string;
        titleAnchor: boolean;
        aspectAnchor: boolean;
        multiSection: boolean;
        matchedHeadings: number;
      }
    | undefined;

  for (const doc of catalog) {
    const titleHits = tokens.filter((token) =>
      textMatchesToken(doc.title, token),
    );
    const headingHits = tokens.filter((token) =>
      doc.headings.some((heading) => textMatchesToken(heading, token)),
    );
    // 标题里的词（如 rules / platform）已经在文档级别解释过，
    // 只有 H2 独有的词才算「指向某个具体章节」。
    const aspectHits = headingHits.filter(
      (token) => !titleHits.includes(token),
    );
    const matchedHeadings = new Set(
      doc.headings.filter((heading) =>
        headingHits.some((token) => textMatchesToken(heading, token)),
      ),
    ).size;

    const candidate = {
      documentId: doc.documentId,
      titleAnchor: titleHits.length > 0,
      aspectAnchor: aspectHits.length > 0,
      multiSection: matchedHeadings >= 2,
      matchedHeadings,
    };

    // 取信号最强的文档：多 section > 标题锚点 > 仅章节锚点。
    const strength = (c: typeof candidate) =>
      (c.multiSection ? 4 : 0) +
      (c.titleAnchor ? 2 : 0) +
      (c.aspectAnchor ? 1 : 0);
    if (!best || strength(candidate) > strength(best)) {
      best = candidate;
    }
  }

  if (best?.multiSection) {
    return {
      mode: 'broad',
      targetDocumentId: best.documentId,
      reason: 'multi_section',
      signals: ['broad_phrase', 'multi_section'],
    };
  }

  if (best?.aspectAnchor) {
    return {
      mode: 'specific',
      reason: 'heading_anchor',
      signals: ['broad_phrase', 'heading_anchor'],
    };
  }

  if (best?.titleAnchor) {
    return {
      mode: 'broad',
      targetDocumentId: best.documentId,
      reason: 'title_anchor',
      signals: ['broad_phrase', 'title_anchor'],
    };
  }

  return {
    mode: 'specific',
    reason: 'no_anchor',
    signals: ['broad_phrase'],
  };
}

/**
 * 路由服务：负责加载「文档标题 + H2 标题」目录，并委托纯函数分类。
 *
 * 目录是只读的，进程内缓存 60 秒即可：多实例之间不需要失效广播，
 * 60 秒内新增文档最多晚一点进入 broad 判定，不会读到错误内容。
 */
@Injectable()
export class RagQueryRouterService {
  private readonly logger = new Logger(RagQueryRouterService.name);
  private readonly catalogTtlMs = 60_000;
  private cache: {
    at: number;
    byDomain: Map<string, RouterCatalogDocument[]>;
  } = { at: 0, byDomain: new Map() };

  constructor(private readonly prisma: PrismaService) {}

  async route(query: string, domain?: string): Promise<RouteResult> {
    try {
      const catalog = await this.loadCatalog(domain);
      return classifyQuery(query, catalog);
    } catch (error) {
      // 目录查不到就退 specific：路由失败不能把问题带进 broad。
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `[query-router] catalog unavailable, defaulting to specific: ${message}`,
      );
      return { mode: 'specific', reason: 'catalog_unavailable', signals: [] };
    }
  }

  private async loadCatalog(
    domain?: string,
  ): Promise<RouterCatalogDocument[]> {
    const key = domain ?? '*';
    const now = Date.now();
    if (now - this.cache.at < this.catalogTtlMs) {
      const cached = this.cache.byDomain.get(key);
      if (cached) return cached;
    }

    const rows = await this.prisma.$queryRawUnsafe<
      Array<{
        document_id: string;
        title: string;
        keywords: unknown;
        heading_title: string | null;
      }>
    >(
      `SELECT d.id AS document_id,
              d.title,
              d.keywords,
              s.title AS heading_title
         FROM knowledge_documents d
         LEFT JOIN document_sections s
           ON s.document_id = d.id
          AND s.document_version = d.active_version
          AND s.heading_level = 2
        WHERE d.is_active = true
          AND d.deleted_at IS NULL
          ${domain ? 'AND d.domain = $1' : ''}`,
      ...(domain ? [domain] : []),
    );

    const byDocument = new Map<string, RouterCatalogDocument>();
    for (const row of rows) {
      const existing = byDocument.get(row.document_id) ?? {
        documentId: row.document_id,
        title: row.title ?? '',
        keywords: this.parsePgArray(row.keywords),
        headings: [],
      };
      if (row.heading_title && !existing.headings.includes(row.heading_title)) {
        existing.headings.push(row.heading_title);
      }
      byDocument.set(row.document_id, existing);
    }

    const catalog = Array.from(byDocument.values());
    if (now - this.cache.at >= this.catalogTtlMs) {
      this.cache = { at: now, byDomain: new Map() };
    }
    this.cache.byDomain.set(key, catalog);
    return catalog;
  }

  private parsePgArray(value: unknown): string[] {
    if (!value) return [];
    if (Array.isArray(value)) return value.map((item) => String(item));
    if (typeof value === 'string') {
      const str = value.replace(/^{|}$/g, '');
      if (!str) return [];
      return str
        .split(',')
        .map((item) => item.trim().replace(/^["']|["']$/g, ''));
    }
    return [];
  }
}
