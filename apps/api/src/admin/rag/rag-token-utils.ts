/**
 * 粗略 token 估算：ASCII 约 4 字符 / token，非 ASCII 约 2 字符 / token。
 *
 * 入库切分与检索预算共用同一套估算，避免两处口径漂移。
 */
export function estimateTokens(text: string): number {
  let asciiCount = 0;
  let nonAsciiCount = 0;

  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) {
      asciiCount++;
    } else {
      nonAsciiCount++;
    }
  }

  return Math.ceil(asciiCount / 4 + nonAsciiCount / 2);
}
