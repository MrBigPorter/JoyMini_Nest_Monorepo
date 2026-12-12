import { NotFoundException } from '@nestjs/common';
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
      findMany: jest.fn(async () =>
        [...rules.values()].map((r) => ({
          ...r,
          assignments: [...assignments.values()].filter(
            (a) => a.ruleId === r.id,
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
    $transaction: jest.fn(async (cb: (tx: any) => unknown) => cb(fake)),
    $queryRawUnsafe: jest.fn(async () => [{ lock: '' }]),
  };
  return { fake, rules, assignments };
}

const ruleDto = {
  ruleKey: 'knowledge-faithfulness',
  name: '知识题忠实度',
  targetObject: 'EXTERNAL_RUN' as const,
  sampling: 1,
  delayMs: 0,
};

describe('EvalRuleService', () => {
  it('同 ruleKey 追加版本，旧版本仍可查', async () => {
    const { fake, rules } = makeFakePrisma();
    const service = new EvalRuleService(fake);

    const v1 = await service.appendVersion(ruleDto);
    const v2 = await service.appendVersion({ ...ruleDto, sampling: 0.5 });

    expect(v1.version).toBe(1);
    expect(v2.version).toBe(2);
    expect(rules.get(v1.id).sampling).toBe(1);
    expect(rules.get(v2.id).sampling).toBe(0.5);
  });

  it('指派可停用并重新启用，历史行不删除', async () => {
    const { fake, rules, assignments } = makeFakePrisma();
    const service = new EvalRuleService(fake);
    const rule = await service.appendVersion(ruleDto);

    const assigned = await service.assign(rule.id, 'evv-1');
    const disabled = await service.disableAssignment(assigned.id);
    expect(disabled.disabledAt).toBeInstanceOf(Date);

    const reenabled = await service.assign(rule.id, 'evv-1');
    expect(reenabled.disabledAt).toBeNull();
    expect(assignments.size).toBe(1);
    expect(rules.size).toBe(1);
  });

  it('指派不存在规则或已删除版本返回 NotFound', async () => {
    const { fake } = makeFakePrisma();
    const service = new EvalRuleService(fake);

    await expect(service.assign('missing', 'evv-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const rule = await service.appendVersion(ruleDto);
    await expect(service.assign(rule.id, 'evv-deleted')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
