import { Prisma } from '@prisma/client';
import { sha256 } from '@api/common/crypto.util';

/** 写快照需要的文档字段，来自 `knowledge_documents` 当前行。 */
export interface SnapshotDocumentLike {
  id: string;
  version: number;
  title: string;
  domain: string;
  locale: string;
  keywords: string[];
  contentType: string;
  priority: string;
  content: string;
  contentHash: string | null;
}

export type SnapshotSource = 'create' | 'upload' | 'update' | 'rollback';

export interface SnapshotOptions {
  source: SnapshotSource;
  restoredFromVersion?: number | null;
  createdBy?: string | null;
}

/**
 * 在业务事务内写一条不可变正文快照。
 *
 * 快照与文档行必须同事务：任一方失败都整体回滚，不能出现
 * 「正文变了但历史里没有这一版」或反之。`skipDuplicates` 让重试幂等
 * （同一 documentId + version 只写一次）。
 */
export async function writeDocumentSnapshot(
  tx: Prisma.TransactionClient,
  doc: SnapshotDocumentLike,
  opts: SnapshotOptions,
): Promise<void> {
  await tx.knowledgeDocumentVersion.createMany({
    data: [
      {
        documentId: doc.id,
        version: doc.version,
        content: doc.content,
        contentHash: doc.contentHash ?? sha256(doc.content),
        title: doc.title,
        domain: doc.domain,
        locale: doc.locale,
        keywords: doc.keywords ?? [],
        contentType: doc.contentType,
        priority: doc.priority,
        source: opts.source,
        restoredFromVersion: opts.restoredFromVersion ?? null,
        createdBy: opts.createdBy ?? null,
      },
    ],
    skipDuplicates: true,
  });
}
