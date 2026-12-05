/**
 * human_support 残留清理。
 *
 * human_support 已从意图注册表与默认示例中下线，但历史数据库里可能还留着
 * 三张表的数据（`intent_examples` / `intent_example_configs` / `intent_domains`）。
 * 这里提供纯函数，默认只统计（dry-run），传 `apply: true` 才真正删除。
 *
 * 设计约束：
 * - 幂等：重复执行时第二次 counts 为 0、删除行数也为 0。
 * - 精确：只匹配 `domain = 'human_support'`（`intent_domains` 用 `label`），
 *   不按前缀/模糊匹配，避免误删 `human_support_v2` 之类的数据。
 * - 不用 Prisma 迁移：生产先跑 dry-run 看行数与样本，确认后再 `--apply`。
 */
import type { PrismaService } from '@api/common/prisma/prisma.service';

/** 已下线的意图域名称。 */
export const HUMAN_SUPPORT_DOMAIN = 'human_support';

/** dry-run 每张表打印的样本条数。 */
export const DEFAULT_SAMPLE_SIZE = 5;

export interface HumanSupportCleanupOptions {
  /** 是否真正执行删除；默认 false（dry-run）。 */
  apply?: boolean;
  /** 每张表打印的样本条数；默认 5。 */
  sampleSize?: number;
}

export interface HumanSupportRowCounts {
  intentExamples: number;
  intentExampleConfigs: number;
  intentDomains: number;
}

export interface HumanSupportSamples {
  intentExamples: Array<{ id: string; domain: string; sentence: string }>;
  intentExampleConfigs: Array<{ id: string; domain: string }>;
  intentDomains: Array<{ id: string; label: string }>;
}

export interface HumanSupportCleanupResult {
  /** 本次是否执行了删除。 */
  apply: boolean;
  /** 被清理的域名称。 */
  domain: string;
  /** 清理前（dry-run 时即"将删除"）三张表的行数。 */
  counts: HumanSupportRowCounts;
  /** 实际删除行数；dry-run 时为 null。 */
  deleted: HumanSupportRowCounts | null;
  /** 清理前的样本，供人工确认。 */
  samples: HumanSupportSamples;
}

/**
 * 统计并（可选）删除 human_support 在三张表中的残留。
 *
 * @param prisma Prisma 客户端（测试可传 mock）
 * @param options `apply` 为 true 才执行删除
 */
export async function cleanupHumanSupport(
  prisma: PrismaService,
  options: HumanSupportCleanupOptions = {},
): Promise<HumanSupportCleanupResult> {
  const apply = options.apply === true;
  const sampleSize = options.sampleSize ?? DEFAULT_SAMPLE_SIZE;
  const domainWhere = { domain: HUMAN_SUPPORT_DOMAIN };
  const labelWhere = { label: HUMAN_SUPPORT_DOMAIN };

  const [intentExamples, intentExampleConfigs, intentDomains] =
    await Promise.all([
      prisma.intentExample.count({ where: domainWhere }),
      prisma.intentExampleConfig.count({ where: domainWhere }),
      prisma.intentDomain.count({ where: labelWhere }),
    ]);

  const [exampleSamples, configSamples, domainSamples] = await Promise.all([
    prisma.intentExample.findMany({
      where: domainWhere,
      select: { id: true, domain: true, sentence: true },
      orderBy: { id: 'asc' },
      take: sampleSize,
    }),
    prisma.intentExampleConfig.findMany({
      where: domainWhere,
      select: { id: true, domain: true },
      take: sampleSize,
    }),
    prisma.intentDomain.findMany({
      where: labelWhere,
      select: { id: true, label: true },
      take: sampleSize,
    }),
  ]);

  const result: HumanSupportCleanupResult = {
    apply,
    domain: HUMAN_SUPPORT_DOMAIN,
    counts: { intentExamples, intentExampleConfigs, intentDomains },
    deleted: null,
    samples: {
      intentExamples: exampleSamples,
      intentExampleConfigs: configSamples,
      intentDomains: domainSamples,
    },
  };

  if (!apply) return result;

  const [examples, configs, domains] = await prisma.$transaction([
    prisma.intentExample.deleteMany({ where: domainWhere }),
    prisma.intentExampleConfig.deleteMany({ where: domainWhere }),
    prisma.intentDomain.deleteMany({ where: labelWhere }),
  ]);

  result.deleted = {
    intentExamples: examples.count,
    intentExampleConfigs: configs.count,
    intentDomains: domains.count,
  };
  return result;
}
