/** 治理审计的模块/动作常量，避免各调用点散落字符串。 */
export const AUDIT_MODULE = {
  CLUSTERS: 'ai-ops-clusters',
  ALERTS: 'ai-ops-alerts',
  EVAL: 'ai-eval',
  PROMPT: 'ai-prompt',
} as const;

export const AUDIT_ACTION = {
  CLUSTER_UPDATE_STATUS: 'update-status',
  CLUSTER_ASSIGN_OWNER: 'assign-owner',
  CLUSTER_SET_FIX_TYPE: 'set-fix-type',
  CLUSTER_CREATE_REGRESSION: 'create-regression',
  ALERT_ACK: 'ack',
  EVAL_PROMOTE: 'promote',
  EVAL_CANCEL: 'cancel',
  EVAL_SET_RELEASE_GATE_MODE: 'set-release-gate-mode',
  PROMPT_ACTIVATE: 'activate',
  PROMPT_ROLLBACK: 'rollback',
} as const;

export const AUDIT_WRITE_FAILURES_TOTAL = 'ai_audit_write_failures_total';
