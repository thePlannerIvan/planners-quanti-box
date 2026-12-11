# 覆盖表：`2026-12-11-wave2-compute-enriched-dataset-writeback.md`

规格的每一小节均须有负责实施的票单认领。改动规格时同步维护本表；`_maintenance/check-spec-coverage.mjs` 负责与规格正文逐节对账，漏认领或存在陈旧小节时非零退出。

| 规格节 | 负责的票 |
|---|---|
| A. Thin Derived-Column Protocol & Deterministic Merge in `compute` | #01 |
| B. `computation_trace` Schema Extension & `compute --verify` / `check` Hardening | #01 |
| C. `verified-analysis.json` Bidirectional Handoff Registration | #02 |
| D. Skill Documentation & Reference Alignment (`planning-before-create-skill` & `writing-for-agents`) | #02 |

## 不在实现范围

规格模板自带结构章节（Problem Statement / Solution / User Stories / Implementation Decisions / Testing Decisions / Out of Scope / Further Notes）由验收标准与整体规格边界统一承接，不单独挂票。
