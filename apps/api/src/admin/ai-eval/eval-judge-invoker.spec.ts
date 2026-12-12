import { ConfigService } from '@nestjs/config';
import { RunnableLambda } from '@langchain/core/runnables';
import { LlmProviderConfig } from '@api/client/ai-customer/graph/llm-factory';
import { JudgeOutputError } from './eval-output-definition';
import {
  EvalJudgeInvoker,
  EvalJudgeModelFactory,
  EvalJudgeVersion,
  JudgeUnavailableError,
} from './eval-judge-invoker';

function fakeConfig(values: Record<string, string | undefined>): ConfigService {
  return {
    get: (key: string, fallback?: unknown) => values[key] ?? fallback,
  } as unknown as ConfigService;
}

function versionOf(overrides: Partial<EvalJudgeVersion> = {}): EvalJudgeVersion {
  return {
    promptTemplate: '请判断回答是否忠实。只输出 JSON。',
    model: 'judge-model-from-version',
    vendor: 'groq',
    modelParams: { temperature: 0.3, maxTokens: 256 },
    outputDefinition: { type: 'BOOLEAN' },
    ...overrides,
  };
}

describe('EvalJudgeInvoker', () => {
  it('按 evaluator version 的 prompt 与 model 构建调用', async () => {
    const seen: {
      config?: LlmProviderConfig;
      options?: { temperature?: number; maxTokens?: number };
      prompt?: string;
    } = {};
    const factory: EvalJudgeModelFactory = (config, options) => {
      seen.config = config;
      seen.options = options;
      return RunnableLambda.from((promptValue: any) => {
        const messages =
          typeof promptValue?.toChatMessages === 'function'
            ? promptValue.toChatMessages()
            : [];
        seen.prompt = messages
          .map((message: any) => String(message?.content ?? ''))
          .join('\n');
        return '{"pass": true}';
      }) as any;
    };
    const invoker = new EvalJudgeInvoker(
      fakeConfig({ GROQ_API_KEY: 'groq-key' }),
      factory,
    );

    const raw = await invoker.invoke(versionOf(), 'QUESTION: 怎么退货');

    expect(raw).toBe('{"pass": true}');
    expect(seen.config?.model).toBe('judge-model-from-version');
    expect(seen.config?.baseURL).toBe('https://api.groq.com/openai/v1');
    expect(seen.config?.apiKey).toBe('groq-key');
    expect(seen.options).toEqual({ temperature: 0.3, maxTokens: 256 });
    expect(seen.prompt).toContain('请判断回答是否忠实');
    expect(seen.prompt).toContain('QUESTION: 怎么退货');
  });

  it('按输出定义解析分数并返回原始输出', async () => {
    const factory: EvalJudgeModelFactory = () =>
      RunnableLambda.from(() => '```json\n{"pass": false}\n```') as any;
    const invoker = new EvalJudgeInvoker(
      fakeConfig({ GROQ_API_KEY: 'groq-key' }),
      factory,
    );

    const result = await invoker.score(versionOf(), 'input');
    expect(result.parsed).toMatchObject({
      scoreType: 'BOOLEAN',
      booleanValue: false,
    });
    expect(result.rawOutput).toContain('"pass": false');
  });

  it('输出不符合定义时抛 JudgeOutputError 并保留原始输出', async () => {
    const factory: EvalJudgeModelFactory = () =>
      RunnableLambda.from(() => '不是 JSON，也没有结论') as any;
    const invoker = new EvalJudgeInvoker(
      fakeConfig({ GROQ_API_KEY: 'groq-key' }),
      factory,
    );

    await expect(invoker.score(versionOf(), 'input')).rejects.toMatchObject({
      kind: 'output_format',
      rawOutput: '不是 JSON，也没有结论',
    });
  });

  it('供应商缺少密钥时返回 judge_unavailable 且不发起调用', async () => {
    const factory = jest.fn();
    const invoker = new EvalJudgeInvoker(fakeConfig({}), factory as any);
    let thrown: unknown;
    try {
      await invoker.invoke(versionOf(), 'input');
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(JudgeUnavailableError);
    expect((thrown as JudgeUnavailableError).kind).toBe('judge_unavailable');
    expect(factory).not.toHaveBeenCalled();
  });

  it('未知供应商返回 judge_unavailable', async () => {
    const invoker = new EvalJudgeInvoker(fakeConfig({}), jest.fn() as any);
    await expect(
      invoker.invoke(versionOf({ vendor: 'unknown-vendor' }), 'input'),
    ).rejects.toMatchObject({ kind: 'judge_unavailable' });
  });

  it('版本缺少 promptTemplate 时返回 judge_unavailable', async () => {
    const invoker = new EvalJudgeInvoker(
      fakeConfig({ GROQ_API_KEY: 'groq-key' }),
      jest.fn() as any,
    );
    await expect(
      invoker.invoke(versionOf({ promptTemplate: '   ' }), 'input'),
    ).rejects.toBeInstanceOf(JudgeUnavailableError);
  });

  it('解析失败错误类型是 JudgeOutputError', async () => {
    const factory: EvalJudgeModelFactory = () =>
      RunnableLambda.from(() => '{"category":"未知"}') as any;
    const invoker = new EvalJudgeInvoker(
      fakeConfig({ GROQ_API_KEY: 'groq-key' }),
      factory,
    );
    await expect(
      invoker.score(
        versionOf({
          outputDefinition: { type: 'CATEGORICAL', categories: ['A', 'B'] },
        }),
        'input',
      ),
    ).rejects.toBeInstanceOf(JudgeOutputError);
  });
});
