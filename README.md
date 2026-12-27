[Planner’s Desk 总览](https://github.com/thePlannerIvan)　/　核心工作流 · 研究

# <img src="assets/planners-quanti-box.svg" width="32" alt="" /> Quanti Box

把数据表和想研究的问题交给 Quanti Box。它会先检查数据，和你确认分析范围，再生成图表和报告。读到一个比例时，你可以查到分母取了哪些样本，回到原表复算。

[![Quanti Box · 分析表格，核对每张图的统计口径。](https://demyth.info/skills/media/desk/planners-quanti-box.webp)](https://demyth.info/skills/#planners-quanti-box)

<details>
<summary>English · First example</summary>

Give Quanti Box a spreadsheet and a research question. It checks the data and confirms the scope with you before producing charts and a report. You can trace a percentage back to the rows used to calculate it.

> Use planners-quanti-box. Read notes.csv and check for duplicate month and channel pairs. After I confirm, chart both channels and calculate B’s share of posts, excluding interactions.

</details>

[Planner’s Desk](https://demyth.info/skills/) · 阿祖不看 TVC · [AGPL-3.0](LICENSE)

## 安装

在项目文件夹里，把下面这段话发给有终端权限的 AI 助手。

> 请在当前项目安装 planners-fact-check、planners-quanti-box。从 github.com/thePlannerIvan 下的同名仓库逐个用 npx skills add 安装。请使用 Node.js 20+ 和 Fact Check。CSV 可直接读取，Excel 另需 Python 与 openpyxl（xlsx）或 xlrd（xls）。 请检查依赖和工具能否运行，再告诉我怎样打开结果。

使用 DeepSeek Harness 时，可在 [Planners Form](https://github.com/thePlannerIvan/planners-form) 勾选 planners-fact-check、planners-quanti-box。本机运行环境仍需单独准备。

<details>
<summary>手动安装（macOS / Linux，项目根目录）</summary>

请使用 Node.js 20+ 和 Fact Check。CSV 可直接读取，Excel 另需 Python 与 openpyxl（xlsx）或 xlrd（xls）。

```bash
npx skills add https://github.com/thePlannerIvan/planners-fact-check --skill planners-fact-check -y
npx skills add https://github.com/thePlannerIvan/planners-quanti-box --skill planners-quanti-box -y
```

</details>

## 第一次使用

> 用 $planners-quanti-box 读 notes.csv。先检查月份和渠道有没有重复，等我确认后再计算一至四月渠道 B 的笔记数占比。把两个渠道的篇数画在同一张图上，列明分母，生成离线报告。

把[示例表](examples/notes.csv)保存到项目目录。换自己的 CSV 时，每行保留月份、渠道和笔记数三列，笔记数填非负整数。如果同一渠道同月有多行，请先确认是否重复。无法读取 Excel 时，可将所需工作表另存为 UTF-8 CSV。

确认时间范围后，在浏览器打开 analysis-report.html。示例有八行，渠道 A 共 95 篇，B 共 18 篇。分母是 113 篇，18 ÷ 113 约为 15.9%。这个比例反映发文量，无法据此比较投放效果。

报告可以单独阅读。需要写提案时，将报告和原始表格一同交给 [Proposal](https://github.com/thePlannerIvan/planners-proposal)。

[技术说明](TECHNICAL.md) · [使用规则](SKILL.md)

## 品牌边界、开源协议与商业合作

- **许可协议**：以 [AGPL-3.0-only](LICENSE) 发布，允许商业使用；若对外提供修改版或网络服务，须按协议公开对应源码。
- **署名与商标**：请保留 [NOTICE](NOTICE) 中的作者与来源信息；Skill 内部来源识别默认不写入最终客户交付物。修改或衍生版本请标注 fork 且不得暗示官方背书，详见 [TRADEMARK.md](TRADEMARK.md)。
- **商业支持**：企业数据决策流程定制、私有部署或闭源授权，请联系 `Lawyif@163.com` 或访问 [demyth.info](https://demyth.info)，详见 [COMMERCIAL.md](COMMERCIAL.md)。

## 相关项目

[Quali Box](https://github.com/thePlannerIvan/planners-quali-box) · [Fact Check](https://github.com/thePlannerIvan/planners-fact-check) · [Proposal](https://github.com/thePlannerIvan/planners-proposal)
