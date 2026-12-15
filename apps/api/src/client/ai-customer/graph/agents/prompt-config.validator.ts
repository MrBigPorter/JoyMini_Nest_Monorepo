import { findLegacyConflicts } from './prompt-policy';

export interface PromptValidationContext {
  /** 当前域在 ToolRegistry 里注册的工具名；提供时校验 selectedTools 合法性 */
  registeredToolNames?: string[];
}

export interface PromptValidationResult {
  errors: string[];
  warnings: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function scanStrings(
  value: unknown,
  path: string,
  errors: string[],
  seen: WeakSet<object>,
): void {
  if (typeof value === 'string') {
    for (const hit of findLegacyConflicts(value)) {
      errors.push(
        `legacy_conflict: "${hit}" found in ${path || 'config'} (use the runtime write-operation policy instead)`,
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return;
    seen.add(value);
    value.forEach((item, index) =>
      scanStrings(item, `${path}[${index}]`, errors, seen),
    );
    return;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) return;
    seen.add(value);
    for (const [key, child] of Object.entries(value)) {
      if (key === '_meta') continue;
      scanStrings(child, path ? `${path}.${key}` : key, errors, seen);
    }
  }
}

/**
 * 校验 Agent prompt 配置的结构与语义。
 *
 * errors 阻断保存/激活/同步；warnings 只提示。
 */
export function validatePromptConfig(
  config: unknown,
  ctx: PromptValidationContext = {},
): PromptValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!isPlainObject(config)) {
    return { errors: ['config must be a JSON object'], warnings };
  }

  if (typeof config.role !== 'string' || !config.role.trim()) {
    errors.push('role must be a non-empty string');
  }
  if (config.workflow !== undefined && typeof config.workflow !== 'string') {
    errors.push('workflow must be a string');
  }
  if (config.examples !== undefined && typeof config.examples !== 'string') {
    errors.push('examples must be a string');
  }
  if (
    config.domainRules !== undefined &&
    typeof config.domainRules !== 'string'
  ) {
    errors.push('domainRules must be a string');
  }
  if (
    config.displayFormat !== undefined &&
    typeof config.displayFormat !== 'string'
  ) {
    errors.push('displayFormat must be a string');
  }

  if (config.scopeRestriction !== undefined) {
    const scope = config.scopeRestriction;
    if (!isPlainObject(scope)) {
      errors.push('scopeRestriction must be an object');
    } else {
      if (scope.domain !== undefined && typeof scope.domain !== 'string') {
        errors.push('scopeRestriction.domain must be a string');
      }
      for (const key of ['handles', 'outside'] as const) {
        if (
          scope[key] !== undefined &&
          (!Array.isArray(scope[key]) ||
            (scope[key] as unknown[]).some((item) => typeof item !== 'string'))
        ) {
          errors.push(`scopeRestriction.${key} must be a string array`);
        }
      }
    }
  }

  for (const key of ['hardRules', 'extraSections'] as const) {
    if (
      config[key] !== undefined &&
      (!Array.isArray(config[key]) ||
        (config[key] as unknown[]).some((item) => typeof item !== 'string'))
    ) {
      errors.push(`${key} must be a string array`);
    }
  }

  if (config.selectedTools !== undefined) {
    if (
      !Array.isArray(config.selectedTools) ||
      (config.selectedTools as unknown[]).some((item) => typeof item !== 'string')
    ) {
      errors.push('selectedTools must be a string array');
    } else if (ctx.registeredToolNames && ctx.registeredToolNames.length > 0) {
      const known = new Set(ctx.registeredToolNames);
      const unknown = (config.selectedTools as string[]).filter(
        (name) => !known.has(name),
      );
      if (unknown.length > 0) {
        errors.push(
          `selectedTools contains unregistered tools: ${unknown.join(', ')}`,
        );
      }
    }
  }

  if (config.availableTools !== undefined) {
    warnings.push(
      'availableTools is deprecated and ignored at runtime; use selectedTools instead',
    );
  }

  scanStrings(config, '', errors, new WeakSet<object>());

  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)] };
}
