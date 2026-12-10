# 可复用稳健统计模板（`references/stats-templates/`）

本目录提供 5 套轻量、零重依赖的 Python 统计计算模板及共享辅助模块 [`_common.py`](_common.py)（内建纯 Python 精确 Student-t 分布 CDF 与常量列检测，无 `scipy` 时仍与 `scipy.stats.t` 误差 `< 1e-10`），均遵循 `analysis-results/3.1` 协议：直接读取运行目录下的规范化表（默认仅纳入 `canonical_sample != False` 的规范样本），输出结构化 `analysis-results.json`，经由主 CLI 封装执行并自动锁死 `computation_trace` 哈希。

## 模板路由表

| 场景分支 | 模板文件 | 核心产出 |
| --- | --- | --- |
| 分布形态、分位数、IQR 与极端值敏感性 | [`distribution_iqr.py`](distribution_iqr.py) | p05/p25/median/p75/p95、IQR、Tukey 极端值计数、去极值均值/中位数敏感性、偏度 |
| 分组汇总与非参数/参数效应量对比 | [`grouped_comparison.py`](grouped_comparison.py) | 各组样本量、总和、份额、均值、中位数、IQR 与分组对比序列 |
| Bootstrap 置信区间与双组假设检验 | [`bootstrap_ci_hypothesis.py`](bootstrap_ci_hypothesis.py) | 固定随机种子 Bootstrap 均值/中位数差 CI、Welch t 检验与 Mann-Whitney U 检验 |
| 漏斗阶段转化与同期群留存矩阵 | [`funnel_cohort.py`](funnel_cohort.py) | 同分母阶段转化/流失率序列与同期群留存率矩阵 |
| 多元线性回归与共线性/杠杆诊断 | [`regression_diagnostics.py`](regression_diagnostics.py) | OLS 系数、$R^2$/调整 $R^2$、VIF、残差标准差与强关联非因果声明 |

## 经主 CLI 调用示例（`<Q>` 为本 Skill 根目录）

```bash
node "<Q>/scripts/quanti.mjs" compute \
  --script "<Q>/references/stats-templates/grouped_comparison.py" \
  --run-dir <run-dir> \
  -- --group brand --metric gmv
```

复杂业务逻辑可将模板复制到 `<run-dir>/work/compute.py` 扩展修改后再经 `node "<Q>/scripts/quanti.mjs" compute --script work/compute.py --run-dir <run-dir>` 执行并绑定脚本哈希。
