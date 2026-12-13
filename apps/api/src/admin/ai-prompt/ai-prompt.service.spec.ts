import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AiPromptService } from './ai-prompt.service';

/**
 * Prompt 生命周期：激活 / 回滚。
 *
 * 用内存版 prisma 模拟交互式事务：$transaction 串行执行，模拟
 * pg_advisory_xact_lock 对同一 prompt 的互斥效果，用于验证并发激活
 * 之后至多一个 isActive=true。
 */

interface FakePrompt {
  id: string;
  name: string;
  activeVersion: number;
}

interface FakeVersion {
  id: string;
  promptId: string;
  version: number;
  isActive: boolean;
  config: Record<string, unknown>;
}

function makeHarness(init: {
  prompt: FakePrompt | null;
  versions: FakeVersion[];
}) {
  const prompt = init.prompt ? { ...init.prompt } : null;
  const versions = init.versions.map((v) => ({ ...v }));

  // 事务内的“数据库”：只实现本用例用到的查询语义。
  const tx = {
    $queryRawUnsafe: jest.fn(async (_sql: string, _promptId: string) => [
      { lock: 'ok' },
    ]),
    knowledgePrompt: {
      findUnique: jest.fn(async ({ where }: any) => {
        if (!prompt || prompt.id !== where.id) return null;
        return { ...prompt };
      }),
      update: jest.fn(async ({ data }: any) => {
        if (prompt) prompt.activeVersion = data.activeVersion;
        return prompt;
      }),
    },
    knowledgePromptVersion: {
      findFirst: jest.fn(async ({ where }: any) => {
        let rows = versions.filter((v) => v.promptId === where.promptId);
        if (typeof where.version === 'number') {
          rows = rows.filter((v) => v.version === where.version);
        }
        if (where.version?.lt !== undefined) {
          rows = rows.filter((v) => v.version < where.version.lt);
        }
        rows.sort((a, b) => b.version - a.version);
        return rows[0] ? { ...rows[0] } : null;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const rows = versions.filter(
          (v) =>
            v.promptId === where.promptId &&
            (where.isActive === undefined || v.isActive === where.isActive),
        );
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = versions.find((v) => v.id === where.id);
        if (row) Object.assign(row, data);
        return row;
      }),
    },
  };

  // 串行化事务，等价于 advisory lock 让同一 prompt 的激活排队；
  // 回调抛错时恢复快照，模拟事务回滚（fail-closed 审计用例需要）。
  let chain: Promise<unknown> = Promise.resolve();
  const prisma: any = {
    ...tx,
    $transaction: jest.fn((cb: any) => {
      const run = chain.then(async () => {
        const snapPrompt = prompt ? { ...prompt } : null;
        const snapVersions = versions.map((v) => ({ ...v }));
        try {
          return await cb(tx);
        } catch (error) {
          if (snapPrompt) Object.assign(prompt!, snapPrompt);
          versions.splice(0, versions.length, ...snapVersions);
          throw error;
        }
      });
      chain = run.catch(() => undefined);
      return run;
    }),
  };

  const audit = {
    recordTx: jest.fn().mockResolvedValue({ id: 'audit-1' }),
  };
  const service = new AiPromptService(
    prisma,
    {} as any,
    {} as any,
    audit as any,
  );

  return { service, prisma, tx, prompt, versions, audit };
}

function versionsOf(...list: Array<[number, boolean]>): FakeVersion[] {
  return list.map(([version, isActive], index) => ({
    id: `ver-${version}`,
    promptId: 'p1',
    version,
    isActive,
    config: { role: `role-v${version}-${index}` },
  }));
}

describe('AiPromptService 激活', () => {
  it('激活 v2：切换唯一 active、更新 activeVersion，并在同事务内写审计', async () => {
    const { service, prompt, versions, audit, tx } = makeHarness({
      prompt: { id: 'p1', name: 'order', activeVersion: 1 },
      versions: versionsOf([1, true], [2, false]),
    });

    await service.activateVersion('p1', 2, 'admin-1');

    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT pg_advisory_xact_lock(hashtext($1))::text',
      'p1',
    );
    expect(prompt?.activeVersion).toBe(2);
    expect(versions.filter((v) => v.isActive)).toHaveLength(1);
    expect(versions.find((v) => v.version === 2)?.isActive).toBe(true);
    expect(audit.recordTx).toHaveBeenCalledWith(tx, {
      module: 'ai-prompt',
      action: 'activate',
      target: 'p1',
      from: 1,
      to: 2,
      reason: 'manual-activate',
      actorId: 'admin-1',
    });
  });

  it('并发激活两个版本后仍只有一个 active，且与 activeVersion 一致', async () => {
    const { service, prompt, versions, audit } = makeHarness({
      prompt: { id: 'p1', name: 'order', activeVersion: 1 },
      versions: versionsOf([1, true], [2, false], [3, false]),
    });

    await Promise.all([
      service.activateVersion('p1', 2),
      service.activateVersion('p1', 3),
    ]);

    const activeRows = versions.filter((v) => v.isActive);
    expect(activeRows).toHaveLength(1);
    expect(activeRows[0].version).toBe(prompt?.activeVersion);
    expect(audit.recordTx).toHaveBeenCalledTimes(2);
  });

  it('激活不存在的版本：抛 NotFound，active 不变，不写审计', async () => {
    const { service, prompt, versions, audit } = makeHarness({
      prompt: { id: 'p1', name: 'order', activeVersion: 1 },
      versions: versionsOf([1, true]),
    });

    await expect(service.activateVersion('p1', 9)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prompt?.activeVersion).toBe(1);
    expect(versions.find((v) => v.version === 1)?.isActive).toBe(true);
    expect(audit.recordTx).not.toHaveBeenCalled();
  });

  it('审计写失败时激活整体回滚（fail-closed）', async () => {
    const { service, prompt, versions, audit } = makeHarness({
      prompt: { id: 'p1', name: 'order', activeVersion: 1 },
      versions: versionsOf([1, true], [2, false]),
    });
    audit.recordTx.mockRejectedValueOnce(new Error('audit down'));

    await expect(service.activateVersion('p1', 2)).rejects.toThrow(
      'audit down',
    );
    expect(prompt?.activeVersion).toBe(1);
    expect(versions.find((v) => v.version === 1)?.isActive).toBe(true);
    expect(versions.find((v) => v.version === 2)?.isActive).toBe(false);
  });
});

describe('AiPromptService 回滚', () => {
  it('回滚到小于当前 active 的最大版本，版本内容不变，同事务写审计', async () => {
    const { service, prompt, versions, audit, tx } = makeHarness({
      prompt: { id: 'p1', name: 'order', activeVersion: 3 },
      versions: versionsOf([1, false], [2, false], [3, true]),
    });
    const configBefore = versions.map((v) => JSON.stringify(v.config));

    await service.rollbackVersion('p1', 'admin-2');

    expect(prompt?.activeVersion).toBe(2);
    expect(versions.filter((v) => v.isActive).map((v) => v.version)).toEqual([
      2,
    ]);
    expect(versions.map((v) => JSON.stringify(v.config))).toEqual(configBefore);
    expect(audit.recordTx).toHaveBeenCalledWith(tx, {
      module: 'ai-prompt',
      action: 'rollback',
      target: 'p1',
      from: 3,
      to: 2,
      reason: 'rollback-to-previous-version',
      actorId: 'admin-2',
    });
  });

  it('没有更早版本：返回可读错误，active 不变，不写审计', async () => {
    const { service, prompt, versions, audit } = makeHarness({
      prompt: { id: 'p1', name: 'order', activeVersion: 1 },
      versions: versionsOf([1, true]),
    });

    await expect(service.rollbackVersion('p1')).rejects.toThrow(
      /no earlier version/i,
    );
    await expect(service.rollbackVersion('p1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prompt?.activeVersion).toBe(1);
    expect(versions.find((v) => v.version === 1)?.isActive).toBe(true);
    expect(audit.recordTx).not.toHaveBeenCalled();
  });

  it('prompt 不存在：抛 NotFound，不写审计', async () => {
    const { service, audit } = makeHarness({ prompt: null, versions: [] });

    await expect(service.rollbackVersion('missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(audit.recordTx).not.toHaveBeenCalled();
  });
});
