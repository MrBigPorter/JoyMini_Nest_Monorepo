// ============================================================
// 文件: apps/api/test/ai-memory/memory-stats.http.e2e-spec.ts
// 用途: 管理端记忆质量统计接口的真实 HTTP 契约（QA 55432）：
//        角色边界、字段约定、不返回记忆值、参数校验 400。
// 对应 spec: admin-ai/memory-admin
//   - 记忆质量必须可聚合查看
// ============================================================

import { ValidationPipe, VersioningType } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import * as jwt from 'jsonwebtoken';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { Role } from '@lucky/shared';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { AuditContextInterceptor } from '@api/common/audit/audit-context.interceptor';
import { AiMemoryService } from '@api/common/ai/ai-memory.service';
import { AiMemoryAdminController } from '@api/admin/ai-memory/ai-memory-admin.controller';
import { AiMemoryAdminService } from '@api/admin/ai-memory/ai-memory-admin.service';
import { cleanupMemory, createQaPrisma } from '../helpers/qa-db';

const SECRET = 'qa-memory-stats-throwaway-secret';
const USER = 'qa_mem_stats_user';
const PATH = '/api/v1/admin/ai-memory/stats';

const IDS: Record<Role, string> = {
  [Role.SUPER_ADMIN]: 'qa_mem_stats_super',
  [Role.ADMIN]: 'qa_mem_stats_admin',
  [Role.EDITOR]: 'qa_mem_stats_editor',
  [Role.VIEWER]: 'qa_mem_stats_viewer',
  [Role.FINANCE]: 'qa_mem_stats_finance',
} as Record<Role, string>;

let prisma: PrismaClient;
let app: import('@nestjs/common').INestApplication;

function tokenFor(role: Role): string {
  return jwt.sign(
    {
      sub: IDS[role],
      role,
      type: 'admin',
      username: `qa_mem_stats_${role.toLowerCase()}`,
    },
    SECRET,
    { expiresIn: '1h' },
  );
}

function api(path: string, role?: Role) {
  const req = request(app.getHttpServer()).get(path);
  return role ? req.set('Authorization', `Bearer ${tokenFor(role)}`) : req;
}

beforeAll(async () => {
  prisma = createQaPrisma();
  process.env.ADMIN_JWT_SECRET = SECRET;

  for (const [role, id] of Object.entries(IDS)) {
    await prisma.adminUser.upsert({
      where: { id },
      create: {
        id,
        username: `${id}_user`,
        password: 'not-used-in-tests',
        role,
      },
      update: { role },
    });
  }

  const moduleRef = await Test.createTestingModule({
    controllers: [AiMemoryAdminController],
    providers: [
      AiMemoryAdminService,
      AiMemoryService,
      AuditLogService,
      { provide: PrismaService, useValue: prisma },
    ],
  }).compile();

  app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  // 与 main.ts 一致，才能验证未知参数 / 越界参数返回 400。
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );
  app.useGlobalInterceptors(
    new AuditContextInterceptor(app.get(Reflector), app.get(AuditLogService)),
  );
  await app.init();
});

afterAll(async () => {
  if (app) await app.close();
  await cleanupMemory(prisma, USER);
  await prisma.adminUser.deleteMany({ where: { id: { in: Object.values(IDS) } } });
  await prisma.$disconnect();
});

beforeEach(async () => {
  await cleanupMemory(prisma, USER);
});

/** 5 条事件：ADD 1、UPDATE 2、DELETE 1、NO-OP 1；其中 3 条 correction。 */
async function seedEvents() {
  const now = Date.now();
  const at = (offsetMs: number) => new Date(now - offsetMs);
  await prisma.aiMemoryEvent.createMany({
    data: [
      {
        userId: USER,
        kind: 'fact',
        key: 'city',
        action: 'ADD',
        newValue: '上海',
        createdAt: at(3 * 3_600_000),
      },
      {
        userId: USER,
        kind: 'fact',
        key: 'city',
        action: 'UPDATE',
        oldValue: '上海',
        newValue: '苏州',
        reason: 'correction',
        createdAt: at(2 * 3_600_000),
      },
      {
        userId: USER,
        kind: 'fact',
        key: 'addressAs',
        action: 'UPDATE',
        oldValue: '小明',
        newValue: '小红',
        reason: 'correction',
        createdAt: at(3_600_000),
      },
      {
        userId: USER,
        kind: 'fact',
        key: 'language',
        action: 'NO-OP',
        createdAt: at(30 * 60_000),
      },
      {
        userId: USER,
        kind: 'fact',
        key: 'city',
        action: 'DELETE',
        oldValue: '苏州',
        reason: 'correction',
        createdAt: at(10 * 60_000),
      },
    ],
  });
}

describe('鉴权与角色边界', () => {
  it('无 token 401', async () => {
    const res = await api(PATH);
    expect(res.status).toBe(401);
  });

  it('VIEWER / EDITOR 403', async () => {
    for (const role of [Role.VIEWER, Role.EDITOR]) {
      const res = await api(`${PATH}?days=7`, role);
      expect(res.status).toBe(403);
    }
  });
});

describe('聚合字段', () => {
  it('ADMIN 返回 total/byAction/corrections/topKeys，且不含任何记忆值', async () => {
    await seedEvents();

    const res = await api(`${PATH}?days=7`, Role.ADMIN);

    expect(res.status).toBe(200);
    expect(res.body.range.days).toBe(7);
    expect(res.body.total).toBe(5);
    expect(res.body.byAction).toEqual({
      ADD: 1,
      UPDATE: 2,
      DELETE: 1,
      'NO-OP': 1,
    });
    expect(res.body.corrections).toBe(3);

    const topCity = res.body.topKeys.find((item: any) => item.key === 'city');
    expect(topCity).toEqual({ key: 'city', count: 3 });
    expect(res.body.topKeys[0].key).toBe('city');
    // topKeys 只含 key 与计数，不含值。
    for (const item of res.body.topKeys) {
      expect(Object.keys(item).sort()).toEqual(['count', 'key']);
    }
    // 响应任意位置都不应出现记忆值原文。
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain('上海');
    expect(raw).not.toContain('苏州');
    expect(raw).not.toContain('小红');
  });

  it('SUPER_ADMIN 同样可读', async () => {
    await seedEvents();
    const res = await api(`${PATH}?days=7`, Role.SUPER_ADMIN);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(5);
  });

  it('范围内无事件时 200 且 total=0', async () => {
    const res = await api(`${PATH}?days=7`, Role.ADMIN);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
    expect(res.body.corrections).toBe(0);
    expect(res.body.topKeys).toEqual([]);
  });

  it('groupBy=day 只返回有事件的日期，不补零', async () => {
    await seedEvents();

    const res = await api(`${PATH}?days=7&groupBy=day`, Role.ADMIN);

    expect(res.status).toBe(200);
    const daily: Array<{ date: string; count: number }> = res.body.daily;
    expect(Array.isArray(daily)).toBe(true);
    // 事件都在 3 小时内，最多跨 2 个 UTC 日；绝不补齐成 7 天。
    expect(daily.length).toBeGreaterThan(0);
    expect(daily.length).toBeLessThanOrEqual(2);
    expect(daily.every((item) => item.count > 0)).toBe(true);
    expect(daily.reduce((sum, item) => sum + item.count, 0)).toBe(5);
  });

  it('from/to 成对可用且 days 为 null', async () => {
    await seedEvents();
    const to = new Date();
    const from = new Date(to.getTime() - 86_400_000);

    const res = await api(
      `${PATH}?from=${from.toISOString()}&to=${to.toISOString()}`,
      Role.ADMIN,
    );

    expect(res.status).toBe(200);
    expect(res.body.range.days).toBeNull();
    expect(res.body.total).toBe(5);
  });
});

describe('参数校验 400', () => {
  it('days 越界 400', async () => {
    for (const days of ['0', '91', '1.5', 'abc']) {
      const res = await api(`${PATH}?days=${days}`, Role.ADMIN);
      expect(res.status).toBe(400);
    }
  });

  it('topKeys 越界 400', async () => {
    const res = await api(`${PATH}?topKeys=51`, Role.ADMIN);
    expect(res.status).toBe(400);
  });

  it('groupBy 非 day 400', async () => {
    const res = await api(`${PATH}?groupBy=week`, Role.ADMIN);
    expect(res.status).toBe(400);
  });

  it('未知参数 400', async () => {
    const res = await api(`${PATH}?cursor=abc`, Role.ADMIN);
    expect(res.status).toBe(400);
  });

  it('只给 from 400', async () => {
    const res = await api(
      `${PATH}?from=2026-12-01T00:00:00.000Z`,
      Role.ADMIN,
    );
    expect(res.status).toBe(400);
  });

  it('days 与 from/to 同时提供 400', async () => {
    const res = await api(
      `${PATH}?days=7&from=2026-12-01T00:00:00.000Z&to=2026-12-09T00:00:00.000Z`,
      Role.ADMIN,
    );
    expect(res.status).toBe(400);
  });

  it('跨度超过 90 天 400', async () => {
    const res = await api(
      `${PATH}?from=2026-01-01T00:00:00.000Z&to=2026-12-01T00:00:00.000Z`,
      Role.ADMIN,
    );
    expect(res.status).toBe(400);
  });
});
