import { describe, expect, it } from 'vitest';
import {
  buildOperationLogsListParams,
  operationLogsListQueryKey,
  parseOperationLogsSearchParams,
} from '@/lib/cache/operation-logs-cache';

describe('operation-logs-cache module/action 筛选', () => {
  it('从 URL 解析 module/action，并在列表参数中原样带回', () => {
    const input = parseOperationLogsSearchParams({
      page: '2',
      pageSize: '20',
      module: 'ai-eval,ai-prompt',
      action: 'promote',
    });

    expect(input).toEqual(
      expect.objectContaining({
        page: 2,
        pageSize: 20,
        module: 'ai-eval,ai-prompt',
        action: 'promote',
      }),
    );

    expect(buildOperationLogsListParams(input)).toEqual(
      expect.objectContaining({
        module: 'ai-eval,ai-prompt',
        action: 'promote',
      }),
    );
  });

  it('支持重复 module 参数并去空白；ALL 视为未筛选', () => {
    const input = parseOperationLogsSearchParams({
      module: [' ai-eval ', ''],
      action: 'ALL',
    });

    expect(input.module).toBe('ai-eval');
    expect(input.action).toBeUndefined();
    expect(parseOperationLogsSearchParams({ module: 'ALL' }).module).toBe(
      undefined,
    );
  });

  it('不同 module 生成不同查询缓存键', () => {
    const base = { page: 1, pageSize: 10 };
    const withModule = operationLogsListQueryKey({
      ...base,
      module: 'ai-eval',
    });
    const withoutModule = operationLogsListQueryKey(base);

    expect(withModule).not.toEqual(withoutModule);
  });
});
