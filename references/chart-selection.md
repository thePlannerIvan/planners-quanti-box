# 出版级咨询图表选择与表达（22 种内联 SVG 图型）

图表的任务是让比较关系一眼成立，优先使用共同尺度上的位置与长度。本箱与 `planners-quali-box` 共享统一 **瑞士国际主义出版风（Swiss Editorial）** 视觉家族：

1. **`Architectural Paper & Zero-Radius Plates`**：极浅纸白画布（`#FAFAF8`）+ 纯白零圆角图板（`#FFFFFF`，顶部 `1px solid #111111` / 底部 `1px solid #E8E8E2`），彻底去除圆角套框、状态胶囊与装饰边框。
2. **`Charcoal Ink + Stone + Single Deep Vermilion`**：纯黑主阶与数据主轴（`#111111`）+ 石灰中性对比阶（`#C9C9C3` / `#73736D`）+ **唯一印刷深朱红焦点色（`#B8321A`，白底对比度 ~6.0:1）**用于单点焦点、异常拖累或关键负向提醒。
3. **`Direct Labeling Without Halos`**：格式化数值与系列名直接标在柱端、线端与关键数据点旁，纯黑/深朱红清晰落于白底，彻底取消数值粗白描边光晕。
4. **`Whisper Hairlines & Strong Zero Baseline`**：更淡的 `1px` 发丝网格（`#F1F1EC`）与结构线（`#E8E8E2`）退于底层，配 `1.5px` 实黑（`#111111`）主轴与 0 轴基准线。
5. **`Tabular Typographic Hierarchy`**：全量 `font-variant-numeric: tabular-nums`，字阶严格区分「结论标题 > 直标焦点值 > 刻度与次级系列 > 来源与分母脚标（`#686862`，稳过 WCAG AA）」，图内最小字号 `>= 11.5px`。

## 渲染器内置五条硬工艺底线

- **动态中英文留白、负值避让与两行折行**：按中英字符实宽动态计算左右边距与负值左侧避让留白，所有柱图家族严格以 `0` 轴为基线双向延展，杜绝负值倒画或压盖类目名。
- **确定性标签防碰撞与基准线翻转**：坡度图左右双侧 Y 推开、折线/双轴标签避让、散点/气泡二维包围盒避让、右边界基准线自动向左翻转防裁切。
- **全局唯一数字格式器**：`formatChartNumber`、`formatTickValue` 与指标编译共享同一格式化内核（缓存 `Intl.NumberFormat`），杜绝 `currency`/`compact` 标签与刻度分叉及 `5万万元` 重复单位。
- **Fail-Fast 异常与轴压扁拦截**：遇到 `NaN`、`Infinity`、`undefined`、`[object Object]`、非有限 SVG 坐标、重复单位（含 `万万`/`亿亿`/`%%`）、未舍入长浮点（合法放行 `p=0.0001` 等统计显著性记法），或在未显式声明 `zero_baseline: true` 时数据跨度占轴跨度 `< 15%` 立即阻断编译。
- **`单源编译（Single-source render）`与确定性 ID**：全部 22 种图型自动输出逐点 `data-render-values-sha256` 并同步编译完整 Markdown 底层数据表；漏斗与 ECDF 表格/SVG 共享单一推导源，热力图渐变采用内容确定性防碰撞 ID。

## 22 种图型从关系选型与 `data_ref` 契约

| # | 图型 `type` | 适用阅读任务 | `data_ref` 序列条目结构 | 关键可选属性 |
|---|---|---|---|---|
| 01 | `bar` | 排序与绝对量差距 | `{ label, value, highlight? }` | `benchmark`, `benchmark_label` |
| 02 | `diverging-bar` | 相对基准/零轴的正负偏离 | `{ label, value, highlight? }` | 正负值自动留白防左标碰撞 |
| 03 | `dot` | 高密度排序或非零起点比较 | `{ label, value, highlight? }` | `benchmark`, `zero_baseline` |
| 04 | `line` | 单序列时间趋势与节点冲击 | `{ label, value, low?, high?, highlight? }` | `zero_baseline`, `confidence_band`, `events[]`, `shaded_periods[]` |
| 05 | `scatter` | 双连续变量关联与异常点 | `{ label, x, y, highlight? }` | `x_label`, `y_label`, `x_format`/`y_format`, `trendline: true`, `x_benchmark`, `y_benchmark` |
| 06 | `dumbbell` | 两端（前后/AB）位移差值 | `{ label, start, end, highlight? }` | `start_label`, `end_label` |
| 07 | `slope` | 两期位次翻转与斜率对比 | `{ label, start, end, highlight?, tone? }` | `start_label`, `end_label`, `zero_baseline`（双列斜线 + 左右防碰撞） |
| 08 | `stacked-bar` | 绝对总量 + 内部构成 | `{ label, segments: [{ label, value }] }` | 自动多行折行图例 + 柱端总计 |
| 09 | `normalized-stacked-bar` | 同分母 100% 占比结构对比 | `{ label, segments: [{ label, value }] }` | 反白对比度内标 + `0%/50%/100%` 基线 |
| 10 | `heatmap` | 双维度联合矩阵与样本量 | `{ row, column, value, n? }` | 单元格同步显示数值与 `n=` 分母 |
| 11 | `histogram` | 单变量偏态与众数区间 | 预分箱 `{ bin_label, count, highlight? }` 或原始 `{ label, value }` | `x_label`, `y_label`（大数据集优先预分箱） |
| 12 | `ecdf` | 累积分布与 P50/P90 阈值 | 预计算 `{ x, cumulative_pct }` 或原始 `{ label, value }` | 自动标定 P50 与 P90 虚线交点 |
| 13 | `box` | 组间分布五数与离群值 | `{ label, min, q1, median, q3, max, outliers?, highlight? }`（兼容 `{ low, mid, high }`） | 右侧直列中位数 |
| 14 | `interval` | 点估计与置信/不确定性区间 | `{ label, low, mid, high, highlight? }` | `benchmark`（如 `0` 无差异线）、右侧精确区间列 |
| 15 | `strip` | 小中样本个体离散 + 组中位 | `{ label, value, highlight? }` | 动态中文留白 + 组内深钢蓝中位竖线 |
| 16 | `small-multiple-line` | 3 组以上多序列趋势对比 | `{ label, highlight?, points: [{ label, value }] }` | 真多面板网格 + 共享 Y 轴 + 浅灰同侪幽灵参照线 |
| 17 | `bubble` | 三维表现（X × Y × 规模） | `{ label, x, y, size, highlight? }` | `x_label`, `y_label`, `size_label`, `x_format`/`y_format`/`size_format` |
| 18 | `quadrant` | 二维战略矩阵与象限决策 | `{ label, x, y, size?, highlight? }` | `x_benchmark`, `y_benchmark`, `quadrant_labels: [右上, 左上, 左下, 右下]` |
| 19 | `waterfall` | 利润/指标增减桥接拆解 | `{ label, value, kind: "start"\|"delta"\|"subtotal"\|"total" }` | 桥接虚线 + 正蓝负红炭灰总计 + 带符号直标 |
| 20 | `funnel` | 严格顺序的多阶段转化漏斗 | `{ label, value, highlight? }` | 渐变衔接 + 占首阶段比例 + 右侧环节转化/最大流失标红 |
| 21 | `combo-bar-line` | 规模（柱）与效率（线）双轴对照 | `{ label, bar, line, highlight? }` | `bar_label`, `line_label`, `bar_format`/`line_format`, `line_input_scale` |
| 22 | `grouped-bar` | 多维多系列并列柱图对比 | `{ label, values: [{ series, value }] }` | `highlight_series`, `orientation: "vertical"\|"horizontal"`, `y_label` |

## 读图指引（`reading_guide`）与单源约束

- 每张图标题写业务判断，副标题写统计口径；`reading_guide` 用三段短句指路：`focus`（先看哪里）→ `comparison`（在共同尺度上比什么）→ `signal`（哪个图形信号支持结论），不写“由图可见”空话，也不引入图中看不见的因果解释。
- `result_refs` 指向支撑该图判断的标量/序列结果 ID，`data_ref` 绑定唯一 `kind: "series"` 结果；序列点仅放自身数值，与标量 `metric` 保持分离。
- `source` 与 `denominator` 使用面向决策者的可读口径描述（数据集 + 时间窗 + 样本口径），不暴露内部文件名或脚本路径。
