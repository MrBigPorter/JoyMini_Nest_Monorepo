/**
 * 清理已下线的 human_support 意图数据（排障 / 上线后收尾用）。
 *
 * 用法（在 apps/api 下执行）:
 *   npx tsx scripts/cli/cleanup-human-support.ts               # dry-run：只打印行数与样本
 *   npx tsx scripts/cli/cleanup-human-support.ts --apply       # 真正删除
 *
 * 也可在容器内执行：
 *   docker exec -it lucky-backend-dev \
 *     node apps/api/dist/scripts/cli/cleanup-human-support.js --apply
 *
 * 默认 dry-run 不改数据；`--apply` 只删除精确匹配的三张贴表数据，可重复执行。
 */
import { PrismaClient } from '@prisma/client';
import type { PrismaService } from '../../src/common/prisma/prisma.service';
import { cleanupHumanSupport } from '../../src/admin/intent-examples/human-support-cleanup';
import { loadEnvForHost } from '../utils/load-env-for-host';

loadEnvForHost();

function hasFlag(argv: string[], flag: string): boolean {
  return argv.includes(flag);
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    console.error('[cleanup-human-support] DATABASE_URL is required');
    process.exitCode = 1;
    return;
  }

  const apply = hasFlag(process.argv.slice(2), '--apply');
  const prisma = new PrismaClient();

  try {
    const result = await cleanupHumanSupport(
      prisma as unknown as PrismaService,
      { apply },
    );

    console.log(
      `[cleanup-human-support] domain=${result.domain} mode=${apply ? 'APPLY' : 'DRY-RUN'}`,
    );
    console.log(`  intent_examples        ${result.counts.intentExamples} 行`);
    console.log(
      `  intent_example_configs ${result.counts.intentExampleConfigs} 行`,
    );
    console.log(`  intent_domains         ${result.counts.intentDomains} 行`);

    for (const sample of result.samples.intentExamples) {
      console.log(
        `  sample[intent_examples] ${sample.id} ${sample.domain} ${sample.sentence}`,
      );
    }
    for (const sample of result.samples.intentExampleConfigs) {
      console.log(
        `  sample[intent_example_configs] ${sample.id} ${sample.domain}`,
      );
    }
    for (const sample of result.samples.intentDomains) {
      console.log(`  sample[intent_domains] ${sample.id} ${sample.label}`);
    }

    if (!apply) {
      console.log(
        '[cleanup-human-support] dry-run：未删除任何行；确认样本后加 --apply 执行删除',
      );
      return;
    }

    console.log(
      `[cleanup-human-support] 已删除 intent_examples=${result.deleted?.intentExamples ?? 0}, ` +
        `intent_example_configs=${result.deleted?.intentExampleConfigs ?? 0}, ` +
        `intent_domains=${result.deleted?.intentDomains ?? 0}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error('[cleanup-human-support] fatal:', error);
  process.exitCode = 1;
});
