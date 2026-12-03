import { Injectable, Logger } from '@nestjs/common';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

export type EvalReportSchema = 'legacy' | 'v1';

export interface EvalReportSummary {
  /** 相对报告目录的路径，例如 daily-2026-12-01/conv-a.json */
  file: string;
  runId: string;
  datasetVersion: string;
  generatedAt: string;
  mode: string | null;
  gatePassed: boolean | null;
  schema: EvalReportSchema;
  judgeVersion: string | null;
  conversationCount: number;
  drillCount: number;
  aggregates: Record<string, unknown>;
  gates: Array<{ key: string; label: string; ok: boolean; detail: string }>;
  fairness: Array<{
    dimension: string;
    key: string;
    spread: number | null;
    flagged: boolean;
    note: string;
  }>;
}

interface ScannedFile {
  absolute: string;
  mtimeMs: number;
}

interface ParseCache {
  fingerprint: string;
  at: number;
  reports: EvalReportSummary[];
}

const CACHE_TTL_MS = 60_000;

export interface EvalReportTrendPoint {
  runId: string;
  generatedAt: string;
  datasetVersion: string;
  mode: string | null;
  schema: EvalReportSchema;
  gatePassed: boolean | null;
  conversationCount: number;
  aggregates: Record<string, unknown>;
  comparable: boolean;
  incomparableReasons: string[];
}

/**
 * 读取定时评测生成的 JSON 报告（只读）。
 *
 * 报告目录由 EVAL_REPORT_DIR 指定；默认相对 apps/api 的
 * ../../tools/eval/conversation/reports。扫描根目录与一层子目录
 * （覆盖 daily-<date>/），只读 *.json，忽略 feedback 文件。
 *
 * 排序与去重都以报告自带的 generatedAt 为准（缺失时回退文件 mtime），
 * 不依赖 checkout 后的文件时间。
 */
@Injectable()
export class EvalReportsService {
  private readonly logger = new Logger(EvalReportsService.name);
  private readonly reportDir = resolve(
    process.cwd(),
    process.env.EVAL_REPORT_DIR ?? '../../tools/eval/conversation/reports',
  );
  private cache: ParseCache | null = null;

  async list(limit = 20): Promise<EvalReportSummary[]> {
    const reports = await this.loadReports();
    const size =
      Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : reports.length;
    return reports.slice(0, size);
  }

  async latest(): Promise<EvalReportSummary | null> {
    const [first] = await this.list(1);
    return first ?? null;
  }

  /**
   * 按生成时间升序输出运行点，并标记相邻点是否可比。
   * days 只限制窗口长度；同一天多份报告都会保留。缺 generatedAt 的报告
   * 无法落在时间轴上，不进入趋势。
   */
  async trend(days = 30): Promise<EvalReportTrendPoint[]> {
    const window = Number.isFinite(days) && days > 0 ? Math.floor(days) : 30;
    const since = Date.now() - window * 24 * 60 * 60 * 1000;
    const reports = (await this.loadReports())
      .filter((item) => {
        const at = Date.parse(item.generatedAt);
        return Number.isFinite(at) && at >= since;
      })
      .sort((a, b) => Date.parse(a.generatedAt) - Date.parse(b.generatedAt));

    return reports.map((report, index) => {
      const reasons =
        index === 0 ? [] : incomparableReasons(reports[index - 1], report);
      return {
        runId: report.runId,
        generatedAt: report.generatedAt,
        datasetVersion: report.datasetVersion,
        mode: report.mode,
        schema: report.schema,
        gatePassed: report.gatePassed,
        conversationCount: report.conversationCount,
        aggregates: report.aggregates,
        comparable: reasons.length === 0,
        incomparableReasons: reasons,
      };
    });
  }

  private async loadReports(): Promise<EvalReportSummary[]> {
    const scan = await this.scanFiles();
    if (!scan) return [];

    const now = Date.now();
    if (
      this.cache &&
      this.cache.fingerprint === scan.fingerprint &&
      now - this.cache.at < CACHE_TTL_MS
    ) {
      return this.cache.reports;
    }

    const reports = await this.parseAll(scan.files);
    this.cache = { fingerprint: scan.fingerprint, at: now, reports };
    return reports;
  }

  private async scanFiles(): Promise<{
    fingerprint: string;
    files: ScannedFile[];
  } | null> {
    let entries;
    try {
      entries = await readdir(this.reportDir, { withFileTypes: true });
    } catch (error: any) {
      this.logger.warn(
        `[eval-reports] cannot read ${this.reportDir}: ${error?.message ?? error}`,
      );
      return null;
    }

    const files: ScannedFile[] = [];
    const dirMtimes: string[] = [];

    const collect = async (directory: string, names: string[]) => {
      for (const name of names) {
        if (!isReportJson(name)) continue;
        const absolute = join(directory, name);
        try {
          files.push({ absolute, mtimeMs: (await stat(absolute)).mtimeMs });
        } catch (error: any) {
          this.logger.warn(
            `[eval-reports] cannot stat ${absolute}: ${error?.message ?? error}`,
          );
        }
      }
    };

    await collect(
      this.reportDir,
      entries.filter((entry) => entry.isFile()).map((entry) => entry.name),
    );

    for (const entry of entries.filter((item) => item.isDirectory())) {
      const directory = join(this.reportDir, entry.name);
      try {
        const children = await readdir(directory, { withFileTypes: true });
        await collect(
          directory,
          children.filter((child) => child.isFile()).map((child) => child.name),
        );
        dirMtimes.push(`${entry.name}:${(await stat(directory)).mtimeMs}`);
      } catch (error: any) {
        this.logger.warn(
          `[eval-reports] cannot read ${directory}: ${error?.message ?? error}`,
        );
      }
    }

    let rootMtime: number;
    try {
      rootMtime = (await stat(this.reportDir)).mtimeMs;
    } catch {
      return null;
    }

    return {
      fingerprint: `${rootMtime}|${dirMtimes.sort().join(',')}`,
      files,
    };
  }

  private async parseAll(files: ScannedFile[]): Promise<EvalReportSummary[]> {
    const parsed = await Promise.all(
      files.map((item) => this.parseOne(item)),
    );
    const reports = parsed.filter(
      (item): item is ParsedReport => item !== null,
    );
    reports.sort((a, b) => b.time - a.time);

    const seen = new Set<string>();
    return reports
      .filter(({ summary }) => {
        if (!summary.runId) return true;
        if (seen.has(summary.runId)) return false;
        seen.add(summary.runId);
        return true;
      })
      .map(({ summary }) => summary);
  }

  private async parseOne(item: ScannedFile): Promise<ParsedReport | null> {
    try {
      const parsed = JSON.parse(await readFile(item.absolute, 'utf8'));
      const generatedAt =
        typeof parsed.generatedAt === 'string' ? parsed.generatedAt : '';
      const parsedTime = Date.parse(generatedAt);
      const summary: EvalReportSummary = {
        file: relative(this.reportDir, item.absolute),
        runId: typeof parsed.runId === 'string' ? parsed.runId : '',
        datasetVersion:
          typeof parsed.datasetVersion === 'string'
            ? parsed.datasetVersion
            : '',
        generatedAt,
        mode: typeof parsed.mode === 'string' ? parsed.mode : null,
        gatePassed:
          typeof parsed.gatePassed === 'boolean' ? parsed.gatePassed : null,
        schema: detectSchema(parsed),
        judgeVersion:
          typeof parsed.manifest?.judgeVersion === 'string'
            ? parsed.manifest.judgeVersion
            : null,
        conversationCount: Array.isArray(parsed.conversations)
          ? parsed.conversations.length
          : 0,
        drillCount: Array.isArray(parsed.drillConversations)
          ? parsed.drillConversations.length
          : 0,
        aggregates: normalizeAggregates(parsed.aggregates),
        gates: Array.isArray(parsed.gates) ? parsed.gates : [],
        fairness: Array.isArray(parsed.fairness) ? parsed.fairness : [],
      };
      return {
        summary,
        time: Number.isFinite(parsedTime) ? parsedTime : item.mtimeMs,
      };
    } catch (error: any) {
      this.logger.warn(
        `[eval-reports] skip ${relative(this.reportDir, item.absolute)}: ${error?.message ?? error}`,
      );
      return null;
    }
  }
}

interface ParsedReport {
  summary: EvalReportSummary;
  /** 排序用：优先 generatedAt，缺失时回退文件 mtime。 */
  time: number;
}

function isReportJson(name: string): boolean {
  return name.endsWith('.json') && !name.includes('.feedback.');
}

function detectSchema(parsed: any): EvalReportSchema {
  const v1 =
    typeof parsed?.gatePassed === 'boolean' ||
    typeof parsed?.mode === 'string' ||
    Array.isArray(parsed?.gates);
  return v1 ? 'v1' : 'legacy';
}

/** rate 一律由 pass/(pass+fail) 重算，不信任文件里的值；分母 0 时为 null。 */
function normalizeAggregates(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      out[key] = raw;
      continue;
    }
    const bucket = { ...(raw as Record<string, unknown>) };
    const pass = Number(bucket.pass);
    const fail = Number(bucket.fail);
    if (Number.isFinite(pass) && Number.isFinite(fail)) {
      const denominator = pass + fail;
      bucket.rate =
        denominator > 0 ? Number((pass / denominator).toFixed(3)) : null;
    }
    out[key] = bucket;
  }
  return out;
}

function incomparableReasons(
  previous: EvalReportSummary,
  current: EvalReportSummary,
): string[] {
  const reasons: string[] = [];
  if (!previous.datasetVersion || !current.datasetVersion) {
    reasons.push('数据集版本缺失');
  } else if (previous.datasetVersion !== current.datasetVersion) {
    reasons.push(
      `数据集版本不同（${previous.datasetVersion} → ${current.datasetVersion}）`,
    );
  }
  if (!previous.judgeVersion || !current.judgeVersion) {
    reasons.push('判官版本缺失');
  } else if (previous.judgeVersion !== current.judgeVersion) {
    reasons.push(
      `判官版本不同（${previous.judgeVersion} → ${current.judgeVersion}）`,
    );
  }
  if (previous.schema === 'legacy' || current.schema === 'legacy') {
    reasons.push('旧格式报告缺少门禁字段');
  }
  return reasons;
}
