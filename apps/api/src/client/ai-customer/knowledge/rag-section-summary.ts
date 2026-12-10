/**
 * 章节摘要的工具函数。
 *
 * 摘要有两个来源：
 *   1. LLM 批量生成（入库 job 内，一次调用覆盖该文档全部 section）；
 *   2. extractive 兜底——模型失败、解析失败、单节为空时使用。
 *
 * 兜底必须是纯函数：离线可测、无网络、无随机性，保证同一 section 每次
 * 生成的摘要一致，summaryHash 才不会因为兜底而抖动。
 */

export interface ExtractiveSummaryInput {
  /** 章节路径（H1 > H2 > H3），用于给摘要一个上下文前缀 */
  headingPath?: string | null;
  /** 章节正文（不含标题行） */
  content: string;
  /** 摘要字符上限，默认 300 */
  maxChars?: number;
}

const DEFAULT_MAX_CHARS = 300;

/** 列表项：`- foo` / `* foo` / `1. foo` */
const LIST_ITEM_RE = /^(?:[-*+]|\d+\.)\s+(.*)$/;

/** Markdown 表格的分隔行：`| --- | :---: |` */
const TABLE_SEPARATOR_RE = /^\|?[\s:|-]+\|?$/;

function normalizeLines(content: string): string[] {
  return content.replace(/\r\n?/g, '\n').split('\n');
}

/** 把一个表格行转成可读文本：`| a | b |` → `a / b` */
function tableRowText(line: string): string {
  return line
    .replace(/^\s*\|/, '')
    .replace(/\|\s*$/, '')
    .split('|')
    .map((cell) => cell.trim())
    .filter(Boolean)
    .join(' / ');
}

/** 截断到上限，尽量不切在半个词上（拉丁词按空格回退，CJK 直接切）。 */
export function truncateSummary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(' ');
  const candidate = lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${candidate.trimEnd()}…`;
}

/**
 * 生成 extractive 摘要：
 *   headingPath + 首段；首块是表格时取表头 + 首行数据，是列表时取首项。
 *
 * 空正文且无 headingPath 时返回空串——调用方据此跳过写入，不要写空摘要。
 */
export function buildExtractiveSummary(
  input: ExtractiveSummaryInput,
): string {
  const maxChars = input.maxChars ?? DEFAULT_MAX_CHARS;
  const headingPath = input.headingPath?.trim() ?? '';
  const lines = normalizeLines(input.content ?? '');

  let body = '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    // 章节正文理论上不含标题行；防御性跳过，避免摘要以 "#" 开头
    if (/^#{1,6}\s/.test(line)) continue;

    if (line.startsWith('|')) {
      // 表格：表头 + 第一条数据行（跳过 |---| 分隔行）
      const rows: string[] = [];
      for (let j = i; j < lines.length; j += 1) {
        const row = lines[j].trim();
        if (!row.startsWith('|')) break;
        if (TABLE_SEPARATOR_RE.test(row)) continue;
        rows.push(tableRowText(row));
        if (rows.length === 2) break;
      }
      body = rows.join('；');
      break;
    }

    const listMatch = line.match(LIST_ITEM_RE);
    if (listMatch) {
      body = listMatch[1].trim();
      break;
    }

    // 普通段落：把连续的非空、非标题行并成一段，保留完整首段语义
    const paragraph: string[] = [line];
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j].trim();
      if (!next || /^#{1,6}\s/.test(next) || next.startsWith('|')) break;
      if (LIST_ITEM_RE.test(next)) break;
      paragraph.push(next);
      // 首段再长也没有摘要价值，提前停
      if (paragraph.join(' ').length >= maxChars) break;
    }
    body = paragraph.join(' ');
    break;
  }

  const joined = headingPath && body ? `${headingPath}：${body}` : headingPath || body;
  return truncateSummary(joined, maxChars);
}
