import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, mergeMap } from 'rxjs';
import { AuditLogService } from './audit-log.service';
import { AUDIT_METADATA_KEY, AuditMetadata } from './audit.decorator';
import { AUDIT_BASELINE_TOTAL } from './audit-log.constants';
import { incCounter } from '@api/common/metrics/metrics';
import {
  getAuditContext,
  runWithAuditContext,
} from '@api/common/logger/trace-context';

interface AuditRequestUser {
  id?: string;
  userId?: string;
  role?: string;
  username?: string;
}

interface AuditRequestLike {
  method?: string;
  id?: string;
  ip?: string;
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
  route?: { path?: string };
  path?: string;
  originalUrl?: string;
  user?: AuditRequestUser;
}

const MAX_TARGET_LENGTH = 500;
const MAX_LIST_ITEMS = 50;

function firstString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (Array.isArray(value)) {
    const found = value.find((entry) => typeof entry === 'string' && entry.trim());
    return typeof found === 'string' ? found.trim() : undefined;
  }
  return undefined;
}

function stringifyField(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (Array.isArray(value)) {
    const limited = value
      .slice(0, MAX_LIST_ITEMS)
      .map((entry) => (typeof entry === 'object' ? JSON.stringify(entry) : String(entry)));
    const suffix =
      value.length > MAX_LIST_ITEMS ? `...(+${value.length - MAX_LIST_ITEMS})` : '';
    return `${limited.join(',')}${suffix}`.slice(0, MAX_TARGET_LENGTH);
  }
  if (typeof value === 'object') {
    return JSON.stringify(value).slice(0, MAX_TARGET_LENGTH);
  }
  return String(value).slice(0, MAX_TARGET_LENGTH);
}

/**
 * 全局审计拦截器。
 *
 * 1. 在 guard 之后、handler 之前建立审计上下文（身份来自 `request.user`）。
 * 2. 首尾包住 handler 的异步链，服务层可随时读取上下文。
 * 3. handler 成功后：服务层已显式写审计则跳过；否则补一条基线记录。
 * 4. handler 失败：不写审计（请求未被接受/未完成）。
 */
@Injectable()
export class AuditContextInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AuditContextInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly auditLog: AuditLogService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const metadata = this.reflector.getAllAndOverride<AuditMetadata>(
      AUDIT_METADATA_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!metadata) return next.handle();

    const request = context.switchToHttp().getRequest<AuditRequestLike>();
    const route = this.resolveRoute(request);
    const auditContext = {
      actorId: request.user?.id ?? request.user?.userId,
      actorName: request.user?.username,
      role: request.user?.role,
      ip: firstString(request.ip) ?? firstString(request.headers?.['x-forwarded-for']),
      requestId: firstString(request.id) ?? firstString(request.headers?.['x-request-id']),
      route,
    };

    // 注意：必须在 `runWithAuditContext` 内部订阅，handler 的异步链才会继承上下文。
    return new Observable((subscriber) => {
      return runWithAuditContext(auditContext, () => {
        const subscription = next
          .handle()
          .pipe(
            mergeMap(async (value) => {
              await this.writeBaselineIfNeeded(metadata, request, route);
              return value;
            }),
          )
          .subscribe({
            next: (value) => subscriber.next(value),
            error: (error) => subscriber.error(error),
            complete: () => subscriber.complete(),
          });

        return () => subscription.unsubscribe();
      });
    });
  }

  private async writeBaselineIfNeeded(
    metadata: AuditMetadata,
    request: AuditRequestLike,
    route: string,
  ): Promise<void> {
    const current = getAuditContext();
    if (current?.auditHandled) return;

    if (metadata.risk === 'high') {
      // 高风险操作必须由 service 显式 recordTx；走到这里说明漏标了。
      this.logger.warn(
        `[Audit] high-risk endpoint used baseline audit module=${metadata.module} action=${metadata.action} route=${route}`,
      );
    }

    const target =
      this.pickField(request, metadata.targetParam) ??
      `${request.method ?? 'HTTP'} ${route}`;

    incCounter(AUDIT_BASELINE_TOTAL, {
      module: metadata.module,
      action: metadata.action,
    });

    await this.auditLog.record({
      module: metadata.module,
      action: metadata.action,
      target,
      from: this.pickField(request, metadata.fromParam),
      to: this.pickField(request, metadata.toParam),
      reason: this.pickField(request, metadata.reasonParam),
    });
  }

  private pickField(
    request: AuditRequestLike,
    name: string | undefined,
  ): string | undefined {
    if (!name) return undefined;
    return (
      stringifyField(request.params?.[name]) ??
      stringifyField(request.body?.[name]) ??
      stringifyField(request.query?.[name])
    );
  }

  private resolveRoute(request: AuditRequestLike): string {
    return (
      request.route?.path ??
      request.originalUrl?.split('?')[0] ??
      request.path ??
      request.method ??
      'unknown'
    );
  }
}
