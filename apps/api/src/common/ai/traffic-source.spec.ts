import { Prisma } from '@prisma/client';
import {
  ACCEPTANCE_TRAFFIC,
  BUSINESS_TRAFFIC,
  E2E_ACCEPTANCE_TRAFFIC_SOURCE,
  NOT_ACCEPTANCE_TRAFFIC,
  NOT_SIMULATION_TRAFFIC,
  REAL_TRAFFIC,
  SIMULATION_TRAFFIC,
  SIMULATION_TRAFFIC_SOURCE,
  trafficFilterFor,
  trafficKindOf,
} from './traffic-source';
import {
  NOT_SIMULATION_TRAFFIC as HANDOFF_NOT_SIMULATION_TRAFFIC,
  SIMULATION_TRAFFIC_SOURCE as HANDOFF_SIMULATION_TRAFFIC_SOURCE,
} from './handoff-rate';

describe('traffic-source', () => {
  it('标记白名单分类：sim / acceptance / 其余 real', () => {
    expect(
      trafficKindOf({ trafficSource: SIMULATION_TRAFFIC_SOURCE }),
    ).toBe('sim');
    expect(
      trafficKindOf({ trafficSource: E2E_ACCEPTANCE_TRAFFIC_SOURCE }),
    ).toBe('acceptance');
    expect(trafficKindOf({ trafficSource: 'unknown_v1' })).toBe('real');
    expect(trafficKindOf({})).toBe('real');
    expect(trafficKindOf(null)).toBe('real');
    expect(trafficKindOf(undefined)).toBe('real');
    expect(trafficKindOf('not-an-object')).toBe('real');
  });

  it('正负过滤片段按 trafficSource 路径匹配', () => {
    expect(SIMULATION_TRAFFIC).toEqual({
      aiMetadata: {
        path: ['trafficSource'],
        equals: 'simulation_support_v1',
      },
    });
    expect(ACCEPTANCE_TRAFFIC).toEqual({
      aiMetadata: {
        path: ['trafficSource'],
        equals: 'e2e_acceptance_v1',
      },
    });
    expect(NOT_ACCEPTANCE_TRAFFIC).toEqual({
      OR: [{ aiMetadata: { equals: Prisma.AnyNull } }, { NOT: ACCEPTANCE_TRAFFIC }],
    });
  });

  it('real 同时排除 sim 与 acceptance，业务口径只排除 acceptance', () => {
    expect(REAL_TRAFFIC).toEqual({
      AND: [NOT_SIMULATION_TRAFFIC, NOT_ACCEPTANCE_TRAFFIC],
    });
    expect(BUSINESS_TRAFFIC).toBe(NOT_ACCEPTANCE_TRAFFIC);
  });

  it('trafficFilterFor 覆盖 all / real / sim / acceptance', () => {
    expect(trafficFilterFor('all')).toEqual({});
    expect(trafficFilterFor('real')).toBe(REAL_TRAFFIC);
    expect(trafficFilterFor('sim')).toBe(SIMULATION_TRAFFIC);
    expect(trafficFilterFor('acceptance')).toBe(ACCEPTANCE_TRAFFIC);
  });

  it('handoff-rate 的 re-export 与唯一落点是同一对象', () => {
    expect(HANDOFF_NOT_SIMULATION_TRAFFIC).toBe(NOT_SIMULATION_TRAFFIC);
    expect(HANDOFF_SIMULATION_TRAFFIC_SOURCE).toBe(SIMULATION_TRAFFIC_SOURCE);
  });
});
