import {
  UNKNOWN_VERSION,
  computeIndexVersion,
  computePromptVersion,
  resolveReleaseCodeSha,
  resolveReleaseEnv,
} from './release-version.util';

describe('resolveReleaseEnv', () => {
  it('优先 APP_ENV，其次 NODE_ENV', () => {
    expect(resolveReleaseEnv({ APP_ENV: 'prod', NODE_ENV: 'production' })).toBe(
      'prod',
    );
    expect(resolveReleaseEnv({ NODE_ENV: 'production' })).toBe('production');
  });

  it('都缺失时为 unknown', () => {
    expect(resolveReleaseEnv({})).toBe(UNKNOWN_VERSION);
  });
});

describe('resolveReleaseCodeSha', () => {
  it('优先 APP_VERSION，其次 GIT_SHA', () => {
    expect(
      resolveReleaseCodeSha({ APP_VERSION: 'sha-app', GIT_SHA: 'sha-git' }),
    ).toBe('sha-app');
    expect(resolveReleaseCodeSha({ GIT_SHA: 'sha-git' })).toBe('sha-git');
  });

  it('都缺失时为 unknown（证据按缺失处理）', () => {
    expect(resolveReleaseCodeSha({})).toBe(UNKNOWN_VERSION);
  });
});

describe('computePromptVersion', () => {
  it('与查询顺序无关', () => {
    const a = computePromptVersion([
      { name: 'wallet-agent', activeVersion: 2 },
      { name: 'order-agent', activeVersion: 3 },
    ]);
    const b = computePromptVersion([
      { name: 'order-agent', activeVersion: 3 },
      { name: 'wallet-agent', activeVersion: 2 },
    ]);
    expect(a).toBe(b);
  });

  it('名称或版本变化会产生不同摘要', () => {
    const base = computePromptVersion([
      { name: 'order-agent', activeVersion: 3 },
    ]);
    expect(
      computePromptVersion([{ name: 'order-agent', activeVersion: 4 }]),
    ).not.toBe(base);
    expect(
      computePromptVersion([{ name: 'wallet-agent', activeVersion: 3 }]),
    ).not.toBe(base);
  });

  it('代码默认 prompt（activeVersion=null）也参与摘要', () => {
    const codeOnly = computePromptVersion([
      { name: 'order', activeVersion: null },
      { name: 'wallet', activeVersion: null },
    ]);
    const overridden = computePromptVersion([
      { name: 'order', activeVersion: 1 },
      { name: 'wallet', activeVersion: null },
    ]);
    expect(codeOnly).not.toBe(overridden);
    expect(
      computePromptVersion([
        { name: 'wallet', activeVersion: null },
        { name: 'order', activeVersion: null },
      ]),
    ).toBe(codeOnly);
  });

  it('零条按读取失败处理，不返回空摘要', () => {
    expect(() => computePromptVersion([])).toThrow('没有生效的提示词版本');
  });
});

describe('computeIndexVersion', () => {
  const docs = [
    { docId: 'withdrawal-guide', locale: 'ph', activeVersion: 2 },
    { docId: 'order-guide', locale: 'ph', activeVersion: 1 },
  ];

  it('与查询顺序无关', () => {
    expect(computeIndexVersion(docs)).toBe(
      computeIndexVersion([...docs].reverse()),
    );
  });

  it('版本切换会改变摘要', () => {
    expect(
      computeIndexVersion([
        { docId: 'withdrawal-guide', locale: 'ph', activeVersion: 3 },
        docs[1],
      ]),
    ).not.toBe(computeIndexVersion(docs));
  });

  it('新增或撤回文档会改变摘要', () => {
    const base = computeIndexVersion(docs);
    expect(computeIndexVersion(docs.slice(0, 1))).not.toBe(base);
    expect(
      computeIndexVersion([
        ...docs,
        { docId: 'recharge-guide', locale: 'ph', activeVersion: 1 },
      ]),
    ).not.toBe(base);
  });
});
