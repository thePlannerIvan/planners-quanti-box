# 克制出版图表语法与 22 种图型选型（内联 SVG）

图表的任务是让比较关系一眼成立，优先使用共同尺度上的位置与长度。本箱与 `planners-quali-box` 共享统一 **瑞士纸白出版家族**，全部 22 种内联 SVG 图表默认执行**`克制出版图表语法（Restrained Editorial Chart Craft）`**（五阶暖建筑灰阶 + 单点克制朱红 `#AE3A28`）：

1. **`Strict 1:1 696px Editorial Plate`**：极浅纸白画布（`#FAFAF8`）+ 纯白零圆角图板（`#FFFFFF`，顶部 `1.5px solid #1A1A18` / 底部 `1px solid #E2E2DA`），报告主栏锁定 `~760px`，SVG 基准画布锁定 `696px` 且 CSS 限死 `max-width: 696px`（桌面端严格 1:1 渲染，禁止向上等比拉伸吹肥字号）。
2. **`5-Step Warm Architectural Stone Grayscale + Single Restrained Vermilion`**：全图严守 **≤2 色相**与低彩度原则——数据主体采用五阶暖建筑石灰色阶，非焦点系列自动退至浅灰阶；**唯一焦点强调色锁定低饱和克制朱红（`#AE3A28`，浅阶 `#DFB6AE`）**，专用于负向、风险或单点高亮焦点：
   - 墨色与结构线：主墨 `#1A1A18`、次墨 `#4A4A45`、辅灰 `#767670`、发丝网格 `#EFEFE9`、结构分隔 `#E2E2DA`、`1.2px` `#1A1A18` 主轴与 0 轴基准线。
   - 正负偏离条（`diverging-bar`）：正向焦点 `#4A4A45` / 柔和 `#C6C6BE`；负向焦点 `#AE3A28` / 柔和 `#DFB6AE`。
   - 多系列并列（`grouped-bar`）：`≤3` 系列默认 `#D6D6CE` → `#8D8D86` → `#AE3A28`（重点风险/焦点系列）；`≥4` 个无序并列系列（且未显式指定 `palette: "grayscale"`）自动启用 OKLCH 低饱和建筑矿物区分色板（`C ≤ 0.055`：`#2D2D2A` / `#425971` / `#60785D` / `#A78F70` / `#705970` / `#6C9596` / `#D1CCBC` + 焦点 `#AE3A28`）。
   - 堆叠构成（`stacked-bar` / `normalized-stacked-bar`）及多分组序列（`line` / `scatter`）：`≤3` 类严守暖石灰阶 `#2D2D2A` / `#9A9A92` / `#DCDCD4` + `#AE3A28`；`≥4` 个无序并列分类自动启用上述 OKLCH 低饱和建筑矿物区分色板（可通过 `palette: "grayscale"` 显式锁定纯灰阶）。
   - 热力矩阵（`heatmap`）：五阶纯暖灰明度梯级 `#F7F7F3` → `#E6E6DE` → `#C2C2B8` → `#75756E` → `#2B2B28`，深格自动反白文字。
3. **`Crisp 10–11.5px Typography & ~62% Compact Bars`**：全量启用 `font-variant-numeric: tabular-nums` 与对齐小数位；图内实像素字阶锁死为坐标刻度 `10px`、数据直标与标注 `10.5px`、类目标签 `11px`、图脚导出轻链 `10.5px`、图副标题 `12px`、图标题 `16.5px`；柱宽与行高严守 `~60%–65%` 紧凑比例。
4. **`Direct Labeling & Collision-Free Callouts`**：格式化数值与系列名直接落于柱端、线端与关键数据点旁，取消粗白描边光晕；趋势或焦点标注（`callout`）一律置于开放留白区并以简洁垂直指引线落点，严禁指引线穿越数值标签。
5. **`Quiet Footer Export Links & Optional 1-Line Guide`**：`查看数据表 / 复制数据 / 下载 CSV / 下载 SVG` 收敛为图脚右下角 `10.5px` 低对比细底线文字链（与来源、分母同排，不占图顶空间）；`reading_guide` 瘦身为副标题下方按需出现的 1 行精简导读（`border-left: 2px solid #E2E2DA`），自明图表省略不渲染。

## 渲染器内置五条硬工艺底线

- **动态中英文留白、负值避让与中文语义平衡断行**：按中英字符实宽动态计算左右边距与负值左侧避让留白；主副标题、类目长标签与图内标注自动执行中文词组边界平衡断行与标点避头尾保护；柱图家族严格以 `0` 轴为基线双向延展，杜绝负值倒画或压盖类目名。
- **确定性标签防碰撞、参数化视窗裁剪与基准线翻转**：坡度图左右双侧 Y 推开、折线（含鲸鱼曲线峰值/起点）与双轴标签避让、散点图回归趋势线（`trendline: true`）Liang-Barsky 参数化精确视窗裁剪（零斜率扭曲）、散点/气泡二维包围盒避让、右边界基准线自动向左翻转防裁切、标注指引线零穿字检测。
- **跨数量级可选对数坐标轴（`scale: "log"`）**：在 `bar`、`dot`、`line`、`scatter`、`bubble`、`quadrant` 上支持 `scale: "log"` / `x_scale: "log"` / `y_scale: "log"`，按 `1–2–5 × 10^k` 生成对数等距刻度，并对任何 `<= 0` 的非正数据点或基准线执行 Fail-Fast 硬阻断（绝不静默丢点或加伪偏移）。
- **全局唯一数字格式器**：`formatChartNumber`、`formatTickValue` 与指标编译共享同一格式化内核（缓存 `Intl.NumberFormat`），杜绝 `currency`/`compact` 标签与刻度分叉及 `5万万元` 重复单位。
- **Fail-Fast 异常与轴压扁拦截**：遇到 `NaN`、`Infinity`、`undefined`、`[object Object]`、非有限 SVG 坐标、重复单位（含 `万万`/`亿亿`/`%%`）、未舍入长浮点（合法放行 `p=0.0001` 等统计显著性记法），或在未显式声明 `zero_baseline: true` 时数据跨度占轴跨度 `< 15%` 立即阻断编译。
- **`单源编译（Single-source render）`与确定性 ID**：全部 22 种图型自动输出逐点 `data-render-values-sha256` 并同步编译 100% 全展开 Markdown 底层数据表；漏斗与 ECDF 表格/SVG 共享单一推导源，热力图渐变采用内容确定性防碰撞 ID。

## 22 种图型从关系选型与 `data_ref` 契约

| # | 图型 `type` | 适用阅读任务 | `data_ref` 序列条目结构 | 关键可选属性 |
|---|---|---|---|---|
| 01 | `bar` | 排序与绝对量差距 | `{ label, value, highlight? }` | `benchmark`, `benchmark_label`, `scale`（`"linear"\|"log"`） |
| 02 | `diverging-bar` | 相对基准/零轴的正负偏离 | `{ label, value, highlight? }` | `negative_label`, `positive_label`, `callout`（正负自动留白） |
| 03 | `dot` | 高密度排序或非零起点比较 | `{ label, value, highlight? }` | `benchmark`, `zero_baseline`, `scale`（`"linear"\|"log"`） |
| 04 | `line` | 单序列时间趋势与节点冲击 | `{ label, value, low?, high?, highlight? }` | `zero_baseline`, `y_scale`/`scale`, `confidence_band`, `events[]`, `shaded_periods[]`, `callout` |
| 05 | `scatter` | 双连续变量关联与异常点 | `{ label, x, y, highlight? }` | `x_label`, `y_label`, `x_format`/`y_format`, `x_scale`/`y_scale`, `trendline: true`, `x_benchmark`, `y_benchmark` |
| 06 | `dumbbell` | 两端（前后/AB）位移差值 | `{ label, start, end, highlight? }` | `start_label`, `end_label` |
| 07 | `slope` | 两期位次翻转与斜率对比 | `{ label, start, end, highlight?, tone? }` | `start_label`, `end_label`, `zero_baseline`（双列斜线 + 左右防碰撞） |
| 08 | `stacked-bar` | 绝对总量 + 内部构成 | `{ label, segments: [{ label, value }] }` | 自动多行折行图例 + 柱端总计 |
| 09 | `normalized-stacked-bar` | 同分母 100% 占比结构对比 | `{ label, segments: [{ label, value }] }` | 反白对比度内标 + `0%/25%/50%/75%/100%` 基线 |
| 10 | `heatmap` | 双维度联合矩阵与样本量 | `{ row, column, value, n? }` | 五阶暖灰明度梯级 + 单元格数值与 `n=` 分母 |
| 11 | `histogram` | 单变量偏态与众数区间 | 预分箱 `{ bin_label, count, highlight? }` 或原始 `{ label, value }` | `x_label`, `y_label`（大数据集优先预分箱） |
| 12 | `ecdf` | 累积分布与 P50/P90 阈值 | 预计算 `{ x, cumulative_pct }` 或原始 `{ label, value }` | 自动标定 P50 与 P90 虚线交点 |
| 13 | `box` | 组间分布五数与离群值 | `{ label, min, q1, median, q3, max, outliers?, highlight? }`（兼容 `{ low, mid, high }`） | 右侧直列中位数 |
| 14 | `interval` | 点估计与置信/不确定性区间 | `{ label, low, mid, high, highlight? }` | `benchmark`（如 `0` 无差异线）、右侧精确区间列 |
| 15 | `strip` | 小中样本个体离散 + 组中位 | `{ label, value, highlight? }` | 动态中文留白 + 组内炭黑/朱红中位竖线 |
| 16 | `small-multiple-line` | 3 组以上多序列趋势对比 | `{ label, highlight?, points: [{ label, value }] }` | 真多面板网格 + 共享 Y 轴 + 浅灰同侪幽灵参照线 |
| 17 | `bubble` | 三维表现（X × Y × 规模） | `{ label, x, y, size, highlight? }` | `x_label`, `y_label`, `size_label`, `x_format`/`y_format`/`size_format` |
| 18 | `quadrant` | 二维战略矩阵与象限决策 | `{ label, x, y, size?, highlight? }` | `x_benchmark`, `y_benchmark`, `quadrant_labels: [右上, 左上, 左下, 右下]` |
| 19 | `waterfall` | 利润/指标增减桥接拆解 | `{ label, value, kind: "start"\|"delta"\|"subtotal"\|"total" }` | 桥接虚线 + 暖灰正向 / 朱红负向 / 炭灰总计 + 带符号直标 |
| 20 | `funnel` | 严格顺序的多阶段转化漏斗 | `{ label, value, highlight? }` | 渐变衔接 + 占首阶段比例 + 右侧环节转化/最大流失标朱红 |
| 21 | `combo-bar-line` | 规模（柱）与效率（线）双轴对照 | `{ label, bar, line, highlight? }` | `bar_label`, `line_label`, `bar_format`/`line_format`, `line_input_scale` |
| 22 | `grouped-bar` | 多维多系列并列柱图对比 | `{ label, values: [{ series, value }] }` | `highlight_series`, `orientation: "vertical"\|"horizontal"`, `y_label` |

## 可选 1 行导读（`reading_guide`）与单源约束

- **标题与导读分工**：图标题写观察性短结论（严守 `causal_overclaim` 边界），副标题写口径与单位；`reading_guide` 为**可选单行短字符串**（如「先对比零轴两侧正负分化，再结合括号内样本量判断稳定性」），仅在存在跨轴/双维度比较需要提示时填写，自明图表（如简单排序条形图、热力矩阵）直接省略不渲染；存量 `{ focus, comparison, signal }` 对象仍保持只读兼容并自动折叠为单行呈现。
- **单源绑定与可读来源**：`result_refs` 指向支撑该图判断的标量/序列结果 ID，`data_ref` 绑定唯一 `kind: "series"` 结果（序列点仅放自身数值，与标量 `metric` 严格分离）；`source` 与 `denominator` 使用面向决策者的可读口径描述（数据集 + 时间窗 + 样本口径），不暴露内部文件名或脚本路径。
