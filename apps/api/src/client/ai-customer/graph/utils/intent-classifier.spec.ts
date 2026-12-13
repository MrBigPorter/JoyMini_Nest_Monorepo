/**
 * IntentClassifier -- 单元测试
 *
 * 测试范围:
 * 1. classify() -- 嵌入成功 -> pgvector 查询 -> 返回结果
 * 2. classify() -- 嵌入失败 -> llm_fallback
 * 3. classify() -- 低置信度 -> llm_fallback
 * 4. classify() -- DB 为空 -> llm_fallback
 * 5. classify() -- 相似度四舍五入
 */

import { Logger } from '@nestjs/common';
import { AiService } from '@api/common/ai/ai.service';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { MeilisearchService } from '@api/common/meilisearch/meilisearch.service';
import {
  INTENT_EXECUTION_MIN_SCORE,
  INTENT_LLM_FALLBACK_SCORE,
} from '@api/client/ai-customer/graph/config/intent-thresholds';
import { IntentClassifier } from './intent-classifier';

// ============================================================
// Mock 工具函数
// ============================================================

/**
 * 创建 mock AiService
 * - embeddingMap: 文字 -> 向量的映射
 * - 如果 text 不在 map 中，返回 null
 */
function createMockAiService(
  embeddingMap: Map<string, number[]>,
): Partial<AiService> {
  return {
    generateEmbedding: jest.fn(async (text: string) => {
      return embeddingMap.get(text) ?? null;
    }),
  };
}

/**
 * 创建 mock PrismaService
 * - queryRawResults: SQL 查询返回的模拟数据
 *   key = SQL 前缀（如 'SELECT COUNT'），value = 返回的行
 * - executeRawUnsafe 默认返回 undefined（INSERT 无返回值）
 */
function createMockPrismaService(options: {
  /** mock $queryRaw 的返回值，key 为 SQL 前缀匹配 */
  queryRawResults?: Record<string, any[]>;
  /** mock $queryRawUnsafe 的返回值，key 为 SQL 前缀匹配 */
  queryRawUnsafeResults?: Record<string, any[]>;
}): Partial<PrismaService> {
  const { queryRawResults = {}, queryRawUnsafeResults = {} } = options;

  return {
    // $queryRaw: 模板字符串形式，匹配 SQL 前缀
    $queryRaw: jest.fn(async (sql: TemplateStringsArray) => {
      const sqlStr = sql.join('');
      for (const [prefix, result] of Object.entries(queryRawResults)) {
        if (sqlStr.includes(prefix)) return result;
      }
      return [];
    }) as any,

    // $queryRawUnsafe: 字符串参数形式
    $queryRawUnsafe: jest.fn(async (sql: string, ..._args: any[]) => {
      for (const [prefix, result] of Object.entries(queryRawUnsafeResults)) {
        if (sql.includes(prefix)) return result;
      }
      return [];
    }) as any,

    // $executeRawUnsafe: INSERT/DELETE，无返回值
    $executeRawUnsafe: jest.fn(async () => undefined) as any,
  };
}

/**
 * 创建 mock MeilisearchService
 * - 默认返回空数组（BM25 不可用/无结果）
 */
function createMockMeilisearchService(): Partial<MeilisearchService> {
  return {
    searchIntentExamples: jest.fn(async () => []),
  };
}

// ============================================================
// IntentClassifier
// ============================================================

const mockLlmConfig = { type: 'online' as const, model: 'test' };

describe('IntentClassifier', () => {
  // -- classify --

  describe('classify', () => {
    it('should return correct intent based on pgvector query', async () => {
      const prismaService = createMockPrismaService({
        // pgvector 返回 order 域，相似度 0.94
        queryRawUnsafeResults: {
          'SELECT domain': [{ domain: 'order', similarity: 0.94 }],
        },
      }) as PrismaService;

      // Mock embedding: "我要查订单" -> [0.1, 0.2, ...]
      const embeddingMap = new Map<string, number[]>();
      embeddingMap.set('我要查订单', [0.1, 0.2, 0.3]);
      const aiService = createMockAiService(embeddingMap) as AiService;

      const meilisearchService =
        createMockMeilisearchService() as MeilisearchService;
      const classifier = new IntentClassifier(
        aiService,
        prismaService,
        meilisearchService,
        mockLlmConfig,
      );
      const result = await classifier.classify('我要查订单');

      expect(result.intent).toBe('order');
      expect(result.labels[0].label).toBe('order');
      expect(result.labels[0].score).toBe(0.94);
      expect(result.method).toBe('embedding');
    });

    it('should return llm_fallback when generateEmbedding returns null', async () => {
      const prismaService = createMockPrismaService({}) as PrismaService;

      // Mock: 文字不在 map 中 -> 返回 null
      const aiService = createMockAiService(new Map()) as AiService;
      const meilisearchService =
        createMockMeilisearchService() as MeilisearchService;
      const classifier = new IntentClassifier(
        aiService,
        prismaService,
        meilisearchService,
        mockLlmConfig,
      );

      const result = await classifier.classify('hello');

      expect(result.method).toBe('llm_fallback');
      expect(result.intent).toBe('general');
    });

    it('should return llm_fallback when generateEmbedding returns empty array', async () => {
      const prismaService = createMockPrismaService({}) as PrismaService;

      const embeddingMap = new Map<string, number[]>();
      embeddingMap.set('hello', []); // 空向量
      const aiService = createMockAiService(embeddingMap) as AiService;
      const meilisearchService =
        createMockMeilisearchService() as MeilisearchService;
      const classifier = new IntentClassifier(
        aiService,
        prismaService,
        meilisearchService,
        mockLlmConfig,
      );

      const result = await classifier.classify('hello');

      expect(result.method).toBe('llm_fallback');
      expect(result.intent).toBe('general');
    });

    it('should return llm_fallback when pgvector query returns empty', async () => {
      const prismaService = createMockPrismaService({
        // pgvector 返回空（表被人清空了）
        queryRawUnsafeResults: {
          'SELECT domain': [],
        },
      }) as PrismaService;

      const embeddingMap = new Map<string, number[]>();
      embeddingMap.set('test', [0.5, 0.5, 0.5]);
      const aiService = createMockAiService(embeddingMap) as AiService;
      const meilisearchService =
        createMockMeilisearchService() as MeilisearchService;

      const classifier = new IntentClassifier(
        aiService,
        prismaService,
        meilisearchService,
        mockLlmConfig,
      );
      const result = await classifier.classify('test');

      expect(result.method).toBe('llm_fallback');
      expect(result.intent).toBe('general');
    });

    it('should return llm_fallback when confidence is below threshold', async () => {
      const prismaService = createMockPrismaService({
        // pgvector 返回低置信度 0.32（< INTENT_EXECUTION_MIN_SCORE）
        queryRawUnsafeResults: {
          'SELECT domain': [{ domain: 'general', similarity: 0.32 }],
        },
      }) as PrismaService;

      const embeddingMap = new Map<string, number[]>();
      embeddingMap.set('嗯', [0.1, 0.1, 0.1]);
      const aiService = createMockAiService(embeddingMap) as AiService;
      const meilisearchService =
        createMockMeilisearchService() as MeilisearchService;

      const classifier = new IntentClassifier(
        aiService,
        prismaService,
        meilisearchService,
        mockLlmConfig,
      );
      const result = await classifier.classify('嗯');

      // 低置信度 -> method 应该为 llm_fallback
      expect(result.method).toBe('llm_fallback');
      expect(result.intent).toBe('general');
    });

    it('should fall back (with a warn log) when best score is in the 0.5-0.7 gap', async () => {
      // 0.5 ~ 0.7 之间：有分数，但没达到执行门槛。
      // 过去这种结果会被上游悄悄丢掉，现在必须明确走 llm_fallback 并记录原因。
      const inGap = (INTENT_LLM_FALLBACK_SCORE + INTENT_EXECUTION_MIN_SCORE) / 2;
      const prismaService = createMockPrismaService({
        queryRawUnsafeResults: {
          'SELECT domain': [{ domain: 'order', similarity: inGap }],
        },
      }) as PrismaService;

      const embeddingMap = new Map<string, number[]>();
      embeddingMap.set('maybe later', [0.2, 0.3, 0.4]);
      const aiService = createMockAiService(embeddingMap) as AiService;
      const meilisearchService =
        createMockMeilisearchService() as MeilisearchService;

      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const classifier = new IntentClassifier(
          aiService,
          prismaService,
          meilisearchService,
          mockLlmConfig,
        );
        const result = await classifier.classify('maybe later');

        expect(result.method).toBe('llm_fallback');
        expect(result.intent).toBe('general');
        // rawTop5 保留原始分数，便于解释"为什么降级"
        expect(result.rawTop5).toEqual([
          { domain: 'order', similarity: Number(inGap.toFixed(2)) },
        ]);

        // 告警必须带分数、阈值、去向，且不打用户原文
        expect(warnSpy).toHaveBeenCalledTimes(1);
        const warnMessage = String(warnSpy.mock.calls[0][0]);
        expect(warnMessage).toContain('below_accept_threshold');
        expect(warnMessage).toContain(`"threshold":${INTENT_EXECUTION_MIN_SCORE}`);
        expect(warnMessage).toContain('"destination":"llm_fallback"');
        expect(warnMessage).not.toContain('maybe later');
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('should accept best score at or above execution threshold', async () => {
      // 门槛以上（0.75）应正常返回 embedding 结果
      const score = INTENT_EXECUTION_MIN_SCORE + 0.05;
      const prismaService = createMockPrismaService({
        queryRawUnsafeResults: {
          'SELECT domain': [{ domain: 'order', similarity: score }],
        },
      }) as PrismaService;

      const embeddingMap = new Map<string, number[]>();
      embeddingMap.set('where is my order', [0.5, 0.4, 0.3]);
      const aiService = createMockAiService(embeddingMap) as AiService;
      const meilisearchService =
        createMockMeilisearchService() as MeilisearchService;

      const classifier = new IntentClassifier(
        aiService,
        prismaService,
        meilisearchService,
        mockLlmConfig,
      );
      const result = await classifier.classify('where is my order');

      expect(result.method).toBe('embedding');
      expect(result.intent).toBe('order');
      expect(result.labels[0].score).toBe(Number(score.toFixed(2)));
    });

    it('should round similarity to 2 decimal places', async () => {
      const prismaService = createMockPrismaService({
        queryRawUnsafeResults: {
          'SELECT domain': [{ domain: 'wallet', similarity: 0.923456 }],
        },
      }) as PrismaService;

      const embeddingMap = new Map<string, number[]>();
      embeddingMap.set('提现', [0.9, 0.1, 0.0]);
      const aiService = createMockAiService(embeddingMap) as AiService;
      const meilisearchService =
        createMockMeilisearchService() as MeilisearchService;

      const classifier = new IntentClassifier(
        aiService,
        prismaService,
        meilisearchService,
        mockLlmConfig,
      );
      const result = await classifier.classify('提现');

      // 0.923456 -> 四舍五入到 0.92
      expect(result.labels[0].score).toBe(0.92);
    });
  });

  describe('促销 / 抽奖消歧', () => {
    function createClassifier(
      queryRawUnsafeResults: Record<string, any[]>,
      text: string,
    ) {
      const prismaService = createMockPrismaService({
        queryRawUnsafeResults,
      }) as PrismaService;
      const embeddingMap = new Map<string, number[]>();
      embeddingMap.set(text, [0.1, 0.2, 0.3]);
      const aiService = createMockAiService(embeddingMap) as AiService;
      const meilisearchService =
        createMockMeilisearchService() as MeilisearchService;
      return new IntentClassifier(
        aiService,
        prismaService,
        meilisearchService,
        mockLlmConfig,
      );
    }

    it('仅促销信号：把 lucky-draw 裁掉，保留 coupon', async () => {
      const classifier = createClassifier(
        {
          'SELECT domain': [
            { domain: 'lucky-draw', similarity: 0.9 },
            { domain: 'coupon', similarity: 0.75 },
          ],
        },
        '大促活动怎么参加',
      );

      const result = await classifier.classify('大促活动怎么参加');

      expect(result.method).toBe('embedding');
      expect(result.intent).toBe('coupon');
      expect(result.labels.map((l) => l.label)).not.toContain('lucky-draw');
    });

    it('仅促销信号且裁空标签集：回落 llm_fallback，原因记为 promo_draw_conflict', async () => {
      const classifier = createClassifier(
        {
          'SELECT domain': [{ domain: 'lucky-draw', similarity: 0.9 }],
        },
        '大促活动怎么参加',
      );

      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const result = await classifier.classify('大促活动怎么参加');

        expect(result.method).toBe('llm_fallback');
        expect(result.intent).toBe('general');
        const warned = warnSpy.mock.calls.map((call) => String(call[0]));
        expect(warned.some((msg) => msg.includes('promo_draw_conflict'))).toBe(
          true,
        );
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('仅抽奖信号：把 coupon 裁掉，保留 lucky-draw', async () => {
      const classifier = createClassifier(
        {
          'SELECT domain': [
            { domain: 'coupon', similarity: 0.9 },
            { domain: 'lucky-draw', similarity: 0.75 },
          ],
        },
        '抽奖活动怎么参加',
      );

      const result = await classifier.classify('抽奖活动怎么参加');

      expect(result.method).toBe('embedding');
      expect(result.intent).toBe('lucky-draw');
      expect(result.labels.map((l) => l.label)).not.toContain('coupon');
    });

    it('两类信号都有：不干预，保留既有分数排序', async () => {
      const classifier = createClassifier(
        {
          'SELECT domain': [
            { domain: 'lucky-draw', similarity: 0.9 },
            { domain: 'coupon', similarity: 0.75 },
          ],
        },
        '大促抽奖怎么参加',
      );

      const result = await classifier.classify('大促抽奖怎么参加');

      expect(result.method).toBe('embedding');
      expect(result.intent).toBe('lucky-draw');
      expect(result.labels.map((l) => l.label)).toEqual(
        expect.arrayContaining(['lucky-draw', 'coupon']),
      );
    });
  });

  describe('threshold config contract', () => {
    it('keeps every threshold inside (0, 1]', () => {
      for (const value of [
        INTENT_LLM_FALLBACK_SCORE,
        INTENT_EXECUTION_MIN_SCORE,
      ]) {
        expect(value).toBeGreaterThan(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    });

    it('LLM fallback gate is more permissive than the execution threshold', () => {
      // 否则 classifier 接纳不了任何东西，router 的 fallback 也永远不会触发
      expect(INTENT_LLM_FALLBACK_SCORE).toBeLessThan(INTENT_EXECUTION_MIN_SCORE);
      expect(INTENT_LLM_FALLBACK_SCORE).toBeLessThan(
        INTENT_EXECUTION_MIN_SCORE,
      );
    });
  });

  describe('融合顺序（2.3 / 2.4）', () => {
    it('向量 0.69 + 关键词 0.90 → 融合 0.753，进入候选集', async () => {
      const prismaService = createMockPrismaService({
        queryRawUnsafeResults: {
          'SELECT domain': [{ domain: 'wallet', similarity: 0.69 }],
        },
      }) as PrismaService;
      const embeddingMap = new Map<string, number[]>();
      embeddingMap.set('余额', [0.1, 0.2]);
      const aiService = createMockAiService(embeddingMap) as AiService;
      const meilisearchService = {
        searchIntentExamples: jest
          .fn()
          .mockResolvedValue([{ domain: 'wallet', score: 0.9 }]),
      } as unknown as MeilisearchService;

      const classifier = new IntentClassifier(
        aiService,
        prismaService,
        meilisearchService,
        mockLlmConfig,
      );
      const result = await classifier.classify('余额');

      expect(result.intent).toBe('wallet');
      expect(result.labels[0].score).toBeCloseTo(0.75, 2);
    });

    it('两路融合后仍低于 INTENT_EXECUTION_MIN_SCORE → 淘汰并降级', async () => {
      const prismaService = createMockPrismaService({
        queryRawUnsafeResults: {
          'SELECT domain': [{ domain: 'wallet', similarity: 0.2 }],
        },
      }) as PrismaService;
      const embeddingMap = new Map<string, number[]>();
      embeddingMap.set('余额', [0.1, 0.2]);
      const aiService = createMockAiService(embeddingMap) as AiService;
      const meilisearchService = {
        searchIntentExamples: jest
          .fn()
          .mockResolvedValue([{ domain: 'wallet', score: 0.9 }]),
      } as unknown as MeilisearchService;

      const classifier = new IntentClassifier(
        aiService,
        prismaService,
        meilisearchService,
        mockLlmConfig,
      );
      const result = await classifier.classify('余额');

      expect(result.method).toBe('llm_fallback');
      expect(result.labels).toEqual([{ label: 'general', score: 0.5 }]);
    });
  });
});
