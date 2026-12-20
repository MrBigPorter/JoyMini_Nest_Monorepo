import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { sha256 } from '@api/common/crypto.util';
import {
  KNOWLEDGE_FACT_EXTRACTOR_VERSION,
  KnowledgeFactCandidate,
  KnowledgeFactChunkInput,
  KnowledgeFactExtractor,
} from './knowledge-fact.extractor';

/** pending 超过该时长视为上次处理实例异常退出，允许重新抢占 */
const PENDING_STALE_MS = 10 * 60 * 1000;
const MAX_ERROR_CHARS = 500;

export type FactSetStatus = 'pending' | 'ready' | 'failed' | 'none';

export interface ExtractFactSetOutcome {
  status: FactSetStatus;
  factSetId: string | null;
  /** true 表示已有 ready 事实集被复用，本次未调用抽取 */
  reused: boolean;
  factCount: number;
  error?: string;
}

export interface VersionFactsView {
  documentId: string;
  documentVersion: number;
  status: FactSetStatus;
  extractorVersion: string | null;
  contentHash: string | null;
  error: string | null;
  readyAt: Date | null;
  facts: Array<{
    factId: string;
    condition: string;
    conclusion: string;
    sourceChunkId: string;
    sourceSectionPath: string | null;
    ordinal: number;
  }>;
}

export interface ActiveVersionFactsView {
  activeVersion: number | null;
  factSet: VersionFactsView | null;
}

/** 规范化空白与宽度差异；保留原始语义文本与标点 */
export function canonicalFactText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

/**
 * 稳定事实标识。
 * 版本号参与哈希：不同文档版本永不复用同一标识；
 * 同一版本重复生成得到相同标识（与执行顺序/实例无关）。
 */
export function buildFactId(input: {
  documentId: string;
  documentVersion: number;
  sourceChunkId: string;
  condition: string;
  conclusion: string;
}): string {
  return sha256(
    [
      input.documentId,
      String(input.documentVersion),
      input.sourceChunkId,
      canonicalFactText(input.condition),
      canonicalFactText(input.conclusion),
    ].join('|'),
  );
}

export function buildFactContentHash(input: {
  documentId: string;
  documentVersion: number;
  extractorVersion: string;
  chunks: KnowledgeFactChunkInput[];
}): string {
  const ordered = [...input.chunks].sort(
    (a, b) =>
      (a.sectionIndex ?? Number.MAX_SAFE_INTEGER) -
        (b.sectionIndex ?? Number.MAX_SAFE_INTEGER) ||
      a.chunkIndex - b.chunkIndex,
  );
  return sha256(
    JSON.stringify({
      documentId: input.documentId,
      documentVersion: input.documentVersion,
      extractorVersion: input.extractorVersion,
      chunks: ordered.map((chunk) => ({
        id: chunk.id,
        headingPath: chunk.headingPath ?? null,
        contentHash: sha256(chunk.content),
      })),
    }),
  );
}

function toFactRows(
  documentId: string,
  documentVersion: number,
  factSetId: string,
  facts: KnowledgeFactCandidate[],
): Prisma.KnowledgeFactCreateManyInput[] {
  return facts.map((fact, index) => ({
    factSetId,
    factId: buildFactId({
      documentId,
      documentVersion,
      sourceChunkId: fact.sourceChunkId,
      condition: fact.condition,
      conclusion: fact.conclusion,
    }),
    condition: fact.condition,
    conclusion: fact.conclusion,
    sourceChunkId: fact.sourceChunkId,
    sourceSectionPath: fact.sourceSectionPath,
    ordinal: index,
  }));
}

/**
 * 文档版本结构化事实集：抽取、幂等落库、读取。
 *
 * - 事实集随文档版本不可变；ready 后重复/并发处理直接复用。
 * - 事实写入与置 ready 在同一事务；任一步失败置 failed 并记录原因。
 * - 运行时只读取 ready 事实集；pending/failed 视作无事实。
 */
@Injectable()
export class KnowledgeFactService {
  private readonly logger = new Logger(KnowledgeFactService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly extractor: KnowledgeFactExtractor,
  ) {}

  async extractForVersion(
    documentId: string,
    documentVersion: number,
    options: { force?: boolean } = {},
  ): Promise<ExtractFactSetOutcome> {
    const force = options.force === true;
    const where = {
      documentId_documentVersion: { documentId, documentVersion },
    };
    let existing = await this.prisma.knowledgeFactSet.findUnique({ where });

    // 已发布的事实集默认复用；force=true 时显式重抽（用于抽取器升级回填）
    if (existing?.status === 'ready' && !force) {
      return {
        status: 'ready',
        factSetId: existing.id,
        reused: true,
        factCount: await this.prisma.knowledgeFact.count({
          where: { factSetId: existing.id },
        }),
      };
    }

    const chunks = await this.loadVersionChunks(documentId, documentVersion);
    const contentHash = buildFactContentHash({
      documentId,
      documentVersion,
      extractorVersion: KNOWLEDGE_FACT_EXTRACTOR_VERSION,
      chunks,
    });

    const claimed = await this.claimFactSet(
      existing,
      documentId,
      documentVersion,
      contentHash,
      force,
    );
    if (claimed.state === 'ready') {
      return {
        status: 'ready',
        factSetId: claimed.id,
        reused: true,
        factCount: await this.prisma.knowledgeFact.count({
          where: { factSetId: claimed.id },
        }),
      };
    }
    if (claimed.state === 'pending_other') {
      return {
        status: 'pending',
        factSetId: claimed.id,
        reused: false,
        factCount: 0,
      };
    }

    const factSetId = claimed.id;

    if (chunks.length === 0) {
      return this.markFailed(factSetId, 'no chunks found for document version');
    }

    let extraction;
    try {
      extraction = await this.extractor.extract(chunks);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      return this.markFailed(factSetId, `extraction threw: ${message}`);
    }
    if (!extraction.ok) {
      return this.markFailed(factSetId, extraction.error);
    }

    const rows = toFactRows(
      documentId,
      documentVersion,
      factSetId,
      extraction.facts,
    );
    const uniqueFactIds = new Set(rows.map((row) => row.factId));
    if (uniqueFactIds.size !== rows.length) {
      return this.markFailed(
        factSetId,
        'duplicate factId generated for distinct facts',
      );
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.knowledgeFact.deleteMany({ where: { factSetId } });
        await tx.knowledgeFact.createMany({ data: rows });
        const updated = await tx.knowledgeFactSet.updateMany({
          where: { id: factSetId, status: 'pending' },
          data: {
            status: 'ready',
            contentHash,
            error: null,
            readyAt: new Date(),
          },
        });
        if (updated.count !== 1) {
          throw new Error('fact set claim lost before ready transition');
        }
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(
        `[knowledge-facts] persist failed for ${documentId} v${documentVersion}: ${message}`,
      );
      return this.markFailed(factSetId, `persist failed: ${message}`);
    }

    this.logger.log(
      `[knowledge-facts] document ${documentId} v${documentVersion}: ` +
        `${rows.length} facts ready`,
    );
    return {
      status: 'ready',
      factSetId,
      reused: false,
      factCount: rows.length,
    };
  }

  /**
   * 抢占本版本的抽取权：
   * - 无记录 → create pending（唯一约束兜住并发）
   * - 已有 failed 或过期 pending → 状态+updatedAt CAS 更新为 pending
   * - 已有其它实例的活跃 pending → 让出
   */
  private async claimFactSet(
    existing: ExistingFactSet | null,
    documentId: string,
    documentVersion: number,
    contentHash: string,
    force = false,
  ): Promise<
    | { state: 'claimed'; id: string }
    | { state: 'ready'; id: string }
    | { state: 'pending_other'; id: string }
  > {
    if (!existing) {
      try {
        const created = await this.prisma.knowledgeFactSet.create({
          data: {
            documentId,
            documentVersion,
            status: 'pending',
            extractorVersion: KNOWLEDGE_FACT_EXTRACTOR_VERSION,
            contentHash,
          },
          select: { id: true, status: true },
        });
        return { state: 'claimed', id: created.id };
      } catch (error) {
        if (!isUniqueConflict(error)) throw error;
        existing = await this.prisma.knowledgeFactSet.findUnique({
          where: {
            documentId_documentVersion: { documentId, documentVersion },
          },
        });
        if (!existing) throw error;
      }
    }

    if (existing.status === 'ready' && !force) {
      return { state: 'ready', id: existing.id };
    }
    if (
      existing.status === 'pending' &&
      Date.now() - existing.updatedAt.getTime() < PENDING_STALE_MS
    ) {
      return { state: 'pending_other', id: existing.id };
    }

    const updated = await this.prisma.knowledgeFactSet.updateMany({
      where: {
        id: existing.id,
        status: existing.status,
        updatedAt: existing.updatedAt,
      },
      data: {
        status: 'pending',
        extractorVersion: KNOWLEDGE_FACT_EXTRACTOR_VERSION,
        contentHash,
        error: null,
        readyAt: null,
      },
    });
    if (updated.count !== 1) {
      return { state: 'pending_other', id: existing.id };
    }
    return { state: 'claimed', id: existing.id };
  }

  private async markFailed(
    factSetId: string,
    reason: string,
  ): Promise<ExtractFactSetOutcome> {
    const error = reason.slice(0, MAX_ERROR_CHARS);
    try {
      await this.prisma.knowledgeFactSet.updateMany({
        where: { id: factSetId, status: 'pending' },
        data: { status: 'failed', error, readyAt: null },
      });
    } catch (updateError) {
      const message =
        updateError instanceof Error ? updateError.message : 'unknown error';
      this.logger.error(
        `[knowledge-facts] failed to record failure for fact set ${factSetId}: ${message}`,
      );
    }
    this.logger.warn(
      `[knowledge-facts] fact set ${factSetId} failed: ${error}`,
    );
    return {
      status: 'failed',
      factSetId,
      reused: false,
      factCount: 0,
      error,
    };
  }

  private async loadVersionChunks(
    documentId: string,
    documentVersion: number,
  ): Promise<KnowledgeFactChunkInput[]> {
    const rows = await this.prisma.documentChunk.findMany({
      where: { documentId, documentVersion },
      select: {
        id: true,
        chunkIndex: true,
        sectionIndex: true,
        headingPath: true,
        content: true,
      },
      orderBy: [{ sectionIndex: 'asc' }, { chunkIndex: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      chunkIndex: row.chunkIndex,
      sectionIndex: row.sectionIndex ?? null,
      headingPath: row.headingPath ?? null,
      content: row.content,
    }));
  }

  /** 管理端查询：返回指定文档版本的事实集状态与失败原因 */
  async getVersionFacts(
    documentId: string,
    documentVersion: number,
  ): Promise<VersionFactsView> {
    const factSet = await this.prisma.knowledgeFactSet.findUnique({
      where: { documentId_documentVersion: { documentId, documentVersion } },
      include: { facts: { orderBy: { ordinal: 'asc' } } },
    });
    if (!factSet) {
      return {
        documentId,
        documentVersion,
        status: 'none',
        extractorVersion: null,
        contentHash: null,
        error: null,
        readyAt: null,
        facts: [],
      };
    }
    return {
      documentId,
      documentVersion,
      status: factSet.status as FactSetStatus,
      extractorVersion: factSet.extractorVersion,
      contentHash: factSet.contentHash,
      error: factSet.error,
      readyAt: factSet.readyAt,
      // 只有 ready 事实集对外可见；pending/failed 不返回半成品事实
      facts:
        factSet.status === 'ready'
          ? factSet.facts.map((fact) => ({
              factId: fact.factId,
              condition: fact.condition,
              conclusion: fact.conclusion,
              sourceChunkId: fact.sourceChunkId,
              sourceSectionPath: fact.sourceSectionPath,
              ordinal: fact.ordinal,
            }))
          : [],
    };
  }

  /**
   * 按文档当前激活版本读取事实集。
   * 回滚只改 activeVersion 指针，这里自然读到旧版本已固化的事实集。
   */
  async getActiveVersionFacts(
    documentId: string,
  ): Promise<ActiveVersionFactsView> {
    const doc = await this.prisma.knowledgeDocument.findUnique({
      where: { id: documentId },
      select: { activeVersion: true, deletedAt: true },
    });
    if (!doc || doc.deletedAt) {
      return { activeVersion: null, factSet: null };
    }
    const factSet = await this.getVersionFacts(documentId, doc.activeVersion);
    return {
      activeVersion: doc.activeVersion,
      factSet: factSet.status === 'ready' ? factSet : null,
    };
  }
}

interface ExistingFactSet {
  id: string;
  status: string;
  updatedAt: Date;
}

function isUniqueConflict(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: string }).code === 'P2002'
  );
}
