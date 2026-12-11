#!/usr/bin/env node
/**
 * 编译全量 22 种出版级咨询图表图鉴（Chart Gallery）供 Chromium 渲染与视觉逐张验收。
 *
 * 用法：
 *   node evals/build_chart_gallery.mjs --out <OUTPUT_DIR> [--smoke]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CliExit, cliFail, parseStrictArgs, strFlag } from '../scripts/lib/cli-args.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const QUANTI_CLI = path.resolve(HERE, '..', 'scripts', 'quanti.mjs');
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

const HELP = `用法：
  node evals/build_chart_gallery.mjs --out <OUTPUT_DIR> [--smoke] [--include-edge-cases]

选项：
  --out <dir>           输出目录（存放 plan/results/report-spec 及编译后的 HTML/MD 与截图）
  --smoke               渲染后自动调用 quanti.mjs visual-smoke --per-chart 输出全部 PNG
  --include-edge-cases  额外追加 7 张盲区边界图（负值条形、横向/竖向负值分组柱、负值双轴组合、非单调漏斗、同尺寸双热力图）
  --help, -h            显示帮助
`;

function buildEdgeCaseChartDefs() {
  return [
    {
      section: 'edgeCases',
      view_id: 'e01-bar-negative',
      type: 'bar',
      kicker: 'EDGE 01 · BAR WITH NEGATIVES',
      title: '私域复购正向拉升居首，大促跨店满减与低价团购显著拖累净贡献',
      subtitle: '各渠道净贡献变动（百分点，覆盖正负双向值域）',
      reading_guide: { focus: '先看零轴左侧负向拖累项与右侧正向标杆。', comparison: '以零轴为基准比较六个渠道的净贡献方向与幅度。', signal: '大促满减负向拖累最深，须校验负值标签不压盖类目名。' },
      format: 'percent',
      input_scale: 'percent',
      digits: 1,
      source: '边界验收样例 · 渠道核算表',
      denominator: '六个核心销售渠道',
      data: [
        { label: '私域老客复购', value: 16.8, highlight: true },
        { label: '小红书口碑搜索', value: 12.4 },
        { label: '抖音品牌自播', value: 8.2 },
        { label: '线下快闪体验店', value: 3.4 },
        { label: '达人低价团购', value: -9.5 },
        { label: '大促跨店满减', value: -18.4 },
      ],
    },
    {
      section: 'edgeCases',
      view_id: 'e02-grouped-bar-horizontal',
      type: 'grouped-bar',
      orientation: 'horizontal',
      kicker: 'EDGE 02 · HORIZONTAL GROUPED BAR',
      title: '经典便携装在横向分组对比中双季领跑，低价尝鲜包持续负增长',
      subtitle: '三条产品线双季同比增速横向分组对照（%）',
      reading_guide: { focus: '先看每组内两条横向子柱相对零轴的方向。', comparison: '组内比较两季变化，组间比较核心款与低价款分化。', signal: '横向分组柱需在正负双向区间维持清晰标签与零轴边界。' },
      format: 'percent',
      input_scale: 'percent',
      digits: 1,
      highlight_series: '第三季同比',
      source: '边界验收样例 · 季度销售明细',
      denominator: '三条核心产品线',
      data: [
        {
          label: '经典便携装',
          values: [
            { series: '第二季同比', value: 18.4 },
            { series: '第三季同比', value: 26.2 },
          ],
        },
        {
          label: '冷萃风味盒',
          values: [
            { series: '第二季同比', value: 12.1 },
            { series: '第三季同比', value: 14.8 },
          ],
        },
        {
          label: '低价尝鲜包',
          values: [
            { series: '第二季同比', value: -4.2 },
            { series: '第三季同比', value: -14.5 },
          ],
        },
      ],
    },
    {
      section: 'edgeCases',
      view_id: 'e03-grouped-bar-vertical-negative',
      type: 'grouped-bar',
      kicker: 'EDGE 03 · VERTICAL NEGATIVE GROUPED BAR',
      title: '竖向分组柱中联名礼盒与低价尝鲜包转负，检验零轴上下双向绘制',
      subtitle: '四大产品线双季销售额同比增速竖向分组对比（%）',
      reading_guide: { focus: '先看零轴以下负增长柱体是否严格从零轴向下延伸。', comparison: '逐组对照两季增速的正负翻转。', signal: '联名礼盒由正转负，低价尝鲜包跌幅扩大。' },
      format: 'percent',
      input_scale: 'percent',
      digits: 1,
      highlight_series: '第三季同比',
      y_label: '同比增速',
      source: '边界验收样例 · 季度 SKU 明细',
      denominator: '四大产品线季度净销售额',
      data: [
        {
          label: '经典便携装',
          values: [
            { series: '第二季同比', value: 18.4 },
            { series: '第三季同比', value: 26.2 },
          ],
        },
        {
          label: '冷萃风味盒',
          values: [
            { series: '第二季同比', value: 12.1 },
            { series: '第三季同比', value: 14.8 },
          ],
        },
        {
          label: '联名礼盒',
          values: [
            { series: '第二季同比', value: 9.6 },
            { series: '第三季同比', value: -6.4 },
          ],
        },
        {
          label: '低价尝鲜包',
          values: [
            { series: '第二季同比', value: -4.2 },
            { series: '第三季同比', value: -14.5 },
          ],
        },
      ],
    },
    {
      section: 'edgeCases',
      view_id: 'e04-combo-bar-line-negative',
      type: 'combo-bar-line',
      kicker: 'EDGE 04 · COMBO BAR-LINE WITH NEGATIVE BARS',
      title: '促销期净现金流转负并同步拖累复购率，随后两月企稳回升',
      subtitle: '月度净现金贡献（左轴柱，含负值）与复购率（右轴线）双轴对照',
      reading_guide: { focus: '先看负值柱体相对左轴零线的位置与右轴折线拐点。', comparison: '对照现金流转负月份与复购率低谷的同步性。', signal: '四月现金流与复购率双双触底后反弹。' },
      bar_label: '月度净贡献（万）',
      line_label: '月度复购率',
      bar_format: 'number',
      bar_unit: '万',
      bar_digits: 0,
      line_format: 'percent',
      line_input_scale: 'fraction',
      line_digits: 1,
      source: '边界验收样例 · 月度损益与留存表',
      denominator: '半年度连续经营月度样本',
      data: [
        { label: '1月', bar: 180, line: 0.42 },
        { label: '2月', bar: 120, line: 0.44 },
        { label: '3月', bar: -65, line: 0.39 },
        { label: '4月', bar: -140, line: 0.36, highlight: true },
        { label: '5月', bar: 95, line: 0.46 },
        { label: '6月', bar: 210, line: 0.51 },
      ],
    },
    {
      section: 'edgeCases',
      view_id: 'e05-funnel-non-monotonic',
      type: 'funnel',
      kicker: 'EDGE 05 · NON-MONOTONIC FUNNEL',
      title: '多入口回流使商详访问高于首屏曝光，检验非单调漏斗渲染与同源口径',
      subtitle: '跨入口种草至成交四阶段非单调转化漏斗',
      reading_guide: { focus: '先看第二阶段超过首阶段时的条宽与右侧转化标注。', comparison: '逐层对比各阶段规模及相对首阶段的占比。', signal: '非单调漏斗须保持 SVG 与 Markdown 数据表口径一致。' },
      format: 'compact',
      digits: 1,
      source: '边界验收样例 · 多入口归因表',
      denominator: '跨入口活动期独立访问人群',
      data: [
        { label: '首屏内容曝光', value: 100000 },
        { label: '商详页总访问', value: 128000, highlight: true },
        { label: '商品加购人数', value: 42000 },
        { label: '最终支付成交', value: 16800 },
      ],
    },
    {
      section: 'edgeCases',
      view_id: 'e06-heatmap-dup-a',
      type: 'heatmap',
      kicker: 'EDGE 06 · DUPLICATE-DIM HEATMAP A',
      title: '同报告第一张同尺寸热力矩阵：渠道 × 城市线级转化表现',
      subtitle: '三行三列矩阵甲（检验同尺寸多热力图渐变标识唯一性）',
      reading_guide: { focus: '先看右上角渐变色条与高值单元格对比。', comparison: '横向比较三类城市，纵向比较三类渠道。', signal: '与下一张同尺寸热力图共存时不可发生渐变标识冲突。' },
      format: 'percent',
      input_scale: 'fraction',
      digits: 1,
      source: '边界验收样例 · 矩阵甲',
      denominator: '各渠道 × 城市线级样本',
      data: [
        { row: '直营旗舰', column: '一线', value: 0.162, n: 240 },
        { row: '直营旗舰', column: '新一线', value: 0.134, n: 210 },
        { row: '直营旗舰', column: '二线', value: 0.098, n: 150 },
        { row: '垂类合作', column: '一线', value: 0.118, n: 190 },
        { row: '垂类合作', column: '新一线', value: 0.105, n: 175 },
        { row: '垂类合作', column: '二线', value: 0.082, n: 120 },
        { row: '综合平台', column: '一线', value: 0.074, n: 260 },
        { row: '综合平台', column: '新一线', value: 0.068, n: 230 },
        { row: '综合平台', column: '二线', value: 0.051, n: 140 },
      ],
    },
    {
      section: 'edgeCases',
      view_id: 'e07-heatmap-dup-b',
      type: 'heatmap',
      kicker: 'EDGE 07 · DUPLICATE-DIM HEATMAP B',
      title: '同报告第二张同尺寸热力矩阵：品类 × 价格带复购表现',
      subtitle: '三行三列矩阵乙（与矩阵甲尺寸完全相同）',
      reading_guide: { focus: '先看色阶图例与高复购单元格。', comparison: '在同文档中与矩阵甲并存以验证独立渐变标识。', signal: '两张同尺寸热力图须拥有互不碰撞的 SVG 内部标识。' },
      format: 'percent',
      input_scale: 'fraction',
      digits: 1,
      source: '边界验收样例 · 矩阵乙',
      denominator: '各品类 × 价格带复购样本',
      data: [
        { row: '竞速跑鞋', column: '高价带', value: 0.482, n: 180 },
        { row: '竞速跑鞋', column: '中价带', value: 0.415, n: 220 },
        { row: '竞速跑鞋', column: '入门带', value: 0.296, n: 110 },
        { row: '缓震训练', column: '高价带', value: 0.394, n: 160 },
        { row: '缓震训练', column: '中价带', value: 0.368, n: 280 },
        { row: '缓震训练', column: '入门带', value: 0.252, n: 195 },
        { row: '轻户外', column: '高价带', value: 0.341, n: 140 },
        { row: '轻户外', column: '中价带', value: 0.312, n: 205 },
        { row: '轻户外', column: '入门带', value: 0.218, n: 170 },
      ],
    },
  ];
}

function buildGalleryDataset({ includeEdgeCases = false } = {}) {
  const snapshotSha = sha256('quanti-box-22-chart-editorial-gallery-v3');
  const profile = {
    schema_version: '2.0',
    input: 'gallery-consulting-fixture.csv',
    snapshot: { sha256: snapshotSha, bytes: 4096 },
    row_count: 1840,
    column_count: 8,
    columns: [
      { name: 'region', non_null: 1840, missing: 0, inferred_type: 'string' },
      { name: 'channel', non_null: 1840, missing: 0, inferred_type: 'string' },
      { name: 'gmv', non_null: 1840, missing: 0, inferred_type: 'number' },
      { name: 'ctr', non_null: 1840, missing: 0, inferred_type: 'percent' },
    ],
  };

  const chartDefs = [
    {
      section: 'comparison',
      view_id: 'g01-bar',
      type: 'bar',
      kicker: '01 · BAR',
      title: '一线旗舰直营渠道单店月均营收领先行业基准近五成',
      subtitle: '2026年Q1各销售渠道单店月均营收对比（元）',
      reading_guide: { focus: '先看顶部纯黑直营旗舰柱长与深朱红直标值。', comparison: '以虚线行业基准为参照比较五类渠道。', signal: '仅直营旗舰与专业户外店越过基准线。' },
      benchmark: 350000,
      benchmark_label: '行业基准 35万',
      format: 'compact',
      unit: '元',
      digits: 1,
      source: '2026Q1 渠道运营台账',
      denominator: '全国 184 家在营门店',
      data: [
        { label: '一线城市核心商圈直营旗舰店', value: 524000, highlight: true },
        { label: '专业运动户外垂类集合店合作', value: 382000 },
        { label: '综合电商平台品牌官方旗舰店', value: 318000 },
        { label: '二线重点城市购物中心加盟店', value: 245000 },
        { label: '奥莱及季节性折扣清仓渠道', value: 168000 },
      ],
    },
    {
      section: 'comparison',
      view_id: 'g02-diverging-bar',
      type: 'diverging-bar',
      kicker: '02 · DIVERGING BAR',
      title: '专业竞速与高客单复购显著正增长，大促拉新客群留存大幅回落',
      subtitle: '2026Q1 对比 2025Q1 各客群复购率同比变动（百分点）',
      reading_guide: { focus: '先看零轴两侧纯黑正向与深朱红负向偏离。', comparison: '以零轴为无变化基线比较六类客群。', signal: '大促首单客群跌幅最大，拖累整体均值。' },
      format: 'percent',
      input_scale: 'percent',
      digits: 1,
      source: 'CRM 会员复购台账',
      denominator: '2025Q1–2026Q1 活跃会员',
      data: [
        { label: '专业马拉松竞速复购客群', value: 14.8, highlight: true },
        { label: '一线城市正价门店老客', value: 8.2 },
        { label: '会员社群高频互动用户', value: 5.4 },
        { label: '常规线上内容种草新客', value: -3.6 },
        { label: '三线及以下下沉市场新客', value: -14.2 },
        { label: '双十一大促低价首单客群', value: -23.5, highlight: true },
      ],
    },
    {
      section: 'comparison',
      view_id: 'g03-dot',
      type: 'dot',
      kicker: '03 · CLEVELAND DOT',
      title: '专业实测与长距离配速评测的互动转化率显著高于静态棚拍',
      subtitle: '各内容题材单篇笔记点击转化率（CTR）对比',
      reading_guide: { focus: '先看顶部深朱红焦点圆点位置。', comparison: '与虚线品类均值 8.0% 对比各项落点。', signal: '实测类题材转化率达到棚拍图集的 3 倍以上。' },
      benchmark: 0.08,
      benchmark_label: '品类均值 8%',
      format: 'percent',
      input_scale: 'fraction',
      digits: 1,
      source: '内容投放明细表',
      denominator: '1,840 篇商业合作笔记',
      data: [
        { label: '专业碳板跑鞋长距离实测', value: 0.146, highlight: true },
        { label: '大体重缓震护膝横向评测', value: 0.122 },
        { label: '城市轻户外通勤穿搭示范', value: 0.094 },
        { label: '新品开箱上脚初体验笔记', value: 0.071 },
        { label: '门店打卡与静态棚拍图集', value: 0.043 },
      ],
    },
    {
      section: 'comparison',
      view_id: 'g04-line',
      type: 'line',
      kicker: '04 · LINE WITH BAND & EVENTS',
      title: '3 月会员体系改版后次月留存率中枢抬升约 8 个百分点',
      subtitle: '月度核心客群次月留存率及 95% Bootstrap 置信带（纵轴非零起）',
      reading_guide: { focus: '先看 3 月改版事件竖线与深朱红高亮点。', comparison: '观察改版前后水平差及置信带是否重叠。', signal: '改版后留存中枢上移，但 6 月仍属统计未完整期。' },
      zero_baseline: false,
      format: 'percent',
      input_scale: 'fraction',
      digits: 1,
      y_label: '次月留存率（含 95% 置信带）',
      events: [{ label: '3月', text: '会员体系改版' }],
      shaded_periods: [{ start: '6月', end: '7月', label: '统计未完整期' }],
      source: 'CRM 月度队列留存表',
      denominator: '1–7 月活跃核心客群',
      data: [
        { label: '1月', value: 0.612, low: 0.585, high: 0.639 },
        { label: '2月', value: 0.625, low: 0.598, high: 0.652 },
        { label: '3月', value: 0.708, low: 0.682, high: 0.734, highlight: true },
        { label: '4月', value: 0.715, low: 0.690, high: 0.740 },
        { label: '5月', value: 0.698, low: 0.672, high: 0.724 },
        { label: '6月', value: 0.732, low: 0.698, high: 0.766 },
        { label: '7月', value: 0.741, low: 0.701, high: 0.781 },
      ],
    },
    {
      section: 'comparison',
      view_id: 'g05-scatter',
      type: 'scatter',
      kicker: '05 · SCATTER + TRENDLINE',
      title: '单篇投放花费与转化率呈轻微负相关，腰部垂类达人性价比更优',
      subtitle: '各达人层级单篇刊例价（元）与点击转化率（%）散点分布',
      reading_guide: { focus: '先看左上方深朱红低花费高转化节点。', comparison: '沿横轴花费上升方向对比各点相对趋势线的位置。', signal: '高价头部博主转化率并未随花费同步抬升。' },
      x_label: '单篇投放花费（元）',
      y_label: '点击转化率',
      x_format: 'currency',
      x_unit: '元',
      x_digits: 0,
      y_format: 'percent',
      y_input_scale: 'fraction',
      y_digits: 1,
      x_benchmark: 8000,
      x_benchmark_label: '花费中位 8,000元',
      trendline: true,
      source: '达人合作结算表',
      denominator: '8 个典型达人分层样本',
      data: [
        { label: '专业教练测评', x: 4800, y: 0.112, highlight: true },
        { label: '垂类腰部跑者', x: 3200, y: 0.098, highlight: true },
        { label: '装备党图文号', x: 6400, y: 0.086 },
        { label: '校园运动博主', x: 1800, y: 0.072 },
        { label: '中腰部探店号', x: 9500, y: 0.068 },
        { label: '泛生活时尚博主', x: 14200, y: 0.054 },
        { label: '头部综艺达人', x: 22500, y: 0.041 },
        { label: '明星跨界合作', x: 28000, y: 0.036 },
      ],
    },
    {
      section: 'comparison',
      view_id: 'g06-dumbbell',
      type: 'dumbbell',
      kicker: '06 · DUMBBELL',
      title: '详情页改版后高端竞速鞋加购率提升 9.5 个百分点，入门款小幅回落',
      subtitle: '商品详情页改版前后各产品线加购转化率对比',
      reading_guide: { focus: '先看实心深朱红终点相对空心起点的位移方向。', comparison: '在同一横轴上对比四条产品线的改版前后差值。', signal: '高端竞速与专业缓震显著右移，入门款左移。' },
      start_label: '改版前（Q4）',
      end_label: '改版后（Q1）',
      format: 'percent',
      input_scale: 'percent',
      digits: 1,
      source: '电商埋点转化表',
      denominator: '四条核心产品线详情页 UV',
      data: [
        { label: '专业碳板竞速跑鞋', start: 22.0, end: 31.5, highlight: true },
        { label: '大体重缓震训练鞋', start: 19.4, end: 24.8 },
        { label: '轻户外越野徒步鞋', start: 16.8, end: 19.1 },
        { label: '基础入门休闲慢跑鞋', start: 15.2, end: 12.9 },
      ],
    },
    {
      section: 'comparison',
      view_id: 'g07-slope',
      type: 'slope',
      kicker: '07 · SLOPEGRAPH',
      title: '直营旗舰与专业户外份额抬升，综合分销渠道同比收缩 5.4 个百分点',
      subtitle: '2025 Q4 至 2026 Q1 各渠道销售额占比位次与斜率变化',
      reading_guide: { focus: '先看纯黑上扬斜线与深朱红下行斜线。', comparison: '对照左列 2025 Q4 与右列 2026 Q1 占比及差值。', signal: '直营与户外双双攀升，综合平台分销明显下滑。' },
      start_label: '2025 Q4',
      end_label: '2026 Q1',
      format: 'percent',
      input_scale: 'percent',
      digits: 1,
      source: '财务渠道营收月报',
      denominator: '全渠道含税 GMV 占比',
      data: [
        { label: '直营官方旗舰店', start: 32.0, end: 41.5, highlight: true },
        { label: '专业户外渠道合作', start: 31.2, end: 34.8 },
        { label: '综合电商平台分销', start: 24.2, end: 18.8, highlight: true, tone: 'negative' },
        { label: '线下奥莱折扣渠道', start: 12.6, end: 12.2 },
      ],
    },
    {
      section: 'composition',
      view_id: 'g08-stacked-bar',
      type: 'stacked-bar',
      kicker: '08 · STACKED BAR',
      title: '华东大区内容总规模领先，专业实测与场景种草贡献超六成体量',
      subtitle: '各大区六类内容题材互动总量构成（次）',
      reading_guide: { focus: '先看柱端总和与最左侧纯黑专业实测段长度。', comparison: '横向比较三大区的总规模及深浅分段构成。', signal: '华东总量高且专业实测占比更厚，华北偏薄。' },
      format: 'compact',
      digits: 1,
      source: '区域社媒内容库',
      denominator: '2026Q1 三大区累计互动量',
      data: [
        {
          label: '华东核心大区',
          segments: [
            { label: '专业碳板跑鞋深度实测', value: 48000 },
            { label: '日常通勤穿搭场景种草', value: 34000 },
            { label: '新品开箱首晒体验笔记', value: 21000 },
            { label: '马拉松赛事活动纪实', value: 14000 },
            { label: '线下旗舰门店体验打卡', value: 9500 },
            { label: '其他长尾用户自发内容', value: 5500 },
          ],
        },
        {
          label: '华南增长大区',
          segments: [
            { label: '专业碳板跑鞋深度实测', value: 31000 },
            { label: '日常通勤穿搭场景种草', value: 28000 },
            { label: '新品开箱首晒体验笔记', value: 16000 },
            { label: '马拉松赛事活动纪实', value: 11000 },
            { label: '线下旗舰门店体验打卡', value: 8200 },
            { label: '其他长尾用户自发内容', value: 4800 },
          ],
        },
        {
          label: '华北成熟大区',
          segments: [
            { label: '专业碳板跑鞋深度实测', value: 22000 },
            { label: '日常通勤穿搭场景种草', value: 24000 },
            { label: '新品开箱首晒体验笔记', value: 14000 },
            { label: '马拉松赛事活动纪实', value: 9000 },
            { label: '线下旗舰门店体验打卡', value: 6500 },
            { label: '其他长尾用户自发内容', value: 4200 },
          ],
        },
      ],
    },
    {
      section: 'composition',
      view_id: 'g09-normalized-stacked-bar',
      type: 'normalized-stacked-bar',
      kicker: '09 · 100% STACKED BAR',
      title: '品牌 A 六成以上内容聚焦专业功能，竞品 B 与 C 明显偏向穿搭与促销',
      subtitle: '三个品牌内容结构 100% 占比拆解',
      reading_guide: { focus: '先看左端纯黑“专业功能”段落宽度差异。', comparison: '在同一 0–100% 尺度下对比三品牌内容重心。', signal: '品牌 A 的专业心智占比超出竞品 B 近 40 个百分点。' },
      source: '竞品公开笔记抽样表',
      denominator: '每品牌各 200 篇规范样本',
      data: [
        { label: '品牌 A（主攻专业线）', segments: [{ label: '专业功能实测', value: 62 }, { label: '场景穿搭种草', value: 26 }, { label: '价格促销卖点', value: 12 }] },
        { label: '竞品 B（泛生活化）', segments: [{ label: '专业功能实测', value: 23 }, { label: '场景穿搭种草', value: 52 }, { label: '价格促销卖点', value: 25 }] },
        { label: '竞品 C（折扣驱动）', segments: [{ label: '专业功能实测', value: 18 }, { label: '场景穿搭种草', value: 34 }, { label: '价格促销卖点', value: 48 }] },
      ],
    },
    {
      section: 'composition',
      view_id: 'g10-heatmap',
      type: 'heatmap',
      kicker: '10 · HEATMAP WITH DENOMINATORS',
      title: '专业实测在一线与新一线城市转化最高，且样本基数最充足',
      subtitle: '内容题材 × 城市线级点击转化率矩阵（含单元格样本量 n）',
      reading_guide: { focus: '先看左上角最深炭墨单元格及下方 n 值。', comparison: '同时横向跨城市、纵向跨题材对照色阶与分母。', signal: '高转化集中在一线/新一线专业实测，低线级小样本需谨慎外推。' },
      format: 'percent',
      input_scale: 'fraction',
      digits: 1,
      source: '内容投放明细交叉汇总',
      denominator: '各题材 × 城市线级曝光笔记数',
      data: [
        { row: '专业跑鞋深度实测', column: '一线城市', value: 0.148, n: 320 },
        { row: '专业跑鞋深度实测', column: '新一线城市', value: 0.126, n: 295 },
        { row: '专业跑鞋深度实测', column: '二线城市', value: 0.094, n: 180 },
        { row: '专业跑鞋深度实测', column: '三线及以下', value: 0.068, n: 64 },
        { row: '日常穿搭场景种草', column: '一线城市', value: 0.092, n: 410 },
        { row: '日常穿搭场景种草', column: '新一线城市', value: 0.104, n: 385 },
        { row: '日常穿搭场景种草', column: '二线城市', value: 0.088, n: 260 },
        { row: '日常穿搭场景种草', column: '三线及以下', value: 0.079, n: 145 },
        { row: '新品开箱初体验', column: '一线城市', value: 0.074, n: 210 },
        { row: '新品开箱初体验', column: '新一线城市', value: 0.071, n: 190 },
        { row: '新品开箱初体验', column: '二线城市', value: 0.063, n: 130 },
        { row: '新品开箱初体验', column: '三线及以下', value: 0.052, n: 72 },
        { row: '静态棚拍促销图集', column: '一线城市', value: 0.044, n: 175 },
        { row: '静态棚拍促销图集', column: '新一线城市', value: 0.048, n: 162 },
        { row: '静态棚拍促销图集', column: '二线城市', value: 0.041, n: 118 },
        { row: '静态棚拍促销图集', column: '三线及以下', value: 0.036, n: 58 },
      ],
    },
    {
      section: 'distribution',
      view_id: 'g11-histogram',
      type: 'histogram',
      kicker: '11 · HISTOGRAM (PRE-BINNED)',
      title: '单篇互动分布显著右偏，超过七成笔记集中在 500 次互动以下',
      subtitle: '1,840 篇笔记单篇总互动量预分箱频数分布',
      reading_guide: { focus: '先看纯黑众数区间 100–500。', comparison: '对比左侧主体区间与右侧 2k+ 长尾柱高。', signal: '极端高互动占比极小，不可用简单均值代表常态表现。' },
      x_label: '单篇互动量区间（次）',
      y_label: '笔记篇数',
      digits: 0,
      source: '全量笔记明细预分箱',
      denominator: '1,840 篇去重规范笔记',
      data: [
        { bin_label: '0–100', count: 520 },
        { bin_label: '100–500', count: 785, highlight: true },
        { bin_label: '500–1k', count: 290 },
        { bin_label: '1k–2k', count: 145 },
        { bin_label: '2k–5k', count: 72 },
        { bin_label: '5k+', count: 28 },
      ],
    },
    {
      section: 'distribution',
      view_id: 'g12-ecdf',
      type: 'ecdf',
      kicker: '12 · ECDF WITH P50 / P90',
      title: '成交客单价中位数位于 544 元，前 10% 高净值订单跨越 1,078 元门槛',
      subtitle: '订单成交金额累积分布函数（ECDF）与 P50 / P90 参考线',
      reading_guide: { focus: '先看 P50 与 P90 两条虚线交点标注。', comparison: '沿曲线斜率判断客单价最密集的爬升区间。', signal: '399–799 元区间最陡峭，承载近半数成交订单。' },
      x_label: '单笔订单成交金额（元）',
      y_label: '累计订单占比',
      format: 'currency',
      unit: '元',
      digits: 0,
      source: '订单成交明细表',
      denominator: '14,880 笔已支付订单',
      data: [
        { x: 199, cumulative_pct: 0.11 },
        { x: 399, cumulative_pct: 0.34 },
        { x: 599, cumulative_pct: 0.56 },
        { x: 799, cumulative_pct: 0.77 },
        { x: 1099, cumulative_pct: 0.91 },
        { x: 1499, cumulative_pct: 0.98 },
        { x: 1899, cumulative_pct: 1.0 },
      ],
    },
    {
      section: 'distribution',
      view_id: 'g13-box',
      type: 'box',
      kicker: '13 · 5-NUMBER BOXPLOT',
      title: '专业竞速鞋成交价中位数 999 元，且区间离散度显著宽于入门款',
      subtitle: '四类产品线成交价五数分布（最小值 / Q1 / 中位数 / Q3 / 最大值及离群点）',
      reading_guide: { focus: '先看箱体内部加粗中位竖线及右侧中位数列。', comparison: '对比四类产品的 IQR 箱体宽度与须线覆盖范围。', signal: '竞速线向上延伸至 1,899 元离群限定款，具备高溢价空间。' },
      format: 'currency',
      unit: '元',
      digits: 0,
      source: '订单成交明细表',
      denominator: '四条核心产品线已支付订单',
      data: [
        { label: '专业碳板竞速跑鞋', min: 649, q1: 829, median: 999, q3: 1199, max: 1499, outliers: [1899], highlight: true },
        { label: '大体重缓震训练鞋', min: 399, q1: 529, median: 629, q3: 769, max: 969 },
        { label: '轻户外越野徒步鞋', min: 459, q1: 589, median: 719, q3: 849, max: 1099 },
        { label: '基础入门休闲慢跑鞋', min: 199, q1: 269, median: 329, q3: 399, max: 529 },
      ],
    },
    {
      section: 'distribution',
      view_id: 'g14-interval',
      type: 'interval',
      kicker: '14 · CONFIDENCE INTERVAL',
      title: '仅视频深度测评与多图实测的 95% 置信区间整体位于零效应线右侧',
      subtitle: '各创意形式相对对照组的点击转化率提升估计及 95% 置信区间',
      reading_guide: { focus: '先看各误差棒是否跨越虚线 0% 无差异基准。', comparison: '对比点估计位置及右侧精确区间宽度。', signal: '纯商品促销图区间跨越 0%，当前无法排除无增益或负向影响。' },
      benchmark: 0,
      benchmark_label: '无差异 0%',
      format: 'percent',
      input_scale: 'percent',
      digits: 1,
      source: '分流创意对照测试',
      denominator: '四组独立创意分流样本',
      data: [
        { label: '视频深度上脚测评组', low: 4.4, mid: 8.6, high: 12.8, highlight: true },
        { label: '多图场景细节实测组', low: 1.2, mid: 4.1, high: 7.0 },
        { label: '达人口播开箱分享组', low: -0.9, mid: 1.8, high: 4.5 },
        { label: '纯商品促销海报组', low: -4.8, mid: -1.6, high: 1.6 },
      ],
    },
    {
      section: 'distribution',
      view_id: 'g15-strip',
      type: 'strip',
      kicker: '15 · STRIP + GROUP MEDIAN',
      title: '专业跑者社群内部互动分布更集中，中位数高出泛生活组近一倍',
      subtitle: '各内容创作者分组单篇互动量原始散点与组内中位竖线',
      reading_guide: { focus: '先看每组深朱红加粗中位竖线及右侧中位数。', comparison: '观察同组内散点离散范围与极端高值位置。', signal: '泛生活达人组仅靠少数极值点拉高均值，常态表现明显偏低。' },
      format: 'number',
      unit: '次',
      digits: 0,
      highlight: '专业跑者社群深度评测组',
      source: '创作者分层抽样明细',
      denominator: '三类创作者代表样本点',
      data: [
        { label: '专业跑者社群深度评测组', value: 840 },
        { label: '专业跑者社群深度评测组', value: 980 },
        { label: '专业跑者社群深度评测组', value: 1120 },
        { label: '专业跑者社群深度评测组', value: 1240 },
        { label: '专业跑者社群深度评测组', value: 1380 },
        { label: '专业跑者社群深度评测组', value: 1510 },
        { label: '专业跑者社群深度评测组', value: 1180 },
        { label: '装备测评图文垂类博主组', value: 620 },
        { label: '装备测评图文垂类博主组', value: 740 },
        { label: '装备测评图文垂类博主组', value: 890 },
        { label: '装备测评图文垂类博主组', value: 940 },
        { label: '装备测评图文垂类博主组', value: 1050 },
        { label: '装备测评图文垂类博主组', value: 780 },
        { label: '泛运动生活时尚达人种草组', value: 360 },
        { label: '泛运动生活时尚达人种草组', value: 440 },
        { label: '泛运动生活时尚达人种草组', value: 520 },
        { label: '泛运动生活时尚达人种草组', value: 590 },
        { label: '泛运动生活时尚达人种草组', value: 680 },
        { label: '泛运动生活时尚达人种草组', value: 1460 },
      ],
    },
    {
      section: 'multi',
      view_id: 'g16-small-multiple-line',
      type: 'small-multiple-line',
      kicker: '16 · SMALL MULTIPLE GRID',
      title: '华东与华南转化率持续爬升且显著跑赢全国同侪，东北与西北承压',
      subtitle: '六大区 1–6 月点击转化率多面板小多图（共享纵轴 + 浅灰同侪幽灵参照线）',
      reading_guide: { focus: '先看左上华东大区深朱红焦点主线及期末直标值。', comparison: '借助面板内浅灰同侪参照线与共享纵轴直接横向比对六区。', signal: '华东全程居于所有幽灵线顶部，东北与西北落在底部区间。' },
      format: 'percent',
      input_scale: 'fraction',
      digits: 1,
      source: '区域月度运营月报',
      denominator: '六大区 1–6 月商业投放笔记',
      data: [
        { label: '华东大区', highlight: true, points: [{ label: '1月', value: 0.088 }, { label: '2月', value: 0.096 }, { label: '3月', value: 0.118 }, { label: '4月', value: 0.124 }, { label: '5月', value: 0.121 }, { label: '6月', value: 0.132 }] },
        { label: '华南大区', points: [{ label: '1月', value: 0.076 }, { label: '2月', value: 0.081 }, { label: '3月', value: 0.094 }, { label: '4月', value: 0.098 }, { label: '5月', value: 0.105 }, { label: '6月', value: 0.112 }] },
        { label: '华北大区', points: [{ label: '1月', value: 0.072 }, { label: '2月', value: 0.068 }, { label: '3月', value: 0.079 }, { label: '4月', value: 0.082 }, { label: '5月', value: 0.080 }, { label: '6月', value: 0.085 }] },
        { label: '西南大区', points: [{ label: '1月', value: 0.061 }, { label: '2月', value: 0.066 }, { label: '3月', value: 0.074 }, { label: '4月', value: 0.078 }, { label: '5月', value: 0.081 }, { label: '6月', value: 0.084 }] },
        { label: '东北大区', points: [{ label: '1月', value: 0.054 }, { label: '2月', value: 0.051 }, { label: '3月', value: 0.056 }, { label: '4月', value: 0.059 }, { label: '5月', value: 0.057 }, { label: '6月', value: 0.060 }] },
        { label: '西北大区', points: [{ label: '1月', value: 0.048 }, { label: '2月', value: 0.050 }, { label: '3月', value: 0.053 }, { label: '4月', value: 0.052 }, { label: '5月', value: 0.055 }, { label: '6月', value: 0.058 }] },
      ],
    },
    {
      section: 'multi',
      view_id: 'g17-bubble',
      type: 'bubble',
      kicker: '17 · BUBBLE CHART',
      title: '碳板竞速与越野徒步效率与收藏双高，但内容供给规模偏薄',
      subtitle: '各细分品类单篇平均互动（X）× 收藏转化比（Y）× 笔记篇数（气泡大小）',
      reading_guide: { focus: '先看右上方深朱红焦点气泡及右上角气泡面积图例。', comparison: '同时比对横轴互动量、纵轴收藏比与气泡面积代表的供给量。', signal: '通勤穿搭供给最大但效率最低，碳板竞速供给稀缺却表现最佳。' },
      x_label: '单篇平均互动量',
      y_label: '收藏转化比',
      size_label: '笔记篇数',
      x_format: 'compact',
      x_digits: 1,
      y_format: 'percent',
      y_input_scale: 'fraction',
      y_digits: 1,
      size_digits: 0,
      source: '品类内容供给与表现表',
      denominator: '五大细分运动鞋品类',
      data: [
        { label: '碳板竞速', x: 2450, y: 0.245, size: 120, highlight: true },
        { label: '越野徒步', x: 1980, y: 0.268, size: 88 },
        { label: '缓震训练', x: 1620, y: 0.192, size: 340 },
        { label: '体测慢跑', x: 1320, y: 0.148, size: 210 },
        { label: '通勤穿搭', x: 960, y: 0.108, size: 520 },
      ],
    },
    {
      section: 'multi',
      view_id: 'g18-quadrant',
      type: 'quadrant',
      kicker: '18 · STRATEGIC QUADRANT',
      title: '马拉松备赛稳居高声量高意图象限，大体重护膝属高意图蓝海机会',
      subtitle: '核心沟通场景声量占比（X）× 高意图评论率（Y）× 预算规模（气泡）',
      reading_guide: { focus: '先看右上“重点加码”与左上“潜力蓝海”两象限气泡。', comparison: '以虚线行业中位十字基准划分四大战略象限。', signal: '城市轻户外预算最大但评论意图偏低，需优化种草话术。' },
      x_label: '场景内容声量占比',
      y_label: '高意图评论率',
      size_label: '投放预算（万）',
      x_format: 'percent',
      x_input_scale: 'percent',
      x_digits: 0,
      y_format: 'percent',
      y_input_scale: 'percent',
      y_digits: 1,
      x_benchmark: 22,
      y_benchmark: 12.5,
      quadrant_labels: ['高声量高意图 · 重点加码', '低声量高意图 · 潜力蓝海', '低声量低意图 · 观察收缩', '高声量低意图 · 优化转化'],
      source: '场景声量与评论意图汇总',
      denominator: '五大沟通场景 2026Q1 预算',
      data: [
        { label: '马拉松备赛实测', x: 32, y: 18.4, size: 86, highlight: true },
        { label: '大体重护膝缓震', x: 15, y: 16.5, size: 42, highlight: true },
        { label: '城市轻户外穿搭', x: 36, y: 8.6, size: 112 },
        { label: '梅雨季防滑通勤', x: 11, y: 13.8, size: 28 },
        { label: '校园体测基础款', x: 14, y: 7.2, size: 35 },
      ],
    },
    {
      section: 'consulting',
      view_id: 'g19-waterfall',
      type: 'waterfall',
      kicker: '19 · WATERFALL BRIDGE',
      title: '竞速新品增量与直营毛利抬升完全对冲投放上涨，净利增加 114 万元',
      subtitle: '2025 至 2026 年度营业利润桥接贡献拆解（元）',
      reading_guide: { focus: '先看纯黑正向增量柱与深朱红负向损耗柱的净差。', comparison: '沿虚线桥接轨迹从左侧基期追踪至右侧期末总计。', signal: '产品升级带来 +277 万正向贡献，净抵消 -163 万成本压力。' },
      format: 'compact',
      unit: '元',
      digits: 1,
      y_label: '利润贡献额（元）',
      source: '管理会计损益分解表',
      denominator: '全渠道年度经营利润',
      data: [
        { label: '2025 基期利润', value: 4200000, kind: 'start' },
        { label: '核心跑鞋增量', value: 1850000, kind: 'delta' },
        { label: '直营毛利提升', value: 920000, kind: 'delta' },
        { label: '投放费用上升', value: -1150000, kind: 'delta' },
        { label: '折扣退货损耗', value: -480000, kind: 'delta' },
        { label: '2026 期末利润', value: 5340000, kind: 'total' },
      ],
    },
    {
      section: 'consulting',
      view_id: 'g20-funnel',
      type: 'funnel',
      kicker: '20 · CONVERSION FUNNEL',
      title: '曝光到详情页点击环节流失 85.1%，是全链路最大转化瓶颈',
      subtitle: '社媒内容种草至电商成交五阶段转化漏斗（含总转化率与环节流失）',
      reading_guide: { focus: '先看右侧砖红高亮的最大流失环节标注。', comparison: '逐层比较左侧条长衰减与右侧相邻环节转化率。', signal: '详情页到加购与加购到支付转化健康，优化重点应前置至首图点击。' },
      format: 'compact',
      digits: 1,
      source: '全链路埋点归因表',
      denominator: '125 万独立曝光人群',
      data: [
        { label: '笔记总曝光人数', value: 1250000 },
        { label: '内容详情页点击', value: 186000, highlight: true },
        { label: '商品卡片访问', value: 78120 },
        { label: '加入购物车人数', value: 37200 },
        { label: '最终支付成交', value: 14880 },
      ],
    },
    {
      section: 'consulting',
      view_id: 'g21-combo-bar-line',
      type: 'combo-bar-line',
      kicker: '21 · COMBO BAR + LINE',
      title: '4–5 月放量铺帖后点击转化率反而回落，6 月缩量精选后效率回升',
      subtitle: '1–6 月笔记发帖规模（左轴柱）与平均点击转化率（右轴线）双轴对照',
      reading_guide: { focus: '先看实黑折线在 3 月深朱红高点后于 4–5 月放量期下行。', comparison: '对照石灰柱高代表的发帖放量与折线代表的单篇转化效率。', signal: '单纯扩量稀释单篇效率，需控制发帖质量门槛。' },
      bar_label: '月度发帖量（篇）',
      line_label: '平均点击转化率',
      bar_format: 'number',
      bar_unit: '篇',
      bar_digits: 0,
      line_format: 'percent',
      line_input_scale: 'fraction',
      line_digits: 1,
      source: '月度投放复盘台账',
      denominator: '1–6 月全渠道商业笔记',
      data: [
        { label: '1月', bar: 120, line: 0.044 },
        { label: '2月', bar: 148, line: 0.049 },
        { label: '3月', bar: 210, line: 0.062, highlight: true },
        { label: '4月', bar: 295, line: 0.053 },
        { label: '5月', bar: 345, line: 0.046 },
        { label: '6月', bar: 240, line: 0.059 },
      ],
    },
    {
      section: 'consulting',
      view_id: 'g22-grouped-bar',
      type: 'grouped-bar',
      kicker: '22 · GROUPED BAR',
      title: '专业竞速线在四大区毛利率均领先基础线 20 个百分点以上',
      subtitle: '四大销售区域 × 三条产品线毛利率分组对照（%）',
      reading_guide: { focus: '先看每组最左侧纯黑专业竞速线柱高。', comparison: '组内比较三条产品线毛利差，组间比较区域稳定性。', signal: '专业竞速线在所有大区均稳居 58% 以上高毛利带。' },
      format: 'percent',
      input_scale: 'percent',
      digits: 1,
      highlight_series: '专业竞速线',
      y_label: '毛利率',
      source: '区域品类损益表',
      denominator: '四大区 2026Q1 净销售额',
      data: [
        {
          label: '华东核心大区',
          values: [
            { series: '专业竞速线', value: 64.5 },
            { series: '缓震慢跑线', value: 52.8 },
            { series: '休闲基础线', value: 41.2 },
          ],
        },
        {
          label: '华南增长大区',
          values: [
            { series: '专业竞速线', value: 61.2 },
            { series: '缓震慢跑线', value: 50.4 },
            { series: '休闲基础线', value: 39.6 },
          ],
        },
        {
          label: '华北成熟大区',
          values: [
            { series: '专业竞速线', value: 59.4 },
            { series: '缓震慢跑线', value: 49.1 },
            { series: '休闲基础线', value: 38.4 },
          ],
        },
        {
          label: '西南潜力大区',
          values: [
            { series: '专业竞速线', value: 58.1 },
            { series: '缓震慢跑线', value: 47.6 },
            { series: '休闲基础线', value: 37.2 },
          ],
        },
      ],
    },
  ];
  if (includeEdgeCases) {
    chartDefs.push(...buildEdgeCaseChartDefs());
  }

  const plan = {
    schema_version: '1.0',
    context_id: 'editorial-chart-gallery-22',
    tier: 'quick',
    decision_question: '验证全部 22 种定量咨询图表的出版级视觉系统、动态留白、防碰撞与单源编译质量。',
    decision_context: {
      known: ['涵盖排序、偏离、时序、分布、构成、多维及商业桥接/漏斗/双轴/分组四类高频场景'],
      unknown: ['图鉴采用模拟商业样例数据，用于工程与视觉验真，不代表特定企业经营结论'],
    },
    primary_method: 'descriptive-comparative',
    secondary_methods: ['time-series', 'cohort-funnel'],
    classification_enabled: false,
    viability: { status: 'ok', fatal_override_approved: false, fork_scope: null },
    dedup_policy: { entity_key: null, policy: 'none' },
    metric_contracts: [
      {
        contract_id: 'gallery-metric',
        observation_unit: '模拟业务聚合单元',
        definition: '用于 22 图表视觉验收的标准化商业样例指标',
        denominator: '各图显式声明的样本分母',
        allowed_uses: ['出版级视觉系统与渲染工艺验收'],
        forbidden_uses: ['真实商业决策归因'],
      },
    ],
    planned_views: chartDefs.map((c) => ({
      view_id: c.view_id,
      relation: c.title,
      status: 'keep',
      omission_reason: null,
    })),
    confirmation_scope: '确认范围：本图鉴覆盖全部 22 种定量图表类型与出版级外壳验收，采用模拟商业样例数据，不作外部业务归因。',
  };

  const planText = `${JSON.stringify(plan, null, 2)}\n`;
  const results = {
    schema_version: '3.1',
    input: {
      data_snapshot_sha256: snapshotSha,
      plan_sha256: sha256(planText),
      dataset_manifest_sha256: null,
      transformation_version: 'gallery-v3.1',
    },
    results: {
      'chart-count': { contract_id: 'gallery-metric', kind: 'scalar', value: chartDefs.length },
      'flagship-rev': { contract_id: 'gallery-metric', kind: 'scalar', value: 524000 },
      'retention-peak': { contract_id: 'gallery-metric', kind: 'scalar', value: 0.741 },
      'profit-lift': { contract_id: 'gallery-metric', kind: 'scalar', value: 1140000 },
    },
  };

  const sectionBuckets = {
    comparison: [],
    composition: [],
    distribution: [],
    multi: [],
    consulting: [],
    edgeCases: [],
  };

  for (const def of chartDefs) {
    const seriesId = `series-${def.view_id}`;
    results.results[seriesId] = {
      contract_id: 'gallery-metric',
      kind: 'series',
      value: def.data,
    };
    const { data, section, ...chartSpec } = def;
    sectionBuckets[section].push({
      ...chartSpec,
      result_refs: ['chart-count'],
      data_ref: seriesId,
    });
  }

  const spec = {
    schema_version: '3.1',
    context_id: 'editorial-chart-gallery-22',
    title: '定量决策分析 · 全量 22 种出版级图表图鉴',
    subtitle: '瑞士国际主义出版风（Swiss Editorial）统一视觉家族与五条硬工艺底线全量实测。',
    tier: 'quick',
    confirmation_scope: plan.confirmation_scope,
    meta: {
      '视觉体系': '瑞士国际主义出版风（Swiss Editorial）',
      '覆盖范围': '全量 22 种内联 SVG 图表',
      '样例口径': '模拟运动品牌商业运营数据',
      '编译引擎': 'planners-quanti-box v3',
    },
    metrics: {
      'chart-count': { result_id: 'chart-count', unit: '种', digits: 0, format: 'number' },
      'flagship-rev': { result_id: 'flagship-rev', unit: '元', digits: 1, format: 'compact' },
      'retention-peak': { result_id: 'retention-peak', format: 'percent', input_scale: 'fraction', digits: 1 },
      'profit-lift': { result_id: 'profit-lift', unit: '元', digits: 1, format: 'compact' },
    },
    facts: [
      {
        fact_id: 'f-comparison',
        type: 'fact',
        robustness_status: 'verified',
        title: '排名、偏离、时序与起止对比共涵盖七类基础分析图型',
        text: '直营旗舰月均营收达 {{metric:flagship-rev}}，核心客群改版后最高留存达 {{metric:retention-peak}}，全部刻度与直接标注保持同源格式。',
        result_refs: ['flagship-rev', 'retention-peak'],
        source: '图鉴模拟运营台账',
        limitations: ['模拟数据仅用于检验排版、刻度格式化与防碰撞能力'],
      },
      {
        fact_id: 'f-composition',
        type: 'fact',
        robustness_status: 'verified',
        title: '结构构成与交叉矩阵完整支持自动折行图例与分母标注',
        text: '堆叠条形、全比例堆叠与热力矩阵全部采用炭墨至石灰单色阶，并在高对比单元格上自动切换反白字色。',
        result_refs: ['chart-count'],
        source: '图鉴模拟内容库',
        limitations: ['细小分段自动隐藏内部文字避免溢出'],
      },
      {
        fact_id: 'f-distribution',
        type: 'fact',
        robustness_status: 'verified',
        title: '分布与不确定性图型全部直出中位数、分位或置信区间',
        text: '预分箱直方、ECDF、五数箱线、误差棒与分布点带共同覆盖偏态与离散度表达，避免单根均值柱掩盖极值。',
        result_refs: ['chart-count'],
        source: '图鉴模拟明细分布',
        limitations: ['非概率抽样样本的区间仅描述样本内波动'],
      },
      {
        fact_id: 'f-multi',
        type: 'fact',
        robustness_status: 'verified',
        title: '多维面板与战略矩阵原生支持共享纵轴、幽灵参照线与气泡面积图例',
        text: '小多图网格、气泡图与四象限矩阵通过二维碰撞避让算法保持标签清晰可读。',
        result_refs: ['chart-count'],
        source: '图鉴模拟区域与场景表',
        limitations: ['高密度散点自动只标注重点项与代表项'],
      },
      {
        fact_id: 'f-consulting',
        type: 'fact',
        robustness_status: 'verified',
        title: '新增瀑布桥接、转化漏斗、双轴组合与分组柱图补齐商业高频场景',
        text: '利润桥接净增 {{metric:profit-lift}}，全套 {{metric:chart-count}} 图表同步生成可审计 Markdown 底层数据表。',
        result_refs: ['profit-lift', 'chart-count'],
        source: '图鉴模拟损益与漏斗表',
        limitations: ['双轴图须明确左右轴颜色与单位绑定以防误读'],
      },
    ],
    judgments: [
      {
        judgment_id: 'j-gallery-hero',
        title: '全部 {{metric:chart-count}} 定量咨询图表统一收敛至出版级编辑视觉体系，零装饰噪声且图形事实与数据逐点对齐',
        fact_refs: ['f-comparison', 'f-consulting'],
        result_refs: ['chart-count', 'flagship-rev', 'retention-peak', 'profit-lift'],
        interpretation: '以严格等比出版栏宽、紧凑实像素字阶、五阶暖建筑石灰色阶与唯一低饱和克制朱红焦点替代高饱和多色块与顶栏按钮盒，使决策者在三秒内锁定关键对比。',
        decision_change: '后续所有定量交付统一由本编译器单源输出 HTML 与完整 Markdown，禁止手工拼接或退回旧壳样式。',
        counterevidence: ['极高类别数或超长多语言混合标签在极窄移动端仍可能触发折行省略，需要按需切分附录表格。'],
        limitation: '本图鉴数据为结构化验收样例，仅证明图表视觉与单源编译能力，不用于真实企业经营决策。',
        claim_status: 'verified',
        action_status: 'direct',
        action: '逐张目检全部 {{metric:chart-count}} 图鉴 PNG 与首屏、窄屏移动端及打印稿，确认零裁切与零重叠后固化为基线。',
      },
      {
        judgment_id: 'j-composition',
        title: '构成与矩阵图通过自动折行图例与单元格分母标注消除跨类别误读',
        fact_refs: ['f-composition'],
        result_refs: ['chart-count'],
        interpretation: '将样本量 n 直接并入热力单元格，避免读者把小样本高比例误当成主力增长机会。',
        decision_change: '凡交叉表与占比对比必须显式携带分母并采用低饱和单色阶。',
        counterevidence: ['当分类维度列数过多时，热力图即便倾斜表头也会过密，应先做维度归并。'],
        limitation: '占比构成仅反映样本内结构，不可直接外推全市场份额。',
        claim_status: 'verified',
        action_status: 'no-action',
      },
      {
        judgment_id: 'j-distribution',
        title: '分布与不确定性图型完整呈现偏态、区间与个体离散，防止均值错觉',
        fact_refs: ['f-distribution'],
        result_refs: ['chart-count'],
        interpretation: '通过五数箱线、P50/P90 参照与高置信区间，使异常高值和零效应边界一目了然。',
        decision_change: '面对右偏互动或小样本实验数据时，优先输出分布/区间图而非单均值条形图。',
        counterevidence: ['小样本下分位数本身存在抽样波动，需配合样本量与区间宽度共同解读。'],
        limitation: '图鉴分布样例为合成数据，仅用于验证渲染几何与刻度精度。',
        claim_status: 'verified',
        action_status: 'test-first',
        action: '在真实业务盲测集上复核右偏分布与区间图标签排布。',
      },
      {
        judgment_id: 'j-multi',
        title: '多面板小多图与二维矩阵用空间拓扑替代多色折线堆叠',
        fact_refs: ['f-multi'],
        result_refs: ['chart-count'],
        interpretation: '小多图共享纵轴配合浅灰幽灵参照线，既保留全局对照又彻底消灭意大利面折线缠绕。',
        decision_change: '超过三条时间序列比较时默认路由至 small-multiple-line 而非单图多色折线。',
        counterevidence: ['面板数超过九宫格上限时会拉长页面阅读路径，建议精选核心组并将其余收入附录表。'],
        limitation: '二维象限基准线采用样本中位数或业务阈值，象限标签不构成因果定论。',
        claim_status: 'verified',
        action_status: 'no-action',
      },
      {
        judgment_id: 'j-consulting',
        title: '瀑布图、漏斗图、双轴组合与分组柱图直接支撑商业归因拆解与效率诊断',
        fact_refs: ['f-consulting'],
        result_refs: ['profit-lift', 'chart-count'],
        interpretation: '四种商业高频图型自带连接桥、环节流失率、双轴同色绑定与焦点高亮系列，大幅压缩管理层读图时间。',
        decision_change: '利润拆解、链路流失与量效背离诊断直接采用对应原生图型编译。',
        counterevidence: ['双轴图若随意缩放右轴仍可能夸大波动，渲染器已通过轴压扁守卫加以约束。'],
        limitation: '所有组合与拆解图均遵循同一数据单源原则，禁止手写裸数。',
        claim_status: 'conditional',
        action_status: 'data-needed',
        action: '在后续真实企业损益与投放漏斗数据中开展端到端 Forward Test 回归。',
      },
    ],
    hero: {
      judgment_id: 'j-gallery-hero',
      eyebrow: 'EDITORIAL DATA-VIZ GALLERY · 22 CHARTS',
      answer: '本图鉴在同一份单文件离线报告内完整渲染全部 {{metric:chart-count}} 内联 SVG 定量图表，逐项校验 High Data-Ink Ratio、Monochrome-plus-One、Direct Labeling、Whisper Axes 与 Tabular Hierarchy 五组领词。',
      evidence: [
        '核心排序与时序样例：直营旗舰月均营收 {{metric:flagship-rev}}，改版后核心客群最高次月留存 {{metric:retention-peak}}。',
        '商业桥接样例：产品升级与毛利提升带动年度营业利润净增 {{metric:profit-lift}}。',
        '全部 {{metric:chart-count}} 图表同步编译 Markdown 底层数据表并锁定逐点 SHA-256 指纹。',
      ],
      kpis: [
        { label: '内联 SVG 图型总数', metric: 'chart-count', note: '18 项全面修虫 + 4 项新增' },
        { label: '直营旗舰月均营收', metric: 'flagship-rev', note: '模拟样例最高渠道' },
        { label: '改版后留存峰值', metric: 'retention-peak', note: '非零基线 + 95% 置信带' },
        { label: '利润桥接净增量', metric: 'profit-lift', note: '瀑布图正向抵消负向' },
      ],
      conclusions: [
        { judgment_id: 'j-gallery-hero', summary: '比较、偏离、时序与坡度图核心对比。', target: 'sec-comparison' },
        { judgment_id: 'j-distribution', summary: '构成矩阵与分布不确定性完整覆盖。', target: 'sec-distribution' },
        { judgment_id: 'j-consulting', summary: '小多图、战略矩阵与商业桥接漏斗图型。', target: 'sec-consulting' },
      ],
    },
    sections: [
      {
        id: 'sec-comparison',
        judgment_id: 'j-gallery-hero',
        nav: '01–07 对比与时序',
        lede: '覆盖有序条形、双向偏离、Cleveland 点图、带置信带/事件折线、双轴散点、哑铃与真双端坡度图。',
        fact_refs: ['f-comparison'],
        charts: sectionBuckets.comparison,
        table: {
          title: '核心渠道与留存样例指标摘要（验证文字左对齐折行与数字右对齐等宽）',
          columns: ['分析视角', '焦点指标值', '核心边界说明'],
          rows: [
            ['一线城市核心商圈直营旗舰店单店月均表现', { metric: 'flagship-rev' }, '仅反映直营旗舰样本，不可直接外推低线级加盟店'],
            ['会员体系改版后次月核心留存率峰值表现', { metric: 'retention-peak' }, '6–7 月仍处于统计未完整期，需待完整周期复算'],
            ['年度营业利润桥接净增贡献额', { metric: 'profit-lift' }, '模拟管理会计口径，用于验证瀑布图桥接渲染'],
          ],
          note: '表格遵循水平发丝线分隔、文字自动换行、数值右对齐 tabular-nums 规范。',
        },
      },
      {
        id: 'sec-composition',
        judgment_id: 'j-composition',
        nav: '08–10 构成与矩阵',
        lede: '覆盖多行折行图例堆叠条形、全比例构成条形与带样本分母标注热力矩阵。',
        fact_refs: ['f-composition'],
        charts: sectionBuckets.composition,
      },
      {
        id: 'sec-distribution',
        judgment_id: 'j-distribution',
        nav: '11–15 分布与区间',
        lede: '覆盖预分箱直方、P50/P90 ECDF、五数箱线、置信区间误差棒与动态留白分布点带。',
        fact_refs: ['f-distribution'],
        charts: sectionBuckets.distribution,
      },
      {
        id: 'sec-multi',
        judgment_id: 'j-multi',
        nav: '16–18 多面板与矩阵',
        lede: '覆盖多面板小多图网格、带面积图例气泡图与四象限战略矩阵。',
        fact_refs: ['f-multi'],
        charts: sectionBuckets.multi,
      },
      {
        id: 'sec-consulting',
        judgment_id: 'j-consulting',
        nav: '19–22 新增商业图型',
        lede: '覆盖瀑布桥接、转化漏斗、双轴组合与多系列分组柱图四种咨询高频图型。',
        fact_refs: ['f-consulting'],
        charts: sectionBuckets.consulting,
      },
      ...(includeEdgeCases
        ? [{
            id: 'sec-edge-cases',
            judgment_id: 'j-consulting',
            nav: 'E1–E7 视觉盲区边界',
            lede: '覆盖负值条形、横向与竖向负值分组柱、负值双轴组合、非单调漏斗与同尺寸双热力图六类边界压力测试。',
            fact_refs: ['f-consulting'],
            charts: sectionBuckets.edgeCases,
          }]
        : []),
    ],
    methodology: [
      {
        title: '视觉体系与硬工艺校验说明',
        content: [
          '采用克制出版图表语法（Restrained Editorial Chart Craft）：1:1 696px 纸白零圆角图板、10–11.5px 实像素字阶、五阶暖建筑石灰色阶与唯一低饱和克制朱红（#AE3A28）单点焦点。',
          '所有 SVG 图表由单一确定性编译器生成，内置中文宽度动态留白、两行折行、确定性防碰撞与轴压扁熔断。',
        ],
      },
    ],
    next_steps: ['在无头 Chromium 中逐张导出全部 {{metric:chart-count}} 图鉴 PNG 并完成视觉逐张验收。'],
  };

  return { profile, plan, planText, results, spec, chartCount: chartDefs.length };
}

function main(argv) {
  const parsed = parseStrictArgs(argv, {
    booleans: ['--smoke', '--include-edge-cases'],
    values: ['--out'],
  });
  if (parsed.help) {
    console.log(HELP.trimEnd());
    return 0;
  }
  const outArg = strFlag(parsed.flags, '--out');
  if (!outArg) cliFail(`缺少 --out <OUTPUT_DIR>。\n\n${HELP.trimEnd()}`);

  const outDir = path.resolve(outArg);
  fs.mkdirSync(outDir, { recursive: true });

  const includeEdgeCases = Boolean(parsed.flags['--include-edge-cases']);
  const { profile, planText, results, spec, chartCount } = buildGalleryDataset({ includeEdgeCases });
  fs.writeFileSync(path.join(outDir, 'data-profile.json'), `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(outDir, 'plan.json'), planText, 'utf8');
  fs.writeFileSync(path.join(outDir, 'analysis-results.json'), `${JSON.stringify(results, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(outDir, 'report-spec.json'), `${JSON.stringify(spec, null, 2)}\n`, 'utf8');

  const runStep = (args) => {
    const res = spawnSync(process.execPath, [QUANTI_CLI, ...args], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
    if (res.status !== 0) {
      if (res.stdout) process.stderr.write(res.stdout);
      if (res.stderr) process.stderr.write(res.stderr);
      cliFail(`quanti.mjs ${args.join(' ')} failed with exit ${res.status}`, 1);
    }
    return res.stdout;
  };

  runStep(['check', outDir, '--stage', 'preflight']);
  runStep(['render', outDir]);
  runStep(['check', outDir, '--stage', 'final']);

  let smokeOut = null;
  if (parsed.flags['--smoke']) {
    smokeOut = runStep(['visual-smoke', outDir, '--per-chart', '--out', path.join(outDir, 'screenshots')]);
  }

  console.log(JSON.stringify({
    ok: true,
    out_dir: outDir,
    html: path.join(outDir, 'analysis-report.html'),
    markdown: path.join(outDir, 'analysis-report.md'),
    charts: chartCount,
    include_edge_cases: includeEdgeCases,
    ...(smokeOut ? { visual_smoke: smokeOut.trim() } : {}),
  }, null, 2));
  return 0;
}

try {
  process.exit(main(process.argv.slice(2)));
} catch (err) {
  if (err instanceof CliExit) {
    if (err.stdout !== null) console.log(err.stdout);
    if (err.stderr !== null) console.error(err.stderr);
    process.exit(err.code);
  }
  console.error(err?.message || String(err));
  process.exit(1);
}
