import { Prisma } from '@prisma/client';

export type IntentExampleWriteMode =
  | 'create'
  | 'append'
  | 'replace'
  | 'reindex'
  | 'rollback'
  | 'undo-candidate';

export interface IntentExampleSnapshotInput {
  domain: string;
  version: number;
  /** JSON 字符串：{ flat: string[], sections?: [...] } */
  sentences: string;
  configHash: string;
  mode: IntentExampleWriteMode;
  source?: string | null;
  candidateId?: string | null;
  actorId?: string | null;
}

/**
 * 域配置版本快照，必须与 intent_example_configs 的写入同事务。
 * 同一 domain + version 只写一次，重试幂等。
 */
export async function writeIntentExampleSnapshot(
  tx: Prisma.TransactionClient,
  input: IntentExampleSnapshotInput,
): Promise<void> {
  await tx.intentExampleVersion.createMany({
    data: [
      {
        domain: input.domain,
        version: input.version,
        sentences: input.sentences,
        configHash: input.configHash,
        mode: input.mode,
        source: input.source ?? null,
        candidateId: input.candidateId ?? null,
        actorId: input.actorId ?? null,
      },
    ],
    skipDuplicates: true,
  });
}
