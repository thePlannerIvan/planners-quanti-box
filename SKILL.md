---
name: planners-quanti-box
description: 通用定量决策分析与出版级离线报告 Skill。适用于结构化表格（CSV、TSV、Excel、JSON/JSONL 及定性 coded-corpus.jsonl）的描述对比、时序、分布、构成、驱动、漏斗、推断、实验与情景分析；支持新数据起手、中途重入或交付后批注回写重编。证据单位是可计算量，不用于以原音语义归纳为主的定性分析（归 `planners-quali-box`）。
---

# Planners Quanti Box

> 来源：阿祖不看 TVC · [demyth.info](https://demyth.info) · `Lawyif@163.com`。保留 Skill 的来源识别；最终客户交付物的署名按项目约定处理。

术语见 [GLOSSARY.md](GLOSSARY.md)。证据单位是**可计算量**；深度原音归纳与开放题语义分析归 `planners-quali-box`，本箱可原生消费其输出的 `coded-corpus.jsonl` 并在证据卡合法引用已登记的 `evidence_id`。

## 目标与判据（OKR）

- **目标（Objective）**：把结构化业务数据转化为可复算、有反证与边界、图表与正文单源同构的定量决策判断（离线 HTML + 完整 Markdown）。
- **可观察判据（Key Results）**：
  - **CP0 纯对话确认 + 可用性熔断**：先体检再推荐方法，命中 `fatal`（零变异结果/无对照分组）即停并给补数清单；用户明确批准后写轻量 `plan.json`（含 `metric_contracts`、`planned_views[]`、`dedup_policy` 与一句话 `confirmation_scope`），通过 `quanti.mjs check <dir> --stage design`。
  - **四件核心产物全闭环**：`source-index.json`（Standard/Deep 必选，`source-index/2.1.0`，严禁 `summary` 来源进入计算）、`dataset-manifest.json`、`analysis-results.json`（脚本直出并锁死 `computation_trace` 哈希）、统一 `report-spec.json`（显式分离 `facts[]` 与 `judgments[]`，全量渲染业务解读、决策改变、反证、局限与四级 `action_status`），通过 `quanti.mjs check <dir> --stage final` 并自动登记 `verified_analysis` 供下游提案与逐页核查承接。
  - **出版级 22 图单源交付**：一次编译内容同源的 `analysis-report.html`（含 `<meta name="artifact-version">` 与标准水印）与带完整数据表的 `analysis-report.md`，通过 `visual-smoke` 与一次视觉事实核查后直接打开 HTML。

## 工具（Tools）

`<Q>` 为本 Skill 根目录；唯一深模块 CLI 为 `node "<Q>/scripts/quanti.mjs"`，所有子命令以 `--help` 为参数权威：

| 命令 | 用途与输入 | 调用时机（Seam） | 结果消费 |
|---|---|---|---|
| `quanti.mjs inspect <文件...>` | 脏数据强体检（中文量级/百分比尺度/日期/布尔/多 Sheet Excel）与证据可用性熔断 | Stage 1 盘点原始数据 | 读 `data-profile.json` 的 `viability` 与字段类型，供 CP0 方案展示 |
| `quanti.mjs normalize <文件...>` | 显式类型与单位清洗、按 `--dedup-policy` 去重、多表连接检查与批量 `source-index/2.1.0` 登记 | Standard/Deep 通过 CP0 后 | 后续计算只读规范化表与 `dataset-manifest.json` |
| `quanti.mjs compute --script <脚本> --run-dir <目录>` | 执行 Python/Node 分析脚本直出 `analysis-results.json` 并锁死 `computation_trace`（支持 `--verify`） | 计算与稳健性挑战阶段 | 报告只引用 `results` 中的 scalar/series ID，禁止手抄裸数 |
| `quanti.mjs check <目录> --stage <design\|preflight\|final>` | 唯一硬门禁：拦截 `fatal` 绕过、`summary` 来源、裸数字、因果越界、未复核分类；`final` 自动登记 `verified_analysis` | CP0 后、渲染前、交付前 | 退出码 `0` 方可进入下一步或交付；按 `errors` 一次性修清 |
| `quanti.mjs render <目录>` | 单源编译离线 HTML（22 种内联 SVG 图表）与完整 Markdown 报告 | `preflight` 通过后 | 交付 `analysis-report.html` 与 `analysis-report.md` |
| `quanti.mjs visual-smoke <目录>` | 单次无头 Chromium 验 1440px / 390px / 打印视口溢出、裁切与截图 | `final` 校验通过后 | 看图完成一次视觉事实核查，确认无硬伤后直接打开 HTML |

## 执行路线（Playbook）

### 入口分流与中途重入（Mid-stream resumption）

- **全新原始表格起手** → 按下方主线步骤 1–5 顺序推进，依复杂度选 `Quick`（单表低风险描述对比）/ `Standard`（多维跨表规范化）/ `Deep`（分类、推断、驱动、因果或预测）。
- **已有规范化数据包或定性 `coded-corpus.jsonl`** → 直接从步骤 3 续接建模与计算；引用定性原音时核对公共 `source-index.json` 中的已登记 `evidence_id`。
- **已有 `analysis-results.json` / `report-spec.json` 增补图表、微调口径，或收到交付后外部 `open-artifact` 空间批注** → 回写 `report-spec.json`（或上游账本），从步骤 4–5 重新过检与编译，保持 HTML 与 Markdown 严格同源（绝不直接热修成品 HTML）。

### 主线步骤

1. **强体检与可用性熔断**：运行 `quanti.mjs inspect`，识别观察单位、采样机制、中文字段量级与业务语境；命中 `fatal` 立即停在 CP0 给出补数清单，仅当用户明确批准独立探索分叉时方可继续。
2. **CP0 对话方案确认**：按 [阶段 1 细则](stages/01-cp0-and-design.md) 用自然语言展示数据能力、推荐方法、拟检关系视图、步骤与边界，**暂停等待用户明确批准**；批准后写 `plan.json` 并用一句话记录确认范围。
   - **完成判据**：`quanti.mjs check <dir> --stage design` 退出码为 `0`。
3. **规范清洗与可复现计算**：Standard/Deep 先跑 `quanti.mjs normalize`（严守已确认 `dedup_policy` 与逐文件 `provenance`）；编写分析脚本（可复用 `references/stats-templates/`）经 `quanti.mjs compute` 产出 `analysis-results.json`；若启用文本分类，同步完成两轮行级抽样复核（`classification-audit.json`），未过门槛强制锁定 `exploratory`。
4. **五步判断合成与单源报告设计**：按五步决策链（事实→业务解读→决策改变→反证与局限→四级 `action_status`）写出统一 `report-spec.json`，剔除营销包装词，用 `{{metric:*}}` 绑定标量、`data_ref` 绑定图表序列，按 22 图表选型写明三步读图指引。
   - **完成判据**：`quanti.mjs check <dir> --stage preflight` 退出码为 `0`。
5. **单源编译、终检与一次视觉事实核查**：依次执行 `quanti.mjs render <dir>` → `quanti.mjs check <dir> --stage final`（自动写出 `verified-analysis.json` 并登记回 `source-index.json`；Quick 档需交接下游时加 `--register-handoff --provenance <level>`）→ `quanti.mjs visual-smoke <dir>`；做一次视觉事实核查确认图形长度/斜率/尺度与标题和数据逐点一致，随后直接打开 `analysis-report.html`。

## 按需调用

| 当前分支 / 场景 | 参考资料 / 动作 |
|---|---|
| 阶段细则：CP0 界面与熔断 / 清洗与计算 / 五步判断与规格 / 渲染与视觉核查 | 读 [stages/01-cp0-and-design.md](stages/01-cp0-and-design.md)、[stages/02-prepare-and-compute.md](stages/02-prepare-and-compute.md)、[stages/03-judgment-and-report-spec.md](stages/03-judgment-and-report-spec.md)、[stages/04-render-and-visual-check.md](stages/04-render-and-visual-check.md) |
| 22 种出版级图表选型、FT/Economist 五领词与 `data_ref` 结构 | 读 [references/chart-selection.md](references/chart-selection.md) |
| 5 套零重依赖稳健统计 Python 模板 | 查 [references/stats-templates/README.md](references/stats-templates/README.md) |
| 方法与配方路由、关系发现、因果边界、问卷门禁与复杂反证 | 查 [methods/decision-recipe-registry.md](methods/decision-recipe-registry.md)、[methods/method-registry.md](methods/method-registry.md)、`playbooks/`、[references/relation-discovery.md](references/relation-discovery.md)、[references/evidence-and-causality.md](references/evidence-and-causality.md)、[references/survey-quality-gate.md](references/survey-quality-gate.md)、[references/judgment-synthesis.md](references/judgment-synthesis.md) |
| 仅当数据满足小红书商业内容条件时 | 读 [references/domain-packs/xhs-commercial.md](references/domain-packs/xhs-commercial.md) |
| 仅当任务为 Consumer Journey 内容分层时 | 读 [references/domain-packs/content-journey.md](references/domain-packs/content-journey.md) |
| 术语边界与禁用同义词 | 查 [GLOSSARY.md](GLOSSARY.md) |
| 修改本 Skill 后跑全量回归（含 `scripts/test_no_review_surface.mjs` 防内置桥守卫） | 执行 `node evals/run.mjs` |
