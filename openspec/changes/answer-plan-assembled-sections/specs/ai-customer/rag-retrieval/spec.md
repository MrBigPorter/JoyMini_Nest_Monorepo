# Spec Delta

## ADDED Requirements

### Requirement: 检索结果必须暴露实际装配的章节与分块范围

检索结果 SHALL 暴露本轮实际装入结果内容的完整章节 `includedSections` 与组内命中分块 `matchedChunkIds`；分组还原时仅当分块覆盖所在章节不少于 60% 而取章节全文时，才将该章节计入 `includedSections`，部分还原章节只通过 `matchedChunkIds` 暴露命中分块；语义或词面扩选整节追加的章节 MUST 并入 `includedSections`，被预算省略的章节 MUST NOT 计入；broad 模式保持既有 `includedSections` / `omittedSections` 语义。

#### Scenario: 分组命中多个完整章节

- **WHEN** 同一文档命中多个章节且每个章节都按全文还原
- **THEN** 结果同时携带组内全部命中 `matchedChunkIds` 与全部完整章节 `includedSections`

#### Scenario: 部分还原章节不冒充整节

- **WHEN** 命中的分块覆盖所在章节不足 60% 而按字符区间拼接
- **THEN** 该章节不加入 `includedSections`，命中分块仍全部出现在 `matchedChunkIds`

#### Scenario: 语义扩选追加章节可观察

- **WHEN** 语义章节扩选将未命中章节整节追加到结果内容
- **THEN** 该章节必须出现在结果的 `includedSections` 中，且因预算被省略的章节不得出现

#### Scenario: 上下文预算截断后不伪造交付

- **WHEN** 结果在上下文装配阶段被截断或无法确定其内容完整进入提示词
- **THEN** 该结果 MUST NOT 作为完整交付范围提供给必答事实计划
