/* eslint-disable @typescript-eslint/unbound-method -- 测试里把原型方法当值传给 Reflect.getMetadata，不存在 this 绑定风险 */
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { validate } from 'class-validator';
import { Role } from '@lucky/shared';
import { ROLES_KEY } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { OperationLogController } from './operation-log.controller';
import { OperationLogService } from './operation-log.service';
import { QueryOperationLogDto } from './dto/query-operation-log.dto';

function createServiceMock() {
  return {
    getList: jest.fn().mockResolvedValue({ items: [], total: 0 }),
  };
}

function createGuardContext(user?: { role: string }): ExecutionContext {
  return {
    getHandler: () => OperationLogController.prototype.getList,
    getClass: () => OperationLogController,
    switchToHttp: () => ({
      getRequest: () => ({ user }),
      getResponse: () => ({}),
    }),
  } as unknown as ExecutionContext;
}

describe('OperationLogController 角色边界', () => {
  it('查询接口允许 SUPER_ADMIN / ADMIN / VIEWER', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      OperationLogController.prototype.getList,
    ) as Role[];

    expect(roles).toEqual(
      expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER]),
    );
    expect(roles).not.toContain(Role.EDITOR);
  });

  it('EDITOR 查询被 RolesGuard 拒绝且服务不被调用', () => {
    const service = createServiceMock();
    const guard = new RolesGuard(new Reflector());
    const context = createGuardContext({ role: Role.EDITOR });

    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
    expect(service.getList).not.toHaveBeenCalled();
  });

  it('VIEWER 通过守卫后查询参数原样转发给服务', async () => {
    const service = createServiceMock();
    const controller = new OperationLogController(
      service as unknown as OperationLogService,
    );
    const guard = new RolesGuard(new Reflector());
    const context = createGuardContext({ role: Role.VIEWER });

    expect(guard.canActivate(context)).toBe(true);
    const query = Object.assign(new QueryOperationLogDto(), {
      module: ['ai-eval'],
      page: 2,
    });
    await controller.getList(query);

    expect(service.getList).toHaveBeenCalledWith(query);
  });
});

describe('OperationLogController DTO 校验', () => {
  it('module 含非字符串元素时产生校验错误', async () => {
    const errors = await validate(
      Object.assign(new QueryOperationLogDto(), {
        module: ['ai-eval', 123],
      }),
    );

    expect(errors.map((error) => error.property)).toContain('module');
  });

  it('日期参数类型非法时产生校验错误', async () => {
    const errors = await validate(
      Object.assign(new QueryOperationLogDto(), { startDate: 20261121 }),
    );

    expect(errors.map((error) => error.property)).toContain('startDate');
  });

  it('分页参数小于 1 时产生校验错误', async () => {
    const errors = await validate(
      Object.assign(new QueryOperationLogDto(), { page: 0, pageSize: 0 }),
    );

    expect(errors.map((error) => error.property).sort()).toEqual([
      'page',
      'pageSize',
    ]);
  });

  it('合法查询不产生校验错误', async () => {
    const errors = await validate(
      Object.assign(new QueryOperationLogDto(), {
        module: ['ai-eval'],
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        page: 1,
        pageSize: 20,
      }),
    );

    expect(errors).toHaveLength(0);
  });
});

describe('OperationLogController 依赖失败', () => {
  // controller 不注入审计写入，审计由服务层负责；此处钉住「失败原样上抛、不返回成功值」
  it('getList 依赖失败时原样上抛', async () => {
    const service = createServiceMock();
    service.getList.mockRejectedValueOnce(new Error('db down'));
    const controller = new OperationLogController(
      service as unknown as OperationLogService,
    );

    await expect(controller.getList({})).rejects.toThrow('db down');
    expect(service.getList).toHaveBeenCalledTimes(1);
  });
});
