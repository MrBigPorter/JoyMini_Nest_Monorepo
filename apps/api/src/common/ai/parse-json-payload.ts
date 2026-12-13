/**
 * 从模型输出里提取 JSON（容忍 ```json 围栏与前后解释文字）。
 *
 * 长期记忆抽取与会话属性抽取共用：模型的输出格式不受我们完全控制，
 * 宽容解析比要求严格 JSON 更稳。解析失败返回 null，由调用方回退。
 */
export function parseJsonPayload(raw: string): unknown {
  const text = (raw ?? '').trim();
  if (!text) return null;

  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced ? fenced[1].trim() : text;

  try {
    return JSON.parse(candidate);
  } catch {
    // 继续尝试截取第一个 JSON 数组/对象。
  }

  const arrayMatch = /\[[\s\S]*\]/.exec(candidate);
  if (arrayMatch) {
    try {
      return JSON.parse(arrayMatch[0]);
    } catch {
      /* fall through */
    }
  }
  const objectMatch = /\{[\s\S]*\}/.exec(candidate);
  if (objectMatch) {
    try {
      return JSON.parse(objectMatch[0]);
    } catch {
      /* fall through */
    }
  }
  return null;
}
