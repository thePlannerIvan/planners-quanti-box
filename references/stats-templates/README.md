# 确定性统计算子索引（`references/stats-templates/`）

本目录是 9 套`确定性统计算子（Verified Compute Operator）`的唯一总索引，共享统一计算底座 [`_stats_common.py`](_stats_common.py)（优先读取 `analysis-dataset.jsonl` 或 `dataset-manifest.json` 登记表、自动过滤 `canonical_sample`、拼写错误 `--table` 快速退出报错，运行期探测 `scipy`/`numpy` 或自动走精确纯 Python 求解器，并经 `quanti.mjs compute` 锁定`计算轨迹（computation_trace）`哈希与求解引擎元数据）。

> **参数权威来源（Environment as Truth）**：各算子完整 CLI 选项、模式与默认值一律以 `python3 references/stats-templates/<算子>.py --help` 及 `node scripts/quanti.mjs compute --help` 输出为准，不在文档中缓存参数表。

## 算子路由表（9 套）

| 场景分支 | 算子文件 | 核心分析能力与统计保护 |
| --- | --- | --- |
| 分布形态、无偏矩与零膨胀敏感性 | [`distribution_iqr.py`](distribution_iqr.py) | 无偏方差/标准差、Fisher-Pearson $G_1$ 偏度、全分位与零/负计数；零膨胀或 `IQR=0` 自动切换两段式拆解与对称 5% 截尾/Winsorized 均值 |
| 分组对比、效应量与辛普森预警 | [`grouped_comparison.py`](grouped_comparison.py) | Hedges' $g$、Cliff's $\delta$、相对提升率、Kruskal-Wallis $H/p$；低基数保护、含负值禁用份额改报净贡献、总和之比对照与分层构成漂移/辛普森悖论检出 |
| Bootstrap 置信区间与假设检验 | [`bootstrap_ci_hypothesis.py`](bootstrap_ci_hypothesis.py) | 精确 Welch-Satterthwaite $t/p/$CI、打结修正 Mann-Whitney $U$、整簇自助法（Cluster Bootstrap）、比例（Wilson CI + Fisher 精确）、总和比率与多组 BH-FDR/Holm 校正（支持多组聚类自助法推断） |
| 漏斗转化与同期群留存 | [`funnel_cohort.py`](funnel_cohort.py) | 漏斗单阶段缺失默认视作未到达 `0`、开放漏斗单调性检测（阻断 $>100\%$ 转化率与负流失率）；宽表与原始事件日志同期群及截止日右截尾成熟度掩码 |
| 多元回归与诊断（非因果） | [`regression_diagnostics.py`](regression_diagnostics.py) | 中心化标准化 Householder QR、分类哑变量与参照组说明、经典与 HC3 稳健 SE、精确 $t/p/$CI、标准化 $\beta$、QR-VIF（常数列安全隔离）、杠杆与 Cook 距离高影响点、Shapley/LMG $R^2$ 与非因果声明 |
| 量价结构增长桥与率效拆解 | [`bridge_decomposition.py`](bridge_decomposition.py) | PVM 量价结构桥、$k$ 因子零残差 LMDI-I（遇零值精确 Shapley 回退，渗透×频次附 Ehrenberg-Bass 双重劣势提示）与 Kitagawa 率效—构成拆解；原生产出瀑布图就绪序列 |
| 集中度、帕累托与盈利鲸鱼曲线 | [`concentration_pareto.py`](concentration_pareto.py) | 精确 Gini（及小样本偏差修正）、HHI 双标尺与等效实体数、头部贡献占比与 Lorenz 曲线；支持按利润排序输出鲸鱼曲线（峰值利润占比、亏损实体数与尾部回吐） |
| 调研加权与品牌追踪量化 | [`survey_weighted.py`](survey_weighted.py) | 设计/事后加权估算、Kish 有效样本量 $n_{\text{eff}}$ / DEFF 与低有效基数预警；支持比例、Top-2-Box（有效基数 Wilson CI）、NPS（精确多项式方差 CI）与加权均值，及跨波次/分群 BH-FDR/Holm 显著性检验 |
| 上游定性分析底表原生混合量化 | [`coded_corpus_quant.py`](coded_corpus_quant.py) | 原生消费定性箱`分析底表（Analysis Dataset）`（`analysis-dataset.jsonl`，兼容 `coded-corpus.jsonl`），输出单/多标签主题占比与 Wilson CI、共现矩阵（Lift / PMI）、群体×主题 $\chi^2$/Cramér's $V$/标准化残差与主题×数值指标关联（BH-FDR + 可选聚类自助法 CI） |

## 统一执行模式

```bash
# 查看任一算子实时参数与默认值
python3 references/stats-templates/<算子>.py --help

# 经主 CLI 执行并绑定 computation_trace 哈希
node scripts/quanti.mjs compute \
  --script references/stats-templates/<算子>.py \
  --run-dir <run-dir> \
  -- <算子参数>
```

复杂业务逻辑可将任一算子复制到 `<run-dir>/work/compute.py` 扩展修改后再经 `quanti.mjs compute --script work/compute.py --run-dir <run-dir>` 执行。
