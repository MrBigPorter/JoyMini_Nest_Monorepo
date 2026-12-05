/**
 * checkpointer 写入追踪
 *
 * ── 为什么需要一层代理？ ──
 * PostgresSaver 的 put/putWrites 由 LangGraph 在节点之间调用，业务代码
 * 看不到写入是否成功。用 Proxy 包住写入方法后可以做到：
 *   1. 写失败 → ERROR 日志 + `ai_checkpointer_write_failures_total` 计数；
 *   2. 通过 AsyncLocalStorage 把这轮「状态没存上」的结论带给 trace，
 *      落 `statePersisted=false`；
 *   3. 错误继续向上抛，交给本轮错误路径处理，绝不把没存上当成功。
 *
 * 只在 postgres 模式包装；内存实现本身没有写入失败的概念。
 */

import { Logger } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import { incCounter } from '@api/common/metrics/metrics';
import type { CheckpointerRuntimeMode } from '../ai-runtime-status';

export interface CheckpointerSelection {
  saver: BaseCheckpointSaver;
  mode: CheckpointerRuntimeMode;
}

export interface CheckpointWriteTracker {
  statePersisted: boolean;
  failures: number;
  lastError?: string;
}

interface CheckpointWriteState {
  tracker: CheckpointWriteTracker;
}

const writeState = new AsyncLocalStorage<CheckpointWriteState>();

/** 每轮对话创建一个 tracker，跨越「成功」与「抛错」两条收尾路径。 */
export function createCheckpointWriteTracker(): CheckpointWriteTracker {
  return { statePersisted: true, failures: 0 };
}

/**
 * 在这一轮的异步上下文里追踪 checkpointer 写失败。
 * 写失败会置 tracker.statePersisted=false，并随错误一起往上抛；
 * tracker 由调用方持有，所以 catch 路径也能拿到结论。
 */
export function runWithCheckpointWrites<T>(
  tracker: CheckpointWriteTracker,
  fn: () => Promise<T>,
): Promise<T> {
  return writeState.run({ tracker }, fn);
}

function recordWriteFailure(error: unknown): void {
  const state = writeState.getStore();
  if (state) {
    state.tracker.statePersisted = false;
    state.tracker.failures += 1;
    state.tracker.lastError =
      error instanceof Error ? error.message : String(error);
  }
  incCounter('ai_checkpointer_write_failures_total');
}

/**
 * wrapCheckpointerWithWriteTracking — 包装 saver 的写入方法
 *
 * 只代理 put/putWrites（LangGraph 的写入入口），其余方法原样绑定透传。
 * 写失败时记录后重新抛出 —— 调用方（图执行）会走本轮错误路径，
 * 而不是在状态未持久化的情况下继续。
 */
export function wrapCheckpointerWithWriteTracking<T extends BaseCheckpointSaver>(
  saver: T,
  logger: Logger,
): T {
  const writeMethods = new Set<PropertyKey>(['put', 'putWrites']);

  return new Proxy(saver, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;

      if (writeMethods.has(prop)) {
        return async (...args: unknown[]) => {
          try {
            return await (value as (...a: unknown[]) => Promise<unknown>).apply(
              target,
              args,
            );
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            logger.error(
              `[checkpointer] write failed (${String(prop)}): ${message}; state not persisted for this round`,
            );
            recordWriteFailure(error);
            throw error;
          }
        };
      }

      return (value as (...a: unknown[]) => unknown).bind(target);
    },
  });
}
