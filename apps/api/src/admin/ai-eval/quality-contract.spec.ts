import {
  AiEvalDatasetService,
  CURRENT_METRIC_SPEC_VERSION,
} from './ai-eval-dataset.service';
import { emptyUsageSnapshot } from '@api/common/ai/usage-collector';
import {
  ANSWER_ACCURACY_V6_DIAGNOSTIC_METRICS,
  ANSWER_ACCURACY_V6_RELEASE_METRICS,
  AUTHORITY_RULES,
  ENUM_VALUES,
  ENTRY_STATES,
  METRIC_FAMILIES,
  PENDING_CONSUMERS,
  STATE_TRANSITIONS,
  SUMMARY_KEYS,
  TERMINAL_STATES,
  TERMS,
  comparabilityIssues,
  runTraceabilityIssues,
  summaryContractViolations,
} from './quality-contract.registry';

/**
 * 契约门禁（requirements 见 ai-quality/loop-contract spec）：
 * - summary 的 key 只能来自注册表；新增字段未登记即红
 * - 指标族与版本一一配对；summary 缺 metricFamily 即违约
 * - 状态机无死状态；FIXED_PENDING_VERIFY 有自动出边
 * - 对外数字可溯源；缺版本时比较入口被禁用
 *
 * 断言调用真实 buildSummary / buildExternalSummary，而不是手抄 key 列表：
 * 构造逻辑变了、注册表没跟上，测试就红。
 */
function makeService(): AiEvalDatasetService {
  // 两个摘要构造函数都不碰依赖：buildSummary 只读 env，buildExternalSummary
  // 在 baselineRunId=null 时不查库。用空依赖即可，避免把测试绑在 mock 上。
  return new AiEvalDatasetService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {
      listForAgreement: jest.fn().mockResolvedValue([]),
    } as any,
    {
      publish: jest.fn().mockResolvedValue({ version: { id: 'dv-test' } }),
    } as any,
  );
}

function internalSummary(
  overrides: Record<string, unknown> = {},
): Record<string, any> {
  const service = makeService();
  return (service as any).buildSummary({
    mode: 'STORED',
    baselineRunId: null,
    total: 10,
    solved: 6,
    partial: 1,
    unsolved: 1,
    judgeErrors: 1,
    judgeErrorKinds: { timeout: 1 },
    executionErrors: 1,
    executionErrorKinds: { live_call: 1 },
    passRate: 0.6,
    caseVerdicts: [],
    baseline: null,
    usage: {
      estimatedTokens: 100,
      promptTokens: 60,
      completionTokens: 40,
      budget: 10_000,
      exceeded: false,
      // 真实账本与估算账本并存（5.2）：判官拿到真实用量，聊天没有。
      real: {
        chat: emptyUsageSnapshot('chat'),
        judge: {
          role: 'judge',
          calls: 1,
          measuredCalls: 1,
          unavailableCalls: 0,
          promptTokens: 60,
          completionTokens: 40,
          totalTokens: 100,
        },
      },
    },
    failureCategory: undefined,
    ...overrides,
  });
}

async function externalSummary(
  metricSpecVersion = '8',
): Promise<Record<string, any>> {
  const service = makeService();
  return (service as any).buildExternalSummary(
    {
      id: 'run-ext-1',
      baselineRunId: null,
      datasetSnapshot: {
        hash: 'fp-1234',
        cases: [{ caseId: 'q1', question: 'x', expectedDocIds: [] }],
      },
      codeVersion: 'sha-abc',
      gateMode: 'shadow',
      judgeSpecVersion: 'task-judge-v2',
      metricSpecVersion,
      scope: 'full',
    },
    [
      { caseId: 'q1', answerVerdict: 'correct', grounding: 'kb', reason: 'ok' },
      {
        caseId: 'q2',
        answerVerdict: 'judge_error',
        judgeErrorKind: 'timeout',
        grounding: 'unknown',
        reason: 'timeout',
      },
      {
        caseId: 'q3',
        answerVerdict: 'missing_reference',
        grounding: 'kb',
        reason: 'missing_reference',
      },
    ],
  );
}

describe('quality-contract 注册表', () => {
  describe('2.1 summary key ⊆ SUMMARY_KEYS', () => {
    it('内部 verdict3 摘要（含基线对比）的 key 全部已登记', () => {
      const base = internalSummary();
      expect(summaryContractViolations(base)).toEqual([]);

      const compared = internalSummary({
        baselineRunId: 'base-1',
        baseline: { passRate: 0.5, verdictByCase: new Map([['c1', 'solved']]) },
        caseVerdicts: [{ caseId: 'c1', verdict: 'unsolved' }],
      });
      expect(compared.newFailures).toBe(1);
      expect(summaryContractViolations(compared)).toEqual([]);
    });

    it('外部 answer_accuracy 摘要的 key 全部已登记', async () => {
      const summary = await externalSummary();
      expect(summary.metricFamily).toBe('answer_accuracy-v6');
      expect(summary.missingReference).toBe(1);
      expect(summary.accuracy).toBe(1);
      expect(summary.mustHaveCompleteness).toBe(1);
      expect(summaryContractViolations(summary)).toEqual([]);
    });

    it('回滚口径 spec 7 的 answer_accuracy-v5 摘要 key 也全部已登记', async () => {
      const summary = await externalSummary('7');
      expect(summary.metricFamily).toBe('answer_accuracy-v5');
      expect(summary.metricSpecVersion).toBe('7');
      expect(summaryContractViolations(summary)).toEqual([]);
    });

    it('回滚口径 spec 6 的 answer_accuracy-v4 摘要 key 也全部已登记', async () => {
      const summary = await externalSummary('6');
      expect(summary.metricFamily).toBe('answer_accuracy-v4');
      expect(summary.metricSpecVersion).toBe('6');
      expect(summaryContractViolations(summary)).toEqual([]);
    });

    it('未登记的 summary key 会被门禁指出', () => {
      const summary = { ...internalSummary(), surpriseField: 1 };
      expect(summaryContractViolations(summary)).toEqual([
        'unregistered summary key: surpriseField',
      ]);
    });

    it('每个族至少登记一个 key，且两族 key 集合不共用同名口径字段', () => {
      expect(Object.keys(SUMMARY_KEYS).sort()).toEqual(
        [
          'answer_accuracy-v3',
          'answer_accuracy-v4',
          'answer_accuracy-v5',
          'answer_accuracy-v6',
          'verdict3',
        ].sort(),
      );
      for (const keys of Object.values(SUMMARY_KEYS)) {
        expect(keys.length).toBeGreaterThan(0);
      }
      // 同名字段必须带族标识（metricFamily 两边都有）。
      expect(SUMMARY_KEYS.verdict3).toContain('metricFamily');
      expect(SUMMARY_KEYS['answer_accuracy-v3']).toContain('metricFamily');
      expect(SUMMARY_KEYS['answer_accuracy-v4']).toContain('metricFamily');
      expect(SUMMARY_KEYS['answer_accuracy-v5']).toContain('metricFamily');
      expect(SUMMARY_KEYS['answer_accuracy-v6']).toContain('metricFamily');
    });
  });

  describe('2.2 指标族与版本一一配对', () => {
    it('族版本唯一，且只有运行时族能写 summary', () => {
      const entries = Object.entries(METRIC_FAMILIES);
      const versions = entries.map(([, value]) => value.version);
      expect(new Set(versions).size).toBe(versions.length);

      const runtimeFamilies = entries
        .map(([, value]) => value.summaryFamily)
        .filter(
          (
            value,
          ): value is
            | 'verdict3'
            | 'answer_accuracy-v3'
            | 'answer_accuracy-v4'
            | 'answer_accuracy-v5'
            | 'answer_accuracy-v6' => value !== null,
        );
      expect(new Set(runtimeFamilies).size).toBe(runtimeFamilies.length);
      expect(runtimeFamilies.sort()).toEqual(
        [
          'answer_accuracy-v3',
          'answer_accuracy-v4',
          'answer_accuracy-v5',
          'answer_accuracy-v6',
          'verdict3',
        ].sort(),
      );
    });

    it('真实摘要的族/版本与注册表一致', async () => {
      const internal = internalSummary();
      expect(METRIC_FAMILIES.verdict3.summaryFamily).toBe(
        internal.metricFamily,
      );
      expect(internal.metricSpecVersion).toBe(
        METRIC_FAMILIES.verdict3.summarySpecVersion,
      );

      const external = await externalSummary();
      expect(METRIC_FAMILIES['answer_accuracy-v6'].summaryFamily).toBe(
        external.metricFamily,
      );
      expect(external.metricSpecVersion).toBe(
        METRIC_FAMILIES['answer_accuracy-v6'].summarySpecVersion,
      );
    });

    it('v6 放行与诊断指标定义齐全，注册表/服务端口径一致', async () => {
      expect(ANSWER_ACCURACY_V6_RELEASE_METRICS).toEqual([
        'mustHaveCompleteness',
        'mustHaveGroundedCorrectRate',
        'hitAt3',
      ]);
      expect(ANSWER_ACCURACY_V6_DIAGNOSTIC_METRICS).toEqual([
        'supportingCoverage',
        'factCoverage',
      ]);
      // 放行与诊断指标必须分账，不能共用一个名单。
      for (const key of ANSWER_ACCURACY_V6_DIAGNOSTIC_METRICS) {
        expect(ANSWER_ACCURACY_V6_RELEASE_METRICS).not.toContain(key);
        expect(SUMMARY_KEYS['answer_accuracy-v6']).toContain(key);
      }
      for (const key of ANSWER_ACCURACY_V6_RELEASE_METRICS) {
        expect(SUMMARY_KEYS['answer_accuracy-v6']).toContain(key);
      }
      expect(SUMMARY_KEYS['answer_accuracy-v6']).toContain(
        'omittedSupportingFactIds',
      );
      expect(METRIC_FAMILIES['answer_accuracy-v6'].summarySpecVersion).toBe(
        CURRENT_METRIC_SPEC_VERSION,
      );

      const summary = await externalSummary('8');
      expect(summary.metricFamily).toBe('answer_accuracy-v6');
      expect(summary.metricSpecVersion).toBe(CURRENT_METRIC_SPEC_VERSION);
      for (const key of [
        ...ANSWER_ACCURACY_V6_RELEASE_METRICS,
        ...ANSWER_ACCURACY_V6_DIAGNOSTIC_METRICS,
        'omittedSupportingFactIds',
      ]) {
        expect(summary).toHaveProperty(key);
      }
      // 快照没有 supporting/fact 事实时分母为 0，诊断指标写 null 而不是 0。
      expect(summary.supportingCoverage).toBeNull();
      expect(summary.factCoverage).toBeNull();
      expect(summaryContractViolations(summary)).toEqual([]);
    });

    it('answer_accuracy-v6 与指标规范版本 8 配对，旧族保留注册可读', () => {
      expect(METRIC_FAMILIES['answer_accuracy-v6'].summarySpecVersion).toBe(
        '8',
      );
      expect(CURRENT_METRIC_SPEC_VERSION).toBe('8');
      expect(
        summaryContractViolations({
          metricFamily: 'answer_accuracy-v6',
          metricSpecVersion: '8',
        }),
      ).toEqual([]);
      // 旧族保留注册用于历史读取/回滚，不能被新版本覆盖。
      expect(METRIC_FAMILIES['answer_accuracy-v5'].summarySpecVersion).toBe(
        '7',
      );
      expect(
        summaryContractViolations({
          metricFamily: 'answer_accuracy-v5',
          metricSpecVersion: '7',
        }),
      ).toEqual([]);
      expect(METRIC_FAMILIES['answer_accuracy-v4'].summarySpecVersion).toBe(
        '6',
      );
      expect(METRIC_FAMILIES['answer_accuracy-v3'].summarySpecVersion).toBe(
        '3',
      );
      expect(
        summaryContractViolations({
          metricFamily: 'answer_accuracy-v4',
          metricSpecVersion: '6',
        }),
      ).toEqual([]);
      expect(
        summaryContractViolations({
          metricFamily: 'answer_accuracy-v3',
          metricSpecVersion: '3',
        }),
      ).toEqual([]);
      // 新族与旧版本号错配必须被判违约。
      expect(
        summaryContractViolations({
          metricFamily: 'answer_accuracy-v6',
          metricSpecVersion: '7',
        }),
      ).toEqual(['metricSpecVersion 7 != registered 8']);
      expect(
        summaryContractViolations({
          metricFamily: 'answer_accuracy-v5',
          metricSpecVersion: '6',
        }),
      ).toEqual(['metricSpecVersion 6 != registered 7']);
    });

    it('缺 metricFamily 的 summary 判失败', () => {
      const { metricFamily: _omitted, ...withoutFamily } = internalSummary();
      expect(summaryContractViolations(withoutFamily)).toEqual([
        'metricFamily is missing',
      ]);
    });

    it('未登记的族或版本不匹配判失败', () => {
      expect(
        summaryContractViolations({
          ...internalSummary(),
          metricFamily: 'verdict4',
        }),
      ).toEqual(['metricFamily verdict4 is not registered']);

      expect(
        summaryContractViolations({
          ...internalSummary(),
          metricSpecVersion: 'verdict3-2',
        }),
      ).toEqual(['metricSpecVersion verdict3-2 != registered verdict3-1']);
    });
  });

  describe('2.3 状态机无死状态', () => {
    it('非终态至少一条出边，终态没有出边，转移目标都在册', () => {
      for (const [machine, transitions] of Object.entries(STATE_TRANSITIONS)) {
        const terminal =
          TERMINAL_STATES[machine as keyof typeof TERMINAL_STATES];
        for (const [state, edges] of Object.entries(transitions)) {
          if ((terminal as readonly string[]).includes(state)) {
            expect({ machine, state, edges }).toEqual({
              machine,
              state,
              edges: [],
            });
            continue;
          }
          expect({ machine, state, hasEdge: edges.length > 0 }).toEqual({
            machine,
            state,
            hasEdge: true,
          });
          for (const edge of edges) {
            expect(Object.keys(transitions)).toContain(edge.to);
          }
        }
      }
    });

    it('每个状态要么是入口，要么有入边', () => {
      for (const [machine, transitions] of Object.entries(STATE_TRANSITIONS)) {
        const entry = ENTRY_STATES[machine as keyof typeof ENTRY_STATES] ?? [];
        const targets = new Set<string>();
        for (const edges of Object.values(transitions)) {
          for (const edge of edges) targets.add(edge.to);
        }
        for (const state of Object.keys(transitions)) {
          expect({
            machine,
            state,
            reachable:
              (entry as readonly string[]).includes(state) ||
              targets.has(state),
          }).toEqual({ machine, state, reachable: true });
        }
      }
    });

    it('终态与入口都在状态表里注册', () => {
      for (const [machine, transitions] of Object.entries(STATE_TRANSITIONS)) {
        const known = Object.keys(transitions);
        for (const state of TERMINAL_STATES[
          machine as keyof typeof TERMINAL_STATES
        ]) {
          expect(known).toContain(state);
        }
        for (const state of ENTRY_STATES[
          machine as keyof typeof ENTRY_STATES
        ] ?? []) {
          expect(known).toContain(state);
        }
      }
    });

    it('FIXED_PENDING_VERIFY 由运行结果自动推进到 CLOSED 或打回', () => {
      const edges = STATE_TRANSITIONS.regressionStatus.FIXED_PENDING_VERIFY;
      const autoTargets = edges
        .filter((edge) => edge.trigger === 'auto')
        .map((edge) => edge.to);
      expect(autoTargets).toEqual(expect.arrayContaining(['CLOSED', 'OPEN']));
      // 不能只剩人工推进：至少一条自动出边指向终态。
      expect(autoTargets).toContain('CLOSED');
    });
  });

  describe('2.4 对外数字可溯源', () => {
    it('run 级必填字段齐全时无溯源缺口', async () => {
      const summary = await externalSummary();
      const trace = {
        id: 'run-ext-1',
        metricFamily: summary.metricFamily,
        metricSpecVersion: summary.metricSpecVersion,
        judgeSpecVersion: summary.judgeSpecVersion,
        datasetSnapshot: { hash: summary.datasetFingerprint },
        scope: summary.scope,
      };
      expect(runTraceabilityIssues(trace)).toEqual([]);
    });

    it('缺 judgeSpecVersion 时溯源失败且比较入口被禁用', () => {
      const trace = {
        id: 'run-1',
        metricFamily: 'verdict3',
        metricSpecVersion: 'verdict3-1',
        judgeSpecVersion: 'task-judge-v2',
        datasetSnapshot: { hash: 'fp-1' },
        scope: 'full',
      };
      expect(runTraceabilityIssues(trace)).toEqual([]);

      const missingVersion = { ...trace, judgeSpecVersion: null };
      expect(runTraceabilityIssues(missingVersion)).toEqual([
        'judgeSpecVersion',
      ]);
      expect(comparabilityIssues(trace, missingVersion)).toEqual([
        'b: judgeSpecVersion',
      ]);
    });

    it('跨族、版本不同、快照不同、scope 不同的 run 不可比较', () => {
      const base = {
        id: 'run-1',
        metricFamily: 'verdict3',
        metricSpecVersion: 'verdict3-1',
        judgeSpecVersion: 'task-judge-v2',
        datasetSnapshot: { hash: 'fp-1' },
        scope: 'full',
      };
      expect(comparabilityIssues(base, { ...base, id: 'run-2' })).toEqual([]);
      expect(
        comparabilityIssues(base, {
          ...base,
          id: 'run-ext',
          metricFamily: 'answer_accuracy-v3',
          metricSpecVersion: '3',
        }),
      ).toEqual(['cross-family comparison: verdict3 vs answer_accuracy-v3']);
      expect(
        comparabilityIssues(base, { ...base, metricSpecVersion: 'verdict3-2' }),
      ).toEqual(['metricSpecVersion mismatch']);
      expect(
        comparabilityIssues(base, {
          ...base,
          datasetSnapshot: { hash: 'fp-2' },
        }),
      ).toEqual(['datasetSnapshot.hash mismatch']);
      expect(comparabilityIssues(base, { ...base, scope: 'subset' })).toEqual([
        'scope mismatch',
      ]);
    });
  });

  describe('2.5 幽灵值清理与登记', () => {
    it('答案判定枚举登记 missing_reference，供 v5 分层分账', () => {
      expect(ENUM_VALUES['result.answerVerdict']).toEqual([
        'correct',
        'incomplete',
        'incorrect',
        'reference_gap',
        'missing_reference',
        'judge_error',
      ]);
    });

    it('运行级执行失败类别只登记实际产出值', () => {
      // 产出路径：executeRun 在 COMPLETED/CANCELLED 收尾时写 'live_call'。
      // 没有第二个写入方，登记表必须与写入值一一对应。
      expect(ENUM_VALUES['run.executionErrorKind']).toEqual(['live_call']);
    });

    it('AiScore 来源与量纲已登记；代码/API 评分未接入不登记', () => {
      // 写入方只有两人：人工分诊（HUMAN）与评测判官（LLM）。
      expect(ENUM_VALUES['aiScore.source']).toEqual(['HUMAN', 'LLM']);
      // binary：0/1 判定；graded：0..1 连续分。两者不能混读。
      expect(ENUM_VALUES['aiScore.valueKind']).toEqual(['binary', 'graded']);
    });

    it('只写不读的字段登记为待接入，且仍有产出路径', () => {
      expect(Object.keys(PENDING_CONSUMERS).sort()).toEqual([
        'metadata.evalRunId',
        'summary.usage',
      ]);
      for (const entry of Object.values(PENDING_CONSUMERS)) {
        expect(entry.owner.trim()).not.toBe('');
        expect(entry.reason.trim()).not.toBe('');
      }
      // 待接入不等于未产出：usage 仍必须出现在 summary 注册表里。
      expect(SUMMARY_KEYS.verdict3).toContain('usage');
    });
  });

  describe('1.2 术语与权威层级', () => {
    it('五个术语各有唯一义项，基线不得指对比运行', () => {
      expect(Object.keys(TERMS).sort()).toEqual(
        [
          'baseline',
          'comparisonRun',
          'currentVersion',
          'latestWrittenVersion',
          'pending',
        ].sort(),
      );
      expect(TERMS.baseline.meaning).toContain('按数据集登记');
      expect(TERMS.comparisonRun.meaning).toContain('对比');
      expect(TERMS.pending.meaning).toBe('reviewStatus = PENDING');
      expect(TERMS.currentVersion.meaning).toContain('activeVersion');
      expect(TERMS.latestWrittenVersion.meaning).toContain('最新写入');
    });

    it('权威层级六条齐全，且都禁止进入质量分', () => {
      expect(AUTHORITY_RULES).toHaveLength(6);
      const text = AUTHORITY_RULES.map((rule) => rule.rule).join('\n');
      expect(text).toContain('judge verdict');
      expect(text).toContain('人工标注');
      expect(text).toContain('failureKind');
      expect(text).toContain('AiScore');
      expect(text).toContain('parseQuality');
      expect(text).toContain('术语');
    });
  });
});
