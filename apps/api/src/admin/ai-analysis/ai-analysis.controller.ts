import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsDateString, IsIn, IsOptional, IsString } from 'class-validator';
import { Role } from '@lucky/shared';
import { AdminJwtAuthGuard } from '../auth/admin-jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUserId } from '@api/common/decorators/user.decorator';
import { Audit } from '@api/common/audit/audit.decorator';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import {
  AiAnalysisService,
  parseTrafficScope,
  TRAFFIC_SCOPE_VALUES,
  type TrafficScope,
} from './ai-analysis.service';

export class RunAnalysisDto {
  @IsOptional()
  @IsDateString()
  date?: string;

  @IsOptional()
  @IsIn(TRAFFIC_SCOPE_VALUES as unknown as string[])
  trafficScope?: TrafficScope;
}

export class UpdateClusterDto {
  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  ownerAdminId?: string | null;

  @IsOptional()
  @IsString()
  fixType?: string | null;

  @IsOptional()
  @IsString()
  suggestedCause?: string | null;
}

export class ClusterRegressionDto {
  @IsString()
  datasetId!: string;

  @IsString()
  expected!: string;
}

@ApiTags('Admin - AI Analysis')
@Controller('admin/ai-analysis')
@UseGuards(AdminJwtAuthGuard, RolesGuard)
export class AiAnalysisController {
  constructor(private readonly service: AiAnalysisService) {}

  @Post('runs')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '跑一个 UTC 日窗口的问题事件与指标（幂等）' })
  @Audit({
    module: AUDIT_MODULE.CLUSTERS,
    action: AUDIT_ACTION.CLUSTER_RUN_ANALYSIS,
    targetParam: 'date',
  })
  run(@Body() dto: RunAnalysisDto, @CurrentUserId() adminId: string) {
    return this.service.runWindow(dto.date, adminId, dto.trafficScope);
  }

  @Get('runs')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '分析任务运行记录' })
  runs(
    @Query('limit') limit?: string,
    @Query('trafficScope') trafficScope?: string,
  ) {
    return this.service.listRuns(
      limit ? parseInt(limit, 10) : 20,
      parseTrafficScope(trafficScope),
    );
  }

  @Get('metrics')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '指标窗口（默认最近一次完成窗口）' })
  metrics(
    @Query('date') date?: string,
    @Query('trafficScope') trafficScope?: string,
  ) {
    return this.service.listMetrics(date, parseTrafficScope(trafficScope));
  }

  @Get('events')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '标准化问题事件' })
  events(
    @Query('date') date?: string,
    @Query('type') type?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('trafficScope') trafficScope?: string,
  ) {
    return this.service.listEvents({
      date,
      type,
      page: page ? parseInt(page, 10) : 1,
      pageSize: pageSize ? parseInt(pageSize, 10) : 20,
      trafficScope: parseTrafficScope(trafficScope),
    });
  }

  @Get('clusters')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '问题簇列表' })
  clusters(
    @Query('status') status?: string,
    @Query('includeEmpty') includeEmpty?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('trafficScope') trafficScope?: string,
  ) {
    return this.service.listClusters({
      status,
      includeEmpty: includeEmpty === 'true' || includeEmpty === '1',
      page: page ? parseInt(page, 10) : 1,
      pageSize: pageSize ? parseInt(pageSize, 10) : 20,
      trafficScope: parseTrafficScope(trafficScope),
    });
  }

  @Get('clusters/:id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '问题簇详情（含按天计数）' })
  cluster(@Param('id') id: string) {
    return this.service.getCluster(id);
  }

  @Patch('clusters/:id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '更新问题簇：状态/负责人/修复类型' })
  updateCluster(
    @Param('id') id: string,
    @Body() dto: UpdateClusterDto,
    @CurrentUserId() adminId: string,
  ) {
    return this.service.updateCluster(id, dto, adminId);
  }

  @Post('clusters/:id/regression')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '从问题簇生成回归用例（必须填期望答案）' })
  clusterRegression(
    @Param('id') id: string,
    @Body() dto: ClusterRegressionDto,
    @CurrentUserId() adminId: string,
  ) {
    return this.service.createRegressionFromCluster(
      id,
      dto.datasetId,
      dto.expected,
      adminId,
    );
  }

  @Get('alerts')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '指标异常告警' })
  alerts(
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.service.listAlerts({
      status,
      page: page ? parseInt(page, 10) : 1,
      pageSize: pageSize ? parseInt(pageSize, 10) : 20,
    });
  }

  @Patch('alerts/:id/ack')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '确认告警' })
  ackAlert(@Param('id') id: string, @CurrentUserId() adminId: string) {
    return this.service.ackAlert(id, adminId);
  }
}
