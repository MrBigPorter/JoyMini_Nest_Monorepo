import { Logger } from '@nestjs/common';
import { AiEvalDatasetService } from './ai-eval-dataset.service';
import { RELEASE_GATE_MODE_CONFIG_KEY } from './release-gate-mode';

/**
 * 发布门禁开关：
 * - 缺失 / 非法 / 读库失败 → advisory（不阻断），并 WARN；
 * - 合法值以 DB 为准；切换提交后写审计，值未变不写；
 * - 证据响应带 `releaseGateMode`，切换后下一轮立即是新值。
 */
function makeService() {
  const prisma: any = {
    systemConfig: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
    },
    aiEvalRun: { findUnique: jest.fn() },
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const corpusFingerprint = {
    getCurrent: jest.fn().mockResolvedValue({ fingerprint: 'fp-1', docs: [] }),
  };
  const releaseManifest = {
    find: jest.fn().mockResolvedValue(null),
    currentPromptVersion: jest.fn().mockResolvedValue('prompt-ver-1'),
  };
  const service = new AiEvalDatasetService(
    prisma,
    {} as any,
    {} as any,
    {} as any,
    corpusFingerprint as any,
    releaseManifest as any,
    audit as any,
    { resolve: jest.fn().mockResolvedValue([]) } as any,
    { run: jest.fn() } as any,
    { listForAgreement: jest.fn().mockResolvedValue([]) } as any,
      { publish: jest.fn().mockResolvedValue({ version: { id: 'dv-test' } }) } as any,
);
  return { service, prisma, audit, corpusFingerprint, releaseManifest };
}

describe('发布门禁模式读取', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => warn.mockRestore());

  it('配置缺失：回落 advisory 并 WARN', async () => {
    const { service } = makeService();

    await expect(service.getReleaseGateMode()).resolves.toEqual({
      mode: 'advisory',
      source: 'default',
      raw: null,
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('missing, using advisory'),
    );
  });

  it('合法值：以 DB 为准', async () => {
    const { service, prisma } = makeService();
    prisma.systemConfig.findUnique.mockResolvedValue({ value: 'enforce' });

    await expect(service.getReleaseGateMode()).resolves.toEqual({
      mode: 'enforce',
      source: 'db',
      raw: 'enforce',
    });
    expect(prisma.systemConfig.findUnique).toHaveBeenCalledWith({
      where: { key: RELEASE_GATE_MODE_CONFIG_KEY },
      select: { value: true },
    });
  });

  it('非法值：回落 advisory，保留原值并 WARN', async () => {
    const { service, prisma } = makeService();
    prisma.systemConfig.findUnique.mockResolvedValue({ value: 'block' });

    await expect(service.getReleaseGateMode()).resolves.toEqual({
      mode: 'advisory',
      source: 'default',
      raw: 'block',
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('invalid value="block"'),
    );
  });

  it('读库失败：回落 advisory 并 WARN', async () => {
    const { service, prisma } = makeService();
    prisma.systemConfig.findUnique.mockRejectedValue(new Error('db down'));

    await expect(service.getReleaseGateMode()).resolves.toEqual({
      mode: 'advisory',
      source: 'default',
      raw: null,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('db down'));
  });
});

describe('发布门禁模式写入', () => {
  it('切换成功后写审计（from/to），返回前后值', async () => {
    const { service, prisma, audit } = makeService();
    prisma.systemConfig.findUnique.mockResolvedValue({ value: 'advisory' });

    await expect(
      service.setReleaseGateMode('enforce', 'admin-1', '1.2.3.4'),
    ).resolves.toEqual({ mode: 'enforce', previousMode: 'advisory' });

    expect(prisma.systemConfig.upsert).toHaveBeenCalledWith({
      where: { key: RELEASE_GATE_MODE_CONFIG_KEY },
      create: { key: RELEASE_GATE_MODE_CONFIG_KEY, value: 'enforce' },
      update: { value: 'enforce' },
    });
    expect(audit.record).toHaveBeenCalledWith({
      module: 'ai-eval',
      action: 'set-release-gate-mode',
      target: RELEASE_GATE_MODE_CONFIG_KEY,
      from: 'advisory',
      to: 'enforce',
      reason: 'release-gate-mode',
      actorId: 'admin-1',
      ip: '1.2.3.4',
    });
  });

  it('写入同值不产生审计', async () => {
    const { service, prisma, audit } = makeService();
    prisma.systemConfig.findUnique.mockResolvedValue({ value: 'enforce' });

    await service.setReleaseGateMode('enforce', 'admin-1');
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('审计写失败不影响开关落库', async () => {
    const { service, prisma, audit } = makeService();
    prisma.systemConfig.findUnique.mockResolvedValue({ value: 'advisory' });
    audit.record.mockRejectedValue(new Error('audit down'));

    await expect(service.setReleaseGateMode('enforce')).resolves.toEqual({
      mode: 'enforce',
      previousMode: 'advisory',
    });
    expect(prisma.systemConfig.upsert).toHaveBeenCalled();
  });
});

describe('发布证据带 releaseGateMode', () => {
  it('开关切换后，下一轮证据立即返回新值', async () => {
    const { service, prisma, corpusFingerprint, releaseManifest } =
      makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      id: 'run-1',
      status: 'COMPLETED',
      mode: 'EXTERNAL',
      scope: 'full',
      results: [],
    });
    prisma.systemConfig.findUnique
      .mockResolvedValueOnce({ value: 'advisory' })
      .mockResolvedValueOnce({ value: 'enforce' });

    const before = await service.getRunEvidence('run-1', null);
    const after = await service.getRunEvidence('run-1', null);

    expect(before.releaseGateMode).toBe('advisory');
    expect(after.releaseGateMode).toBe('enforce');
    expect(corpusFingerprint.getCurrent).toHaveBeenCalledTimes(2);
    expect(releaseManifest.find).toHaveBeenCalledTimes(2);
  });
});
