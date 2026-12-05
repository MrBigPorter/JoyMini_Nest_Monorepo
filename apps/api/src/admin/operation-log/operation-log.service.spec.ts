import { Test, TestingModule } from '@nestjs/testing';
import { OperationLogService } from './operation-log.service';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { QueryOperationLogDto } from './dto/query-operation-log.dto';
import { TimeHelper } from '@lucky/shared';

describe('OperationLogService', () => {
  let service: OperationLogService;

  const mockPrismaService = {
    adminOperationLog: {
      findMany: jest.fn(),
      count: jest.fn(),
    },
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OperationLogService,
        {
          provide: PrismaService,
          useValue: mockPrismaService,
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
});
