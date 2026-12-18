import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { PrismaModule } from '@api/common/prisma/prisma.module';
import { OtpController } from './otp.controller';
import { OtpService } from './otp.service';
import {
  ConsoleSmsProvider,
  FixedSmsProvider,
  resolveSmsProviderKind,
  UnconfiguredSmsProvider,
} from './sms.provider';
import { SemaphoreSmsProvider } from './semaphore-sms.provider';

@Module({
  imports: [ConfigModule, PrismaModule],
  controllers: [OtpController],
  providers: [
    OtpService,
    {
      provide: 'SMS_PROVIDER',
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const env = {
          NODE_ENV: config.get<string>('NODE_ENV') ?? process.env.NODE_ENV,
          OTP_PROVIDER:
            config.get<string>('OTP_PROVIDER') ?? process.env.OTP_PROVIDER,
          OTP_FIXED_MODE:
            config.get<string>('OTP_FIXED_MODE') ?? process.env.OTP_FIXED_MODE,
          OTP_ALLOW_FIXED_IN_PROD:
            config.get<string>('OTP_ALLOW_FIXED_IN_PROD') ??
            process.env.OTP_ALLOW_FIXED_IN_PROD,
          SMS_PROVIDER:
            config.get<string>('SMS_PROVIDER') ?? process.env.SMS_PROVIDER,
        } as NodeJS.ProcessEnv;
        const kind = resolveSmsProviderKind(env);

        if (kind === 'fixed' && env.NODE_ENV === 'production') {
          new Logger('OtpModule').warn(
            '⚠️ SMS OTP is running in FIXED mode in production: ' +
              'all phones share one code and /otp/request returns it. ' +
              'This is only acceptable for demo/acceptance environments.',
          );
        }

        switch (kind) {
          case 'fixed':
            return new FixedSmsProvider();
          case 'console':
            return new ConsoleSmsProvider();
          case 'semaphore': {
            const apiKey = config.get<string>('SEMAPHORE_API_KEY')?.trim();
            if (!apiKey) {
              throw new Error(
                'SEMAPHORE_API_KEY is required when SMS_PROVIDER=semaphore',
              );
            }
            const timeoutMs = Number(
              config.get<string>('SMS_HTTP_TIMEOUT_MS') ??
                process.env.SMS_HTTP_TIMEOUT_MS,
            );
            return new SemaphoreSmsProvider({
              apiKey,
              senderName:
                config.get<string>('SEMAPHORE_SENDER_NAME') || undefined,
              messageTemplate:
                config.get<string>('SEMAPHORE_OTP_MESSAGE') || undefined,
              timeoutMs:
                Number.isFinite(timeoutMs) && timeoutMs > 0
                  ? timeoutMs
                  : undefined,
            });
          }
          default:
            return new UnconfiguredSmsProvider();
        }
      },
    },
  ],
  exports: [OtpService],
})
export class OtpModule {}
