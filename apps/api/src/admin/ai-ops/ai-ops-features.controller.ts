import { Controller, Get, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@lucky/shared';
import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';
import { AdminJwtAuthGuard } from '../auth/admin-jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';

/**
 * AI Ops 功能开关的只读视图。
 *
 * 客户端不能直接读服务端 env；页面需要知道“功能是否启用”才能显示
 * 禁用态而不是渲染按钮后 403。生效值优先来自配置中心，env 兜底；
 * 写接口的开关校验同样读配置中心，两处不会漂移。
 */
@ApiTags('Admin - AI Ops Features')
@Controller('admin/ai-ops')
@UseGuards(AdminJwtAuthGuard, RolesGuard)
export class AiOpsFeaturesController {
  constructor(private readonly config: ConfigService) {}

  @Get('features')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: 'AI Ops 功能开关（只读）' })
  features() {
    return {
      feedbackUiEnabled: getAiConfig('switches.feedbackUi') === true,
      evalEnabled: getAiConfig('switches.evalEnabled') === true,
      // 一键触发 = 开关开 + 目标 API + GitHub 凭据三者齐全。
      // 只报开关会让页面渲染一个点了必 503 的按钮；缺任何一项
      // 都应落到「复制命令 / 去 Actions 手动触发」的降级入口。
      evalTriggerEnabled:
        getAiConfig('switches.evalTrigger') === true && this.triggerReady(),
    };
  }

  /** 与 KbRegressionTriggerService 派发前的校验保持一致，只做只读探测。 */
  private triggerReady(): boolean {
    const target = this.config.get<string>('EVAL_TARGET_API_BASE_URL');
    const pat = this.config.get<string>('GITHUB_ACTIONS_TOKEN');
    const appReady =
      !!this.config.get<string>('GITHUB_APP_ID') &&
      !!this.config.get<string>('GITHUB_APP_INSTALLATION_ID') &&
      !!this.config.get<string>('GITHUB_APP_PRIVATE_KEY_BASE64');
    return !!target && (!!pat || appReady);
  }
}
