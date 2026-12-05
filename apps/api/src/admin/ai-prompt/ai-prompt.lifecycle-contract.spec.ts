import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AiPromptController } from './ai-prompt.controller';
import {
  computePromptVersion,
  type PromptVersionRow,
} from '../ai-eval/release-version.util';
import {
  evaluateRunEvidence,
  type EvidenceReleaseContext,
  type EvidenceRun,
} from '../ai-eval/run-evidence.util';

/**
 * Prompt 生命周期契约：
 * 1) 不存在改写 / 删除历史版本的接口——只有「建版本、激活、回滚」三条写路径；
 * 2) 激活后当前 promptVer 变化，旧发布证据的 promptVer 校验随之失败。
 */

interface RouteInfo {
  handler: string;
  path: string;
  method: RequestMethod;
}

function routeInfoOf(controller: any): RouteInfo[] {
  return Object.getOwnPropertyNames(controller.prototype)
    .filter((name) => name !== 'constructor')
    .map((handler) => {
      const fn = controller.prototype[handler];
      const path = Reflect.getMetadata(PATH_METADATA, fn);
      if (path === undefined) return null;
      const method = Reflect.getMetadata(METHOD_METADATA, fn);
      return { handler, path: String(path), method } as RouteInfo;
    })
    .filter((item): item is RouteInfo => item !== null);
}

describe('Prompt 版本不可变契约', () => {
  const routes = routeInfoOf(AiPromptController);

  it('版本相关的写接口只有「创建版本 / 激活 / 回滚」', () => {
    const writeRoutes = routes
      .filter((r) => r.method !== RequestMethod.GET)
      .filter((r) => /versions|activate|rollback/.test(r.path))
      .map((r) => `${RequestMethod[r.method]} ${r.path}`)
      .sort();

    expect(writeRoutes).toEqual([
      'POST :id/rollback',
      'POST :id/versions',
      'PUT :id/activate/:version',
    ]);
  });

  it('不存在修改或删除单个历史版本的路由', () => {
    const versionRowRoutes = routes.filter((r) =>
      /versions\/:[a-zA-Z0-9]+$/.test(r.path),
    );
    const mutating = versionRowRoutes.filter(
      (r) =>
        r.method === RequestMethod.PUT ||
        r.method === RequestMethod.PATCH ||
        r.method === RequestMethod.DELETE,
    );
    expect(mutating).toEqual([]);
  });
});

describe('发布证据感知 promptVer 变化', () => {
  const versionsBefore: PromptVersionRow[] = [
    { name: 'order', activeVersion: 1 },
    { name: 'coupon', activeVersion: null },
  ];
  const versionsAfter: PromptVersionRow[] = [
    { name: 'order', activeVersion: 2 },
    { name: 'coupon', activeVersion: null },
  ];

  const run: EvidenceRun = {
    id: 'run-1',
    status: 'COMPLETED',
    mode: 'EXTERNAL',
    scope: 'full',
    codeVersion: 'sha-1',
    judgeSpecVersion: 'judge-spec-1',
    metricSpecVersion: 'metric-spec-1',
    datasetSnapshot: { hash: 'dataset-hash', cases: [{ id: 'case-1' }] },
    knowledgeFingerprint: 'fp-1',
    knowledgeSnapshot: { stable: true, pendingActivation: [] },
    summary: { judgeErrorRate: 0, judgeAgreement: 1 },
  };

  function releaseContext(promptVer: string): EvidenceReleaseContext {
    return {
      env: 'test',
      manifest: {
        env: 'test',
        codeSha: 'sha-1',
        status: 'COMPLETE',
        kbVer: 'fp-1',
        promptVer,
        indexVer: 'index-1',
      },
      error: null,
      currentCodeSha: 'sha-1',
      currentKbVer: 'fp-1',
      currentPromptVer: promptVer,
      currentIndexVer: 'index-1',
    };
  }

  const config = {
    maxJudgeErrorRate: 0.05,
    minJudgeAgreement: 0.9,
    maxHarnessFailureRate: 0.05,
    currentMetricSpecVersion: 'metric-spec-1',
  };

  it('激活前后 promptVer 不同，旧证据判定不通过', () => {
    const oldPromptVer = computePromptVersion(versionsBefore);
    const currentPromptVer = computePromptVersion(versionsAfter);
    expect(currentPromptVer).not.toBe(oldPromptVer);

    const evidence = evaluateRunEvidence({
      run,
      results: [{ judgeErrorKind: null }],
      currentFingerprint: 'fp-1',
      config,
      release: {
        ...releaseContext(oldPromptVer),
        // 清单记录的是激活前的版本，服务端已是激活后的版本。
        currentPromptVer,
      },
    });

    const manifestCheck = evidence.checks.find(
      (check) => check.id === 'releaseManifest',
    );
    expect(manifestCheck?.ok).toBe(false);
    expect(manifestCheck?.message).toContain('promptVer 不一致');
    expect(evidence.ok).toBe(false);
  });

  it('未激活时同一版本证据通过（排除其他检查干扰）', () => {
    const promptVer = computePromptVersion(versionsBefore);
    const evidence = evaluateRunEvidence({
      run,
      results: [{ judgeErrorKind: null }],
      currentFingerprint: 'fp-1',
      config,
      release: releaseContext(promptVer),
    });

    const failed = evidence.checks.filter((check) => !check.ok);
    expect(failed).toEqual([]);
  });
});
