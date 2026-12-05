import { ReleaseManifestService } from './release-manifest.service';
import { computeIndexVersion } from './release-version.util';
import { CODE_PROMPT_DOMAINS } from '@api/client/ai-customer/graph/agents/prompts/code-prompts';

const replaceableEnv = process.env as Record<string, string | undefined>;

const OLD_ENV = {
  APP_ENV: process.env.APP_ENV,
  NODE_ENV: process.env.NODE_ENV,
  APP_VERSION: process.env.APP_VERSION,
  GIT_SHA: process.env.GIT_SHA,
};

function restoreEnv() {
  for (const [key, value] of Object.entries(OLD_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function manifestRow(overrides: Record<string, unknown> = {}) {
  const now = new Date('2026-12-05T00:00:00.000Z');
  return {
    id: 'manifest-1',
    env: 'prod',
    codeSha: 'sha-abc',
    status: 'COMPLETE',
    kbVer: 'kb-1',
    promptVer: 'pv-1',
    indexVer: 'iv-1',
    sourceRunId: 'run-1',
    missing: [],
    history: [],
    revision: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeService() {
  const prisma = {
    aiEvalRun: { findUnique: jest.fn() },
    knowledgePrompt: { findMany: jest.fn().mockResolvedValue([]) },
    aiReleaseManifest: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest.fn(),
    },
  };
  const corpus = {
    getCurrent: jest.fn().mockResolvedValue({
      fingerprint: 'kb-1',
      docs: [{ docId: 'guide', locale: 'ph', activeVersion: 1 }],
      pendingActivation: [],
      generatedAt: '2026-12-05T00:00:00.000Z',
    }),
  };
  const service = new ReleaseManifestService(prisma as any, corpus as any);
  return { service, prisma, corpus };
}

describe('ReleaseManifestService', () => {
  beforeEach(() => {
    process.env.APP_ENV = 'prod';
    process.env.APP_VERSION = 'sha-abc';
    delete replaceableEnv.GIT_SHA;
    if (OLD_ENV.NODE_ENV === undefined) delete replaceableEnv.NODE_ENV;
    else replaceableEnv.NODE_ENV = OLD_ENV.NODE_ENV;
  });

  afterAll(restoreEnv);

  it('非外部运行不生成清单', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      id: 'run-1',
      mode: 'LIVE',
    });

    await expect(service.ensureFromRun('run-1')).resolves.toBeNull();
    expect(prisma.aiReleaseManifest.create).not.toHaveBeenCalled();
  });

  it('四元组齐全：创建 COMPLETE 清单', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      id: 'run-1',
      mode: 'EXTERNAL',
    });
    prisma.knowledgePrompt.findMany.mockResolvedValue([
      { name: 'order-agent', activeVersion: 3, status: 'active' },
    ]);
    prisma.aiReleaseManifest.create.mockImplementation(({ data }) =>
      Promise.resolve(manifestRow({ ...data })),
    );

    const view = await service.ensureFromRun('run-1');

    expect(view?.status).toBe('COMPLETE');
    expect(view?.kbVer).toBe('kb-1');
    expect(view?.promptVer).toEqual(expect.any(String));
    expect(view?.indexVer).toEqual(expect.any(String));
    expect(prisma.aiReleaseManifest.create).toHaveBeenCalledTimes(1);
  });

  it('DB 全部 inactive（生产现状）：代码默认 prompt 仍能算出 COMPLETE 清单', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      id: 'run-1',
      mode: 'EXTERNAL',
    });
    prisma.knowledgePrompt.findMany.mockResolvedValue(
      CODE_PROMPT_DOMAINS.map((name) => ({
        name,
        activeVersion: 1,
        status: 'inactive',
      })),
    );
    prisma.aiReleaseManifest.create.mockImplementation(({ data }) =>
      Promise.resolve(manifestRow({ ...data })),
    );

    const view = await service.ensureFromRun('run-1');

    expect(view?.status).toBe('COMPLETE');
    expect(view?.promptVer).toEqual(expect.any(String));
    expect(view?.promptVer).not.toBeNull();
    expect((view?.missing as any[]).map((item) => item.id)).not.toContain(
      'promptVer',
    );
  });

  it('同值重复运行是 no-op，不递增 revision', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      id: 'run-1',
      mode: 'EXTERNAL',
    });
    prisma.knowledgePrompt.findMany.mockResolvedValue([
      { name: 'order-agent', activeVersion: 3, status: 'active' },
    ]);
    const promptVer = await service.currentPromptVersion();
    prisma.aiReleaseManifest.findUnique.mockResolvedValue(
      manifestRow({
        promptVer,
        indexVer: computeIndexVersion([
          { docId: 'guide', locale: 'ph', activeVersion: 1 },
        ]),
      }),
    );

    const view = await service.ensureFromRun('run-1');

    expect(view?.revision).toBe(1);
    expect(prisma.aiReleaseManifest.update).not.toHaveBeenCalled();
  });

  it('版本变化：更新当前行、revision + 1 并保留 history', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      id: 'run-2',
      mode: 'EXTERNAL',
    });
    prisma.knowledgePrompt.findMany.mockResolvedValue([
      { name: 'order-agent', activeVersion: 4, status: 'active' },
    ]);
    const existing = manifestRow({ revision: 1, promptVer: 'pv-old' });
    prisma.aiReleaseManifest.findUnique.mockResolvedValue(existing);
    prisma.aiReleaseManifest.update.mockImplementation(({ data }) =>
      Promise.resolve(manifestRow({ ...existing, ...data })),
    );

    const view = await service.ensureFromRun('run-2');

    expect(view?.revision).toBe(2);
    const update = prisma.aiReleaseManifest.update.mock.calls[0][0];
    expect(update.data.history[0]).toMatchObject({
      revision: 1,
      promptVer: 'pv-old',
    });
    expect(prisma.aiReleaseManifest.create).not.toHaveBeenCalled();
  });

  it('先 MISSING 后外部运行：同键升级为 COMPLETE', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      id: 'run-new',
      mode: 'EXTERNAL',
    });
    prisma.knowledgePrompt.findMany.mockResolvedValue([
      { name: 'order-agent', activeVersion: 3, status: 'active' },
    ]);
    const existing = manifestRow({
      status: 'MISSING',
      kbVer: null,
      promptVer: null,
      indexVer: null,
      missing: [{ id: 'releaseManifest', reason: '该发布没有版本清单' }],
      revision: 1,
      sourceRunId: 'run-old',
    });
    prisma.aiReleaseManifest.findUnique.mockResolvedValue(existing);
    prisma.aiReleaseManifest.update.mockImplementation(({ data }) =>
      Promise.resolve(manifestRow({ ...existing, ...data })),
    );

    const view = await service.ensureFromRun('run-new');

    expect(view?.status).toBe('COMPLETE');
    expect(view?.revision).toBe(2);
    expect(view?.sourceRunId).toBe('run-new');
    const update = prisma.aiReleaseManifest.update.mock.calls[0][0];
    expect(update.data.history[0]).toMatchObject({ status: 'MISSING' });
    expect(prisma.aiReleaseManifest.create).not.toHaveBeenCalled();
  });

  it('语料读取失败：落 INCOMPLETE 并记录缺失项，不抛错', async () => {
    const { service, prisma, corpus } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      id: 'run-1',
      mode: 'EXTERNAL',
    });
    corpus.getCurrent.mockRejectedValue(new Error('db down'));
    prisma.aiReleaseManifest.create.mockImplementation(({ data }) =>
      Promise.resolve(manifestRow({ ...data })),
    );

    const view = await service.ensureFromRun('run-1');

    expect(view?.status).toBe('INCOMPLETE');
    expect((view?.missing as any[]).map((item) => item.id)).toEqual(
      expect.arrayContaining(['kbVer', 'indexVer']),
    );
  });

  it('环境缺失：不写 COMPLETE', async () => {
    process.env.APP_ENV = '';
    replaceableEnv.NODE_ENV = '';
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      id: 'run-1',
      mode: 'EXTERNAL',
    });
    prisma.knowledgePrompt.findMany.mockResolvedValue([
      { name: 'order-agent', activeVersion: 3, status: 'active' },
    ]);
    prisma.aiReleaseManifest.create.mockImplementation(({ data }) =>
      Promise.resolve(manifestRow({ ...data })),
    );

    const view = await service.ensureFromRun('run-1');

    expect(view?.status).toBe('INCOMPLETE');
    expect((view?.missing as any[]).map((item) => item.id)).toContain('env');
  });

  it('并发创建撞唯一约束后读回同一行', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      id: 'run-1',
      mode: 'EXTERNAL',
    });
    prisma.knowledgePrompt.findMany.mockResolvedValue([
      { name: 'order-agent', activeVersion: 3, status: 'active' },
    ]);
    const promptVer = await service.currentPromptVersion();
    prisma.aiReleaseManifest.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValue(
        manifestRow({
          promptVer,
          indexVer: computeIndexVersion([
            { docId: 'guide', locale: 'ph', activeVersion: 1 },
          ]),
        }),
      );
    prisma.aiReleaseManifest.create.mockRejectedValue({ code: 'P2002' });

    const view = await service.ensureFromRun('run-1');

    expect(view?.codeSha).toBe('sha-abc');
    expect(prisma.aiReleaseManifest.create).toHaveBeenCalledTimes(1);
  });

  describe('markMissing', () => {
    it('无清单时写入 MISSING 行', async () => {
      const { service, prisma } = makeService();
      prisma.aiReleaseManifest.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValue(
          manifestRow({
            status: 'MISSING',
            kbVer: null,
            promptVer: null,
            indexVer: null,
          }),
        );
      prisma.aiReleaseManifest.create.mockResolvedValue(
        manifestRow({ status: 'MISSING' }),
      );

      const view = await service.markMissing('prod', 'sha-old', 'run-old');

      expect(view?.status).toBe('MISSING');
      expect(prisma.aiReleaseManifest.create).toHaveBeenCalledTimes(1);
    });

    it('已有 COMPLETE 记录不降级', async () => {
      const { service, prisma } = makeService();
      prisma.aiReleaseManifest.findUnique.mockResolvedValue(manifestRow());

      const view = await service.markMissing('prod', 'sha-abc', 'run-1');

      expect(view?.status).toBe('COMPLETE');
      expect(prisma.aiReleaseManifest.create).not.toHaveBeenCalled();
    });

    it('环境或版本未知时跳过', async () => {
      const { service, prisma } = makeService();
      await expect(
        service.markMissing('unknown', 'sha-old', 'run-old'),
      ).resolves.toBeNull();
      expect(prisma.aiReleaseManifest.findUnique).not.toHaveBeenCalled();
    });
  });
});
