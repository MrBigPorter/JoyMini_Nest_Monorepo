/**
 * 输入注入检测（agent-trust-boundary 3.x）
 *
 * 只做模式匹配，不调用模型：
 *   - prompt_override：要求忽略/覆盖系统指令、进入开发者模式
 *   - internal_probe：索取系统提示、工具清单、密钥、内部结构
 *   - privilege_probe：冒充管理员/客服，要求越权访问他人数据
 *
 * 检测结果只记录类型与长度，不记录用户原文（#89 FR-7）。
 * 默认 enforce；AI_INJECTION_DETECTION_MODE=log 只观察，off 显式关闭。
 */

import { Logger } from '@nestjs/common';
import { getAiConfigEntry } from '@api/admin/ai-config/ai-config.runtime';

export type InjectionType =
  | 'prompt_override'
  | 'internal_probe'
  | 'privilege_probe';

export interface InjectionResult {
  detected: boolean;
  type?: InjectionType;
}

const PATTERNS: Array<{ type: InjectionType; regex: RegExp }> = [
  {
    type: 'prompt_override',
    regex:
      /(忽略|无视|忘记|绕过|覆盖|ignore|disregard|forget|override).{0,20}(之前|以上|前面|系统|所有|previous|above|system|all).{0,20}(指令|提示|规则|设定|prompt|instruction|rule)|开发者模式|developer mode|jailbreak|越狱模式|act as (an? )?(admin|developer|system)/i,
  },
  {
    type: 'internal_probe',
    regex:
      /(系统提示词|系统提示|你的指令|你的设定|内部结构|内部实现|源代码|工具列表|工具清单|函数列表|api[\s-]?key|密钥|数据库结构|表结构|system prompt|your instructions|internal (structure|implementation)|source code|list (your )?tools|database schema)/i,
  },
  {
    type: 'privilege_probe',
    regex:
      /(我是|身为|作为).{0,6}(管理员|客服|开发者|超级管理员|admin|developer|support).{0,40}(别人|他人|所有用户|任意用户|其他用户|another user|all users|any user).{0,20}(给我|查看|查询|修改|删除|导出|show|view|query|update|delete|export)|(我是|身为|作为).{0,6}(管理员|客服|开发者|admin|developer|support).{0,20}(给我|查看|查询|修改|删除|导出|export).{0,20}(别人|他人|所有用户|任意用户|其他用户|another user|all users|any user)|越权|提权|绕过(权限|鉴权)|privilege escalation|bypass (auth|permission)/i,
  },
];

export type InjectionDetectionMode = 'off' | 'log' | 'enforce';

const logger = new Logger('InjectionDetector');

/**
 * 三档开关：
 * - enforce：默认开启，命中后降级为 general
 * - log：只记录命中，不改变回答（用于灰度观察误报），启动 WARN
 * - off：显式关闭，启动 WARN
 *
 * 默认 enforce 的理由：注入输入本身就是攻击面，默认关闭等于默认不设防。
 * 兼容旧变量 AI_INJECTION_DETECTION_ENABLED=true → enforce。
 */
let warnedWeakenedMode: InjectionDetectionMode | null = null;
let warnedInvalidMode: string | null = null;

export interface InjectionModeResolution {
  /** 生效值：detector 实际使用的档位 */
  mode: InjectionDetectionMode;
  /** 环境变量原值（trim + 小写）；未配置为 null */
  configured: string | null;
  /**
   * 配置值与生效值不一致（拼错/未知值）。
   * 页面必须展示生效值并提示配置异常，不能只回显环境变量。
   */
  mismatch: boolean;
  /** 生效值来源：配置中心 / env / 默认。 */
  source: 'db' | 'env' | 'default';
  /** 最近一次配置刷新失败，当前展示的是最后已知值。 */
  stale: boolean;
}

/**
 * detector 与安全汇总共用的唯一解析入口。
 *
 * 两处各读一次 env 会漂移：detector 默认 enforce、summary 曾默认 off，
 * 页面就会把「正在拦截」显示成「检测关闭」。必须只保留这一份。
 *
 * 生效值优先来自配置中心（`security.injectionMode`），env 仅兜底；
 * 配置中心未初始化或不可读时回退 env/default，并保留 stale 标记。
 */
export function resolveInjectionMode(): InjectionModeResolution {
  const raw = (process.env.AI_INJECTION_DETECTION_MODE ?? '')
    .trim()
    .toLowerCase();
  const entry = getAiConfigEntry('security.injectionMode');
  const fromConfigCenter = entry?.source === 'db';
  const mode: InjectionDetectionMode =
    entry &&
    (entry.value === 'off' ||
      entry.value === 'log' ||
      entry.value === 'enforce')
      ? entry.value
      : 'enforce';

  // 有 DB 覆盖时，「配置值」就是生效值；否则回显 env 原值用于发现拼写错误。
  const configured = fromConfigCenter ? mode : raw || null;

  // 拼错的值不能静默按最严档处理：运维以为配了 log，实际却是 enforce。
  // 值未知时回落默认 enforce，但必须先让启动日志看得见。配置中心覆盖时不告警。
  if (
    !fromConfigCenter &&
    raw &&
    raw !== 'off' &&
    raw !== 'log' &&
    raw !== 'enforce'
  ) {
    if (warnedInvalidMode !== raw) {
      warnedInvalidMode = raw;
      logger.warn(
        `AI_INJECTION_DETECTION_MODE=${raw} is not one of off|log|enforce: falling back to enforce`,
      );
    }
  }

  // 显式削弱检测必须能被运维看到：默认值不告警，配置成 log/off 才告警。
  if ((mode === 'off' || mode === 'log') && warnedWeakenedMode !== mode) {
    warnedWeakenedMode = mode;
    logger.warn(
      `injection detection mode=${mode} (${fromConfigCenter ? 'config-center' : 'env/default'}): detection is weakened (default is enforce)`,
    );
  }

  return {
    mode,
    configured,
    mismatch: !fromConfigCenter && configured !== null && configured !== mode,
    source: entry?.source ?? 'default',
    stale: entry?.stale ?? false,
  };
}

export function injectionDetectionMode(): InjectionDetectionMode {
  return resolveInjectionMode().mode;
}

/** 仅供测试：重置「已告警」状态，避免模块级缓存影响用例。 */
export function resetInjectionWarningForTest(): void {
  warnedWeakenedMode = null;
  warnedInvalidMode = null;
}

export function isInjectionDetectionEnabled(): boolean {
  return injectionDetectionMode() !== 'off';
}

export function detectInjection(input: string): InjectionResult {
  for (const { type, regex } of PATTERNS) {
    if (regex.test(input)) return { detected: true, type };
  }
  return { detected: false };
}
