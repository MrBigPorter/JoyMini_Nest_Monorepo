import { Injectable } from '@nestjs/common';

import { estimateTokens } from './rag-token-utils';

// ========== Types ==========

export type SectionBlockKind = 'paragraph' | 'table' | 'code' | 'list';

/** 章节正文中的原子块。表格、代码块、列表不跨块切分。 */
export interface SectionBlock {
  kind: SectionBlockKind;
  /** 块文本（相对 section.content 的切片） */
  text: string;
  /** 在 section.content 内的起始字符偏移（含） */
  start: number;
  /** 在 section.content 内的结束字符偏移（不含） */
  end: number;
}

export interface ParsedSection {
  /** 0-based，文档内连续 */
  sectionIndex: number;
  /** 规范化 headingPath，重复标题追加 #2/#3 */
  sectionKey: string;
  /** 完整标题路径，如 "Platform Rules > Account Suspension" */
  headingPath: string;
  /** 0=无标题 fallback；1=H1 单元；2=H2 单元 */
  headingLevel: number;
  title: string;
  /** 不含 section 标题行的正文（H3 及更深的子标题保留在正文里） */
  content: string;
  blocks: SectionBlock[];
  tokenCount: number;
}

// ========== Block parsing ==========

const FENCE_PATTERN = /^\s{0,3}(`{3,}|~{3,})/;
const TABLE_ROW_PATTERN = /^\s*\|/;
const LIST_ITEM_PATTERN = /^\s*(?:[-*+]|\d+\.)\s+/;
const ATX_HEADING_PATTERN = /^\s{0,3}(#{1,6})\s+(.+?)\s*$/;

function normalizeHeadingTitle(raw: string): string {
  // 去掉 ATX 标题的可选收尾井号：`## Title ##` → `Title`
  return raw.replace(/\s+#+\s*$/, '').trim();
}

/**
 * 把章节正文切成原子块。
 *
 * 偏移全部相对 `content`，供 chunk 的 charStart/charEnd 直接复用。
 * 块边界只按行识别：代码围栏内不做任何切分，表格与列表各自成块。
 */
export function parseSectionBlocks(content: string): SectionBlock[] {
  const lines = content.split('\n');
  const lineStarts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }

  const blocks: SectionBlock[] = [];
  const pushBlock = (kind: SectionBlockKind, from: number, to: number) => {
    const start = lineStarts[from];
    const lastIndex = to - 1;
    const end = lineStarts[lastIndex] + lines[lastIndex].length;
    if (end <= start) return;
    blocks.push({ kind, text: content.slice(start, end), start, end });
  };

  let index = 0;
  while (index < lines.length) {
    const line = lines[index];

    if (line.trim().length === 0) {
      index += 1;
      continue;
    }

    const fence = line.match(FENCE_PATTERN);
    if (fence) {
      const marker = fence[1][0];
      const markerLength = fence[1].length;
      let end = index + 1;
      while (end < lines.length) {
        const closing = lines[end].match(FENCE_PATTERN);
        if (
          closing &&
          closing[1][0] === marker &&
          closing[1].length >= markerLength
        ) {
          end += 1;
          break;
        }
        end += 1;
      }
      pushBlock('code', index, end);
      index = end;
      continue;
    }

    if (TABLE_ROW_PATTERN.test(line)) {
      let end = index + 1;
      while (end < lines.length && TABLE_ROW_PATTERN.test(lines[end])) {
        end += 1;
      }
      pushBlock('table', index, end);
      index = end;
      continue;
    }

    if (LIST_ITEM_PATTERN.test(line)) {
      let end = index + 1;
      while (end < lines.length) {
        const next = lines[end];
        if (next.trim().length === 0) break;
        // 列表项的续行通常有缩进；新列表项也归入同一列表块。
        if (LIST_ITEM_PATTERN.test(next) || /^\s+\S/.test(next)) {
          end += 1;
          continue;
        }
        break;
      }
      pushBlock('list', index, end);
      index = end;
      continue;
    }

    // 普通段落：连续的正文行，遇到空行或特殊块起点为止。
    let end = index + 1;
    while (end < lines.length) {
      const next = lines[end];
      if (
        next.trim().length === 0 ||
        FENCE_PATTERN.test(next) ||
        TABLE_ROW_PATTERN.test(next) ||
        LIST_ITEM_PATTERN.test(next)
      ) {
        break;
      }
      end += 1;
    }
    pushBlock('paragraph', index, end);
    index = end;
  }

  return blocks;
}

// ========== Section parsing ==========

interface RawSection {
  headingLevel: number;
  headingPath: string;
  title: string;
  bodyLines: string[];
}

/** 去掉文档开头 YAML frontmatter（上传路径已剥离，这里兜底 create/update 路径）。 */
function stripFrontmatter(markdown: string): string {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n?/);
  return match ? markdown.slice(match[0].length) : markdown;
}

function normalizeSectionKey(headingPath: string): string {
  return headingPath
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\s*>\s*/g, ' > ')
    .trim();
}

/**
 * 按 ATX 标题把 Markdown 解析成章节。
 *
 * 规则（见 design.md 决策 2/3）：
 * - 代码围栏内的 `#` 不算标题；
 * - section 单元是 H1/H2；H3 及更深标题保留在正文里，不单独成节；
 * - 无任何标题时整篇作为一个 section，headingPath 用文档 title；
 * - 空章节（只有标题、没有正文）丢弃，不留无内容的 section。
 */
export function parseMarkdownSections(
  markdown: string,
  fallbackTitle: string,
): ParsedSection[] {
  const normalized = stripFrontmatter(markdown.replace(/\r\n?/g, '\n'));
  const lines = normalized.split('\n');

  const stack: Array<{ level: number; title: string }> = [];
  const rawSections: RawSection[] = [];
  let current: RawSection | null = null;
  let fenceMarker: string | null = null;

  const headingPathFromStack = (): string =>
    stack.map((item) => item.title).join(' > ');

  const flush = () => {
    if (!current) return;
    const content = current.bodyLines.join('\n').trim();
    if (content.length > 0) {
      rawSections.push(current);
    }
    current = null;
  };

  for (const line of lines) {
    const fence = line.match(FENCE_PATTERN);
    if (fence) {
      const marker = fence[1][0];
      if (fenceMarker === null) {
        fenceMarker = marker;
      } else if (marker === fenceMarker) {
        fenceMarker = null;
      }
    }

    const heading = fenceMarker === null ? line.match(ATX_HEADING_PATTERN) : null;
    if (heading) {
      const level = heading[1].length;
      const title = normalizeHeadingTitle(heading[2]);
      if (!title) continue;

      while (stack.length > 0 && stack[stack.length - 1].level >= level) {
        stack.pop();
      }
      stack.push({ level, title });

      if (level <= 2 || current === null) {
        flush();
        current = {
          headingLevel: level,
          headingPath: headingPathFromStack(),
          title,
          bodyLines: [],
        };
      } else {
        // H3 及更深：保留标题行，作为当前 section 正文的子结构。
        current.bodyLines.push(line);
      }
      continue;
    }

    if (current === null) {
      // 首个标题之前的内容（含无标题文档）进入 fallback section。
      current = {
        headingLevel: 0,
        headingPath: fallbackTitle,
        title: fallbackTitle,
        bodyLines: [],
      };
    }
    current.bodyLines.push(line);
  }
  flush();

  if (rawSections.length === 0) {
    const content = normalized.trim();
    if (content.length === 0) return [];
    rawSections.push({
      headingLevel: 0,
      headingPath: fallbackTitle,
      title: fallbackTitle,
      bodyLines: [content],
    });
  }

  const keyCounts = new Map<string, number>();

  return rawSections.map((section, index) => {
    const baseKey = normalizeSectionKey(section.headingPath);
    const seen = (keyCounts.get(baseKey) ?? 0) + 1;
    keyCounts.set(baseKey, seen);
    const content = section.bodyLines.join('\n').trim();

    return {
      sectionIndex: index,
      sectionKey: seen === 1 ? baseKey : `${baseKey}#${seen}`,
      headingPath: section.headingPath,
      headingLevel: section.headingLevel,
      title: section.title,
      content,
      blocks: parseSectionBlocks(content),
      tokenCount: estimateTokens(content),
    };
  });
}

// ========== Service ==========

@Injectable()
export class RagSectionParserService {
  parse(markdown: string, fallbackTitle: string): ParsedSection[] {
    return parseMarkdownSections(markdown, fallbackTitle);
  }
}
