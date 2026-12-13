import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { OperationLogService } from './operation-log.service';
import { QueryOperationLogDto } from './dto/query-operation-log.dto';
import { QueryAuditHistoryDto } from './dto/query-audit-history.dto';
import { AdminJwtAuthGuard } from '../auth/admin-jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { Role } from '@lucky/shared';

@Controller('admin/operation-logs')
@UseGuards(AdminJwtAuthGuard, RolesGuard)
export class OperationLogController {
  constructor(private readonly operationLogService: OperationLogService) {}

  @Get('list')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  async getList(@Query() query: QueryOperationLogDto) {
    return this.operationLogService.getList(query);
  }

  /** 按目标追溯：某条标注/安全事件的完整变更历史（时间倒序）。 */
  @Get('target-history')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  async getTargetHistory(@Query() query: QueryAuditHistoryDto) {
    return this.operationLogService.getTargetHistory(query);
  }

  /** 审计分面：时间窗内出现过的 module/action 及计数（缓存 60s）。 */
  @Get('facets')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  async getFacets(@Query('days') days?: string) {
    const parsed = days ? parseInt(days, 10) : undefined;
    return this.operationLogService.getFacets({
      days: Number.isFinite(parsed) ? parsed : undefined,
    });
  }
}
