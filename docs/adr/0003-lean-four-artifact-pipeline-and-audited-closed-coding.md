---
status: accepted
references: ./0001-repaired-lineage-dual-report-and-gate-calibration.md, ./0002-progressive-briefing-and-restrained-editorial-chart-craft.md
---

# 核心四产物收敛、分级封闭文本打标审计与零依赖统计自包含

针对早期十套碎片化中间 Schema 迫使模型机械抄写、自由文本未经校准直接硬压成统计数字、以及无科学计算第三方库环境下的小样本检验失真，确立三项内核架构裁决：

1. **十套中间 Schema 收敛为核心四产物加轻量确认计划，推行强制 100% 渲染的`单源编译（Single-source render）`**：淘汰未被渲染消费的关系图、拆散判断表等冗余中间文件，收敛为`来源台账（Source Index）`、数据集清单、绑定`计算轨迹（computation_trace）`的确定性计算结果、轻量分析计划（含`指标定义（Metric Contract）`、`候选视图（planned_views）`、`规范去重口径（dedup_policy）`与`数据可行性检查（Fail-fast viability check）`）以及显式分设`事实与判断分离（Fact vs. Judgment Separation）`的统一报告规格（全部业务解读、反证、局限与`行动建议分级（action_status）`均 100% 真实编译进双格式报告，终检通过内存重编比对拦截任何手工热改 HTML）。
2. **分级文本打标边界与`行级抽样复核（Row-Level Sampling Audit）`硬约束**：深度语义归纳与开放题主题编码严格交由 `planners-quali-box` 承担（定量箱通过 `evidence_id` 合法引证其已登记原音）；仅封闭清晰枚举（如品牌归属、内容形态）允许留在定量箱内直接打标，但必须经显式分类开关触发绑定真实 `record_id` 的两轮独立行级抽样复核，未达门槛的关联判断由`门禁（Gate）`强制锁定为`探索性降级（exploratory）`并向后游显式标记风险列。
3. **零重型外部依赖的统计精确度与自包含原语**：在统计辅助层内建纯 Python 精确分布函数与结修正检验逻辑，消除缺少重型第三方科学计算库时的小样本假阳性；跨仓共用的校验、表格读取、报告外壳装配与视觉巡检原语保持仓内自包含并受库级跨仓一致性测试约束。

## Considered Options

- **保留十套中间 Schema 靠文字提示词督促填全，或彻底禁止定量箱做任何封闭枚举归类（否决）**：冗余中间文件只增抄写损耗；完全禁止简单枚举归类会逼迫单表任务笨重拆箱或诱发脚本内暗写无审计正则。
- **缺少第三方统计包时直接置空小样本显著性指标（否决）**：数十行纯原生数值展开即可达到双精度一致，兼顾零依赖开箱与统计严谨性。

## Consequences

- 定量箱实现从任意阶段产物非线性续接重编、数音回源闭环与跨环境统计精度一致，杜绝「伪严谨文本统计」与「Markdown/HTML 双报告脱节」。
