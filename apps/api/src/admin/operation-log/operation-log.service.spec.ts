import { Test, TestingModule } from '@nestjs/testing';
import { OperationLogService } from './operation-log.service';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { RedisService } from '@api/common/redis/redis.service';
import { QueryOperationLogDto } from './dto/query-operation-log.dto';
import { TimeHelper } from '@lucky/shared';

describe('OperationLogService', () => {
  let service: OperationLogService;

  const mockPrismaService = {
    adminOperationLog: {
      findMany: jest.fn(),
      count: jest.fn(),
      groupBy: jest.fn(),
    },
  };
  const mockRedisService = {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OperationLogService,
        {
          provide: PrismaService,
          useValue: mockPrismaService,
        },
        {
          provide: RedisService,
          useValue: mockRedisService,
        },
      ],
    }).compile();

    service = module.get<OperationLogService>(OperationLogService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getList', () => {
    it('should return paginated operation logs with default params', async () => {
      const mockLogs = [
        {
          id: '1',
          adminId: 'admin-1',
          adminName: 'testadmin',
          module: 'auth',
          action: 'LOGIN',
          details: 'Admin login',
          requestIp: '127.0.0.1',
          createdAt: new Date(),
          admin: {
            id: 'admin-1',
            username: 'testadmin',
            realName: 'Test Admin',
          },
        },
      ];

      mockPrismaService.adminOperationLog.findMany.mockResolvedValue(mockLogs);
      mockPrismaService.adminOperationLog.count.mockResolvedValue(1);

      const query: QueryOperationLogDto = { page: 1, pageSize: 10 };
      const result = await service.getList(query);

      expect(result).toEqual({
        list: [
          {
            ...mockLogs[0],
            source: 'operation-log',
            actor: { id: 'admin-1', name: 'testadmin' },
            target: null,
            from: null,
            to: null,
            reason: null,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 10,
      });

      expect(mockPrismaService.adminOperationLog.findMany).toHaveBeenCalledWith(
        {
          where: {},
          skip: 0,
          take: 10,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          include: {
            admin: {
              select: {
                id: true,
                username: true,
                realName: true,
              },
            },
          },
        },
      );
    });

    it('should filter by adminId', async () => {
      mockPrismaService.adminOperationLog.findMany.mockResolvedValue([]);
      mockPrismaService.adminOperationLog.count.mockResolvedValue(0);

      const query: QueryOperationLogDto = {
        page: 1,
        pageSize: 10,
        adminId: 'admin-123',
      };

      await service.getList(query);

      expect(mockPrismaService.adminOperationLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { adminId: 'admin-123' },
        }),
      );
    });

    it('should filter by action', async () => {
      mockPrismaService.adminOperationLog.findMany.mockResolvedValue([]);
      mockPrismaService.adminOperationLog.count.mockResolvedValue(0);

      const query: QueryOperationLogDto = {
        page: 1,
        pageSize: 10,
        action: 'AUDIT',
      };

      await service.getList(query);

      expect(mockPrismaService.adminOperationLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            action: { contains: 'audit', mode: 'insensitive' },
          },
        }),
      );
    });

    it('should ignore action filter when value is ALL', async () => {
      mockPrismaService.adminOperationLog.findMany.mockResolvedValue([]);
      mockPrismaService.adminOperationLog.count.mockResolvedValue(0);

      const query: QueryOperationLogDto = {
        page: 1,
        pageSize: 10,
        action: 'ALL',
      };

      await service.getList(query);

      expect(mockPrismaService.adminOperationLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: {} }),
      );
    });

    it('should filter by keyword (adminName, details, module, action)', async () => {
      mockPrismaService.adminOperationLog.findMany.mockResolvedValue([]);
      mockPrismaService.adminOperationLog.count.mockResolvedValue(0);

      const query: QueryOperationLogDto = {
        page: 1,
        pageSize: 10,
        keyword: 'test',
      };

      await service.getList(query);

      expect(mockPrismaService.adminOperationLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            OR: [
              {
                adminName: { contains: 'test', mode: 'insensitive' },
              },
              {
                details: { contains: 'test', mode: 'insensitive' },
              },
              {
                module: { contains: 'test', mode: 'insensitive' },
              },
              {
                action: { contains: 'test', mode: 'insensitive' },
              },
            ],
          },
        }),
      );
    });

    it('should filter by date range', async () => {
      mockPrismaService.adminOperationLog.findMany.mockResolvedValue([]);
      mockPrismaService.adminOperationLog.count.mockResolvedValue(0);

      const startDate = '2026-03-01';
      const endDate = '2026-03-16';

      await service.getList({
        page: 1,
        pageSize: 10,
        startDate,
        endDate,
      });

      expect(mockPrismaService.adminOperationLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            createdAt: {
              gte: TimeHelper.getStartOfDay(startDate),
              lte: TimeHelper.getEndOfDay(endDate),
            },
          },
        }),
      );
    });

    it('should handle pagination correctly', async () => {
      mockPrismaService.adminOperationLog.findMany.mockResolvedValue([]);
      mockPrismaService.adminOperationLog.count.mockResolvedValue(0);

      await service.getList({ page: 3, pageSize: 20 });

      expect(mockPrismaService.adminOperationLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          skip: 40, // (3 - 1) * 20
          take: 20,
        }),
      );
    });

    it('should combine multiple filters', async () => {
      mockPrismaService.adminOperationLog.findMany.mockResolvedValue([]);
      mockPrismaService.adminOperationLog.count.mockResolvedValue(0);

      const query: QueryOperationLogDto = {
        page: 1,
        pageSize: 10,
        adminId: 'admin-123',
        action: 'UPDATE',
        keyword: 'product',
        startDate: '2026-03-01',
        endDate: '2026-03-16',
      };

      await service.getList(query);

      expect(mockPrismaService.adminOperationLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            adminId: 'admin-123',
            action: { contains: 'update', mode: 'insensitive' },
            OR: [
              {
                adminName: { contains: 'product', mode: 'insensitive' },
              },
              {
                details: { contains: 'product', mode: 'insensitive' },
              },
              {
                module: { contains: 'product', mode: 'insensitive' },
              },
              {
                action: { contains: 'product', mode: 'insensitive' },
              },
            ],
            createdAt: {
              gte: TimeHelper.getStartOfDay('2026-03-01'),
              lte: TimeHelper.getEndOfDay('2026-03-16'),
            },
          },
        }),
      );
    });

    it('should filter by module whitelist array', async () => {
      mockPrismaService.adminOperationLog.findMany.mockResolvedValue([]);
      mockPrismaService.adminOperationLog.count.mockResolvedValue(0);

      await service.getList({
        page: 1,
        pageSize: 10,
        module: ['ai-ops-clusters', 'ai-prompt'],
      });

      expect(mockPrismaService.adminOperationLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            module: { in: ['ai-ops-clusters', 'ai-prompt'] },
          },
        }),
      );
    });

    it('should normalize audit details into target/from/to/reason', async () => {
      const createdAt = new Date('2026-12-05T10:00:00.000Z');
      mockPrismaService.adminOperationLog.findMany.mockResolvedValue([
        {
          id: 'log-1',
          adminId: 'admin-1',
          adminName: 'porter',
          module: 'ai-prompt',
          action: 'activate',
          details: JSON.stringify({
            target: 'prompt-1',
            from: 2,
            to: 3,
            reason: 'manual-activate',
            actorId: 'admin-1',
          }),
          requestIp: '127.0.0.1',
          createdAt,
          admin: { id: 'admin-1', username: 'porter', realName: 'Porter' },
        },
      ]);
      mockPrismaService.adminOperationLog.count.mockResolvedValue(1);

      const result = await service.getList({ page: 1, pageSize: 10 });

      expect(result.list[0]).toEqual(
        expect.objectContaining({
          source: 'operation-log',
          actor: { id: 'admin-1', name: 'porter' },
          action: 'activate',
          target: 'prompt-1',
          from: 2,
          to: 3,
          reason: 'manual-activate',
          createdAt,
        }),
      );
    });

    it('should keep raw details when audit details cannot be parsed', async () => {
      mockPrismaService.adminOperationLog.findMany.mockResolvedValue([
        {
          id: 'log-2',
          adminId: 'admin-2',
          adminName: 'ops',
          module: 'ai-eval',
          action: 'promote',
          details: '{not-json',
          requestIp: null,
          createdAt: new Date('2026-12-05T11:00:00.000Z'),
          admin: null,
        },
      ]);
      mockPrismaService.adminOperationLog.count.mockResolvedValue(1);

      const result = await service.getList({ page: 1, pageSize: 10 });

      expect(result.list[0]).toEqual(
        expect.objectContaining({
          source: 'operation-log',
          actor: { id: 'admin-2', name: 'ops' },
          target: null,
          from: null,
          to: null,
          reason: null,
          details: '{not-json',
        }),
      );
    });
  });

  describe('过滤', () => {
    it('target 走 details 子串过滤，requestId 精确匹配', async () => {
      mockPrismaService.adminOperationLog.findMany.mockResolvedValue([]);
      mockPrismaService.adminOperationLog.count.mockResolvedValue(0);

      await service.getList({
        page: 1,
        pageSize: 10,
        target: 'doc-1',
        requestId: 'req-1',
      });

      expect(mockPrismaService.adminOperationLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            details: { contains: 'doc-1', mode: 'insensitive' },
            requestId: 'req-1',
          }),
        }),
      );
    });
  });

  describe('getTargetHistory', () => {
    it('按模块 + 精确 target 子串查历史，时间倒序，字段归一化完整', async () => {
      const rows = [
        {
          id: 'log-2',
          adminId: 'admin-1',
          adminName: 'porter',
          module: 'ai-eval',
          action: 'annotation-save',
          details: JSON.stringify({
            target: 'prod#1',
            from: 'correctness=unsolved',
            to: 'correctness=solved',
            reason: '改判',
            actorId: 'admin-1',
          }),
          requestIp: '127.0.0.1',
          createdAt: new Date('2026-12-06T10:00:00.000Z'),
          admin: { id: 'admin-1', username: 'porter', realName: 'Porter' },
        },
        {
          id: 'log-1',
          adminId: 'admin-2',
          adminName: 'ops',
          module: 'ai-eval',
          action: 'annotation-save',
          details: JSON.stringify({
            target: 'prod#1',
            from: 'unannotated',
            to: 'correctness=unsolved',
          }),
          requestIp: null,
          createdAt: new Date('2026-12-05T10:00:00.000Z'),
          admin: { id: 'admin-2', username: 'ops', realName: null },
        },
      ];
      mockPrismaService.adminOperationLog.findMany.mockResolvedValue(rows);

      const result = await service.getTargetHistory({
        module: 'ai-eval',
        target: 'prod#1',
      });

      expect(mockPrismaService.adminOperationLog.findMany).toHaveBeenCalledWith({
        where: {
          module: 'ai-eval',
          details: { contains: '"target":"prod#1"' },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 50,
        include: {
          admin: { select: { id: true, username: true, realName: true } },
        },
      });
      expect(result).toMatchObject({
        module: 'ai-eval',
        target: 'prod#1',
        total: 2,
      });
      // 顺序沿用仓储返回（时间倒序），不做二次排序
      expect(result.list.map((row) => row.id)).toEqual(['log-2', 'log-1']);
      expect(result.list[0]).toEqual(
        expect.objectContaining({
          source: 'operation-log',
          actor: { id: 'admin-1', name: 'porter' },
          target: 'prod#1',
          from: 'correctness=unsolved',
          to: 'correctness=solved',
          reason: '改判',
        }),
      );
      expect(result.list[1]).toEqual(
        expect.objectContaining({
          target: 'prod#1',
          from: 'unannotated',
          to: 'correctness=unsolved',
          reason: null,
        }),
      );
    });

    it('limit 收敛到 1..200，缺省 50', async () => {
      mockPrismaService.adminOperationLog.findMany.mockResolvedValue([]);

      await service.getTargetHistory({ module: 'ai-eval', target: 'a', limit: 0 });
      expect(mockPrismaService.adminOperationLog.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({ take: 1 }),
      );

      await service.getTargetHistory({
        module: 'ai-eval',
        target: 'a',
        limit: 999,
      });
      expect(mockPrismaService.adminOperationLog.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({ take: 200 }),
      );

      await service.getTargetHistory({ module: 'ai-eval', target: 'a' });
      expect(mockPrismaService.adminOperationLog.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({ take: 50 }),
      );
    });
  });

  describe('getFacets', () => {
    function arrangeFacets() {
      mockPrismaService.adminOperationLog.groupBy
        .mockResolvedValueOnce([
          { module: 'ai-eval', _count: { _all: 10 } },
          { module: 'ai-unknown-x', _count: { _all: 2 } },
          { module: 'knowledge-base', _count: { _all: 5 } },
        ])
        .mockResolvedValueOnce([
          { action: 'promote', _count: { _all: 10 } },
          { action: 'rollback', _count: { _all: 7 } },
        ])
        .mockResolvedValueOnce([
          { module: 'ai-eval', action: 'promote', _count: { _all: 8 } },
          { module: 'ai-eval', action: 'cancel', _count: { _all: 2 } },
          { module: 'ai-unknown-x', action: 'rollback', _count: { _all: 2 } },
        ]);
    }

    it('返回按计数降序的 module/action 分面，未知 module 也保留', async () => {
      arrangeFacets();

      const result = await service.getFacets();

      expect(result.days).toBe(7);
      expect(result.modules.map((entry) => entry.value)).toEqual([
        'ai-eval',
        'knowledge-base',
        'ai-unknown-x',
      ]);
      expect(result.modules[2]).toEqual({ value: 'ai-unknown-x', count: 2 });
      expect(result.actions.map((entry) => entry.value)).toEqual([
        'promote',
        'rollback',
      ]);
      expect(result.pairs).toEqual([
        { module: 'ai-eval', action: 'promote', count: 8 },
        { module: 'ai-eval', action: 'cancel', count: 2 },
        { module: 'ai-unknown-x', action: 'rollback', count: 2 },
      ]);
      expect(mockRedisService.set).toHaveBeenCalledWith(
        'ai:audit:facets:7',
        expect.any(String),
        60,
      );
    });

    it('命中缓存时不查库', async () => {
      mockRedisService.get.mockResolvedValueOnce(
        JSON.stringify({
          from: '2026-12-01T00:00:00.000Z',
          to: '2026-12-06T00:00:00.000Z',
          days: 7,
          modules: [{ value: 'ai-eval', count: 1 }],
          actions: [],
          pairs: [],
        }),
      );

      const result = await service.getFacets({ days: 7 });

      expect(result.modules).toEqual([{ value: 'ai-eval', count: 1 }]);
      expect(
        mockPrismaService.adminOperationLog.groupBy,
      ).not.toHaveBeenCalled();
    });

    it('Redis 不可用时降级直查，仍返回分面', async () => {
      mockRedisService.get.mockRejectedValueOnce(new Error('redis down'));
      mockRedisService.set.mockRejectedValueOnce(new Error('redis down'));
      arrangeFacets();

      const result = await service.getFacets({ days: 30 });

      expect(result.days).toBe(30);
      expect(result.modules).toHaveLength(3);
    });

    it('days 参数收敛到 1..90', async () => {
      arrangeFacets();

      await service.getFacets({ days: 999 });
      expect(mockRedisService.set).toHaveBeenCalledWith(
        'ai:audit:facets:90',
        expect.any(String),
        60,
      );
    });
  });
});
