import { ServiceUnavailableException } from '@nestjs/common';
import { Queue } from 'bullmq';

/**
 * 入队等待上限：Redis 断开时 `queue.add` 不能无限挂起。
 * 连接本身已关闭离线缓冲（enableOfflineQueue=false），这里再加一道墙钟兜底，
 * 保证上传/重建请求在有限时间内给出可解释错误。
 */
export const RAG_ENQUEUE_TIMEOUT_MS = 3000;

export interface EnqueueDocumentProcessingOptions {
  documentId: string;
  /** 本次要处理的文档版本，worker 只向量化这一版。 */
  targetVersion: number;
  trigger?: 'upload' | 'reindex' | 'manual' | 'rollback' | 'create';
  /**
   * 默认 false：新版本按 section_key + content_hash 复用上一 active 版本的
   * 向量与摘要，只补算 embedding IS NULL 的变化 chunk。
   * 确实需要整版重算（例如以后支持换 embedding 模型）时显式传 true。
   */
  force?: boolean;
}

/**
 * 确定性 jobId：同一文档同一版本只允许一个向量化任务。
 * BullMQ 的自定义 jobId 不允许包含冒号，所以用短横线分隔。
 */
export function ragDocumentJobId(documentId: string, version: number): string {
  return `rag-doc-${documentId}-v${version}`;
}

/**
 * create / upload / reindex / restore 共用的入队入口。
 *
 * 失败时抛 503，由调用方先把失败阶段与原因持久化到文档再向上抛；
 * 这样页面能同时看到「请求失败」和「哪一版、哪个阶段失败」。
 */
export async function enqueueDocumentProcessing(
  queue: Queue,
  options: EnqueueDocumentProcessingOptions,
): Promise<{ jobId: string }> {
  const {
    documentId,
    targetVersion,
    trigger = 'manual',
    force = false,
  } = options;
  const jobId = ragDocumentJobId(documentId, targetVersion);

  let timer: NodeJS.Timeout | undefined;
  try {
    const job = await Promise.race([
      queue.add(
        'embed',
        { documentId, targetVersion, force, trigger },
        { jobId },
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `入队超时（${RAG_ENQUEUE_TIMEOUT_MS}ms），队列可能不可用`,
              ),
            ),
          RAG_ENQUEUE_TIMEOUT_MS,
        );
      }),
    ]);

    return { jobId: job?.id ?? jobId };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    // 不在这里改写原因：调用方会带上「重建/上传」上下文再包装，
    // 落库的 process_error 保持最接近根因的一句话。
    throw new ServiceUnavailableException(message);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
