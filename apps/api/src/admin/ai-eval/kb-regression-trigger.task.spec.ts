import { KbRegressionTriggerTask } from './kb-regression-trigger.task';

const NOW = new Date('2026-12-04T12:00:00Z');

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'trigger-1',
    status: 'DISPATCHED',
    githubRunId: '42',
    githubRunUrl: 'https://github.com/org/repo/actions/runs/42',
    requestedBy: 'admin-1',
    activeKey: 'https://api.example.com/api',
    createdAt: new Date(NOW.getTime() - 60 * 1000),
    dispatchedAt: new Date(NOW.getTime() - 60 * 1000),
    ...overrides,
  };
}

function run(status: string, conclusion: string | null = null) {
  return {
    id: 42,
    status,
    conclusion,
    html_url: 'https://github.com/org/repo/actions/runs/42',
    created_at: NOW.toISOString(),
  };
}

function setup(rows: unknown[]) {
  const prisma = {
    evalTriggerRequest: {
      findMany: jest.fn().mockResolvedValue(rows),
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const github = {
    getRun: jest.fn(),
    findRunAfter: jest.fn().mockResolvedValue(null),
  };
  const lockService = {
    runWithLock: jest.fn(
      (_key: string, _ttl: number, callback: () => Promise<unknown>) =>
        callback(),
    ),
  };
  const operationLog = { log: jest.fn().mockResolvedValue(undefined) };

  const task = new KbRegressionTriggerTask(
    prisma as never,
    github as never,
    lockService as never,
    operationLog as never,
  );

  return { task, prisma, github, lockService, operationLog };
}

describe('KbRegressionTriggerTask', () => {
  it('moves a queued GitHub run to RUNNING without releasing the lock', async () => {
    const { task, prisma, github } = setup([row()]);
    github.getRun.mockResolvedValue(run('queued'));

    await task.syncInflight(NOW);

    expect(prisma.evalTriggerRequest.update).toHaveBeenCalledWith({
      where: { id: 'trigger-1' },
      data: {
        status: 'RUNNING',
        githubRunId: '42',
        githubRunUrl: 'https://github.com/org/repo/actions/runs/42',
      },
    });
  });

  it('moves an in-progress GitHub run to RUNNING', async () => {
    const { task, prisma, github } = setup([row({ status: 'PENDING' })]);
    github.getRun.mockResolvedValue(run('in_progress'));

    await task.syncInflight(NOW);

    expect(prisma.evalTriggerRequest.update).toHaveBeenCalledWith({
      where: { id: 'trigger-1' },
      data: {
        status: 'RUNNING',
        githubRunId: '42',
        githubRunUrl: 'https://github.com/org/repo/actions/runs/42',
      },
    });
  });

  it('does not rewrite a row that is already RUNNING', async () => {
    const { task, prisma, github } = setup([row({ status: 'RUNNING' })]);
    github.getRun.mockResolvedValue(run('in_progress'));

    const handled = await task.syncInflight(NOW);

    expect(handled).toBe(0);
    expect(prisma.evalTriggerRequest.update).not.toHaveBeenCalled();
  });

  it('finalises a successful run, releasing the lock and auditing it', async () => {
    const { task, prisma, github, operationLog } = setup([
      row({ status: 'RUNNING' }),
    ]);
    github.getRun.mockResolvedValue(run('completed', 'success'));

    await task.syncInflight(NOW);

    expect(prisma.evalTriggerRequest.update).toHaveBeenCalledWith({
      where: { id: 'trigger-1' },
      data: expect.objectContaining({
        status: 'SUCCEEDED',
        activeKey: null,
        error: null,
      }),
    });
    expect(operationLog.log).toHaveBeenCalledWith(
      expect.objectContaining({
        adminId: 'admin-1',
        action: 'kb_regression_trigger_finished',
        details: expect.stringContaining('"conclusion":"success"'),
      }),
    );
  });

  it('finalises a failed conclusion as FAILED with the conclusion recorded', async () => {
    const { task, prisma, github } = setup([row({ status: 'RUNNING' })]);
    github.getRun.mockResolvedValue(run('completed', 'failure'));

    await task.syncInflight(NOW);

    expect(prisma.evalTriggerRequest.update).toHaveBeenCalledWith({
      where: { id: 'trigger-1' },
      data: expect.objectContaining({
        status: 'FAILED',
        activeKey: null,
        error: expect.stringContaining('failure'),
      }),
    });
  });

  it('fails a row that never got a GitHub run after five minutes', async () => {
    const { task, prisma, github } = setup([
      row({
        status: 'PENDING',
        githubRunId: null,
        githubRunUrl: null,
        createdAt: new Date(NOW.getTime() - 6 * 60 * 1000),
      }),
    ]);

    await task.syncInflight(NOW);

    expect(github.getRun).not.toHaveBeenCalled();
    expect(prisma.evalTriggerRequest.update).toHaveBeenCalledWith({
      where: { id: 'trigger-1' },
      data: expect.objectContaining({
        status: 'FAILED',
        activeKey: null,
        error: '未找到对应的 GitHub 运行',
      }),
    });
  });

  it('leaves a fresh row without a run id alone', async () => {
    const { task, prisma, github } = setup([
      row({
        status: 'PENDING',
        githubRunId: null,
        createdAt: new Date(NOW.getTime() - 2 * 60 * 1000),
      }),
    ]);

    const handled = await task.syncInflight(NOW);

    expect(handled).toBe(0);
    // PENDING 的派发还在请求处理中，不去抢运行
    expect(github.findRunAfter).not.toHaveBeenCalled();
    expect(prisma.evalTriggerRequest.update).not.toHaveBeenCalled();
  });

  it('retries run association while the orphan window is open', async () => {
    const dispatchedAt = new Date(NOW.getTime() - 3 * 60 * 1000);
    const { task, prisma, github } = setup([
      row({
        status: 'DISPATCHED',
        githubRunId: null,
        githubRunUrl: null,
        createdAt: dispatchedAt,
        dispatchedAt,
      }),
    ]);
    github.findRunAfter.mockResolvedValue(run('queued'));

    const handled = await task.syncInflight(NOW);

    expect(handled).toBe(1);
    expect(github.findRunAfter).toHaveBeenCalledWith(
      dispatchedAt.toISOString(),
    );
    expect(prisma.evalTriggerRequest.update).toHaveBeenCalledWith({
      where: { id: 'trigger-1' },
      data: {
        status: 'RUNNING',
        githubRunId: '42',
        githubRunUrl: 'https://github.com/org/repo/actions/runs/42',
      },
    });
  });

  it('does not attach a run already claimed by another trigger', async () => {
    const { task, prisma, github } = setup([
      row({ status: 'DISPATCHED', githubRunId: null, githubRunUrl: null }),
    ]);
    github.findRunAfter.mockResolvedValue(run('queued'));
    prisma.evalTriggerRequest.findFirst.mockResolvedValue({
      id: 'other-trigger',
    });

    const handled = await task.syncInflight(NOW);

    expect(handled).toBe(0);
    expect(prisma.evalTriggerRequest.update).not.toHaveBeenCalled();
  });

  it('finalises a recovered run that already completed', async () => {
    const { task, prisma, github } = setup([
      row({ status: 'DISPATCHED', githubRunId: null, githubRunUrl: null }),
    ]);
    github.findRunAfter.mockResolvedValue(run('completed', 'success'));

    await task.syncInflight(NOW);

    expect(prisma.evalTriggerRequest.update).toHaveBeenCalledWith({
      where: { id: 'trigger-1' },
      data: expect.objectContaining({ status: 'SUCCEEDED', activeKey: null }),
    });
  });

  it('terminates any trigger older than two hours regardless of run state', async () => {
    const { task, prisma, github } = setup([
      row({
        status: 'RUNNING',
        createdAt: new Date(NOW.getTime() - 3 * 60 * 60 * 1000),
      }),
    ]);

    await task.syncInflight(NOW);

    expect(github.getRun).not.toHaveBeenCalled();
    expect(prisma.evalTriggerRequest.update).toHaveBeenCalledWith({
      where: { id: 'trigger-1' },
      data: expect.objectContaining({
        status: 'FAILED',
        activeKey: null,
        error: expect.stringContaining('2 小时'),
      }),
    });
  });

  it('keeps the row unchanged when GitHub lookup fails transiently', async () => {
    const { task, prisma, github } = setup([row({ status: 'RUNNING' })]);
    github.getRun.mockRejectedValue(new Error('rate limited'));

    const handled = await task.syncInflight(NOW);

    expect(handled).toBe(0);
    expect(prisma.evalTriggerRequest.update).not.toHaveBeenCalled();
  });

  it('purges only terminal rows older than 180 days', async () => {
    const { task, prisma } = setup([]);
    prisma.evalTriggerRequest.deleteMany.mockResolvedValue({ count: 3 });

    const deleted = await task.purgeExpired(NOW);

    const cutoff = new Date(NOW.getTime() - 180 * 24 * 60 * 60 * 1000);
    expect(prisma.evalTriggerRequest.deleteMany).toHaveBeenCalledWith({
      where: {
        status: { in: ['SUCCEEDED', 'FAILED'] },
        finishedAt: { lt: cutoff },
      },
    });
    expect(deleted).toBe(3);
  });

  it('runs the daily cleanup through the Redis lock', async () => {
    const { task, lockService, prisma } = setup([]);

    await task.cleanup();

    expect(lockService.runWithLock).toHaveBeenCalledWith(
      'cron:kb_regression_trigger_cleanup',
      10 * 60 * 1000,
      expect.any(Function),
      false,
    );
    expect(prisma.evalTriggerRequest.deleteMany).toHaveBeenCalledTimes(1);
  });

  it('runs the cron through the Redis lock and swallows failures', async () => {
    const { task, lockService } = setup([]);
    lockService.runWithLock.mockRejectedValue(new Error('lock busy'));

    await expect(task.sync()).resolves.toBeUndefined();
    expect(lockService.runWithLock).toHaveBeenCalledWith(
      'cron:kb_regression_trigger_sync',
      60 * 1000,
      expect.any(Function),
      false,
    );
  });
});
