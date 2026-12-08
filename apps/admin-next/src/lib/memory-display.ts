/**
 * 客户记忆值的展示文案。
 *
 * 只翻译确定含义的键值；未知键或未知值一律回退原文，避免误标。
 */

const VALUE_LABELS: Record<string, Record<string, string>> = {
  // 实名状态落库为字符串布尔值。
  kyc_verified: { true: '已实名', false: '未实名' },
  // 语言偏好落库为语言码。
  language: { zh: '中文', en: '英文' },
};

/** 记忆值展示：已知键值翻译，其余原样返回；空值返回空串由调用方兜底。 */
export function formatMemoryValue(
  key: string,
  value: string | null | undefined,
): string {
  if (value === null || value === undefined || value === '') return '';
  const normalized = String(value).trim();
  const labels = VALUE_LABELS[key];
  if (!labels) return String(value);
  return labels[normalized] ?? labels[normalized.toLowerCase()] ?? String(value);
}
