# 定量分析分步骤执行指南

本文档与 `SKILL.md` 的五步执行主线一一对应，覆盖从`数据体检`与`方案确认（Plan Sign-off）`到`单源编译（Single-source render）`、终检交接与`看图核对数据`的操作细则；五步判断合成、观察性短题纪律与`行动建议分级（action_status）`详规见唯一真源 [references/judgment-synthesis.md](judgment-synthesis.md)，`克制出版图表语法（Restrained Editorial Chart Craft）`见唯一真源 [references/chart-selection.md](chart-selection.md)。命令中 `<Q>` 为本 Skill 根目录，参数详单以 `--help` 为准。

---

## 步骤 1：数据体检与数据可行性检查（Fail-fast viability check）

### 1. 数据体检与数据可行性检查

运行 `node "<Q>/scripts/quanti.mjs" inspect <原始文件...> --output <runDir>/data-profile.json`（按需加 `--sheet`、`--header-row`、`--outcome`、`--group`、`--entity-key`、`--time-col`）：

- 核对观察单位（一行代表谁/什么、是否存在跨表重复或一对多连接）、时间窗口、数据生成机制（总体、抽样、搜索或榜单）与字段尺度（中文 `万/亿/千/w/k`、显式百分比尺度、货币与日期）。
- 读 [references/relation-discovery.md](relation-discovery.md) 评估数据回答原问题的能力；按数据源形态按需加载避坑卡——社媒商业笔记与达人投放读 [references/domain-packs/social-commercial.md](domain-packs/social-commercial.md)，抽样问卷与品牌追踪读 [references/domain-packs/survey-tracking.md](domain-packs/survey-tracking.md)，轻量封闭文本打标或数值聚类/RFM 分群读 [references/domain-packs/coding-and-clustering.md](domain-packs/coding-and-clustering.md)。
- **致命缺口立即中止**：若 `data-profile.json` 的 `viability.status` 为 `fatal`（如结果变量全零/零变异、分组仅单一取值、必需字段缺失），立即在方案确认环节建议停止原路径并列出具体补数清单；仅当用户明确批准独立重定义的探索分叉时，才在 `plan.json` 写入 `fatal_override_approved: true` 与具体 `fork_scope`。

### 2. 最小决策语境恢复

优先从用户消息、Brief 与项目材料恢复，仅追问会实质改变方法或行动边界的缺口：决策者、要做的具体决定（继续/停止/选择/调整）、当前做法或事先假设、关键约束（时间/预算/渠道/样本）以及有业务意义的变化标准。

---

## 步骤 2：纯对话方案确认（Plan Sign-off）与设计门禁

### 1. 纯对话方案确认

对照`分析罗盘（Analytical Compass）`（[references/analytical-compass.md](analytical-compass.md)）与 [references/stats-templates/README.md](stats-templates/README.md) 按「决策问题 × 数据结构」自由组合 1–N 个分析视角（`analysis_angles[]`）与匹配算子，用自然语言简洁呈现以下 7 项后**暂停等待用户明确批准或修改**：

1. **数据结构与证据能力**：观察单位、样本范围、字段尺度风险与 `viability.status`（`ok` / `warning` / `fatal`）。
2. **决策语境理解**：当前理解的决策目标、约束与待确认缺口。
3. **推荐分档与分析视角组合**：`Quick` / `Standard` / `Deep`、主线方向（`primary_method` / `analysis_angles[]`）、拟调用算子与取舍理由。
4. **`候选视图（planned_views）`**：拟检验的 3–6 个核心变量关系与边界（先定关系、后选图表）。
5. **去重与指标口径（`dedup_policy` & `metric_contracts`）**：实体主键、去重口径、分母定义、允许用途与推断边界。
6. **预期获得**：最终能回答的决策信息与交付形式（瑞士纸白渐进折叠离线 HTML + 100% 全展开 Markdown）。
7. **不能回答与边界**：样本、测量、因果与外推限制。

### 2. 落盘轻量 `plan.json` 与设计门禁

获得用户明确批准后，写出 `<runDir>/plan.json`（符合 `contracts/plan.schema.json`），将**确认范围**（批准了什么、未批准什么）写成一句话填入 `confirmation_scope`（编译时自动落入报告方法章）；运行 `node "<Q>/scripts/quanti.mjs" check <runDir> --stage design`，退出码 `0` 后进入步骤 3。

---

## 步骤 3：规范清洗、可复现计算与行级抽样复核

### 1. 规范清洗、统一 `record_id` 主键、`修复溯源（Repaired Lineage）`与`来源台账（Source Index）`（Standard / Deep 必选）

- 保持原始文件只读不覆盖；运行 `node "<Q>/scripts/quanti.mjs" normalize`（单文件直接传参，多文件、混合来源等级或脏数据修复用 `--inputs-config`），严格执行已确认的 `--entity-key`、`--dedup-policy`（`keep-first` / `keep-last` / `keep-all-tagged` / `error-on-duplicate` / `group-entity`，其中 `group-entity` 按 `source_group + entity_key` 分组内去重并保留跨品牌或跨批次同主键观测）与跨表 `--join-keys` 检查。
- **统一`记录标识（record_id）`与不可变`分析底表（Analysis Dataset）`**：`normalize` 统一以 `record_id` 作为规范行级主键（导入上游`分析底表`时原样继承 `record_id`；原始表格无 `record_id` 时生成确定性 `record_id`，仅保留 `row_id` 作为 Wave 1 只读兼容镜像），输出不可变规范化底表（如 `analysis-dataset.jsonl`，同时兼容存量 `normalized-dataset.jsonl` 路径）、`dataset-manifest.json` 与经 `planners-fact-check` 校验通过的 `source-index.json`（`source-index/4.0.0`）。
- **按文件声明 `provenance` 与盲区**：显式声明 `source` / `unverified_summary`，活跃计算严禁消费 `unverified_summary`；部分读取或抽样时显式分离 `--read-scope` 与 `--gap-scope` 并写明 `--reason` 与 `--impact`；`unread` / `excluded` 自动跳过磁盘解析并保留盲区记录。
- **脏导出`修复溯源（Repaired Lineage）`（`repaired_from`）**：当原始 CSV/TSV/Excel 存在编码破损、表头重复、错列或脏行拼接需脚本清洗时，禁止原地覆写原件，也禁止将脏原件标为 `excluded`/`unread`；须写出独立清洗副本、可复现修复脚本与非空 `repair-log.md`，并在 `--inputs-config` 中按以下约定声明 `repaired_from`（复用三值 `来源等级（Provenance）`，不设第四级枚举）：

```json
{
  "inputs": [
    {
      "path": "work/repaired-orders.csv",
      "source_id": "orders-2026q1",
      "provenance": "source",
      "coverage": "full",
      "repaired_from": {
        "path": "raw/dirty-orders.csv",
        "script": "work/repair_orders.py",
        "log": "work/repair-log.md",
        "summary": "修复 GBK 混码与 14 行错位换行，未改动数值列"
      }
    }
  ]
}
```

  `normalize` 会自动将未改动原件（`repaired_from.path`）以 `provenance: "source"` 与原件 SHA-256 锁定于 `source-index.json` 的 `origin`，并在 `audit_layer.artifacts[]`（`repair_log` 标记 `non_empty: true`）、开放 `meta` 与 `dataset-manifest.json` 记录修复脚本、非空日志及修复副本的 SHA-256；`check` 在所有阶段核验全部哈希完整无漂移。
- **混合数据跨箱接力（`Quali → Quanti`）**：运行 `node "<Q>/scripts/quanti.mjs" normalize --from-quali-analysis <quali-run-dir> --output <analysis-dataset.jsonl>` 原生消费 `planners-quali-box` 产出的`分析底表（Analysis Dataset）`（优先读取 `analysis-dataset.jsonl`，透明兼容存量 `coded-corpus.jsonl`，亦可用 `--analysis-dataset` 或兼容别名 `--coded-corpus` 显式指定）。命令原样继承上游 `record_id`/`source_id` 与 `raw_meta` 数值及属性列、展平 `primary_code`/`codes`/`code__*` 二值列，同时经 `fact-check.mjs ledger import-analysis` 按最差兜底继承 `provenance` 上限（合法原始输入签发 `verified_derived`，混入 `unverified_summary` 拒签）与全部 `blind_spots[]`；后续章节或事实可在 `evidence_refs` 合法引用已登记的 `evidence_id`。

### 2. 脚本直出计算与`计算轨迹（computation_trace）`绑定

- 分析脚本只读 `dataset-manifest.json` 登记的规范化底表（默认过滤 `canonical_sample !== false`；Quick 档直接绑定原数据快照）。
- 按需组合复用 [references/stats-templates/README.md](stats-templates/README.md) 中的 9 套`确定性统计算子（Verified Compute Operator）`（分布分位与零膨胀 IQR、分组对比与效应量、Bootstrap CI 与聚类/多重比较检验、漏斗与右截尾队列、QR 回归诊断、PVM/LMDI/Kitagawa 增长桥、集中度与鲸鱼曲线、调研加权与 NPS/波次追踪、上游定性分析底表多标签混合量化；参数以各脚本 `--help` 为准）或编写清晰项目脚本（Python / Node ESM），经 `node "<Q>/scripts/quanti.mjs" compute --script <脚本> --run-dir <runDir>` 执行并直出 `analysis-results.json`。
- CLI 自动将脚本哈希、输入快照哈希、manifest/plan 哈希与结果哈希锁入 `computation_trace`；运行 `node "<Q>/scripts/quanti.mjs" compute --verify --run-dir <runDir>` 确认结果、脚本与上游快照绑定无漂移。
- **可选行级衍生列瘦写出与富化`分析底表`合并（`Quanti → Quali` 准备）**：当计算产出需交接给定性箱的行级分群、分箱或异常标记（如 `viral_tier`、`nps_segment`、`outlier_flag`）时，`compute` 仅通过环境变量 `QUANTI_DERIVED_OUT`（不通过 argv，兼容 `references/stats-templates/` 等严格 argparse 脚本）注入临时 JSONL 路径；脚本按行写出极简 `{ "record_id": "...", "<derived_col>": <primitive|array|null> }`（可按需在首行写 `{ "__meta__": { "exploratory_columns": [...] } }` 显式标注探索性列）。`compute` 自动按原始行序将衍生列左连接回不可变 `normalize` 基表（保留 100% 基表行与原字段、未命中行补 `null`），写出独立不可变快照（默认 `enriched-dataset.jsonl`，可用 `--out-dataset` 指定、`--base-table <table_id>` 指定多表基表、`--conflict-prefix <prefix>` 避让上游非原始派生列重名），原基表与 `dataset-manifest.json` 哈希零改动。合并过程阻断重复/未知 `record_id`、`NaN`/`Infinity`、覆盖原始/系统列及 `realpathSync` 覆写/逃逸；若 `classification-audit.json` 未通过门槛或降级（或 `plan.json` 通过可选 `exploratory_columns` 预先标定），相关衍生列自动写入 `computation_trace.enriched_dataset.exploratory_columns` 且由 `compute --verify` 与 `check` 持续防删列与防篡改验真。
- 严格区分`指标定义（Metric Contract）`（`plan.json` 的 `metric_contracts`）与具体结果值（`analysis-results.json` 的 `results`）；所有图表序列（`kind: "series"`）点位只放自身数值，保持与标量结果分离。
- 计算与稳健性挑战同步推进：核对分母、缺失、极值敏感性（含/去极值、均值与中位数对照）与替代分组；涉及推断、实验/准实验因果或预测时对照 [references/evidence-and-causality.md](evidence-and-causality.md)，凡声明 `causal_design` 必须先将通过阈值的`因果诊断凭证（Causal Diagnostic Evidence）`（SRM / pretrend / balance / smd / placebo / sensitivity）写入 `analysis-results.json` 并绑定 `plan.causal_diagnostics`。

### 3. 轻量封闭文本打标与`行级抽样复核（Row-Level Sampling Audit）`

- 深度语义归纳交由 `planners-quali-box`；仅当标签体系封闭明确时在定量箱内打标，并在 `plan.json` 设 `classification_enabled: true`（数值聚类/RFM 分群设 `classification_enabled: false`，不触发文本分类复核，详见 [references/domain-packs/coding-and-clustering.md](domain-packs/coding-and-clustering.md)）。
- 产出 `classification-audit.json`（符合 `contracts/classification-audit.schema.json`），记录两轮独立基于真实唯一 `record_id`（兼容存量 `row_id`）的最小合理抽样复核与错分修订前后分布变化；宣称 `status: "passed"` 须显式声明 `kappa_threshold`、`macro_f1_threshold` 与 `threshold_rationale`，由 `check` 基于最终轮矩阵确定性复算原始一致率、`机会校正一致率（Cohen's κ）`与宏平均 F1（存在 baseline 时同步核验混淆矩阵与盲对齐一致率）。未通过门槛时，将相关判断显式标为 `claim_status: "exploratory"` 并禁止 `action_status: "direct"`。

---

## 步骤 4：判断合成、组装统一 `report-spec.json` 与渲染前门禁

### 1. 事实与判断显式分离，以及`渐进折叠（Progressive Disclosure）`

在 `<runDir>/report-spec.json` 顶层分设 `facts[]`、`judgments[]`、`hero` 与 `sections[]`，由单源渲染器同步编译至 HTML（主栏精炼、明细折叠）与 Markdown（100% 全量展开）：

- **`facts[]` 与 `sections[]`**：只记录可复算的客观观测或受控解释，锚定 `result_refs`、面向读者的 `source`（不露内部文件名或脚本路径）与 `limitations`；`robustness_status: "failed"` 的事实仅留档审计，不供判断或章节引用。混合研究可在 `evidence_refs` 引用已导入 `source-index.json` 的定性 `evidence_id`，由 `check` 逐条哈希回源核验；HTML 渲染器对每节引用的 `evidence_refs` 自动去重并统一收纳至该节默认折叠的 `<details>` 区（绝不在 `facts` 与 `sections` 重复展开同一原音），支持事实明细、完整数据表与方法附录同样默认折叠，而 `analysis-report.md` 保持 100% 全量展开。
- **`judgments[]`**：严格按 [references/judgment-synthesis.md](judgment-synthesis.md) 完成五步判断合成（完整结论句 `title`、业务解读 `interpretation`、决策改变 `decision_change`、反证与局限 `counterevidence[]` / `limitation`、`行动建议分级（action_status）` 与具体 `action`）。

### 2. 首屏结构、观察性短题与单源数字绑定

- **瑞士纸白首屏（`hero`）**：一条主判断（`judgment_id`）、精炼观察性短题（`headline`，建议 ≤22 字）、一句直给答案（`answer`）、1–3 条单事实依据（`evidence`）、0–4 个绑定 `metric` 的核心 KPI、1–3 条指向章节的结论导航（`conclusions`），自动继承对应判断的行动状态与边界。
- **观察性短题锚定（`judgment_title_consistency`）**：`hero.headline`、`hero.conclusions[].title` 与 `sections[].title` 均可使用 ≤22 字观察性短题，将完整条件边界留在对应判断卡；门禁持续强校验 `judgment_id` 闭环、`action_status` 一致、绑定 `{{metric:*}}` 归属正确且无方向/极性翻转，同时与 `causal_overclaim` 协同隔离因果说服动词。
- **全量占位符绑定与规格词白名单**：正文、标题、判断与 KPI 统一用 `{{metric:<id>}}` 引用 `metrics` 中的 `scalar` 结果；百分比指标显式声明 `format: "percent"` 与 `input_scale: "fraction"|"percent"`。`unbound_prose_number` 门禁持续阻断所有裸统计数值，同时对紧邻规范后缀的非度量技术/型号规格词（如 `2K`、`4K`、`8K`、`3D`、`5G`、`1080P` 等，如 `Speed 2K`）自动放行不误报。

### 3. 22 种克制出版图表选型与视图闭环

- 读 [references/chart-selection.md](chart-selection.md) 从关系选图（共 22 种克制出版图表语法 1:1 `696px` 内联 SVG 图型，五阶暖建筑灰阶 + 单点克制朱红 `#AE3A28`）。
- 每张图以 `view_id` 闭环对应 `plan.json` 的 `planned_views[]`（所有 `status: "keep"` 视图成图或写明 `omission_reason`，`rejected` 视图仅保留决策留痕），并以 `data_ref` 绑定唯一 `series` 结果。
- `reading_guide` 为**可选 1 行短字符串**（放于副标题下方，自明图表直接省略不写；存量三字段对象自动折叠为单行兼容）。`查看数据表 / 复制数据 / 下载 CSV / 下载 SVG` 自动渲染在图脚右下角 `10.5px` 轻灰文字链中。

### 4. 渲染前门禁

运行 `node "<Q>/scripts/quanti.mjs" check <runDir> --stage preflight`，退出码 `0` 后进入步骤 5 编译。

---

## 步骤 5：单源编译、终检交接、看图核对数据与批注回写

### 1. 编译与终检命令

```bash
node "<Q>/scripts/quanti.mjs" render <RUN_DIRECTORY>
node "<Q>/scripts/quanti.mjs" check <RUN_DIRECTORY> --stage final
node "<Q>/scripts/quanti.mjs" visual-smoke <RUN_DIRECTORY> --per-chart
```

- `quanti.mjs render` 经`单源编译（Single-source render）`一次产出内容同源的 `analysis-report.html`（瑞士纸白渐进折叠版面、桌面端常驻纸白左侧轻目录与滚动高亮、`<meta name="artifact-version">` 与防遮挡标准水印 `阿祖不看 TVC · demyth.info`）与 `analysis-report.md`（100% 全量展开核心 KPI、正文章节表、全部图表底层数据表、引证定性原音、业务解读、反证与边界）。
- `quanti.mjs check --stage final` 在内存中确定性重编并逐字节/SHA-256 强比对 `analysis-report.html` 与 `analysis-report.md`（硬阻断直接热改 HTML 或 Markdown），核验全部哈希指纹（含 `repaired_from`、`computation_trace.enriched_dataset` 与跨箱 `evidence_refs`）、离线单文件契约与逐图 `data-render-values-sha256`；通过后自动写出 `verified-analysis.json`——在 `artifacts[]` 确定性登记带盘面 SHA-256 的 `role: "analysis_results"`（`analysis-results.json`）、`role: "report_markdown"`（`analysis-report.md`）与 `role: "analysis_dataset"`（附 `row_count`、`derived_columns`、`exploratory_columns`；优先挂链 `computation_trace.enriched_dataset`，未回写行级衍生列时优雅回退单表 `normalize` 基表且 `derived_columns: []`、`exploratory_columns: []`；多表且未指定富化快照时省略并告警）——同时以最差兜底血统上限（严禁把 `unverified_summary` 洗白为 `verified_derived`）与递归 `blind_spots[]` 经规范 `ledger register --json-stdin`（支持声明式 `replaces[]`）登记回 `source-index.json`（`source-index/4.0.0`），供下游 `planners-quali-box`（`ingest --from-quanti-analysis`）与 `planners-fact-check`（`ledger import-analysis`）直接承接。Quick 档需交接下游时加 `--register-handoff`（默认原始输入为 `source`）。

### 2. `visual-smoke` 与一次`看图核对数据`

- `quanti.mjs visual-smoke <RUN_DIRECTORY>`（多图报告加 `--per-chart`）在单次无头 Chromium 会话内检查 `1440px` 桌面、`390px` 窄屏与打印三种视口，自动检测零横向溢出、无旧黑底首屏块、纸白左侧目录零遮挡与窄屏折叠/打印隐藏、水印与正文/页脚零重叠、SVG 宽度 `<=696px` 零向上拉伸、标注指引线零穿字、零未解析占位符/长浮点及 SVG 文本零裁切/零重叠。
- 烟测通过后查看全页与逐图截图完成一次有目标的`看图核对数据`：
  1. 纸白首屏能否在 20 秒内看清「数据改变了什么判断」、核心 KPI 与边界，左侧轻目录与正文无碰撞；
  2. 主图与最复杂图（正负偏离、分组柱、堆叠、热力、坡度、小多图、双轴、瀑布/漏斗等）是否保持 1:1 紧凑字阶、五阶暖灰+单点朱红克制配色、图脚导出轻链清晰、零标签/指引线重叠；
  3. 随机核对主图中两个数值与底层结果及标题主张逐点吻合（条长、斜率方向、象限位置与数值一致）。
- 确认清晰准确后，直接用浏览器打开 `analysis-report.html` 交付用户。

### 3. 交付后可选`网页批注（Artifact Annotation）`与回写源规程

- `方案确认（Plan Sign-off）`在对话中完成；交付后的静态 HTML 头部输出确定性 `<meta name="artifact-version">` 锚点，兼容用户按需调用外部 `planners-annotate`发起`网页批注（Artifact Annotation）`。
- 收到批注或文字修改意见后，回写 `report-spec.json`（若涉口径或计算则同步更新 `plan.json` 与计算脚本）并重新执行 `render` → `check --stage final` → `visual-smoke`，保持 HTML 与 Markdown 永久同源一致。

用户主动请求批注时，在 `planners-annotate` 目录运行 `node scripts/annotate.mjs --entry <报告.html> --json`，按其指引打开副本。缺少组件时提示 `npx skills add thePlannerIvan/planners-annotate` 和 `npx skills add thePlannerIvan/planners-review-core`。分析和静态阅读均无需安装。
