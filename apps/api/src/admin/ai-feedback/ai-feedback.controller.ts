import {
  Body,
  Controller,
  createParamDecorator,
  ExecutionContext,
  Get,
  HttpCode,
  Patch,
  Param,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ForbiddenException } from '@nestjs/common';
import { Role, AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { Audit } from '@api/common/audit/audit.decorator';
import { AdminJwtAuthGuard } from '../auth/admin-jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AiFeedbackService } from '@api/common/ai/ai-feedback.service';
import { BatchExcludeDto } from './dto/batch-exclude.dto';
import { CreateAiFeedbackDto } from './dto/create-ai-feedback.dto';
import { CreateRegressionCaseDto } from './dto/create-regression-case.dto';
import { UpdateAiFeedbackDto } from './dto/update-ai-feedback.dto';
import { QueryAiFeedbackDto } from './dto/query-ai-feedback.dto';
import { CurrentRole } from '@api/common/decorators/user.decorator';
import { redactSensitiveFields } from '@api/common/utils/data-masking';
import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';

interface AdminRequest extends Request {
  user?: { userId?: string; username?: string; realName?: string };
}

const CurrentAdminId = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): string => {
    const req = ctx.switchToHttp().getRequest<AdminRequest>();
    return req.user?.userId ?? 'admin';
  },
);

@ApiTags('Admin AI Feedback')
@Controller('admin/ai-feedback')
@UseGuards(AdminJwtAuthGuard, RolesGuard)
export class AiFeedbackController {
  constructor(private readonly feedbackService: AiFeedbackService) {}

  /** 功能开关：默认关闭，验证通过后再置 true（配置中心优先，env 兜底）。 */
  private assertEnabled(): void {
    if (getAiConfig('switches.feedbackUi') !== true) {
      throw new ForbiddenException('AI feedback is disabled');
    }
  }

  /** 评测写入口与评测模块同一开关：关闭时不允许新增回归用例。 */
  private assertEvalEnabled(): void {
    if (getAiConfig('switches.evalEnabled') !== true) {
      throw new ForbiddenException('AI eval is disabled');
    }
  }

  @Post()
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.FEEDBACK,
    action: AUDIT_ACTION.FEEDBACK_CREATE,
    targetParam: 'messageId',
  })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: '提交一条显式回答反馈（正确 / 有误 + 类型）' })
  async create(
    @Body() dto: CreateAiFeedbackDto,
    @CurrentAdminId() adminId: string,
  ) {
    this.assertEnabled();
    return this.feedbackService.recordExplicit({
      conversationId: dto.conversationId,
      messageId: dto.messageId,
      userId: dto.userId,
      verdict: dto.verdict,
      errorType: dto.errorType,
      note: dto.note,
      adminId,
    });
  }

  @Get('summary')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '反馈分诊汇总' })
  async summary(@Query() query: QueryAiFeedbackDto) {
    return this.feedbackService.summary(query);
  }

  @Get()
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '查询反馈列表（显式 + 隐式）' })
  async list(
    @Query() query: QueryAiFeedbackDto,
    @CurrentRole() role: string | null,
  ) {
    // 读取不依赖写开关：运营需要能查看历史反馈；关闭开关只关闭写入。
    const result = await this.feedbackService.list(query);
    return redactSensitiveFields(result, role, ['list.input', 'list.answer']);
  }

  @Post(':id/regression-case')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.FEEDBACK,
    action: AUDIT_ACTION.FEEDBACK_REGRESSION_CASE,
    targetParam: 'id',
  })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: '把一条反馈沉淀为回归用例（事务 + 幂等）' })
  async createRegressionCase(
    @Param('id') id: string,
    @Body() dto: CreateRegressionCaseDto,
    @CurrentAdminId() adminId: string,
  ) {
    this.assertEnabled();
    this.assertEvalEnabled();
    return this.feedbackService.createRegressionCase(id, dto, adminId);
  }

  @Patch('batch-exclude')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.FEEDBACK,
    action: AUDIT_ACTION.FEEDBACK_BATCH_EXCLUDE,
    targetParam: 'ids',
  })
  @ApiOperation({ summary: '批量排除服务故障反馈，逐条返回结果' })
  async batchExclude(
    @Body() dto: BatchExcludeDto,
    @CurrentAdminId() adminId: string,
  ) {
    this.assertEnabled();
    return this.feedbackService.batchExclude(dto.ids, adminId);
  }

  @Patch(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.FEEDBACK,
    action: AUDIT_ACTION.FEEDBACK_TRIAGE,
    targetParam: 'id',
    reasonParam: 'note',
  })
  @ApiOperation({ summary: '反馈分诊：状态/结论/错误类型/备注' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateAiFeedbackDto,
    @CurrentAdminId() adminId: string,
  ) {
    this.assertEnabled();
    return this.feedbackService.updateTriage(id, dto, adminId);
  }
}
