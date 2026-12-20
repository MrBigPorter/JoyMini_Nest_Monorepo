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
  // 历史模块：老后台的写操作同样落在同一张审计表里。
  auth: '登录',
  user_management: '用户管理',
  treasure_management: '宝藏管理',
  order_management: '订单管理',
  finance_management: '财务管理',
  marketing_management: '营销管理',
  system_management: '系统管理',
  customer_service: '客服会话（旧）',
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
  'annotation-delete': '删除标注',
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
  // 历史/辅助动作：登录、客服、知识库回归触发等。
  login: '登录',
  test_login: '测试登录',
  logout: '退出登录',
  login_fail: '登录失败',
  approve: '批准',
  reject: '驳回',
  withdraw: '撤回',
  audit_kyc: '审核实名',
  manual_adjust: '人工调整',
  send_notification: '发送通知',
  claim_coupon: '领取优惠券',
  redeem_code: '兑换码兑换',
  draw: '抽奖',
  kb_regression_trigger: '触发知识库回归',
  kb_regression_trigger_failed: '知识库回归失败',
  kb_regression_trigger_finished: '知识库回归完成',
  // flow-binding 审计使用大写动作值。
  BIND: '绑定',
  SWITCH: '切换',
  ROLLBACK_DEFINITION: '回滚定义',
  ROLLBACK_STATE: '回滚状态',
};

/** 流程绑定专属动作：只出现在 flow-binding 审计里，不进操作日志筛选。 */
export const FLOW_ONLY_ACTION_VALUES = new Set([
  'BIND',
  'SWITCH',
  'ROLLBACK_DEFINITION',
  'ROLLBACK_STATE',
]);

/** 操作日志动作下拉的候选值。 */
export const OPERATION_LOG_ACTION_VALUES = Object.keys(
  AUDIT_ACTION_LABELS,
).filter((value) => !FLOW_ONLY_ACTION_VALUES.has(value));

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
