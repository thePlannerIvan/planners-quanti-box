# Planners Quanti Box Wave 2 Spec: `compute` 行级衍生列瘦写出、确定性宽表合并与 `verified-analysis` 双向交接

- **Status**: ready-for-agent
- **Related Glossary**: [GLOSSARY.md](../../GLOSSARY.md)
- **Related ADRs**: [ADR-0001](../adr/0001-repaired-lineage-dual-report-and-gate-calibration.md)

---

## Problem Statement

1. **定量算出的行级分群与异常标记无法流向定性箱**：当商业研究按「先定量分层找异常 → 后定性深挖 Why」（`Quanti → Quali`）或「定性编码 → 定量发现异常子群 → 定性二刷深挖」（`Quali ↔ Quanti`）推进时，定量计算脚本在内存中算出的行级衍生特征（如爆文互动分层 `viral_tier`、NPS 群组 `nps_segment`、字长四分位 `len_quartile`、离群异常标记 `outlier_flag`）执行完即被丢弃，无法随 `分析底表（Analysis Dataset）` 交接给下游定性箱消费。
2. **直接让计算脚本重写整张宽表存在篡改原列与破坏基表哈希的风险**：`normalize` 产出的规范化基表已将 SHA-256 锁死在 `dataset-manifest.json` 中；若让分析脚本原地覆写它，会立刻破坏 `compute --verify` 与 `check` 门禁；若让脚本复制并重写全部几十列原字段，既繁琐又容易在浮点/空值往返序列化中引入隐蔽漂移或误改原始 `text` 文本。
3. **下游定性箱无法感知定量衍生列是否属于 `探索性降级（exploratory）`**：若某定量分群列来自定量箱内部未通过完整`行级抽样复核（Row-Level Sampling Audit）`的轻量封闭打标，下游定性箱需要通过结构化清单显式获知哪些衍生列携带 `exploratory` 风险，避免把脆弱标签当真值。

---

## Solution

面向 `planners-quanti-box` 交付 Wave 2 能力升级，在不破坏 `normalize` 不可变基表与既有 4 向 SHA-256 计算绑定闭环的前提下，打通「瘦写出 → 确定性左连接合并 → 不可变富化快照 → `verified-analysis` 登记」全链路：

1. **瘦写出 + 确定性合并（用接口结构消除篡改原列的可能）**：`compute` 接受可选行级衍生列输出协议——计算脚本只需写出仅包含 `记录标识（record_id）` 与本轮新增衍生列的极简 JSONL（例如仅 2–4 列），由 `compute` 深模块确定性左连接回不可变的 `normalize` 基表，生成独立的每轮不可变宽表快照（默认 `enriched-dataset.jsonl`），原 `normalize` 基表与 `dataset-manifest.json` 丝毫不动。
2. **严格只增不毁与 `computation_trace` 哈希锁死**：合并过程强制校验 `record_id` 唯一性、拒绝未知 `record_id`、拒绝与不可变原始列或系统保留列发生静默同名覆写、拒绝输出路径覆写任何输入文件；并将富化快照的路径、SHA-256、行数、新增衍生列名清单以及 `exploratory` 列标记写进 `analysis-results.json` 的 `computation_trace`，由 `compute --verify` 与 `check --stage final` 全程验真防篡改。
3. **自动挂链 `verified-analysis.json` 供定性箱反向消费**：当本轮计算产出了行级富化底表，或即使未新增行级列但存在规范化基表时，`check --stage final` 均将权威 `分析底表（Analysis Dataset）` 快照（优先富化快照，否则回退 `normalize` 基表）以 `role: "analysis_dataset"` 登记进 `verified-analysis.json`（同时登记 `analysis-results.json` 为 `role: "analysis_results"`），供 `planners-quali-box` 经 `--from-quanti-analysis` 一键反向消费与基准指标核验。

---

## User Stories

1. As a quantitative analyst computing row-level segments (e.g., `viral_tier`, `nps_segment`, `outlier_flag`) on a mixed metrics+text dataset, I want my Python/Node compute script to emit only a lightweight JSONL of `{ record_id, <derived_cols...> }` instead of copying dozens of original columns, so that my script stays concise and cannot accidentally mutate original text or business fields.
2. As a quantitative analyst running `quanti.mjs compute`, I want the CLI to pass a deterministic sidecar path (via flag and environment variable) to my script and automatically merge the emitted derived columns onto the immutable `normalize` base table into a fresh `enriched-dataset.jsonl`, so that `dataset-manifest.json`'s original table SHA-256 remains 100% intact.
3. As an auditor verifying computation integrity via `quanti.mjs compute --verify` and `quanti.mjs check --stage final`, I want any post-run edit, truncation, or row corruption of `enriched-dataset.jsonl` to fail loudly via `computation_trace.enriched_dataset.sha256`, so that row-level segments carry the exact same tamper-proof guarantee as scalar results.
4. As an analyst whose compute script accidentally outputs a duplicate `record_id`, an unknown `record_id` absent from the base table, or a non-finite `NaN`/`Infinity` derived value, I want `compute` to fail loudly with actionable diagnostics instead of silently dropping rows or emitting corrupted JSONL.
5. As an analyst whose compute script tries to write a derived column colliding with an immutable origin column (`record_id`, `source_id`, `text`, original raw fields) or an existing upstream qualitative column, I want `compute` to block silent overwrite loudly (forcing an explicit distinct derived column name or controlled `--conflict-prefix`), so that upstream qualitative or original columns are never clobbered.
6. As an analyst running a compute script that writes derived labels only for a subset of base rows (e.g., valid non-noise rows), I want the left join onto the base table to preserve 100% of base rows and fill unmatched rows cleanly with `null`, so that base denominators and row counts never shrink silently.
7. As a quantitative analyst running lightweight closed-enum text classification (`classification-audit.json`) that fails row-level audit thresholds and downgrades to `exploratory`, I want any derived columns produced from that run to be tagged in `exploratory_columns` metadata on `computation_trace` and `verified-analysis.json`, so that downstream qualitative analyses automatically inherit the exploratory caution.
8. As a quantitative analyst running a standard computation that does NOT emit any new row-level derived columns, I want `compute`, `compute --verify`, and `check --stage final` to continue working identically with zero extra flags, while `check --stage final` still registers the clean `normalize` base snapshot as `analysis_dataset` in `verified-analysis.json` when available, so that downstream qualitative runs can still inherit clean quantitative records.
9. As an analyst attempting to set `--out-dataset` to the same real path as the `normalize` base table or any active raw input, I want `compute` to refuse loudly via `realpathSync`-safe overwrite protection, so that immutable snapshots can never overwrite upstream inputs.
10. As a downstream qualitative researcher invoking `quali.mjs ingest --from-quanti-analysis`, I want `verified-analysis.json` from `planners-quanti-box` to declare both `analysis_dataset` (path, SHA-256, derived columns, exploratory columns) and `analysis_results` (path, SHA-256) deterministically, so that reverse handoff requires zero guesswork.
11. As a maintainer updating `SKILL.md` and reference guides, I want `compute` row-level write-back documented cleanly inside `--help` and the relevant reference doc behind a sharp Context Pointer without bloating `SKILL.md`, keeping all existing 15/15 regression suites and library gates green.

---

## Implementation Decisions

### A. Thin Derived-Column Protocol & Deterministic Merge in `compute`
- Extend `compute` with narrow optional CLI flags (documented authoritatively in `--help`):
  - `--out-dataset <path>`: path for the immutable merged wide-table snapshot (defaults to `<run-dir>/enriched-dataset.jsonl` whenever the script writes a derived-columns sidecar or `--out-dataset` is explicitly passed).
  - `--base-table <table_id>`: selects which table in `dataset-manifest.json` to enrich when multiple normalized tables exist (auto-resolved unambiguously for single-table runs; fails loudly if multi-table without `--base-table`).
  - `--conflict-prefix <prefix>`: optional explicit prefix (e.g. `quanti_`) applied consistently if a derived column name would collide with a non-origin upstream derived column (origin/system columns are ALWAYS immutable and forbidden from overwrite even with `--conflict-prefix`).
- Pass a clean temporary staging path (`QUANTI_DERIVED_OUT` env var and optional `--derived-out <tmp>` passthrough) to the compute script, cleaning any stale target snapshot before execution:
  - Script writes zero or more JSONL lines of `{ "record_id": "...", "<derived_col>": <primitive|array|null>, ... }` to `QUANTI_DERIVED_OUT`.
  - If `--out-dataset` was explicitly requested but the script emitted nothing (or malformed JSONL), fail loudly rather than silently producing an empty or stale file.
- Deterministic left-join merge inside the `compute` deep module:
  - Load the immutable base table from `dataset-manifest.json`, verify its SHA-256 matches the manifest, and verify `--out-dataset` never resolves via `realpathSync` to any input/base/manifest/results file.
  - Validate every row in the derived sidecar: non-empty `record_id` present in base table, zero duplicate `record_id`s, zero non-finite numeric values (`NaN`/`Infinity`), zero mutations to `record_id`, `row_id`, `source_id`, `source_file`, `locator`, `text`, `context`, or any base origin column.
  - Left-join derived columns onto 100% of base rows in original row order (filling unmatched rows with `null`), write the immutable `enriched-dataset.jsonl`, and remove the temporary sidecar file on success.

### B. `computation_trace` Schema Extension & `compute --verify` / `check` Hardening
- Extend `analysis-results.schema.json`'s `computation_trace` object with an optional `enriched_dataset` property (keeping `schema_version` backward-compatible with `"3.0"` / `"3.1"` and keeping `additionalProperties: false`):
  ```json
  "enriched_dataset": {
    "path": "enriched-dataset.jsonl",
    "sha256": "<64-hex>",
    "row_count": 1501,
    "base_table_id": "observations",
    "base_table_sha256": "<64-hex>",
    "derived_columns": ["viral_tier", "eng_rate"],
    "exploratory_columns": []
  }
  ```
- Derive `exploratory_columns` deterministically: when `classification-audit.json` is present and failed/downgraded to `exploratory` (or when `plan.json` marks an exploratory text-classification column), record the affected derived column names in `exploratory_columns`; also allow the script to declare explicit exploratory column metadata via a reserved sidecar/header convention if desired, while `check` ensures failed audit columns can NEVER be silently dropped from `exploratory_columns`.
- Update `verifyComputationTrace` (`compute --verify`) and `check --stage preflight|final`:
  - When `computation_trace.enriched_dataset` is present, verify the file exists inside `runDir` (path-traversal safe), its disk SHA-256 matches `enriched_dataset.sha256`, its `base_table_sha256` still matches `dataset-manifest.json`, and its row count & `record_id` set still match the base table.
  - Block loudly if `enriched-dataset.jsonl` was edited, truncated, or deleted after `compute`.

### C. `verified-analysis.json` Bidirectional Handoff Registration
- Update final handoff registration inside `check --stage final` so `verified-analysis.json`'s `analysis_artifacts[]` deterministically publishes:
  - `{ role: "analysis_results", path: "analysis-results.json", sha256 }` (already present or normalized with explicit role).
  - `{ role: "analysis_dataset", path, sha256, row_count, derived_columns, exploratory_columns }` pointing to `computation_trace.enriched_dataset.path` when present, or falling back to the single canonical `normalize` table in `dataset-manifest.json` (`derived_columns: []`) when no row-level `compute` write-back occurred.
  - Preserve full `source-index/3.0.0` weakest-link provenance ceiling (never upgrading `unverified_summary` to `verified_derived`) and recursive `blind_spots[]` inheritance.

### D. Skill Documentation & Reference Alignment (`planning-before-create-skill` & `writing-for-agents`)
- Keep `SKILL.md` concise (~83–88 lines): update only the `Tools` `compute` row and Playbook Step 3 completion criterion to note optional row-level derived column write-back to `分析底表（Analysis Dataset）`, pushing protocol details into `references/stages.md` and `compute --help` (environment as truth).
- Update `references/stages.md` with concise guidance on thin derived-column emission (`QUANTI_DERIVED_OUT`) and `Quanti → Quali` handoff readiness.

---

## Testing Decisions

We test **observable external behavior through three existing high-level seams** without introducing any new test framework:

1. **Seam 1 · Unified CLI & Black-Box Regression Runner** (prior art: `test_quanti_ingest_compute.mjs`, `test_quanti_check_and_handoff.mjs`, `test_mixed_handoff.mjs` orchestrated by `evals/run.mjs`):
   - Exercise `normalize` → `compute --script ... --out-dataset enriched-dataset.jsonl` → `compute --verify` → `check --stage final` with both Python and Node scripts, asserting: (a) `dataset-manifest.json` base table SHA-256 stays unchanged; (b) `enriched-dataset.jsonl` preserves 100% of base rows, `record_id`s, and original fields with derived columns appended and unmatched rows filled with `null`; (c) `verified-analysis.json` registers `{ role: "analysis_dataset" }` + `{ role: "analysis_results" }` with matching SHA-256s; (d) failed `classification-audit.json` automatically populates `exploratory_columns`.
   - Negative black-box tests blocking: duplicate `record_id`, unknown `record_id`, non-finite `NaN`/`Infinity`, attempt to overwrite origin column (`text`, `record_id`, raw business column), `--out-dataset` pointing at base table or symlinked input, and post-compute tampering/truncation of `enriched-dataset.jsonl` detected by both `compute --verify` and `check --stage final`.
   - Zero-regression verification when `compute` runs without writing derived columns (existing runs remain 100% compatible).
2. **Seam 2 · Seeded Property Test Seam** (prior art: `test_quanti_properties.mjs`):
   - Add a seeded property class generating random base tables + random thin derived-column sidecars (partial row subsets, null values, multi-type primitives, colliding column names) and proving: (a) 100% row count, `record_id` order, and origin-column byte equality before vs after merge; (b) deterministic SHA-256 tamper detection on single-byte mutation.
3. **Seam 3 · Skill Engineering, Cross-Box E2E & Library Gate Seam** (prior art: `lint_skill.py`, `validate_library.py`, `_maintenance/test_data_boxes_e2e.mjs`):
   - Verify `SKILL.md` hygiene, public-repo hygiene, and full `Quanti → Quali` + `Quali → Quanti → Quali` cross-box E2E alongside `planners-quali-box` Wave 2.

---

## Out of Scope

- `planners-quali-box` reverse intake (`ingest --from-quanti-analysis`, `--where` slicing, and `upstream_metric_refs` verification) — specified in the sibling `planners-quali-box` Wave 2 Spec.
- Mutating `planners-fact-check` `source-index/3.0.0` core schema or adding a fourth `来源等级（Provenance）` enum.
- Supporting multi-table SQL joins inside `compute` write-back (write-back targets a single explicitly identified base table in `dataset-manifest.json`).
- Runtime syncing (`publish_skills.py`) or GitHub pushing (gated on post-implementation real-world mixed-dataset dogfooding and visual sign-off).

---

## Further Notes

- Combined with the sibling `planners-quali-box` Wave 2 Spec, this completes the bidirectional `分析底表（Analysis Dataset）` architecture locked in `ADR-0001`. End-to-end validation will execute a real `Quanti → Quali` mixed metrics+text workflow (plus a `Quali → Quanti → Quali` round-trip drill-down) before final sign-off.
