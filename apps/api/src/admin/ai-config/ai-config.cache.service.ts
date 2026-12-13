import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { RedisClientType } from 'redis';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { RedisService } from '@api/common/redis/redis.service';
import {
  AI_CONFIG_DEFINITIONS,
  AiConfigDefinition,
  AiConfigValue,
  findAiConfigDefinition,
  resolveFallbackValue,
  validateAiConfigValue,
} from './ai-config.registry';
import { AiConfigEntry, setAiConfigRuntime } from './ai-config.runtime';

export const AI_CONFIG_INVALIDATE_CHANNEL = 'ai:config:invalidate';
export const AI_CONFIG_REDIS_PREFIX = 'ai:config:';

/** 普通项 15s、高风险项 5s；多实例靠这个窗口收敛。 */
const NORMAL_TTL_MS = 15_000;
const HIGH_RISK_TTL_MS = 5_000;
/** 刷新失败后的重试间隔，避免依赖故障时每次读取都打 DB。 */
const RETRY_MS = 5_000;
/**
 * 单次 Redis 操作上限。
 *
 * node-redis 断线时默认把命令放进离线队列等重连，管理端 GET 会被挂住几十分钟。
 * 配置中心必须降级为「最后已知值 + stale」，所以这里给 Redis 调用加硬超时；
 * 超时即按读取失败处理，后续命令仍会在重连后执行（set/del/publish 幂等）。
 */
const REDIS_OP_TIMEOUT_MS = 1_000;

interface CacheRecord {
  entry: AiConfigEntry;
  expiresAt: number;
}

interface RedisPayload {
  value: unknown;
  version?: unknown;
}

/**
 * 配置读取：进程内快照 + Redis 缓存 + DB 回落。
 *
 * 热路径同步读取只碰 Map，绝不 await；过期后在后台刷新。刷新失败保留
 * 最后已知值并标 `stale`，让页面看得见“配置不可读”，而不是静默切换默认值。
 */
@Injectable()
export class AiConfigCacheService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AiConfigCacheService.name);
  private readonly records = new Map<string, CacheRecord>();
  private readonly refreshing = new Map<string, Promise<void>>();
  private subscriber?: RedisClientType;
  private destroyed = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  onModuleInit(): void {
    setAiConfigRuntime(this);
    void this.warmup();
    void this.startSubscriber();
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    setAiConfigRuntime(null);
    if (this.subscriber) {
      try {
        await this.subscriber.quit();
      } catch (error) {
        this.logger.warn(
          `[AiConfig] subscriber quit failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      this.subscriber = undefined;
    }
  }

  /** 热路径入口：未过期直接返回；过期返回旧值并在后台刷新。 */
  getEntrySync(key: string): AiConfigEntry | undefined {
    const def = findAiConfigDefinition(key);
    if (!def) {
      this.logger.error(`[AiConfig] 未注册的配置项：${key}`);
      return undefined;
    }

    const record = this.records.get(key);
    const now = Date.now();
    if (record && record.expiresAt > now && !record.entry.stale) {
      return record.entry;
    }
    if (record && record.expiresAt > now && record.entry.stale) {
      // 上次刷新失败，重试窗口内继续用旧值，但保留 stale 标记。
      this.scheduleRefresh(key, def);
      return record.entry;
    }

    this.scheduleRefresh(key, def);
    if (record) return { ...record.entry, stale: true };

    // 首次读取且刷新尚未完成：先用 env/default，行为与改造前一致。
    return this.buildFallbackRecord(def).entry;
  }

  /** 管理端读取：等待一次刷新，返回尽量新鲜的结果。 */
  async get(key: string): Promise<AiConfigEntry | undefined> {
    const def = findAiConfigDefinition(key);
    if (!def) {
      this.logger.error(`[AiConfig] 未注册的配置项：${key}`);
      return undefined;
    }
    const record = this.records.get(key);
    if (!record || record.expiresAt <= Date.now() || record.entry.stale) {
      await this.scheduleRefresh(key, def);
    }
    return this.records.get(key)?.entry ?? this.buildFallbackRecord(def).entry;
  }

  async getAll(): Promise<AiConfigEntry[]> {
    const entries = await Promise.all(
      AI_CONFIG_DEFINITIONS.map((def) => this.get(def.key)),
    );
    return entries.filter((entry): entry is AiConfigEntry => Boolean(entry));
  }

  /**
   * 写事务提交后调用：本实例立即生效、写 Redis、广播其他实例。
   * Redis 故障只记日志；其他实例靠 TTL 收敛。
   */
  async applyAfterWrite(
    key: string,
    value: AiConfigValue,
    version: number,
  ): Promise<void> {
    const def = findAiConfigDefinition(key);
    if (!def) return;

    this.records.set(key, this.buildDbRecord(def, value, version));
    try {
      await this.withRedisTimeout('写配置缓存', () =>
        this.redis.set(
          `${AI_CONFIG_REDIS_PREFIX}${key}`,
          JSON.stringify({ value, version }),
          Math.ceil(this.ttlMs(def) / 1000),
        ),
      );
    } catch (error) {
      this.logger.warn(
        `[AiConfig] Redis 写入失败 key=${key}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    try {
      await this.withRedisTimeout('广播配置失效', () =>
        this.redis.publish(
          AI_CONFIG_INVALIDATE_CHANNEL,
          JSON.stringify({ key }),
        ),
      );
    } catch (error) {
      this.logger.warn(
        `[AiConfig] 失效广播失败 key=${key}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /** reset 后本实例立即回到 env/default 视图。 */
  async applyReset(key: string): Promise<void> {
    const def = findAiConfigDefinition(key);
    if (!def) return;
    this.records.delete(key);
    try {
      await this.withRedisTimeout('删除配置缓存', () =>
        this.redis.del(`${AI_CONFIG_REDIS_PREFIX}${key}`),
      );
    } catch (error) {
      this.logger.warn(
        `[AiConfig] Redis 删除失败 key=${key}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    try {
      await this.withRedisTimeout('广播配置失效', () =>
        this.redis.publish(
          AI_CONFIG_INVALIDATE_CHANNEL,
          JSON.stringify({ key }),
        ),
      );
    } catch (error) {
      this.logger.warn(
        `[AiConfig] 失效广播失败 key=${key}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private ttlMs(def: AiConfigDefinition): number {
    return def.highRisk ? HIGH_RISK_TTL_MS : NORMAL_TTL_MS;
  }

  /**
   * 给单次 Redis 调用加硬超时。
   *
   * 超时后命令仍留在离线队列，重连后照样执行（set/del/publish 幂等）；
   * 调用方按失败处理，走 DB/env 回落并标 stale。
   */
  private withRedisTimeout<T>(
    label: string,
    run: () => Promise<T>,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new Error(`Redis ${label} 超过 ${REDIS_OP_TIMEOUT_MS}ms 未响应`),
        );
      }, REDIS_OP_TIMEOUT_MS);
    });
    return Promise.race([run(), timeout]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  private scheduleRefresh(key: string, def: AiConfigDefinition): Promise<void> {
    const inFlight = this.refreshing.get(key);
    if (inFlight) return inFlight;

    const task = this.refresh(key, def).finally(() => {
      this.refreshing.delete(key);
    });
    this.refreshing.set(key, task);
    return task;
  }

  /** 刷新顺序：Redis → DB → env/default。任一成功即更新快照。 */
  private async refresh(key: string, def: AiConfigDefinition): Promise<void> {
    if (this.destroyed) return;

    let redisFailed = false;
    try {
      const raw = await this.withRedisTimeout('读配置缓存', () =>
        this.redis.get(`${AI_CONFIG_REDIS_PREFIX}${key}`),
      );
      if (raw) {
        const payload = JSON.parse(raw) as RedisPayload;
        const parsed = validateAiConfigValue(def, payload.value);
        if (parsed.ok) {
          this.records.set(
            key,
            this.buildDbRecord(
              def,
              parsed.value,
              Number.isInteger(payload.version) ? Number(payload.version) : 0,
            ),
          );
          return;
        }
        this.logger.warn(`[AiConfig] Redis 值不合法 key=${key}，回落到 DB`);
      }
    } catch (error) {
      redisFailed = true;
      this.logger.warn(
        `[AiConfig] Redis 读取失败 key=${key}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    let dbFailed = false;
    try {
      const row = await this.prisma.aiConfigItem.findUnique({
        where: { key },
        select: { value: true, version: true },
      });
      if (row) {
        const parsed = validateAiConfigValue(def, row.value);
        if (parsed.ok) {
          this.records.set(
            key,
            this.buildDbRecord(def, parsed.value, row.version),
          );
          return;
        }
        this.logger.error(
          `[AiConfig] DB 值不合法 key=${key}，回落 env/default`,
        );
      }
    } catch (error) {
      dbFailed = true;
      this.logger.warn(
        `[AiConfig] DB 读取失败 key=${key}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    // Redis 正常但 DB 失败：DB 可能仍有覆盖，旧值比默认值更接近真实。
    if ((redisFailed || dbFailed) && this.records.has(key)) {
      const record = this.records.get(key)!;
      record.entry = { ...record.entry, stale: true };
      record.expiresAt = Date.now() + RETRY_MS;
      return;
    }

    const fallback = this.buildFallbackRecord(def, redisFailed || dbFailed);
    this.records.set(key, fallback);
  }

  private buildDbRecord(
    def: AiConfigDefinition,
    value: AiConfigValue,
    version: number,
  ): CacheRecord {
    const entry: AiConfigEntry = {
      key: def.key,
      value,
      version,
      source: 'db',
      stale: false,
      highRisk: def.highRisk,
      appliesAt: def.appliesAt,
      fetchedAt: Date.now(),
    };
    return { entry, expiresAt: Date.now() + this.ttlMs(def) };
  }

  private buildFallbackRecord(
    def: AiConfigDefinition,
    stale = false,
  ): CacheRecord {
    const { value, source } = resolveFallbackValue(def);
    const entry: AiConfigEntry = {
      key: def.key,
      value,
      version: 0,
      source,
      stale,
      highRisk: def.highRisk,
      appliesAt: def.appliesAt,
      fetchedAt: 0,
    };
    return { entry, expiresAt: Date.now() + this.ttlMs(def) };
  }

  /** 启动预热：不阻塞启动，失败只记日志（首次读取会再走刷新）。 */
  private async warmup(): Promise<void> {
    try {
      const rows = await this.prisma.aiConfigItem.findMany({
        select: { key: true, value: true, version: true },
      });
      for (const row of rows) {
        const def = findAiConfigDefinition(row.key);
        if (!def) continue;
        const parsed = validateAiConfigValue(def, row.value);
        if (!parsed.ok) {
          this.logger.error(
            `[AiConfig] 预热跳过非法值 key=${row.key}: ${parsed.message}`,
          );
          continue;
        }
        this.records.set(
          row.key,
          this.buildDbRecord(def, parsed.value, row.version),
        );
      }
      this.logger.log(`[AiConfig] 预热完成，覆盖项 ${rows.length} 条`);
    } catch (error) {
      this.logger.warn(
        `[AiConfig] 预热失败，按需刷新: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async startSubscriber(): Promise<void> {
    let client: RedisClientType | undefined;
    try {
      client = this.redis.duplicateClient();
      client.on('error', (error) => {
        this.logger.warn(
          `[AiConfig] 订阅连接错误: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
      await client.connect();
      await client.subscribe(AI_CONFIG_INVALIDATE_CHANNEL, (message) => {
        this.handleInvalidate(message);
      });
      this.subscriber = client;
      this.logger.log('[AiConfig] 失效广播订阅已就绪');
    } catch (error) {
      this.logger.warn(
        `[AiConfig] 订阅失败，多实例仅靠 TTL 收敛: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      try {
        await client?.quit();
      } catch {
        // 连接未建立时 quit 也可能失败，忽略。
      }
    }
  }

  private handleInvalidate(raw: string): void {
    try {
      const payload = JSON.parse(raw) as { key?: unknown };
      const key = typeof payload?.key === 'string' ? payload.key : '';
      if (!key) return;

      const targets = key === '*' ? [...AI_CONFIG_DEFINITIONS] : [];
      if (key !== '*') {
        const def = findAiConfigDefinition(key);
        if (def) targets.push(def);
      }
      for (const def of targets) {
        const record = this.records.get(def.key);
        if (record) record.expiresAt = 0;
        this.scheduleRefresh(def.key, def).catch(() => undefined);
      }
    } catch (error) {
      this.logger.warn(
        `[AiConfig] 失效消息解析失败: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
