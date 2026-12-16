import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EvalJudgeInvoker } from './eval-judge-invoker';
import { resolveJudgeConfig, vendorOf } from './ai-eval-judge.service';
import {
  UserSimulatorNextDto,
  USER_SIMULATOR_ACTIONS,
  UserSimulatorAction,
} from './dto/user-simulator.dto';
import {
  USER_SIMULATOR_HISTORY_LIMIT,
  USER_SIMULATOR_MESSAGE_MAX_CHARS,
  USER_SIMULATOR_PROMPT_VERSION,
  USER_SIMULATOR_STOP_MARKER,
  USER_SIMULATOR_SYSTEM_PROMPT,
  USER_SIMULATOR_TIMEOUT_MS,
} from './user-simulator-spec';

export interface UserSimulatorNextResult {
  reply: string | null;
  stop: boolean;
  vendor: string;
  model: string;
  promptVersion: string;
}

export interface UserSimulatorCallOptions {
  timeoutMs?: number;
}

/**
 * 评测专用用户模拟器：只负责生成“用户下一句话”。
 *
 * 复用 EvalJudgeInvoker 的供应商解析与 temperature 0 调用；无状态、不写库，
 * 不记录 facts/history/密钥到日志。任何上游异常都显式抛出，绝不生成伪回复。
 */
@Injectable()
export class AiEvalUserSimulatorService {
  private readonly logger = new Logger(AiEvalUserSimulatorService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly invoker: EvalJudgeInvoker,
  ) {}

  private assertKnownAction(
    action: string,
  ): asserts action is UserSimulatorAction {
    if (!(USER_SIMULATOR_ACTIONS as readonly string[]).includes(action)) {
      throw new ServiceUnavailableException({
        message: 'Unsupported user simulator action',
        kind: 'invalid_action',
      });
    }
  }

  async next(
    input: UserSimulatorNextDto,
    options: UserSimulatorCallOptions = {},
  ): Promise<UserSimulatorNextResult> {
    this.assertKnownAction(input.action);
    const startedAt = Date.now();
    const config = resolveJudgeConfig(this.configService);
    const vendor = vendorOf(config.model, config.baseURL);
    const history = (input.history ?? [])
      .slice(-USER_SIMULATOR_HISTORY_LIMIT)
      .map((message) => ({
        role: message.role,
        content: String(message.content ?? '').slice(
          0,
          USER_SIMULATOR_MESSAGE_MAX_CHARS,
        ),
      }));

    const payload = {
      action: input.action,
      goal: input.goal,
      facts: input.facts,
      history,
    };

    const timeoutMs = Math.max(
      1,
      options.timeoutMs ?? USER_SIMULATOR_TIMEOUT_MS,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    let raw: string;
    try {
      raw = await Promise.race([
        this.invoker.invoke(
          {
            promptTemplate: USER_SIMULATOR_SYSTEM_PROMPT,
            model: config.model,
            vendor,
            modelParams: { temperature: 0, maxTokens: 600 },
          },
          JSON.stringify(payload),
        ),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('user simulator timed out')),
            timeoutMs,
          );
        }),
      ]);
    } catch (err: any) {
      const timedOut = err?.message === 'user simulator timed out';
      this.logger.warn(
        `[user-simulator] call failed: kind=${timedOut ? 'timeout' : 'unavailable'} model=${config.model}`,
      );
      throw new ServiceUnavailableException({
        message: timedOut
          ? 'User simulator timed out'
          : 'User simulator is unavailable',
        kind: timedOut ? 'timeout' : 'user_simulator_unavailable',
      });
    } finally {
      if (timer) clearTimeout(timer);
    }

    const cleaned = String(raw ?? '').trim();
    const stop = cleaned.includes(USER_SIMULATOR_STOP_MARKER);
    const reply = stop ? null : cleaned;
    if (!stop && (reply ?? '').length === 0) {
      this.logger.warn(
        `[user-simulator] empty reply model=${config.model} elapsedMs=${Date.now() - startedAt}`,
      );
      throw new ServiceUnavailableException({
        message: 'User simulator returned an empty reply',
        kind: 'empty_reply',
      });
    }

    this.logger.debug(
      `[user-simulator] ok model=${config.model} stop=${stop} history=${history.length} elapsedMs=${Date.now() - startedAt}`,
    );

    return {
      reply,
      stop,
      vendor,
      model: config.model,
      promptVersion: USER_SIMULATOR_PROMPT_VERSION,
    };
  }
}
