import { Injectable, Logger } from '@nestjs/common';
import { MarkdownTextSplitter } from '@langchain/textsplitters';
import { createHash } from 'crypto';

import { parseMarkdownSections, ParsedSection } from './rag-section-parser';
import { estimateTokens } from './rag-token-utils';
import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';

// ========== Chunk post-processing ==========

/**
 * 碎片块下限：短于这个长度的块（含纯标题块）不单独参与检索。
 *
 * 背景（2026-12-10 校准发现）：MarkdownTextSplitter 会把标题、被表格
 * 切断的尾行拆成独立小块。这些块的 embedding 语义很弱，却容易挤占
 * 检索位——「假卖家举报」只召回到 28 字的标题块，「平台规则」的处罚表
 * 断在两块之间，判官拿到前半块就把后半块当成编造。
 */
export const MIN_CHUNK_CHARS = 50;

/**
 * 表格续接后的块长上限。
 *
 * 表格必须整块保留才可读，但无限续接会让几百行的大表并成一个巨块，
 * 超出 embedding / 判官的可读窗口。判官单源上限 2000 字符，再大也读不全，
 * 所以续接到这个长度为止，超出部分按原有大小切分。
 */
export const MAX_TABLE_MERGE_CHARS = 2000;

function isHeadingOnly(text: string): boolean {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.length > 0 && lines.every((line) => line.startsWith('#'));
}

function isTableRow(line: string): boolean {
  return line.startsWith('|') && line.endsWith('|');
}

function firstNonEmptyLine(text: string): string {
  return (
    text
      .split('\n')
      .find((line) => line.trim().length > 0)
      ?.trim() ?? ''
  );
}

function lastNonEmptyLine(text: string): string {
  const lines = text.split('\n').filter((line) => line.trim().length > 0);
  return lines.length > 0 ? lines[lines.length - 1].trim() : '';
}

/**
 * 去掉 `next` 开头与 `previous` 结尾重复的整行。
 *
 * 背景（2026-12-10 校准发现）：MarkdownTextSplitter 的 chunkOverlap 是
 * 按行回退的，边界行会同时出现在前一块尾部和后一块头部。两块拼接时
 * 不剥掉这段重叠，表格里就会出现重复行——VIP 权益表的 Cashback Rate
 * 就是这样在库里出现了两次。
 */
function stripOverlappingPrefix(previous: string, next: string): string {
  const prevLines = previous.split('\n');
  const nextLines = next.split('\n');
  let overlap = 0;

  while (overlap < prevLines.length && overlap < nextLines.length) {
    const prevLine = prevLines[prevLines.length - 1 - overlap];
    const nextLine = nextLines[overlap];
    if (nextLine.trim().length === 0 || prevLine !== nextLine) break;
    overlap += 1;
  }

  if (overlap === 0) return next;

  return nextLines
    .slice(overlap)
    .join('\n')
    .replace(/^\n+/, '');
}

/**
 * 合并切块碎片：
 * - 纯标题块、短于 minChars 的块并进下一块（末块并回上一块）；
 * - 被切断的表格接回去（前块以表格行结尾、后块以表格行开头时用单换行拼接），
 *   续接到 MAX_TABLE_MERGE_CHARS 为止。
 *
 * 标题用 `\n\n` 拼接以保留 markdown 段落结构；表格行之间必须相邻，
 * 所以用 `\n`，否则表格会解析失败。
 */
export function mergeChunkFragments(
  chunks: string[],
  minChars: number = MIN_CHUNK_CHARS,
): string[] {
  const pending = chunks.map((chunk) => chunk.trim());
  const result: string[] = [];

  for (let index = 0; index < pending.length; index += 1) {
    const current = pending[index];
    if (!current) continue;

    const next = pending[index + 1];
    const fragment = current.length < minChars || isHeadingOnly(current);

    // 表格续接优先于碎片合并：用 `\n\n` 会在表格中间插进空行，把表拆坏。
    if (
      next !== undefined &&
      isTableRow(lastNonEmptyLine(current)) &&
      isTableRow(firstNonEmptyLine(next)) &&
      current.length + 1 + next.length <= MAX_TABLE_MERGE_CHARS
    ) {
      const deduped = stripOverlappingPrefix(current, next);
      pending[index + 1] = deduped ? `${current}\n${deduped}` : current;
      continue;
    }

    if (fragment && next !== undefined) {
      const deduped = stripOverlappingPrefix(current, next);
      pending[index + 1] = deduped ? `${current}\n\n${deduped}` : current;
      continue;
    }

    if (fragment) {
      // 末块且是碎片：并回上一块，避免留下孤立短块。
      if (result.length > 0) {
        const previous = result[result.length - 1];
        const deduped = stripOverlappingPrefix(previous, current);
        if (deduped.length > 0) {
          // 表格尾行必须紧贴上一行，否则空行会把表格拆坏。
          const separator =
            isTableRow(lastNonEmptyLine(previous)) &&
            isTableRow(firstNonEmptyLine(deduped))
              ? '\n'
              : '\n\n';
          result[result.length - 1] = `${previous}${separator}${deduped}`;
        }
      } else {
        result.push(current);
      }
      continue;
    }

    result.push(current);
  }

  return result;
}

// ========== Section-aware chunking ==========

/** 章节内可切分的单元；偏移相对 section.content。 */
interface ChunkUnit {
  body: string;
  start: number;
  end: number;
  tokens: number;
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * 按行把一段文本切成单元；行是回退的最小单位。
 *
 * 行级单元让打包时的 10% 回退能落到真实行上（整块回退在满块时永远
 * 放不进去，等于没有回退）。超长单行按字符窗口再切。
 */
function splitTextIntoUnits(
  text: string,
  baseStart: number,
  maxTokens: number,
): ChunkUnit[] {
  const units: ChunkUnit[] = [];
  let offset = 0;

  for (const line of text.split('\n')) {
    const lineStart = offset;
    offset += line.length + 1;

    if (line.trim().length === 0) continue;

    if (estimateTokens(line) <= maxTokens) {
      units.push({
        body: line,
        start: baseStart + lineStart,
        end: baseStart + lineStart + line.length,
        tokens: estimateTokens(line),
      });
      continue;
    }

    const maxChars = maxTokens * 2;
    for (let cursor = 0; cursor < line.length; cursor += maxChars) {
      const piece = line.slice(cursor, cursor + maxChars);
      units.push({
        body: piece,
        start: baseStart + lineStart + cursor,
        end: baseStart + lineStart + cursor + piece.length,
        tokens: estimateTokens(piece),
      });
    }
  }

  return units;
}

/**
 * 超长表格按行切分，每块重复表头。
 *
 * 表头是合成文本，charStart/charEnd 仍指向真实行区间：续接块的偏移从
 * 该组第一行开始，检索层按偏移展开时不会把表头算成原文。
 */
function splitTableIntoUnits(
  text: string,
  baseStart: number,
  maxTokens: number,
): ChunkUnit[] {
  const lines = text.split('\n');
  const headerCount = Math.min(2, lines.length);
  const header = lines.slice(0, headerCount).join('\n');
  const headerTokens = estimateTokens(header);
  const rows = lines.slice(headerCount);

  if (rows.length === 0) {
    return [
      {
        body: text,
        start: baseStart,
        end: baseStart + text.length,
        tokens: estimateTokens(text),
      },
    ];
  }

  const rowOffsets: number[] = [];
  let offset = header.length + 1;
  for (const row of rows) {
    rowOffsets.push(offset);
    offset += row.length + 1;
  }

  const units: ChunkUnit[] = [];
  let group: string[] = [];
  let groupStartIndex = 0;

  const flushGroup = (lastIndex: number) => {
    if (group.length === 0) return;
    const body = `${header}\n${group.join('\n')}`;
    units.push({
      body,
      // 第一组从表头开始；续接组从该组第一行开始。
      start: baseStart + (groupStartIndex === 0 ? 0 : rowOffsets[groupStartIndex]),
      end: baseStart + rowOffsets[lastIndex] + rows[lastIndex].length,
      tokens: estimateTokens(body),
    });
    group = [];
  };

  for (let index = 0; index < rows.length; index += 1) {
    if (group.length === 0) groupStartIndex = index;
    const candidate = `${header}\n${[...group, rows[index]].join('\n')}`;
    if (estimateTokens(candidate) > maxTokens && group.length > 0) {
      flushGroup(index - 1);
      groupStartIndex = index;
    }
    group.push(rows[index]);
  }
  flushGroup(rows.length - 1);

  return units;
}

/** 把一个 section 拆成可打包的原子单元。 */
function buildSectionUnits(section: ParsedSection): ChunkUnit[] {
  if (section.tokenCount <= SECTION_TOKENS_SPLIT_THRESHOLD) {
    return [
      {
        body: section.content,
        start: 0,
        end: section.content.length,
        tokens: section.tokenCount,
      },
    ];
  }

  const units: ChunkUnit[] = [];
  for (const block of section.blocks) {
    const tokens = estimateTokens(block.text);
    if (tokens <= CHUNK_MAX_TOKENS) {
      units.push({
        body: block.text,
        start: block.start,
        end: block.end,
        tokens,
      });
      continue;
    }

    if (block.kind === 'table') {
      units.push(...splitTableIntoUnits(block.text, block.start, CHUNK_MAX_TOKENS));
    } else {
      units.push(
        ...splitTextIntoUnits(block.text, block.start, CHUNK_MAX_TOKENS),
      );
    }
  }

  return units;
}

/** 拼接一段连续单元；块间空隙还原为一个换行或空行。 */
function joinUnits(units: ChunkUnit[], from: number, to: number): string {
  let body = units[from].body;
  for (let index = from + 1; index <= to; index += 1) {
    const gap = units[index].start - units[index - 1].end;
    body += `${gap >= 2 ? '\n\n' : '\n'}${units[index].body}`;
  }
  return body;
}

// ========== Types ==========

/** 单 section 超过这个 token 数才二次切分；以下整节作为一个 chunk。 */
export const SECTION_TOKENS_SPLIT_THRESHOLD = 1000;

/** 二次切分时单 chunk 的目标上限。 */
export const CHUNK_MAX_TOKENS = 800;

/** 同一 section 内相邻 chunk 的回退比例（只回退完整的块/行）。 */
export const CHUNK_OVERLAP_RATIO = 0.1;

export interface ChunkOptions {
  /** Max characters per chunk (default: 500) */
  chunkSize?: number;
  /** Overlap between adjacent chunks in characters (default: 50) */
  chunkOverlap?: number;
  /** Safety limit — max chunks returned (default: 300) */
  maxChunks?: number;
}

export interface ChunkResult {
  /** 0-based index within the document */
  index: number;
  /** Chunk content (plain text, no markdown artifacts) */
  content: string;
  /** Estimated token count (~4 chars per token) */
  tokenCount: number;
}

/** 待持久化的章节（与 PersistedSection 字段一一对应）。 */
export interface SectionDraft {
  sectionIndex: number;
  sectionKey: string;
  headingPath: string;
  headingLevel: number;
  title: string;
  content: string;
  contentHash: string;
  tokenCount: number;
}

/** 待持久化的 chunk；sectionId 由持久化层回填。 */
export interface ChunkDraft {
  /** 0-based index within the document (renumbered across sections) */
  index: number;
  content: string;
  tokenCount: number;
  /** 章节序号；旧版切分（sectionIndexEnabled=false）时为 null */
  sectionIndex: number | null;
  /** 完整标题路径；旧版切分为 null */
  headingPath: string | null;
  /** 在所属 section.content 内的起始字符偏移；旧版切分为 null */
  charStart: number | null;
  /** 在所属 section.content 内的结束字符偏移（不含）；旧版切分为 null */
  charEnd: number | null;
  contentHash: string;
}

export interface ChunkedDocument {
  sections: SectionDraft[];
  chunks: ChunkDraft[];
}

export interface ChunkDocumentOptions {
  /** false 时退回旧版纯文本切分，只产出 chunk、不产出 section（紧急回退用） */
  sectionIndexEnabled?: boolean;
  /** Safety limit — max chunks returned (default: 300) */
  maxChunks?: number;
}

/**
 * RagChunkService — Markdown-aware text chunking.
 *
 * 两条路径：
 * - `chunkDocument`：章节级切分（section + 子 chunk），入库默认走这条；
 * - `chunkText`：旧版纯文本切分，仅作 `ingest.sectionIndex.enabled=false`
 *   时的回退路径。
 *
 * 纯函数：不碰 DB / 向量，调用方负责持久化与入队。
 */
@Injectable()
export class RagChunkService {
  private readonly logger = new Logger(RagChunkService.name);

  private readonly DEFAULT_CHUNK_SIZE = 500;
  private readonly DEFAULT_CHUNK_OVERLAP = 50;
  private readonly MAX_CHUNKS = 300;

  // ==================== Section-aware chunking ====================

  /**
   * 章节级切分：Markdown → sections → chunks。
   *
   * 每个 chunk 以 headingPath 一行开头，charStart/charEnd 相对所属
   * section.content；长 section 在块/行边界二次切分，节内 10% 回退、
   * 节间不重叠。
   */
  async chunkDocument(
    markdown: string,
    title: string,
    options?: ChunkDocumentOptions,
  ): Promise<ChunkedDocument> {
    const maxChunks = options?.maxChunks ?? this.MAX_CHUNKS;

    if (options?.sectionIndexEnabled === false) {
      const legacy = await this.chunkText(markdown, { maxChunks });
      return {
        sections: [],
        chunks: legacy.map((chunk) => ({
          index: chunk.index,
          content: chunk.content,
          tokenCount: chunk.tokenCount,
          sectionIndex: null,
          headingPath: null,
          charStart: null,
          charEnd: null,
          contentHash: sha256(chunk.content),
        })),
      };
    }

    const sections = parseMarkdownSections(markdown, title);

    const draftSections: SectionDraft[] = sections.map((section) => ({
      sectionIndex: section.sectionIndex,
      sectionKey: section.sectionKey,
      headingPath: section.headingPath,
      headingLevel: section.headingLevel,
      title: section.title,
      content: section.content,
      contentHash: sha256(section.content),
      tokenCount: section.tokenCount,
    }));

    const drafts: ChunkDraft[] = [];
    for (const section of sections) {
      for (const piece of this.chunkSection(section)) {
        const content = `${section.headingPath}\n${piece.body}`;
        drafts.push({
          index: 0,
          content,
          tokenCount: estimateTokens(content),
          sectionIndex: section.sectionIndex,
          headingPath: section.headingPath,
          charStart: piece.start,
          charEnd: piece.end,
          contentHash: sha256(content),
        });
      }
    }

    if (drafts.length > maxChunks) {
      this.logger.warn(
        `Document produced ${drafts.length} section chunks, capped at ${maxChunks}`,
      );
    }

    const capped = drafts.slice(0, maxChunks);
    capped.forEach((draft, index) => {
      draft.index = index;
    });

    return { sections: draftSections, chunks: capped };
  }

  /**
   * 入库切分入口：章节索引开关来自 AI 配置（`ingest.sectionIndex.enabled`）。
   * 配置缺失或为 true 时走章节级切分；false 时退回旧版纯文本切分。
   */
  async chunkForIngest(
    markdown: string,
    title: string,
    options?: ChunkDocumentOptions,
  ): Promise<ChunkedDocument> {
    const configured =
      getAiConfig('ingest.sectionIndex.enabled') !== false;
    return this.chunkDocument(markdown, title, {
      ...options,
      sectionIndexEnabled: options?.sectionIndexEnabled ?? configured,
    });
  }

  /** 单个 section → 若干连续片段；超长时按块边界打包并做节内回退。 */
  private chunkSection(
    section: ParsedSection,
  ): Array<{ body: string; start: number; end: number }> {
    const units = buildSectionUnits(section);
    if (units.length === 0) return [];
    if (units.length === 1) {
      return [{ body: units[0].body, start: units[0].start, end: units[0].end }];
    }

    const pieces: Array<{ body: string; start: number; end: number }> = [];
    let from = 0;

    while (from < units.length) {
      let to = from;
      let tokens = units[from].tokens;

      while (
        to + 1 < units.length &&
        tokens + units[to + 1].tokens <= CHUNK_MAX_TOKENS
      ) {
        to += 1;
        tokens += units[to].tokens;
      }

      pieces.push({
        body: joinUnits(units, from, to),
        start: units[from].start,
        end: units[to].end,
      });

      if (to === units.length - 1) break;

      // 只回退完整的块/行；单单元块不回退，避免死循环。
      const overlapBudget = Math.floor(tokens * CHUNK_OVERLAP_RATIO);
      from =
        to > from && units[to].tokens <= overlapBudget ? to : to + 1;
    }

    return pieces;
  }

  // ==================== Legacy chunking ====================

  /**
   * Split `text` into chunks.
   *
   * @param text  — Raw markdown or plain text
   * @param options  — Optional override for chunkSize / chunkOverlap / maxChunks
   * @returns  Ordered array of ChunkResult
   */
  async chunkText(
    text: string,
    options?: ChunkOptions,
  ): Promise<ChunkResult[]> {
    const chunkSize = options?.chunkSize ?? this.DEFAULT_CHUNK_SIZE;
    const chunkOverlap = options?.chunkOverlap ?? this.DEFAULT_CHUNK_OVERLAP;
    const maxChunks = options?.maxChunks ?? this.MAX_CHUNKS;

    if (!text || text.trim().length === 0) {
      this.logger.warn('chunkText called with empty text');
      return [];
    }

    const splitter = new MarkdownTextSplitter({
      chunkSize,
      chunkOverlap,
    });

    const rawChunks = await splitter.splitText(text);

    // 合并标题/短碎片与断开的表格，避免产出语义空洞的小块。
    const mergedChunks = mergeChunkFragments(rawChunks, MIN_CHUNK_CHARS);

    // Enforce safety limit
    const capped = mergedChunks.slice(0, maxChunks);

    if (mergedChunks.length > maxChunks) {
      this.logger.warn(
        `Document produced ${mergedChunks.length} chunks ` +
          `(after merging ${rawChunks.length} raw), capped at ${maxChunks}`,
      );
    }

    this.logger.debug(
      `chunkText: ${text.length} chars → ${capped.length} chunks ` +
        `(size=${chunkSize}, overlap=${chunkOverlap})`,
    );

    return capped.map((content, index) => ({
      index,
      content,
      tokenCount: estimateTokens(content),
    }));
  }
}
