// meilisearch 是 ESM-only 包，单测统一用空类替身，避免 import 期解析失败。
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));

import type { AiConfigEntry } from './ai-config.runtime';
import { setAiConfigRuntime } from './ai-config.runtime';
import {
  BM25_FUSION_WEIGHT,
  INTENT_EXECUTION_MIN_SCORE,
  INTENT_LLM_FALLBACK_SCORE,
  INTENT_SCORE_MARGIN,
  INTENT_TIE_EPSILON,
  VECTOR_FUSION_WEIGHT,
  bm25FusionWeight,
  intentExecutionMinScore,
  intentLlmFallbackScore,
  intentScoreMargin,
  intentTieEpsilon,
  vectorFusionWeight,
} from '@api/client/ai-customer/graph/config/intent-thresholds';
import {
  resetInjectionWarningForTest,
  resolveInjectionMode,
} from '@api/client/ai-customer/injection-detector';
import { RagRetrievalService } from '@api/client/ai-customer/knowledge/rag-retrieval.service';
import { AiUsageService as ClientAiUsageService } from '@api/client/ai-customer/ai-usage.service';
import { SupportSlaService } from '@api/admin/chat/support-sla.service';
import { TraceService } from '@api/admin/ai-traces/ai-traces.service';
import { AiEvalJudgeAttemptService } from '@api/admin/ai-eval/ai-eval-judge-attempt.service';
import { AiEvalDatasetService } from '@api/admin/ai-eval/ai-eval-dataset.service';
import { maxHarnessFailureRate } from '@api/admin/ai-eval/run-evidence.util';
import { resolveJudgeConfig } from '@api/admin/ai-eval/ai-eval-judge.service';
import { resolveLlmConfig } from '@api/client/ai-customer/graph/llm-config.util';
import { ConfigService } from '@nestjs/config';

/**
 * 消费方接入回归：每类参数都验证两条路径。
 *   1) 配置中心有 DB 覆盖 → 取覆盖值；
 *   2) 无覆盖 → 沿用 env / 默认，行为与改造前一致。
 */
function dbEntry(key: string, value: unknown): AiConfigEntry {
  return {
    key,
    value: value as AiConfigEntry['value'],
    version: 1,
    source: 'db',
    stale: false,
    highRisk: false,
    appliesAt: 'runtime',
    fetchedAt: Date.now(),
  };
}

function installRuntime(entries: Record<string, unknown>): void {
  const store = new Map(
    Object.entries(entries).map(([key, value]) => [key, dbEntry(key, value)]),
  );
  setAiConfigRuntime({ getEntrySync: (key) => store.get(key) });
}

const ENV_KEYS = [
  'AI_TRACE_RETENTION_DAYS',
  'AI_EVAL_JUDGE_ATTEMPT_RETENTION_DAYS',
  'EVAL_MAX_JUDGE_ERROR_RATE',
  'EVAL_MIN_JUDGE_AGREEMENT',
  'EVAL_MAX_HARNESS_FAILURE_RATE',
  'AI_EVAL_RUN_TOKEN_BUDGET',
  'SUPPORT_SLA_MINUTES',
  'AI_DAILY_TOKEN_LIMIT',
  'AI_SESSION_TOKEN_LIMIT',
  'AI_INJECTION_DETECTION_MODE',
  'RAG_RELEVANCE_FLOOR',
  'OLLAMA_MODEL',
  'AI_LLM_TYPE',
  'AI_EVAL_JUDGE_MODEL',
  'AI_EVAL_JUDGE_ALLOW_SAME_VENDOR',
  'NODE_ENV',
];

const savedEnv = new Map<string, string | undefined>();

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv.set(key, process.env[key]);
    delete process.env[key];
  }
  setAiConfigRuntime(null);
  resetInjectionWarningForTest();
});

afterEach(() => {
  setAiConfigRuntime(null);
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
});

function envConfig(values: Record<string, string> = {}): ConfigService {
  return {
    get: (key: string, fallback?: unknown) => values[key] ?? fallback,
  } as unknown as ConfigService;
}

describe('配置中心消费方', () => {
  describe('意图阈值', () => {
    it('DB 覆盖时全部读取覆盖值', () => {
      installRuntime({
        'intent.llmFallbackScore': 0.4,
        'intent.executionMinScore': 0.8,
        'intent.scoreMargin': 0.1,
        'intent.tieEpsilon': 0.03,
        'intent.vectorFusionWeight': 0.6,
        'intent.bm25FusionWeight': 0.4,
      });

      expect(intentLlmFallbackScore()).toBe(0.4);
      expect(intentExecutionMinScore()).toBe(0.8);
      expect(intentScoreMargin()).toBe(0.1);
      expect(intentTieEpsilon()).toBe(0.03);
      expect(vectorFusionWeight()).toBe(0.6);
      expect(bm25FusionWeight()).toBe(0.4);
    });

    it('无覆盖时等于文件内默认常量', () => {
      installRuntime({});
      expect(intentLlmFallbackScore()).toBe(INTENT_LLM_FALLBACK_SCORE);
      expect(intentExecutionMinScore()).toBe(INTENT_EXECUTION_MIN_SCORE);
      expect(intentScoreMargin()).toBe(INTENT_SCORE_MARGIN);
      expect(intentTieEpsilon()).toBe(INTENT_TIE_EPSILON);
      expect(vectorFusionWeight()).toBe(VECTOR_FUSION_WEIGHT);
      expect(bm25FusionWeight()).toBe(BM25_FUSION_WEIGHT);
    });
  });

  describe('注入检测模式', () => {
    it('DB 覆盖时以覆盖值为生效值且不报 mismatch', () => {
      installRuntime({ 'security.injectionMode': 'log' });
      const resolved = resolveInjectionMode();
      expect(resolved.mode).toBe('log');
      expect(resolved.source).toBe('db');
      expect(resolved.mismatch).toBe(false);
    });

    it('无覆盖时仍读 env', () => {
      process.env.AI_INJECTION_DETECTION_MODE = 'off';
      const resolved = resolveInjectionMode();
      expect(resolved.mode).toBe('off');
      expect(resolved.source).toBe('env');
      expect(resolved.configured).toBe('off');
    });
  });

  describe('检索阈值', () => {
    const build = (values: Record<string, string> = {}) =>
      new RagRetrievalService(
        {} as never,
        {} as never,
        {} as never,
        envConfig(values),
      ) as unknown as {
        relevanceFloor(): number;
        cjkVectorAnchor(): number;
        cjkRelevanceFloor(): number;
        lexicalAnchorMinScore(): number;
      };

    it('DB 覆盖时读取覆盖值', () => {
      installRuntime({
        'retrieval.relevanceFloor': 0.05,
        'retrieval.cjkVectorAnchor': 0.7,
        'retrieval.cjkRelevanceFloor': 0.2,
        'retrieval.lexicalMinScore': 0.25,
      });
      const service = build();
      expect(service.relevanceFloor()).toBe(0.05);
      expect(service.cjkVectorAnchor()).toBe(0.7);
      expect(service.cjkRelevanceFloor()).toBe(0.2);
      expect(service.lexicalAnchorMinScore()).toBe(0.25);
    });

    it('无覆盖时读 env，缺失时用默认值', () => {
      installRuntime({});
      expect(build().relevanceFloor()).toBe(0.03);
      process.env.RAG_RELEVANCE_FLOOR = '0.04';
      expect(build().relevanceFloor()).toBe(0.04);
      expect(build().lexicalAnchorMinScore()).toBe(0.15);
    });
  });

  describe('SLA 与配额', () => {
    it('SLA DB 覆盖 / env 兜底', () => {
      installRuntime({ 'support.slaMinutes': 9 });
      const dbService = new SupportSlaService({} as never, envConfig());
      expect(dbService.getThresholdMinutes()).toBe(9);

      installRuntime({});
      process.env.SUPPORT_SLA_MINUTES = '7';
      const envService = new SupportSlaService({} as never, envConfig());
      expect(envService.getThresholdMinutes()).toBe(7);
    });

    it('日/会话配额 DB 覆盖 / env 兜底', () => {
      installRuntime({
        'usage.dailyTokenLimit': 123,
        'usage.sessionTokenLimit': 45,
      });
      const dbService = new ClientAiUsageService(
        {} as never,
        {} as never,
      ) as unknown as { dailyLimit(): number; sessionLimit(): number };
      expect(dbService.dailyLimit()).toBe(123);
      expect(dbService.sessionLimit()).toBe(45);

      installRuntime({});
      process.env.AI_DAILY_TOKEN_LIMIT = '456';
      process.env.AI_SESSION_TOKEN_LIMIT = '78';
      const envService = new ClientAiUsageService(
        {} as never,
        {} as never,
      ) as unknown as { dailyLimit(): number; sessionLimit(): number };
      expect(envService.dailyLimit()).toBe(456);
      expect(envService.sessionLimit()).toBe(78);
    });
  });

  describe('保留期', () => {
    it('trace 保留期 DB 覆盖 / env 兜底', () => {
      installRuntime({ 'traces.retentionDays': 7 });
      const dbService = new TraceService({} as never) as unknown as {
        retentionDays(): number;
      };
      expect(dbService.retentionDays()).toBe(7);

      installRuntime({});
      process.env.AI_TRACE_RETENTION_DAYS = '14';
      const envService = new TraceService({} as never) as unknown as {
        retentionDays(): number;
      };
      expect(envService.retentionDays()).toBe(14);
    });

    it('判官尝试保留期 DB 覆盖 / env 兜底', () => {
      installRuntime({ 'eval.judgeAttemptRetentionDays': 10 });
      const dbService = new AiEvalJudgeAttemptService(
        {} as never,
      ) as unknown as { retentionDays(): number };
      expect(dbService.retentionDays()).toBe(10);

      installRuntime({});
      process.env.AI_EVAL_JUDGE_ATTEMPT_RETENTION_DAYS = '20';
      const envService = new AiEvalJudgeAttemptService(
        {} as never,
      ) as unknown as { retentionDays(): number };
      expect(envService.retentionDays()).toBe(20);
    });
  });

  describe('评测门禁阈值', () => {
    const build = () =>
      new AiEvalDatasetService(
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
          { publish: jest.fn().mockResolvedValue({ version: { id: 'dv-test' } }) } as any,
) as unknown as {
        maxJudgeErrorRate(): number;
        minJudgeAgreement(): number;
        resolveTokenBudget(): number;
      };

    it('DB 覆盖时读取覆盖值', () => {
      installRuntime({
        'eval.maxJudgeErrorRate': 0.01,
        'eval.minJudgeAgreement': 0.9,
        'eval.tokenBudget': 5000,
        'eval.maxHarnessFailureRate': 0.02,
      });
      const service = build();
      expect(service.maxJudgeErrorRate()).toBe(0.01);
      expect(service.minJudgeAgreement()).toBe(0.9);
      expect(service.resolveTokenBudget()).toBe(5000);
      expect(maxHarnessFailureRate()).toBe(0.02);
    });

    it('无覆盖时读 env / 默认', () => {
      installRuntime({});
      process.env.EVAL_MAX_JUDGE_ERROR_RATE = '0.03';
      process.env.EVAL_MIN_JUDGE_AGREEMENT = '0.8';
      process.env.AI_EVAL_RUN_TOKEN_BUDGET = '3000';
      process.env.EVAL_MAX_HARNESS_FAILURE_RATE = '0.1';
      const service = build();
      expect(service.maxJudgeErrorRate()).toBe(0.03);
      expect(service.minJudgeAgreement()).toBe(0.8);
      expect(service.resolveTokenBudget()).toBe(3000);
      expect(maxHarnessFailureRate()).toBe(0.1);
    });
  });

  describe('发布门禁模式', () => {
    it('配置中心 DB 覆盖时优先于 SystemConfig', async () => {
      installRuntime({ 'eval.releaseGateMode': 'enforce' });
      const prisma = {
        systemConfig: {
          findUnique: jest.fn(async () => ({ value: 'advisory' })),
        },
      };
      const service = new AiEvalDatasetService(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
          { publish: jest.fn().mockResolvedValue({ version: { id: 'dv-test' } }) } as any,
);
      await expect(service.getReleaseGateMode()).resolves.toEqual({
        mode: 'enforce',
        source: 'db',
        raw: null,
      });
      expect(prisma.systemConfig.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('模型名（restart 生效）', () => {
    it('llm.model DB 覆盖时替换主模型名；无覆盖回到 env 推理', () => {
      installRuntime({ 'llm.model': 'deepseek-reasoner' });
      const dbConfig = resolveLlmConfig(envConfig({ DEEPSEEK_API_KEY: 'k' }));
      expect(dbConfig.model).toBe('deepseek-reasoner');

      installRuntime({});
      const envConfigResolved = resolveLlmConfig(
        envConfig({ DEEPSEEK_API_KEY: 'k', OLLAMA_MODEL: 'qwen-custom' }),
      );
      expect(envConfigResolved.model).toBe('qwen-custom');
    });

    it('eval.judgeModel DB 覆盖时替换判官模型', () => {
      installRuntime({ 'eval.judgeModel': 'judge-custom' });
      const resolved = resolveJudgeConfig(envConfig({ GROQ_API_KEY: 'k' }), {});
      expect(resolved.model).toBe('judge-custom');
    });
  });
});
