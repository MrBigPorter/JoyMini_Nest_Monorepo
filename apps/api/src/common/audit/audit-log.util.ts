/** 序列化进 `AdminOperationLog.details` 的结构。 */
export interface AuditDetails {
  target?: string;
  from?: string | number | null;
  to?: string | number | null;
  reason?: string | null;
  role?: string | null;
  actorId?: string | null;
}

export interface ParsedAuditDetails {
  details: AuditDetails | null;
  raw: string;
}

/** 去掉 undefined 字段后序列化；null 保留，表示「明确无值」。 */
export function serializeAuditDetails(details: AuditDetails): string {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    if (value !== undefined) cleaned[key] = value;
  }
  return JSON.stringify(cleaned);
}

/**
 * 解析 details。解析失败或结构不是对象时返回 null details，
 * 同时保留原文，调用方展示时不丢记录。
 */
export function parseAuditDetails(
  raw: string | null | undefined,
): ParsedAuditDetails | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { details: null, raw };
    }
    return { details: parsed as AuditDetails, raw };
  } catch {
    return { details: null, raw };
  }
}
