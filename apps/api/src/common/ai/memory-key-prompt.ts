import type { MemoryKeyDef } from './memory-key-schema';

/**
 * 生成长期记忆键字典段落，追加到抽取 system prompt 之后。
 *
 * 抽取器与管理端 preview 共用同一份文本，保证「管理员看到的规则」与
 * 「模型真正收到的规则」不会漂移。
 *
 * 空数组表示自由抽取：不输出字典段，模型仍受既有业务键/敏感值禁令约束。
 * 停用键不进入字典，避免模型继续抽取准备治理掉的键。
 */
export function buildMemoryKeyPrompt(
  schema: readonly MemoryKeyDef[],
): string {
  const extractable = schema.filter((def) => def.enabled);
  if (extractable.length === 0) return '';

  const keyLines = extractable.map((def) => {
    const hasExamples = def.examples.length > 0;
    // 说明常以「。」结尾；有示例时先去掉句末标点再接「；例：」，避免「。；」。
    const description = hasExamples
      ? def.description.replace(/[。；;，,]+$/, '')
      : def.description;
    const examples = hasExamples ? `；例：${def.examples.join(' / ')}` : '';
    return `- ${def.kind}.${def.key}（${def.label}）：${description}${examples}`;
  });

  return [
    '可抽取的长期记忆键（只能使用下列 kind.key，未列出的键不要输出）：',
    ...keyLines,
    '同一语义必须复用同一个 kind.key；kind 必须与上方登记的一致。',
  ].join('\n');
}
