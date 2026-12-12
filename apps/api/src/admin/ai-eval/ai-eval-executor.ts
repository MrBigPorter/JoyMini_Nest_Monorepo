import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';

/**
 * 评测执行者指纹。
 *
 * 背景：同一台开发机上可能同时存在容器内后端与宿主机 `nest start --watch`，
 * 两者共用同一个 Redis，会抢同一个 `AI_EVAL_QUEUE`。谁消费 job 不写进 run 的话，
 * 每次分数异常都只能事后翻 docker logs 反推。
 *
 * 写入时机：真正消费 job 的进程在 executeRun 开始时写入 `ai_eval_runs.executor`；
 * NOT 在创建 run 的进程写 —— 两者可以是不同进程。
 */
export interface ExecutorFingerprint {
  /** 机器名；容器内是容器 hostname。 */
  host: string;
  /** 进程号，用于区分同一台机器上的多个后端。 */
  pid: number;
  /** 是否运行在容器内。 */
  container: boolean;
  /**
   * 本进程读取的 env 来源，由启动方显式注入：
   * compose 注入 `container/deploy/.env.dev`，make dev-api 注入 `host/apps-api/.env`。
   * 未注入记 `unknown` —— 不探测文件，避免猜。
   */
  envSource: string;
  /** 执行进程自报的代码版本（容器内通常为 unknown）。 */
  codeVersion: string;
  /** 指纹写入时间（ISO8601）。 */
  recordedAt: string;
}

/** 容器判定：优先显式覆盖，其次 Docker 挂载的 `/.dockerenv`。 */
export function isRunningInContainer(
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.EXECUTOR_CONTAINER === 'true') return true;
  if (env.EXECUTOR_CONTAINER === 'false') return false;
  try {
    return existsSync('/.dockerenv');
  } catch {
    return false;
  }
}

export function buildExecutorFingerprint(
  extra: { codeVersion?: string } = {},
  env: Record<string, string | undefined> = process.env,
): ExecutorFingerprint {
  return {
    host: hostname(),
    pid: process.pid,
    container: isRunningInContainer(env),
    envSource: (env.EXECUTOR_ENV_SOURCE ?? '').trim() || 'unknown',
    codeVersion: (extra.codeVersion ?? '').trim() || 'unknown',
    recordedAt: new Date().toISOString(),
  };
}

/**
 * 评测队列消费者开关。默认开（容器/生产不受影响）；
 * 设 `AI_EVAL_CONSUMER_ENABLED=false` 的进程不注册 worker，就不会抢 job。
 */
export function isEvalConsumerEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (env.AI_EVAL_CONSUMER_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
}

/**
 * 启动时播报消费者状态。做成 provider 而不是写在模块类构造器里：
 * 模块类构造器没有保证执行时机，provider 的 onModuleInit 是确定会被调用的。
 */
@Injectable()
export class EvalConsumerStatusLogger implements OnModuleInit {
  private readonly logger = new Logger('AiEvalConsumer');

  onModuleInit(): void {
    if (!isEvalConsumerEnabled()) {
      this.logger.log(
        'eval queue consumer DISABLED for this process (AI_EVAL_CONSUMER_ENABLED=false)',
      );
    } else if (!isRunningInContainer()) {
      this.logger.warn(
        'eval queue consumer ENABLED outside a container — this process will compete with the container for eval jobs. ' +
          'For local dev start with AI_EVAL_CONSUMER_ENABLED=false (make dev-api already does).',
      );
    } else {
      this.logger.log(
        `eval queue consumer ENABLED (container, env=${(process.env.EXECUTOR_ENV_SOURCE ?? '').trim() || 'unknown'})`,
      );
    }
  }
}
