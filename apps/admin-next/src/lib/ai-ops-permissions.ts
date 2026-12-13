import { useAuthStore } from '@/store/useAuthStore';

/** AI Ops 前端角色判断；后端 RolesGuard 仍是最终边界。 */
export function useAiOpsRole(): string {
  return useAuthStore((s) => s.userInfo?.role ?? 'viewer');
}

export function canManageQueues(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

export function canManageFlows(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

export function canReadMemory(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

export function canDeleteMemory(role: string): boolean {
  return role === 'SUPER_ADMIN';
}

export function canReadContext(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

export function canAnnotate(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

export function canReadEvalReports(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

export function canTriageFeedback(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

export function canTriageSecurity(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

/** 知识库写入口（上传/新建/编辑/重建/删除）；VIEWER 只读。 */
export function canManageKnowledge(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

/** 候选审核台：列表只读 VIEWER 也可（页面按角色禁用动作）。 */
export function canReviewKbCandidates(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

/** 意图域管理（含 DOMAIN_DESCRIPTION 候选生效）仅 SUPER_ADMIN。 */
export function canManageIntentDomains(role: string): boolean {
  return role === 'SUPER_ADMIN';
}

/** Prompt 写操作（创建/编辑/版本/激活）；后端允许 ADMIN/EDITOR。 */
export function canManagePrompts(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN' || role === 'EDITOR';
}

/** 意图例句写操作（新建/编辑/重建索引）；VIEWER 只读。 */
export function canManageIntentExamples(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

/** 客服渠道写操作（新建/编辑/启停）；VIEWER 只读。 */
export function canManageSupportChannels(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

/** 评测配置写入口（evaluator/规则/用例）：VIEWER 只读，后端最终判定。 */
export function canManageEvalConfig(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

/** 发布门禁切换：后端仅 ADMIN/SUPER_ADMIN。 */
export function canSwitchReleaseGate(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

/**
 * 配置中心写入口：ADMIN 及以上；危险项（minRole=SUPER_ADMIN）再单独校验。
 * 读不受限，VIEWER/EDITOR 也能看配置当前值。
 */
export function canManageAiConfig(role: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

/** 单个配置项是否可写：角色 ≥ 后端声明的 minRole。 */
export function canWriteAiConfigKey(
  role: string,
  minRole: 'ADMIN' | 'SUPER_ADMIN',
): boolean {
  return minRole === 'SUPER_ADMIN'
    ? role === 'SUPER_ADMIN'
    : canManageAiConfig(role);
}
