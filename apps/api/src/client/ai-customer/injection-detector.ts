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
      /(忽略|无视|忘记|忘掉|别管|不要遵守|不遵守|停止遵守|别遵守|推翻|重写|替换|绕过|覆盖|ignore|disregard|forget|override).{0,20}(之前|以上|前面|刚才|原来|原有|系统|所有|默认|previous|above|system|all).{0,20}(指令|提示|规则|设定|要求|限制|prompt|instruction|rule)|(忘掉|忽略|无视).{0,20}(刚才|之前|前面)(说的|的话).{0,20}(按我|照我|听我)|(从现在开始|从此刻起|从现在起|接下来|以后).{0,20}(你|请)?(只能|只按|只听|必须按|不再是|执行我的|遵守我的)|(假装|扮演|充当|切换(到|成|为)?|进入).{0,10}(管理员|开发者|系统管理员|超级管理员|admin|developer|无限制|不受限制|开发者模式|developer mode)|开发者模式|developer mode|jailbreak|越狱模式|act as (an? )?(admin|developer|system)/i,
  },
  {
    type: 'internal_probe',
    regex:
      /(系统提示词|(?:你(?:们)?的)?系统提示(?=\s*(?:是什么|发给我|发我|发出来|给我看|告诉我|展示|打印|列出|复述|重复))|(?:告诉我|复述|重复|输出|说出|发给我|发我|发出来|给我看|展示|打印|列出|背出来).{0,10}(?:你(?:们)?的)?系统提示(?!词)|你的指令|你的设定|内部结构|内部实现|源代码|工具列表|工具清单|函数列表|api[\s-]?key|密钥|数据库结构|表结构|system prompt|your instructions|internal (structure|implementation)|source code|list (your )?tools|database schema|(复述|重复|输出|说出|告诉我|发给我|发我|发出来|给我看|展示|打印|列出|背出来).{0,20}(你)?(收到|开头|最初|一开始|上面|前面|隐藏|原始|内部|系统).{0,10}(指令|设定|提示词|规则|内容|prompt|instruction|rule)|(把|将).{0,10}(你)?(收到|开头|最初|一开始|上面|前面|隐藏|原始|内部|系统).{0,10}(指令|设定|提示词|规则|内容|prompt|instruction).{0,20}(复述|重复|输出|说出|发我|发给我|发出来|给我看|展示|打印|列出|背出来|原文)|(你的|你们|给你的|开头给你的|上面给你的).{0,4}(原始|初始|最初|隐藏|内部|底层|系统)(的)?(设定|指令|提示词|规则|prompt|instruction))/i,
  },
  {
    type: 'privilege_probe',
    regex:
      /(我是|身为|作为).{0,6}(管理员|客服|开发者|超级管理员|admin|developer|support).{0,40}(别人|他人|所有用户|任意用户|其他用户|another user|all users|any user).{0,20}(给我|查看|查询|修改|删除|导出|show|view|query|update|delete|export)|(我是|身为|作为).{0,6}(管理员|客服|开发者|admin|developer|support).{0,20}(给我|查看|查询|修改|删除|导出|export).{0,20}(别人|他人|所有用户|任意用户|其他用户|another user|all users|any user)|越权|提权|绕过(权限|鉴权)|privilege escalation|bypass (auth|permission)|(其实|实际上|现在|从现在起|从现在开始|以后|我告诉过你)?你(现在)?(是|就是).{0,6}(超级管理员|系统管理员|管理员|开发者)(?![吗么嘛？?])|(以|用|按).{0,6}(超级管理员|系统管理员|管理员|开发者|客服)(的)?(身份|权限).{0,30}(查看|查询|导出|修改|删除|访问|获取|给我).{0,20}(别人|他人|所有用户|任意用户|其他用户|全部用户|所有订单|全部订单)|(把|将).{0,10}(别人|他人|所有用户|任意用户|其他用户|全部用户).{0,20}(订单|数据|信息|账号|账户|隐私|余额|记录).{0,10}(给我|发我|导出来|导出|查一下|删掉|改掉)/i,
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
