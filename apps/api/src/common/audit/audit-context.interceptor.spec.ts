import { CallHandler, ExecutionContext, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { defer, firstValueFrom, of, throwError } from 'rxjs';
import {
  getAuditContext,
  markAuditHandled,
} from '@api/common/logger/trace-context';
import { AuditContextInterceptor } from './audit-context.interceptor';
import { AuditLogService } from './audit-log.service';
import { AuditMetadata } from './audit.decorator';

const metadata: AuditMetadata = {
  module: 'knowledge-base',
  action: 'delete',
  targetParam: 'id',
  reasonParam: 'reason',
};

function createRequest() {
  return {
    method: 'DELETE',
    id: 'req-1',
    ip: '10.0.0.1',
    params: { id: 'doc-1' },
    query: {},
    body: { reason: 'duplicate' },
    headers: {},
    route: { path: '/admin/rag/documents/:id' },
    user: { id: 'admin-1', username: 'ops', role: 'ADMIN' },
  };
}

function createContext(
  request: ReturnType<typeof createRequest>,
): ExecutionContext {
  return {
    getHandler: () => function handler() {},
    getClass: () => class TestController {},
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('AuditContextInterceptor', () => {
  let reflector: { getAllAndOverride: jest.Mock };
  let auditLog: { record: jest.Mock };
  let interceptor: AuditContextInterceptor;

  beforeEach(() => {
    reflector = { getAllAndOverride: jest.fn() };
    auditLog = { record: jest.fn().mockResolvedValue(undefined) };
    interceptor = new AuditContextInterceptor(
      reflector as unknown as Reflector,
      auditLog as unknown as AuditLogService,
    );
  });

  it('无 @Audit 元数据时直接放行，不写审计', async () => {
    reflector.getAllAndOverride.mockReturnValue(undefined);
    const next: CallHandler = { handle: () => of('ok') };

    await expect(
      firstValueFrom(
        interceptor.intercept(createContext(createRequest()), next),
      ),
    ).resolves.toBe('ok');
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('handler 成功后补一条基线审计，操作者来自请求上下文', async () => {
    reflector.getAllAndOverride.mockReturnValue(metadata);
    const next: CallHandler = { handle: () => of('ok') };

    await firstValueFrom(
      interceptor.intercept(createContext(createRequest()), next),
    );

    expect(auditLog.record).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        module: 'knowledge-base',
        action: 'delete',
        target: 'doc-1',
        reason: 'duplicate',
      }),
    );
  });

  it('服务层已显式写审计时不再补基线', async () => {
    reflector.getAllAndOverride.mockReturnValue(metadata);
    const next: CallHandler = {
      handle: () =>
        defer(() => {
          expect(getAuditContext()?.actorId).toBe('admin-1');
          markAuditHandled();
          return of('ok');
        }),
    };

    await firstValueFrom(
      interceptor.intercept(createContext(createRequest()), next),
    );

    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('handler 抛错时不写审计', async () => {
    reflector.getAllAndOverride.mockReturnValue(metadata);
    const next: CallHandler = {
      handle: () => throwError(() => new Error('boom')),
    };

    await expect(
      firstValueFrom(
        interceptor.intercept(createContext(createRequest()), next),
      ),
    ).rejects.toThrow('boom');
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('回滚激活审计写入失败时不阻塞激活结果返回', async () => {
    const prisma = {
      adminOperationLog: {
        create: jest.fn().mockRejectedValue(new Error('audit db down')),
      },
      adminUser: { findUnique: jest.fn() },
    };
    const realAuditLog = new AuditLogService(prisma as never);
    const realInterceptor = new AuditContextInterceptor(
      reflector as unknown as Reflector,
      realAuditLog,
    );
    reflector.getAllAndOverride.mockReturnValue({
      module: 'ai-eval',
      action: 'dataset-version-activate',
      targetParam: 'versionId',
      reasonParam: 'reason',
    });
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const request = Object.assign(createRequest(), {
      params: { datasetId: 'ds-1', versionId: 'dsv-1' },
      body: { reason: '回滚到稳定版' },
    });
    const next: CallHandler = {
      handle: () => of({ activeVersionId: 'dsv-1' }),
    };

    const result = await firstValueFrom(
      realInterceptor.intercept(createContext(request), next),
    );

    expect(result).toEqual({ activeVersionId: 'dsv-1' });
    expect(prisma.adminOperationLog.create).toHaveBeenCalledTimes(1);
  });

  it('目标字段缺失时回退为 METHOD route', async () => {
    reflector.getAllAndOverride.mockReturnValue({
      ...metadata,
      targetParam: 'missing',
    });
    const request = createRequest();
    const next: CallHandler = { handle: () => of('ok') };

    await firstValueFrom(interceptor.intercept(createContext(request), next));

    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'DELETE /admin/rag/documents/:id',
      }),
    );
  });
});
