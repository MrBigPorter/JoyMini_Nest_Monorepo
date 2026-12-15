import { validatePromptConfig } from './prompt-config.validator';

const baseConfig = {
  role: 'You are the test assistant.',
  domainName: 'user',
  workflow: 'Step 1: Ask fields\nStep 2: Call createAddress',
  examples: 'User: "Add address" → call createAddress',
  scopeRestriction: { domain: 'user', handles: ['address'], outside: ['wallet'] },
  selectedTools: ['createAddress', 'listAddresses'],
};

describe('validatePromptConfig', () => {
  it('接受合法的管理端配置', () => {
    expect(
      validatePromptConfig(baseConfig, {
        registeredToolNames: ['createAddress', 'listAddresses'],
      }),
    ).toEqual({ errors: [], warnings: [] });
  });

  it('拒绝旧口径 / 矛盾措辞，并指出字段位置', () => {
    const result = validatePromptConfig({
      ...baseConfig,
      hardRules: ['MUST use two-phase confirmation'],
    });
    expect(result.errors.some((e) => e.includes('two-phase'))).toBe(true);
    expect(result.errors.some((e) => e.includes('hardRules[0]'))).toBe(true);
  });

  it('拒绝未注册的 selectedTools', () => {
    const result = validatePromptConfig(
      { ...baseConfig, selectedTools: ['createAddress', 'ghostTool'] },
      { registeredToolNames: ['createAddress', 'listAddresses'] },
    );
    expect(result.errors).toContain(
      'selectedTools contains unregistered tools: ghostTool',
    );
  });

  it('校验结构类型', () => {
    const result = validatePromptConfig({
      role: '',
      workflow: 123,
      hardRules: 'oops',
      scopeRestriction: { domain: 'user', handles: 'address' },
    });
    expect(result.errors).toEqual(
      expect.arrayContaining([
        'role must be a non-empty string',
        'workflow must be a string',
        'hardRules must be a string array',
        'scopeRestriction.handles must be a string array',
      ]),
    );
  });

  it('legacy availableTools 只告警不阻断', () => {
    const result = validatePromptConfig({
      ...baseConfig,
      availableTools: '1. **createAddress** - legacy snapshot',
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toContain(
      'availableTools is deprecated and ignored at runtime; use selectedTools instead',
    );
  });

  it('拒绝非对象配置', () => {
    expect(validatePromptConfig(null).errors).toEqual([
      'config must be a JSON object',
    ]);
  });
});
