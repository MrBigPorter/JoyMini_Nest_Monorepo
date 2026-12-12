import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '@api/common/prisma/prisma.service';

export type EvalRunSource = 'INTERNAL' | 'EXTERNAL';

/** 规则派发结果：每条规则一个状态，只有 dispatched 才带 assignments。 */
export type DispatchStatus =
  | 'dispatched'
  | 'excluded'
  | 'not_sampled'
  | 'delay_exceeded';

export interface DispatchAssignment {
  assignmentId: string;
  evaluatorVersionId: string;
  evaluatorVersion: {
    id: string;
    promptTemplate: string;
    model: string;
    vendor: string;
    modelParams: unknown;
    outputDefinition: unknown;
    /** 判官输入映射；null 走内置 v5 口径（见 buildJudgeInputFromMapping）。 */
    variableMapping: unknown;
  };
}

export interface DispatchRuleResult {
  ruleId: string;
  ruleKey: string;
  ruleVersion: number;
  status: DispatchStatus;
  reason: string | null;
  appliedDelayMs: number;
  assignments: DispatchAssignment[];
}

export interface DispatchInput {
  runId: string;
  caseId: string;
  runSource: EvalRunSource;
  caseMetadata?: Record<string, unknown> | null;
  /** 运行剩余预算；null/undefined 表示不做预算约束。 */
  timeBudgetMs?: number | null;
}

const SOURCE_TARGETS: Record<EvalRunSource, string[]> = {
  INTERNAL: ['INTERNAL_RUN', 'DATASET_ITEM'],
  EXTERNAL: ['EXTERNAL_RUN', 'DATASET_ITEM'],
};

/**
 * 规则派发：把「规则 + 指派」解析成一次用例要执行的判官清单。
 *
 * - 规则按 `ruleKey` 取未删除的最大版本；
 * - 过滤按用例元数据字段等值或数组成员匹配；
 * - 采样对「运行 + 用例 + 规则 + 版本」做 sha256 确定性映射，跨实例一致；
 * - 延迟只推迟派发，超出运行剩余预算时跳过并留原因，绝不记 0 分。
 */
@Injectable()
export class EvalRuleDispatchService {
  private readonly logger = new Logger(EvalRuleDispatchService.name);

  constructor(private readonly prisma: PrismaService) {}

  async resolve(input: DispatchInput): Promise<DispatchRuleResult[]> {
    const targets = SOURCE_TARGETS[input.runSource];
    const rules = await this.prisma.evalRule.findMany({
      where: { isDeleted: false, targetObject: { in: targets } },
      orderBy: [{ ruleKey: 'asc' }, { version: 'desc' }],
      include: {
        assignments: {
          include: { evaluatorVersion: true },
        },
      },
    });

    const currentByKey = new Map<string, (typeof rules)[number]>();
    for (const rule of rules) {
      if (!currentByKey.has(rule.ruleKey)) currentByKey.set(rule.ruleKey, rule);
    }

    const results: DispatchRuleResult[] = [];
    for (const rule of currentByKey.values()) {
      results.push(await this.resolveRule(rule, input));
    }
    return results;
  }

  private async resolveRule(
    rule: {
      id: string;
      ruleKey: string;
      version: number;
      filter: unknown;
      sampling: number;
      delayMs: number;
      assignments: Array<{
        id: string;
        evaluatorVersionId: string;
        disabledAt: Date | null;
        evaluatorVersion: {
          id: string;
          isDeleted: boolean;
          promptTemplate: string;
          model: string;
          vendor: string;
          modelParams: unknown;
          outputDefinition: unknown;
          variableMapping: unknown;
        };
      }>;
    },
    input: DispatchInput,
  ): Promise<DispatchRuleResult> {
    const base = {
      ruleId: rule.id,
      ruleKey: rule.ruleKey,
      ruleVersion: rule.version,
      appliedDelayMs: 0,
      assignments: [] as DispatchAssignment[],
    };

    const excludedReason = matchFilter(rule.filter, input.caseMetadata);
    if (excludedReason) {
      return { ...base, status: 'excluded', reason: excludedReason };
    }

    if (!isSampled(rule, input, rule.sampling)) {
      return { ...base, status: 'not_sampled', reason: 'sampling' };
    }

    const activeAssignments = rule.assignments.filter(
      (assignment) =>
        assignment.disabledAt === null &&
        !assignment.evaluatorVersion.isDeleted,
    );

    if (rule.delayMs > 0) {
      const plan = planDelay(rule.delayMs, input.timeBudgetMs);
      if (plan.exceeded) {
        return {
          ...base,
          status: 'delay_exceeded',
          reason: 'delay_exceeds_run_budget',
        };
      }
      await sleep(plan.waitMs);
      base.appliedDelayMs = plan.waitMs;
    }

    if (activeAssignments.length === 0) {
      // 规则生效但没有可用指派：不产生判分，也不把用例算进分母。
      return { ...base, status: 'excluded', reason: 'no_active_assignment' };
    }

    base.assignments = activeAssignments.map((assignment) => ({
      assignmentId: assignment.id,
      evaluatorVersionId: assignment.evaluatorVersionId,
      evaluatorVersion: {
        id: assignment.evaluatorVersion.id,
        promptTemplate: assignment.evaluatorVersion.promptTemplate,
        model: assignment.evaluatorVersion.model,
        vendor: assignment.evaluatorVersion.vendor,
        modelParams: assignment.evaluatorVersion.modelParams,
        outputDefinition: assignment.evaluatorVersion.outputDefinition,
        variableMapping: assignment.evaluatorVersion.variableMapping,
      },
    }));

    return { ...base, status: 'dispatched', reason: null };
  }
}

/** 过滤命中返回 null；不命中返回可读原因。 */
export function matchFilter(
  filter: unknown,
  metadata: Record<string, unknown> | null | undefined,
): string | null {
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
    return null;
  }
  const entries = Object.entries(filter as Record<string, unknown>);
  if (entries.length === 0) return null;

  const source = metadata ?? {};
  for (const [field, expected] of entries) {
    const actual = readPath(source, field);
    const matched = Array.isArray(expected)
      ? expected.includes(actual)
      : actual === expected;
    if (!matched) return `filter_mismatch:${field}`;
  }
  return null;
}

function readPath(source: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return (value as Record<string, unknown>)[key];
    }
    return undefined;
  }, source);
}

/** 确定性采样：同一 run/case/rule/version 永远得到同一个数。 */
export function samplingRatio(
  runId: string,
  caseId: string,
  ruleKey: string,
  ruleVersion: number,
): number {
  const digest = createHash('sha256')
    .update(`${runId}:${caseId}:${ruleKey}:${ruleVersion}`)
    .digest();
  return digest.readUInt32BE(0) / 2 ** 32;
}

export function isSampled(
  rule: { ruleKey: string; version: number },
  input: Pick<DispatchInput, 'runId' | 'caseId'>,
  sampling: number,
): boolean {
  if (sampling >= 1) return true;
  if (sampling <= 0) return false;
  return (
    samplingRatio(input.runId, input.caseId, rule.ruleKey, rule.version) <
    sampling
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 延迟预算：超出运行剩余预算时跳过，不做半截等待。 */
export function planDelay(
  delayMs: number,
  timeBudgetMs: number | null | undefined,
): { exceeded: false; waitMs: number } | { exceeded: true; waitMs: 0 } {
  if (
    timeBudgetMs !== null &&
    timeBudgetMs !== undefined &&
    delayMs > timeBudgetMs
  ) {
    return { exceeded: true, waitMs: 0 };
  }
  return { exceeded: false, waitMs: delayMs };
}
