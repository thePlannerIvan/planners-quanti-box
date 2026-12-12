# 分析罗盘（Analytical Compass）

按「**决策问题 × 数据结构**」自由组合 1–N 个分析视角并记入 `plan.json` 的 `analysis_angles[]`（同时以 `primary_method` / `secondary_methods` 概括主线方向）。

9 套`确定性统计算子（Verified Compute Operator）`总览见 [stats-templates/README.md](stats-templates/README.md)，参数与默认值一律以各脚本 `--help` 为准，统一经 `quanti.mjs compute` 执行并锁定`计算轨迹（computation_trace）`哈希；复杂业务口径可将任一算子复制到 `<run-dir>/work/compute.py` 扩展后同入口运行。

## 一、商业决策问题 → 可组合分析视角、确定性算子与核心反证

| 商业决策问题 | 推荐组合的分析视角 | 首选确定性算子（参数见各脚本 `--help`） | 核心反证与证伪检查 |
| --- | --- | --- | --- |
| **规模与构成对比**<br>各组体量、分布形态与基线偏离 | 全量偏态/零膨胀体检 + 分组规模与效率对照 | [`distribution_iqr.py`](stats-templates/distribution_iqr.py)、[`grouped_comparison.py`](stats-templates/grouped_comparison.py) | 核查分母与观察单位一致；低基数组不领跑极值差；含负值利润/净变动禁用总和份额，改报净变动贡献 |
| **变化归因与增长桥**<br>GMV / 利润 / 总互动较上期为何增减 | 量价结构桥（PVM）、$k$ 因子乘法桥（LMDI/Shapley）、率效—构成漂移（Kitagawa） | [`bridge_decomposition.py`](stats-templates/bridge_decomposition.py) | 核验因子增量之和与总变动闭合误差 $<10^{-6}$；渗透率×频次场景同步检视 Ehrenberg-Bass 双重劣势；确认结构漂移是否掩盖组内率效退化 |
| **集中度与盈利结构**<br>头部依赖、二八分布与尾部亏损回吐 | Lorenz 集中度 + 头部贡献占比 + 盈利鲸鱼曲线 | [`concentration_pareto.py`](stats-templates/concentration_pareto.py) | 区分高营收低毛利与真实利润贡献；先按实体键聚合再测集中度，避免把多行明细错算成实体数 |
| **转化漏斗与同期群留存**<br>核心流失环节与新老队列复购演进 | 分阶段转化 + 单调性检验 + 同龄期留存曲线 | [`funnel_cohort.py`](stats-templates/funnel_cohort.py) | 后阶段大于前阶段立即识别为开放漏斗、阻断 $>100\%$ 转化率与负流失率；用截止日掩码未满期右截尾格点，绝不将新队列与成熟队列混算排名 |
| **时间趋势与节点冲击**<br>日/周/月节奏、阶段演进与大促/上新节点 | 总量峰、单位效率峰与结构比率分离 + 窗口敏感性 | [`grouped_comparison.py`](stats-templates/grouped_comparison.py)、[`bridge_decomposition.py`](stats-templates/bridge_decomposition.py) + 项目时序脚本 | 核查时区、时间粒度、缺失日期、口径变更与期末部分截断；阶段用后验特征命名，无对照设计不把节点同步写成活动因果 |
| **分组显著性与效应量**<br>组间差异是否超出波动且具业务量级 | 点估计 + 参数/非参数效应量 + 区间与多重比较校正 | [`grouped_comparison.py`](stats-templates/grouped_comparison.py)、[`bootstrap_ci_hypothesis.py`](stats-templates/bootstrap_ci_hypothesis.py) | 先看效应量与业务最小有意义幅度，再看 $p$ 值；非概率或全量运营样本优先稳健性描述，不做无条件总体外推 |
| **驱动关联与共线诊断**<br>候选特征与结果共变及相对解释力排序 | 分层对照 + 稳健多元回归诊断 + 共线相对重要性 | [`regression_diagnostics.py`](stats-templates/regression_diagnostics.py) | 建模前排除结果代理与碰撞变量；剔除高 Cook 距离影响点复算敏感性；观察性回归严守非因果边界 |
| **实验与准实验因果**<br>A/B 测试、上线或干预真实增量 | 识别假设诊断前置 + ITT 效应量与置信区间 | [`bootstrap_ci_hypothesis.py`](stats-templates/bootstrap_ci_hypothesis.py)、[`regression_diagnostics.py`](stats-templates/regression_diagnostics.py) + 项目因果诊断脚本 | 必须先落盘通过的`因果诊断凭证（Causal Diagnostic Evidence）`（SRM / pretrend / balance / smd / placebo / sensitivity）至 `analysis-results.json` 并绑定 `plan.causal_diagnostics`；缺凭证强制降级关联（见 [evidence-and-causality.md](evidence-and-causality.md)） |
| **前瞻预测与情景敏感性**<br>未来容量、预算或目标区间推演 | 朴素基线对照 + 按时间顺序滚动回测 + 显式情景区间 | [`distribution_iqr.py`](stats-templates/distribution_iqr.py)、[`bridge_decomposition.py`](stats-templates/bridge_decomposition.py) + 项目回测/情景脚本 | 历史跨度短或存在结构突变时输出条件情景区间而非单点承诺；按时间顺序切分回测，绝不随机打乱未来与过去 |
| **调研加权与品牌追踪**<br>问卷占比、Top-2-Box、NPS 与跨波次变化 | TSE 误差审查 + 设计加权 + 有效基数与跨波次检验 | [`survey_weighted.py`](stats-templates/survey_weighted.py) | 先读 [domain-packs/survey-tracking.md](domain-packs/survey-tracking.md)；低 Kish 有效基数触发预警；无概率抽样或权重依据时仅作样本内描述 |
| **上游定性分析底表混合量化**<br>承接 `planners-quali-box` `分析底表（Analysis Dataset）`的混合统计 | 主题占比区间 + 共现 Lift/PMI + 群体×主题交叉 + 主题×指标关联 | [`coded_corpus_quant.py`](stats-templates/coded_corpus_quant.py) | 继承上游 `provenance` 上限与全部 `blind_spots[]`；证据卡合法引用已登记 `evidence_id`；底表内占比不外推为全市场比例 |

## 二、数据形态统计暗坑速查矩阵

| 数据形态特征 | 高发统计暗坑 | 确定性处置与算子动作（选项见各算子 `--help`） |
| --- | --- | --- |
| **零膨胀 / 极右偏长尾**<br>零值占比高、`IQR = 0` 或极端头部拉偏 | Tukey IQR 截尾切光全部非零有效记录；单报均值掩盖典型水平 | 执行 `distribution_iqr.py` 触发两段式零膨胀拆解与对称截尾/Winsorized 均值，同报中位数与高分位；跨数量级正值图型可选对数轴 |
| **小样本 / 低基数分组**<br>单组低样本量或低加权有效基数 | 极小样本凭单条异常值篡夺最高/最低排名；正态近似致假阳性暴涨 | `grouped_comparison.py` 标记低基数并排除其领跑极值差；调研用 `survey_weighted.py` 核查 Kish $n_{\text{eff}}$ 与 DEFF；图表与正文显式标 `n` |
| **重复主体聚类非独立**<br>同达人多篇笔记、同用户多笔订单、同门店多日记录 | 将相关观测当独立样本，人为缩小标准误并制造虚假显著 | 在 `bootstrap_ci_hypothesis.py` 与 `coded_corpus_quant.py` 启用整簇自助法（Cluster Bootstrap）；在 `plan.json` 明确实体键与 `dedup_policy` |
| **多组 / 多词 / 多标签多重比较**<br>同时比较数十个标题词、主题、渠道对或波次 | 按未校正 $p < 0.05$ 挑樱桃，必然把随机波动包装成显著差异 | 在 `bootstrap_ci_hypothesis.py`、`survey_weighted.py`、`coded_corpus_quant.py` 读取 **BH-FDR（$q$ 值）** 或 **Holm-Bonferroni** 校正 $p$ 值 |
| **总和之比 vs 行比率均值**<br>CPE、CTR、转化率、客单价（含分母为 0 行） | 行比率均值被零分母污染或被极小分母行扭曲，与整体效率方向相反 | 整体效率采用**总和之比**（$\sum \text{分子}/\sum \text{分母}$），典型单条采用中位数；用 `grouped_comparison.py` 与 `bootstrap_ci_hypothesis.py` 比率模式对照输出 |
| **构成漂移与辛普森悖论**<br>总体指标走势与各细分群体内部走势相反 | 将渠道/人群结构占比变化误读为单客或单品效率提升 | 用 `grouped_comparison.py` 分层对照检出方向翻转，并用 `bridge_decomposition.py` Kitagawa 模式精确拆解「组内率效」与「构成漂移」 |
| **右截尾与观察时长差异**<br>新发帖子未涨满互动、新队列未满留存周期、漏斗空值 | 漏斗删空行把转化率算成近 100%；未满期新队列拉低留存排名 | 漏斗用 `funnel_cohort.py` 保留未到达 `0` 并检测开放漏斗；留存启用观察截止日掩码未满期格点；社媒新帖按发布时长分层或设截止窗 |
| **共线、高影响点与结果代理/靶泄漏**<br>高度相关自变量、异常点主导斜率、结果派生指标进模型 | OLS 系数符号翻转或爆炸；用结果代理解释结果制造伪高 $R^2$ | 建模前按 [relation-discovery.md](relation-discovery.md) 踢除结果代理与碰撞变量；执行 `regression_diagnostics.py` 核查 QR-VIF、杠杆与 Cook 距离（剔除复算）、HC3 稳健 SE 与 Shapley $R^2$ |

## 三、按需加载数据源避坑卡（仅命中对应数据源时读取）

| 数据源形态 | 按需加载避坑卡 |
| --- | --- |
| 小红书或其他社媒商业笔记、达人合作与投放导出表 | [domain-packs/social-commercial.md](domain-packs/social-commercial.md) |
| 消费者问卷、量表调研与品牌健康多波次追踪表 | [domain-packs/survey-tracking.md](domain-packs/survey-tracking.md) |
| 轻量封闭文本打标（含 Consumer Journey）或数值聚类 / RFM 分群 | [domain-packs/coding-and-clustering.md](domain-packs/coding-and-clustering.md) |
