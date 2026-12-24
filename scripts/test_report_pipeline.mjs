#!/usr/bin/env node
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { moduleScript } from './lib/planners-modules.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-report-test-'));
const fx = (n) => path.join(root, 'evals/fixtures', n);
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

const run = (script, args, expected = 0) => {
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', script), ...args], { encoding: 'utf8' });
  if (r.status !== expected) {
    process.stderr.write(r.stdout + r.stderr);
    throw new Error(`${script} ${args.join(' ')} returned ${r.status}; expected ${expected}`);
  }
  return r;
};

try {
  const smokeResults = JSON.parse(fs.readFileSync(fx('smoke-analysis-results.json'), 'utf8'));
  const profile = {
    schema_version: '2.0',
    input: 'fixture',
    snapshot: { sha256: smokeResults.input.data_snapshot_sha256, bytes: 0 },
    row_count: 8,
    column_count: 2,
    columns: [{ name: 'channel', non_null: 8, missing: 0, inferred_type: 'string' }],
  };
  fs.writeFileSync(path.join(runDir, 'data-profile.json'), JSON.stringify(profile, null, 2));
  const copies = [
    ['smoke-plan.json', 'plan.json'],
    ['smoke-analysis-results.json', 'analysis-results.json'],
    ['smoke-report-spec.json', 'report-spec.json'],
  ];
  for (const [a, b] of copies) fs.copyFileSync(fx(a), path.join(runDir, b));

  // Full 4-artifact + plan.json lifecycle via unified quanti.mjs CLI
  run('quanti.mjs', ['check', runDir, '--stage', 'design']);
  run('quanti.mjs', ['check', runDir, '--stage', 'preflight']);
  run('quanti.mjs', ['render', runDir]);
  run('quanti.mjs', ['check', runDir, '--stage', 'final']);

  const html = fs.readFileSync(path.join(runDir, 'analysis-report.html'), 'utf8');
  const icon = html.match(/<link rel="icon"[^>]*href="data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)"/);
  assert.ok(icon, 'offline report must embed its tab icon');
  const iconSvg = Buffer.from(icon[1], 'base64').toString();
  assert.match(iconSvg, /prefers-color-scheme:\s*dark/);
  assert.equal(iconSvg.match(/<rect\b/g)?.length, 2);
  const md = fs.readFileSync(path.join(runDir, 'analysis-report.md'), 'utf8');
  if (
    !html.includes('chart-reading-guide')
    || !html.includes('data-fact-id="scale-finding"')
    || !html.includes('judgment-card')
    || !md.includes('**怎么看**：')
    || !md.includes('反证与竞争解释')
    || !md.includes('| 渠道 | 累计笔记数 | 样本构成 |')
  ) {
    throw new Error('Unified rendering missing expected HTML/Markdown content');
  }

  // Broken fact result_ref rejected at preflight
  const bad = JSON.parse(fs.readFileSync(fx('smoke-report-spec.json'), 'utf8'));
  bad.facts[0].result_refs = ['missing-result'];
  fs.writeFileSync(path.join(runDir, 'report-spec.json'), JSON.stringify(bad, null, 2));
  run('quanti.mjs', ['check', runDir, '--stage', 'preflight'], 1);

  fs.copyFileSync(fx('smoke-report-spec.json'), path.join(runDir, 'report-spec.json'));
  run('quanti.mjs', ['render', runDir]);
  run('quanti.mjs', ['check', runDir, '--stage', 'final']);

  // Nested non-existent output & markdown parent directories must be created before rendering
  const nestedHtml = path.join(runDir, 'nested/html/analysis-report.html');
  const nestedMd = path.join(runDir, 'nested/md/analysis-report.md');
  run('quanti.mjs', [
    'render', runDir,
    '--output', nestedHtml,
    '--markdown', nestedMd,
  ]);
  if (!fs.existsSync(nestedHtml) || !fs.existsSync(nestedMd)) {
    throw new Error('Nested output directory creation failed');
  }

  // Classification trigger + exploratory lock regression
  const classPlan = JSON.parse(fs.readFileSync(fx('smoke-plan.json'), 'utf8'));
  classPlan.classification_enabled = true;
  const classPlanText = JSON.stringify(classPlan, null, 2);
  fs.writeFileSync(path.join(runDir, 'plan.json'), classPlanText);
  const classResults = JSON.parse(fs.readFileSync(fx('smoke-analysis-results.json'), 'utf8'));
  classResults.input.plan_sha256 = sha(classPlanText);
  fs.writeFileSync(path.join(runDir, 'analysis-results.json'), JSON.stringify(classResults, null, 2));
  run('quanti.mjs', ['check', runDir, '--stage', 'preflight'], 1);

  const expAudit = JSON.parse(fs.readFileSync(fx('smoke-classification-audit.json'), 'utf8'));
  expAudit.status = 'exploratory';
  fs.writeFileSync(path.join(runDir, 'classification-audit.json'), JSON.stringify(expAudit, null, 2));
  run('quanti.mjs', ['check', runDir, '--stage', 'preflight'], 1);

  fs.copyFileSync(fx('smoke-plan.json'), path.join(runDir, 'plan.json'));
  fs.copyFileSync(fx('smoke-analysis-results.json'), path.join(runDir, 'analysis-results.json'));
  fs.rmSync(path.join(runDir, 'classification-audit.json'), { force: true });

  // normalize + source-index/4.0.0 + anti-laundering + non-full blind_spots + standard check + verified_analysis
  const normDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-norm-test-'));
  try {
    const smokeCsv = fx('smoke-data.csv');
    const factCheckCli = moduleScript('planners-fact-check', 'scripts/fact-check.mjs');
    const modCheck = spawnSync(process.execPath, [path.join(root, 'scripts/lib/planners-modules.mjs'), '--check'], { encoding: 'utf8' });
    if (modCheck.status !== 0 || !modCheck.stdout.includes('✓ planners-fact-check →') || modCheck.stdout.includes('planners-source-index')) {
      throw new Error(`planners-modules --check failed:\n${modCheck.stdout}`);
    }
    const assertSourceIndexValid = (idxPath) => {
      const res = spawnSync(process.execPath, [factCheckCli, 'ledger', 'validate', idxPath, '--strict-files'], { encoding: 'utf8' });
      if (res.status !== 0) throw new Error(`fact-check ledger validate failed: ${res.stdout}\n${res.stderr}`);
    };

    // Missing or invalid --provenance rejected
    run('quanti.mjs', ['normalize', smokeCsv, '--output', path.join(normDir, 'missing-prov.jsonl')], 2);
    run('quanti.mjs', ['normalize', smokeCsv, '--output', path.join(normDir, 'bad-prov.jsonl'), '--provenance', 'derived'], 2);

    // Full coverage with explicit --provenance source produces valid 4.0.0
    const fullIdx = path.join(normDir, 'full-source-index.json');
    run('quanti.mjs', [
      'normalize', smokeCsv,
      '--output', path.join(normDir, 'full.jsonl'),
      '--manifest', path.join(normDir, 'full-manifest.json'),
      '--source-index', fullIdx,
      '--provenance', 'source',
    ]);
    const fullDoc = JSON.parse(fs.readFileSync(fullIdx, 'utf8'));
    if (fullDoc.contract_version !== 'source-index/4.0.0') throw new Error(`expected 4.0.0, got ${fullDoc.contract_version}`);
    if (fullDoc.sources[0]?.provenance !== 'source') throw new Error(`expected source, got ${fullDoc.sources[0]?.provenance}`);
    if (!/^[a-f0-9]{64}$/.test(fullDoc.index_sha256 || '')) throw new Error(`expected stamped index_sha256, got ${fullDoc.index_sha256}`);
    assertSourceIndexValid(fullIdx);

    // Partial + sampled coverage with separated --read-scope / --gap-scope pass Standard check + render + final handoff!
    for (const [status, prov, readScope, gapScope, reason, impact] of [
      ['partial', 'source', '仅 1-2 月数据', '3-4 月原始数据未纳入', '按时间窗截断', '季度趋势与 3 月异常均不可外推'],
      ['sampled', 'source', '每渠道抽样 2 月', '其余月份样本未抽中', '分层抽样控制样本量', '总体汇总口径可能存在抽样偏差'],
    ]) {
      const subDir = path.join(normDir, `run-${status}`);
      fs.mkdirSync(subDir, { recursive: true });
      const outJsonl = path.join(subDir, 'normalized-dataset.jsonl');
      const idxPath = path.join(subDir, 'source-index.json');
      const manifestPath = path.join(subDir, 'dataset-manifest.json');
      run('quanti.mjs', [
        'normalize', smokeCsv,
        '--output', outJsonl,
        '--manifest', manifestPath,
        '--source-index', idxPath,
        '--source-snapshot', profile.snapshot.sha256,
        '--provenance', prov,
        '--coverage', status,
        '--read-scope', readScope,
        '--gap-scope', gapScope,
        '--reason', reason,
        '--impact', impact,
      ]);
      const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
      const spot = idx.blind_spots?.[0];
      if (!spot || spot.gap_scope !== gapScope || spot.reason !== reason || spot.impact !== impact) {
        throw new Error(`${status}: invalid blind_spot ${JSON.stringify(spot)}`);
      }
      assertSourceIndexValid(idxPath);

      fs.writeFileSync(path.join(subDir, 'data-profile.json'), JSON.stringify(profile, null, 2));
      const stdPlan = JSON.parse(fs.readFileSync(fx('smoke-plan.json'), 'utf8'));
      stdPlan.tier = 'standard';
      const stdPlanText = JSON.stringify(stdPlan, null, 2);
      fs.writeFileSync(path.join(subDir, 'plan.json'), stdPlanText);

      const baseResults = JSON.parse(fs.readFileSync(fx('smoke-analysis-results.json'), 'utf8'));
      const calcScript = path.join(subDir, 'calc_smoke.mjs');
      fs.writeFileSync(
        calcScript,
        `import fs from 'node:fs';\nfs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({ schema_version: '3.1', input: { transformation_version: 'smoke-v3.1' }, results: ${JSON.stringify(baseResults.results)} }, null, 2));\n`,
        'utf8',
      );
      run('quanti.mjs', ['compute', '--script', calcScript, '--run-dir', subDir]);

      const stdSpec = JSON.parse(fs.readFileSync(fx('smoke-report-spec.json'), 'utf8'));
      stdSpec.tier = 'standard';
      fs.writeFileSync(path.join(subDir, 'report-spec.json'), JSON.stringify(stdSpec, null, 2));

      run('quanti.mjs', ['check', subDir, '--stage', 'preflight']);
      run('quanti.mjs', ['render', subDir]);
      run('quanti.mjs', ['check', subDir, '--stage', 'final']);
      assertSourceIndexValid(idxPath);
    }
  } finally {
    fs.rmSync(normDir, { recursive: true, force: true });
  }

  // Local report assembly & offline contract tests
  const { CANONICAL_WATERMARK, assembleReport, validateReportHtml } = await import('./lib/report-assembly.mjs');
  const finalHtmlPath = path.join(runDir, 'analysis-report.html');
  const goodHtml = fs.readFileSync(finalHtmlPath, 'utf8');
  if (!goodHtml.includes(CANONICAL_WATERMARK)) {
    throw new Error(`rendered analysis-report.html missing canonical watermark ${CANONICAL_WATERMARK}`);
  }

  const tplDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-tpl-test-'));
  try {
    const baseTemplate = fs.readFileSync(path.join(root, 'assets/report-shell.html'), 'utf8');
    const unresolvedTpl = path.join(tplDir, 'unresolved.html');
    const neverWrittenUnresolved = path.join(tplDir, 'never-unresolved.html');
    fs.writeFileSync(unresolvedTpl, baseTemplate.replace('</body>', '{{UNRESOLVED_SLOT}}</body>'));
    const rUnres = run('quanti.mjs', [
      'render', runDir,
      '--template', unresolvedTpl,
      '--output', neverWrittenUnresolved,
    ], 1);
    if (fs.existsSync(neverWrittenUnresolved)) throw new Error('quanti.mjs render wrote file despite unresolved placeholder');
    if (!rUnres.stderr.includes('UNRESOLVED_SLOT')) throw new Error('quanti.mjs render did not report UNRESOLVED_SLOT');

    const externalTpl = path.join(tplDir, 'external.html');
    const neverWrittenExternal = path.join(tplDir, 'never-external.html');
    fs.writeFileSync(externalTpl, baseTemplate.replace('</body>', '<script src="https://cdn.example.com/x.js"></script></body>'));
    run('quanti.mjs', [
      'render', runDir,
      '--template', externalTpl,
      '--output', neverWrittenExternal,
    ], 1);
    if (fs.existsSync(neverWrittenExternal)) throw new Error('quanti.mjs render wrote file despite external dependency');

    const noSlotTpl = path.join(tplDir, 'no-slot.html');
    const noSlotOut = path.join(tplDir, 'no-slot-out.html');
    fs.writeFileSync(noSlotTpl, '<!doctype html><html><head><title>{{TITLE}}</title>{{REPORT_FINGERPRINTS}}<style>@media print{}</style></head><body><main><h1>{{TITLE}}</h1></main></body></html>');
    run('quanti.mjs', [
      'render', runDir,
      '--template', noSlotTpl,
      '--output', noSlotOut,
    ]);
    const noSlotHtml = fs.readFileSync(noSlotOut, 'utf8');
    if (!noSlotHtml.includes(CANONICAL_WATERMARK) || !noSlotHtml.includes('class="personal-watermark"')) {
      throw new Error('quanti.mjs render did not inject fallback personal-watermark div when slot was absent');
    }

    const offlineMutations = [
      ['external_script', (h) => h.replace('</body>', '<script src="https://cdn.example.com/x.js"></script></body>')],
      ['external_stylesheet', (h) => h.replace('</body>', '<link rel="stylesheet" href="https://cdn.example.com/x.css"></body>')],
      ['css_import', (h) => h.replace('</style>', '@import url("https://cdn.example.com/font.css");</style>')],
      ['css_url', (h) => h.replace('</style>', '@font-face{src:url(https://fonts.example.com/x.woff2)}</style>')],
      ['external_iframe', (h) => h.replace('</body>', '<iframe src="https://cdn.example.com/frame"></iframe></body>')],
      ['missing_watermark', (h) => h.replaceAll(CANONICAL_WATERMARK, '某某人')],
      ['missing_print_style', (h) => h.replace(/@media\s+print\{[^}]*?(?:\{[^}]*\}[^}]*?)*\}/g, '')],
      ['unresolved_placeholders', (h) => h.replace('</body>', '{{LEFTOVER}}</body>')],
    ];
    for (const [expectedCode, mutate] of offlineMutations) {
      fs.writeFileSync(finalHtmlPath, mutate(goodHtml));
      const res = run('quanti.mjs', ['check', runDir, '--stage', 'final'], 1);
      if (!res.stdout.includes(expectedCode)) {
        throw new Error(`quanti.mjs check did not catch ${expectedCode}; stdout=${res.stdout}`);
      }
    }
    fs.writeFileSync(finalHtmlPath, goodHtml);
    run('quanti.mjs', ['check', runDir, '--stage', 'final']);

    // Direct seam tests: fallback watermark injection, $ literal preservation, --require, suspiciously_small
    const noSlotRes = assembleReport({
      frameHtml: '<!doctype html><html><head><style>@media print{}</style></head><body><main id="answer">{{REPORT_CONTENT}}</main></body></html>',
      contentHtml: '<p>Price $$100 &amp; $&amp;</p>',
    });
    if (!noSlotRes.valid || !noSlotRes.html.includes(CANONICAL_WATERMARK) || !noSlotRes.html.includes('Price $$100')) {
      throw new Error('assembleReport fallback watermark or literal $ handling failed');
    }
    const smallRes = validateReportHtml(noSlotRes.html, { requires: ['id="answer"', 'missing-marker'] });
    if (smallRes.valid || !smallRes.errors.some((e) => e.code === 'missing_required_marker')) {
      throw new Error('validateReportHtml did not flag missing_required_marker');
    }
    if (!smallRes.warnings.some((w) => w.code === 'suspiciously_small')) {
      throw new Error('validateReportHtml did not warn suspiciously_small for < 800 byte HTML');
    }
  } finally {
    fs.rmSync(tplDir, { recursive: true, force: true });
  }

  console.log(`PASS v3.1 pipeline (plan + unified report-spec + preflight + single-source HTML/MD render + final fingerprints + verified_analysis + offline HTML contract)\nARTIFACT_DIR=${runDir}`);
} catch (error) {
  fs.rmSync(runDir, { recursive: true, force: true });
  throw error;
}
