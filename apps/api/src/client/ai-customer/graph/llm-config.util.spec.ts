import { resolveLlmConfig } from './llm-config.util';

function makeConfig(values: Record<string, string | undefined>) {
  return {
    get: jest.fn((key: string, fallback?: unknown) => {
      return values[key] ?? fallback;
    }),
  } as any;
}

describe('resolveLlmConfig', () => {
  it('未配 AI_LLM_TYPE 但有 DeepSeek key：默认 online + DeepSeek 默认值', () => {
    expect(
      resolveLlmConfig(
        makeConfig({ DEEPSEEK_API_KEY: 'sk-test', OLLAMA_MODEL: undefined }),
      ),
    ).toEqual({
      type: 'online',
      model: 'deepseek-chat',
      baseURL: 'https://api.deepseek.com',
      apiKey: 'sk-test',
    });
  });

  it('既没有 type 也没有 key：退回 local', () => {
    expect(resolveLlmConfig(makeConfig({}))).toEqual({
      type: 'local',
      model: 'qwen3.5:0.8b',
      baseURL: 'http://localhost:11434',
      apiKey: undefined,
    });
  });

  it('显式 AI_LLM_TYPE=local 覆盖 key 兜底', () => {
    const config = resolveLlmConfig(
      makeConfig({ AI_LLM_TYPE: 'local', DEEPSEEK_API_KEY: 'sk-test' }),
    );
    expect(config.type).toBe('local');
    expect(config.baseURL).toBe('http://localhost:11434');
  });

  it('显式 model / baseURL 优先于默认值', () => {
    const config = resolveLlmConfig(
      makeConfig({
        DEEPSEEK_API_KEY: 'sk-test',
        OLLAMA_MODEL: 'deepseek-reasoner',
        AI_OLLAMA_BASE_URL: 'https://example.invalid',
      }),
    );
    expect(config.model).toBe('deepseek-reasoner');
    expect(config.baseURL).toBe('https://example.invalid');
  });

  it('未配置 AI_LLM_FALLBACK_* 时不带备用 provider', () => {
    const config = resolveLlmConfig(
      makeConfig({ DEEPSEEK_API_KEY: 'sk-test' }),
    );
    expect(config.fallback).toBeUndefined();
  });

  it('完整配置 local 备用 provider 时附带 fallback', () => {
    const config = resolveLlmConfig(
      makeConfig({
        DEEPSEEK_API_KEY: 'sk-test',
        AI_LLM_FALLBACK_TYPE: 'local',
        AI_LLM_FALLBACK_MODEL: 'qwen3.5:0.8b',
        AI_LLM_FALLBACK_BASE_URL: 'http://localhost:11434',
      }),
    );
    expect(config.fallback).toEqual({
      type: 'local',
      model: 'qwen3.5:0.8b',
      baseURL: 'http://localhost:11434',
      apiKey: undefined,
    });
  });

  it('online 备用 provider 使用独立 api key', () => {
    const config = resolveLlmConfig(
      makeConfig({
        DEEPSEEK_API_KEY: 'sk-test',
        AI_LLM_FALLBACK_TYPE: 'online',
        AI_LLM_FALLBACK_MODEL: 'backup-model',
        AI_LLM_FALLBACK_BASE_URL: 'https://backup.invalid',
        AI_LLM_FALLBACK_API_KEY: 'sk-backup',
      }),
    );
    expect(config.fallback).toEqual({
      type: 'online',
      model: 'backup-model',
      baseURL: 'https://backup.invalid',
      apiKey: 'sk-backup',
    });
  });

  it('同 baseURL 的 online 备用复用主 provider 的 api key', () => {
    const config = resolveLlmConfig(
      makeConfig({
        DEEPSEEK_API_KEY: 'sk-test',
        AI_LLM_FALLBACK_TYPE: 'online',
        AI_LLM_FALLBACK_MODEL: 'deepseek-reasoner',
        AI_LLM_FALLBACK_BASE_URL: 'https://api.deepseek.com',
      }),
    );
    expect(config.fallback?.apiKey).toBe('sk-test');
  });

  it('缺少 model / baseURL 或跨 baseURL 无 key 时视为未配置', () => {
    expect(
      resolveLlmConfig(
        makeConfig({
          DEEPSEEK_API_KEY: 'sk-test',
          AI_LLM_FALLBACK_TYPE: 'local',
          AI_LLM_FALLBACK_MODEL: 'qwen3.5:0.8b',
        }),
      ).fallback,
    ).toBeUndefined();
    expect(
      resolveLlmConfig(
        makeConfig({
          DEEPSEEK_API_KEY: 'sk-test',
          AI_LLM_FALLBACK_TYPE: 'online',
          AI_LLM_FALLBACK_MODEL: 'backup-model',
          AI_LLM_FALLBACK_BASE_URL: 'https://backup.invalid',
        }),
      ).fallback,
    ).toBeUndefined();
  });

  it('备用 provider 与主 provider 完全相同时视为未配置', () => {
    const config = resolveLlmConfig(
      makeConfig({
        DEEPSEEK_API_KEY: 'sk-test',
        AI_LLM_FALLBACK_TYPE: 'online',
        AI_LLM_FALLBACK_MODEL: 'deepseek-chat',
        AI_LLM_FALLBACK_BASE_URL: 'https://api.deepseek.com',
      }),
    );
    expect(config.fallback).toBeUndefined();
  });
});
