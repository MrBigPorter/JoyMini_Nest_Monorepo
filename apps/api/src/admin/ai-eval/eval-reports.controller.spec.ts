/* eslint-disable @typescript-eslint/unbound-method -- 测试里把原型方法当值传给 Reflect.getMetadata，不存在 this 绑定风险 */
import { Role } from '@lucky/shared';
import { ROLES_KEY } from '../auth/roles.decorator';
import { EvalReportsController } from './eval-reports.controller';
import { EvalReportsService } from './eval-reports.service';

describe('EvalReportsController', () => {
  let service: {
    list: jest.Mock;
    latest: jest.Mock;
    trend: jest.Mock;
  };
  let controller: EvalReportsController;

  beforeEach(() => {
    service = {
      list: jest.fn().mockResolvedValue([]),
      latest: jest.fn().mockResolvedValue(null),
      trend: jest.fn().mockResolvedValue([]),
    };
    controller = new EvalReportsController(
      service as unknown as EvalReportsService,
    );
  });

  it('trend 把 days 字符串转成数字后交给 service', async () => {
    await controller.trend('14');
    expect(service.trend).toHaveBeenCalledWith(14);
  });

  it('trend 缺省 days 时按 30 天处理', async () => {
    await controller.trend(undefined);
    expect(service.trend).toHaveBeenCalledWith(30);
  });

  it('trend 对非法 days 也交给 service 兜底', async () => {
    await controller.trend('abc');
    expect(service.trend).toHaveBeenCalledWith(NaN);
  });

  it('趋势接口只对 SUPER_ADMIN / ADMIN 开放', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      EvalReportsController.prototype.trend,
    ) as Role[];
    expect(roles).toEqual([Role.SUPER_ADMIN, Role.ADMIN]);
  });
});
