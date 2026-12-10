import { Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { MeilisearchService } from '@api/common/meilisearch/meilisearch.service';
import { RedisService } from '@api/common/redis/redis.service';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { KB_EPOCH_KEY } from './kb-version-notice';
import {
  KB_DOCUMENT_PUBLISHED,
  KbDocumentPublishedEvent,
  KbPublishTrigger,
} from './events/kb-document-published.event';

/** 切换结果。switched=false 时旧版本继续对外服务。 */
export interface ActivateResult {
  switched: boolean;
  reason?: string;
}

export interface ActivateOptions {
  /**
   * 触发来源，只用于事件消费方决定是否生成候选。
   * 缺省视为 upload，保持旧调用方行为不变。
   */
  trigger?: KbPublishTrigger;
}

/** CAS 抢输的内部信号：只用于区分「并发失败」与「审计写失败」。 */
class CasConflictError extends Error {}

/** chunk / section 共用的版本视图：只够翻 active flag。 */
interface VersionedRow {
  id: string;
  documentVersion: number;
}

/** 发布事件需要的文档字段（switchTo 首查时一并取出，避免二次查询） */
interface PublishedDocumentMeta {
  id: string;
  activeVersion: number;
  domain: string;
  docId: string;
  title: string;
  locale: string;
  contentType: string;
  keywords: string[];
  contentHash: string | null;
  candidateTargetDomain: string | null;
  tenantId: string | null;
}

/**
 * 知识库版本切换器
 *
 * ── 它管什么？ ──
 * 一篇文档的 chunk 会同时存在多个版本（旧版继续服务、新版暂存）。
 * 这个服务负责把「对外版本」从旧的切到新的，以及切回去（回滚）。
 *
 * ── 门（gate）──
 * 切换前必须满足：目标版本的每一条 chunk 都已经有向量。
 * 不满足就什么都不做——旧版本继续服务，用户完全无感。
 * 失败的更新等于没发生，这就是「无感」的准确含义。
 *
 * ── 为什么先翻 Meili 再写 PG？──
 * Meili 翻标记会失败（服务抖动/超时），PG 的 updateMany 不会。
 * 先做可能失败的一步：它失败了就整体放弃，什么都没改。
 * 反过来先写 PG，再翻 Meili 失败，就会变成「库说新版、搜索还是旧版」。
 */
@Injectable()
export class KbVersionService {
  private readonly logger = new Logger(KbVersionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly meilisearchService: MeilisearchService,
    private readonly auditLog: AuditLogService,
    // Redis 只用于记录「知识库变过」的纪元，供跨版本告知使用。
    // 拿不到就跳过告知，不影响切换本身，所以是可选的。
    @Optional() private readonly redisService?: RedisService,
    // 发布事件是增量能力：单测/旧装配不传也不会影响切换。
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  /** 把对外版本切到 targetVersion（通常是刚完成向量化的最新版本） */
  async activate(
    documentId: string,
    targetVersion: number,
    opts: ActivateOptions = {},
  ): Promise<ActivateResult> {
    return this.switchTo(documentId, targetVersion, opts.trigger ?? 'upload');
  }

  /** 回滚到历史版本。旧版本 chunk 在保留期内仍然存在，切换只是翻标记。 */
  async rollback(
    documentId: string,
    toVersion: number,
  ): Promise<ActivateResult> {
    return this.switchTo(documentId, toVersion, 'rollback');
  }

  /** 旧版本保留天数。保留期 = 回滚窗口，缩短它就等于缩短回滚能力。 */
  private static readonly RETENTION_DAYS = 7;

  /**
   * 清理切换后已稳定超过保留期的旧版本（PG 与 Meili 两侧一起清）。
   *
   * 只清一侧的后果：回滚后那一层是空的。所以两侧必须成对执行。
   * 单篇失败不中断整轮——清理是后台维护动作，不该把别的文档也拖住。
   */
  async purgeStaleVersions(
    now: Date = new Date(),
  ): Promise<{ documents: number; chunks: number }> {
    const cutoff = new Date(
      now.getTime() - KbVersionService.RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );

    const docs = await this.prisma.knowledgeDocument.findMany({
      // 回收站里的文档保留全部分块，等恢复或保留期后由清理任务处理；
      // 这里提前清旧版本会让恢复出来的文档缺版本。
      where: { activeVersionAt: { lt: cutoff }, deletedAt: null },
      select: { id: true, activeVersion: true },
    });

    let documents = 0;
    let chunks = 0;

    for (const doc of docs) {
      try {
        const { count } = await this.prisma.documentChunk.deleteMany({
          where: {
            documentId: doc.id,
            documentVersion: { lt: doc.activeVersion },
          },
        });
        // section 与 chunk 生命周期一致：只清 chunk 会留下永不使用的章节行，
        // 回滚后 manifest 与检索原子也会对不上。两边用同一个版本条件成对删除。
        await this.prisma.documentSection.deleteMany({
          where: {
            documentId: doc.id,
            documentVersion: { lt: doc.activeVersion },
          },
        });

        await this.meilisearchService.deleteChunkVersionsBelow(
          doc.id,
          doc.activeVersion,
        );
        // Meili 的 section 索引同样按版本成对清理：只清 chunk 侧会让回滚后的
        // broad 检索命中已删除旧版本，出现「正文在、摘要也在」的幻影结果。
        await this.meilisearchService.deleteSectionVersionsBelow(
          doc.id,
          doc.activeVersion,
        );

        documents += 1;
        chunks += count ?? 0;
        this.logger.log(
          `[kb.version.purged] doc=${doc.id} active=${doc.activeVersion} chunks=${count}`,
        );
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unknown error';
        this.logger.error(
          `[kb.version.purged] doc=${doc.id} failed: ${message}`,
        );
      }
    }

    return { documents, chunks };
  }

  private async switchTo(
    documentId: string,
    targetVersion: number,
    trigger: KbPublishTrigger,
  ): Promise<ActivateResult> {
    const doc = await this.prisma.knowledgeDocument.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        activeVersion: true,
        domain: true,
        docId: true,
        title: true,
        locale: true,
        contentType: true,
        keywords: true,
        contentHash: true,
        candidateTargetDomain: true,
        tenantId: true,
        deletedAt: true,
      },
    });

    if (!doc) return { switched: false, reason: 'not-found' };
    // 已删文档不参与激活/回滚：内容在回收站里，切版本没有意义且会绕过恢复流程。
    if (doc.deletedAt) return { switched: false, reason: 'deleted' };

    const chunks = await this.prisma.documentChunk.findMany({
      where: { documentId },
      select: { id: true, documentVersion: true },
    });
    // section 与 chunk 同生命周期：两侧的 active flag 必须同时翻，
    // 否则 broad 检索仍可能命中旧版本的章节。
    const sections = await this.prisma.documentSection.findMany({
      where: { documentId },
      select: { id: true, documentVersion: true },
    });

    if (doc.activeVersion === targetVersion) {
      // 幂等，但仍要重刷标记：reindex / processStep 这类「按同一版本号重建」
      // 的路径，重建出来的条目都是 isActiveVersion=false，
      // 这里短路不翻，BM25 层就永久空了。
      await this.flipActiveFlagsOrRestore(
        chunks,
        sections,
        targetVersion,
        doc.activeVersion,
      );
      // reindex / processStep 会按同一版本号重建条目，这里虽然不是 CAS 切换，
      // 但对外内容已经变化，仍要发事件（补偿扫描也会据此补生成）。
      this.emitPublished(doc, targetVersion, targetVersion, trigger, true);
      return { switched: true, reason: 'already-active' };
    }

    const total = await this.prisma.documentChunk.count({
      where: { documentId, documentVersion: targetVersion },
    });
    if (total === 0) return { switched: false, reason: 'no-chunks' };

    // embedding 是 Unsupported("vector(1024)") 类型，Prisma 不能在 where 里判空，
    // 只能用原生 SQL 数一遍。
    const rows = await this.prisma.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT COUNT(*)::int AS count
         FROM document_chunks
        WHERE document_id = $1
          AND document_version = $2
          AND embedding IS NOT NULL`,
      documentId,
      targetVersion,
    );
    const ready = Number(rows?.[0]?.count ?? 0);
    if (ready !== total) {
      this.logger.warn(
        `[kb.version.failed] doc=${documentId} v=${targetVersion} ` +
          `reason=chunks-not-ready (${ready}/${total})`,
      );
      return { switched: false, reason: 'chunks-not-ready' };
    }

    const previousVersion = doc.activeVersion;

    // 先做会失败的那一步：它抛了，PG 还没动，等于什么都没发生。
    // chunk 与 section 两侧都要翻；任何一侧失败都补偿回切换前的版本，
    // 不允许「正文索引说新版、章节索引还是旧版」的混合状态对外服务。
    await this.flipActiveFlagsOrRestore(
      chunks,
      sections,
      targetVersion,
      previousVersion,
    );

    // CAS + 审计同事务：
    // - CAS 以「当前 activeVersion」为条件，防止两个请求同时切换；
    // - 回滚是高风险操作，审计写失败必须让整个切换失败（fail-closed）。
    try {
      await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.knowledgeDocument.updateMany({
          where: { id: documentId, activeVersion: previousVersion },
          data: { activeVersion: targetVersion, activeVersionAt: new Date() },
        });
        if (count !== 1) throw new CasConflictError();

        if (trigger === 'rollback') {
          await this.auditLog.recordTx(tx, {
            module: AUDIT_MODULE.KNOWLEDGE,
            action: AUDIT_ACTION.KNOWLEDGE_ROLLBACK,
            target: documentId,
            from: `v${previousVersion}`,
            to: `v${targetVersion}`,
          });
        }
      });
    } catch (error) {
      // 事务没提交：Meili 标记已经翻过，必须补偿回切换前的状态。
      // 两侧一起翻回，保证 chunk 与 section 索引不会互相矛盾。
      await this.flipActiveFlags(chunks, sections, previousVersion);
      if (error instanceof CasConflictError) {
        return { switched: false, reason: 'cas-failed' };
      }
      throw error;
    }

    this.logger.log(
      `[kb.version.switched] doc=${documentId} ${previousVersion} -> ${targetVersion} ` +
        `chunks=${total}`,
    );

    // 记录「知识库变过」：下一轮对话用它与用户上次的纪元比较，决定要不要告知。
    // 失败只是少一次告知，不能影响已经完成的切换。
    try {
      await this.redisService?.set(KB_EPOCH_KEY, String(Date.now()));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[kb.version.switched] epoch bump failed: ${message}`);
    }

    this.emitPublished(doc, targetVersion, previousVersion, trigger, true);

    return { switched: true };
  }

  /**
   * 目标版本翻 true、其余版本翻 false。
   * chunk 与 section 是同一份内容的两种索引，必须一起翻：只翻一侧，
   * 另一侧会继续对外提供旧版本。
   */
  private async flipActiveFlags(
    chunks: VersionedRow[],
    sections: VersionedRow[],
    activeVersion: number,
  ): Promise<void> {
    await this.meilisearchService.setChunkActiveFlags(
      chunks.map((c) => ({
        chunkId: c.id,
        isActiveVersion: c.documentVersion === activeVersion,
      })),
    );
    await this.meilisearchService.setSectionActiveFlags(
      sections.map((s) => ({
        sectionId: s.id,
        isActiveVersion: s.documentVersion === activeVersion,
      })),
    );
  }

  /**
   * 翻两侧标记；任一侧失败就把两侧一起翻回 restoreVersion 再抛出。
   * 翻成功 chunk、失败 section 时，如果只补偿 chunk，两本索引就会停在
   * 互相矛盾的版本上，所以补偿也必须是「两侧一起」。
   */
  private async flipActiveFlagsOrRestore(
    chunks: VersionedRow[],
    sections: VersionedRow[],
    activeVersion: number,
    restoreVersion: number,
  ): Promise<void> {
    try {
      await this.flipActiveFlags(chunks, sections, activeVersion);
    } catch (error) {
      try {
        await this.flipActiveFlags(chunks, sections, restoreVersion);
      } catch (compensateError) {
        const message =
          compensateError instanceof Error
            ? compensateError.message
            : 'Unknown error';
        this.logger.error(
          `[kb.version.compensate] restore to v${restoreVersion} failed: ${message}`,
        );
      }
      throw error;
    }
  }

  /**
   * 发布事件只记录、不影响切换。
   * 监听器/队列失败都不能让已经完成的发布变成失败。
   */
  private emitPublished(
    doc: PublishedDocumentMeta,
    documentVersion: number,
    previousVersion: number,
    trigger: KbPublishTrigger,
    switched: boolean,
  ): void {
    if (!this.eventEmitter) return;

    const payload: KbDocumentPublishedEvent = {
      documentId: doc.id,
      documentVersion,
      previousVersion,
      domain: doc.domain,
      docId: doc.docId,
      title: doc.title,
      locale: doc.locale,
      contentType: doc.contentType,
      keywords: doc.keywords ?? [],
      contentHash: doc.contentHash,
      candidateTargetDomain: doc.candidateTargetDomain,
      trigger,
      switched,
      publishedAt: new Date().toISOString(),
      tenantId: doc.tenantId,
    };

    try {
      // emit 是同步派发；监听器里的异步入队由监听器自己 catch。
      this.eventEmitter.emit(KB_DOCUMENT_PUBLISHED, payload);
      this.logger.log(
        `[kb.document.published] doc=${doc.id} v=${documentVersion} trigger=${trigger}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `[kb.document.published] emit failed: doc=${doc.id} v=${documentVersion} ${message}`,
      );
    }
  }
}
