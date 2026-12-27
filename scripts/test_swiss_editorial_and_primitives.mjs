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
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHART_CRAFT_TOKENS,
  CHART_TYPES,
  OKLCH_MINERAL_PALETTE,
  chartTableRows,
  estimateTextWidth,
  formatChartNumber,
  formatNumber,
  formatTickValue,
  renderChartSvg,
  validateCompiledSvg,
  wrapChartSubtitleLines,
  wrapChartTitleLines,
  wrapLabelLines,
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

  // Zero legacy BI blue, old cold gray paper, brick red, old #B8321A vermilion, #111 dark hero slab, low-contrast #787872, decorative colored top strips, or heavy white halos
  for (const forbidden of [
    /#1e5b88/i,
    /#f7f8f9/i,
    /#b84a39/i,
    /#b8321a/i,
    /#787872/i,
    /border-top\s*:\s*[23]px\s+solid\s+(?:var\(--accent\)|#AE3A28|#B8321A)/i,
    /paint-order\s*:\s*stroke/i,
  ]) {
    assert.equal(forbidden.test(css), false, `report-shell.html CSS must not match ${forbidden}`);
  }
  // Cards & quote zones must NOT carry decorative border-left strips (only intentional 2px left hairline on .chart-reading-guide and .toc-link)
  for (const cardSel of [/\.judgment-card\b[^}]*border-left\s*:/i, /\.hero-action\b[^}]*border-left\s*:/i, /\.quali-evidence-zone\b[^}]*border-left\s*:/i, /\.finding\b[^}]*border-left\s*:/i]) {
    assert.equal(cardSel.test(css), false, `report-shell.html CSS must not apply decorative border-left to ${cardSel}`);
  }
  assert.match(css, /\.chart-reading-guide\b[^}]*border-left\s*:\s*2px\s+solid/i, '1-line reading_guide must use quiet 2px left hairline');
  assert.match(css, /\.toc-link\b[^}]*border-left\s*:\s*2px\s+solid/i, 'left TOC rail links must use 2px left indicator track');
  assert.match(css, /max-width\s*:\s*696px/i, 'SVG wrapper must cap chart width at 696px (1:1 editorial width)');
  assert.match(css, /760px/, 'editorial main column must target ~760px width');
  assert.match(css, /@media\s*\(\s*min-width\s*:\s*1120px\s*\)/i, 'desktop sticky left TOC rail breakpoint must activate at >=1120px');
  assert.match(css, /@media\s+print[\s\S]*\.toc-rail[^{]*\{[^}]*display\s*:\s*none/i, 'print CSS must hide left TOC rail');

  // Exact approved Wave 1 Swiss Paper-White Briefing token set
  for (const [token, val] of [
    ['--paper', '#FAFAF8'],
    ['--plate', '#FFFFFF'],
    ['--surface', '#FFFFFF'],
    ['--ink', '#1A1A18'],
    ['--ink-secondary', '#4A4A45'],
    ['--ink-muted', '#767670'],
    ['--grid-hairline', '#EFEFE9'],
    ['--rule-subtle', '#E2E2DA'],
    ['--axis-strong', '#1A1A18'],
    ['--accent', '#AE3A28'],
    ['--accent-soft', '#FAF2F0'],
    ['--radius-data', '0px'],
  ]) {
    assert.match(
      css,
      new RegExp(`${token}\\s*:\\s*${val}`, 'i'),
      `report-shell.html missing exact Wave 1 Swiss token ${token}: ${val}`,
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
  assert.match(run1.html, /<aside class="toc-rail"[^>]*>[\s\S]*href="#hero-summary"[\s\S]*href="#scale"[\s\S]*href="#sensitivity"[\s\S]*href="#method"[\s\S]*href="#next-steps"/, 'left TOC rail must link conclusions, sections, method appendix, and next steps');
  assert.match(run1.html, /class="toc-toggle"/, 'mobile collapsible TOC toggle must be present');
  for (const forbiddenLabel of ['>DECISION REPORT<', '>METHOD<', '>NEXT<', '>APPENDIX<', '>DATA VIEW<']) {
    assert.equal(run1.html.includes(forbiddenLabel), false, `rendered Quanti HTML must not contain decorative English label ${forbiddenLabel}`);
  }
});

test('Slice 5A (T-04): Mode 1 CHART_CRAFT_TOKENS, exact 10 core chart types registry, and report-shell 10-11.5px SVG typography CSS', () => {
  assert.deepEqual(CHART_CRAFT_TOKENS, {
    canvas: { paper: '#FAFAF8', plate: '#FFFFFF', svgWidth: 696 },
    typographyPx: {
      axisTick: 10,
      valueLabel: 10.5,
      categoryLabel: 11,
      callout: 10.5,
      chartTitle: 16.5,
      chartSub: 12,
      footerLink: 10.5,
    },
    ink: {
      primary: '#1A1A18',
      secondary: '#4A4A45',
      muted: '#767670',
      grid: '#EFEFE9',
      rule: '#E2E2DA',
    },
    accent: {
      focusVermilion: '#AE3A28',
      softVermilion: '#DFB6AE',
    },
    grayscaleRamp: {
      divergingPos: { focus: '#4A4A45', soft: '#C6C6BE' },
      divergingNeg: { focus: '#AE3A28', soft: '#DFB6AE' },
      groupedSeries: ['#D6D6CE', '#8D8D86', '#AE3A28'],
      stacked4Step: ['#2D2D2A', '#9A9A92', '#DCDCD4', '#AE3A28'],
      heatmap5Step: ['#F7F7F3', '#E6E6DE', '#C2C2B8', '#75756E', '#2B2B28'],
    },
  });

  assert.equal(CHART_TYPES.length, 22);
  for (const requiredType of [
    'bar',
    'box',
    'diverging-bar',
    'dumbbell',
    'grouped-bar',
    'heatmap',
    'line',
    'normalized-stacked-bar',
    'scatter',
    'waterfall',
  ]) {
    assert.ok(CHART_TYPES.includes(requiredType), `CHART_TYPES missing ${requiredType}`);
  }

  const shellHtml = fs.readFileSync(path.join(ROOT, 'assets', 'report-shell.html'), 'utf8');
  const css = shellHtml.match(/<style>([\s\S]*?)<\/style>/i)[1];
  assert.match(css, /\.axis-label\s*\{[^}]*font-size\s*:\s*10px/i, '.axis-label must use 10px typography');
  assert.match(css, /\.chart-value\s*\{[^}]*font-size\s*:\s*10\.5px/i, '.chart-value must use 10.5px typography');
  assert.match(css, /\.chart-label\s*\{[^}]*font-size\s*:\s*11px/i, '.chart-label must use 11px typography');
  assert.match(css, /\.chart-callout\s*\{[^}]*font-size\s*:\s*10\.5px/i, '.chart-callout must use 10.5px typography');
  assert.match(css, /\.bar\.is-positive-focus\s*\{[^}]*fill\s*:\s*#4a4a45/i, '.bar.is-positive-focus must use #4A4A45');
  assert.match(css, /\.segment-accent\s*\{[^}]*fill\s*:\s*(?:var\(--accent\)|#ae3a28)/i, '.segment-accent must use restrained vermilion');
  assert.match(css, /\.area-fill\s*\{/i, 'report-shell.html must define .area-fill for line/area charts');
  assert.match(css, /\.callout-line\s*\{/i, 'report-shell.html must define .callout-line for editorial callouts');

  const chartsSource = fs.readFileSync(path.join(ROOT, 'scripts', 'lib', 'charts.mjs'), 'utf8');
  assert.equal(/#b8321a/i.test(chartsSource), false, 'charts.mjs must retire old #B8321A vermilion in favor of #AE3A28');
});

function parseViewBox(svg) {
  const m = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  assert.ok(m, 'SVG must declare viewBox="0 0 W H"');
  return { w: Number(m[1]), h: Number(m[2]) };
}

function assertInlineFontSizesInRange(svg, minPx, maxPx, label) {
  for (const m of svg.matchAll(/font-size\s*[:=]\s*"?([\d.]+)(?:px)?"?/gi)) {
    const px = Number(m[1]);
    assert.ok(
      px >= minPx && px <= maxPx,
      `${label}: inline SVG font-size ${px}px outside editorial [${minPx}, ${maxPx}]px`,
    );
  }
}

test('Slice 5B (T-04): Prototype-benchmarked Core 4 (diverging-bar, grouped-bar, normalized-stacked-bar, heatmap) obey 696px 1:1, Mode 1 palette, ~62% bar ratio, aligned decimals, and non-crossing callouts', () => {
  // 1. Diverging-bar
  const divSvg = renderChartSvg({
    type: 'diverging-bar',
    title: '竞品净立场差对比',
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    negative_label: '← 竞品占优',
    positive_label: '品牌占优 →',
    callout: {
      target: '品牌C',
      text: '品牌C（核心参照 n=84）',
      subtext: '另有 28.6% 属双持中立',
    },
    data: [
      { label: '品牌A', n: 10, value: 50, format: 'percent', input_scale: 'percent', digits: 1, highlight: true },
      { label: '品牌B', n: 15, value: 26.7, format: 'percent', input_scale: 'percent', digits: 1 },
      { label: '品牌C', n: 84, value: -16.6, format: 'percent', input_scale: 'percent', digits: 1, highlight: true },
      { label: '品牌D', n: 11, value: -18.2, format: 'percent', input_scale: 'percent', digits: 1 },
    ],
  }, { resolveDatum, plainText });

  assert.equal(parseViewBox(divSvg).w, 696, 'diverging-bar viewBox width must be 696');
  assertInlineFontSizesInRange(divSvg, 10, 11.5, 'diverging-bar');
  assert.ok(divSvg.includes('is-positive-focus'), 'diverging-bar positive highlight must use is-positive-focus (#4A4A45)');
  assert.ok(divSvg.includes('is-positive-soft'), 'diverging-bar non-focus positive must use is-positive-soft (#C6C6BE)');
  assert.ok(divSvg.includes('is-negative'), 'diverging-bar focus negative must use is-negative (#AE3A28)');
  assert.ok(divSvg.includes('is-negative-soft'), 'diverging-bar non-focus negative must use is-negative-soft (#DFB6AE)');
  assert.ok(divSvg.includes('+50.0%'), 'diverging-bar must align decimal precision (+50.0% with -16.6%)');
  assert.ok(divSvg.includes('← 竞品占优') && divSvg.includes('品牌占优 →'), 'diverging-bar must render optional zone labels');
  assert.ok(divSvg.includes('editorial-callout') && divSvg.includes('品牌C（核心参照 n=84）'), 'diverging-bar must render callout in open whitespace');

  // Verify ~60-65% bar-to-row proportion on diverging-bar
  const divBars = [...divSvg.matchAll(/<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="([\d.]+)" class="bar/g)]
    .map((m) => ({ y: Number(m[1]), h: Number(m[2]) }));
  assert.equal(divBars.length, 4);
  const divRowStride = divBars[1].y - divBars[0].y;
  const divFillRatio = divBars[0].h / divRowStride;
  assert.ok(divFillRatio >= 0.58 && divFillRatio <= 0.66, `diverging-bar bar-to-row ratio ${divFillRatio.toFixed(2)} outside 0.58..0.66`);

  // 2. Grouped-bar (vertical + callout + horizontal)
  const grpSvg = renderChartSvg({
    type: 'grouped-bar',
    title: '评论字长四分位三指标对比',
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    highlight_series: '摩擦暴露率',
    callout: {
      target: 'Q4 长评',
      series: '摩擦暴露率',
      text: '摩擦暴露率随字长升至 3.5 倍（9.5% → 33.2%）',
    },
    data: [
      { label: 'Q1 极短评', values: [{ series: '正向率', value: 46 }, { series: '负向率', value: 11.6 }, { series: '摩擦暴露率', value: 9.5 }] },
      { label: 'Q2 短评', values: [{ series: '正向率', value: 34.6 }, { series: '负向率', value: 17.6 }, { series: '摩擦暴露率', value: 18.3 }] },
      { label: 'Q3 中评', values: [{ series: '正向率', value: 36.4 }, { series: '负向率', value: 20.3 }, { series: '摩擦暴露率', value: 22.7 }] },
      { label: 'Q4 长评', values: [{ series: '正向率', value: 32 }, { series: '负向率', value: 22.6 }, { series: '摩擦暴露率', value: 33.2 }] },
    ],
  }, { resolveDatum, plainText });

  assert.equal(parseViewBox(grpSvg).w, 696, 'grouped-bar (vertical) viewBox width must be 696');
  assertInlineFontSizesInRange(grpSvg, 10, 11.5, 'grouped-bar');
  for (const hex of CHART_CRAFT_TOKENS.grayscaleRamp.groupedSeries) {
    assert.ok(grpSvg.toUpperCase().includes(hex), `grouped-bar missing Mode 1 groupedSeries fill ${hex}`);
  }
  assert.ok(grpSvg.includes('46.0%'), 'grouped-bar must align decimal precision (46.0% with 11.6%)');
  // Callout vertical hairline must NEVER cross the 33.2% bar value label!
  const calloutLineMatch = grpSvg.match(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)" class="callout-line/);
  assert.ok(calloutLineMatch, 'grouped-bar callout must draw vertical pointer hairline');
  assert.equal(Number(calloutLineMatch[1]), Number(calloutLineMatch[3]), 'grouped-bar callout hairline must be strictly vertical');
  const q4ValMatch = grpSvg.match(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>33\.2%<\/text>/);
  assert.ok(q4ValMatch, 'grouped-bar must render 33.2% value label');
  assert.ok(
    Number(calloutLineMatch[4]) <= Number(q4ValMatch[2]) - 11,
    `callout pointer tip y2=${calloutLineMatch[4]} must stay strictly above 33.2% label top (baseline y=${q4ValMatch[2]})`,
  );

  const grpHorizSvg = renderChartSvg({
    type: 'grouped-bar',
    orientation: 'horizontal',
    title: '横向分组柱 696px',
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    highlight_series: 'Q3',
    data: [
      { label: '产品A', values: [{ series: 'Q2', value: 18.4 }, { series: 'Q3', value: 26.2 }] },
      { label: '产品B', values: [{ series: 'Q2', value: -4.2 }, { series: 'Q3', value: -14.5 }] },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(grpHorizSvg).w, 696, 'grouped-bar (horizontal) viewBox width must be 696');
  assertInlineFontSizesInRange(grpHorizSvg, 10, 11.5, 'grouped-bar-horizontal');

  // 3. Normalized-stacked-bar (100% stacked: <=3 categories & explicit grayscale lock use Mode 1 grayscale + #AE3A28)
  const normStk3Svg = renderChartSvg({
    type: 'normalized-stacked-bar',
    title: '主主题 100% 三分类情感构成',
    data: [
      { label: 'T01 脚感舒适', n: 257, segments: [{ label: '正向', value: 75.5 }, { label: '中性或混合', value: 12.0 }, { label: '负向', value: 12.5 }] },
      { label: 'T05 品控渠道', n: 216, segments: [{ label: '正向', value: 13.9 }, { label: '中性或混合', value: 43.5 }, { label: '负向', value: 42.6 }] },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(normStk3Svg).w, 696, 'normalized-stacked-bar (3-seg) viewBox width must be 696');
  for (const hex of ['#2D2D2A', '#9A9A92', '#AE3A28']) {
    assert.ok(normStk3Svg.toUpperCase().includes(hex), `3-segment normalized-stacked-bar missing Mode 1 fill ${hex}`);
  }

  const normStkSvg = renderChartSvg({
    type: 'normalized-stacked-bar',
    title: '主主题 100% 情感构成（显式灰阶）',
    palette: 'grayscale',
    data: [
      { label: 'T01 脚感舒适', n: 257, segments: [{ label: '正向', value: 75.5 }, { label: '中性或混合', value: 10.9 }, { label: '咨询提问', value: 1.2 }, { label: '负向', value: 12.5 }] },
      { label: 'T05 品控渠道', n: 216, segments: [{ label: '正向', value: 13.9 }, { label: '中性或混合', value: 28.2 }, { label: '咨询提问', value: 15.3 }, { label: '负向', value: 42.6 }] },
    ],
  }, { resolveDatum, plainText });

  assert.equal(parseViewBox(normStkSvg).w, 696, 'normalized-stacked-bar viewBox width must be 696');
  assertInlineFontSizesInRange(normStkSvg, 10, 11.5, 'normalized-stacked-bar');
  for (const hex of CHART_CRAFT_TOKENS.grayscaleRamp.stacked4Step) {
    assert.ok(normStkSvg.toUpperCase().includes(hex), `normalized-stacked-bar (grayscale) missing Mode 1 stacked4Step fill ${hex}`);
  }
  for (const tick of ['>0%<', '>25%<', '>50%<', '>75%<', '>100%<']) {
    assert.ok(normStkSvg.includes(tick), `normalized-stacked-bar missing 25%-step axis tick ${tick}`);
  }
  const stkBars = [...normStkSvg.matchAll(/<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="([\d.]+)" class="segment-0"[^>]*><title>/g)]
    .map((m) => ({ y: Number(m[1]), h: Number(m[2]) }));
  assert.equal(stkBars.length, 2);
  const stkFillRatio = stkBars[0].h / (stkBars[1].y - stkBars[0].y);
  assert.ok(stkFillRatio >= 0.58 && stkFillRatio <= 0.66, `normalized-stacked-bar bar-to-row ratio ${stkFillRatio.toFixed(2)} outside 0.58..0.66`);

  // 4. Heatmap (5-step warm architectural stone ramp)
  const hmSvg = renderChartSvg({
    type: 'heatmap',
    title: '核心摩擦发生率矩阵',
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    data: [
      { row: '破洞脱胶', column: '稳定跑鞋', value: 1.0, n: 1 },
      { row: '破洞脱胶', column: '爆款休闲', value: 3.1, n: 4 },
      { row: '破洞脱胶', column: '跨品类', value: 12.8, n: 5 },
      { row: '破洞脱胶', column: '旗舰款', value: 26.7, n: 4 },
      { row: '挤脚楦型', column: '稳定跑鞋', value: 0.0, n: 0 },
      { row: '挤脚楦型', column: '爆款休闲', value: 7.9, n: 10 },
      { row: '挤脚楦型', column: '跨品类', value: 18.0, n: 6 },
      { row: '挤脚楦型', column: '旗舰款', value: 22.0, n: 3 },
    ],
  }, { resolveDatum, plainText });

  assert.equal(parseViewBox(hmSvg).w, 696, 'heatmap viewBox width must be 696');
  assertInlineFontSizesInRange(hmSvg, 10, 11.5, 'heatmap');
  assert.equal(/fill:rgb\(/i.test(hmSvg), false, 'heatmap must use discrete 5-step warm stone hex ramp, not rgb() continuous interpolation');
  const cellFills = [...hmSvg.matchAll(/class="heat-cell" style="fill:(#[0-9A-F]{6})"/gi)].map((m) => m[1].toUpperCase());
  assert.equal(cellFills.length, 8);
  const allowedSteps = new Set(CHART_CRAFT_TOKENS.grayscaleRamp.heatmap5Step);
  for (const fill of cellFills) {
    assert.ok(allowedSteps.has(fill), `heatmap cell fill ${fill} not in Mode 1 heatmap5Step`);
  }
  assert.ok(new Set(cellFills).size >= 4, `heatmap should span multiple steps of the 5-step stone ramp, got ${[...new Set(cellFills)].join(', ')}`);
});

test('Slice 5C (T-04): Remaining Core 6 (bar, line/area, dumbbell, scatter, waterfall, box) obey 696px 1:1, 10-11.5px typography, Mode 1 proportions, and non-crossing callouts', () => {
  // 5. Bar (ranked horizontal bar)
  const barSvg = renderChartSvg({
    type: 'bar',
    title: '核心渠道净贡献排行',
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    benchmark: 12,
    benchmark_label: '目标 12%',
    data: [
      { label: '私域复购', value: 24, format: 'percent', input_scale: 'percent', digits: 1, highlight: true },
      { label: '搜索自然流', value: 15.6, format: 'percent', input_scale: 'percent', digits: 1 },
      { label: '内容种草', value: 11.2, format: 'percent', input_scale: 'percent', digits: 1 },
      { label: '大促满减', value: -8.4, format: 'percent', input_scale: 'percent', digits: 1 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(barSvg).w, 696, 'bar viewBox width must be 696');
  assertInlineFontSizesInRange(barSvg, 10, 11.5, 'bar');
  assert.ok(barSvg.includes('24.0%'), 'bar must align decimal precision (24.0% with 15.6%)');
  const barRects = [...barSvg.matchAll(/<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="([\d.]+)" class="bar/g)]
    .map((m) => ({ y: Number(m[1]), h: Number(m[2]) }));
  assert.equal(barRects.length, 4);
  const barRatio = barRects[0].h / (barRects[1].y - barRects[0].y);
  assert.ok(barRatio >= 0.58 && barRatio <= 0.66, `bar-to-row ratio ${barRatio.toFixed(2)} outside 0.58..0.66`);

  // 6. Line + optional area fill + non-crossing vertical callout
  const lineSvg = renderChartSvg({
    type: 'line',
    title: '留存率趋势（含面积与焦点标注）',
    area: true,
    zero_baseline: false,
    format: 'percent',
    input_scale: 'fraction',
    digits: 1,
    y_label: '次月留存率',
    callout: {
      target: '3月',
      text: '3 月改版跃升 +8.3pp',
    },
    data: [
      { label: '1月', value: 0.612 },
      { label: '2月', value: 0.625 },
      { label: '3月', value: 0.708, highlight: true },
      { label: '4月', value: 0.715 },
      { label: '5月', value: 0.728 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(lineSvg).w, 696, 'line viewBox width must be 696');
  assertInlineFontSizesInRange(lineSvg, 10, 11.5, 'line');
  assert.ok(lineSvg.includes('class="area-fill"'), 'line chart with area:true must render subtle area-fill polygon');
  const lineCallout = lineSvg.match(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)" class="callout-line/);
  const marVal = lineSvg.match(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>70\.8%<\/text>/);
  assert.ok(lineCallout && marVal, 'line chart must render vertical callout hairline and 70.8% value label');
  assert.equal(Number(lineCallout[1]), Number(lineCallout[3]), 'line callout pointer must be vertical');
  assert.ok(
    Number(lineCallout[4]) <= Number(marVal[2]) - 11,
    `line callout pointer tip y2=${lineCallout[4]} must stay strictly above 70.8% label (baseline y=${marVal[2]})`,
  );

  // 7. Dumbbell
  const dumbSvg = renderChartSvg({
    type: 'dumbbell',
    title: '改版前后加购率对比',
    start_label: '改版前',
    end_label: '改版后',
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    data: [
      { label: '竞速跑鞋', start: 22, end: 31.5, highlight: true },
      { label: '慢跑训练', start: 18.5, end: 21.2 },
      { label: '基础入门', start: 15, end: 12.8 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(dumbSvg).w, 696, 'dumbbell viewBox width must be 696');
  assertInlineFontSizesInRange(dumbSvg, 10, 11.5, 'dumbbell');
  assert.ok(dumbSvg.includes('dumbbell-line is-positive') && dumbSvg.includes('dumbbell-line is-negative'));
  assert.ok(dumbSvg.includes('dot is-negative'), 'dumbbell negative drop end dot must use is-negative vermilion');

  // 8. Scatter
  const scatSvg = renderChartSvg({
    type: 'scatter',
    title: '投放成本与转化率关系',
    x_label: '单篇花费（元）',
    y_label: '点击转化率',
    x_format: 'currency',
    x_unit: '元',
    x_digits: 0,
    y_format: 'percent',
    y_input_scale: 'fraction',
    y_digits: 1,
    trendline: true,
    callout: {
      target: '腰部达人',
      text: '腰部达人 ROI 处于帕累托前沿',
    },
    data: [
      { label: '腰部达人', x: 3200, y: 0.098, highlight: true },
      { label: '垂类教练', x: 5400, y: 0.088 },
      { label: '探店达人', x: 9600, y: 0.062 },
      { label: '泛生活头部', x: 22000, y: 0.041 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(scatSvg).w, 696, 'scatter viewBox width must be 696');
  assert.ok(parseViewBox(scatSvg).h <= 350, `scatter height ${parseViewBox(scatSvg).h} should be compact editorial <= 350`);
  assertInlineFontSizesInRange(scatSvg, 10, 11.5, 'scatter');
  assert.ok(scatSvg.includes('editorial-callout') && scatSvg.includes('腰部达人 ROI'), 'scatter must render open-whitespace callout');

  // 9. Waterfall
  const wfSvg = renderChartSvg({
    type: 'waterfall',
    title: '年度利润桥接拆解',
    format: 'compact',
    unit: '元',
    digits: 1,
    y_label: '贡献额（元）',
    data: [
      { label: '期初利润', value: 4200000, kind: 'start' },
      { label: '新品增量', value: 1850000, kind: 'delta' },
      { label: '费用上升', value: -1150000, kind: 'delta' },
      { label: '期末利润', value: 4900000, kind: 'total' },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(wfSvg).w, 696, 'waterfall viewBox width must be 696');
  assertInlineFontSizesInRange(wfSvg, 10, 11.5, 'waterfall');
  assert.ok(wfSvg.includes('is-total') && wfSvg.includes('is-waterfall-pos') && wfSvg.includes('is-negative'));

  // 10. Box (5-number and 3-number compat)
  const boxSvg = renderChartSvg({
    type: 'box',
    title: '各产品线成交价五数分布',
    format: 'currency',
    unit: '元',
    digits: 0,
    benchmark: 800,
    benchmark_label: '均价线 800元',
    data: [
      { label: '竞速跑鞋', min: 649, q1: 829, median: 999, q3: 1199, max: 1499, outliers: [1899], highlight: true },
      { label: '慢跑训练', min: 399, q1: 529, median: 629, q3: 769, max: 969 },
      { label: '入门休闲', min: 199, q1: 269, median: 329, q3: 399, max: 529 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(boxSvg).w, 696, 'box viewBox width must be 696');
  assertInlineFontSizesInRange(boxSvg, 10, 11.5, 'box');
  assert.ok(boxSvg.includes('class="box-fill is-highlight"') && boxSvg.includes('class="box-median is-highlight"'));
});

test('Slice 6A (T-05): Advanced Batch A (stacked-bar, dot, slope, histogram, ecdf, interval) obey 696px 1:1, 10-11.5px typography, Mode 1 grayscale + single #AE3A28 vermilion, and aligned decimals', () => {
  // 1. stacked-bar (positive multi-segment + negative/risk segment)
  const stkSvg = renderChartSvg({
    type: 'stacked-bar',
    title: '各大区内容构成堆叠条',
    format: 'compact',
    digits: 1,
    data: [
      {
        label: '华东核心大区',
        segments: [
          { label: '专业实测', value: 48000 },
          { label: '场景种草', value: 34000 },
          { label: '开箱初晒', value: 21000 },
          { label: '负向投诉', value: 9500 },
        ],
      },
      {
        label: '华南增长大区',
        segments: [
          { label: '专业实测', value: 31000 },
          { label: '场景种草', value: 28000 },
          { label: '开箱初晒', value: 16000 },
          { label: '负向投诉', value: 8200 },
        ],
      },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(stkSvg).w, 696, 'stacked-bar viewBox width must be 696');
  assertInlineFontSizesInRange(stkSvg, 10, 11.5, 'stacked-bar');
  assert.ok(stkSvg.toUpperCase().includes('#2D2D2A'), 'stacked-bar must use warm stone #2D2D2A');
  assert.ok(stkSvg.toUpperCase().includes('#AE3A28'), 'stacked-bar negative/risk segment must use restrained vermilion #AE3A28');
  const stkRects = [...stkSvg.matchAll(/<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="([\d.]+)" class="segment-0"[^>]*><title>/g)]
    .map((m) => ({ y: Number(m[1]), h: Number(m[2]) }));
  assert.equal(stkRects.length, 2);
  const stkRatio = stkRects[0].h / (stkRects[1].y - stkRects[0].y);
  assert.ok(stkRatio >= 0.58 && stkRatio <= 0.66, `stacked-bar bar-to-row ratio ${stkRatio.toFixed(2)} outside 0.58..0.66`);

  // 2. dot (Cleveland dot plot)
  const dotSvg = renderChartSvg({
    type: 'dot',
    title: '内容题材点击转化率点图',
    benchmark: 0.08,
    benchmark_label: '均值 8%',
    format: 'percent',
    input_scale: 'fraction',
    digits: 1,
    data: [
      { label: '专业碳板实测', value: 0.14, highlight: true },
      { label: '缓震护膝评测', value: 0.122 },
      { label: '静态棚拍图集', value: 0.043 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(dotSvg).w, 696, 'dot viewBox width must be 696');
  assertInlineFontSizesInRange(dotSvg, 10, 11.5, 'dot');
  assert.ok(dotSvg.includes('14.0%'), 'dot chart must align decimal precision (14.0% with 12.2%)');
  assert.ok(dotSvg.includes('class="dot-stem"') && dotSvg.includes('class="benchmark"'));

  // 3. slope (2-column slopegraph)
  const slopeSvg = renderChartSvg({
    type: 'slope',
    title: '渠道份额双期坡度图',
    start_label: '2025 Q4',
    end_label: '2026 Q1',
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    data: [
      { label: '直营官方旗舰店', start: 32, end: 41.5, highlight: true },
      { label: '专业户外渠道合作', start: 31.2, end: 34.8 },
      { label: '综合电商平台分销', start: 24.2, end: 18.8, highlight: true, tone: 'negative' },
      { label: '线下奥莱折扣渠道', start: 12.6, end: 12.2 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(slopeSvg).w, 696, 'slope viewBox width must be 696');
  assertInlineFontSizesInRange(slopeSvg, 10, 11.5, 'slope');
  assert.ok(slopeSvg.includes('32.0%'), 'slope chart must align decimal precision (32.0% with 31.2%)');
  assert.ok(slopeSvg.includes('slope-line line-negative') && slopeSvg.includes('slope-line line-muted'));

  // 4. histogram (pre-binned + raw)
  const histSvg = renderChartSvg({
    type: 'histogram',
    title: '单篇互动分布直方图',
    x_label: '互动区间',
    y_label: '笔记篇数',
    digits: 0,
    data: [
      { bin_label: '0–100', count: 520 },
      { bin_label: '100–500', count: 785, highlight: true },
      { bin_label: '500–1k', count: 290 },
      { bin_label: '1k+', count: 145 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(histSvg).w, 696, 'histogram viewBox width must be 696');
  assertInlineFontSizesInRange(histSvg, 10, 11.5, 'histogram');
  assert.ok(histSvg.includes('class="bar is-highlight"'));

  // 5. ecdf (pre-computed + raw)
  const ecdfSvg = renderChartSvg({
    type: 'ecdf',
    title: '客单价累积分布 ECDF',
    x_label: '成交金额（元）',
    format: 'currency',
    unit: '元',
    digits: 0,
    data: [
      { x: 199, cumulative_pct: 0.11 },
      { x: 399, cumulative_pct: 0.34 },
      { x: 599, cumulative_pct: 0.56 },
      { x: 799, cumulative_pct: 0.77 },
      { x: 1099, cumulative_pct: 0.91 },
      { x: 1899, cumulative_pct: 1.0 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(ecdfSvg).w, 696, 'ecdf viewBox width must be 696');
  assertInlineFontSizesInRange(ecdfSvg, 10, 11.5, 'ecdf');
  assert.ok(ecdfSvg.includes('P50:') && ecdfSvg.includes('P90:'));

  // 6. interval (confidence interval error bars)
  const intSvg = renderChartSvg({
    type: 'interval',
    title: '创意转化率提升置信区间',
    benchmark: 0,
    benchmark_label: '无差异 0%',
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    data: [
      { label: '视频深度测评组', low: 4.4, mid: 8.6, high: 13, highlight: true },
      { label: '多图场景实测组', low: 1.2, mid: 4.1, high: 7 },
      { label: '纯商品促销海报组', low: -4.8, mid: -1.6, high: 1.6 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(intSvg).w, 696, 'interval viewBox width must be 696');
  assertInlineFontSizesInRange(intSvg, 10, 11.5, 'interval');
  assert.ok(intSvg.includes('13.0%'), 'interval chart must align decimal precision (13.0% with 4.4%)');
  assert.ok(intSvg.includes('dot is-negative') && intSvg.includes('chart-value is-negative'), 'negative interval must use restrained vermilion');
});

test('Slice 6B (T-05): Advanced Batch B (strip, small-multiple-line, bubble, quadrant, funnel, combo-bar-line) & full 22-chart Mode 1 source hygiene sweep (zero 820px, zero retired saturated hues)', () => {
  // Registry completeness: CHART_TYPES covers all 22 unique chart types with zero dead partition exports
  assert.equal(CHART_TYPES.length, 22);
  assert.equal(new Set(CHART_TYPES).size, 22, 'CHART_TYPES must contain 22 unique chart types');
  const chartsExportsSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'lib', 'charts.mjs'), 'utf8');
  assert.equal(/\b(?:CORE_10_CHART_TYPES|ADVANCED_12_CHART_TYPES)\b/.test(chartsExportsSrc), false, 'charts.mjs must not keep dead CORE_10/ADVANCED_12 exports');

  // 7. strip
  const stripSvg = renderChartSvg({
    type: 'strip',
    title: '创作者分组互动分布点带图',
    format: 'number',
    unit: '次',
    digits: 0,
    highlight: '专业跑者社群深度评测组',
    data: [
      { label: '专业跑者社群深度评测组', value: 840 },
      { label: '专业跑者社群深度评测组', value: 1120 },
      { label: '专业跑者社群深度评测组', value: 1480 },
      { label: '泛运动生活时尚达人种草组', value: 360 },
      { label: '泛运动生活时尚达人种草组', value: 520 },
      { label: '泛运动生活时尚达人种草组', value: 680 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(stripSvg).w, 696, 'strip viewBox width must be 696');
  assertInlineFontSizesInRange(stripSvg, 10, 11.5, 'strip');
  assert.ok(stripSvg.includes('class="box-median is-highlight"') && stripSvg.includes('class="box-median"'), 'strip chart must distinguish highlighted vermilion median from neutral charcoal median');

  // 8. small-multiple-line
  const smSvg = renderChartSvg({
    type: 'small-multiple-line',
    title: '六大区转化率小多图',
    format: 'percent',
    input_scale: 'fraction',
    digits: 1,
    data: [
      { label: '华东大区', highlight: true, points: [{ label: '1月', value: 0.08 }, { label: '2月', value: 0.124 }, { label: '3月', value: 0.13 }] },
      { label: '华南大区', points: [{ label: '1月', value: 0.072 }, { label: '2月', value: 0.095 }, { label: '3月', value: 0.112 }] },
      { label: '华北大区', points: [{ label: '1月', value: 0.061 }, { label: '2月', value: 0.078 }, { label: '3月', value: 0.085 }] },
      { label: '西南大区', points: [{ label: '1月', value: 0.052 }, { label: '2月', value: 0.063 }, { label: '3月', value: 0.074 }] },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(smSvg).w, 696, 'small-multiple-line viewBox width must be 696');
  assertInlineFontSizesInRange(smSvg, 10, 11.5, 'small-multiple-line');
  assert.ok(smSvg.includes('13.0%'), 'small-multiple-line terminal values must align decimal precision (13.0% with 11.2%)');
  assert.ok(smSvg.includes('class="line-ghost"') && smSvg.includes('class="line is-accent"'));

  // 9. bubble
  const bubSvg = renderChartSvg({
    type: 'bubble',
    title: '细分品类互动与收藏气泡图',
    x_label: '单篇平均互动',
    y_label: '收藏转化比',
    size_label: '笔记篇数',
    x_format: 'compact',
    x_digits: 1,
    y_format: 'percent',
    y_input_scale: 'fraction',
    y_digits: 1,
    size_digits: 0,
    data: [
      { label: '碳板竞速', x: 2450, y: 0.245, size: 120, highlight: true },
      { label: '越野徒步', x: 1980, y: 0.268, size: 88 },
      { label: '缓震训练', x: 1620, y: 0.192, size: 340 },
      { label: '通勤穿搭', x: 960, y: 0.108, size: 520 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(bubSvg).w, 696, 'bubble viewBox width must be 696');
  assertInlineFontSizesInRange(bubSvg, 10, 11.5, 'bubble');
  assert.ok(bubSvg.includes('class="size-legend"') && bubSvg.includes('class="bubble is-highlight"'));

  // 10. quadrant
  const quadSvg = renderChartSvg({
    type: 'quadrant',
    title: '场景声量与评论意图四象限',
    x_label: '场景内容声量占比',
    y_label: '高意图评论率',
    size_label: '预算（万）',
    x_format: 'percent',
    x_input_scale: 'percent',
    x_digits: 0,
    y_format: 'percent',
    y_input_scale: 'percent',
    y_digits: 1,
    x_benchmark: 22,
    y_benchmark: 12.5,
    quadrant_labels: ['高声量高意图 · 重点加码', '低声量高意图 · 潜力蓝海', '低声量低意图 · 观察收缩', '高声量低意图 · 优化转化'],
    data: [
      { label: '马拉松备赛', x: 32, y: 18.4, size: 86, highlight: true },
      { label: '护膝缓震', x: 15, y: 16.5, size: 42 },
      { label: '城市穿搭', x: 36, y: 8.6, size: 112 },
      { label: '校园体测', x: 14, y: 7.2, size: 35 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(quadSvg).w, 696, 'quadrant viewBox width must be 696');
  assertInlineFontSizesInRange(quadSvg, 10, 11.5, 'quadrant');
  assert.equal([...quadSvg.matchAll(/class="quadrant-label"/g)].length, 4);

  // 11. funnel
  const fnSvg = renderChartSvg({
    type: 'funnel',
    title: '种草到成交转化漏斗',
    format: 'compact',
    digits: 1,
    data: [
      { label: '笔记总曝光人数', value: 1250000 },
      { label: '内容详情页点击', value: 186000, highlight: true },
      { label: '商品卡片访问', value: 78120 },
      { label: '最终支付成交', value: 14880 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(fnSvg).w, 696, 'funnel viewBox width must be 696');
  assertInlineFontSizesInRange(fnSvg, 10, 11.5, 'funnel');
  assert.ok(fnSvg.toUpperCase().includes('#2D2D2A') && fnSvg.toUpperCase().includes('#AE3A28'));

  // 12. combo-bar-line (positive + negative bars)
  const cbSvg = renderChartSvg({
    type: 'combo-bar-line',
    title: '月度投放规模与转化率双轴组合',
    bar_label: '发帖量（篇）',
    line_label: '点击转化率',
    bar_format: 'number',
    bar_unit: '篇',
    bar_digits: 0,
    line_format: 'percent',
    line_input_scale: 'fraction',
    line_digits: 1,
    data: [
      { label: '1月', bar: 120, line: 0.04 },
      { label: '2月', bar: 160, line: 0.049 },
      { label: '3月', bar: 210, line: 0.062, highlight: true },
      { label: '4月', bar: 295, line: 0.053 },
    ],
  }, { resolveDatum, plainText });
  assert.equal(parseViewBox(cbSvg).w, 696, 'combo-bar-line viewBox width must be 696');
  assertInlineFontSizesInRange(cbSvg, 10, 11.5, 'combo-bar-line');
  assert.ok(cbSvg.includes('4.0%'), 'combo-bar-line must align line decimal precision (4.0% with 4.9%)');

  // Full source hygiene sweep on charts.mjs: ZERO legacy 820px width & ZERO non-Mode-1 saturated hex colors!
  const chartsSource = fs.readFileSync(path.join(ROOT, 'scripts', 'lib', 'charts.mjs'), 'utf8');
  assert.equal(/\bwidth\s*=\s*820\b/.test(chartsSource), false, 'charts.mjs must not retain any legacy 820px chart width');

  const ALLOWED_MODE1_HEX = new Set([
    // Warm architectural stone grayscale ramp + paper/plate/ink
    '#FFFFFF', '#FAFAF8', '#F7F7F3', '#F5F5F0', '#EFEFE9', '#E6E6DE', '#E2E2DA',
    '#DCDCD4', '#D6D6CE', '#C8C8C0', '#C6C6BE', '#C2C2B8', '#BDBDB5', '#B5B5AC',
    '#9A9A92', '#8D8D86', '#767670', '#75756E', '#686862', '#4A4A45', '#3A3A36',
    '#2D2D2A', '#2B2B28', '#1A1A18',
    // Sole low-chroma restrained vermilion accent family
    '#AE3A28', '#DFB6AE', '#FAF2F0', '#8A2B1D',
  ]);
  // Conditional >=4-category OKLCH architectural mineral hues (each independently verified C <= 0.055)
  const ALLOWED_MINERAL_HEX = new Set([
    '#425971', // Muted Slate Blue (L~0.455, C~0.048, H~250)
    '#60785D', // Sage Olive (L~0.546, C~0.050, H~142)
    '#A78F70', // Warm Ochre (L~0.664, C~0.052, H~74)
    '#705970', // Muted Plum Stone (L~0.495, C~0.046, H~326)
    '#6C9596', // Muted Teal Shale (L~0.640, C~0.045, H~198)
    '#D1CCBC', // Linen Warm Stone (L~0.845, C~0.023, H~93)
  ]);
  const foundHexes = [...new Set([...chartsSource.matchAll(/#[0-9A-Fa-f]{6}\b/g)].map((m) => m[0].toUpperCase()))];
  const unexpectedHexes = foundHexes.filter((h) => !ALLOWED_MODE1_HEX.has(h) && !ALLOWED_MINERAL_HEX.has(h));
  assert.deepEqual(
    unexpectedHexes,
    [],
    `charts.mjs must strictly use Mode 1 warm stone grayscale + #AE3A28 vermilion + calibrated OKLCH mineral hues; found unexpected hexes: ${unexpectedHexes.join(', ')}`,
  );
});

function hexToOklchAndLuminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const r = lin((n >> 16) & 255);
  const g = lin((n >> 8) & 255);
  const b = lin(n & 255);
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const C = Math.hypot(A, B);
  const H = ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
  return { L, C, H, Y };
}

test('Slice 7A (#04): Conditional OKLCH low-chroma mineral palette (C <= 0.055) activates ONLY on >=4 categories and never leaks into <=3 categories or grayscale-locked charts', () => {
  assert.ok(Array.isArray(OKLCH_MINERAL_PALETTE) && OKLCH_MINERAL_PALETTE.length >= 6 && OKLCH_MINERAL_PALETTE.length <= 8);

  const MINERAL_MULTI_HUES = ['#425971', '#60785D', '#A78F70', '#705970', '#6C9596', '#D1CCBC'];
  const inkY = hexToOklchAndLuminance('#1A1A18').Y;

  // 1. Back-calculate exact OKLCH C <= 0.055 and WCAG AA text contrast (>= 4.5:1) for every mineral entry
  for (const entry of OKLCH_MINERAL_PALETTE) {
    const hex = entry.hex.toUpperCase();
    const { L, C, Y } = hexToOklchAndLuminance(hex);
    if (hex !== '#AE3A28') {
      assert.ok(C <= 0.055, `Mineral palette color ${entry.name} (${hex}) exceeded OKLCH chroma ceiling 0.055: C=${C.toFixed(4)}`);
    }
    assert.ok(L >= 0.25 && L <= 0.88, `Mineral palette color ${hex} lightness L=${L.toFixed(3)} out of editorial range`);
    const textY = entry.textColor.toUpperCase() === '#FFFFFF' ? 1.0 : inkY;
    const contrast = (Math.max(Y, textY) + 0.05) / (Math.min(Y, textY) + 0.05);
    assert.ok(contrast >= 4.5, `Mineral color ${hex} paired text ${entry.textColor} contrast ${contrast.toFixed(2)} < 4.5:1`);
  }

  // 2. STRICT ZERO-LEAK GUARD on <=3-category charts and all 17 non-multi-category chart types + explicit grayscale lock
  const strictBaselineCharts = [
    { type: 'bar', title: 'bar-4rows', data: [{ label: 'A', value: 40, highlight: true }, { label: 'B', value: 30 }, { label: 'C', value: 20 }, { label: 'D', value: 10 }] },
    { type: 'diverging-bar', title: 'div', data: [{ label: 'A', value: 20, highlight: true }, { label: 'B', value: -15 }] },
    { type: 'dot', title: 'dot', data: [{ label: 'A', value: 12, highlight: true }, { label: 'B', value: 8 }] },
    { type: 'dumbbell', title: 'dumb', data: [{ label: 'A', start: 10, end: 20, highlight: true }, { label: 'B', start: 15, end: 12 }] },
    { type: 'slope', title: 'slope', data: [{ label: 'A', start: 10, end: 25, highlight: true }, { label: 'B', start: 20, end: 18 }] },
    { type: 'histogram', title: 'hist', data: [{ bin_label: '0-10', count: 15, highlight: true }, { bin_label: '10-20', count: 9 }] },
    { type: 'ecdf', title: 'ecdf', data: [{ x: 10, cumulative_pct: 0.25 }, { x: 30, cumulative_pct: 1.0 }] },
    { type: 'box', title: 'box', data: [{ label: 'A', min: 10, q1: 20, median: 30, q3: 40, max: 50, highlight: true }] },
    { type: 'interval', title: 'int', data: [{ label: 'A', low: 2, mid: 5, high: 8, highlight: true }] },
    { type: 'strip', title: 'strip', data: [{ label: 'A', value: 10 }, { label: 'A', value: 15 }, { label: 'B', value: 8 }] },
    { type: 'small-multiple-line', title: 'sm', data: [1, 2, 3, 4].map((k) => ({ label: `S${k}`, highlight: k === 1, points: [{ label: '1月', value: k * 5 }, { label: '2月', value: k * 6 }] })) },
    { type: 'bubble', title: 'bub', data: [1, 2, 3, 4].map((k) => ({ label: `B${k}`, x: k * 10, y: k * 5, size: k * 20, highlight: k === 1 })) },
    { type: 'quadrant', title: 'quad', x_benchmark: 25, y_benchmark: 12, data: [1, 2, 3, 4].map((k) => ({ label: `Q${k}`, x: k * 10, y: k * 5, highlight: k === 1 })) },
    { type: 'waterfall', title: 'wf', data: [{ label: '期初', value: 100, kind: 'start' }, { label: '增', value: 30, kind: 'delta' }, { label: '减', value: -10, kind: 'delta' }, { label: '期末', value: 120, kind: 'total' }] },
    { type: 'funnel', title: 'fn', data: [{ label: 'S1', value: 100 }, { label: 'S2', value: 60 }, { label: 'S3', value: 30 }, { label: 'S4', value: 15 }] },
    { type: 'combo-bar-line', title: 'cb', data: [{ label: '1月', bar: 100, line: 12 }, { label: '2月', bar: 130, line: 15, highlight: true }] },
    { type: 'heatmap', title: 'hm', data: [{ row: 'R1', column: 'C1', value: 10 }, { row: 'R1', column: 'C2', value: 40 }] },
    // <= 3 categories on stacked-bar, normalized-stacked-bar, grouped-bar, line, scatter
    { type: 'stacked-bar', title: 'stk-3', data: [{ label: '华东', segments: [{ label: '正向', value: 50 }, { label: '中性', value: 30 }, { label: '负向', value: 20 }] }] },
    { type: 'normalized-stacked-bar', title: 'nstk-3', data: [{ label: '华东', segments: [{ label: '正向', value: 50 }, { label: '中性', value: 30 }, { label: '负向', value: 20 }] }] },
    { type: 'grouped-bar', title: 'grp-3', highlight_series: 'C', data: [{ label: 'Q1', values: [{ series: 'A', value: 30 }, { series: 'B', value: 20 }, { series: 'C', value: 15 }] }] },
    { type: 'line', title: 'line-3', data: ['A', 'B', 'C'].flatMap((s, si) => ['1月', '2月', '3月'].map((m, mi) => ({ series: s, label: m, value: 10 + si * 6 + mi * 3 }))) },
    { type: 'scatter', title: 'scat-3', data: ['A', 'B', 'C'].flatMap((s, si) => [1, 2].map((k) => ({ series: s, label: `${s}${k}`, x: 10 * k + si * 5, y: 20 + si * 8 + k * 3 }))) },
    // >= 4 categories WITH explicit grayscale lock
    { type: 'stacked-bar', title: 'stk-5-gray', palette: 'grayscale', data: [{ label: '华东', segments: ['A', 'B', 'C', 'D', '负向'].map((s, i) => ({ label: s, value: 20 + i * 5 })) }] },
    { type: 'grouped-bar', title: 'grp-4-gray', grayscale: true, data: [{ label: 'Q1', values: ['A', 'B', 'C', 'D'].map((s, i) => ({ series: s, value: 15 + i * 5 })) }] },
  ];

  for (const ch of strictBaselineCharts) {
    const svg = renderChartSvg(ch, { resolveDatum, plainText }).toUpperCase();
    for (const mHex of MINERAL_MULTI_HUES) {
      assert.equal(
        svg.includes(mHex),
        false,
        `Baseline/<=3-category chart "${ch.title}" (${ch.type}) leaked mineral multi-hue ${mHex}!`,
      );
    }
  }

  // 3. >= 4 unordered parallel categories automatically activate OKLCH mineral palette across stacked-bar, normalized-stacked-bar, grouped-bar, line, and scatter
  const multiCatCharts = [
    {
      type: 'stacked-bar',
      title: '五大触点声量构成堆叠图',
      format: 'number',
      digits: 0,
      data: [
        { label: '新品首发期', segments: [{ label: '专业评测', value: 420 }, { label: '达人种草', value: 310 }, { label: '社群口碑', value: 240 }, { label: '直播切片', value: 190 }, { label: '负向反馈', value: 85 }] },
        { label: '大促爆发期', segments: [{ label: '专业评测', value: 360 }, { label: '达人种草', value: 490 }, { label: '社群口碑', value: 275 }, { label: '直播切片', value: 320 }, { label: '负向反馈', value: 110 }] },
      ],
    },
    {
      type: 'normalized-stacked-bar',
      title: '五大品类人群心智归因 100% 构成',
      data: [
        { label: '一线新锐白领', segments: [{ label: '通勤轻便', value: 34 }, { label: '缓震护膝', value: 26 }, { label: '颜值百搭', value: 18 }, { label: '耐磨防滑', value: 14 }, { label: '性价比', value: 8 }] },
        { label: '大众进阶跑者', segments: [{ label: '通勤轻便', value: 16 }, { label: '缓震护膝', value: 42 }, { label: '颜值百搭', value: 11 }, { label: '耐磨防滑', value: 21 }, { label: '性价比', value: 10 }] },
      ],
    },
    {
      type: 'grouped-bar',
      title: '四大区域五大渠道复购率并列对比',
      format: 'percent',
      input_scale: 'percent',
      digits: 1,
      highlight_series: '品牌私域小程序',
      data: [
        { label: '华东大区', values: [{ series: '天猫官旗', value: 28.4 }, { series: '抖音自播', value: 19.2 }, { series: '京东自营', value: 24.6 }, { series: '线下直营', value: 31.5 }, { series: '品牌私域小程序', value: 38.2 }] },
        { label: '华南大区', values: [{ series: '天猫官旗', value: 25.1 }, { series: '抖音自播', value: 21.8 }, { series: '京东自营', value: 22.0 }, { series: '线下直营', value: 29.4 }, { series: '品牌私域小程序', value: 35.6 }] },
      ],
    },
    {
      type: 'line',
      title: '四大核心渠道季度留存率趋势对比',
      format: 'percent',
      input_scale: 'percent',
      digits: 1,
      highlight_series: '私域会员',
      data: [
        { series: '私域会员', label: 'Q1', value: 41.2 }, { series: '私域会员', label: 'Q2', value: 44.8 }, { series: '私域会员', label: 'Q3', value: 48.5 },
        { series: '天猫官旗', label: 'Q1', value: 32.0 }, { series: '天猫官旗', label: 'Q2', value: 33.4 }, { series: '天猫官旗', label: 'Q3', value: 35.1 },
        { series: '线下直营', label: 'Q1', value: 27.5 }, { series: '线下直营', label: 'Q2', value: 29.0 }, { series: '线下直营', label: 'Q3', value: 30.2 },
        { series: '抖音直播', label: 'Q1', value: 16.4 }, { series: '抖音直播', label: 'Q2', value: 18.9 }, { series: '抖音直播', label: 'Q3', value: 19.8 },
      ],
    },
    {
      type: 'scatter',
      title: '四大达人层级投放花费与点击转化率分布',
      x_label: '单篇投放花费（元）',
      y_label: '点击转化率',
      x_format: 'currency',
      x_unit: '元',
      x_digits: 0,
      y_format: 'percent',
      y_input_scale: 'percent',
      y_digits: 1,
      data: [
        { label: '垂类测评A', series: '垂类专业达人', x: 4200, y: 9.6 },
        { label: '垂类测评B', series: '垂类专业达人', x: 5100, y: 8.9 },
        { label: '腰部种草A', series: '腰部场景达人', x: 6800, y: 7.4 },
        { label: '腰部种草B', series: '腰部场景达人', x: 7600, y: 6.8 },
        { label: '剧情达人A', series: '泛娱乐剧情达人', x: 12500, y: 4.5 },
        { label: '头部明星A', series: '头部泛生活达人', x: 24000, y: 3.1 },
      ],
    },
  ];

  for (const ch of multiCatCharts) {
    const svg = renderChartSvg(ch, { resolveDatum, plainText }).toUpperCase();
    const matchedMineral = MINERAL_MULTI_HUES.filter((h) => svg.includes(h));
    assert.ok(
      matchedMineral.length >= 2,
      `>=4-category chart "${ch.title}" (${ch.type}) must activate multiple OKLCH mineral hues, found: ${matchedMineral.join(', ')}`,
    );
  }

  // 4. End-to-end render + headless Chromium visual-smoke on all >=4-category mineral charts
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-mineral-smoke-'));
  try {
    const runDir = path.join(tmp, 'run');
    fs.mkdirSync(runDir, { recursive: true });
    const fxDir = path.join(ROOT, 'evals', 'fixtures');
    const spec = JSON.parse(fs.readFileSync(path.join(fxDir, 'smoke-report-spec.json'), 'utf8'));
    const results = JSON.parse(fs.readFileSync(path.join(fxDir, 'smoke-analysis-results.json'), 'utf8'));
    const plan = JSON.parse(fs.readFileSync(path.join(fxDir, 'smoke-plan.json'), 'utf8'));
    spec.tier = 'quick';
    plan.tier = 'quick';
    const extraCharts = multiCatCharts.map((def, idx) => {
      const sid = `mineral-series-${idx + 1}`;
      const vid = `mineral-view-${idx + 1}`;
      results.results[sid] = { contract_id: 'channel-volume', kind: 'series', value: def.data };
      plan.planned_views.push({ view_id: vid, relation: def.title, status: 'appendix', omission_reason: null });
      const { data, ...rest } = def;
      return {
        view_id: vid,
        result_refs: ['a-notes'],
        data_ref: sid,
        source: '测试样本 · 2026Q1',
        denominator: '全量有效样本',
        ...rest,
      };
    });
    spec.facts.push({
      fact_id: 'mineral-fact',
      type: 'fact',
      robustness_status: 'verified',
      title: '多分类矿物色板验证事实',
      text: '四类以上并列分类自动启用低饱和矿物色板。',
      result_refs: extraCharts.map((c) => c.data_ref),
      source: '测试样本',
      limitations: [],
    });
    spec.sections.push({
      id: 'appendix-mineral',
      judgment_id: 'sensitivity-judgment',
      appendix: true,
      fact_refs: ['mineral-fact'],
      charts: extraCharts,
    });
    const planText = JSON.stringify(plan, null, 2);
    results.input.plan_sha256 = crypto.createHash('sha256').update(planText).digest('hex');
    fs.writeFileSync(path.join(runDir, 'data-profile.json'), JSON.stringify({
      schema_version: '2.0',
      input: 'fixture',
      snapshot: { sha256: results.input.data_snapshot_sha256, bytes: 128 },
      row_count: 20,
      column_count: 4,
      columns: [{ name: 'channel', non_null: 20, missing: 0, inferred_type: 'string' }],
    }, null, 2));
    fs.writeFileSync(path.join(runDir, 'plan.json'), planText);
    fs.writeFileSync(path.join(runDir, 'analysis-results.json'), JSON.stringify(results, null, 2));
    fs.writeFileSync(path.join(runDir, 'report-spec.json'), JSON.stringify(spec, null, 2));

    const quantiCli = path.join(ROOT, 'scripts', 'quanti.mjs');
    const renderRes = spawnSync(process.execPath, [quantiCli, 'render', runDir], { encoding: 'utf8' });
    assert.equal(renderRes.status, 0, `quanti render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);
    const smokeRes = spawnSync(process.execPath, [quantiCli, 'visual-smoke', runDir, '--json'], { encoding: 'utf8' });
    assert.equal(smokeRes.status, 0, `quanti visual-smoke failed:\n${smokeRes.stderr}\n${smokeRes.stdout}`);
    const smokeJson = JSON.parse(smokeRes.stdout);
    assert.deepEqual(smokeJson.failures, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 7B (#04): Quanti CJK balanced line-breaking & Kinsoku Shori across chart titles, subtitles, category labels, and callouts', () => {
  // 1. wrapLabelLines avoids splitting semantic compounds ("危机"/"步骤"), leading "的", and 1-char orphan lines
  const catLines = wrapLabelLines('处理罗永浩危机的三个步骤', 96, 11, 2);
  assert.equal(catLines.length, 2, `expected 2 balanced category lines, got ${JSON.stringify(catLines)}`);
  assert.equal(catLines.join(''), '处理罗永浩危机的三个步骤');
  assert.ok(catLines.some((l) => l.includes('危机')), `category label must not split "危机": ${JSON.stringify(catLines)}`);
  assert.equal(/^[的了与及，。、；：）》】」”%]/.test(catLines[1]), false, `line 2 must not start with particle or Kinsoku close punct: ${JSON.stringify(catLines)}`);
  assert.equal(/[（《【「“]$/.test(catLines[0]), false, `line 1 must not end with Kinsoku open punct: ${JSON.stringify(catLines)}`);

  // 2. Chart title & subtitle balanced CJK wrapping at 696px plate width
  const longTitle = '一线城市官方旗舰店与垂类达人直播间在大促周期内的复购转化率显著分化（2026Q1，p=0.0001）';
  const titleLines = wrapChartTitleLines(longTitle);
  assert.ok(titleLines.length >= 2, `long Chinese chart title should wrap into >=2 balanced lines, got ${JSON.stringify(titleLines)}`);
  assert.ok(titleLines.some((l) => l.includes('转化率')), `chart title must not split "转化率": ${JSON.stringify(titleLines)}`);
  assert.ok(titleLines.some((l) => l.includes('0.0001')), `chart title must keep stat notation intact: ${JSON.stringify(titleLines)}`);
  assert.ok([...titleLines.at(-1)].length >= 4, `chart title last line must not be a 1-char orphan: ${JSON.stringify(titleLines)}`);

  const longSub = '统计口径：覆盖华东、华南、华北与西南四大核心战区共 1,250 篇有效商业测评样本（已严格剔除异常刷量订单、未完成履约退货记录及跨周期重复日志）';
  const subLines = wrapChartSubtitleLines(longSub);
  assert.ok(subLines.length >= 2, `long Chinese chart subtitle should wrap into >=2 balanced lines, got ${JSON.stringify(subLines)}`);
  assert.equal(/^[，。、；：）》】」”]/.test(subLines[1]), false, `subtitle line 2 must obey Kinsoku no-line-start: ${JSON.stringify(subLines)}`);

  // 3. Long Chinese in-chart callout wraps into 2 balanced <tspan> lines instead of single-line ellipsis truncation, and HTML figcaption renders balanced .cjk-line spans
  const barWithLongText = {
    type: 'grouped-bar',
    title: longTitle,
    subtitle: longSub,
    format: 'percent',
    input_scale: 'percent',
    digits: 1,
    highlight_series: '垂类直播间',
    callout: {
      target: '处理罗永浩危机的三个步骤',
      series: '垂类直播间',
      text: '垂类达人直播间在危机公关响应后的次月复购率较常规投放期跃升 +18.6%（p=0.0001）',
    },
    data: [
      { label: '处理罗永浩危机的三个步骤', values: [{ series: '官方旗舰店', value: 21.4 }, { series: '垂类直播间', value: 39.8 }] },
      { label: '高声量低转化渠道的预算重分配策略', values: [{ series: '官方旗舰店', value: 18.2 }, { series: '垂类直播间', value: 27.5 }] },
    ],
  };
  const svg = renderChartSvg(barWithLongText, { resolveDatum, plainText });
  const calloutMatch = svg.match(/<g class="editorial-callout">([\s\S]*?)<\/g>/);
  assert.ok(calloutMatch, 'grouped-bar must render editorial-callout group');
  assert.ok(calloutMatch[1].includes('<tspan'), `long Chinese callout must wrap into balanced <tspan> lines rather than truncating: ${calloutMatch[1]}`);
  assert.ok(calloutMatch[1].includes('0.0001'), `wrapped callout must preserve full text including p=0.0001 without truncation: ${calloutMatch[1]}`);
  assert.equal(svg.includes('>处理罗永浩危<'), false, 'x-axis category label must not split "危机" into "处理罗永浩危"');

  // Verify HTML report figcaption renders balanced .cjk-line spans on multi-line plain titles/subtitles while preserving exact textContent
  const fxDir = path.join(ROOT, 'evals', 'fixtures');
  const specObj = JSON.parse(fs.readFileSync(path.join(fxDir, 'smoke-report-spec.json'), 'utf8'));
  const resultsObj = JSON.parse(fs.readFileSync(path.join(fxDir, 'smoke-analysis-results.json'), 'utf8'));
  const planText = fs.readFileSync(path.join(fxDir, 'smoke-plan.json'), 'utf8');
  const planObj = JSON.parse(planText);
  specObj.sections[0].charts[0].title = longTitle;
  specObj.sections[0].charts[0].subtitle = longSub;
  const specText = JSON.stringify(specObj);
  const resultsText = JSON.stringify(resultsObj);
  const compiled = compileReportArtifacts({
    specText,
    resultsText,
    planText,
    spec: specObj,
    results: resultsObj,
    plan: planObj,
    templateHtml: fs.readFileSync(path.join(ROOT, 'assets', 'report-shell.html'), 'utf8'),
  });
  assert.equal(compiled.valid, true);
  assert.ok(compiled.html.includes('class="cjk-line"'), 'long Chinese chart title/subtitle in HTML figcaption must emit balanced .cjk-line spans');
});

test('Slice 6 (T-06): SKILL.md, references/, README.md, and gallery pass full Deprecation Sweep & GLOSSARY alignment', () => {
  const readDoc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const skillMd = readDoc('SKILL.md');
  const chartDoc = readDoc('references/chart-selection.md');
  const judgmentDoc = readDoc('references/judgment-synthesis.md');
  const stagesDoc = readDoc('references/stages.md');
  const entry = readDoc('README.md');
  assert.match(entry, /\]\(TECHNICAL\.md\)/);
  const readmeMd = entry + '\n' + readDoc('TECHNICAL.md');
  const gallerySrc = readDoc('evals/build_chart_gallery.mjs');

  // 1. SKILL.md conciseness + GLOSSARY alignment + zero retired rules
  const skillLines = skillMd.trimEnd().split('\n').length;
  assert.ok(skillLines >= 65 && skillLines <= 90, `SKILL.md should stay concise (~75-85 lines), got ${skillLines}`);
  for (const term of [
    '分析底表（Analysis Dataset）',
    '记录标识（record_id）',
    '修复溯源（Repaired Lineage）',
    '渐进折叠（Progressive Disclosure）',
    '克制出版图表语法（Restrained Editorial Chart Craft）',
    'judgment_id',
    'repaired_from',
  ]) {
    assert.ok(skillMd.includes(term), `SKILL.md missing canonical GLOSSARY/Wave-1 term: ${term}`);
  }
  for (const retired of [/三步读图/, /编码语料/, /#B8321A/i]) {
    assert.equal(retired.test(skillMd), false, `SKILL.md must not retain retired wording: ${retired}`);
  }

  // 2. references/chart-selection.md Mode 1 craft + zero retired palette/3-step box rules
  for (const required of ['696px', '10–11.5px', '#AE3A28', '#DFB6AE', '#F7F7F3', '10.5px', '可选']) {
    assert.ok(chartDoc.includes(required), `references/chart-selection.md missing Mode 1 token/rule: ${required}`);
  }
  for (const retired of [/#B8321A/i, /深钢蓝/, /正蓝负红/, /三段短句/, /三步读图/]) {
    assert.equal(retired.test(chartDoc), false, `references/chart-selection.md must not retain retired rule: ${retired}`);
  }

  // 3. references/judgment-synthesis.md observational short-headline discipline
  for (const required of ['≤22', 'judgment_id', 'judgment_title_consistency', 'causal_overclaim']) {
    assert.ok(judgmentDoc.includes(required), `references/judgment-synthesis.md missing short-headline rule: ${required}`);
  }

  // 4. references/stages.md repaired_from + unified record_id + spec-token whitelist + optional 1-line guide
  for (const required of [
    'repaired_from',
    'repair-log.md',
    'analysis-dataset.jsonl',
    '记录标识（record_id）',
    'judgment_title_consistency',
    'Speed 2K',
    '渐进折叠（Progressive Disclosure）',
  ]) {
    assert.ok(stagesDoc.includes(required), `references/stages.md missing Wave-1 spec rule: ${required}`);
  }
  for (const retired of [/三步短句/, /三步读图/, /编码语料（coded-corpus）/]) {
    assert.equal(retired.test(stagesDoc), false, `references/stages.md must not retain retired wording: ${retired}`);
  }

  // 5. README.md, references/, report-shell.html & build_chart_gallery.mjs hygiene (zero leaked internal prototype/migration labels)
  const shellHtml = readDoc('assets/report-shell.html');
  const adr0002 = readDoc('docs/adr/0002-progressive-briefing-and-restrained-editorial-chart-craft.md');
  const glossaryMd = readDoc('GLOSSARY.md');
  assert.ok(adr0002.includes('≤3') && adr0002.includes('≥4') && adr0002.includes('OKLCH'), 'ADR-0002 must document <=3 grayscale vs >=4 OKLCH mineral palette boundary');
  assert.ok(glossaryMd.includes('≤3') && glossaryMd.includes('≥4') && glossaryMd.includes('OKLCH'), 'GLOSSARY.md must document <=3 grayscale vs >=4 OKLCH mineral palette boundary');
  assert.ok(readmeMd.includes('17 套'), 'README.md must reflect all 17 regression suites');
  assert.equal(/11 套|15 套/.test(readmeMd), false, 'README.md must not retain stale 11/15-suite count');
  assert.equal(/#B8321A/i.test(gallerySrc), false, 'evals/build_chart_gallery.mjs must not retain retired #B8321A');
  assert.equal(/#FAF1EF/i.test(shellHtml), false, 'report-shell.html must unify --accent-soft to #FAF2F0 (zero #FAF1EF)');
  for (const [label, content] of [
    ['SKILL.md', skillMd],
    ['README.md', readmeMd],
    ['references/chart-selection.md', chartDoc],
    ['references/stages.md', stagesDoc],
    ['references/analytical-compass.md', readDoc('references/analytical-compass.md')],
    ['references/stats-templates/README.md', readDoc('references/stats-templates/README.md')],
    ['references/domain-packs/social-commercial.md', readDoc('references/domain-packs/social-commercial.md')],
    ['references/domain-packs/survey-tracking.md', readDoc('references/domain-packs/survey-tracking.md')],
    ['references/domain-packs/coding-and-clustering.md', readDoc('references/domain-packs/coding-and-clustering.md')],
    ['docs/adr/0002-progressive-briefing-and-restrained-editorial-chart-craft.md', adr0002],
    ['docs/adr/0004-thin-compass-thick-compute-and-behavioral-gates.md', readDoc('docs/adr/0004-thin-compass-thick-compute-and-behavioral-gates.md')],
    ['assets/report-shell.html', shellHtml],
    ['evals/build_chart_gallery.mjs', gallerySrc],
  ]) {
    assert.equal(/\bMode 1\b/.test(content), false, `${label} must not leak internal prototype label "Mode 1"`);
    assert.equal(/编码语料|账本|样本账目|来源索引|护栏|闸门|围栏|防线|审阅页|审计副本|Storyline 工作台|核查工作台/.test(content), false, `${label} must not contain GLOSSARY _Avoid_ terms`);
  }
  assert.equal(/retired #111 dark slab/i.test(shellHtml), false, 'report-shell.html must not leak migration comment "(retired #111 dark slab)"');
});
