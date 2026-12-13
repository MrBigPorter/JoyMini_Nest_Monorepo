import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { OperationLogService } from '../operation-log/operation-log.service';
import { AiEvalDatasetService } from './ai-eval-dataset.service';
import {
  GithubActionsClient,
  GithubWorkflowRun,
} from './github-actions.client';
import { KbRegressionStatus } from './kb-regression.util';
import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';

const TRIGGER_KINDS = ['knowledge', 'multi'] as const;
const SUCCESS_COOLDOWN_MS = 5 * 60 * 1000;
const RECENT_LIMIT = 5;
const ERROR_MAX_LENGTH = 500;

export interface KbRegressionTriggerActor {
  adminId: string;
  requestIp?: string;
}

export interface KbRegressionTriggerView {
  id: string;
  status: string;
  scope: string;
  docIds: string[];
  baseRunId: string;
  kinds: string[];
  targetApiBaseUrl: string;
  requestedBy: string;
  githubRunId: string | null;
  githubRunUrl: string | null;
  error: string | null;
  createdAt: Date;
  dispatchedAt: Date | null;
  finishedAt: Date | null;
}

export interface KbRegressionTriggerSummary {
  enabled: boolean;
  targetApiBaseUrl: string | null;
  active: KbRegressionTriggerView | null;
  recent: KbRegressionTriggerView[];
}

export interface TriggerKbRegressionResult {
  id: string;
  status: string;
  targetApiBaseUrl: string;
  githubRunId: string | null;
  githubRunUrl: string | null;
  createdAt: Date;
}

/**
 * 管理端一键触发子集回归。
 *
 * 所有运行参数由服务端从 `getKbRegressionStatus()` 与配置派生，不读取请求体；
 * `activeKey` 唯一约束充当跨实例的在途锁。
 */
@Injectable()
export class KbRegressionTriggerService {
  private readonly logger = new Logger(KbRegressionTriggerService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly datasetService: AiEvalDatasetService,
    private readonly github: GithubActionsClient,
    private readonly operationLog: OperationLogService,
  ) {}

  async trigger(
    actor: KbRegressionTriggerActor,
  ): Promise<TriggerKbRegressionResult> {
    if (!this.enabled()) {
      throw new ForbiddenException('AI eval trigger is disabled');
    }

    const targetApiBaseUrl = this.config.get<string>(
      'EVAL_TARGET_API_BASE_URL',
    );
    if (!targetApiBaseUrl) {
      throw new ServiceUnavailableException(
        'EVAL_TARGET_API_BASE_URL is not configured',
      );
    }

    const status = await this.datasetService.getKbRegressionStatus();
    const { docIds, baseRunId } = this.deriveInputs(status);

    await this.assertNoRecentSuccess(targetApiBaseUrl);
    try {
      await this.assertNoActiveGithubRun();
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      // GitHub 不可达时无法确认仓库里是否已有运行，按外部依赖失败处理。
      throw new BadGatewayException(
        `无法确认 GitHub 上的回归运行状态：${this.errorText(error)}`,
      );
    }

    const request = await this.createRequest(
      {
        docIds,
        baseRunId,
        targetApiBaseUrl,
        fingerprint: status.currentFingerprint,
        requestedBy: actor.adminId,
      },
      targetApiBaseUrl,
    );

    const dispatchedAt = new Date();
    try {
      await this.github.dispatchEvalRegression({
        docIds,
        baseRunId,
        kinds: [...TRIGGER_KINDS],
        baseUrl: targetApiBaseUrl,
      });
    } catch (error) {
      await this.markFailed(request.id, error);
      await this.writeTriggerLog({
        actor,
        docIds,
        baseRunId,
        targetApiBaseUrl,
        run: null,
        action: 'kb_regression_trigger_failed',
        error: this.errorText(error),
      });
      throw error instanceof BadGatewayException
        ? error
        : new BadGatewayException(
            `GitHub dispatch failed: ${this.errorText(error)}`,
          );
    }

    const run = await this.associateRun(dispatchedAt, request.id);
    const updated = await this.prisma.evalTriggerRequest.update({
      where: { id: request.id },
      data: {
        status: 'DISPATCHED',
        dispatchedAt,
        githubRunId: run ? String(run.id) : null,
        githubRunUrl: run?.html_url ?? null,
      },
    });

    await this.writeTriggerLog({
      actor,
      docIds,
      baseRunId,
      targetApiBaseUrl,
      run,
      action: 'kb_regression_trigger',
    });

    return {
      id: updated.id,
      status: updated.status,
      targetApiBaseUrl: updated.targetApiBaseUrl,
      githubRunId: updated.githubRunId,
      githubRunUrl: updated.githubRunUrl,
      createdAt: updated.createdAt,
    };
  }

  async summary(): Promise<KbRegressionTriggerSummary> {
    const targetApiBaseUrl =
      this.config.get<string>('EVAL_TARGET_API_BASE_URL') ?? null;

    const [active, recent] = await Promise.all([
      targetApiBaseUrl
        ? this.prisma.evalTriggerRequest.findFirst({
            where: { activeKey: targetApiBaseUrl },
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve(null),
      this.prisma.evalTriggerRequest.findMany({
        where: targetApiBaseUrl ? { targetApiBaseUrl } : {},
        orderBy: { createdAt: 'desc' },
        take: RECENT_LIMIT,
      }),
    ]);

    return {
      enabled: this.enabled(),
      targetApiBaseUrl,
      active: active ? this.toView(active) : null,
      recent: recent.map((row) => this.toView(row)),
    };
  }

  private enabled(): boolean {
    return getAiConfig('switches.evalTrigger') === true;
  }

  /** 服务端派生运行参数；客户端没有任何可传入的业务参数。 */
  private deriveInputs(status: KbRegressionStatus): {
    docIds: string[];
    baseRunId: string;
  } {
    if (!status.baseline) {
      throw new BadRequestException('先跑一次全量回归建立基线');
    }
    if (status.changedDocs.length === 0) {
      throw new BadRequestException('当前语料没有变更，无需回归');
    }
    if (status.pendingActivation.length > 0) {
      throw new BadRequestException('有文档尚未激活/索引完成，请稍后再试');
    }
    if (status.affectedCaseCount === 0) {
      throw new BadRequestException('变更文档没有用例覆盖，请先补充用例');
    }

    return {
      docIds: Array.from(new Set(status.changedDocs.map((doc) => doc.docId))),
      baseRunId: status.baseline.runId,
    };
  }

  private async assertNoRecentSuccess(targetApiBaseUrl: string): Promise<void> {
    const recentSuccess = await this.prisma.evalTriggerRequest.findFirst({
      where: {
        targetApiBaseUrl,
        status: 'SUCCEEDED',
        finishedAt: { gte: new Date(Date.now() - SUCCESS_COOLDOWN_MS) },
      },
      orderBy: { finishedAt: 'desc' },
    });
    if (recentSuccess) {
      throw new HttpException(
        `同一目标 5 分钟内已完成过一次回归（${recentSuccess.id}），请稍后再试`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async assertNoActiveGithubRun(): Promise<void> {
    const activeRuns = await this.github.findActiveRuns();
    if (activeRuns.length > 0) {
      const run = activeRuns[0];
      throw new ConflictException(
        `仓库里已有回归运行在排队或执行中（${run.html_url}）`,
      );
    }
  }

  private async createRequest(
    input: {
      docIds: string[];
      baseRunId: string;
      targetApiBaseUrl: string;
      fingerprint: string;
      requestedBy: string;
    },
    activeKey: string,
  ) {
    try {
      return await this.prisma.evalTriggerRequest.create({
        data: {
          status: 'PENDING',
          scope: 'subset',
          docIds: input.docIds,
          baseRunId: input.baseRunId,
          kinds: [...TRIGGER_KINDS],
          targetApiBaseUrl: input.targetApiBaseUrl,
          fingerprint: input.fingerprint,
          requestedBy: input.requestedBy,
          activeKey,
        },
      });
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        const active = await this.prisma.evalTriggerRequest.findFirst({
          where: { activeKey },
          orderBy: { createdAt: 'desc' },
        });
        // 全局异常过滤器只保留 message，在途运行信息必须内联进消息里有意义。
        const where = active?.githubRunUrl
          ? `运行 ${active.githubRunUrl}`
          : active
            ? `触发 ${active.id}`
            : null;
        throw new ConflictException(
          where ? `同一目标已有在途触发（${where}）` : '同一目标已有在途触发',
        );
      }
      throw error;
    }
  }

  private async markFailed(id: string, error: unknown): Promise<void> {
    await this.prisma.evalTriggerRequest.update({
      where: { id },
      data: {
        status: 'FAILED',
        activeKey: null,
        finishedAt: new Date(),
        error: this.errorText(error).slice(0, ERROR_MAX_LENGTH),
      },
    });
  }

  private async associateRun(
    dispatchedAt: Date,
    requestId: string,
  ): Promise<GithubWorkflowRun | null> {
    try {
      const run = await this.github.findRunAfter(dispatchedAt.toISOString());
      if (!run) return null;
      // 同一 run 只能挂在一个触发上，否则另一条触发的 cron 会同步别人的运行。
      const claimed = await this.prisma.evalTriggerRequest.findFirst({
        where: { githubRunId: String(run.id), id: { not: requestId } },
        select: { id: true },
      });
      return claimed ? null : run;
    } catch (error) {
      this.logger.warn(
        `Dispatched regression but could not associate a GitHub run: ${this.errorText(error)}`,
      );
      return null;
    }
  }

  private async writeTriggerLog(input: {
    actor: KbRegressionTriggerActor;
    docIds: string[];
    baseRunId: string;
    targetApiBaseUrl: string;
    run: GithubWorkflowRun | null;
    action: 'kb_regression_trigger' | 'kb_regression_trigger_failed';
    error?: string;
  }): Promise<void> {
    try {
      await this.operationLog.log({
        adminId: input.actor.adminId,
        adminName: input.actor.adminId,
        module: 'ai-eval',
        action: input.action,
        details: JSON.stringify({
          docIds: input.docIds,
          baseRunId: input.baseRunId,
          targetApiBaseUrl: input.targetApiBaseUrl,
          githubRunUrl: input.run?.html_url ?? null,
          ...(input.error
            ? { error: input.error.slice(0, ERROR_MAX_LENGTH) }
            : {}),
        }),
        requestIp: input.actor.requestIp,
      });
    } catch (error) {
      this.logger.warn(
        `Failed to write trigger audit log: ${this.errorText(error)}`,
      );
    }
  }

  private toView(row: {
    id: string;
    status: string;
    scope: string;
    docIds: string[];
    baseRunId: string;
    kinds: string[];
    targetApiBaseUrl: string;
    requestedBy: string;
    githubRunId: string | null;
    githubRunUrl: string | null;
    error: string | null;
    createdAt: Date;
    dispatchedAt: Date | null;
    finishedAt: Date | null;
  }): KbRegressionTriggerView {
    return {
      id: row.id,
      status: row.status,
      scope: row.scope,
      docIds: row.docIds ?? [],
      baseRunId: row.baseRunId,
      kinds: row.kinds ?? [],
      targetApiBaseUrl: row.targetApiBaseUrl,
      requestedBy: row.requestedBy,
      githubRunId: row.githubRunId,
      githubRunUrl: row.githubRunUrl,
      error: row.error,
      createdAt: row.createdAt,
      dispatchedAt: row.dispatchedAt,
      finishedAt: row.finishedAt,
    };
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      (error as { code?: string }).code === 'P2002'
    );
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : 'Unknown error';
  }
}
