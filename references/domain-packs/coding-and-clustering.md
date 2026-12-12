# 轻量封闭文本打标与数值分群边界卡（Coding vs. Clustering）

**加载条件**：仅当任务涉及（A）在定量箱内执行封闭标签体系的文本打标（如 Consumer Journey 内容任务分层），或（B）执行数值特征聚类 / RFM / 分位数分群时读取。

## 一、三类分群/分类任务的硬边界切分

先确定任务归属，并在 `plan.json` 正确设置 `classification_enabled`（文本分类复核`门禁（Gate）`仅由 `classification_enabled: true` 或存在 `classification-audit.json` 触发）：

| 任务类型 | 归属与开关设置 | 质量验证路径 |
| --- | --- | --- |
| **开放语义归纳 / 原音主题探索** | 交由 `planners-quali-box`；产出`分析底表（Analysis Dataset）`（`analysis-dataset.jsonl`，兼容存量 `coded-corpus.jsonl`）后由本箱 `normalize --from-quali-analysis` + [`coded_corpus_quant.py`](../stats-templates/coded_corpus_quant.py) 量化 | 继承定性箱`来源台账（Source Index）`、`provenance` 上限、`blind_spots[]` 与 `evidence_id` |
| **轻量封闭枚举文本打标**<br>（确定性规则/模型映射固定业务桶，如 Consumer Journey） | 留在定量箱，**`plan.json` 设 `classification_enabled: true`** | 强制执行两轮唯一`记录标识（record_id）`（兼容存量 `row_id`）`行级抽样复核（Row-Level Sampling Audit）`（`classification-audit.json`），由 `quanti.mjs check` 确定性复算 **`机会校正一致率（Cohen's κ）`** 与 **宏平均 F1** |
| **数值聚类 / RFM / 分位数分群**<br>（纯数值特征分桶、K-means、客户价值分层） | 留在定量箱，**`plan.json` 设 `classification_enabled: false`** | 不触发文本分类复核；按本文第三节执行特征标准化、$K$ 值轮廓系数/稳定性检查与防打结分箱 |

## 二、路线 A：轻量封闭文本打标与机会校正门禁（`classification_enabled: true`）

分类是带测量误差的映射过程，不把第一版关键词规则或模型初分当作无误差事实：

### 1. 双轴分离原则（以 Consumer Journey 内容任务为例）
- **主轴（旅程任务）与副轴（内容题材）严格分离**：题材回答“内容在讲什么”（如审美、测评、教程、场景、专业实战、上新、促销、购后反馈），Journey 回答“内容在购买过程中承担什么任务”。情绪、题材与互动好坏不混进同一标签桶。
- **候选旅程层可按品类裁剪**：常见候选层为「认知 / 兴趣种草 / 场景渗透 / 专业背书 / 决策考虑 / 转化收口 / 购后扩散」；新品类先读样本再合并、改名或补充，不强行填满七个桶，且每次调整说明对决策的影响。
- **定义先写排除与混淆对**：为每个类别写清判定边界、优先级、排除条件与易混淆对，避免品类特有词被滥用为通用规则。

### 2. 两轮行级抽样复核与机会校正门槛（`classification-audit.json`）
按 `contracts/classification-audit.schema.json`（`schema_version: "2.0"`）落盘：
- **分层抽样与真实行锚定**：每轮覆盖高值（高互动/高收藏）、随机、少数类、边界与低置信样本；每条复核记录绑定规范化`分析底表`真实唯一 `record_id`（兼容 `row_id`），注明 `initial_label`、`reviewed_label`、`agreed` 与 `note`。
- **最小唯一抽样量**：数据集 $\le 10$ 行时每轮抽满全量；常规数据集每轮唯一 `record_id` 不少于系统最低要求（$\ge 10$ 行）及项目声明的 `min_samples_per_round`。
- **闭环两轮复核**：第 1 轮修边界后重跑全量统计，第 2 轮重点复查高互动/高收藏/异常膨胀类是否真符合定义（拦截单类异常吸纳或改动引发他类崩塌），并在 `revision_delta` 记录修订影响。
- **机会校正复算与显式门槛**：宣称 `status: "passed"` 必须同时显式声明经项目确认的 `kappa_threshold`、`macro_f1_threshold`（可配 `agreement_threshold`）及 `threshold_rationale`（不以单一原始一致率替代机会校正门槛）；`quanti.mjs check` 基于最终轮矩阵确定性复算**原始一致率、`机会校正一致率（Cohen's κ）`与宏平均 F1**，阻断单一多数类盲猜（`single_class_trivial` 或 $\kappa \le 0$）。
- **基线盲对齐（有 baseline 时）**：新分类完成后执行盲对齐，输出 `confusion_matrix`、各类分母、分置信度一致率与分歧样本人工仲裁（建议 $\ge 20$ 条）；不用“新框架更细”跳过盲评。
- **未过门槛硬锁**：未完成两轮复核、未达门槛或未完成基线仲裁时，设 `status: "exploratory"`，全部依赖分类的判断强制锁定 `claim_status: "exploratory"` 且禁用 `action_status: "direct"`，同时回写的分类衍生列自动记入 `exploratory_columns`。

## 三、路线 B：数值聚类与 RFM 分群操作规范（`classification_enabled: false`）

1. **分布体检与特征标准化**：
   - 先运行 [`distribution_iqr.py`](../stats-templates/distribution_iqr.py) 核查各特征的零膨胀、偏态与极值。
   - 对极右偏金额/频次列先做 `log1p` 或对称 Winsorize 压缩极值拉扯，再按列统一标准化（Z-score 或稳健 Median/IQR 缩放），避免大数值量纲（如年度 GMV）淹没小量纲特征（如购买频次）。
   - 混合数值与无序类别特征时采用 Gower 距离或显式编码权重，不对无序类别直接编号跑欧氏距离。
2. **$K$ 值选择与稳定性校验**：
   - 结合业务可运营组数、轮廓系数（Silhouette Score）与簇内误差折点选定 $K$，汇报各簇规模与特征中位数/IQR 画像（不只报均值）。
   - 用不同随机种子与 80% 子样本重跑核验簇归属稳定性（如 Adjusted Rand Index 或簇中心漂移幅度）；对随机初始化高度敏感的分群降级为探索性线索。
3. **RFM 防打结分箱（Tie-Safe Binning）**：
   - 消费表中购买频次 `F`（以及部分客单或近度）常出现大量 `F = 1` 打结（常占 >50% 观测），盲目等频五分位会导致切点折叠或同值拆散。
   - 优先使用显式业务阶梯切点（如 `F = 1 / 2 / 3–4 / 5+`），或在合并重复分位切点后如实展示每档实际占比与人数。
   - RFM 分层仅描述历史交易行为状态，不自动等价于客户利润贡献（利润结构另跑 [`concentration_pareto.py`](../stats-templates/concentration_pareto.py) `--profit-col` 鲸鱼曲线）、真实需求动机或促销响应率。
