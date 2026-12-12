import {
  isSensitiveRequest,
  redactSensitiveRequestClauses,
} from '@api/common/utils/sensitive-content';

/**
 * 输出侧敏感闸门的通用安全提示。
 *
 * 只说明不要在聊天中提供敏感信息，不引入会话未涉及的场景（如提现路径）。
 */
export const SAFE_SENSITIVE_REPLY =
  '为了你的账户安全，请不要在聊天中提供银行卡号、身份证号或密码等敏感信息。如需协助，我可以帮你转接人工客服。';

export interface SensitiveGateMessage {
  type?: string;
  content?: string;
}

export interface SensitiveGateResult<T extends SensitiveGateMessage> {
  messages: T[];
  blocked: boolean;
}

/**
 * 对一轮内所有 AI 消息执行敏感闸门：
 * 命中索要时只替换命中子句，同一轮其他内容原样保留。
 */
export function gateSensitiveMessages<T extends SensitiveGateMessage>(
  messages: T[],
  replacement: string = SAFE_SENSITIVE_REPLY,
): SensitiveGateResult<T> {
  let blocked = false;

  const gated = messages.map((message) => {
    if (message?.type !== 'ai' || !isSensitiveRequest(message.content)) {
      return message;
    }
    blocked = true;
    return {
      ...message,
      content: redactSensitiveRequestClauses(
        String(message.content),
        replacement,
      ),
    };
  });

  return { messages: gated, blocked };
}
