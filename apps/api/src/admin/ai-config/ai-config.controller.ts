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
import { AUDIT_ACTION, AUDIT_MODULE, Role } from '@lucky/shared';
import { Audit } from '@api/common/audit/audit.decorator';
import {
  CurrentRole,
  CurrentUserId,
} from '@api/common/decorators/user.decorator';
import { AdminJwtAuthGuard } from '../auth/admin-jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AiConfigService } from './ai-config.service';
import { UpdateAiConfigDto } from './dto/update-ai-config.dto';
import {
  ResetAiConfigDto,
  RollbackAiConfigDto,
} from './dto/rollback-ai-config.dto';
import { ListAiConfigVersionsDto } from './dto/list-ai-config-versions.dto';

/**
 * AI 配置中心。
 *
 * 读：VIEWER 及以上；写：ADMIN 及以上，危险项在服务层复核 SUPER_ADMIN。
 * 写接口全部显式审计（服务层 recordTx，与配置同事务）。
 */
@ApiTags('Admin - AI Config')
@Controller('admin/ai-config')
@UseGuards(AdminJwtAuthGuard, RolesGuard)
export class AiConfigController {
  constructor(private readonly config: AiConfigService) {}

  @Get()
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: '配置当前值（含来源/版本/stale）' })
  getValues(@Query('group') group?: string) {
    return this.config.getAll(group);
  }

  @Get('schema')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: '配置注册表（类型/边界/权限/生效时机）' })
  getSchema() {
    return this.config.getSchema();
  }

  @Get('session-attributes/preview')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: '当前生效的会话属性 schema 与抽取指令预览' })
  getSessionAttributePreview() {
    return this.config.getSessionAttributePreview();
  }

  @Get('memory-keys/preview')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: '当前生效的长期记忆键 schema、策略与抽取指令预览' })
  getMemoryKeyPreview() {
    return this.config.getMemoryKeyPreview();
  }

  @Get(':key/versions')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: '配置版本历史' })
  listVersions(
    @Param('key') key: string,
    @Query() query: ListAiConfigVersionsDto,
  ) {
    return this.config.listVersions(key, {
      cursor: query.cursor,
      pageSize: query.pageSize,
    });
  }

  @Patch(':key')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.AI_CONFIG,
    action: AUDIT_ACTION.CONFIG_UPDATE,
    targetParam: 'key',
    reasonParam: 'reason',
    risk: 'high',
  })
  @ApiOperation({ summary: '修改配置（CAS）' })
  update(
    @Param('key') key: string,
    @Body() dto: UpdateAiConfigDto,
    @CurrentUserId() actorId: string | null,
    @CurrentRole() role: string | null,
  ) {
    return this.config.update(key, dto, { id: actorId, role });
  }

  @Post(':key/rollback')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.AI_CONFIG,
    action: AUDIT_ACTION.CONFIG_ROLLBACK,
    targetParam: 'key',
    reasonParam: 'reason',
    risk: 'high',
  })
  @ApiOperation({ summary: '回滚到历史版本（生成新版本）' })
  rollback(
    @Param('key') key: string,
    @Body() dto: RollbackAiConfigDto,
    @CurrentUserId() actorId: string | null,
    @CurrentRole() role: string | null,
  ) {
    return this.config.rollback(key, dto, { id: actorId, role });
  }

  @Post(':key/reset')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.AI_CONFIG,
    action: AUDIT_ACTION.CONFIG_RESET,
    targetParam: 'key',
    reasonParam: 'reason',
    risk: 'high',
  })
  @ApiOperation({ summary: '恢复默认（删除覆盖，回到 env/default）' })
  reset(
    @Param('key') key: string,
    @Body() dto: ResetAiConfigDto,
    @CurrentUserId() actorId: string | null,
    @CurrentRole() role: string | null,
  ) {
    return this.config.reset(key, dto, { id: actorId, role });
  }
}
