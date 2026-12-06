import {
  Body,
  Controller,
  createParamDecorator,
  ExecutionContext,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiOperation } from '@nestjs/swagger';
import { AdminChatService } from './admin-chat.service';
import { SupportSlaService } from './support-sla.service';
import { AdminJwtAuthGuard } from '@api/admin/auth/admin-jwt-auth.guard';
import { RolesGuard } from '@api/admin/auth/roles.guard';
import { Roles } from '@api/admin/auth/roles.decorator';
import { Role, AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { Audit } from '@api/common/audit/audit.decorator';
import { QueryConversationsDto } from './dto/query-conversations.dto';
import {
  AdminReplyDto,
  AdminUploadTokenDto,
  CloseConversationDto,
  QueryMessagesDto,
  ReopenConversationDto,
} from './dto/admin-chat.dto';
import { CurrentRole } from '@api/common/decorators/user.decorator';
import { redactSensitiveFields } from '@api/common/utils/data-masking';

interface AdminRequest extends Request {
  user?: { userId?: string; username?: string; realName?: string };
}

const CurrentAdminName = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): string => {
    const req = ctx.switchToHttp().getRequest<AdminRequest>();
    return req.user?.username ?? req.user?.realName ?? 'Admin';
  },
);

const CurrentAdminId = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): string => {
    const req = ctx.switchToHttp().getRequest<AdminRequest>();
    return req.user?.userId ?? 'admin';
  },
);

@Controller('admin/chat')
@UseGuards(AdminJwtAuthGuard, RolesGuard)
export class AdminChatController {
  constructor(
    private readonly service: AdminChatService,
    private readonly supportSlaService: SupportSlaService,
  ) {}

  /** GET /v1/admin/chat/conversations — 客服会话列表 */
  @Get('conversations')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  async getConversations(
    @Query() query: QueryConversationsDto,
    @CurrentAdminId() adminId: string,
    @CurrentRole() role: string | null,
  ) {
    const result = await this.service.getConversations(query, adminId);
    return redactSensitiveFields(result, role, ['list.lastMsgContent']);
  }

  /** POST /v1/admin/chat/conversations/:id/claim — 客服认领会话 */
  @Post('conversations/:id/claim')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR)
  @Audit({
    module: AUDIT_MODULE.SUPPORT_CHAT,
    action: AUDIT_ACTION.SUPPORT_CLAIM,
    targetParam: 'id',
  })
  claimConversation(
    @Param('id') conversationId: string,
    @CurrentAdminId() adminId: string,
  ) {
    return this.service.claimConversation(conversationId, adminId);
  }

  /** GET /v1/admin/chat/conversations/:id/messages — 消息历史 */
  @Get('conversations/:id/messages')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  async getMessages(
    @Param('id') conversationId: string,
    @Query() query: QueryMessagesDto,
    @CurrentRole() role: string | null,
  ) {
    const result = await this.service.getMessages(conversationId, query);
    return redactSensitiveFields(result, role, [
      'list.content',
      'list.meta',
      'list.recalledContent',
    ]);
  }

  /** POST /v1/admin/chat/conversations/:id/reply — 客服回复 */
  @Post('conversations/:id/reply')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR)
  @Audit({
    module: AUDIT_MODULE.SUPPORT_CHAT,
    action: AUDIT_ACTION.SUPPORT_REPLY,
    targetParam: 'id',
  })
  reply(
    @Param('id') conversationId: string,
    @Body() dto: AdminReplyDto,
    @CurrentAdminName() adminName: string,
    @CurrentAdminId() adminId: string,
  ) {
    return this.service.replyToConversation(
      conversationId,
      dto,
      adminName,
      adminId,
    );
  }

  /** POST /v1/admin/chat/messages/:id/force-recall — 强制撤回 */
  @Post('messages/:id/force-recall')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.SUPPORT_CHAT,
    action: AUDIT_ACTION.SUPPORT_RECALL,
    targetParam: 'id',
  })
  forceRecall(
    @Param('id') messageId: string,
    @CurrentAdminId() adminId: string,
  ) {
    return this.service.forceRecallMessage(messageId, adminId);
  }

  /** PATCH /v1/admin/chat/conversations/:id/reopen — 重开已关闭会话 */
  @Patch('conversations/:id/reopen')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR)
  @Audit({
    module: AUDIT_MODULE.SUPPORT_CHAT,
    action: AUDIT_ACTION.SUPPORT_REOPEN,
    targetParam: 'id',
    reasonParam: 'reason',
  })
  reopenConversation(
    @Param('id') conversationId: string,
    @Body() dto: ReopenConversationDto,
    @CurrentAdminName() adminName: string,
    @CurrentAdminId() adminId: string,
  ) {
    return this.service.reopenConversation(
      conversationId,
      dto,
      adminName,
      adminId,
    );
  }

  /** PATCH /v1/admin/chat/conversations/:id/close — 关闭会话 */
  @Patch('conversations/:id/close')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR)
  @Audit({
    module: AUDIT_MODULE.SUPPORT_CHAT,
    action: AUDIT_ACTION.SUPPORT_CLOSE,
    targetParam: 'id',
    reasonParam: 'reason',
  })
  closeConversation(
    @Param('id') conversationId: string,
    @Body() dto: CloseConversationDto,
    @CurrentAdminName() adminName: string,
  ) {
    return this.service.closeConversation(conversationId, dto, adminName);
  }

  /** PATCH /v1/admin/chat/conversations/:id/handler — 切换 AI/人工模式 */
  @Patch('conversations/:id/handler')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR)
  @Audit({
    module: AUDIT_MODULE.SUPPORT_CHAT,
    action: AUDIT_ACTION.SUPPORT_TRANSFER,
    targetParam: 'id',
    toParam: 'mode',
  })
  async switchHandler(
    @Param('id') id: string,
    @Body() dto: { mode: 'ai' | 'human' },
    @CurrentAdminId() adminId: string,
  ) {
    return this.service.switchHandler(id, dto.mode, adminId);
  }

  /** POST /v1/admin/chat/upload-token — 获取媒体上传签名 URL */
  @Post('upload-token')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR)
  getUploadToken(
    @Body() dto: AdminUploadTokenDto,
    @CurrentAdminId() adminId: string,
  ) {
    return this.service.getUploadToken(adminId, dto);
  }

  @Get('sla/threshold')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: '转人工 SLA 阈值（分钟）' })
  getSlaThreshold() {
    return { thresholdMinutes: this.supportSlaService.getThresholdMinutes() };
  }

  @Get('sla/queue')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '当前等待人工接入的会话队列' })
  async getSlaQueue(@CurrentRole() role: string | null) {
    const result = await this.supportSlaService.waitingQueue();
    return redactSensitiveFields(result, role, ['items.lastMessage']);
  }

  @Get('sla')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '转人工 SLA 历史快照' })
  async getSlaHistory(@Query('hours') hours?: string) {
    return this.supportSlaService.getHistory(hours ? parseInt(hours, 10) : 24);
  }
}
