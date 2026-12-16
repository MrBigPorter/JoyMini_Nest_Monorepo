import {
  DEFAULT_CONVERSATION_DATASET,
  DEFAULT_CONVERSATION_SELECTION,
  buildConversationProvenance,
  resolveConversationEvalArgs,
} from './conversation-eval-dataset';

describe('resolveConversationEvalArgs', () => {
  it('默认使用 conversation-golden 与既有 selection 临时输入', () => {
    const resolved = resolveConversationEvalArgs([], {
      env: {},
      cwd: '/repo',
      fileExists: () => false,
    });
    expect(resolved).toEqual({
      datasetName: DEFAULT_CONVERSATION_DATASET,
      versionId: undefined,
      offline: false,
      selectionPath: DEFAULT_CONVERSATION_SELECTION,
      legacySelection: false,
    });
  });

  it('支持统一参数 --dataset / --version-id / --offline / --selection', () => {
    const resolved = resolveConversationEvalArgs(
      [
        '--dataset',
        'conversation-golden',
        '--version-id=v-9',
        '--offline',
        '--selection',
        'tmp/selection.jsonl',
      ],
      { env: {}, cwd: '/repo', fileExists: () => true },
    );
    expect(resolved).toEqual({
      datasetName: 'conversation-golden',
      versionId: 'v-9',
      offline: true,
      selectionPath: 'tmp/selection.jsonl',
      legacySelection: false,
    });
  });

  it('未传 CLI 参数时读取版本与离线环境变量兜底', () => {
    const resolved = resolveConversationEvalArgs([], {
      env: {
        EVAL_DATASET_VERSION_ID: 'env-version',
        EVAL_OFFLINE: '1',
      },
      cwd: '/repo',
      fileExists: () => false,
    });
    expect(resolved.versionId).toBe('env-version');
    expect(resolved.offline).toBe(true);
  });

  it('兼容旧用法 --dataset <selection.jsonl>：作为临时 selection，不当作数据集名', () => {
    const resolved = resolveConversationEvalArgs(
      ['--dataset', 'tools/eval/conversation/selection-2026-11-21.jsonl'],
      { env: {}, cwd: '/repo', fileExists: () => true },
    );
    expect(resolved.datasetName).toBe(DEFAULT_CONVERSATION_DATASET);
    expect(resolved.selectionPath).toBe(
      'tools/eval/conversation/selection-2026-11-21.jsonl',
    );
    expect(resolved.legacySelection).toBe(true);
  });

  it('非 jsonl 路径但本地文件存在时也兼容为旧 selection', () => {
    const resolved = resolveConversationEvalArgs(['--dataset', 'tmp/cases'], {
      env: {},
      cwd: '/repo',
      fileExists: (path) => path === '/repo/tmp/cases',
    });
    expect(resolved.datasetName).toBe(DEFAULT_CONVERSATION_DATASET);
    expect(resolved.selectionPath).toBe('tmp/cases');
    expect(resolved.legacySelection).toBe(true);
  });
});

describe('buildConversationProvenance', () => {
  it('保留 selection 版本字段并补充已发布数据集 provenance', () => {
    const fields = buildConversationProvenance(
      {
        datasetId: 'ds-1',
        datasetName: 'conversation-golden',
        versionId: 'v-1',
        version: 2,
        contentHash: 'sha256:abc',
        offline: true,
      },
      '2026-11-22.1',
    );
    expect(fields).toEqual({
      dataset: 'conversation-golden',
      datasetSource: 'db',
      datasetProvenance: {
        datasetId: 'ds-1',
        datasetName: 'conversation-golden',
        versionId: 'v-1',
        version: 2,
        contentHash: 'sha256:abc',
        offline: true,
      },
      datasetVersionId: 'v-1',
      datasetVersionNumber: 2,
      datasetContentHash: 'sha256:abc',
      datasetOffline: true,
      selectionVersion: '2026-11-22.1',
    });
  });
});
