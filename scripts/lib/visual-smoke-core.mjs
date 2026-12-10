/**
 * ADR-0019 Sibling Sync Pair [visual-smoke]:
 *   - 01-data-analysis/planners-quali-box/scripts/lib/visual-smoke-core.mjs
 *   - 01-data-analysis/planners-quanti-box/scripts/lib/visual-smoke-core.mjs
 * Cross-repo parity test: _maintenance/test_shared_primitives_parity.mjs
 *
 * planners-quanti-box 无头 Chromium 多视口渲染自检深模块（desktop 1440px + 390px + print，可选逐图截图）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cliFail, parseStrictArgs, strFlag } from './cli-args.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const VISUAL_SMOKE_HELP = `用法：
  node scripts/quanti.mjs visual-smoke <RUN_DIRECTORY | report.html> [--out <dir>] [--per-chart] [--json]

选项：
  --out <dir>     截图与 visual-smoke.json 输出目录（默认 <RUN_DIRECTORY>/visual-smoke）
  --per-chart     额外逐张截取每张 .chart-card 的高清 PNG 与 1440×900 首屏 desktop-hero.png
  --json          以 JSON 输出检查报告
  --help, -h      显示帮助
`;

function loadPlaywright() {
  const candidates = [
    path.join(process.cwd(), 'package.json'),
    path.join(HERE, '../..', 'package.json'),
    ...(process.env.NODE_PATH ? process.env.NODE_PATH.split(path.delimiter).filter(Boolean).map((p) => path.join(p, '_')) : []),
    path.resolve(path.dirname(process.execPath), '../lib/node_modules/_'),
    path.resolve(path.dirname(process.execPath), '../../lib/node_modules/_'),
  ];
  for (const base of candidates) {
    try {
      const req = createRequire(base);
      const pw = req('playwright');
      if (pw?.chromium) return pw.chromium;
    } catch {
      // Try next resolution candidate
    }
  }
  return null;
}

function slugify(s) {
  return String(s || 'chart')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'chart';
}

export async function runVisualSmokeCommand(argv) {
  const parsed = parseStrictArgs(argv, {
    booleans: ['--per-chart', '--json'],
    values: ['--out'],
  });
  if (parsed.help) {
    return { code: 0, stdout: VISUAL_SMOKE_HELP.trimEnd() };
  }

  const targetArg = parsed.positionals[0] ?? '.';
  const resolvedTarget = path.resolve(targetArg);
  let htmlPath;
  let defaultOutDir;
  if (fs.existsSync(resolvedTarget) && fs.statSync(resolvedTarget).isFile()) {
    htmlPath = resolvedTarget;
    defaultOutDir = path.join(path.dirname(resolvedTarget), 'visual-smoke');
  } else {
    htmlPath = path.join(resolvedTarget, 'analysis-report.html');
    defaultOutDir = path.join(resolvedTarget, 'visual-smoke');
  }

  if (!fs.existsSync(htmlPath)) {
    cliFail(`找不到报告 HTML：${htmlPath}`, 2);
  }

  const chromium = loadPlaywright();
  if (!chromium) {
    cliFail('visual-smoke 需要 Playwright 与 Chromium（安装参考：npm i -g playwright && npx playwright install chromium）', 2);
  }

  const outDir = path.resolve(strFlag(parsed.flags, '--out') ?? defaultOutDir);
  const perChart = Boolean(parsed.flags['--per-chart']);
  const asJson = Boolean(parsed.flags['--json']);
  fs.mkdirSync(outDir, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const errors = [];
  const chartShots = [];
  const results = [];

  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    page.on('pageerror', (err) => {
      errors.push(err?.message || String(err));
    });

    await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts?.ready);

    const inspectViewport = async (label, checkSvgClip = false) => page.evaluate(({ label: vpLabel, checkClip }) => {
      const body = document.body;
      const root = document.documentElement;
      const q = (s) => document.querySelector(s);
      const rect = (e) => {
        if (!e) return null;
        const r = e.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
      };
      const text = body.innerText || '';
      const isObliqueRotation = (el) => {
        const tf = el.getAttribute('transform') || '';
        const m = tf.match(/rotate\(\s*([-+]?\d*\.?\d+)/i);
        if (!m) return false;
        const deg = Math.abs(parseFloat(m[1])) % 90;
        return deg > 1 && deg < 89;
      };
      const charts = [...document.querySelectorAll('.chart-svg')].map((svg, i) => {
        const sr = svg.getBoundingClientRect();
        const card = svg.closest('.chart-card');
        const clippedTexts = [];
        const overlappingTexts = [];
        if (checkClip && sr.width > 0 && sr.height > 0) {
          const visibleTexts = [];
          for (const t of svg.querySelectorAll('text')) {
            const content = (t.textContent || '').trim();
            if (!content) continue;
            const cs = getComputedStyle(t);
            if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
            const tr = t.getBoundingClientRect();
            if (tr.width <= 0 || tr.height <= 0) continue;
            const shortText = content.slice(0, 32);
            visibleTexts.push({
              text: shortText,
              rect: tr,
              oblique: isObliqueRotation(t),
            });
            if (tr.left < sr.left - 4 || tr.right > sr.right + 4 || tr.top < sr.top - 4 || tr.bottom > sr.bottom + 4) {
              clippedTexts.push({
                text: shortText,
                left_diff: Math.round(tr.left - sr.left),
                right_diff: Math.round(tr.right - sr.right),
                top_diff: Math.round(tr.top - sr.top),
                bottom_diff: Math.round(tr.bottom - sr.bottom),
              });
            }
          }
          for (let aIdx = 0; aIdx < visibleTexts.length; aIdx += 1) {
            for (let bIdx = aIdx + 1; bIdx < visibleTexts.length; bIdx += 1) {
              const ta = visibleTexts[aIdx];
              const tb = visibleTexts[bIdx];
              const overlapX = Math.min(ta.rect.right, tb.rect.right) - Math.max(ta.rect.left, tb.rect.left);
              const overlapY = Math.min(ta.rect.bottom, tb.rect.bottom) - Math.max(ta.rect.top, tb.rect.top);
              const minOverlap = ta.oblique && tb.oblique ? 10 : 2;
              if (overlapX > minOverlap && overlapY > minOverlap) {
                overlappingTexts.push({
                  a: ta.text,
                  b: tb.text,
                  overlap_x: Math.round(overlapX),
                  overlap_y: Math.round(overlapY),
                });
              }
            }
          }
        }
        return {
          i,
          chart_type: card?.dataset.chartType || 'unknown',
          view_id: card?.dataset.viewId || `chart-${i + 1}`,
          width: Math.round(sr.width),
          height: Math.round(sr.height),
          marks: svg.querySelectorAll('rect,circle,polyline,line,path,polygon').length,
          clipped_texts: clippedTexts,
          overlapping_texts: overlappingTexts,
        };
      });
      const duplicateSvgIds = [];
      if (checkClip) {
        const idMap = new Map();
        for (const el of document.querySelectorAll('svg [id], svg[id]')) {
          const id = el.getAttribute('id');
          if (!id) continue;
          const entry = idMap.get(id) || { id, count: 0, tags: [] };
          entry.count += 1;
          entry.tags.push(el.tagName);
          idMap.set(id, entry);
        }
        for (const entry of idMap.values()) {
          if (entry.count > 1) duplicateSvgIds.push(entry);
        }
      }
      return {
        label: vpLabel,
        viewport: window.innerWidth,
        scroll_width: Math.max(body.scrollWidth, root.scrollWidth),
        overflow_x: Math.max(body.scrollWidth, root.scrollWidth) - window.innerWidth,
        watermark: Boolean(q('.personal-watermark')),
        h1: rect(q('h1')),
        hero: rect(q('.hero')),
        chart_cards: document.querySelectorAll('.chart-card').length,
        reading_guides: document.querySelectorAll('.chart-reading-guide').length,
        charts,
        duplicate_svg_ids: duplicateSvgIds,
        unresolved: /\{\{|NaN|Infinity|undefined|\[object Object\]/.test(text),
        long_float: [...text.matchAll(/\d+\.\d{5,}/g)].some((m) => !/(?:^|[\s(（\[,;，；:：])(?:[pPqQ]|R²|R\^2|r²|r\^2|α|alpha|FDR)\s*(?:<=|>=|[=<>≤≥])\s*$/.test(text.slice(0, m.index))),
      };
    }, { label, checkClip: checkSvgClip });

    // 1. Desktop 1440px
    results.push(await inspectViewport('desktop', true));
    if (perChart) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: path.join(outDir, 'desktop-hero.png'), fullPage: false });
      const firstJudgment = page.locator('.judgment-card').first();
      if (await firstJudgment.count()) {
        await firstJudgment.scrollIntoViewIfNeeded();
        await firstJudgment.screenshot({ path: path.join(outDir, 'desktop-judgment-card.png') });
      }
      const firstTable = page.locator('section > .table-scroll').first();
      if (await firstTable.count()) {
        await firstTable.scrollIntoViewIfNeeded();
        await firstTable.screenshot({ path: path.join(outDir, 'desktop-table.png') });
      }
      const cards = page.locator('.chart-card');
      const count = await cards.count();
      for (let i = 0; i < count; i += 1) {
        const card = cards.nth(i);
        const type = slugify(await card.getAttribute('data-chart-type'));
        const fileName = `chart-${String(i + 1).padStart(2, '0')}-${type}.png`;
        const shotPath = path.join(outDir, fileName);
        await card.scrollIntoViewIfNeeded();
        await card.screenshot({ path: shotPath });
        chartShots.push(shotPath);
      }
      await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
    }
    await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
    await page.screenshot({ path: path.join(outDir, 'desktop.png'), fullPage: !perChart });

    // 2. Mobile 390px
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
    results.push(await inspectViewport('mobile', false));
    await page.screenshot({ path: path.join(outDir, 'mobile.png'), fullPage: !perChart });

    // 3. Print media
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.emulateMedia({ media: 'print' });
    await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
    results.push(await inspectViewport('print', false));
    await page.screenshot({ path: path.join(outDir, 'print.png'), fullPage: !perChart });
  } finally {
    await browser.close();
  }

  const failures = [];
  for (const r of results) {
    if (r.overflow_x > 1) failures.push(`${r.label} horizontal overflow ${r.overflow_x}px`);
    if (!r.watermark) failures.push(`${r.label} missing watermark`);
    if (!r.h1?.width || !r.hero?.height) failures.push(`${r.label} missing first-screen elements`);
    if (r.unresolved) failures.push(`${r.label} unresolved output`);
    if (r.long_float) failures.push(`${r.label} contains long float artifacts`);
    if (r.chart_cards !== r.reading_guides) failures.push(`${r.label} chart reading guide coverage ${r.reading_guides}/${r.chart_cards}`);
    if (r.charts.some((c) => c.width < 120 || c.height < 80 || c.marks === 0)) {
      failures.push(`${r.label} empty or collapsed chart`);
    }
    for (const c of r.charts) {
      if (c.clipped_texts?.length) {
        failures.push(`${r.label} chart ${c.view_id} (${c.chart_type}) has clipped SVG labels: ${c.clipped_texts.map((x) => `${x.text}(L:${x.left_diff},R:${x.right_diff},T:${x.top_diff},B:${x.bottom_diff})`).join(', ')}`);
      }
      if (c.overlapping_texts?.length) {
        failures.push(`${r.label} chart ${c.view_id} (${c.chart_type}) has overlapping SVG labels: ${c.overlapping_texts.map((x) => `"${x.a}"×"${x.b}"(${x.overlap_x}x${x.overlap_y}px)`).join(', ')}`);
      }
    }
    if (r.duplicate_svg_ids?.length) {
      failures.push(`${r.label} duplicate SVG element IDs: ${r.duplicate_svg_ids.map((d) => `${d.id}×${d.count}`).join(', ')}`);
    }
  }
  if (errors.length) failures.push(`console errors: ${errors.join(' | ')}`);

  const report = {
    checked_at: new Date().toISOString(),
    html: htmlPath,
    out_dir: outDir,
    per_chart_screenshots: chartShots,
    results,
    console_errors: errors,
    failures,
  };
  fs.writeFileSync(path.join(outDir, 'visual-smoke.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  if (asJson) {
    return {
      code: failures.length ? 1 : 0,
      stdout: JSON.stringify(report, null, 2),
      stderr: null,
    };
  }
  if (failures.length) {
    return {
      code: 1,
      stdout: null,
      stderr: failures.map((f) => `FAIL ${f}`).join('\n'),
    };
  }
  return {
    code: 0,
    stdout: `PASS visual smoke: desktop + 390px + print${perChart ? ` + ${chartShots.length} per-chart PNGs` : ''}; screenshots in ${outDir}`,
    stderr: null,
  };
}
