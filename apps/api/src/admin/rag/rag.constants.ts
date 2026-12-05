/**
 * 知识库（RAG）业务常量
 *
 * 注意：这里只放业务规则常量，不放环境相关配置。
 * 保留期固定 30 天，不通过 env 覆盖，避免不同环境出现不一致的回收站语义。
 */

/**
 * 已删除文档的保留天数。
 *
 * 删除只写 `deletedAt`，超过保留期的文档由每日清理任务物理删除；
 * 期间可以通过恢复接口找回（目标版本取最后已激活的版本）。
 */
export const RAG_DELETED_RETENTION_DAYS = 30;

/** 回收站清理单批处理篇数，控制单次事务与 Meili 调用压力 */
export const RAG_DELETED_PURGE_BATCH_SIZE = 100;
