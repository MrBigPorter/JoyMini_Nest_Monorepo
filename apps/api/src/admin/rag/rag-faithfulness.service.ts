import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChatPromptTemplate } from '@langchain/core/prompts';
import { StringOutputParser } from '@langchain/core/output_parsers';
import { SystemMessage } from '@langchain/core/messages';
import { createLLM } from '@api/client/ai-customer/graph/llm-factory';
import { resolveLlmConfig } from '@api/client/ai-customer/graph/llm-config.util';
import { RagService } from './rag.service';
import { captureJudgeRawOutput } from '@api/common/ai/judge-raw-output';
import {
  FAITHFULNESS_JUDGE_SCHEMA,
  normalizeJudgeStringList,
  rawOutputText,
  structuredOutputEnabled,
} from '@api/common/ai/judge-structured-output';
import {
  CORRECTNESS_VERDICTS,
  parseCorrectnessVerdict,
  type CorrectnessVerdict,
} from '@api/common/ai/correctness-verdict';
import {
  LlmUsageCollector,
  LlmUsageSnapshot,
} from '@api/common/ai/usage-collector';
import {
  buildJudgeInput,
  classifyJudgeError,
  DOCUMENT_CHUNK_PREFIX,
  JudgeErrorKind,
  JudgeInputTruncation,
  JudgeRequiredFact,
  JudgeSource,
  JudgeSpecVersion,
  resolveJudgeChunkIds,
  resolveJudgeDocIds,
  resolveJudgeSpecVersion,
} from './judge-input-spec';
import { resolveJudgeEvidence } from './judge-evidence';
import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';
import { isRequiredFactsV2 } from '@api/admin/ai-eval/required-facts';

export type { JudgeSource };

/** 单次判官尝试。`faithful: null` 表示这次尝试失败（见 errorKind）。 */
export type { CorrectnessVerdict };
export { CORRECTNESS_VERDICTS };

export interface FaithfulnessAttempt {
  faithful: boolean | null;
  verdict?: CorrectnessVerdict;
  /** 模型给出了未知 verdict 时保留诊断；有显式 faithful 时仍按布尔结论处理。 */
  verdictWarning?: string;
  score: number | null;
  reason: string;
  unsupportedClaims?: string[];
  missingFacts?: string[];
  gapFacts?: string[];
  missingFactIds?: string[];
  gapFactIds?: string[];
  /** correctness-v5：未被回答覆盖的 supporting 事实 factId（仅诊断）。 */
  omittedSupportingFactIds?: string[];
  error?: string;
  errorKind?: JudgeErrorKind;
  /** 截断后的原始输出（成功与解析失败都保留），供留痕复盘。 */
  rawOutput?: string | null;
  /** 原始输出是否被截断：长度本身不能证明完整性。 */
  rawTruncated?: boolean;
}

export interface FaithfulnessResult {
  /** null 表示「判官没能给出判定」，与 `faithful:false`（回答有错）不是一回事；reference_gap 也为 null 且不是失败。 */
  faithful: boolean | null;
  /** correctness-v3 起分层结论；旧判官不填。 */
  verdict?: CorrectnessVerdict;
  /** 模型输出了未知 verdict 时的诊断（不再静默丢弃）。 */
  verdictWarning?: string;
  score: number | null;
  unsupportedClaims: string[];
  /** incomplete 时缺失的必答事实（correctness-v3）。 */
  missingFacts?: string[];
  /** reference_gap 时知识库无出处的目标事实（correctness-v3）。 */
  gapFacts?: string[];
  /** correctness-v4：incomplete 时缺失的契约必答事实 factId。 */
  missingFactIds?: string[];
  /** correctness-v4：reference_gap 时无知识库出处的必答事实 factId。 */
  gapFactIds?: string[];
  /** correctness-v5：未被回答覆盖的 supporting 事实 factId（仅诊断，不影响 verdict）。 */
  omittedSupportingFactIds?: string[];
  reason: string;
  error?: string;
  /** 仅 `faithful === null` 时出现：判官失败或该用例不判答案准确性。 */
  errorKind?: JudgeErrorKind;
  judgeInputHash?: string;
  judgeSpecVersion: JudgeSpecVersion;
  /** 判官提示词版本：输入口径之外的第二个可变量，改动必须升版本。 */
  judgePromptVersion: string;
  /** v5：本次判定的参照物类型；来源口径不填。 */
  referenceKind?: JudgeReferenceKind;
  /** v6：实际进入判官输入的 golden / cited 证据条数。 */
  evidenceRoles?: { golden: number; cited: number };
  /** v6：回答引用证据中解析失败/缺失的条数（不中断判定）。 */
  missingCitedSources?: number;
  /** 实际送审判官的来源条数（服务端解析后）。 */
  sourceCount: number;
  /** 判官输入预算截断情况；只标注测量限制，不改变判决。 */
  judgeInputTruncation?: JudgeInputTruncation;
  /** 本次实际发起的判定次数（1/3/5）。 */
  judgeRepeats?: number;
  /** 逐次判定明细，供审计与离线复盘。 */
  judgeAttempts?: FaithfulnessAttempt[];
  /** 采用结论那次尝试的原始输出（截断后）；失败时取首个失败尝试的。 */
  rawOutput?: string | null;
  rawTruncated?: boolean;
  /** 成功判定的次数（返回了可解析的 faithful 布尔值）。 */
  judgeSuccessfulAttempts?: number;
  /** 多数阵营票数 / 成功次数；全部失败时为 0。 */
  judgeAgreement?: number;
  /** 平票或成功次数不足：记为 judge_error，不混入回答错误。 */
  judgeDisagreement?: boolean;
  /** 成功次数 < 2（N=1 也会标 true）：该用例不计入稳定性分母。 */
  judgeLowAttempts?: boolean;
  /** 本用例全部判官尝试的真实用量（未调用判官时缺省）。 */
  usage?: LlmUsageSnapshot;
}

export interface FaithfulnessJudgeParams {
  question: string;
  answer: string;
  /** 传了就按传入的 sources 判（兼容旧调用方）。 */
  sources?: JudgeSource[];
  /** 没传 sources 时，按 golden 文档 docId 取 chunk。 */
  expectedDocIds?: string[];
  /** 没传 sources 时，按回答实际引用的 docId 取 chunk。 */
  citedDocIds?: string[];
  /**
   * 回答实际引用的 chunkId（v4）。
   *
   * chunk 模式下是 DB chunk id，判官只读这一条；`doc:<documentId>`
   * 是 broad 文档模式，按整篇回退取 chunk。与 `citedDocIds` 同时传时
   * v4 优先用 chunkId，v3 忽略它保持旧口径。
   */
  citedChunkIds?: string[];
  /**
   * v5 correctness 的参照物（数据集 `expectedAnswer`）。
   *
   * 存在时走独立 correctness 分支，判官只读问题/回答/预期答案；
   * 不传且仍按 docId 调用时返回 `missing_reference`，不发起模型调用。
   */
  expectedAnswer?: string | null;
  /**
   * v8/v9 correctness 的判定范围（数据集 `requiredFacts`）。
   *
   * v8 走 correctness-v4，v9 走 correctness-v5 且只接受契约 v2
   * （每条带 essentiality 且至少一条 must_have）。缺失/为空或 v9 遇到
   * legacy_v1 时零模型调用返回 `missing_reference`，不计入准确率分母。
   */
  requiredFacts?: JudgeRequiredFact[] | null;
  /** 重复判定次数；不传读 EVAL_JUDGE_REPEATS，默认 3。 */
  repeats?: number;
  /** 显式指定输入规范版本（离线重判/审计用）；不传读 EVAL_JUDGE_SPEC。 */
  judgeSpecVersion?: string;
}

/** 判定口径：A 忠实度看来源，B 正确性看预期答案 / 知识库权威。 */
export type JudgePromptKind =
  | 'faithfulness'
  | 'correctness'
  | CorrectnessPromptKind;

/** 响应里的参照物类型；来源口径（旧调用方）不填。 */
export type JudgeReferenceKind =
  | 'expected_answer'
  | 'required_facts'
  | 'missing';

const MAX_JUDGE_DOCS = 10;

/** 只接受奇数，保证成功判定之间总有多数票。 */
export const JUDGE_REPEAT_OPTIONS = [1, 3, 5] as const;
const DEFAULT_JUDGE_REPEATS = 3;

/**
 * 判官提示词版本。
 *
 * 2026-11-24 人工抽检发现旧提示词只查「关键词是否出现」，会把错误归属
 * （把别的章节的路径/规则安到当前说法上）和自行补充的例子判成有据；
 * strict-v1 增加上下文、归属与例子三条硬约束。
 *
 * 2026-11-26 strict-v2：解码约束改为 jsonMode 结构化输出（提示词正文不变），
 * 版本号必须随之上调，否则运行快照无法区分「同提示词、不同解码约束」。
 *
 * 文本与版本自 2026-12-12 起迁到 `judge-prompts.ts`（seed 与运行时共用）；
 * 此处保留 re-export，既有调用方无需改 import。
 */
export {
  CORRECTNESS_PROMPT_VERSION,
  CORRECTNESS_V1_PROMPT_VERSION,
  CORRECTNESS_V1_SYSTEM_PROMPT,
  CORRECTNESS_SYSTEM_PROMPT,
  CORRECTNESS_V3_PROMPT_VERSION,
  CORRECTNESS_V3_SYSTEM_PROMPT,
  CORRECTNESS_V4_PROMPT_VERSION,
  CORRECTNESS_V4_SYSTEM_PROMPT,
  CORRECTNESS_V5_PROMPT_VERSION,
  CORRECTNESS_V5_SYSTEM_PROMPT,
  JUDGE_PROMPT_VERSION,
  JUDGE_SYSTEM_PROMPT,
  correctnessPromptForSpecVersion,
} from './judge-prompts';

import {
  CORRECTNESS_SYSTEM_PROMPT,
  CORRECTNESS_V1_SYSTEM_PROMPT,
  CORRECTNESS_V3_SYSTEM_PROMPT,
  CORRECTNESS_V4_SYSTEM_PROMPT,
  CORRECTNESS_V5_SYSTEM_PROMPT,
  JUDGE_PROMPT_VERSION,
  JUDGE_SYSTEM_PROMPT,
  assertCorrectnessPromptPairing,
  correctnessPromptForSpecVersion,
  type CorrectnessPromptKind,
} from './judge-prompts';

type ParsedFaithfulness = Pick<
  FaithfulnessResult,
  | 'faithful'
  | 'verdict'
  | 'verdictWarning'
  | 'score'
  | 'unsupportedClaims'
  | 'missingFacts'
  | 'gapFacts'
  | 'missingFactIds'
  | 'gapFactIds'
  | 'omittedSupportingFactIds'
  | 'reason'
>;

/**
 * 把「已解析成对象」的判官结果收敛到统一形状。
 * 文本解析与结构化解析共用，避免两条路对分值/声明的处理漂移。
 */
export function normalizeFaithfulnessVerdict(
  value: unknown,
): ParsedFaithfulness | null {
  if (!value || typeof value !== 'object') return null;
  const parsed = value as Record<string, unknown>;
  const parsedVerdict = parseCorrectnessVerdict(parsed.verdict);
  const verdict = parsedVerdict.verdict ?? undefined;
  const verdictWarning = parsedVerdict.unknownVerdict
    ? `unknown_verdict:${parsedVerdict.unknownVerdict}`
    : undefined;
  const explicitFaithful =
    typeof parsed.faithful === 'boolean' ? parsed.faithful : undefined;
  if (verdict === undefined && explicitFaithful === undefined) return null;

  // correctness-v3 以 verdict 为准；旧判官只看布尔 faithful。
  // incomplete 不是错误（不是 incorrect，也不标 faithful=false）；只有 incorrect 判 false。
  const faithful =
    verdict === undefined
      ? explicitFaithful!
      : verdict === 'complete'
        ? true
        : verdict === 'incorrect'
          ? false
          : null;

  const rawScore = Number(parsed.score);
  const score = Number.isFinite(rawScore)
    ? Math.max(0, Math.min(1, rawScore))
    : faithful
      ? 1
      : 0;

  const unsupportedClaims = normalizeJudgeStringList(parsed.unsupportedClaims);
  const missingFacts = normalizeJudgeStringList(parsed.missingFacts);
  const gapFacts = normalizeJudgeStringList(parsed.gapFacts);
  const hasFactIdFields =
    parsed.missingFactIds !== undefined || parsed.gapFactIds !== undefined;
  const hasOmittedSupportingField =
    parsed.omittedSupportingFactIds !== undefined;
  const missingFactIds = normalizeJudgeStringList(parsed.missingFactIds);
  const gapFactIds = normalizeJudgeStringList(parsed.gapFactIds);
  const omittedSupportingFactIds = normalizeJudgeStringList(
    parsed.omittedSupportingFactIds,
  );

  return {
    faithful,
    ...(verdict !== undefined ? { verdict } : {}),
    ...(verdictWarning ? { verdictWarning } : {}),
    score: Number(score.toFixed(2)),
    unsupportedClaims,
    ...(verdict !== undefined ? { missingFacts, gapFacts } : {}),
    ...(verdict !== undefined && hasFactIdFields
      ? { missingFactIds, gapFactIds }
      : {}),
    ...(verdict !== undefined && hasOmittedSupportingField
      ? { omittedSupportingFactIds }
      : {}),
    reason: typeof parsed.reason === 'string' ? parsed.reason : '',
  };
}

function extractJudgeJsonObject(raw: string): Record<string, unknown> | null {
  const stripped = String(raw ?? '')
    .replace(/```json/gi, '')
    .replace(/```/g, '')
    .trim();
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try {
    const parsed: unknown = JSON.parse(stripped.slice(start, end + 1));
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** 解析 judge 输出；容忍 markdown code fence，非法输出返回 null。 */
export function parseJudgeOutput(raw: string): ParsedFaithfulness | null {
  const obj = extractJudgeJsonObject(raw);
  if (!obj) return null;
  return normalizeFaithfulnessVerdict(obj);
}

function unknownVerdictWarningOf(raw: string): string | undefined {
  const obj = extractJudgeJsonObject(raw);
  if (!obj) return undefined;
  const parsed = parseCorrectnessVerdict(obj.verdict);
  return parsed.unknownVerdict
    ? `unknown_verdict:${parsed.unknownVerdict}`
    : undefined;
}

/** judge 链调用可接收的回调配置（用量采集挂载点）。 */
interface JudgeInvokeConfig {
  callbacks?: unknown[];
}

type StructuredJudgeChain = {
  invoke(
    input: { input: string },
    config?: JudgeInvokeConfig,
  ): Promise<{
    raw?: unknown;
    parsed?: unknown;
  }>;
};

@Injectable()
export class RagFaithfulnessService {
  private readonly logger = new Logger(RagFaithfulnessService.name);
  private readonly chain;
  private readonly correctnessChain;
  private readonly correctnessV1Chain;
  private readonly correctnessV3Chain;
  private readonly correctnessV4Chain;
  private readonly correctnessV5Chain;
  private readonly structuredEnabled: boolean;
  private readonly structuredChain?: StructuredJudgeChain;
  private readonly structuredCorrectnessChain?: StructuredJudgeChain;
  private readonly structuredCorrectnessV1Chain?: StructuredJudgeChain;
  private readonly structuredCorrectnessV3Chain?: StructuredJudgeChain;
  private readonly structuredCorrectnessV4Chain?: StructuredJudgeChain;
  private readonly structuredCorrectnessV5Chain?: StructuredJudgeChain;

  constructor(
    private readonly configService: ConfigService,
    private readonly ragService: RagService,
  ) {
    // 与聊天链路共用同一套兜底：容器里没有 Ollama，漏配 AI_LLM_TYPE
    // 时不能退回 localhost，否则判官 100% fetch failed。
    const llmConfig = resolveLlmConfig(this.configService);

    const model = createLLM(llmConfig, { temperature: 0 });
    this.chain = this.buildChain(model, JUDGE_SYSTEM_PROMPT);
    this.correctnessChain = this.buildChain(model, CORRECTNESS_SYSTEM_PROMPT);
    this.correctnessV1Chain = this.buildChain(
      model,
      CORRECTNESS_V1_SYSTEM_PROMPT,
    );
    this.correctnessV3Chain = this.buildChain(
      model,
      CORRECTNESS_V3_SYSTEM_PROMPT,
    );
    this.correctnessV4Chain = this.buildChain(
      model,
      CORRECTNESS_V4_SYSTEM_PROMPT,
    );
    this.correctnessV5Chain = this.buildChain(
      model,
      CORRECTNESS_V5_SYSTEM_PROMPT,
    );

    // 必须显式 jsonMode：@langchain/openai 对非 gpt 模型默认用 jsonSchema，
    // 而 DeepSeek 实测对 jsonSchema 返回 400。
    this.structuredEnabled = structuredOutputEnabled(
      this.configService.get<string>('EVAL_JUDGE_STRUCTURED_OUTPUT'),
    );
    if (this.structuredEnabled) {
      this.structuredChain = this.buildStructuredChain(
        model,
        JUDGE_SYSTEM_PROMPT,
      );
      this.structuredCorrectnessChain = this.buildStructuredChain(
        model,
        CORRECTNESS_SYSTEM_PROMPT,
      );
      this.structuredCorrectnessV1Chain = this.buildStructuredChain(
        model,
        CORRECTNESS_V1_SYSTEM_PROMPT,
      );
      this.structuredCorrectnessV3Chain = this.buildStructuredChain(
        model,
        CORRECTNESS_V3_SYSTEM_PROMPT,
      );
      this.structuredCorrectnessV4Chain = this.buildStructuredChain(
        model,
        CORRECTNESS_V4_SYSTEM_PROMPT,
      );
      this.structuredCorrectnessV5Chain = this.buildStructuredChain(
        model,
        CORRECTNESS_V5_SYSTEM_PROMPT,
      );
    }
  }

  private buildChain(
    model: ReturnType<typeof createLLM>,
    systemPrompt: string,
  ) {
    const prompt = ChatPromptTemplate.fromMessages([
      // 用 SystemMessage 实例而不是模板字符串：
      // prompt 里的 JSON 花括号会被 ChatPromptTemplate 当成变量占位符。
      new SystemMessage(systemPrompt),
      ['human', '{input}'],
    ]);
    return prompt.pipe(model).pipe(new StringOutputParser());
  }

  private buildStructuredChain(
    model: ReturnType<typeof createLLM>,
    systemPrompt: string,
  ): StructuredJudgeChain {
    const prompt = ChatPromptTemplate.fromMessages([
      new SystemMessage(systemPrompt),
      ['human', '{input}'],
    ]);
    return prompt.pipe(
      model.withStructuredOutput(FAITHFULNESS_JUDGE_SCHEMA, {
        method: 'jsonMode',
        includeRaw: true,
      }),
    ) as unknown as StructuredJudgeChain;
  }

  async judge(params: FaithfulnessJudgeParams): Promise<FaithfulnessResult> {
    // 默认口径跟随答案事实契约开关：开启时新调用默认输入 v9 / correctness-v5；
    // 关闭时保持旧默认 v7 / correctness-v3。显式请求/环境变量始终优先，
    // 显式 v8 / correctness-v4 仍可用于历史回放。
    const switchDefault: JudgeSpecVersion =
      getAiConfig('switches.answerFactContractEnabled') === true ? 'v9' : 'v7';
    const specVersion = resolveJudgeSpecVersion(
      params.judgeSpecVersion ??
        this.configService.get<string>('EVAL_JUDGE_SPEC'),
      switchDefault,
    );
    const expectedAnswer =
      typeof params.expectedAnswer === 'string' &&
      params.expectedAnswer.trim().length > 0
        ? params.expectedAnswer
        : null;
    const hasSources =
      Array.isArray(params.sources) && params.sources.length > 0;
    const hasReferenceInputs =
      (params.expectedDocIds?.length ?? 0) > 0 ||
      (params.citedDocIds?.length ?? 0) > 0 ||
      (params.citedChunkIds?.length ?? 0) > 0;

    // v8/v9 correctness：判定范围只来自契约必答事实；缺失即缺参照物，
    // 既不是判官失败也不是回答错误，零模型调用直接标 missing_reference。
    // v9 只接受契约 v2：legacy_v1（缺 essentiality / 无 must_have）同样
    // 标 missing_reference，绝不推断默认等级或静默降级。
    if (specVersion === 'v8' || specVersion === 'v9') {
      const hasRequiredFacts =
        Array.isArray(params.requiredFacts) && params.requiredFacts.length > 0;
      if (!hasRequiredFacts) {
        return this.missingReferenceResult(specVersion);
      }
      if (specVersion === 'v9' && !isRequiredFactsV2(params.requiredFacts)) {
        this.logger.warn(
          '[faithfulness] v9 requires required_facts_v2; received legacy_v1/invalid facts, marked missing_reference',
        );
        return this.missingReferenceResult(specVersion);
      }
      return this.judgeCorrectness(params, null, specVersion);
    }

    // v5–v7 correctness：有预期答案即走正确性口径；v6/v7 额外装配角色证据。
    if (
      (specVersion === 'v5' || specVersion === 'v6' || specVersion === 'v7') &&
      expectedAnswer
    ) {
      return this.judgeCorrectness(params, expectedAnswer, specVersion);
    }

    // v5–v7 下按 docId/chunkId 发起、却没有预期答案：用例缺参照物，
    // 既不是判官失败也不是回答错误，直接标 missing_reference。
    if (
      (specVersion === 'v5' || specVersion === 'v6' || specVersion === 'v7') &&
      !hasSources &&
      hasReferenceInputs
    ) {
      return this.missingReferenceResult(specVersion);
    }

    const sources = await this.resolveSources(params, specVersion);
    if (sources.length === 0) {
      return {
        faithful: null,
        score: null,
        unsupportedClaims: [],
        reason: 'no_sources',
        errorKind: 'not_applicable',
        judgeSpecVersion: specVersion,
        judgePromptVersion: JUDGE_PROMPT_VERSION,
        sourceCount: 0,
      };
    }

    const judgeInput = buildJudgeInput({
      question: params.question,
      answer: params.answer,
      sources,
      expectedDocIds: params.expectedDocIds,
      citedDocIds: params.citedDocIds,
      specVersion,
    });
    const judgeInputTruncation = judgeInput.truncation;

    const repeats = this.resolveJudgeRepeats(params.repeats);
    // 一个 judge() 调用共享一个 collector：N 次尝试自然求和，失败尝试只计调用数。
    const usage = new LlmUsageCollector('judge');
    // 并行发起同一输入的 N 次判定；聚合只在这里做一次，在线/离线共用。
    const attempts = await Promise.all(
      Array.from({ length: repeats }, () =>
        this.runJudgeAttempt(judgeInput.input, usage, 'faithfulness'),
      ),
    );

    return this.aggregateAttempts(attempts, {
      repeats,
      judgeInputHash: judgeInput.judgeInputHash,
      judgeSpecVersion: specVersion,
      judgePromptVersion: JUDGE_PROMPT_VERSION,
      sourceCount: judgeInput.sourceCount,
      judgeInputTruncation,
      usage: usage.snapshot(),
    });
  }

  /**
   * v5–v9 正确性判定。
   *
   * v5：输入只有问题、回答、预期答案（仅对照，不拼文档）。
   * v6/v7：装配 golden/cited 角色证据；golden 请求了却解析不到时显式
   * `evidence_unavailable`，不调用模型、不静默降级；cited 缺失只计数。
   * v8：输入改为 QUESTION/ANSWER/REQUIRED_FACTS + 角色证据，不含 EXPECTED_ANSWER。
   * v9：同 v8 的证据与变量结构，REQUIRED_FACTS 带 essentiality 分组。
   */
  private async judgeCorrectness(
    params: FaithfulnessJudgeParams,
    expectedAnswer: string | null,
    specVersion: JudgeSpecVersion,
  ): Promise<FaithfulnessResult> {
    const prompt = correctnessPromptForSpecVersion(specVersion);
    assertCorrectnessPromptPairing(specVersion, prompt.promptKind);
    const promptTarget: JudgePromptKind = prompt.promptKind;
    let judgeInput: ReturnType<typeof buildJudgeInput>;
    let evidenceRoles: { golden: number; cited: number } | undefined;
    let missingCitedSources: number | undefined;
    const usesEvidence =
      specVersion === 'v6' ||
      specVersion === 'v7' ||
      specVersion === 'v8' ||
      specVersion === 'v9';

    if (usesEvidence) {
      const evidence = await resolveJudgeEvidence(this.ragService, params);
      if (evidence.goldenRequested && evidence.golden.length === 0) {
        return this.evidenceUnavailableResult(specVersion);
      }
      judgeInput = buildJudgeInput({
        question: params.question,
        answer: params.answer,
        ...(specVersion === 'v8' || specVersion === 'v9'
          ? { requiredFacts: params.requiredFacts }
          : { expectedAnswer }),
        referenceSources: evidence.golden,
        citedSources: evidence.cited,
        specVersion,
      });
      judgeInput.truncation.missingCitedSources = evidence.missingCitedSources;
      missingCitedSources = evidence.missingCitedSources;
      evidenceRoles = {
        golden: judgeInput.truncation.goldenSources ?? 0,
        cited: judgeInput.truncation.citedSources ?? 0,
      };
    } else {
      judgeInput = buildJudgeInput({
        question: params.question,
        answer: params.answer,
        expectedAnswer,
        specVersion,
      });
    }

    const repeats = this.resolveJudgeRepeats(params.repeats);
    const usage = new LlmUsageCollector('judge');
    const attempts = await Promise.all(
      Array.from({ length: repeats }, () =>
        this.runJudgeAttempt(judgeInput.input, usage, promptTarget),
      ),
    );

    return this.aggregateAttempts(attempts, {
      repeats,
      judgeInputHash: judgeInput.judgeInputHash,
      judgeSpecVersion: specVersion,
      judgePromptVersion: prompt.version,
      referenceKind:
        specVersion === 'v8' || specVersion === 'v9'
          ? 'required_facts'
          : 'expected_answer',
      sourceCount: judgeInput.sourceCount,
      judgeInputTruncation: judgeInput.truncation,
      evidenceRoles,
      missingCitedSources,
      usage: usage.snapshot(),
    });
  }

  /** v6：golden 证据不可用，零模型调用显式失败，不计入准确率分母。 */
  private evidenceUnavailableResult(
    specVersion: JudgeSpecVersion,
  ): FaithfulnessResult {
    return {
      faithful: null,
      score: null,
      unsupportedClaims: [],
      reason: 'judge_error',
      error: 'golden_evidence_unavailable',
      errorKind: 'evidence_unavailable',
      judgeSpecVersion: specVersion,
      judgePromptVersion: correctnessPromptForSpecVersion(specVersion).version,
      referenceKind:
        specVersion === 'v8' || specVersion === 'v9'
          ? 'required_facts'
          : 'expected_answer',
      evidenceRoles: { golden: 0, cited: 0 },
      sourceCount: 0,
      judgeInputTruncation: {
        truncatedSources: 0,
        droppedSources: 0,
        answerTruncated: false,
        expectedAnswerTruncated: false,
        goldenSources: 0,
        citedSources: 0,
      },
    };
  }

  /** 缺参照物：零模型调用，不计入准确率分母。 */
  private missingReferenceResult(
    specVersion: JudgeSpecVersion,
  ): FaithfulnessResult {
    return {
      faithful: null,
      score: null,
      unsupportedClaims: [],
      reason: 'missing_reference',
      errorKind: 'not_applicable',
      judgeSpecVersion: specVersion,
      judgePromptVersion: correctnessPromptForSpecVersion(specVersion).version,
      referenceKind: 'missing',
      sourceCount: 0,
    };
  }

  /** 解析重复次数：显式传入 > EVAL_JUDGE_REPEATS > 默认 3；非法值告警后回落。 */
  private resolveJudgeRepeats(requested?: number): number {
    if (requested !== undefined) {
      if ((JUDGE_REPEAT_OPTIONS as readonly number[]).includes(requested)) {
        return requested;
      }
      this.logger.warn(
        `[faithfulness] repeats=${String(requested)} not allowed (1/3/5), falling back to ${DEFAULT_JUDGE_REPEATS}`,
      );
      return DEFAULT_JUDGE_REPEATS;
    }

    const raw = this.configService.get<string | number>('EVAL_JUDGE_REPEATS');
    if (raw === undefined || raw === null || raw === '') {
      return DEFAULT_JUDGE_REPEATS;
    }
    const parsed = Number(raw);
    if ((JUDGE_REPEAT_OPTIONS as readonly number[]).includes(parsed)) {
      return parsed;
    }
    this.logger.warn(
      `[faithfulness] EVAL_JUDGE_REPEATS=${String(raw)} not allowed (1/3/5), falling back to ${DEFAULT_JUDGE_REPEATS}`,
    );
    return DEFAULT_JUDGE_REPEATS;
  }

  /** 单次判定：把解析失败与调用异常都收敛为一次「失败尝试」，不中断其它并行判定。 */
  private async runJudgeAttempt(
    input: string,
    usage: LlmUsageCollector,
    promptKind: JudgePromptKind,
  ): Promise<FaithfulnessAttempt> {
    try {
      const { raw, parsed } = await this.invokeJudge(input, usage, promptKind);
      const captured = captureJudgeRawOutput(raw);
      // 结构化结果为空时，用同一次原始输出走既有文本解析（不再发一次请求）。
      const verdict = parsed ?? parseJudgeOutput(raw);
      if (!verdict) {
        const verdictWarning = unknownVerdictWarningOf(raw);
        this.logger.warn(
          verdictWarning
            ? `[faithfulness] judge output has ${verdictWarning}`
            : '[faithfulness] judge output is not valid JSON',
        );
        return {
          faithful: null,
          score: null,
          reason: 'judge_parse_failed',
          error: verdictWarning ? verdictWarning : String(raw).slice(0, 500),
          ...(verdictWarning ? { verdictWarning } : {}),
          errorKind: 'output_format',
          ...captured,
        };
      }
      return { ...verdict, ...captured };
    } catch (err) {
      this.logger.warn(
        `[faithfulness] judge call failed: ${(err as Error)?.message ?? err}`,
      );
      return {
        faithful: null,
        score: null,
        reason: 'judge_error',
        error: String((err as Error)?.message ?? err).slice(0, 500),
        errorKind: classifyJudgeError(err),
      };
    }
  }

  /**
   * 发起一次判官调用。
   *
   * 结构化优先；provider 拒绝结构化请求（4xx 等）或链本身异常时，
   * 降级为原有文本链重发一次，不能因为解码约束把整条评测判失败。
   */
  /**
   * 口径 → 链的唯一分发点；与 prompt 版本映射同源，避免两处各写一份三元式。
   */
  private chainsForPromptKind(promptKind: JudgePromptKind) {
    switch (promptKind) {
      case 'correctness-v5':
        return {
          textChain: this.correctnessV5Chain,
          structuredChain: this.structuredCorrectnessV5Chain,
        };
      case 'correctness-v4':
        return {
          textChain: this.correctnessV4Chain,
          structuredChain: this.structuredCorrectnessV4Chain,
        };
      case 'correctness-v3':
        return {
          textChain: this.correctnessV3Chain,
          structuredChain: this.structuredCorrectnessV3Chain,
        };
      case 'correctness-v1':
        return {
          textChain: this.correctnessV1Chain,
          structuredChain: this.structuredCorrectnessV1Chain,
        };
      case 'correctness':
      case 'correctness-v2':
        return {
          textChain: this.correctnessChain,
          structuredChain: this.structuredCorrectnessChain,
        };
      case 'faithfulness':
      default:
        return {
          textChain: this.chain,
          structuredChain: this.structuredChain,
        };
    }
  }

  private async invokeJudge(
    input: string,
    usage: LlmUsageCollector,
    promptKind: JudgePromptKind,
  ): Promise<{ raw: string; parsed: ParsedFaithfulness | null }> {
    const callbacks = [usage];
    const { textChain, structuredChain } = this.chainsForPromptKind(promptKind);
    if (this.structuredEnabled && structuredChain) {
      try {
        const result = await structuredChain.invoke({ input }, { callbacks });
        const raw = rawOutputText(result?.raw);
        const parsed = normalizeFaithfulnessVerdict(result?.parsed);
        if (!parsed) {
          this.logger.warn(
            '[faithfulness] structured output rejected by schema, falling back to text parse',
          );
        }
        return { raw, parsed };
      } catch (err) {
        this.logger.warn(
          `[faithfulness] structured judge call failed, falling back to text: ${
            (err as Error)?.message ?? err
          }`,
        );
      }
    }

    const raw = await textChain.invoke({ input }, { callbacks });
    return { raw, parsed: null };
  }

  /**
   * 多数聚合。
   *
   * - 成功 0 次：沿用失败分类，judge_error；
   * - 成功不足 2 次（N>1）：判官_error + judge_disagreement，保留逐次错误类型；
   * - 平票：同上，但 errorKind 取首个失败类型（没有失败则 output_format）；
   * - 否则取多数阵营的首次结果。N=1 成功时等价旧行为。
   */
  private aggregateAttempts(
    attempts: FaithfulnessAttempt[],
    base: {
      repeats: number;
      judgeInputHash: string;
      judgeSpecVersion: JudgeSpecVersion;
      judgePromptVersion: string;
      referenceKind?: JudgeReferenceKind;
      sourceCount: number;
      judgeInputTruncation: JudgeInputTruncation;
      evidenceRoles?: { golden: number; cited: number };
      missingCitedSources?: number;
      usage: LlmUsageSnapshot;
    },
  ): FaithfulnessResult {
    const voteKey = (attempt: FaithfulnessAttempt): string | null =>
      attempt.verdict !== undefined
        ? attempt.verdict
        : attempt.faithful !== null
          ? String(attempt.faithful)
          : null;
    // reference_gap 的 faithful 为 null，但它是成功判定，不是判官失败。
    const successes = attempts.filter(
      (attempt): attempt is FaithfulnessAttempt => voteKey(attempt) !== null,
    );
    const failures = attempts.filter((attempt) => voteKey(attempt) === null);
    const counts = new Map<string, number>();
    for (const attempt of successes) {
      const key = voteKey(attempt)!;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    let majorityKey: string | null = null;
    let majorityVotes = 0;
    for (const [key, count] of counts.entries()) {
      if (count > majorityVotes) {
        majorityKey = key;
        majorityVotes = count;
      }
    }
    if (successes.length > 0 && majorityVotes * 2 <= successes.length) {
      majorityKey = null;
    }
    const judgeAgreement =
      successes.length > 0
        ? Math.round((majorityVotes / successes.length) * 100) / 100
        : 0;

    const common = {
      judgeInputHash: base.judgeInputHash,
      judgeSpecVersion: base.judgeSpecVersion,
      judgePromptVersion: base.judgePromptVersion,
      referenceKind: base.referenceKind,
      sourceCount: base.sourceCount,
      judgeInputTruncation: base.judgeInputTruncation,
      ...(base.evidenceRoles ? { evidenceRoles: base.evidenceRoles } : {}),
      ...(base.missingCitedSources !== undefined
        ? { missingCitedSources: base.missingCitedSources }
        : {}),
      judgeRepeats: base.repeats,
      judgeAttempts: attempts,
      judgeSuccessfulAttempts: successes.length,
      judgeAgreement,
      judgeLowAttempts: successes.length < 2,
      usage: base.usage,
    };

    if (successes.length === 0) {
      const first = failures[0];
      return {
        ...common,
        faithful: null,
        score: null,
        unsupportedClaims: [],
        reason: 'judge_error',
        error: first?.error,
        ...(first?.verdictWarning
          ? { verdictWarning: first.verdictWarning }
          : {}),
        errorKind: first?.errorKind ?? 'output_format',
        rawOutput: first?.rawOutput ?? null,
        rawTruncated: first?.rawTruncated ?? false,
        judgeDisagreement: false,
      };
    }

    if (base.repeats > 1 && successes.length < 2) {
      return {
        ...common,
        faithful: null,
        score: null,
        unsupportedClaims: [],
        reason: 'judge_disagreement',
        error: failures[0]?.error,
        ...(failures[0]?.verdictWarning
          ? { verdictWarning: failures[0].verdictWarning }
          : {}),
        errorKind: failures[0]?.errorKind ?? 'output_format',
        rawOutput: failures[0]?.rawOutput ?? null,
        rawTruncated: failures[0]?.rawTruncated ?? false,
        judgeDisagreement: true,
      };
    }

    if (majorityKey === null) {
      return {
        ...common,
        faithful: null,
        score: null,
        unsupportedClaims: [],
        reason: 'judge_disagreement',
        error: failures[0]?.error,
        ...(failures[0]?.verdictWarning
          ? { verdictWarning: failures[0].verdictWarning }
          : {}),
        errorKind: failures[0]?.errorKind ?? 'output_format',
        rawOutput: failures[0]?.rawOutput ?? null,
        rawTruncated: failures[0]?.rawTruncated ?? false,
        judgeDisagreement: true,
      };
    }

    const winner = successes.find(
      (attempt) => voteKey(attempt) === majorityKey,
    )!;
    return {
      ...common,
      faithful: winner.faithful,
      ...(winner.verdict !== undefined ? { verdict: winner.verdict } : {}),
      ...(winner.verdictWarning
        ? { verdictWarning: winner.verdictWarning }
        : {}),
      score: winner.score,
      unsupportedClaims: winner.unsupportedClaims ?? [],
      ...(winner.missingFacts !== undefined
        ? { missingFacts: winner.missingFacts }
        : {}),
      ...(winner.gapFacts !== undefined ? { gapFacts: winner.gapFacts } : {}),
      ...(winner.missingFactIds !== undefined
        ? { missingFactIds: winner.missingFactIds }
        : {}),
      ...(winner.gapFactIds !== undefined
        ? { gapFactIds: winner.gapFactIds }
        : {}),
      ...(winner.omittedSupportingFactIds !== undefined
        ? { omittedSupportingFactIds: winner.omittedSupportingFactIds }
        : {}),
      reason: winner.reason,
      rawOutput: winner.rawOutput ?? null,
      rawTruncated: winner.rawTruncated ?? false,
      judgeDisagreement: false,
    };
  }

  /**
   * 来源解析：传了 sources 就用传入的；否则按 docId/chunkId 取 chunk。
   *
   * golden 文档取全量 chunk（判分参照系）；v4 起被引用文档只取
   * citation 里的那一条 chunk，不再展开整篇；`doc:` 前缀（broad 文档
   * 模式）回退为整篇。docId 去重并限流（最多 10 篇），避免一次判官
   * 调用扫全库。
   */
  private async resolveSources(
    params: FaithfulnessJudgeParams,
    specVersion: JudgeSpecVersion,
  ): Promise<JudgeSource[]> {
    if (Array.isArray(params.sources) && params.sources.length > 0) {
      return params.sources;
    }

    const expectedDocIds = resolveJudgeDocIds(
      params.expectedDocIds,
      [],
      MAX_JUDGE_DOCS,
    );
    const expectedDocIdSet = new Set(expectedDocIds);
    const sources: JudgeSource[] = [];

    for (const docId of expectedDocIds) {
      const chunks = await this.ragService
        .getChunksByDocId(docId)
        .catch(() => []);
      for (const chunk of chunks) {
        sources.push({
          title: chunk.title,
          docId: chunk.docId,
          content: chunk.content,
        });
      }
    }

    const citedChunkIds = resolveJudgeChunkIds(params.citedChunkIds);
    const preciseChunkIds: string[] = [];
    const documentModeDocIds: string[] = [];
    for (const chunkId of citedChunkIds) {
      if (chunkId.startsWith(DOCUMENT_CHUNK_PREFIX)) {
        documentModeDocIds.push(chunkId.slice(DOCUMENT_CHUNK_PREFIX.length));
      } else {
        preciseChunkIds.push(chunkId);
      }
    }

    // 已被精确 chunk 覆盖的文档不再整篇展开，否则 v4 会退化成 v3。
    const coveredDocIdSet = new Set<string>();
    if (
      (specVersion === 'v4' || specVersion === 'v6' || specVersion === 'v7') &&
      preciseChunkIds.length > 0
    ) {
      const chunks = await this.ragService
        .getChunksByIds(preciseChunkIds)
        .catch(() => []);
      for (const chunk of chunks) {
        coveredDocIdSet.add(chunk.docId);
        // golden 文档已整篇进入判官输入，同段不再重复。
        if (expectedDocIdSet.has(chunk.docId)) continue;
        sources.push({
          title: chunk.title,
          docId: chunk.docId,
          content: chunk.content,
        });
      }
    }

    // v3 的旧口径，以及没有精确 chunkId 的调用方（含 broad 文档模式）。
    const citedDocIds = resolveJudgeDocIds(
      [],
      [...documentModeDocIds, ...(params.citedDocIds ?? [])],
      MAX_JUDGE_DOCS,
    ).filter(
      (docId) => !expectedDocIdSet.has(docId) && !coveredDocIdSet.has(docId),
    );
    for (const docId of citedDocIds) {
      const chunks = await this.ragService
        .getChunksByDocId(docId)
        .catch(() => []);
      for (const chunk of chunks) {
        sources.push({
          title: chunk.title,
          docId: chunk.docId,
          content: chunk.content,
        });
      }
    }
    return sources;
  }
}
