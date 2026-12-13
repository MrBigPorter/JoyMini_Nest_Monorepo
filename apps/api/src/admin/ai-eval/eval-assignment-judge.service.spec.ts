import { EvalAssignmentJudgeService } from './eval-assignment-judge.service';
import { JudgeOutputError } from './eval-output-definition';
import { EvalJudgeInvoker, JudgeUnavailableError } from './eval-judge-invoker';
import { EvalScoreService } from './eval-score.service';

function assignmentOf(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ver-1',
    promptTemplate: 'judge prompt',
    model: 'judge-model',
    vendor: 'groq',
    modelParams: { temperature: 0 },
    outputDefinition: { type: 'BOOLEAN' as const },
    ...overrides,
  };
}

function inputOf(
  assignmentId: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    runId: 'run-1',
    caseId: 'case-1',
    ruleId: 'rule-1',
    assignmentId,
    evaluatorVersion: assignmentOf(),
    input: 'QUESTION: 你好',
    ...overrides,
  };
}

function setup(scoreImpl: (version: any, input: string) => Promise<any>) {
  const invoker = {
    score: jest.fn(scoreImpl),
  } as unknown as EvalJudgeInvoker;
  const scores = {
    write: jest.fn(async () => ({ score: { id: 'score-1' }, created: true })),
  };
  const service = new EvalAssignmentJudgeService(
    invoker,
    scores as unknown as EvalScoreService,
  );
  return { service, invoker, scores };
}

describe('EvalAssignmentJudgeService', () => {
  it('成功时按指派写一条 EvalScore', async () => {
    const { service, scores } = setup(async () => ({
      rawOutput: '{"pass": true, "reason": "有来源支撑"}',
      parsed: {
        scoreType: 'BOOLEAN',
        value: null,
        booleanValue: true,
        category: null,
        clamped: false,
      },
    }));

    const outcome = await service.run(inputOf('assignment-a'));

    expect(outcome).toMatchObject({
      status: 'scored',
      assignmentId: 'assignment-a',
      scoreType: 'BOOLEAN',
      created: true,
    });
    expect(scores.write).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 'run-1',
        caseId: 'case-1',
        ruleId: 'rule-1',
        assignmentId: 'assignment-a',
        evaluatorVersionId: 'ver-1',
        scoreType: 'BOOLEAN',
        booleanValue: true,
        reason: '有来源支撑',
      }),
    );
  });

  it('输出定义校验失败记 output_format，原始输出截断脱敏且不写分数', async () => {
    const longRaw = `联系电话 09171234567 结论不对 ${'x'.repeat(5000)}`;
    const { service, scores } = setup(async () => {
      throw new JudgeOutputError('判官输出缺少可解析的布尔结论', longRaw);
    });

    const outcome = await service.run(inputOf('assignment-a'));

    expect(outcome).toMatchObject({
      status: 'failed',
      kind: 'output_format',
      rawTruncated: true,
    });
    if (outcome.status !== 'failed') throw new Error('unreachable');
    expect(outcome.rawOutput!.length).toBeLessThanOrEqual(4000);
    expect(outcome.rawOutput).toContain('09****567');
    expect(outcome.rawOutput).not.toContain('09171234567');
    expect(scores.write).not.toHaveBeenCalled();
  });

  it('供应商不可解析记 judge_unavailable 且不写分数', async () => {
    const { service, scores } = setup(async () => {
      throw new JudgeUnavailableError('判官供应商 groq 缺少密钥配置');
    });

    const outcome = await service.run(inputOf('assignment-a'));

    expect(outcome).toMatchObject({
      status: 'failed',
      kind: 'judge_unavailable',
      rawOutput: null,
    });
    expect(scores.write).not.toHaveBeenCalled();
  });

  it('调用失败按既有分类归档', async () => {
    const { service } = setup(async () => {
      throw new Error('429 rate limit exceeded');
    });

    const outcome = await service.run(inputOf('assignment-a'));
    expect(outcome).toMatchObject({ status: 'failed', kind: 'rate_limit' });
  });

  it('一个指派失败不阻塞另一个指派', async () => {
    const { service, scores } = setup(async (version: any) => {
      if (version.model === 'bad-model') {
        throw new Error('timeout');
      }
      return {
        rawOutput: '{"pass": true}',
        parsed: {
          scoreType: 'BOOLEAN',
          value: null,
          booleanValue: true,
          category: null,
          clamped: false,
        },
      };
    });

    const [failed, scored] = await Promise.all([
      service.run(
        inputOf('assignment-bad', {
          evaluatorVersion: assignmentOf({ model: 'bad-model' }),
        }),
      ),
      service.run(inputOf('assignment-good')),
    ]);

    expect(failed).toMatchObject({
      status: 'failed',
      assignmentId: 'assignment-bad',
      kind: 'timeout',
    });
    expect(scored).toMatchObject({
      status: 'scored',
      assignmentId: 'assignment-good',
    });
    expect(scores.write).toHaveBeenCalledTimes(1);
  });
});
