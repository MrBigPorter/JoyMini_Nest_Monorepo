/* eslint-disable @typescript-eslint/unbound-method -- 测试里把原型方法当值传给 Reflect.getMetadata，不存在 this 绑定风险 */
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { validate } from 'class-validator';
import { Role } from '@lucky/shared';
import { ROLES_KEY } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AiPromptController } from './ai-prompt.controller';
import { AiPromptService } from './ai-prompt.service';
import { CreatePromptDto } from './dto/create-prompt.dto';
import { CreatePromptVersionDto } from './dto/create-prompt-version.dto';

function createServiceMock() {
  return {
    create: jest.fn().mockResolvedValue({ id: 'prompt-1' }),
    update: jest.fn().mockResolvedValue({ id: 'prompt-1' }),
    delete: jest.fn().mockResolvedValue({ id: 'prompt-1' }),
    activateVersion: jest.fn().mockResolvedValue({ id: 'prompt-1' }),
    rollbackVersion: jest.fn().mockResolvedValue({ id: 'prompt-1' }),
    createVersion: jest.fn().mockResolvedValue({ id: 'version-1' }),
  };
}

function createController(service: ReturnType<typeof createServiceMock>) {
  return new AiPromptController(service as unknown as AiPromptService);
}

function createGuardContext(
  handler: (...args: never[]) => unknown,
  user?: { role: string },
): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => AiPromptController,
    switchToHttp: () => ({
      getRequest: () => ({ user }),
      getResponse: () => ({}),
    }),
  } as unknown as ExecutionContext;
}

describe('AiPromptController 角色边界', () => {
  it.each([
    ['create', true],
    ['update', true],
    ['createVersion', true],
    ['runTest', true],
    ['delete', false],
    ['activateVersion', false],
    ['rollbackVersion', false],
  ] as const)('%s 的 EDITOR 权限符合预期（%s）', (handler, editorAllowed) => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AiPromptController.prototype[handler],
    ) as Role[];

    expect(roles).toEqual(
      expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN]),
    );
    expect(roles).not.toContain(Role.VIEWER);
    if (editorAllowed) {
      expect(roles).toContain(Role.EDITOR);
    } else {
      expect(roles).not.toContain(Role.EDITOR);
    }
  });

  it('VIEWER 调用创建接口被 RolesGuard 拒绝且服务不被调用', () => {
    const service = createServiceMock();
    const guard = new RolesGuard(new Reflector());
    const context = createGuardContext(AiPromptController.prototype.create, {
      role: Role.VIEWER,
    });

    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
    expect(service.create).not.toHaveBeenCalled();
  });

  it('EDITOR 调用删除接口被 RolesGuard 拒绝且服务不被调用', () => {
    const service = createServiceMock();
    const guard = new RolesGuard(new Reflector());
    const context = createGuardContext(AiPromptController.prototype.delete, {
      role: Role.EDITOR,
    });

    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
    expect(service.delete).not.toHaveBeenCalled();
  });

  it('ADMIN 通过守卫后激活接口把版本号与操作人透传给服务', async () => {
    const service = createServiceMock();
    const controller = createController(service);
    const guard = new RolesGuard(new Reflector());
    const context = createGuardContext(
      AiPromptController.prototype.activateVersion,
      { role: Role.ADMIN },
    );

    expect(guard.canActivate(context)).toBe(true);
    await controller.activateVersion('prompt-1', '3', 'admin-1');

    expect(service.activateVersion).toHaveBeenCalledWith(
      'prompt-1',
      3,
      'admin-1',
    );
  });
});

describe('AiPromptController DTO 校验', () => {
  it('创建缺少 name/displayName/category 时逐一报错', async () => {
    const errors = await validate(new CreatePromptDto());

    expect(errors.map((error) => error.property).sort()).toEqual([
      'category',
      'displayName',
      'name',
    ]);
  });

  it('创建必填字段齐全且合法时不产生校验错误', async () => {
    const errors = await validate(
      Object.assign(new CreatePromptDto(), {
        name: 'order-agent',
        displayName: '订单助手',
        category: 'agent',
      }),
    );

    expect(errors).toHaveLength(0);
  });

  it('创建版本缺少 config 时产生校验错误', async () => {
    const errors = await validate(new CreatePromptVersionDto());

    expect(errors.map((error) => error.property)).toContain('config');
  });
});

describe('AiPromptController 依赖失败', () => {
  // controller 不注入审计写入，审计由服务层负责；此处钉住「失败原样上抛、不返回成功值」
  it('create 依赖失败时原样上抛', async () => {
    const service = createServiceMock();
    service.create.mockRejectedValueOnce(new Error('db down'));
    const controller = createController(service);

    await expect(
      controller.create({
        name: 'order-agent',
        displayName: '订单助手',
        category: 'agent',
      }),
    ).rejects.toThrow('db down');
    expect(service.create).toHaveBeenCalledTimes(1);
  });

  it('activateVersion 依赖失败时原样上抛', async () => {
    const service = createServiceMock();
    service.activateVersion.mockRejectedValueOnce(
      new Error('version conflict'),
    );
    const controller = createController(service);

    await expect(
      controller.activateVersion('prompt-1', '2', 'admin-1'),
    ).rejects.toThrow('version conflict');
    expect(service.activateVersion).toHaveBeenCalledTimes(1);
  });
});
