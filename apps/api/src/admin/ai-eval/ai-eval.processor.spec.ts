import { AiEvalProcessor } from './ai-eval.processor';

describe('AiEvalProcessor', () => {
  it('把 run-eval job 交给 executeRun(runId)', async () => {
    const datasetService = {
      executeRun: jest.fn().mockResolvedValue(undefined),
    };
    const processor = new AiEvalProcessor(datasetService as any);

    await processor.process({
      name: 'run-eval',
      data: { runId: 'run-1' },
    } as any);

    expect(datasetService.executeRun).toHaveBeenCalledWith('run-1');
  });

  it('忽略其他 job 名，不触发执行', async () => {
    const datasetService = { executeRun: jest.fn() };
    const processor = new AiEvalProcessor(datasetService as any);

    await processor.process({
      name: 'unknown',
      data: { runId: 'run-1' },
    } as any);

    expect(datasetService.executeRun).not.toHaveBeenCalled();
  });

  it('executeRun 抛错时向 BullMQ 冒泡，让 job 进入失败集合', async () => {
    const datasetService = {
      executeRun: jest.fn().mockRejectedValue(new Error('judge down')),
    };
    const processor = new AiEvalProcessor(datasetService as any);

    await expect(
      processor.process({ name: 'run-eval', data: { runId: 'run-1' } } as any),
    ).rejects.toThrow('judge down');
  });

  it('executeRun 失败的 run 已落 FAILED，worker 失败事件保留 run 标识', async () => {
    // 终态由 executeRun 负责；processor 只保证调用发生并冒泡失败。
    const runState = { status: 'RUNNING' };
    const datasetService = {
      executeRun: jest.fn(async () => {
        runState.status = 'FAILED';
        throw new Error('judge down');
      }),
    };
    const processor = new AiEvalProcessor(datasetService as any);
    const errorSpy = jest
      .spyOn((processor as any).logger, 'error')
      .mockImplementation(() => undefined);

    await expect(
      processor.process({ name: 'run-eval', data: { runId: 'run-1' } } as any),
    ).rejects.toThrow('judge down');

    expect(datasetService.executeRun).toHaveBeenCalledWith('run-1');
    expect(runState.status).toBe('FAILED');

    processor.onFailed(
      { id: 'job-1', data: { runId: 'run-1' } } as any,
      new Error('judge down'),
    );
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('run=run-1'));
  });
});
