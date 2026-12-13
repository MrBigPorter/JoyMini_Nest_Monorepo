import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { setAiConfigRuntime } from '@api/admin/ai-config/ai-config.runtime';
import { KbRegressionStatus } from './kb-regression.util';
import { KbRegressionTriggerService } from './kb-regression-trigger.service';

const TARGET = 'https://api.example.com/api';
const CREATED_AT = new Date('2026-12-04T10:00:00Z');

function docChange(
  docId: string,
  locale: string,
  change: 'added' | 'removed' | 'content_changed' = 'content_changed',
): KbRegressionStatus['changedDocs'][number] {
  const version = {
    activeVersion: 1,
    activeChunkHash: `hash-${docId}`,
    activeChunkCount: 2,
  };
  return {
    docId,
    locale,
    change,
    previous: change === 'added' ? null : version,
    current: change === 'removed' ? null : version,
  };
}

function status(
  overrides: Partial<KbRegressionStatus> = {},
): KbRegressionStatus {
  return {
    currentFingerprint: 'fp-current',
    generatedAt: '2026-12-04T10:00:00Z',
    covered: true,
    needsFullRun: false,
    baseline: { runId: 'run-1', fingerprint: 'fp-baseline', finishedAt: null },
    changedDocs: [docChange('doc-a', 'en'), docChange('doc-b', 'en', 'added')],
    affectedCaseIds: ['case-1'],
    affectedCaseCount: 1,
    uncoveredDocIds: [],
    pendingActivation: [],
    lastSubsetRun: null,
    ...overrides,
  };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'trigger-1',
    status: 'PENDING',
    scope: 'subset',
    docIds: ['doc-a'],
    baseRunId: 'run-1',
    kinds: ['knowledge', 'multi'],
    targetApiBaseUrl: TARGET,
    requestedBy: 'admin-1',
    fingerprint: 'fp-current',
    githubRunId: null,
    githubRunUrl: null,
    error: null,
    activeKey: TARGET,
    createdAt: CREATED_AT,
    dispatchedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

function setup(
  options: {
    env?: Record<string, string>;
    regressionStatus?: KbRegressionStatus;
  } = {},
) {
  const env = {
    EVAL_TRIGGER_ENABLED: 'true',
    EVAL_TARGET_API_BASE_URL: TARGET,
    ...options.env,
  };
  const config = {
    get: (key: string) => env[key as keyof typeof env],
  } as unknown as ConfigService;

  // 开关走配置中心运行时（env 仅兜底）；单测没有 DI 容器，直接注入解析结果。
  setAiConfigRuntime({
    getEntrySync: (key: string) =>
      key === 'switches.evalTrigger'
        ? {
            key,
            value: env.EVAL_TRIGGER_ENABLED === 'true',
            version: 0,
            source: 'env' as const,
            stale: false,
            highRisk: true,
            appliesAt: 'runtime' as const,
            fetchedAt: 0,
          }
        : undefined,
  });

  const prisma = {
    evalTriggerRequest: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) =>
        row(data),
      ),
      update: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => row({ id: where.id, ...data }),
      ),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };

  const datasetService = {
    getKbRegressionStatus: jest
      .fn()
      .mockResolvedValue(options.regressionStatus ?? status()),
  };
  const github = {
    findActiveRuns: jest.fn().mockResolvedValue([]),
    dispatchEvalRegression: jest.fn().mockResolvedValue(undefined),
    findRunAfter: jest.fn().mockResolvedValue({
      id: 42,
      status: 'queued',
      conclusion: null,
      html_url: 'https://github.com/org/repo/actions/runs/42',
      created_at: CREATED_AT.toISOString(),
    }),
  };
  const operationLog = { log: jest.fn().mockResolvedValue(undefined) };

  const service = new KbRegressionTriggerService(
    config,
    prisma as never,
    datasetService as never,
    github as never,
    operationLog as never,
  );

  return { service, prisma, datasetService, github, operationLog, env };
}

describe('KbRegressionTriggerService', () => {
  afterEach(() => setAiConfigRuntime(null));

  it('rejects when the trigger switch is off', async () => {
    const { service, datasetService } = setup({
      env: { EVAL_TRIGGER_ENABLED: 'false' },
    });

    await expect(
      service.trigger({ adminId: 'admin-1' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(datasetService.getKbRegressionStatus).not.toHaveBeenCalled();
  });

  it('rejects when the target API is not configured', async () => {
    const { service } = setup({
      env: { EVAL_TARGET_API_BASE_URL: '' },
    });

    await expect(
      service.trigger({ adminId: 'admin-1' }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('requires a full-run baseline', async () => {
    const { service } = setup({
      regressionStatus: status({ baseline: null }),
    });

    await expect(service.trigger({ adminId: 'admin-1' })).rejects.toThrow(
      /先跑一次全量回归建立基线/,
    );
  });

  it('requires at least one changed document', async () => {
    const { service } = setup({
      regressionStatus: status({ changedDocs: [] }),
    });

    await expect(service.trigger({ adminId: 'admin-1' })).rejects.toThrow(
      /没有变更/,
    );
  });

  it('waits for pending activation before running', async () => {
    const { service } = setup({
      regressionStatus: status({
        pendingActivation: [
          {
            id: 'id-doc-a',
            docId: 'doc-a',
            locale: 'en',
            title: 'Doc A',
            version: 2,
            activeVersion: 1,
            processStatus: 'PROCESSING',
            reasons: ['indexing'],
          },
        ],
      }),
    });

    await expect(service.trigger({ adminId: 'admin-1' })).rejects.toThrow(
      /尚未激活/,
    );
  });

  it('requires the changed docs to be covered by cases', async () => {
    const { service } = setup({
      regressionStatus: status({ affectedCaseCount: 0, affectedCaseIds: [] }),
    });

    await expect(service.trigger({ adminId: 'admin-1' })).rejects.toThrow(
      /没有用例覆盖/,
    );
  });

  it('derives every run input on the server and ignores client-supplied values', async () => {
    const { service, prisma, github } = setup({
      regressionStatus: status({
        changedDocs: [
          docChange('doc-a', 'en'),
          docChange('doc-a', 'zh'),
          docChange('doc-b', 'en', 'added'),
        ],
      }),
    });

    await service.trigger({
      adminId: 'admin-1',
      // 客户端塞进来的字段必须完全不生效
      docIds: ['hacked-doc'],
      baseRunId: 'hacked-run',
      baseUrl: 'https://evil.example.com/api',
    } as never);

    expect(prisma.evalTriggerRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        docIds: ['doc-a', 'doc-b'],
        baseRunId: 'run-1',
        kinds: ['knowledge', 'multi'],
        targetApiBaseUrl: TARGET,
        requestedBy: 'admin-1',
        activeKey: TARGET,
      }),
    });
    expect(github.dispatchEvalRegression).toHaveBeenCalledWith({
      docIds: ['doc-a', 'doc-b'],
      baseRunId: 'run-1',
      kinds: ['knowledge', 'multi'],
      baseUrl: TARGET,
    });
  });

  it('conflicts when the repository already has a run in flight', async () => {
    const { service, prisma, github } = setup();
    github.findActiveRuns.mockResolvedValue([
      {
        id: 7,
        status: 'in_progress',
        conclusion: null,
        html_url: 'https://github.com/org/repo/actions/runs/7',
        created_at: CREATED_AT.toISOString(),
      },
    ]);

    await expect(
      service.trigger({ adminId: 'admin-1' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.evalTriggerRequest.create).not.toHaveBeenCalled();
  });

  it('reports a bad gateway when GitHub cannot report in-flight runs', async () => {
    const { service, prisma, github } = setup();
    github.findActiveRuns.mockRejectedValue(new Error('connect ETIMEDOUT'));

    await expect(service.trigger({ adminId: 'admin-1' })).rejects.toThrow(
      /无法确认 GitHub 上的回归运行状态/,
    );
    expect(prisma.evalTriggerRequest.create).not.toHaveBeenCalled();
  });

  it('names the in-flight GitHub run inline when the active-key unique violation fires', async () => {
    const { service, prisma } = setup();
    prisma.evalTriggerRequest.findFirst
      .mockResolvedValueOnce(null) // cooldown check
      .mockResolvedValueOnce(
        row({ githubRunUrl: 'https://github.com/org/repo/actions/runs/7' }),
      );
    prisma.evalTriggerRequest.create.mockRejectedValue({ code: 'P2002' });

    const error = await service
      .trigger({ adminId: 'admin-1' })
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(ConflictException);
    // 全局异常过滤器只透传 message，运行信息必须内联在消息里
    expect(
      (error as ConflictException).getResponse() as { message: string },
    ).toMatchObject({
      message:
        '同一目标已有在途触发（运行 https://github.com/org/repo/actions/runs/7）',
    });
  });

  it('falls back to the trigger id when the active request has no run yet', async () => {
    const { service, prisma } = setup();
    prisma.evalTriggerRequest.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(row());
    prisma.evalTriggerRequest.create.mockRejectedValue({ code: 'P2002' });

    const error = await service
      .trigger({ adminId: 'admin-1' })
      .catch((err: unknown) => err);

    expect(
      (error as ConflictException).getResponse() as { message: string },
    ).toMatchObject({
      message: '同一目标已有在途触发（触发 trigger-1）',
    });
  });

  it('throttles a target that succeeded within the last five minutes', async () => {
    const { service, prisma } = setup();
    prisma.evalTriggerRequest.findFirst.mockResolvedValueOnce(
      row({ status: 'SUCCEEDED', activeKey: null, finishedAt: new Date() }),
    );

    const error = await service
      .trigger({ adminId: 'admin-1' })
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(429);
  });

  it('dispatches, correlates the GitHub run, and audits the trigger', async () => {
    const { service, prisma, github, operationLog } = setup();

    const result = await service.trigger({ adminId: 'admin-1' });

    expect(github.dispatchEvalRegression).toHaveBeenCalledTimes(1);
    expect(prisma.evalTriggerRequest.update).toHaveBeenCalledWith({
      where: { id: 'trigger-1' },
      data: expect.objectContaining({
        status: 'DISPATCHED',
        githubRunId: '42',
        githubRunUrl: 'https://github.com/org/repo/actions/runs/42',
      }),
    });
    expect(result).toMatchObject({
      id: 'trigger-1',
      status: 'DISPATCHED',
      targetApiBaseUrl: TARGET,
      githubRunId: '42',
      githubRunUrl: 'https://github.com/org/repo/actions/runs/42',
    });

    expect(operationLog.log).toHaveBeenCalledTimes(1);
    const logEntry = operationLog.log.mock.calls[0][0] as {
      adminId: string;
      module: string;
      action: string;
      details: string;
    };
    expect(logEntry).toMatchObject({
      adminId: 'admin-1',
      module: 'ai-eval',
      action: 'kb_regression_trigger',
    });
    expect(JSON.parse(logEntry.details)).toMatchObject({
      docIds: ['doc-a', 'doc-b'],
      baseRunId: 'run-1',
      githubRunUrl: 'https://github.com/org/repo/actions/runs/42',
    });
  });

  it('marks the request failed, audits the failure, and allows an immediate retry', async () => {
    const { service, prisma, github, operationLog } = setup();
    github.dispatchEvalRegression.mockRejectedValue(new Error('HTTP 503'));

    await expect(
      service.trigger({ adminId: 'admin-1' }),
    ).rejects.toBeInstanceOf(BadGatewayException);

    expect(prisma.evalTriggerRequest.update).toHaveBeenCalledWith({
      where: { id: 'trigger-1' },
      data: expect.objectContaining({
        status: 'FAILED',
        activeKey: null,
        error: 'HTTP 503',
      }),
    });

    // 每次触发都必须留下操作日志，失败也不例外
    const failureLog = operationLog.log.mock.calls[0][0] as {
      action: string;
      details: string;
    };
    expect(failureLog.action).toBe('kb_regression_trigger_failed');
    expect(JSON.parse(failureLog.details)).toMatchObject({
      baseRunId: 'run-1',
      error: 'HTTP 503',
    });

    // 锁已释放：下一次触发仍可创建新记录
    prisma.evalTriggerRequest.create.mockClear();
    github.dispatchEvalRegression.mockResolvedValue(undefined);
    await service.trigger({ adminId: 'admin-1' });
    expect(prisma.evalTriggerRequest.create).toHaveBeenCalledTimes(1);
  });

  it('does not attach a run already claimed by another trigger', async () => {
    const { service, prisma } = setup();
    prisma.evalTriggerRequest.findFirst
      .mockResolvedValueOnce(null) // cooldown check
      .mockResolvedValueOnce({ id: 'other-trigger' }); // claim check

    const result = await service.trigger({ adminId: 'admin-1' });

    expect(result.githubRunId).toBeNull();
    expect(prisma.evalTriggerRequest.update).toHaveBeenCalledWith({
      where: { id: 'trigger-1' },
      data: expect.objectContaining({
        status: 'DISPATCHED',
        githubRunId: null,
      }),
    });
  });

  it('keeps the request dispatched when the GitHub run cannot be correlated', async () => {
    const { service, github } = setup();
    github.findRunAfter.mockRejectedValue(new Error('rate limited'));

    const result = await service.trigger({ adminId: 'admin-1' });

    expect(result.status).toBe('DISPATCHED');
    expect(result.githubRunId).toBeNull();
  });

  it('summarises enabled state, active request, and recent history', async () => {
    const { service, prisma } = setup();
    prisma.evalTriggerRequest.findFirst.mockResolvedValue(row());
    prisma.evalTriggerRequest.findMany.mockResolvedValue([
      row(),
      row({ id: 'trigger-0', status: 'FAILED', activeKey: null }),
    ]);

    const summary = await service.summary();

    expect(summary.enabled).toBe(true);
    expect(summary.targetApiBaseUrl).toBe(TARGET);
    expect(summary.active?.id).toBe('trigger-1');
    expect(summary.recent).toHaveLength(2);
  });
});
