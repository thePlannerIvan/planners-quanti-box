# 问卷调研质量门与加权卡（Survey Quality Gate & Tracking）

**加载条件**：仅当输入表为消费者问卷、量表调研、NPS 调研或品牌健康多波次追踪数据时读取；非调研数据直接跳过。

TSE（Total Survey Error）是问卷数据进入定量计算前的质量`门禁（Gate）`，并与确定性算子 [`survey_weighted.py`](../stats-templates/survey_weighted.py) 直接桥接——既守住推断边界，又保证合格数据可直接完成加权估算与波次检验。

## 一、TSE 六项前置误差审查

进入建模前逐项核对并在`方案确认（Plan Sign-off）`明示风险：

1. **覆盖（Coverage）**：抽样框与目标人群的偏离范围（如线上样本库缺失低线或高龄人群）。
2. **抽样（Sampling）**：随机概率抽样、分层配额抽样还是便利样本；独立抽样单位与集群结构。
3. **无应答（Non-response）**：拒访/中途退出人群与完访人群的系统性差异。
4. **测量（Measurement）**：题干诱导、量表端点（5 分/7 分/11 分制）、题目顺序与访问模式差异。
5. **处理（Processing）**：极速作答、直线勾选（Straight-lining）、缺失与编码清洗规则。
6. **加权（Weighting）**：权重来源、目标边际分布、极端权重截断比例与设计效应（DEFF）。

## 二、分析路由：何时加权推断 vs 何时样本内描述

| 调研数据条件 | 允许执行的分析路径 | 强制边界与声明 |
| --- | --- | --- |
| **具备概率/明确配额设计与已核实权重列** | 经`方案确认（Plan Sign-off）`确认权重口径后，调用 [`survey_weighted.py`](../stats-templates/survey_weighted.py) 指定权重列计算加权估计、Kish 有效样本量、DEFF 与跨波次/分群显著性 | 同步报告原始 $N$、Kish $n_{\text{eff}}$ 与 DEFF；不得忽略覆盖与无应答误差 |
| **具备可说明抽样框但无外部权重列** | 调用 [`survey_weighted.py`](../stats-templates/survey_weighted.py)（等权模式）输出 Top-2-Box Wilson CI、多项式方差 NPS 95% CI 与波次对比 | 明确标示“未加权样本估计”，说明与目标总体结构的潜在偏差 |
| **便利样本或完全缺失抽样/加权说明** | 仅做样本内分布与子群描述，禁止总体外推；涉及总体推论的判断标记 `action_status: "data-needed"` | 无经项目确认的加权方案与验证脚本时，不自行编造 raking 权重 |

## 三、直连 `survey_weighted.py` 的四条统计准则

统一经 `quanti.mjs compute` 调用 [`survey_weighted.py`](../stats-templates/survey_weighted.py)（全部选项与默认值见 `python3 references/stats-templates/survey_weighted.py --help` 及 [stats-templates/README.md](../stats-templates/README.md)）：

1. **Kish 有效样本量与设计效应（DEFF）**：算子自动计算 $n_{\text{eff}} = (\sum w_i)^2 / \sum w_i^2$ 与 $\text{DEFF} = N / n_{\text{eff}}$，并在任一总体或子群低于项目设定的有效基数门槛时触发低有效基数预警；低有效基数格点禁止下确定性排名结论，严禁在未报告 DEFF 时套用简单随机抽样标准误。
2. **精确多项式方差 NPS 置信区间**：NPS（推荐者 $p_+$ 减贬损者 $p_-$）是三分类线性组合而非单二项比例，其方差为 $(p_+ + p_- - (p_+ - p_-)^2) / n_{\text{eff}}$；使用算子 NPS 模式获取正确点估计与 95% CI。
3. **Top-2-Box、比例与加权均值有效基数区间**：算子对比例与 Top-2-Box 输出基于 $n_{\text{eff}}$ 的 Wilson 95% 置信区间，对连续量表均值输出有效基数 Welch-$t$ / Student-$t$ 置信区间。
4. **跨波次 / 跨分群追踪显著性与多重校正**：按波次或分群列分组时自动执行加权两两显著性检验，并输出 **Benjamini-Hochberg FDR** 与 **Holm-Bonferroni** 校正 $p$ 值；波次间口径、题目或样本框发生变化时不得直接宣称真实品牌变动，无因果识别设计时不得将波次上升写成投放因果效果。

## 四、诚实底线

- 综合有效基数、DEFF、测量与覆盖误差评估调研可信度，不套用单一“样本量满 300 即可信”的静态门槛。
- 加权只能调整已有子群的边际比例，绝不能制造原样本中根本未覆盖人群的信息。
