# 01: `compute` 瘦写出确定性合并与 `computation_trace.enriched_dataset` 验真闭环

**What to build:** 为定量 `compute` 深模块建立「瘦写出 + 确定性合并」的行级衍生列回写能力：计算脚本只需向 `QUANTI_DERIVED_OUT` 写出包含 `记录标识（record_id）` 与本轮新增衍生列的极简 JSONL，由 `compute` 确定性左连接合并回不可变 `normalize` 基表产出独立快照 `enriched-dataset.jsonl`（绝不改动基表与 `dataset-manifest.json` 哈希、防原地覆写、阻断重复/未知 `record_id`、非有限数及不可变原列覆盖）；同步扩展 `analysis-results.schema.json` 的 `computation_trace.enriched_dataset`（含 `exploratory_columns` 自动派生），并让 `compute --verify` 与 `check` 全面验真防篡改。

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `compute` 支持 `--out-dataset <path>`、`--base-table <table_id>`、`--conflict-prefix <prefix>` 并向计算脚本注入 `QUANTI_DERIVED_OUT` 临时落盘路径；单表基表自动解析，多表缺少 `--base-table` 时报错
- [x] `compute` 将脚本写出的瘦衍生列 JSONL 确定性左连接合并到 `normalize` 基表并产出不可变 `enriched-dataset.jsonl`（保留 100% 基表行数与行序，未匹配行填 `null`），`normalize` 基表与 `dataset-manifest.json` 哈希零改动；`--out-dataset` 指向输入/基表或软链同路径时由 `realpathSync` 守卫拒写
- [x] 合并阶段严格阻断重复 `record_id`、未知 `record_id`、非有限数（`NaN`/`Infinity`）以及任何覆盖不可变原始列/系统列的企图；上游非原始派生列同名冲突默认报错，显式传入 `--conflict-prefix` 时统一加前缀避让
- [x] `analysis-results.schema.json` 扩展可选的 `computation_trace.enriched_dataset`（含 `path`、`sha256`、`row_count`、`base_table_id`、`base_table_sha256`、`derived_columns`、`exploratory_columns`），失败或降级的 `classification-audit.json` 自动记入 `exploratory_columns`
- [x] `compute --verify` 与 `check --stage preflight|final` 强制校验 `enriched_dataset` 存在性、路径越界、磁盘 SHA-256、基表哈希与行数/`record_id` 集合，事后任意篡改或截断均阻断；未产出衍生列的既有计算流程 100% 向后兼容
- [x] 补齐 Python/Node 双脚本 CLI 黑盒测试与种子性质测试并全绿通过 `evals/run.mjs`
