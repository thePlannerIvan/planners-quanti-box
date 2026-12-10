#!/usr/bin/env node
/**
 * Behavioral & property tests for Ticket #08:
 *   1. Single unified number formatter (formatChartNumber / formatTickValue / compileMetrics),
 *      Intl.NumberFormat caching, zero "5万万元" / duplicate units, and p=0.0001 long-float allowlist.
 *   2. Thin Cartesian/benchmark primitives & all 4 negative-value bar chart bug fixes + box/diverging/interval/scatter/bubble benchmarks.
 *   3. Single-source funnel & ECDF derivation + unique deterministic heatmap gradient IDs.
 *   4. Swiss Editorial visual family invariants (zero BI blue #1E5B88, zero white halos, sharp 0px data geometry).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  chartTableRows,
  estimateTextWidth,
  formatChartNumber,
  formatNumber,
  formatTickValue,
  renderChartSvg,
  validateCompiledSvg,
} from './lib/charts.mjs';
import { compileMetrics, compileReportArtifacts } from './lib/render-core.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const resolveDatum = (item, prefix = '') => {
  const value = item?.[prefix || 'value'];
  return { ...formatChartNumber(value, item), metricId: null };
};
const plainText = (v) => String(v ?? '');

test('Slice 1: unified formatter keeps currency/compact/percent identical across data labels, ticks, and compileMetrics, and prevents 5万万元', () => {
  // 1. currency must NOT diverge between data label, axis tick, and compileMetrics
  const currencyCases = [
    { value: 50000, format: 'currency', unit: '元', digits: 0, expected: '50,000元' },
    { value: 18500, format: 'currency', unit: '元', digits: 0, expected: '18,500元' },
    { value: 50000, format: 'currency', unit: '万元', digits: 1, expected: '50,000万元' },
  ];
  for (const c of currencyCases) {
    const labelOut = formatChartNumber(c.value, c).formatted;
    const tickOut = formatTickValue(c.value, c);
    const compiled = compileMetrics(
      { metrics: { m1: { result_id: 'r1', format: c.format, unit: c.unit, digits: c.digits } } },
      { results: { r1: { kind: 'scalar', value: c.value } } },
    ).m1.formatted;
    assert.equal(labelOut, c.expected, `formatChartNumber(${c.value}, ${c.format}, ${c.unit})`);
    assert.equal(tickOut, c.expected, `formatTickValue(${c.value}, ${c.format}, ${c.unit}) diverged from data label`);
    assert.equal(compiled, c.expected, `compileMetrics(${c.value}, ${c.format}, ${c.unit}) diverged`);
  }

  // 2. compact with unit already containing 万 / 亿 must NEVER produce "5万万元" or "5亿亿元"
  const compactNoDupCases = [
    { value: 50000, format: 'compact', unit: '万元', digits: 1 },
    { value: 50000, format: 'compact', unit: '万', digits: 1 },
    { value: 500000000, format: 'compact', unit: '亿元', digits: 1 },
    { value: 500000000, format: 'compact', unit: '亿', digits: 1 },
  ];
  for (const c of compactNoDupCases) {
    const labelOut = formatChartNumber(c.value, c).formatted;
    const tickOut = formatTickValue(c.value, c);
    const compiled = compileMetrics(
      { metrics: { m1: { result_id: 'r1', format: c.format, unit: c.unit, digits: c.digits } } },
      { results: { r1: { kind: 'scalar', value: c.value } } },
    ).m1.formatted;
    assert.equal(/万万|亿亿/.test(labelOut), false, `formatChartNumber produced duplicate Chinese magnitude: ${labelOut}`);
    assert.equal(/万万|亿亿/.test(tickOut), false, `formatTickValue produced duplicate Chinese magnitude: ${tickOut}`);
    assert.equal(/万万|亿亿/.test(compiled), false, `compileMetrics produced duplicate Chinese magnitude: ${compiled}`);
    assert.equal(labelOut, tickOut, `compact label (${labelOut}) vs tick (${tickOut}) diverged`);
    assert.equal(labelOut, compiled, `compact label (${labelOut}) vs compileMetrics (${compiled}) diverged`);
  }

  // 3. compact with plain unit '元' still compacts cleanly and identically across all 3 paths
  assert.equal(formatChartNumber(50000, { format: 'compact', unit: '元', digits: 1 }).formatted, '5万元');
  assert.equal(formatTickValue(50000, { format: 'compact', unit: '元', digits: 1 }), '5万元');
  assert.equal(
    compileMetrics(
      { metrics: { m1: { result_id: 'r1', format: 'compact', unit: '元', digits: 1 } } },
      { results: { r1: { kind: 'scalar', value: 50000 } } },
    ).m1.formatted,
    '5万元',
  );

  // 4. validateCompiledSvg catches duplicate Chinese magnitude units (/万万|亿亿|%%|元元|篇篇|次次/)
  assert.throws(
    () => validateCompiledSvg('<svg><text x="10" y="20">5万万元</text></svg>', 'dup-wan'),
    /duplicate unit/i,
  );
  assert.throws(
    () => validateCompiledSvg('<svg><text x="10" y="20">2亿亿元</text></svg>', 'dup-yi'),
    /duplicate unit/i,
  );
});

test('Slice 1B: validateCompiledSvg allows p=0.0001 / p < 0.0001 / R²=0.0001 while still rejecting IEEE long-float garbage', () => {
  // Legitimate statistical notation in chart title / labels MUST NOT crash renderChartSvg!
  const chartWithP = {
    type: 'bar',
    title: '核心渠道转化率显著高于对照组 (p=0.0001, R²=0.8421)',
    benchmark: 10,
    benchmark_label: '显著阈值 p < 0.0001',
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    data: [
      { label: '实验组', value: 18.2, format: 'percent', input_scale: 'percent', digits: 1, highlight: true },
      { label: '对照组', value: 11.4, format: 'percent', input_scale: 'percent', digits: 1 },
    ],
  };
  const svg = renderChartSvg(chartWithP, { resolveDatum, plainText });
  assert.ok(svg.includes('p=0.0001'), 'chart title p=0.0001 must render cleanly');
  assert.ok(svg.includes('p &lt; 0.0001'), 'benchmark label p < 0.0001 must render cleanly');

  // Even 5-decimal p-value p < 0.00001 must be allowed
  assert.doesNotThrow(() => validateCompiledSvg('<svg><title>检验结果 p &lt; 0.00001</title><text x="10" y="20">p=0.00001</text></svg>', 'p5'));

  // Actual IEEE float garbage or raw >=5 decimal unrounded floats MUST still fail-fast!
  assert.throws(
    () => validateCompiledSvg('<svg><text x="10" y="20">0.30000000000000004</text></svg>', 'ieee'),
    /long float/i,
  );
  assert.throws(
    () => validateCompiledSvg('<svg><text x="10" y="20">12.34567%</text></svg>', 'raw5'),
    /long float/i,
  );
  assert.throws(
    () => validateCompiledSvg('<svg><rect x="10.12345" y="10" width="20" height="10"/></svg>', 'geom'),
    /long float/i,
  );
});

test('Slice 2A: negative bar, vertical/horizontal grouped-bar, combo-bar-line, and stacked-bar anchor strictly at 0 and avoid label collisions', () => {
  // 1. renderBarChart with negatives reserves left space so -18.4% never overlaps category label
  const negBarSvg = renderChartSvg({
    type: 'bar',
    title: '含负值渠道条形图',
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    data: [
      { label: '私域老客复购', value: 16.8, format: 'percent', input_scale: 'percent', digits: 1, highlight: true },
      { label: '达人低价团购', value: -9.5, format: 'percent', input_scale: 'percent', digits: 1 },
      { label: '大促跨店满减', value: -18.4, format: 'percent', input_scale: 'percent', digits: 1 },
    ],
  }, { resolveDatum, plainText });
  const barRowXs = [...negBarSvg.matchAll(/<text x="([\d.]+)"[^>]*text-anchor="end"[^>]*class="chart-label"/g)].map((m) => Number(m[1]));
  const maxBarRowX = Math.max(...barRowXs);
  const neg18Match = negBarSvg.match(/<text x="([\d.]+)"[^>]*text-anchor="end"[^>]*>-18\.4%<\/text>/);
  assert.ok(neg18Match, 'negative bar chart must render -18.4% with text-anchor="end"');
  const neg18LeftEdge = Number(neg18Match[1]) - estimateTextWidth('-18.4%', 12.5);
  assert.ok(
    neg18LeftEdge > maxBarRowX + 10,
    `negative bar label left edge (${neg18LeftEdge.toFixed(1)}) overlaps category label right edge (${maxBarRowX})`,
  );

  // 2. renderGroupedBarChart (vertical) with negatives anchors bars at y(0), positive UP, negative DOWN
  const vertGroupedSvg = renderChartSvg({
    type: 'grouped-bar',
    title: '竖向负值分组柱',
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    highlight_series: '第三季同比',
    data: [
      {
        label: '经典便携装',
        values: [
          { series: '第二季同比', value: 18.4, format: 'percent', input_scale: 'percent', digits: 1 },
          { series: '第三季同比', value: 26.2, format: 'percent', input_scale: 'percent', digits: 1 },
        ],
      },
      {
        label: '低价尝鲜包',
        values: [
          { series: '第二季同比', value: -4.2, format: 'percent', input_scale: 'percent', digits: 1 },
          { series: '第三季同比', value: -14.5, format: 'percent', input_scale: 'percent', digits: 1 },
        ],
      },
    ],
  }, { resolveDatum, plainText });
  const vgAxisMatch = vertGroupedSvg.match(/<line x1="[\d.]+" y1="([\d.]+)" x2="[\d.]+" y2="([\d.]+)" class="axis"\/>/);
  assert.ok(vgAxisMatch, 'vertical grouped-bar must render horizontal zero axis');
  const vgZeroY = Number(vgAxisMatch[1]);
  const extractRectByTitle = (svg, titleSubstr) => {
    const re = new RegExp(`<rect x="([\\d.]+)" y="([\\d.]+)" width="([\\d.]+)" height="([\\d.]+)"[^>]*><title>[^<]*${titleSubstr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^<]*<\\/title><\\/rect>`);
    const m = svg.match(re);
    assert.ok(m, `missing rect with title matching "${titleSubstr}"`);
    return { x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) };
  };
  const posBar = extractRectByTitle(vertGroupedSvg, '26.2%');
  const negSmall = extractRectByTitle(vertGroupedSvg, '-4.2%');
  const negLarge = extractRectByTitle(vertGroupedSvg, '-14.5%');
  assert.ok(Math.abs((posBar.y + posBar.h) - vgZeroY) <= 1.5, `positive bar bottom (${posBar.y + posBar.h}) must anchor at zeroY (${vgZeroY})`);
  assert.ok(Math.abs(negSmall.y - vgZeroY) <= 1.5, `negative bar (-4.2%) top (${negSmall.y}) must anchor at zeroY (${vgZeroY})`);
  assert.ok(Math.abs(negLarge.y - vgZeroY) <= 1.5, `negative bar (-14.5%) top (${negLarge.y}) must anchor at zeroY (${vgZeroY})`);
  assert.ok(negLarge.h > negSmall.h + 10, `larger negative bar (-14.5%, h=${negLarge.h}) must extend further down than -4.2% (h=${negSmall.h})`);
  const neg145Lbl = vertGroupedSvg.match(/<text x="[\d.]+" y="([\d.]+)"[^>]*>-14\.5%<\/text>/);
  assert.ok(neg145Lbl && Number(neg145Lbl[1]) > vgZeroY + negLarge.h, 'negative vertical bar value label must sit below bar bottom');

  // 3. renderComboBarLineChart with negative bars anchors bars at yBar(0)
  const comboNegSvg = renderChartSvg({
    type: 'combo-bar-line',
    title: '含负值双轴组合图',
    bar_label: '月度净贡献（万）',
    line_label: '复购率',
    bar_format: 'number',
    bar_unit: '万',
    bar_digits: 0,
    line_format: 'percent',
    line_input_scale: 'fraction',
    line_digits: 1,
    data: [
      { label: '1月', bar: 180, line: 0.42 },
      { label: '3月', bar: -65, line: 0.39 },
      { label: '4月', bar: -140, line: 0.36, highlight: true },
      { label: '6月', bar: 210, line: 0.51 },
    ],
  }, { resolveDatum, plainText });
  const comboAxisMatch = comboNegSvg.match(/<line x1="[\d.]+" y1="([\d.]+)" x2="[\d.]+" y2="([\d.]+)" class="axis"\/>/);
  assert.ok(comboAxisMatch, 'combo-bar-line must render zero axis');
  const comboZeroY = Number(comboAxisMatch[1]);
  const comboPos = extractRectByTitle(comboNegSvg, '210万');
  const comboNeg65 = extractRectByTitle(comboNegSvg, '-65万');
  const comboNeg140 = extractRectByTitle(comboNegSvg, '-140万');
  assert.ok(Math.abs((comboPos.y + comboPos.h) - comboZeroY) <= 1.5, `combo positive bar bottom must anchor at zeroY (${comboZeroY})`);
  assert.ok(Math.abs(comboNeg65.y - comboZeroY) <= 1.5, `combo -65万 bar top (${comboNeg65.y}) must anchor at zeroY (${comboZeroY})`);
  assert.ok(Math.abs(comboNeg140.y - comboZeroY) <= 1.5, `combo -140万 bar top (${comboNeg140.y}) must anchor at zeroY (${comboZeroY})`);
  assert.ok(comboNeg140.h > comboNeg65.h + 10, `combo -140万 bar (h=${comboNeg140.h}) must be taller than -65万 (h=${comboNeg65.h})`);

  // 4. renderGroupedBarChart (horizontal) honors x_min/x_max, reserves negative space, places negative labels LEFT with text-anchor="end"
  const horizGroupedSvg = renderChartSvg({
    type: 'grouped-bar',
    orientation: 'horizontal',
    title: '横向负值分组柱',
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    x_min: -30,
    x_max: 40,
    highlight_series: '第三季同比',
    data: [
      {
        label: '经典便携装',
        values: [
          { series: '第二季同比', value: 18.4, format: 'percent', input_scale: 'percent', digits: 1 },
          { series: '第三季同比', value: 26.2, format: 'percent', input_scale: 'percent', digits: 1 },
        ],
      },
      {
        label: '低价尝鲜包',
        values: [
          { series: '第二季同比', value: -4.2, format: 'percent', input_scale: 'percent', digits: 1 },
          { series: '第三季同比', value: -14.5, format: 'percent', input_scale: 'percent', digits: 1 },
        ],
      },
    ],
  }, { resolveDatum, plainText });
  const hgZeroMatch = horizGroupedSvg.match(/<line x1="([\d.]+)" y1="[\d.]+" x2="([\d.]+)" y2="[\d.]+" class="axis"\/>/);
  assert.ok(hgZeroMatch, 'horizontal grouped-bar must render vertical zero axis');
  const hgZeroX = Number(hgZeroMatch[1]);
  const hgNeg145 = horizGroupedSvg.match(/<text x="([\d.]+)"[^>]*text-anchor="end"[^>]*>-14\.5%<\/text>/);
  assert.ok(hgNeg145, 'horizontal grouped-bar negative value -14.5% must use text-anchor="end" on the left side');
  assert.ok(Number(hgNeg145[1]) < hgZeroX - 20, `horizontal grouped-bar negative label x=${hgNeg145[1]} must sit LEFT of zeroX=${hgZeroX}`);
  const hgRowXs = [...horizGroupedSvg.matchAll(/<text x="([\d.]+)"[^>]*text-anchor="end"[^>]*class="chart-label"/g)].map((m) => Number(m[1]));
  const hgNegLeftEdge = Number(hgNeg145[1]) - estimateTextWidth('-14.5%', 11.5);
  assert.ok(hgNegLeftEdge > Math.max(...hgRowXs) + 8, 'horizontal grouped-bar negative label must not collide with category label');
  // x_min=-30, x_max=40 must render -30% or 40% bounds (not auto-shrunk to -20%..30%)
  assert.ok(horizGroupedSvg.includes('-30%') || horizGroupedSvg.includes('40%'), 'horizontal grouped-bar must honor explicit x_min/x_max');

  // 5. renderStackedChart handles negative segments honestly (non-zero width left of 0 + net total) and normalized rejects negatives
  const negStackedSvg = renderChartSvg({
    type: 'stacked-bar',
    title: '含负值堆叠条形图',
    format: 'number',
    digits: 0,
    data: [
      {
        label: '华东大区',
        segments: [
          { label: '新增贡献', value: 80, format: 'number', digits: 0 },
          { label: '退货流失', value: -20, format: 'number', digits: 0 },
        ],
      },
      {
        label: '华南大区',
        segments: [
          { label: '新增贡献', value: 50, format: 'number', digits: 0 },
          { label: '退货流失', value: -35, format: 'number', digits: 0 },
        ],
      },
    ],
  }, { resolveDatum, plainText });
  const stZeroMatch = negStackedSvg.match(/<line x1="([\d.]+)" y1="[\d.]+" x2="([\d.]+)" y2="[\d.]+" class="axis"\/>/);
  assert.ok(stZeroMatch, 'stacked-bar with negatives must render zero axis');
  const stZeroX = Number(stZeroMatch[1]);
  const stNegRect = extractRectByTitle(negStackedSvg, '退货流失: -20');
  const stPosRect = extractRectByTitle(negStackedSvg, '新增贡献: 80');
  assert.ok(stNegRect.w > 10, `negative stacked segment must render visible width (>10px), got ${stNegRect.w}`);
  assert.ok(stNegRect.x + stNegRect.w <= stZeroX + 1.5, 'negative stacked segment must plot LEFT of zeroX');
  assert.ok(stPosRect.x >= stZeroX - 1.5, 'positive stacked segment must plot RIGHT of zeroX');
  assert.ok(negStackedSvg.includes('>60<') && negStackedSvg.includes('>15<'), 'stacked-bar with negatives must display honest net totals (60 and 15)');

  assert.throws(
    () => renderChartSvg({
      type: 'normalized-stacked-bar',
      title: '非法负值占比堆叠',
      data: [{ label: 'A', segments: [{ label: '正', value: 80 }, { label: '负', value: -20 }] }],
    }, { resolveDatum, plainText }),
    /negative/i,
    'normalized-stacked-bar must fail-fast on negative segment values',
  );
});

test('Slice 2B: box benchmark renders line+label, and right-edge benchmarks flip anchor cleanly across diverging-bar, interval, scatter, bubble', () => {
  // 1. Box chart actually draws benchmark line AND label!
  const boxSvg = renderChartSvg({
    type: 'box',
    title: '箱线图基准线验证',
    benchmark: 1200,
    benchmark_label: '行业目标 1,200元',
    format: 'currency',
    unit: '元',
    digits: 0,
    data: [
      { label: '竞速线', min: 600, q1: 800, median: 1000, q3: 1150, max: 1300, highlight: true, format: 'currency', unit: '元', digits: 0 },
      { label: '缓震线', min: 350, q1: 500, median: 620, q3: 760, max: 900, format: 'currency', unit: '元', digits: 0 },
    ],
  }, { resolveDatum, plainText });
  assert.ok(boxSvg.includes('class="benchmark"'), 'box chart must render benchmark dashed line when chart.benchmark is finite');
  assert.ok(boxSvg.includes('行业目标 1,200元'), 'box chart must render benchmark label');

  // 2. Right-edge benchmark flips to text-anchor="end" on diverging-bar, interval, scatter, bubble
  const divRightBench = renderChartSvg({
    type: 'diverging-bar',
    title: '右边界基准偏离图',
    benchmark: 20,
    x_max: 20,
    benchmark_label: '高标杆目标 20%',
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    data: [
      { label: '渠道A', value: 18, format: 'percent', input_scale: 'percent', digits: 1, highlight: true },
      { label: '渠道B', value: -12, format: 'percent', input_scale: 'percent', digits: 1 },
    ],
  }, { resolveDatum, plainText });
  assert.match(divRightBench, /text-anchor="end"[^>]*class="benchmark-label"[^>]*>高标杆目标 20%<\/text>/, 'diverging-bar right-edge benchmark must flip to text-anchor="end"');

  const intRightBench = renderChartSvg({
    type: 'interval',
    title: '右边界基准误差棒',
    benchmark: 14,
    x_max: 14,
    benchmark_label: '显著阈值 14%',
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    data: [
      { label: '实验组', low: 5, mid: 9, high: 13, format: 'percent', input_scale: 'percent', digits: 1 },
      { label: '对照组', low: -2, mid: 1, high: 4, format: 'percent', input_scale: 'percent', digits: 1 },
    ],
  }, { resolveDatum, plainText });
  assert.match(intRightBench, /text-anchor="end"[^>]*class="benchmark-label"[^>]*>显著阈值 14%<\/text>/, 'interval right-edge benchmark must flip to text-anchor="end"');

  const scatRightBench = renderChartSvg({
    type: 'scatter',
    title: '散点右边界基准',
    x_benchmark: 98,
    x_max: 100,
    x_benchmark_label: '投放上限 98',
    y_benchmark: 50,
    y_benchmark_label: '转化目标 50',
    data: [
      { label: 'A', x: 20, y: 30 },
      { label: 'B', x: 95, y: 65 },
    ],
  }, { resolveDatum, plainText });
  assert.match(scatRightBench, /text-anchor="end"[^>]*class="benchmark-label"[^>]*>投放上限 98<\/text>/, 'scatter right-edge x_benchmark must flip to text-anchor="end"');

  const bubbleBench = renderChartSvg({
    type: 'bubble',
    title: '气泡双基准标注',
    x_benchmark: 95,
    x_max: 100,
    x_benchmark_label: 'X高标杆 95',
    y_benchmark: 60,
    y_benchmark_label: 'Y高标杆 60',
    data: [
      { label: '甲', x: 20, y: 30, size: 10 },
      { label: '乙', x: 90, y: 70, size: 40, highlight: true },
    ],
  }, { resolveDatum, plainText });
  assert.ok(bubbleBench.includes('X高标杆 95'), 'bubble chart must render x_benchmark_label');
  assert.ok(bubbleBench.includes('Y高标杆 60'), 'bubble chart must render y_benchmark_label');
  assert.match(bubbleBench, /text-anchor="end"[^>]*class="benchmark-label"[^>]*>X高标杆 95<\/text>/, 'bubble right-edge x_benchmark must flip to text-anchor="end"');
});

test('Slice 3A: funnel single-source derivation aligns non-monotonic SVG & table and skips red highlight when all drops <= 0', () => {
  const nonMonoFunnel = {
    type: 'funnel',
    title: '非单调回流漏斗',
    format: 'compact',
    digits: 1,
    data: [
      { label: '首屏内容曝光', value: 100000, format: 'compact', digits: 1 },
      { label: '商详页总访问', value: 128000, format: 'compact', digits: 1, highlight: true },
      { label: '商品加购人数', value: 42000, format: 'compact', digits: 1 },
      { label: '最终支付成交', value: 16800, format: 'compact', digits: 1 },
    ],
  };
  const tableRows = chartTableRows(nonMonoFunnel, resolveDatum);
  const svg = renderChartSvg(nonMonoFunnel, { resolveDatum, plainText });
  // Table & SVG MUST agree 100% on % of first stage: 100%, 128%, 42%, 16.8%
  assert.deepEqual(tableRows.map((r) => r[2]), ['100%', '128%', '42%', '16.8%']);
  for (const pct of ['(100%)', '(128%)', '(42%)', '(16.8%)']) {
    assert.ok(svg.includes(pct), `funnel SVG must show first-stage ratio ${pct} matching table`);
  }
  assert.equal(svg.includes('(78.1%)'), false, 'funnel SVG must NOT rescale ofTop by max stage (78.1%)');
  assert.ok(svg.includes('↑'), 'non-monotonic expansion step must render upward indicator instead of fake drop');

  // All-increasing funnel (zero drops) must NOT highlight step 1 with is-negative
  const allIncFunnel = {
    type: 'funnel',
    title: '全递增阶段测试',
    format: 'number',
    digits: 0,
    data: [
      { label: '阶段1', value: 100, format: 'number', digits: 0 },
      { label: '阶段2', value: 120, format: 'number', digits: 0 },
      { label: '阶段3', value: 150, format: 'number', digits: 0 },
    ],
  };
  const incSvg = renderChartSvg(allIncFunnel, { resolveDatum, plainText });
  assert.equal(incSvg.includes('is-negative'), false, 'funnel with all drop <= 0 must not falsely mark step 1 is-negative');
});

test('Slice 3B: ECDF determines fraction vs percent scale at series level (fixing [0.5, 10, 50, 100] inversion)', () => {
  const ecdfChart = {
    type: 'ecdf',
    title: '系列级百分比尺度 ECDF',
    format: 'number',
    digits: 0,
    data: [
      { x: 10, cumulative_pct: 0.5, format: 'number', digits: 0 },
      { x: 20, cumulative_pct: 10, format: 'number', digits: 0 },
      { x: 30, cumulative_pct: 50, format: 'number', digits: 0 },
      { x: 40, cumulative_pct: 100, format: 'number', digits: 0 },
    ],
  };
  const tableRows = chartTableRows(ecdfChart, resolveDatum);
  assert.deepEqual(tableRows.map((r) => r[1]), ['0.5%', '10%', '50%', '100%'], 'ECDF table must treat 0.5 in [0.5,10,50,100] as 0.5%, not 50%');

  const svg = renderChartSvg(ecdfChart, { resolveDatum, plainText });
  const polyMatch = svg.match(/<polyline points="([^"]+)" class="line"\/>/);
  assert.ok(polyMatch, 'pre-computed ECDF must render polyline');
  const ys = polyMatch[1].trim().split(/\s+/).map((pair) => Number(pair.split(',')[1]));
  assert.equal(ys.length, 4);
  // In SVG coordinates, larger y = lower on screen (closer to 0%); curve must rise monotonically (ys strictly decreasing)
  assert.ok(ys[0] > ys[1] && ys[1] > ys[2] && ys[2] > ys[3], `ECDF curve inverted! y coords: ${JSON.stringify(ys)}`);
});

test('Slice 3C: same-dimension heatmaps generate unique, collision-free, 100% deterministic gradient IDs', () => {
  const makeHm = (viewId, title, offset) => ({
    type: 'heatmap',
    view_id: viewId,
    title,
    format: 'percent',
    input_scale: 'fraction',
    digits: 1,
    data: [
      { row: 'R1', column: 'C1', value: 0.1 + offset, format: 'percent', input_scale: 'fraction', digits: 1 },
      { row: 'R1', column: 'C2', value: 0.2 + offset, format: 'percent', input_scale: 'fraction', digits: 1 },
      { row: 'R2', column: 'C1', value: 0.3 + offset, format: 'percent', input_scale: 'fraction', digits: 1 },
      { row: 'R2', column: 'C2', value: 0.4 + offset, format: 'percent', input_scale: 'fraction', digits: 1 },
    ],
  });
  const hmA = makeHm('hm-a', '矩阵甲', 0);
  const hmB = makeHm('hm-b', '矩阵乙', 0.15);
  const hmSameDataDifferentView = makeHm('hm-c', '矩阵甲', 0);

  const svgA1 = renderChartSvg(hmA, { resolveDatum, plainText, chartIndex: 1 });
  const svgA2 = renderChartSvg(hmA, { resolveDatum, plainText, chartIndex: 1 });
  const svgB = renderChartSvg(hmB, { resolveDatum, plainText, chartIndex: 2 });
  const svgC = renderChartSvg(hmSameDataDifferentView, { resolveDatum, plainText, chartIndex: 3 });

  const gradIdOf = (svg) => {
    const m = svg.match(/<linearGradient id="([^"]+)"/);
    assert.ok(m, 'heatmap must render linearGradient');
    return m[1];
  };
  const idA1 = gradIdOf(svgA1);
  const idA2 = gradIdOf(svgA2);
  const idB = gradIdOf(svgB);
  const idC = gradIdOf(svgC);

  assert.equal(idA1, idA2, 'heatmap gradient ID must be 100% deterministic across repeated renders');
  assert.notEqual(idA1, idB, `two same-dimension heatmaps collided on gradient id="${idA1}"`);
  assert.notEqual(idA1, idC, `two heatmaps with different view_id collided on gradient id="${idA1}"`);
  assert.ok(svgA1.includes(`url(#${idA1})`) && svgB.includes(`url(#${idB})`));
});

test('Slice 4: Swiss Editorial visual family invariants (zero BI blue, zero white halos, sharp 0px bars/plates) & deterministic compileReportArtifacts', () => {
  const shellHtml = fs.readFileSync(path.join(ROOT, 'assets', 'report-shell.html'), 'utf8');
  const styleMatch = shellHtml.match(/<style>([\s\S]*?)<\/style>/i);
  assert.ok(styleMatch, 'report-shell.html must have inline <style>');
  const css = styleMatch[1];

  // Zero legacy BI blue, old cold gray paper, brick red, low-contrast #787872, decorative colored top strips, heavy white halos, or decorative border-left
  for (const forbidden of [
    /#1e5b88/i,
    /#f7f8f9/i,
    /#b84a39/i,
    /#787872/i,
    /border-top\s*:\s*[23]px\s+solid\s+(?:var\(--accent\)|#B8321A)/i,
    /paint-order\s*:\s*stroke/i,
    /border-left\s*:/i,
  ]) {
    assert.equal(forbidden.test(css), false, `report-shell.html CSS must not match ${forbidden}`);
  }
  // Exact approved Swiss Editorial token set
  for (const [token, val] of [
    ['--paper', '#FAFAF8'],
    ['--surface', '#FFFFFF'],
    ['--surface-subtle', '#F6F6F2'],
    ['--ink', '#111111'],
    ['--ink-secondary', '#4A4A45'],
    ['--ink-muted', '#686862'],
    ['--grid-hairline', '#F1F1EC'],
    ['--rule-subtle', '#E8E8E2'],
    ['--axis-strong', '#111111'],
    ['--accent', '#B8321A'],
    ['--accent-soft', '#FAF1EF'],
    ['--bar-neutral', '#C9C9C3'],
    ['--bar-contrast', '#73736D'],
    ['--radius-data', '0px'],
  ]) {
    assert.match(
      css,
      new RegExp(`${token}\\s*:\\s*${val}`, 'i'),
      `report-shell.html missing exact Swiss token ${token}: ${val}`,
    );
  }

  // Representative SVGs across Swiss-updated renderers must emit ZERO BI blue (#1e5b88), ZERO old #b84a39, ZERO low-contrast #787872, ZERO rx="..." rounded data bars
  const sampleCharts = [
    { type: 'bar', title: 'bar', data: [{ label: 'A', value: 10, highlight: true }, { label: 'B', value: -5 }] },
    { type: 'histogram', title: 'hist', data: [{ bin_label: '0-10', count: 12, highlight: true }, { bin_label: '10-20', count: 8 }] },
    { type: 'waterfall', title: 'wf', data: [{ label: '期初', value: 100, kind: 'start' }, { label: '增量', value: 30, kind: 'delta' }, { label: '损耗', value: -20, kind: 'delta' }, { label: '期末', value: 110, kind: 'total' }] },
    { type: 'slope', title: 'slope', data: [{ label: 'A', start: 40, end: 25, highlight: true }, { label: 'B', start: 20, end: 35 }] },
    { type: 'small-multiple-line', title: 'sm', data: [{ label: 'S1', highlight: true, points: [{ label: '1月', value: 10 }, { label: '2月', value: 15 }] }, { label: 'S2', points: [{ label: '1月', value: 8 }, { label: '2月', value: 11 }] }] },
    { type: 'funnel', title: 'fn', data: [{ label: '曝光', value: 1000 }, { label: '点击', value: 300, highlight: true }] },
    { type: 'heatmap', title: 'hm', data: [{ row: 'R1', column: 'C1', value: 10 }, { row: 'R1', column: 'C2', value: 30 }] },
  ];
  for (const ch of sampleCharts) {
    const svg = renderChartSvg(ch, { resolveDatum, plainText });
    assert.equal(/#1e5b88|#b84a39|#395268|#787872/i.test(svg), false, `${ch.type} SVG still contains legacy blue/brick/low-contrast color`);
    assert.equal(/\brx="/i.test(svg), false, `${ch.type} SVG must use sharp 0px data geometry (zero rx= rounded rects)`);
  }

  // Deterministic compileReportArtifacts produces byte-exact identical HTML & Markdown across repeated invocations
  // AND uses crisp Chinese section labels (ZERO decorative English DECISION REPORT / METHOD / NEXT / APPENDIX)
  const fxDir = path.join(ROOT, 'evals', 'fixtures');
  const specText = fs.readFileSync(path.join(fxDir, 'smoke-report-spec.json'), 'utf8');
  const resultsText = fs.readFileSync(path.join(fxDir, 'smoke-analysis-results.json'), 'utf8');
  const planText = fs.readFileSync(path.join(fxDir, 'smoke-plan.json'), 'utf8');
  const specObj = JSON.parse(specText);
  delete specObj.hero.eyebrow;
  specObj.next_steps = ['补采完整周期数据复算'];
  const payload = {
    specText,
    resultsText,
    planText,
    spec: specObj,
    results: JSON.parse(resultsText),
    plan: JSON.parse(planText),
    templateHtml: shellHtml,
  };
  const run1 = compileReportArtifacts(payload);
  const run2 = compileReportArtifacts(payload);
  assert.equal(run1.valid, true);
  assert.equal(run1.html, run2.html, 'compileReportArtifacts HTML must be 100% deterministic');
  assert.equal(run1.markdown, run2.markdown, 'compileReportArtifacts Markdown must be 100% deterministic');
  assert.equal(run1.htmlSha256, run2.htmlSha256);
  assert.match(run1.html, /<p class="eyebrow">定量决策分析<\/p>/, 'default eyebrow must be Chinese 定量决策分析');
  assert.match(run1.html, /<div class="section-number">方法与边界<\/div>/, 'method section label must be Chinese 方法与边界');
  assert.match(run1.html, /<div class="section-number">后续行动<\/div>/, 'next section label must be Chinese 后续行动');
  for (const forbiddenLabel of ['>DECISION REPORT<', '>METHOD<', '>NEXT<', '>APPENDIX<']) {
    assert.equal(run1.html.includes(forbiddenLabel), false, `rendered Quanti HTML must not contain decorative English label ${forbiddenLabel}`);
  }
});
