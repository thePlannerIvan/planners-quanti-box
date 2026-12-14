#!/usr/bin/env node
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runQuantiCli } from './quanti.mjs';
import { CliExit } from './lib/cli-args.mjs';
import { invokeFactCheck } from './lib/fact-check-client.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const QUANTI_CLI = path.join(ROOT, 'scripts', 'quanti.mjs');

function runQuantiSubprocess(args, options = {}) {
  return spawnSync(process.execPath, [QUANTI_CLI, ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
}

async function runQuanti(args, options = {}) {
  if (options.env && options.env !== process.env) {
    return runQuantiSubprocess(args, options);
  }
  const prevCwd = process.cwd();
  const targetCwd = options.cwd ? path.resolve(options.cwd) : null;
  if (targetCwd && targetCwd !== prevCwd) process.chdir(targetCwd);
  try {
    const res = await runQuantiCli(args);
    return {
      status: res?.code ?? 0,
      stdout: res?.stdout !== undefined && res?.stdout !== null && res.stdout !== '' ? `${res.stdout}\n` : '',
      stderr: res?.stderr !== undefined && res?.stderr !== null && res.stderr !== '' ? `${res.stderr}\n` : '',
    };
  } catch (err) {
    if (err instanceof CliExit) {
      return {
        status: err.code,
        stdout: err.stdout !== null ? `${err.stdout}\n` : '',
        stderr: err.stderr !== null ? `${err.stderr}\n` : '',
      };
    }
    return {
      status: 2,
      stdout: '',
      stderr: `${err?.message || String(err)}\n`,
    };
  } finally {
    if (targetCwd && targetCwd !== prevCwd) process.chdir(prevCwd);
  }
}

test('Slice 1A: quanti.mjs --help exits 0 on root and subcommands, rejects unknown flags', async () => {
  for (const argv of [
    ['--help'],
    ['inspect', '--help'],
    ['normalize', '--help'],
    ['compute', '--help'],
  ]) {
    const res = await runQuanti(argv);
    assert.equal(res.status, 0, `expected exit 0 for ${argv.join(' ')}, stderr=${res.stderr}`);
    assert.match(res.stdout, /用法|Usage/i);
  }
  assert.equal(runQuantiSubprocess(['--help']).status, 0);
  const badCmd = runQuantiSubprocess(['nonexistent-cmd']);
  assert.notEqual(badCmd.status, 0);
  const badFlag = await runQuanti(['inspect', '--unknown-flag-xyz', 'foo.csv']);
  assert.equal(badFlag.status, 2);
});

test('Slice 1B: dirty Chinese magnitudes, currencies, commas, percent scale separation, dates & booleans', async () => {
  const data = await import('./lib/data.mjs');

  assert.equal(data.parseNumericValue('1.2万')?.value, 12000);
  assert.equal(data.parseNumericValue('3.5亿')?.value, 350000000);
  assert.equal(data.parseNumericValue('2千')?.value, 2000);
  assert.equal(data.parseNumericValue('12w')?.value, 120000);
  assert.equal(data.parseNumericValue('12.5k')?.value, 12500);
  assert.equal(data.parseNumericValue('12.5K')?.value, 12500);
  assert.equal(data.parseNumericValue('¥1,234.50')?.value, 1234.5);
  assert.equal(data.parseNumericValue('¥1,234.50')?.currency, 'CNY');
  assert.equal(data.parseNumericValue('$25.5k')?.value, 25500);
  assert.equal(data.parseNumericValue('$25.5k')?.currency, 'USD');
  assert.equal(data.parseNumericValue('RMB 880')?.value, 880);
  assert.equal(data.parseNumericValue('1.5万元')?.value, 15000);
  assert.equal(data.parseNumericValue('300 USD')?.value, 300);
  assert.equal(data.parseNumericValue('-1.2万')?.value, -12000);
  assert.equal(data.parseNumericValue('(¥500)')?.value, -500);

  // Null-like sentinels must NEVER become 0
  for (const sentinel of ['', ' ', '-', '--', '—', 'N/A', 'NA', 'null', '无', '暂无', '未知']) {
    assert.equal(data.parseNumericValue(sentinel), null, `sentinel ${JSON.stringify(sentinel)} should be null`);
  }

  // Explicit percent scale separation
  const pct = data.parseNumericValue('12.5%');
  assert.equal(pct?.scale, 'percent');
  assert.ok(Math.abs(pct.fraction_value - 0.125) < 1e-12);
  assert.ok(Math.abs(pct.percent_value - 12.5) < 1e-12);
  const plain = data.parseNumericValue('12.5');
  assert.equal(plain?.scale, 'number');
  assert.equal(plain?.value, 12.5);

  // Dates
  assert.equal(data.parseDateValue('2026-01-15')?.iso, '2026-01-15');
  assert.equal(data.parseDateValue('2026/1/5')?.iso, '2026-01-05');
  assert.equal(data.parseDateValue('2026年3月8日')?.iso, '2026-03-08');
  assert.equal(data.parseDateValue('2026-02-30'), null);
  // Excel serial date 46037 => 2026-01-15 (when explicitly allowed)
  assert.equal(data.parseDateValue(46037, { allowExcelSerial: true })?.iso, '2026-01-15');
  assert.equal(data.parseDateValue(46037, { allowExcelSerial: false }), null);

  // Booleans
  assert.equal(data.parseBooleanValue('是')?.value, true);
  assert.equal(data.parseBooleanValue('否')?.value, false);
  assert.equal(data.parseBooleanValue('true')?.value, true);
  assert.equal(data.parseBooleanValue('NO')?.value, false);
  assert.equal(data.parseBooleanValue('品牌A'), null);
});

test('Slice 1C: pure Node CSV/TSV/JSON/JSONL without qsv, plus multi-sheet & non-row-0 header Excel + graceful missing-pkg hint', async () => {
  const data = await import('./lib/data.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-slice1-'));
  try {
    // 1. Pure Node CSV with BOM (explicitly strip PATH so qsv cannot possibly exist)
    const csvPath = path.join(tmp, 'dirty.csv');
    fs.writeFileSync(csvPath, '\uFEFF日期,品牌,GMV,转化率,是否达人\n2026年1月5日,品牌A,1.2万,12.5%,是\n2026/01/06,品牌B,¥3.5亿,8.0%,否\n', 'utf8');
    const csvTable = data.loadTable(csvPath);
    assert.equal(csvTable.rows.length, 2);
    assert.equal(csvTable.rows[0]['品牌'], '品牌A');
    assert.equal(csvTable.rows[1]['GMV'], '¥3.5亿');

    // 2. Real multi-sheet multi-header .xlsx created via Python openpyxl
    const xlsxPath = path.join(tmp, 'multi_sheet_banner.xlsx');
    const pyCreate = spawnSync('python3', ['-c', `
import openpyxl, datetime
wb = openpyxl.Workbook()
ws1 = wb.active
ws1.title = "说明页"
ws1.append(["2026年Q1 商业投放导出总览"])
ws1.append(["导出时间：2026-04-01"])
ws1.append(["制表人：策略组"])
ws2 = wb.create_sheet("投放明细")
ws2.append(["2026Q1 品牌投放明细报表（单位：元）"])
ws2.append(["数据口径：全渠道含自然流", "导出日期：2026-04-01"])
ws2.append([])
ws2.append(["日期", "品牌", "花费", "互动量", "点击率", "是否达人"])
ws2.append([datetime.date(2026, 1, 15), "品牌A", "1.2万", "2.5千", "12.5%", "是"])
ws2.append([datetime.date(2026, 1, 16), "品牌B", "¥8,500", "1.2k", "9.0%", "否"])
ws2.append([datetime.date(2026, 1, 17), "品牌A", "3.5万", "6.8k", "15.0%", "是"])
wb.save(${JSON.stringify(xlsxPath)})
`], { encoding: 'utf8' });
    assert.equal(pyCreate.status, 0, `openpyxl fixture creation failed: ${pyCreate.stderr}`);

    const excelMeta = data.loadTable(xlsxPath, { sheet: '投放明细' });
    assert.equal(excelMeta.sheets.length, 2);
    assert.deepEqual(excelMeta.sheets.map((s) => s.name), ['说明页', '投放明细']);
    assert.equal(excelMeta.header_row, 4, `expected auto header_row=4 (1-based), got ${excelMeta.header_row}`);
    assert.equal(excelMeta.rows.length, 3);
    assert.equal(excelMeta.rows[0]['品牌'], '品牌A');
    assert.equal(excelMeta.rows[0]['日期'], '2026-01-15');
    assert.equal(excelMeta.rows[0]['花费'], '1.2万');

    // Explicit 1-based --header-row override
    const explicit = data.loadTable(xlsxPath, { sheet: 1, headerRow: 4 });
    assert.equal(explicit.rows.length, 3);
    assert.equal(explicit.selected_sheet.name, '投放明细');

    // Graceful 1-line install hint when openpyxl is missing (simulated via isolated python -S stub)
    const stubPy = path.join(tmp, 'no_openpyxl.sh');
    fs.writeFileSync(stubPy, '#!/bin/sh\nexec python3 -S "$@"\n', { mode: 0o755 });
    assert.throws(
      () => data.loadTable(xlsxPath, { sheet: 0, pythonBin: stubPy }),
      /pip install openpyxl/i,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 2A: quanti.mjs inspect infers dirty Chinese types and refuses mixed percent scale corruption', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-slice2a-'));
  try {
    const csvPath = path.join(tmp, 'dirty_mixed.csv');
    fs.writeFileSync(csvPath, [
      '日期,品牌,GMV,干净转化率,混杂比例,是否达人',
      '2026年1月5日,品牌A,1.2万,12.5%,12.5%,是',
      '2026/01/06,品牌B,¥3.5亿,8.0%,0.15,否',
      '2026-01-08,品牌A,2千,20%,20%,是',
      '2026-01-10,品牌B,12.5k,10%,12.5,否',
    ].join('\n') + '\n', 'utf8');
    const outPath = path.join(tmp, 'data-profile.json');
    const res = await runQuanti(['inspect', csvPath, '--output', outPath, '--outcome', 'GMV', '--group', '品牌']);
    assert.equal(res.status, 0, `inspect failed: ${res.stderr}`);
    const profile = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    const byName = Object.fromEntries(profile.columns.map((c) => [c.name, c]));

    assert.equal(byName['日期'].inferred_type, 'date');
    assert.equal(byName['日期'].date_summary.min, '2026-01-05');
    assert.equal(byName['日期'].date_summary.max, '2026-01-10');

    assert.equal(byName['GMV'].inferred_type, 'number');
    assert.equal(byName['GMV'].numeric_summary.min, 2000);
    assert.equal(byName['GMV'].numeric_summary.max, 350000000);
    assert.ok(byName['GMV'].detected_units.includes('万'));
    assert.ok(byName['GMV'].detected_units.includes('亿'));

    assert.equal(byName['干净转化率'].inferred_type, 'percent');
    assert.equal(byName['干净转化率'].mixed_scale, false);
    assert.equal(byName['干净转化率'].numeric_summary.scale, 'fraction');
    assert.ok(Math.abs(byName['干净转化率'].numeric_summary.min - 0.08) < 1e-12);
    assert.ok(Math.abs(byName['干净转化率'].numeric_summary.max - 0.2) < 1e-12);

    // Mixed percent scale MUST NOT silently combine 0.125 and 12.5 into numeric_summary
    assert.equal(byName['混杂比例'].mixed_scale, true);
    assert.equal(byName['混杂比例'].numeric_summary, null);
    assert.equal(byName['混杂比例'].scale_breakdown.percent_tagged.count, 2);
    assert.equal(byName['混杂比例'].scale_breakdown.plain_numeric.count, 2);
    assert.ok(profile.viability.findings.some((f) => f.code === 'percent_scale_conflict' && f.column === '混杂比例'));

    assert.equal(byName['是否达人'].inferred_type, 'boolean');
    assert.equal(profile.viability.status, 'warning');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 2B: QT09 Evidence Viability Gate triggers fatal on all-zero outcome and single-value group', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-slice2b-'));
  try {
    const csvPath = path.join(tmp, 'qt09_all_zero.csv');
    const lines = ['note_id,brand,likes,title'];
    for (let i = 1; i <= 8; i += 1) {
      lines.push(`n_${i},BrandX,0,种草笔记标题${i}`);
    }
    fs.writeFileSync(csvPath, lines.join('\n') + '\n', 'utf8');
    const outPath = path.join(tmp, 'qt09-profile.json');
    const res = await runQuanti(['inspect', csvPath, '--output', outPath, '--outcome', 'likes', '--group', 'brand']);
    assert.equal(res.status, 0, `inspect should succeed writing fatal profile: ${res.stderr}`);
    const profile = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    assert.equal(profile.viability.status, 'fatal');
    assert.ok(profile.viability.zero_variance_columns.includes('likes'));
    assert.ok(profile.viability.single_value_columns.includes('brand'));
    assert.ok(profile.viability.findings.some((f) => f.code === 'zero_variance_outcome' && f.severity === 'fatal' && f.column === 'likes'));
    assert.ok(profile.viability.findings.some((f) => f.code === 'single_value_group' && f.severity === 'fatal' && f.column === 'brand'));
    assert.ok(Array.isArray(profile.viability.data_needed) && profile.viability.data_needed.length >= 2);
    assert.ok(profile.viability.data_needed.some((d) => d.includes('likes')));
    assert.ok(profile.viability.data_needed.some((d) => d.includes('brand')));

    const strictRes = await runQuanti(['inspect', csvPath, '--output', outPath, '--outcome', 'likes', '--group', 'brand', '--fail-on-fatal']);
    assert.equal(strictRes.status, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 2C: inspect detects cross-file duplicate entity keys, time-window mismatch, and multi-sheet Excel metadata', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-slice2c-'));
  try {
    const annualPath = path.join(tmp, 'annual.csv');
    const recentPath = path.join(tmp, 'recent30d.csv');
    fs.writeFileSync(annualPath, [
      'note_id,date,brand,spend',
      'n1,2025-01-15,BrandA,1.2万',
      'n2,2025-06-20,BrandB,2.5万',
      'n3,2025-12-20,BrandA,3.1万',
    ].join('\n') + '\n', 'utf8');
    fs.writeFileSync(recentPath, [
      'note_id,date,brand,spend',
      'n2,2025-12-05,BrandB,2.5万',
      'n3,2025-12-20,BrandA,3.1万',
      'n4,2025-12-28,BrandB,1.8万',
    ].join('\n') + '\n', 'utf8');
    const outPath = path.join(tmp, 'multi-profile.json');
    const res = await runQuanti([
      'inspect', annualPath, recentPath,
      '--output', outPath,
      '--entity-key', 'note_id',
      '--time-col', 'date',
      '--outcome', 'spend',
      '--group', 'brand',
    ]);
    assert.equal(res.status, 0, `multi-file inspect failed: ${res.stderr}`);
    const profile = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    assert.equal(profile.viability.status, 'warning');
    assert.equal(profile.viability.cross_file.duplicate_entity_count, 2);
    assert.equal(profile.viability.cross_file.time_window_homogeneous, false);
    assert.ok(profile.viability.findings.some((f) => f.code === 'cross_file_duplicate_entity'));
    assert.ok(profile.viability.findings.some((f) => f.code === 'time_window_mismatch'));

    // Multi-sheet multi-header xlsx through CLI inspect
    const xlsxPath = path.join(tmp, 'report.xlsx');
    const py = spawnSync('python3', ['-c', `
import openpyxl
wb = openpyxl.Workbook()
ws1 = wb.active
ws1.title = "封面"
ws1.append(["内部数据说明"])
ws2 = wb.create_sheet("明细")
ws2.append(["2026Q1 导出报表"])
ws2.append(["导出时间：2026-04-01"])
ws2.append(["brand", "gmv", "ctr"])
ws2.append(["A", "2.4万", "12%"])
ws2.append(["B", "1.8万", "9%"])
wb.save(${JSON.stringify(xlsxPath)})
`], { encoding: 'utf8' });
    assert.equal(py.status, 0);
    const xlsxProfilePath = path.join(tmp, 'xlsx-profile.json');
    const xRes = await runQuanti(['inspect', xlsxPath, '--sheet', '明细', '--output', xlsxProfilePath, '--outcome', 'gmv', '--group', 'brand']);
    assert.equal(xRes.status, 0, `xlsx inspect failed: ${xRes.stderr}`);
    const xp = JSON.parse(fs.readFileSync(xlsxProfilePath, 'utf8'));
    assert.equal(xp.sheets.length, 2);
    assert.equal(xp.header_row, 3);
    assert.equal(xp.row_count, 2);
    assert.equal(xp.viability.status, 'ok');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 3A: quanti.mjs normalize coerces dirty units with _raw audit and blocks silent mixed percent scale', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-slice3a-'));
  try {
    const cleanCsv = path.join(tmp, 'dirty_clean_pct.csv');
    fs.writeFileSync(cleanCsv, [
      '日期,品牌,GMV,转化率,是否达人,备注值',
      '2026年1月5日,品牌A,1.2万,12.5%,是,-',
      '2026/01/06,品牌B,¥3.5亿,8.0%,否,2千',
    ].join('\n') + '\n', 'utf8');
    const outJsonl = path.join(tmp, 'run', 'normalized-dataset.jsonl');
    const manifestPath = path.join(tmp, 'run', 'dataset-manifest.json');
    const idxPath = path.join(tmp, 'run', 'source-index.json');

    const res = await runQuanti([
      'normalize', cleanCsv,
      '--output', outJsonl,
      '--manifest', manifestPath,
      '--source-index', idxPath,
      '--provenance', 'source',
    ]);
    assert.equal(res.status, 0, `normalize failed: ${res.stderr}`);
    const rows = fs.readFileSync(outJsonl, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(rows.length, 2);
    assert.equal(rows[0]['日期'], '2026-01-05');
    assert.equal(rows[0]['GMV'], 12000);
    assert.ok(Math.abs(rows[0]['转化率'] - 0.125) < 1e-12);
    assert.equal(rows[0]['是否达人'], true);
    assert.equal(rows[0]['备注值'], null);
    assert.equal(rows[0]._raw['GMV'], '1.2万');
    assert.equal(rows[0]._raw['转化率'], '12.5%');
    assert.equal(rows[1]['GMV'], 350000000);
    assert.equal(rows[1]['是否达人'], false);
    assert.equal(rows[1]['备注值'], 2000);

    // Mixed percent scale in same column must fail-fast under default strict mode
    const mixedCsv = path.join(tmp, 'mixed_pct.csv');
    fs.writeFileSync(mixedCsv, 'id,rate\n1,12.5%\n2,0.15\n3,12.5\n', 'utf8');
    const badRes = await runQuanti([
      'normalize', mixedCsv,
      '--output', path.join(tmp, 'bad', 'normalized.jsonl'),
      '--provenance', 'source',
    ]);
    assert.notEqual(badRes.status, 0);
    assert.match(badRes.stderr, /rate|percent|尺度/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 3B: dedup policies handle Adidas-vs-Nike distinct notes and QT08 cross-file duplicates', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-slice3b-'));
  try {
    // 1. Adidas vs Nike: identical title/date/likes but distinct note_id -> NEVER falsely deduped!
    const adidas = path.join(tmp, 'adidas.csv');
    const nike = path.join(tmp, 'nike.csv');
    fs.writeFileSync(adidas, 'note_id,brand,title,date,likes\nad_001,Adidas,春季跑鞋实测,2026-03-01,1.2万\n', 'utf8');
    fs.writeFileSync(nike, 'note_id,brand,title,date,likes\nnk_001,Nike,春季跑鞋实测,2026-03-01,1.2万\n', 'utf8');

    const anOut = path.join(tmp, 'an', 'normalized.jsonl');
    const anRes = await runQuanti([
      'normalize', adidas, nike,
      '--output', anOut,
      '--entity-key', 'note_id',
      '--dedup-policy', 'keep-first',
      '--provenance', 'source',
    ]);
    assert.equal(anRes.status, 0, `Adidas-vs-Nike normalize failed: ${anRes.stderr}`);
    const anRows = fs.readFileSync(anOut, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(anRows.length, 2);
    assert.ok(anRows.every((r) => r.canonical_sample === true && r.duplicate_entity === false));

    // --dedup-policy keep-first without --entity-key must fail-fast
    const noKeyRes = await runQuanti([
      'normalize', adidas, nike,
      '--output', path.join(tmp, 'nokey', 'normalized.jsonl'),
      '--dedup-policy', 'keep-first',
      '--provenance', 'source',
    ]);
    assert.equal(noKeyRes.status, 2);

    // 2. QT08 cross-file duplicate entity_key across all 4 policies
    const f1 = path.join(tmp, 'search_brand.csv');
    const f2 = path.join(tmp, 'search_cat.csv');
    fs.writeFileSync(f1, 'note_id,likes\nn_a,100\nn_shared,10\n', 'utf8');
    fs.writeFileSync(f2, 'note_id,likes\nn_shared,20\nn_b,300\n', 'utf8');

    // keep-first
    const kfOut = path.join(tmp, 'kf', 'normalized.jsonl');
    assert.equal((await runQuanti(['normalize', f1, f2, '--output', kfOut, '--entity-key', 'note_id', '--dedup-policy', 'keep-first', '--provenance', 'source'])).status, 0);
    const kfRows = fs.readFileSync(kfOut, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(kfRows.filter((r) => r.canonical_sample).length, 3);
    assert.equal(kfRows.find((r) => r.note_id === 'n_shared' && r.likes === 10).canonical_sample, true);
    assert.equal(kfRows.find((r) => r.note_id === 'n_shared' && r.likes === 20).canonical_sample, false);
    assert.equal(kfRows.find((r) => r.note_id === 'n_shared' && r.likes === 20).duplicate_entity, true);

    // keep-last
    const klOut = path.join(tmp, 'kl', 'normalized.jsonl');
    assert.equal((await runQuanti(['normalize', f1, f2, '--output', klOut, '--entity-key', 'note_id', '--dedup-policy', 'keep-last', '--provenance', 'source'])).status, 0);
    const klRows = fs.readFileSync(klOut, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(klRows.find((r) => r.note_id === 'n_shared' && r.likes === 10).canonical_sample, false);
    assert.equal(klRows.find((r) => r.note_id === 'n_shared' && r.likes === 20).canonical_sample, true);

    // keep-all-tagged
    const kaOut = path.join(tmp, 'ka', 'normalized.jsonl');
    assert.equal((await runQuanti(['normalize', f1, f2, '--output', kaOut, '--entity-key', 'note_id', '--dedup-policy', 'keep-all-tagged', '--provenance', 'source'])).status, 0);
    const kaRows = fs.readFileSync(kaOut, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(kaRows.filter((r) => r.canonical_sample).length, 4);
    assert.equal(kaRows.filter((r) => r.duplicate_entity).length, 2);

    // error-on-duplicate
    const errOut = path.join(tmp, 'err', 'normalized.jsonl');
    const errRes = await runQuanti(['normalize', f1, f2, '--output', errOut, '--entity-key', 'note_id', '--dedup-policy', 'error-on-duplicate', '--provenance', 'source']);
    assert.notEqual(errRes.status, 0);
    assert.match(errRes.stderr, /n_shared/);
    assert.equal(fs.existsSync(errOut), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 3C: --inputs-config supports per-file mixed provenance, unread/excluded zero-disk-read, join-key coverage & batch source-index validation', async () => {
  const { moduleScript } = await import('./lib/planners-modules.mjs');
  const factCheckCli = moduleScript('planners-fact-check', 'scripts/fact-check.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-slice3c-'));
  try {
    const dataDir = path.join(tmp, 'raw');
    fs.mkdirSync(dataDir, { recursive: true });
    const notesCsv = path.join(dataDir, 'notes.csv');
    const keywordsCsv = path.join(dataDir, 'keywords.csv');
    fs.writeFileSync(notesCsv, 'note_id,brand,likes\nn1,BrandA,1.2万\nn2,BrandB,5千\nn3,BrandA,800\n', 'utf8');
    fs.writeFileSync(keywordsCsv, 'note_id,keyword,search_vol\nn1,跑鞋,2.5万\nn1,缓震,1.1万\nn2,越野,9千\nn9,未匹配词,4千\n', 'utf8');

    const configPath = path.join(tmp, 'inputs-config.json');
    fs.writeFileSync(configPath, JSON.stringify([
      {
        path: notesCsv,
        source_id: 'src-notes-primary',
        table_id: 'notes',
        observation_unit: 'note',
        kind: 'workbook',
        role: '原始笔记表现表',
        provenance: 'source',
        coverage: 'full',
      },
      {
        path: keywordsCsv,
        source_id: 'src-keywords-secondary',
        table_id: 'keywords',
        observation_unit: 'note_keyword',
        kind: 'workbook',
        role: '第三方工具导出关键词表',
        provenance: 'source',
        coverage: 'partial',
        read_scope: '头部 100 关联词',
        gap_scope: '长尾 900 关联词未导出',
        reason: '第三方导出接口限额',
        impact: '长尾关键词供需结构无法外推',
      },
      {
        path: path.join(dataDir, 'does_not_exist_q4.xlsx'),
        source_id: 'src-q4-unread',
        kind: 'workbook',
        coverage: 'unread',
        reason: '文件尚未交付',
        impact: '无法做 Q4 同比基线验证',
      },
      {
        path: path.join(dataDir, 'excluded_summary.csv'),
        source_id: 'src-summary-excluded',
        kind: 'document',
        provenance: 'unverified_summary',
        coverage: 'excluded',
        reason: '属于二次摘要，禁止进入定量分母',
        impact: '仅作背景线索，不进入计算模型',
      },
    ], null, 2), 'utf8');

    const runDir = path.join(tmp, 'run');
    const manifestPath = path.join(runDir, 'dataset-manifest.json');
    const idxPath = path.join(runDir, 'source-index.json');
    const res = await runQuanti([
      'normalize',
      '--inputs-config', configPath,
      '--output', runDir,
      '--manifest', manifestPath,
      '--source-index', idxPath,
      '--join-keys', 'notes.note_id=keywords.note_id',
    ]);
    assert.equal(res.status, 0, `multi-table normalize failed: ${res.stderr}`);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.tables.length, 2);
    assert.deepEqual(manifest.tables.map((t) => t.table_id).sort(), ['keywords', 'notes']);
    assert.equal(manifest.join_checks.length, 1);
    assert.equal(manifest.join_checks[0].matched_keys, 2);
    assert.equal(manifest.join_checks[0].left_unique_keys, 3);
    assert.equal(manifest.join_checks[0].right_unique_keys, 3);
    assert.equal(manifest.join_checks[0].cardinality, '1:N');

    const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    assert.equal(idx.contract_version, 'source-index/4.0.0');
    assert.match(idx.index_sha256, /^[a-f0-9]{64}$/);
    assert.equal(idx.sources.length, 4);
    const byId = Object.fromEntries(idx.sources.map((s) => [s.source_id, s]));
    assert.equal(byId['src-notes-primary'].provenance, 'source');
    assert.equal(byId['src-notes-primary'].meta?.kind, 'workbook');
    assert.equal(byId['src-notes-primary'].meta?.counts?.rows, 3);
    assert.equal(byId['src-notes-primary'].kind, undefined);
    assert.equal(byId['src-keywords-secondary'].provenance, 'source');
    assert.equal(byId['src-keywords-secondary'].coverage.read_scope, '头部 100 关联词');
    assert.equal(byId['src-q4-unread'].coverage.status, 'unread');
    assert.equal(byId['src-q4-unread'].origin.sha256, null);
    assert.equal(byId['src-summary-excluded'].coverage.status, 'excluded');
    assert.equal(byId['src-summary-excluded'].origin.sha256, null);
    // Blind spot uses gap_scope, NEVER copied from read_scope!
    const kwSpot = idx.blind_spots.find((b) => b.source_id === 'src-keywords-secondary');
    assert.equal(kwSpot?.gap_scope, '长尾 900 关联词未导出');
    assert.notEqual(kwSpot?.gap_scope, byId['src-keywords-secondary'].coverage.read_scope);

    // Must pass planners-fact-check strict-files validation!
    const valRes = await invokeFactCheck(['ledger', 'validate', idxPath, '--strict-files']);
    assert.equal(valRes.status, 0, `fact-check ledger validate failed:\n${valRes.stdout}\n${valRes.stderr}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 4A: quanti.mjs compute executes Python & Node scripts, stamps computation_trace, and detects tampering & script drift', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-slice4a-'));
  try {
    const csvPath = path.join(tmp, 'sales.csv');
    fs.writeFileSync(csvPath, [
      'note_id,brand,gmv,ctr',
      'n1,BrandA,1.2万,12%',
      'n2,BrandA,1.8万,15%',
      'n3,BrandB,6千,8%',
      'n4,BrandB,1.0万,10%',
    ].join('\n') + '\n', 'utf8');

    const runDir = path.join(tmp, 'run');
    fs.mkdirSync(path.join(runDir, 'work'), { recursive: true });
    const profilePath = path.join(runDir, 'data-profile.json');
    assert.equal((await runQuanti(['inspect', csvPath, '--output', profilePath, '--outcome', 'gmv', '--group', 'brand'])).status, 0);
    const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));

    assert.equal((await runQuanti([
      'normalize', csvPath,
      '--output', path.join(runDir, 'normalized-dataset.jsonl'),
      '--manifest', path.join(runDir, 'dataset-manifest.json'),
      '--source-index', path.join(runDir, 'source-index.json'),
      '--source-snapshot', profile.snapshot.sha256,
      '--provenance', 'source',
    ])).status, 0);

    // 1. Python script compute
    const pyScript = path.join(runDir, 'work', 'compute.py');
    fs.writeFileSync(pyScript, `
import json, os, statistics
run_dir = os.environ["QUANTI_RUN_DIR"]
out_path = os.environ["QUANTI_OUT"]
rows = [json.loads(line) for line in open(os.path.join(run_dir, "normalized-dataset.jsonl"), encoding="utf-8") if line.strip()]
by_brand = {}
for r in rows:
    by_brand.setdefault(r["brand"], []).append(r["gmv"])
res = {
    "schema_version": "3.1",
    "input": {"transformation_version": "py-test-v1"},
    "results": {
        "brand-a-mean": {"contract_id": "gmv-mean", "kind": "scalar", "value": statistics.mean(by_brand["BrandA"]), "computation_trace": "mean(gmv | brand=BrandA)"},
        "brand-b-mean": {"contract_id": "gmv-mean", "kind": "scalar", "value": statistics.mean(by_brand["BrandB"])},
        "brand-gmv-series": {
            "contract_id": "gmv-mean",
            "kind": "series",
            "value": [{"label": k, "value": statistics.mean(v)} for k, v in sorted(by_brand.items())]
        }
    }
}
with open(out_path, "w", encoding="utf-8") as f:
    json.dump(res, f, ensure_ascii=False, indent=2)
`, 'utf8');

    const compRes = await runQuanti(['compute', '--script', pyScript, '--run-dir', runDir]);
    assert.equal(compRes.status, 0, `compute py failed: ${compRes.stderr}`);

    const resultsPath = path.join(runDir, 'analysis-results.json');
    const resultsDoc = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
    assert.equal(resultsDoc.results['brand-a-mean'].value, 15000);
    assert.equal(resultsDoc.computation_trace.exit_code, 0);
    assert.equal(resultsDoc.computation_trace.input_snapshot_sha256, profile.snapshot.sha256);
    assert.match(resultsDoc.computation_trace.script_sha256, /^[a-f0-9]{64}$/);
    assert.match(resultsDoc.computation_trace.dataset_manifest_sha256, /^[a-f0-9]{64}$/);
    assert.match(resultsDoc.computation_trace.results_sha256, /^[a-f0-9]{64}$/);
    assert.ok(resultsDoc.computation_trace.executed_at);

    // Verify passes on untouched artifacts
    const verOk = await runQuanti(['compute', '--verify', '--run-dir', runDir]);
    assert.equal(verOk.status, 0, `verify should pass: ${verOk.stderr}`);

    // Manual tampering of a result value must be caught!
    const originalText = fs.readFileSync(resultsPath, 'utf8');
    const tampered = JSON.parse(originalText);
    tampered.results['brand-a-mean'].value = 99999;
    fs.writeFileSync(resultsPath, JSON.stringify(tampered, null, 2), 'utf8');
    const verTamper = await runQuanti(['compute', '--verify', '--run-dir', runDir]);
    assert.equal(verTamper.status, 1);
    assert.match(verTamper.stdout + verTamper.stderr, /results_hash_mismatch/i);

    // Restore results; now mutate the script -> script drift must be caught!
    fs.writeFileSync(resultsPath, originalText, 'utf8');
    assert.equal((await runQuanti(['compute', '--verify', '--run-dir', runDir])).status, 0);
    fs.appendFileSync(pyScript, '\n# unauthorized edit after execution\n', 'utf8');
    const verDrift = await runQuanti(['compute', '--verify', '--run-dir', runDir]);
    assert.equal(verDrift.status, 1);
    assert.match(verDrift.stdout + verDrift.stderr, /script_hash_mismatch/i);

    // 2. Node ESM script compute
    const nodeScript = path.join(runDir, 'work', 'compute.mjs');
    fs.writeFileSync(nodeScript, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'normalized-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map(l => JSON.parse(l));
const total = rows.reduce((a, r) => a + r.gmv, 0);
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'node-test-v1' },
  results: { 'total-gmv': { contract_id: 'gmv-sum', kind: 'scalar', value: total } }
}, null, 2));
`, 'utf8');
    const nodeOut = path.join(runDir, 'node-results.json');
    const nodeRes = await runQuanti(['compute', '--script', nodeScript, '--run-dir', runDir, '--out', nodeOut]);
    assert.equal(nodeRes.status, 0, `compute node failed: ${nodeRes.stderr}`);
    const nodeDoc = JSON.parse(fs.readFileSync(nodeOut, 'utf8'));
    assert.equal(nodeDoc.results['total-gmv'].value, 46000);
    assert.equal(nodeDoc.computation_trace.runtime, 'node');
    assert.equal((await runQuanti(['compute', '--verify', '--run-dir', runDir, '--out', nodeOut])).status, 0);

    // 3. Guardrails: reject overloaded `provenance` inside results and scalar `metric` override inside series
    const badProvScript = path.join(runDir, 'work', 'bad_prov.mjs');
    fs.writeFileSync(badProvScript, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'bad-v1' },
  results: { 'x': { contract_id: 'c1', kind: 'scalar', value: 10, provenance: 'source' } }
}));
`, 'utf8');
    const badProvRes = await runQuanti(['compute', '--script', badProvScript, '--run-dir', runDir, '--out', path.join(runDir, 'bad1.json')]);
    assert.notEqual(badProvRes.status, 0);

    const badSeriesScript = path.join(runDir, 'work', 'bad_series.mjs');
    fs.writeFileSync(badSeriesScript, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'bad-v2' },
  results: { 's': { contract_id: 'c1', kind: 'series', value: [{ label: 'A', value: 10, metric: 'hack' }] } }
}));
`, 'utf8');
    const badSeriesRes = await runQuanti(['compute', '--script', badSeriesScript, '--run-dir', runDir, '--out', path.join(runDir, 'bad2.json')]);
    assert.notEqual(badSeriesRes.status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 4B: all 5 reusable stats templates execute cleanly through quanti.mjs compute and pass --verify', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-slice4b-'));
  try {
    const csvPath = path.join(tmp, 'panel.csv');
    const rows = [
      'id,group,cohort,stage_idx,spend,impressions,clicks,orders,retained_d7,retained_d30',
      'u1,A,2026-01,1,100,1000,120,18,1,1',
      'u2,A,2026-01,1,120,1300,145,22,1,0',
      'u3,A,2026-01,2,150,1600,190,28,1,1',
      'u4,A,2026-02,2,180,1950,230,34,1,1',
      'u5,A,2026-02,3,500,5200,620,95,1,1',
      'u6,B,2026-01,1,90,950,80,9,0,0',
      'u7,B,2026-01,2,110,1150,95,11,1,0',
      'u8,B,2026-02,2,130,1350,110,14,0,0',
      'u9,B,2026-02,3,140,1450,125,16,1,1',
      'u10,B,2026-02,3,160,1680,140,19,1,0',
    ];
    fs.writeFileSync(csvPath, rows.join('\n') + '\n', 'utf8');
    const runDir = path.join(tmp, 'run');
    fs.mkdirSync(runDir, { recursive: true });
    assert.equal((await runQuanti(['inspect', csvPath, '--output', path.join(runDir, 'data-profile.json')])).status, 0);
    assert.equal((await runQuanti([
      'normalize', csvPath,
      '--output', path.join(runDir, 'normalized-dataset.jsonl'),
      '--manifest', path.join(runDir, 'dataset-manifest.json'),
      '--source-index', path.join(runDir, 'source-index.json'),
      '--provenance', 'source',
    ])).status, 0);

    const tplDir = path.join(ROOT, 'references', 'stats-templates');
    const cases = [
      ['distribution_iqr.py', ['--col', 'orders']],
      ['grouped_comparison.py', ['--group', 'group', '--metric', 'orders']],
      ['bootstrap_ci_hypothesis.py', ['--group', 'group', '--metric', 'orders', '--group-a', 'A', '--group-b', 'B', '--resamples', '200']],
      ['funnel_cohort.py', ['--stages', 'impressions,clicks,orders', '--cohort', 'cohort', '--retention-cols', 'retained_d7,retained_d30']],
      ['regression_diagnostics.py', ['--y', 'orders', '--x', 'spend,clicks']],
    ];
    for (const [tplName, extraArgs] of cases) {
      const scriptPath = path.join(tplDir, tplName);
      const outPath = path.join(runDir, `${tplName.replace('.py', '')}-results.json`);
      const res = await runQuanti(['compute', '--script', scriptPath, '--run-dir', runDir, '--out', outPath, '--', ...extraArgs]);
      assert.equal(res.status, 0, `template ${tplName} failed:\nstdout=${res.stdout}\nstderr=${res.stderr}`);
      const ver = await runQuanti(['compute', '--verify', '--run-dir', runDir, '--out', outPath]);
      assert.equal(ver.status, 0, `verify failed for ${tplName}:\n${ver.stdout}\n${ver.stderr}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 5: edge cases — zero-Python CSV/TSV/JSONL, boolean flag before positional, retired --scope rejection, full Excel E2E', async () => {
  // All subcommands --help exit 0
  for (const sub of ['check', 'render', 'visual-smoke']) {
    const r = await runQuanti([sub, '--help']);
    assert.equal(r.status, 0, `expected exit 0 for ${sub} --help`);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-slice5-'));
  try {
    // 1. Pure Node CSV/TSV/JSON/JSONL runs with ZERO Python dependency
    const tsvPath = path.join(tmp, 'sample.tsv');
    fs.writeFileSync(tsvPath, 'brand\tgmv\nA\t1.5万\nB\t2.5万\n', 'utf8');
    const jsonlPath = path.join(tmp, 'sample.jsonl');
    fs.writeFileSync(jsonlPath, '{"brand":"A","gmv":"1.5万"}\n{"brand":"B","gmv":"2.5万"}\n', 'utf8');
    const out1 = path.join(tmp, 'p1.json');
    const out2 = path.join(tmp, 'p2.json');
    // Also place boolean flag --json BEFORE positional argument!
    const noPyEnv = { ...process.env, QUANTI_PYTHON: '/nonexistent/python-binary' };
    const r1 = await runQuanti(['inspect', '--json', tsvPath, '--output', out1], { env: noPyEnv });
    assert.equal(r1.status, 0, `TSV inspect failed without Python: ${r1.stderr}`);
    const p1 = JSON.parse(r1.stdout);
    assert.equal(p1.row_count, 2);

    const r2 = await runQuanti(['inspect', jsonlPath, '--output', out2], { env: noPyEnv });
    assert.equal(r2.status, 0, `JSONL inspect failed without Python: ${r2.stderr}`);

    // 2. Retired --scope rejected clearly
    const badScope = await runQuanti(['normalize', tsvPath, '--output', path.join(tmp, 'x.jsonl'), '--provenance', 'source', '--scope', 'foo']);
    assert.equal(badScope.status, 2);
    assert.match(badScope.stderr, /--read-scope.*--gap-scope/);

    // 3. Full E2E: multi-sheet multi-header dirty Chinese .xlsx -> inspect -> normalize -> compute -> verify
    const xlsxPath = path.join(tmp, 'commercial.xlsx');
    const py = spawnSync('python3', ['-c', `
import openpyxl, datetime
wb = openpyxl.Workbook()
ws0 = wb.active
ws0.title = "目录"
ws0.append(["商业分析导出"])
ws = wb.create_sheet("品牌明细")
ws.append(["2026Q1 品牌商业表现"])
ws.append(["统计口径：全站公开笔记"])
ws.append(["date", "brand", "gmv", "ctr"])
ws.append([datetime.date(2026, 2, 1), "BrandA", "1.2万", "12.5%"])
ws.append([datetime.date(2026, 2, 2), "BrandA", "2.8万", "15.0%"])
ws.append([datetime.date(2026, 2, 3), "BrandB", "8千", "7.5%"])
ws.append([datetime.date(2026, 2, 4), "BrandB", "1.2万", "9.5%"])
wb.save(${JSON.stringify(xlsxPath)})
`], { encoding: 'utf8' });
    assert.equal(py.status, 0);

    const runDir = path.join(tmp, 'xlsx-run');
    fs.mkdirSync(runDir, { recursive: true });
    const profPath = path.join(runDir, 'data-profile.json');
    assert.equal((await runQuanti(['inspect', xlsxPath, '--sheet', '品牌明细', '--output', profPath, '--outcome', 'gmv', '--group', 'brand'])).status, 0);
    const prof = JSON.parse(fs.readFileSync(profPath, 'utf8'));
    assert.equal(prof.viability.status, 'ok');
    assert.equal(prof.header_row, 3);

    assert.equal((await runQuanti([
      'normalize', xlsxPath,
      '--sheet', '品牌明细',
      '--output', path.join(runDir, 'normalized-dataset.jsonl'),
      '--manifest', path.join(runDir, 'dataset-manifest.json'),
      '--source-index', path.join(runDir, 'source-index.json'),
      '--source-snapshot', prof.snapshot.sha256,
      '--provenance', 'source',
    ])).status, 0);

    const tpl = path.join(ROOT, 'references', 'stats-templates', 'grouped_comparison.py');
    const comp = await runQuanti(['compute', '--script', tpl, '--run-dir', runDir, '--', '--group', 'brand', '--metric', 'gmv']);
    assert.equal(comp.status, 0, `xlsx compute failed: ${comp.stderr}`);
    const resDoc = JSON.parse(fs.readFileSync(path.join(runDir, 'analysis-results.json'), 'utf8'));
    assert.equal(resDoc.results['top-vs-bottom-median-gap'].value, 10000);
    assert.equal((await runQuanti(['compute', '--verify', '--run-dir', runDir])).status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 6A (Wave 1 T-01): normalize unifies record_id primary key, mirrors row_id for compat, inherits clean upstream record_id, and isolates dirty duplicate record_id', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-t01-recid-'));
  try {
    // 1. Raw CSV without record_id -> deterministic record_id minted, row_id mirrored, manifest registers primary_key="record_id"
    const rawCsv = path.join(tmp, 'raw.csv');
    fs.writeFileSync(rawCsv, 'brand,gmv\nBrandA,1.2万\nBrandB,8千\n', 'utf8');
    const out1 = path.join(tmp, 'r1', 'analysis-dataset.jsonl');
    const manifest1 = path.join(tmp, 'r1', 'dataset-manifest.json');
    const res1 = await runQuanti([
      'normalize', rawCsv,
      '--output', out1,
      '--manifest', manifest1,
      '--provenance', 'source',
    ]);
    assert.equal(res1.status, 0, `raw normalize failed: ${res1.stderr}`);
    const rows1 = fs.readFileSync(out1, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(rows1.length, 2);
    for (const r of rows1) {
      assert.match(r.record_id, /^r_[a-f0-9]{16}$/, `generated record_id must match r_<16hex>, got ${r.record_id}`);
      assert.equal(r.row_id, r.record_id, 'row_id must mirror canonical record_id during Wave 1 compat');
    }
    assert.equal(new Set(rows1.map((r) => r.record_id)).size, 2);

    // Deterministic re-run emits identical record_ids
    const out1b = path.join(tmp, 'r1b', 'analysis-dataset.jsonl');
    assert.equal((await runQuanti(['normalize', rawCsv, '--output', out1b, '--provenance', 'source'])).status, 0);
    const rows1b = fs.readFileSync(out1b, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(rows1b.map((r) => r.record_id), rows1.map((r) => r.record_id));

    const m1 = JSON.parse(fs.readFileSync(manifest1, 'utf8'));
    assert.equal(m1.primary_key, 'record_id');
    assert.equal(m1.tables[0].primary_key, 'record_id');
    assert.equal(m1.tables[0].primary_key_source, 'generated');
    assert.equal(m1.tables[0].legacy_row_id_mirror, true);

    // 2. Upstream analysis-dataset JSONL with clean unique record_id (including numeric-looking string) -> inherited verbatim as string
    const upJsonl = path.join(tmp, 'upstream-analysis-dataset.jsonl');
    fs.writeFileSync(upJsonl, [
      JSON.stringify({ record_id: 'srcA__c001', brand: 'BrandA', gmv: '1.2万' }),
      JSON.stringify({ record_id: '20260301', brand: 'BrandB', gmv: '8千' }),
    ].join('\n') + '\n', 'utf8');
    const out2 = path.join(tmp, 'r2', 'analysis-dataset.jsonl');
    const manifest2 = path.join(tmp, 'r2', 'dataset-manifest.json');
    const res2 = await runQuanti([
      'normalize', upJsonl,
      '--output', out2,
      '--manifest', manifest2,
      '--provenance', 'source',
    ]);
    assert.equal(res2.status, 0, `upstream jsonl normalize failed: ${res2.stderr}`);
    const rows2 = fs.readFileSync(out2, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(rows2.map((r) => r.record_id), ['srcA__c001', '20260301']);
    assert.deepEqual(rows2.map((r) => r.row_id), ['srcA__c001', '20260301']);
    assert.equal(typeof rows2[1].record_id, 'string', 'numeric-looking record_id must stay string, never coerced');
    const m2 = JSON.parse(fs.readFileSync(manifest2, 'utf8'));
    assert.equal(m2.primary_key, 'record_id');
    assert.equal(m2.tables[0].primary_key, 'record_id');
    assert.equal(m2.tables[0].primary_key_source, 'inherited');
    assert.equal(m2.tables[0].legacy_row_id_mirror, true);

    // 3. Dirty CSV with duplicate record_id column -> isolated to source_record_id, system record_id minted cleanly, --entity-key record_id deduplicates via source_record_id
    const dirtyIdCsv = path.join(tmp, 'dirty_record_id.csv');
    fs.writeFileSync(dirtyIdCsv, 'record_id,brand,gmv\ndup-1,BrandA,100\ndup-1,BrandB,200\nu-3,BrandA,300\n', 'utf8');
    const out3 = path.join(tmp, 'r3', 'analysis-dataset.jsonl');
    const manifest3 = path.join(tmp, 'r3', 'dataset-manifest.json');
    const res3 = await runQuanti([
      'normalize', dirtyIdCsv,
      '--output', out3,
      '--manifest', manifest3,
      '--entity-key', 'record_id',
      '--dedup-policy', 'keep-first',
      '--provenance', 'source',
    ]);
    assert.equal(res3.status, 0, `dirty record_id normalize failed: ${res3.stderr}`);
    const rows3 = fs.readFileSync(out3, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(new Set(rows3.map((r) => r.record_id)).size, 3);
    for (const r of rows3) {
      assert.match(r.record_id, /^r_[a-f0-9]{16}$/);
      assert.equal(r.row_id, r.record_id);
    }
    assert.deepEqual(rows3.map((r) => r.source_record_id), ['dup-1', 'dup-1', 'u-3']);
    assert.equal(rows3.filter((r) => r.canonical_sample).length, 2);
    assert.equal(rows3.filter((r) => r.duplicate_entity).length, 2);
    const m3 = JSON.parse(fs.readFileSync(manifest3, 'utf8'));
    assert.equal(m3.tables[0].primary_key_source, 'generated');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 6B (Wave 1 T-01): normalize --inputs-config supports repaired_from dirty-data lineage without adding a 4th provenance enum and rejects invalid/excluded configurations', async () => {
  const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-t01-repaired-'));
  try {
    const rawDir = path.join(tmp, 'raw');
    const workDir = path.join(tmp, 'work');
    const runDir = path.join(tmp, 'run');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });

    const dirtyRaw = path.join(rawDir, 'untouched_dirty.tsv');
    const repairedCsv = path.join(workDir, 'repaired.csv');
    const repairScript = path.join(workDir, 'repair_export.py');
    const repairLog = path.join(workDir, 'repair-log.md');

    fs.writeFileSync(dirtyRaw, 'brand\tgmv\nBrandA\t1.2万\nbrand\tgmv\nBrandB\t8千\n', 'utf8');
    fs.writeFileSync(repairedCsv, 'brand,gmv\nBrandA,1.2万\nBrandB,8千\n', 'utf8');
    fs.writeFileSync(repairScript, '# deterministic repair script\nprint("repaired 1 duplicate header row")\n', 'utf8');
    fs.writeFileSync(repairLog, '# Repair Log\n\n- Dropped repeated stitched header at physical line 3.\n- Kept 2 logical rows intact.\n', 'utf8');

    const cfgPath = path.join(tmp, 'inputs-repaired.json');
    fs.writeFileSync(cfgPath, JSON.stringify([
      {
        path: 'work/repaired.csv',
        source_id: 'src-dirty-export',
        table_id: 'observations',
        observation_unit: 'record',
        kind: 'workbook',
        role: '原始脏导出表格（经确定性脚本修复重复表头）',
        provenance: 'source',
        coverage: 'full',
        repaired_from: {
          path: 'raw/untouched_dirty.tsv',
          script: 'work/repair_export.py',
          log: 'work/repair-log.md',
          summary: '移除拼接重复表头行并转为标准 UTF-8 CSV',
        },
      },
    ], null, 2), 'utf8');

    const outJsonl = path.join(runDir, 'analysis-dataset.jsonl');
    const manifestPath = path.join(runDir, 'dataset-manifest.json');
    const siPath = path.join(runDir, 'source-index.json');
    const res = await runQuanti([
      'normalize',
      '--inputs-config', cfgPath,
      '--output', outJsonl,
      '--manifest', manifestPath,
      '--source-index', siPath,
    ], { cwd: tmp });
    assert.equal(res.status, 0, `repaired_from normalize failed:\n${res.stderr}\n${res.stdout}`);

    // Normalized rows come from repaired.csv
    const rows = fs.readFileSync(outJsonl, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(rows.length, 2);
    assert.equal(rows[0].gmv, 12000);
    assert.equal(rows[1].gmv, 8000);

    // source-index.json locks untouched dirty original in origin with provenance="source" + raw SHA-256 (NEVER excluded, NO 4th enum)
    const siDoc = JSON.parse(fs.readFileSync(siPath, 'utf8'));
    assert.equal(siDoc.contract_version, 'source-index/4.0.0');
    const entry = siDoc.sources.find((s) => s.source_id === 'src-dirty-export');
    assert.ok(entry);
    assert.equal(entry.provenance, 'source');
    assert.equal(entry.coverage.status, 'full');
    const resolvedOrigin = fs.realpathSync(path.resolve(path.dirname(siPath), siDoc.source_root, entry.origin.path));
    assert.equal(resolvedOrigin, fs.realpathSync(dirtyRaw), 'origin.path MUST lock untouched dirty original file, not repaired working copy');
    assert.equal(entry.origin.sha256, sha256File(dirtyRaw), 'origin.sha256 MUST equal untouched dirty original SHA-256');
    assert.equal(entry.audit_layer.derived_from_sha256, sha256File(dirtyRaw));
    assert.equal(entry.audit_layer.snapshot_sha256, sha256File(repairedCsv), 'snapshot_sha256 must bind repaired working file');
    assert.equal(entry.audit_layer.anchor_marks, null, 'repaired_from MUST NOT cram JSON into audit_layer.anchor_marks');
    assert.match(entry.audit_layer.method, /repaired_from:\s*移除拼接重复表头行并转为标准 UTF-8 CSV/);

    assert.ok(Array.isArray(entry.audit_layer.artifacts), 'repaired_from MUST record artifacts in audit_layer.artifacts[]');
    const byRole = new Map(entry.audit_layer.artifacts.map((a) => [a.role, a]));
    assert.equal(byRole.get('repaired_working_file')?.sha256, sha256File(repairedCsv));
    assert.equal(byRole.get('repair_script')?.sha256, sha256File(repairScript));
    assert.equal(byRole.get('repair_log')?.sha256, sha256File(repairLog));
    assert.equal(byRole.get('repair_log')?.non_empty, true);
    assert.equal(entry.meta?.repaired_from?.summary, '移除拼接重复表头行并转为标准 UTF-8 CSV');
    const anchorKinds = new Set((entry.meta?.anchors ?? []).map((a) => a.kind));
    assert.ok(anchorKinds.has('repaired-working-file') && anchorKinds.has('repair-script') && anchorKinds.has('repair-log'));

    // Must pass unmodified planners-fact-check strict-files validation!
    const fcVal = await invokeFactCheck(['ledger', 'validate', siPath, '--strict-files']);
    assert.equal(fcVal.status, 0, `fact-check validate failed on repaired_from ledger:\n${fcVal.stdout}\n${fcVal.stderr}`);

    // dataset-manifest.json records repaired_from hashes cleanly
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.inputs[0].repaired_from.sha256, sha256File(dirtyRaw));
    assert.equal(manifest.inputs[0].repaired_from.script_sha256, sha256File(repairScript));
    assert.equal(manifest.inputs[0].repaired_from.log_sha256, sha256File(repairLog));

    // Negative cases rejected fail-fast by normalize:
    const badCases = [
      ['missing log field', [{ path: 'work/repaired.csv', source_id: 'b1', provenance: 'source', coverage: 'full', repaired_from: { path: 'raw/untouched_dirty.tsv', script: 'work/repair_export.py', summary: 'fix' } }]],
      ['missing repair script on disk', [{ path: 'work/repaired.csv', source_id: 'b2', provenance: 'source', coverage: 'full', repaired_from: { path: 'raw/untouched_dirty.tsv', script: 'work/missing.py', log: 'work/repair-log.md', summary: 'fix' } }]],
      ['missing raw original on disk', [{ path: 'work/repaired.csv', source_id: 'b3', provenance: 'source', coverage: 'full', repaired_from: { path: 'raw/missing_raw.tsv', script: 'work/repair_export.py', log: 'work/repair-log.md', summary: 'fix' } }]],
      ['in-place edit raw === working', [{ path: 'work/repaired.csv', source_id: 'b4', provenance: 'source', coverage: 'full', repaired_from: { path: 'work/repaired.csv', script: 'work/repair_export.py', log: 'work/repair-log.md', summary: 'fix' } }]],
      ['4th provenance enum rejected', [{ path: 'work/repaired.csv', source_id: 'b5', provenance: 'repaired_source', coverage: 'full', repaired_from: { path: 'raw/untouched_dirty.tsv', script: 'work/repair_export.py', log: 'work/repair-log.md', summary: 'fix' } }]],
      ['excluded coverage on repaired_from rejected', [{ path: 'work/repaired.csv', source_id: 'b6', provenance: 'source', coverage: 'excluded', reason: '脏文件', impact: '无', repaired_from: { path: 'raw/untouched_dirty.tsv', script: 'work/repair_export.py', log: 'work/repair-log.md', summary: 'fix' } }]],
      ['sibling excluded entry for same dirty raw rejected', [
        { path: 'work/repaired.csv', source_id: 'b7-clean', provenance: 'source', coverage: 'full', repaired_from: { path: 'raw/untouched_dirty.tsv', script: 'work/repair_export.py', log: 'work/repair-log.md', summary: 'fix' } },
        { path: 'raw/untouched_dirty.tsv', source_id: 'b7-raw-excl', provenance: 'source', coverage: 'excluded', reason: '已由修复版替代', impact: '无' },
      ]],
    ];
    for (const [label, cfg] of badCases) {
      const badCfg = path.join(tmp, `bad-${label.replace(/[^a-z0-9]/gi, '_')}.json`);
      fs.writeFileSync(badCfg, JSON.stringify(cfg, null, 2), 'utf8');
      const r = await runQuanti(['normalize', '--inputs-config', badCfg, '--output', path.join(tmp, 'bad-out', 'a.jsonl')], { cwd: tmp });
      assert.notEqual(r.status, 0, `expected failure for ${label}, but normalize succeeded:\n${r.stdout}`);
    }

    // Empty 0-byte repair-log.md also rejected
    const emptyLog = path.join(workDir, 'empty-log.md');
    fs.writeFileSync(emptyLog, '   \n', 'utf8');
    const emptyLogCfg = path.join(tmp, 'bad-empty-log.json');
    fs.writeFileSync(emptyLogCfg, JSON.stringify([{
      path: 'work/repaired.csv',
      source_id: 'b8',
      provenance: 'source',
      coverage: 'full',
      repaired_from: { path: 'raw/untouched_dirty.tsv', script: 'work/repair_export.py', log: 'work/empty-log.md', summary: 'fix' },
    }]), 'utf8');
    const rEmpty = await runQuanti(['normalize', '--inputs-config', emptyLogCfg, '--output', path.join(tmp, 'bad-out-empty', 'a.jsonl')], { cwd: tmp });
    assert.notEqual(rEmpty.status, 0, 'empty repair-log.md MUST be rejected');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 6C: normalize blocks realpathSync in-place overwrite of active inputs/symlinks and emits analysis-dataset.jsonl by default in single-table dir mode (+ --out-dataset)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-overwrite-guard-'));
  try {
    const dataDir = path.join(tmp, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const inJsonl = path.join(dataDir, 'input.jsonl');
    const origContent = '{"brand":"BrandA","gmv":1200}\n{"brand":"BrandB","gmv":800}\n';
    fs.writeFileSync(inJsonl, origContent, 'utf8');

    // 1. Direct in-place overwrite MUST fail and leave input file byte-identical
    const rDirect = await runQuanti(['normalize', inJsonl, '--output', inJsonl, '--provenance', 'source']);
    assert.notEqual(rDirect.status, 0, 'direct in-place overwrite MUST be rejected');
    assert.match(rDirect.stderr, /原地覆写|不可变|overwrite/i);
    assert.equal(fs.readFileSync(inJsonl, 'utf8'), origContent, 'input file must stay untouched after rejected overwrite');

    // 2. File symlink in-place overwrite MUST fail via realpathSync
    const fileSym = path.join(tmp, 'alias.jsonl');
    fs.symlinkSync(inJsonl, fileSym);
    const rFileSym = await runQuanti(['normalize', inJsonl, '--output', fileSym, '--provenance', 'source']);
    assert.notEqual(rFileSym.status, 0, 'symlinked file overwrite MUST be rejected via realpathSync');
    assert.equal(fs.readFileSync(inJsonl, 'utf8'), origContent);

    // 3. Directory symlink in-place overwrite MUST fail via realpathSync
    const dirSym = path.join(tmp, 'data-link');
    fs.symlinkSync(dataDir, dirSym);
    const rDirSym = await runQuanti(['normalize', inJsonl, '--output', path.join(dirSym, 'input.jsonl'), '--provenance', 'source']);
    assert.notEqual(rDirSym.status, 0, 'symlinked dir overwrite MUST be rejected via realpathSync');
    assert.equal(fs.readFileSync(inJsonl, 'utf8'), origContent);

    // 4. Directory output mode with default single table emits analysis-dataset.jsonl
    const dirOutDefault = path.join(tmp, 'run-default-dir');
    const rDefaultDir = await runQuanti(['normalize', inJsonl, '--output', dirOutDefault, '--provenance', 'source']);
    assert.equal(rDefaultDir.status, 0, `single-table dir mode failed:\n${rDefaultDir.stderr}\n${rDefaultDir.stdout}`);
    assert.equal(fs.existsSync(path.join(dirOutDefault, 'analysis-dataset.jsonl')), true, 'default single-table dir output must emit analysis-dataset.jsonl');
    const outDefaultJson = JSON.parse(rDefaultDir.stdout);
    assert.equal(outDefaultJson.tables[0].path, 'analysis-dataset.jsonl');

    // 5. Directory output mode with explicit custom --table-id preserves normalized-<table_id>.jsonl backward compat
    const dirOutCustom = path.join(tmp, 'run-custom-table');
    const rCustomDir = await runQuanti(['normalize', inJsonl, '--output', dirOutCustom, '--table-id', 'orders', '--provenance', 'source']);
    assert.equal(rCustomDir.status, 0, `custom table-id dir mode failed:\n${rCustomDir.stderr}\n${rCustomDir.stdout}`);
    assert.equal(fs.existsSync(path.join(dirOutCustom, 'normalized-orders.jsonl')), true, 'explicit --table-id dir output must emit normalized-orders.jsonl');

    // 6. Explicit --out-dataset alias works cleanly & --help documents analysis-dataset.jsonl and --out-dataset
    const outDatasetPath = path.join(tmp, 'run-alias', 'analysis-dataset.jsonl');
    const rAlias = await runQuanti(['normalize', inJsonl, '--out-dataset', outDatasetPath, '--provenance', 'source']);
    assert.equal(rAlias.status, 0, `--out-dataset alias failed:\n${rAlias.stderr}\n${rAlias.stdout}`);
    assert.equal(fs.existsSync(outDatasetPath), true);

    const helpRes = await runQuanti(['normalize', '--help']);
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /--out-dataset/, 'normalize --help must document --out-dataset');
    assert.match(helpRes.stdout, /analysis-dataset\.jsonl/, 'normalize --help must document analysis-dataset.jsonl');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
