/**
 * 治理审计 module/action 展示名。
 *
 * 与后端 `@lucky/shared` 的 AUDIT_MODULE/AUDIT_ACTION 保持同值；admin-next
 * 不直接依赖 shared 包（其入口依赖 node:crypto，浏览器侧要 shim），
 * 因此这里保留一份只含展示文案的映射。
 *
 * 未登记的 module/action 一律回退原始值，不隐藏记录。
 */

export const AUDIT_MODULE_LABELS: Record<string, string> = {
  'ai-ops-clusters': '问题簇',
  'ai-ops-alerts': '告警',
  'ai-eval': '评测',
  'ai-prompt': 'Prompt',
  'knowledge-base': '知识库',
  'ai-flows': '流程',
  'ai-queues': '队列',
  'ai-memory': '记忆',
  'ai-kb-candidates': 'KB 候选',
  'ai-intent-examples': '意图示例',
  'ai-support-chat': '客服会话',
  'ai-support-channel': '客服渠道',
  'ai-feedback': '反馈',
  'ai-security': '安全',
  'ai-config': '配置中心',
};

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  'update-status': '更新状态',
  'assign-owner': '分配负责人',
  'set-fix-type': '设置修复类型',
  'create-regression': '创建回归用例',
  'run-analysis': '触发问题分析',
  ack: '确认告警',
  promote: '设为基线',
  cancel: '取消',
  'set-release-gate-mode': '设置发布门禁',
  activate: '激活',
  rollback: '回滚',
  create: '创建',
  update: '更新',
  delete: '删除',
  restore: '恢复',
  upload: '上传',
  reindex: '重建索引',
  'update-content': '修改正文',
  process: '触发处理',
  review: '审核',
  'batch-approve': '批量批准',
  'batch-review': '批量处理',
  'rollback-keyword': '撤销关键词',
  generate: '生成',
  replace: '替换',
  append: '追加',
  claim: '认领',
  close: '关闭',
  reopen: '重开',
  'undo-approve': '撤销批准',
  reply: '回复',
  recall: '撤回',
  transfer: '转人工',
  toggle: '启停',
  triage: '分诊',
  'create-regression-case': '沉淀回归用例',
  'batch-exclude': '批量排除',
  'rule-toggle': '规则启停',
  'config-update': '修改配置',
  'config-rollback': '回滚配置',
  'config-reset': '恢复默认',
  clear: '清空',
  'dataset-create': '创建数据集',
  'dataset-update': '更新数据集',
  'dataset-delete': '删除数据集',
  run: '运行',
  'annotation-save': '保存标注',
  sync: '同步',
  'register-definition': '登记流程定义',
  bind: '绑定',
  switch: '切换',
  clean: '清理',
  replay: '重放',
  pause: '暂停',
  resume: '恢复',
  retry: '重试',
  purge: '永久删除',
  // flow-binding 审计使用大写动作值。
  BIND: '绑定',
  SWITCH: '切换',
  ROLLBACK_DEFINITION: '回滚定义',
  ROLLBACK_STATE: '回滚状态',
};

/** 已登记 module 的下拉选项（含值即展示名）。 */
export const AUDIT_MODULE_OPTIONS = Object.entries(AUDIT_MODULE_LABELS).map(
  ([value, label]) => ({ value, label }),
);

export function auditModuleLabel(value: string | null | undefined): string {
  if (!value) return '—';
  return AUDIT_MODULE_LABELS[value] ?? value;
}

export function auditActionLabel(value: string | null | undefined): string {
  if (!value) return '—';
  return AUDIT_ACTION_LABELS[value] ?? value;
}
