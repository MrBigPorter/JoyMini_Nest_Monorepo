/**
 * 单个判官指派的执行与容错。
 *
 * 一次派发可能有 N 个指派（多判官），每个指派独立调用、独立落分：
 * - 成功：`EvalScoreService.write` 幂等写入一条分数；
 * - 判官输出不符合定义：记 `judge_error(output_format)` 并保留脱敏后的
 *   原始输出，**不写 0 分**；
 * - 供应商不可解析：记 `judge_unavailable`，同样不写分数；
 * - 其他调用失败：按 `classifyJudgeError` 归类，不阻塞其他指派。
 *
 * 运行链路只根据返回结果累计成功/失败计数，异常不会冒泡出本次指派。
 */
import { Injectable, Logger } from '@nestjs/common';
import { redactJudgeRawCapture } from '@api/common/ai/judge-raw-output';
import { classifyJudgeError } from '@api/admin/rag/judge-input-spec';
import { JudgeErrorKind } from './dto/external-eval.dto';
import { JudgeOutputError, ScoreType } from './eval-output-definition';
import { EvalJudgeInvoker, JudgeUnavailableError } from './eval-judge-invoker';
import { EvalScoreService } from './eval-score.service';

export type AssignmentFailureKind = JudgeErrorKind | 'judge_unavailable';

export interface AssignmentJudgeInput {
  runId: string;
  caseId: string;
  ruleId: string;
  assignmentId: string;
  evaluatorVersion: {
    id: string;
    promptTemplate: string;
    model: string;
    vendor: string;
    modelParams?: unknown;
    outputDefinition?: unknown;
  };
  /** 已按变量映射装配好的判官输入文本。 */
  input: string;
}

export type AssignmentJudgeOutcome =
  | {
      status: 'scored';
      ruleId: string;
      assignmentId: string;
      evaluatorVersionId: string;
      scoreType: ScoreType;
      /** false 表示同键幂等命中已有分数。 */
      created: boolean;
      /** 数值越界被夹取时为 true；其余分数类型恒为 false。 */
      clamped: boolean;
    }
  | {
      status: 'failed';
      ruleId: string;
      assignmentId: string;
      evaluatorVersionId: string;
      kind: AssignmentFailureKind;
      message: string;
      rawOutput: string | null;
      rawTruncated: boolean;
    };

@Injectable()
export class EvalAssignmentJudgeService {
  private readonly logger = new Logger(EvalAssignmentJudgeService.name);

  constructor(
    private readonly invoker: EvalJudgeInvoker,
    private readonly scores: EvalScoreService,
  ) {}

  async run(input: AssignmentJudgeInput): Promise<AssignmentJudgeOutcome> {
    const version = input.evaluatorVersion;
    try {
      const result = await this.invoker.score(
        {
          promptTemplate: version.promptTemplate,
          model: version.model,
          vendor: version.vendor,
          modelParams: version.modelParams,
          outputDefinition: version.outputDefinition,
        },
        input.input,
      );

      const captured = redactJudgeRawCapture(result.rawOutput);
      const written = await this.scores.write({
        runId: input.runId,
        caseId: input.caseId,
        ruleId: input.ruleId,
        assignmentId: input.assignmentId,
        evaluatorVersionId: version.id,
        scoreType: result.parsed.scoreType,
        value: result.parsed.value ?? undefined,
        booleanValue: result.parsed.booleanValue ?? undefined,
        category: result.parsed.category ?? undefined,
        reason: extractReason(result.rawOutput),
        rawOutput: captured.rawOutput ?? undefined,
      });

      return {
        status: 'scored',
        ruleId: input.ruleId,
        assignmentId: input.assignmentId,
        evaluatorVersionId: version.id,
        scoreType: result.parsed.scoreType,
        created: written.created,
        clamped: result.parsed.clamped,
      };
    } catch (err) {
      return this.failure(input, err);
    }
  }

  private failure(
    input: AssignmentJudgeInput,
    err: unknown,
  ): AssignmentJudgeOutcome {
    const base = {
      status: 'failed' as const,
      ruleId: input.ruleId,
      assignmentId: input.assignmentId,
      evaluatorVersionId: input.evaluatorVersion.id,
    };
    const message = String((err as any)?.message ?? err).slice(0, 200);

    if (err instanceof JudgeUnavailableError) {
      this.logger.warn(
        `[eval] assignment ${input.assignmentId} unavailable: ${message}`,
      );
      return {
        ...base,
        kind: 'judge_unavailable',
        message,
        rawOutput: null,
        rawTruncated: false,
      };
    }

    if (err instanceof JudgeOutputError) {
      // 有输出但不符合定义：原始输出先截断再脱敏，供复盘；
      // 仍然不写 EvalScore —— 判官故障不能进准确率分母。
      const captured = redactJudgeRawCapture(err.rawOutput);
      return {
        ...base,
        kind: 'output_format',
        message,
        rawOutput: captured.rawOutput,
        rawTruncated: captured.rawTruncated,
      };
    }

    this.logger.warn(
      `[eval] assignment ${input.assignmentId} failed: ${message}`,
    );
    return {
      ...base,
      kind: classifyJudgeError(err),
      message,
      rawOutput: null,
      rawTruncated: false,
    };
  }
}

/** 从判官输出里取 reason（若有），截断供落库。 */
function extractReason(raw: string): string {
  const text = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      const reason = (parsed as Record<string, unknown>).reason;
      if (typeof reason === 'string') return reason.slice(0, 200);
    }
  } catch {
    // 纯文本输出没有结构化 reason。
  }
  return '';
}
