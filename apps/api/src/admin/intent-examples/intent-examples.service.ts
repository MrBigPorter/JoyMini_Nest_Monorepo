import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { AiService } from '@api/common/ai/ai.service';
import { ConfigService } from '@nestjs/config';
import { MeilisearchService } from '@api/common/meilisearch/meilisearch.service';
import { IntentClassifier } from '@api/client/ai-customer/graph/utils/intent-classifier';
import { resolveLlmConfig } from '@api/client/ai-customer/graph/llm-config.util';
import { INTENT_EXAMPLE_GROUPS } from '@api/client/ai-customer/graph/agents/prompts/intent-examples';
import { getIntentDomains } from '@api/client/ai-customer/graph/config/intent-domain-registry';
import { md5 } from '@api/common/crypto.util';
import { EMBEDDING_QUEUE } from '@api/common/ai/queues/embedding/embedding-queue.constants';
import type { EmbeddingJobData } from '@api/common/ai/queues/embedding/embedding.processor';

type EmbeddingJobMeta = Pick<
  EmbeddingJobData,
  'source' | 'candidateId' | 'locale' | 'normalizedHash'
>;
import {
  IntentExampleGroupResponseDto,
  IntentExampleSectionDto,
  UpdateIntentExamplesResponseDto,
  TestClassificationResponseDto,
} from './dto/intent-examples-response.dto';
import { writeIntentExampleSnapshot } from './intent-example-version.util';

@Injectable()
export class IntentExamplesService {
  private readonly logger = new Logger(IntentExamplesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly aiService: AiService,
    private readonly meilisearchService: MeilisearchService,
    private readonly configService: ConfigService,
    @InjectQueue(EMBEDDING_QUEUE)
    private readonly embeddingQueue: Queue<EmbeddingJobData>,
    private readonly auditLog: AuditLogService,
  ) {}

  /**
   * Get all domains' example sentences.
   *
   * DB-first: reads distinct domains from intent_examples table,
   * then merges with INTENT_EXAMPLE_GROUPS for metadata.
   * Admin-created domains (not in INTENT_EXAMPLE_GROUPS) appear with isAdminCreated=true.
   */
  async getAll(): Promise<IntentExampleGroupResponseDto[]> {
    // 1. Read ALL distinct domains from intent_examples (the source of truth)
    const dbDomains = await this.prisma.$queryRawUnsafe<{ domain: string }[]>(
      `SELECT DISTINCT domain FROM intent_examples ORDER BY domain`,
    );

    // 2. Read config metadata (sections, updatedAt, updatedBy)
    const configs = await this.prisma.intentExampleConfig.findMany();
    const configMap = new Map(configs.map((c) => [c.domain, c]));

    // 3. Build response: DB domains first, then code-defined domains not yet in DB
    const seen = new Set<string>();
    const result: IntentExampleGroupResponseDto[] = [];
    // Build a lookup map for INTENT_EXAMPLE_GROUPS (seed data)
    const examplesMap = new Map(INTENT_EXAMPLE_GROUPS.map((g) => [g.name, g]));

    for (const { domain } of dbDomains) {
      seen.add(domain);
      const config = configMap.get(domain);
      const codeGroup = examplesMap.get(domain);
      const parsed = config
        ? this.parseConfigSentences(config.sentences)
        : null;

      result.push({
        name: domain,
        examples: parsed?.flat ?? [],
        sections: parsed?.sections,
        requiredTags: codeGroup?.requiredTags,
        hasAdminOverride: !!config,
        updatedAt: config?.updatedAt?.toISOString() ?? null,
        isAdminCreated: !codeGroup,
      });
    }

    // Add registry domains not yet present in intent_examples.
    // 注册表是唯一来源：停用的域不会出现，也不会再靠 TS 常量补位。
    const registry = await getIntentDomains(this.prisma);
    for (const domain of registry) {
      if (domain.type === 'transfer') continue;
      if (!seen.has(domain.label)) {
        const codeGroup = examplesMap.get(domain.label);
        result.push({
          name: domain.label,
          examples: codeGroup?.examples ?? [],
          requiredTags: codeGroup?.requiredTags,
          hasAdminOverride: false,
          updatedAt: null,
          isAdminCreated: !codeGroup,
        });
      }
    }

    return result;
  }

  /**
   * Get a single domain's example sentences.
   *
   * Reads from intent_examples table (the single source of truth).
   * Falls back to TS defaults if no data in intent_examples.
   */
  async getByDomain(domain: string): Promise<IntentExampleGroupResponseDto> {
    // 注册表口径与 createDomain 保持一致：未注册/已停用的域都不可读写。
    const domains = await getIntentDomains(this.prisma);
    const validDomain = domains.find((d) => d.label === domain);
    if (!validDomain) {
      throw new NotFoundException(`Domain "${domain}" not found`);
    }

    const group = INTENT_EXAMPLE_GROUPS.find((g) => g.name === domain);

    // Read actual sentences from intent_examples
    const dbRows = await this.prisma.$queryRawUnsafe<{ sentence: string }[]>(
      `SELECT sentence FROM intent_examples WHERE domain = $1 ORDER BY sentence`,
      domain,
    );

    const config = await this.prisma.intentExampleConfig.findUnique({
      where: { domain },
    });

    const parsed = config ? this.parseConfigSentences(config.sentences) : null;

    return {
      name: domain,
      examples:
        dbRows.length > 0
          ? dbRows.map((r) => r.sentence)
          : (group?.examples ?? []),
      sections: parsed?.sections,
      requiredTags: group?.requiredTags,
      hasAdminOverride: !!config,
      updatedAt: config?.updatedAt?.toISOString() ?? null,
      isAdminCreated: !group,
    };
  }

  /**
   * Create a new intent domain with example sentences.
   *
   * 1. Check domain doesn't already exist
   * 2. Save config to intent_example_configs (with section structure if detected)
   * 3. Submit embedding jobs to BullMQ queue (async, non-blocking)
   */
  async createDomain(
    domain: string,
    sentences: string[],
    userId?: string,
  ): Promise<UpdateIntentExamplesResponseDto> {
    // 0. 域必须先注册（intent_domains）。新增业务域仍需要 Agent/代码，
    //    这里只允许给已存在的域补示例，避免后台造出分类器不认识的标签。
    const domains = await getIntentDomains(this.prisma);
    if (!domains.some((d) => d.label === domain)) {
      throw new BadRequestException(
        `Intent domain "${domain}" is not registered. Register it in intent_domains first.`,
      );
    }

    // 1. Check domain doesn't already exist in intent_examples
    const existing = await this.prisma.$queryRawUnsafe<{ cnt: number }[]>(
      `SELECT COUNT(*) as cnt FROM intent_examples WHERE domain = $1`,
      domain,
    );

    if (existing[0].cnt > 0) {
      throw new ConflictException(
        `Domain "${domain}" already exists in intent_examples`,
      );
    }

    // 2. Parse into sections (detect coupon.ts format)
    const sections = this.parseIntoSections(sentences);
    const flatSentences = sections.flatMap((s) => s.sentences);
    const newHash = md5(JSON.stringify(flatSentences));

    // Save config with structured sections
    const sentencesJson = JSON.stringify({
      flat: flatSentences,
      sections,
    });
    await this.prisma.$transaction(async (tx) => {
      const config = await tx.intentExampleConfig.create({
        data: {
          domain,
          sentences: sentencesJson,
          configHash: newHash,
          updatedBy: userId,
        },
      });
      await writeIntentExampleSnapshot(tx, {
        domain,
        version: config.version,
        sentences: sentencesJson,
        configHash: newHash,
        mode: 'create',
        actorId: userId ?? null,
      });
    });

    // 3. Submit embedding jobs to BullMQ queue (async, non-blocking)
    // 🏪 类比：服务员把化验单贴在窗口上，不用等结果出来
    const jobCount = await this.submitEmbeddingJobs(
      domain,
      flatSentences,
      newHash,
    );

    this.logger.log(
      `Created domain "${domain}": ${jobCount}/${flatSentences.length} embedding jobs submitted to queue`,
    );

    await this.recordSentenceCount(
      domain,
      AUDIT_ACTION.INTENT_CREATE,
      0,
      flatSentences.length,
    );

    return { domain, count: jobCount };
  }

  /**
   * Update a domain's example sentences.
   *
   * Supports two modes:
   * - 'replace' (default): delete old vectors, insert new
   * - 'append': keep existing vectors, insert only new sentences (deduplicate by text)
   */
  async updateDomain(
    domain: string,
    sentences: string[],
    mode: 'append' | 'replace' = 'replace',
    userId?: string,
    expectedVersion?: number,
  ): Promise<UpdateIntentExamplesResponseDto> {
    // 注册表是唯一校验口径：未注册/停用的域不能更新示例。
    const domains = await getIntentDomains(this.prisma);
    if (!domains.some((d) => d.label === domain)) {
      throw new NotFoundException(`Domain "${domain}" not found`);
    }

    if (mode === 'append') {
      return this.appendToDomain(domain, sentences, userId);
    }

    // 'replace' mode: full replacement
    return this.replaceDomain(domain, sentences, userId, undefined, {
      expectedVersion,
      mode: 'replace',
    });
  }

  /**
   * 候选审核专用入口：同时写 config 层（管理端可见、reindexDomain 不丢）
   * 与运行层（分类器可见），并带上 KB_CANDIDATE 溯源。
   * 应用服务是唯一写入口，审核控制器不直接碰这两张表。
   */
  async appendCandidateExample(
    domain: string,
    text: string,
    candidate: { id: string; locale?: string; normalizedHash?: string },
    userId?: string,
  ): Promise<UpdateIntentExamplesResponseDto> {
    const domains = await getIntentDomains(this.prisma);
    if (!domains.some((d) => d.label === domain)) {
      throw new NotFoundException(`Domain "${domain}" not found`);
    }

    return this.appendToDomain(domain, [text], userId, {
      source: 'KB_CANDIDATE',
      candidateId: candidate.id,
      locale: candidate.locale,
      normalizedHash: candidate.normalizedHash,
    });
  }

  /**
   * Append new sentences to an existing domain (deduplicate by text).
   */
  private async appendToDomain(
    domain: string,
    newSentences: string[],
    userId?: string,
    meta?: EmbeddingJobMeta,
  ): Promise<UpdateIntentExamplesResponseDto> {
    // Read existing sentences from intent_examples
    const existing = await this.prisma.$queryRawUnsafe<{ sentence: string }[]>(
      `SELECT sentence FROM intent_examples WHERE domain = $1`,
      domain,
    );

    const existingSet = new Set(existing.map((r) => r.sentence));
    const trulyNew = newSentences.filter((s) => !existingSet.has(s));

    // 候选批准链路（meta 存在）由候选审核自己写审计，这里不重复记。
    if (!meta) {
      await this.recordSentenceCount(
        domain,
        AUDIT_ACTION.INTENT_APPEND,
        existing.length,
        existing.length + trulyNew.length,
      );
    }

    if (trulyNew.length === 0) {
      this.logger.log(
        `Append to "${domain}": 0 new sentences (all duplicates)`,
      );
      return { domain, count: 0 };
    }

    // Read existing config to update sections
    const config = await this.prisma.intentExampleConfig.findUnique({
      where: { domain },
    });

    // Parse new sentences into sections for config update
    const newSections = this.parseIntoSections(trulyNew);
    const newHash = md5(
      JSON.stringify([...existing.map((r) => r.sentence), ...trulyNew]),
    );

    // Update config: merge sections. 没有 admin override 时也要建一条，
    // 否则候选批准只写了运行表，管理端 / reindexDomain 看不到这条例句。
    // 配置行与版本快照同事务，version 由数据库原子递增。
    await this.prisma.$transaction(async (tx) => {
      let configVersion: number;
      let sentencesJson: string;

      if (config) {
        const parsed = this.parseConfigSentences(config.sentences);
        const mergedSections = this.mergeSections(
          parsed?.sections ?? [],
          newSections,
        );
        const allFlat = mergedSections.flatMap((s) => s.sentences);
        sentencesJson = JSON.stringify({
          flat: allFlat,
          sections: mergedSections,
        });

        const updated = await tx.intentExampleConfig.update({
          where: { domain },
          data: {
            sentences: sentencesJson,
            configHash: newHash,
            updatedBy: userId,
            version: { increment: 1 },
          },
        });
        configVersion = updated.version;
      } else {
        const allFlat = [...existing.map((r) => r.sentence), ...trulyNew];
        sentencesJson = JSON.stringify({
          flat: allFlat,
          sections: this.parseIntoSections(allFlat),
        });

        const created = await tx.intentExampleConfig.create({
          data: {
            domain,
            sentences: sentencesJson,
            configHash: newHash,
            updatedBy: userId,
          },
        });
        configVersion = created.version;
      }

      await writeIntentExampleSnapshot(tx, {
        domain,
        version: configVersion,
        sentences: sentencesJson,
        configHash: newHash,
        mode: 'append',
        source: meta?.source ?? null,
        candidateId: meta?.candidateId ?? null,
        actorId: userId ?? null,
      });
    });

    // Submit only new sentences to embedding queue
    const jobCount = await this.submitEmbeddingJobs(
      domain,
      trulyNew,
      newHash,
      meta,
    );

    // BM25 索引同样要更新：只写向量不写 Meili，新句子永远不会被
    // 关键词通道命中（append 曾经漏了这一步）。
    void this.meilisearchService.indexIntentExamples(domain, [
      ...existing.map((r) => r.sentence),
      ...trulyNew,
    ]);

    this.logger.log(
      `Appended to "${domain}": ${jobCount}/${trulyNew.length} embedding jobs submitted to queue`,
    );

    return { domain, count: jobCount };
  }

  /**
   * Replace all sentences for a domain (delete old, insert new).
   */
  private async replaceDomain(
    domain: string,
    sentences: string[],
    userId?: string,
    auditAction: string = AUDIT_ACTION.INTENT_REPLACE,
    opts: { expectedVersion?: number; mode?: 'replace' | 'reindex' } = {},
  ): Promise<UpdateIntentExamplesResponseDto> {
    // Parse into sections
    const sections = this.parseIntoSections(sentences);
    const flatSentences = sections.flatMap((s) => s.sentences);
    const newHash = md5(JSON.stringify(flatSentences));
    const sentencesJson = JSON.stringify({ flat: flatSentences, sections });

    // 替换前句子数：审计要能回答「这次替换改变了多少」。
    const beforeCount = await this.prisma.intentExample.count({
      where: { domain },
    });

    // 配置、快照、运行表删除同事务：要么整域切到新例句，要么都不变。
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.intentExampleConfig.findUnique({
        where: { domain },
      });

      if (opts.expectedVersion !== undefined) {
        if (!existing) {
          throw new ConflictException(
            `Domain "${domain}" has no config version to compare`,
          );
        }
        if (existing.version !== opts.expectedVersion) {
          throw new ConflictException(
            `Domain "${domain}" 已被其他操作更新（期望 v${opts.expectedVersion}，当前 v${existing.version}），请刷新后重试`,
          );
        }
      }

      let configVersion: number;
      if (existing) {
        const { count } = await tx.intentExampleConfig.updateMany({
          where: {
            domain,
            ...(opts.expectedVersion !== undefined
              ? { version: opts.expectedVersion }
              : {}),
          },
          data: {
            sentences: sentencesJson,
            configHash: newHash,
            updatedBy: userId,
            version: { increment: 1 },
          },
        });
        if (count !== 1) {
          throw new ConflictException(
            `Domain "${domain}" 已被其他操作更新，请刷新后重试`,
          );
        }
        const next = await tx.intentExampleConfig.findUniqueOrThrow({
          where: { domain },
        });
        configVersion = next.version;
      } else {
        const created = await tx.intentExampleConfig.create({
          data: {
            domain,
            sentences: sentencesJson,
            configHash: newHash,
            updatedBy: userId,
          },
        });
        configVersion = created.version;
      }

      // Delete old vectors inside the same transaction; rollback restores them.
      await tx.$executeRawUnsafe(
        `DELETE FROM intent_examples WHERE domain = $1`,
        domain,
      );

      // 配置外的已生效候选失去载体，必须同步标成 SUPERSEDED，否则候选台
      // 会一直显示「已生效」，点撤销只会删到 0 行。
      await this.reconcileExampleCandidates(tx, domain, flatSentences);

      await writeIntentExampleSnapshot(tx, {
        domain,
        version: configVersion,
        sentences: sentencesJson,
        configHash: newHash,
        mode: opts.mode ?? 'replace',
        actorId: userId ?? null,
      });
    });

    // Submit all sentences to embedding queue
    const jobCount = await this.submitEmbeddingJobs(
      domain,
      flatSentences,
      newHash,
    );

    // Sync to Meilisearch for BM25 hybrid search (fire-and-forget)
    this.meilisearchService.indexIntentExamples(domain, flatSentences);

    this.logger.log(
      `Replaced domain "${domain}": ${jobCount}/${flatSentences.length} embedding jobs submitted to queue`,
    );

    await this.recordSentenceCount(
      domain,
      auditAction,
      beforeCount,
      flatSentences.length,
    );

    return { domain, count: jobCount };
  }

  /**
   * Re-index (re-generate embeddings) for a domain.
   * Useful when embedding model changes or some vectors failed.
   */
  async reindexDomain(
    domain: string,
  ): Promise<UpdateIntentExamplesResponseDto> {
    const config = await this.prisma.intentExampleConfig.findUnique({
      where: { domain },
    });

    if (!config) {
      // No admin override — re-index from TS constants
      const group = INTENT_EXAMPLE_GROUPS.find((g) => g.name === domain);
      if (group) {
        return this.replaceDomain(
          domain,
          group.examples,
          undefined,
          AUDIT_ACTION.INTENT_REINDEX,
          { mode: 'reindex' },
        );
      }
      // Domain has no code examples and no admin config — nothing to reindex
      const domains = await getIntentDomains(this.prisma);
      if (domains.some((d) => d.label === domain)) {
        throw new NotFoundException(
          `Domain "${domain}" has no example sentences yet. Please add examples via Admin panel first.`,
        );
      }
      throw new NotFoundException(`Domain "${domain}" not found`);
    }

    const parsed = this.parseConfigSentences(config.sentences);
    return this.replaceDomain(
      domain,
      parsed?.flat ?? [],
      undefined,
      AUDIT_ACTION.INTENT_REINDEX,
      { mode: 'reindex' },
    );
  }

  // ============================================================
  // 版本快照
  // ============================================================

  async listVersions(
    domain: string,
    opts: { cursor?: number; pageSize?: number } = {},
  ) {
    const pageSize = Math.min(Math.max(opts.pageSize ?? 20, 1), 100);
    const rows = await this.prisma.intentExampleVersion.findMany({
      where: {
        domain,
        ...(opts.cursor ? { version: { lt: opts.cursor } } : {}),
      },
      orderBy: { version: 'desc' },
      take: pageSize + 1,
    });

    const hasMore = rows.length > pageSize;
    const page = hasMore ? rows.slice(0, pageSize) : rows;
    const list = page.map(({ sentences, ...rest }) => {
      const parsed = this.parseConfigSentences(sentences);
      return {
        ...rest,
        sentenceCount: parsed?.flat.length ?? 0,
        sectionCount: parsed?.sections?.length ?? 0,
      };
    });

    return {
      list,
      nextCursor: hasMore ? list[list.length - 1].version : null,
    };
  }

  async getVersion(domain: string, version: number) {
    const snapshot = await this.prisma.intentExampleVersion.findUnique({
      where: { domain_version: { domain, version } },
    });
    if (!snapshot) {
      throw new NotFoundException(
        `Domain "${domain}" has no version v${version}`,
      );
    }
    return snapshot;
  }

  /**
   * 按快照恢复域例句：写新版本（version+1）→ 重删运行表 → 重建向量。
   * 不直接复用旧向量，避免与当前分类器的 configHash 脱节。
   */
  async rollback(
    domain: string,
    toVersion: number,
    input: { expectedVersion: number; reason?: string },
    actorId?: string,
  ) {
    const snapshot = await this.getVersion(domain, toVersion);
    const parsed = this.parseConfigSentences(snapshot.sentences);
    if (!parsed) {
      throw new BadRequestException(
        `Domain "${domain}" v${toVersion} snapshot is malformed`,
      );
    }

    const newVersion = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.intentExampleConfig.findUnique({
        where: { domain },
      });
      if (!existing) {
        throw new ConflictException(
          `Domain "${domain}" has no config to roll back`,
        );
      }

      const { count } = await tx.intentExampleConfig.updateMany({
        where: { domain, version: input.expectedVersion },
        data: {
          sentences: snapshot.sentences,
          configHash: snapshot.configHash,
          updatedBy: actorId,
          version: { increment: 1 },
        },
      });
      if (count !== 1) {
        throw new ConflictException(
          `Domain "${domain}" 已被其他操作更新（期望 v${input.expectedVersion}），请刷新后重试`,
        );
      }

      const next = await tx.intentExampleConfig.findUniqueOrThrow({
        where: { domain },
      });

      await tx.$executeRawUnsafe(
        `DELETE FROM intent_examples WHERE domain = $1`,
        domain,
      );

      // 回滚后配置里已不存在的候选句子标成 SUPERSEDED；因回滚重新回到
      // 配置中的句子恢复 APPLIED —— 状态始终与配置内容对齐。
      await this.reconcileExampleCandidates(tx, domain, parsed.flat);

      await writeIntentExampleSnapshot(tx, {
        domain,
        version: next.version,
        sentences: snapshot.sentences,
        configHash: snapshot.configHash,
        mode: 'rollback',
        source: `v${toVersion}`,
        actorId: actorId ?? null,
      });

      await this.auditLog.recordTx(tx, {
        module: AUDIT_MODULE.INTENT_EXAMPLES,
        action: AUDIT_ACTION.INTENT_ROLLBACK,
        target: domain,
        from: `v${input.expectedVersion}`,
        to: `v${next.version}`,
        reason: input.reason,
      });

      return next.version;
    });

    const jobCount = await this.submitEmbeddingJobs(
      domain,
      parsed.flat,
      snapshot.configHash,
    );
    this.meilisearchService.indexIntentExamples(domain, parsed.flat);

    this.logger.log(
      `Rolled back "${domain}" to v${toVersion} as v${newVersion}: ${jobCount}/${parsed.flat.length} embedding jobs submitted`,
    );

    return {
      domain,
      count: jobCount,
      newVersion,
      restoredFromVersion: toVersion,
    };
  }

  /**
   * 域例句集合整体变更后（替换 / 回滚），让已生效候选与配置内容对齐：
   * - 句子已不在配置中 → APPLIED 标为 SUPERSEDED；
   * - 句子因回滚重新回到配置 → SUPERSEDED 恢复 APPLIED（仅限真正被应用过
   *   的候选：appliedAt 非空，排除 reconcile 把 PENDING 直接标记的情形）。
   * 以 domain + text 对齐，因为运行表在重建后不再保留候选溯源。
   */
  private async reconcileExampleCandidates(
    tx: Prisma.TransactionClient,
    domain: string,
    sentences: string[],
  ): Promise<void> {
    const superseded = await tx.kbGenerationCandidate.updateMany({
      where: {
        kind: 'INTENT_EXAMPLE',
        status: 'APPLIED',
        targetDomain: domain,
        text: { notIn: sentences },
      },
      data: { status: 'SUPERSEDED' },
    });

    const restored =
      sentences.length === 0
        ? { count: 0 }
        : await tx.kbGenerationCandidate.updateMany({
            where: {
              kind: 'INTENT_EXAMPLE',
              status: 'SUPERSEDED',
              targetDomain: domain,
              appliedAt: { not: null },
              text: { in: sentences },
            },
            data: { status: 'APPLIED' },
          });

    if (superseded.count || restored.count) {
      this.logger.log(
        `[intent-examples] "${domain}" candidate status aligned: ` +
          `superseded=${superseded.count}, restored=${restored.count}`,
      );
    }
  }

  /**
   * 撤销候选批准：移除该候选正文的运行层例句，写新 config 快照并重建索引。
   * 与 `appendCandidateExample` 对称。运行层按 `domain + sentence` 删除，
   * 不再依赖 `candidate_id`：回滚/替换会清表重建，重建后的行没有
   * KB_CANDIDATE 溯源（source 全为 SEED），按 candidate_id 会删不到。
   */
  async removeCandidateExample(
    domain: string,
    candidate: { id: string; text: string },
    actorId?: string,
  ): Promise<{ removed: number; count: number; newVersion: number }> {
    const config = await this.prisma.intentExampleConfig.findUnique({
      where: { domain },
    });
    if (!config) {
      throw new NotFoundException(`Domain "${domain}" has no config to undo`);
    }
    const parsed = this.parseConfigSentences(config.sentences);
    if (!parsed) {
      throw new BadRequestException(`Domain "${domain}" config is malformed`);
    }

    const sections = (
      parsed.sections ?? [{ section: 'General', sentences: parsed.flat }]
    )
      .map((section) => ({
        section: section.section,
        sentences: section.sentences.filter((s) => s !== candidate.text),
      }))
      .filter((section) => section.sentences.length > 0);
    const flat = sections.flatMap((section) => section.sentences);
    const removed = parsed.flat.length - flat.length;
    const newHash = md5(JSON.stringify(flat));
    const sentencesJson = JSON.stringify({ flat, sections });

    const newVersion = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.intentExampleConfig.updateMany({
        where: { domain, version: config.version },
        data: {
          sentences: sentencesJson,
          configHash: newHash,
          updatedBy: actorId,
          version: { increment: 1 },
        },
      });
      if (count !== 1) {
        throw new ConflictException(
          `Domain "${domain}" 已被其他操作更新，请刷新后重试`,
        );
      }
      const next = await tx.intentExampleConfig.findUniqueOrThrow({
        where: { domain },
      });

      await tx.$executeRawUnsafe(
        `DELETE FROM intent_examples WHERE domain = $1 AND sentence = $2`,
        domain,
        candidate.text,
      );

      await writeIntentExampleSnapshot(tx, {
        domain,
        version: next.version,
        sentences: sentencesJson,
        configHash: newHash,
        mode: 'undo-candidate',
        // source 列只有 varchar(32)，不能拼 `candidate:<id>`（cuid 25 位，必然超长）。
        // 候选 ID 单独存 candidateId，这里只记来源类型。
        source: 'kb-candidate',
        candidateId: candidate.id,
        actorId: actorId ?? null,
      });

      return next.version;
    });

    // 其余句子的向量行原封不动：它们的文本没变，向量也就没变；而 configHash
    // 只是批次追踪字段，没有任何查询按它过滤。若在这里全量重嵌，只会把整个
    // 域再插一份重复副本（库里旧 hash 的行不会删）。所以这里只删了上面那条
    // 句子的向量行（同句子历史重复行一并清掉）、重建 BM25 索引，不再提交
    // embedding 任务。
    this.meilisearchService.indexIntentExamples(domain, flat);

    this.logger.log(
      `Undid candidate=${candidate.id} in "${domain}" as v${newVersion}: ` +
        `removed=${removed}, remaining=${flat.length}`,
    );

    // count 语义：撤销后该域剩余的例句数（不再表示提交的 embedding 任务数）。
    return { removed, count: flat.length, newVersion };
  }

  /**
   * Test classification with a user input.
   */
  async testClassification(
    input: string,
  ): Promise<TestClassificationResponseDto> {
    // 与聊天 / 判官共用同一套 LLM 解析：漏配 AI_LLM_TYPE 时不能退回
    // localhost Ollama；原实现还错读了 OLLAMA_BASE_URL（少 AI_ 前缀）。
    const llmConfig = resolveLlmConfig(this.configService);
    const classifier = new IntentClassifier(
      this.aiService,
      this.prisma,
      this.meilisearchService,
      llmConfig,
    );
    const result = await classifier.classify(input);
    return {
      intent: result.intent,
      labels: result.labels,
      method: result.method,
      rawTop5: result.rawTop5,
    };
  }

  // ============================================================
  // Private helpers
  // ============================================================

  /** 写一条意图示例审计：只记句子数变化，不落句子正文。 */
  private async recordSentenceCount(
    domain: string,
    action: string,
    before: number,
    after: number,
  ): Promise<void> {
    await this.auditLog.record({
      module: AUDIT_MODULE.INTENT_EXAMPLES,
      action,
      target: domain,
      from: `sentences=${before}`,
      to: `sentences=${after}`,
    });
  }

  /**
   * Submit embedding jobs to BullMQ queue.
   *
   * 🏪 餐厅类比：服务员把化验单贴在窗口上
   * ────────────────────────────────────────────────────────────
   * 之前（旧代码）：服务员亲自跑化验室，一次等所有结果出来
   *   问题：30 个样本 × 5 秒 = 150 秒 > 120 秒超时
   *
   * 现在（新代码）：服务员把化验单贴在窗口上就回去工作了
   *   好处：
   *   1. API 立即返回（不再等待所有 embedding 完成）
   *   2. 化验室工作人员（EmbeddingProcessor）自己控制节奏
   *   3. concurrency:2 保证 Ollama 不被太多请求打爆
   *   4. 如果某个样本失败，自动重试（最多 3 次）
   *
   * @param domain 意图域名
   * @param sentences 要向量化的句子列表
   * @param configHash 配置哈希（用于追踪批次）
   * @returns 成功提交的任务数
   */

  private async submitEmbeddingJobs(
    domain: string,
    sentences: string[],
    configHash: string,
    meta?: EmbeddingJobMeta,
  ): Promise<number> {
    let submittedCount = 0;

    for (const sentence of sentences) {
      try {
        await this.embeddingQueue.add(
          'embed-sentence',
          {
            domain,
            sentence,
            configHash,
            ...meta,
          },
          {
            // 任务优先级：数字越小优先级越高
            priority: 1,
            // 失败时最多重试 3 次
            attempts: 3,
            // 重试延迟：第一次 5 秒，第二次 10 秒，第三次 15 秒
            backoff: {
              type: 'exponential',
              delay: 5000,
            },
          },
        );
        submittedCount++;
      } catch (error: any) {
        this.logger.error(
          `Failed to submit embedding job for "${sentence.slice(0, 40)}..." in "${domain}": ${error.message}`,
        );
      }
    }

    return submittedCount;
  }

  /**
   * Parse the config.sentences JSON field.
   * Supports both old format (flat string[]) and new format ({ flat, sections }).
   */
  private parseConfigSentences(
    raw: string,
  ): { flat: string[]; sections?: IntentExampleSectionDto[] } | null {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        // Old format: flat string[]
        return { flat: parsed };
      }
      if (parsed && Array.isArray(parsed.flat)) {
        // New format: { flat: string[], sections?: [...] }
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Parse a flat string array into structured sections.
   *
   * Detects coupon.ts format where sentences are organized by section comments.
   * If no section structure is detected, wraps all sentences in a single "General" section.
   */
  private parseIntoSections(sentences: string[]): IntentExampleSectionDto[] {
    // We can't detect sections from a flat array alone,
    // so we wrap in a single "General" section.
    // The frontend will parse sections from the pasted format before sending.
    return [{ section: 'General', sentences: [...sentences] }];
  }

  /**
   * Merge existing sections with new sections (for append mode).
   * Matches by section name, appends to existing or creates new.
   */
  private mergeSections(
    existing: IntentExampleSectionDto[],
    incoming: IntentExampleSectionDto[],
  ): IntentExampleSectionDto[] {
    const map = new Map<string, string[]>();
    for (const s of existing) {
      map.set(s.section, [...s.sentences]);
    }
    for (const s of incoming) {
      const existingSentences = map.get(s.section) ?? [];
      const set = new Set(existingSentences);
      for (const sentence of s.sentences) {
        if (!set.has(sentence)) {
          existingSentences.push(sentence);
          set.add(sentence);
        }
      }
      map.set(s.section, existingSentences);
    }
    return Array.from(map.entries()).map(([section, sentences]) => ({
      section,
      sentences,
    }));
  }

  /** Generate a short unique ID */
  private generateId(): string {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
}
