/* eslint-disable @typescript-eslint/unbound-method */
import { Reflector } from '@nestjs/core';
import { Role } from '@lucky/shared';
import { ROLES_KEY } from '../auth/roles.decorator';
import { AiOpsTrendsController } from './ai-ops-trends.controller';

describe('AiOpsTrendsController', () => {
  it('把 days 透传给 service（clamp 在 service 内）', async () => {
    const service = { getTrends: jest.fn().mockResolvedValue({ series: [] }) };
    const controller = new AiOpsTrendsController(service as never);

    await controller.getTrends({ days: 999 });

    expect(service.getTrends).toHaveBeenCalledWith(999);
  });

  it('仅 SUPER_ADMIN / ADMIN 可读趋势', () => {
    const roles = new Reflector().get(
      ROLES_KEY,
      AiOpsTrendsController.prototype.getTrends,
    ) as Role[];

    expect(roles).toEqual(
      expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN]),
    );
    expect(roles).not.toContain(Role.VIEWER);
    expect(roles).not.toContain(Role.EDITOR);
  });
});
