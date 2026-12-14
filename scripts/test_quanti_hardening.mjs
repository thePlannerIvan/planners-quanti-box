#!/usr/bin/env node
/**
 * Ticket #03 hardening tests for planners-quanti-box:
 * - Slice 1: CSV inch quotes & CR-only line endings, numeric (".5", "1.5e6", "(¥-100)"),
 *            ISO timezone offset preservation/conversion, schema NaN/Infinity rejection,
 *            and user-supplied row_id column isolation.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runQuantiCli } from './quanti.mjs';
import { CliExit } from './lib/cli-args.mjs';
import { invokeFactCheck } from './lib/fact-check-client.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const QUANTI_CLI = path.join(ROOT, 'scripts', 'quanti.mjs');

async function runQuanti(args, options = {}) {
  if (options.env && options.env !== process.env) {
    return spawnSync(process.execPath, [QUANTI_CLI, ...args], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      ...options,
    });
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

test('Slice 1A: CSV handles unquoted interior inch quotes (15" MacBook) and CR-only \\r line endings', async () => {
  const { parseDelimited, parseDelimitedRaw, loadTable } = await import('./lib/data.mjs');

  // 1. Unquoted interior inch quotes must NOT enter quoted mode and swallow next row
  const inchCsv = [
    'id,product,price',
    '1,15" MacBook Pro,14999',
    '2,27" Studio Display,11499',
    '3,"13"" MacBook Air, M3",8999',
  ].join('\n') + '\n';
  const inchRows = parseDelimited(inchCsv);
  assert.equal(inchRows.length, 3, `expected 3 rows, got ${inchRows.length}: ${JSON.stringify(inchRows)}`);
  assert.equal(inchRows[0].product, '15" MacBook Pro');
  assert.equal(inchRows[0].price, '14999');
  assert.equal(inchRows[1].product, '27" Studio Display');
  assert.equal(inchRows[1].price, '11499');
  assert.equal(inchRows[2].product, '13" MacBook Air, M3');
  assert.equal(inchRows[2].price, '8999');

  // 2. Classic CR-only (\r) line endings must NOT collapse to 0 rows
  const crCsv = 'id,name,amount\r1,Alpha,100\r2,Beta,200\r3,Gamma,300\r';
  const crRaw = parseDelimitedRaw(crCsv);
  assert.equal(crRaw.length, 4, `expected 4 raw rows for CR-only CSV, got ${crRaw.length}`);
  const crRows = parseDelimited(crCsv);
  assert.equal(crRows.length, 3, `expected 3 data rows for CR-only CSV, got ${crRows.length}`);
  assert.deepEqual(crRows.map((r) => r.name), ['Alpha', 'Beta', 'Gamma']);

  // 3. CRLF (\r\n) and quoted embedded \r / \n still work cleanly
  const mixedCsv = 'id,note\r\n1,"line1\r\nline2"\r\n2,"a\rb"\r\n';
  const mixedRows = parseDelimited(mixedCsv);
  assert.equal(mixedRows.length, 2);
  assert.equal(mixedRows[0].note, 'line1\r\nline2');
  assert.equal(mixedRows[1].note, 'a\rb');

  // 4. CR-only JSONL through loadTable
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-cr-jsonl-'));
  try {
    const jsonlPath = path.join(tmp, 'cr.jsonl');
    fs.writeFileSync(jsonlPath, '{"id":1,"v":10}\r{"id":2,"v":20}\r', 'utf8');
    const tbl = loadTable(jsonlPath);
    assert.equal(tbl.rows.length, 2);
    assert.equal(tbl.rows[1].v, 20);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 1B: parseNumericValue supports leading decimals (.5), scientific notation (1.5e6), and prevents double-negation on (¥-100)', async () => {
  const { parseNumericValue } = await import('./lib/data.mjs');

  // Leading decimals
  assert.equal(parseNumericValue('.5')?.value, 0.5);
  assert.equal(parseNumericValue('-.5')?.value, -0.5);
  assert.equal(parseNumericValue('+.25')?.value, 0.25);
  assert.equal(parseNumericValue('¥.5万')?.value, 5000);
  const pctLead = parseNumericValue('.25%');
  assert.equal(pctLead?.scale, 'percent');
  assert.ok(Math.abs(pctLead.percent_value - 0.25) < 1e-12);
  assert.ok(Math.abs(pctLead.fraction_value - 0.0025) < 1e-12);

  // Scientific notation
  assert.equal(parseNumericValue('1.5e6')?.value, 1500000);
  assert.equal(parseNumericValue('1.5E-3')?.value, 0.0015);
  assert.equal(parseNumericValue('-2.5e+4')?.value, -25000);
  assert.equal(parseNumericValue('.5e3')?.value, 500);
  assert.equal(parseNumericValue('1e999'), null); // overflow -> non-finite -> null

  // Double negation bug: "(¥-100)" and "(-100)" MUST be -100, NEVER +100!
  assert.equal(parseNumericValue('(¥-100)')?.value, -100);
  assert.equal(parseNumericValue('(¥-100)')?.currency, 'CNY');
  assert.equal(parseNumericValue('(-100)')?.value, -100);
  assert.equal(parseNumericValue('(-¥1.2万)')?.value, -12000);
  assert.equal(parseNumericValue('(¥500)')?.value, -500);
  assert.equal(parseNumericValue('-¥-100'), null); // malformed duplicate minus outside parens
});

test('Slice 1C: parseDateValue preserves & normalizes ISO timezone offsets (+08:00, -05:00, Z) without shifting epoch by 8 hours', async () => {
  const { parseDateValue } = await import('./lib/data.mjs');

  const bj = parseDateValue('2026-03-01T08:30:00+08:00');
  const utc = parseDateValue('2026-03-01T00:30:00Z');
  const bjCompact = parseDateValue('2026-03-01T08:30:00+0800');
  const ny = parseDateValue('2026-03-01T20:00:00-05:00');

  assert.ok(bj && utc && bjCompact && ny, 'all valid ISO timestamps must parse');
  assert.equal(bj.timestamp_ms, Date.parse('2026-03-01T08:30:00+08:00'));
  assert.equal(bj.timestamp_ms, utc.timestamp_ms, 'Beijing 08:30+08:00 must equal UTC 00:30Z');
  assert.equal(bjCompact.timestamp_ms, utc.timestamp_ms, '+0800 must equal +08:00');
  assert.equal(bj.iso, '2026-03-01T08:30:00+08:00', 'iso must preserve +08:00 offset');
  assert.equal(bjCompact.iso, '2026-03-01T08:30:00+08:00', 'iso must normalize +0800 to +08:00');
  assert.equal(utc.iso, '2026-03-01T00:30:00Z', 'iso must preserve Z');
  assert.equal(ny.timestamp_ms, Date.parse('2026-03-01T20:00:00-05:00'));
  assert.equal(ny.iso, '2026-03-01T20:00:00-05:00');
  assert.equal(Date.parse(ny.iso), ny.timestamp_ms);

  // Invalid timezone offsets rejected
  assert.equal(parseDateValue('2026-03-01T08:30:00+25:00'), null);
  assert.equal(parseDateValue('2026-03-01T08:30:00+08:99'), null);

  // Naive datetime still parses cleanly without fabricating a timezone
  const naive = parseDateValue('2026-03-01 08:30:00');
  assert.equal(naive?.iso, '2026-03-01T08:30:00');
});

test('Slice 1D: schema.mjs type="number" rejects NaN, Infinity, and -Infinity', async () => {
  const { validateAgainstSchema } = await import('./lib/schema.mjs');
  const numSchema = {
    type: 'object',
    required: ['x'],
    properties: {
      x: { type: 'number', minimum: 0 },
    },
  };
  validateAgainstSchema({ x: 42.5 }, numSchema, 'ok');
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => validateAgainstSchema({ x: bad }, numSchema, 'bad'),
      /Contract validation failed/,
      `schema type="number" MUST reject ${String(bad)}`,
    );
  }
  const unionSchema = { type: ['number', 'string'] };
  assert.throws(() => validateAgainstSchema(Number.NaN, unionSchema, 'union-nan'), /Contract validation failed/);
  assert.throws(() => validateAgainstSchema(Number.POSITIVE_INFINITY, unionSchema, 'union-inf'), /Contract validation failed/);
});

test('Slice 1E: normalize isolates user-supplied row_id column without overwriting system primary key row_id', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-rowid-col-'));
  try {
    const csvPath = path.join(tmp, 'user_rowid.csv');
    fs.writeFileSync(csvPath, [
      'row_id,brand,gmv',
      'dup-1,BrandA,100',
      'dup-1,BrandB,200',
      'u-3,BrandA,300',
    ].join('\n') + '\n', 'utf8');

    const outJsonl = path.join(tmp, 'run', 'normalized.jsonl');
    const manifestPath = path.join(tmp, 'run', 'dataset-manifest.json');
    const idxPath = path.join(tmp, 'run', 'source-index.json');
    // Note: pass provenance 'source' (or test fails until 3.0.0 slice too; let's check user row_id isolation directly via normalize once 3.0.0 is wired or check error!)
    // Use --provenance source (3.0.0)
    const res = await runQuanti([
      'normalize', csvPath,
      '--output', outJsonl,
      '--manifest', manifestPath,
      '--source-index', idxPath,
      '--provenance', 'source',
    ]);
    assert.equal(res.status, 0, `normalize failed: ${res.stderr}\n${res.stdout}`);

    const rows = fs.readFileSync(outJsonl, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(rows.length, 3);
    // System row_id MUST remain unique r_<16hex> strings, NEVER overwritten by 'dup-1'!
    const sysIds = rows.map((r) => r.row_id);
    assert.equal(new Set(sysIds).size, 3, `system row_id must be unique, got ${JSON.stringify(sysIds)}`);
    for (const id of sysIds) {
      assert.match(id, /^r_[a-f0-9]{16}$/, `system row_id must match r_<16hex>, got ${id}`);
    }
    // User row_id column MUST be preserved under isolated column source_row_id
    assert.deepEqual(rows.map((r) => r.source_row_id), ['dup-1', 'dup-1', 'u-3']);

    // Dedup on --entity-key row_id still deduplicates by user's isolated source_row_id while protecting system row_id!
    const dedupOut = path.join(tmp, 'run-dedup', 'normalized.jsonl');
    const dedupRes = await runQuanti([
      'normalize', csvPath,
      '--output', dedupOut,
      '--entity-key', 'row_id',
      '--dedup-policy', 'keep-first',
      '--provenance', 'source',
    ]);
    assert.equal(dedupRes.status, 0, `normalize --entity-key row_id failed: ${dedupRes.stderr}`);
    const dedupRows = fs.readFileSync(dedupOut, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(new Set(dedupRows.map((r) => r.row_id)).size, 3, 'system row_id remains unique');
    assert.equal(dedupRows.filter((r) => r.canonical_sample).length, 2, 'dup-1 duplicate should be tagged non-canonical');
    assert.equal(dedupRows.filter((r) => r.duplicate_entity).length, 2, 'both dup-1 rows tagged duplicate_entity');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 2A: compute deletes pre-existing analysis-results.json before running so a no-op script CANNOT re-stamp stale results', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-noop-stamp-'));
  try {
    const runDir = path.join(tmp, 'run');
    fs.mkdirSync(path.join(runDir, 'work'), { recursive: true });
    const snapSha = 'b'.repeat(64);
    fs.writeFileSync(path.join(runDir, 'data-profile.json'), JSON.stringify({
      schema_version: '2.0',
      input: 'raw.csv',
      snapshot: { sha256: snapSha, bytes: 32 },
      row_count: 2,
      column_count: 1,
      columns: [{ name: 'v', non_null: 2, missing: 0, inferred_type: 'number' }],
    }, null, 2));

    // Seed a valid real computation first
    const realScript = path.join(runDir, 'work', 'real.mjs');
    fs.writeFileSync(realScript, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'real-v1' },
  results: { total: { contract_id: 'c-total', kind: 'scalar', value: 42 } }
}));
`, 'utf8');
    const first = await runQuanti(['compute', '--script', realScript, '--run-dir', runDir]);
    assert.equal(first.status, 0, `initial compute failed: ${first.stderr}`);

    // Now run a completely empty / no-op script that exits 0 without writing anything!
    const noopScript = path.join(runDir, 'work', 'noop.mjs');
    fs.writeFileSync(noopScript, '// intentionally writes nothing\n', 'utf8');
    const second = await runQuanti(['compute', '--script', noopScript, '--run-dir', runDir]);
    assert.notEqual(second.status, 0, 'no-op script MUST fail instead of re-stamping stale analysis-results.json');
    assert.match(second.stderr + second.stdout, /未写出结果文件|stdout 无 JSON/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 2B: compute --verify records and checks plan_sha256 so editing plan.json invalidates stale analysis-results.json', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-plan-sha-'));
  try {
    const runDir = path.join(tmp, 'run');
    fs.mkdirSync(path.join(runDir, 'work'), { recursive: true });
    const snapSha = 'c'.repeat(64);
    fs.writeFileSync(path.join(runDir, 'data-profile.json'), JSON.stringify({
      schema_version: '2.0',
      input: 'raw.csv',
      snapshot: { sha256: snapSha, bytes: 32 },
      row_count: 2,
      column_count: 1,
      columns: [{ name: 'v', non_null: 2, missing: 0, inferred_type: 'number' }],
    }, null, 2));
    const planPath = path.join(runDir, 'plan.json');
    fs.writeFileSync(planPath, JSON.stringify({
      schema_version: '1.0',
      context_id: 'plan-drift-test',
      tier: 'quick',
      decision_question: 'Original question?',
    }, null, 2));

    const calcScript = path.join(runDir, 'work', 'calc.mjs');
    fs.writeFileSync(calcScript, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'calc-v1' },
  results: { total: { contract_id: 'c-total', kind: 'scalar', value: 100 } }
}));
`, 'utf8');
    assert.equal((await runQuanti(['compute', '--script', calcScript, '--run-dir', runDir])).status, 0);
    assert.equal((await runQuanti(['compute', '--verify', '--run-dir', runDir])).status, 0);

    // Mutate plan.json -> compute --verify MUST detect plan_hash_mismatch!
    fs.writeFileSync(planPath, JSON.stringify({
      schema_version: '1.0',
      context_id: 'plan-drift-test',
      tier: 'quick',
      decision_question: 'Mutated question after compute!',
    }, null, 2));
    const ver = await runQuanti(['compute', '--verify', '--run-dir', runDir]);
    assert.equal(ver.status, 1, 'editing plan.json MUST fail compute --verify');
    const verJson = JSON.parse(ver.stdout);
    assert.ok(
      verJson.errors.some((e) => e.code === 'plan_hash_mismatch'),
      `expected plan_hash_mismatch, got ${JSON.stringify(verJson.errors)}`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 3A: report-assembly.mjs single-pass replacement prevents {{WATERMARK}}/{{FOO}} injection or crash from user content', async () => {
  const { CANONICAL_WATERMARK, assembleReport } = await import('./lib/report-assembly.mjs');
  const frame = '<!doctype html><html><head><title>{{TITLE}}</title><style>@media print{}{{REPORT_STYLE}}</style></head><body><header>{{WATERMARK}}</header><main>{{REPORT_CONTENT}}</main></body></html>';

  // User data containing {{WATERMARK}} and {{FOO}} MUST NOT be substituted or crash compilation
  const res = assembleReport({
    frameHtml: frame,
    contentHtml: '<p>Verbatim data: {{WATERMARK}} and {{FOO}} and {{REPORT_CONTENT}}</p>',
    placeholders: { TITLE: 'Title with {{WATERMARK}} & {{FOO}}' },
  });
  assert.equal(res.valid, true, `assembleReport should succeed on user {{...}} text, got: ${JSON.stringify(res)}`);
  assert.ok(res.html.includes(`<header>${CANONICAL_WATERMARK}</header>`), 'shell {{WATERMARK}} slot must be filled');
  assert.ok(
    res.html.includes('<p>Verbatim data: {{WATERMARK}} and {{FOO}} and {{REPORT_CONTENT}}</p>'),
    'contentHtml {{WATERMARK}}/{{FOO}}/{{REPORT_CONTENT}} MUST remain untouched (zero injection!)',
  );
  assert.ok(
    res.html.includes('<title>Title with {{WATERMARK}} & {{FOO}}</title>'),
    'placeholder values containing {{...}} MUST NOT be re-expanded',
  );

  // Unresolved slot in frameHtml itself MUST still fail!
  const badFrame = assembleReport({
    frameHtml: frame.replace('</body>', '{{MISSING_SLOT}}</body>'),
    contentHtml: '<p>Safe content</p>',
    placeholders: { TITLE: 'Safe' },
  });
  assert.equal(badFrame.valid, false);
  assert.equal(badFrame.error, 'unresolved_placeholders');
  assert.deepEqual(badFrame.unresolved, ['{{MISSING_SLOT}}']);

  // Fallback watermark when shell has NO {{WATERMARK}} slot MUST NOT replace {{WATERMARK}} inside contentHtml!
  const noSlotFrame = '<!doctype html><html><head><style>@media print{}</style></head><body><main>{{REPORT_CONTENT}}</main></body></html>';
  const noSlotRes = assembleReport({
    frameHtml: noSlotFrame,
    contentHtml: '<p>Literal token {{WATERMARK}} and {{BAR}}</p>',
  });
  assert.equal(noSlotRes.valid, true, `no-slot frame with user {{...}} should succeed, got ${JSON.stringify(noSlotRes)}`);
  assert.ok(noSlotRes.html.includes('<p>Literal token {{WATERMARK}} and {{BAR}}</p>'), 'fallback watermark must NOT overwrite {{WATERMARK}} inside contentHtml');
  assert.ok(noSlotRes.html.includes(CANONICAL_WATERMARK), 'fallback watermark div must still be appended');
});

function scaffoldMinimalQuickReportRun(runDir, { mutateSpec } = {}) {
  const fx = (n) => path.join(ROOT, 'evals', 'fixtures', n);
  fs.mkdirSync(runDir, { recursive: true });
  const smokeResults = JSON.parse(fs.readFileSync(fx('smoke-analysis-results.json'), 'utf8'));
  fs.writeFileSync(path.join(runDir, 'data-profile.json'), JSON.stringify({
    schema_version: '2.0',
    input: 'fixture',
    snapshot: { sha256: smokeResults.input.data_snapshot_sha256, bytes: 0 },
    row_count: 8,
    column_count: 2,
    columns: [{ name: 'channel', non_null: 8, missing: 0, inferred_type: 'string' }],
  }, null, 2));
  fs.copyFileSync(fx('smoke-plan.json'), path.join(runDir, 'plan.json'));
  fs.copyFileSync(fx('smoke-analysis-results.json'), path.join(runDir, 'analysis-results.json'));
  const spec = JSON.parse(fs.readFileSync(fx('smoke-report-spec.json'), 'utf8'));
  if (mutateSpec) mutateSpec(spec);
  fs.writeFileSync(path.join(runDir, 'report-spec.json'), JSON.stringify(spec, null, 2));
}

test('Slice 3B: render + check --stage final succeed cleanly when report-spec contains literal {{WATERMARK}} and {{FOO}}', async () => {
  const { CANONICAL_WATERMARK } = await import('./lib/report-assembly.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-brace-e2e-'));
  try {
    const runDir = path.join(tmp, 'run');
    scaffoldMinimalQuickReportRun(runDir, {
      mutateSpec: (s) => {
        s.title = '含字面 {{FOO}} 与 {{WATERMARK}} 的渠道报告';
        s.facts[0].text = `${s.facts[0].text}（原始备注含 {{WATERMARK}} 与 {{FOO}}）`;
      },
    });
    const ren = await runQuanti(['render', runDir]);
    assert.equal(ren.status, 0, `render failed on {{FOO}}/{{WATERMARK}} spec:\n${ren.stdout}\n${ren.stderr}`);
    const html = fs.readFileSync(path.join(runDir, 'analysis-report.html'), 'utf8');
    const md = fs.readFileSync(path.join(runDir, 'analysis-report.md'), 'utf8');
    // Watermark must appear ONLY once in topbar, NOT injected into fact prose!
    const wmOccurrences = html.split(CANONICAL_WATERMARK).length - 1;
    assert.equal(wmOccurrences, 1, `watermark must NOT be injected into user prose; occurrences=${wmOccurrences}`);
    assert.ok(md.includes('原始备注含 {{WATERMARK}} 与 {{FOO}}'), 'Markdown must preserve literal {{WATERMARK}} and {{FOO}}');

    const fin = await runQuanti(['check', runDir, '--stage', 'final', '--json']);
    assert.equal(fin.status, 0, `check --stage final failed:\n${fin.stdout}\n${fin.stderr}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 3C: deterministic render & byte-exact/SHA-256 HTML delivery gate blocks hand-editing KPI, title, or prose in analysis-report.html', async () => {
  const crypto = await import('node:crypto');
  const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-html-gate-'));
  try {
    const runDir = path.join(tmp, 'run');
    scaffoldMinimalQuickReportRun(runDir);

    assert.equal((await runQuanti(['render', runDir])).status, 0);
    const htmlPath = path.join(runDir, 'analysis-report.html');
    const mdPath = path.join(runDir, 'analysis-report.md');
    const html1 = fs.readFileSync(htmlPath, 'utf8');
    const md1 = fs.readFileSync(mdPath, 'utf8');

    // Re-rendering without changes MUST produce 100% byte-identical HTML and Markdown
    assert.equal((await runQuanti(['render', runDir])).status, 0);
    assert.equal(sha(fs.readFileSync(htmlPath)), sha(html1), 'analysis-report.html must be byte-deterministic across renders');
    assert.equal(sha(fs.readFileSync(mdPath)), sha(md1), 'analysis-report.md must be byte-deterministic across renders');
    assert.equal((await runQuanti(['check', runDir, '--stage', 'final'])).status, 0);

    // 1. Hand-edit a KPI value inside HTML (without touching <meta> fingerprints or chart hashes!)
    const kpiEdited = html1.replace('>95篇<', '>999篇<');
    assert.notEqual(kpiEdited, html1, 'fixture HTML must contain >95篇<');
    fs.writeFileSync(htmlPath, kpiEdited, 'utf8');
    const resKpi = await runQuanti(['check', runDir, '--stage', 'final', '--json']);
    assert.equal(resKpi.status, 1, 'hand-editing KPI in analysis-report.html MUST fail final check');
    assert.ok(
      JSON.parse(resKpi.stdout).errors.some((e) => e.code === 'html_sync_mismatch'),
      `expected html_sync_mismatch on KPI edit, got ${resKpi.stdout}`,
    );

    // 2. Hand-edit H1 title inside HTML
    const h1Edited = html1.replace(/<h1>([^<]+)<\/h1>/, '<h1>手工热改后的标题</h1>');
    assert.notEqual(h1Edited, html1);
    fs.writeFileSync(htmlPath, h1Edited, 'utf8');
    const resH1 = await runQuanti(['check', runDir, '--stage', 'final', '--json']);
    assert.equal(resH1.status, 1, 'hand-editing H1 title in analysis-report.html MUST fail final check');
    assert.ok(JSON.parse(resH1.stdout).errors.some((e) => e.code === 'html_sync_mismatch'));

    // 3. Hand-edit prose text inside HTML
    const proseEdited = html1.replace('规模与效率需分开', '手工偷改的一句话');
    assert.notEqual(proseEdited, html1);
    fs.writeFileSync(htmlPath, proseEdited, 'utf8');
    const resProse = await runQuanti(['check', runDir, '--stage', 'final', '--json']);
    assert.equal(resProse.status, 1, 'hand-editing prose in analysis-report.html MUST fail final check');
    assert.ok(JSON.parse(resProse.stdout).errors.some((e) => e.code === 'html_sync_mismatch'));

    // Restoring untouched HTML passes again
    fs.writeFileSync(htmlPath, html1, 'utf8');
    assert.equal((await runQuanti(['check', runDir, '--stage', 'final'])).status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/**
 * Helper: build a real source-index/4.0.0 Quali verified run directory using planners-fact-check CLI,
 * writing normalized-corpus.jsonl with `raw_meta` (matching planners-quali-box/scripts/lib/ingest-core.mjs:639).
 */
async function buildSyntheticQualiV3Run(baseDir, {
  sources = [{ id: 'nps-raw', provenance: 'source', coverage: 'full' }],
  derivedFromSources = null,
  verifiedProvenance = 'verified_derived',
  includeLegacyExtra = false,
} = {}) {
  const runFc = async (args, stdin) => {
    const r = await invokeFactCheck(args, { cwd: baseDir, stdin });
    assert.equal(r.status, 0, `fact-check ${args.join(' ')} failed: ${r.stderr}\n${r.stdout}`);
    return r.stdout;
  };

  const rawDir = path.join(baseDir, 'raw');
  const runDir = path.join(baseDir, 'quali-run');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });

  const corpusRecords = [
    {
      record_id: 'nps-raw__r1',
      source_id: 'nps-raw',
      dataset_id: 'nps-raw',
      locator: 'r1',
      actor_identity: '用户甲',
      identity_status: 'verified',
      evidence_role: 'survey_open_ended',
      parent_id: null,
      thread_id: 'th-1',
      timestamp: '2026-03-01',
      engagement: 120,
      group: '贬损者',
      text: '自动续费前没有提醒，但同步功能稳定',
      context: 'NPS-Q2 | 贬损者',
      raw_meta: {
        id: 'r1',
        nps_score: '2',
        order_amount: '1.2万',
        region: '华东',
        tier: 'VIP',
      },
      ...(includeLegacyExtra ? { extra: { legacy_tag: 'from-extra' } } : {}),
    },
    {
      record_id: 'nps-raw__r2',
      source_id: 'nps-raw',
      dataset_id: 'nps-raw',
      locator: 'r2',
      actor_identity: '用户乙',
      identity_status: 'verified',
      evidence_role: 'survey_open_ended',
      parent_id: null,
      thread_id: 'th-2',
      timestamp: '2026-03-02',
      engagement: 45,
      group: '推荐者',
      text: '年付前两天收到了短信提醒非常清楚',
      context: 'NPS-Q2 | 推荐者',
      raw_meta: {
        id: 'r2',
        nps_score: '9',
        order_amount: '8千',
        region: '华南',
        tier: 'Standard',
      },
      ...(includeLegacyExtra ? { extra: { legacy_tag: 'from-extra-2' } } : {}),
    },
  ];
  const normCorpusPath = path.join(runDir, 'normalized-corpus.jsonl');
  fs.writeFileSync(normCorpusPath, corpusRecords.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

  // coded-corpus.jsonl intentionally omits nps_score, order_amount, region, tier — they MUST come from raw_meta!
  const codedPath = path.join(runDir, 'coded-corpus.jsonl');
  fs.writeFileSync(codedPath, [
    JSON.stringify({ record_id: 'nps-raw__r1', primary_code: 'billing_alert', codes: ['billing_alert', 'core_value'] }),
    JSON.stringify({ record_id: 'nps-raw__r2', primary_code: 'billing_alert', codes: ['billing_alert'] }),
  ].join('\n') + '\n', 'utf8');

  const evEntries = [
    {
      evidence_id: 'ev-01',
      record_id: 'nps-raw__r1',
      source_id: sources[0].id,
      dataset_id: sources[0].id,
      locator: 'r1',
      actor_identity: '用户甲',
      identity_status: 'verified',
      evidence_role: 'survey_open_ended',
      handle: 'E01',
      text: '自动续费前没有提醒，但同步功能稳定',
      context: 'NPS-Q2 | 贬损者',
    },
  ];
  if (sources.length > 1) {
    evEntries.push({
      evidence_id: 'ev-02',
      record_id: 'sum__s1',
      source_id: sources[1].id,
      dataset_id: sources[1].id,
      locator: 's1',
      actor_identity: '二手周报',
      identity_status: 'inferred',
      evidence_role: 'secondary_summary',
      handle: 'S01',
      text: '内部摘要转述',
      context: '摘要',
    });
  }
  fs.writeFileSync(path.join(runDir, 'evidence-index.json'), JSON.stringify({
    schema_version: '2.0',
    entries: evEntries,
  }, null, 2));
  fs.writeFileSync(path.join(runDir, 'report.md'), '# Quali Report\n\nDemo report.\n', 'utf8');

  const siPath = path.join(runDir, 'source-index.json');
  await runFc(['ledger', 'init', siPath, '--source-root', '..']);

  const batchItems = sources.map((src) => {
    const csvFile = path.join(rawDir, `${src.id}.csv`);
    fs.writeFileSync(csvFile, 'id,body\nr1,sample\n', 'utf8');
    const isSkipped = src.coverage === 'excluded' || src.coverage === 'unread';
    return {
      source_id: src.id,
      origin: { path: `raw/${src.id}.csv` },
      provenance: src.provenance,
      coverage: {
        status: src.coverage ?? 'full',
        read_scope: null,
        reason: isSkipped ? '已排除' : null,
        impact_if_incomplete: isSkipped ? '不影响分析' : null,
      },
      audit_layer: isSkipped
        ? { mode: 'source_file', path: null }
        : {
            mode: 'normalized_corpus',
            path: 'normalized-corpus.jsonl',
            method: 'planners-quali-box/ingest',
            snapshot_sha256: 'd'.repeat(64),
          },
      meta: { kind: 'corpus', role: `${src.id} 输入` },
    };
  });
  await runFc(['ledger', 'register', siPath, '--json-stdin', '--stamp', '--strict-files'], JSON.stringify(batchItems));

  const derivedIds = derivedFromSources ?? sources.filter((s) => s.coverage !== 'excluded' && s.coverage !== 'unread').map((s) => s.id);
  const analysisArtifacts = [
    { role: 'coded_corpus', path: 'coded-corpus.jsonl' },
    { role: 'evidence_index', path: 'evidence-index.json' },
    { role: 'report_markdown', path: 'report.md' },
  ];
  const manifestPath = path.join(runDir, 'verified-analysis.json');
  fs.writeFileSync(manifestPath, JSON.stringify({
    contract_version: 'verified-analysis/1.0.0',
    source_id: 'quali-nps-v4',
    report_path: 'report.md',
    kind: 'document',
    role: 'Q2 NPS 定性验证分析',
    method: 'planners-quali-box/v4',
    source_index: 'source-index.json',
    derived_from_sources: derivedIds,
    artifacts: analysisArtifacts,
  }, null, 2));

  await runFc(
    ['ledger', 'register', siPath, '--json-stdin', '--stamp', '--strict-files'],
    JSON.stringify({
      source_id: 'quali-nps-v4',
      origin: { path: 'quali-run/report.md' },
      provenance: verifiedProvenance,
      coverage: { status: 'full', read_scope: null, reason: null, impact_if_incomplete: null },
      audit_layer: {
        mode: 'verified_analysis',
        path: 'verified-analysis.json',
        method: 'planners-quali-box/v4',
        artifacts: analysisArtifacts,
        derived_from_sources: derivedIds,
      },
      meta: { kind: 'document', role: 'Q2 NPS 定性验证分析' },
    }),
  );

  return { runDir, codedPath, siPath, manifestPath };
}

test('Slice 4A: --from-quali-analysis preserves ALL numeric & attribute columns from normalized-corpus.jsonl raw_meta (and backward-compat extra)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-raw-meta-'));
  try {
    const quali = await buildSyntheticQualiV3Run(path.join(tmp, 'quali'), {
      includeLegacyExtra: true,
    });
    const quantiDir = path.join(tmp, 'quanti');
    fs.mkdirSync(quantiDir, { recursive: true });
    const outJsonl = path.join(quantiDir, 'normalized.jsonl');

    const res = await runQuanti([
      'normalize',
      '--from-quali-analysis', quali.runDir,
      '--output', outJsonl,
    ], { cwd: tmp });
    assert.equal(res.status, 0, `normalize --from-quali-analysis failed:\n${res.stderr}\n${res.stdout}`);

    const parsedOut = JSON.parse(res.stdout);
    assert.equal(parsedOut.quali_handoff.provenance, 'verified_derived', '3.0.0 verified_analysis handoff must carry verified_derived');

    const rows = fs.readFileSync(outJsonl, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(rows.length, 2);
    const r1 = rows.find((r) => r.record_id === 'nps-raw__r1');
    const r2 = rows.find((r) => r.record_id === 'nps-raw__r2');
    assert.ok(r1 && r2);
    // All numeric & attribute columns from raw_meta MUST survive & coerce cleanly!
    assert.equal(r1.nps_score, 2, 'raw_meta.nps_score must be preserved and coerced to number');
    assert.equal(r1.order_amount, 12000, 'raw_meta.order_amount ("1.2万") must be preserved and coerced to 12000');
    assert.equal(r1.region, '华东', 'raw_meta.region must be preserved');
    assert.equal(r1.tier, 'VIP', 'raw_meta.tier must be preserved');
    assert.equal(r1.legacy_tag, 'from-extra', 'backward-compat extra field must also be preserved');
    assert.equal(r2.nps_score, 9);
    assert.equal(r2.order_amount, 8000);
    assert.equal(r2.region, '华南');
    assert.equal(r2.tier, 'Standard');
    assert.equal(r2.legacy_tag, 'from-extra-2');

    // Resulting source-index.json MUST be source-index/4.0.0 and valid under fact-check
    const siDoc = JSON.parse(fs.readFileSync(path.join(quantiDir, 'source-index.json'), 'utf8'));
    assert.equal(siDoc.contract_version, 'source-index/4.0.0');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 4B: 4.0.0 weakest-link ceiling blocks source + unverified_summary laundering, Quick fallback defaults to source, and quali-evidence allows source/verified_derived while rejecting unverified_summary & retired legacy ledgers', async () => {
  const { resolveQualiEvidenceRefs } = await import('./lib/quali-evidence.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-v3-lineage-'));
  try {
    // 1. Weakest-link: Quali run mixing source + unverified_summary in derived_from_sources MUST NOT issue verified_derived!
    const mixedQuali = await buildSyntheticQualiV3Run(path.join(tmp, 'quali-mixed'), {
      sources: [
        { id: 'nps-raw', provenance: 'source', coverage: 'full' },
        { id: 'ai-digest', provenance: 'unverified_summary', coverage: 'full' },
      ],
      derivedFromSources: ['nps-raw', 'ai-digest'],
      verifiedProvenance: 'unverified_summary',
    });

    // Attempting to override with --provenance verified_derived or source MUST fail anti-laundering
    for (const badProv of ['verified_derived', 'source']) {
      const attempt = await runQuanti([
        'normalize',
        '--from-quali-analysis', mixedQuali.runDir,
        '--provenance', badProv,
        '--output', path.join(tmp, `launder-${badProv}`, 'normalized.jsonl'),
      ], { cwd: tmp });
      assert.notEqual(attempt.status, 0, `attempting --provenance ${badProv} on mixed source+unverified_summary Quali MUST fail`);
      assert.match(attempt.stderr, /laundered|unverified_summary|上限|洗白/i);
    }

    // Without override, normalize inherits weakest-link unverified_summary (NOT verified_derived!)
    const mixedQuanti = path.join(tmp, 'quanti-mixed');
    fs.mkdirSync(mixedQuanti, { recursive: true });
    const normMixed = await runQuanti([
      'normalize',
      '--from-quali-analysis', mixedQuali.runDir,
      '--output', path.join(mixedQuanti, 'normalized.jsonl'),
    ], { cwd: tmp });
    assert.equal(normMixed.status, 0, `normalize on mixed Quali failed: ${normMixed.stderr}`);
    assert.equal(JSON.parse(normMixed.stdout).quali_handoff.provenance, 'unverified_summary');

    // 2. quali-evidence.mjs: accepts source + verified_derived, rejects unverified_summary!
    const cleanQuali = await buildSyntheticQualiV3Run(path.join(tmp, 'quali-clean'), {
      sources: [
        { id: 'nps-raw', provenance: 'source', coverage: 'full' },
        { id: 'ai-digest', provenance: 'unverified_summary', coverage: 'full' },
      ],
      derivedFromSources: ['nps-raw'],
      verifiedProvenance: 'verified_derived',
    });
    const cleanQuanti = path.join(tmp, 'quanti-clean');
    fs.mkdirSync(cleanQuanti, { recursive: true });
    assert.equal((await runQuanti([
      'normalize',
      '--from-quali-analysis', cleanQuali.runDir,
      '--output', path.join(cleanQuanti, 'normalized.jsonl'),
    ], { cwd: tmp })).status, 0);

    // Citing ev-01 (origin=source, verified_analysis=verified_derived) -> PASSES
    const evOk = resolveQualiEvidenceRefs(cleanQuanti, {
      facts: [{ fact_id: 'f1', evidence_refs: ['ev-01'] }],
      sections: [],
    });
    assert.equal(evOk.summaryViolations.length, 0, `source + verified_derived evidence must pass: ${JSON.stringify(evOk.summaryViolations)}`);
    assert.equal(evOk.resolved.size, 1);

    // Citing ev-02 (origin=unverified_summary) -> REJECTED!
    const evBad = resolveQualiEvidenceRefs(cleanQuanti, {
      facts: [{ fact_id: 'f1', evidence_refs: ['ev-02'] }],
      sections: [],
    });
    assert.equal(evBad.summaryViolations.length, 1, 'unverified_summary origin evidence MUST be rejected');
    assert.equal(evBad.resolved.size, 0);

    // 3. Quick tier --register-handoff WITHOUT --provenance falls back to 'source' (NOT 'secondary') and registers verified_derived!
    const quickDir = path.join(tmp, 'quick-fallback');
    scaffoldMinimalQuickReportRun(quickDir);
    const rawCsv = path.join(tmp, 'quick-input.csv');
    fs.writeFileSync(rawCsv, 'channel,notes\nA,95\nB,18\n', 'utf8');
    // Point data-profile.json input to real file on disk
    const prof = JSON.parse(fs.readFileSync(path.join(quickDir, 'data-profile.json'), 'utf8'));
    prof.input = rawCsv;
    fs.writeFileSync(path.join(quickDir, 'data-profile.json'), JSON.stringify(prof, null, 2));
    assert.equal((await runQuanti(['render', quickDir])).status, 0);

    const qFinal = await runQuanti(['check', quickDir, '--stage', 'final', '--register-handoff', '--json']);
    assert.equal(qFinal.status, 0, `Quick --register-handoff (default provenance fallback) failed:\n${qFinal.stdout}\n${qFinal.stderr}`);
    const qReport = JSON.parse(qFinal.stdout);
    assert.equal(qReport.handoff?.registered, true);
    assert.equal(qReport.handoff?.provenance, 'verified_derived');
    const qSi = JSON.parse(fs.readFileSync(path.join(quickDir, 'source-index.json'), 'utf8'));
    assert.equal(qSi.contract_version, 'source-index/4.0.0');
    const rawSrc = qSi.sources.find((s) => s.audit_layer?.mode === 'source_file');
    const vaSrc = qSi.sources.find((s) => s.audit_layer?.mode === 'verified_analysis');
    assert.equal(rawSrc?.provenance, 'source', 'Quick fallback raw source provenance must be "source" (not "secondary")');
    assert.equal(vaSrc?.provenance, 'verified_derived', 'Quick registered verified_analysis must be "verified_derived"');

    // 4. Legacy source-index/2.1.0 is strictly retired in v4.0 (quali-evidence.mjs rejects non-4.0.0 ledgers)
    const legacyDir = path.join(tmp, 'legacy-210');
    const legacyUpDir = path.join(legacyDir, 'up');
    fs.mkdirSync(legacyUpDir, { recursive: true });
    fs.writeFileSync(path.join(legacyUpDir, 'source-index.json'), JSON.stringify({
      contract_version: 'source-index/2.1.0',
      source_root: '.',
      sources: [
        { source_id: 'old-pri', origin: { path: 'a.csv', sha256: null }, provenance: 'primary', coverage: { status: 'full' } },
        { source_id: 'old-sum', origin: { path: 'b.csv', sha256: null }, provenance: 'summary', coverage: { status: 'full' } },
      ],
    }, null, 2));
    fs.writeFileSync(path.join(legacyDir, 'evidence-index.json'), JSON.stringify({
      schema_version: '2.0',
      entries: [
        { evidence_id: 'ev-old-pri', record_id: 'r1', source_id: 'old-pri', actor_identity: 'A', identity_status: 'verified', evidence_role: 'survey_open_ended', handle: 'E1', text: '原音' },
        { evidence_id: 'ev-old-sum', record_id: 'r2', source_id: 'old-sum', actor_identity: 'B', identity_status: 'inferred', evidence_role: 'secondary_summary', handle: 'S1', text: '摘要' },
      ],
    }, null, 2));
    fs.writeFileSync(path.join(legacyDir, 'source-index.json'), JSON.stringify({
      contract_version: 'source-index/2.1.0',
      source_root: '.',
      sources: [{
        source_id: 'quali-legacy',
        origin: { path: 'r.md', sha256: null },
        provenance: 'primary',
        coverage: { status: 'full' },
        audit_layer: {
          mode: 'verified_analysis',
          upstream_source_index: 'up/source-index.json',
          artifacts: [{ role: 'evidence_index', path: 'evidence-index.json' }],
          derived_from_sources: ['old-pri'],
        },
      }],
    }, null, 2));
    const legPri = resolveQualiEvidenceRefs(legacyDir, { facts: [{ fact_id: 'f1', evidence_refs: ['ev-old-pri'] }], sections: [] });
    assert.equal(legPri.resolved.size, 0, 'retired 2.1.0 primary evidence MUST NOT resolve under source-index/4.0.0');
    assert.equal(legPri.summaryViolations.length, 1);
    const legBad = resolveQualiEvidenceRefs(legacyDir, { facts: [{ fact_id: 'f1', evidence_refs: ['ev-old-sum'] }], sections: [] });
    assert.equal(legBad.summaryViolations.length, 1, 'retired 2.1.0 summary evidence MUST be rejected');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 5: cross-box evidence_role reconciliation (accepts all Quali roles, rejects unassigned/blank) & group-entity CLI help', async () => {
  const { humanizeQualiEvidenceRole, isValidEvidenceRole, resolveQualiEvidenceRefs } = await import('./lib/quali-evidence.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-ev-role-'));
  try {
    // 1. CLI normalize --help & error message document group-entity
    const helpRes = await runQuanti(['normalize', '--help']);
    assert.equal(helpRes.status, 0);
    assert.ok(helpRes.stdout.includes('group-entity'), 'normalize --help must document dedup_policy group-entity');
    const badPolicy = await runQuanti(['normalize', '--dedup-policy', 'not-a-policy', '--output', path.join(tmp, 'o.jsonl')]);
    assert.equal(badPolicy.status, 2);
    assert.ok(badPolicy.stderr.includes('group-entity'), 'invalid --dedup-policy error must list group-entity');

    // 2. All canonical Quali evidence_role values are valid and cleanly humanized in Quanti
    const qualiCanonicalRoles = [
      'consumer_spontaneous',
      'brand_official',
      'commercial_inferred',
      'commercial_promo',
      'community_member',
      'survey_open_ended',
      'nps_detractor',
      'counter_signal',
      'experience_detail',
      'interview_excerpt',
      'consumer_interview',
      'customer_service',
      'brand_campaign',
      'behavioral_trace',
    ];
    for (const role of qualiCanonicalRoles) {
      assert.equal(isValidEvidenceRole(role), true, `expected valid role: ${role}`);
      const label = humanizeQualiEvidenceRole(role);
      assert.notEqual(label, role, `expected Chinese humanization for Quali role ${role}, got raw key`);
    }
    for (const bad of ['unassigned', 'UNASSIGNED', '  unassigned  ', '', '   ', null, undefined]) {
      assert.equal(isValidEvidenceRole(bad), false, `expected invalid role: ${JSON.stringify(bad)}`);
    }

    // 3. resolveQualiEvidenceRefs accepts all Quali roles and rejects unassigned/blank consistently
    const upDir = path.join(tmp, 'up');
    fs.mkdirSync(upDir, { recursive: true });
    fs.writeFileSync(path.join(upDir, 'source-index.json'), JSON.stringify({
      contract_version: 'source-index/4.0.0',
      source_root: '.',
      sources: [
        { source_id: 'raw-1', origin: { path: 'a.csv', sha256: null }, provenance: 'source', coverage: { status: 'full' }, meta: { kind: 'corpus' } },
      ],
    }, null, 2));
    fs.writeFileSync(path.join(tmp, 'evidence-index.json'), JSON.stringify({
      schema_version: '2.0',
      entries: [
        { evidence_id: 'ev-ok-1', record_id: 'r1', source_id: 'raw-1', actor_identity: 'A', identity_status: 'verified', evidence_role: 'experience_detail', handle: 'E1', text: '原音1' },
        { evidence_id: 'ev-ok-2', record_id: 'r2', source_id: 'raw-1', actor_identity: 'B', identity_status: 'inferred', evidence_role: 'nps_detractor', handle: 'E2', text: '原音2' },
        { evidence_id: 'ev-unassigned', record_id: 'r3', source_id: 'raw-1', actor_identity: 'C', identity_status: 'inferred', evidence_role: 'unassigned', handle: 'E3', text: '原音3' },
        { evidence_id: 'ev-blank', record_id: 'r4', source_id: 'raw-1', actor_identity: 'D', identity_status: 'inferred', evidence_role: '   ', handle: 'E4', text: '原音4' },
      ],
    }, null, 2));
    fs.writeFileSync(path.join(tmp, 'source-index.json'), JSON.stringify({
      contract_version: 'source-index/4.0.0',
      source_root: '.',
      sources: [{
        source_id: 'quali-handoff',
        origin: { path: 'r.md', sha256: null },
        provenance: 'verified_derived',
        coverage: { status: 'full' },
        audit_layer: {
          mode: 'verified_analysis',
          upstream_source_index: 'up/source-index.json',
          artifacts: [{ role: 'evidence_index', path: 'evidence-index.json' }],
          derived_from_sources: ['raw-1'],
        },
        meta: { kind: 'document' },
      }],
    }, null, 2));

    const okRes = resolveQualiEvidenceRefs(tmp, { facts: [{ fact_id: 'f1', evidence_refs: ['ev-ok-1', 'ev-ok-2'] }], sections: [] });
    assert.equal(okRes.resolved.size, 2);
    assert.equal(okRes.roleViolations.length, 0);
    assert.equal(okRes.integrityErrors.length, 0);

    const badRes = resolveQualiEvidenceRefs(tmp, { facts: [{ fact_id: 'f1', evidence_refs: ['ev-unassigned', 'ev-blank'] }], sections: [] });
    assert.equal(badRes.resolved.size, 0, 'unassigned/blank evidence_role entries must NOT resolve');
    assert.equal(badRes.roleViolations.length, 2, 'must report 2 roleViolations');
    assert.ok(badRes.integrityErrors.length >= 2, 'must also surface role errors in integrityErrors so render blocks automatically');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 6 (Wave 1 T-01): check verifies repaired_from E2E integrity and blocks missing raw/script/log, hash drift, and excluded/unread raw origins', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-t01-check-repaired-'));
  try {
    const rawDir = path.join(tmp, 'raw');
    const workDir = path.join(tmp, 'work');
    const runDir = path.join(tmp, 'run');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(path.join(runDir, 'work'), { recursive: true });

    const dirtyRaw = path.join(rawDir, 'dirty_channels.tsv');
    const repairedCsv = path.join(workDir, 'repaired_channels.csv');
    const repairScript = path.join(workDir, 'repair_channels.py');
    const repairLog = path.join(workDir, 'repair-log.md');

    const dirtyRawOrig = 'channel\tnotes\tengagement\nA\t95\t720\nchannel\tnotes\tengagement\nB\t18\t1500\n';
    const repairedCsvOrig = 'channel,notes,engagement\nA,95,720\nB,18,1500\n';
    const repairScriptOrig = '# deterministic repair\nprint("removed duplicate header at line 3")\n';
    const repairLogOrig = '# Repair Log\n\n- Line 3 duplicate stitched header removed.\n- Row count preserved: 2.\n';

    fs.writeFileSync(dirtyRaw, dirtyRawOrig, 'utf8');
    fs.writeFileSync(repairedCsv, repairedCsvOrig, 'utf8');
    fs.writeFileSync(repairScript, repairScriptOrig, 'utf8');
    fs.writeFileSync(repairLog, repairLogOrig, 'utf8');

    // 1. Inspect repaired working copy
    const profilePath = path.join(runDir, 'data-profile.json');
    assert.equal((await runQuanti(['inspect', repairedCsv, '--output', profilePath], { cwd: tmp })).status, 0);
    const prof = JSON.parse(fs.readFileSync(profilePath, 'utf8'));

    // 2. Normalize with --inputs-config repaired_from
    const cfgPath = path.join(tmp, 'inputs-repaired.json');
    fs.writeFileSync(cfgPath, JSON.stringify([
      {
        path: 'work/repaired_channels.csv',
        source_id: 'src-dirty-channels',
        table_id: 'observations',
        kind: 'workbook',
        role: '渠道表现脏导出（经确定性脚本修复拼接表头）',
        provenance: 'source',
        coverage: 'full',
        repaired_from: {
          path: 'raw/dirty_channels.tsv',
          script: 'work/repair_channels.py',
          log: 'work/repair-log.md',
          summary: '移除拼接重复表头并转标准 CSV',
        },
      },
    ], null, 2), 'utf8');

    const normRes = await runQuanti([
      'normalize',
      '--inputs-config', cfgPath,
      '--output', path.join(runDir, 'analysis-dataset.jsonl'),
      '--manifest', path.join(runDir, 'dataset-manifest.json'),
      '--source-index', path.join(runDir, 'source-index.json'),
      '--source-snapshot', prof.snapshot.sha256,
    ], { cwd: tmp });
    assert.equal(normRes.status, 0, `normalize failed:\n${normRes.stderr}\n${normRes.stdout}`);

    // 3. Plan + Compute + Render (standard tier)
    const fx = (n) => path.join(ROOT, 'evals', 'fixtures', n);
    const plan = JSON.parse(fs.readFileSync(fx('smoke-plan.json'), 'utf8'));
    plan.tier = 'standard';
    fs.writeFileSync(path.join(runDir, 'plan.json'), JSON.stringify(plan, null, 2), 'utf8');

    const smokeResults = JSON.parse(fs.readFileSync(fx('smoke-analysis-results.json'), 'utf8'));
    const calcScript = path.join(runDir, 'work', 'calc.mjs');
    fs.writeFileSync(
      calcScript,
      `import fs from 'node:fs';\nfs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({ schema_version: '3.1', input: { transformation_version: 'repaired-test-v1' }, results: ${JSON.stringify(smokeResults.results)} }, null, 2));\n`,
      'utf8',
    );
    const compRes = await runQuanti(['compute', '--script', calcScript, '--run-dir', runDir], { cwd: tmp });
    assert.equal(compRes.status, 0, `compute failed:\n${compRes.stderr}\n${compRes.stdout}`);

    const spec = JSON.parse(fs.readFileSync(fx('smoke-report-spec.json'), 'utf8'));
    spec.tier = 'standard';
    fs.writeFileSync(path.join(runDir, 'report-spec.json'), JSON.stringify(spec, null, 2), 'utf8');
    assert.equal((await runQuanti(['render', runDir], { cwd: tmp })).status, 0);

    // Positive E2E: check --stage final passes AND registers verified_analysis (idempotent on second check)
    const okFinal1 = await runQuanti(['check', runDir, '--stage', 'final', '--json'], { cwd: tmp });
    assert.equal(okFinal1.status, 0, `repaired_from E2E final check failed:\n${okFinal1.stdout}\n${okFinal1.stderr}`);
    const rep1 = JSON.parse(okFinal1.stdout);
    assert.equal(rep1.valid, true);
    assert.equal(rep1.handoff?.registered, true);
    assert.equal(rep1.handoff?.provenance, 'verified_derived');
    assert.ok(rep1.checks.some((c) => c.code === 'repaired_from_integrity' && c.ok === true));

    const okFinal2 = await runQuanti(['check', runDir, '--stage', 'final', '--json'], { cwd: tmp });
    assert.equal(okFinal2.status, 0, `repaired_from E2E second final check failed:\n${okFinal2.stdout}\n${okFinal2.stderr}`);

    const siPath = path.join(runDir, 'source-index.json');
    const siCleanText = fs.readFileSync(siPath, 'utf8');
    const siCleanDoc = JSON.parse(siCleanText);
    const repSrcEntry = siCleanDoc.sources.find((s) => s.source_id === 'src-dirty-channels');
    assert.equal(repSrcEntry?.audit_layer?.anchor_marks, null, 'repaired_from MUST NOT cram JSON into anchor_marks');
    assert.ok(Array.isArray(repSrcEntry?.audit_layer?.artifacts) && repSrcEntry.audit_layer.artifacts.length === 3);
    const restoreAll = () => {
      fs.writeFileSync(dirtyRaw, dirtyRawOrig, 'utf8');
      fs.writeFileSync(repairedCsv, repairedCsvOrig, 'utf8');
      fs.writeFileSync(repairScript, repairScriptOrig, 'utf8');
      fs.writeFileSync(repairLog, repairLogOrig, 'utf8');
      fs.writeFileSync(siPath, siCleanText, 'utf8');
    };

    // Negative 1: repair script mutated (hash drift) -> BLOCKED
    fs.appendFileSync(repairScript, '\n# tampered after normalize\n', 'utf8');
    const rScriptDrift = await runQuanti(['check', runDir, '--stage', 'preflight', '--json'], { cwd: tmp });
    assert.equal(rScriptDrift.status, 1, 'mutated repair script MUST fail check');
    assert.ok(JSON.parse(rScriptDrift.stdout).errors.some((e) => e.code === 'repaired_script_hash_mismatch'));
    restoreAll();

    // Negative 2: repair script deleted -> BLOCKED
    fs.rmSync(repairScript);
    const rScriptMiss = await runQuanti(['check', runDir, '--stage', 'preflight', '--json'], { cwd: tmp });
    assert.equal(rScriptMiss.status, 1, 'deleted repair script MUST fail check');
    assert.ok(JSON.parse(rScriptMiss.stdout).errors.some((e) => e.code === 'repaired_script_missing'));
    restoreAll();

    // Negative 3: repair-log.md mutated (hash drift) -> BLOCKED
    fs.appendFileSync(repairLog, '\n- sneaky edit\n', 'utf8');
    const rLogDrift = await runQuanti(['check', runDir, '--stage', 'preflight', '--json'], { cwd: tmp });
    assert.equal(rLogDrift.status, 1, 'mutated repair-log.md MUST fail check');
    assert.ok(JSON.parse(rLogDrift.stdout).errors.some((e) => e.code === 'repaired_log_hash_mismatch'));
    restoreAll();

    // Negative 4: repair-log.md deleted -> BLOCKED
    fs.rmSync(repairLog);
    const rLogMiss = await runQuanti(['check', runDir, '--stage', 'preflight', '--json'], { cwd: tmp });
    assert.equal(rLogMiss.status, 1, 'deleted repair-log.md MUST fail check');
    assert.ok(JSON.parse(rLogMiss.stdout).errors.some((e) => e.code === 'repaired_log_missing'));
    restoreAll();

    // Negative 5: untouched dirty raw original mutated (hash drift) -> BLOCKED
    fs.appendFileSync(dirtyRaw, 'C\t10\t200\n', 'utf8');
    const rRawDrift = await runQuanti(['check', runDir, '--stage', 'preflight', '--json'], { cwd: tmp });
    assert.equal(rRawDrift.status, 1, 'mutated raw original MUST fail check');
    assert.ok(JSON.parse(rRawDrift.stdout).errors.some((e) => e.code === 'repaired_origin_hash_mismatch'));
    restoreAll();

    // Negative 6: untouched dirty raw original deleted -> BLOCKED
    fs.rmSync(dirtyRaw);
    const rRawMiss = await runQuanti(['check', runDir, '--stage', 'preflight', '--json'], { cwd: tmp });
    assert.equal(rRawMiss.status, 1, 'deleted raw original MUST fail check');
    assert.ok(JSON.parse(rRawMiss.stdout).errors.some((e) => e.code === 'repaired_origin_missing'));
    restoreAll();

    // Negative 7: repaired working file mutated (hash drift) -> BLOCKED
    fs.appendFileSync(repairedCsv, 'C,10,200\n', 'utf8');
    const rWorkDrift = await runQuanti(['check', runDir, '--stage', 'preflight', '--json'], { cwd: tmp });
    assert.equal(rWorkDrift.status, 1, 'mutated repaired working copy MUST fail check');
    assert.ok(JSON.parse(rWorkDrift.stdout).errors.some((e) => e.code === 'repaired_working_file_hash_mismatch'));
    restoreAll();

    // Negative 8 & 9: erroneously marking raw original as excluded or unread (even after re-stamping source-index.json!) -> BLOCKED
    for (const badStatus of ['excluded', 'unread']) {
      const tamperedSi = JSON.parse(siCleanText);
      // Remove self verified_analysis entry so stamp succeeds cleanly for the bad raw entry alone
      tamperedSi.sources = tamperedSi.sources.filter((s) => s.audit_layer?.mode !== 'verified_analysis');
      const sEntry = tamperedSi.sources.find((s) => s.source_id === 'src-dirty-channels');
      // Add a separate sibling excluded/unread entry pointing to the dirty raw original while swapping origin to repaired working file
      tamperedSi.sources.push({
        source_id: `dirty-raw-${badStatus}`,
        origin: { path: sEntry.origin.path, sha256: null },
        provenance: 'source',
        coverage: {
          status: badStatus,
          read_scope: null,
          reason: '误把脏原件标为跳过',
          impact_if_incomplete: '原件回源被阻断',
        },
        audit_layer: { mode: 'source_file', path: null, sha256: null, derived_from_sha256: null, snapshot_sha256: null, method: null, anchor_marks: null },
        meta: { kind: 'workbook' },
      });
      tamperedSi.index_sha256 = null;
      fs.writeFileSync(siPath, JSON.stringify(tamperedSi, null, 2), 'utf8');
      const st = await invokeFactCheck(['ledger', 'validate', siPath, '--stamp', '--strict-files']);
      assert.equal(st.status, 0, `stamp failed in negative setup (${badStatus}): ${st.stdout}\n${st.stderr}`);

      const rExcl = await runQuanti(['check', runDir, '--stage', 'preflight', '--json'], { cwd: tmp });
      assert.equal(rExcl.status, 1, `marking dirty raw as ${badStatus} MUST be blocked by check`);
      assert.ok(
        JSON.parse(rExcl.stdout).errors.some((e) => e.code === 'repaired_origin_marked_excluded' || e.code === 'repaired_origin_skipped_coverage'),
        `expected repaired_origin_marked_excluded/skipped_coverage for ${badStatus}, got ${rExcl.stdout}`,
      );
      restoreAll();
    }

    // Negative 10: directly marking the repaired_from source itself as excluded -> BLOCKED
    {
      const tamperedSi = JSON.parse(siCleanText);
      tamperedSi.sources = tamperedSi.sources.filter((s) => s.audit_layer?.mode !== 'verified_analysis');
      const sEntry = tamperedSi.sources.find((s) => s.source_id === 'src-dirty-channels');
      sEntry.origin.sha256 = null;
      delete sEntry.origin.bytes;
      sEntry.coverage = {
        status: 'excluded',
        read_scope: null,
        reason: '误排除',
        impact_if_incomplete: '原件被排除',
      };
      tamperedSi.index_sha256 = null;
      fs.writeFileSync(siPath, JSON.stringify(tamperedSi, null, 2), 'utf8');
      const st = await invokeFactCheck(['ledger', 'validate', siPath, '--stamp', '--strict-files']);
      assert.equal(st.status, 0, `stamp failed in direct excluded setup: ${st.stdout}\n${st.stderr}`);

      const rDirectExcl = await runQuanti(['check', runDir, '--stage', 'preflight', '--json'], { cwd: tmp });
      assert.equal(rDirectExcl.status, 1);
      assert.ok(JSON.parse(rDirectExcl.stdout).errors.some((e) => e.code === 'repaired_origin_skipped_coverage'));
      restoreAll();
    }

    // Sanity: restoring everything passes again!
    const okAgain = await runQuanti(['check', runDir, '--stage', 'final', '--json'], { cwd: tmp });
    assert.equal(okAgain.status, 0, `restored run should pass:\n${okAgain.stdout}\n${okAgain.stderr}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
