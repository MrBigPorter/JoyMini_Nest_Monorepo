import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, RedisClientType } from 'redis';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);

  private client!: RedisClientType;

  constructor(private readonly configService: ConfigService) {}

  async onModuleInit() {
    const redisUrl = this.configService.get<string>('REDIS_URL');
    if (!redisUrl) {
      throw new Error('REDIS_URL is not defined');
    }

    // 建立连接
    this.client = createClient({
      url: redisUrl,
      socket: {
        connectTimeout: 10000,
        reconnectStrategy: (retries) => {
          // 不设“重试 N 次就放弃”：一旦放弃，client 会永久 closed，
          // Redis 恢复后也不会自愈。这里继续重连，只把间隔封顶 3 秒。
          this.logger.warn(`Redis reconnecting, attempt ${retries}`);
          return Math.min(retries * 100, 3000);
        },
      },
    });

    this.client.on('error', (err) => {
      this.logger.error('Redis Client Error', err);
    });

    this.client.on('ready', () => {
      this.logger.log('✅ Redis General Client connected successfully');
    });

    await this.client.connect();
  }

  async onModuleDestroy() {
    if (this.client) {
      await this.client.quit();
      this.logger.log('Redis General Client disconnected');
    }
  }

  // ==========================================
  //  基础 Key-Value 操作
  // ==========================================

  async get(key: string): Promise<string | null> {
    return await this.client.get(key);
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (ttlSeconds) {
      await this.client.set(key, value, { EX: ttlSeconds });
    } else {
      await this.client.set(key, value);
    }
  }

  /**
   * 获取匹配模式的所有 Key
   * 注意：在生产环境 Key 数量极多时建议改用 scanIterator，
   * 但对于首页楼层这种 Key 数量有限的场景，KEYS 是最直接的。
   */
  async keys(pattern: string): Promise<string[]> {
    return await this.client.keys(pattern);
  }

  /**
   * 增强的删除方法：支持删除单个 Key 或 多个 Key
   */
  async del(...keys: string[]): Promise<number> {
    if (!keys || keys.length === 0) return 0;
    return await this.client.del(keys);
  }

  // ==========================================
  //  原子操作 (限流用)
  // ==========================================

  async incr(key: string): Promise<number> {
    return await this.client.incr(key);
  }

  /** 原子自增指定步长（token 会话计数等）；返回自增后的值 */
  async incrBy(key: string, increment: number): Promise<number> {
    return await this.client.incrBy(key, increment);
  }

  async decr(key: string): Promise<number> {
    return await this.client.decr(key);
  }

  async expire(key: string, seconds: number): Promise<boolean> {
    return await this.client.expire(key, seconds);
  }

  /**
   * setNx — 原子写入，不存在时才写入（用于锁、限流）
   * @returns true 表示写入成功（之前不存在），false 表示 key 已存在
   */
  async setNx(
    key: string,
    value: string,
    ttlSeconds?: number,
  ): Promise<boolean> {
    if (ttlSeconds) {
      const result = await this.client.set(key, value, {
        NX: true,
        EX: ttlSeconds,
      });
      return result !== null;
    }
    const result = await this.client.set(key, value, { NX: true });
    return result !== null;
  }

  /**
   * eval — 执行 Lua 脚本
   * Lua 脚本在 Redis 中是原子执行的，适合令牌桶、分布式锁等场景
   */
  async eval(script: string, keys: string[], args: string[]): Promise<any> {
    return await this.client.eval(script, { keys, arguments: args });
  }

  // ==========================================
  //  Set 集合操作 (黑名单用)
  // ==========================================

  async sismember(key: string, member: string): Promise<boolean> {
    return await this.client.sIsMember(key, member);
  }

  // ==========================================
  //  Set 集合操作 (黑名单用)
  // ==========================================
  async sadd(key: string, member: string): Promise<number> {
    return await this.client.sAdd(key, member);
  }

  // ==========================================
  //  Set 集合操作 (黑名单用)
  // ==========================================
  async srem(key: string, member: string): Promise<number> {
    return await this.client.sRem(key, member);
  }

  /**
   * 原子读+删（Redis 6.2+ GETDEL）
   * 防重放场景：读到值的同时删除——并发下只有第一个请求能读到，其余返回 null
   */
  async getDel(key: string): Promise<string | null> {
    return await this.client.getDel(key);
  }

  /** 发布一条消息（配置中心失效广播用）。 */
  async publish(channel: string, message: string): Promise<number> {
    return await this.client.publish(channel, message);
  }

  /**
   * 复制一个独立连接（订阅需要专用连接，不能复用主连接）。
   * 返回的客户端仍处于未连接状态，由调用方负责 connect/quit。
   */
  duplicateClient(): RedisClientType {
    return this.client.duplicate();
  }

  /**
   * withTimeout — 给任何 Redis 操作加超时
   * Redis 变慢时不至于让请求卡死
   */
  async withTimeout<T>(promise: Promise<T>, timeoutMs = 2000): Promise<T> {
    return Promise.race([
      promise,
      new Promise<T>((_, reject) =>
        setTimeout(
          () => reject(new Error(`Redis timeout after ${timeoutMs}ms`)),
          timeoutMs,
        ),
      ),
    ]);
  }
}
