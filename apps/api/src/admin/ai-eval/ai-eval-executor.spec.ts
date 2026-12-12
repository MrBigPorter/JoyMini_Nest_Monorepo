import { hostname } from 'node:os';
import {
  buildExecutorFingerprint,
  isEvalConsumerEnabled,
  isRunningInContainer,
} from './ai-eval-executor';

describe('ai-eval-executor', () => {
  it('指纹记录 host / pid / env 来源 / code 版本', () => {
    const fp = buildExecutorFingerprint(
      { codeVersion: 'sha-abc' },
      {
        EXECUTOR_CONTAINER: 'false',
        EXECUTOR_ENV_SOURCE: 'host/apps-api/.env',
      },
    );

    expect(fp.host).toBe(hostname());
    expect(fp.pid).toBe(process.pid);
    expect(fp.container).toBe(false);
    expect(fp.envSource).toBe('host/apps-api/.env');
    expect(fp.codeVersion).toBe('sha-abc');
    expect(new Date(fp.recordedAt).toString()).not.toBe('Invalid Date');
  });

  it('env 来源未注入时记为 unknown，不探测文件', () => {
    const fp = buildExecutorFingerprint({}, {});
    expect(fp.envSource).toBe('unknown');
    expect(fp.codeVersion).toBe('unknown');
  });

  it('容器判定支持显式覆盖', () => {
    expect(
      isRunningInContainer({ EXECUTOR_CONTAINER: 'true' }),
    ).toBe(true);
    expect(
      isRunningInContainer({ EXECUTOR_CONTAINER: 'false' }),
    ).toBe(false);
  });

  it('评测消费者默认开启，仅显式 false 关闭', () => {
    expect(isEvalConsumerEnabled({})).toBe(true);
    expect(
      isEvalConsumerEnabled({
        AI_EVAL_CONSUMER_ENABLED: 'true',
      }),
    ).toBe(true);
    expect(
      isEvalConsumerEnabled({
        AI_EVAL_CONSUMER_ENABLED: ' FALSE ',
      }),
    ).toBe(false);
  });
});
