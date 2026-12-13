/**
 * 敏感值的统一判定：号码、证件、地址、验证码、支付信息。
 *
 * 长期记忆与会话属性都只能存「用户偏好/约束」，不能存 PII。
 * 判定放在 common 层，两个抽取器共用一份规则，避免口径漂移。
 */
const SENSITIVE_VALUE_PATTERNS: RegExp[] = [
  /\d{6,}/, // 手机号/订单号/证件号/验证码
  /[\w.+-]+@[\w-]+\.[\w.]+/, // 邮箱
  /(?:身份证|护照|银行卡|信用卡|卡号|验证码|密码|cvv|支付密码)/i,
  /(?:省|市|区|县|街道|小区|路|号|栋|室)/, // 地址特征
];

export function isSensitiveMemoryValue(value: string): boolean {
  return SENSITIVE_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}
