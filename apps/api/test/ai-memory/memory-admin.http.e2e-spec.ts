// ============================================================
// 文件: apps/api/test/ai-memory/memory-admin.http.e2e-spec.ts
// 用途: 管理端记忆接口的真实 HTTP 契约（QA 55432）：
//        401/403/404/200、角色边界、软删→恢复、整用户删除、
//        每次写操作恰好一条审计（拦截器 + service 显式写入不重复）。
// 对应 spec: admin-ai/memory-admin
//   - 管理端写接口仅 SUPER_ADMIN
//   - 每次写操作必须写且只写一条审计
// ============================================================

import { VersioningType } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import * as jwt from 'jsonwebtoken';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { AUDIT_ACTION, AUDIT_MODULE, Role } from '@lucky/shared';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { AuditContextInterceptor } from '@api/common/audit/audit-context.interceptor';
import { AiMemoryService } from '@api/common/ai/ai-memory.service';
import { AiMemoryAdminController } from '@api/admin/ai-memory/ai-memory-admin.controller';
import { AiMemoryAdminService } from '@api/admin/ai-memory/ai-memory-admin.service';
import { cleanupMemory, createQaPrisma } from '../helpers/qa-db';

const SECRET = 'qa-memory-http-throwaway-secret';
const USER = 'qa_mem_httpuser';

const IDS: Record<Role, string> = {
  [Role.SUPER_ADMIN]: 'qa_mem_admin_super',
  [Role.ADMIN]: 'qa_mem_admin_admin',
  [Role.EDITOR]: 'qa_mem_admin_editor',
  [Role.VIEWER]: 'qa_mem_admin_viewer',
  [Role.FINANCE]: 'qa_mem_admin_finance',
} as Record<Role, string>;

const ADMIN_IDS = Object.values(IDS);

let prisma: PrismaClient;
let app: import('@nestjs/common').INestApplication;

function tokenFor(
  role: Role,
  options: jwt.SignOptions = { expiresIn: '1h' },
): string {
  return jwt.sign(
    {
      sub: IDS[role],
      role,
      type: 'admin',
      username: `qa_mem_${role.toLowerCase()}`,
    },
    SECRET,
    options,
  );
}

function api(method: 'get' | 'delete' | 'patch', path: string, role?: Role) {
  const req = request(app.getHttpServer())[method](path);
  return role ? req.set('Authorization', `Bearer ${tokenFor(role)}`) : req;
}

async function memoryAuditCount(action?: string): Promise<number> {
  return prisma.adminOperationLog.count({
    where: {
      module: AUDIT_MODULE.MEMORY,
      adminId: { in: ADMIN_IDS },
      ...(action ? { action } : {}),
    },
  });
}

beforeAll(async () => {
  prisma = createQaPrisma();
  // createQaPrisma 会加载 qa/.env.qa；必须在之后覆盖成测试专用密钥，
  // 让同进程里的 guard 与签发端使用同一个值（不读取真实密钥）。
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
  // 与生产一致：/api/v1 前缀 + URI 版本；审计拦截器负责建立上下文。
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalInterceptors(
    new AuditContextInterceptor(app.get(Reflector), app.get(AuditLogService)),
  );
  await app.init();
});

afterAll(async () => {
  if (app) await app.close();
  await cleanupMemory(prisma, USER);
  await prisma.adminOperationLog.deleteMany({
    where: { adminId: { in: ADMIN_IDS } },
  });
  await prisma.adminUser.deleteMany({ where: { id: { in: ADMIN_IDS } } });
  await prisma.$disconnect();
});

beforeEach(async () => {
  await cleanupMemory(prisma, USER);
  await prisma.adminOperationLog.deleteMany({
    where: { adminId: { in: ADMIN_IDS } },
  });
});

async function seedMemory(key = 'city', value = '上海') {
  return prisma.aiUserMemory.create({
    data: {
      id: `qa_mem_${key}`,
      userId: USER,
      kind: 'fact',
      key,
      value,
      confidence: 1,
      expiresAt: new Date(Date.now() + 90 * 86_400_000),
    },
  });
}

describe('鉴权 401', () => {
  it('无 token 拒绝', async () => {
    const res = await api('get', `/api/v1/admin/ai-memory/users/${USER}`);
    expect(res.status).toBe(401);
  });

  it('畸形 token 拒绝', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/admin/ai-memory/users/${USER}`)
      .set('Authorization', 'Bearer not-a-jwt');
    expect(res.status).toBe(401);
  });

  it('过期 token 拒绝', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/admin/ai-memory/users/${USER}`)
      .set(
        'Authorization',
        `Bearer ${tokenFor(Role.SUPER_ADMIN, { expiresIn: -10 })}`,
      );
    expect(res.status).toBe(401);
  });
});

describe('角色边界', () => {
  it('VIEWER / EDITOR 读接口 403', async () => {
    for (const role of [Role.VIEWER, Role.EDITOR]) {
      const res = await api(
        'get',
        `/api/v1/admin/ai-memory/users/${USER}`,
        role,
      );
      expect(res.status).toBe(403);
    }
  });

  it('ADMIN 可读，返回记忆与摘要', async () => {
    await seedMemory();
    const res = await api(
      'get',
      `/api/v1/admin/ai-memory/users/${USER}`,
      Role.ADMIN,
    );
    expect(res.status).toBe(200);
    expect(res.body.userId).toBe(USER);
    expect(res.body.memories).toHaveLength(1);
    expect(res.body.memories[0]).toMatchObject({ key: 'city', value: '上海' });
  });

  it('ADMIN 写接口 403 且不产生审计', async () => {
    const memory = await seedMemory();
    const res = await api(
      'delete',
      `/api/v1/admin/ai-memory/${memory.id}`,
      Role.ADMIN,
    );
    expect(res.status).toBe(403);
    expect(await memoryAuditCount()).toBe(0);
    // 数据未被改动。
    const after = await prisma.aiUserMemory.findUnique({
      where: { id: memory.id },
    });
    expect(after?.status).toBe('ACTIVE');
  });
});

describe('写操作与审计', () => {
  it('SUPER_ADMIN 软删成功，写一条 MEMORY_DELETE 审计', async () => {
    const memory = await seedMemory();

    const res = await api(
      'delete',
      `/api/v1/admin/ai-memory/${memory.id}`,
      Role.SUPER_ADMIN,
    );

    expect(res.status).toBe(200);
    const after = await prisma.aiUserMemory.findUnique({
      where: { id: memory.id },
    });
    expect(after?.status).toBe('DELETED');
    expect(await memoryAuditCount(AUDIT_ACTION.MEMORY_DELETE)).toBe(1);
    const log = await prisma.adminOperationLog.findFirst({
      where: {
        module: AUDIT_MODULE.MEMORY,
        action: AUDIT_ACTION.MEMORY_DELETE,
      },
    });
    expect(log?.adminId).toBe(IDS[Role.SUPER_ADMIN]);
    expect(log?.details).toContain(memory.id);
  });

  it('SUPER_ADMIN 恢复软删记忆，写一条 MEMORY_RESTORE 审计', async () => {
    const memory = await seedMemory();
    await prisma.aiUserMemory.update({
      where: { id: memory.id },
      data: { status: 'DELETED' },
    });

    const res = await api(
      'patch',
      `/api/v1/admin/ai-memory/${memory.id}/restore`,
      Role.SUPER_ADMIN,
    );

    expect(res.status).toBe(200);
    const after = await prisma.aiUserMemory.findUnique({
      where: { id: memory.id },
    });
    expect(after?.status).toBe('ACTIVE');
    expect(await memoryAuditCount(AUDIT_ACTION.MEMORY_RESTORE)).toBe(1);
  });

  it('整用户删除清空记忆、摘要、事件，写一条 MEMORY_PURGE', async () => {
    await seedMemory();
    await prisma.aiMemorySummary.create({
      data: {
        userId: USER,
        threadId: 'qa_mem_thread',
        summary: 'qa_mem_summary',
        expiresAt: new Date(Date.now() + 90 * 86_400_000),
      },
    });
    await prisma.aiMemoryEvent.create({
      data: {
        userId: USER,
        kind: 'fact',
        key: 'city',
        action: 'ADD',
        newValue: '上海',
      },
    });

    const res = await api(
      'delete',
      `/api/v1/admin/ai-memory/users/${USER}`,
      Role.SUPER_ADMIN,
    );

    expect(res.status).toBe(200);
    expect(await prisma.aiUserMemory.count({ where: { userId: USER } })).toBe(
      0,
    );
    expect(
      await prisma.aiMemorySummary.count({ where: { userId: USER } }),
    ).toBe(0);
    expect(await prisma.aiMemoryEvent.count({ where: { userId: USER } })).toBe(
      0,
    );
    expect(await memoryAuditCount(AUDIT_ACTION.MEMORY_PURGE)).toBe(1);
  });
});

describe('404', () => {
  it('不存在的记忆查历史 404', async () => {
    const res = await api(
      'get',
      '/api/v1/admin/ai-memory/missing/events',
      Role.ADMIN,
    );
    expect(res.status).toBe(404);
  });

  it('删除不存在的记忆 404，不写审计', async () => {
    const res = await api(
      'delete',
      '/api/v1/admin/ai-memory/missing',
      Role.SUPER_ADMIN,
    );
    expect(res.status).toBe(404);
    expect(await memoryAuditCount()).toBe(0);
  });

  it('恢复不存在的记忆 404', async () => {
    const res = await api(
      'patch',
      '/api/v1/admin/ai-memory/missing/restore',
      Role.SUPER_ADMIN,
    );
    expect(res.status).toBe(404);
  });
});

describe('变更历史', () => {
  it('返回按时间倒序的事件', async () => {
    const memory = await seedMemory();
    // 显式错开 createdAt：createMany 同一语句内时间戳相同，倒序会不稳定。
    await prisma.aiMemoryEvent.createMany({
      data: [
        {
          userId: USER,
          kind: 'fact',
          key: 'city',
          action: 'ADD',
          newValue: '上海',
          createdAt: new Date(Date.now() - 1_000),
        },
        {
          userId: USER,
          kind: 'fact',
          key: 'city',
          action: 'UPDATE',
          oldValue: '上海',
          newValue: '苏州',
          createdAt: new Date(),
        },
      ],
    });

    const res = await api(
      'get',
      `/api/v1/admin/ai-memory/${memory.id}/events`,
      Role.ADMIN,
    );

    expect(res.status).toBe(200);
    expect(res.body.events.map((e: any) => e.action)).toEqual([
      'UPDATE',
      'ADD',
    ]);
  });
});
