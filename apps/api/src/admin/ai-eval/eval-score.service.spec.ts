import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EvalScoreService } from './eval-score.service';

/**
 * 分数写入单测：
 * - 同一 (runId, caseId, evaluatorVersionId, assignmentKey) 重复写入幂等
 * - 内容不同拒绝覆盖
 * - 同一用例不同判官版本各一条
 * - 同一判官版本被不同指派选中各一条
 * - 历史空指派（无 assignmentId）可读写
 * - 分数形态与引用校验
 */

function makeFakePrisma() {
  const scores = new Map<string, any>();
  let seq = 0;
  const keyOf = (row: any) =>
    `${row.runId}:${row.caseId}:${row.evaluatorVersionId}:${row.assignmentKey ?? row.assignmentId ?? ''}`;

  const fake: any = {
    aiEvalRun: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.id === 'run-1' ? { id: 'run-1' } : null,
      ),
    },
    aiEvalCase: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.id === 'case-1' ? { id: 'case-1' } : null,
      ),
    },
    evalEvaluatorVersion: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.id === 'evv-1' || where.id === 'evv-2' ? { id: where.id } : null,
      ),
    },
    evalScore: {
      findUnique: jest.fn(async ({ where }: any) => {
        const k = where.eval_scores_run_case_version_assignment_key;
        return (
          scores.get(
            `${k.runId}:${k.caseId}:${k.evaluatorVersionId}:${k.assignmentKey}`,
          ) ?? null
        );
      }),
      create: jest.fn(async ({ data }: any) => {
        if (scores.has(keyOf(data))) {
          throw Object.assign(new Error('P2002'), { code: 'P2002' });
        }
        const row = {
          id: `score-${++seq}`,
          value: null,
          booleanValue: null,
          category: null,
          reason: '',
          rawOutput: null,
          ruleId: null,
          assignmentId: null,
          assignmentKey: '',
          ...data,
        };
        scores.set(keyOf(row), row);
        return row;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        [...scores.values()].filter((s) => s.runId === where.runId),
      ),
    },
  };
  return { fake, scores };
}

const baseDto = {
  runId: 'run-1',
  caseId: 'case-1',
  evaluatorVersionId: 'evv-1',
  scoreType: 'BOOLEAN' as const,
  booleanValue: true,
  reason: '回答被来源支持',
};

describe('EvalScoreService', () => {
  it('重复写入同一分数返回已有行且不新增', async () => {
    const { fake, scores } = makeFakePrisma();
    const service = new EvalScoreService(fake);

    const first = await service.write(baseDto);
    const second = await service.write(baseDto);

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.score.id).toBe(first.score.id);
    expect(scores.size).toBe(1);
  });

  it('内容不同拒绝覆盖', async () => {
    const { fake, scores } = makeFakePrisma();
    const service = new EvalScoreService(fake);
    await service.write(baseDto);

    await expect(
      service.write({ ...baseDto, booleanValue: false }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(scores.size).toBe(1);
  });

  it('同一运行同一用例的不同判官版本各一条', async () => {
    const { fake, scores } = makeFakePrisma();
    const service = new EvalScoreService(fake);

    await service.write(baseDto);
    await service.write({ ...baseDto, evaluatorVersionId: 'evv-2' });

    expect(scores.size).toBe(2);
  });

  it('同一判官版本被两条规则指派选中时各一条', async () => {
    const { fake, scores } = makeFakePrisma();
    const service = new EvalScoreService(fake);

    const first = await service.write({ ...baseDto, assignmentId: 'assign-1' });
    const second = await service.write({
      ...baseDto,
      assignmentId: 'assign-2',
      booleanValue: false,
    });

    expect(first.created).toBe(true);
    expect(second.created).toBe(true);
    expect(scores.size).toBe(2);
    expect([...scores.values()].map((row) => row.assignmentKey).sort()).toEqual(
      ['assign-1', 'assign-2'],
    );
  });

  it('历史空指派可读写且重复写入幂等', async () => {
    const { fake, scores } = makeFakePrisma();
    const service = new EvalScoreService(fake);

    const first = await service.write(baseDto);
    const second = await service.write(baseDto);

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(scores.size).toBe(1);
    expect([...scores.values()][0].assignmentKey).toBe('');
  });

  it('BOOLEAN 缺 booleanValue / NUMERIC 缺 value / CATEGORICAL 缺 category 均拒绝', async () => {
    const { fake } = makeFakePrisma();
    const service = new EvalScoreService(fake);

    await expect(
      service.write({ ...baseDto, booleanValue: undefined }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.write({ ...baseDto, scoreType: 'NUMERIC' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.write({ ...baseDto, scoreType: 'CATEGORICAL' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('运行或用例不存在返回 NotFound', async () => {
    const { fake } = makeFakePrisma();
    const service = new EvalScoreService(fake);

    await expect(
      service.write({ ...baseDto, runId: 'missing' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.write({ ...baseDto, caseId: 'missing' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
