import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EvalReportsService } from './eval-reports.service';

interface ReportFixture {
  runId?: string;
  datasetVersion?: string;
  generatedAt?: string;
  mode?: string;
  gatePassed?: boolean;
  manifest?: Record<string, unknown>;
  conversations?: unknown[];
  drillConversations?: unknown[];
  aggregates?: Record<string, unknown>;
  gates?: unknown[];
  fairness?: unknown[];
}

function report(overrides: ReportFixture = {}) {
  return {
    runId: 'run-1',
    datasetVersion: '2026-12-01.1',
    generatedAt: '2026-12-01T10:00:00.000Z',
    manifest: { judgeVersion: 'judge-v1' },
    conversations: [{ id: 'c1' }, { id: 'c2' }],
    drillConversations: [],
    aggregates: {
      answered: { pass: 1, fail: 1, unknown: 0, rate: 0.99 },
    },
    ...overrides,
  };
}

async function writeReport(
  dir: string,
  relative: string,
  body: unknown,
): Promise<void> {
  const full = join(dir, relative);
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(
    full,
    typeof body === 'string' ? body : JSON.stringify(body),
  );
}

describe('EvalReportsService', () => {
  let dir: string;
  let service: EvalReportsService;
  const originalDir = process.env.EVAL_REPORT_DIR;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'eval-reports-'));
    process.env.EVAL_REPORT_DIR = dir;
    service = new EvalReportsService();
  });

  afterEach(async () => {
    if (originalDir === undefined) delete process.env.EVAL_REPORT_DIR;
    else process.env.EVAL_REPORT_DIR = originalDir;
    jest.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  });

  it('读取 daily-<date> 日目录里的报告', async () => {
    await writeReport(dir, 'daily-2026-12-01/conv-a.json', report());

    const reports = await service.list();

    expect(reports).toHaveLength(1);
    expect(reports[0].file).toBe('daily-2026-12-01/conv-a.json');
  });

  it('忽略 feedback 文件', async () => {
    await writeReport(dir, 'conv-a.json', report());
    await writeReport(dir, 'conv-a.feedback.jsonl', '{}\n');
    await writeReport(dir, 'conv-a.feedback.json', report());

    const reports = await service.list();

    expect(reports.map((item) => item.file)).toEqual(['conv-a.json']);
  });

  it('按 generatedAt 倒序，而不是文件 mtime', async () => {
    await writeReport(
      dir,
      'older-run.json',
      report({ runId: 'older', generatedAt: '2026-12-01T10:00:00.000Z' }),
    );
    await writeReport(
      dir,
      'newer-run.json',
      report({ runId: 'newer', generatedAt: '2026-12-02T10:00:00.000Z' }),
    );
    // 让 older-run 的文件时间反而更新，证明排序不看 mtime。
    const now = new Date();
    await utimes(join(dir, 'older-run.json'), now, now);
    await utimes(
      join(dir, 'newer-run.json'),
      new Date('2020-01-01T00:00:00.000Z'),
      new Date('2020-01-01T00:00:00.000Z'),
    );

    const reports = await service.list();

    expect(reports.map((item) => item.runId)).toEqual(['newer', 'older']);
  });

  it('旧格式缺 gatePassed 时显示缺失而不是失败', async () => {
    await writeReport(dir, 'legacy.json', report());

    const [legacy] = await service.list();

    expect(legacy.gatePassed).toBeNull();
    expect(legacy.schema).toBe('legacy');
    expect(legacy.mode).toBeNull();
  });

  it('v1 报告保留 false 门禁与 mode', async () => {
    await writeReport(
      dir,
      'v1.json',
      report({ gatePassed: false, mode: 'enforce', gates: [] }),
    );

    const [v1] = await service.list();

    expect(v1.gatePassed).toBe(false);
    expect(v1.mode).toBe('enforce');
    expect(v1.schema).toBe('v1');
  });

  it('跳过坏 JSON', async () => {
    await writeReport(dir, 'bad.json', '{not json');
    await writeReport(dir, 'good.json', report({ runId: 'good' }));

    const reports = await service.list();

    expect(reports.map((item) => item.runId)).toEqual(['good']);
  });

  it('同一 runId 只保留 generatedAt 更新的那份', async () => {
    await writeReport(
      dir,
      'daily-2026-11-30/run.json',
      report({ generatedAt: '2026-11-30T10:00:00.000Z' }),
    );
    await writeReport(
      dir,
      'daily-2026-12-01/run.json',
      report({ generatedAt: '2026-12-01T10:00:00.000Z' }),
    );

    const reports = await service.list();

    expect(reports).toHaveLength(1);
    expect(reports[0].file).toBe('daily-2026-12-01/run.json');
  });

  it('rate 由 pass/(pass+fail) 重算，分母 0 时为 null', async () => {
    await writeReport(
      dir,
      'rates.json',
      report({
        aggregates: {
          answered: { pass: 2, fail: 2, unknown: 1, rate: 0.99 },
          empty: { pass: 0, fail: 0, unknown: 3, rate: 0 },
        },
      }),
    );

    const [item] = await service.list();

    expect(item.aggregates).toMatchObject({
      answered: { pass: 2, fail: 2, unknown: 1, rate: 0.5 },
      empty: { pass: 0, fail: 0, unknown: 3, rate: null },
    });
  });

  it('目录不存在时返回空列表且不抛错', async () => {
    process.env.EVAL_REPORT_DIR = join(dir, 'missing');
    service = new EvalReportsService();

    await expect(service.list()).resolves.toEqual([]);
    await expect(service.latest()).resolves.toBeNull();
  });

  it('60 秒内命中缓存，超时后重新读取', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-03T00:00:00.000Z'));
    await writeReport(dir, 'run.json', report({ runId: 'first' }));

    const first = await service.list();
    expect(first[0].runId).toBe('first');

    // 同一路径改内容：目录 mtime 不变，缓存指纹不变。
    await writeReport(dir, 'run.json', report({ runId: 'second' }));
    const cached = await service.list();
    expect(cached[0].runId).toBe('first');

    jest.setSystemTime(new Date('2026-12-03T00:01:01.000Z'));
    const refreshed = await service.list();
    expect(refreshed[0].runId).toBe('second');
  });

  describe('trend', () => {
    function v1Report(overrides: ReportFixture = {}) {
      return report({ gatePassed: true, mode: 'enforce', gates: [], ...overrides });
    }

    it('按 generatedAt 升序输出运行点', async () => {
      await writeReport(
        dir,
        'b.json',
        v1Report({ runId: 'b', generatedAt: '2026-12-02T10:00:00.000Z' }),
      );
      await writeReport(
        dir,
        'a.json',
        v1Report({ runId: 'a', generatedAt: '2026-12-01T10:00:00.000Z' }),
      );

      const points = await service.trend(30);

      expect(points.map((point) => point.runId)).toEqual(['a', 'b']);
      expect(points[0]).toMatchObject({
        gatePassed: true,
        schema: 'v1',
        conversationCount: 2,
        comparable: true,
      });
      expect(points[0].aggregates).toMatchObject({
        answered: { rate: 0.5 },
      });
    });

    it('数据集版本一致且判官一致时相邻点可比', async () => {
      await writeReport(
        dir,
        'a.json',
        v1Report({ runId: 'a', generatedAt: '2026-12-01T10:00:00.000Z' }),
      );
      await writeReport(
        dir,
        'b.json',
        v1Report({ runId: 'b', generatedAt: '2026-12-02T10:00:00.000Z' }),
      );

      const points = await service.trend(30);

      expect(points[1]).toMatchObject({
        comparable: true,
        incomparableReasons: [],
      });
    });

    it('数据集版本变化时标记不可比并给出原因', async () => {
      await writeReport(
        dir,
        'a.json',
        v1Report({
          runId: 'a',
          generatedAt: '2026-12-01T10:00:00.000Z',
          datasetVersion: '2026-12-01.1',
        }),
      );
      await writeReport(
        dir,
        'b.json',
        v1Report({
          runId: 'b',
          generatedAt: '2026-12-02T10:00:00.000Z',
          datasetVersion: '2026-12-02.1',
        }),
      );

      const [, second] = await service.trend(30);

      expect(second.comparable).toBe(false);
      expect(second.incomparableReasons.join('；')).toContain('数据集版本不同');
    });

    it('数据集或判官版本缺失时标记不可比', async () => {
      await writeReport(
        dir,
        'a.json',
        v1Report({
          runId: 'a',
          generatedAt: '2026-12-01T10:00:00.000Z',
          datasetVersion: '',
        }),
      );
      await writeReport(
        dir,
        'b.json',
        v1Report({
          runId: 'b',
          generatedAt: '2026-12-02T10:00:00.000Z',
          manifest: {},
        }),
      );

      const points = await service.trend(30);

      expect(points[1].comparable).toBe(false);
      expect(points[1].incomparableReasons).toEqual(
        expect.arrayContaining(['数据集版本缺失', '判官版本缺失']),
      );
    });

    it('判官版本变化时标记不可比', async () => {
      await writeReport(
        dir,
        'a.json',
        v1Report({
          runId: 'a',
          generatedAt: '2026-12-01T10:00:00.000Z',
          manifest: { judgeVersion: 'judge-v1' },
        }),
      );
      await writeReport(
        dir,
        'b.json',
        v1Report({
          runId: 'b',
          generatedAt: '2026-12-02T10:00:00.000Z',
          manifest: { judgeVersion: 'judge-v2' },
        }),
      );

      const [, second] = await service.trend(30);

      expect(second.comparable).toBe(false);
      expect(second.incomparableReasons.join('；')).toContain('判官版本不同');
    });

    it('旧格式报告与 v1 相邻时标记不可比', async () => {
      await writeReport(
        dir,
        'legacy.json',
        report({ runId: 'legacy', generatedAt: '2026-12-01T10:00:00.000Z' }),
      );
      await writeReport(
        dir,
        'v1.json',
        v1Report({ runId: 'v1', generatedAt: '2026-12-02T10:00:00.000Z' }),
      );

      const points = await service.trend(30);

      expect(points[0]).toMatchObject({
        gatePassed: null,
        schema: 'legacy',
      });
      expect(points[1].comparable).toBe(false);
      expect(points[1].incomparableReasons.join('；')).toContain(
        '旧格式报告缺少门禁字段',
      );
    });

    it('只返回 days 窗口内的点', async () => {
      const recent = new Date(
        Date.now() - 1 * 24 * 60 * 60 * 1000,
      ).toISOString();
      const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
      await writeReport(
        dir,
        'recent.json',
        v1Report({ runId: 'recent', generatedAt: recent }),
      );
      await writeReport(
        dir,
        'old.json',
        v1Report({ runId: 'old', generatedAt: old }),
      );

      const points = await service.trend(30);

      expect(points.map((point) => point.runId)).toEqual(['recent']);
    });

    it('没有生成时间的报告不进入趋势', async () => {
      await writeReport(
        dir,
        'no-time.json',
        v1Report({ runId: 'no-time', generatedAt: '' }),
      );

      await expect(service.trend(30)).resolves.toEqual([]);
    });
  });
});
