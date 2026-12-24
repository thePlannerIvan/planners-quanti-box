# <img src="assets/planners-quanti-box.svg" width="32" height="32" alt="" /> Planners Quanti Box

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-2563eb)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-339933)](https://nodejs.org)

**把 CSV、Excel、TSV、JSON 等业务数据变成可复算、能解释、不乱编因果的定量决策报告。**

> [Planner’s Desk](https://demyth.info/skills/) · 作者：阿祖不看 TVC（小红书同名）· [demyth.info](https://demyth.info) · [Lawyif@163.com](mailto:Lawyif@163.com)

---

<p align="center">
  <a href="https://demyth.info/skills/#planners-quanti-box" title="点击观看 1080p 有声完整产品演示">
    <img src="https://demyth.info/skills/media/planners-quanti-box-preview-v1.webp?v=2" alt="Planners Quanti Box 产品交互演示：你的数据分析，不再需要 Excel" width="100%" />
  </a>
</p>

<p align="center">
  <em>你的数据分析，不再需要 Excel：从原始数据表，直达出版级洞察图表 · <a href="https://demyth.info/skills/#planners-quanti-box">观看 1080p 有声完整演示 ↗</a></em>
</p>

## 一句话看懂：它帮你做什么

让 AI 直接“看一份 Excel 下结论”最常见两个翻车：**算错口径却画了很漂亮的图**，或者**把相关性、便利抽样硬写成确定因果**。

**Planners Quanti Box** 为定量分析建立四道质量`门禁（Gate）`——先做`数据体检`与`数据可行性检查（Fail-fast viability check）`，**请你确认方案再跑数**，把计算数值、客观事实与业务判断拆开落盘，最后经`单源编译（Single-source render）`产出能回到原始数据行验证的报告：

```text
你的结构化数据（CSV / TSV / XLSX / JSON）或上游分析底表（analysis-dataset.jsonl）
  → 1. 数据体检与关系扫描（脏导出支持 repaired_from 修复溯源），匹配速览 / 标准 / 深度分析方法
  → 2. 暂停等你确认分析方案（先说清“算什么、绝对不承诺什么”）
  → 3. 统一 record_id 规范清洗 + 确定性计算 + 稳健性挑战 + 判断合成
  → 4. 交付：100% 全展开 Markdown + 瑞士纸白渐进折叠离线 HTML（左侧轻目录 + 22 种 1:1 696px 克制出版图表）
```

- **薄`分析罗盘（Analytical Compass）` + 9 套确定性统计算子**（不用提前死选固定模型，按「决策问题 × 数据结构」自由组合 1–N 个分析视角并直连精确算子）：

| 你想搞清楚的问题 | 可组合分析视角与确定性算子 | 统计与行为门禁边界 |
| --- | --- | --- |
| 各组体量、偏态长尾、零膨胀与效率差异 | 分布分位与零膨胀拆解（`distribution_iqr.py`）+ 分组效应量与辛普森检出（`grouped_comparison.py`） | 显式分母与低基数保护，含负值禁算份额改报净贡献 |
| GMV / 利润增减归因、头部依赖与尾部亏损回吐 | 量价结构增长桥 PVM/LMDI/Kitagawa（`bridge_decomposition.py`）+ 集中度与盈利鲸鱼曲线（`concentration_pareto.py`） | 闭合残差 $<10^{-6}$，先按实体聚合再测集中度与利润回吐 |
| 新客留存、多阶段转化漏斗、时序节奏与情景推演 | 开放漏斗检测与截止日右截尾同期群（`funnel_cohort.py`）+ 窗口敏感性与滚动回测 | 阻断 $>100\%$ 伪转化率，掩码未满期队列，短跨度仅出条件情景区间 |
| 抽样问卷加权、NPS / Top-2-Box 与多波次品牌追踪 | Kish 有效基数、DEFF、多项式方差 NPS CI 与波次 BH-FDR 检验（`survey_weighted.py`） | 低有效基数预警，便利样本不编造权重、不做总体外推 |
| 组间显著性、候选驱动排序、混合底表量化与实验增量 | 整簇自助法/BH-FDR（`bootstrap_ci_hypothesis.py`）、QR 回归/HC3/Shapley $R^2$（`regression_diagnostics.py`）、混合多标签量化（`coded_corpus_quant.py`） | 封闭文本打标须过`机会校正一致率（Cohen's κ）`与宏平均 F1 复核；因果断言须具备已通过的`因果诊断凭证` |

- **图表与正文数字绝不打架，且克制如出版物**：图表只读取计算阶段落盘的数据序列，写报告阶段不再现编数字；全套 22 种内联 SVG 采用`克制出版图表语法（Restrained Editorial Chart Craft）`（1:1 `696px` 出版栏宽、10–11.5px 实像素字阶、五阶暖建筑灰阶 + 单点克制朱红 `#AE3A28`、图脚轻灰导出文字链），配瑞士纸白`渐进折叠（Progressive Disclosure）`简报与常驻左侧轻目录，并支持与 `planners-quali-box` 以统一 `record_id` `分析底表（Analysis Dataset）`原生衔接。

---

## 什么时候选我 vs 选别的 Skill

| 你的当下需求 | 用哪个 Skill | 原因 |
| --- | --- | --- |
| 分析销售明细、问卷量表、投放报表、埋点表、财务表 | **本 Skill (`planners-quanti-box`)** | 证据单位是**可计算的行、列、数值与时间序列** |
| 分析用户访谈逐字稿、社媒正文、评论区原话、开放题 | [`planners-quali-box`](https://github.com/thePlannerIvan/planners-quali-box) | 证据单位是**文本语义**；混合问卷应把数值题与开放题拆开各出报告 |
| 一篇写好的 PPT/Word 稿件需要交叉查数字和引用是否跑偏 | [`planners-fact-check`](https://github.com/thePlannerIvan/planners-fact-check) | `fact-check` 负责上线前事实核对，不负责从零做数据建模分析 |
| 把分析发现带入商业提案主线或整理成逐页 PPT 文案 | [`planners-proposal`](https://github.com/thePlannerIvan/planners-proposal) / [`planners-bypage`](https://github.com/thePlannerIvan/planners-bypage) | 可作为独立分析入口，也可作为依据交接下游写提案 |

---

## 30 秒上手与安装

### 方式一：通用 Agent 平台（Claude Code / Codex / Antigravity / Cursor，零插件即用）

**安装提示词（直接发给你的 Agent）**：

```text
请帮我安装 planners-quanti-box Skill 及它的来源核查底座：使用 npx skills add 依次安装 https://github.com/thePlannerIvan/planners-fact-check 和 https://github.com/thePlannerIvan/planners-quanti-box。
```

或自己手动在终端运行以下两条命令（需 Node.js 20+）：

```bash
npx skills add https://github.com/thePlannerIvan/planners-fact-check --skill planners-fact-check -y
npx skills add https://github.com/thePlannerIvan/planners-quanti-box --skill planners-quanti-box -y
```

### 方式二：DSH（DeepSeek Harness 桌面端）用户

如果你使用 DeepSeek Harness（DSH），可以通过一键安装器 [Planners Form](https://github.com/thePlannerIvan/planners-form) 在设置页勾选 `planners-quanti-box`（会连带安装配套的 `planners-fact-check`）；本 Skill 的方案确认直接在对话中完成，不依赖侧栏插件，在任意平台都可开箱运行并导出离线单文件 HTML 报告。

### 装完怎么对 AI 开口？（直接复制）

把表格放进当前项目目录，在对话里直接说：

```text
用 planners-quanti-box 检查这份业务数据表：
说明适合的分析方法、拟验证的变量关系与结论边界；先等我确认方案，再做正式计算和出报告。
```

---

<details>
<summary>开发者说明：CLI、架构细节、目录结构与测试（普通用户可忽略）</summary>

### 权威接口、任务分档与方案确认（Plan Sign-off）

- **四件核心产物 + 轻量 `plan.json`**：`source-index.json`（Standard/Deep 必选，`source-index/4.0.0`，支持 `repaired_from` `修复溯源（Repaired Lineage）`与跨箱`分析底表（Analysis Dataset）`导入）→ `dataset-manifest.json`（统一 `record_id` 主键）→ `analysis-results.json`（脚本直出并绑定`计算轨迹（computation_trace）`哈希）→ 统一 `report-spec.json`（显式落实`事实与判断分离（Fact vs. Judgment Separation）`与观察性短题锚定），经`单源编译（Single-source render）`一次生成 100% 全展开 Markdown 与瑞士纸白`渐进折叠（Progressive Disclosure）`离线 HTML（22 种 1:1 `696px` 内联 SVG 图表、左侧轻目录、图脚轻链与去重折叠定性原音）。
- **任务分档**：`Quick`（单表低风险描述/比较）、`Standard`（多维跨表规范化 + `来源台账（Source Index）` + 正式 HTML）、`Deep`（分类、推断、驱动、因果或预测，加载专项门禁）。
- **`方案确认（Plan Sign-off）`**：先跑 `quanti.mjs inspect` 完成`数据体检`与`数据可行性检查（Fail-fast viability check）`，对话确认后写 `plan.json`（含一句话确认范围 `confirmation_scope`）并运行 `node scripts/quanti.mjs check <RUN_DIRECTORY> --stage design`。
- **公共模组解析（`scripts/lib/planners-modules.mjs`）**：本 Skill 仅解析并消费 `planners-fact-check`（负责 `source-index/4.0.0` 数据快照登记与`可继承的分析结果（verified_analysis）`交接），按以下顺序查找（只解析、不自动克隆）：
  1. `$PLANNERS_MODULES_HOME/planners-fact-check`
  2. 祖先目录下的平铺兄弟 `<skills-root>/planners-fact-check` 或 monorepo 分类目录
  3. `$PLANNERS_MODULES_INSTALL_DIR/planners-fact-check` 或 `~/.planners-modules/planners-fact-check`

```bash
# 查看主 CLI 与全部子命令帮助
node scripts/quanti.mjs --help

# 检查 planners-fact-check 模组解析是否就绪
node scripts/lib/planners-modules.mjs --check

# 标准校验、单源渲染与无头 Chromium 烟测
node scripts/quanti.mjs check <RUN_DIRECTORY> --stage design
node scripts/quanti.mjs check <RUN_DIRECTORY> --stage preflight
node scripts/quanti.mjs render <RUN_DIRECTORY>
node scripts/quanti.mjs check <RUN_DIRECTORY> --stage final
node scripts/quanti.mjs visual-smoke <RUN_DIRECTORY>
```

### 目录结构

```text
planners-quanti-box/
├── SKILL.md
├── GLOSSARY.md          # 领域词表与禁用同义词
├── agents/openai.yaml
├── assets/report-shell.html
├── contracts/           # data-profile / plan / dataset-manifest / analysis-results / report-spec / classification-audit
├── docs/adr/            # 架构决策记录（0001–0004）
├── evals/               # 唯一回归入口 run.mjs、fixtures 与场景评测清单
├── references/          # 分析罗盘（analytical-compass.md）、阶段细则（stages.md）、9 套统计算子、3 张避坑卡、22 图表选型与判断合成
└── scripts/             # 主 CLI (quanti.mjs) 与 lib/ (charts/inspect/normalize/compute/check/render/visual-smoke)
```

### 回归测试

```bash
node evals/run.mjs       # 唯一回归总入口（涵盖全部 17 套确定性回归测试）
```

</details>

---

## 品牌边界、开源协议与商业合作

- **许可协议**：以 [AGPL-3.0-only](LICENSE) 发布，允许商业使用；若对外提供修改版或网络服务，须按协议公开对应源码。
- **署名与商标**：请保留 [NOTICE](NOTICE) 中的作者与来源信息；Skill 内部来源识别默认不写入最终客户交付物。修改或衍生版本请标注 fork 且不得暗示官方背书，详见 [TRADEMARK.md](TRADEMARK.md)。
- **商业支持**：企业数据决策流程定制、私有部署或闭源授权，请联系 `Lawyif@163.com` 或访问 [demyth.info](https://demyth.info)，详见 [COMMERCIAL.md](COMMERCIAL.md)。

## 相关项目

- [Planners Quali Box](https://github.com/thePlannerIvan/planners-quali-box) —— 访谈、评论与文本语料的定性洞察分析
- [Planners Fact Check](https://github.com/thePlannerIvan/planners-fact-check) —— 数据快照登记与事实核查底座
- [Planners Proposal](https://github.com/thePlannerIvan/planners-proposal) —— 商业提案策略共创与提案主线（Storyline）领域协议
- [Planners Bypage](https://github.com/thePlannerIvan/planners-bypage) —— 逐页 PPT 正文展开、内容示意图与事实核查门禁

## English Summary

Planners Quanti Box turns structured spreadsheets and tables into reproducible quantitative decisions. It inspects data viability, requires explicit approval of an analysis brief before computing, prevents unwarranted causal claims, keeps results, findings, and judgments separately traceable, and renders an offline single-file HTML report.
