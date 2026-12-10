# 定量分析分步骤执行指南

本文档与 `SKILL.md` 的五步执行主线一一对应，覆盖从`数据体检`与`方案确认（Plan Sign-off）`到`单源编译（Single-source render）`、终检交接与`看图核对数据`的操作细则；五步判断合成与`行动建议分级（action_status）`详规见唯一真源 [references/judgment-synthesis.md](judgment-synthesis.md)。命令中 `<Q>` 为本 Skill 根目录，参数详单以 `--help` 为准。

---

## 步骤 1：数据体检与数据可行性检查（Fail-fast viability check）

### 1. 数据体检与数据可行性检查

运行 `node "<Q>/scripts/quanti.mjs" inspect <原始文件...> --output <runDir>/data-profile.json`（按需加 `--sheet`、`--header-row`、`--outcome`、`--group`、`--entity-key`、`--time-col`）：

- 核对观察单位（一行代表谁/什么、是否存在跨表重复或一对多连接）、时间窗口、数据生成机制（总体、抽样、搜索或榜单）与字段尺度（中文 `万/亿/千/w/k`、显式百分比尺度、货币与日期）。
- 读 [references/relation-discovery.md](relation-discovery.md) 评估数据回答原问题的能力；抽样问卷同步读 [references/survey-quality-gate.md](survey-quality-gate.md)。
- **致命缺口立即中止**：若 `data-profile.json` 的 `viability.status` 为 `fatal`（如结果变量全零/零变异、分组仅单一取值、必需字段缺失），立即在方案确认环节建议停止原路径并列出具体补数清单；仅当用户明确批准独立重定义的探索分叉时，才在 `plan.json` 写入 `fatal_override_approved: true` 与具体 `fork_scope`。

### 2. 最小决策语境恢复

优先从用户消息、Brief 与项目材料恢复，仅追问会实质改变方法或行动边界的缺口：决策者、要做的具体决定（继续/停止/选择/调整）、当前做法或事先假设、关键约束（时间/预算/渠道/样本）以及有业务意义的变化标准。

---

## 步骤 2：纯对话方案确认（Plan Sign-off）与设计门禁

### 1. 纯对话方案确认

对照 `methods/decision-recipe-registry.md`、`methods/method-registry.md` 单开主 Playbook（至多一个有增益辅 Playbook），用自然语言简洁呈现以下 7 项后**暂停等待用户明确批准或修改**：

1. **数据结构与证据能力**：观察单位、样本范围、字段尺度风险与 `viability.status`（`ok` / `warning` / `fatal`）。
2. **决策语境理解**：当前理解的决策目标、约束与待确认缺口。
3. **推荐分档与方法**：`Quick` / `Standard` / `Deep`、主方法（及必要辅方法）与取舍理由。
4. **`候选视图（planned_views）`**：拟检验的 3–6 个核心变量关系与边界（先定关系、后选图表）。
5. **去重与指标口径（`dedup_policy` & `metric_contracts`）**：实体主键、去重口径、分母定义、允许用途与推断边界。
6. **预期获得**：最终能回答的决策信息与交付形式（离线 HTML + 完整 Markdown）。
7. **不能回答与边界**：样本、测量、因果与外推限制。

### 2. 落盘轻量 `plan.json` 与设计门禁

获得用户明确批准后，写出 `<runDir>/plan.json`（符合 `contracts/plan.schema.json`），将**确认范围**（批准了什么、未批准什么）写成一句话填入 `confirmation_scope`（编译时自动落入报告方法章）；运行 `node "<Q>/scripts/quanti.mjs" check <runDir> --stage design`，退出码 `0` 后进入步骤 3。

---

## 步骤 3：规范清洗、可复现计算与行级抽样复核

### 1. 规范清洗与`来源台账（Source Index）`（Standard / Deep 必选）

- 保持原始文件只读不覆盖；运行 `node "<Q>/scripts/quanti.mjs" normalize`（单文件直接传参，多文件或混合来源等级用 `--inputs-config`），严格执行已确认的 `--entity-key`、`--dedup-policy`（`keep-first` / `keep-last` / `keep-all-tagged` / `error-on-duplicate` / `group-entity`，其中 `group-entity` 按 `source_group + entity_key` 分组内去重并保留跨品牌或跨批次同主键观测）与跨表 `--join-keys` 检查。
- 按文件显式声明各自 `provenance`（`source` / `unverified_summary`），活跃计算严禁消费 `unverified_summary`（无原件摘要）；部分读取或抽样时显式分离 `--read-scope` 与 `--gap-scope` 并写明 `--reason` 与 `--impact`；`unread` / `excluded` 自动跳过磁盘解析并保留盲区记录。
- 产出 `normalized-dataset.jsonl`（或多表）、`dataset-manifest.json` 与经 `planners-fact-check` 校验通过的 `source-index.json`（`source-index/3.0.0`，只读兼容 `2.1.0`）。
- **混合数据跨箱接力**：运行 `node "<Q>/scripts/quanti.mjs" normalize --from-quali-analysis <quali-run-dir> --output <normalized.jsonl>` 原生消费 `planners-quali-box` 产出的`编码语料（coded-corpus）`（`coded-corpus.jsonl`），完整保留 `record_id`/`source_id` 与上游 `raw_meta` 数值及属性列、展平 `primary_code`/`codes`/`code__*` 二值列，同时经 `fact-check.mjs ledger import-analysis` 按最差兜底继承 `provenance` 上限（合法原始输入签发 `verified_derived`，混入 `unverified_summary` 拒签）与全部 `blind_spots[]`；后续证据卡可合法引用已登记的 `evidence_id`。

### 2. 脚本直出计算与`计算轨迹（computation_trace）`绑定

- 分析脚本只读 `dataset-manifest.json` 登记的规范化表（默认过滤 `canonical_sample !== false`；Quick 档直接绑定原数据快照）。
- 按需复用 `references/stats-templates/`（分布分位 IQR、分组对比、Bootstrap CI 与假设检验、漏斗与队列、回归诊断）或编写清晰项目脚本（Python / Node ESM），经 `node "<Q>/scripts/quanti.mjs" compute --script <脚本> --run-dir <runDir>` 执行并直出 `analysis-results.json`。
- CLI 自动将脚本哈希、输入快照哈希、manifest/plan 哈希与结果哈希锁入 `computation_trace`；运行 `node "<Q>/scripts/quanti.mjs" compute --verify --run-dir <runDir>` 确认结果、脚本与上游快照绑定无漂移。
- 严格区分`指标定义（Metric Contract）`（`plan.json` 的 `metric_contracts`）与具体结果值（`analysis-results.json` 的 `results`）；所有图表序列（`kind: "series"`）点位只放自身数值，保持与标量结果分离。
- 计算与稳健性挑战同步推进：核对分母、缺失、极值敏感性（含/去极值、均值与中位数对照）与替代分组；涉及推断、因果或预测时对照 [references/evidence-and-causality.md](evidence-and-causality.md)。

### 3. 轻量封闭文本打标与`行级抽样复核（Row-Level Sampling Audit）`

- 深度语义归纳交由 `planners-quali-box`；仅当标签体系封闭明确时在定量箱内打标，并在 `plan.json` 设 `classification_enabled: true`。
- 产出 `classification-audit.json`（符合 `contracts/classification-audit.schema.json`），记录两轮独立基于真实 `row_id` 的抽样复核与错分修订前后分布变化；存在 baseline 时同步提供混淆矩阵与盲对齐一致率。未通过门槛时，将相关判断显式标为 `claim_status: "exploratory"` 并限定其行动级别。

---

## 步骤 4：判断合成、组装统一 `report-spec.json` 与渲染前门禁

### 1. 事实与判断显式分离

在 `<runDir>/report-spec.json` 顶层分设 `facts[]`、`judgments[]`、`hero` 与 `sections[]`，每条声明字段都会 100% 编译进 HTML 与 Markdown：

- **`facts[]` 与 `sections[]`**：只记录可复算的客观观测或受控解释，锚定 `result_refs`、面向读者的 `source`（不露内部文件名或脚本路径）与 `limitations`；`robustness_status: "failed"` 的事实仅留档审计，不供判断或章节引用。混合研究可在 `evidence_refs` 引用已导入 `source-index.json` 的定性 `evidence_id`，由 `check` 核验回源并同源渲染原音节选。
- **`judgments[]`**：严格按 [references/judgment-synthesis.md](judgment-synthesis.md) 完成五步判断合成（结论标题 `title`、业务解读 `interpretation`、决策改变 `decision_change`、反证与局限 `counterevidence[]` / `limitation`、`行动建议分级（action_status）` 与具体 `action`）。

### 2. 首屏结构与单源数字绑定

- **首屏（`hero`）**：一条主判断（`judgment_id`）、一句直给答案（`answer`）、1–3 条单事实依据（`evidence`）、0–4 个绑定 `metric` 的核心 KPI、1–3 条指向章节的结论导航（`conclusions`），自动继承对应判断的行动状态与边界。
- **全量占位符绑定**：标题、正文、判断与 KPI 统一用 `{{metric:<id>}}` 引用 `metrics` 中绑定的 `scalar` 结果；百分比指标显式声明 `format: "percent"` 与 `input_scale: "fraction"|"percent"`，由渲染器统一输出单位。

### 3. 22 种图表选型与视图闭环

- 读 [references/chart-selection.md](chart-selection.md) 从关系选图（共 22 种内联 SVG 图型）。
- 每张图以 `view_id` 闭环对应 `plan.json` 的 `planned_views[]`（所有 `status: "keep"` 视图成图或写明 `omission_reason`，`rejected` 视图仅保留决策留痕），并以 `data_ref` 绑定唯一 `series` 结果。
- 每张图配三步短句 `reading_guide`：`focus`（先看哪里）→ `comparison`（共同尺度比什么）→ `signal`（什么视觉信号支持结论）。

### 4. 渲染前门禁

运行 `node "<Q>/scripts/quanti.mjs" check <runDir> --stage preflight`，退出码 `0` 后进入步骤 5 编译。

---

## 步骤 5：单源编译、终检交接、看图核对数据与批注回写

### 1. 编译与终检命令

```bash
node "<Q>/scripts/quanti.mjs" render <RUN_DIRECTORY>
node "<Q>/scripts/quanti.mjs" check <RUN_DIRECTORY> --stage final
node "<Q>/scripts/quanti.mjs" visual-smoke <RUN_DIRECTORY>
```

- `quanti.mjs render` 经`单源编译（Single-source render）`一次产出内容一致的 `analysis-report.html`（单文件离线、含 `<meta name="artifact-version">` 与标准水印 `阿祖不看 TVC · demyth.info`）与 `analysis-report.md`（完整包含核心 KPI、正文章节表、全部图表底层数据表、业务解读、反证与边界）。
- `quanti.mjs check --stage final` 在内存中确定性重编并逐字节/SHA-256 强比对 `analysis-report.html` 与 `analysis-report.md`（硬阻断直接热改 HTML 或 Markdown），核验全部哈希指纹、离线单文件契约与逐图 `data-render-values-sha256`；通过后自动写出 `verified-analysis.json` 并以 `verified_derived` 登记回 `source-index.json`（`source-index/3.0.0`，按最差兜底继承上游血统上限与全部 `blind_spots[]`）。Quick 档需交接下游时加 `--register-handoff`（默认原始输入为 `source`）。

### 2. `visual-smoke` 与一次`看图核对数据`

- `quanti.mjs visual-smoke <RUN_DIRECTORY>`（大报告可加 `--per-chart`）在单次无头 Chromium 会话内检查 `1440px` 桌面、`390px` 窄屏与打印三种视口，验证零横向溢出、水印可见、零未解析占位符/长浮点、全图读图指引覆盖与 SVG 标签零裁切。
- 烟测通过后查看截图完成一次有目标的`看图核对数据`：
  1. 首屏能否在 20 秒内看清「数据改变了什么判断」与核心边界；
  2. 主图与最复杂图（坡度、小多图、双轴、热力、瀑布/漏斗等）标签、刻度、单位与分母是否清晰无重叠；
  3. 随机核对主图中两个数值与底层结果及标题主张逐点吻合（条长、斜率方向、象限位置与数值一致）。
- 确认清晰准确后，直接用浏览器打开 `analysis-report.html` 交付用户。

### 3. 交付后可选`网页批注（Artifact Annotation）`与回写源规程

- `方案确认（Plan Sign-off）`在对话中完成；交付后的静态 HTML 头部输出确定性 `<meta name="artifact-version">` 锚点，兼容用户按需调用外部 `planners-review-core`（`open-artifact.mjs`）发起`网页批注（Artifact Annotation）`。
- 收到批注或文字修改意见后，回写 `report-spec.json`（若涉口径或计算则同步更新 `plan.json` 与计算脚本）并重新执行 `render` → `check --stage final` → `visual-smoke`，保持 HTML 与 Markdown 单源一致。
