#!/usr/bin/env node
/**
 * Black-box headless Chromium visual-smoke blind-spot tests for planners-quanti-box:
 *  - Verifies `visual-smoke` detects clipped SVG labels (`clipped_texts`),
 *    internal SVG text-vs-text collisions (`overlapping_texts`), and duplicate
 *    SVG `<defs>`/element IDs (`duplicate_svg_ids`).
 *  - Verifies the baseline 22-chart editorial gallery passes `visual-smoke` cleanly
 *    with 0 clipped labels, 0 overlapping labels, and 0 duplicate SVG IDs.
 *  - Verifies `build_chart_gallery.mjs --include-edge-cases` compiles and exercises
 *    all blind-spot edge cases in Chromium (negative bar, horizontal grouped-bar,
 *    vertical negative grouped-bar, negative combo-bar-line, non-monotonic funnel,
 *    and duplicate same-dimension heatmaps).
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CHART_TYPES } from './lib/charts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const QUANTI_CLI = path.join(ROOT, 'scripts', 'quanti.mjs');
const GALLERY_SCRIPT = path.join(ROOT, 'evals', 'build_chart_gallery.mjs');

function runQuanti(args) {
  return spawnSync(process.execPath, [QUANTI_CLI, ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

function runGallery(args) {
  return spawnSync(process.execPath, [GALLERY_SCRIPT, ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

function makeSyntheticReportHtml(cardsHtml) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>Visual Smoke Detector Synthetic Fixture</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; font-family: "PingFang SC", "Noto Sans CJK SC", system-ui, sans-serif; background: #FAFAF8; color: #111111; }
  .hero { padding: 16px 0; }
  h1 { margin: 0; font-size: 24px; }
  .chart-card { background: #FFFFFF; padding: 16px; margin: 16px 0; border-top: 1px solid #111111; }
  .chart-reading-guide { font-size: 13px; color: #4A4A45; margin-bottom: 8px; }
  .chart-svg { display: block; width: 100%; max-width: 696px; height: auto; }
  .personal-watermark { font-size: 12px; color: #686862; margin-top: 24px; }
</style>
</head>
<body>
  <header class="hero">
    <h1>合成视觉巡检测试报告</h1>
  </header>
  <main>
    ${cardsHtml}
  </main>
  <footer class="personal-watermark">阿祖不看 TVC · demyth.info</footer>
</body>
</html>`;
}

function makeChartCard(viewId, chartType, svgInner, { width = 696, height = 220, svgStyle = '' } = {}) {
  const styleAttr = svgStyle ? ` style="${svgStyle}"` : '';
  return `<section class="chart-card" data-view-id="${viewId}" data-chart-type="${chartType}">
    <div class="chart-reading-guide">怎么看：检查 SVG 几何边界、文字防压盖与 ID 唯一性。</div>
    <svg class="chart-svg" viewBox="0 0 ${width} ${height}"${styleAttr} role="img" aria-label="${viewId}">
      ${svgInner}
    </svg>
  </section>`;
}

test('visual-smoke detects clipped_texts, overlapping_texts, and duplicate_svg_ids, and passes clean SVG', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-vsmoke-detectors-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // 1. Clean chart: well-spaced text + unique gradient ID -> PASS
  const cleanHtml = path.join(tmp, 'clean.html');
  fs.writeFileSync(cleanHtml, makeSyntheticReportHtml(
    makeChartCard('c-clean', 'bar', `
      <defs><linearGradient id="grad-unique-1"><stop offset="0%" stop-color="#fff"/><stop offset="100%" stop-color="#111"/></linearGradient></defs>
      <rect x="200" y="40" width="240" height="20" fill="url(#grad-unique-1)"/>
      <text x="180" y="54" text-anchor="end" font-size="13" fill="#111">私域老客复购</text>
      <text x="452" y="54" text-anchor="start" font-size="13" fill="#111">+24.6%</text>
      <rect x="200" y="90" width="160" height="20" fill="#B8321A"/>
      <text x="180" y="104" text-anchor="end" font-size="13" fill="#111">大促跨店满减</text>
      <text x="372" y="104" text-anchor="start" font-size="13" fill="#B8321A">-18.4%</text>
    `),
  ), 'utf8');
  const cleanRes = runQuanti(['visual-smoke', cleanHtml, '--out', path.join(tmp, 'out-clean'), '--json']);
  assert.equal(cleanRes.status, 0, `expected clean fixture to pass:\n${cleanRes.stdout}\n${cleanRes.stderr}`);
  const cleanJson = JSON.parse(cleanRes.stdout);
  const cleanDesktop = cleanJson.results.find((r) => r.label === 'desktop');
  assert.deepEqual(cleanDesktop.charts[0].clipped_texts, []);
  assert.deepEqual(cleanDesktop.charts[0].overlapping_texts, []);
  assert.deepEqual(cleanDesktop.duplicate_svg_ids, []);

  // 2. Clipped SVG text extending outside SVG viewBox -> FAIL with clipped_texts
  const clippedHtml = path.join(tmp, 'clipped.html');
  fs.writeFileSync(clippedHtml, makeSyntheticReportHtml(
    makeChartCard('c-clipped', 'bar', `
      <rect x="100" y="60" width="520" height="20" fill="#111"/>
      <text x="690" y="75" text-anchor="start" font-size="11" fill="#111">超长溢出的右边界标签</text>
    `),
  ), 'utf8');
  const clippedRes = runQuanti(['visual-smoke', clippedHtml, '--out', path.join(tmp, 'out-clipped'), '--json']);
  assert.equal(clippedRes.status, 1, 'clipped SVG text must fail visual-smoke');
  const clippedJson = JSON.parse(clippedRes.stdout);
  const clippedDesktop = clippedJson.results.find((r) => r.label === 'desktop');
  assert.ok(clippedDesktop.charts[0].clipped_texts.length >= 1, 'expected clipped_texts to be non-empty');

  // 3. Overlapping SVG text (negative bar label colliding with category label) -> FAIL with overlapping_texts
  const overlapHtml = path.join(tmp, 'overlap.html');
  fs.writeFileSync(overlapHtml, makeSyntheticReportHtml(
    makeChartCard('c-overlap', 'bar', `
      <rect x="140" y="60" width="120" height="20" fill="#B8321A"/>
      <text x="130" y="75" text-anchor="end" font-size="13" fill="#111">大促跨店满减渠道</text>
      <text x="132" y="75" text-anchor="end" font-size="13" font-weight="700" fill="#B8321A">-18.4%</text>
    `),
  ), 'utf8');
  const overlapRes = runQuanti(['visual-smoke', overlapHtml, '--out', path.join(tmp, 'out-overlap'), '--json']);
  assert.equal(overlapRes.status, 1, 'overlapping SVG text must fail visual-smoke');
  const overlapJson = JSON.parse(overlapRes.stdout);
  const overlapDesktop = overlapJson.results.find((r) => r.label === 'desktop');
  assert.ok(
    Array.isArray(overlapDesktop.charts[0].overlapping_texts) && overlapDesktop.charts[0].overlapping_texts.length >= 1,
    `expected overlapping_texts to report collision, got: ${JSON.stringify(overlapDesktop.charts[0])}`,
  );
  assert.ok(
    overlapJson.failures.some((f) => /overlap/i.test(f)),
    `expected failures to mention overlap, got: ${JSON.stringify(overlapJson.failures)}`,
  );

  // 4. Duplicate SVG <defs> gradient IDs across two heatmaps -> FAIL with duplicate_svg_ids
  const dupIdHtml = path.join(tmp, 'dup-id.html');
  fs.writeFileSync(dupIdHtml, makeSyntheticReportHtml(
    makeChartCard('c-hm-a', 'heatmap', `
      <defs><linearGradient id="hm-192"><stop offset="0%" stop-color="#f2f5f8"/><stop offset="100%" stop-color="#1e5b88"/></linearGradient></defs>
      <rect x="40" y="40" width="120" height="30" fill="url(#hm-192)"/>
      <text x="40" y="95" font-size="13" fill="#111">矩阵 A</text>
    `) + makeChartCard('c-hm-b', 'heatmap', `
      <defs><linearGradient id="hm-192"><stop offset="0%" stop-color="#f2f5f8"/><stop offset="100%" stop-color="#B8321A"/></linearGradient></defs>
      <rect x="40" y="40" width="120" height="30" fill="url(#hm-192)"/>
      <text x="40" y="95" font-size="13" fill="#111">矩阵 B</text>
    `),
  ), 'utf8');
  const dupRes = runQuanti(['visual-smoke', dupIdHtml, '--out', path.join(tmp, 'out-dup'), '--json']);
  assert.equal(dupRes.status, 1, 'duplicate SVG IDs must fail visual-smoke');
  const dupJson = JSON.parse(dupRes.stdout);
  const dupDesktop = dupJson.results.find((r) => r.label === 'desktop');
  assert.ok(
    Array.isArray(dupDesktop.duplicate_svg_ids) && dupDesktop.duplicate_svg_ids.some((d) => d.id === 'hm-192' && d.count === 2),
    `expected duplicate_svg_ids to flag hm-192 (count 2), got: ${JSON.stringify(dupDesktop.duplicate_svg_ids)}`,
  );
  assert.ok(
    dupJson.failures.some((f) => /duplicate.*svg.*id|hm-192/i.test(f)),
    `expected failures to mention duplicate SVG ID hm-192, got: ${JSON.stringify(dupJson.failures)}`,
  );
});

test('T-05 visual-smoke detectors guard SVG upscaling (>viewBox / >696px), callout-line vs chart-value collisions, sticky TOC overlaps, and scrolled watermark collisions', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-t05-detectors-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // 1. SVG rendered width upscaled past its viewBox width (480 -> 696) -> FAIL
  const upscaleVbHtml = path.join(tmp, 'upscale-vb.html');
  fs.writeFileSync(upscaleVbHtml, makeSyntheticReportHtml(
    makeChartCard('c-upscale-vb', 'bar', `
      <rect x="120" y="60" width="200" height="20" fill="#4A4A45"/>
      <text x="110" y="74" text-anchor="end" font-size="11" fill="#1A1A18">渠道A</text>
      <text x="328" y="74" text-anchor="start" font-size="10.5" class="chart-value" fill="#1A1A18">42.0%</text>
    `, { width: 480, height: 160, svgStyle: 'width:696px;max-width:696px' }),
  ), 'utf8');
  const uvRes = runQuanti(['visual-smoke', upscaleVbHtml, '--out', path.join(tmp, 'out-uv'), '--json']);
  assert.equal(uvRes.status, 1, 'SVG upscaled past viewBox width MUST fail visual-smoke');
  const uvJson = JSON.parse(uvRes.stdout);
  const uvDesktop = uvJson.results.find((r) => r.label === 'desktop');
  assert.equal(uvDesktop.charts[0].upscaled, true, `expected upscaled=true, got ${JSON.stringify(uvDesktop.charts[0])}`);
  assert.ok(uvJson.failures.some((f) => /upscale/i.test(f)), `expected upscaled failure, got ${JSON.stringify(uvJson.failures)}`);

  // 2. SVG rendered wider than editorial 696px cap (820 -> 820) -> FAIL
  const wideSvgHtml = path.join(tmp, 'wide-svg.html');
  fs.writeFileSync(wideSvgHtml, makeSyntheticReportHtml(
    makeChartCard('c-wide', 'bar', `
      <rect x="120" y="60" width="200" height="20" fill="#4A4A45"/>
      <text x="110" y="74" text-anchor="end" font-size="11" fill="#1A1A18">渠道A</text>
      <text x="328" y="74" text-anchor="start" font-size="10.5" class="chart-value" fill="#1A1A18">42.0%</text>
    `, { width: 820, height: 160, svgStyle: 'width:820px;max-width:none' }),
  ), 'utf8');
  const wsRes = runQuanti(['visual-smoke', wideSvgHtml, '--out', path.join(tmp, 'out-ws'), '--json']);
  assert.equal(wsRes.status, 1, 'SVG wider than 696px MUST fail visual-smoke');
  const wsJson = JSON.parse(wsRes.stdout);
  assert.equal(wsJson.results.find((r) => r.label === 'desktop').charts[0].upscaled, true);
  assert.ok(wsJson.failures.some((f) => /upscale|696px/i.test(f)));

  // 3. Vertical callout-line crossing a numeric text.chart-value -> FAIL
  const calloutHitHtml = path.join(tmp, 'callout-hit.html');
  fs.writeFileSync(calloutHitHtml, makeSyntheticReportHtml(
    makeChartCard('c-callout-hit', 'grouped-bar', `
      <rect x="300" y="100" width="24" height="80" fill="#AE3A28"/>
      <text x="312" y="94" text-anchor="middle" font-size="10.5" class="chart-value" fill="#AE3A28">33.2%</text>
      <text x="312" y="28" text-anchor="end" font-size="10.5" class="chart-callout" fill="#AE3A28">摩擦暴露率升至 3.5 倍</text>
      <line x1="312" y1="34" x2="312" y2="98" class="callout-line" stroke="#AE3A28"/>
    `),
  ), 'utf8');
  const chRes = runQuanti(['visual-smoke', calloutHitHtml, '--out', path.join(tmp, 'out-ch'), '--json']);
  assert.equal(chRes.status, 1, 'callout-line crossing numeric chart-value MUST fail visual-smoke');
  const chJson = JSON.parse(chRes.stdout);
  const chDesktop = chJson.results.find((r) => r.label === 'desktop');
  assert.ok(
    Array.isArray(chDesktop.charts[0].callout_line_collisions) && chDesktop.charts[0].callout_line_collisions.length >= 1,
    `expected callout_line_collisions, got ${JSON.stringify(chDesktop.charts[0])}`,
  );
  assert.ok(chJson.failures.some((f) => /callout|annotation/i.test(f)));

  // 4. Diagonal leader-line crossing a numeric text.chart-value -> FAIL
  const diagHitHtml = path.join(tmp, 'diag-hit.html');
  fs.writeFileSync(diagHitHtml, makeSyntheticReportHtml(
    makeChartCard('c-diag-hit', 'scatter', `
      <circle cx="240" cy="140" r="5" fill="#AE3A28"/>
      <text x="300" y="100" text-anchor="middle" font-size="10.5" class="chart-value" fill="#1A1A18">9.8%</text>
      <line x1="240" y1="140" x2="360" y2="60" class="leader-line" stroke="#8D8D86"/>
    `),
  ), 'utf8');
  const dhRes = runQuanti(['visual-smoke', diagHitHtml, '--out', path.join(tmp, 'out-dh'), '--json']);
  assert.equal(dhRes.status, 1, 'diagonal leader-line crossing numeric chart-value MUST fail visual-smoke');
  const dhJson = JSON.parse(dhRes.stdout);
  assert.ok(dhJson.results.find((r) => r.label === 'desktop').charts[0].callout_line_collisions.length >= 1);

  // 5. Sticky left TOC rail overlapping main column & chart card -> FAIL
  const tocHitHtml = path.join(tmp, 'toc-hit.html');
  fs.writeFileSync(tocHitHtml, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
    body{margin:0;background:#FAFAF8;color:#1A1A18;font-family:system-ui,sans-serif}
    .toc-rail{position:fixed;left:0;top:0;width:360px;height:300px;background:#FFFFFF;z-index:10}
    .toc-nav{display:block}.toc-toggle{display:none}
    .briefing-main{margin-left:200px;max-width:760px;padding:24px}
    .hero{padding:20px;background:#FFFFFF}
    .chart-card{background:#FFFFFF;padding:16px;margin:20px 0}
    .chart-svg{display:block;width:100%;max-width:696px;height:auto}
    .personal-watermark{padding:12px 24px;font-size:11px;color:#767670;margin-left:400px}
    @media(max-width:480px){.toc-rail{position:static;width:auto;height:auto}.toc-nav{display:none}.toc-toggle{display:block}.briefing-main,.personal-watermark{margin-left:0}}
    @media print{.toc-rail{display:none}}
  </style></head><body>
    <aside class="toc-rail"><button class="toc-toggle">目录</button><nav class="toc-nav"><a href="#s1">01 结论</a></nav></aside>
    <main class="briefing-main"><header class="hero"><h1>目录重叠测试</h1></header>${makeChartCard('c-toc', 'bar', '<rect x="120" y="60" width="200" height="20" fill="#4A4A45"/><text x="110" y="74" text-anchor="end" font-size="11">项A</text>')}</main>
    <div class="personal-watermark">阿祖不看 TVC · demyth.info</div>
  </body></html>`, 'utf8');
  const tocRes = runQuanti(['visual-smoke', tocHitHtml, '--out', path.join(tmp, 'out-toc'), '--json']);
  assert.equal(tocRes.status, 1, 'TOC rail overlapping main/chart MUST fail visual-smoke');
  const tocJson = JSON.parse(tocRes.stdout);
  const tocDesktop = tocJson.results.find((r) => r.label === 'desktop');
  assert.equal(tocDesktop.toc_rail.overlaps_main, true);
  assert.ok(tocDesktop.toc_rail.overlaps_charts.length >= 1, `expected overlaps_charts >= 1, got ${JSON.stringify(tocDesktop.toc_rail)}`);

  // 6. Fixed bottom watermark overlapping lower chart when scrolled -> FAIL
  const bottomWmHtml = path.join(tmp, 'bottom-wm.html');
  fs.writeFileSync(bottomWmHtml, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
    body{margin:0;background:#FAFAF8;color:#1A1A18;font-family:system-ui,sans-serif;padding:24px}
    .hero{background:#FFFFFF;padding:24px;height:140px}
    .spacer{height:1200px}
    .chart-card{background:#FFFFFF;padding:16px;margin:16px 0}
    .chart-svg{display:block;width:100%;max-width:696px;height:auto}
    .personal-watermark{position:fixed;left:40px;bottom:80px;font-size:11px;color:#767670}
  </style></head><body>
    <header class="hero"><h1>底部滚动水印重叠测试</h1></header>
    <div class="spacer"></div>
    <main>${makeChartCard('c-low', 'bar', '<rect x="120" y="60" width="200" height="20" fill="#4A4A45"/><text x="110" y="74" text-anchor="end" font-size="11">低位图</text>')}</main>
    <div class="personal-watermark">阿祖不看 TVC · demyth.info</div>
  </body></html>`, 'utf8');
  const bwmRes = runQuanti(['visual-smoke', bottomWmHtml, '--out', path.join(tmp, 'out-bwm'), '--json']);
  assert.equal(bwmRes.status, 1, 'fixed bottom watermark colliding with lower chart on scroll MUST fail visual-smoke');
  const bwmJson = JSON.parse(bwmRes.stdout);
  assert.ok(bwmJson.failures.some((f) => /watermark overlap/i.test(f)), `expected watermark overlap failure, got ${JSON.stringify(bwmJson.failures)}`);
});

test('baseline 22-chart gallery passes visual-smoke cleanly with 0 clipped, 0 overlapping, and 0 duplicate SVG IDs', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-gallery-base-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const res = runGallery(['--out', tmp, '--smoke']);
  assert.equal(res.status, 0, `baseline gallery --smoke failed:\n${res.stdout}\n${res.stderr}`);
  const summary = JSON.parse(res.stdout);
  assert.equal(summary.charts, 22);

  const smokeReport = JSON.parse(fs.readFileSync(path.join(tmp, 'screenshots', 'visual-smoke.json'), 'utf8'));
  assert.deepEqual(smokeReport.failures, []);
  const desktop = smokeReport.results.find((r) => r.label === 'desktop');
  assert.equal(desktop.charts.length, 22);
  assert.equal(smokeReport.per_chart_screenshots.length, 22, 'expected 22 per-chart PNG screenshots');
  assert.deepEqual(desktop.duplicate_svg_ids, []);
  assert.deepEqual(desktop.watermark_overlaps, []);
  assert.deepEqual(desktop.toc_rail?.overlaps_charts ?? [], []);
  for (const c of desktop.charts) {
    assert.deepEqual(c.clipped_texts, [], `chart ${c.view_id} unexpectedly had clipped_texts`);
    assert.deepEqual(c.overlapping_texts, [], `chart ${c.view_id} unexpectedly had overlapping_texts`);
    assert.deepEqual(c.callout_line_collisions, [], `chart ${c.view_id} unexpectedly had callout_line_collisions`);
    assert.equal(c.upscaled, false, `chart ${c.view_id} unexpectedly flagged upscaled`);
    assert.equal(c.viewbox_width, 696, `chart ${c.view_id} viewBox width must be 696`);
    assert.ok(c.width <= 696, `chart ${c.view_id} SVG upscaled past 696px: got ${c.width}px`);
  }
});

test('build_chart_gallery.mjs --include-edge-cases covers all 6 blind-spot scenarios and audits them in Chromium', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-gallery-edge-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const buildRes = runGallery(['--out', tmp, '--include-edge-cases']);
  assert.equal(buildRes.status, 0, `edge-case gallery build failed:\n${buildRes.stdout}\n${buildRes.stderr}`);
  const summary = JSON.parse(buildRes.stdout);
  assert.equal(summary.charts, 29, `expected 22 baseline + 7 edge-case charts = 29, got ${summary.charts}`);

  const smokeRes = runQuanti(['visual-smoke', tmp, '--out', path.join(tmp, 'smoke'), '--json']);
  assert.equal(
    smokeRes.status,
    0,
    `expected 29-chart edge-case gallery to pass visual-smoke cleanly (exit 0), got exit ${smokeRes.status}:\n${smokeRes.stdout}\n${smokeRes.stderr}`,
  );
  const report = JSON.parse(smokeRes.stdout);

  // Structural shell invariants AND all SVG visual invariants must hold with 0 failures across all 29 charts!
  assert.deepEqual(report.console_errors, []);
  assert.deepEqual(report.failures, [], `expected 0 visual-smoke failures across 29-chart gallery, got: ${JSON.stringify(report.failures)}`);
  for (const vp of report.results) {
    assert.ok(vp.overflow_x <= 1, `${vp.label} horizontal overflow ${vp.overflow_x}px`);
    assert.equal(vp.unresolved, false, `${vp.label} unresolved output`);
    assert.equal(vp.long_float, false, `${vp.label} long float artifact`);
    assert.equal(vp.chart_cards, 29, `${vp.label} expected 29 chart cards`);
    assert.equal(vp.reading_guides, 29, `${vp.label} expected 29 reading guides`);
  }

  const desktop = report.results.find((r) => r.label === 'desktop');
  const byViewId = new Map(desktop.charts.map((c) => [c.view_id, c]));
  const expectedEdgeIds = [
    ['e01-bar-negative', 'bar'],
    ['e02-grouped-bar-horizontal', 'grouped-bar'],
    ['e03-grouped-bar-vertical-negative', 'grouped-bar'],
    ['e04-combo-bar-line-negative', 'combo-bar-line'],
    ['e05-funnel-non-monotonic', 'funnel'],
    ['e06-heatmap-dup-a', 'heatmap'],
    ['e07-heatmap-dup-b', 'heatmap'],
  ];
  for (const [viewId, expectedType] of expectedEdgeIds) {
    const entry = byViewId.get(viewId);
    assert.ok(entry, `missing edge-case chart ${viewId} in Chromium audit`);
    assert.equal(entry.chart_type, expectedType, `chart ${viewId} type mismatch`);
    assert.ok(entry.width >= 120 && entry.height >= 80 && entry.marks > 0, `chart ${viewId} collapsed or empty`);
    assert.deepEqual(entry.clipped_texts, [], `${viewId} must have 0 clipped SVG labels`);
    assert.deepEqual(entry.overlapping_texts, [], `${viewId} must have 0 overlapping SVG labels`);
  }
  assert.deepEqual(desktop.duplicate_svg_ids, [], '29-chart gallery must have 0 duplicate SVG IDs');
  assert.deepEqual(desktop.watermark_overlaps, [], '29-chart gallery must have 0 watermark overlaps');
  assert.deepEqual(desktop.toc_rail?.overlaps_charts ?? [], [], '29-chart gallery TOC rail must have 0 chart overlaps');
  for (const c of desktop.charts) {
    assert.deepEqual(c.clipped_texts, [], `chart ${c.view_id} unexpectedly had clipped_texts`);
    assert.deepEqual(c.overlapping_texts, [], `chart ${c.view_id} unexpectedly had overlapping_texts`);
    assert.deepEqual(c.callout_line_collisions, [], `chart ${c.view_id} unexpectedly had callout_line_collisions`);
    assert.equal(c.upscaled, false, `chart ${c.view_id} unexpectedly flagged upscaled`);
    assert.equal(c.viewbox_width, 696, `chart ${c.view_id} viewBox width must be 696`);
    assert.ok(c.width <= 696, `chart ${c.view_id} SVG upscaled past 696px: got ${c.width}px`);
  }
});

function loadChromium() {
  const candidates = [
    path.join(process.cwd(), 'package.json'),
    path.join(ROOT, 'package.json'),
    ...(process.env.NODE_PATH ? process.env.NODE_PATH.split(path.delimiter).filter(Boolean).map((p) => path.join(p, '_')) : []),
    path.resolve(path.dirname(process.execPath), '../lib/node_modules/_'),
    path.resolve(path.dirname(process.execPath), '../../lib/node_modules/_'),
  ];
  for (const base of candidates) {
    try {
      const pw = createRequire(base)('playwright');
      if (pw?.chromium) return pw.chromium;
    } catch {
      // try next
    }
  }
  return null;
}

test('T-03 Swiss paper-white shell: visual-smoke rejects dark #111 hero slab & overlapping watermark, and real Chromium verifies 760px column, <=696px SVG, sticky left TOC scroll-spy, 390px mobile toggle, print hide, and footer links', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-t03-shell-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // 1. Negative detector: giant #111 dark hero slab must fail visual-smoke
  const darkHeroHtml = path.join(tmp, 'dark-hero.html');
  fs.writeFileSync(darkHeroHtml, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
    body{margin:0;background:#FAFAF8;color:#1A1A18;font-family:system-ui,sans-serif}
    .hero{background:#111111;color:#FFFFFF;padding:48px 24px;min-height:240px}
    .personal-watermark{padding:12px 24px;font-size:11px;color:#767670}
  </style></head><body><header class="hero"><h1>旧黑底大首屏</h1></header><main></main><div class="personal-watermark">阿祖不看 TVC · demyth.info</div></body></html>`, 'utf8');
  const darkRes = runQuanti(['visual-smoke', darkHeroHtml, '--out', path.join(tmp, 'out-dark'), '--json']);
  assert.equal(darkRes.status, 1, 'giant #111 dark hero slab MUST fail visual-smoke');
  assert.ok(JSON.parse(darkRes.stdout).failures.some((f) => /dark hero/i.test(f)), `expected dark hero failure, got: ${darkRes.stdout}`);

  // 2. Negative detector: fixed watermark colliding with hero/footer must fail visual-smoke
  const collideWmHtml = path.join(tmp, 'collide-wm.html');
  fs.writeFileSync(collideWmHtml, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
    body{margin:0;background:#FAFAF8;color:#1A1A18;font-family:system-ui,sans-serif}
    .hero{background:#FFFFFF;padding:24px;height:200px}
    .personal-watermark{position:fixed;left:24px;top:24px;font-size:12px;color:#767670}
  </style></head><body><header class="hero"><h1>水印重叠测试</h1></header><main></main><div class="personal-watermark">阿祖不看 TVC · demyth.info</div></body></html>`, 'utf8');
  const wmRes = runQuanti(['visual-smoke', collideWmHtml, '--out', path.join(tmp, 'out-wm'), '--json']);
  assert.equal(wmRes.status, 1, 'overlapping watermark MUST fail visual-smoke');
  assert.ok(JSON.parse(wmRes.stdout).failures.some((f) => /watermark overlap/i.test(f)), `expected watermark overlap failure, got: ${wmRes.stdout}`);

  // 3. Real rendered Quanti report with omitted reading_guide + compact 1-line reading_guide
  const runDir = path.join(tmp, 'real-run');
  fs.mkdirSync(runDir, { recursive: true });
  const fx = (n) => path.join(ROOT, 'evals/fixtures', n);
  const smokeResults = JSON.parse(fs.readFileSync(fx('smoke-analysis-results.json'), 'utf8'));
  const smokePlan = JSON.parse(fs.readFileSync(fx('smoke-plan.json'), 'utf8'));
  const smokeSpec = JSON.parse(fs.readFileSync(fx('smoke-report-spec.json'), 'utf8'));
  // Chart 0 uses compact string reading_guide; Chart 1 omits reading_guide completely
  smokeSpec.sections[0].charts[0].reading_guide = '比较 A 与 B 在同一横轴上的累计笔记量。';
  smokeSpec.sections[0].nav = '01 规模与分母';
  delete smokeSpec.sections[1].charts[0].reading_guide;
  const planText = JSON.stringify(smokePlan, null, 2);
  smokeResults.input.plan_sha256 = crypto.createHash('sha256').update(planText).digest('hex');

  fs.writeFileSync(path.join(runDir, 'data-profile.json'), JSON.stringify({
    schema_version: '2.0',
    input: 'fixture',
    snapshot: { sha256: smokeResults.input.data_snapshot_sha256, bytes: 128 },
    row_count: 8,
    column_count: 2,
    columns: [{ name: 'channel', non_null: 8, missing: 0, inferred_type: 'string' }],
  }, null, 2));
  fs.writeFileSync(path.join(runDir, 'plan.json'), planText);
  fs.writeFileSync(path.join(runDir, 'analysis-results.json'), JSON.stringify(smokeResults, null, 2));
  fs.writeFileSync(path.join(runDir, 'report-spec.json'), JSON.stringify(smokeSpec, null, 2));

  assert.equal(runQuanti(['render', runDir]).status, 0);
  assert.equal(runQuanti(['check', runDir, '--stage', 'final']).status, 0);

  // visual-smoke passes cleanly EVEN WITH omitted reading_guide on chart 2!
  const smokeOut = runQuanti(['visual-smoke', runDir, '--out', path.join(tmp, 'smoke-real'), '--per-chart', '--json']);
  assert.equal(smokeOut.status, 0, `visual-smoke failed on real T-03 report:\n${smokeOut.stdout}\n${smokeOut.stderr}`);
  const smokeJson = JSON.parse(smokeOut.stdout);
  assert.deepEqual(smokeJson.failures, []);
  const desktopSmoke = smokeJson.results.find((r) => r.label === 'desktop');
  assert.equal(desktopSmoke.reading_guides, 1, 'only 1 of 2 charts has reading_guide');
  assert.equal(desktopSmoke.watermark_overlaps.length, 0);
  assert.equal(desktopSmoke.toc_rail?.visible, true);
  assert.equal(desktopSmoke.toc_rail?.overlaps_main, false);

  // 4. Deep Playwright DOM geometry & interactive behavior checks across 1440px, 1120px, 390px, and print
  const chromium = loadChromium();
  assert.ok(chromium, 'Playwright Chromium must be available');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    const consoleErrs = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErrs.push(m.text()); });
    page.on('pageerror', (e) => consoleErrs.push(e.message));

    await page.goto(pathToFileURL(path.join(runDir, 'analysis-report.html')).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts?.ready);

    // Desktop 1440px geometry & Swiss paper-white tokens
    const d1440 = await page.evaluate(() => {
      const bodyCs = getComputedStyle(document.body);
      const hero = document.querySelector('.hero');
      const heroCs = getComputedStyle(hero);
      const main = document.querySelector('.briefing-main');
      const mainRect = main.getBoundingClientRect();
      const toc = document.querySelector('.toc-rail');
      const tocCs = getComputedStyle(toc);
      const tocRect = toc.getBoundingClientRect();
      const toggleCs = getComputedStyle(document.querySelector('.toc-toggle'));
      const activeLink = document.querySelector('.toc-link.is-active');
      const activeCs = getComputedStyle(activeLink);
      const wm = document.querySelector('.personal-watermark');
      const wmCs = getComputedStyle(wm);
      const card0 = document.querySelector('.chart-card');
      const svgRect = card0.querySelector('.chart-svg').getBoundingClientRect();
      const toolsRect = card0.querySelector('.chart-tools').getBoundingClientRect();
      const link0Cs = getComputedStyle(card0.querySelector('.chart-foot-link'));
      const foldFactsOpen = document.querySelector('details.fold-facts')?.open;
      const foldTableOpen = document.querySelector('details.fold-table')?.open;
      const foldMethodOpen = document.querySelector('details.fold-method')?.open;
      const chartDataTableOpen = card0.querySelector('details.data-table')?.open;
      const kpiNoteMetric = document.querySelector('.kpi small .metric');
      const kpiNoteMetricDisplay = kpiNoteMetric ? getComputedStyle(kpiNoteMetric).display : null;
      const sec0TocText = document.querySelector('.toc-link[href="#scale"] .toc-text')?.textContent?.trim();
      const metaLabelWhiteSpace = getComputedStyle(document.querySelector('.meta b')).whiteSpace;
      return {
        bodyBg: bodyCs.backgroundColor,
        heroBg: heroCs.backgroundColor,
        mainWidth: Math.round(mainRect.width),
        svgWidths: [...document.querySelectorAll('.chart-svg')].map((s) => Math.round(s.getBoundingClientRect().width)),
        tocPos: tocCs.position,
        tocRight: Math.round(tocRect.right),
        mainLeft: Math.round(mainRect.left),
        toggleDisplay: toggleCs.display,
        activeHref: activeLink.getAttribute('href'),
        activeAria: activeLink.getAttribute('aria-current'),
        activeBorderLeftWidth: activeCs.borderLeftWidth,
        activeBorderLeftColor: activeCs.borderLeftColor,
        wmPos: wmCs.position,
        toolsBelowSvg: toolsRect.top >= svgRect.bottom - 2,
        footLinkFontSize: link0Cs.fontSize,
        footLinkBg: link0Cs.backgroundColor,
        footLinkBorderTop: link0Cs.borderTopWidth,
        foldFactsOpen,
        foldTableOpen,
        foldMethodOpen,
        chartDataTableOpen,
        kpiNoteMetricDisplay,
        sec0TocText,
        metaLabelWhiteSpace,
      };
    });

    assert.equal(d1440.bodyBg, 'rgb(250, 250, 248)', 'body background must be #FAFAF8 paper');
    assert.equal(d1440.heroBg, 'rgb(255, 255, 255)', 'hero background must be #FFFFFF paper-white plate (not #111 slab)');
    assert.ok(d1440.mainWidth >= 740 && d1440.mainWidth <= 765, `main editorial column must be ~760px, got ${d1440.mainWidth}px`);
    for (const w of d1440.svgWidths) assert.ok(w <= 696, `SVG width must not exceed 696px, got ${w}px`);
    assert.equal(d1440.tocPos, 'sticky', 'desktop TOC rail must be position: sticky');
    assert.ok(d1440.tocRight <= d1440.mainLeft, `TOC rail (right=${d1440.tocRight}) must not overlap main column (left=${d1440.mainLeft})`);
    assert.equal(d1440.toggleDisplay, 'none', 'mobile TOC toggle must be hidden on desktop');
    assert.equal(d1440.activeHref, '#hero-summary');
    assert.equal(d1440.activeAria, 'true');
    assert.equal(d1440.activeBorderLeftWidth, '2px');
    assert.equal(d1440.activeBorderLeftColor, 'rgb(174, 58, 40)', 'active TOC indicator must be #AE3A28 vermilion');
    assert.notEqual(d1440.wmPos, 'fixed', 'watermark must not be fixed overlay');
    assert.equal(d1440.toolsBelowSvg, true, 'export tools must sit in chart footer below SVG');
    assert.equal(d1440.footLinkFontSize, '10.5px', 'footer export links must be 10.5px');
    assert.equal(d1440.footLinkBg, 'rgba(0, 0, 0, 0)', 'footer export links must have transparent background (no button box)');
    assert.equal(d1440.footLinkBorderTop, '0px', 'footer export links must have no top box border');
    assert.equal(d1440.foldFactsOpen, false, 'facts <details> must start collapsed');
    assert.equal(d1440.foldTableOpen, false, 'section table <details> must start collapsed');
    assert.equal(d1440.foldMethodOpen, false, 'method appendix <details> must start collapsed');
    assert.equal(d1440.chartDataTableOpen, false, 'chart data table must start collapsed');
    assert.equal(d1440.kpiNoteMetricDisplay, 'inline', 'interpolated .metric spans inside .kpi small must stay inline (not broken onto separate lines)');
    assert.equal(d1440.sec0TocText, '规模与分母', 'TOC label must strip redundant leading "01 " prefix matching toc-num');
    assert.equal(d1440.metaLabelWhiteSpace, 'nowrap', '.meta b labels must not wrap mid-word on narrow screens');

    // Interactive footer link: clicking 查看数据表 toggles details.data-table open & closed
    const toggleBtn = page.locator('.chart-card').first().locator('[data-action="toggle-table"]');
    await toggleBtn.click();
    assert.equal(await page.locator('.chart-card').first().locator('details.data-table').evaluate((el) => el.open), true);
    assert.equal(await toggleBtn.getAttribute('aria-expanded'), 'true');
    await toggleBtn.click();
    assert.equal(await page.locator('.chart-card').first().locator('details.data-table').evaluate((el) => el.open), false);

    // Interactive scroll-spy: scrolling to #method updates active TOC link with 2px #AE3A28 bar
    await page.evaluate(() => {
      document.getElementById('method').scrollIntoView({ behavior: 'instant', block: 'start' });
      window.dispatchEvent(new Event('scroll'));
    });
    await page.waitForFunction(() => {
      const a = document.querySelector('.toc-link.is-active');
      return a && a.getAttribute('href') !== '#hero-summary' && getComputedStyle(a).borderLeftColor === 'rgb(174, 58, 40)';
    }, null, { timeout: 2000 });
    const activeAfterScroll = await page.evaluate(() => {
      const a = document.querySelector('.toc-link.is-active');
      const cs = a ? getComputedStyle(a) : null;
      const vermilionLinks = [...document.querySelectorAll('.toc-link')]
        .filter((el) => getComputedStyle(el).borderLeftColor === 'rgb(174, 58, 40)')
        .map((el) => el.getAttribute('href'));
      return {
        href: a?.getAttribute('href'),
        aria: a?.getAttribute('aria-current'),
        borderColor: cs?.borderLeftColor,
        vermilionLinks,
      };
    });
    assert.ok(['#sensitivity', '#method', '#next-steps'].includes(activeAfterScroll.href), `scroll-spy must advance active link, got ${activeAfterScroll.href}`);
    assert.equal(activeAfterScroll.aria, 'true');
    assert.equal(activeAfterScroll.borderColor, 'rgb(174, 58, 40)');
    assert.equal(activeAfterScroll.vermilionLinks.length, 1, `strictly 1 TOC link may be vermilion-active at a time (no :target-current dual-highlight), got ${JSON.stringify(activeAfterScroll.vermilionLinks)}`);

    // Scrolling to page bottom must highlight the final TOC section cleanly (still strictly 1 vermilion link)
    await page.evaluate(() => {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
      window.dispatchEvent(new Event('scroll'));
    });
    await page.waitForTimeout(100);
    const activeAtBottom = await page.evaluate(() => {
      const vermilionLinks = [...document.querySelectorAll('.toc-link')]
        .filter((el) => getComputedStyle(el).borderLeftColor === 'rgb(174, 58, 40)')
        .map((el) => el.getAttribute('href'));
      return {
        activeHref: document.querySelector('.toc-link.is-active')?.getAttribute('href'),
        vermilionLinks,
      };
    });
    assert.equal(activeAtBottom.vermilionLinks.length, 1, `strictly 1 TOC link may be vermilion-active at page bottom, got ${JSON.stringify(activeAtBottom.vermilionLinks)}`);
    assert.equal(activeAtBottom.activeHref, '#next-steps', `bottom scroll must activate last TOC item (#next-steps), got ${activeAtBottom.activeHref}`);

    // Exact 1120px desktop breakpoint: left TOC visible & zero overlap/overflow
    await page.setViewportSize({ width: 1120, height: 900 });
    const d1120 = await page.evaluate(() => {
      const toc = document.querySelector('.toc-rail').getBoundingClientRect();
      const main = document.querySelector('.briefing-main').getBoundingClientRect();
      return {
        overflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - window.innerWidth,
        tocWidth: Math.round(toc.width),
        nonOverlap: toc.right <= main.left + 1,
      };
    });
    assert.ok(d1120.overflow <= 1, `1120px overflow ${d1120.overflow}px`);
    assert.ok(d1120.tocWidth >= 180 && d1120.nonOverlap, `1120px TOC rail layout broken: ${JSON.stringify(d1120)}`);

    // Mobile 390px: TOC collapses to top toggle, expands on click, zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const mCollapsed = await page.evaluate(() => ({
      overflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - window.innerWidth,
      toggleVisible: getComputedStyle(document.querySelector('.toc-toggle')).display !== 'none',
      navDisplay: getComputedStyle(document.querySelector('.toc-nav')).display,
    }));
    assert.ok(mCollapsed.overflow <= 1, `390px mobile overflow ${mCollapsed.overflow}px`);
    assert.equal(mCollapsed.toggleVisible, true, '390px mobile TOC toggle must be visible');
    assert.equal(mCollapsed.navDisplay, 'none', '390px mobile TOC nav must start collapsed');

    await page.locator('.toc-toggle').click();
    const mExpanded = await page.evaluate(() => ({
      overflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - window.innerWidth,
      navDisplay: getComputedStyle(document.querySelector('.toc-nav')).display,
      expanded: document.querySelector('.toc-toggle').getAttribute('aria-expanded'),
    }));
    assert.equal(mExpanded.navDisplay, 'block', 'clicking mobile TOC toggle must expand nav');
    assert.equal(mExpanded.expanded, 'true');
    assert.ok(mExpanded.overflow <= 1, `390px expanded TOC overflow ${mExpanded.overflow}px`);

    // Print media: left TOC & chart footer tools hidden, watermark visible
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.emulateMedia({ media: 'print' });
    const printState = await page.evaluate(() => ({
      tocDisplay: getComputedStyle(document.querySelector('.toc-rail')).display,
      toolsDisplay: getComputedStyle(document.querySelector('.chart-tools')).display,
      wmDisplay: getComputedStyle(document.querySelector('.personal-watermark')).display,
    }));
    assert.equal(printState.tocDisplay, 'none', 'print media must hide left TOC rail');
    assert.equal(printState.toolsDisplay, 'none', 'print media must hide interactive chart footer tools');
    assert.notEqual(printState.wmDisplay, 'none', 'print media must keep canonical watermark visible');

    assert.deepEqual(consoleErrs, [], `unexpected console errors: ${JSON.stringify(consoleErrs)}`);
  } finally {
    await browser.close();
  }
});

test('T-04/T-05 All 22 baseline + 29 edge-case gallery charts in Chromium: strict 1:1 696px rendering, 10-11.5px real screen typography, Mode 1 palette (zero retired hues), and zero callout-line vs numeric-label collisions', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-t05-chromium-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // 1. Audit ALL 22 baseline + 7 edge-case charts (29 total) at 1440px desktop
  const galleryDir = path.join(tmp, 'gallery');
  const buildRes = runGallery(['--out', galleryDir, '--include-edge-cases']);
  assert.equal(buildRes.status, 0, `gallery build failed:\n${buildRes.stdout}\n${buildRes.stderr}`);

  // 2. Also build a dedicated callout + area-line verification report covering open-whitespace callout hairlines
  const calloutDir = path.join(tmp, 'callouts');
  fs.mkdirSync(calloutDir, { recursive: true });
  const fx = (n) => path.join(ROOT, 'evals/fixtures', n);
  const spec = JSON.parse(fs.readFileSync(fx('smoke-report-spec.json'), 'utf8'));
  const results = JSON.parse(fs.readFileSync(fx('smoke-analysis-results.json'), 'utf8'));
  const plan = JSON.parse(fs.readFileSync(fx('smoke-plan.json'), 'utf8'));
  spec.tier = 'quick';
  plan.tier = 'quick';

  const calloutCharts = [
    {
      view_id: 'c-div-callout',
      type: 'diverging-bar',
      title: '发散条开放留白标注检验',
      format: 'percent',
      input_scale: 'percent',
      digits: 1,
      negative_label: '← 竞品占优',
      positive_label: '本品占优 →',
      callout: { target: '参照竞品C', text: '参照竞品C（核心对照 n=84）', subtext: '另有 28.6% 属双持中立' },
      data: [
        { label: '品牌A', n: 10, value: 50, highlight: true },
        { label: '品牌B', n: 15, value: 26.7 },
        { label: '参照竞品C', n: 84, value: -16.6, highlight: true },
        { label: '品牌D', n: 11, value: -18.2 },
      ],
    },
    {
      view_id: 'c-grp-callout',
      type: 'grouped-bar',
      title: '分组柱垂直指引线标注检验',
      format: 'percent',
      input_scale: 'percent',
      digits: 1,
      highlight_series: '摩擦暴露率',
      callout: { target: 'Q4 长评', series: '摩擦暴露率', text: '摩擦暴露率随字长升至 3.5 倍（9.5% → 33.2%）' },
      data: [
        { label: 'Q1 极短评', sub: '1-7字 · n=398', values: [{ series: '正向率', value: 46 }, { series: '负向率', value: 11.6 }, { series: '摩擦暴露率', value: 9.5 }] },
        { label: 'Q2 短评', sub: '8-12字 · n=289', values: [{ series: '正向率', value: 34.6 }, { series: '负向率', value: 17.6 }, { series: '摩擦暴露率', value: 18.3 }] },
        { label: 'Q3 中评', sub: '13-22字 · n=330', values: [{ series: '正向率', value: 36.4 }, { series: '负向率', value: 20.3 }, { series: '摩擦暴露率', value: 22.7 }] },
        { label: 'Q4 长评', sub: '23字+ · n=337', values: [{ series: '正向率', value: 32 }, { series: '负向率', value: 22.6 }, { series: '摩擦暴露率', value: 33.2 }] },
      ],
    },
    {
      view_id: 'c-line-area-callout',
      type: 'line',
      title: '折线面积图垂直指引线标注检验',
      area: true,
      zero_baseline: false,
      format: 'percent',
      input_scale: 'fraction',
      digits: 1,
      y_label: '次月留存率',
      callout: { target: '3月', text: '3 月会员体系改版后抬升 +8.3pp' },
      data: [
        { label: '1月', value: 0.612 },
        { label: '2月', value: 0.625 },
        { label: '3月', value: 0.708, highlight: true },
        { label: '4月', value: 0.715 },
        { label: '5月', value: 0.731 },
      ],
    },
  ];
  const extraCharts = calloutCharts.map((c, idx) => {
    const sid = `t04-series-${idx + 1}`;
    results.results[sid] = { contract_id: 'channel-volume', kind: 'series', value: c.data };
    plan.planned_views.push({ view_id: c.view_id, relation: c.title, status: 'appendix', omission_reason: null });
    const { data, ...rest } = c;
    return { ...rest, data_ref: sid, result_refs: ['a-notes'], source: '合成校验样例', denominator: '测试样本' };
  });
  spec.sections[1].charts.push(...extraCharts);
  const planText = JSON.stringify(plan, null, 2);
  results.input.plan_sha256 = crypto.createHash('sha256').update(planText).digest('hex');
  fs.writeFileSync(path.join(calloutDir, 'data-profile.json'), JSON.stringify({
    schema_version: '2.0', input: 'fixture',
    snapshot: { sha256: results.input.data_snapshot_sha256, bytes: 128 },
    row_count: 8, column_count: 2, columns: [{ name: 'channel', non_null: 8, missing: 0, inferred_type: 'string' }],
  }, null, 2));
  fs.writeFileSync(path.join(calloutDir, 'plan.json'), planText);
  fs.writeFileSync(path.join(calloutDir, 'analysis-results.json'), JSON.stringify(results, null, 2));
  fs.writeFileSync(path.join(calloutDir, 'report-spec.json'), JSON.stringify(spec, null, 2));

  assert.equal(runQuanti(['render', calloutDir]).status, 0);
  const smokeCallouts = runQuanti(['visual-smoke', calloutDir, '--out', path.join(tmp, 'smoke-callouts'), '--json']);
  assert.equal(smokeCallouts.status, 0, `callout visual-smoke failed:\n${smokeCallouts.stdout}\n${smokeCallouts.stderr}`);

  const chromium = loadChromium();
  assert.ok(chromium, 'Playwright Chromium must be available');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

    // Audit ALL 29 gallery charts (22 baseline + 7 edge cases)
    await page.goto(pathToFileURL(path.join(galleryDir, 'analysis-report.html')).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts?.ready);

    const galleryAudit = await page.evaluate(() => {
      const retiredRgb = new Set([
        'rgb(184, 50, 26)',   // retired #B8321A
        'rgb(30, 91, 136)',   // retired #1E5B88
        'rgb(25, 169, 187)',  // retired #19A9BB
        'rgb(184, 74, 57)',   // retired #B84A39
        'rgb(57, 82, 104)',   // retired #395268
        'rgb(37, 99, 235)',   // saturated blue #2563EB
        'rgb(5, 150, 105)',   // saturated emerald #059669
        'rgb(217, 119, 6)',   // saturated amber #D97706
        'rgb(124, 58, 237)',  // saturated violet #7C3AED
      ]);
      const out = [];
      for (const card of document.querySelectorAll('.chart-card')) {
        const type = card.dataset.chartType;
        const svg = card.querySelector('.chart-svg');
        const sr = svg.getBoundingClientRect();
        const vb = (svg.getAttribute('viewBox') || '').trim().split(/\s+/).map(Number);
        const vbW = vb[2] || 0;
        const scale = vbW > 0 ? sr.width / vbW : 1;
        const badFonts = [];
        for (const t of svg.querySelectorAll('text')) {
          if (!(t.textContent || '').trim()) continue;
          const cs = getComputedStyle(t);
          const cssPx = parseFloat(cs.fontSize);
          const screenPx = cssPx * scale;
          if (screenPx < 9.8 || screenPx > 11.7) {
            badFonts.push({ text: t.textContent.trim().slice(0, 20), cssPx, screenPx: Number(screenPx.toFixed(2)) });
          }
        }
        const retiredColors = [];
        for (const el of svg.querySelectorAll('rect,circle,line,polyline,polygon,path,text')) {
          const cs = getComputedStyle(el);
          if (retiredRgb.has(cs.fill)) retiredColors.push(`fill:${cs.fill}`);
          if (retiredRgb.has(cs.stroke)) retiredColors.push(`stroke:${cs.stroke}`);
        }
        out.push({
          type,
          viewId: card.dataset.viewId,
          vbW,
          renderedW: Number(sr.width.toFixed(1)),
          scale: Number(scale.toFixed(3)),
          badFonts,
          retiredColors: [...new Set(retiredColors)],
        });
      }
      return out;
    });

    assert.equal(galleryAudit.length, 29, `expected all 29 gallery charts (22 baseline + 7 edge cases), got ${galleryAudit.length}`);
    const seenTypes = new Set(galleryAudit.map((x) => x.type));
    assert.deepEqual([...seenTypes].sort(), [...CHART_TYPES].sort(), '29-chart gallery must cover all 22 CHART_TYPES');
    for (const chartType of CHART_TYPES) {
      assert.ok(seenTypes.has(chartType), `missing chart type ${chartType}`);
    }
    for (const item of galleryAudit) {
      assert.equal(item.vbW, 696, `${item.type} (${item.viewId}) viewBox width must be 696`);
      assert.ok(item.renderedW <= 696.5 && item.renderedW >= 694, `${item.type} (${item.viewId}) must render strictly 1:1 at 696px on desktop, got ${item.renderedW}px`);
      assert.deepEqual(item.badFonts, [], `${item.type} (${item.viewId}) had text outside 10-11.5px real screen size: ${JSON.stringify(item.badFonts)}`);
      assert.deepEqual(item.retiredColors, [], `${item.type} (${item.viewId}) emitted retired colors: ${JSON.stringify(item.retiredColors)}`);
    }

    // Audit callout hairlines in Chromium coordinates: ZERO callout-line crossing any chart-value text bounding box!
    await page.goto(pathToFileURL(path.join(calloutDir, 'analysis-report.html')).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts?.ready);
    const calloutAudit = await page.evaluate(() => {
      const segHitsRect = (x1, y1, x2, y2, r) => {
        const dx = x2 - x1;
        const dy = y2 - y1;
        let t0 = 0;
        let t1 = 1;
        const checks = [[-dx, x1 - r.left], [dx, r.right - x1], [-dy, y1 - r.top], [dy, r.bottom - y1]];
        for (const [p, q] of checks) {
          if (Math.abs(p) < 1e-9) {
            if (q < 0) return false;
          } else {
            const ratio = q / p;
            if (p < 0) {
              if (ratio > t1) return false;
              if (ratio > t0) t0 = ratio;
            } else {
              if (ratio < t0) return false;
              if (ratio < t1) t1 = ratio;
            }
          }
        }
        return t0 <= t1;
      };
      const results = [];
      for (const vid of ['c-div-callout', 'c-grp-callout', 'c-line-area-callout']) {
        const card = document.querySelector(`[data-view-id="${vid}"]`);
        const svg = card.querySelector('.chart-svg');
        const lines = [...svg.querySelectorAll('line.callout-line')];
        const valueTexts = [...svg.querySelectorAll('text.chart-value')];
        const collisions = [];
        for (const ln of lines) {
          const lr = ln.getBoundingClientRect();
          const x1 = lr.left;
          const y1 = lr.top;
          const x2 = lr.right;
          const y2 = lr.bottom;
          for (const vt of valueTexts) {
            const vr = vt.getBoundingClientRect();
            if (segHitsRect(x1, y1, x2, y2, vr)) {
              collisions.push({ line: { x1, y1, x2, y2 }, text: vt.textContent.trim(), rect: { left: vr.left, top: vr.top, right: vr.right, bottom: vr.bottom } });
            }
          }
        }
        results.push({ vid, calloutLines: lines.length, collisions });
      }
      return results;
    });
    for (const ca of calloutAudit) {
      assert.ok(ca.calloutLines >= 1, `${ca.vid} must render at least 1 callout-line in Chromium`);
      assert.deepEqual(ca.collisions, [], `${ca.vid} callout-line crossed numeric value label(s): ${JSON.stringify(ca.collisions)}`);
    }
  } finally {
    await browser.close();
  }
});
