# 阶段 2：规范化清洗、可复现计算与行级分类审计

## 1. 规范化数据集与 `source-index/2.1.0`（Standard / Deep 必选）

- 保持原始数据只读不覆盖；Standard / Deep 运行 `node scripts/quanti.mjs normalize`（单文件直接传参，多文件或混合来源等级用 `--inputs-config`），严格落实 CP0 确认的 `--entity-key` 与 `--dedup-policy`（`keep-first` / `keep-last` / `keep-all-tagged` / `error-on-duplicate`）及跨表 `--join-keys` 检查。
- 按文件显式声明各自 `provenance`（`primary` / `secondary` / `press` / `summary`），严禁将 `provenance: "summary"` 二次摘要作为活跃计算输入；部分读取或抽样时显式分离 `--read-scope` 与 `--gap-scope` 并填写 `--reason` 与 `--impact`；`unread` / `excluded` 自动跳过磁盘解析并保留盲区记录。
- 产出 `normalized-dataset.jsonl`（或多表）、`dataset-manifest.json` 与经 `planners-fact-check` 校验盖章的 `source-index.json`。
- **混合数据跨箱接力**：运行 `node scripts/quanti.mjs normalize --from-quali-analysis <quali-run-dir> --output <normalized.jsonl>` 原生消费 `planners-quali-box` 产出的 `coded-corpus.jsonl`（保留 `record_id`/`source_id` 并展平 `primary_code`/`codes`/`code__*` 二值列，同时经 `fact-check.mjs ledger import-analysis` 自动继承上游 `provenance` 上限与全部 `blind_spots[]`），并在后续证据卡引用已登记于 `source-index.json` 的 `evidence_id`。

## 2. 脚本直出计算与 `computation_trace` 哈希绑定

- 后续分析脚本只读 `dataset-manifest.json` 登记的规范化表（默认过滤 `canonical_sample !== false`；Quick 档直接绑定原数据快照）。
- 优先按需复用 `references/stats-templates/`（分布分位 IQR、分组对比、Bootstrap CI 与假设检验、漏斗与队列、回归诊断）或编写清晰项目脚本（Python / Node ESM），经由 `node scripts/quanti.mjs compute --script <脚本> --run-dir <runDir>` 执行并直出 `analysis-results.json`。
- CLI 自动将脚本哈希、输入快照哈希、manifest/plan 哈希与结果哈希锁入 `computation_trace`；任何人工篡改结果或脚本漂移都会被 `compute --verify` 与 `check` 立即阻断。
- 严格区分**指标口径契约**（`plan.json` 的 `metric_contracts`）与**具体结果值**（`analysis-results.json` 的 `results`）；所有图表序列（`kind: "series"`）点位只放自身数值，严禁附带标量 `metric` 覆盖。
- 计算与稳健性挑战同步完成：核对分母、缺失、极值敏感性（含/去极值、均值与中位数对照）与替代分组；若涉及推断/因果/预测，先对照 `references/evidence-and-causality.md`。

## 3. 轻量封闭文本打标与两轮行级抽样复核

- 深度语义归纳交由 `planners-quali-box`；仅当标签体系封闭明确时在定量箱内打标，并在 `plan.json` 设 `classification_enabled: true`。
- 必须产出 `classification-audit.json`（符合 `contracts/classification-audit.schema.json`），记录独立第 1 轮与第 2 轮基于真实 `row_id` 的抽样复核、错分修订前后分布变化；存在 baseline 时同步提供混淆矩阵与盲对齐一致率。
- 未达门槛或未完成两轮复核时，相关判断必须诚实锁定为 `claim_status: "exploratory"` 且禁止升级为 `action_status: "direct"`。
