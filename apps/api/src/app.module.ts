import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import * as Joi from 'joi';
import { PrismaModule } from '@api/common/prisma/prisma.module';
import { AuditLogModule } from '@api/common/audit/audit-log.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ThrottlerModule } from '@nestjs/throttler';
import { CacheModule } from '@nestjs/cache-manager';
import { redisStore } from 'cache-manager-redis-yet';
import { ClientModule } from '@api/client/client.module';
import { AdminModule } from '@api/admin/admin.module';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { OtpThrottlerGuard } from '@api/common/guards/otp-throttler.guard';
import { resolveThrottleLimitPerMin } from '@api/common/throttle/throttle-limit';
import { AuditContextInterceptor } from '@api/common/audit/audit-context.interceptor';
import { UploadModule } from '@api/common/upload/upload.module';
import { PaymentModule } from '@api/common/payment/payment.module';
import { ScheduleModule } from '@nestjs/schedule';
import { RedisLockModule } from '@api/common/redis/redis-lock.module';
import { MetricsModule } from '@api/common/metrics/metrics.module';
import { PaymentChannelModule } from '@api/common/payment-channel/payment-channel.module';
import { BullModule } from '@nestjs/bullmq';
import { ChatModule } from '@api/common/chat/chat.module';
import { MediaModule } from '@api/common/media/media.module';
import { MediaProcessorModule } from '@api/common/media/media-processor.module';
import { CallModule } from '@api/common/events/call/call.module';
import { EventsModule } from '@api/common/events/events.module';
import { EmailModule } from '@api/common/email/email.module';
import { RecaptchaModule } from '@api/common/recaptcha/recaptcha.module';
import { AiModule } from '@api/common/ai/ai.module';
import { MeilisearchModule } from '@api/common/meilisearch/meilisearch.module';
import { BlogModule } from '@api/blog/blog.module';
import { AiCustomerModule } from '@api/client/ai-customer/ai-customer.module';
import { AiQueueModule } from '@api/common/queue/ai-queue.module';
import { AiTaskOutboxModule } from '@api/common/queue/ai-task-outbox.module';
import { FlowVersioningModule } from '@api/client/ai-customer/flow-versioning/flow-versioning.module';
import { AiConversationDebugModule } from '@api/client/ai-customer/debug/ai-conversation-debug.module';
import { AiCheckpointRetentionModule } from '@api/client/ai-customer/checkpoint-retention/ai-checkpoint-retention.module';
import { AiTracesModule } from '@api/admin/ai-traces/ai-traces.module';

// 根模块（第2步，挂子模块、配置、JWT等）
const cacheRedisLogger = new Logger('CacheRedis');

@Module({
  imports: [
    // 定时任务模块
    ScheduleModule.forRoot(),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: {
          url: config.get<string>('REDIS_URL'),
          // Redis 断开时不要让 queue.add 把命令缓冲在本地内存里一直等：
          // 入队失败必须快速暴露给调用方，页面才能在有限时间内提示重试。
          enableOfflineQueue: false,
          // 单条命令最多重试 1 次；配合入队侧的 3s 墙钟，避免请求挂到超时。
          maxRetriesPerRequest: 1,
          socket: {
            connectTimeout: 10000,
            reconnectStrategy: (retries: number) => {
              return Math.min(retries * 100, 3000);
            },
          },
        },
        // 默认配置：防止 Redis 瞬间压力过大
        defaultJobOptions: {
          attempts: 3, // 默认重试3次
          backoff: { type: 'exponential', delay: 1000 }, // 指数补偿重试
          removeOnComplete: true, // 成功后清理
          removeOnFail: false, // 失败保留用于排查
        },
      }),
    }),
    // 1) 全局配置模块：环境变量校验
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: Joi.object({
        JWT_SECRET: Joi.string().required(),
        // Access Token 过期时间 (默认 15分钟)
        JWT_ACCESS_EXPIRATION: Joi.alternatives()
          .try(
            Joi.number().integer().positive(), // 支持纯数字(秒)
            Joi.string().pattern(/^\d+(ms|s|m|h|d|w|y)$/), // 支持 '15m' 格式
          )
          .default('15m'),

        // Refresh Token 过期时间 (默认 7天)
        JWT_REFRESH_EXPIRATION: Joi.alternatives()
          .try(
            Joi.number().integer().positive(),
            Joi.string().pattern(/^\d+(ms|s|m|h|d|w|y)$/),
          )
          .default('7d'),
        DATABASE_URL: Joi.string().required(),

        // Email service (Resend)
        RESEND_API_KEY: Joi.string().allow('').optional(),
        EMAIL_FROM: Joi.string().default(
          'JoyMini Admin <noreply@joyminis.com>',
        ),
        FRONTEND_URL: Joi.string().uri().optional(),

        // Email OTP fallback (no SMS budget)
        EMAIL_OTP_TTL_SECONDS: Joi.number().integer().positive().default(300),
        EMAIL_OTP_INTERVAL_SECONDS: Joi.number()
          .integer()
          .positive()
          .default(60),
        EMAIL_OTP_MAX_ATTEMPTS: Joi.number().integer().positive().default(5),
        EMAIL_OTP_DEV_CODE: Joi.string().min(4).max(20).optional(),

        // SMS OTP 固定码模式（无供应商账号时跑通流程；生产需第二道确认）
        OTP_PROVIDER: Joi.string().valid('fixed', 'console').optional(),
        OTP_FIXED_MODE: Joi.string().valid('true', 'false').optional(),
        OTP_FIXED_CODE: Joi.string().min(4).max(20).optional(),
        OTP_ALLOW_FIXED_IN_PROD: Joi.string().valid('true', 'false').optional(),

        CACHE_TTL: Joi.number().integer().positive().default(300),
        CACHE_PREFIX: Joi.string().default('lucky:'),
        REDIS_URL: Joi.string().required(),
        PORT: Joi.number().default(3000),

        // ==================== OAuth Providers ====================
        // Google OAuth
        GOOGLE_CLIENT_ID: Joi.string().optional(),
        GOOGLE_CLIENT_SECRET: Joi.string().optional(),
        GOOGLE_REDIRECT_URI: Joi.string().uri().optional(),

        // Facebook OAuth
        FACEBOOK_APP_ID: Joi.string().optional(),
        FACEBOOK_APP_SECRET: Joi.string().optional(),
        FACEBOOK_REDIRECT_URI: Joi.string().uri().optional(),

        // Apple Sign In with Apple
        APPLE_CLIENT_ID: Joi.string().optional(),
        APPLE_REDIRECT_URI: Joi.string().uri().optional(),
        APPLE_TEAM_ID: Joi.string().optional(),
        APPLE_KEY_ID: Joi.string().optional(),
        // .p8 私钥内容（多行字符串，用 Base64 编码后传入）
        APPLE_PRIVATE_KEY: Joi.string().optional(),

        // Github OAuth
        GITHUB_CLIENT_ID: Joi.string().optional(),
        GITHUB_CLIENT_SECRET: Joi.string().optional(),
        // 其余变量也可顺手校验：PORT、CORS_ORIGIN、DATABASE_URL...
      }),
      validationOptions: {
        abortEarly: false,
        allowUnknown: true,
        convert: true,
      },
    }),

    // 2) 全局缓存：用 Redis 作为 store
    CacheModule.registerAsync({
      isGlobal: true,
      inject: [ConfigService],
      useFactory: async (cfg: ConfigService) => {
        const store = await redisStore({
          url: cfg.get<string>('REDIS_URL')!,
          keyPrefix: cfg.get<string>('CACHE_PREFIX')!,
          ttl: (cfg.get<number>('CACHE_TTL') ?? 300) * 1000, // 单位：秒
          socket: {
            // 温和重连，避免连接抖动崩溃
            reconnectStrategy: (retries) => Math.min(2000, 100 * (retries + 1)),
          },
        });

        // cache-manager-redis-yet 内部 createClient() 不挂 error 监听。
        // Redis 断开时 node-redis 会 emit 'error'，没有监听就会以未处理事件
        // 结束进程（SocketClosedUnexpectedlyError）。这里补上监听，断连只降级
        // 缓存，不拖垮 API。
        store.client.on('error', (err) => {
          cacheRedisLogger.error(`Redis cache client error: ${String(err)}`);
        });

        return { store };
      },
    }),
    //全局默认 ttl: 60,     // 60s 窗口
    // 每分钟上限默认 60；仅 dev 可用 THROTTLE_LIMIT_PER_MIN 放大（AI 验收节流）
    ThrottlerModule.forRoot([
      {
        name: 'default',
        ttl: 60_000,
        limit: resolveThrottleLimitPerMin(),
      },
    ]),
    //根模块，把业务模块“挂进来”。Nest 会读这些元数据，生成依赖图。
    RedisLockModule,
    MetricsModule,
    PrismaModule,
    AuditLogModule,
    UploadModule,
    ClientModule,
    AdminModule,
    PaymentModule,
    PaymentChannelModule,
    ChatModule,
    MediaModule,
    MediaProcessorModule,
    CallModule,
    EventsModule,
    EmailModule,
    RecaptchaModule,
    BlogModule,
    AiModule,
    MeilisearchModule,
    AiQueueModule,
    AiTaskOutboxModule,
    FlowVersioningModule,
    AiConversationDebugModule,
    AiCheckpointRetentionModule,
    AiTracesModule,
    AiCustomerModule,

    // 其他模块：PrismaModule、ThrottlerModule、UsersModule、AuthModule 等
  ],

  controllers: [AppController],
  providers: [
    AppService,
    //让限流生效：把 ThrottlerGuard 设为全局守卫，否则 @Throttle 不会拦截。
    { provide: APP_GUARD, useClass: OtpThrottlerGuard },
    // 全局审计上下文：在 guard 之后建立身份上下文，成功后补基线审计。
    { provide: APP_INTERCEPTOR, useClass: AuditContextInterceptor },
  ],
})
export class AppModule {}
