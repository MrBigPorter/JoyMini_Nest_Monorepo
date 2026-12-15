import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { getAiConfigEntry } from '@api/admin/ai-config/ai-config.runtime';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import {
  AUDIT_ACTION,
  AUDIT_MODULE,
} from '@api/common/audit/audit-log.constants';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { createLLM } from '@api/client/ai-customer/graph/llm-factory';
import { buildAgentPrompt } from '@api/client/ai-customer/graph/agents/prompt-builder';
import { AgentPromptConfig } from '@api/client/ai-customer/graph/agents/prompt-builder';
import { ToolRegistryService } from '@api/client/ai-customer/graph/tools/tool-registry.service';
import { validatePromptConfig } from '@api/client/ai-customer/graph/agents/prompt-config.validator';
import { RuntimeToolInfo } from '@api/client/ai-customer/graph/agents/prompt-policy';
import { CODE_PROMPTS } from '@api/client/ai-customer/graph/agents/prompts/code-prompts';
import { CreatePromptDto } from './dto/create-prompt.dto';
import { UpdatePromptDto } from './dto/update-prompt.dto';
import { QueryPromptDto } from './dto/query-prompt.dto';
import { CreatePromptVersionDto } from './dto/create-prompt-version.dto';

/**
 * Template map — 所有 Agent prompt 配置常量。
 * 用于模板预填 API；与同步、发布清单共用同一份代码登记表。
 */
const TEMPLATE_MAP: Record<
  string,
  Omit<AgentPromptConfig, 'userId'>
> = CODE_PROMPTS;

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function withoutMeta(config: unknown): Record<string, unknown> {
  const copy = { ...(config as Record<string, unknown>) };
  delete copy._meta;
  return copy;
}

@Injectable()
export class AiPromptService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AiPromptService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly toolRegistry: ToolRegistryService,
    private readonly configService: ConfigService,
    private readonly audit: AuditLogService,
  ) {}

  async create(dto: CreatePromptDto) {
    // Check uniqueness
    const existing = await this.prisma.knowledgePrompt.findUnique({
      where: { name: dto.name },
    });
    if (existing) {
      throw new BadRequestException(
        `Prompt with name "${dto.name}" already exists`,
      );
    }

    const prompt = await this.prisma.knowledgePrompt.create({
      data: {
        name: dto.name,
        displayName: dto.displayName,
        description: dto.description,
        category: dto.category,
        domain: dto.domain,
        activeVersion: 1,
      },
    });

    // Create initial version if config provided
    if (dto.config) {
      this.assertValidConfig(dto.config, dto.domain ?? dto.name);
      await this.prisma.knowledgePromptVersion.create({
        data: {
          promptId: prompt.id,
          version: 1,
          config: dto.config as any,
          changeLog: 'Initial version',
          isActive: true,
        },
      });
    }

    this.logger.log(`Created prompt: ${dto.name} (${prompt.id})`);
    return prompt;
  }

  async list(query: QueryPromptDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where: any = {};

    if (query.category) where.category = query.category;
    if (query.domain) where.domain = query.domain;
    if (query.status) where.status = query.status;

    const [items, total] = await Promise.all([
      this.prisma.knowledgePrompt.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: {
          versions: {
            where: { isActive: true },
            select: {
              version: true,
              config: true,
              metrics: true,
              isActive: true,
              createdAt: true,
            },
            take: 1,
          },
        },
      }),
      this.prisma.knowledgePrompt.count({ where }),
    ]);

    return { items, total, page, pageSize };
  }

  async getById(id: string) {
    const prompt = await this.prisma.knowledgePrompt.findUnique({
      where: { id },
      include: {
        versions: {
          orderBy: { version: 'desc' },
          take: 50,
        },
      },
    });

    if (!prompt) {
      throw new NotFoundException(`Prompt "${id}" not found`);
    }

    return prompt;
  }

  async update(id: string, dto: UpdatePromptDto) {
    const prompt = await this.prisma.knowledgePrompt.findUnique({
      where: { id },
    });
    if (!prompt) {
      throw new NotFoundException(`Prompt "${id}" not found`);
    }

    return this.prisma.knowledgePrompt.update({
      where: { id },
      data: {
        ...(dto.displayName !== undefined && { displayName: dto.displayName }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.status !== undefined && { status: dto.status }),
        ...(dto.tsFallback !== undefined && { tsFallback: dto.tsFallback }),
      },
    });
  }

  async delete(id: string) {
    const prompt = await this.prisma.knowledgePrompt.findUnique({
      where: { id },
    });
    if (!prompt) {
      throw new NotFoundException(`Prompt "${id}" not found`);
    }

    // Soft delete — set status to archived
    await this.prisma.knowledgePrompt.update({
      where: { id },
      data: { status: 'archived' },
    });

    this.logger.log(`Archived prompt: ${prompt.name} (${id})`);
  }

  // ---- Version Management ----

  async getVersions(promptId: string) {
    const prompt = await this.prisma.knowledgePrompt.findUnique({
      where: { id: promptId },
    });
    if (!prompt) {
      throw new NotFoundException(`Prompt "${promptId}" not found`);
    }

    return this.prisma.knowledgePromptVersion.findMany({
      where: { promptId },
      orderBy: { version: 'desc' },
      select: {
        id: true,
        version: true,
        changeLog: true,
        metrics: true,
        isActive: true,
        createdAt: true,
      },
    });
  }

  async createVersion(promptId: string, dto: CreatePromptVersionDto) {
    const prompt = await this.prisma.knowledgePrompt.findUnique({
      where: { id: promptId },
    });
    if (!prompt) {
      throw new NotFoundException(`Prompt "${promptId}" not found`);
    }

    this.assertValidConfig(
      dto.config,
      (prompt as any).domain ?? prompt.name,
    );

    // Determine next version number
    const latestVersion = await this.prisma.knowledgePromptVersion.findFirst({
      where: { promptId },
      orderBy: { version: 'desc' },
      select: { version: true },
    });

    const nextVersion = (latestVersion?.version ?? 0) + 1;

    // Create new version
    const version = await this.prisma.knowledgePromptVersion.create({
      data: {
        promptId,
        version: nextVersion,
        config: {
          ...(dto.config as any),
          _meta: { source: 'admin' },
        },
        changeLog: dto.changeLog ?? `Version ${nextVersion}`,
        isActive: false, // not active until explicitly activated
      },
    });

    this.logger.log(`Created version ${nextVersion} for prompt ${prompt.name}`);
    return version;
  }

  /**
   * 激活指定版本。
   *
   * 多实例一致性：对同一 prompt 取事务级 advisory lock，激活过程在单条
   * 交互式事务内完成，保证并发激活后至多一个 isActive=true。版本内容不可变，
   * 这里只切换 isActive 标记与 KnowledgePrompt.activeVersion。
   *
   * 审计与激活同事务：审计写失败则激活整体回滚（fail-closed）。
   */
  async activateVersion(
    promptId: string,
    version: number,
    actorId?: string | null,
  ) {
    const { from } = await this.prisma.$transaction(async (tx) => {
      await this.lockPrompt(tx, promptId);

      const prompt = await tx.knowledgePrompt.findUnique({
        where: { id: promptId },
        select: { activeVersion: true, name: true, domain: true },
      });
      if (!prompt) {
        throw new NotFoundException(`Prompt "${promptId}" not found`);
      }

      const versionRecord = await tx.knowledgePromptVersion.findFirst({
        where: { promptId, version },
        select: { id: true, config: true },
      });
      if (!versionRecord) {
        throw new NotFoundException(
          `Version ${version} not found for prompt "${promptId}"`,
        );
      }

      this.assertValidConfig(
        versionRecord.config,
        (prompt as any).domain ?? prompt.name,
      );

      await tx.knowledgePromptVersion.updateMany({
        where: { promptId, isActive: true },
        data: { isActive: false },
      });
      await tx.knowledgePromptVersion.update({
        where: { id: versionRecord.id },
        data: { isActive: true },
      });
      await tx.knowledgePrompt.update({
        where: { id: promptId },
        data: { activeVersion: version },
      });

      // 高风险：审计与激活同事务，写不进去就整体回滚。
      await this.audit.recordTx(tx, {
        module: AUDIT_MODULE.PROMPT,
        action: AUDIT_ACTION.PROMPT_ACTIVATE,
        target: promptId,
        from: prompt.activeVersion,
        to: version,
        reason: 'manual-activate',
        actorId,
      });

      return { from: prompt.activeVersion };
    });

    this.logger.log(
      `Activated version ${version} for prompt ${promptId} (from ${from})`,
    );
    return { promptId, previousVersion: from, activeVersion: version };
  }

  /**
   * 回滚到当前激活版本之前最近的版本。
   *
   * 回滚 = 重新激活 `version < activeVersion` 的最大版本；版本历史本身
   * 不改写。没有更早版本时返回可读错误，事务回滚，activeVersion 不变，
   * 也不写审计。
   */
  async rollbackVersion(promptId: string, actorId?: string | null) {
    const { from, to } = await this.prisma.$transaction(async (tx) => {
      await this.lockPrompt(tx, promptId);

      const prompt = await tx.knowledgePrompt.findUnique({
        where: { id: promptId },
        select: { activeVersion: true, name: true },
      });
      if (!prompt) {
        throw new NotFoundException(`Prompt "${promptId}" not found`);
      }

      const target = await tx.knowledgePromptVersion.findFirst({
        where: { promptId, version: { lt: prompt.activeVersion } },
        orderBy: { version: 'desc' },
        select: { id: true, version: true },
      });
      if (!target) {
        throw new BadRequestException(
          `Prompt "${prompt.name}" has no earlier version to roll back to`,
        );
      }

      await tx.knowledgePromptVersion.updateMany({
        where: { promptId, isActive: true },
        data: { isActive: false },
      });
      await tx.knowledgePromptVersion.update({
        where: { id: target.id },
        data: { isActive: true },
      });
      await tx.knowledgePrompt.update({
        where: { id: promptId },
        data: { activeVersion: target.version },
      });

      // 高风险：审计与回滚同事务，写不进去就整体回滚。
      await this.audit.recordTx(tx, {
        module: AUDIT_MODULE.PROMPT,
        action: AUDIT_ACTION.PROMPT_ROLLBACK,
        target: promptId,
        from: prompt.activeVersion,
        to: target.version,
        reason: 'rollback-to-previous-version',
        actorId,
      });

      return { from: prompt.activeVersion, to: target.version };
    });

    this.logger.log(`Rolled back prompt ${promptId} from v${from} to v${to}`);
    return { promptId, previousVersion: from, activeVersion: to };
  }

  /** 事务级 advisory lock：同一 prompt 的激活/回滚串行化。 */
  private lockPrompt(
    tx: Prisma.TransactionClient,
    promptId: string,
  ): Promise<unknown> {
    return tx.$queryRawUnsafe(
      'SELECT pg_advisory_xact_lock(hashtext($1))::text',
      promptId,
    );
  }

  async diffVersions(promptId: string, v1: number, v2: number) {
    const [version1, version2] = await Promise.all([
      this.prisma.knowledgePromptVersion.findFirst({
        where: { promptId, version: v1 },
      }),
      this.prisma.knowledgePromptVersion.findFirst({
        where: { promptId, version: v2 },
      }),
    ]);

    if (!version1) throw new NotFoundException(`Version ${v1} not found`);
    if (!version2) throw new NotFoundException(`Version ${v2} not found`);

    // Compute field-level diff
    const config1 = version1.config as Record<string, unknown>;
    const config2 = version2.config as Record<string, unknown>;
    const allKeys = new Set([...Object.keys(config1), ...Object.keys(config2)]);

    const diff: Array<{
      field: string;
      type: 'added' | 'removed' | 'modified' | 'unchanged';
      oldValue?: unknown;
      newValue?: unknown;
    }> = [];

    for (const key of allKeys) {
      if (!(key in config1)) {
        diff.push({ field: key, type: 'added', newValue: config2[key] });
      } else if (!(key in config2)) {
        diff.push({ field: key, type: 'removed', oldValue: config1[key] });
      } else if (
        JSON.stringify(config1[key]) !== JSON.stringify(config2[key])
      ) {
        diff.push({
          field: key,
          type: 'modified',
          oldValue: config1[key],
          newValue: config2[key],
        });
      } else {
        diff.push({ field: key, type: 'unchanged' });
      }
    }

    return {
      v1: {
        version: v1,
        createdAt: version1.createdAt,
        changeLog: version1.changeLog,
      },
      v2: {
        version: v2,
        createdAt: version2.createdAt,
        changeLog: version2.changeLog,
      },
      diff,
    };
  }

  // ---- Test Run ----

  async runTest(promptId: string, testQuery: string) {
    const prompt = await this.prisma.knowledgePrompt.findUnique({
      where: { id: promptId },
    });
    if (!prompt) {
      throw new NotFoundException(`Prompt "${promptId}" not found`);
    }

    const version = await this.prisma.knowledgePromptVersion.findUnique({
      where: {
        promptId_version: { promptId, version: prompt.activeVersion },
      },
    });
    if (!version) {
      throw new NotFoundException(
        `Active version ${prompt.activeVersion} not found`,
      );
    }

    const startedAt = Date.now();
    let actualOutput: string | null = null;
    let latencyMs: number | null = null;
    try {
      const modelEntry = getAiConfigEntry('llm.model');
      const llmConfig = {
        type: this.configService.get<'online' | 'local'>(
          'AI_LLM_TYPE',
          'local',
        ),
        model:
          modelEntry?.source === 'db'
            ? String(modelEntry.value)
            : this.configService.get<string>('OLLAMA_MODEL', 'qwen3.5:0.8b'),
        baseURL: this.configService.get<string>(
          'AI_OLLAMA_BASE_URL',
          'http://localhost:11434',
        ),
        apiKey: this.configService.get<string>('DEEPSEEK_API_KEY'),
      };
      const systemPrompt = buildAgentPrompt({
        ...(version.config as unknown as AgentPromptConfig),
        userId: 'admin-prompt-test',
      });
      const model = createLLM(llmConfig as any, { temperature: 0 });
      const response = await model.invoke([
        new SystemMessage(systemPrompt),
        new HumanMessage(testQuery),
      ]);
      actualOutput =
        typeof response.content === 'string'
          ? response.content
          : JSON.stringify(response.content);
      latencyMs = Date.now() - startedAt;
    } catch (err: any) {
      this.logger.warn(`Prompt test LLM call failed: ${err?.message ?? err}`);
    }

    return this.prisma.knowledgePromptTestRun.create({
      data: {
        promptId,
        version: prompt.activeVersion,
        testQuery,
        actualOutput,
        latencyMs,
        passed: null,
      },
    });
  }

  // ---- Metrics ----

  async getMetrics(promptId: string) {
    const prompt = await this.prisma.knowledgePrompt.findUnique({
      where: { id: promptId },
    });
    if (!prompt) {
      throw new NotFoundException(`Prompt "${promptId}" not found`);
    }

    const versions = await this.prisma.knowledgePromptVersion.findMany({
      where: { promptId },
      orderBy: { version: 'desc' },
      select: {
        version: true,
        metrics: true,
        changeLog: true,
        isActive: true,
        createdAt: true,
      },
    });

    // Get eval log aggregation
    const evalStats = await this.prisma.knowledgePromptEvalLog.groupBy({
      by: ['version'],
      where: { promptName: prompt.name },
      _count: { id: true },
      _avg: { toolFailCount: true, latencyMs: true, totalTokens: true },
    });

    return { prompt, versions, evalStats };
  }

  // ---- Template & Tool APIs (for Admin UI) ----

  /**
   * Get all available template metadata (for domain dropdown enhancement).
   */
  async getTemplates() {
    const templates = Object.entries(TEMPLATE_MAP).map(([domain, config]) => ({
      domain,
      label: this.toLabel(domain),
      description: config.role ? config.role.slice(0, 80) + '...' : '',
    }));
    return { templates };
  }

  /**
   * Get the full AgentPromptConfig template for a domain.
   */
  async getTemplate(domain: string) {
    const config = TEMPLATE_MAP[domain];
    if (!config) {
      throw new NotFoundException(`Template not found for domain: "${domain}"`);
    }
    return { domain, config };
  }

  /**
   * 可选启动同步：PROMPT_SYNC_ON_START=true 时，等工具注册完成后再把
   * 代码 prompt 写入 DB。延迟 5 秒是为了避开各模块 onApplicationBootstrap
   * 注册工具的顺序。
   */
  onApplicationBootstrap() {
    if (process.env.PROMPT_SYNC_ON_START !== 'true') return;
    setTimeout(() => {
      this.syncFromCode().catch((err) =>
        this.logger.error(
          `[prompt-sync] startup sync failed: ${err?.message ?? err}`,
        ),
      );
    }, 5000);
  }

  /**
   * 把代码里的 Agent prompt 同步到 DB。
   *
   * 规则：
   *   - 代码是模板来源，工具列表由 ToolRegistry 当前注册的工具生成
   *   - 运营在后台手工编辑过的版本（_meta.source='admin'）不覆盖，只报告冲突
   *   - 内容一致时不做无意义的新版本
   *   - 同步后的版本标记 _meta.source='code'，供下次判断
   */
  async syncFromCode() {
    const results: Array<{
      domain: string;
      action: 'created' | 'updated' | 'unchanged' | 'skipped-admin' | 'invalid';
      version?: number;
      errors?: string[];
    }> = [];

    for (const [domain, codeConfig] of Object.entries(CODE_PROMPTS)) {
      const target = this.buildCodeConfig(domain, codeConfig);
      const validation = validatePromptConfig(target, {
        registeredToolNames: this.registeredToolNames(domain),
      });
      if (validation.errors.length > 0) {
        this.logger.error(
          `[prompt-sync] ${domain} skipped: ${validation.errors.join('; ')}`,
        );
        results.push({
          domain,
          action: 'invalid',
          errors: validation.errors,
        });
        continue;
      }
      const prompt = await this.prisma.knowledgePrompt.findUnique({
        where: { name: domain },
        include: { versions: true },
      });

      if (!prompt) {
        const created = await this.prisma.knowledgePrompt.create({
          data: {
            name: domain,
            displayName: this.toLabel(domain),
            description: 'Synced from code',
            category: 'agent',
            domain,
            status: 'active',
            activeVersion: 1,
            tsFallback: true,
            versions: {
              create: {
                version: 1,
                config: target as any,
                changeLog: 'Synced from code',
                isActive: true,
              },
            },
          },
        });
        results.push({
          domain,
          action: 'created',
          version: created.activeVersion,
        });
        continue;
      }

      const active = prompt.versions.find((v) => v.isActive);
      const activeMeta = (active?.config as any)?._meta;
      if (activeMeta?.source === 'admin') {
        results.push({ domain, action: 'skipped-admin' });
        continue;
      }

      const same =
        active &&
        stableJson(withoutMeta(active.config)) ===
          stableJson(withoutMeta(target));
      if (same) {
        if (prompt.status !== 'active') {
          await this.prisma.knowledgePrompt.update({
            where: { id: prompt.id },
            data: { status: 'active' },
          });
        }
        results.push({
          domain,
          action: 'unchanged',
          version: prompt.activeVersion,
        });
        continue;
      }

      const nextVersion =
        Math.max(0, ...prompt.versions.map((v) => v.version)) + 1;
      await this.prisma.$transaction([
        this.prisma.knowledgePromptVersion.updateMany({
          where: { promptId: prompt.id, isActive: true },
          data: { isActive: false },
        }),
        this.prisma.knowledgePromptVersion.create({
          data: {
            promptId: prompt.id,
            version: nextVersion,
            config: target as any,
            changeLog: 'Synced from code',
            isActive: true,
          },
        }),
        this.prisma.knowledgePrompt.update({
          where: { id: prompt.id },
          data: {
            activeVersion: nextVersion,
            status: 'active',
            tsFallback: true,
          },
        }),
      ]);
      results.push({ domain, action: 'updated', version: nextVersion });
    }

    this.logger.log(
      `Prompt sync: ${results
        .map(
          (r) => `${r.domain}=${r.action}${r.version ? `@${r.version}` : ''}`,
        )
        .join(', ')}`,
    );
    return { results };
  }

  private buildCodeConfig(
    domain: string,
    codeConfig: Record<string, unknown>,
  ): Record<string, unknown> {
    const tools = this.getDomainRuntimeTools(domain);
    // availableTools 快照已废弃：工具列表运行时从 ToolRegistry 注入。
    const { availableTools: _legacy, ...rest } = codeConfig;
    return {
      ...rest,
      selectedTools: tools.map((tool) => tool.name),
      templateDomain: domain,
      _meta: { source: 'code' },
    };
  }

  private registeredToolNames(domain?: string): string[] | undefined {
    if (!domain) return undefined;
    try {
      if (typeof this.toolRegistry?.getToolsByTag !== 'function') return undefined;
      return this.toolRegistry.getToolsByTag(domain).map((tool) => tool.name);
    } catch {
      return undefined;
    }
  }

  private getDomainRuntimeTools(domain?: string): RuntimeToolInfo[] {
    if (!domain) return [];
    try {
      if (typeof this.toolRegistry?.getToolsByTag !== 'function') return [];
      return this.toolRegistry.getToolsByTag(domain).map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        kind: this.toolRegistry.getCapability?.(tool.name)?.kind ?? 'write',
      }));
    } catch {
      return [];
    }
  }

  private assertValidConfig(config: unknown, domain?: string): void {
    const result = validatePromptConfig(config, {
      registeredToolNames: this.registeredToolNames(domain),
    });
    if (result.errors.length > 0) {
      throw new BadRequestException(
        `Invalid prompt config: ${result.errors.join('; ')}`,
      );
    }
  }

  /** 校验配置并返回用 live 工具组装后的最终 system prompt。 */
  previewConfig(config: Record<string, unknown>, domain?: string) {
    const resolvedDomain =
      domain ??
      (config.templateDomain as string | undefined) ??
      ((config.scopeRestriction as any)?.domain as string | undefined) ??
      (config.domainName as string | undefined);
    const validation = validatePromptConfig(config, {
      registeredToolNames: this.registeredToolNames(resolvedDomain),
    });
    const runtimeTools = this.getDomainRuntimeTools(resolvedDomain);
    // 预览用 pass-through 工具名占位不执行；只展示工具描述与写策略。
    const systemPrompt = buildAgentPrompt({
      ...(config as unknown as AgentPromptConfig),
      availableTools: undefined,
      runtimeTools,
      userId: 'admin-preview',
    });
    return {
      domain: resolvedDomain ?? null,
      validation,
      tools: runtimeTools,
      systemPrompt,
    };
  }

  async previewVersion(promptId: string, version?: number) {
    const prompt = await this.prisma.knowledgePrompt.findUnique({
      where: { id: promptId },
    });
    if (!prompt) {
      throw new NotFoundException(`Prompt "${promptId}" not found`);
    }
    const targetVersion = version ?? prompt.activeVersion;
    const record = await this.prisma.knowledgePromptVersion.findUnique({
      where: {
        promptId_version: { promptId, version: targetVersion },
      },
    });
    if (!record) {
      throw new NotFoundException(
        `Version ${targetVersion} not found for prompt "${promptId}"`,
      );
    }
    return {
      promptId,
      version: targetVersion,
      ...this.previewConfig(
        record.config as Record<string, unknown>,
        (prompt as any).domain ?? prompt.name,
      ),
    };
  }

  /**
   * Get tools available for a domain from the ToolRegistry.
   * If no domain specified, returns all registered tools.
   */
  async getTools(domain?: string) {
    const tools = domain
      ? this.toolRegistry.getToolsByTag(domain)
      : this.toolRegistry.getAllTools();

    const toolList = tools.map((t) => ({
      name: t.name,
      description: t.description,
    }));

    return { domain: domain ?? 'all', tools: toolList };
  }

  /**
   * Convert domain key to a human-readable label.
   */
  private toLabel(domain: string): string {
    const labels: Record<string, string> = {
      coupon: 'Coupon Agent',
      order: 'Order Agent',
      product: 'Product Agent',
      wallet: 'Wallet Agent',
      user: 'User Agent',
      kyc: 'KYC Agent',
      'lucky-draw': 'Lucky Draw Agent',
    };
    return labels[domain] ?? domain;
  }
}
