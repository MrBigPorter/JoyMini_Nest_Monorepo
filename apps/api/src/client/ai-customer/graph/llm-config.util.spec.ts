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
});
