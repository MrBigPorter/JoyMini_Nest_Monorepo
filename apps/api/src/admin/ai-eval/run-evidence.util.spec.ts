import {
  evaluateRunEvidence,
  type EvidenceConfig,
  type EvidenceRun,
} from './run-evidence.util';

const CONFIG: EvidenceConfig = {
  maxJudgeErrorRate: 0.02,
  minJudgeAgreement: 0.95,
  maxHarnessFailureRate: 0.05,
  currentMetricSpecVersion: '3',
};

function evidenceRun(overrides: Partial<EvidenceRun> = {}): EvidenceRun {
  return {
    id: 'run-1',
    status: 'COMPLETED',
    mode: 'EXTERNAL',
    scope: 'full',
    codeVersion: 'sha-abc',
    judgeSpecVersion: 'v2',
    metricSpecVersion: '3',
    datasetSnapshot: {
      hash: 'dataset-1',
      cases: [{ caseId: 'case-a' }, { caseId: 'case-b' }],
    },
    knowledgeFingerprint: 'fp-1',
    knowledgeSnapshot: {
      fingerprint: 'fp-1',
      docs: [],
      pendingActivation: [],
      stable: true,
      stableReason: 'stable',
    },
    summary: { judgeErrorRate: 0.01, judgeAgreement: 0.97 },
    ...overrides,
  };
}

const RESULTS = [{ judgeErrorKind: null }, { judgeErrorKind: 'timeout' }];

const RELEASE = {
  env: 'test',
  manifest: {
    env: 'test',
    codeSha: 'sha-abc',
    status: 'COMPLETE',
    kbVer: 'fp-1',
    promptVer: 'pv-1',
    indexVer: 'iv-1',
    missing: [],
  },
  error: null,
  currentCodeSha: 'sha-abc',
  currentKbVer: 'fp-1',
  currentPromptVer: 'pv-1',
  currentIndexVer: 'iv-1',
};

function failedIds(checks: ReturnType<typeof evaluateRunEvidence>['checks']) {
  return checks.filter((item) => !item.ok).map((item) => item.id);
}

describe('evaluateRunEvidence', () => {
  it('全量、稳定、指纹一致、执行完整：通过', () => {
    const evidence = evaluateRunEvidence({
      run: evidenceRun(),
      results: RESULTS,
      currentFingerprint: 'fp-1',
      config: CONFIG,
      release: RELEASE,
    });

    expect(evidence.ok).toBe(true);
    expect(failedIds(evidence.checks)).toEqual([]);
    expect(evidence.codeVersion).toBe('sha-abc');
    expect(evidence.knowledgeFingerprint).toBe('fp-1');
  });

  it('子集运行不通过', () => {
    const evidence = evaluateRunEvidence({
      run: evidenceRun({ scope: 'subset' }),
      results: RESULTS,
      currentFingerprint: 'fp-1',
      config: CONFIG,
      release: RELEASE,
    });

    expect(evidence.ok).toBe(false);
    expect(failedIds(evidence.checks)).toContain('scope');
  });

  it('运行期间语料变化不通过，并带出 stableReason', () => {
    const evidence = evaluateRunEvidence({
      run: evidenceRun({
        knowledgeSnapshot: {
          pendingActivation: [],
          stable: false,
          stableReason: 'server_corpus_changed',
        },
      }),
      results: RESULTS,
      currentFingerprint: 'fp-1',
      config: CONFIG,
      release: RELEASE,
    });

    const stable = evidence.checks.find((item) => item.id === 'stable');
    expect(evidence.ok).toBe(false);
    expect(stable?.message).toContain('server_corpus_changed');
  });

  it('记录指纹与当前语料不一致不通过', () => {
    const evidence = evaluateRunEvidence({
      run: evidenceRun(),
      results: RESULTS,
      currentFingerprint: 'fp-2',
      config: CONFIG,
      release: RELEASE,
    });

    expect(evidence.ok).toBe(false);
    expect(failedIds(evidence.checks)).toContain('fingerprint');
  });

  it('大量跳过（执行数不足）不通过', () => {
    const evidence = evaluateRunEvidence({
      run: evidenceRun(),
      results: [{ judgeErrorKind: null }],
      currentFingerprint: 'fp-1',
      config: CONFIG,
      release: RELEASE,
    });

    const executed = evidence.checks.find(
      (item) => item.id === 'executedCases',
    );
    expect(evidence.ok).toBe(false);
    expect(executed?.message).toContain('executed=1 dataset=2');
  });

  it('harness 失败率超过 5% 不通过', () => {
    const evidence = evaluateRunEvidence({
      run: evidenceRun(),
      results: [
        { judgeErrorKind: 'harness' },
        { judgeErrorKind: 'harness' },
        { judgeErrorKind: null },
      ],
      currentFingerprint: 'fp-1',
      config: CONFIG,
      release: RELEASE,
    });

    expect(evidence.ok).toBe(false);
    expect(failedIds(evidence.checks)).toContain('harnessFailureRate');
  });

  it('存在待激活文档不通过', () => {
    const evidence = evaluateRunEvidence({
      run: evidenceRun({
        knowledgeSnapshot: {
          pendingActivation: [{ docId: 'doc-a' }],
          stable: true,
        },
      }),
      results: RESULTS,
      currentFingerprint: 'fp-1',
      config: CONFIG,
      release: RELEASE,
    });

    expect(evidence.ok).toBe(false);
    expect(failedIds(evidence.checks)).toContain('pendingActivation');
  });

  it('版本清单缺失不通过，并显式标记 MISSING', () => {
    const evidence = evaluateRunEvidence({
      run: evidenceRun(),
      results: RESULTS,
      currentFingerprint: 'fp-1',
      config: CONFIG,
      release: { ...RELEASE, manifest: null },
    });

    expect(evidence.ok).toBe(false);
    expect(failedIds(evidence.checks)).toContain('releaseManifest');
    expect(evidence.releaseManifest?.status).toBe('MISSING');
  });

  it('版本清单不完整不通过，并列出缺失项', () => {
    const evidence = evaluateRunEvidence({
      run: evidenceRun(),
      results: RESULTS,
      currentFingerprint: 'fp-1',
      config: CONFIG,
      release: {
        ...RELEASE,
        manifest: {
          ...RELEASE.manifest,
          status: 'INCOMPLETE',
          promptVer: null,
          missing: [{ id: 'promptVer', reason: '提示词版本读取失败' }],
        },
      },
    });

    const checkItem = evidence.checks.find(
      (item) => item.id === 'releaseManifest',
    );
    expect(evidence.ok).toBe(false);
    expect(checkItem?.message).toContain('INCOMPLETE');
    expect(checkItem?.message).toContain('promptVer');
  });

  it('清单版本与当前服务不一致不通过，并列出两侧取值', () => {
    const evidence = evaluateRunEvidence({
      run: evidenceRun(),
      results: RESULTS,
      currentFingerprint: 'fp-2',
      config: CONFIG,
      release: { ...RELEASE, currentKbVer: 'fp-2' },
    });

    const checkItem = evidence.checks.find(
      (item) => item.id === 'releaseManifest',
    );
    expect(evidence.ok).toBe(false);
    expect(checkItem?.message).toContain('kbVer 不一致');
    expect(checkItem?.message).toContain('manifest=fp-1');
    expect(checkItem?.message).toContain('current=fp-2');
  });

  it('版本读取失败不通过，不跳过、不填默认值', () => {
    const evidence = evaluateRunEvidence({
      run: evidenceRun(),
      results: RESULTS,
      currentFingerprint: 'fp-1',
      config: CONFIG,
      release: {
        ...RELEASE,
        currentPromptVer: null,
        error: '提示词版本读取失败：连接超时',
      },
    });

    const checkItem = evidence.checks.find(
      (item) => item.id === 'releaseManifest',
    );
    expect(evidence.ok).toBe(false);
    expect(checkItem?.message).toContain('版本读取失败');
    expect(checkItem?.message).toContain('连接超时');
  });

  it('prompt / index 漂移不通过', () => {
    const promptDrift = evaluateRunEvidence({
      run: evidenceRun(),
      results: RESULTS,
      currentFingerprint: 'fp-1',
      config: CONFIG,
      release: { ...RELEASE, currentPromptVer: 'pv-2' },
    });
    expect(promptDrift.ok).toBe(false);
    expect(
      promptDrift.checks.find((item) => item.id === 'releaseManifest')?.message,
    ).toContain('promptVer 不一致');

    const indexDrift = evaluateRunEvidence({
      run: evidenceRun(),
      results: RESULTS,
      currentFingerprint: 'fp-1',
      config: CONFIG,
      release: { ...RELEASE, currentIndexVer: 'iv-2' },
    });
    expect(indexDrift.ok).toBe(false);
    expect(
      indexDrift.checks.find((item) => item.id === 'releaseManifest')?.message,
    ).toContain('indexVer 不一致');
  });
});
