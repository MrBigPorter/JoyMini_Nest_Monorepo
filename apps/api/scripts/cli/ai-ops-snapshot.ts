/**
 * 手工重算运营日快照（排障 / 本地验收用）。
 *
 * 用法:
 *   yarn workspace @lucky/api ai-ops-snapshot                     # 最近 3 个完整 UTC 日
 *   yarn workspace @lucky/api ai-ops-snapshot -- --date=2026-12-02 # 指定某一天
 *   docker exec -it lucky-backend-dev \
 *     node apps/api/dist/scripts/cli/ai-ops-snapshot.js --date=2026-12-02
 *
 * 也可直接复用 snapshotDay 的幂等语义：同一天重复执行会整体替换该日结果。
 */
import { PrismaClient } from '@prisma/client';
import { AiOpsSnapshotService } from '../../src/admin/ai-ops/ai-ops-snapshot.service';
import type { PrismaService } from '../../src/common/prisma/prisma.service';
import { loadEnvForHost } from '../utils/load-env-for-host';

loadEnvForHost();

function readDateArg(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--date=')) return arg.slice('--date='.length);
    if (arg === '--date') return argv[i + 1];
  }
  return undefined;
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    console.error('[ai-ops-snapshot] DATABASE_URL is required');
    process.exitCode = 1;
    return;
  }

  const prisma = new PrismaClient();
  const service = new AiOpsSnapshotService(
    prisma as unknown as PrismaService,
  );
  const date = readDateArg(process.argv.slice(2));

  try {
    if (date) {
      const result = await service.snapshotDay(date);
      console.log(
        `[ai-ops-snapshot] ${result.day}: ${result.rows} rows`,
      );
      return;
    }

    const results = await service.snapshotRecentDays(3);
    for (const result of results) {
      if (result.ok) {
        console.log(
          `[ai-ops-snapshot] ${result.day}: ${result.rows} rows`,
        );
      } else {
        console.error(
          `[ai-ops-snapshot] ${result.day}: FAILED - ${result.error}`,
        );
      }
    }
    if (results.some((result) => !result.ok)) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error('[ai-ops-snapshot] fatal:', error);
  process.exitCode = 1;
});
