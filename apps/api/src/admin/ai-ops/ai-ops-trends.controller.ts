import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@lucky/shared';
import { AdminJwtAuthGuard } from '../auth/admin-jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { OpsTrendsQueryDto } from './dto/ops-trends-query.dto';
import { AiOpsTrendsService } from './ai-ops-trends.service';

/**
 * 运营趋势只读接口。响应只含指标聚合值，不含会话正文或用户标识。
 */
@ApiTags('Admin - AI Ops Trends')
@Controller('admin/ai-ops')
@UseGuards(AdminJwtAuthGuard, RolesGuard)
export class AiOpsTrendsController {
  constructor(private readonly service: AiOpsTrendsService) {}

  @Get('trends')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '按 UTC 完整日读取运营指标趋势' })
  getTrends(@Query() query: OpsTrendsQueryDto) {
    return this.service.getTrends(query.days);
  }
}
