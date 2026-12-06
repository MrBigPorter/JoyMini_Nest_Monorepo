import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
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
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { FlowStateVersioningService } from '@api/client/ai-customer/flow-versioning/flow-state-versioning.service';
import {
  BindFlowDto,
  RegisterFlowDefinitionDto,
  RollbackStateDto,
  SwitchFlowDefinitionDto,
} from './dto/flow-versioning.dto';

@ApiTags('Admin - AI Flow Versioning')
@Controller('admin/ai-flows')
@UseGuards(AdminJwtAuthGuard, RolesGuard)
export class FlowVersioningController {
  constructor(
    private readonly flowVersioning: FlowStateVersioningService,
    private readonly auditLog: AuditLogService,
  ) {}

  /**
   * 审计保持 fail-open：`record` 写失败只计数告警，不影响已经完成的流程操作。
   * await 而非 void，保证响应返回时审计已尝试落库（测试可断言）。
   */
  private async writeAudit(
    action: string,
    actorId: string,
    target: string,
    from: string,
    to: string,
  ) {
    await this.auditLog.record({
      module: AUDIT_MODULE.FLOWS,
      action,
      target,
      from,
      to,
      actorId,
    });
  }

  @Get('definitions')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '流程定义版本列表' })
  async listDefinitions(@Query('flowType') flowType?: string) {
    return this.flowVersioning.listDefinitions(flowType);
  }

  @Get('definitions/:id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '流程定义版本详情（含 payload）' })
  async getDefinition(@Param('id') id: string) {
    return this.flowVersioning.getDefinition(id);
  }

  @Post('definitions')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.FLOWS,
    action: AUDIT_ACTION.FLOW_REGISTER,
    targetParam: 'flowType',
  })
  @ApiOperation({ summary: '登记流程定义版本（同内容幂等）' })
  async registerDefinition(
    @Body() dto: RegisterFlowDefinitionDto,
    @CurrentUserId() adminId: string,
  ) {
    // 操作者只来自凭证；body 里的 createdBy 不可信。
    const result = await this.flowVersioning.registerDefinition({
      ...dto,
      createdBy: adminId,
    });
    await this.writeAudit(
      AUDIT_ACTION.FLOW_REGISTER,
      adminId,
      dto.flowType,
      '-',
      `hash=${result.definitionHash}`,
    );
    return result;
  }

  @Get('audit')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '流程绑定审计日志' })
  async listAudit(
    @Query('conversationId') conversationId?: string,
    @Query('flowType') flowType?: string,
    @Query('limit') limit?: string,
  ) {
    return this.flowVersioning.listAudit({
      conversationId,
      flowType,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }

  @Get('bindings')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '会话绑定的流程版本' })
  async listBindings(@Query('conversationId') conversationId: string) {
    return this.flowVersioning.listBindings(conversationId);
  }

  @Post('bind')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.FLOWS,
    action: AUDIT_ACTION.FLOW_BIND,
    targetParam: 'conversationId',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '把会话绑定到当前最新版本（已绑定则保持不变）' })
  async bind(@Body() dto: BindFlowDto, @CurrentUserId() adminId: string) {
    const result = await this.flowVersioning.bindLatest({
      ...dto,
      actorId: adminId,
    });
    await this.writeAudit(
      AUDIT_ACTION.FLOW_BIND,
      adminId,
      dto.conversationId,
      'unbound',
      `flow=${dto.flowType}`,
    );
    return result;
  }

  @Post('switch')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.FLOWS,
    action: AUDIT_ACTION.FLOW_SWITCH,
    targetParam: 'conversationId',
    toParam: 'toVersionId',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '安全切换到目标定义版本' })
  async switch(
    @Body() dto: SwitchFlowDefinitionDto,
    @CurrentUserId() adminId: string,
  ) {
    const result = await this.flowVersioning.switchDefinition({
      ...dto,
      actorId: adminId,
    });
    if (result.ok) {
      await this.writeAudit(
        AUDIT_ACTION.FLOW_SWITCH,
        adminId,
        dto.conversationId,
        'active',
        `to=${dto.toVersionId}`,
      );
    }
    return result;
  }

  @Post('rollback-definition')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.FLOWS,
    action: AUDIT_ACTION.FLOW_ROLLBACK,
    targetParam: 'conversationId',
    toParam: 'toVersionId',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '回滚定义绑定指针（不撤销业务副作用）' })
  async rollbackDefinition(
    @Body() dto: SwitchFlowDefinitionDto,
    @CurrentUserId() adminId: string,
  ) {
    const result = await this.flowVersioning.switchDefinition(
      { ...dto, actorId: adminId },
      'ROLLBACK_DEFINITION',
    );
    if (result.ok) {
      await this.writeAudit(
        AUDIT_ACTION.FLOW_ROLLBACK,
        adminId,
        dto.conversationId,
        'active',
        `to=${dto.toVersionId}`,
      );
    }
    return result;
  }

  @Post('rollback-state')
  @Roles(Role.SUPER_ADMIN)
  @Audit({
    module: AUDIT_MODULE.FLOWS,
    action: AUDIT_ACTION.FLOW_ROLLBACK,
    targetParam: 'conversationId',
    toParam: 'checkpointId',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '状态回滚到指定 checkpoint（不撤销业务副作用）' })
  async rollbackState(
    @Body() dto: RollbackStateDto,
    @CurrentUserId() adminId: string,
  ) {
    const result = await this.flowVersioning.rollbackState({
      ...dto,
      actorId: adminId,
    });
    if (result.ok) {
      await this.writeAudit(
        AUDIT_ACTION.FLOW_ROLLBACK,
        adminId,
        dto.conversationId,
        'active',
        `checkpoint=${dto.checkpointId}`,
      );
    }
    return result;
  }
}
