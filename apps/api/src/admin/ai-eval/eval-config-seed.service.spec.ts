import { createHash } from 'crypto';
import {
  BUILTIN_EVALUATORS,
  CORRECTNESS_PROMPT_VERSION,
  CORRECTNESS_SYSTEM_PROMPT,
  CORRECTNESS_V1_PROMPT_VERSION,
  CORRECTNESS_V1_SYSTEM_PROMPT,
  CORRECTNESS_V3_PROMPT_VERSION,
  CORRECTNESS_V3_SYSTEM_PROMPT,
  CORRECTNESS_V4_PROMPT_VERSION,
  CORRECTNESS_V4_SYSTEM_PROMPT,
  CORRECTNESS_V5_PROMPT_VERSION,
  CORRECTNESS_V5_SYSTEM_PROMPT,
  JUDGE_PROMPT_VERSION,
  JUDGE_SYSTEM_PROMPT,
} from '@api/admin/rag/judge-prompts';
import { EvalConfigSeedService } from './eval-config-seed.service';
import {
  BUILTIN_JUDGE_INPUT_MAPPING,
  BUILTIN_JUDGE_INPUT_MAPPING_V6,
  BUILTIN_JUDGE_INPUT_MAPPING_V7,
  BUILTIN_JUDGE_INPUT_MAPPING_V8,
  BUILTIN_JUDGE_INPUT_MAPPING_V9,
} from '@api/admin/rag/variable-mapping.definitions';

/**
 * 内置判官种子契约测试：
 * - 空库首次 / 重复执行 / 并发执行都只有两个 evaluator，
 *   正确性预置 v1（legacy）/ v2 / v3 / v4 / v5 并激活 v5，faithfulness 一条 v1
 * - 已有库升级只补版本、不静默切换激活版本，旧版本内容不被改写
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
  it('空库首次写入两个内置判官，正确性预置 v1/v2/v3/v4/v5 并激活 v5', async () => {
    const prisma = makeFakePrisma();
    const service = new EvalConfigSeedService(
      prisma as any,
      {
        ensureBuiltin: jest.fn(),
      } as any,
    );

    const report = await service.seedBuiltinEvaluators();

    expect(report.evaluators).toBe(2);
    expect(report.createdVersions).toBe(6);
    expect(prisma.evaluators.size).toBe(2);
    expect(prisma.versions.size).toBe(6);
    for (const row of prisma.evaluators.values()) {
      expect(row.source).toBe('BUILTIN');
      expect(row.activeVersionId).toEqual(expect.any(String));
    }
    const correctness = prisma.evaluators.get('rag-answer-correctness');
    const active = [...prisma.versions.values()].find(
      (v) => v.id === correctness.activeVersionId,
    );
    expect(active?.version).toBe(5);
    expect(active?.promptTemplate).toBe(CORRECTNESS_V5_SYSTEM_PROMPT);
    expect(active?.variableMapping).toEqual(BUILTIN_JUDGE_INPUT_MAPPING_V9);
    const faithfulness = prisma.evaluators.get('rag-faithfulness');
    const activeFaithfulness = [...prisma.versions.values()].find(
      (v) => v.id === faithfulness.activeVersionId,
    );
    expect(activeFaithfulness?.version).toBe(1);
    const versionsByKey = [...prisma.versions.values()].map(
      (v) => `${v.evaluatorId}:${v.version}`,
    );
    expect(versionsByKey).toEqual([
      expect.stringContaining(':1'),
      expect.stringContaining(':1'),
      expect.stringContaining(':2'),
      expect.stringContaining(':3'),
      expect.stringContaining(':4'),
      expect.stringContaining(':5'),
    ]);
    for (const [version, prompt] of [
      [1, CORRECTNESS_V1_SYSTEM_PROMPT],
      [2, CORRECTNESS_SYSTEM_PROMPT],
      [3, CORRECTNESS_V3_SYSTEM_PROMPT],
      [4, CORRECTNESS_V4_SYSTEM_PROMPT],
      [5, CORRECTNESS_V5_SYSTEM_PROMPT],
    ] as const) {
      const row = prisma.versions.get(`${correctness.id}:${version}`);
      expect(row?.promptTemplate).toBe(prompt);
      expect(row?.promptHash).toBe(sha256(prompt));
    }
  });

  it('已有库升级：补写 v2/v3/v4/v5 版本但不静默切换当前 v1 激活指针', async () => {
    const prisma = makeFakePrisma();
    const evaluator = await prisma.evalEvaluator.create({
      data: {
        key: 'rag-answer-correctness',
        name: '旧版正确性判官',
        source: 'BUILTIN',
      },
    });
    const v1 = await prisma.evalEvaluatorVersion.create({
      data: {
        evaluatorId: evaluator.id,
        version: 1,
        promptTemplate: CORRECTNESS_V1_SYSTEM_PROMPT,
        promptHash: sha256(CORRECTNESS_V1_SYSTEM_PROMPT),
        model: 'judge',
        vendor: 'deepseek',
        modelParams: {},
        outputDefinition: {},
        variableMapping: {},
      },
    });
    await prisma.evalEvaluator.update({
      where: { id: evaluator.id },
      data: { activeVersionId: v1.id },
    });
    const service = new EvalConfigSeedService(
      prisma as any,
      {
        ensureBuiltin: jest.fn(),
      } as any,
    );

    const report = await service.seedBuiltinEvaluators();

    expect(report.createdVersions).toBe(5); // faithfulness v1 + correctness v2/v3/v4/v5
    expect(prisma.versions.size).toBe(6);
    expect(
      prisma.evaluators.get('rag-answer-correctness')?.activeVersionId,
    ).toBe(v1.id);

    await service.seedBuiltinEvaluators({ activate: true });
    const upgraded = prisma.evaluators.get('rag-answer-correctness');
    const active = [...prisma.versions.values()].find(
      (v) => v.id === upgraded.activeVersionId,
    );
    expect(active?.version).toBe(5);
  });

  it('追加 v4/v5 不改写已有 v1–v3 内容，旧版本仍可查询', async () => {
    const prisma = makeFakePrisma();
    const evaluator = await prisma.evalEvaluator.create({
      data: {
        key: 'rag-answer-correctness',
        name: '旧版正确性判官',
        source: 'BUILTIN',
      },
    });
    let activeId = '';
    for (const [version, prompt] of [
      [1, CORRECTNESS_V1_SYSTEM_PROMPT],
      [2, CORRECTNESS_SYSTEM_PROMPT],
      [3, CORRECTNESS_V3_SYSTEM_PROMPT],
    ] as const) {
      const row = await prisma.evalEvaluatorVersion.create({
        data: {
          evaluatorId: evaluator.id,
          version,
          promptTemplate: prompt,
          promptHash: sha256(prompt),
          model: 'judge',
          vendor: 'deepseek',
          modelParams: {},
          outputDefinition: {},
          variableMapping: {},
        },
      });
      activeId = row.id;
    }
    await prisma.evalEvaluator.update({
      where: { id: evaluator.id },
      data: { activeVersionId: activeId },
    });
    const before = new Map(prisma.versions);
    const service = new EvalConfigSeedService(
      prisma as any,
      {
        ensureBuiltin: jest.fn(),
      } as any,
    );

    await service.seedBuiltinEvaluators();

    expect(
      prisma.evaluators.get('rag-answer-correctness')?.activeVersionId,
    ).toBe(activeId);
    for (let version = 1; version <= 3; version += 1) {
      expect(prisma.versions.get(`${evaluator.id}:${version}`)).toEqual(
        before.get(`${evaluator.id}:${version}`),
      );
    }
    const v4 = prisma.versions.get(`${evaluator.id}:4`);
    expect(v4?.promptTemplate).toBe(CORRECTNESS_V4_SYSTEM_PROMPT);
    expect(v4?.promptHash).toBe(sha256(CORRECTNESS_V4_SYSTEM_PROMPT));
    expect(v4?.variableMapping).toEqual(BUILTIN_JUDGE_INPUT_MAPPING_V8);
    const v5 = prisma.versions.get(`${evaluator.id}:5`);
    expect(v5?.promptTemplate).toBe(CORRECTNESS_V5_SYSTEM_PROMPT);
    expect(v5?.promptHash).toBe(sha256(CORRECTNESS_V5_SYSTEM_PROMPT));
    expect(v5?.variableMapping).toEqual(BUILTIN_JUDGE_INPUT_MAPPING_V9);
  });

  it('重复执行不新增实体或版本', async () => {
    const prisma = makeFakePrisma();
    const service = new EvalConfigSeedService(
      prisma as any,
      {
        ensureBuiltin: jest.fn(),
      } as any,
    );

    await service.seedBuiltinEvaluators();
    const second = await service.seedBuiltinEvaluators();

    expect(second.createdVersions).toBe(0);
    expect(second.reusedVersions).toBe(6);
    expect(prisma.evaluators.size).toBe(2);
    expect(prisma.versions.size).toBe(6);
  });

  it('两个实例并发执行仍只有两个 evaluator、六个内置版本', async () => {
    const prisma = makeFakePrisma();
    const a = new EvalConfigSeedService(
      prisma as any,
      {
        ensureBuiltin: jest.fn(),
      } as any,
    );
    const b = new EvalConfigSeedService(
      prisma as any,
      {
        ensureBuiltin: jest.fn(),
      } as any,
    );

    await Promise.all([a.seedBuiltinEvaluators(), b.seedBuiltinEvaluators()]);

    expect(prisma.evaluators.size).toBe(2);
    expect(prisma.versions.size).toBe(6);
    expect([...prisma.versions.values()].map((v) => v.version).sort()).toEqual([
      1, 1, 2, 3, 4, 5,
    ]);
  });

  it('种子里的 prompt hash 与运行时文本复算值一致', () => {
    const faithfulness = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-faithfulness',
    );
    const correctnessV1 = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-answer-correctness' && e.version === 1,
    );
    const correctnessV2 = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-answer-correctness' && e.version === 2,
    );
    const correctnessV3 = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-answer-correctness' && e.version === 3,
    );
    const correctnessV4 = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-answer-correctness' && e.version === 4,
    );
    const correctnessV5 = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-answer-correctness' && e.version === 5,
    );

    expect(faithfulness?.promptTemplate).toBe(JUDGE_SYSTEM_PROMPT);
    expect(correctnessV1?.promptTemplate).toBe(CORRECTNESS_V1_SYSTEM_PROMPT);
    expect(correctnessV2?.promptTemplate).toBe(CORRECTNESS_SYSTEM_PROMPT);
    expect(correctnessV3?.promptTemplate).toBe(CORRECTNESS_V3_SYSTEM_PROMPT);
    expect(correctnessV4?.promptTemplate).toBe(CORRECTNESS_V4_SYSTEM_PROMPT);
    expect(faithfulness?.promptHash).toBe(sha256(JUDGE_SYSTEM_PROMPT));
    expect(correctnessV1?.promptHash).toBe(
      sha256(CORRECTNESS_V1_SYSTEM_PROMPT),
    );
    expect(correctnessV2?.promptHash).toBe(sha256(CORRECTNESS_SYSTEM_PROMPT));
    expect(correctnessV3?.promptHash).toBe(
      sha256(CORRECTNESS_V3_SYSTEM_PROMPT),
    );
    expect(correctnessV4?.promptHash).toBe(
      sha256(CORRECTNESS_V4_SYSTEM_PROMPT),
    );
    expect(correctnessV4?.variableMapping).toEqual(
      BUILTIN_JUDGE_INPUT_MAPPING_V8,
    );
    expect(correctnessV5?.promptTemplate).toBe(CORRECTNESS_V5_SYSTEM_PROMPT);
    expect(correctnessV5?.promptHash).toBe(
      sha256(CORRECTNESS_V5_SYSTEM_PROMPT),
    );
    expect(correctnessV5?.variableMapping).toEqual(
      BUILTIN_JUDGE_INPUT_MAPPING_V9,
    );
    expect(JUDGE_PROMPT_VERSION).toBe('strict-v2');
    expect(CORRECTNESS_V1_PROMPT_VERSION).toBe('correctness-v1');
    expect(CORRECTNESS_PROMPT_VERSION).toBe('correctness-v2');
    expect(CORRECTNESS_V3_PROMPT_VERSION).toBe('correctness-v3');
    expect(CORRECTNESS_V4_PROMPT_VERSION).toBe('correctness-v4');
    expect(CORRECTNESS_V5_PROMPT_VERSION).toBe('correctness-v5');
    expect(correctnessV2?.variableMapping).toEqual(
      expect.objectContaining({ variables: expect.any(Array) }),
    );
  });

  it('已有内置版本 hash 漂移时只报告漂移、不原地覆盖', async () => {
    const prisma = makeFakePrisma();
    const service = new EvalConfigSeedService(
      prisma as any,
      {
        ensureBuiltin: jest.fn(),
      } as any,
    );
    await service.seedBuiltinEvaluators();

    const correctness = prisma.evaluators.get('rag-answer-correctness');
    const v3Key = `${correctness.id}:3`;
    const before = { ...prisma.versions.get(v3Key) };
    prisma.versions.set(v3Key, {
      ...before,
      promptHash: '0'.repeat(64),
      promptTemplate: 'stale text',
    });

    const report = await service.seedBuiltinEvaluators({ activate: true });

    expect(report.createdVersions).toBe(0);
    expect(report.driftedVersions).toEqual([
      expect.objectContaining({
        key: 'rag-answer-correctness',
        version: 3,
        expectedHash: before.promptHash,
        actualHash: '0'.repeat(64),
      }),
    ]);
    const after = prisma.versions.get(v3Key);
    expect(after.promptHash).toBe('0'.repeat(64));
    expect(after.promptTemplate).toBe('stale text');
    // 没有 version.update 调用入口 / 内容保持不变，符合不可变版本契约。
    expect(correctness.activeVersionId).toBe(
      prisma.versions.get(`${correctness.id}:5`)?.id,
    );
  });

  it('幂等预置 judge-input-v5/v6/v7/v8/v9 并汇总 created', async () => {
    const ensureBuiltin = jest
      .fn()
      .mockResolvedValueOnce({ created: false })
      .mockResolvedValueOnce({ created: false })
      .mockResolvedValueOnce({ created: false })
      .mockResolvedValueOnce({ created: false })
      .mockResolvedValueOnce({ created: true });
    const service = new EvalConfigSeedService(
      makeFakePrisma() as any,
      { ensureBuiltin } as any,
    );

    const report = await service.seedBuiltinVariableMapping({ activate: true });

    expect(report).toEqual({ created: true });
    expect(ensureBuiltin).toHaveBeenCalledTimes(5);
    expect(ensureBuiltin.mock.calls.map((call) => call[0])).toEqual([
      'judge-input-v5',
      'judge-input-v6',
      'judge-input-v7',
      'judge-input-v8',
      'judge-input-v9',
    ]);
    expect(ensureBuiltin.mock.calls.map((call) => call[1])).toEqual([
      BUILTIN_JUDGE_INPUT_MAPPING,
      BUILTIN_JUDGE_INPUT_MAPPING_V6,
      BUILTIN_JUDGE_INPUT_MAPPING_V7,
      BUILTIN_JUDGE_INPUT_MAPPING_V8,
      BUILTIN_JUDGE_INPUT_MAPPING_V9,
    ]);
    for (const call of ensureBuiltin.mock.calls) {
      expect(call[2]).toEqual({ activate: true });
    }

    ensureBuiltin.mockReset();
    ensureBuiltin.mockResolvedValue({ created: false });
    const again = await service.seedBuiltinVariableMapping();
    expect(again).toEqual({ created: false });
  });

  it('已停用的内置判官在启动种子时不自动恢复，修复入口显式恢复', async () => {
    const prisma = makeFakePrisma();
    const service = new EvalConfigSeedService(
      prisma as any,
      {
        ensureBuiltin: jest.fn(),
      } as any,
    );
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
