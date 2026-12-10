import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AiService } from '@api/common/ai/ai.service';
import { MeilisearchService } from '@api/common/meilisearch/meilisearch.service';
import { buildExtractiveSummary } from '@api/client/ai-customer/knowledge/rag-section-summary';
import { createHash } from 'crypto';
import pLimit from 'p-limit';

// ========== 类型定义 ==========

/** 章节摘要生成的结果；失败不抛错，由调用方决定是否记录 */
export interface SectionSummaryResult {
  total: number;
  /** 内容未变、摘要与向量都在，直接复用 */
  reused: number;
  /** 本轮写入摘要的章节数（LLM 或 extractive） */
  generated: number;
  /** 其中回退到 extractive 的章节数 */
  extractive: number;
  /** 摘要向量生成失败数（不影响摘要本身） */
  embeddingFailures: number;
  durationMs: number;
}

/** document_sections 的 raw 查询行（summary_embedding 只能看空/非空） */
interface SectionSummaryRow {
  id: string;
  section_index: number;
  heading_path: string;
  title: string;
  content: string;
  content_hash: string | null;
  summary: string | null;
  summary_hash: string | null;
  has_embedding: boolean;
}

export interface EmbeddingResult {
  /** 成功处理的 chunk 数量 */
  successCount: number;
  /** 失败的 chunk 数量 */
  failCount: number;
  /** 失败详情（仅返回 chunkIndex 和错误摘要，不包含完整内容以免日志太大） */
  errors: { chunkIndex: number; reason: string }[];
  /** 嵌入的总耗时（毫秒） */
  durationMs: number;
}

export interface EmbeddingOptions {
  /** 并发数：同时调用 generateEmbedding 的最大数量（默认 2） */
  concurrency?: number;
  /**
   * 是否覆盖已有向量。
   * - false（默认）：跳过已经有 embedding 的 chunk
   * - true：无论是否有 embedding，全部重新生成
   */
  force?: boolean;
  /**
   * 只处理这个版本的 chunk。更新文档时新版本与旧版本并存，
   * 不指定就会把旧版本也一起处理（force 时尤其浪费）。
   */
  targetVersion?: number;
}

// ========== Service ==========

/**
 * RagEmbeddingService — 文档块向量化服务
 *
 * ## 职责
 * 遍历指定文档的所有 DocumentChunk，调用 AiService.generateEmbedding()
 * 将文本转为 1024 维向量（bge-m3 模型），存入 pgvector 的 embedding 列。
 *
 * ## 为什么需要这个服务？
 * RAG（检索增强生成）的核心是"先检索后生成"。
 * 检索阶段需要把用户问题转成向量，然后和文档向量的相似度搜索。
 * 所以文档在上传/更新时必须先向量化，否则检索时找不到。
 *
 * ## 架构位置
 * rag-sync.service.ts (uploadFile)  ──→  RagChunkService (切片)
 *                                         └──→  RagEmbeddingService (向量化) ←── 你在这里
 *                                                  └──→  AiService.generateEmbedding()
 *                                                           └──→  Ollama bge-m3 (1024维)
 *
 * ## 为什么用 raw SQL 而不是 Prisma？
 * DocumentChunk.embedding 是 Unsupported("vector(1024)") 类型，
 * Prisma 不直接支持 vector 类型的写入。
 * 所以必须用 $executeRawUnsafe 执行原生 SQL，把向量数组转成 PostgreSQL vector 格式。
 *
 * 参考：intent-classifier.ts 第 149-157 行用的就是同样的模式。
 *
 * ## 错误隔离策略
 * 每个 chunk 的向量化是独立的。
 * 如果某个 chunk 的 AI 调用失败（比如 Ollama 暂时不可用），
 * 不会影响其他 chunk，也不会回滚。
 * 失败的 chunk 可以通过 reindex 重新处理。
 *
 * ## 你需要做的事（TODO）
 * 在 embedChunk() 方法中调用 this.aiService.generateEmbedding(content)。
 * 调用方式和 intent-classifier.ts 第 132 行完全一样。
 *
 * @example
 * const ragEmbeddingService = new RagEmbeddingService(prisma, aiService);
 * const result = await ragEmbeddingService.embedDocument('doc-123');
 * // → { successCount: 12, failCount: 0, errors: [], durationMs: 3456 }
 */
@Injectable()
export class RagEmbeddingService {
  private readonly logger = new Logger(RagEmbeddingService.name);

  // 默认并发数：2
  // 为什么是 2 不是 10？因为 generateEmbedding 调用 Ollama API，
  // Ollama 的 bge-m3 模型在普通硬件上单次推理 ~200-500ms，
  // 并发太高会导致 Ollama 过载甚至 OOM。
  // 如果服务器性能好（比如有 GPU），可以调高到 4 或 8。
  private readonly DEFAULT_CONCURRENCY = 2;

  constructor(
    private readonly prisma: PrismaService,
    private readonly aiService: AiService,
    private readonly meilisearchService: MeilisearchService,
  ) {}

  /**
   * 为指定文档的所有 chunk 生成向量。
   *
   * @param documentId  KnowledgeDocument 的 ID
   * @param options      可选配置（并发数、是否强制覆盖）
   * @returns            EmbeddingResult 包含成功/失败统计
   *
   * ## 流程
   * 1. 查数据库获取文档的所有 chunk（只查没有 embedding 的，除非 force=true）
   * 2. 如果没有需要处理的 chunk，直接返回
   * 3. 用并发控制逐个调用 generateEmbedding
   * 4. 每次调用成功后立即更新数据库（不要攒一批再更新，避免成功了一半断电丢失）
   * 5. 记录失败但不中断整体流程
   */
  async embedDocument(
    documentId: string,
    options?: EmbeddingOptions,
  ): Promise<EmbeddingResult> {
    const startTime = Date.now();
    const force = options?.force ?? false;
    const concurrency = options?.concurrency ?? this.DEFAULT_CONCURRENCY;

    // ---------- 第一步：查询需要处理的 chunks ----------

    // 为什么用 raw SQL 而不是 Prisma？
    // DocumentChunk.embedding 是 Unsupported("vector(1024)") 类型，
    // Prisma 不允许在 findMany 的 where 里使用 Unsupported 列。
    // 所以必须用 $queryRawUnsafe 来查询（因为我们是动态拼接 SQL 字符串）。
    // $queryRaw 只接受模板字面量标签，不接受普通字符串变量。
    //
    // 参考 intent-classifier.ts 第 149-157 行使用 $executeRawUnsafe 的模式。
    // 指定 targetVersion 时只处理这一版：旧版本的 chunk 已经向量化过，
    // 不能被这次更新重复处理（force=true 时尤其重要）。
    const targetVersion = options?.targetVersion;
    const versionClause =
      targetVersion != null ? ` AND document_version = $2` : '';
    const sql = force
      ? `SELECT id, chunk_index, content, document_version, section_id, section_index, heading_path FROM document_chunks WHERE document_id = $1${versionClause} ORDER BY chunk_index ASC`
      : `SELECT id, chunk_index, content, document_version, section_id, section_index, heading_path FROM document_chunks WHERE document_id = $1 AND embedding IS NULL${versionClause} ORDER BY chunk_index ASC`;
    const sqlParams: unknown[] =
      targetVersion != null ? [documentId, targetVersion] : [documentId];

    const chunks = await this.prisma.$queryRawUnsafe<
      {
        id: string;
        chunk_index: number;
        content: string;
        document_version: number;
        section_id: string | null;
        section_index: number | null;
        heading_path: string | null;
      }[]
    >(sql, ...sqlParams);

    if (chunks.length === 0) {
      this.logger.log(
        `embedDocument(${documentId}): no chunks need embedding ` +
          `(force=${force})`,
      );
      return {
        successCount: 0,
        failCount: 0,
        errors: [],
        durationMs: Date.now() - startTime,
      };
    }

    this.logger.log(
      `embedDocument(${documentId}): embedding ${chunks.length} chunks ` +
        `(concurrency=${concurrency}, force=${force})`,
    );

    // ---------- 第二步：查询文档元数据（用于 ES 索引） ----------
    // 需要文档的 title、domain、docId、keywords、priority、contentType、locale
    // 以便在向量化完成后同步索引到 Elasticsearch。
    const document = await this.loadDocumentForIndexing(documentId);

    if (!document) {
      this.logger.warn(
        `embedDocument(${documentId}): document not found, skipping ES indexing`,
      );
    }

    // ---------- 第三步：并发控制处理所有 chunks ----------

    const result: EmbeddingResult = {
      successCount: 0,
      failCount: 0,
      errors: [],
      durationMs: 0,
    };

    // 把 raw SQL 返回的字段映射成 camelCase（PostgreSQL 返回的是 snake_case）
    const chunksMapped = chunks.map((c) => ({
      id: c.id,
      chunkIndex: c.chunk_index,
      content: c.content,
      documentVersion: c.document_version,
      sectionId: c.section_id,
      sectionIndex: c.section_index,
      headingPath: c.heading_path,
    }));

    // 用 p-limit 做并发控制（已存在于项目依赖中）
    // 原理：p-limit 创建一个限制器，每次调用 limit(() => task) 最多允许 concurrency 个同时执行
    // 比手写 Promise.race + findIndex 更简洁、更安全
    const limit = pLimit(concurrency);

    const tasks = chunksMapped.map((chunk) =>
      limit(() => this.embedSingleChunk(chunk, result, document)),
    );

    await Promise.all(tasks);

    result.durationMs = Date.now() - startTime;

    this.logger.log(
      `embedDocument(${documentId}): done — ` +
        `${result.successCount} success, ${result.failCount} failed ` +
        `in ${result.durationMs}ms`,
    );

    return result;
  }

  /**
   * 按版本补齐 Meili 索引（含跨版本复用、未重嵌的 chunk）。
   *
   * `embedDocument(force=false)` 只处理 `embedding IS NULL` 的行，复用的
   * chunk 不会经过 `embedSingleChunk`，也就不会写 Meili。入库 job 在向量化后
   * 调用本方法，把所有“已有向量”的 chunk 幂等 upsert 一遍。
   *
   * 失败必须抛：否则 job 会标 embedded/indexed，而 BM25 层永远缺这批内容。
   */
  async indexVersionChunks(
    documentId: string,
    documentVersion: number,
    options?: { isActiveVersion?: boolean },
  ): Promise<number> {
    const chunks = await this.prisma.$queryRawUnsafe<
      {
        id: string;
        chunk_index: number;
        content: string;
        document_version: number;
        section_id: string | null;
        section_index: number | null;
        heading_path: string | null;
      }[]
    >(
      `SELECT id, chunk_index, content, document_version, section_id, section_index, heading_path
         FROM document_chunks
        WHERE document_id = $1 AND document_version = $2 AND embedding IS NOT NULL
        ORDER BY chunk_index ASC`,
      documentId,
      documentVersion,
    );
    if (chunks.length === 0) return 0;

    const document = await this.loadDocumentForIndexing(documentId);
    if (!document) {
      this.logger.warn(
        `indexVersionChunks(${documentId} v${documentVersion}): document not found, skip`,
      );
      return 0;
    }

    for (const chunk of chunks) {
      await this.meilisearchService.indexChunk({
        chunkId: chunk.id,
        chunkIndex: chunk.chunk_index,
        content: chunk.content,
        documentId: document.id,
        title: document.title,
        domain: document.domain,
        docId: document.docId,
        keywords: this.mergeKeywords(document.keywords, document.autoKeywords),
        priority: document.priority,
        contentType: document.contentType,
        locale: document.locale,
        isActive: document.isActive,
        sectionId: chunk.section_id,
        sectionIndex: chunk.section_index,
        headingPath: chunk.heading_path,
        documentVersion: chunk.document_version,
        // 入库 job 用默认 false（等激活统一翻）；对账补写的是已经 active 的
        // 版本，必须传 true，否则会把原本可检索的条目翻成不可见。
        isActiveVersion: options?.isActiveVersion ?? false,
      });
    }

    this.logger.log(
      `indexVersionChunks(${documentId} v${documentVersion}): ${chunks.length} chunks indexed`,
    );
    return chunks.length;
  }

  /**
   * 按版本重写 section 摘要索引（不生成摘要，只 upsert 已有摘要的章节）。
   *
   * 供索引对账补写缺失条目使用：summarizeDocumentSections 会跑 LLM，
   * 对账不该有模型开销。没有摘要的 section 跳过，由调用方报告数量。
   *
   * 失败必须抛：对账失败要可观测，不能假装一致。
   */
  async indexVersionSections(
    documentId: string,
    documentVersion: number,
    options?: { isActiveVersion?: boolean },
  ): Promise<number> {
    const rows = await this.prisma.$queryRawUnsafe<
      {
        id: string;
        section_index: number;
        heading_path: string;
        title: string;
        summary: string;
      }[]
    >(
      `SELECT id, section_index, heading_path, title, summary
         FROM document_sections
        WHERE document_id = $1 AND document_version = $2 AND summary IS NOT NULL
        ORDER BY section_index ASC`,
      documentId,
      documentVersion,
    );
    if (rows.length === 0) return 0;

    const document = await this.loadDocumentForIndexing(documentId);
    if (!document) {
      this.logger.warn(
        `indexVersionSections(${documentId} v${documentVersion}): document not found, skip`,
      );
      return 0;
    }

    const keywords = this.mergeKeywords(
      document.keywords,
      document.autoKeywords,
    );
    await this.meilisearchService.indexSections(
      rows.map((row) => ({
        sectionId: row.id,
        documentId,
        documentVersion,
        sectionIndex: row.section_index,
        headingPath: row.heading_path,
        title: row.title,
        summary: row.summary,
        keywords,
        domain: document.domain,
        docId: document.docId,
        priority: document.priority,
        contentType: document.contentType,
        locale: document.locale,
        isActive: document.isActive,
        isActiveVersion: options?.isActiveVersion ?? false,
      })),
    );

    this.logger.log(
      `indexVersionSections(${documentId} v${documentVersion}): ${rows.length} sections indexed`,
    );
    return rows.length;
  }

  /** 索引所需的文档元数据；embedDocument 与补索引共用同一份字段选择。 */
  private async loadDocumentForIndexing(documentId: string) {
    return this.prisma.knowledgeDocument.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        title: true,
        domain: true,
        docId: true,
        keywords: true,
        autoKeywords: true,
        priority: true,
        contentType: true,
        locale: true,
        isActive: true,
      },
    });
  }

  /**
   * 处理单个 chunk 的向量化 + ES 索引。
   * 包在 try/catch 里，失败只影响这一个 chunk。
   *
   * 为什么在同一个方法里做向量化和 ES 索引？
   *   1. 向量化成功后立即索引到 ES，保持数据一致性
   *   2. ES 索引失败不影响向量化结果（降级策略）
   *   3. 避免额外的遍历开销
   *
   * @param chunk    当前处理的 chunk
   * @param result   累加器，用来记录成功/失败
   * @param document 文档元数据（用于 ES 索引）
   */
  private async embedSingleChunk(
    chunk: {
      id: string;
      chunkIndex: number;
      content: string;
      documentVersion: number;
      sectionId: string | null;
      sectionIndex: number | null;
      headingPath: string | null;
    },
    result: EmbeddingResult,
    document?: {
      id: string;
      title: string;
      domain: string;
      docId: string;
      keywords: string[];
      autoKeywords: string[];
      priority: string;
      contentType: string;
      locale: string;
      isActive: boolean;
    } | null,
  ): Promise<void> {
    try {
      // 向量输入显式带上 headingPath：同一正文出现在不同章节下语义不同，
      // 标题是区分它们的唯一线索。不含文档 title —— 改标题不该让全库向量失效。
      const embeddingInput = chunk.headingPath
        ? `${chunk.headingPath}\n${chunk.content}`
        : chunk.content;
      // 调用 AiService.generateEmbedding() 将文本转为 1024 维向量
      // 参考 intent-classifier.ts 第 132 行同样的用法
      const vec = await this.aiService.generateEmbedding(embeddingInput, {
        task: 'retrieval.passage',
      });

      if (!vec || vec.length === 0) {
        this.logger.warn(
          `Chunk ${chunk.chunkIndex}: generateEmbedding returned null`,
        );
        result.failCount++;
        result.errors.push({
          chunkIndex: chunk.chunkIndex,
          reason: 'generateEmbedding returned null (AI service unavailable)',
        });
        return;
      }

      // 将向量数组转成 pgvector SQL 格式：方括号包起来的逗号分隔数字
      // 参考 intent-classifier.ts 第 143 行同样的格式
      const vectorStr = `[${vec.join(',')}]`;

      // ---------- 先同步索引到 Meilisearch ----------
      // 顺序很关键：embedDocument({ force: false }) 只处理 embedding IS NULL 的 chunk。
      // 如果先写向量再写 Meili，Meili 一失败，这条 chunk 下次就不再进入处理集，
      // 索引永久缺失。先写 Meili：失败时向量还没落库，重试会整条重做
      // （addDocuments 按 chunkId 是幂等 upsert）。
      if (document) {
        await this.meilisearchService.indexChunk({
          chunkId: chunk.id,
          chunkIndex: chunk.chunkIndex,
          content: chunk.content,
          documentId: document.id,
          title: document.title,
          domain: document.domain,
          docId: document.docId,
          // 有效关键词 = frontmatter/人工 keywords ∪ 自动生效的 autoKeywords
          keywords: this.mergeKeywords(
            document.keywords,
            document.autoKeywords,
          ),
          priority: document.priority,
          contentType: document.contentType,
          locale: document.locale,
          isActive: document.isActive,
          sectionId: chunk.sectionId,
          sectionIndex: chunk.sectionIndex,
          headingPath: chunk.headingPath,
          documentVersion: chunk.documentVersion,
          // 暂存期不可见：新版本要等 KbVersionService 过门、切换 activeVersion
          // 之后才翻转成 true。在此之前检索只返回旧版本。
          isActiveVersion: false,
        });
      }

      // 写入 pgvector 的 embedding 列
      // 必须用 $executeRawUnsafe 因为 Prisma 不支持 Unsupported("vector(1024)") 类型
      // 参考 intent-classifier.ts 第 149-157 行同样的模式
      await this.prisma.$executeRawUnsafe(
        `UPDATE document_chunks SET embedding = $1::vector WHERE id = $2`,
        vectorStr,
        chunk.id,
      );

      result.successCount++;
    } catch (error) {
      // 单个 chunk 失败：记录错误，不抛异常
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to embed chunk ${chunk.chunkIndex}: ${message}`,
      );
      result.failCount++;
      result.errors.push({
        chunkIndex: chunk.chunkIndex,
        reason: message,
      });
    }
  }

  // ===========================================================================
  // 章节摘要（broad 文档模式的召回单元）
  // ===========================================================================

  /**
   * 为某一版文档的全部 section 生成摘要与摘要向量。
   *
   * 设计要点：
   *   - 每文档一次 LLM 批量调用，按 sectionIndex 返回摘要；
   *   - 单节缺失/解析失败 → extractive 兜底，不让整批失败；
   *   - summaryHash 相同且向量已存在 → 直接复用，重复任务不重复计费；
   *   - 写回用条件更新，重复投递不会覆盖已经完成的结果；
   *   - 摘要生成/Llm/向量失败都不抛错；只有 section 索引写入失败会抛，
   *     让 job 重试以补齐索引（否则该版本会「chunk 有、section 缺」）。
   */
  async summarizeDocumentSections(
    documentId: string,
    documentVersion: number,
  ): Promise<SectionSummaryResult> {
    const startedAt = Date.now();
    const result: SectionSummaryResult = {
      total: 0,
      reused: 0,
      generated: 0,
      extractive: 0,
      embeddingFailures: 0,
      durationMs: 0,
    };

    const rows = await this.prisma.$queryRawUnsafe<SectionSummaryRow[]>(
      `SELECT id, section_index, heading_path, title, content, content_hash,
              summary, summary_hash,
              (summary_embedding IS NOT NULL) AS has_embedding
         FROM document_sections
        WHERE document_id = $1 AND document_version = $2
        ORDER BY section_index ASC`,
      documentId,
      documentVersion,
    );

    result.total = rows.length;
    if (rows.length === 0) {
      result.durationMs = Date.now() - startedAt;
      return result;
    }

    // 先算全部新 hash：即使复用也要用它判断摘要是否过期。
    const hashes = new Map<string, string>();
    const pending = rows.filter((row) => {
      const newHash = this.sectionSummaryHash(row);
      hashes.set(row.id, newHash);
      if (!row.summary || !row.has_embedding) return true;
      return row.summary_hash !== newHash;
    });
    result.reused = rows.length - pending.length;

    // 最终摘要：复用行直接用库里的值，新生成的在循环里覆盖。
    const finalSummaries = new Map<string, string>();
    for (const row of rows) {
      if (row.summary) finalSummaries.set(row.id, row.summary);
    }

    if (pending.length > 0) {
      // 只有「摘要缺失或内容变了」的章节才需要调模型；
      // 仅缺向量的章节直接复用已存摘要。
      const needSummary = pending.filter(
        (row) => !row.summary || row.summary_hash !== hashes.get(row.id),
      );
      const llmSummaries = await this.generateSectionSummaries(needSummary);

      const limit = pLimit(this.DEFAULT_CONCURRENCY);
      await Promise.all(
        pending.map((row) =>
          limit(async () => {
            const newHash = hashes.get(row.id) as string;
            let summary = row.summary ?? '';

            if (!summary || row.summary_hash !== newHash) {
              const fromLlm = llmSummaries.get(row.section_index);
              if (fromLlm) {
                summary = fromLlm;
              } else {
                summary = buildExtractiveSummary({
                  headingPath: row.heading_path,
                  content: row.content,
                });
                result.extractive += 1;
              }

              try {
                await this.prisma.$executeRawUnsafe(
                  `UPDATE document_sections
                      SET summary = $1, summary_hash = $2
                    WHERE id = $3
                      AND (summary_hash IS DISTINCT FROM $2 OR summary IS NULL)`,
                  summary,
                  newHash,
                  row.id,
                );
                result.generated += 1;
              } catch (error) {
                const message =
                  error instanceof Error ? error.message : 'Unknown error';
                this.logger.error(
                  `Failed to persist summary for section ${row.id}: ${message}`,
                );
                return;
              }
            }

            finalSummaries.set(row.id, summary);

            // 向量按最终摘要生成；只有「没向量」或「摘要变了」才重算。
            if (row.has_embedding && row.summary_hash === newHash) return;

            try {
              const vec = await this.aiService.generateEmbedding(
                `${row.heading_path}\n${summary}`,
                { task: 'retrieval.passage' },
              );
              if (!vec || vec.length === 0) {
                throw new Error('generateEmbedding returned null');
              }
              await this.prisma.$executeRawUnsafe(
                `UPDATE document_sections
                    SET summary_embedding = $1::vector
                  WHERE id = $2 AND summary_hash = $3`,
                `[${vec.join(',')}]`,
                row.id,
                newHash,
              );
            } catch (error) {
              const message =
                error instanceof Error ? error.message : 'Unknown error';
              result.embeddingFailures += 1;
              this.logger.warn(
                `Failed to embed section summary ${row.id}: ${message}`,
              );
            }
          }),
        ),
      );
    }

    // 即使本轮全部复用也要重写 section 索引：上一次 Meili 写入失败后，
    // 重试会走到这里（摘要已存在），不重写就永远补不上。
    // 这一步失败必须抛：让入库 job 重试，避免「chunk 索引有、section 索引缺」。
    await this.indexSectionDocuments(
      documentId,
      documentVersion,
      rows,
      finalSummaries,
    );

    result.durationMs = Date.now() - startedAt;
    this.logger.log(
      `summarizeDocumentSections(${documentId} v${documentVersion}): ` +
        `${result.generated} generated (${result.extractive} extractive), ` +
        `${result.reused} reused, ${result.embeddingFailures} embed failures ` +
        `in ${result.durationMs}ms`,
    );
    return result;
  }

  /** 把该版本全部 section（含摘要）写入 Meili section 索引。 */
  private async indexSectionDocuments(
    documentId: string,
    documentVersion: number,
    rows: SectionSummaryRow[],
    summaries: Map<string, string>,
  ): Promise<void> {
    const document = await this.prisma.knowledgeDocument.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        title: true,
        domain: true,
        docId: true,
        keywords: true,
        autoKeywords: true,
        priority: true,
        contentType: true,
        locale: true,
        isActive: true,
      },
    });
    if (!document) {
      this.logger.warn(
        `indexSectionDocuments(${documentId}): document not found, skip section index`,
      );
      return;
    }

    const keywords = this.mergeKeywords(
      document.keywords,
      document.autoKeywords,
    );
    const sections = rows
      .map((row) => {
        const summary = summaries.get(row.id) ?? row.summary;
        if (!summary) return null;
        return {
          sectionId: row.id,
          documentId,
          documentVersion,
          sectionIndex: row.section_index,
          headingPath: row.heading_path,
          title: row.title,
          summary,
          keywords,
          domain: document.domain,
          docId: document.docId,
          priority: document.priority,
          contentType: document.contentType,
          locale: document.locale,
          isActive: document.isActive,
          // 与 chunk 一致：新版本等激活时统一翻 true
          isActiveVersion: false,
        };
      })
      .filter(
        (section): section is NonNullable<typeof section> => section !== null,
      );

    await this.meilisearchService.indexSections(sections);
  }

  /** 有效关键词 = 人工 keywords ∪ autoKeywords，按小写去重、保留先出现的拼写。 */
  private mergeKeywords(keywords: string[], autoKeywords: string[]): string[] {
    const merged = new Map<string, string>();
    for (const keyword of [...keywords, ...autoKeywords]) {
      const key = keyword.toLowerCase();
      if (!merged.has(key)) merged.set(key, keyword);
    }
    return Array.from(merged.values());
  }

  /** sha256(headingPath + contentHash)；历史行缺 contentHash 时退回正文哈希。 */
  private sectionSummaryHash(row: {
    heading_path: string;
    content: string;
    content_hash: string | null;
  }): string {
    const contentHash =
      row.content_hash ??
      createHash('sha256').update(row.content).digest('hex');
    return createHash('sha256')
      .update(`${row.heading_path}${contentHash}`)
      .digest('hex');
  }

  /**
   * 每文档一次批量摘要调用。返回 sectionIndex → summary；
   * 失败、超时、输出不是 JSON 时返回空 Map，调用方逐节回退 extractive。
   */
  private async generateSectionSummaries(
    rows: SectionSummaryRow[],
  ): Promise<Map<number, string>> {
    const summaries = new Map<number, string>();
    if (rows.length === 0) return summaries;

    const blocks = rows.map((row) => {
      const content =
        row.content.length > 800
          ? `${row.content.slice(0, 800)}…`
          : row.content;
      return `[sectionIndex=${row.section_index}] ${row.heading_path}\n${content}`;
    });

    const prompt = [
      '你是知识库整理助手。为下面每个章节各写 1–3 句摘要，',
      '保留规则、数字、处罚与流程的关键信息，不要编造正文没有的内容。',
      '摘要使用与章节正文相同的语言。',
      '只输出 JSON 数组，元素形如 {"sectionIndex": 0, "summary": "..."}，不要输出其他文字。',
      '',
      blocks.join('\n\n'),
    ].join('\n');

    try {
      const raw = await this.aiService.generateText(prompt, {
        temperature: 0.2,
        maxOutputTokens: 2000,
      });
      if (!raw) return summaries;

      const match = raw.match(/\[[\s\S]*\]/);
      if (!match) return summaries;
      const parsed = JSON.parse(match[0]) as Array<{
        sectionIndex?: unknown;
        summary?: unknown;
      }>;
      for (const item of parsed) {
        if (
          typeof item?.sectionIndex === 'number' &&
          typeof item?.summary === 'string' &&
          item.summary.trim()
        ) {
          summaries.set(item.sectionIndex, item.summary.trim());
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `Section summary LLM failed, falling back to extractive: ${message}`,
      );
    }

    return summaries;
  }

  /**
   * 检查文档的向量化状态。
   * 用于前端显示"3/12 chunks 已向量化"。
   *
   * @param documentId KnowledgeDocument 的 ID
   * @returns { total: number; embedded: number; pending: number }
   */
  async getEmbeddingStatus(documentId: string): Promise<{
    total: number;
    embedded: number;
    pending: number;
  }> {
    // 总数用 Prisma 查（不涉及 Unsupported 类型）
    const total = await this.prisma.documentChunk.count({
      where: { documentId },
    });

    // 有 embedding 的数量必须用 raw SQL，因为 embedding 是 Unsupported 类型
    const result = await this.prisma.$queryRaw<
      { count: bigint }[]
    >`SELECT COUNT(*)::bigint as count FROM document_chunks WHERE document_id = ${documentId} AND embedding IS NOT NULL`;

    const embeddedCount = Number(result[0]?.count ?? 0);

    return {
      total,
      embedded: embeddedCount,
      pending: total - embeddedCount,
    };
  }
}
