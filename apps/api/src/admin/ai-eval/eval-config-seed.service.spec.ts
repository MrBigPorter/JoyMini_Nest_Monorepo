import { createHash } from 'crypto';
import {
  BUILTIN_EVALUATORS,
  CORRECTNESS_PROMPT_VERSION,
  CORRECTNESS_SYSTEM_PROMPT,
  JUDGE_PROMPT_VERSION,
  JUDGE_SYSTEM_PROMPT,
} from '@api/admin/rag/judge-prompts';
import { EvalConfigSeedService } from './eval-config-seed.service';

/**
 * 内置判官种子契约测试：
 * - 空库首次 / 重复执行 / 并发执行都只有两个 evaluator、各一条 v1
 * - 种子里的 prompt hash 与运行时文本复算值一致
 * - 停用后启动不自动恢复，修复入口显式恢复
 */

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** 最小内存版 Prisma：只实现种子用到的方法与唯一键语义。 */
function makeFakePrisma() {
  const evaluators = new Map<string, any>();
  const versions = new Map<string, any>();
  let seq = 0;

  const uniqueError = () =>
    Object.assign(new Error('P2002'), { code: 'P2002' });

  return {
    evaluators,
    versions,
    evalEvaluator: {
      findUnique: jest.fn(
        async ({ where }: any) => evaluators.get(where.key) ?? null,
      ),
      create: jest.fn(async ({ data }: any) => {
        if (evaluators.has(data.key)) throw uniqueError();
        const row = {
          id: `ev-${++seq}`,
          activeVersionId: null,
          ...data,
        };
        evaluators.set(data.key, row);
        return { ...row };
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = [...evaluators.values()].find((e) => e.id === where.id);
        Object.assign(row, data);
        return { ...row };
      }),
    },
    evalEvaluatorVersion: {
      findUnique: jest.fn(async ({ where }: any) => {
        const { evaluatorId, version } = where.evaluatorId_version;
        return versions.get(`${evaluatorId}:${version}`) ?? null;
      }),
      create: jest.fn(async ({ data }: any) => {
        const key = `${data.evaluatorId}:${data.version}`;
        if (versions.has(key)) throw uniqueError();
        const row = { id: `evv-${++seq}`, ...data };
        versions.set(key, row);
        return { ...row };
      }),
    },
  };
}

describe('EvalConfigSeedService', () => {
  it('空库首次写入两个内置判官，各一条 v1 且已激活', async () => {
    const prisma = makeFakePrisma();
    const service = new EvalConfigSeedService(prisma as any, {
      ensureBuiltin: jest.fn(),
    } as any);

    const report = await service.seedBuiltinEvaluators();

    expect(report.evaluators).toBe(2);
    expect(report.createdVersions).toBe(2);
    expect(prisma.evaluators.size).toBe(2);
    expect(prisma.versions.size).toBe(2);
    for (const row of prisma.evaluators.values()) {
      expect(row.source).toBe('BUILTIN');
      expect(row.activeVersionId).toEqual(expect.any(String));
    }
  });

  it('重复执行不新增实体或版本', async () => {
    const prisma = makeFakePrisma();
    const service = new EvalConfigSeedService(prisma as any, {
      ensureBuiltin: jest.fn(),
    } as any);

    await service.seedBuiltinEvaluators();
    const second = await service.seedBuiltinEvaluators();

    expect(second.createdVersions).toBe(0);
    expect(second.reusedVersions).toBe(2);
    expect(prisma.evaluators.size).toBe(2);
    expect(prisma.versions.size).toBe(2);
  });

  it('两个实例并发执行仍只有两个 evaluator、各一条 v1', async () => {
    const prisma = makeFakePrisma();
    const a = new EvalConfigSeedService(prisma as any, {
      ensureBuiltin: jest.fn(),
    } as any);
    const b = new EvalConfigSeedService(prisma as any, {
      ensureBuiltin: jest.fn(),
    } as any);

    await Promise.all([a.seedBuiltinEvaluators(), b.seedBuiltinEvaluators()]);

    expect(prisma.evaluators.size).toBe(2);
    expect(prisma.versions.size).toBe(2);
    expect([...prisma.versions.values()].map((v) => v.version)).toEqual([1, 1]);
  });

  it('种子里的 prompt hash 与运行时文本复算值一致', () => {
    const faithfulness = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-faithfulness',
    );
    const correctness = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-answer-correctness',
    );

    expect(faithfulness?.promptTemplate).toBe(JUDGE_SYSTEM_PROMPT);
    expect(correctness?.promptTemplate).toBe(CORRECTNESS_SYSTEM_PROMPT);
    expect(faithfulness?.promptHash).toBe(sha256(JUDGE_SYSTEM_PROMPT));
    expect(correctness?.promptHash).toBe(sha256(CORRECTNESS_SYSTEM_PROMPT));
    expect(JUDGE_PROMPT_VERSION).toBe('strict-v2');
    expect(CORRECTNESS_PROMPT_VERSION).toBe('correctness-v1');
  });

  it('已停用的内置判官在启动种子时不自动恢复，修复入口显式恢复', async () => {
    const prisma = makeFakePrisma();
    const service = new EvalConfigSeedService(prisma as any, {
      ensureBuiltin: jest.fn(),
    } as any);
    await service.seedBuiltinEvaluators();

    for (const row of prisma.evaluators.values()) {
      row.activeVersionId = null;
    }

    await service.seedBuiltinEvaluators();
    for (const row of prisma.evaluators.values()) {
      expect(row.activeVersionId).toBeNull();
    }

    await service.seedBuiltinEvaluators({ activate: true });
    for (const row of prisma.evaluators.values()) {
      expect(row.activeVersionId).toEqual(expect.any(String));
    }
  });
});
