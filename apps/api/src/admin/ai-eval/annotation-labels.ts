/**
 * 标注相关的共享常量与类型。
 *
 * 标注只保留「是否解决」与备注：1-5 的 helpfulness/tone_safety 已删除，
 * 它们既不参与任何指标，也无法与判官结论对齐。
 */

export type AnnotationCorrectness =
  | 'solved'
  | 'partial'
  | 'unsolved'
  | 'unsafe'
  | 'abstain'
  | null;

export interface AnnotationLabels {
  correctness: AnnotationCorrectness;
  comment: string;
}

export interface PrelabelSuggestion {
  correctness: AnnotationCorrectness;
  confidence: number | null;
  guidelineVersion: string;
}

/** 预标注以固定标注者落库，与人工标注并存而不是覆盖。 */
export const PRELABEL_LABELER = 'prelabel';
export const ANNOTATION_GUIDELINE_VERSION = 'annotation-guide-v1';

/**
 * 历史工作表作用域 `worksheet:<文件名>`。
 *
 * 仅离线导入脚本仍使用；在线队列与校准已改读 `targetType`，不再消费该作用域。
 */
export function worksheetScope(worksheetName: string): string {
  return `worksheet:${worksheetName}`;
}

/**
 * 历史会话作用域 `conversation:<会话id>`。
 *
 * 仅旧数据与导出兼容使用；新标注改用 `targetType='conversation'` +
 * `conversationId`，不再把作用域塞进 `runId`。
 */
export function conversationScope(conversationId: string): string {
  return `conversation:${conversationId}`;
}
