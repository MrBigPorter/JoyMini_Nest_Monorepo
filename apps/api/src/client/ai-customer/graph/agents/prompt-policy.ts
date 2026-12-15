/**
 * Prompt 结构性规则单一来源。
 *
 * 写操作的确认机制由系统实现（写工具调用被截停渲染确认卡），
 * 相关规则只在运行时注入，不写进各域 prompt / DB 配置版本。
 * 工具描述与可编辑文本不得再声明与之矛盾的「先预览再确认」流程。
 */

export interface RuntimeToolInfo {
  name: string;
  description?: string;
  /** 来自 ToolRegistry 的 capability.kind；未注册工具按 write 处理（fail-closed） */
  kind?: 'read' | 'write' | 'internal';
}

export const WRITE_OPERATION_POLICY_HEADER = '## Write Operations (System-Enforced)';

export function buildWriteOperationPolicy(tools: RuntimeToolInfo[]): string {
  const writeTools = tools
    .filter((tool) => tool.kind === 'write' || tool.kind === undefined)
    .map((tool) => `\`${tool.name}\``);
  if (writeTools.length === 0) return '';

  return `${WRITE_OPERATION_POLICY_HEADER}
- The write tools ${writeTools.join(', ')} are intercepted by the system: calling one only prepares a confirmation card — nothing is created, updated, deleted, or submitted until the user confirms on the card.
- Only call a write tool when the user explicitly requests that action.
- Call the write tool as soon as all required fields are clear. Do NOT ask for a separate textual confirmation and do NOT present a text preview before calling it.
- Do NOT ask for optional fields (such as label or isDefault) unless the user mentioned them; omit them when calling the tool.`;
}

export function formatAvailableTools(tools: RuntimeToolInfo[]): string {
  return tools
    .map(
      (tool, index) =>
        `${index + 1}. **${tool.name}** - ${tool.description ?? ''}`.trim(),
    )
    .join('\n');
}

/**
 * 旧口径 / 矛盾措辞。校验器、组装测试、prompt 一致性测试共用同一份。
 */
export const LEGACY_CONFLICT_PATTERNS: RegExp[] = [
  /two[\s-]?phase/i,
  /preview\s+before\s+confirming/i,
  /only\s+call\s+this\s+on\s+user\s+confirmation/i,
  /ask\s+(?:the\s+user\s+)?for\s+confirmation,\s*then\s+call/i,
  /show\s+(?:a|the)\s+(?:clean\s+)?preview[^.\n]{0,60}confirm/i,
  /call\s+\w+\s+after\s+confirmation/i,
  /Do NOT ask a separate textual confirmation/i,
  /Do NOT ask a separate "Shall I proceed\?" in text/i,
  /the card IS the confirmation/i,
  /let the confirmation card be the confirmation/i,
];

export function findLegacyConflicts(text: string): string[] {
  const hits: string[] = [];
  for (const pattern of LEGACY_CONFLICT_PATTERNS) {
    const match = text.match(pattern);
    if (match) hits.push(match[0]);
  }
  return hits;
}
