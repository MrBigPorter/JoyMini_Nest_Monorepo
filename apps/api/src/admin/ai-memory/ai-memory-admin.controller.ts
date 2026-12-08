import {
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role, AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { Audit } from '@api/common/audit/audit.decorator';
import { AdminJwtAuthGuard } from '../auth/admin-jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUserId } from '@api/common/decorators/user.decorator';
import { AiMemoryAdminService } from './ai-memory-admin.service';
import { MemoryStatsQueryDto } from './dto/memory-stats-query.dto';

@ApiTags('Admin - AI Memory')
@Controller('admin/ai-memory')
@UseGuards(AdminJwtAuthGuard, RolesGuard)
export class AiMemoryAdminController {
  constructor(private readonly memory: AiMemoryAdminService) {}

  @Get('users/:userId')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '查看用户长期记忆与会话摘要' })
  async getUserMemories(@Param('userId') userId: string) {
    return this.memory.getUserMemories(userId);
  }

  @Get('stats')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({
    summary: '记忆质量统计（总数/动作/纠正/Top keys，不返回记忆值）',
  })
  async getMemoryStats(@Query() query: MemoryStatsQueryDto) {
    return this.memory.getMemoryStats(query);
  }

  @Get(':id/events')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '查看单条记忆的变更历史' })
  async getMemoryEvents(@Param('id') id: string) {
    return this.memory.getMemoryEvents(id);
  }

  @Delete(':id')
  @Roles(Role.SUPER_ADMIN)
  @Audit({
    module: AUDIT_MODULE.MEMORY,
    action: AUDIT_ACTION.MEMORY_DELETE,
    targetParam: 'id',
  })
  @ApiOperation({ summary: '软删除单条用户记忆' })
  async deleteMemory(
    @Param('id') id: string,
    @CurrentUserId() adminId: string,
  ) {
    return this.memory.deleteMemory(id, adminId);
  }

  @Patch(':id/restore')
  @Roles(Role.SUPER_ADMIN)
  @Audit({
    module: AUDIT_MODULE.MEMORY,
    action: AUDIT_ACTION.MEMORY_RESTORE,
    targetParam: 'id',
  })
  @ApiOperation({ summary: '恢复单条软删除的用户记忆' })
  async restoreMemory(
    @Param('id') id: string,
    @CurrentUserId() adminId: string,
  ) {
    return this.memory.restoreMemory(id, adminId);
  }

  @Delete('users/:userId')
  @Roles(Role.SUPER_ADMIN)
  @Audit({
    module: AUDIT_MODULE.MEMORY,
    action: AUDIT_ACTION.MEMORY_PURGE,
    targetParam: 'userId',
  })
  @ApiOperation({ summary: '删除用户全部长期记忆与会话摘要' })
  async deleteUserMemories(
    @Param('userId') userId: string,
    @CurrentUserId() adminId: string,
  ) {
    return this.memory.deleteUserMemories(userId, adminId);
  }
}
