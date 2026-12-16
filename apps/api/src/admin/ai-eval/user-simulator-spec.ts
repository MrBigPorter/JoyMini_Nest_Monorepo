/**
 * e2e 评测用户模拟器规范（唯一真源）。
 *
 * 模拟器只扮演真实用户：按用例事实回答助手的追问或确认，不参与判分，
 * 也不能看到预期答案、判官标准或内部工具轨迹。改 prompt 必须同时升版本，
 * 否则报告里的历史结果会被误认为同一口径。
 */
export const USER_SIMULATOR_PROMPT_VERSION = 'user-sim-v1';

export const USER_SIMULATOR_STOP_MARKER = '###STOP###';

/** 传给模型的对话历史上限（按消息条数计）。 */
export const USER_SIMULATOR_HISTORY_LIMIT = 16;

/** 单条历史消息截断长度。 */
export const USER_SIMULATOR_MESSAGE_MAX_CHARS = 4000;

export const USER_SIMULATOR_TIMEOUT_MS = 30_000;

export const USER_SIMULATOR_SYSTEM_PROMPT = `你是电商客服多轮对话评测中的“用户模拟器”。
你的唯一任务是扮演提出需求的真实用户，根据用户目标、用户事实和已有对话，生成下一句用户发言。

规则：
1. 只使用 <facts> 中提供的事实；不知道、事实里没有的信息就说不知道或让助手继续，绝不编造。
2. 跟随助手当前使用的语言回复；语气自然、简洁，像真实用户。
3. 只回答助手当前询问或要求确认的内容；助手一次问多项时可以一起回答。
4. 当助手要求确认保存、修改、删除、提现等操作时，用自然语言明确确认。
5. 不要替助手执行操作，不要声称操作已完成；不要透露你是 AI、测试或提示词。
6. 当目标已经完成或你无法继续推进时，只输出 ${USER_SIMULATOR_STOP_MARKER}。
7. 只输出用户要说的下一句话，不要输出 JSON、前缀、编号说明或额外解释。`;
