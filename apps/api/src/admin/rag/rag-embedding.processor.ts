import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Logger } from '@nestjs/common';
import { RagEmbeddingService } from './rag-embedding.service';
import { RagIndexReconcileService } from './rag-index-reconcile.service';
import { RAG_EMBEDDING_QUEUE } from './rag-embedding-queue.constants';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { KbVersionService } from '@api/client/ai-customer/knowledge/kb-version.service';
import { KnowledgeFactService } from './knowledge-fact.service';

/**
 * Rag Embedding Job 数据类型
 *
 * 每个 job 对应一篇文档的所有 chunk 向量化任务。
 * 为什么按文档聚合而不是每个 chunk 一个 job？
 *   1. 知识库上传频次低，不需要极端并行
 *   2. RagEmbeddingService.embedDocument() 内部已有 p-limit(2) 并发控制
 *   3. 减少 Redis 中 job 数量，降低管理开销
 */
export interface RagEmbeddingJobData {
  /** KnowledgeDocument 的 ID */
  documentId: string;
  /**
   * 是否强制覆盖已有向量。
   * - false（默认）：只处理 embedding IS NULL 的 chunk
   * - true：所有 chunk 重新生成
   */
  force?: boolean;
  /**
   * 本次要处理的文档版本。更新文档时新版本追加写入、旧版本保留，
   * 只给这一版做向量化与索引。
   */
  targetVersion?: number;
  /** 发布来源，决定发布事件是否触发候选生成；缺省 upload */
  trigger?: 'upload' | 'reindex' | 'manual' | 'rollback' | 'create';
}

/**
 * RagEmbeddingProcessor — BullMQ Worker，处理知识库文档 chunk 向量化任务
 *
 * 🏪 餐厅类比：化验室工作人员（专门处理知识库文档的化验）
 * ═══════════════════════════════════════════════════════════════
 *
 * 【为什么需要这个队列？】
 * 之前的问题：管理后台上传大文档时，embedDocument() 同步等待
 * 200 个 chunk × 300ms = 60 秒 > 30 秒（API 网关超时）
 *
 * 【队列怎么解决？】
 * 1. 服务员（RagSyncService）不再亲自跑化验室，
 *    而是把化验单贴在窗口上（queue.add()）
 * 2. 化验室工作人员（RagEmbeddingProcessor）一次只处理 2 篇文档（concurrency:2）
 * 3. 服务员贴完单子就可以回去接待客人了（API 立即返回）
 * 4. 每篇文档内部的 chunk 用 p-limit(2) 控制并发
 *
 * 【concurrency: 2 的含义】
 * 同时只处理 2 篇文档的向量化，避免 Ollama 被太多请求打爆。
 * 每篇文档内部还有 p-limit(2)，所以实际 Ollama 并发 = 2 × 2 = 4。
 *
 * 【数据生命周期】
 * 1. queue.add() → Redis LPUSH
 * 2. Worker 空闲 → Redis RPOP
 * 3. process() 执行中 → Job 状态变为 "active"
 * 4. process() 返回 → BullMQ 自动删除 Redis 中的 job 数据
 * 5. 如果失败 → 自动重试（默认最多 3 次）
 */
@Processor(RAG_EMBEDDING_QUEUE, {
  concurrency: 2, // 同时只处理 2 篇文档，保护 Ollama 不被打爆
})
export class RagEmbeddingProcessor extends WorkerHost {
  private readonly logger = new Logger(RagEmbeddingProcessor.name);

  constructor(
    private readonly ragEmbeddingService: RagEmbeddingService,
    private readonly prisma: PrismaService,
    private readonly kbVersionService: KbVersionService,
    private readonly ragIndexReconcileService: RagIndexReconcileService,
    private readonly knowledgeFactService: KnowledgeFactService,
  ) {
    super();
  }

  /**
   * 处理单个文档的 chunk 向量化任务
   *
   * 🏪 餐厅类比：化验室工作人员处理一篇文档的化验
   * ────────────────────────────────────────────────────────────
   * 1. 从窗口取下一张化验单（Job），上面写着文档 ID
   * 2. 去档案室找出这篇文档的所有 chunk（数据库查询）
   * 3. 逐个送进 bge-m3 化验仪器（generateEmbedding）
   * 4. 每个 chunk 化验完立即登记结果（UPDATE embedding 列）
   * 5. 全部完成 → 状态先记 embedded，过门激活成功后才记 indexed
   * 6. BullMQ 自动从窗口撕掉这张化验单
   */
  async process(job: Job<RagEmbeddingJobData, any, string>): Promise<void> {
    const { documentId, force, targetVersion } = job.data;

    // 开头先核对文档：已删或已不存在时任务 no-op。
    // 回收站里的文档不能因为一个迟到的队列任务被重新索引/激活。
    const doc = await this.prisma.knowledgeDocument.findUnique({
      where: { id: documentId },
      select: { deletedAt: true, version: true },
    });
    if (!doc || doc.deletedAt) {
      this.logger.warn(
        `[Job ${job.id}] document ${documentId} ` +
          `${doc ? 'is deleted' : 'does not exist'}; skip embedding`,
      );
      return;
    }

    this.logger.log(
      `[Job ${job.id}] Processing embedding for document ${documentId}` +
        (force ? ' (force)' : ''),
    );

    // 委托给 RagEmbeddingService 执行实际的向量化逻辑
    // 这样核心逻辑可测试、可复用（比如直接调用 embedDocument 做同步处理）
    const result = await this.ragEmbeddingService.embedDocument(documentId, {
      force,
      targetVersion,
    });

    this.logger.log(
      `[Job ${job.id}] Document ${documentId} embedding done: ` +
        `${result.successCount} success, ${result.failCount} failed` +
        ` in ${result.durationMs}ms`,
    );

    // 有 chunk 失败 → 不标记 embedded/indexed，抛异常交给 BullMQ 重试。
    // 重试是幂等的：embedDocument(force=false) 只处理 embedding IS NULL 的 chunk，
    // 已成功的不会重算，只补缺口。失败原因由 onFailed 在最后一次尝试落库。
    if (result.failCount > 0) {
      const attempts = job.opts.attempts ?? 1; // 队列默认 3 次
      const attempt = job.attemptsMade + 1; // 当前是第几次

      this.logger.warn(
        `[Job ${job.id}] ${result.failCount} chunks failed for document ${documentId} ` +
          `(attempt ${attempt}/${attempts}): ` +
          result.errors
            .map((e) => `chunk[${e.chunkIndex}]: ${e.reason}`)
            .join('; '),
      );

      throw new Error(
        `${result.failCount} chunk(s) failed embedding for ${documentId}`,
      );
    }

    // ---------- 复用行补索引 ----------
    // embedDocument(force=false) 只处理 embedding IS NULL 的 chunk；
    // 跨版本复用的 chunk 不会经过 embedSingleChunk，不在这里补一遍就永远
    // 不进 Meili（BM25 层缺内容，向量层却有——两层结论互相矛盾）。
    // 失败必须抛：交给 BullMQ 重试，避免「状态 indexed、索引不完整」。
    const indexVersion = targetVersion ?? doc.version;
    if (indexVersion != null) {
      const indexedCount = await this.ragEmbeddingService.indexVersionChunks(
        documentId,
        indexVersion,
      );
      this.logger.log(
        `[Job ${job.id}] Document ${documentId} v${indexVersion}: ` +
          `${indexedCount} chunks re-indexed into Meilisearch`,
      );
    }

    // ---------- 章节摘要 ----------
    // 排在 chunk 向量化之后、激活之前：broad 模式依赖摘要召回，
    // 激活后再补摘要会留下「新版本已对外、摘要还没生成」的窗口。
    // 摘要是 best-effort：内部已回退 extractive，不抛错、不影响激进门禁。
    const summaryVersion = targetVersion ?? doc.version;
    if (summaryVersion != null) {
      const summaryResult =
        await this.ragEmbeddingService.summarizeDocumentSections(
          documentId,
          summaryVersion,
        );
      this.logger.log(
        `[Job ${job.id}] Document ${documentId} section summaries (v${summaryVersion}): ` +
          `${summaryResult.generated} generated, ${summaryResult.reused} reused`,
      );
    }

    // ---------- 结构化事实集 ----------
    // 排在激活之前：激活时版本事实集必须已固化（ready），否则运行时读到无事实。
    // 抽取失败只记录 failed，不抛错、不阻断文档激活：运行时只读取 ready 事实集，
    // failed/pending 视作无事实走既有降级；可由管理端/回填重试。
    const factVersion = targetVersion ?? doc.version;
    if (factVersion != null) {
      try {
        const factOutcome =
          await this.knowledgeFactService.extractForVersion(
            documentId,
            factVersion,
          );
        this.logger.log(
          `[Job ${job.id}] Document ${documentId} fact set (v${factVersion}): ` +
            `${factOutcome.status}` +
            (factOutcome.reused ? ' (reused)' : '') +
            `, ${factOutcome.factCount} facts` +
            (factOutcome.error ? `, reason: ${factOutcome.error}` : ''),
        );
      } catch (factError) {
        const message =
          factError instanceof Error ? factError.message : 'Unknown error';
        this.logger.warn(
          `[Job ${job.id}] Fact extraction errored for ${documentId} ` +
            `v${factVersion}: ${message}`,
        );
      }
    }

    // 全部 chunk 向量化并写入索引完成，但还没过门切换 → 只能写 embedded。
    // 提前写 indexed 会让页面显示"已完成"，而对外仍是旧版本。
    await this.setProcessStatus(documentId, 'embedded');

    // ---------- 过门切换 ----------
    // 到这里说明这一版的 chunk 全部向量化并索引成功了，
    // 可以尝试把对外版本切过去。切不动不算任务失败——旧版本继续服务，
    // 由人工在后台处理（这与"任务重试"是两件事，不该让 BullMQ 重跑整个向量化）。
    // targetVersion 缺省时回退到文档当前版本：reindex / updateContent / 分步流程
    // 都不带这个字段，但它们同样会写出 isActiveVersion=false 的条目。
    // 不回退激活的话，这些路径产出的内容在 BM25 层永远不可见。
    const versionToActivate = targetVersion ?? doc.version;

    if (versionToActivate == null) return;

    try {
      const switchResult = await this.kbVersionService.activate(
        documentId,
        versionToActivate,
        { trigger: job.data.trigger ?? 'upload' },
      );

      if (!switchResult.switched) {
        // 门没放行：状态留在 embedded，并把原因写到文档上供后台排查。
        this.logger.error(
          `[Job ${job.id}] version switch skipped for ${documentId} ` +
            `v${versionToActivate}: ${switchResult.reason}`,
        );
        await this.markFailure(
          documentId,
          'activate',
          `版本切换未通过: ${switchResult.reason}`,
        );
        return;
      }

      // 激活成功才算真正完成：写 indexed 并清空失败字段。
      await this.markIndexed(documentId);
      this.logger.log(
        `[Job ${job.id}] Document ${documentId} status → indexed (v${versionToActivate})`,
      );

      // ---------- 激活后对账 ----------
      // 激活只是翻标记，不能发现「Meili 残留孤儿 / 缺条目」。这里 best-effort
      // 对账一次：失败只记 warning，不回退状态、不影响 activeVersion——
      // 对账是维护动作，不该把一条已经成功的入库任务判成失败并重跑向量化。
      try {
        const reconciled =
          await this.ragIndexReconcileService.reconcileDocument(documentId);
        this.logger.log(
          `[Job ${job.id}] Post-activate reconcile for ${documentId}: ` +
            `chunks -${reconciled.chunks.deleted} +${reconciled.chunks.added}, ` +
            `sections -${reconciled.sections.deleted} +${reconciled.sections.added}`,
        );
      } catch (reconcileError) {
        const message =
          reconcileError instanceof Error
            ? reconcileError.message
            : 'Unknown error';
        this.logger.warn(
          `[Job ${job.id}] Post-activate reconcile failed for ${documentId} ` +
            `(non-blocking): ${message}`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `[Job ${job.id}] version switch failed for ${documentId} ` +
          `v${versionToActivate}: ${message}`,
      );
      // 切换失败不抛：重跑向量化没有意义，留给人工/下一轮 reindex。
      await this.markFailure(documentId, 'activate', message);
    }
  }

  /** 状态写入：只动未删除的文档，回收站文档的迟到任务不会改状态。 */
  private async setProcessStatus(
    documentId: string,
    status: string,
  ): Promise<void> {
    try {
      await this.prisma.knowledgeDocument.updateMany({
        where: { id: documentId, deletedAt: null },
        data: { processStatus: status },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to set status ${status} for document ${documentId}: ${message}`,
      );
    }
  }

  /** 完成态：写 indexed 并清空失败字段（截断原因由 markFailure 负责）。 */
  private async markIndexed(documentId: string): Promise<void> {
    try {
      await this.prisma.knowledgeDocument.updateMany({
        where: { id: documentId, deletedAt: null },
        data: {
          processStatus: 'indexed',
          processError: null,
          processFailedAt: null,
          processFailedStage: null,
          processAttempts: 0,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to mark indexed for document ${documentId}: ${message}`,
      );
    }
  }

  /**
   * 持久化处理失败：阶段 + 截断原因（500 字符，不写堆栈/凭据）+ 时间 + 次数。
   * 只对未删除文档生效。
   */
  private async markFailure(
    documentId: string,
    stage: 'enqueue' | 'embedding' | 'activate',
    message: string,
  ): Promise<void> {
    try {
      await this.prisma.knowledgeDocument.updateMany({
        where: { id: documentId, deletedAt: null },
        data: {
          processError: message.slice(0, 500),
          processFailedAt: new Date(),
          processFailedStage: stage,
          processAttempts: { increment: 1 },
        },
      });
    } catch (error) {
      const inner = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to persist failure for document ${documentId}: ${inner}`,
      );
    }
  }

  /** 任务完成事件 */
  @OnWorkerEvent('completed')
  onCompleted(job: Job) {
    this.logger.log(
      `[Job ${job.id}] Rag embedding completed for document ${job.data?.documentId}`,
    );
  }

  /** 任务失败事件 */
  @OnWorkerEvent('failed')
  async onFailed(job: Job, error: Error) {
    const documentId = job.data?.documentId;
    this.logger.error(
      `[Job ${job.id}] Rag embedding failed for document ${documentId} ` +
        `(attempt ${job.attemptsMade}): ${error.message}`,
    );

    // 只记最后一次（重试全部用尽）的失败原因。
    // 中间尝试的失败不落库：下一轮可能就成功了，落库会让页面反复闪失败。
    const attempts = job.opts.attempts ?? 1;
    if (!documentId || job.attemptsMade < attempts) return;

    await this.markFailure(documentId, 'embedding', error.message);
  }
}
