#!/usr/bin/env node
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const QUANTI_CLI = path.join(ROOT, 'scripts', 'quanti.mjs');
const FX = (n) => path.join(ROOT, 'evals/fixtures', n);
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

const GUIDE = {
  focus: '先看深朱红与纯黑焦点标记及直接标注数值。',
  comparison: '在同一格式化坐标尺度上比较各项差异。',
  signal: '图形长度、位置或斜率直接对应标题判断。',
};

function runQuanti(args) {
  return spawnSync(process.execPath, [QUANTI_CLI, ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

function buildRunWithCharts(tmpDir, chartDefs, { specMutate } = {}) {
  const runDir = path.join(tmpDir, 'run');
  fs.mkdirSync(runDir, { recursive: true });

  const spec = JSON.parse(fs.readFileSync(FX('smoke-report-spec.json'), 'utf8'));
  const results = JSON.parse(fs.readFileSync(FX('smoke-analysis-results.json'), 'utf8'));
  const plan = JSON.parse(fs.readFileSync(FX('smoke-plan.json'), 'utf8'));

  spec.tier = 'quick';
  plan.tier = 'quick';

  const profile = {
    schema_version: '2.0',
    input: 'fixture',
    snapshot: { sha256: results.input.data_snapshot_sha256, bytes: 128 },
    row_count: 20,
    column_count: 4,
    columns: [{ name: 'channel', non_null: 20, missing: 0, inferred_type: 'string' }],
  };

  const extraCharts = chartDefs.map((def, i) => {
    const seriesId = `chart-series-${i + 1}`;
    const viewId = def.view_id ?? `chart-view-${i + 1}`;
    results.results[seriesId] = {
      contract_id: 'channel-volume',
      kind: 'series',
      value: def.data,
    };
    plan.planned_views.push({
      view_id: viewId,
      relation: `图表验证：${def.type}`,
      status: 'appendix',
      omission_reason: null,
    });
    const { data, ...chartSpec } = def;
    return {
      view_id: viewId,
      reading_guide: GUIDE,
      result_refs: ['a-notes'],
      data_ref: seriesId,
      source: '测试数据 · 商业分析样例',
      denominator: '测试全量样本',
      ...chartSpec,
    };
  });

  if (extraCharts.length > 0) {
    spec.facts.push({
      fact_id: 'chart-suite-fact',
      type: 'fact',
      robustness_status: 'verified',
      title: '多图型编译验证事实',
      text: '本节验证各类图表与底层数据表同源编译。',
      result_refs: extraCharts.map((c) => c.data_ref),
      source: '测试样例',
      limitations: [],
    });
    spec.sections.push({
      id: 'appendix-charts',
      judgment_id: 'sensitivity-judgment',
      appendix: true,
      fact_refs: ['chart-suite-fact'],
      charts: extraCharts,
    });
  }

  if (specMutate) specMutate(spec, plan, results);

  const planText = JSON.stringify(plan, null, 2);
  results.input.plan_sha256 = sha256(planText);

  fs.writeFileSync(path.join(runDir, 'data-profile.json'), JSON.stringify(profile, null, 2));
  fs.writeFileSync(path.join(runDir, 'plan.json'), planText);
  fs.writeFileSync(path.join(runDir, 'analysis-results.json'), JSON.stringify(results, null, 2));
  fs.writeFileSync(path.join(runDir, 'report-spec.json'), JSON.stringify(spec, null, 2));

  return runDir;
}

test('Slice 1A: Editorial report shell obeys cross-media taste invariants, renders all judgment fields, and aligns tables cleanly', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-shell-'));
  try {
    const runDir = buildRunWithCharts(tmp, []);
    const res = runQuanti(['render', runDir]);
    assert.equal(res.status, 0, `render failed:\n${res.stdout}\n${res.stderr}`);

    const html = fs.readFileSync(path.join(runDir, 'analysis-report.html'), 'utf8');
    const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/i);
    assert.ok(styleMatch, 'HTML must embed inline stylesheet');
    const css = styleMatch[1];

    // Mandatory cross-media taste cleanup: ZERO decorative border-left on cards, ZERO glowing cyan dot, ZERO BI steel blue, ZERO white text halos, ZERO boxed header chart buttons
    assert.equal(/\.quali-evidence-zone\b[^}]*border-left\s*:/i.test(css), false, 'report shell CSS must not apply decorative border-left on quote zone');
    assert.equal(/\.judgment-card\b[^}]*border-left\s*:/i.test(css), false, 'report shell CSS must not apply decorative border-left on judgment card');
    assert.equal(/box-shadow\s*:\s*0\s+0\s+18px/i.test(css), false, 'report shell CSS must not contain glowing cyan dot shadow');
    assert.equal(/#19a9bb/i.test(css), false, 'report shell CSS must not use neon cyan #19a9bb');
    assert.equal(/#1e5b88/i.test(css), false, 'report shell CSS must not use legacy BI steel blue #1E5B88');
    assert.equal(/paint-order\s*:\s*stroke/i.test(css), false, 'report shell CSS must not apply white stroke halos on SVG chart text');

    // Unified Wave 1 Swiss Paper-White tokens (#FAFAF8 paper, #FFFFFF plate, #EFEFE9/#E2E2DA hairlines, #1A1A18 ink/axis, #AE3A28 restrained vermilion)
    assert.match(css, /--paper\s*:\s*#fafaf8/i, 'report shell must define Swiss Editorial --paper: #FAFAF8');
    assert.match(css, /--plate\s*:\s*#ffffff/i, 'report shell must define Swiss Editorial --plate: #FFFFFF');
    assert.match(css, /--surface\s*:\s*#ffffff/i, 'report shell must define Swiss Editorial --surface: #FFFFFF');
    assert.match(css, /--ink\s*:\s*#1a1a18/i, 'report shell must define Swiss Editorial --ink: #1A1A18');
    assert.match(css, /--grid-hairline\s*:\s*#efefe9/i, 'report shell must define --grid-hairline: #EFEFE9');
    assert.match(css, /--rule-subtle\s*:\s*#e2e2da/i, 'report shell must define --rule-subtle: #E2E2DA');
    assert.match(css, /--axis-strong\s*:\s*#1a1a18/i, 'report shell must define --axis-strong: #1A1A18');
    assert.match(css, /--accent\s*:\s*#ae3a28/i, 'report shell must define restrained vermilion --accent: #AE3A28');
    assert.match(css, /--radius-data\s*:\s*0px/i, 'report shell must enforce sharp --radius-data: 0px');

    // Quiet 10.5px bottom-right chart footer text links (no boxed button border) & 696px SVG wrapper cap
    assert.match(css, /\.chart-foot-link\b[^}]*font[^;]*10\.5px/i, 'chart footer links must use quiet 10.5px typography');
    assert.match(css, /\.svg-box\s+svg[^{]*\{[^}]*max-width\s*:\s*696px/i, 'SVG wrapper must lock max-width: 696px');

    // Tables: prose wraps cleanly, numeric cells right-aligned with tabular-nums
    assert.match(css, /white-space\s*:\s*normal/i, 'table prose cells must wrap gracefully');
    assert.match(css, /\.num\b[^}]*text-align\s*:\s*right/i, 'numeric table cells must be right-aligned');
    assert.match(css, /tabular-nums/i, 'tabular-nums must be applied');
    assert.match(html, /<td[^>]*class="[^"]*\bnum\b[^"]*"/, 'rendered numeric table cells must carry class="num"');

    // Print CSS: hide interactive chart tools and left TOC rail, keep watermark visible & non-fixed
    assert.match(css, /@media\s+print[\s\S]*\.chart-tools\s*\{[^}]*display\s*:\s*none/i, 'print CSS must hide interactive chart footer links');
    assert.match(css, /@media\s+print[\s\S]*\.toc-rail[^{]*\{[^}]*display\s*:\s*none/i, 'print CSS must hide left TOC rail');
    assert.equal(/\.personal-watermark\b[^}]*position\s*:\s*fixed/i.test(css), false, 'canonical watermark must stay in normal flow (never position:fixed overlay)');

    // Zero localStorage / sessionStorage
    assert.equal(/localStorage|sessionStorage/.test(html), false, 'report shell must have zero web storage usage');

    // Deterministic artifact-version meta + canonical watermark
    assert.match(html, /<meta\s+name="artifact-version"\s+content="sha256:[a-f0-9]{16,64}"/i);
    assert.ok(html.includes('阿祖不看 TVC · demyth.info'));

    // All judgment fields clearly rendered (interpretation, decision_change, counterevidence, limitation, action_status, action)
    for (const cls of [
      'judgment-card',
      'judgment-interpretation',
      'judgment-decision',
      'judgment-counterevidence',
      'judgment-limitation',
      'action-pill',
    ]) {
      assert.ok(html.includes(cls), `HTML missing judgment element class "${cls}"`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 1B: Tiny percentage fractions (0.17%-2.1%) format axis ticks cleanly without squashing onto 0-100%, and axis-collapse / NaN fail-fast', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-guard-'));
  try {
    // 1. Tiny fraction percentage series (0.17% to 2.1%) on bar & line MUST NOT squash onto 0..1 (100%)
    const okDir = buildRunWithCharts(path.join(tmp, 'tiny-pct'), [
      {
        type: 'bar',
        title: '核心渠道点击率对比',
        format: 'percent',
        input_scale: 'fraction',
        digits: 2,
        data: [
          { label: '品牌主推笔记', value: 0.021, highlight: true },
          { label: '达人测评笔记', value: 0.0145 },
          { label: '自然素人笔记', value: 0.0017 },
        ],
      },
      {
        type: 'line',
        title: '月度互动转化率走势',
        format: 'percent',
        input_scale: 'fraction',
        digits: 2,
        data: [
          { label: '1月', value: 0.0017 },
          { label: '2月', value: 0.0095 },
          { label: '3月', value: 0.021, highlight: true },
          { label: '4月', value: 0.0162 },
        ],
      },
    ]);
    const okRes = runQuanti(['render', okDir]);
    assert.equal(okRes.status, 0, `tiny-pct render failed:\n${okRes.stdout}\n${okRes.stderr}`);
    const html = fs.readFileSync(path.join(okDir, 'analysis-report.html'), 'utf8');
    // Line chart Y-axis ticks MUST be formatted with % and NEVER hit 100%
    const svgs = [...html.matchAll(/<svg class="chart-svg"[\s\S]*?<\/svg>/g)].map((m) => m[0]);
    const lineSvg = svgs.at(-1);
    assert.ok(lineSvg.includes('%'), 'line chart percent axis ticks must include % unit');
    assert.equal(/>100(?:\.0+)?%</.test(lineSvg), false, 'tiny 0.17%-2.1% data was squashed onto 0-100% axis!');
    assert.equal(/>0\.0</.test(lineSvg), false, 'percent axis tick must not render unformatted 0.0 without %');
    assert.equal(/\d+\.\d{4,}/.test(lineSvg), false, 'SVG must not contain long float artifacts');

    // 2. Explicit collapsed axis bounds (data span < 15% of axis span without zero_baseline: true) -> FAIL FAST
    const collapseDir = buildRunWithCharts(path.join(tmp, 'collapse'), [
      {
        type: 'line',
        title: '被压扁的纵轴测试',
        y_min: 0,
        y_max: 100,
        data: [
          { label: '1月', value: 1.2 },
          { label: '2月', value: 2.1 },
          { label: '3月', value: 1.8 },
        ],
      },
    ]);
    const collapseRes = runQuanti(['render', collapseDir]);
    assert.notEqual(collapseRes.status, 0, 'collapsed axis (<15% span without zero_baseline:true) must fail-fast');
    assert.match(collapseRes.stderr + collapseRes.stdout, /axis|collapse|压扁|15%/i);

    // 3. Explicit zero_baseline: true on a valid series is permitted
    const forcedZeroDir = buildRunWithCharts(path.join(tmp, 'forced-zero'), [
      {
        type: 'line',
        title: '显式零基线允许高水位序列',
        zero_baseline: true,
        data: [
          { label: '1月', value: 94.2 },
          { label: '2月', value: 95.1 },
          { label: '3月', value: 96.4 },
        ],
      },
    ]);
    assert.equal(runQuanti(['render', forcedZeroDir]).status, 0, 'explicit zero_baseline:true must be allowed');

    // 4. Non-finite / string NaN data fails fast
    const nanDir = buildRunWithCharts(path.join(tmp, 'nan-val'), [
      {
        type: 'bar',
        title: '非法数值测试',
        data: [
          { label: 'A', value: 'NaN' },
          { label: 'B', value: 10 },
        ],
      },
    ]);
    assert.notEqual(runQuanti(['render', nanDir]).status, 0, 'NaN bar value must fail-fast');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 2: All 18 existing chart types compile bug-free with FT/Economist craft invariants and pass final check', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-18-charts-'));
  try {
    const chartDefs = [
      {
        type: 'bar',
        view_id: 'v-bar',
        title: '1. 长中文标签水平条形图与基准线',
        benchmark: 3500,
        benchmark_label: '行业基准 3,500',
        format: 'number',
        digits: 0,
        data: [
          { label: '超长中文渠道名称测试一线城市核心旗舰店直营表现', value: 5200, highlight: true },
          { label: '专业运动垂类达人合作种草内容', value: 3800 },
          { label: '自然搜索长尾用户自发评测笔记', value: 2100 },
        ],
      },
      {
        type: 'diverging-bar',
        view_id: 'v-diverging',
        title: '2. 负值标签零碰撞双向偏离条形图',
        format: 'percent',
        input_scale: 'percent',
        digits: 1,
        data: [
          { label: '一线城市复购率同比变化', value: 14.5, highlight: true },
          { label: '新一线城市复购率同比变化', value: 6.2 },
          { label: '三线及以下下沉市场复购变化', value: -18.4 },
          { label: '促销大促单次拉新客群变化', value: -26.8 },
        ],
      },
      {
        type: 'dot',
        view_id: 'v-dot',
        title: '3. Cleveland 点图与参考线',
        benchmark: 0.08,
        format: 'percent',
        input_scale: 'fraction',
        digits: 1,
        data: [
          { label: '专业跑鞋深度实测', value: 0.142, highlight: true },
          { label: '日常通勤穿搭分享', value: 0.096 },
          { label: '静态棚拍产品图集', value: 0.041 },
        ],
      },
      {
        type: 'line',
        view_id: 'v-line',
        title: '4. 折线图（非零基线 + 置信带 + 事件标注 + 阴影期）',
        zero_baseline: false,
        format: 'percent',
        input_scale: 'fraction',
        digits: 1,
        y_label: '次月留存率',
        events: [{ label: '3月', text: '会员体系改版' }],
        shaded_periods: [{ start: '5月', end: '6月', label: '统计未完整期' }],
        data: [
          { label: '1月', value: 0.62, low: 0.59, high: 0.65 },
          { label: '2月', value: 0.64, low: 0.61, high: 0.67 },
          { label: '3月', value: 0.71, low: 0.68, high: 0.74, highlight: true },
          { label: '4月', value: 0.69, low: 0.66, high: 0.72 },
          { label: '5月', value: 0.73, low: 0.69, high: 0.77 },
          { label: '6月', value: 0.74, low: 0.69, high: 0.79 },
        ],
      },
      {
        type: 'scatter',
        view_id: 'v-scatter',
        title: '5. 双格式化坐标轴散点图与趋势线',
        x_label: '单篇投放花费（元）',
        y_label: '互动转化率',
        x_format: 'currency',
        x_unit: '元',
        x_digits: 0,
        y_format: 'percent',
        y_input_scale: 'fraction',
        y_digits: 1,
        trendline: true,
        data: [
          { label: '垂类腰部达人A', x: 3200, y: 0.085, highlight: true },
          { label: '头部泛生活博主B', x: 18500, y: 0.042 },
          { label: '专业教练测评C', x: 5400, y: 0.092, highlight: true },
          { label: '初级素人分享D', x: 900, y: 0.055 },
          { label: '中腰部探店达人E', x: 7800, y: 0.068 },
        ],
      },
      {
        type: 'dumbbell',
        view_id: 'v-dumbbell',
        title: '6. 起止差值哑铃图',
        start_label: '改版前',
        end_label: '改版后',
        format: 'percent',
        input_scale: 'percent',
        digits: 1,
        data: [
          { label: '高端跑鞋产品线', start: 22.0, end: 31.5, highlight: true },
          { label: '日常休闲运动鞋', start: 18.5, end: 21.2 },
          { label: '基础入门款慢跑鞋', start: 15.0, end: 12.8 },
        ],
      },
      {
        type: 'slope',
        view_id: 'v-slope',
        title: '7. 真正双端斜线坡度图（近值防碰撞）',
        start_label: '2025 Q4',
        end_label: '2026 Q1',
        format: 'percent',
        input_scale: 'percent',
        digits: 1,
        data: [
          { label: '直营官方旗舰店', start: 32.0, end: 41.5, highlight: true },
          { label: '专业户外渠道合作', start: 31.4, end: 35.2 },
          { label: '综合电商平台分销', start: 24.0, end: 18.6 },
          { label: '线下奥莱折扣渠道', start: 12.6, end: 12.4 },
        ],
      },
      {
        type: 'stacked-bar',
        view_id: 'v-stacked',
        title: '8. 多分类自动折行图例堆叠条形图',
        format: 'compact',
        digits: 1,
        data: [
          {
            label: '华东核心大区',
            segments: [
              { label: '专业碳板跑鞋深度实测', value: 42000 },
              { label: '日常通勤穿搭场景种草', value: 31000 },
              { label: '新品开箱首晒体验笔记', value: 18000 },
              { label: '马拉松赛事活动纪实', value: 12000 },
              { label: '线下旗舰门店体验打卡', value: 9000 },
              { label: '其他长尾用户自发内容', value: 5000 },
            ],
          },
          {
            label: '华南增长大区',
            segments: [
              { label: '专业碳板跑鞋深度实测', value: 28000 },
              { label: '日常通勤穿搭场景种草', value: 26000 },
              { label: '新品开箱首晒体验笔记', value: 14000 },
              { label: '马拉松赛事活动纪实', value: 8000 },
              { label: '线下旗舰门店体验打卡', value: 7000 },
              { label: '其他长尾用户自发内容', value: 4000 },
            ],
          },
        ],
      },
      {
        type: 'normalized-stacked-bar',
        view_id: 'v-norm-stacked',
        title: '9. 100% 占比堆叠条形图',
        data: [
          { label: '品牌 A（主攻专业线）', segments: [{ label: '专业功能', value: 62 }, { label: '场景穿搭', value: 26 }, { label: '价格促销', value: 12 }] },
          { label: '品牌 B（泛生活化）', segments: [{ label: '专业功能', value: 21 }, { label: '场景穿搭', value: 54 }, { label: '价格促销', value: 25 }] },
        ],
      },
      {
        type: 'heatmap',
        view_id: 'v-heatmap',
        title: '10. 带样本分母标注热力矩阵',
        format: 'percent',
        input_scale: 'fraction',
        digits: 1,
        data: [
          { row: '专业跑鞋测评', column: '一线城市', value: 0.142, n: 320 },
          { row: '专业跑鞋测评', column: '新一线城市', value: 0.118, n: 280 },
          { row: '专业跑鞋测评', column: '二三线城市', value: 0.075, n: 150 },
          { row: '日常穿搭种草', column: '一线城市', value: 0.088, n: 410 },
          { row: '日常穿搭种草', column: '新一线城市', value: 0.105, n: 390 },
          { row: '日常穿搭种草', column: '二三线城市', value: 0.092, n: 260 },
        ],
      },
      {
        type: 'histogram',
        view_id: 'v-hist-prebinned',
        title: '11. 预分箱直方图（含 Y 轴频数刻度）',
        x_label: '单篇互动区间',
        y_label: '笔记篇数',
        digits: 0,
        data: [
          { bin_label: '0–100', count: 420 },
          { bin_label: '100–500', count: 680, highlight: true },
          { bin_label: '500–2k', count: 310 },
          { bin_label: '2k–5k', count: 125 },
          { bin_label: '5k+', count: 48 },
        ],
      },
      {
        type: 'ecdf',
        view_id: 'v-ecdf-pre',
        title: '12. 预计算 ECDF 累积分布曲线（含 P50 / P90）',
        x_label: '客单价（元）',
        format: 'currency',
        unit: '元',
        digits: 0,
        data: [
          { x: 199, cumulative_pct: 0.12 },
          { x: 399, cumulative_pct: 0.34 },
          { x: 599, cumulative_pct: 0.56 },
          { x: 799, cumulative_pct: 0.78 },
          { x: 1099, cumulative_pct: 0.91 },
          { x: 1599, cumulative_pct: 1.0 },
        ],
      },
      {
        type: 'box',
        view_id: 'v-box-5num',
        title: '13. 标准五数箱线图（须线 + IQR + 中位线 + 异常点）',
        format: 'currency',
        unit: '元',
        digits: 0,
        data: [
          { label: '专业碳板竞速鞋', min: 599, q1: 799, median: 999, q3: 1199, max: 1499, outliers: [1899], highlight: true },
          { label: '缓震慢跑训练鞋', min: 349, q1: 499, median: 599, q3: 749, max: 949 },
          { label: '基础入门休闲鞋', min: 199, q1: 269, median: 329, q3: 419, max: 549 },
        ],
      },
      {
        type: 'interval',
        view_id: 'v-interval',
        title: '14. 置信区间误差棒图（含零效应参考线）',
        benchmark: 0,
        benchmark_label: '无差异 0%',
        format: 'percent',
        input_scale: 'percent',
        digits: 1,
        data: [
          { label: '视频深度测评组', low: 4.2, mid: 8.6, high: 13.0, highlight: true },
          { label: '多图场景种草组', low: 0.8, mid: 3.9, high: 7.1 },
          { label: '纯商品促销图组', low: -4.5, mid: -1.2, high: 2.1 },
        ],
      },
      {
        type: 'strip',
        view_id: 'v-strip',
        title: '15. 长中文分组动态留白分布点带图（含中位竖线）',
        format: 'number',
        unit: '次',
        digits: 0,
        data: [
          { label: '专业跑者社群深度评测组', value: 820 },
          { label: '专业跑者社群深度评测组', value: 1150 },
          { label: '专业跑者社群深度评测组', value: 1480 },
          { label: '专业跑者社群深度评测组', value: 960 },
          { label: '泛运动生活达人种草组', value: 410 },
          { label: '泛运动生活达人种草组', value: 520 },
          { label: '泛运动生活达人种草组', value: 680 },
          { label: '泛运动生活达人种草组', value: 490 },
        ],
      },
      {
        type: 'small-multiple-line',
        view_id: 'v-small-mult',
        title: '16. 真正多面板小多图网格（共享 Y 轴 + 幽灵参照线）',
        format: 'percent',
        input_scale: 'fraction',
        digits: 1,
        data: [
          {
            label: '华东大区',
            highlight: true,
            points: [{ label: '1月', value: 0.082 }, { label: '2月', value: 0.095 }, { label: '3月', value: 0.124 }, { label: '4月', value: 0.118 }],
          },
          {
            label: '华南大区',
            points: [{ label: '1月', value: 0.071 }, { label: '2月', value: 0.076 }, { label: '3月', value: 0.089 }, { label: '4月', value: 0.094 }],
          },
          {
            label: '华北大区',
            points: [{ label: '1月', value: 0.064 }, { label: '2月', value: 0.061 }, { label: '3月', value: 0.068 }, { label: '4月', value: 0.072 }],
          },
          {
            label: '西南大区',
            points: [{ label: '1月', value: 0.052 }, { label: '2月', value: 0.058 }, { label: '3月', value: 0.063 }, { label: '4月', value: 0.066 }],
          },
        ],
      },
      {
        type: 'bubble',
        view_id: 'v-bubble',
        title: '17. 气泡图（双轴刻度 + 气泡大小图例）',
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
          { label: '碳板竞速', x: 2400, y: 0.24, size: 120, highlight: true },
          { label: '缓震训练', x: 1600, y: 0.19, size: 340 },
          { label: '越野徒步', x: 1950, y: 0.27, size: 85 },
          { label: '通勤穿搭', x: 980, y: 0.11, size: 520 },
        ],
      },
      {
        type: 'quadrant',
        view_id: 'v-quadrant',
        title: '18. 四象限战略气泡矩阵（基准十字 + 四角象限标签）',
        x_label: '内容声量占比',
        y_label: '高意图评论率',
        size_label: '投放预算（万）',
        x_format: 'percent',
        x_input_scale: 'percent',
        x_digits: 0,
        y_format: 'percent',
        y_input_scale: 'percent',
        y_digits: 1,
        x_benchmark: 25,
        y_benchmark: 12,
        quadrant_labels: ['高声量高意图 · 重点加码', '低声量高意图 · 潜力蓝海', '低声量低意图 · 观察收缩', '高声量低意图 · 优化转化'],
        data: [
          { label: '长距离马拉松备赛', x: 34, y: 18.5, size: 85, highlight: true },
          { label: '大体重护膝缓震', x: 16, y: 16.2, size: 42 },
          { label: '城市轻户外穿搭', x: 38, y: 8.4, size: 110 },
          { label: '校园体测基础款', x: 12, y: 7.1, size: 28 },
        ],
      },
    ];

    const runDir = buildRunWithCharts(tmp, chartDefs);
    const ren = runQuanti(['render', runDir]);
    assert.equal(ren.status, 0, `18-chart render failed:\n${ren.stdout}\n${ren.stderr}`);

    const fin = runQuanti(['check', runDir, '--stage', 'final']);
    assert.equal(fin.status, 0, `18-chart final check failed:\n${fin.stdout}\n${fin.stderr}`);

    const html = fs.readFileSync(path.join(runDir, 'analysis-report.html'), 'utf8');
    const md = fs.readFileSync(path.join(runDir, 'analysis-report.md'), 'utf8');

    const svgByView = (viewId) => {
      const m = html.match(new RegExp(`data-view-id="${viewId}"[\\s\\S]*?(<svg class="chart-svg"[\\s\\S]*?<\\/svg>)`));
      assert.ok(m, `missing rendered SVG for view_id=${viewId}`);
      return m[1];
    };

    // Universal T-05 Mode 1 invariant: ALL 18 baseline charts in Slice 2 MUST use strict 696px 1:1 viewBox width
    for (const def of chartDefs) {
      const svg = svgByView(def.view_id);
      assert.match(svg, /viewBox="0 0 696 [\d.]+"/, `${def.type} (${def.view_id}) must declare viewBox="0 0 696 ..."`);
    }

    // Verify specific upgraded geometry & craft fixes across the 18 charts!
    // 1. Bar: 2-line wrap (<tspan) + benchmark line
    assert.ok(svgByView('v-bar').includes('<tspan'), 'long Chinese bar label must wrap cleanly with <tspan>');
    assert.ok(svgByView('v-bar').includes('class="benchmark"'));

    // 2. Diverging-bar: negative direct label X must be strictly greater than row label X (zero collision!)
    const divSvg = svgByView('v-diverging');
    const rowLabelXs = [...divSvg.matchAll(/<text x="([\d.]+)"[^>]*class="chart-label"/g)].map((m) => Number(m[1]));
    const negValXs = [...divSvg.matchAll(/<text x="([\d.]+)"[^>]*text-anchor="end"[^>]*class="chart-value is-negative"/g)].map((m) => Number(m[1]));
    assert.ok(negValXs.length >= 2, 'diverging-bar must render negative direct labels');
    const maxRowLabelX = Math.max(...rowLabelXs);
    for (const nx of negValXs) {
      assert.ok(nx > maxRowLabelX + 40, `diverging-bar negative label x=${nx} collides with row label x=${maxRowLabelX}`);
    }

    // 3. Dot: dot-stem + benchmark
    assert.ok(svgByView('v-dot').includes('class="dot-stem"'));

    // 4. Line: confidence-band + shaded-period + event text + non-zero baseline
    const lineSvg = svgByView('v-line');
    assert.ok(lineSvg.includes('class="confidence-band"'), 'line chart must render confidence band');
    assert.ok(lineSvg.includes('class="shaded-period"'), 'line chart must render shaded period');
    assert.ok(lineSvg.includes('会员体系改版'), 'line chart must render event callout');
    assert.equal(/>0%</.test(lineSvg), false, 'line chart with zero_baseline=false must not force 0% tick');

    // 5. Scatter: both x_label, y_label, trendline, and formatted ticks
    const scatSvg = svgByView('v-scatter');
    assert.ok(scatSvg.includes('单篇投放花费（元）') && scatSvg.includes('互动转化率'), 'scatter must render both x_label and y_label');
    assert.ok(scatSvg.includes('class="trendline"'), 'scatter must render optional OLS trendline');
    assert.ok(scatSvg.includes('%') && scatSvg.includes('元'), 'scatter ticks must format both X currency and Y percent');

    // 6. Dumbbell: legend + delta label
    const dumbSvg = svgByView('v-dumbbell');
    assert.ok(dumbSvg.includes('class="dumbbell-line') && dumbSvg.includes('改版前') && dumbSvg.includes('改版后'));
    assert.ok(dumbSvg.includes('+9.5%'), 'dumbbell must show signed delta label');

    // 7. Slope: TRUE diagonal two-column slopegraph (x1 !== x2, y1 !== y2, column headers, nudged labels)
    const slopeSvg = svgByView('v-slope');
    assert.ok(slopeSvg.includes('2025 Q4') && slopeSvg.includes('2026 Q1'), 'slopegraph must render left & right column headers');
    const slopeLines = [...slopeSvg.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)"[^>]*class="slope-line/g)];
    assert.equal(slopeLines.length, 4, 'slopegraph must render 4 diagonal slope lines');
    assert.ok(slopeLines.some((m) => Number(m[1]) < Number(m[3]) - 100 && Math.abs(Number(m[2]) - Number(m[4])) > 5), 'slopegraph lines must be diagonal across two columns');
    assert.match(md, /\|\s*项目\s*\|\s*起点\s*\|\s*终点\s*\|/, 'Markdown must keep canonical slope table headers');

    // 8. Stacked-bar: wrapping multi-row legend (at least 2 distinct legend Y coordinates, zero overflow past 696)
    const stackedSvg = svgByView('v-stacked');
    const legendYs = new Set([...stackedSvg.matchAll(/<text x="([\d.]+)" y="([\d.]+)" class="legend-label"/g)].map((m) => Number(m[2])));
    const legendXs = [...stackedSvg.matchAll(/<text x="([\d.]+)" y="([\d.]+)" class="legend-label"/g)].map((m) => Number(m[1]));
    assert.ok(legendYs.size >= 2, 'stacked-bar with 6 Chinese legend labels must wrap onto >= 2 rows');
    assert.ok(Math.max(...legendXs) < 696, 'stacked-bar legend must never overflow 696px width');

    // 9. Normalized stacked bar
    assert.ok(svgByView('v-norm-stacked').includes('segment-0'));

    // 10. Heatmap: cell denominator n= displayed in SVG & Markdown
    const heatSvg = svgByView('v-heatmap');
    assert.ok(heatSvg.includes('class="heat-cell"') && heatSvg.includes('n=320'), 'heatmap must render cell denominator n=');
    assert.ok(md.includes('n=320') && md.includes('| 行 | 列 | 数值 | 样本量 |'));

    // 11. Histogram: pre-binned labels + Y-axis ticks
    const histSvg = svgByView('v-hist-prebinned');
    assert.ok(histSvg.includes('100–500') && histSvg.includes('笔记篇数'), 'pre-binned histogram must render bin labels and Y title');

    // 12. ECDF: pre-computed curve + 0%-100% Y ticks + P50 crosshair
    const ecdfSvg = svgByView('v-ecdf-pre');
    assert.ok(ecdfSvg.includes('100%') && ecdfSvg.includes('P50'), 'ECDF must render 0%-100% Y ticks and P50 reference');

    // 13. Box: 5-number boxplot (box-fill + box-median + outlier circle + direct median)
    const boxSvg = svgByView('v-box-5num');
    assert.ok(boxSvg.includes('class="box-fill') && boxSvg.includes('class="box-median') && boxSvg.includes('999元'));
    assert.ok(md.includes('| 项目 | 最小值 | Q1 | 中位数 | Q3 | 最大值 |'));

    // 14. Interval: benchmark + formatted range summary
    const intSvg = svgByView('v-interval');
    assert.ok(intSvg.includes('class="benchmark"') && intSvg.includes('[4.2%, 13%]') || intSvg.includes('[4.2%'));

    // 15. Strip: dynamic CJK left margin (> 130px, NOT hardcoded 80px!) + median bar
    const stripSvg = svgByView('v-strip');
    const stripLabelXs = [...stripSvg.matchAll(/<text x="([\d.]+)"[^>]*class="chart-label"/g)].map((m) => Number(m[1]));
    assert.ok(Math.max(...stripLabelXs) > 120, `strip chart must use dynamic CJK margin, got x=${Math.max(...stripLabelXs)}`);
    assert.ok(stripSvg.includes('class="box-median'), 'strip chart must render group median bar');

    // 16. Small-multiple-line: TRUE multi-panel grid (4 .panel-title elements + .line-ghost reference lines)
    const smSvg = svgByView('v-small-mult');
    const panelTitles = [...smSvg.matchAll(/class="panel-title"/g)];
    assert.equal(panelTitles.length, 4, 'small-multiple-line must render 4 distinct panels');
    assert.ok(smSvg.includes('class="line-ghost"'), 'small-multiple-line must render ghost peer reference lines');

    // 17 & 18. Bubble & Quadrant: size legend + 4 quadrant corner labels + dual axis labels
    const bubSvg = svgByView('v-bubble');
    assert.ok(bubSvg.includes('class="size-legend"') && bubSvg.includes('笔记篇数'), 'bubble must render size legend');
    const quadSvg = svgByView('v-quadrant');
    const quadLabels = [...quadSvg.matchAll(/class="quadrant-label"/g)];
    assert.equal(quadLabels.length, 4, 'quadrant must render 4 corner quadrant labels');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 3: 4 new consulting chart types (waterfall, funnel, combo-bar-line, grouped-bar) + backward-compat variants compile & pass final check', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-new4-'));
  try {
    const chartDefs = [
      {
        type: 'waterfall',
        view_id: 'v-waterfall',
        title: '19. 年度利润桥接分解瀑布图',
        format: 'compact',
        unit: '元',
        digits: 1,
        y_label: '贡献额（元）',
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
        type: 'funnel',
        view_id: 'v-funnel',
        title: '20. 种草到成交全链路转化漏斗',
        format: 'compact',
        digits: 1,
        data: [
          { label: '笔记总曝光人数', value: 1250000 },
          { label: '内容详情页点击', value: 186000 },
          { label: '商品卡片加购', value: 37200, highlight: true },
          { label: '最终支付成交', value: 14880 },
        ],
      },
      {
        type: 'combo-bar-line',
        view_id: 'v-combo',
        title: '21. 月度投放规模与互动转化率双轴组合图',
        bar_label: '笔记发帖量（篇）',
        line_label: '平均点击转化率',
        bar_format: 'number',
        bar_unit: '篇',
        bar_digits: 0,
        line_format: 'percent',
        line_input_scale: 'fraction',
        line_digits: 1,
        data: [
          { label: '1月', bar: 120, line: 0.042 },
          { label: '2月', bar: 145, line: 0.048 },
          { label: '3月', bar: 210, line: 0.061, highlight: true },
          { label: '4月', bar: 290, line: 0.053 },
          { label: '5月', bar: 340, line: 0.045 },
          { label: '6月', bar: 260, line: 0.058 },
        ],
      },
      {
        type: 'grouped-bar',
        view_id: 'v-grouped',
        title: '22. 多季度各品类毛利率分组柱图',
        format: 'percent',
        input_scale: 'percent',
        digits: 1,
        highlight_series: '专业竞速线',
        y_label: '毛利率',
        data: [
          {
            label: '华东大区',
            values: [
              { series: '专业竞速线', value: 64.5 },
              { series: '缓震慢跑线', value: 52.8 },
              { series: '休闲基础线', value: 41.2 },
            ],
          },
          {
            label: '华南大区',
            values: [
              { series: '专业竞速线', value: 61.2 },
              { series: '缓震慢跑线', value: 50.4 },
              { series: '休闲基础线', value: 39.6 },
            ],
          },
          {
            label: '华北大区',
            values: [
              { series: '专业竞速线', value: 58.9 },
              { series: '缓震慢跑线', value: 49.1 },
              { series: '休闲基础线', value: 38.4 },
            ],
          },
        ],
      },
      // Backward-compat checks: 3-number box, raw histogram, raw ecdf
      {
        type: 'box',
        view_id: 'v-box-compat',
        title: '兼容旧版三数箱线图',
        data: [
          { label: 'A组', low: 20, mid: 45, high: 80 },
          { label: 'B组', low: 35, mid: 62, high: 95 },
        ],
      },
      {
        type: 'histogram',
        view_id: 'v-hist-raw',
        title: '兼容原始样本点直方图',
        data: [12, 18, 22, 25, 29, 31, 34, 42, 55, 68, 95].map((value, i) => ({ label: `r${i}`, value })),
      },
      {
        type: 'ecdf',
        view_id: 'v-ecdf-raw',
        title: '兼容原始样本点 ECDF',
        data: [12, 18, 22, 25, 29, 31, 34, 42, 55, 68, 95].map((value, i) => ({ label: `r${i}`, value })),
      },
    ];

    const runDir = buildRunWithCharts(tmp, chartDefs);
    const ren = runQuanti(['render', runDir]);
    assert.equal(ren.status, 0, `4-new-charts render failed:\n${ren.stdout}\n${ren.stderr}`);

    const fin = runQuanti(['check', runDir, '--stage', 'final']);
    assert.equal(fin.status, 0, `4-new-charts final check failed:\n${fin.stdout}\n${fin.stderr}`);

    const html = fs.readFileSync(path.join(runDir, 'analysis-report.html'), 'utf8');
    const md = fs.readFileSync(path.join(runDir, 'analysis-report.md'), 'utf8');

    const svgByView = (viewId) => {
      const m = html.match(new RegExp(`data-view-id="${viewId}"[\\s\\S]*?(<svg class="chart-svg"[\\s\\S]*?<\\/svg>)`));
      assert.ok(m, `missing rendered SVG for view_id=${viewId}`);
      return m[1];
    };

    // 19..22 + compat variants MUST ALL use strict 696px 1:1 viewBox width
    for (const def of chartDefs) {
      const svg = svgByView(def.view_id);
      assert.match(svg, /viewBox="0 0 696 [\d.]+"/, `${def.type} (${def.view_id}) must declare viewBox="0 0 696 ..."`);
    }

    // 19. Waterfall: connector lines, positive/negative/total bars, signed delta labels, Markdown table
    const wfSvg = svgByView('v-waterfall');
    assert.ok(wfSvg.includes('class="connector"'), 'waterfall must render horizontal bridge connector lines');
    assert.ok(wfSvg.includes('is-total') && wfSvg.includes('is-negative') && wfSvg.includes('is-highlight'));
    assert.ok(wfSvg.includes('+185万元') || wfSvg.includes('+185.0万元') || wfSvg.includes('+185'));
    assert.match(md, /\|\s*项目\s*\|\s*类型\s*\|\s*数值\s*\|/);

    // 20. Funnel: tapering bars, flow connectors, % of top & step conversion callouts, Markdown table
    const fnSvg = svgByView('v-funnel');
    assert.ok(fnSvg.includes('class="funnel-flow"'), 'funnel must render tapering flow connectors');
    assert.ok(fnSvg.includes('100%') || fnSvg.includes('100.0%'));
    assert.ok(fnSvg.includes('转化'), 'funnel must display step conversion callout');
    assert.match(md, /\|\s*阶段\s*\|\s*数值\s*\|\s*总转化率\s*\|\s*环节转化率\s*\|/);

    // 21. Combo bar-line: dual axes (left bar title + right line title + % ticks + bars + polyline), Markdown table
    const cbSvg = svgByView('v-combo');
    assert.ok(cbSvg.includes('笔记发帖量（篇）') && cbSvg.includes('平均点击转化率'), 'combo chart must render both axis titles');
    assert.ok(cbSvg.includes('<polyline') && cbSvg.includes('class="bar') && cbSvg.includes('%'));
    assert.match(md, /\|\s*项目\s*\|\s*笔记发帖量（篇）\s*\|\s*平均点击转化率\s*\|/);

    // 22. Grouped bar: clustered bars + legend + direct values, Markdown table
    const gbSvg = svgByView('v-grouped');
    assert.ok(gbSvg.includes('专业竞速线') && gbSvg.includes('缓震慢跑线') && gbSvg.includes('64.5%'));
    assert.match(md, /\|\s*项目\s*\|\s*系列\s*\|\s*数值\s*\|/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 4 (T-03): optional 1-line reading_guide (absent / compact string / collapsed legacy object) & bottom-right subtle chart footer links', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-chrome-t03-'));
  try {
    const runDir = buildRunWithCharts(tmp, [
      {
        type: 'bar',
        view_id: 'v-guide-string',
        title: '精简字符串单行导读测试',
        reading_guide: '0 轴右侧为正向领先，左侧为落后项。',
        data: [{ label: '甲', value: 120, highlight: true }, { label: '乙', value: 80 }],
      },
      {
        type: 'bar',
        view_id: 'v-guide-omitted',
        title: '自明图表省略导读测试',
        reading_guide: undefined,
        data: [{ label: '甲', value: 90, highlight: true }, { label: '乙', value: 60 }],
      },
      {
        type: 'bar',
        view_id: 'v-guide-legacy',
        title: '兼容旧三栏对象导读测试',
        reading_guide: {
          focus: '先看深色焦点柱',
          comparison: '同一标尺比较两项',
          signal: '甲显著高于乙',
        },
        data: [{ label: '甲', value: 150, highlight: true }, { label: '乙', value: 70 }],
      },
    ], {
      specMutate: (spec) => {
        const extraCharts = spec.sections.at(-1).charts;
        delete extraCharts[1].reading_guide;
      },
    });

    const pre = runQuanti(['check', runDir, '--stage', 'preflight']);
    assert.equal(pre.status, 0, `preflight failed with optional/string reading_guide:\n${pre.stdout}\n${pre.stderr}`);
    const ren = runQuanti(['render', runDir]);
    assert.equal(ren.status, 0, `render failed:\n${ren.stdout}\n${ren.stderr}`);
    const fin = runQuanti(['check', runDir, '--stage', 'final']);
    assert.equal(fin.status, 0, `final check failed:\n${fin.stdout}\n${fin.stderr}`);

    const html = fs.readFileSync(path.join(runDir, 'analysis-report.html'), 'utf8');
    const md = fs.readFileSync(path.join(runDir, 'analysis-report.md'), 'utf8');

    const cardByView = (viewId) => {
      const m = html.match(new RegExp(`<figure[^>]*data-view-id="${viewId}"[\\s\\S]*?<\\/figure>`));
      assert.ok(m, `missing chart-card for ${viewId}`);
      return m[0];
    };

    // 1. Compact string reading_guide renders single-line guide without <ol>
    const strCard = cardByView('v-guide-string');
    assert.match(strCard, /<p class="chart-reading-guide"[^>]*>[\s\S]*0 轴右侧为正向领先，左侧为落后项。[\s\S]*<\/p>/);
    assert.equal(strCard.includes('<ol>'), false, 'slim 1-line reading_guide must NOT render 3-column <ol>');

    // 2. Omitted reading_guide renders ZERO .chart-reading-guide
    const omitCard = cardByView('v-guide-omitted');
    assert.equal(omitCard.includes('chart-reading-guide'), false, 'absent reading_guide must be completely omitted');

    // 3. Legacy object reading_guide collapses cleanly into single-line <p> (ZERO <ol>)
    const legCard = cardByView('v-guide-legacy');
    assert.match(legCard, /<p class="chart-reading-guide"[^>]*>[\s\S]*先看深色焦点柱[\s\S]*同一标尺比较两项[\s\S]*甲显著高于乙[\s\S]*<\/p>/);
    assert.equal(legCard.includes('<ol>'), false, 'legacy object reading_guide must collapse to single line (no <ol>)');

    // 4. Export controls sit inside .chart-foot AFTER .svg-box (never as top-bar boxed controls before SVG)
    for (const viewId of ['v-guide-string', 'v-guide-omitted', 'v-guide-legacy']) {
      const card = cardByView(viewId);
      const svgIdx = card.indexOf('<div class="svg-box">');
      const footIdx = card.indexOf('<div class="chart-foot">');
      const toolsIdx = card.indexOf('class="chart-tools"');
      assert.ok(svgIdx > 0, `${viewId} must wrap SVG in .svg-box`);
      assert.ok(footIdx > svgIdx, `${viewId} .chart-foot must appear AFTER .svg-box`);
      assert.ok(toolsIdx > footIdx, `${viewId} .chart-tools must live inside .chart-foot after SVG`);
      for (const action of ['toggle-table', 'copy-data', 'download-csv', 'download-svg']) {
        assert.ok(card.includes(`data-action="${action}"`), `${viewId} missing footer action ${action}`);
      }
      for (const label of ['查看数据表', '复制数据', '下载 CSV', '下载 SVG']) {
        assert.ok(card.includes(label), `${viewId} missing footer link label ${label}`);
      }
    }

    // 5. Markdown includes concise single-line guide when present and omits it when absent
    assert.ok(md.includes('**怎么看**：0 轴右侧为正向领先，左侧为落后项。'));
    assert.ok(md.includes('**怎么看**：先看深色焦点柱；同一标尺比较两项；甲显著高于乙。'));
    const omitMdSection = md.slice(md.indexOf('#### 图表：自明图表省略导读测试'), md.indexOf('#### 图表：兼容旧三栏对象导读测试'));
    assert.equal(omitMdSection.includes('**怎么看**'), false, 'Markdown must omit **怎么看** when reading_guide is absent');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 5A: Scatter trendline clips parametrically to viewport without bending regression slope', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-trend-clip-'));
  try {
    // Analytic benchmark 1: all 4 points inside [0, 10] x [0, 10], exact OLS y = (25/13)x - 60/13
    // At x=2, y_hat = -10/13 < 0; at x=8, y_hat = 140/13 > 10.
    // Exact viewport-clipped endpoints against [0, 10] x [0, 10] MUST be (2.4, 0) -> (7.6, 10)!
    // Analytic benchmark 2: exact OLS y = 2x + 1 on x in [1, 10], zoomed to [0, 10] x [0, 10] -> clipped to (1, 3) -> (4.5, 10).
    // Analytic benchmark 3: exact OLS y = 2x + 20 entirely above [0, 10] x [0, 10] -> omitted cleanly (no clamped edge line!).
    const chartDefs = [
      {
        type: 'scatter',
        view_id: 'v-trend-both-clip',
        title: '散点趋势线双端视窗裁剪精度检验',
        x_min: 0,
        x_max: 10,
        y_min: 0,
        y_max: 10,
        zero_baseline: true,
        trendline: true,
        data: [
          { label: 'P1', x: 2, y: 0 },
          { label: 'P2', x: 3, y: 0 },
          { label: 'P3', x: 7, y: 10 },
          { label: 'P4', x: 8, y: 10 },
        ],
      },
      {
        type: 'scatter',
        view_id: 'v-trend-top-clip',
        title: '散点趋势线上界视窗裁剪精度检验',
        x_min: 0,
        x_max: 10,
        y_min: 0,
        y_max: 10,
        zero_baseline: true,
        trendline: true,
        data: [
          { label: 'A', x: 1, y: 3 },
          { label: 'B', x: 2, y: 5 },
          { label: 'C', x: 3, y: 7 },
          { label: 'D', x: 4, y: 9 },
          { label: 'E', x: 10, y: 21 },
        ],
      },
      {
        type: 'scatter',
        view_id: 'v-trend-outside',
        title: '趋势线完全位于视窗外时不绘制伪折线',
        x_min: 0,
        x_max: 10,
        y_min: 0,
        y_max: 10,
        zero_baseline: true,
        trendline: true,
        data: [
          { label: 'U1', x: 1, y: 22 },
          { label: 'U2', x: 2, y: 24 },
          { label: 'U3', x: 3, y: 26 },
        ],
      },
    ];

    const runDir = buildRunWithCharts(tmp, chartDefs);
    const ren = runQuanti(['render', runDir]);
    assert.equal(ren.status, 0, `trendline clip render failed:\n${ren.stdout}\n${ren.stderr}`);
    const fin = runQuanti(['check', runDir, '--stage', 'final']);
    assert.equal(fin.status, 0, `trendline clip final check failed:\n${fin.stdout}\n${fin.stderr}`);

    const html = fs.readFileSync(path.join(runDir, 'analysis-report.html'), 'utf8');
    const svgByView = (viewId) => {
      const m = html.match(new RegExp(`data-view-id="${viewId}"[\\s\\S]*?(<svg class="chart-svg"[\\s\\S]*?<\\/svg>)`));
      assert.ok(m, `missing SVG for ${viewId}`);
      return m[1];
    };

    const parseTrendEndpointsInData = (svg, xMin, xMax, yMin, yMax) => {
      const gridLines = [...svg.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)" class="grid"\/>/g)];
      assert.ok(gridLines.length >= 2, 'scatter must render y-grid lines');
      const left = Number(gridLines[0][1]);
      const rightEdge = Number(gridLines[0][3]);
      const gridYs = gridLines.map((m) => Number(m[2]));
      const top = Math.min(...gridYs);
      const bottom = Math.max(...gridYs);

      const tm = svg.match(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)" class="trendline"\/>/);
      assert.ok(tm, 'missing rendered trendline');
      const px1 = Number(tm[1]);
      const py1 = Number(tm[2]);
      const px2 = Number(tm[3]);
      const py2 = Number(tm[4]);

      const toDataX = (px) => xMin + ((px - left) / (rightEdge - left)) * (xMax - xMin);
      const toDataY = (py) => yMin + (1 - (py - top) / (bottom - top)) * (yMax - yMin);
      return {
        x1: toDataX(px1),
        y1: toDataY(py1),
        x2: toDataX(px2),
        y2: toDataY(py2),
      };
    };

    // Benchmark 1: y = (25/13)x - 60/13 clipped to [0, 10] x [0, 10] => (2.4, 0) -> (7.6, 10)
    const ep1 = parseTrendEndpointsInData(svgByView('v-trend-both-clip'), 0, 10, 0, 10);
    const slope1 = 25 / 13;
    const intercept1 = -60 / 13;
    assert.ok(
      Math.abs(ep1.y1 - (slope1 * ep1.x1 + intercept1)) < 1e-3,
      `endpoint 1 off regression line: (${ep1.x1}, ${ep1.y1}), expected y=${slope1 * ep1.x1 + intercept1}`,
    );
    assert.ok(
      Math.abs(ep1.y2 - (slope1 * ep1.x2 + intercept1)) < 1e-3,
      `endpoint 2 off regression line: (${ep1.x2}, ${ep1.y2}), expected y=${slope1 * ep1.x2 + intercept1}`,
    );
    assert.ok(Math.abs(ep1.x1 - 2.4) < 1e-3 && Math.abs(ep1.y1 - 0) < 1e-3, `expected (2.4, 0), got (${ep1.x1}, ${ep1.y1})`);
    assert.ok(Math.abs(ep1.x2 - 7.6) < 1e-3 && Math.abs(ep1.y2 - 10) < 1e-3, `expected (7.6, 10), got (${ep1.x2}, ${ep1.y2})`);

    // Benchmark 2: y = 2x + 1 clipped to [0, 10] x [0, 10] => (1, 3) -> (4.5, 10)
    const ep2 = parseTrendEndpointsInData(svgByView('v-trend-top-clip'), 0, 10, 0, 10);
    assert.ok(Math.abs(ep2.y1 - (2 * ep2.x1 + 1)) < 1e-3, `endpoint 1 off y=2x+1: (${ep2.x1}, ${ep2.y1})`);
    assert.ok(Math.abs(ep2.y2 - (2 * ep2.x2 + 1)) < 1e-3, `endpoint 2 off y=2x+1: (${ep2.x2}, ${ep2.y2})`);
    assert.ok(Math.abs(ep2.x1 - 1) < 1e-3 && Math.abs(ep2.y1 - 3) < 1e-3, `expected (1, 3), got (${ep2.x1}, ${ep2.y1})`);
    assert.ok(Math.abs(ep2.x2 - 4.5) < 1e-3 && Math.abs(ep2.y2 - 10) < 1e-3, `expected (4.5, 10), got (${ep2.x2}, ${ep2.y2})`);

    // Benchmark 3: trendline completely outside viewport -> no trendline rendered
    assert.equal(svgByView('v-trend-outside').includes('class="trendline"'), false, 'out-of-viewport trendline must not render a clamped edge line');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 5B: Optional logarithmic axes (scale/x_scale/y_scale="log") render 696px log-proportional ticks on bar/dot/line/scatter/bubble and fail-fast on <= 0', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-log-axis-'));
  try {
    const logChartDefs = [
      {
        type: 'bar',
        view_id: 'v-log-bar',
        title: '对数轴条形图（跨四个数量级长尾互动）',
        scale: 'log',
        format: 'compact',
        digits: 0,
        data: [
          { label: '头部爆款笔记', value: 100000, highlight: true },
          { label: '垂类腰部达人', value: 10000 },
          { label: '中腰部测评号', value: 1000 },
          { label: '普通素人分享', value: 100 },
          { label: '冷启动新账号', value: 10 },
        ],
      },
      {
        type: 'dot',
        view_id: 'v-log-dot',
        title: '对数轴 Cleveland 点图（跨三个数量级）',
        scale: 'log',
        format: 'number',
        digits: 0,
        data: [
          { label: 'A组', value: 10000, highlight: true },
          { label: 'B组', value: 1000 },
          { label: 'C组', value: 100 },
          { label: 'D组', value: 10 },
        ],
      },
      {
        type: 'line',
        view_id: 'v-log-line',
        title: '对数纵轴折线图（指数增长轨迹）',
        y_scale: 'log',
        y_label: '累计触达人数（对数）',
        format: 'number',
        digits: 0,
        data: [
          { label: '第1周', value: 10 },
          { label: '第2周', value: 100 },
          { label: '第3周', value: 1000 },
          { label: '第4周', value: 10000, highlight: true },
        ],
      },
      {
        type: 'scatter',
        view_id: 'v-log-scatter',
        title: '双对数散点图与幂律趋势线',
        x_scale: 'log',
        y_scale: 'log',
        x_label: '粉丝量（对数）',
        y_label: '单篇互动（对数）',
        trendline: true,
        digits: 0,
        data: [
          { label: 'S1', x: 10, y: 10 },
          { label: 'S2', x: 100, y: 100 },
          { label: 'S3', x: 1000, y: 1000, highlight: true },
          { label: 'S4', x: 10000, y: 10000 },
        ],
      },
      {
        type: 'scatter',
        view_id: 'v-semilog-scatter',
        title: '半对数散点图（X 对数 / Y 线性）',
        x_scale: 'log',
        y_scale: 'linear',
        x_label: '投放金额（对数）',
        y_label: '留存率',
        digits: 0,
        data: [
          { label: 'M1', x: 10, y: 10 },
          { label: 'M2', x: 100, y: 20 },
          { label: 'M3', x: 1000, y: 30 },
          { label: 'M4', x: 10000, y: 40, highlight: true },
        ],
      },
      {
        type: 'bubble',
        view_id: 'v-log-bubble',
        title: '对数轴气泡图（长尾渠道矩阵）',
        scale: 'log',
        x_label: '曝光量（对数）',
        y_label: '互动量（对数）',
        size_label: '笔记数',
        digits: 0,
        data: [
          { label: '头部达人', x: 100000, y: 10000, size: 20, highlight: true },
          { label: '腰部达人', x: 10000, y: 1500, size: 120 },
          { label: '初级素人', x: 500, y: 45, size: 480 },
        ],
      },
    ];

    const okDir = buildRunWithCharts(path.join(tmp, 'log-ok'), logChartDefs);
    const ren = runQuanti(['render', okDir]);
    assert.equal(ren.status, 0, `log-axis render failed:\n${ren.stdout}\n${ren.stderr}`);
    const fin = runQuanti(['check', okDir, '--stage', 'final']);
    assert.equal(fin.status, 0, `log-axis final check failed:\n${fin.stdout}\n${fin.stderr}`);

    const html = fs.readFileSync(path.join(okDir, 'analysis-report.html'), 'utf8');
    const svgByView = (viewId) => {
      const m = html.match(new RegExp(`data-view-id="${viewId}"[\\s\\S]*?(<svg class="chart-svg"[\\s\\S]*?<\\/svg>)`));
      assert.ok(m, `missing SVG for ${viewId}`);
      return m[1];
    };

    for (const def of logChartDefs) {
      assert.match(svgByView(def.view_id), /viewBox="0 0 696 [\d.]+"/, `${def.view_id} must preserve 696px 1:1 Swiss viewBox`);
    }

    // Bar log check: widths of 10, 100, 1000, 10000, 100000 must increase by equal pixel steps per decade!
    const barSvg = svgByView('v-log-bar');
    const barWidths = [...barSvg.matchAll(/<rect x="[\d.]+" y="[\d.]+" width="([\d.]+)" height="[\d.]+"[^>]*class="bar/g)].map((m) => Number(m[1]));
    assert.equal(barWidths.length, 5, 'log bar chart must render 5 bars');
    const [w100k, w10k, w1k, w100, w10] = barWidths;
    const midRatio = (w1k - w10) / (w100k - w10);
    assert.ok(Math.abs(midRatio - 0.5) < 0.02, `log bar chart not logarithmically spaced: midRatio=${midRatio}, widths=${JSON.stringify(barWidths)}`);
    assert.ok(barSvg.includes('class="axis-label"'), 'log bar chart must render explicit log axis tick labels');
    assert.equal(/\brx="/i.test(barSvg), false, 'log bar chart must retain sharp 0px Swiss geometry');

    // Dot log check: equal pixel jumps per decade (10 -> 100 -> 1000 -> 10000)
    const dotSvg = svgByView('v-log-dot');
    const dotCxs = [...dotSvg.matchAll(/<circle cx="([\d.]+)" cy="[\d.]+" r="[\d.]+" class="dot/g)].map((m) => Number(m[1]));
    assert.equal(dotCxs.length, 4);
    const d1 = dotCxs[0] - dotCxs[1];
    const d2 = dotCxs[1] - dotCxs[2];
    const d3 = dotCxs[2] - dotCxs[3];
    assert.ok(Math.abs(d1 - d2) < 1.5 && Math.abs(d2 - d3) < 1.5 && d1 > 50, `log dot spacing non-uniform: diffs=[${d1}, ${d2}, ${d3}]`);

    // Line log check: Y positions for 10, 100, 1000, 10000 must be equidistant vertically!
    const lineSvg = svgByView('v-log-line');
    const lineCys = [...lineSvg.matchAll(/<circle cx="[\d.]+" cy="([\d.]+)" r="[\d.]+" class="line-dot/g)].map((m) => Number(m[1]));
    assert.equal(lineCys.length, 4);
    const ly1 = lineCys[0] - lineCys[1];
    const ly2 = lineCys[1] - lineCys[2];
    const ly3 = lineCys[2] - lineCys[3];
    assert.ok(Math.abs(ly1 - ly2) < 1.5 && Math.abs(ly2 - ly3) < 1.5 && ly1 > 30, `log line Y spacing non-uniform: diffs=[${ly1}, ${ly2}, ${ly3}]`);
    assert.ok(lineSvg.includes('>10<') && lineSvg.includes('>100<') && lineSvg.includes('>1,000<') && lineSvg.includes('>10,000<'), 'log line must render clean power-of-10 ticks');

    // Scatter log-log check: equidistant decade jumps on both axes + trendline
    const scatSvg = svgByView('v-log-scatter');
    const scatPts = [...scatSvg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="[\d.]+" class="dot/g)].map((m) => ({ cx: Number(m[1]), cy: Number(m[2]) }));
    assert.equal(scatPts.length, 4);
    const sx1 = scatPts[1].cx - scatPts[0].cx;
    const sx2 = scatPts[2].cx - scatPts[1].cx;
    const sy1 = scatPts[0].cy - scatPts[1].cy;
    const sy2 = scatPts[1].cy - scatPts[2].cy;
    assert.ok(Math.abs(sx1 - sx2) < 1.5 && Math.abs(sy1 - sy2) < 1.5, `log-log scatter non-uniform: sx=[${sx1},${sx2}], sy=[${sy1},${sy2}]`);
    assert.ok(scatSvg.includes('class="trendline"'), 'log-log scatter must render power-law trendline');

    // Bubble log check
    const bubSvg = svgByView('v-log-bubble');
    assert.ok(bubSvg.includes('class="bubble is-highlight"'));

    // 2. Fail-fast on non-positive values (0 or negative) on ANY log axis
    const badLogCases = [
      ['bar zero', { type: 'bar', title: 'bar zero', scale: 'log', data: [{ label: 'A', value: 0 }, { label: 'B', value: 100 }] }],
      ['bar negative', { type: 'bar', title: 'bar neg', scale: 'log', data: [{ label: 'A', value: -5 }, { label: 'B', value: 100 }] }],
      ['bar benchmark zero', { type: 'bar', title: 'bar bench 0', scale: 'log', benchmark: 0, data: [{ label: 'A', value: 10 }, { label: 'B', value: 100 }] }],
      ['dot zero', { type: 'dot', title: 'dot zero', scale: 'log', data: [{ label: 'A', value: 0 }, { label: 'B', value: 100 }] }],
      ['line zero', { type: 'line', title: 'line zero', y_scale: 'log', data: [{ label: '1月', value: 0 }, { label: '2月', value: 100 }] }],
      ['scatter x zero', { type: 'scatter', title: 'scat x 0', x_scale: 'log', data: [{ label: 'A', x: 0, y: 10 }, { label: 'B', x: 100, y: 20 }] }],
      ['scatter y neg', { type: 'scatter', title: 'scat y neg', y_scale: 'log', data: [{ label: 'A', x: 10, y: -2 }, { label: 'B', x: 100, y: 20 }] }],
      ['bubble y zero', { type: 'bubble', title: 'bub y 0', scale: 'log', data: [{ label: 'A', x: 10, y: 0, size: 5 }, { label: 'B', x: 100, y: 20, size: 10 }] }],
    ];
    for (const [name, chartDef] of badLogCases) {
      const badDir = buildRunWithCharts(path.join(tmp, `bad-${name.replace(/\s+/g, '-')}`), [chartDef]);
      const badRes = runQuanti(['render', badDir]);
      assert.notEqual(badRes.status, 0, `expected non-positive log case "${name}" to fail-fast`);
      assert.match(badRes.stderr + badRes.stdout, /log|positive|> 0|对数/i, `expected clear log error for "${name}", got: ${badRes.stderr}`);
    }

    // 3. report-spec.schema.json rejects invalid scale enum value (e.g. scale="exponential")
    const badSchemaDir = buildRunWithCharts(path.join(tmp, 'bad-scale-enum'), [
      { type: 'bar', title: '非法刻度类型', scale: 'exponential', data: [{ label: 'A', value: 10 }, { label: 'B', value: 100 }] },
    ]);
    const badSchemaRes = runQuanti(['check', badSchemaDir, '--stage', 'preflight', '--json']);
    assert.equal(badSchemaRes.status, 1, 'invalid scale enum must fail report-spec.json schema validation');
    assert.ok(JSON.parse(badSchemaRes.stdout).errors.some((e) => e.code === 'report-spec.json_schema'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 5C: Line chart (Whale Curve) avoids polyline collision on benchmark label and steeply rising start label', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-whale-label-'));
  try {
    const whalePoints = [
      { label: '0%', value: 0.0 },
      { label: '10%', value: 0.61 },
      { label: '20%', value: 0.98 },
      { label: '40%', value: 1.34 },
      { label: '60%', value: 1.431, highlight: true },
      { label: '80%', value: 1.31 },
      { label: '90%', value: 1.19 },
      { label: '100%', value: 1.0 },
    ];
    const runDir = buildRunWithCharts(tmp, [
      {
        type: 'line',
        view_id: 'v-whale-collision',
        title: '鲸鱼曲线标签避让回归检验',
        zero_baseline: true,
        benchmark: 1.0,
        benchmark_label: '组合总净利 100%',
        format: 'percent',
        input_scale: 'fraction',
        digits: 1,
        y_label: '累计利润占比',
        data: whalePoints,
      },
    ]);
    const ren = runQuanti(['render', runDir]);
    assert.equal(ren.status, 0, `whale render failed:\n${ren.stdout}\n${ren.stderr}`);
    const html = fs.readFileSync(path.join(runDir, 'analysis-report.html'), 'utf8');
    const svgMatch = html.match(/data-view-id="v-whale-collision"[\s\S]*?(<svg class="chart-svg"[\s\S]*?<\/svg>)/);
    assert.ok(svgMatch, 'missing whale SVG');
    const svg = svgMatch[1];

    const polyMatch = svg.match(/<polyline points="([^"]+)" class="line"\/>/);
    assert.ok(polyMatch, 'missing line polyline');
    const pts = polyMatch[1].trim().split(/\s+/).map((pair) => {
      const [px, py] = pair.split(',').map(Number);
      return { x: px, y: py };
    });

    const segIntersectsBox = (a, b, box) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const edges = [
        [-dx, a.x - box.x1],
        [dx, box.x2 - a.x],
        [-dy, a.y - box.y1],
        [dy, box.y2 - a.y],
      ];
      let t0 = 0;
      let t1 = 1;
      for (const [p, q] of edges) {
        if (Math.abs(p) < 1e-12) {
          if (q < 0) return false;
          continue;
        }
        const r = q / p;
        if (p < 0) {
          if (r > t1) return false;
          if (r > t0) t0 = r;
        } else {
          if (r < t0) return false;
          if (r < t1) t1 = r;
        }
      }
      return t0 <= t1;
    };

    const estW = (str, fsPx = 10.5) => [...str].reduce(
      (acc, ch) => acc + (/[\u2E80-\u9FFF]/.test(ch) ? 1.05 : 0.6) * fsPx,
      0,
    );

    const boxForText = (x, y, anchor, text, fsPx = 10.5) => {
      const w = estW(text, fsPx);
      const x1 = anchor === 'end' ? x - w : (anchor === 'middle' ? x - w / 2 : x);
      return { x1, x2: x1 + w, y1: y - fsPx, y2: y + 2 };
    };

    // 1. Benchmark label MUST NOT be crossed by any segment of the Whale curve polyline
    const bm = svg.match(/<text x="([\d.]+)" y="([\d.]+)" text-anchor="(start|middle|end)" class="benchmark-label">([^<]+)<\/text>/);
    assert.ok(bm, 'missing benchmark-label text');
    const bmBox = boxForText(Number(bm[1]), Number(bm[2]), bm[3], bm[4], 10);
    for (let i = 0; i < pts.length - 1; i += 1) {
      assert.equal(
        segIntersectsBox(pts[i], pts[i + 1], bmBox),
        false,
        `benchmark-label "${bm[4]}" at (${bm[1]}, ${bm[2]}, ${bm[3]}) collided with line segment ${i}: (${pts[i].x},${pts[i].y})->(${pts[i + 1].x},${pts[i + 1].y})`,
      );
    }

    // 2. Start-point "0.0%" / "0%" label MUST NOT be crossed by the steeply rising initial segment
    const startMatch = svg.match(/<text x="([\d.]+)" y="([\d.]+)" text-anchor="(start|middle|end)" class="chart-value">(0(?:\.0)?%)<\/text>/);
    assert.ok(startMatch, 'missing start-point 0%/0.0% label');
    const startBox = boxForText(Number(startMatch[1]), Number(startMatch[2]), startMatch[3], startMatch[4], 10.5);
    assert.equal(
      segIntersectsBox(pts[0], pts[1], startBox),
      false,
      `start label "${startMatch[4]}" at (${startMatch[1]}, ${startMatch[2]}) collided with rising initial segment (${pts[0].x},${pts[0].y})->(${pts[1].x},${pts[1].y})`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
