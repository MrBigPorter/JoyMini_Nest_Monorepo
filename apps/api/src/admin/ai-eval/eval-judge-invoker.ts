/**
 * 按 evaluator version 装配的判官调用。
 *
 * 任务判官（`AiEvalJudgeService`）的 prompt/模型来自进程级 spec，配置判官
 * 必须按版本内的 `promptTemplate / model / vendor / modelParams` 调用：
 * 同一规则下的多个版本各自独立执行，历史运行才能按钉住版本重放。
 *
 * 供应商不可解析（未知 vendor、缺密钥）时不发起调用，抛
 * `JudgeUnavailableError`（kind=`judge_unavailable`）。调用方据此记
 * 不可用，绝不写 0 分。
 */
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChatPromptTemplate } from '@langchain/core/prompts';
import { SystemMessage } from '@langchain/core/messages';
import { StringOutputParser } from '@langchain/core/output_parsers';
import { Runnable } from '@langchain/core/runnables';
import { firstApiKey } from '@api/common/utils/api-keys';
import {
  createLLM,
  LlmProviderConfig,
} from '@api/client/ai-customer/graph/llm-factory';
import { JUDGE_DEFAULT_BASE_URL } from './judge-spec';
import {
  ParsedScore,
  parseScoreByOutputDefinition,
} from './eval-output-definition';

export class JudgeUnavailableError extends Error {
  readonly kind = 'judge_unavailable';

  constructor(message: string) {
    super(message);
    this.name = 'JudgeUnavailableError';
  }
}

export interface EvalJudgeVersion {
  promptTemplate: string;
  model: string;
  vendor: string;
  modelParams?: unknown;
  outputDefinition?: unknown;
}

export interface EvalJudgeScoreResult {
  /** 判官原始输出；解析失败时由 `JudgeOutputError.rawOutput` 带出。 */
  rawOutput: string;
  parsed: ParsedScore;
}

export type EvalJudgeModelFactory = (
  config: LlmProviderConfig,
  options: { temperature?: number; maxTokens?: number },
) => Runnable;

/**
 * 模型工厂的注入 token。
 * 函数类型别名无法作为 Nest 的 design:paramtypes，必须用显式 token，
 * 否则运行时会被解析成 `Function` 并启动失败。
 */
export const EVAL_JUDGE_MODEL_FACTORY = Symbol('EVAL_JUDGE_MODEL_FACTORY');

interface VendorPreset {
  apiKeyEnv: string;
  baseURL: string;
  /** 允许部署级覆盖 baseURL 的配置键。 */
  baseURLConfigKey?: string;
}

/** 当前可解析的判官供应商；它们都走 OpenAI 兼容端点。 */
const VENDOR_PRESETS: Record<string, VendorPreset> = {
  deepseek: {
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    baseURL: 'https://api.deepseek.com',
    baseURLConfigKey: 'AI_EVAL_JUDGE_SAME_BASE_URL',
  },
  groq: {
    apiKeyEnv: 'GROQ_API_KEY',
    baseURL: JUDGE_DEFAULT_BASE_URL,
    baseURLConfigKey: 'AI_EVAL_JUDGE_BASE_URL',
  },
  openai: {
    apiKeyEnv: 'OPENAI_API_KEY',
    baseURL: 'https://api.openai.com/v1',
  },
};

@Injectable()
export class EvalJudgeInvoker {
  constructor(
    private readonly configService: ConfigService,
    @Inject(EVAL_JUDGE_MODEL_FACTORY)
    private readonly modelFactory: EvalJudgeModelFactory = createLLM,
  ) {}

  /** 解析供应商的密钥与端点；解析不了就抛 `judge_unavailable`。 */
  resolveVendorConfig(vendor: string): {
    vendor: string;
    baseURL: string;
    apiKey: string;
  } {
    const normalized = String(vendor ?? '')
      .trim()
      .toLowerCase();
    const preset = VENDOR_PRESETS[normalized];
    if (!preset) {
      throw new JudgeUnavailableError(
        `不支持的判官供应商: ${String(vendor || '（空）')}`,
      );
    }
    const baseURL = preset.baseURLConfigKey
      ? this.configService.get<string>(preset.baseURLConfigKey, preset.baseURL)
      : preset.baseURL;
    const apiKey = firstApiKey(
      this.configService.get<string>(preset.apiKeyEnv),
    );
    if (!apiKey) {
      throw new JudgeUnavailableError(
        `判官供应商 ${normalized} 缺少密钥配置 ${preset.apiKeyEnv}`,
      );
    }
    return { vendor: normalized, baseURL, apiKey };
  }

  /** 调一次判官，返回原始文本；失败原样抛给调用方分类。 */
  async invoke(version: EvalJudgeVersion, input: string): Promise<string> {
    const promptTemplate = String(version.promptTemplate ?? '').trim();
    if (promptTemplate.length === 0) {
      throw new JudgeUnavailableError(
        'evaluator version 缺少 promptTemplate，无法调用判官',
      );
    }
    const model = String(version.model ?? '').trim();
    if (model.length === 0) {
      throw new JudgeUnavailableError(
        'evaluator version 缺少 model，无法调用判官',
      );
    }
    const vendorConfig = this.resolveVendorConfig(version.vendor);

    const prompt = ChatPromptTemplate.fromMessages([
      // 用 SystemMessage 实例：prompt 里的 JSON 花括号不能被当成模板变量。
      new SystemMessage(promptTemplate),
      ['human', '{input}'],
    ]);
    const modelParams = (version.modelParams ?? {}) as Record<string, unknown>;
    const temperature =
      typeof modelParams.temperature === 'number'
        ? modelParams.temperature
        : 0;
    const maxTokens =
      typeof modelParams.maxTokens === 'number'
        ? modelParams.maxTokens
        : undefined;

    const chain = prompt
      .pipe(
        this.modelFactory(
          {
            type: 'online',
            model,
            baseURL: vendorConfig.baseURL,
            apiKey: vendorConfig.apiKey,
          },
          { temperature, maxTokens },
        ),
      )
      .pipe(new StringOutputParser());

    return String(await chain.invoke({ input }));
  }

  /**
   * 调用并按输出定义解析分数。输出不符合定义时抛
   * `JudgeOutputError`，原始输出挂在异常上，调用方落 `judge_error`。
   */
  async score(
    version: EvalJudgeVersion,
    input: string,
  ): Promise<EvalJudgeScoreResult> {
    const rawOutput = await this.invoke(version, input);
    return {
      rawOutput,
      parsed: parseScoreByOutputDefinition(version.outputDefinition, rawOutput),
    };
  }
}
