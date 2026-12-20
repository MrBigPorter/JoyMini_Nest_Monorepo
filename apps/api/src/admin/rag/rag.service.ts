import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { UpdateRagDocDto } from './dto/update-rag-doc.dto';
import { QueryRagDocDto } from './dto/query-rag-doc.dto';
import { CreateRagDocDto } from '@api/admin/rag/dto/create-rag-doc.dto';
import { RagChunkService } from './rag-chunk.service';
import { RagEmbeddingService } from './rag-embedding.service';
import { RagQualityService } from './rag-quality.service';
import { MeilisearchService } from '@api/common/meilisearch/meilisearch.service';
import { RAG_EMBEDDING_QUEUE } from './rag-embedding-queue.constants';
import { enqueueDocumentProcessing } from './rag-enqueue.util';
import { KnowledgeDomainService } from './knowledge-domain.service';
import { writeDocumentSnapshot } from './knowledge-version.util';
import { DocumentPersistenceService } from './document-persistence.service';
import { sha256 } from '@api/common/crypto.util';
import { Prisma } from '@prisma/client';

/** 解析质量四项检查的单项快照（与 RagQualityService.check 的 checks 同形）。 */
export interface ParseCheckEntry {
  passed: boolean;
  detail?: string;
  rate?: number;
}

export type ParseChecksSnapshot = Record<
  'truncation' | 'retentionRate' | 'encoding' | 'emptyContent',
  ParseCheckEntry
>;

export const PARSE_CHECK_KEYS = [
  'truncation',
  'retentionRate',
  'encoding',
  'emptyContent',
] as const;

export interface QualityStats {
  total: number;
  needReview: number;
  flagged: number;
  byScore: {
    excellent: number;
    good: number;
    fair: number;
    suspicious: number;
  };
  /** 解析质量口径：通过/未通过只统计有明细快照的文档，其余如实标为未采集。 */
  parseQuality: {
    collected: number;
    passed: number;
    failed: number;
    notCollected: number;
  };
  /** 已复核文档数（复核版本=当前 version）。 */
  reviewed: number;
  /**
   * 有效性：从已完成评测运行（LIVE / EXTERNAL）的结果里采集，样本来自
   * 「有期望文档且有检索证据」的用例。没有可用样本时如实标未采集。
   */
  effectiveness: {
    status: 'pendingMetric' | 'collected';
    collected: boolean;
    note: string;
    runId?: string;
    runFinishedAt?: Date | null;
    sampleCount?: number;
    retrievalHits?: number;
    retrievalHitRate?: number | null;
    citationCorrect?: number;
    citationCorrectRate?: number | null;
  };
  recentFlags: Array<{
    documentId: string;
    title: string;
    score: number | null;
    flags: string | null;
    parsedAt: Date;
    reviewed: boolean;
    reviewedAt: Date | null;
    reviewedBy: string | null;
    reviewNote: string | null;
  }>;
  /**
   * 最近更新文档：不论有没有质量标记都列出来。
   * 更新正文后标记会被重算（多半清空），只按「有标记」筛会让刚改过的文档
   * 从页面上消失，正好错过该看新旧分块的时候。
   */
  recentUpdated: Array<{
    documentId: string;
    title: string;
    score: number | null;
    flags: string | null;
    /** 生效版本（正在对外服务） */
    activeVersion: number;
    /** 最新写入版本（可能尚未激活） */
    version: number;
    parseChecks: ParseChecksSnapshot | null;
    updatedAt: Date;
    reviewed: boolean;
    reviewedAt: Date | null;
    reviewedBy: string | null;
    reviewNote: string | null;
  }>;
}

@Injectable()
export class RagService {
  private readonly logger = new Logger(RagService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ragChunkService: RagChunkService,
    private readonly ragEmbeddingService: RagEmbeddingService,
    private readonly ragQualityService: RagQualityService,
    private readonly meilisearchService: MeilisearchService,
    private readonly knowledgeDomainService: KnowledgeDomainService,
    private readonly documentPersistence: DocumentPersistenceService,
    @InjectQueue(RAG_EMBEDDING_QUEUE)
    private readonly ragEmbeddingQueue: Queue,
    private readonly auditLog: AuditLogService,
  ) {}

  /** 直接建/改文档时也跑同一套解析质量检查，避免分数只在上传时更新。 */
  private qualityFields(
    content: string,
    fileSizeBytes?: number,
  ): {
    qualityScore: number;
    qualityFlags: string | null;
    parseChecks: Prisma.InputJsonValue;
  } {
    const result = this.ragQualityService.check(
      content,
      fileSizeBytes ?? Buffer.byteLength(content, 'utf8'),
    );
    return {
      qualityScore: result.overallScore,
      qualityFlags: result.flags.length > 0 ? result.flags.join(',') : null,
      // 明细快照随分数一起落库，页面才能展示四项检查而非只有一个总分。
      parseChecks: result.checks as unknown as Prisma.InputJsonValue,
    };
  }

  /**
   * 入库切分入口：章节索引开关来自 AI 配置。
   * 关闭时退回旧版纯文本切分（只产出 chunk），用于紧急回退。
   */
  private async chunkFor(content: string, title: string) {
    return this.ragChunkService.chunkForIngest(content, title);
  }

  async create(dto: CreateRagDocDto, actorId?: string) {
    // docId + locale 是业务唯一键。撞键时给 409 + 可执行提示，
    // 不让 Prisma 的 P2002 冒成 500；已删文档提示恢复或走上传覆盖。
    const locale = dto.locale ?? 'en';
    const existing = await this.prisma.knowledgeDocument.findUnique({
      where: { docId_locale: { docId: dto.docId, locale } },
      select: { id: true, deletedAt: true },
    });
    if (existing) {
      throw new ConflictException(
        existing.deletedAt
          ? `文档 ${dto.docId}(${locale}) 已存在且位于回收站，请恢复该文档或通过上传覆盖`
          : `文档 ${dto.docId}(${locale}) 已存在，如需更新请使用编辑或上传`,
      );
    }

    const domain = await this.knowledgeDomainService.resolve(dto.domain);
    const chunked = await this.chunkFor(dto.content, dto.title);

    // 文档、正文快照、section 与 chunk 同事务：正文写进去，历史里就一定有对应的一版。
    const document = await this.prisma.$transaction(async (tx) => {
      const created = await tx.knowledgeDocument.create({
        data: {
          ...this.qualityFields(dto.content),
          title: dto.title,
          domain,
          docId: dto.docId,
          keywords: dto.keywords,
          locale,
          contentType: dto.contentType ?? 'policy',
          priority: dto.priority ?? 'P2',
          content: dto.content,
          // 正文哈希代表"这份正文是哪一版"，供生成幂等与变更检测使用。
          // 每次正文写入都必须刷新，否则内容变了哈希还停在旧值。
          contentHash: sha256(dto.content),
          // 从 0 开始：文档在切片+向量化完成、走到 activate 之前没有任何可读版本。
          // 若与 version 同为 1，activate 会走「already-active」，标记永远是 false。
          activeVersion: 0,
          sectionCount:
            chunked.sections.length > 0 ? chunked.sections.length : null,
        },
      });
      await writeDocumentSnapshot(tx, created, {
        source: 'create',
        createdBy: actorId ?? null,
      });
      await this.documentPersistence.persistVersion(
        tx,
        created,
        chunked,
        created.version,
      );
      return created;
    });

    // 与上传走同一条流水线：先切片，再入队向量化与激活。
    // 不要求运营建完文档再手动点一次重建——否则新文档在列表里永远停在 uploaded。
    const chunks = chunked.chunks;

    await this.prisma.knowledgeDocument.update({
      where: { id: document.id },
      data: { processStatus: 'chunked' },
    });

    if (chunks.length === 0) {
      return { ...document, processStatus: 'chunked' };
    }

    try {
      await enqueueDocumentProcessing(this.ragEmbeddingQueue, {
        documentId: document.id,
        targetVersion: document.version,
        trigger: 'create',
      });
      await this.clearProcessFailure(document.id);
      return { ...document, processStatus: 'chunked' };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to submit create embedding job for ${document.id}: ${message}`,
      );
      // 文档已经创建成功：不能因为队列不可用把创建判失败（重试会撞 409）。
      // 失败字段落库，页面显示「已创建，索引失败可重试」。
      await this.markProcessFailure(document.id, 'enqueue', message);
      return {
        ...document,
        processStatus: 'failed',
        processError: message.slice(0, 500),
        processFailedAt: new Date(),
        processFailedStage: 'enqueue',
        processAttempts: (document.processAttempts ?? 0) + 1,
      };
    }
  }

  async list(query: QueryRagDocDto) {
    const {
      page = 1,
      pageSize = 20,
      domain,
      search,
      priority,
      isActive,
      status = 'active',
    } = query;
    const where: any = {};

    if (domain) where.domain = domain;
    if (priority) where.priority = priority;
    if (isActive !== undefined) where.isActive = isActive;
    // 默认只读未删除文档；回收站视图只看 deletedAt 非空，all 不过滤。
    // isActive 仍只表示启停，不参与删除判定。
    if (status === 'active') where.deletedAt = null;
    else if (status === 'deleted') where.deletedAt = { not: null };
    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { content: { contains: search, mode: 'insensitive' } },
        // 运营习惯按 docId 引用文档（回归变更列表、审计日志里都是 docId），
        // 不带这一条时搜 docId 永远无结果。
        { docId: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [total, list] = await this.prisma.$transaction([
      this.prisma.knowledgeDocument.count({ where }),
      this.prisma.knowledgeDocument.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    return { page, pageSize, total, list };
  }

  /**
   * 默认只返回未删除文档；回收站里的文档对普通读取等同于不存在。
   * `includeDeleted` 仅供恢复/清理等明确需要触达已删行的路径使用。
   */
  async getById(id: string, opts: { includeDeleted?: boolean } = {}) {
    const doc = await this.prisma.knowledgeDocument.findUnique({
      where: { id },
    });
    if (!doc) throw new NotFoundException(`Document ${id} not found`);
    if (doc.deletedAt && !opts.includeDeleted) {
      throw new NotFoundException(`Document ${id} 已被删除，请先恢复`);
    }
    return doc;
  }

  async update(id: string, dto: UpdateRagDocDto) {
    const doc = await this.getById(id);

    // docId + locale 是 golden 用例映射与检索定位的业务键，创建后不可变。
    // 允许修改会让既有用例外静默指向另一篇文档，评测结果从此不可解释。
    if (dto.docId !== undefined && dto.docId !== doc.docId) {
      throw new BadRequestException(
        'docId 创建后不可修改；如需更换标识请新建文档',
      );
    }
    if (dto.locale !== undefined && dto.locale !== doc.locale) {
      throw new BadRequestException(
        'locale 创建后不可修改；如需其他语言请新建文档',
      );
    }

    const domain =
      dto.domain !== undefined
        ? await this.knowledgeDomainService.resolve(dto.domain)
        : undefined;
    return this.prisma.knowledgeDocument.update({
      where: { id },
      data: {
        ...dto,
        ...(domain !== undefined ? { domain } : {}),
        // 不在这里 +1：这次只改元数据，没有重新切片。
        // 一 +1 就会让 version 跑到 activeVersion 前面，而 chunks 还停在旧版本，
        // 整文档兜底层（activeVersion === version）会把这个文档排除掉。
        // contentHash 也不动：元数据编辑不改变正文。
      },
    });
  }

  /**
   * 软删除：只写 deletedAt，保留分块、候选、运行与黄金数据。
   *
   * 顺序是「数据库先标删除，再 best-effort 清 Meili」：
   * 数据库是权威存储，标记一旦写入就立即对列表与检索生效；
   * Meili 删除是异步任务，失败只告警、不回滚，检索侧读时会兜底过滤。
   */
  async delete(id: string) {
    const doc = await this.getById(id, { includeDeleted: true });

    // 幂等：已删直接返回，不刷新删除时间。
    if (doc.deletedAt) return doc;

    const deleted = await this.prisma.knowledgeDocument.update({
      where: { id },
      data: { deletedAt: new Date() },
    });

    await this.deleteMeilisearchChunks(id);

    await this.auditLog.record({
      module: AUDIT_MODULE.KNOWLEDGE,
      action: AUDIT_ACTION.KNOWLEDGE_DELETE,
      target: doc.id,
      from: 'active',
      to: 'deleted',
    });

    return deleted;
  }

  /**
   * 从回收站恢复：清删除标记与失败字段，状态回到 chunked，再入队重建索引。
   *
   * 目标版本取最后已激活版本（activeVersion > 0），避免把尚未通过版本门禁的
   * 最新版本直接推上线；只有从未激活过时才退回 version。
   */
  async restore(id: string) {
    const doc = await this.getById(id, { includeDeleted: true });
    if (!doc.deletedAt) {
      return { document: doc, reindexQueued: false };
    }

    const targetVersion =
      doc.activeVersion > 0 ? doc.activeVersion : doc.version;

    const restored = await this.prisma.knowledgeDocument.update({
      where: { id },
      data: {
        deletedAt: null,
        processStatus: 'chunked',
        processError: null,
        processFailedAt: null,
        processFailedStage: null,
        processAttempts: 0,
      },
    });

    // 入队失败不抛 500：文档已经恢复，失败状态可观察、可重试。
    let reindexQueued = false;
    try {
      await enqueueDocumentProcessing(this.ragEmbeddingQueue, {
        documentId: id,
        targetVersion,
        trigger: 'reindex',
      });
      reindexQueued = true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `[restore] Failed to submit embedding job for ${id}: ${message}`,
      );
      await this.markProcessFailure(id, 'enqueue', message);
    }

    await this.auditLog.record({
      module: AUDIT_MODULE.KNOWLEDGE,
      action: AUDIT_ACTION.KNOWLEDGE_RESTORE,
      target: doc.id,
      from: 'deleted',
      to: `active(v${targetVersion})`,
    });

    return { document: restored, reindexQueued };
  }

  /**
   * 持久化处理失败：截断原因（不写堆栈/凭据）、记录阶段与时间，次数 +1。
   * 带 `deletedAt: null` 条件，已删文档的异步任务自然 no-op。
   */
  private async markProcessFailure(
    documentId: string,
    stage: 'enqueue' | 'embedding' | 'activate',
    message: string,
  ): Promise<void> {
    await this.prisma.knowledgeDocument.updateMany({
      where: { id: documentId, deletedAt: null },
      data: {
        processError: message.slice(0, 500),
        processFailedAt: new Date(),
        processFailedStage: stage,
        processAttempts: { increment: 1 },
        // 入队失败意味着这一版根本没进流水线，状态必须明确为 failed；
        // 向量化/激活失败保留最后成功阶段（chunked/embedded），由阶段字段表达。
        ...(stage === 'enqueue' ? { processStatus: 'failed' } : {}),
      },
    });
  }

  /** 成功入队：上一次的失败记录已不代表当前状态，清掉再交给队列重试。 */
  private async clearProcessFailure(documentId: string): Promise<void> {
    await this.prisma.knowledgeDocument.updateMany({
      where: { id: documentId, deletedAt: null },
      data: {
        processError: null,
        processFailedAt: null,
        processFailedStage: null,
        processAttempts: 0,
      },
    });
  }

  /**
   * 域列表跟随列表的状态筛选：回收站视图也要能按域过滤，
   * 否则「只有已删文档的域」会在回收站里消失。
   */
  async getDomains(
    status: 'active' | 'deleted' | 'all' = 'active',
  ): Promise<string[]> {
    const where: Prisma.KnowledgeDocumentWhereInput =
      status === 'deleted'
        ? { deletedAt: { not: null } }
        : status === 'all'
          ? {}
          : { isActive: true, deletedAt: null };
    const result = await this.prisma.knowledgeDocument.findMany({
      where,
      select: { domain: true },
      distinct: ['domain'],
    });
    return result.map((r) => r.domain).filter(Boolean);
  }

  /**
   * 获取质量统计数据
   * 返回按分数段的文档分布 + 最近的问题标记
   */
  async getQualityStats(): Promise<QualityStats> {
    const docs = await this.prisma.knowledgeDocument.findMany({
      // 回收站文档不参与质量统计，否则已删文档仍会拉低平均分。
      where: { isActive: true, deletedAt: null },
      select: {
        id: true,
        title: true,
        qualityScore: true,
        qualityFlags: true,
        parseChecks: true,
        createdAt: true,
        updatedAt: true,
        activeVersion: true,
        version: true,
        qualityReviewedAt: true,
        qualityReviewedBy: true,
        qualityReviewedVersion: true,
        qualityReviewNote: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const total = docs.length;
    const byScore = { excellent: 0, good: 0, fair: 0, suspicious: 0 };
    const recentFlags: Array<{
      documentId: string;
      title: string;
      score: number | null;
      flags: string | null;
      parsedAt: Date;
      reviewed: boolean;
      reviewedAt: Date | null;
      reviewedBy: string | null;
      reviewNote: string | null;
    }> = [];
    let flagged = 0;
    let needReview = 0;
    let reviewed = 0;

    // 解析质量只统计有四项检查明细快照的文档：没有快照就如实算「未采集」，
    // 不能拿 qualityScore 反推 passed，也不能把缺失当成 0。
    const parseQuality = {
      collected: 0,
      passed: 0,
      failed: 0,
      notCollected: 0,
    };

    const isReviewed = (doc: (typeof docs)[number]) =>
      doc.qualityReviewedAt != null &&
      doc.qualityReviewedVersion != null &&
      doc.qualityReviewedVersion === doc.version;

    for (const doc of docs) {
      const score = doc.qualityScore;
      const reviewedNow = isReviewed(doc);
      if (reviewedNow) reviewed += 1;

      if (doc.qualityFlags) {
        flagged += 1;
      }
      // 与旧口径等价：suspicious/fair（<70）或有标记且高分/未评分。
      const needsAttention =
        (score !== null && score !== undefined && score < 70) ||
        (Boolean(doc.qualityFlags) &&
          (score === null || score === undefined || score >= 70));
      if (needsAttention && !reviewedNow) needReview += 1;

      const snapshot = this.parseChecksOf(doc.parseChecks);
      if (snapshot === null) {
        parseQuality.notCollected += 1;
      } else {
        parseQuality.collected += 1;
        if (PARSE_CHECK_KEYS.every((key) => snapshot[key].passed)) {
          parseQuality.passed += 1;
        } else {
          parseQuality.failed += 1;
        }
      }

      if (score === null || score === undefined) {
        // uncheckd — skip
      } else if (score >= 90) byScore.excellent++;
      else if (score >= 70) byScore.good++;
      else if (score >= 50) byScore.fair++;
      else byScore.suspicious++;

      // Collect flagged documents (last 10)
      if (doc.qualityFlags && recentFlags.length < 10) {
        recentFlags.push({
          documentId: doc.id,
          title: doc.title,
          score: doc.qualityScore,
          flags: doc.qualityFlags,
          parsedAt: doc.createdAt,
          reviewed: reviewedNow,
          reviewedAt: reviewedNow ? doc.qualityReviewedAt : null,
          reviewedBy: reviewedNow ? doc.qualityReviewedBy : null,
          reviewNote: reviewedNow ? doc.qualityReviewNote : null,
        });
      }
    }

    const recentUpdated = [...docs]
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .slice(0, 5)
      .map((doc) => ({
        documentId: doc.id,
        title: doc.title,
        score: doc.qualityScore,
        flags: doc.qualityFlags,
        activeVersion: doc.activeVersion,
        version: doc.version,
        parseChecks: this.parseChecksOf(doc.parseChecks),
        updatedAt: doc.updatedAt,
        reviewed: isReviewed(doc),
        reviewedAt: isReviewed(doc) ? doc.qualityReviewedAt : null,
        reviewedBy: isReviewed(doc) ? doc.qualityReviewedBy : null,
        reviewNote: isReviewed(doc) ? doc.qualityReviewNote : null,
      }));

    const effectiveness = await this.collectEffectiveness();

    return {
      total,
      needReview,
      flagged,
      reviewed,
      byScore,
      parseQuality,
      effectiveness,
      recentFlags,
      recentUpdated,
    };
  }

  /**
   * 从最近完成的评测运行采集有效性：
   * - 样本：带期望文档（case.expected / metadata.expectedDocIds）且结果行有
   *   retrievalEvidence 的用例；
   * - 检索命中：期望文档出现在前 3 条检索来源；
   * - 引用正确：期望文档出现在引用来源中（来源=回答下发的 meta.sources）。
   * 没有任何可用样本时返回 pendingMetric，不伪造 0。
   */
  private async collectEffectiveness(): Promise<QualityStats['effectiveness']> {
    const pending: QualityStats['effectiveness'] = {
      status: 'pendingMetric',
      collected: false,
      note: '检索命中与引用正确率尚未采集，不参与评分。',
    };
    const delegate = (this.prisma as { aiEvalRun?: { findMany?: Function } })
      .aiEvalRun;
    if (!delegate?.findMany) return pending;

    let runs: any[] = [];
    try {
      runs = await this.prisma.aiEvalRun.findMany({
        where: {
          status: 'COMPLETED',
          mode: { in: ['LIVE', 'EXTERNAL'] },
        },
        orderBy: [{ finishedAt: 'desc' }, { startedAt: 'desc' }],
        take: 5,
        select: {
          id: true,
          finishedAt: true,
          startedAt: true,
          results: {
            select: {
              retrievalEvidence: true,
              case: { select: { expected: true, metadata: true } },
            },
          },
        },
      });
    } catch (err: any) {
      this.logger.warn(
        `[quality] effectiveness collection failed: ${err?.message ?? err}`,
      );
      return {
        status: 'pendingMetric',
        collected: false,
        note: '评测结果读取失败，检索命中与引用正确率暂按未采集展示。',
      };
    }

    const allExpected = new Set<string>();
    for (const run of Array.isArray(runs) ? runs : []) {
      for (const row of Array.isArray(run?.results) ? run.results : []) {
        for (const expectedId of this.expectedDocIdsOfCase(
          row?.case?.expected,
          row?.case?.metadata,
        )) {
          allExpected.add(expectedId);
        }
      }
    }
    // harness 同步的用例存文档 key（doc_id），LIVE 用例存数据库文档 ID；
    // 证据 chunk 一律是数据库 ID，比对前先把 key 解析成同一条文档的 ID。
    const expectedIdAliases = await this.resolveExpectedDocIdAliases([
      ...allExpected,
    ]);

    for (const run of Array.isArray(runs) ? runs : []) {
      let sampleCount = 0;
      let retrievalHits = 0;
      let citationCorrect = 0;
      for (const row of Array.isArray(run?.results) ? run.results : []) {
        const expected = this.expectedDocIdsOfCase(
          row?.case?.expected,
          row?.case?.metadata,
        );
        if (expected.length === 0) continue;
        const evidence = row?.retrievalEvidence;
        if (
          !evidence ||
          typeof evidence !== 'object' ||
          Array.isArray(evidence)
        ) {
          continue;
        }
        const rawChunks = (evidence as { chunks?: unknown }).chunks;
        if (!Array.isArray(rawChunks)) continue;
        const chunks = rawChunks.filter(
          (chunk): chunk is { documentId?: unknown } =>
            Boolean(chunk) && typeof chunk === 'object',
        );
        const expectedSet = new Set<string>();
        for (const expectedId of expected) {
          expectedSet.add(expectedId);
          for (const alias of expectedIdAliases.get(expectedId) ?? []) {
            expectedSet.add(alias);
          }
        }
        const docIds = chunks.map((chunk) =>
          typeof chunk.documentId === 'string' ? chunk.documentId : '',
        );
        sampleCount += 1;
        if (docIds.slice(0, 3).some((docId) => expectedSet.has(docId))) {
          retrievalHits += 1;
        }
        if (docIds.some((docId) => expectedSet.has(docId))) {
          citationCorrect += 1;
        }
      }
      if (sampleCount === 0) continue;
      const rate = (hits: number) => Number((hits / sampleCount).toFixed(4));
      return {
        status: 'collected',
        collected: true,
        note:
          `基于最近一次已完成评测（run ${run.id}，样本 ${sampleCount} 条）：` +
          '检索命中=期望文档进入前 3 条检索来源；引用正确=期望文档出现在引用来源中。',
        runId: run.id,
        runFinishedAt: run.finishedAt ?? run.startedAt ?? null,
        sampleCount,
        retrievalHits,
        retrievalHitRate: rate(retrievalHits),
        citationCorrect,
        citationCorrectRate: rate(citationCorrect),
      };
    }
    return pending;
  }

  private async resolveExpectedDocIdAliases(
    expected: string[],
  ): Promise<Map<string, string[]>> {
    const aliases = new Map<string, string[]>();
    if (expected.length === 0) return aliases;
    const delegate = (
      this.prisma as { knowledgeDocument?: { findMany?: Function } }
    ).knowledgeDocument;
    if (!delegate?.findMany) return aliases;
    try {
      const docs = await delegate.findMany({
        where: { docId: { in: expected } },
        select: { id: true, docId: true },
      });
      for (const doc of Array.isArray(docs) ? docs : []) {
        if (typeof doc?.docId !== 'string' || typeof doc?.id !== 'string') {
          continue;
        }
        const ids = aliases.get(doc.docId) ?? [];
        if (!ids.includes(doc.id)) ids.push(doc.id);
        aliases.set(doc.docId, ids);
      }
    } catch (err: any) {
      this.logger.warn(
        `[quality] expected doc alias resolution failed: ${err?.message ?? err}`,
      );
    }
    return aliases;
  }

  private expectedDocIdsOfCase(expected: unknown, metadata: unknown): string[] {
    const source = Array.isArray(expected)
      ? expected
      : metadata && typeof metadata === 'object' && !Array.isArray(metadata)
        ? (metadata as { expectedDocIds?: unknown }).expectedDocIds
        : [];
    return (Array.isArray(source) ? source : []).filter(
      (docId): docId is string =>
        typeof docId === 'string' && docId.trim().length > 0,
    );
  }

  /** 对当前正文重跑四项解析质量检查，并清除旧的复核标记（结果变了要人重新看）。 */
  async recomputeQuality(documentId: string, actorId?: string) {
    const doc = await this.getById(documentId);
    const fields = this.qualityFields(doc.content, doc.fileSize ?? undefined);
    const { count } = await this.prisma.knowledgeDocument.updateMany({
      where: { id: documentId, version: doc.version, deletedAt: null },
      data: {
        ...fields,
        qualityReviewedAt: null,
        qualityReviewedBy: null,
        qualityReviewedVersion: null,
        qualityReviewNote: null,
      },
    });
    if (count !== 1) {
      throw new ConflictException('文档正文已更新，请刷新后重试');
    }
    const updated = await this.prisma.knowledgeDocument.findUniqueOrThrow({
      where: { id: documentId },
    });
    await this.auditLog.record({
      module: AUDIT_MODULE.KNOWLEDGE,
      action: AUDIT_ACTION.KNOWLEDGE_QUALITY_RECOMPUTE,
      target: doc.id,
      from: `${doc.qualityScore ?? 'unchecked'}:${doc.qualityFlags ?? ''}`,
      to: `${fields.qualityScore}:${fields.qualityFlags ?? ''}`,
      actorId,
    });
    return updated;
  }

  /** 标记当前版本已人工复核；绑定 version，正文更新后复核自动失效。 */
  async reviewQuality(documentId: string, actorId?: string, note?: string) {
    const doc = await this.getById(documentId);
    const cleanNote = note?.trim() ? note.trim().slice(0, 500) : null;
    const reviewedAt = new Date();
    const { count } = await this.prisma.knowledgeDocument.updateMany({
      where: { id: documentId, version: doc.version, deletedAt: null },
      data: {
        qualityReviewedAt: reviewedAt,
        qualityReviewedBy: actorId ?? null,
        qualityReviewedVersion: doc.version,
        qualityReviewNote: cleanNote,
      },
    });
    if (count !== 1) {
      throw new ConflictException('文档正文已更新，请刷新后重试');
    }
    const updated = await this.prisma.knowledgeDocument.findUniqueOrThrow({
      where: { id: documentId },
    });
    await this.auditLog.record({
      module: AUDIT_MODULE.KNOWLEDGE,
      action: AUDIT_ACTION.KNOWLEDGE_QUALITY_REVIEW,
      target: doc.id,
      from: `v${doc.version}`,
      to: cleanNote ? `reviewed:${cleanNote}` : 'reviewed',
      actorId,
    });
    return updated;
  }

  /**
   * 把库里的 JSONB 快照还原成四项检查；缺任何一项都算未采集（null）。
   * 旧数据没有这一列，页面据此显示「未采集」而不是 0。
   */
  private parseChecksOf(
    raw: Prisma.JsonValue | null,
  ): ParseChecksSnapshot | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const record = raw as Record<string, unknown>;
    const snapshot = {} as ParseChecksSnapshot;
    for (const key of PARSE_CHECK_KEYS) {
      const entry = record[key];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return null;
      }
      const passed = (entry as { passed?: unknown }).passed;
      if (typeof passed !== 'boolean') return null;
      snapshot[key] = entry as ParseCheckEntry;
    }
    return snapshot;
  }

  // ==================== Chunk operations ====================

  /**
   * 文档分块清单。
   *
   * 默认只返回「当前对外版本」：还在向量化/激活中的 staging 版本对运营来说是噪音，
   * 且同一个 chunkIndex 会在多个版本重复出现，混在一起没法读。
   * 显式传 `version` 时才查看历史版本（回滚排障用）。
   */
  async getChunks(documentId: string, version?: number) {
    const doc = await this.getById(documentId);
    const targetVersion =
      version ?? (doc.activeVersion > 0 ? doc.activeVersion : doc.version);
    return this.prisma.documentChunk.findMany({
      where: { documentId, documentVersion: targetVersion },
      orderBy: { chunkIndex: 'asc' },
      select: {
        id: true,
        chunkIndex: true,
        content: true,
        tokenCount: true,
        documentVersion: true,
        sectionId: true,
        sectionIndex: true,
        headingPath: true,
        charStart: true,
        charEnd: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  /**
   * 章节清单（manifest）：只返回当前 activeVersion。
   *
   * 返回空清单时带上原因，管理端不用猜是「没章节」还是「还没激活」。
   */
  async getSections(documentId: string): Promise<{
    documentVersion: number | null;
    sections: Array<{
      sectionIndex: number;
      sectionKey: string;
      headingPath: string;
      headingLevel: number;
      title: string;
      tokenCount: number;
    }>;
    reason?: string;
  }> {
    // 软删/不存在都按未找到处理（getById 默认排除回收站）。
    const doc = await this.getById(documentId);
    if (doc.activeVersion <= 0) {
      return {
        documentVersion: null,
        sections: [],
        reason: '文档尚未完成首次向量化，暂无已激活版本',
      };
    }

    const sections = await this.prisma.documentSection.findMany({
      where: {
        documentId,
        documentVersion: doc.activeVersion,
      },
      orderBy: { sectionIndex: 'asc' },
      select: {
        sectionIndex: true,
        sectionKey: true,
        headingPath: true,
        headingLevel: true,
        title: true,
        tokenCount: true,
      },
    });

    return { documentVersion: doc.activeVersion, sections };
  }

  /**
   * 新旧版本分块差异：按两版本 chunkIndex 并集逐位比对。
   * 只做诊断（新增/删除/修改/未变），不判断内容对错。
   */
  async getChunksDiff(documentId: string) {
    await this.getById(documentId);
    const chunks = await this.prisma.documentChunk.findMany({
      where: { documentId },
      orderBy: [{ documentVersion: 'desc' }, { chunkIndex: 'asc' }],
      select: {
        id: true,
        chunkIndex: true,
        content: true,
        tokenCount: true,
        documentVersion: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    const versions = [
      ...new Set(chunks.map((chunk) => chunk.documentVersion)),
    ].sort((a, b) => b - a);
    const currentVersion = versions[0] ?? null;
    const previousVersion = versions[1] ?? null;
    const empty = {
      added: 0,
      removed: 0,
      modified: 0,
      unchanged: 0,
    };
    if (currentVersion === null || previousVersion === null) {
      return {
        currentVersion,
        previousVersion,
        changes: [],
        summary: empty,
      };
    }

    const byVersion = new Map<number, Map<number, (typeof chunks)[number]>>();
    for (const chunk of chunks) {
      if (!byVersion.has(chunk.documentVersion)) {
        byVersion.set(chunk.documentVersion, new Map());
      }
      byVersion.get(chunk.documentVersion)!.set(chunk.chunkIndex, chunk);
    }
    const current = byVersion.get(currentVersion)!;
    const previous = byVersion.get(previousVersion)!;
    const indexes = [...new Set([...current.keys(), ...previous.keys()])].sort(
      (a, b) => a - b,
    );

    const summary = { ...empty };
    const changes = indexes.map((chunkIndex) => {
      const before = previous.get(chunkIndex) ?? null;
      const after = current.get(chunkIndex) ?? null;
      const change = !before
        ? 'added'
        : !after
          ? 'removed'
          : before.content === after.content
            ? 'unchanged'
            : 'modified';
      summary[change] += 1;
      return { chunkIndex, change, previous: before, current: after };
    });

    return { currentVersion, previousVersion, changes, summary };
  }

  /**
   * 按业务 docId 取 chunk（判官输入规范用）。
   *
   * `KnowledgeDocument.docId` 不是全局唯一，唯一约束是 `[docId, locale]`；
   * 先按 `docId + locale + isActive` 定位文档，再取该文档的 chunk。
   * 只取 `activeVersion` 那一版：历史版本的 chunk 会保留 7 天用于回滚，
   * 混进判官输入会把 8000 字符预算耗在重复内容上，费用表之类靠后的
   * chunk 永远选不中（r109 假阴性）。
   * 找不到返回空数组，由调用方决定是「无来源」还是判官错误。
   */
  async getChunksByDocId(docId: string, locale = 'en') {
    const doc = await this.prisma.knowledgeDocument.findFirst({
      // 回收站文档的 chunk 不作为判官输入。
      where: { docId, locale, isActive: true, deletedAt: null },
      select: { id: true, title: true, docId: true, activeVersion: true },
      orderBy: { updatedAt: 'desc' },
    });
    if (!doc) return [];
    if (!Number.isInteger(doc.activeVersion) || doc.activeVersion < 1) {
      this.logger.warn(
        `[judge] doc=${docId} locale=${locale} has invalid activeVersion=${String(
          doc.activeVersion,
        )}; returning no chunks`,
      );
      return [];
    }

    const chunks = await this.prisma.documentChunk.findMany({
      where: {
        documentId: doc.id,
        documentVersion: doc.activeVersion,
      },
      orderBy: { chunkIndex: 'asc' },
      select: {
        id: true,
        chunkIndex: true,
        content: true,
        documentVersion: true,
      },
    });
    return chunks.map((chunk) => ({
      chunkId: chunk.id,
      docId: doc.docId,
      title: doc.title,
      content: chunk.content,
      chunkIndex: chunk.chunkIndex,
      documentVersion: chunk.documentVersion,
    }));
  }

  /**
   * 按 chunkId 精确取判官来源。
   *
   * 回答 citation 里的 chunkId 就是这条回答真正看到的片段；判官只读这些片段，
   * 不再把整篇文档展开，避免无关 chunk 挤占输入预算（v4）。
   * 只返回文档仍激活、未删除且 chunk 版本等于 activeVersion 的行：
   * 过期版本的内容不代表回答当时看到的依据。
   */
  async getChunksByIds(chunkIds: string[], locale = 'en') {
    const ids = [
      ...new Set(
        chunkIds.filter(
          (chunkId): chunkId is string =>
            typeof chunkId === 'string' && chunkId.length > 0,
        ),
      ),
    ];
    if (ids.length === 0) return [];

    const chunks = await this.prisma.documentChunk.findMany({
      where: {
        id: { in: ids },
        document: { locale, isActive: true, deletedAt: null },
      },
      select: {
        id: true,
        chunkIndex: true,
        content: true,
        documentVersion: true,
        document: {
          select: { docId: true, title: true, activeVersion: true },
        },
      },
      orderBy: { chunkIndex: 'asc' },
    });

    return chunks
      .filter((chunk) => chunk.documentVersion === chunk.document.activeVersion)
      .map((chunk) => ({
        chunkId: chunk.id,
        docId: chunk.document.docId,
        title: chunk.document.title,
        content: chunk.content,
        chunkIndex: chunk.chunkIndex,
        documentVersion: chunk.documentVersion,
      }));
  }

  /**
   * 为重建准备一个 staging 版本。
   *
   * - 已有 `version > activeVersion` 的暂存版本：复用，只清它自己的 section/chunk；
   * - 否则 CAS `version → version + 1`，并发重建只有一个能成功（另一个 409）。
   *
   * 不会删除任何 `<= activeVersion` 的版本：旧版本在激活前继续对外服务。
   */
  private async ensureStagingVersion(documentId: string): Promise<{
    document: Awaited<ReturnType<RagService['getById']>>;
    version: number;
    stagingDeletedChunks: number;
  }> {
    const doc = await this.getById(documentId);

    if (doc.version > doc.activeVersion) {
      const [removed] = await this.prisma.$transaction([
        this.prisma.documentChunk.deleteMany({
          where: { documentId, documentVersion: doc.version },
        }),
        this.prisma.documentSection.deleteMany({
          where: { documentId, documentVersion: doc.version },
        }),
      ]);
      return {
        document: doc,
        version: doc.version,
        stagingDeletedChunks: removed.count,
      };
    }

    const updated = await this.prisma.knowledgeDocument.updateMany({
      where: { id: documentId, version: doc.version },
      data: { version: doc.version + 1, processStatus: 'chunked' },
    });
    if (updated.count !== 1) {
      throw new ConflictException('文档正在被其他重建任务处理，请稍后重试');
    }

    const fresh = await this.getById(documentId);
    return {
      document: fresh,
      version: fresh.version,
      stagingDeletedChunks: 0,
    };
  }

  /**
   * 重建单篇文档索引。
   * `audit=false` 仅供 `reindexAll` 内部批量复用，由批量入口写一条聚合审计，
   * 避免一次全量重建产生 N 条记录。
   */
  async reindex(
    documentId: string,
    options: { audit?: boolean } = {},
  ): Promise<{
    queued: boolean;
    chunksCreated: number;
    documentVersion: number;
    error?: string;
  }> {
    const doc = await this.getById(documentId);
    const chunked = await this.chunkFor(doc.content, doc.title);

    if (chunked.chunks.length === 0) {
      // 没有分块就没有可向量化的内容；如实返回未入队，而不是假装成功。
      // 不递增版本：空内容不该留下一个永远无法激活的 staging 版本。
      await this.prisma.knowledgeDocument.update({
        where: { id: documentId },
        data: { processStatus: 'chunked' },
      });
      if (options.audit !== false) await this.recordReindex(doc.id, 0, 0);
      return {
        queued: false,
        chunksCreated: 0,
        documentVersion: doc.version,
        error: '文档正文为空，未生成任何分块',
      };
    }

    // build-first：新版本先写入并向量化，激活前旧 activeVersion 继续服务。
    const staging = await this.ensureStagingVersion(documentId);
    await this.prisma.$transaction(async (tx) => {
      await this.documentPersistence.persistVersion(
        tx,
        staging.document,
        chunked,
        staging.version,
      );
      await tx.knowledgeDocument.update({
        where: { id: documentId },
        data: {
          processStatus: 'chunked',
          sectionCount:
            chunked.sections.length > 0 ? chunked.sections.length : null,
        },
      });
    });

    // ── Phase 4b: 提交向量化任务到队列 ──
    // 使用确定性 jobId 去重：同一文档同一版本重复点击只产生一个任务。
    try {
      await enqueueDocumentProcessing(this.ragEmbeddingQueue, {
        documentId,
        targetVersion: staging.version,
        trigger: 'reindex',
      });
      // 入队成功不代表向量化完成，状态由 processor 在真实完成后推进。
      await this.clearProcessFailure(documentId);
      this.logger.log(
        `Submitted reindex embedding job for document ${documentId} ` +
          `v${staging.version} (${chunked.chunks.length} chunks)`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to submit reindex embedding job for document ${documentId}: ${message}`,
      );
      // 队列不可用必须让调用方知道：新分块已写入但没有向量，文档暂时不可检索。
      await this.markProcessFailure(documentId, 'enqueue', message);
      throw new ServiceUnavailableException(
        `Failed to submit reindex job: ${message}`,
      );
    }

    if (options.audit !== false) {
      await this.recordReindex(
        doc.id,
        staging.stagingDeletedChunks,
        chunked.chunks.length,
      );
    }

    return {
      queued: true,
      chunksCreated: chunked.chunks.length,
      documentVersion: staging.version,
    };
  }

  /** 单篇重建索引的审计：from/to 用分块数表达，直观看出是否真的重建了。 */
  private async recordReindex(
    documentId: string,
    beforeChunks: number,
    afterChunks: number,
  ): Promise<void> {
    await this.auditLog.record({
      module: AUDIT_MODULE.KNOWLEDGE,
      action: AUDIT_ACTION.KNOWLEDGE_REINDEX,
      target: documentId,
      from: `chunks=${beforeChunks}`,
      to: `chunks=${afterChunks}`,
    });
  }

  // ==================== 分步处理状态机 ====================

  /**
   * 更新文档处理状态
   */
  private async updateStatus(
    documentId: string,
    status: string,
  ): Promise<void> {
    await this.prisma.knowledgeDocument.update({
      where: { id: documentId },
      data: { processStatus: status },
    });
  }

  /**
   * 执行解析步骤: uploaded → parsed
   * 实际解析由 ragSyncService.uploadFile() 完成，此处标记状态
   */
  async processStepParse(documentId: string): Promise<void> {
    // 解析已在 upload 时完成，只需更新状态
    await this.updateStatus(documentId, 'parsed');
  }

  /**
   * 执行切片步骤: parsed → chunked
   */
  async processStepChunk(
    documentId: string,
  ): Promise<{ chunksCreated: number }> {
    const doc = await this.getById(documentId);
    const chunked = await this.chunkFor(doc.content, doc.title);

    if (chunked.chunks.length === 0) {
      await this.updateStatus(documentId, 'chunked');
      return { chunksCreated: 0 };
    }

    // 写 staging 版本，绝不按 documentId 跨版本删除：
    // 那会把保留期内可回滚的旧版本一起清掉。
    const staging = await this.ensureStagingVersion(documentId);
    await this.prisma.$transaction(async (tx) => {
      await this.documentPersistence.persistVersion(
        tx,
        staging.document,
        chunked,
        staging.version,
      );
      await tx.knowledgeDocument.update({
        where: { id: documentId },
        data: {
          processStatus: 'chunked',
          sectionCount:
            chunked.sections.length > 0 ? chunked.sections.length : null,
        },
      });
    });

    return { chunksCreated: chunked.chunks.length };
  }

  /**
   * 执行向量化步骤: chunked → embedded
   *
   * 只负责「提交任务」。embedded 必须等 processor 真正向量化完成再写，
   * 入队成功就写状态会让页面把排队中的文档显示为已完成。
   */
  async processStepEmbed(documentId: string): Promise<void> {
    // 已删/不存在直接拒绝，不把回收站文档重新投进队列。
    const doc = await this.getById(documentId);

    try {
      await enqueueDocumentProcessing(this.ragEmbeddingQueue, {
        documentId,
        targetVersion: doc.version,
        trigger: 'manual',
      });
      await this.clearProcessFailure(documentId);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to submit embedding job: ${message}`);
      // 入队失败是本次操作的最终结果，必须落在文档上，不能只留在日志里。
      await this.markProcessFailure(documentId, 'enqueue', message);
      throw new ServiceUnavailableException(
        `Failed to start embedding: ${message}`,
      );
    }
  }

  /**
   * 获取文档处理进度
   */
  async getProcessStatus(documentId: string): Promise<{
    status: string;
    chunkInfo: { total: number; embedded: number; pending: number } | null;
  }> {
    const doc = await this.getById(documentId);
    const chunkInfo =
      await this.ragEmbeddingService.getEmbeddingStatus(documentId);
    return {
      status: doc.processStatus,
      chunkInfo,
    };
  }

  // ==================== Meilisearch 同步 ====================

  /**
   * 删除文档在 Meilisearch 中的所有 chunks
   *
   * 为什么需要这个方法?
   *   知识库删除/重新切片时，PostgreSQL 的 chunks 会被删除或重建，
   *   但 Meilisearch 不会自动同步。必须手动调 deleteChunk。
   *   否则 Meilisearch 里会残留孤儿数据。
   *
   * 什么时候调用:
   *   - delete() 软删除文档时 -> 同步删 Meilisearch
   *   - reindex() 重新切片时 -> 删旧 chunks，后面 indexChunk 加新的
   */
  private async deleteMeilisearchChunks(documentId: string): Promise<void> {
    try {
      // 按 documentId 过滤一次删完（缺陷 B）：不再先查 PG 拿 chunk id 再逐条删。
      // 逐条删有个隐患——如果 PG 里的 chunk 已经先被删掉，就查不到 id、一条也删不掉。
      const deleted =
        await this.meilisearchService.deleteChunksByDocument(documentId);

      if (!deleted) {
        // client 不可用：DB 已删、Meili 没清。检索侧按 documentId 读时过滤兜底，
        // 这里只记录，不阻断删除。
        this.logger.warn(
          `Meilisearch unavailable; chunks of ${documentId} not deleted ` +
            `(retrieval will filter them by document liveness)`,
        );
        return;
      }

      this.logger.log(
        `Deleted all chunks from Meilisearch for document ${documentId}`,
      );
    } catch (error) {
      // 删除路径不阻断主流程（与更新路径相反：更新必须保证旧条目消失，
      // 否则会让新版向量和旧版 BM25 同时对外）。
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `Failed to delete Meilisearch chunks for document ${documentId}: ${message}`,
      );
    }
  }

  // ==================== Bulk operations ====================

  /**
   * reindexAll — 重新索引所有活跃文档（切片 + 向量化 + Meilisearch 索引）
   *
   * 用于批量修复 Meilisearch 存量数据为空的问题。
   * 遍历所有 isActive=true 的文档，逐个提交 reindex 任务到 BullMQ 队列。
   * 所有任务异步执行，不等待完成。
   */
  async reindexAll(): Promise<{
    total: number;
    submitted: number;
    failed: number;
  }> {
    const docs = await this.prisma.knowledgeDocument.findMany({
      // 回收站文档不参与全量重建。
      where: { isActive: true, deletedAt: null },
      select: { id: true, title: true },
    });

    this.logger.log(`[reindexAll] Found ${docs.length} active documents`);

    let submitted = 0;
    let failed = 0;

    for (const doc of docs) {
      try {
        // 批量入口只留一条聚合审计，单篇不重复记。
        await this.reindex(doc.id, { audit: false });
        submitted++;
        this.logger.log(
          `[reindexAll] Submitted reindex for "${doc.title}" (${doc.id})`,
        );
      } catch (error) {
        failed++;
        const message =
          error instanceof Error ? error.message : 'Unknown error';
        this.logger.error(
          `[reindexAll] Failed to submit reindex for "${doc.title}": ${message}`,
        );
      }
    }

    this.logger.log(
      `[reindexAll] Done: ${submitted} submitted, ${failed} failed (of ${docs.length} total)`,
    );

    await this.auditLog.record({
      module: AUDIT_MODULE.KNOWLEDGE,
      action: AUDIT_ACTION.KNOWLEDGE_REINDEX,
      target: 'all-active-documents',
      from: `documents=${docs.length}`,
      to: `submitted=${submitted},failed=${failed}`,
    });

    return { total: docs.length, submitted, failed };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 双源对撞 — Diff 接口
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * getDiff — 执行双源对撞对比，返回结构化 DiffResult
   * 对比 rawContent（pdf-parse 基准）和 content（Unstructured 解析）的差异。
   * 结果包含：
   *   - diffRanges: 字符级差异范围
   *   - numberErrors: 数字专项检测结果
   *   - wer: 字错率
   *   - contentMatch: 内容是否完全一致
   */
  async getDiff(documentId: string) {
    const doc = await this.getById(documentId);

    if (!doc.rawContent) {
      throw new BadRequestException(
        `Document ${documentId} has no rawContent (pdf-parse baseline). Only PDF documents support diff.`,
      );
    }

    const diffResult = this.ragQualityService.computeDiff(
      doc.rawContent,
      doc.content,
    );

    // 审核结果必须能回答「这是哪一版正文的审核」：
    // 版本与生成时间随结果一起落库，正文再变时页面据此标「已过期」。
    const auditedAt = new Date();
    const stampedResult = {
      ...diffResult,
      documentVersion: doc.version,
      auditedAt: auditedAt.toISOString(),
    };

    // 将对比结果存入 auditResult（异步，不阻塞返回）
    try {
      await this.prisma.knowledgeDocument.update({
        where: { id: documentId },
        data: {
          auditResult: stampedResult as any,
        },
      });
    } catch (error) {
      // 存储失败不影响前端展示
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `Failed to persist auditResult for ${documentId}: ${message}`,
      );
    }

    return {
      documentId,
      rawContent: doc.rawContent,
      content: doc.content,
      ...stampedResult,
    };
  }

  /**
   * updateContent — 更新文档 content（人工审核后修改），然后重新切片 + 向量化
   */
  async updateContent(
    documentId: string,
    newContent: string,
    actorId?: string,
  ) {
    const existing = await this.getById(documentId);

    if (!newContent || newContent.trim().length === 0) {
      throw new BadRequestException('Content cannot be empty');
    }

    const chunked = await this.chunkFor(newContent, existing.title);

    // 1-2. 更新正文、写快照、追加新版本分块，三步同事务。
    //      任一步失败整体回滚，不会出现「正文已换、历史里没有这一版」。
    const { updated, chunkCount } = await this.prisma.$transaction(
      async (tx) => {
        const doc = await tx.knowledgeDocument.update({
          where: { id: documentId },
          data: {
            content: newContent,
            contentHash: sha256(newContent),
            ...this.qualityFields(newContent),
            version: { increment: 1 },
            // 新版本分块已写、向量未就绪，状态必须如实回落。
            processStatus: 'chunked',
            sectionCount:
              chunked.sections.length > 0 ? chunked.sections.length : null,
          },
        });

        await writeDocumentSnapshot(tx, doc, {
          source: 'update',
          createdBy: actorId ?? null,
        });

        // 不删旧版本：旧版本是切换前的读来源，也是保留期内回滚的依据；
        // 统一由 KbVersionService 按保留期清理。
        await this.documentPersistence.persistVersion(
          tx,
          doc,
          chunked,
          doc.version,
        );

        return { updated: doc, chunkCount: chunked.chunks.length };
      },
    );

    if (chunkCount > 0) {
      this.logger.log(
        `[updateContent] Appended ${chunkCount} chunks for ${documentId} (v${updated.version})`,
      );
    }

    // 3. 提交向量化任务，只处理这一版，完成后才能切 activeVersion。
    try {
      await enqueueDocumentProcessing(this.ragEmbeddingQueue, {
        documentId,
        targetVersion: updated.version,
        trigger: 'manual',
      });
      await this.clearProcessFailure(documentId);
      this.logger.log(
        `[updateContent] Submitted embedding job for ${documentId} (v${updated.version})`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `[updateContent] Failed to submit embedding job: ${message}`,
      );
      // 正文已落库、分块已写入，不能因为队列不可用把编辑整体判失败；
      // 但必须把失败写进文档，让页面能提示"已保存，索引失败"。
      await this.markProcessFailure(documentId, 'enqueue', message);
      updated.processError = message.slice(0, 500);
      updated.processFailedAt = new Date();
      updated.processFailedStage = 'enqueue';
      updated.processAttempts += 1;
    }

    await this.auditLog.record({
      module: AUDIT_MODULE.KNOWLEDGE,
      action: AUDIT_ACTION.KNOWLEDGE_UPDATE_CONTENT,
      target: updated.id,
      from: `v${updated.version - 1}`,
      to: `v${updated.version}`,
    });

    return updated;
  }
}
