---
name: planners-quanti-box
description: 面向 CSV/Excel/JSON 与定性编码语料的定量决策分析工具箱：先体检数据并确认方案，执行对比、时序、分布、驱动、漏斗或实验分析，单源生成 Markdown 与离线 HTML 报告。
---

# Planners Quanti Box

> 来源：阿祖不看 TVC · [demyth.info](https://demyth.info) · `Lawyif@163.com`。保留 Skill 的来源识别；最终客户交付物的署名按项目约定处理。

术语见 [GLOSSARY.md](GLOSSARY.md)。本 Skill 以**可计算量**为证据单位；深度原音归纳与开放题语义分析归 `planners-quali-box`，本箱原生消费其产出的`编码语料（coded-corpus）`（`coded-corpus.jsonl`）并在证据卡合法引用已登记的 `evidence_id`。

## 目标与判据（OKR）

- **目标（Objective）**：把结构化业务数据转化为可复算、有反证与边界、经`单源编译（Single-source render）`交付一致离线 HTML 与完整 Markdown 的定量决策判断。
- **可观察判据（Key Results）**：
  - **纯对话`方案确认（Plan Sign-off）` + `数据可行性检查（Fail-fast viability check）`**：先体检再推荐方法，命中 `fatal`（零变异结果/无对照分组）即停并列出补数清单；用户明确批准后写轻量 `plan.json`（含 `metric_contracts`、`planned_views[]`、`dedup_policy` 与一句话 `confirmation_scope`），通过 `quanti.mjs check <dir> --stage design`。
  - **四件核心产物闭环与可继承交接**：产出 `source-index.json`（Standard/Deep 必选，`source-index/2.1.0`，仅纳入合格来源）、`dataset-manifest.json`、`analysis-results.json`（脚本直出并绑定`计算轨迹（computation_trace）`哈希）与统一 `report-spec.json`（显式落实`事实与判断分离（Fact vs. Judgment Separation）`），通过 `quanti.mjs check <dir> --stage final` 并自动登记`可继承的分析结果（verified_analysis）`。
  - **出版级 22 图单源交付**：一次编译内容一致的 `analysis-report.html`（含 `<meta name="artifact-version">` 与标准水印）与带完整数据表的 `analysis-report.md`，通过 `visual-smoke` 与一次`看图核对数据`后直接打开 HTML。

## 工具（Tools）

`<Q>` 为本 Skill 根目录；主 CLI 为 `node "<Q>/scripts/quanti.mjs"`，各子命令参数权威以 `--help` 为准：

| 命令 | 用途与输入 | 调用时机（Seam） | 结果消费 |
|---|---|---|---|
| `quanti.mjs inspect <文件...>` | `数据体检`（中文量级/百分比尺度/日期/布尔/多 Sheet Excel）与`数据可行性检查（Fail-fast viability check）` | 阶段 1 盘点原始数据 | 读 `data-profile.json` 的 `viability` 与字段类型，供方案确认展示 |
| `quanti.mjs normalize <文件...>` | 显式类型与单位清洗、按 `--dedup-policy` 去重、多表连接检查与批量`来源台账（Source Index）`登记 | Standard/Deep 方案确认后 | 后续计算只读规范化表与 `dataset-manifest.json` |
| `quanti.mjs compute --script <脚本> --run-dir <目录>` | 执行 Python/Node 分析脚本直出 `analysis-results.json` 并锁入 `computation_trace`（支持 `--verify`） | 计算与稳健性挑战阶段 | 报告统一引用 `results` 中的 scalar/series ID |
| `quanti.mjs check <目录> --stage <design\|preflight\|final>` | 统一`门禁（Gate）`：校验 `fatal` 处理、来源等级、数字绑定、因果边界与分类复核；`final` 自动登记 `verified_analysis` | 方案确认后、渲染前、交付前 | 退出码 `0` 放行下一步或交付；按 `errors` 一次性修清 |
| `quanti.mjs render <目录>` | `单源编译（Single-source render）`离线 HTML（22 种内联 SVG 图表）与完整 Markdown 报告 | `preflight` 通过后 | 交付 `analysis-report.html` 与 `analysis-report.md` |
| `quanti.mjs visual-smoke <目录>` | 单次无头 Chromium 验 1440px / 390px / 打印视口溢出、裁切与截图 | `final` 校验通过后 | 看图完成一次`看图核对数据`，确认无误后直接打开 HTML |

## 执行路线（Playbook）

### 入口分流与中途重入（Mid-stream resumption）

- **全新原始表格起手** → 按主线步骤 1–5 顺序推进，依复杂度选 `Quick`（单表低风险描述对比）/ `Standard`（多维跨表规范化）/ `Deep`（分类、推断、驱动、因果或预测）。
- **已有规范化数据包或定性 `coded-corpus.jsonl`** → 直接从步骤 3 续接建模与计算；引用定性原音时核对公共 `source-index.json` 中已登记的 `evidence_id`。
- **已有 `analysis-results.json` / `report-spec.json` 需增改，或交付后收到外部 `open-artifact` `网页批注（Artifact Annotation）`** → 回写 `report-spec.json`（或上游脚本与规格），从步骤 4–5 重新过检与编译，保持 HTML 与 Markdown 严格同源。

### 五步执行主线（详规见 [references/stages.md](references/stages.md)）

1. **`数据体检`与`数据可行性检查（Fail-fast viability check）`**：运行 `quanti.mjs inspect`，识别观察单位、采样机制、中文字段量级与业务语境；命中 `fatal` 立即停在方案确认环节并给出补数清单，仅当用户明确批准独立探索分叉时继续。
   - **完成判据**：产出 `data-profile.json` 并明确 `viability` 状态（命中 `fatal` 时附补数清单并停止进入计算）。
2. **纯对话`方案确认（Plan Sign-off）`**：按 [references/stages.md](references/stages.md) 用自然语言展示数据能力、推荐方法、拟检关系视图、步骤与边界，**暂停等待用户明确批准**；批准后写 `plan.json` 并用一句话记录确认范围。
   - **完成判据**：`quanti.mjs check <dir> --stage design` 退出码为 `0`。
3. **规范清洗与可复现计算**：Standard/Deep 先跑 `quanti.mjs normalize`（落实已确认 `dedup_policy` 与逐文件 `provenance`）；编写分析脚本（按需复用 `references/stats-templates/`）经 `quanti.mjs compute` 产出 `analysis-results.json`；启用轻量文本分类时同步完成两轮`行级抽样复核（Row-Level Sampling Audit）`（`classification-audit.json`），未达门槛标为 `exploratory`。
   - **完成判据**：`analysis-results.json` 含完整 `computation_trace`（Standard/Deep 同步产出 `dataset-manifest.json` 与 `source-index.json`；启用文本分类时附 `classification-audit.json`）。
4. **判断合成与单源报告设计**：按 [references/judgment-synthesis.md](references/judgment-synthesis.md) 落实五步判断合成与`行动建议分级（action_status）`，写出统一 `report-spec.json`，用 `{{metric:*}}` 绑定标量、`data_ref` 绑定图表序列，按 22 图型选型配三步读图指引。
   - **完成判据**：`quanti.mjs check <dir> --stage preflight` 退出码为 `0`。
5. **`单源编译（Single-source render）`、终检与`看图核对数据`**：依次运行 `quanti.mjs render <dir>` → `quanti.mjs check <dir> --stage final`（自动写出并登记 `verified_analysis`；Quick 档需交接下游时加 `--register-handoff --provenance <level>`）→ `quanti.mjs visual-smoke <dir>`；完成一次`看图核对数据`确认图形长度/斜率/尺度与标题和数据逐点一致，直接打开 `analysis-report.html` 交付。
   - **完成判据**：`quanti.mjs check <dir> --stage final` 与 `visual-smoke` 退出码均为 `0`，且`看图核对数据`无视觉与数值偏差。

## 按需调用

### 核心参考与阶段指引

| 当前分支 / 场景 | 参考资料 / 动作 |
|---|---|
| 阶段 1–4 完整操作细则（方案确认、清洗计算、报告组装、编译与批注回写） | 读 [references/stages.md](references/stages.md) |
| 评估数据可行性、构建 Relation Map 与筛选`候选视图（planned_views）` | 读 [references/relation-discovery.md](references/relation-discovery.md) |
| 问卷与调研数据的覆盖、抽样、加权与 TSE 质量门禁 | 读 [references/survey-quality-gate.md](references/survey-quality-gate.md) |
| 区分事实/解释/假设/建议与检查因果识别边界 | 读 [references/evidence-and-causality.md](references/evidence-and-causality.md) |
| 五步判断合成、`行动建议分级（action_status）`与判断句编辑 | 读 [references/judgment-synthesis.md](references/judgment-synthesis.md) |
| 22 种出版级图表选型、FT/Economist 视觉领词与 `data_ref` 契约 | 读 [references/chart-selection.md](references/chart-selection.md) |
| 5 套零重依赖稳健统计 Python 模板（IQR、分组、Bootstrap、漏斗、回归） | 查 [references/stats-templates/README.md](references/stats-templates/README.md) |
| 按业务问题匹配决策配方（Brand Funnel / Tracking / TAM / RFM 等）与方法成熟度 | 查 [methods/decision-recipe-registry.md](methods/decision-recipe-registry.md) · [methods/method-registry.md](methods/method-registry.md) |
| 小红书商业笔记、达人与投放导出数据（仅匹配平台时加载） | 读 [references/domain-packs/xhs-commercial.md](references/domain-packs/xhs-commercial.md) |
| Consumer Journey 内容任务分层（仅匹配任务时加载） | 读 [references/domain-packs/content-journey.md](references/domain-packs/content-journey.md) |
| 领域词表与全量回归测试 | 查 [GLOSSARY.md](GLOSSARY.md) · 执行 `node evals/run.mjs` |

### 9 类分析方法剧本（按路由单开 1 个主 Playbook）

| 分析问题 / 触发分支 | Playbook |
|---|---|
| 横截面规模、分布、构成与分组对比 | [playbooks/descriptive-comparative.md](playbooks/descriptive-comparative.md) |
| 笔记、达人、图文与投放互动表现拆解 | [playbooks/content-performance.md](playbooks/content-performance.md) |
| 封闭标签分类、人群/内容分层与两轮行级抽样复核 | [playbooks/segmentation-classification.md](playbooks/segmentation-classification.md) |
| 连续时间趋势、周期规律与节点波动拆解 | [playbooks/time-series.md](playbooks/time-series.md) |
| 概率样本推及总体、效应量置信区间与假设检验 | [playbooks/statistical-inference.md](playbooks/statistical-inference.md) |
| 结果指标差异归因拆解与候选驱动优先级排序 | [playbooks/driver-diagnostics.md](playbooks/driver-diagnostics.md) |
| 多阶段转化漏斗与同期群（Cohort）留存分析 | [playbooks/cohort-funnel.md](playbooks/cohort-funnel.md) |
| 随机 A/B 实验或准实验增量与因果识别评估 | [playbooks/experimentation-causal.md](playbooks/experimentation-causal.md) |
| 未来容量、资源预算与条件情景区间推演 | [playbooks/forecasting-scenario.md](playbooks/forecasting-scenario.md) |
