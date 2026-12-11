# 02: `verified-analysis.json` 双向交接登记与定量文档对齐

**What to build:** 让定量箱终检（`check --stage final`）将权威 `分析底表（Analysis Dataset）` 快照（优先 `computation_trace.enriched_dataset`，否则回退规范化基表）与 `analysis-results.json` 以标准角色（`analysis_dataset` / `analysis_results`）确定性登记进 `verified-analysis.json`，连同 `derived_columns`、`exploratory_columns`、最差兜底 `来源等级（Provenance）` 与递归 `blind_spots[]` 一起提供给定性箱反向消费；同步精修 `SKILL.md`、`references/stages.md` 与 `--help`。

**Blocked by:** 01: `compute` 瘦写出确定性合并与 `computation_trace.enriched_dataset` 验真闭环

**Status:** done

- [x] `check --stage final` 在 `verified-analysis.json` 的 `analysis_artifacts[]` 中确定性登记 `{ role: "analysis_results", path, sha256 }` 与 `{ role: "analysis_dataset", path, sha256, row_count, derived_columns, exploratory_columns }`（优先 `enriched-dataset.jsonl`，未回写衍生列时优雅回退单表 `normalize` 基表）
- [x] 全链路保持 `source-index/3.0.0` 最差兜底血统上限与递归 `blind_spots[]` 继承，严禁把 `unverified_summary` 洗白为 `verified_derived`
- [x] 按 `planning-before-create-skill` 与 `writing-for-agents` 更新 `SKILL.md`（仅在 `Tools` `compute` 行与 Playbook 步骤 3 精炼更新，不臃肿）、`references/stages.md` 与 `compute --help`
- [x] 全量通过 `node evals/run.mjs`（全部 16 套）、`lint_skill.py` 与 `validate_library.py --source-only`
