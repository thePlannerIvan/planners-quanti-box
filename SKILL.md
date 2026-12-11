---
name: planners-quanti-box
description: 定量决策分析工具箱，面向 CSV/Excel/JSON 与分析底表：先体检数据并确认方案，执行对比、时序、分布、驱动、漏斗或实验分析，单源生成 Markdown 与离线 HTML 报告。
---

# Planners Quanti Box

> 来源：阿祖不看 TVC · [demyth.info](https://demyth.info) · `Lawyif@163.com`。保留 Skill 的来源识别；最终客户交付物的署名按项目约定处理。

术语见 [GLOSSARY.md](GLOSSARY.md)。本 Skill 以**可计算量**为证据单位；深度原音归纳与开放题语义分析归 `planners-quali-box`。混合研究以统一`记录标识（record_id）`主键的不可变`分析底表（Analysis Dataset）`（`analysis-dataset.jsonl`，兼容存量 `coded-corpus.jsonl`）与已登记 `evidence_id` 跨箱衔接。

## 目标与判据（OKR）

- **目标（Objective）**：把结构化业务数据与上游`分析底表（Analysis Dataset）`转化为可复算、有反证与边界、经`单源编译（Single-source render）`交付一致离线 HTML 与完整 Markdown 的定量决策判断。
- **可观察判据（Key Results）**：
  - **体检先行与纯对话`方案确认（Plan Sign-off）`**：先过`数据可行性检查（Fail-fast viability check）`，命中致命缺口即停并给出补数清单；经用户明确批准后再进入清洗与计算。
  - **溯源闭环与可继承交接**：原始数据只读留痕（脏导出经`修复溯源（Repaired Lineage）`保留原件为 `source`），计算结果脚本直出并绑定`计算轨迹（computation_trace）`，落实`事实与判断分离（Fact vs. Judgment Separation）`并通过`门禁（Gate）`，登记`可继承的分析结果（verified_analysis）`。
  - **克制出版呈现与目检放行**：一次编译 100% 全展开 Markdown 与瑞士纸白`渐进折叠（Progressive Disclosure）`离线 HTML（含`克制出版图表语法（Restrained Editorial Chart Craft）`、左侧轻量纸白目录与防遮挡水印），经视觉烟测与一次`看图核对数据`确认无误后直接打开 HTML 交付。

## 工具（Tools）

`<Q>` 为本 Skill 根目录；主 CLI 为 `node "<Q>/scripts/quanti.mjs"`，各子命令参数权威以 `--help` 为准：

| 命令 | 用途与输入 | 调用时机（Seam） | 结果消费 |
|---|---|---|---|
| `quanti.mjs inspect <文件...>` | `数据体检`（中文量级/百分比尺度/日期/布尔/多 Sheet Excel）与`数据可行性检查（Fail-fast viability check）` | 步骤 1 盘点原始数据 | 读 `data-profile.json` 的 `viability` 与字段类型，供方案确认展示 |
| `quanti.mjs normalize <文件...>` | 类型与单位清洗、统一 `record_id` 主键、按 `--dedup-policy` 去重、跨表连接检查、可选 `repaired_from` `修复溯源（Repaired Lineage）`、上游`分析底表`导入与批量`来源台账（Source Index）`登记 | 步骤 3（Standard/Deep 方案确认后） | 后续计算只读规范化表与 `dataset-manifest.json` |
| `quanti.mjs compute --script <脚本> --run-dir <目录>` | 执行 Python/Node 分析脚本直出 `analysis-results.json`，可选经 `QUANTI_DERIVED_OUT` 瘦写出并合并行级衍生列至不可变 `enriched-dataset.jsonl`（详规见 [references/stages.md](references/stages.md) 与 `--help`）；加 `--verify` 校核哈希绑定 | 步骤 3 计算与复现验真 | 报告引用 `results` 标量/序列；富化`分析底表`随 `verified_analysis` 交接下游 |
| `quanti.mjs check <目录> --stage <design\|preflight\|final>` | 统一`门禁（Gate）`：校验方案、`fatal` 处理、来源与 `repaired_from` 溯源、`judgment_id` 短题锚定、数字绑定（放行 `2K/4K/3D` 等非度量规格词）、因果边界与分类复核；`final` 自动登记 `verified_analysis` | 步骤 2、4、5 关口 | 退出码 `0` 放行下一步或交付；按 `errors` 一次性修清 |
| `quanti.mjs render <目录>` | `单源编译（Single-source render）`瑞士纸白`渐进折叠（Progressive Disclosure）`离线 HTML（22 种 1:1 `696px` 内联 SVG、左侧轻目录、图脚导出轻链与去重折叠原音）与 100% 全展开 Markdown | 步骤 5（`preflight` 通过后） | 交付 `analysis-report.html` 与 `analysis-report.md` |
| `quanti.mjs visual-smoke <目录>` | 单次无头 Chromium 验 1440px 纸白首屏与左侧轻目录、390px 移动端、打印视口、`<=696px` 图板零拉伸、标注零穿字与水印零重叠（支持 `--per-chart`） | 步骤 5（`final` 校验通过后） | 看图完成一次`看图核对数据`，确认无误后直接打开 HTML |

## 执行路线（Playbook）

### 入口分流与中途重入（Mid-stream resumption）

- **全新原始表格起手** → 按主线步骤 1–5 顺序推进，依复杂度选 `Quick`（单表低风险描述对比）/ `Standard`（多维跨表规范化）/ `Deep`（分类、推断、驱动、因果或预测）。
- **已有规范化数据包或上游`分析底表（Analysis Dataset）`（`analysis-dataset.jsonl`，兼容存量 `coded-corpus.jsonl`）** → 直接从步骤 3 续接建模与计算；引用定性原音时核对公共 `source-index.json` 中已登记的 `evidence_id`。
- **已有 `analysis-results.json` / `report-spec.json` 需增改，或交付后收到外部 `open-artifact` `网页批注（Artifact Annotation）`** → 回写 `report-spec.json`（或上游脚本与规格），从步骤 4–5 重新过检与编译，保持 HTML 与 Markdown 严格同源。

### 五步执行主线（详规见 [references/stages.md](references/stages.md)）

1. **`数据体检`与`数据可行性检查（Fail-fast viability check）`**：运行 `quanti.mjs inspect`，按 [references/relation-discovery.md](references/relation-discovery.md) 评估数据能力与关系映射（问卷/调研数据同步读 [references/survey-quality-gate.md](references/survey-quality-gate.md)）；命中 `fatal` 立即停在方案确认前并给出补数清单，仅当用户明确批准独立探索分叉时继续。
   - **完成判据**：产出 `data-profile.json` 并明确 `viability.status`（命中 `fatal` 时附补数清单并停止进入计算）。
2. **纯对话`方案确认（Plan Sign-off）`**：对照 [methods/decision-recipe-registry.md](methods/decision-recipe-registry.md) 与 [methods/method-registry.md](methods/method-registry.md) 单开主 Playbook，按 [references/stages.md](references/stages.md) 用自然语言展示数据能力、推荐方法、`候选视图（planned_views）`、口径与边界，**暂停等待用户明确批准**；批准后写轻量 `plan.json`（含一句话 `confirmation_scope`）。
   - **完成判据**：用户明确批准方案，且 `quanti.mjs check <dir> --stage design` 退出码为 `0`。
3. **规范清洗与可复现计算**：Standard/Deep 先跑 `quanti.mjs normalize`（统一 `record_id` 主键、落实已确认 `dedup_policy`、逐文件 `provenance`，脏导出需清洗时在 `--inputs-config` 声明 `repaired_from` `修复溯源（Repaired Lineage）`，跨箱接力用 `--from-quali-analysis`）；复用 `references/stats-templates/` 或项目脚本经 `quanti.mjs compute` 直出 `analysis-results.json`（需向定性箱交接行级分群或异常标记时按 [references/stages.md](references/stages.md) 同步回写富化`分析底表（Analysis Dataset）`），再跑 `quanti.mjs compute --verify --run-dir <dir>` 校核哈希绑定；启用封闭文本分类时同步完成两轮`行级抽样复核（Row-Level Sampling Audit）`（未达门槛标为 `exploratory`）。
   - **完成判据**：`quanti.mjs compute --verify --run-dir <dir>` 退出码为 `0`（Standard/Deep 同步产出 `dataset-manifest.json` 与 `source-index.json`；启用行级回写时富化快照过检，启用文本分类时附 `classification-audit.json`）。
4. **判断合成与单源报告设计**：按 [references/judgment-synthesis.md](references/judgment-synthesis.md) 与 [references/chart-selection.md](references/chart-selection.md) 落实五步判断合成与`行动建议分级（action_status）`，写出统一 `report-spec.json`：首屏与分节采用锚定 `judgment_id` 的观察性短题（建议 ≤22 字，严守 `causal_overclaim` 边界），标量用 `{{metric:*}}` 绑定，图表用 `data_ref` 绑定序列并按需配 1 行精简导读（自明图可省略）。
   - **完成判据**：`quanti.mjs check <dir> --stage preflight` 退出码为 `0`。
5. **`单源编译（Single-source render）`、终检与`看图核对数据`**：依次运行 `quanti.mjs render <dir>` → `quanti.mjs check <dir> --stage final`（Quick 档需交接下游时加 `--register-handoff`，默认以 `source` 补齐台账并签发 `verified_derived`）→ `quanti.mjs visual-smoke <dir>`（多图报告加 `--per-chart`）；对照截图完成一次`看图核对数据`（确认图形长度/斜率/尺度、1:1 字阶、左侧轻目录与标题和数据逐点一致），直接打开 `analysis-report.html` 交付。
   - **完成判据**：`quanti.mjs check <dir> --stage final` 与 `visual-smoke` 退出码均为 `0`，且`看图核对数据`无视觉与数值偏差。

## 按需调用

### 核心参考与阶段指引

| 当前分支 / 场景 | 参考资料 / 动作 |
|---|---|
| 步骤 1–5 完整操作细则（体检、方案确认、`repaired_from`、跨箱`分析底表`接力、编译与批注回写） | 读 [references/stages.md](references/stages.md) |
| 评估数据可行性、构建 Relation Map 与筛选`候选视图（planned_views）` | 读 [references/relation-discovery.md](references/relation-discovery.md) |
| 问卷与调研数据的覆盖、抽样、加权与 TSE 质量门禁 | 读 [references/survey-quality-gate.md](references/survey-quality-gate.md) |
| 区分事实/解释/假设/建议与检查因果识别边界 | 读 [references/evidence-and-causality.md](references/evidence-and-causality.md) |
| 五步判断合成、观察性短题纪律、`行动建议分级（action_status）`与判断句编辑 | 读 [references/judgment-synthesis.md](references/judgment-synthesis.md) |
| 22 种`克制出版图表语法（Restrained Editorial Chart Craft）`（1:1 `696px`、五阶暖灰+朱红与 `data_ref` 契约） | 读 [references/chart-selection.md](references/chart-selection.md) |
| 5 套零重依赖稳健统计 Python 模板（IQR、分组、Bootstrap、漏斗、回归） | 查 [references/stats-templates/README.md](references/stats-templates/README.md) |
| 按业务问题匹配决策配方（Brand Funnel / Tracking / TAM / RFM 等）与方法成熟度 | 查 [methods/decision-recipe-registry.md](methods/decision-recipe-registry.md) · [methods/method-registry.md](methods/method-registry.md) |
| 小红书商业笔记、达人与投放导出数据（仅匹配平台时加载） | 读 [references/domain-packs/xhs-commercial.md](references/domain-packs/xhs-commercial.md) |
| Consumer Journey 内容任务分层（仅匹配任务时加载） | 读 [references/domain-packs/content-journey.md](references/domain-packs/content-journey.md) |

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
