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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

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
  .chart-svg { display: block; width: 820px; max-width: 100%; height: auto; }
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

function makeChartCard(viewId, chartType, svgInner, { width = 820, height = 220 } = {}) {
  return `<section class="chart-card" data-view-id="${viewId}" data-chart-type="${chartType}">
    <div class="chart-reading-guide">怎么看：检查 SVG 几何边界、文字防压盖与 ID 唯一性。</div>
    <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${viewId}">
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
      <rect x="100" y="60" width="600" height="20" fill="#111"/>
      <text x="815" y="75" text-anchor="start" font-size="14" fill="#111">超长溢出的右边界标签</text>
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
  assert.deepEqual(desktop.duplicate_svg_ids, []);
  for (const c of desktop.charts) {
    assert.deepEqual(c.clipped_texts, [], `chart ${c.view_id} unexpectedly had clipped_texts`);
    assert.deepEqual(c.overlapping_texts, [], `chart ${c.view_id} unexpectedly had overlapping_texts`);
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
  for (const c of desktop.charts) {
    assert.deepEqual(c.clipped_texts, [], `chart ${c.view_id} unexpectedly had clipped_texts`);
    assert.deepEqual(c.overlapping_texts, [], `chart ${c.view_id} unexpectedly had overlapping_texts`);
  }
});
