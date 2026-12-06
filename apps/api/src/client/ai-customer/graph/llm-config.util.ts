import { ConfigService } from '@nestjs/config';
import { getAiConfigEntry } from '@api/admin/ai-config/ai-config.runtime';
import { describeProvider, LlmProviderConfig } from './llm-factory';

/**
 * 解析聊天与判定共用的 LLM 配置。
 *
 * 生产容器里没有本地 Ollama：漏配 `AI_LLM_TYPE` 时不能静默退回
 * `http://localhost:11434`，否则所有判定调用都会 `fetch failed`，
 * 而聊天链路因为有兜底仍然正常，故障只出现在判官。
 *
 * 口径与聊天链路保持一致：
 * - 未显式配置 `AI_LLM_TYPE` 时，有 `DEEPSEEK_API_KEY` 就走 online；
 * - 显式 `AI_LLM_TYPE=local` 仍可覆盖（本地开发）；
 * - model / baseURL 的默认值随 type 走，避免把本地模型名发给 DeepSeek。
 */
export function resolveLlmConfig(
  configService: ConfigService,
): LlmProviderConfig {
  const apiKey = configService.get<string>('DEEPSEEK_API_KEY');
  const type =
    configService.get<'online' | 'local'>('AI_LLM_TYPE') ??
    (apiKey ? 'online' : 'local');

  // 配置中心只在存在运营覆盖（source=db）时改变模型名；
  // 未覆盖时保持原 env/type 推理，避免部署默认值漂移。
  const modelEntry = getAiConfigEntry('llm.model');
  const primary: LlmProviderConfig = {
    type,
    model:
      modelEntry?.source === 'db'
        ? String(modelEntry.value)
        : configService.get<string>(
            'OLLAMA_MODEL',
            type === 'online' ? 'deepseek-chat' : 'qwen3.5:0.8b',
          ),
    baseURL: configService.get<string>(
      'AI_OLLAMA_BASE_URL',
      type === 'online' ? 'https://api.deepseek.com' : 'http://localhost:11434',
    ),
    apiKey,
  };

  const fallback = resolveFallbackLlmConfig(configService, primary);
  return fallback ? { ...primary, fallback } : primary;
}

/**
 * 解析备用 provider 配置。
 *
 * 全部走 `AI_LLM_FALLBACK_*`，缺必需项即视为「未配置备用」：
 * - online 必须有 model、baseURL、apiKey；
 * - local 必须有 model、baseURL；
 * - 与主 provider 完全相同（同 type/model/baseURL）时不算备用，避免原地重试。
 *
 * 同一 baseURL 的 online 备用（例如主模型 5xx 时换同厂商另一个模型）
 * 允许复用主 provider 的 apiKey，不必重复配置。
 */
export function resolveFallbackLlmConfig(
  configService: ConfigService,
  primary: LlmProviderConfig,
): LlmProviderConfig | undefined {
  const type = configService.get<'online' | 'local'>('AI_LLM_FALLBACK_TYPE');
  if (type !== 'online' && type !== 'local') return undefined;

  const model = configService.get<string>('AI_LLM_FALLBACK_MODEL');
  const baseURL = configService.get<string>('AI_LLM_FALLBACK_BASE_URL');
  if (!model || !baseURL) return undefined;

  const explicitKey = configService.get<string>('AI_LLM_FALLBACK_API_KEY');
  const apiKey =
    type === 'online'
      ? (explicitKey ??
        (baseURL === primary.baseURL ? primary.apiKey : undefined))
      : undefined;
  if (type === 'online' && !apiKey) return undefined;

  const fallback: LlmProviderConfig = { type, model, baseURL, apiKey };
  if (
    describeProvider(fallback) === describeProvider(primary) &&
    fallback.baseURL === primary.baseURL
  ) {
    return undefined;
  }
  return fallback;
}
