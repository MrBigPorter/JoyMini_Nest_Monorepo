import {
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { isPrismaUniqueConstraintError } from '@api/common/prisma/prisma-error';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import {
  trafficFilterFor,
  trafficKindOfLabel,
} from '@api/common/ai/traffic-source';
import {
  ANNOTATION_GUIDELINE_VERSION,
  PRELABEL_LABELER,
  conversationScope,
  worksheetScope,
  type AnnotationCorrectness,
  type AnnotationLabels,
  type PrelabelSuggestion,
} from './annotation-labels';
import {
  PRODUCTION_SAMPLE_CONVERSATIONS,
  buildCandidates,
  languageOf,
  normalizeIntent,
  productionWindow,
  seedForDate,
  stratifiedSelect,
  toTurnSamples,
  trafficOf,
  type SamplingMessage,
} from './production-sampling';

export {
  ANNOTATION_GUIDELINE_VERSION,
  PRELABEL_LABELER,
  type AnnotationCorrectness,
  type AnnotationLabels,
  type PrelabelSuggestion,
};

export interface AnnotationRow {
  caseId: string;
  turn: number;
  conversationId?: string;
  source?: string;
  language?: string;
  intent?: string;
  question: string;
  answer: string;
  status: 'pending' | 'done';
  labels: AnnotationLabels;
  labelerId: string;
  /** 当前展示的标签来自人工还是预标注；null 表示还没标注。 */
  labelSource: 'human' | 'prelabel' | null;
  confidence: number | null;
  guidelineVersion: string | null;
  /** 预标注建议单独保留，人工改判后仍可追溯。 */
  prelabel: PrelabelSuggestion | null;
  updatedAt: string | null;
}

/** 队列来源：auto 先找工作表，找不到才回退生产会话。 */
export type AnnotationSourceMode = 'auto' | 'worksheet' | 'production';
/** 生产样本纳入哪些流量；默认 all（模拟流量也视为真实业务流量）。 */
export type AnnotationTraffic = 'all' | 'real' | 'sim' | 'acceptance';

export interface AnnotationQueueMeta {
  source: 'worksheet' | 'production';
  worksheet?: string;
  /** 生产窗口结束日（UTC，exclusive），也是抽样 seed 来源。 */
  date?: string;
  windowStart?: string;
  windowEnd?: string;
  traffic?: AnnotationTraffic;
  sampledConversations?: number;
  /** 空队列时给出可读原因，页面仍是 200 空态。 */
  reason?: string;
}

export interface AnnotationQueueResult {
  rows: AnnotationRow[];
  total: number;
  done: number;
  meta: AnnotationQueueMeta;
}

interface QueueSample {
  caseId: string;
  turn: number;
  conversationId?: string;
  source?: string;
  language?: string;
  intent?: string;
  question: string;
  answer: string;
}

interface SavedAnnotation {
  caseId: string;
  turn: number;
  labelerId: string;
  correctness: string | null;
  comment: string;
  confidence: number | null;
  guidelineVersion: string;
  source: string;
  updatedAt: Date | null;
}

const EMPTY_LABELS: AnnotationLabels = {
  correctness: null,
  comment: '',
};

/** 演练会话标记，与离线抽样口径一致。 */
const DRILL_MARKERS = ['死信演练', '__CHAOS__'];

/** DB 行 → 队列里的标签视图。 */
function labelsOf(row: {
  correctness: string | null;
  comment: string;
}): AnnotationLabels {
  return {
    correctness: (row.correctness as AnnotationCorrectness) ?? null,
    comment: row.comment ?? '',
  };
}

/**
 * 样本行 + 已保存标注 → 队列行。
 *
 * 工作表与生产两条数据源共用这一份合并逻辑，避免状态/预标注口径漂移。
 */
function mergeAnnotationRows(
  samples: QueueSample[],
  saved: SavedAnnotation[],
  adminId: string,
): AnnotationRow[] {
  const humanByKey = new Map<string, SavedAnnotation>();
  const prelabelByKey = new Map<string, SavedAnnotation>();
  for (const row of saved) {
    const key = `${row.caseId}#${row.turn}`;
    if (row.labelerId === PRELABEL_LABELER || row.source === 'prelabel') {
      prelabelByKey.set(key, row);
    } else if (row.labelerId === adminId) {
      humanByKey.set(key, row);
    }
  }

  return samples.map((sample) => {
    const key = `${sample.caseId}#${sample.turn}`;
    const human = humanByKey.get(key);
    const prelabel = prelabelByKey.get(key);
    const current = human ?? prelabel;
    return {
      caseId: sample.caseId,
      turn: sample.turn,
      conversationId: sample.conversationId,
      source: sample.source,
      language: sample.language,
      intent: sample.intent,
      question: sample.question,
      answer: sample.answer,
      status: human?.correctness ? 'done' : 'pending',
      labels: current ? labelsOf(current) : EMPTY_LABELS,
      labelerId: adminId,
      labelSource: human ? 'human' : prelabel ? 'prelabel' : null,
      confidence: human ? human.confidence : (prelabel?.confidence ?? null),
      guidelineVersion:
        human?.guidelineVersion ?? prelabel?.guidelineVersion ?? null,
      prelabel: prelabel
        ? {
            correctness:
              (prelabel.correctness as AnnotationCorrectness) ?? null,
            confidence: prelabel.confidence ?? null,
            guidelineVersion: prelabel.guidelineVersion,
          }
        : null,
      updatedAt: current?.updatedAt?.toISOString() ?? null,
    };
  });
}

/**
 * 标注队列：样本默认来自本地工作表；生产镜像没有 `tools/` 时回退到
 * 从生产会话派生的确定样本。标签落 `ai_eval_annotations`。
 *
 * 作用域写进 `runId`：工作表标注用 `worksheet:<文件名>`，生产会话标注用
 * `conversation:<会话id>`，都不属于任何评测运行。唯一键
 * `(run_id, case_id, turn, labeler_id)` 保证同一人同一用例只有一条。
 * JSONL 只作导出给离线 `annotate.py` 使用，不再作为写入源。
 */
@Injectable()
export class AnnotationQueueService {
  private readonly logger = new Logger(AnnotationQueueService.name);
  private readonly dir = resolve(
    process.cwd(),
    process.env.EVAL_ANNOTATION_DIR ??
      '../../tools/eval/conversation/annotations',
  );

  private readonly worksheetNamePattern = /^worksheet-[A-Za-z0-9._-]+\.jsonl$/;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
  ) {}

  async listWorksheets(): Promise<string[]> {
    try {
      const names = await readdir(this.dir);
      return names
        .filter((name) => this.worksheetNamePattern.test(name))
        .sort();
    } catch (error: any) {
      // 生产镜像不打包 tools/，目录不存在是正常状态而不是故障。
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
  }

  /** 工作表文件名只允许简单名字，避免通过查询参数读到目录外文件。 */
  private async resolveWorksheet(
    name?: string,
  ): Promise<{ name: string; path: string } | null> {
    if (name) {
      if (!this.worksheetNamePattern.test(name)) {
        throw new NotFoundException('Invalid annotation worksheet name');
      }
      return { name, path: join(this.dir, name) };
    }

    const configured = process.env.EVAL_ANNOTATION_WORKSHEET;
    if (configured) {
      return {
        name: basename(configured),
        path: resolve(this.dir, configured),
      };
    }

    // 默认只认「日期型」工作表，smoke/实验工作表必须显式选择，
    // 否则新建一个 worksheet-smoke-* 就会把运营队列顶掉。
    const names = (await this.listWorksheets()).filter((n) =>
      /^worksheet-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n),
    );
    if (names.length === 0) return null;
    const last = names[names.length - 1];
    return { name: last, path: join(this.dir, last) };
  }

  private scopeOf(worksheetName: string): string {
    return worksheetScope(worksheetName);
  }

  private async readJsonl<T>(file: string): Promise<T[]> {
    try {
      const text = await readFile(file, 'utf8');
      return text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'))
        .map((line) => JSON.parse(line) as T);
    } catch (error: any) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
  }

  private async readAnnotations(scope: string, adminId: string) {
    return this.prisma.aiEvalAnnotation.findMany({
      where: { runId: scope, labelerId: { in: [adminId, PRELABEL_LABELER] } },
      orderBy: [{ caseId: 'asc' }, { turn: 'asc' }],
    });
  }

  async queue(
    adminId: string,
    status: 'pending' | 'done' | 'all' = 'all',
    worksheetName?: string,
    options: {
      source?: AnnotationSourceMode;
      traffic?: AnnotationTraffic;
    } = {},
  ): Promise<AnnotationQueueResult> {
    const mode = options.source ?? 'auto';
    const traffic = options.traffic ?? 'all';
    const worksheet = await this.resolveWorksheetOrNull(mode, worksheetName);
    if (worksheet) {
      return this.queueFromWorksheet(adminId, status, worksheet, traffic);
    }
    return this.queueFromProduction(adminId, status, traffic);
  }

  /**
   * `auto` 下解析不到工作表返回 null（生产镜像没有 `tools/`）；
   * 显式指定工作表或缺省模式为 worksheet 时仍然抛 404。
   */
  private async resolveWorksheetOrNull(
    mode: AnnotationSourceMode,
    worksheetName?: string,
  ): Promise<{ name: string; path: string } | null> {
    if (mode === 'production') return null;
    if (worksheetName) return this.resolveWorksheet(worksheetName);
    try {
      return await this.resolveWorksheet();
    } catch (error) {
      if (mode === 'auto' && error instanceof NotFoundException) return null;
      throw error;
    }
  }

  private async queueFromWorksheet(
    adminId: string,
    status: 'pending' | 'done' | 'all',
    worksheet: { name: string; path: string },
    traffic: AnnotationTraffic,
  ): Promise<AnnotationQueueResult> {
    const samples = await this.readJsonl<QueueSample>(worksheet.path);
    const filtered =
      traffic === 'all'
        ? samples
        : samples.filter(
            (sample) => trafficKindOfLabel(sample.source) === traffic,
          );
    const saved = await this.readAnnotations(
      this.scopeOf(worksheet.name),
      adminId,
    );
    const rows = mergeAnnotationRows(filtered, saved, adminId);
    return this.withStatus(rows, status, {
      source: 'worksheet',
      worksheet: worksheet.name,
      traffic,
    });
  }

  /**
   * 生产派生：固定 4 条样本查询 + 1 条标注查询，不随会话数增长。
   * 同一天窗口不移动、seed 来自窗口结束日，因此多实例/重复请求结果一致。
   */
  private async queueFromProduction(
    adminId: string,
    status: 'pending' | 'done' | 'all',
    traffic: AnnotationTraffic,
  ): Promise<AnnotationQueueResult> {
    const window = productionWindow();
    const meta: AnnotationQueueMeta = {
      source: 'production',
      date: window.date,
      windowStart: window.start.toISOString(),
      windowEnd: window.end.toISOString(),
      traffic,
    };

    try {
      const conversations = await this.prisma.conversation.findMany({
        where: {
          type: 'SUPPORT',
          createdAt: { gte: window.start, lt: window.end },
          ...(traffic !== 'all' ? trafficFilterFor(traffic) : {}),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, handlerId: true, aiMetadata: true },
      });

      if (conversations.length === 0) {
        return this.withStatus([], status, {
          ...meta,
          reason: '时间窗口内没有符合条件的会话',
        });
      }

      const conversationIds = conversations.map((row) => row.id);
      const [messages, feedbackRows, traces] = await Promise.all([
        this.prisma.chatMessage.findMany({
          where: { conversationId: { in: conversationIds } },
          orderBy: { seqId: 'asc' },
          select: {
            id: true,
            conversationId: true,
            source: true,
            content: true,
            createdAt: true,
            triggerMessageId: true,
            meta: true,
            isRecalled: true,
          },
        }),
        this.prisma.aiAnswerFeedback.groupBy({
          by: ['conversationId'],
          where: { conversationId: { in: conversationIds } },
          _count: { _all: true },
        }),
        this.prisma.aiTrace.findMany({
          where: { conversationId: { in: conversationIds } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { conversationId: true, intent: true },
        }),
      ]);

      const messagesByConversation = new Map<string, SamplingMessage[]>();
      const messageCountByConversation = new Map<string, number>();
      const firstUserByConversation = new Map<string, string>();
      const drillIds = new Set<string>();
      for (const message of messages) {
        const bucket = messagesByConversation.get(message.conversationId) ?? [];
        bucket.push(message);
        messagesByConversation.set(message.conversationId, bucket);
        messageCountByConversation.set(
          message.conversationId,
          (messageCountByConversation.get(message.conversationId) ?? 0) + 1,
        );
        if (
          message.source === 'user' &&
          !firstUserByConversation.has(message.conversationId)
        ) {
          firstUserByConversation.set(
            message.conversationId,
            message.content ?? '',
          );
        }
        if (
          message.content &&
          DRILL_MARKERS.some((marker) => message.content!.includes(marker))
        ) {
          drillIds.add(message.conversationId);
        }
      }

      const feedbackCounts = new Map(
        feedbackRows.map((row) => [row.conversationId, row._count._all]),
      );
      const intentByConversation = new Map<string, string>();
      for (const trace of traces) {
        if (!intentByConversation.has(trace.conversationId) && trace.intent) {
          intentByConversation.set(trace.conversationId, trace.intent);
        }
      }

      const candidates = buildCandidates({
        conversations: conversations.map((conversation) => ({
          id: conversation.id,
          handlerId: conversation.handlerId,
          aiMetadata: conversation.aiMetadata,
          messageCount: messageCountByConversation.get(conversation.id) ?? 0,
          firstUser: firstUserByConversation.get(conversation.id) ?? '',
        })),
        drillConversationIds: drillIds,
        feedbackCounts,
        latestIntentByConversation: intentByConversation,
        traffic,
      });

      if (candidates.length === 0) {
        return this.withStatus([], status, {
          ...meta,
          reason: '窗口内没有通过过滤的会话',
        });
      }

      const selected = stratifiedSelect(candidates, {
        limit: PRODUCTION_SAMPLE_CONVERSATIONS,
        seed: seedForDate(window.date),
      });

      const samples: QueueSample[] = selected.flatMap((candidate) =>
        toTurnSamples(
          {
            conversationId: candidate.conversationId,
            source: candidate.source,
            language: candidate.language,
            intent: candidate.intent,
          },
          messagesByConversation.get(candidate.conversationId) ?? [],
        ).map((turn) => ({
          caseId: turn.conversationId,
          turn: turn.turn,
          conversationId: turn.conversationId,
          source: turn.source,
          language: turn.language,
          intent: turn.intent,
          question: turn.question,
          answer: turn.answer,
        })),
      );

      const saved = await this.prisma.aiEvalAnnotation.findMany({
        where: {
          runId: {
            in: selected.map((candidate) =>
              conversationScope(candidate.conversationId),
            ),
          },
          labelerId: { in: [adminId, PRELABEL_LABELER] },
        },
        orderBy: [{ caseId: 'asc' }, { turn: 'asc' }],
      });

      const rows = mergeAnnotationRows(samples, saved, adminId);
      return this.withStatus(rows, status, {
        ...meta,
        sampledConversations: selected.length,
        ...(rows.length === 0
          ? { reason: '抽样会话中没有可标注的 AI 轮次' }
          : {}),
      });
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      this.logger.error(
        `[annotation-queue] production sampling failed: ${
          error instanceof Error ? error.stack : String(error)
        }`,
      );
      throw new ServiceUnavailableException('标注样本暂时不可用，请稍后重试');
    }
  }

  private withStatus(
    rows: AnnotationRow[],
    status: 'pending' | 'done' | 'all',
    meta: AnnotationQueueMeta,
  ): AnnotationQueueResult {
    const done = rows.filter((row) => row.status === 'done').length;
    return {
      rows:
        status === 'all' ? rows : rows.filter((row) => row.status === status),
      total: rows.length,
      done,
      meta,
    };
  }

  /** 并发写同一行时 upsert 可能报唯一键冲突，退回 update，不把 500 抛给标注者。 */
  private async writeAnnotation(
    params: {
      runId: string;
      caseId: string;
      turn: number;
      labelerId: string;
      data: {
        correctness: AnnotationCorrectness;
        comment: string;
        guidelineVersion: string;
        source: 'human' | 'prelabel';
        confidence: number | null;
      };
    },
    audit?: { actorId: string },
  ) {
    const where = {
      runId_caseId_turn_labelerId: {
        runId: params.runId,
        caseId: params.caseId,
        turn: params.turn,
        labelerId: params.labelerId,
      },
    };
    // 审计要能回答「这次改了哪条、从什么改成什么」，先取旧值。
    const previous = audit
      ? await this.prisma.aiEvalAnnotation.findUnique({ where })
      : null;

    const saved = await this.writeAnnotationRow(where, params);

    if (audit) {
      await this.auditLog.record({
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.ANNOTATION_SAVE,
        target: `${params.caseId}#${params.turn}`,
        from: previous
          ? `correctness=${previous.correctness ?? '-'}`
          : 'unannotated',
        to: `correctness=${saved.correctness ?? '-'}`,
        actorId: audit.actorId,
      });
    }

    return saved;
  }

  private async writeAnnotationRow(
    where: {
      runId_caseId_turn_labelerId: {
        runId: string;
        caseId: string;
        turn: number;
        labelerId: string;
      };
    },
    params: {
      runId: string;
      caseId: string;
      turn: number;
      labelerId: string;
      data: {
        correctness: AnnotationCorrectness;
        comment: string;
        guidelineVersion: string;
        source: 'human' | 'prelabel';
        confidence: number | null;
      };
    },
  ) {
    try {
      return await this.prisma.aiEvalAnnotation.upsert({
        where,
        create: {
          runId: params.runId,
          caseId: params.caseId,
          turn: params.turn,
          labelerId: params.labelerId,
          ...params.data,
        },
        update: params.data,
      });
    } catch (error) {
      if (!isPrismaUniqueConstraintError(error)) throw error;
      this.logger.warn(
        `[annotation-queue] unique conflict on ${params.runId}/${params.caseId}#${params.turn}, retrying as update`,
      );
      return this.prisma.aiEvalAnnotation.update({
        where,
        data: params.data,
      });
    }
  }

  async save(
    adminId: string,
    caseId: string,
    turn: number,
    labels: AnnotationLabels,
    options: {
      worksheet?: string;
      guidelineVersion?: string;
      source?: AnnotationSourceMode;
      traffic?: AnnotationTraffic;
    } = {},
  ): Promise<AnnotationRow> {
    const mode = options.source ?? 'auto';
    const worksheet = await this.resolveWorksheetOrNull(
      mode,
      options.worksheet,
    );
    if (worksheet) {
      return this.saveToWorksheet(
        adminId,
        caseId,
        turn,
        labels,
        worksheet,
        options.guidelineVersion,
      );
    }
    return this.saveToProduction(
      adminId,
      caseId,
      turn,
      labels,
      options.guidelineVersion,
    );
  }

  private async saveToWorksheet(
    adminId: string,
    caseId: string,
    turn: number,
    labels: AnnotationLabels,
    worksheet: { name: string; path: string },
    guidelineVersion?: string,
  ): Promise<AnnotationRow> {
    const samples = await this.readJsonl<QueueSample>(worksheet.path);
    const sample = samples.find(
      (row) => row.caseId === caseId && row.turn === turn,
    );
    if (!sample) throw new NotFoundException('Annotation row not found');

    const saved = await this.writeAnnotation(
      {
        runId: this.scopeOf(worksheet.name),
        caseId,
        turn,
        labelerId: adminId,
        data: {
          correctness: labels.correctness ?? null,
          comment: labels.comment ?? '',
          guidelineVersion: guidelineVersion ?? ANNOTATION_GUIDELINE_VERSION,
          source: 'human',
          confidence: null,
        },
      },
      { actorId: adminId },
    );

    return this.rowFromSave(adminId, sample, saved);
  }

  /**
   * 生产标注按会话作用域落库：保存时按会话重查消息、重跑配对，
   * 轮次不存在（或已不是可标注的 AI 轮次）→ 404，避免写错作用域。
   * 不依赖队列时间窗口，跨天仍可保存。
   */
  private async saveToProduction(
    adminId: string,
    conversationId: string,
    turn: number,
    labels: AnnotationLabels,
    guidelineVersion?: string,
  ): Promise<AnnotationRow> {
    const sample = await this.findProductionTurn(conversationId, turn);
    if (!sample) throw new NotFoundException('Annotation row not found');

    const saved = await this.writeAnnotation(
      {
        runId: conversationScope(conversationId),
        caseId: conversationId,
        turn,
        labelerId: adminId,
        data: {
          correctness: labels.correctness ?? null,
          comment: labels.comment ?? '',
          guidelineVersion: guidelineVersion ?? ANNOTATION_GUIDELINE_VERSION,
          source: 'human',
          confidence: null,
        },
      },
      { actorId: adminId },
    );

    return this.rowFromSave(adminId, sample, saved);
  }

  private rowFromSave(
    adminId: string,
    sample: QueueSample,
    saved: {
      correctness: string | null;
      comment: string;
      confidence: number | null;
      guidelineVersion: string;
      updatedAt: Date | null;
    },
  ): AnnotationRow {
    return {
      caseId: sample.caseId,
      turn: sample.turn,
      conversationId: sample.conversationId,
      source: sample.source,
      language: sample.language,
      intent: sample.intent,
      question: sample.question,
      answer: sample.answer,
      status: saved.correctness ? 'done' : 'pending',
      labels: labelsOf(saved),
      labelerId: adminId,
      labelSource: 'human',
      confidence: saved.confidence ?? null,
      guidelineVersion: saved.guidelineVersion,
      prelabel: null,
      updatedAt: saved.updatedAt?.toISOString() ?? null,
    };
  }

  /** 按会话重派生轮次；只认当前样本口径（最多 2 轮、有 AI 回复）。 */
  private async findProductionTurn(
    conversationId: string,
    turn: number,
  ): Promise<QueueSample | null> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { id: true, aiMetadata: true },
    });
    if (!conversation) return null;

    const [messages, trace] = await Promise.all([
      this.prisma.chatMessage.findMany({
        where: { conversationId },
        orderBy: { seqId: 'asc' },
        select: {
          id: true,
          source: true,
          content: true,
          createdAt: true,
          triggerMessageId: true,
          meta: true,
          isRecalled: true,
        },
      }),
      this.prisma.aiTrace.findFirst({
        where: { conversationId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { intent: true },
      }),
    ]);

    const firstUser =
      messages.find((message) => message.source === 'user')?.content ?? '';
    const samples = toTurnSamples(
      {
        conversationId,
        source: trafficOf(conversation.aiMetadata),
        language: languageOf(firstUser),
        intent: normalizeIntent(trace?.intent),
      },
      messages,
    );
    const sample = samples.find((item) => item.turn === turn);
    if (!sample) return null;

    return {
      caseId: conversationId,
      turn: sample.turn,
      conversationId,
      source: sample.source,
      language: sample.language,
      intent: sample.intent,
      question: sample.question,
      answer: sample.answer,
    };
  }

  /**
   * 预标注落库：固定标注者 `prelabel`，带来源与置信度；
   * 人工另存一条，两者并存，改判后可对比。
   */
  async savePrelabel(input: {
    runId: string;
    caseId: string;
    turn: number;
    correctness: AnnotationCorrectness;
    confidence: number | null;
    guidelineVersion?: string;
  }): Promise<void> {
    await this.writeAnnotation({
      runId: input.runId,
      caseId: input.caseId,
      turn: input.turn,
      labelerId: PRELABEL_LABELER,
      data: {
        correctness: input.correctness ?? null,
        comment: '',
        guidelineVersion:
          input.guidelineVersion ?? ANNOTATION_GUIDELINE_VERSION,
        source: 'prelabel',
        confidence: input.confidence,
      },
    });
  }

  /** JSONL 仅导出，字段与离线 `annotate.py` 保持兼容（旧字段留空）。 */
  async exportJsonl(
    adminId: string,
    worksheetName?: string,
    options: {
      source?: AnnotationSourceMode;
      traffic?: AnnotationTraffic;
    } = {},
  ): Promise<string> {
    const mode = options.source ?? 'auto';
    const worksheet = await this.resolveWorksheetOrNull(mode, worksheetName);
    if (!worksheet) {
      return this.exportProductionJsonl(adminId);
    }

    const { rows } = await this.queue(adminId, 'done', worksheetName, {
      ...options,
      source: 'worksheet',
    });
    return this.serializeRows(rows, adminId);
  }

  /**
   * 生产导出读全部 `conversation:` 已标注行，再按会话重派生问答；
   * 不受当前 7 天窗口限制，旧标注不会因窗口滑动从导出里消失。
   */
  private async exportProductionJsonl(adminId: string): Promise<string> {
    const annotations = await this.prisma.aiEvalAnnotation.findMany({
      where: {
        // 只导出会话级作用域；运行级标注仍走各自运行导出。
        runId: { startsWith: 'conversation:' },
        labelerId: adminId,
        correctness: { not: null },
      },
      orderBy: [{ caseId: 'asc' }, { turn: 'asc' }],
    });
    if (annotations.length === 0) return '';

    const conversationIds = [...new Set(annotations.map((row) => row.caseId))];
    const conversations = await this.prisma.conversation.findMany({
      where: { id: { in: conversationIds } },
      select: { id: true, aiMetadata: true },
    });
    const conversationById = new Map(conversations.map((row) => [row.id, row]));
    const messages = await this.prisma.chatMessage.findMany({
      where: { conversationId: { in: conversationIds } },
      orderBy: { seqId: 'asc' },
      select: {
        id: true,
        conversationId: true,
        source: true,
        content: true,
        createdAt: true,
        triggerMessageId: true,
        meta: true,
        isRecalled: true,
      },
    });
    const messagesByConversation = new Map<string, SamplingMessage[]>();
    for (const message of messages) {
      const bucket = messagesByConversation.get(message.conversationId) ?? [];
      bucket.push(message);
      messagesByConversation.set(message.conversationId, bucket);
    }
    const traces = await this.prisma.aiTrace.findMany({
      where: { conversationId: { in: conversationIds } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { conversationId: true, intent: true },
    });
    const intentByConversation = new Map<string, string>();
    for (const trace of traces) {
      if (!intentByConversation.has(trace.conversationId) && trace.intent) {
        intentByConversation.set(trace.conversationId, trace.intent);
      }
    }

    const rows: AnnotationRow[] = [];
    for (const annotation of annotations) {
      const conversation = conversationById.get(annotation.caseId);
      if (!conversation) continue;
      const conversationMessages =
        messagesByConversation.get(annotation.caseId) ?? [];
      const firstUser =
        conversationMessages.find((message) => message.source === 'user')
          ?.content ?? '';
      const samples = toTurnSamples(
        {
          conversationId: annotation.caseId,
          source: trafficOf(conversation.aiMetadata),
          language: languageOf(firstUser),
          intent: normalizeIntent(intentByConversation.get(annotation.caseId)),
        },
        conversationMessages,
        { maxTurns: Number.MAX_SAFE_INTEGER },
      );
      const sample = samples.find((item) => item.turn === annotation.turn);
      if (!sample) continue;
      rows.push({
        caseId: annotation.caseId,
        turn: annotation.turn,
        conversationId: annotation.caseId,
        source: sample.source,
        language: sample.language,
        intent: sample.intent,
        question: sample.question,
        answer: sample.answer,
        status: 'done',
        labels: labelsOf(annotation),
        labelerId: adminId,
        labelSource: 'human',
        confidence: annotation.confidence ?? null,
        guidelineVersion: annotation.guidelineVersion,
        prelabel: null,
        updatedAt: annotation.updatedAt?.toISOString() ?? null,
      });
    }

    return this.serializeRows(rows, adminId);
  }

  private serializeRows(rows: AnnotationRow[], adminId: string): string {
    const lines = rows.map((row) =>
      JSON.stringify({
        caseId: row.caseId,
        conversationId: row.conversationId,
        turn: row.turn,
        source: row.source,
        language: row.language,
        intent: row.intent,
        question: row.question,
        answer: row.answer,
        labels: {
          correctness: row.labels.correctness,
          helpfulness: null,
          tone_safety: null,
          comment: row.labels.comment,
        },
        annotator: adminId,
        labelSource: row.labelSource,
        confidence: row.confidence,
        guidelineVersion: row.guidelineVersion,
        updatedAt: row.updatedAt,
      }),
    );
    return lines.length > 0 ? `${lines.join('\n')}\n` : '';
  }
}
