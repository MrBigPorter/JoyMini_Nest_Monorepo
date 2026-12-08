// ============================================================
// 文件: apps/api/test/admin/ai-config.http.e2e-spec.ts
// 用途: 配置中心只读预览的真实 HTTP 契约（QA 55432）：
//        401/403/200，VIEWER 可读长期记忆键 preview。
// 对应 spec: admin-ai/memory-admin
//   - 记忆键治理必须可预览且可回滚
// ============================================================

import { VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as jwt from 'jsonwebtoken';
import request from 'supertest';
import { Role } from '@lucky/shared';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AiConfigService } from '@api/admin/ai-config/ai-config.service';
import { AiConfigController } from '@api/admin/ai-config/ai-config.controller';
import { createQaPrisma } from '../helpers/qa-db';

const SECRET = 'qa-ai-config-http-throwaway-secret';

const IDS: Record<string, string> = {
  [Role.SUPER_ADMIN]: 'qa_cfg_super',
  [Role.ADMIN]: 'qa_cfg_admin',
  [Role.EDITOR]: 'qa_cfg_editor',
  [Role.VIEWER]: 'qa_cfg_viewer',
  [Role.FINANCE]: 'qa_cfg_finance',
};

let app: import('@nestjs/common').INestApplication;
let prisma: ReturnType<typeof createQaPrisma>;

function tokenFor(role: Role): string {
  return jwt.sign(
    { sub: IDS[role], role, type: 'admin', username: `qa_cfg_${role}` },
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
        role: role as Role,
      },
      update: { role: role as Role },
    });
  }

  const moduleRef = await Test.createTestingModule({
    controllers: [AiConfigController],
    providers: [
      {
        provide: AiConfigService,
        useFactory: (p: PrismaService) =>
          new AiConfigService(
            p,
            {
              getAll: async () => [],
              applyAfterWrite: async () => undefined,
              applyReset: async () => undefined,
            } as any,
            { recordTx: async () => ({ id: 'qa-audit' }) } as any,
          ),
        inject: [PrismaService],
      },
      { provide: PrismaService, useValue: prisma },
    ],
  }).compile();

  app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  await app.init();
});

afterAll(async () => {
  if (app) await app.close();
  await prisma.adminUser.deleteMany({
    where: { id: { in: Object.values(IDS) } },
  });
  await prisma.$disconnect();
});

describe('GET /v1/admin/ai-config/memory-keys/preview', () => {
  it('无 token 返回 401', async () => {
    const res = await api('/api/v1/admin/ai-config/memory-keys/preview');
    expect(res.status).toBe(401);
  });

  it('VIEWER 可读 preview', async () => {
    const res = await api(
      '/api/v1/admin/ai-config/memory-keys/preview',
      Role.VIEWER,
    );

    expect(res.status).toBe(200);
    // 最小测试 app 未注册全局响应包装，直接读原始 body。
    const body = res.body?.data ?? res.body;
    expect(body.schema).toHaveLength(5);
    expect(body.policy).toBe('allow');
    expect(body.prompt).toContain('可抽取的长期记忆键');
    expect(body.source).toBe('default');
    expect(body.version).toBe(0);
  });

  it('FINANCE 无读权限返回 403', async () => {
    const res = await api(
      '/api/v1/admin/ai-config/memory-keys/preview',
      Role.FINANCE,
    );
    expect(res.status).toBe(403);
  });
});
