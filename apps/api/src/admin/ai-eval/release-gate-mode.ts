/**
 * 发布门禁模式（release gate mode）。
 *
 * 这是「证据不通过时要不要阻断部署」的应用侧开关，与 `AiEvalRun.gateMode`
 * （依据门禁 off/shadow/enforce）不是同一个概念，接口字段统一叫
 * `releaseGateMode`，避免混用。
 */
export const RELEASE_GATE_MODE_CONFIG_KEY = 'ai.eval.release_gate_mode';

export const RELEASE_GATE_MODES = ['advisory', 'enforce'] as const;

export type ReleaseGateMode = (typeof RELEASE_GATE_MODES)[number];

/** 缺失、非法或读取失败时一律按 advisory：宁可不阻断，也不能误阻断。 */
export const DEFAULT_RELEASE_GATE_MODE: ReleaseGateMode = 'advisory';

export function isReleaseGateMode(value: unknown): value is ReleaseGateMode {
  return (
    typeof value === 'string' &&
    (RELEASE_GATE_MODES as readonly string[]).includes(value)
  );
}

/** 解析 SystemConfig 原始值；非法或缺失返回 null，由调用方回落默认。 */
export function parseReleaseGateMode(value: unknown): ReleaseGateMode | null {
  return isReleaseGateMode(value) ? value : null;
}
