# Planners Quanti Box

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-2563eb)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-339933)](https://nodejs.org)

**把 CSV、Excel、TSV、JSON 等业务数据变成可复算、能解释、不乱编因果的定量决策报告。**

> 作者：阿祖不看 TVC（小红书同名）· [demyth.info](https://demyth.info) · [Lawyif@163.com](mailto:Lawyif@163.com)

---

## 一句话看懂：它帮你做什么

让 AI 直接“看一份 Excel 下结论”最常见两个翻车：**算错口径却画了很漂亮的图**，或者**把相关性、便利抽样硬写成确定因果**。

**Planners Quanti Box** 给数据分析加了四道硬护栏——先看数据能撑起哪种计算，**请你确认方案再跑数**，把计算结果、客观发现与业务判断拆开记账，最后产出能回到原始数据行验证的报告：

```text
你的结构化数据（CSV / TSV / XLSX / JSON）
  → 1. 数据体检与关系扫描，匹配 Quick / Standard / Deep 深度与分析方法
  → 2. 暂停等你确认分析设计（CP0：明确“算什么、不承诺什么”）
  → 3. 规范化计算 + 稳健性挑战 + 图表与业务判断合成
  → 交付：可复算的 Markdown 报告 + 断网可双击打开的离线 HTML 报告
```

**所属生态位（独立定量研究入口）**：可作为独立数据分析工具直接产出决策报告；如果发现需要带回商业提案，也可以作为依据交给 [Planners Proposal System](https://github.com/thePlannerIvan/Planners-Proposal-System) 或 [Planners Bypage](https://github.com/thePlannerIvan/planners-bypage)。

---

## 开箱能做哪 9 类数据分析？

你不用在提问前先选统计模型——把数据和想弄清的决策问题发给它即可，它会在以下 9 大方法族里选择最匹配的一套：

| 你想搞清楚的问题 | 对应分析方法族 | 说明与防护边界 |
| --- | --- | --- |
| 各组表现、人群分布、均值与长尾差异 | 描述与比较 | 强制显式分母，不用均值掩盖极值分布 |
| 笔记、达人、图文与互动字段拆解 | 内容表现 | 区分互动与转化，防投流/自然流量混杂 |
| 给大量样本打业务标签、做分层聚类 | 分类与分层 | 未经两轮抽样复核时自动降级为探索性判断 |
| 月度/周度趋势、节点波动与周期变化 | 时间序列 | 识别短序列、统计缺口与统计口径变更 |
| 从抽样问卷或样本数据推及总体特征 | 统计推断 | 非概率样本禁止做无条件总体外推 |
| 到底哪个因素真正推动结果指标上升或下跌 | 驱动诊断 | 排查多重共线性、代理变量与事后筛选偏差 |
| 新客留存、转化漏斗与多阶段流失定位 | 队列与漏斗 | 严守事件时间先后顺序与右删失（未观察期）边界 |
| A/B 测试、促销活动或上线前后的真实增量 | 实验与因果 | 若识别假设（随机化/平行趋势等）不成立，立即停止因果措辞 |
| 按当前趋势推演未来容量或资源预算区间 | 预测与情景 | 数据跨度不足或存在结构突变时仅做条件情景推演，不给单点承诺 |

---

## 它怎样防止“算错数”和“瞎编判断”

- **先确认后计算（CP0 硬门槛）**：在跑正式分析前，先向你展示“当前数据能回答什么、打算跑哪些关系、不能回答什么”。你批准的范围会被原文写进最终报告的方法章节。
- **单向证据链，不在写报告时现编数字**：图表只读取计算阶段落盘的数据序列，报告里的每条结论都绑定对应的计算结果 ID（`analysis-results` / `findings` / `judgments`），从根源杜绝图表文字和正文数字打架。
- **按任务复杂度自动分档**：单表快速描述/对比走 **Quick**；多维跨表下钻走 **Standard**；归因、因果、分类与推演自动进入 **Deep** 并触发质量门。

---

## 什么时候选我 vs 选别的 Skill

| 你的材料类型 | 用哪个 Skill | 分界铁律（只看证据单位） |
| --- | --- | --- |
| 销售明细、问卷量表、投放报表、埋点表、财务表 | **本 Skill (`planners-quanti-box`)** | 证据单位是**可计算的行、列、数值与时间序列** |
| 用户访谈逐字稿、社媒正文、评论区原话、开放题 | [`planners-quali-box`](https://github.com/thePlannerIvan/planners-quali-box) | 证据单位是**文本语义**；混合问卷应把数值题与开放题拆开各出报告 |
| 一篇写好的 PPT/Word 稿件需要交叉查数字和引用是否跑偏 | [`planners-fact-check`](https://github.com/thePlannerIvan/planners-fact-check) | `fact-check` 负责上线前事实核对，不负责从零做数据建模分析 |

---

## 快速开始与安装

### 1. DSH 用户（推荐）

通过 [Planners Form](https://github.com/thePlannerIvan/planners-form) 在 DSH 设置里勾选 `planners-quanti-box` 一键安装。

### 2. Codex / Claude Code 用户

```bash
npx skills add https://github.com/thePlannerIvan/planners-quanti-box --skill planners-quanti-box
```

或克隆到本地 Skill 目录：

```bash
git clone https://github.com/thePlannerIvan/planners-quanti-box.git ~/.codex/skills/planners-quanti-box
# 或
git clone https://github.com/thePlannerIvan/planners-quanti-box.git ~/.claude/skills/planners-quanti-box
```

### 3. 直接开始提问

把表格放进项目目录，在对话里直接说：

```text
使用 $planners-quanti-box 检查这份业务表：
说明适合的分析方法、拟验证的变量关系与结论边界；先等我确认方案，再做正式计算和出报告。
```

### 运行时依赖（缺了会自动处理）

- **环境要求**：Node.js 20+。**不依赖 DSH**，可在任意终端 / Agent 运行时使用；CP0 确认直接在对话中完成，不调用侧栏审阅插件。
- **自动按需加载的公共模组**（首次运行时若本地没有会自动拉取至 `~/.planners-modules/`）：
  - [`planners-source-index`](https://github.com/thePlannerIvan/planners-source-index) —— 数据源快照哈希与覆盖盲区登记
  - [`planners-report-kit`](https://github.com/thePlannerIvan/planners-report-kit) —— 离线单文件 HTML 报告装配与交付门禁

---

<details>
<summary>开发者说明：环境变量、目录结构与自检命令（普通用户可忽略）</summary>

### 公共模组解析顺序与环境变量

适配器（`scripts/lib/planners-modules.mjs`）仅解析本 Skill 实际使用的 `planners-source-index` 与 `planners-report-kit`，按以下顺序本地优先查找：

1. `$PLANNERS_MODULES_HOME/<模组名>`
2. 本 Skill 的兄弟目录 `<skills-root>/<模组名>`
3. monorepo 目录 `02-skills-library/00-system/<模组名>`
4. 用户级安装根（`$PLANNERS_MODULES_INSTALL_DIR` → `$PLANNERS_MODULES_HOME` → 默认 `~/.planners-modules/<模组名>`）

前三条未命中时自动 `git clone --depth 1` 至第 4 条（库外用户目录）。如需禁用联网自动拉取（只报错不安装）：

```bash
PLANNERS_NO_AUTO_INSTALL=1 node scripts/lib/planners-modules.mjs --check
```

| 环境变量 | 作用 |
| --- | --- |
| `PLANNERS_MODULES_HOME` | 指定已有模组根目录（也兼作默认安装落点） |
| `PLANNERS_MODULES_INSTALL_DIR` | 仅指定自动安装的目标根目录 |
| `PLANNERS_MODULES_REF` | 指定要锁定的 tag 或分支 |
| `PLANNERS_NO_AUTO_INSTALL=1` | 只报缺项并打印手动安装命令 |

### 开发与自检

```bash
node scripts/validate_skill.mjs             # 结构与陈旧引用检查
node scripts/test_contracts.mjs
node scripts/test_report_pipeline.mjs
node scripts/test_chart_types.mjs
node scripts/test_no_review_surface.mjs     # 校验「CP0 留在对话、禁止调用 planners-review-core」
node scripts/lib/planners-modules-install.test.mjs
```

### 目录结构

```text
planners-quanti-box/
├── SKILL.md
├── agents/openai.yaml
├── assets/report-shell.html
├── contracts/           # data-profile / execution-brief / results / findings / judgments 契约
├── evals/               # 回归测试、中英文配对评估清单
├── methods/             # 方法注册表、决策配方与经验注册表
├── playbooks/           # 9 个分析方法族的执行手册
├── references/          # 图表选型、因果证据门、问卷质量门与判断语言
├── scripts/             # 数据体检与规范化、报告装配与校验
└── stages/              # 00–07 分阶段工作流
```

</details>

---

## 品牌边界、开源协议与商业合作

- **许可协议**：以 [AGPL-3.0-only](LICENSE) 开源发布，允许商业使用；若对外提供修改版或网络服务，须按协议公开对应源码。
- **署名与商标**：请保留 [NOTICE](NOTICE) 中的作者与来源信息；Skill 内部来源识别默认不写入最终客户交付物。修改或衍生版本请标注 fork 且不得暗示官方背书，详见 [TRADEMARK.md](TRADEMARK.md)。
- **商业支持**：企业数据决策流程定制、私有部署或闭源授权，请联系 `Lawyif@163.com` 或访问 [demyth.info](https://demyth.info)，详见 [COMMERCIAL.md](COMMERCIAL.md)。

## 相关项目

- [Planners Quali Box](https://github.com/thePlannerIvan/planners-quali-box) —— 访谈、评论与文本语料的定性洞察分析
- [Planners Source Index](https://github.com/thePlannerIvan/planners-source-index) —— 数据快照登记与覆盖盲区账本
- [Planners Report Kit](https://github.com/thePlannerIvan/planners-report-kit) —— 单文件离线 HTML 报告装配引擎

## English summary

Planners Quanti Box turns structured spreadsheets and tables into reproducible quantitative decisions. It inspects data viability, requires explicit approval of an analysis brief before computing, prevents unwarranted causal claims, keeps results/findings/judgments separately traceable, and renders an offline single-file HTML report.
