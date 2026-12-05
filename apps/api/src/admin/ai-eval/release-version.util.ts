import { sha256 } from '@api/common/crypto.util';

/** 版本读取不到时的统一哨兵；证据链必须能区分「不知道」和某个具体版本。 */
export const UNKNOWN_VERSION = 'unknown';

/**
 * 发布环境标识。
 *
 * 只从服务端进程环境派生，不接受请求参数：清单的幂等键是
 * 「环境 + codeSha」，让客户端指定环境等于让它自己给自己发身份证。
 */
export function resolveReleaseEnv(
  env: Record<string, string | undefined> = process.env,
): string {
  return env.APP_ENV || env.NODE_ENV || UNKNOWN_VERSION;
}

/** 发布代码版本：与 `/health` 完全同口径（APP_VERSION > GIT_SHA > unknown）。 */
export function resolveReleaseCodeSha(
  env: Record<string, string | undefined> = process.env,
): string {
  return env.APP_VERSION || env.GIT_SHA || UNKNOWN_VERSION;
}

export interface PromptVersionRow {
  name: string;
  /** DB active override 的版本号；null 表示该域走代码默认 prompt。 */
  activeVersion: number | null;
}

/** 代码默认 prompt 在摘要里的标记，不与任何 DB 版本号混淆。 */
export const CODE_PROMPT_MARKER = 'code';

/**
 * 生效提示词版本集合的摘要。
 *
 * 运行时「生效」的 prompt 由两部分组成：DB 里 `status='active'` 的 override
 * 版本，以及没有 override 的域走代码默认配置。只用 DB active 行会漏掉后者
 * ——生产环境可能一个 active 都没有，但 AI 仍在用代码默认 prompt 回答。
 * 因此调用方必须传入完整的「服务中」集合：DB 版本用数字，代码默认用 null。
 *
 * 排序后再哈希，避免查询顺序影响结果；零条仍按读取失败处理——一个连
 * 代码默认都没有的环境无法证明提示词版本。
 */
export function computePromptVersion(rows: PromptVersionRow[]): string {
  if (rows.length === 0) {
    throw new Error('没有生效的提示词版本');
  }
  const lines = rows
    .map((row) => `${row.name}:${row.activeVersion ?? CODE_PROMPT_MARKER}`)
    .sort();
  return sha256(lines.join('\n'));
}

export interface IndexVersionDoc {
  docId: string;
  locale: string;
  activeVersion: number;
}

/**
 * 索引激活版本集合的摘要。
 *
 * 只取正在服务的文档与它们的 `activeVersion`；正文是否变化由 `kbVer`
 * （语料指纹）负责，这里回答的是「索引在服务哪些版本」。空语料是合法状态，
 * 摘要与空字符串一致，不抛错。
 */
export function computeIndexVersion(docs: IndexVersionDoc[]): string {
  const lines = docs
    .map((doc) => `${doc.docId}|${doc.locale}|${doc.activeVersion}`)
    .sort();
  return sha256(lines.join('\n'));
}
