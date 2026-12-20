/* eslint-disable @typescript-eslint/unbound-method -- 测试里把原型方法当值传给 Reflect.getMetadata，不存在 this 绑定风险 */
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Role } from '@lucky/shared';
import { ROLES_KEY } from '../auth/roles.decorator';
import { AnnotationQueueController } from './annotation-queue.controller';
import { AnnotationQueueService } from './annotation-queue.service';

describe('AnnotationQueueController', () => {
  let service: { revoke: jest.Mock };
  let controller: AnnotationQueueController;

  beforeEach(() => {
    service = { revoke: jest.fn().mockResolvedValue(null) };
    controller = new AnnotationQueueController(
      service as unknown as AnnotationQueueService,
    );
  });

  it('DELETE 路由把 adminId/caseId/turn 交给 service.revoke', async () => {
    await controller.remove('admin-1', 'conv-1', 2);
    expect(service.revoke).toHaveBeenCalledWith('admin-1', 'conv-1', 2);
  });

  it('显式暴露 DELETE /:caseId/:turn 路由', () => {
    const handler = AnnotationQueueController.prototype.remove;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(':caseId/:turn');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.DELETE,
    );
  });

  it('删除接口只对 SUPER_ADMIN / ADMIN 开放', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AnnotationQueueController.prototype.remove,
    ) as Role[];
    expect(roles).toEqual([Role.SUPER_ADMIN, Role.ADMIN]);
  });
});
