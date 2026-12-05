import { ConfigService } from '@nestjs/config';
import { LlmProviderConfig } from './llm-factory';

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

  return {
    type,
    model: configService.get<string>(
      'OLLAMA_MODEL',
      type === 'online' ? 'deepseek-chat' : 'qwen3.5:0.8b',
    ),
    baseURL: configService.get<string>(
      'AI_OLLAMA_BASE_URL',
      type === 'online' ? 'https://api.deepseek.com' : 'http://localhost:11434',
    ),
    apiKey,
  };
}
