/**
 * 管理端 AI 治理审计的 module/action 常量。
 *
 * 前后端共用：后端写入、前端筛选项与标签都从这里取值，避免字符串漂移。
 * 新增 module 时保留旧值不变，历史记录仍可查询；页面遇到未登记的
 * module/action 时回退显示原始值，不隐藏记录。
 */

/** 治理审计模块。值同时是数据库 `admin_operation_logs.module`。 */
export const AUDIT_MODULE = {
  // 既有模块：值保持不变，兼容历史数据与既有查询。
  CLUSTERS: "ai-ops-clusters",
  ALERTS: "ai-ops-alerts",
  EVAL: "ai-eval",
  PROMPT: "ai-prompt",
  KNOWLEDGE: "knowledge-base",
  FLOWS: "ai-flows",
  QUEUES: "ai-queues",
  MEMORY: "ai-memory",
  // 本 change 新增覆盖。
  KB_CANDIDATES: "ai-kb-candidates",
  INTENT_EXAMPLES: "ai-intent-examples",
  SUPPORT_CHAT: "ai-support-chat",
  SUPPORT_CHANNEL: "ai-support-channel",
  FEEDBACK: "ai-feedback",
  SECURITY: "ai-security",
  AI_CONFIG: "ai-config",
} as const;

/** 治理审计动作。同一动作值可被多个 module 复用，由 module+action 共同定位。 */
export const AUDIT_ACTION = {
  // 既有动作：值保持不变。
  CLUSTER_UPDATE_STATUS: "update-status",
  CLUSTER_ASSIGN_OWNER: "assign-owner",
  CLUSTER_SET_FIX_TYPE: "set-fix-type",
  CLUSTER_CREATE_REGRESSION: "create-regression",
  CLUSTER_RUN_ANALYSIS: "run-analysis",
  ALERT_ACK: "ack",
  EVAL_PROMOTE: "promote",
  EVAL_CANCEL: "cancel",
  EVAL_SET_RELEASE_GATE_MODE: "set-release-gate-mode",
  PROMPT_ACTIVATE: "activate",
  PROMPT_ROLLBACK: "rollback",
  // 知识库
  KNOWLEDGE_CREATE: "create",
  KNOWLEDGE_UPDATE: "update",
  KNOWLEDGE_DELETE: "delete",
  KNOWLEDGE_PURGE: "purge",
  KNOWLEDGE_RESTORE: "restore",
  KNOWLEDGE_UPLOAD: "upload",
  KNOWLEDGE_REINDEX: "reindex",
  KNOWLEDGE_ROLLBACK: "rollback",
  KNOWLEDGE_UPDATE_CONTENT: "update-content",
  KNOWLEDGE_PROCESS: "process",
  // KB 候选
  KB_CANDIDATE_REVIEW: "review",
  KB_CANDIDATE_BATCH_APPROVE: "batch-approve",
  KB_CANDIDATE_BATCH_REVIEW: "batch-review",
  KB_CANDIDATE_ROLLBACK: "rollback-keyword",
  KB_CANDIDATE_UNDO_APPROVE: "undo-approve",
  KB_CANDIDATE_REOPEN: "reopen",
  KB_CANDIDATE_GENERATE: "generate",
  // 意图示例
  INTENT_CREATE: "create",
  INTENT_REPLACE: "replace",
  INTENT_APPEND: "append",
  INTENT_REINDEX: "reindex",
  INTENT_ROLLBACK: "rollback",
  // 客服
  SUPPORT_CLAIM: "claim",
  SUPPORT_CLOSE: "close",
  SUPPORT_REOPEN: "reopen",
  SUPPORT_REPLY: "reply",
  SUPPORT_RECALL: "recall",
  SUPPORT_TRANSFER: "transfer",
  SUPPORT_CHANNEL_CREATE: "create",
  SUPPORT_CHANNEL_UPDATE: "update",
  SUPPORT_CHANNEL_TOGGLE: "toggle",
  // 反馈
  FEEDBACK_CREATE: "create",
  FEEDBACK_REGRESSION_CASE: "create-regression-case",
  FEEDBACK_TRIAGE: "triage",
  FEEDBACK_BATCH_EXCLUDE: "batch-exclude",
  // 安全
  SECURITY_TRIAGE: "triage",
  SECURITY_RULE_TOGGLE: "rule-toggle",
  // 配置中心
  CONFIG_UPDATE: "config-update",
  CONFIG_ROLLBACK: "config-rollback",
  CONFIG_RESET: "config-reset",
  // 评测/标注
  EVAL_DATASET_CREATE: "dataset-create",
  EVAL_DATASET_UPDATE: "dataset-update",
  EVAL_DATASET_DELETE: "dataset-delete",
  EVAL_RUN: "run",
  ANNOTATION_SAVE: "annotation-save",
  // Prompt 其余动作
  PROMPT_CREATE: "create",
  PROMPT_UPDATE: "update",
  PROMPT_DELETE: "delete",
  PROMPT_SYNC: "sync",
  // Flow
  FLOW_REGISTER: "register-definition",
  FLOW_BIND: "bind",
  FLOW_SWITCH: "switch",
  FLOW_ROLLBACK: "rollback",
  // 队列
  QUEUE_CLEAN: "clean",
  QUEUE_REPLAY: "replay",
  QUEUE_PAUSE: "pause",
  QUEUE_RESUME: "resume",
  QUEUE_RETRY: "retry",
  // 记忆
  MEMORY_DELETE: "delete",
  MEMORY_RESTORE: "restore",
  MEMORY_PURGE: "purge",
  MEMORY_CLEAR: "clear",
} as const;

export type AuditModuleValue = (typeof AUDIT_MODULE)[keyof typeof AUDIT_MODULE];
export type AuditActionValue = (typeof AUDIT_ACTION)[keyof typeof AUDIT_ACTION];

/** 页面展示用中文名；查不到时由前端回退显示原始值。 */
export const AUDIT_MODULE_LABEL: Record<string, string> = {
  [AUDIT_MODULE.CLUSTERS]: "问题簇",
  [AUDIT_MODULE.ALERTS]: "告警",
  [AUDIT_MODULE.EVAL]: "评测",
  [AUDIT_MODULE.PROMPT]: "Prompt",
  [AUDIT_MODULE.KNOWLEDGE]: "知识库",
  [AUDIT_MODULE.FLOWS]: "流程",
  [AUDIT_MODULE.QUEUES]: "队列",
  [AUDIT_MODULE.MEMORY]: "记忆",
  [AUDIT_MODULE.KB_CANDIDATES]: "KB 候选",
  [AUDIT_MODULE.INTENT_EXAMPLES]: "意图示例",
  [AUDIT_MODULE.SUPPORT_CHAT]: "客服会话",
  [AUDIT_MODULE.SUPPORT_CHANNEL]: "客服渠道",
  [AUDIT_MODULE.FEEDBACK]: "反馈",
  [AUDIT_MODULE.SECURITY]: "安全",
  [AUDIT_MODULE.AI_CONFIG]: "配置中心",
};

/** 动作展示用中文名；同名动作按 module 覆盖时由页面优先精确匹配。 */
export const AUDIT_ACTION_LABEL: Record<string, string> = {
  "update-status": "更新状态",
  "assign-owner": "分配负责人",
  "set-fix-type": "设置修复类型",
  "create-regression": "创建回归用例",
  "run-analysis": "触发问题分析",
  ack: "确认告警",
  promote: "设为基线",
  cancel: "取消",
  "set-release-gate-mode": "设置发布门禁",
  activate: "激活",
  rollback: "回滚",
  create: "创建",
  update: "更新",
  delete: "删除",
  restore: "恢复",
  upload: "上传",
  reindex: "重建索引",
  "update-content": "修改正文",
  process: "触发处理",
  review: "审核",
  "batch-approve": "批量批准",
  "batch-review": "批量处理",
  "rollback-keyword": "撤销关键词",
  "undo-approve": "撤销批准",
  generate: "生成",
  replace: "替换",
  append: "追加",
  claim: "认领",
  close: "关闭",
  reopen: "重开",
  reply: "回复",
  recall: "撤回",
  transfer: "转人工",
  toggle: "启停",
  triage: "分诊",
  "create-regression-case": "沉淀回归用例",
  "batch-exclude": "批量排除",
  "rule-toggle": "规则启停",
  "dataset-create": "创建数据集",
  "dataset-update": "更新数据集",
  "dataset-delete": "删除数据集",
  run: "运行",
  "annotation-save": "保存标注",
  sync: "同步",
  "register-definition": "登记流程定义",
  bind: "绑定",
  switch: "切换",
  clean: "清理",
  replay: "重放",
  pause: "暂停",
  resume: "恢复",
  retry: "重试",
  purge: "永久删除",
  clear: "清空",
  "config-update": "修改配置",
  "config-rollback": "回滚配置",
  "config-reset": "恢复默认配置",
};
