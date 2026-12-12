import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { AiGenerationOptions } from '../ai.service';
import {
  AiProviderInstance,
  AiKeyInstance,
  AiProviderUsageStats,
} from '../interfaces/ai-provider.interface';

/**
 * JinaProvider — 线上 Embedding + Reranker 服务
 *
 * 替代本地 Infinity（bge-m3），用 Jina AI 的免费 API：
 *   - generateEmbedding() → POST /v1/embeddings（jina-embeddings-v3, 1024维）
 *   - rerank()            → POST /v1/rerank（jina-reranker-v2-base-multilingual）
 *
 * 多账户支持：
 *   JINA_API_KEY 支持逗号分隔多个 Key，自动轮询。
 *   每个 Key 独立计费，一个被限流自动切下一个。
 *
 * 免费额度（每个账户）：
 *   Embedding: 100 RPM, 100K TPM
 *   Reranker:  100 RPM, 100K TPM
 *   4 个账户 ≈ 400 RPM, 400K TPM，开发测试完全够用
 *
 * 如需切回本地 Infinity：
 *   1. 取消 compose.yml 中 infinity 服务的注释
 *   2. 取消 .env 中 INFINITY_EMBEDDING_BASE_URL / RERANK_BASE_URL 的注释
 *   3. 把 ai.module.ts 和 ai.service.ts 中的 JinaProvider 换回 InfinityProvider
 *   4. 重新 make up-ai
 */
@Injectable()
export class JinaProvider implements AiProviderInstance {
  private readonly logger = new Logger(JinaProvider.name);
  readonly name = 'jina';
  readonly displayName = 'Jina AI';
  readonly models = [
    'jina-embeddings-v5-text-small',
    'jina-embeddings-v3',
    'jina-reranker-v3',
    'jina-reranker-v2-base-multilingual',
  ];
  activeModel = 'jina-embeddings-v5-text-small';
  keys: AiKeyInstance[] = [];
  activeKeyIndex = 0;
  available = false;

  /** Jina API base URL */
  private readonly apiBase = 'https://api.jina.ai/v1';

  /** 每个 Key 的独立追踪（apiKey → 用量） */
  private keyInstances: {
    keySuffix: string;
    apiKey: string;
    dailyTokens: number;
    dailyRequests: number;
    blocked: boolean;
    blockedReason: string | null;
    blockedUntil: number;
  }[] = [];

  /**
   * 每个账户每日额度。Jina 控制台的实际承载量会高于 1M，
   * 因此改成可配置，默认 3M；达到 80% 先告警，到顶才停用。
   */
  private readonly dailyLimit: number;
  private readonly dailyLimitWarnAt: number;
  private warned80 = false;

  /** 429 后冷却时间 */
  private readonly KEY_429_COOLDOWN = 60000;

  constructor(private configService: ConfigService) {
    const configured = Number(
      this.configService.get<string>('JINA_DAILY_TOKEN_LIMIT', '3000000'),
    );
    this.dailyLimit =
      Number.isFinite(configured) && configured > 0
        ? configured
        : 3_000_000;
    this.dailyLimitWarnAt = Math.floor(this.dailyLimit * 0.8);
    this.initialize();
  }

  private initialize() {
    const raw = this.configService.get<string>('JINA_API_KEY', '');
    if (!raw) {
      this.logger.warn('⚠️ JINA_API_KEY not configured — Jina provider disabled');
      return;
    }

    const keys = raw
      .split(',')
      .map((k) => k.trim())
      .filter((k) => k.length > 0);

    if (keys.length === 0) {
      this.logger.warn('⚠️ No valid Jina API keys found');
      return;
    }

    for (let i = 0; i < keys.length; i++) {
      this.keyInstances.push({
        keySuffix: keys[i].slice(-4),
        apiKey: keys[i],
        dailyTokens: 0,
        dailyRequests: 0,
        blocked: false,
        blockedReason: null,
        blockedUntil: 0,
      });

      this.keys.push({
        keySuffix: keys[i].slice(-4),
        dailyTokens: 0,
        dailyRequests: 0,
        blocked: false,
        blockedReason: null,
        blockedUntil: 0,
      });
    }

    this.activeKeyIndex = 0;
    this.available = true;
    this.logger.log(
      `🤖 Jina AI provider initialized with ${keys.length} key(s), ` +
        `dailyLimit=${this.dailyLimit}`,
    );
  }

  /** 获取当前活跃 Key */
  private getCurrentKey(): (typeof this.keyInstances)[0] | null {
    if (this.keyInstances.length === 0) return null;
    return this.keyInstances[this.activeKeyIndex];
  }

  // ===========================================================================
  // Text Generation（不支持）
  // ===========================================================================

  async generateText(
    _prompt: string,
    _options?: AiGenerationOptions,
  ): Promise<string | null> {
    return null; // Jina 只做 embedding + reranker，不做文本生成
  }

  // ===========================================================================
  // Embedding — 文本向量化
  // ===========================================================================

  /**
   * 把文本转为 1024 维向量
   *
   * 调用 Jina Embeddings v3 API:
   *   POST https://api.jina.ai/v1/embeddings
   *   { model: "jina-embeddings-v3", input: text, dimensions: 1024 }
   *
   * 多 Key 自动轮询：当前 Key 被限流或超配额 → 切下一个 Key 重试
   *
   * @param text 要向量化的文本
   * @returns 1024 维向量数组，失败返回 null
   */
  async generateEmbedding(
    text: string,
    options?: { task?: string },
  ): Promise<number[] | null> {
    if (!this.available) return null;

    const totalKeys = this.keyInstances.length;
    for (let attempt = 0; attempt < totalKeys; attempt++) {
      const currentKey = this.getCurrentKey();

      if (!currentKey) return null;

      if (currentKey.blocked || currentKey.dailyTokens >= this.dailyLimit) {
        this.rotateToNextKey();
        continue;
      }

      try {
        const body: Record<string, any> = {
          model: 'jina-embeddings-v5-text-small',
          input: text,
          dimensions: 1024,
          normalized: true,
        };
        if (options?.task) body.task = options.task;

        // 网络层抖动（fetch failed / socket hang up）比 5xx 更常见：
        // 15 分钟真实评测里出现过 6 次，直接放弃会让向量层整题缺失。
        const response = await this.withTransientRetry(() =>
          axios.post(`${this.apiBase}/embeddings`, body, {
            headers: {
              Authorization: `Bearer ${currentKey.apiKey}`,
              'Content-Type': 'application/json',
            },
            timeout: 30000,
          }),
        );

        const embedding = response.data?.data?.[0]?.embedding;
        const tokensUsed = response.data?.usage?.total_tokens ?? 0;

        if (Array.isArray(embedding) && embedding.length > 0) {
          this.trackTokens(currentKey, tokensUsed);
          currentKey.dailyRequests++;
          return embedding as number[];
        }

        this.logger.warn(
          `Jina embedding returned empty result (key ...${currentKey.keySuffix})`,
        );
        return null;
      } catch (e: any) {
        if (e.response?.status === 429) {
          currentKey.blocked = true;
          currentKey.blockedReason = 'rate_limited';
          currentKey.blockedUntil = Date.now() + this.KEY_429_COOLDOWN;
          this.logger.warn(
            `⚠️ Jina key ...${currentKey.keySuffix} hit 429, cooling ${this.KEY_429_COOLDOWN / 1000}s`,
          );
          // 切到下一个 Key 重试
          this.rotateToNextKey();
          continue;
        }

        // 非 429 错误（网络错误、超时、4xx），记录但不切换 Key。
        // 必须带上 status/code：之前只打 e.message，网络错误时是空串，无法归因。
        this.logger.error(
          `Jina embedding error (key ...${currentKey.keySuffix}): ${this.describeError(e)}`,
        );
        return null;
      }
    }

    // 所有 Key 都试完了
    this.logger.warn('⚠️ All Jina keys exhausted for embedding');
    return null;
  }

  // ===========================================================================
  // Reranker — 重排序
  // ===========================================================================

  /**
   * 对候选文档按 query 相关性重排序
   *
   * 调用 Jina Reranker API:
   *   POST https://api.jina.ai/v1/rerank
   *   { model: "jina-reranker-v2-base-multilingual", query, documents }
   *
   * 多 Key 自动轮询：当前 Key 被限流或超配额 → 切下一个 Key 重试
   *
   * @param query 用户问题
   * @param documents 候选文档数组
   * @returns 按相关性降序的 index 数组，失败返回 null
   */
  async rerank(
    query: string,
    documents: string[],
  ): Promise<Array<{ index: number; relevance_score: number }> | null> {
    if (!this.available || documents.length === 0) return null;

    const totalKeys = this.keyInstances.length;
    for (let attempt = 0; attempt < totalKeys; attempt++) {
      const currentKey = this.getCurrentKey();

      if (!currentKey) return null;

      if (currentKey.blocked || currentKey.dailyTokens >= this.dailyLimit) {
        this.rotateToNextKey();
        continue;
      }

      try {
        // 与 embedding 同理：重排失败会直接跳过相关性门卫，
        // 一次网络抖动就足以让整题退化成 RRF 顺序。
        const response = await this.withTransientRetry(() =>
          axios.post(
            `${this.apiBase}/rerank`,
            {
              model: 'jina-reranker-v3',
              query,
              documents,
            },
            {
              headers: {
                Authorization: `Bearer ${currentKey.apiKey}`,
                'Content-Type': 'application/json',
              },
              timeout: 30000,
            },
          ),
        );

        const results = response.data?.results;
        const tokensUsed = response.data?.usage?.total_tokens ?? 0;

        if (Array.isArray(results)) {
          this.trackTokens(currentKey, tokensUsed);
          currentKey.dailyRequests++;

          return results
            .sort(
              (a: any, b: any) =>
                (b.relevance_score ?? 0) - (a.relevance_score ?? 0),
            )
            .map((r: any) => ({ index: r.index, relevance_score: r.relevance_score }));
        }

        return null;
      } catch (e: any) {
        if (e.response?.status === 429) {
          currentKey.blocked = true;
          currentKey.blockedReason = 'rate_limited';
          currentKey.blockedUntil = Date.now() + this.KEY_429_COOLDOWN;
          this.logger.warn(
            `⚠️ Jina key ...${currentKey.keySuffix} hit 429 (rerank), cooling ${this.KEY_429_COOLDOWN / 1000}s`,
          );
          this.rotateToNextKey();
          continue;
        }

        this.logger.error(
          `Jina rerank error (key ...${currentKey.keySuffix}): ${this.describeError(e)}`,
        );
        return null;
      }
    }

    this.logger.warn('⚠️ All Jina keys exhausted for rerank');
    return null;
  }

  // ===========================================================================
  // AiProviderInstance 接口实现
  // ===========================================================================

  /**
   * 网络抖动重试一次。
   *
   * 为什么只重试「瞬时错误」：
   *   - 429 有响应状态，交给外层切 Key 处理，这里不碰；
   *   - 4xx 是请求本身的问题，重试也不会成功；
   *   - 无 response（fetch failed / socket hang up / 超时）或 5xx 属于上游抖动，
   *     间隔 300ms 再试一次即可覆盖绝大多数失败。
   */
  private async withTransientRetry<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e: any) {
      if (!this.isTransientError(e)) throw e;
      this.logger.warn(
        `Jina transient error, retrying once: ${this.describeError(e)}`,
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      return call();
    }
  }

  private isTransientError(e: any): boolean {
    const status = e?.response?.status;
    if (typeof status === 'number') return status >= 500;
    return true;
  }

  /** 错误摘要：e.message 在网络错误时可能是空串，必须带上 status/code。 */
  private describeError(e: any): string {
    const status = e?.response?.status;
    const code = e?.code;
    const message = e?.message || 'empty message';
    const parts = [
      typeof status === 'number' ? `status=${status}` : null,
      code ? `code=${code}` : null,
      `message=${message}`,
    ].filter(Boolean);
    return parts.join(' ');
  }

  /** 记账 + 80% 预警；到顶由 isAvailable() 统一停用。 */
  private trackTokens(
    key: { dailyTokens: number; keySuffix: string },
    tokensUsed: number,
  ): void {
    key.dailyTokens += tokensUsed;
    if (!this.warned80 && key.dailyTokens >= this.dailyLimitWarnAt) {
      this.warned80 = true;
      this.logger.warn(
        `⚠️ Jina 日额度已用 ${key.dailyTokens}/${this.dailyLimit} tokens ` +
          `（key ...${key.keySuffix}），到顶后将降级到 RRF`,
      );
    }
  }

  isAvailable(): boolean {
    return (
      this.keyInstances.length > 0 &&
      this.keyInstances.some(
        (k) => !k.blocked && k.dailyTokens < this.dailyLimit,
      )
    );
  }

  getUsageStats(): AiProviderUsageStats {
    return {
      name: this.name,
      displayName: this.displayName,
      activeModel: this.activeModel,
      activeKeyIndex: this.activeKeyIndex,
      keys: this.keyInstances.map((k, i) => ({
        index: i,
        keySuffix: k.keySuffix,
        dailyTokens: k.dailyTokens,
        dailyRequests: k.dailyRequests,
        dailyLimit: this.dailyLimit,
        blocked: k.blocked,
        blockedReason: k.blockedReason,
        isActive: i === this.activeKeyIndex,
      })),
    };
  }

  /**
   * 切换到下一个可用 Key
   *
   * 策略：轮询，跳过被限流或超配额的 Key。
   * 如果所有 Key 都不可用，返回 false。
   */
  rotateToNextKey(): boolean {
    const totalKeys = this.keyInstances.length;
    if (totalKeys === 0) return false;

    if (totalKeys === 1) {
      return !this.keyInstances[0].blocked;
    }

    const startIndex = this.activeKeyIndex;

    for (let attempt = 0; attempt < totalKeys; attempt++) {
      const candidateIndex = (startIndex + 1 + attempt) % totalKeys;
      const candidate = this.keyInstances[candidateIndex];

      const isBlocked = candidate.blocked;
      const isExhausted = candidate.dailyTokens >= this.dailyLimit;

      if (!isBlocked && !isExhausted) {
        this.activeKeyIndex = candidateIndex;
        this.logger.debug(
          `🔑 Jina switched to key ...${candidate.keySuffix} (index ${candidateIndex})`,
        );
        return true;
      }
    }

    this.logger.warn(`🛑 All ${totalKeys} Jina keys exhausted`);
    return false;
  }

  resetDailyCounters(): void {
    for (const key of this.keyInstances) {
      key.dailyTokens = 0;
      key.dailyRequests = 0;
      key.blocked = false;
      key.blockedReason = null;
      key.blockedUntil = 0;
    }
    this.activeKeyIndex = 0;
    this.warned80 = false;
    this.logger.log(
      `📅 Jina daily counters reset for ${this.keyInstances.length} keys`,
    );
  }

  unblockExpiredKeys(now: number): void {
    for (const key of this.keyInstances) {
      if (key.blocked && key.blockedUntil > 0 && now >= key.blockedUntil) {
        key.blocked = false;
        key.blockedReason = null;
        key.blockedUntil = 0;
      }
    }
  }
}
