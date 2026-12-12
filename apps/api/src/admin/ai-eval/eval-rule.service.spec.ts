import { ConflictException, NotFoundException } from '@nestjs/common';
import { EvalRuleService } from './eval-rule.service';

/**
 * 规则与指派单测：
 * - 同 ruleKey 追加版本，旧行仍可查
 * - 指派可停用（关闭区间）并可重新启用
 * - 缺失规则/版本返回 NotFound
 */

function makeFakePrisma() {
  const rules = new Map<string, any>();
  const assignments = new Map<string, any>();
  let seq = 0;

  const fake: any = {
    evalRule: {
      findUnique: jest.fn(
        async ({ where }: any) => rules.get(where.id) ?? null,
      ),
      aggregate: jest.fn(async ({ where }: any) => {
        const rows = [...rules.values()].filter(
          (r) => r.ruleKey === where.ruleKey,
        );
        return {
          _max: { version: rows.reduce((m, r) => Math.max(m, r.version), 0) },
        };
      }),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `rule-${++seq}`, isDeleted: false, ...data };
        rules.set(row.id, row);
        return row;
      }),
      findMany: jest.fn(async ({ include }: any = {}) =>
        [...rules.values()]
          .sort((a, b) =>
            a.ruleKey === b.ruleKey
              ? b.version - a.version
              : a.ruleKey.localeCompare(b.ruleKey),
          )
          .map((r) => ({
            ...r,
            assignments: [...assignments.values()]
              .filter((a) => a.ruleId === r.id)
              .map((a) =>
                include?.assignments?.include?.evaluatorVersion
                  ? {
                      ...a,
                      evaluatorVersion: {
                        id: a.evaluatorVersionId,
                        evaluator: {
                          key: 'strict-faithfulness',
                          name: '严格忠实度',
                        },
                      },
                    }
                  : a,
              ),
          })),
      ),
    },
    evalEvaluatorVersion: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.id === 'evv-1'
          ? { id: 'evv-1', isDeleted: false }
          : where.id === 'evv-deleted'
            ? { id: 'evv-deleted', isDeleted: true }
            : null,
      ),
    },
    evalRuleEvaluatorAssignment: {
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const existing = [...assignments.values()].find(
          (a) =>
            a.ruleId === where.ruleId_evaluatorVersionId.ruleId &&
            a.evaluatorVersionId ===
              where.ruleId_evaluatorVersionId.evaluatorVersionId,
        );
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row = { id: `asg-${++seq}`, disabledAt: null, ...create };
        assignments.set(row.id, row);
        return row;
      }),
      findUnique: jest.fn(
        async ({ where }: any) => assignments.get(where.id) ?? null,
      ),
      update: jest.fn(async ({ where, data }: any) => {
        const row = assignments.get(where.id);
        Object.assign(row, data);
        return row;
      }),
    },
    $transaction: jest.fn(),
    $queryRawUnsafe: jest.fn(async () => [{ lock: '' }]),
  };
  // 事务失败时恢复快照，验证「审计失败 → 配置回滚」。
  fake.$transaction.mockImplementation(async (cb: (tx: any) => unknown) => {
    const ruleSnapshot = new Map(
      [...rules].map(([key, row]) => [key, { ...row }]),
    );
    const assignmentSnapshot = new Map(
      [...assignments].map(([key, row]) => [key, { ...row }]),
    );
    try {
      return await cb(fake);
    } catch (error) {
      rules.clear();
      for (const [key, row] of ruleSnapshot) rules.set(key, row);
      assignments.clear();
      for (const [key, row] of assignmentSnapshot) assignments.set(key, row);
      throw error;
    }
  });
  return { fake, rules, assignments };
}

const audit = { recordTx: jest.fn(async () => ({ id: 'audit-1' })) };

function makeService(fake: any) {
  return new EvalRuleService(fake, audit as any);
}

const ruleDto = {
  ruleKey: 'knowledge-faithfulness',
  name: '知识题忠实度',
  targetObject: 'EXTERNAL_RUN' as const,
  sampling: 1,
  delayMs: 0,
};

describe('EvalRuleService', () => {
  beforeEach(() => {
    audit.recordTx.mockClear();
  });

  it('追加规则版本在同一事务内写审计', async () => {
    const { fake } = makeFakePrisma();
    const service = makeService(fake);

    await service.appendVersion(
      { ...ruleDto, expectedVersion: 0, reason: '新增知识题规则' },
      'admin-1',
    );

    expect(audit.recordTx).toHaveBeenCalledWith(
      fake,
      expect.objectContaining({
        module: 'ai-eval',
        action: 'rule-write',
        target: 'knowledge-faithfulness',
        from: 0,
        to: 1,
        reason: '新增知识题规则',
        actorId: 'admin-1',
      }),
    );
  });

  it('审计写入失败时规则版本回滚', async () => {
    const { fake, rules } = makeFakePrisma();
    const service = makeService(fake);
    audit.recordTx.mockRejectedValueOnce(new Error('audit down'));

    await expect(service.appendVersion(ruleDto)).rejects.toThrow('audit down');
    expect(rules.size).toBe(0);
  });

  it('同 ruleKey 追加版本，旧版本仍可查', async () => {
    const { fake, rules } = makeFakePrisma();
    const service = makeService(fake);

    const v1 = await service.appendVersion(ruleDto);
    const v2 = await service.appendVersion({ ...ruleDto, sampling: 0.5 });

    expect(v1.version).toBe(1);
    expect(v2.version).toBe(2);
    expect(rules.get(v1.id).sampling).toBe(1);
    expect(rules.get(v2.id).sampling).toBe(0.5);
  });

  it('指派可停用并重新启用，历史行不删除', async () => {
    const { fake, rules, assignments } = makeFakePrisma();
    const service = makeService(fake);
    const rule = await service.appendVersion(ruleDto);

    const assigned = await service.assign(rule.id, 'evv-1');
    const disabled = await service.disableAssignment(assigned.id);
    expect(disabled.disabledAt).toBeInstanceOf(Date);

    const reenabled = await service.assign(rule.id, 'evv-1');
    expect(reenabled.disabledAt).toBeNull();
    expect(assignments.size).toBe(1);
    expect(rules.size).toBe(1);
  });

  it('追加规则版本时 expectedVersion 一致才成功，不一致返回 409', async () => {
    const { fake, rules } = makeFakePrisma();
    const service = makeService(fake);

    await service.appendVersion(ruleDto);
    await expect(
      service.appendVersion({ ...ruleDto, expectedVersion: 0 }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(rules.size).toBe(1);

    const v2 = await service.appendVersion({
      ...ruleDto,
      expectedVersion: 1,
      sampling: 0.5,
    });
    expect(v2.version).toBe(2);
  });

  it('同一 ruleKey 并发新建只产生一条 v1，后手返回 409', async () => {
    const rules = new Map<string, any>();
    let seq = 0;
    let queue: Promise<void> = Promise.resolve();
    const fake: any = {
      evalRule: {
        aggregate: jest.fn(async ({ where }: any) => {
          const rows = [...rules.values()].filter(
            (r) => r.ruleKey === where.ruleKey,
          );
          return {
            _max: {
              version: rows.reduce((m, r) => Math.max(m, r.version), 0),
            },
          };
        }),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: `rule-${++seq}`, isDeleted: false, ...data };
          rules.set(row.id, row);
          return row;
        }),
      },
      // 串行化事务，等价于 pg_advisory_xact_lock('eval-rule:<key>')。
      $transaction: jest.fn((cb: (tx: any) => Promise<unknown>) => {
        const previous = queue;
        const run = previous.then(() => cb(fake));
        queue = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      }),
      $queryRawUnsafe: jest.fn(async () => [{ lock: '' }]),
    };
    const service = makeService(fake);

    const results = await Promise.allSettled([
      service.appendVersion({ ...ruleDto, expectedVersion: 0 }),
      service.appendVersion({ ...ruleDto, expectedVersion: 0 }),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as
      | PromiseRejectedResult
      | undefined;
    expect(rejected?.reason).toBeInstanceOf(ConflictException);
    expect([...rules.values()]).toHaveLength(1);
    expect([...rules.values()][0].version).toBe(1);
  });

  it('指派时 expectedVersion 与当前规则版本不一致返回 409', async () => {
    const { fake, rules, assignments } = makeFakePrisma();
    const service = makeService(fake);
    const rule = await service.appendVersion(ruleDto);
    await service.appendVersion(ruleDto);

    await expect(
      service.assign(rule.id, 'evv-1', undefined, 1),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(assignments.size).toBe(0);

    await service.assign(rule.id, 'evv-1', undefined, 2);
    expect(assignments.size).toBe(1);
    expect(rules.size).toBe(2);
  });

  it('停用指派时 expectedVersion 不一致返回 409，重复停用幂等', async () => {
    const { fake } = makeFakePrisma();
    const service = makeService(fake);
    const rule = await service.appendVersion(ruleDto);
    const assigned = await service.assign(rule.id, 'evv-1');

    await expect(
      service.disableAssignment(assigned.id, 9),
    ).rejects.toBeInstanceOf(ConflictException);

    const disabled = await service.disableAssignment(assigned.id, 1);
    expect(disabled.disabledAt).toBeInstanceOf(Date);
    const again = await service.disableAssignment(assigned.id, 1);
    expect(again.disabledAt).toEqual(disabled.disabledAt);
  });

  it('列表标出当前/历史版本与指派启用状态，含判官 key/name', async () => {
    const { fake } = makeFakePrisma();
    const service = makeService(fake);
    const v1 = await service.appendVersion(ruleDto);
    const v2 = await service.appendVersion({ ...ruleDto, sampling: 0.5 });
    const assigned = await service.assign(v2.id, 'evv-1');
    const disabled = await service.disableAssignment(assigned.id);

    const list = await service.list();

    expect(list.map((rule: any) => [rule.version, rule.isCurrent])).toEqual([
      [2, true],
      [1, false],
    ]);
    const withAssignment = list.find(
      (rule: any) => rule.assignments.length > 0,
    )!;
    expect(withAssignment.id).toBe(v2.id);
    expect(withAssignment.assignments[0]).toMatchObject({
      id: disabled.id,
      active: false,
      evaluatorVersion: {
        id: 'evv-1',
        evaluator: { key: 'strict-faithfulness', name: '严格忠实度' },
      },
    });
    expect(withAssignment.assignments[0].disabledAt).toBeInstanceOf(Date);
    expect(list.find((rule: any) => rule.id === v1.id)!.isCurrent).toBe(false);
    expect(fake.evalRule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ ruleKey: 'asc' }, { version: 'desc' }],
      }),
    );
  });

  it('指派不存在规则或已删除版本返回 NotFound', async () => {
    const { fake } = makeFakePrisma();
    const service = makeService(fake);

    await expect(service.assign('missing', 'evv-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const rule = await service.appendVersion(ruleDto);
    await expect(service.assign(rule.id, 'evv-deleted')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
