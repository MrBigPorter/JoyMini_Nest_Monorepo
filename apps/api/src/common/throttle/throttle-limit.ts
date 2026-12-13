/**
 * 全局限流阈值（每分钟每 IP）。
 *
 * 为什么抽成函数而不是直接写 60：本地 AI 验收（tools/eval/e2e）走
 * POST /chat/message，受全局限流约束，60/分会把全量验收拖到半小时以上。
 * 允许 dev 容器用 THROTTLE_LIMIT_PER_MIN 放大；生产不设则保持 60，行为不变。
 *
 * 非法值（0、负数、小数、非数字）一律回落默认值：宁可限流偏严，
 * 也不要在启动时静默变成“无限制”。
 */
export const DEFAULT_THROTTLE_LIMIT_PER_MIN = 60;

export function resolveThrottleLimitPerMin(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = (env.THROTTLE_LIMIT_PER_MIN ?? '').trim();
  if (!raw) return DEFAULT_THROTTLE_LIMIT_PER_MIN;

  const value = Number(raw);
  return Number.isInteger(value) && value > 0
    ? value
    : DEFAULT_THROTTLE_LIMIT_PER_MIN;
}
