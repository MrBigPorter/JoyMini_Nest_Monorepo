import {
  cleanupHumanSupport,
  HUMAN_SUPPORT_DOMAIN,
} from './human-support-cleanup';
import type { PrismaService } from '@api/common/prisma/prisma.service';

interface MockCounts {
  intentExamples: number;
  intentExampleConfigs: number;
  intentDomains: number;
}

function buildPrisma(
  counts: MockCounts = {
    intentExamples: 0,
    intentExampleConfigs: 0,
    intentDomains: 0,
  },
) {
  const intentExample = {
    count: jest.fn().mockResolvedValue(counts.intentExamples),
    findMany: jest
      .fn()
      .mockResolvedValue(
        counts.intentExamples > 0
          ? [{ id: 'ex-1', domain: HUMAN_SUPPORT_DOMAIN, sentence: '转人工' }]
          : [],
      ),
    deleteMany: jest.fn().mockResolvedValue({ count: counts.intentExamples }),
  };
  const intentExampleConfig = {
    count: jest.fn().mockResolvedValue(counts.intentExampleConfigs),
    findMany: jest
      .fn()
      .mockResolvedValue(
        counts.intentExampleConfigs > 0
          ? [{ id: 'cfg-1', domain: HUMAN_SUPPORT_DOMAIN }]
          : [],
      ),
    deleteMany: jest
      .fn()
      .mockResolvedValue({ count: counts.intentExampleConfigs }),
  };
  const intentDomain = {
    count: jest.fn().mockResolvedValue(counts.intentDomains),
    findMany: jest
      .fn()
      .mockResolvedValue(
        counts.intentDomains > 0
          ? [{ id: 'dom-1', label: HUMAN_SUPPORT_DOMAIN }]
          : [],
      ),
    deleteMany: jest.fn().mockResolvedValue({ count: counts.intentDomains }),
  };

  const prisma = {
    intentExample,
    intentExampleConfig,
    intentDomain,
    $transaction: jest.fn((ops: unknown[]) => Promise.all(ops)),
  };

  return {
    prisma: prisma as unknown as PrismaService,
    mocks: { intentExample, intentExampleConfig, intentDomain, prisma },
  };
}

describe('cleanupHumanSupport', () => {
  it('dry-run 只统计不删除，返回三张表计数与样本', async () => {
    const { prisma, mocks } = buildPrisma({
      intentExamples: 30,
      intentExampleConfigs: 1,
      intentDomains: 1,
    });

    const result = await cleanupHumanSupport(prisma);

    expect(result.apply).toBe(false);
    expect(result.domain).toBe(HUMAN_SUPPORT_DOMAIN);
    expect(result.counts).toEqual({
      intentExamples: 30,
      intentExampleConfigs: 1,
      intentDomains: 1,
    });
    expect(result.deleted).toBeNull();
    expect(result.samples.intentExamples).toHaveLength(1);
    expect(result.samples.intentExampleConfigs).toHaveLength(1);
    expect(result.samples.intentDomains).toHaveLength(1);

    expect(mocks.intentExample.deleteMany).not.toHaveBeenCalled();
    expect(mocks.intentExampleConfig.deleteMany).not.toHaveBeenCalled();
    expect(mocks.intentDomain.deleteMany).not.toHaveBeenCalled();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('apply=true 用精确条件删除三张表并返回删除行数', async () => {
    const { prisma, mocks } = buildPrisma({
      intentExamples: 30,
      intentExampleConfigs: 1,
      intentDomains: 1,
    });

    const result = await cleanupHumanSupport(prisma, { apply: true });

    expect(result.apply).toBe(true);
    expect(result.deleted).toEqual({
      intentExamples: 30,
      intentExampleConfigs: 1,
      intentDomains: 1,
    });

    expect(mocks.intentExample.deleteMany).toHaveBeenCalledWith({
      where: { domain: HUMAN_SUPPORT_DOMAIN },
    });
    expect(mocks.intentExampleConfig.deleteMany).toHaveBeenCalledWith({
      where: { domain: HUMAN_SUPPORT_DOMAIN },
    });
    expect(mocks.intentDomain.deleteMany).toHaveBeenCalledWith({
      where: { label: HUMAN_SUPPORT_DOMAIN },
    });
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('重复执行幂等：第二次计数与删除行数均为 0', async () => {
    const { prisma } = buildPrisma();

    const result = await cleanupHumanSupport(prisma, { apply: true });

    expect(result.counts).toEqual({
      intentExamples: 0,
      intentExampleConfigs: 0,
      intentDomains: 0,
    });
    expect(result.deleted).toEqual({
      intentExamples: 0,
      intentExampleConfigs: 0,
      intentDomains: 0,
    });
    expect(result.samples.intentExamples).toEqual([]);
  });

  it('自定义 sampleSize 传给 findMany 的 take', async () => {
    const { prisma, mocks } = buildPrisma({
      intentExamples: 30,
      intentExampleConfigs: 1,
      intentDomains: 1,
    });

    await cleanupHumanSupport(prisma, { sampleSize: 2 });

    expect(mocks.intentExample.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 2 }),
    );
    expect(mocks.intentExampleConfig.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 2 }),
    );
  });
});
