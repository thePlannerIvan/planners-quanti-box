# 覆盖表：`2026-12-11-wave1-analysis-dataset-gates-and-chart-craft.md`

规格的每一小节均须有负责实施的票单认领。改动规格时同步维护本表；`_maintenance/check-spec-coverage.mjs` 负责与规格正文逐节对账，漏认领或存在陈旧小节时非零退出。

| 规格节 | 负责的票 |
|---|---|
| A. `克制出版图表语法（Restrained Editorial Chart Craft）` Across All 22 Chart Renderers | #03, #04, #05, #06 |
| B. Swiss Paper-White Progressive Briefing, Left Sticky TOC Rail, and Evidence Deduplication | #03, #06 |
| C. Unified `分析底表（Analysis Dataset）` Primary Key (`record_id`) & `repaired_from` Lineage | #01, #06 |
| D. Gate Calibration & Spec-Token Whitelist | #02, #06 |
| E. Skill Documentation Hygiene (`planning-before-create-skill` & `writing-for-agents`) & Deprecation Sweep | #06 |

## 不在实现范围

规格模板自带结构章节（Problem Statement / Solution / User Stories / Implementation Decisions / Testing Decisions / Out of Scope / Further Notes）由验收标准与整体规格边界统一承接，不单独挂票。
