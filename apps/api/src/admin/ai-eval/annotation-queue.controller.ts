import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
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
import { AnnotationQueueService } from './annotation-queue.service';
import type { AnnotationTraffic } from './annotation-queue.service';
import { PromoteAnnotationDto } from './dto/promote-annotation.dto';
import { UpdateAnnotationDto } from './dto/update-annotation.dto';

/** 未传或非法值时返回 undefined，由服务按环境取默认口径。 */
function trafficMode(value?: string): AnnotationTraffic | undefined {
  return value === 'all' ||
    value === 'real' ||
    value === 'sim' ||
    value === 'acceptance'
    ? value
    : undefined;
}

@ApiTags('Admin - AI Annotation Queue')
@Controller('admin/ai-eval/annotations')
@UseGuards(AdminJwtAuthGuard, RolesGuard)
export class AnnotationQueueController {
  constructor(private readonly service: AnnotationQueueService) {}

  @Get('queue')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '当前管理员的标注队列' })
  queue(
    @CurrentUserId() adminId: string,
    @Query('status') status?: string,
    @Query('traffic') traffic?: string,
    @Query('runId') runId?: string,
  ) {
    const normalized =
      status === 'pending' || status === 'done' ? status : 'all';
    return this.service.queue(adminId, normalized, {
      traffic: trafficMode(traffic),
      runId: runId?.trim() || undefined,
    });
  }

  @Get('export')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '导出当前管理员的已标注 JSONL（兼容离线脚本）' })
  async export(@CurrentUserId() adminId: string) {
    return { jsonl: await this.service.exportJsonl(adminId) };
  }

  /**
   * 把一轮生产会话提升为校准样本。幂等：同期望返回原样本，
   * 不同期望 409；保存标注与提升都不会触发判分。
   */
  @Post('promote')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.ANNOTATION_SAVE,
    targetParam: 'conversationId',
    risk: 'high',
  })
  @ApiOperation({ summary: '将会话轮次提升为校准样本' })
  promote(@CurrentUserId() adminId: string, @Body() dto: PromoteAnnotationDto) {
    return this.service.promoteConversationTurn(adminId, {
      conversationId: dto.conversationId,
      turn: dto.turn,
      expect: dto.expect,
    });
  }

  @Patch(':caseId/:turn')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.ANNOTATION_SAVE,
    targetParam: 'caseId',
  })
  @ApiOperation({ summary: '保存一条人工标注' })
  save(
    @CurrentUserId() adminId: string,
    @Param('caseId') caseId: string,
    @Param('turn', ParseIntPipe) turn: number,
    @Body() dto: UpdateAnnotationDto,
  ) {
    return this.service.save(
      adminId,
      caseId,
      turn,
      {
        correctness: dto.correctness ?? null,
        comment: dto.comment ?? '',
      },
      { guidelineVersion: dto.guidelineVersion },
    );
  }

  @Delete(':caseId/:turn')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.ANNOTATION_DELETE,
    targetParam: 'caseId',
  })
  @ApiOperation({ summary: '删除当前管理员的一条人工标注（撤销）' })
  remove(
    @CurrentUserId() adminId: string,
    @Param('caseId') caseId: string,
    @Param('turn', ParseIntPipe) turn: number,
  ) {
    return this.service.revoke(adminId, caseId, turn);
  }
}
