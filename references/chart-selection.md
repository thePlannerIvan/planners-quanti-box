# 出版级咨询图表选择与表达（22 种内联 SVG 图型）

图表的任务是让比较关系一眼成立，优先使用共同尺度上的位置与长度。本箱所有图表与报告外壳锁定 **FT / Economist Editorial Data-Viz** 五组正向风格领词：

1. **`High Data-Ink Ratio`**：删去冗余外框、竖向网格噪声、重复图例与装饰元素。
2. **`Monochrome-plus-One Focal Accent`**：平静编辑纸面（`#F7F8F9` / `#FFFFFF`）+ 深炭墨（`#171C22`）+ 中性灰阶（`#B8C2CC` / `#8C98A4`）+ **唯一深钢蓝焦点（`#1E5B88`）**；克制砖红（`#B84A39`）仅用于负向或告警语义。
3. **`Direct Labeling`**：格式化数值与系列名直接标在柱端、线端与关键数据点旁（自带白色描边光晕防止参考线穿字），尽可能消除来回对照图例的眼动成本。
4. **`Whisper Axes & Hairline Grid`**：极轻 `1px` 水平发丝网格（`#E4E8EC`）与浅灰基线（`#B6C0C9`）；在已有直标值的水平条形/点图上省去多余底部 X 轴刻度噪声。
5. **`Tabular Typographic Hierarchy`**：全量 `font-variant-numeric: tabular-nums`，字阶严格区分「结论标题 > 直标焦点值 > 刻度与次级系列 > 来源与分母脚标」，图内最小字号 `>= 11.5px`。

## 渲染器内置五条硬工艺底线

- **动态中英文留白与两行折行**：按中英字符实宽动态计算左右边距，超长中文标签自动两行优雅折行；柱宽与行高按条目数自适应，3 项不臃肿、15 项不挤扁。
- **确定性标签防碰撞**：坡度图左右双侧 Y 推开、折线/双轴标签避让、散点/气泡二维包围盒避让。
- **同源刻度格式化**：所有坐标轴刻度复用指标的 `percent / compact / currency / unit / digits / input_scale` 格式化器，杜绝百分比轴吐出裸小数 `0.0` 或将 `0.17%–2.1%` 压扁到 `0–100%`。
- **Fail-Fast 异常与轴压扁拦截**：遇到 `NaN`、`Infinity`、`undefined`、`[object Object]`、非有限 SVG 坐标、重复单位（`%%`）、四位以上长浮点，或在未显式声明 `zero_baseline: true` 时数据跨度占轴跨度 `< 15%` 立即阻断编译。
- **`单源编译（Single-source render）`指纹锁**：全部 22 种图型自动输出逐点 `data-render-values-sha256` 并同步编译完整 Markdown 底层数据表。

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
