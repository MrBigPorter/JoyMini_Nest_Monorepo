/* eslint-disable @typescript-eslint/unbound-method -- 测试里把原型方法当值传给 Reflect.getMetadata，不存在 this 绑定风险 */
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { validate } from 'class-validator';
import { Role } from '@lucky/shared';
import { ROLES_KEY } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import {
  AiAnalysisController,
  ClusterRegressionDto,
  RunAnalysisDto,
  UpdateClusterDto,
} from './ai-analysis.controller';
import { AiAnalysisService } from './ai-analysis.service';

function createServiceMock() {
  return {
    runWindow: jest.fn().mockResolvedValue({ ok: true }),
    updateCluster: jest.fn().mockResolvedValue({ id: 'cluster-1' }),
    createRegressionFromCluster: jest.fn().mockResolvedValue({ id: 'case-1' }),
    ackAlert: jest.fn().mockResolvedValue({ id: 'alert-1' }),
  };
}

function createController(service: ReturnType<typeof createServiceMock>) {
  return new AiAnalysisController(service as unknown as AiAnalysisService);
}

function createGuardContext(
  handler: (...args: never[]) => unknown,
  user?: { role: string },
): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => AiAnalysisController,
    switchToHttp: () => ({
      getRequest: () => ({ user }),
      getResponse: () => ({}),
    }),
  } as unknown as ExecutionContext;
}

describe('AiAnalysisController 角色边界', () => {
  const writeHandlers = [
    'run',
    'updateCluster',
    'clusterRegression',
    'ackAlert',
  ] as const;

  it.each(writeHandlers)('%s 仅允许 SUPER_ADMIN / ADMIN', (handler) => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AiAnalysisController.prototype[handler],
    ) as Role[];

    expect(roles).toEqual(
      expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN]),
    );
    expect(roles).not.toContain(Role.VIEWER);
    expect(roles).not.toContain(Role.EDITOR);
  });

  it('EDITOR 调用写接口被 RolesGuard 拒绝且服务不被调用', () => {
    const service = createServiceMock();
    const guard = new RolesGuard(new Reflector());
    const context = createGuardContext(
      AiAnalysisController.prototype.updateCluster,
      { role: Role.EDITOR },
    );

    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
    expect(service.updateCluster).not.toHaveBeenCalled();
  });

  it('未认证请求被 RolesGuard 拒绝为 401 且服务不被调用', () => {
    const service = createServiceMock();
    const guard = new RolesGuard(new Reflector());
    const context = createGuardContext(AiAnalysisController.prototype.run);

    expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
    expect(service.runWindow).not.toHaveBeenCalled();
  });

  it('ADMIN 通过守卫后写接口正常转发给服务', async () => {
    const service = createServiceMock();
    const controller = createController(service);
    const guard = new RolesGuard(new Reflector());
    const context = createGuardContext(
      AiAnalysisController.prototype.ackAlert,
      { role: Role.ADMIN },
    );

    expect(guard.canActivate(context)).toBe(true);
    await controller.ackAlert('alert-1', 'admin-1');

    expect(service.ackAlert).toHaveBeenCalledWith('alert-1', 'admin-1');
  });
});

describe('AiAnalysisController DTO 校验', () => {
  it('run 的日期非法时产生校验错误', async () => {
    const errors = await validate(
      Object.assign(new RunAnalysisDto(), { date: '2026-13-99' }),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0].property).toBe('date');
  });

  it('run 的日期合法时不产生校验错误', async () => {
    const errors = await validate(
      Object.assign(new RunAnalysisDto(), { date: '2026-11-21' }),
    );

    expect(errors).toHaveLength(0);
  });

  it('updateCluster 的 status 非字符串时产生校验错误', async () => {
    const errors = await validate(
      Object.assign(new UpdateClusterDto(), { status: 123 }),
    );

    expect(errors.map((error) => error.property)).toContain('status');
  });

  it('clusterRegression 缺少 datasetId 与 expected 时两者都报错', async () => {
    const errors = await validate(new ClusterRegressionDto());

    expect(errors.map((error) => error.property).sort()).toEqual([
      'datasetId',
      'expected',
    ]);
  });
});

describe('AiAnalysisController 依赖失败', () => {
  // controller 不注入审计写入，审计由服务层负责；此处钉住「失败原样上抛、不返回成功值」
  it('updateCluster 依赖失败时原样上抛', async () => {
    const service = createServiceMock();
    service.updateCluster.mockRejectedValueOnce(new Error('db down'));
    const controller = createController(service);

    await expect(
      controller.updateCluster('cluster-1', {}, 'admin-1'),
    ).rejects.toThrow('db down');
    expect(service.updateCluster).toHaveBeenCalledTimes(1);
  });

  it('run 依赖失败时原样上抛', async () => {
    const service = createServiceMock();
    service.runWindow.mockRejectedValueOnce(new Error('analysis unavailable'));
    const controller = createController(service);

    await expect(
      controller.run({ date: '2026-11-21' }, 'admin-1'),
    ).rejects.toThrow('analysis unavailable');
    expect(service.runWindow).toHaveBeenCalledTimes(1);
  });
});
