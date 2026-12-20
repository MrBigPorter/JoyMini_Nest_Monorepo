import { ConfigService } from '@nestjs/config';
import { ServiceUnavailableException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AiEvalUserSimulatorService } from './ai-eval-user-simulator.service';
import { EvalJudgeInvoker, JudgeUnavailableError } from './eval-judge-invoker';
import {
  UserSimulatorNextDto,
  UserSimulatorHistoryMessageDto,
} from './dto/user-simulator.dto';
import {
  USER_SIMULATOR_PROMPT_VERSION,
  USER_SIMULATOR_SYSTEM_PROMPT,
} from './user-simulator-spec';

function fakeConfig(
  values: Record<string, string | undefined> = {},
): ConfigService {
  return {
    get: (key: string, fallback?: unknown) =>
      values[key] !== undefined ? values[key] : fallback,
  } as unknown as ConfigService;
}

function dto(
  overrides: Partial<UserSimulatorNextDto> = {},
): UserSimulatorNextDto {
  return {
    action: 'update_address',
    goal: '把马尼拉办公室地址改成宿务地址',
    facts: { contactName: 'Maria', phone: '09170000000' },
    history: [
      { role: 'user', content: '把我在马尼拉的地址改成宿务' },
      { role: 'assistant', content: '请确认城市与邮编' },
    ],
    ...overrides,
  };
}

describe('AiEvalUserSimulatorService', () => {
  const config = fakeConfig({ GROQ_API_KEY: 'groq-secret-key' });

  it('按事实与历史调用模拟器并返回下一句与 provenance', async () => {
    const seen: { version?: any; input?: string } = {};
    const invoker = {
      invoke: jest.fn(async (version: any, input: string) => {
        seen.version = version;
        seen.input = input;
        return 'Cebu City, 6000';
      }),
    } as unknown as EvalJudgeInvoker;
    const service = new AiEvalUserSimulatorService(config, invoker);

    const result = await service.next(dto());

    expect(result).toEqual({
      reply: 'Cebu City, 6000',
      stop: false,
      vendor: 'groq',
      model: 'llama-3.3-70b-versatile',
      promptVersion: USER_SIMULATOR_PROMPT_VERSION,
    });
    expect(seen.version.promptTemplate).toBe(USER_SIMULATOR_SYSTEM_PROMPT);
    expect(seen.version.modelParams).toEqual({
      temperature: 0,
      maxTokens: 600,
    });
    const payload = JSON.parse(seen.input!);
    expect(payload).toMatchObject({
      action: 'update_address',
      goal: '把马尼拉办公室地址改成宿务地址',
      facts: { contactName: 'Maria', phone: '09170000000' },
    });
    expect(payload).not.toHaveProperty('expectedAnswer');
    expect(payload.history).toEqual([
      { role: 'user', content: '把我在马尼拉的地址改成宿务' },
      { role: 'assistant', content: '请确认城市与邮编' },
    ]);
  });

  it('识别 ###STOP### 并返回停止信号与空回复', async () => {
    const invoker = {
      invoke: jest.fn(async () => ` ${'###STOP###'} `),
    } as unknown as EvalJudgeInvoker;
    const service = new AiEvalUserSimulatorService(config, invoker);

    await expect(service.next(dto())).resolves.toMatchObject({
      reply: null,
      stop: true,
    });
  });

  it('历史只保留最近 16 条并截断超长消息', async () => {
    const seen: { input?: string } = {};
    const invoker = {
      invoke: jest.fn(async (_version: any, input: string) => {
        seen.input = input;
        return '好的';
      }),
    } as unknown as EvalJudgeInvoker;
    const service = new AiEvalUserSimulatorService(config, invoker);
    const history = Array.from({ length: 20 }, (_, index) => ({
      role: (index % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `${index}:${'x'.repeat(5000)}`,
    }));

    await service.next(dto({ history }));

    const payload = JSON.parse(seen.input!);
    expect(payload.history).toHaveLength(16);
    expect(payload.history[0].content.startsWith('4:')).toBe(true);
    expect(payload.history[15].content.startsWith('19:')).toBe(true);
    expect(payload.history[0].content.length).toBeLessThanOrEqual(4000);
  });

  it('空回复显式报错而不是返回伪回复', async () => {
    const invoker = {
      invoke: jest.fn(async () => '   \n '),
    } as unknown as EvalJudgeInvoker;
    const service = new AiEvalUserSimulatorService(config, invoker);

    await expect(service.next(dto())).rejects.toMatchObject({
      response: expect.objectContaining({ kind: 'empty_reply' }),
    });
  });

  it('上游不可用时显式报错且不返回伪回复', async () => {
    const invoker = {
      invoke: jest.fn(async () => {
        throw new JudgeUnavailableError('missing key');
      }),
    } as unknown as EvalJudgeInvoker;
    const service = new AiEvalUserSimulatorService(config, invoker);

    await expect(service.next(dto())).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('缺少供应商密钥时由 invoker 拒绝且不发起模型调用', async () => {
    const factory = jest.fn();
    const invoker = new EvalJudgeInvoker(fakeConfig({}), factory as any);
    const service = new AiEvalUserSimulatorService(fakeConfig({}), invoker);

    await expect(service.next(dto())).rejects.toMatchObject({
      response: expect.objectContaining({
        kind: 'user_simulator_unavailable',
      }),
    });
    expect(factory).not.toHaveBeenCalled();
  });

  it('模型调用超时显式报错', async () => {
    const invoker = {
      invoke: jest.fn(() => new Promise(() => undefined)),
    } as unknown as EvalJudgeInvoker;
    const service = new AiEvalUserSimulatorService(config, invoker);

    await expect(service.next(dto(), { timeoutMs: 5 })).rejects.toMatchObject({
      response: expect.objectContaining({ kind: 'timeout' }),
    });
  });

  it('DTO 校验 action、长度和历史条数', async () => {
    const invalid = plainToInstance(UserSimulatorNextDto, {
      action: 'unknown_action',
      goal: '',
      facts: [],
      history: [
        { role: 'system', content: 'x' },
        ...Array.from({ length: 20 }, () => ({
          role: 'user',
          content: 'hi',
        })),
      ],
    });
    const errors = await validate(invalid);
    expect(errors.map((error) => error.property)).toEqual(
      expect.arrayContaining(['action', 'goal', 'facts', 'history']),
    );
  });

  it('DTO 接受合法请求', async () => {
    const valid = plainToInstance(UserSimulatorNextDto, dto());
    await expect(validate(valid)).resolves.toHaveLength(0);
  });

  it('历史消息 DTO 拒绝未知角色', async () => {
    const invalid = plainToInstance(UserSimulatorHistoryMessageDto, {
      role: 'tool',
      content: 'x',
    });
    const errors = await validate(invalid);
    expect(errors[0].property).toBe('role');
  });
});
