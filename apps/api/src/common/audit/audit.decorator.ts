import { SetMetadata } from '@nestjs/common';

/** 审计失败策略：普通操作 fail-open，高风险操作必须显式 `recordTx` fail-closed。 */
export type AuditRisk = 'normal' | 'high';

export interface AuditMetadata {
  /** 业务模块，取 `@lucky/shared` 的 `AUDIT_MODULE`。 */
  module: string;
  /** 动作，取 `@lucky/shared` 的 `AUDIT_ACTION`。 */
  action: string;
  /** 目标字段名：依次从 route params、body、query 中查找。 */
  targetParam?: string;
  /** 原因字段名，取法与 targetParam 相同；用于显式审计的 reason。 */
  reasonParam?: string;
  /** 变更前状态字段名。 */
  fromParam?: string;
  /** 变更后状态字段名。 */
  toParam?: string;
  /** high 表示必须由 service 显式写审计；拦截器只做兜底并告警。 */
  risk?: AuditRisk;
}

export const AUDIT_METADATA_KEY = 'ai-ops:audit';

/**
 * 声明一个写接口需要审计。
 *
 * 服务层若已显式调用 `AuditLogService.record/recordTx`，拦截器不会重复写；
 * 否则拦截器在 handler 成功后补一条基线记录。只读接口不要标注。
 */
export function Audit(metadata: AuditMetadata): MethodDecorator {
  return SetMetadata(AUDIT_METADATA_KEY, metadata);
}
