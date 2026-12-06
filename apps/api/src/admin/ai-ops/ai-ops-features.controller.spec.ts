/* eslint-disable @typescript-eslint/unbound-method -- 测试里把原型方法当值传给 Reflector.get，不存在 this 绑定风险 */
import { Reflector } from '@nestjs/core';
import type { ConfigService } from '@nestjs/config';

const env = process.env as Record<string, string | undefined>;
import { Role } from '@lucky/shared';
import { ROLES_KEY } from '../auth/roles.decorator';
import { AiOpsFeaturesController } from './ai-ops-features.controller';

const WATCHED_KEYS = [
  'AI_FEEDBACK_UI_ENABLED',
  'AI_EVAL_ENABLED',
  'EVAL_TRIGGER_ENABLED',
  'EVAL_TARGET_API_BASE_URL',
  'GITHUB_ACTIONS_TOKEN',
  'GITHUB_APP_ID',
  'GITHUB_APP_INSTALLATION_ID',
  'GITHUB_APP_PRIVATE_KEY_BASE64',
] as const;

/** 与真实 ConfigService 的读取面一致；值来自当前 process.env。 */
function build(): AiOpsFeaturesController {
  const config = {
    get: jest.fn((key: string) => env[key]),
  } as unknown as ConfigService;
  return new AiOpsFeaturesController(config);
}

function setGithubAppCredentials() {
  env.GITHUB_APP_ID = '123';
  env.GITHUB_APP_INSTALLATION_ID = '456';
  env.GITHUB_APP_PRIVATE_KEY_BASE64 = 'cGVt';
}

describe('AiOpsFeaturesController', () => {
  const originals = new Map<string, string | undefined>();
  const originalNodeEnv = env.NODE_ENV;

  beforeEach(() => {
    for (const key of WATCHED_KEYS) originals.set(key, env[key]);
    for (const key of WATCHED_KEYS) delete env[key];
  });

  afterEach(() => {
    for (const key of WATCHED_KEYS) {
      const value = originals.get(key);
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    if (originalNodeEnv === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = originalNodeEnv;
  });

  it('返回反馈、评测与一键触发开关（触发需目标与 GitHub 凭据齐全）', () => {
    process.env.AI_FEEDBACK_UI_ENABLED = 'true';
    process.env.AI_EVAL_ENABLED = 'false';
    process.env.EVAL_TRIGGER_ENABLED = 'true';
    process.env.EVAL_TARGET_API_BASE_URL = 'https://api.example.com/api';
    process.env.GITHUB_ACTIONS_TOKEN = 'token';
    env.NODE_ENV = 'production';
    const controller = build();

    expect(controller.features()).toEqual({
      feedbackUiEnabled: true,
      evalEnabled: false,
      evalTriggerEnabled: true,
    });
  });

  it('开发环境视为评测启用，但一键触发仍需显式开启', () => {
    process.env.AI_FEEDBACK_UI_ENABLED = 'false';
    delete process.env.AI_EVAL_ENABLED;
    delete process.env.EVAL_TRIGGER_ENABLED;
    env.NODE_ENV = 'development';
    const controller = build();

    expect(controller.features()).toEqual({
      feedbackUiEnabled: false,
      evalEnabled: true,
      evalTriggerEnabled: false,
    });
  });

  it('开关开启但缺目标 API 时报告不可触发，页面应走降级入口', () => {
    process.env.EVAL_TRIGGER_ENABLED = 'true';
    env.GITHUB_ACTIONS_TOKEN = 'token';
    const controller = build();

    expect(controller.features().evalTriggerEnabled).toBe(false);
  });

  it('开关与目标齐全但无 GitHub 凭据时报告不可触发', () => {
    process.env.EVAL_TRIGGER_ENABLED = 'true';
    process.env.EVAL_TARGET_API_BASE_URL = 'https://api.example.com/api';
    const controller = build();

    expect(controller.features().evalTriggerEnabled).toBe(false);
  });

  it('GitHub App 凭据齐全时无需 PAT 也可触发', () => {
    process.env.EVAL_TRIGGER_ENABLED = 'true';
    process.env.EVAL_TARGET_API_BASE_URL = 'https://api.example.com/api';
    setGithubAppCredentials();
    const controller = build();

    expect(controller.features().evalTriggerEnabled).toBe(true);
  });

  it('所有管理端角色都能读取开关', () => {
    const roles = new Reflector().get(
      ROLES_KEY,
      AiOpsFeaturesController.prototype.features,
    ) as Role[];

    expect(roles).toEqual(
      expect.arrayContaining([
        Role.SUPER_ADMIN,
        Role.ADMIN,
        Role.EDITOR,
        Role.VIEWER,
      ]),
    );
  });
});
