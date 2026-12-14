#!/usr/bin/env node
/**
 * Wave 2 Ticket #01 & #02 CLI black-box tests:
 *   - Ticket #01: compute thin derived-column write-back (QUANTI_DERIVED_OUT), deterministic left-join merge,
 *     realpathSync overwrite & path-traversal guards, immutable/upstream column collision rules,
 *     exploratory_columns auto-derivation from classification-audit.json, and tamper-proof verification.
 *   - Ticket #02: check --stage final verified-analysis.json bidirectional handoff (enriched & base fallback,
 *     multi-table handling, strict source-index/4.0.0 schema projection), multi-hop recursive blind_spots[] &
 *     anti-laundering guards, and compute --help / SKILL.md / references/stages.md doc alignment.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runQuantiCli } from './quanti.mjs';
import { CliExit } from './lib/cli-args.mjs';
import { invokeFactCheck } from './lib/fact-check-client.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

function readJsonl(absPath) {
  const raw = fs.readFileSync(absPath, 'utf8').trim();
  if (!raw) return [];
  return raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

async function runQuanti(args, options = {}) {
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

async function scaffoldNormalizedRun(baseDir, csvText) {
  const rawDir = path.join(baseDir, 'raw');
  const runDir = path.join(baseDir, 'run');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(path.join(runDir, 'work'), { recursive: true });

  const csvPath = path.join(rawDir, 'notes.csv');
  fs.writeFileSync(csvPath, csvText, 'utf8');

  const profilePath = path.join(runDir, 'data-profile.json');
  const inspRes = await runQuanti(['inspect', csvPath, '--output', profilePath]);
  assert.equal(inspRes.status, 0, `inspect failed: ${inspRes.stderr}`);
  const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));

  const normRes = await runQuanti([
    'normalize', csvPath,
    '--output', runDir,
    '--source-snapshot', profile.snapshot.sha256,
    '--provenance', 'source',
  ], { cwd: baseDir });
  assert.equal(normRes.status, 0, `normalize failed: ${normRes.stderr}`);

  const baseDatasetPath = path.join(runDir, 'analysis-dataset.jsonl');
  const manifestPath = path.join(runDir, 'dataset-manifest.json');
  return { rawDir, runDir, csvPath, profilePath, profile, baseDatasetPath, manifestPath };
}

test('Slice 1: compute thin derived-column write-back via QUANTI_DERIVED_OUT (Python + Node), deterministic left-join null-fill, multi-table --base-table, and 100% backward compat', async (t) => {
  // 1a. compute --help documents new Wave 2 flags and QUANTI_DERIVED_OUT
  const helpRes = await runQuanti(['compute', '--help']);
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /--out-dataset/);
  assert.match(helpRes.stdout, /--base-table/);
  assert.match(helpRes.stdout, /--conflict-prefix/);
  assert.match(helpRes.stdout, /QUANTI_DERIVED_OUT/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-w2-s1-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const env = await scaffoldNormalizedRun(tmp, [
    'note_id,brand,likes,saves,text',
    'n1,BrandA,1.2万,3千,跑鞋缓震很舒服适合长距离',
    'n2,BrandA,2千,100,日常通勤鞋底略硬',
    'n3,BrandB,8千,2.5千,高藏低赞实测数据很全面',
    'n4,BrandB,500,20,普通开箱无亮点',
  ].join('\n') + '\n');

  const baseShaBefore = sha256File(env.baseDatasetPath);
  const manifestShaBefore = sha256File(env.manifestPath);
  const baseRows = readJsonl(env.baseDatasetPath);
  assert.equal(baseRows.length, 4);

  // 1b. Python script emits derived columns ONLY for a subset (3 of 4 rows) -> left join preserves 100% rows in order & fills unmatched row with null
  const pyScript = path.join(env.runDir, 'work', 'enrich.py');
  fs.writeFileSync(pyScript, `
import json, os

run_dir = os.environ["QUANTI_RUN_DIR"]
out_path = os.environ["QUANTI_OUT"]
derived_out = os.environ["QUANTI_DERIVED_OUT"]

with open(os.path.join(run_dir, "analysis-dataset.jsonl"), encoding="utf-8") as fh:
    rows = [json.loads(line) for line in fh if line.strip()]

# Emit derived labels ONLY for rows with likes >= 2000 (subset: n1, n2, n3; omit n4)
derived_lines = []
for r in rows:
    if r["likes"] >= 2000:
        tier = "top_tier" if r["likes"] >= 8000 else "mid_tier"
        save_ratio = round(r["saves"] / r["likes"], 4)
        tags = ["high_save"] if save_ratio >= 0.2 else ["normal_save"]
        derived_lines.append({
            "record_id": r["record_id"],
            "viral_tier": tier,
            "save_ratio": save_ratio,
            "signal_tags": tags,
        })

with open(derived_out, "w", encoding="utf-8") as dfh:
    for item in derived_lines:
        dfh.write(json.dumps(item, ensure_ascii=False) + "\\n")

res = {
    "schema_version": "3.1",
    "input": {"transformation_version": "py-enrich-v1"},
    "results": {
        "total-notes": {"contract_id": "note-count", "kind": "scalar", "value": len(rows)},
        "top-tier-count": {"contract_id": "tier-count", "kind": "scalar", "value": sum(1 for x in derived_lines if x["viral_tier"] == "top_tier")},
    },
}
with open(out_path, "w", encoding="utf-8") as ofh:
    json.dump(res, ofh, ensure_ascii=False, indent=2)
`, 'utf8');

  // Run WITHOUT passing --out-dataset: defaults to <run-dir>/enriched-dataset.jsonl when QUANTI_DERIVED_OUT is written
  const pyRes = await runQuanti(['compute', '--script', pyScript, '--run-dir', env.runDir]);
  assert.equal(pyRes.status, 0, `Python compute with derived write-back failed:\n${pyRes.stderr}\n${pyRes.stdout}`);

  // Base table and dataset-manifest.json MUST stay 100% byte-identical!
  assert.equal(sha256File(env.baseDatasetPath), baseShaBefore, 'base analysis-dataset.jsonl MUST NOT be mutated');
  assert.equal(sha256File(env.manifestPath), manifestShaBefore, 'dataset-manifest.json MUST NOT be mutated');

  const enrichedPath = path.join(env.runDir, 'enriched-dataset.jsonl');
  assert.equal(fs.existsSync(enrichedPath), true, 'default enriched-dataset.jsonl must be created');
  const enrichedRows = readJsonl(enrichedPath);
  assert.equal(enrichedRows.length, 4, 'left join must preserve 100% of base rows');
  assert.deepEqual(
    enrichedRows.map((r) => r.record_id),
    baseRows.map((r) => r.record_id),
    'left join must preserve exact base row order and record_ids',
  );
  // Every original base field must be byte/deep-equal on every row
  for (let i = 0; i < baseRows.length; i += 1) {
    for (const [k, v] of Object.entries(baseRows[i])) {
      assert.deepEqual(enrichedRows[i][k], v, `base column ${k} at row ${i} must be unchanged`);
    }
  }
  assert.equal(enrichedRows[0].viral_tier, 'top_tier');
  assert.equal(enrichedRows[0].save_ratio, 0.25);
  assert.deepEqual(enrichedRows[0].signal_tags, ['high_save']);
  assert.equal(enrichedRows[1].viral_tier, 'mid_tier');
  assert.equal(enrichedRows[2].viral_tier, 'top_tier');
  // Unmatched 4th row (n4) MUST have explicit null for every derived column
  assert.equal(enrichedRows[3].viral_tier, null);
  assert.equal(enrichedRows[3].save_ratio, null);
  assert.equal(enrichedRows[3].signal_tags, null);

  // computation_trace.enriched_dataset stamped cleanly
  const resultsDoc = JSON.parse(fs.readFileSync(path.join(env.runDir, 'analysis-results.json'), 'utf8'));
  const ed = resultsDoc.computation_trace?.enriched_dataset;
  assert.ok(ed, 'computation_trace.enriched_dataset must be present');
  assert.equal(ed.path, 'enriched-dataset.jsonl');
  assert.equal(ed.sha256, sha256File(enrichedPath));
  assert.equal(ed.row_count, 4);
  assert.equal(ed.base_table_id, 'observations');
  assert.equal(ed.base_table_sha256, baseShaBefore);
  assert.deepEqual(ed.derived_columns, ['viral_tier', 'save_ratio', 'signal_tags']);
  assert.deepEqual(ed.exploratory_columns, []);

  // 1c. Node script with explicit custom --out-dataset (relative path inside runDir)
  const nodeScript = path.join(env.runDir, 'work', 'enrich.mjs');
  fs.writeFileSync(nodeScript, `
import fs from 'node:fs';
import path from 'node:path';

const runDir = process.env.QUANTI_RUN_DIR;
const outPath = process.env.QUANTI_OUT;
const derivedOut = process.env.QUANTI_DERIVED_OUT;
const rows = fs.readFileSync(path.join(runDir, 'analysis-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));

const derived = rows.map((r) => ({
  record_id: r.record_id,
  is_viral: r.likes >= 8000,
  eng_score: r.likes + r.saves * 2,
}));
fs.writeFileSync(derivedOut, derived.map((d) => JSON.stringify(d)).join('\\n') + '\\n', 'utf8');
fs.writeFileSync(outPath, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'node-enrich-v1' },
  results: {
    'viral-count': { contract_id: 'tier-count', kind: 'scalar', value: derived.filter((d) => d.is_viral).length },
  },
}, null, 2));
`, 'utf8');

  const nodeResultsPath = path.join(env.runDir, 'node-results.json');
  const nodeRes = await runQuanti([
    'compute',
    '--script', nodeScript,
    '--run-dir', env.runDir,
    '--out', nodeResultsPath,
    '--out-dataset', 'custom-enriched.jsonl',
  ]);
  assert.equal(nodeRes.status, 0, `Node compute with --out-dataset failed:\n${nodeRes.stderr}\n${nodeRes.stdout}`);
  const customEnrichedPath = path.join(env.runDir, 'custom-enriched.jsonl');
  assert.equal(fs.existsSync(customEnrichedPath), true);
  const nodeDoc = JSON.parse(fs.readFileSync(nodeResultsPath, 'utf8'));
  assert.equal(nodeDoc.computation_trace.enriched_dataset.path, 'custom-enriched.jsonl');
  assert.equal(nodeDoc.computation_trace.enriched_dataset.sha256, sha256File(customEnrichedPath));
  assert.deepEqual(nodeDoc.computation_trace.enriched_dataset.derived_columns, ['is_viral', 'eng_score']);
  const customRows = readJsonl(customEnrichedPath);
  assert.equal(customRows[0].is_viral, true);
  assert.equal(customRows[0].eng_score, 18000);
  assert.equal(customRows[3].is_viral, false);

  // 1d. Explicit --out-dataset when script does NOT write QUANTI_DERIVED_OUT -> MUST fail loudly and clean stale target!
  const silentScript = path.join(env.runDir, 'work', 'no_derived.mjs');
  fs.writeFileSync(silentScript, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'silent-v1' },
  results: { total: { contract_id: 'note-count', kind: 'scalar', value: 4 } },
}));
`, 'utf8');
  const explicitMissingRes = await runQuanti([
    'compute',
    '--script', silentScript,
    '--run-dir', env.runDir,
    '--out', path.join(env.runDir, 'silent-fail.json'),
    '--out-dataset', customEnrichedPath,
  ]);
  assert.notEqual(explicitMissingRes.status, 0, 'explicit --out-dataset with no QUANTI_DERIVED_OUT MUST fail loudly');
  assert.equal(fs.existsSync(customEnrichedPath), false, 'stale --out-dataset target must be cleaned before execution');

  // 1e. Backward compatibility: running silentScript WITHOUT --out-dataset succeeds with NO enriched_dataset in computation_trace
  const compatOut = path.join(env.runDir, 'compat-results.json');
  const compatRes = await runQuanti([
    'compute',
    '--script', silentScript,
    '--run-dir', env.runDir,
    '--out', compatOut,
  ]);
  assert.equal(compatRes.status, 0, `backward-compat compute failed: ${compatRes.stderr}`);
  const compatDoc = JSON.parse(fs.readFileSync(compatOut, 'utf8'));
  assert.equal('enriched_dataset' in compatDoc.computation_trace, false, 'normal compute without derived write-back must omit enriched_dataset');

  // 1f. Multi-table run: missing --base-table fails loudly; explicit --base-table succeeds on target table
  const multiDir = path.join(tmp, 'multi');
  const multiRaw = path.join(multiDir, 'raw');
  const multiRun = path.join(multiDir, 'run');
  fs.mkdirSync(multiRaw, { recursive: true });
  fs.mkdirSync(path.join(multiRun, 'work'), { recursive: true });
  const notesCsv = path.join(multiRaw, 'notes.csv');
  const kwCsv = path.join(multiRaw, 'keywords.csv');
  fs.writeFileSync(notesCsv, 'note_id,likes\nn1,100\nn2,500\n', 'utf8');
  fs.writeFileSync(kwCsv, 'kw_id,search_vol\nk1,2000\nk2,4000\n', 'utf8');
  const cfgPath = path.join(multiDir, 'inputs.json');
  fs.writeFileSync(cfgPath, JSON.stringify([
    { path: notesCsv, source_id: 'src-notes', table_id: 'notes', provenance: 'source', coverage: 'full' },
    { path: kwCsv, source_id: 'src-kw', table_id: 'keywords', provenance: 'source', coverage: 'full' },
  ]), 'utf8');
  assert.equal(
    (await runQuanti(['normalize', '--inputs-config', cfgPath, '--output', multiRun], { cwd: multiDir })).status,
    0,
  );
  const multiScript = path.join(multiRun, 'work', 'enrich_notes.mjs');
  fs.writeFileSync(multiScript, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'normalized-notes.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
fs.writeFileSync(
  process.env.QUANTI_DERIVED_OUT,
  rows.map((r) => JSON.stringify({ record_id: r.record_id, tier: r.likes >= 300 ? 'high' : 'low' })).join('\\n') + '\\n',
);
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'multi-v1' },
  results: { n: { contract_id: 'c1', kind: 'scalar', value: rows.length } },
}));
`, 'utf8');

  const noBaseRes = await runQuanti(['compute', '--script', multiScript, '--run-dir', multiRun]);
  assert.notEqual(noBaseRes.status, 0, 'multi-table derived write-back without --base-table MUST fail loudly');
  assert.match(noBaseRes.stderr, /--base-table|多表/);

  const withBaseRes = await runQuanti(['compute', '--script', multiScript, '--run-dir', multiRun, '--base-table', 'notes']);
  assert.equal(withBaseRes.status, 0, `multi-table with --base-table notes failed: ${withBaseRes.stderr}`);
  const multiDoc = JSON.parse(fs.readFileSync(path.join(multiRun, 'analysis-results.json'), 'utf8'));
  assert.equal(multiDoc.computation_trace.enriched_dataset.base_table_id, 'notes');
  assert.equal(multiDoc.computation_trace.enriched_dataset.row_count, 2);
});

test('Slice 2: realpathSync overwrite guards block direct/symlinked input, base table, manifest, results & script overwrite + path traversal escape', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-w2-s2-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const env = await scaffoldNormalizedRun(tmp, 'note_id,brand,likes\nn1,BrandA,1000\nn2,BrandB,2000\n');
  const baseBefore = fs.readFileSync(env.baseDatasetPath, 'utf8');
  const rawBefore = fs.readFileSync(env.csvPath, 'utf8');
  const manifestBefore = fs.readFileSync(env.manifestPath, 'utf8');

  const scriptPath = path.join(env.runDir, 'work', 'enrich.mjs');
  const scriptSrc = `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'analysis-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
fs.writeFileSync(
  process.env.QUANTI_DERIVED_OUT,
  rows.map((r) => JSON.stringify({ record_id: r.record_id, tier: r.likes >= 1500 ? 'high' : 'low' })).join('\\n') + '\\n',
);
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 's2-v1' },
  results: { n: { contract_id: 'c1', kind: 'scalar', value: rows.length } },
}));
`;
  fs.writeFileSync(scriptPath, scriptSrc, 'utf8');

  // Symlinks targeting base table, raw CSV, directory alias, and outside non-input file
  const baseFileSym = path.join(env.runDir, 'alias-base.jsonl');
  fs.symlinkSync(env.baseDatasetPath, baseFileSym);

  const rawFileSym = path.join(env.runDir, 'alias-raw.csv');
  fs.symlinkSync(env.csvPath, rawFileSym);

  const runDirSym = path.join(tmp, 'run-link');
  fs.symlinkSync(env.runDir, runDirSym);

  const outsideDir = path.join(tmp, 'outside');
  fs.mkdirSync(outsideDir, { recursive: true });
  const outsideTarget = path.join(outsideDir, 'escape.jsonl');
  const escapeFileSym = path.join(env.runDir, 'escape-sym.jsonl');
  fs.symlinkSync(outsideTarget, escapeFileSym);

  const blockedTargets = [
    ['direct base table', env.baseDatasetPath, /原地覆写|不可变/],
    ['direct raw input CSV', env.csvPath, /原地覆写|不可变/],
    ['dataset-manifest.json', env.manifestPath, /原地覆写|不可变/],
    ['analysis-results.json', path.join(env.runDir, 'analysis-results.json'), /原地覆写|不可变/],
    ['compute script itself', scriptPath, /原地覆写|不可变/],
    ['file symlink to base table', baseFileSym, /原地覆写|不可变/],
    ['file symlink to raw CSV', rawFileSym, /原地覆写|不可变/],
    ['directory symlink to base table', path.join(runDirSym, 'analysis-dataset.jsonl'), /原地覆写|不可变/],
    ['relative traversal outside runDir', '../escape.jsonl', /路径越界|穿越|逃逸/],
    ['absolute path outside runDir', outsideTarget, /路径越界|穿越|逃逸/],
    ['dangling symlink escaping runDir', escapeFileSym, /路径越界|穿越|逃逸/],
  ];

  for (const [label, target, errRe] of blockedTargets) {
    const res = await runQuanti([
      'compute',
      '--script', scriptPath,
      '--run-dir', env.runDir,
      '--out-dataset', target,
    ]);
    assert.notEqual(res.status, 0, `${label} MUST be blocked, but compute succeeded:\n${res.stdout}`);
    assert.match(res.stderr, errRe, `${label} stderr did not match expected pattern: ${res.stderr}`);
  }

  // Every protected file must remain 100% byte-identical!
  assert.equal(fs.readFileSync(env.baseDatasetPath, 'utf8'), baseBefore);
  assert.equal(fs.readFileSync(env.csvPath, 'utf8'), rawBefore);
  assert.equal(fs.readFileSync(env.manifestPath, 'utf8'), manifestBefore);
  assert.equal(fs.readFileSync(scriptPath, 'utf8'), scriptSrc);
  assert.equal(fs.existsSync(outsideTarget), false);

  // Edge case: if base table itself happens to be named enriched-dataset.jsonl, default write-back MUST refuse overwrite!
  const edgeDir = path.join(tmp, 'edge-base-named-enriched');
  const edgeRun = path.join(edgeDir, 'run');
  fs.mkdirSync(path.join(edgeRun, 'work'), { recursive: true });
  const edgeBase = path.join(edgeRun, 'enriched-dataset.jsonl');
  assert.equal((await runQuanti([
    'normalize', env.csvPath,
    '--output', edgeBase,
    '--provenance', 'source',
  ], { cwd: edgeDir })).status, 0);
  const edgeBaseBefore = fs.readFileSync(edgeBase, 'utf8');
  const edgeScript = path.join(edgeRun, 'work', 'enrich.mjs');
  fs.writeFileSync(edgeScript, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'enriched-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
fs.writeFileSync(process.env.QUANTI_DERIVED_OUT, rows.map((r) => JSON.stringify({ record_id: r.record_id, tier: 'x' })).join('\\n') + '\\n');
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'edge-v1' },
  results: { n: { contract_id: 'c1', kind: 'scalar', value: rows.length } },
}));
`, 'utf8');
  const edgeRes = await runQuanti(['compute', '--script', edgeScript, '--run-dir', edgeRun]);
  assert.notEqual(edgeRes.status, 0, 'default enriched-dataset.jsonl MUST NOT overwrite base table of same name');
  assert.match(edgeRes.stderr, /原地覆写|不可变/);
  assert.equal(fs.readFileSync(edgeBase, 'utf8'), edgeBaseBefore, 'base table named enriched-dataset.jsonl must stay intact');
  assert.equal(fs.existsSync(path.join(edgeRun, 'analysis-results.json')), false, 'failed compute must not leave unstamped analysis-results.json behind');

  // Even when a script does NOT write QUANTI_DERIVED_OUT or fails, a base table named enriched-dataset.jsonl MUST NEVER be deleted during pre-clean!
  const silentEdgeScript = path.join(edgeRun, 'work', 'silent.mjs');
  fs.writeFileSync(silentEdgeScript, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'edge-silent-v1' },
  results: { n: { contract_id: 'c1', kind: 'scalar', value: 2 } },
}));
`, 'utf8');
  const silentEdgeRes = await runQuanti(['compute', '--script', silentEdgeScript, '--run-dir', edgeRun]);
  assert.equal(silentEdgeRes.status, 0, `silent compute with base table named enriched-dataset.jsonl failed: ${silentEdgeRes.stderr}`);
  assert.equal(fs.readFileSync(edgeBase, 'utf8'), edgeBaseBefore, 'pre-clean MUST NOT delete base table named enriched-dataset.jsonl');
});

test('Slice 2b: relative --out-dataset resolves strictly inside runDir regardless of same-named file in process.cwd(), and stale default enriched-dataset.jsonl is pre-cleaned on failure or non-writing compute', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-w2-s2b-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const env = await scaffoldNormalizedRun(tmp, 'note_id,brand,likes\nn1,BrandA,1000\nn2,BrandB,2000\n');

  const enrichScript = path.join(env.runDir, 'work', 'enrich.mjs');
  fs.writeFileSync(enrichScript, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'analysis-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
fs.writeFileSync(
  process.env.QUANTI_DERIVED_OUT,
  rows.map((r) => JSON.stringify({ record_id: r.record_id, tier: r.likes >= 1500 ? 'high' : 'low' })).join('\\n') + '\\n',
);
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 's2b-enrich' },
  results: { n: { contract_id: 'c1', kind: 'scalar', value: rows.length } },
}));
`, 'utf8');

  // 1. CWD-independent relative --out-dataset resolution: same-named file in cwd MUST NOT hijack or block resolution!
  const cwdDir = path.join(tmp, 'unrelated-cwd');
  fs.mkdirSync(cwdDir, { recursive: true });
  const cwdSentinelPath = path.join(cwdDir, 'custom-snap.jsonl');
  const cwdSentinelContent = 'DO_NOT_TOUCH_CWD_SENTINEL\n';
  fs.writeFileSync(cwdSentinelPath, cwdSentinelContent, 'utf8');

  const cwdRes = await runQuanti([
    'compute',
    '--script', enrichScript,
    '--run-dir', env.runDir,
    '--out-dataset', 'custom-snap.jsonl',
  ], { cwd: cwdDir });
  assert.equal(cwdRes.status, 0, `relative --out-dataset with same-named file in cwd MUST succeed: ${cwdRes.stderr}`);
  assert.equal(fs.readFileSync(cwdSentinelPath, 'utf8'), cwdSentinelContent, 'same-named file in cwd must remain untouched');
  const runTargetPath = path.join(env.runDir, 'custom-snap.jsonl');
  assert.equal(fs.existsSync(runTargetPath), true, 'relative --out-dataset must write inside runDir');
  const cwdDoc = JSON.parse(fs.readFileSync(path.join(env.runDir, 'analysis-results.json'), 'utf8'));
  assert.equal(cwdDoc.computation_trace.enriched_dataset.path, 'custom-snap.jsonl');

  // 2. Stale default <run-dir>/enriched-dataset.jsonl MUST be removed when a subsequent compute fails
  const defaultEnriched = path.join(env.runDir, 'enriched-dataset.jsonl');
  assert.equal((await runQuanti(['compute', '--script', enrichScript, '--run-dir', env.runDir])).status, 0);
  assert.equal(fs.existsSync(defaultEnriched), true);

  const failingScript = path.join(env.runDir, 'work', 'fail.mjs');
  fs.writeFileSync(failingScript, 'process.exit(1);\n', 'utf8');
  const failRes = await runQuanti(['compute', '--script', failingScript, '--run-dir', env.runDir]);
  assert.notEqual(failRes.status, 0);
  assert.equal(fs.existsSync(defaultEnriched), false, 'stale default enriched-dataset.jsonl must be removed when subsequent compute fails');

  // 3. Stale default <run-dir>/enriched-dataset.jsonl MUST be removed when a subsequent compute stops writing QUANTI_DERIVED_OUT
  assert.equal((await runQuanti(['compute', '--script', enrichScript, '--run-dir', env.runDir])).status, 0);
  assert.equal(fs.existsSync(defaultEnriched), true);

  const noDerivedScript = path.join(env.runDir, 'work', 'no_derived.mjs');
  fs.writeFileSync(noDerivedScript, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 's2b-noderived' },
  results: { n: { contract_id: 'c1', kind: 'scalar', value: 2 } },
}));
`, 'utf8');
  const noDerivedRes = await runQuanti(['compute', '--script', noDerivedScript, '--run-dir', env.runDir]);
  assert.equal(noDerivedRes.status, 0, noDerivedRes.stderr);
  assert.equal(fs.existsSync(defaultEnriched), false, 'stale default enriched-dataset.jsonl must be removed when subsequent compute stops writing QUANTI_DERIVED_OUT');
});

test('Slice 3: merge guardrails block duplicate/unknown record_id, NaN/Infinity, immutable origin/system columns (even with --conflict-prefix), and resolve upstream non-origin derived collisions only with --conflict-prefix', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-w2-s3-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const env = await scaffoldNormalizedRun(tmp, [
    'note_id,brand,likes,text,context,locator',
    'n1,BrandA,1000,体验不错,情境A,loc-1',
    'n2,BrandB,2000,略有卡顿,情境B,loc-2',
    'n3,BrandA,3000,非常稳定,情境C,loc-3',
  ].join('\n') + '\n');
  const baseRows = readJsonl(env.baseDatasetPath);
  const r0 = baseRows[0].record_id;
  const r1 = baseRows[1].record_id;

  const runSidecarRaw = async (label, rawText, extraFlags = []) => {
    const scriptPath = path.join(env.runDir, 'work', `bad_${label}.mjs`);
    fs.writeFileSync(scriptPath, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_DERIVED_OUT, ${JSON.stringify(rawText)}, 'utf8');
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 's3-${label}' },
  results: { n: { contract_id: 'c1', kind: 'scalar', value: 3 } },
}));
`, 'utf8');
    return runQuanti([
      'compute',
      '--script', scriptPath,
      '--run-dir', env.runDir,
      '--out', path.join(env.runDir, `out-${label}.json`),
      ...extraFlags,
    ]);
  };

  // 3a. Duplicate record_id -> BLOCKED
  const dupRes = await runSidecarRaw('dup', [
    JSON.stringify({ record_id: r0, tier: 'a' }),
    JSON.stringify({ record_id: r0, tier: 'b' }),
  ].join('\n') + '\n');
  assert.notEqual(dupRes.status, 0);
  assert.match(dupRes.stderr, /重复 record_id/);

  // 3b. Unknown record_id -> BLOCKED
  const unkRes = await runSidecarRaw('unk', JSON.stringify({ record_id: 'r_nonexistent_999', tier: 'a' }) + '\n');
  assert.notEqual(unkRes.status, 0);
  assert.match(unkRes.stderr, /不存在于基表/);

  // 3c. Blank & non-string record_id -> BLOCKED
  const blankIdRes = await runSidecarRaw('blank_id', JSON.stringify({ record_id: '', tier: 'a' }) + '\n');
  assert.notEqual(blankIdRes.status, 0);
  const numIdRes = await runSidecarRaw('num_id', JSON.stringify({ record_id: 123, tier: 'a' }) + '\n');
  assert.notEqual(numIdRes.status, 0);

  // 3d. Non-finite values: Python json.dumps(float("nan") / float("inf")) AND JSON overflow 1e309 -> BLOCKED
  const pyNanScript = path.join(env.runDir, 'work', 'py_nan.py');
  fs.writeFileSync(pyNanScript, `
import json, os
with open(os.environ["QUANTI_DERIVED_OUT"], "w", encoding="utf-8") as fh:
    fh.write(json.dumps({"record_id": ${JSON.stringify(r0)}, "score": float("nan")}) + "\\n")
with open(os.environ["QUANTI_OUT"], "w", encoding="utf-8") as ofh:
    json.dump({"schema_version": "3.1", "input": {"transformation_version": "nan-v1"}, "results": {"n": {"contract_id": "c1", "kind": "scalar", "value": 3}}}, ofh)
`, 'utf8');
  const pyNanRes = await runQuanti(['compute', '--script', pyNanScript, '--run-dir', env.runDir, '--out', path.join(env.runDir, 'out-py-nan.json')]);
  assert.notEqual(pyNanRes.status, 0);
  assert.match(pyNanRes.stderr, /NaN|Infinity|非有限数/);

  const pyInfScript = path.join(env.runDir, 'work', 'py_inf.py');
  fs.writeFileSync(pyInfScript, `
import json, os
with open(os.environ["QUANTI_DERIVED_OUT"], "w", encoding="utf-8") as fh:
    fh.write(json.dumps({"record_id": ${JSON.stringify(r0)}, "score": float("inf")}) + "\\n")
with open(os.environ["QUANTI_OUT"], "w", encoding="utf-8") as ofh:
    json.dump({"schema_version": "3.1", "input": {"transformation_version": "inf-v1"}, "results": {"n": {"contract_id": "c1", "kind": "scalar", "value": 3}}}, ofh)
`, 'utf8');
  const pyInfRes = await runQuanti(['compute', '--script', pyInfScript, '--run-dir', env.runDir, '--out', path.join(env.runDir, 'out-py-inf.json')]);
  assert.notEqual(pyInfRes.status, 0);
  assert.match(pyInfRes.stderr, /NaN|Infinity|非有限数/);

  const overflowRes = await runSidecarRaw('overflow_inf', `{"record_id":${JSON.stringify(r0)},"score":1e309}\n`);
  assert.notEqual(overflowRes.status, 0);
  assert.match(overflowRes.stderr, /Infinity|非有限数/);

  // 3e. Malformed JSONL & zero-derived-columns sidecar -> BLOCKED
  const malformedRes = await runSidecarRaw('malformed', '{"record_id": broken\n');
  assert.notEqual(malformedRes.status, 0);
  const noColsRes = await runSidecarRaw('nocols', JSON.stringify({ record_id: r0 }) + '\n');
  assert.notEqual(noColsRes.status, 0);

  // 3f. Immutable system & origin columns MUST be blocked BOTH without AND WITH --conflict-prefix!
  for (const col of ['row_id', 'source_id', 'source_file', 'text', 'context', 'locator', 'likes', 'brand']) {
    const payload = JSON.stringify({ record_id: r0, [col]: 'tampered' }) + '\n';
    const rNoPrefix = await runSidecarRaw(`imm_${col}`, payload);
    assert.notEqual(rNoPrefix.status, 0, `overwriting immutable column ${col} MUST fail without prefix`);
    assert.match(rNoPrefix.stderr, /不可变原始列|系统/);

    const rWithPrefix = await runSidecarRaw(`imm_pref_${col}`, payload, ['--conflict-prefix', 'quanti_']);
    assert.notEqual(rWithPrefix.status, 0, `overwriting immutable column ${col} MUST STILL fail even with --conflict-prefix`);
    assert.match(rWithPrefix.stderr, /不可变原始列|系统/);
  }

  // 3g. Upstream non-origin derived column (from Quali --from-quali-analysis) vs Quali origin column:
  const qBase = path.join(tmp, 'quali-to-quanti');
  const qRaw = path.join(qBase, 'raw');
  const qDir = path.join(qBase, 'quali-run');
  const quantiDir = path.join(qBase, 'quanti-run');
  fs.mkdirSync(qRaw, { recursive: true });
  fs.mkdirSync(qDir, { recursive: true });
  fs.mkdirSync(path.join(quantiDir, 'work'), { recursive: true });

  fs.writeFileSync(path.join(qRaw, 'nps.csv'), 'id,nps_score,body\nr1,2,续费无提醒\nr2,9,提醒清晰\nr3,4,离线冲突\n', 'utf8');
  const qNormLines = [
    { record_id: 'ds1__r1', source_id: 'ds1', dataset_id: 'ds1', locator: 'r1', actor_identity: 'U1', identity_status: 'verified', evidence_role: 'survey_open_ended', text: '续费无提醒', context: 'Q2', raw_meta: { nps_score: 2 } },
    { record_id: 'ds1__r2', source_id: 'ds1', dataset_id: 'ds1', locator: 'r2', actor_identity: 'U2', identity_status: 'verified', evidence_role: 'survey_open_ended', text: '提醒清晰', context: 'Q2', raw_meta: { nps_score: 9 } },
    { record_id: 'ds1__r3', source_id: 'ds1', dataset_id: 'ds1', locator: 'r3', actor_identity: 'U3', identity_status: 'verified', evidence_role: 'survey_open_ended', text: '离线冲突', context: 'Q2', raw_meta: { nps_score: 4 } },
  ];
  // analysis-dataset.jsonl adds upstream Quali derived columns: primary_code, codes, AND custom semantic column `quali_sentiment`
  const qDatasetLines = [
    { record_id: 'ds1__r1', primary_code: 'billing', codes: ['billing'], quali_sentiment: 'negative' },
    { record_id: 'ds1__r2', primary_code: 'billing', codes: ['billing'], quali_sentiment: 'positive' },
    { record_id: 'ds1__r3', primary_code: 'sync', codes: ['sync'], quali_sentiment: 'negative' },
  ];
  fs.writeFileSync(path.join(qDir, 'normalized-corpus.jsonl'), qNormLines.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(qDir, 'analysis-dataset.jsonl'), qDatasetLines.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(qDir, 'report.md'), '# Quali\n\nDemo.\n', 'utf8');

  const qSi = path.join(qDir, 'source-index.json');
  assert.equal((await invokeFactCheck(['ledger', 'init', qSi, '--source-root', '..'])).status, 0);
  assert.equal((await invokeFactCheck(['ledger', 'register', qSi, '--json-stdin', '--stamp', '--strict-files'], {
    stdin: JSON.stringify([{
      source_id: 'ds1',
      origin: { path: 'raw/nps.csv' },
      provenance: 'source',
      coverage: { status: 'full', read_scope: null, reason: null, impact_if_incomplete: null },
      audit_layer: {
        mode: 'normalized_corpus',
        path: 'normalized-corpus.jsonl',
        method: 'planners-quali-box/ingest',
        snapshot_sha256: 'a'.repeat(64),
      },
      meta: { kind: 'corpus', role: '原始样本' },
    }]),
  })).status, 0);
  const qArts = [
    { role: 'analysis_dataset', path: 'analysis-dataset.jsonl' },
    { role: 'report_markdown', path: 'report.md' },
  ];
  fs.writeFileSync(path.join(qDir, 'verified-analysis.json'), JSON.stringify({
    contract_version: 'verified-analysis/1.0.0',
    source_id: 'quali-nps',
    report_path: 'report.md',
    kind: 'document',
    role: '定性编码',
    method: 'planners-quali-box/v4',
    source_index: 'source-index.json',
    derived_from_sources: ['ds1'],
    artifacts: qArts,
  }, null, 2));
  assert.equal((await invokeFactCheck(
    ['ledger', 'register', qSi, '--json-stdin', '--stamp', '--strict-files'],
    {
      stdin: JSON.stringify({
        source_id: 'quali-nps',
        origin: { path: 'quali-run/report.md' },
        provenance: 'verified_derived',
        coverage: { status: 'full', read_scope: null, reason: null, impact_if_incomplete: null },
        audit_layer: {
          mode: 'verified_analysis',
          path: 'verified-analysis.json',
          method: 'planners-quali-box/v4',
          artifacts: qArts,
          derived_from_sources: ['ds1'],
        },
        meta: { kind: 'document', role: '定性编码' },
      }),
    },
  )).status, 0);

  const qNormRes = await runQuanti([
    'normalize',
    '--from-quali-analysis', qDir,
    '--output', quantiDir,
  ], { cwd: qBase });
  assert.equal(qNormRes.status, 0, `normalize --from-quali-analysis failed: ${qNormRes.stderr}`);

  // Script tries to emit colliding upstream derived columns `quali_sentiment` & `primary_code` for 2 of 3 rows
  const collScript = path.join(quantiDir, 'work', 'coll.mjs');
  fs.writeFileSync(collScript, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_DERIVED_OUT, [
  JSON.stringify({ record_id: 'ds1__r1', quali_sentiment: 'score_low', primary_code: 're_billing', fresh_col: 1 }),
  JSON.stringify({ record_id: 'ds1__r2', quali_sentiment: 'score_high', primary_code: 're_billing', fresh_col: 2 }),
].join('\\n') + '\\n');
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'coll-v1' },
  results: { n: { contract_id: 'c1', kind: 'scalar', value: 3 } },
}));
`, 'utf8');

  // Without --conflict-prefix -> MUST FAIL loudly!
  const collBlockRes = await runQuanti(['compute', '--script', collScript, '--run-dir', quantiDir]);
  assert.notEqual(collBlockRes.status, 0, 'upstream derived column collision MUST fail without --conflict-prefix');
  assert.match(collBlockRes.stderr, /quali_sentiment|冲突|conflict-prefix/);

  // With --conflict-prefix quanti_ -> SUCCEEDS, preserves upstream columns untouched, writes prefixed columns across ALL rows!
  const collOkRes = await runQuanti([
    'compute', '--script', collScript, '--run-dir', quantiDir, '--conflict-prefix', 'quanti_',
  ]);
  assert.equal(collOkRes.status, 0, `compute with --conflict-prefix failed: ${collOkRes.stderr}`);
  const mergedQualiRows = readJsonl(path.join(quantiDir, 'enriched-dataset.jsonl'));
  assert.equal(mergedQualiRows.length, 3);
  // Upstream columns MUST remain untouched!
  assert.deepEqual(mergedQualiRows.map((r) => r.quali_sentiment), ['negative', 'positive', 'negative']);
  assert.deepEqual(mergedQualiRows.map((r) => r.primary_code), ['billing', 'billing', 'sync']);
  // Prefixed columns written consistently, unmatched row gets null!
  assert.deepEqual(mergedQualiRows.map((r) => r.quanti_quali_sentiment), ['score_low', 'score_high', null]);
  assert.deepEqual(mergedQualiRows.map((r) => r.quanti_primary_code), ['re_billing', 're_billing', null]);
  assert.deepEqual(mergedQualiRows.map((r) => r.fresh_col), [1, 2, null]);
  const qResDoc = JSON.parse(fs.readFileSync(path.join(quantiDir, 'analysis-results.json'), 'utf8'));
  assert.deepEqual(
    qResDoc.computation_trace.enriched_dataset.derived_columns,
    ['quanti_quali_sentiment', 'quanti_primary_code', 'fresh_col'],
  );

  // Origin column `nps_score` (from Quali raw_meta) MUST STILL be blocked even WITH --conflict-prefix!
  const originCollScript = path.join(quantiDir, 'work', 'origin_coll.mjs');
  fs.writeFileSync(originCollScript, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_DERIVED_OUT, JSON.stringify({ record_id: 'ds1__r1', nps_score: 99 }) + '\\n');
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'origin-coll-v1' },
  results: { n: { contract_id: 'c1', kind: 'scalar', value: 3 } },
}));
`, 'utf8');
  const originCollRes = await runQuanti([
    'compute', '--script', originCollScript, '--run-dir', quantiDir, '--conflict-prefix', 'quanti_',
  ]);
  assert.notEqual(originCollRes.status, 0, 'origin column from Quali raw_meta MUST remain immutable even with --conflict-prefix');
  assert.match(originCollRes.stderr, /不可变原始列|系统/);
});

function makeClassificationAudit(recordIds, { status = 'passed', round2Agreed = true } = {}) {
  return {
    schema_version: '2.0',
    sample_plan: '分层抽取全量 4 条微样本执行两轮独立语义复核。',
    agreement_threshold: 0.85,
    kappa_threshold: 0.75,
    macro_f1_threshold: 0.8,
    threshold_rationale: '项目确认：用于行级内容分类回写需满足一致率≥85%、Cohen κ≥0.75 且宏平均 F1≥0.80。',
    review_rounds: [
      {
        round: 1,
        summary: '首轮抽检',
        sampled_rows: [
          {
            record_id: recordIds[0],
            initial_label: '种草',
            reviewed_label: '测评',
            agreed: false,
            note: '边界含参数对比',
          },
          {
            record_id: recordIds[1],
            initial_label: '种草',
            reviewed_label: '种草',
            agreed: true,
            note: '一致',
          },
          {
            record_id: recordIds[2],
            initial_label: '测评',
            reviewed_label: '测评',
            agreed: true,
            note: '一致',
          },
          {
            record_id: recordIds[3],
            initial_label: '种草',
            reviewed_label: '种草',
            agreed: true,
            note: '一致',
          },
        ],
      },
      {
        round: 2,
        summary: '二轮复核',
        sampled_rows: [
          {
            record_id: recordIds[0],
            initial_label: '测评',
            reviewed_label: '测评',
            agreed: true,
            note: '一致',
          },
          {
            record_id: recordIds[1],
            initial_label: '种草',
            reviewed_label: round2Agreed ? '种草' : '测评',
            agreed: round2Agreed,
            note: round2Agreed ? '一致' : '仍存在边界分歧',
          },
          {
            record_id: recordIds[2],
            initial_label: '测评',
            reviewed_label: round2Agreed ? '测评' : '种草',
            agreed: round2Agreed,
            note: round2Agreed ? '一致' : '二轮分歧',
          },
          {
            record_id: recordIds[3],
            initial_label: '种草',
            reviewed_label: '种草',
            agreed: true,
            note: '一致',
          },
        ],
      },
    ],
    revision_delta: {
      changed_rows: 1,
      total_rows: 4,
      share_changed: 0.25,
      class_shift_summary: '1/4 样本调整标签。',
    },
    disagreements: ['边界样本在种草与测评间存在分歧'],
    baseline_alignment: { has_baseline: false },
    status,
  };
}

function makeMinimalStandardPlanAndSpec(runDir, { classificationEnabled = false, exploratoryClaim = false } = {}) {
  const plan = {
    schema_version: '1.0',
    context_id: 'w2-enriched-test',
    tier: 'standard',
    decision_question: '不同内容类型在互动表现上是否存在差异？',
    decision_context: {
      known: ['拥有 4 条标准化笔记样本'],
      unknown: ['缺少曝光成本字段'],
    },
    primary_method: 'descriptive-comparative',
    secondary_methods: [],
    classification_enabled: classificationEnabled,
    viability: { status: 'ok', fatal_override_approved: false, fork_scope: null },
    dedup_policy: { entity_key: null, policy: 'none' },
    metric_contracts: [
      {
        contract_id: 'note-count',
        observation_unit: '笔记',
        definition: '样本笔记数',
        denominator: null,
        allowed_uses: ['规模描述'],
        forbidden_uses: ['因果推断'],
      },
      {
        contract_id: 'avg-likes',
        observation_unit: '笔记',
        definition: '平均点赞数',
        denominator: '样本笔记数',
        allowed_uses: ['描述对比'],
        forbidden_uses: ['因果推断'],
      },
    ],
    planned_views: [
      { view_id: 'brand-likes-bar', relation: '品牌与平均点赞对比', status: 'keep', omission_reason: null },
    ],
    confirmation_scope: '用户已确认基于当前样本做描述性对比与行级分层回写，不做因果推断。',
  };
  const planPath = path.join(runDir, 'plan.json');
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 2), 'utf8');

  const spec = {
    schema_version: '3.1',
    context_id: 'w2-enriched-test',
    title: '笔记分层表现诊断',
    subtitle: '行级衍生列回写与验真闭环测试。',
    tier: 'standard',
    confirmation_scope: '用户已确认基于当前样本做描述性对比与行级分层回写，不做因果推断。',
    meta: { 样本规模: '{{metric:total_notes}}' },
    metrics: {
      total_notes: { result_id: 'total_notes', format: 'number', digits: 0, unit: '篇' },
      avg_likes: { result_id: 'avg_likes', format: 'number', digits: 0, unit: '赞' },
    },
    facts: [
      {
        fact_id: 'f-scale',
        type: 'fact',
        robustness_status: 'verified',
        title: '样本规模与均值概览',
        text: '共纳入 {{metric:total_notes}}，平均点赞为 {{metric:avg_likes}}。',
        result_refs: ['total_notes', 'avg_likes', 'brand_likes_series'],
        source: '规范化笔记样本',
        limitations: ['样本量较小'],
      },
    ],
    judgments: [
      {
        judgment_id: 'j-scale',
        title: '当前样本呈现分层互动差异，建议先补齐样本再决策',
        fact_refs: ['f-scale'],
        result_refs: ['total_notes', 'avg_likes'],
        interpretation: '样本均值达到 {{metric:avg_likes}}，需结合分群进一步验证。',
        decision_change: '暂缓全量调整策略，待扩大样本复核。',
        counterevidence: ['样本仅 {{metric:total_notes}}，单条波动影响大。'],
        limitation: '仅反映当前描述性样本，不证明因果关系。',
        claim_status: exploratoryClaim ? 'exploratory' : 'conditional',
        action_status: 'data-needed',
        action: '补充更多周期样本后再评估策略动作。',
      },
    ],
    hero: {
      judgment_id: 'j-scale',
      eyebrow: 'DECISION REPORT',
      answer: '当前共纳入 {{metric:total_notes}}，均值 {{metric:avg_likes}}，需补齐样本后再决策。',
      evidence: ['样本量 {{metric:total_notes}}，平均点赞 {{metric:avg_likes}}。'],
      kpis: [
        { label: '样本规模', metric: 'total_notes', note: '全量入库' },
        { label: '平均点赞', metric: 'avg_likes', note: '描述均值' },
      ],
      conclusions: [{ judgment_id: 'j-scale', summary: '待补齐样本复核。', target: 'sec-scale' }],
    },
    sections: [
      {
        id: 'sec-scale',
        judgment_id: 'j-scale',
        nav: '分层概览',
        lede: '核对样本规模与各品牌平均点赞。',
        charts: [
          {
            view_id: 'brand-likes-bar',
            type: 'bar',
            kicker: 'LIKES',
            title: '各品牌平均点赞对比',
            reading_guide: '比较两品牌平均点赞柱长差异。',
            result_refs: ['avg_likes'],
            data_ref: 'brand_likes_series',
            source: '规范化笔记样本',
            denominator: '全部样本笔记',
            note: '仅作描述性对比。',
          },
        ],
      },
    ],
    methodology: [{ title: '方法与确认范围', content: ['方案确认已锁定仅做描述性对比。'] }],
  };
  fs.writeFileSync(path.join(runDir, 'report-spec.json'), JSON.stringify(spec, null, 2), 'utf8');
  return { plan, spec };
}

test('Slice 4: exploratory_columns auto-derivation from classification-audit.json, __meta__ explicit declaration, and anti-drop verification in compute --verify & check', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-w2-s4-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const env = await scaffoldNormalizedRun(tmp, [
    'note_id,brand,likes,saves,text',
    'n1,BrandA,1200,300,横向对比实测参数',
    'n2,BrandA,800,100,种草好物分享',
    'n3,BrandB,1600,400,深度测评报告',
    'n4,BrandB,400,50,日常种草体验',
  ].join('\n') + '\n');
  const baseRows = readJsonl(env.baseDatasetPath);
  const rids = baseRows.map((r) => r.record_id);

  makeMinimalStandardPlanAndSpec(env.runDir, { classificationEnabled: true, exploratoryClaim: true });

  const classifyScript = path.join(env.runDir, 'work', 'classify.mjs');
  fs.writeFileSync(classifyScript, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'analysis-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
const labels = ['测评', '种草', '测评', '种草'];
// Intentionally include __meta__ attempting to pass empty exploratory_columns: []
const derivedLines = [
  JSON.stringify({ __meta__: { exploratory_columns: [] } }),
  ...rows.map((r, i) => JSON.stringify({
    record_id: r.record_id,
    content_type: labels[i],
    eng_rate: Number((r.saves / r.likes).toFixed(4)),
  })),
];
fs.writeFileSync(process.env.QUANTI_DERIVED_OUT, derivedLines.join('\\n') + '\\n');
const avgLikes = rows.reduce((a, r) => a + r.likes, 0) / rows.length;
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'cls-v1' },
  results: {
    total_notes: { contract_id: 'note-count', kind: 'scalar', value: rows.length },
    avg_likes: { contract_id: 'avg-likes', kind: 'scalar', value: avgLikes },
    brand_likes_series: {
      contract_id: 'avg-likes',
      kind: 'series',
      value: [
        { label: 'BrandA', value: 1000 },
        { label: 'BrandB', value: 1000 },
      ],
    },
  },
}, null, 2));
`, 'utf8');

  // 4a. Passing classification-audit.json -> exploratory_columns stays []
  const auditPath = path.join(env.runDir, 'classification-audit.json');
  fs.writeFileSync(auditPath, JSON.stringify(makeClassificationAudit(rids, { status: 'passed', round2Agreed: true }), null, 2));
  const passComp = await runQuanti(['compute', '--script', classifyScript, '--run-dir', env.runDir]);
  assert.equal(passComp.status, 0, `compute with passing audit failed: ${passComp.stderr}`);
  const passDoc = JSON.parse(fs.readFileSync(path.join(env.runDir, 'analysis-results.json'), 'utf8'));
  assert.deepEqual(passDoc.computation_trace.enriched_dataset.exploratory_columns, []);
  assert.equal((await runQuanti(['compute', '--verify', '--run-dir', env.runDir])).status, 0);

  // 4b. Downgraded classification-audit.json (status="exploratory", Round 2 = 50% < 85%) -> auto-tags ONLY label-matched content_type (cannot be suppressed by __meta__: [])!
  fs.writeFileSync(auditPath, JSON.stringify(makeClassificationAudit(rids, { status: 'exploratory', round2Agreed: false }), null, 2));
  const expComp = await runQuanti(['compute', '--script', classifyScript, '--run-dir', env.runDir]);
  assert.equal(expComp.status, 0, `compute with exploratory audit failed: ${expComp.stderr}`);
  const expDoc = JSON.parse(fs.readFileSync(path.join(env.runDir, 'analysis-results.json'), 'utf8'));
  assert.deepEqual(expDoc.computation_trace.enriched_dataset.exploratory_columns, ['content_type']);
  assert.equal((await runQuanti(['compute', '--verify', '--run-dir', env.runDir])).status, 0);
  const prefOk = await runQuanti(['check', env.runDir, '--stage', 'preflight', '--json']);
  assert.equal(prefOk.status, 0, `preflight check with exploratory_columns failed:\n${prefOk.stdout}\n${prefOk.stderr}`);

  // 4c. Overclaimed status="passed" with Round 2 agreement < 85% -> STILL auto-tags content_type as exploratory!
  fs.writeFileSync(auditPath, JSON.stringify(makeClassificationAudit(rids, { status: 'passed', round2Agreed: false }), null, 2));
  const overComp = await runQuanti(['compute', '--script', classifyScript, '--run-dir', env.runDir]);
  assert.equal(overComp.status, 0);
  const overDoc = JSON.parse(fs.readFileSync(path.join(env.runDir, 'analysis-results.json'), 'utf8'));
  assert.deepEqual(overDoc.computation_trace.enriched_dataset.exploratory_columns, ['content_type']);

  // Restore honest exploratory status, then manually tamper analysis-results.json to wipe exploratory_columns: [] -> BOTH compute --verify AND check --stage preflight MUST FAIL!
  fs.writeFileSync(auditPath, JSON.stringify(makeClassificationAudit(rids, { status: 'exploratory', round2Agreed: false }), null, 2));
  assert.equal((await runQuanti(['compute', '--script', classifyScript, '--run-dir', env.runDir])).status, 0);
  const resultsPath = path.join(env.runDir, 'analysis-results.json');
  const wipedDoc = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
  wipedDoc.computation_trace.enriched_dataset.exploratory_columns = [];
  fs.writeFileSync(resultsPath, JSON.stringify(wipedDoc, null, 2));

  const verWiped = await runQuanti(['compute', '--verify', '--run-dir', env.runDir]);
  assert.equal(verWiped.status, 1, 'wiping exploratory_columns under failed/downgraded classification-audit MUST fail compute --verify');
  assert.match(verWiped.stdout, /enriched_dataset_exploratory_columns_missing/);

  const chkWiped = await runQuanti(['check', env.runDir, '--stage', 'preflight', '--json']);
  assert.equal(chkWiped.status, 1, 'wiping exploratory_columns under failed/downgraded classification-audit MUST fail check --stage preflight');
  assert.match(chkWiped.stdout, /enriched_dataset_exploratory_columns_missing/);

  // 4d. Failed audit with non-overlapping derived column values -> conservative fallback marks ALL derived columns exploratory
  fs.writeFileSync(auditPath, JSON.stringify(makeClassificationAudit(rids, { status: 'failed', round2Agreed: false }), null, 2));
  const fallbackScript = path.join(env.runDir, 'work', 'fallback_cls.mjs');
  fs.writeFileSync(fallbackScript, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'analysis-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
fs.writeFileSync(
  process.env.QUANTI_DERIVED_OUT,
  rows.map((r) => JSON.stringify({ record_id: r.record_id, bucket_code: r.likes >= 1000 ? 'B1' : 'B2', score_idx: r.saves })).join('\\n') + '\\n',
);
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'fb-v1' },
  results: { total_notes: { contract_id: 'note-count', kind: 'scalar', value: rows.length } },
}));
`, 'utf8');
  const fbRes = await runQuanti(['compute', '--script', fallbackScript, '--run-dir', env.runDir]);
  assert.equal(fbRes.status, 0, `fallback compute failed: ${fbRes.stderr}`);
  const fbDoc = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
  assert.deepEqual(fbDoc.computation_trace.enriched_dataset.exploratory_columns, ['bucket_code', 'score_idx']);

  // 4e. Without classification-audit.json, script explicit __meta__.exploratory_columns works cleanly
  fs.rmSync(auditPath, { force: true });
  const explicitMetaScript = path.join(env.runDir, 'work', 'explicit_meta.mjs');
  fs.writeFileSync(explicitMetaScript, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'analysis-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
fs.writeFileSync(process.env.QUANTI_DERIVED_OUT, [
  JSON.stringify({ __meta__: { exploratory_columns: ['rough_tier'] } }),
  ...rows.map((r) => JSON.stringify({ record_id: r.record_id, rough_tier: 't1', clean_metric: r.likes * 2 })),
].join('\\n') + '\\n');
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'meta-v1' },
  results: { total_notes: { contract_id: 'note-count', kind: 'scalar', value: rows.length } },
}));
`, 'utf8');
  const metaRes = await runQuanti(['compute', '--script', explicitMetaScript, '--run-dir', env.runDir]);
  assert.equal(metaRes.status, 0, `explicit __meta__ compute failed: ${metaRes.stderr}`);
  const metaDoc = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
  assert.deepEqual(metaDoc.computation_trace.enriched_dataset.exploratory_columns, ['rough_tier']);

  // 4f. Anti-drop bypass guard: under a failed audit with non-overlapping labels (auditMatched=[]),
  //     naming an unrelated column in __meta__.exploratory_columns MUST NOT bypass marking ALL derived columns exploratory!
  fs.writeFileSync(auditPath, JSON.stringify(makeClassificationAudit(rids, { status: 'failed', round2Agreed: false }), null, 2));
  const bypassScript = path.join(env.runDir, 'work', 'bypass_cls.mjs');
  fs.writeFileSync(bypassScript, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'analysis-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
fs.writeFileSync(process.env.QUANTI_DERIVED_OUT, [
  JSON.stringify({ __meta__: { exploratory_columns: ['score_idx'] } }),
  ...rows.map((r) => JSON.stringify({ record_id: r.record_id, bucket_code: r.likes >= 1000 ? 'B1' : 'B2', score_idx: r.saves })),
].join('\\n') + '\\n');
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'bypass-v1' },
  results: { total_notes: { contract_id: 'note-count', kind: 'scalar', value: rows.length } },
}));
`, 'utf8');
  const bypassRes = await runQuanti(['compute', '--script', bypassScript, '--run-dir', env.runDir]);
  assert.equal(bypassRes.status, 0, `bypass test compute failed: ${bypassRes.stderr}`);
  const bypassDoc = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
  assert.deepEqual(
    bypassDoc.computation_trace.enriched_dataset.exploratory_columns,
    ['bucket_code', 'score_idx'],
    'naming score_idx in __meta__ MUST NOT bypass failed-audit enforcement on bucket_code',
  );
  // Tamper exploratory_columns down to ['score_idx'] -> BOTH compute --verify and check MUST fail!
  bypassDoc.computation_trace.enriched_dataset.exploratory_columns = ['score_idx'];
  fs.writeFileSync(resultsPath, JSON.stringify(bypassDoc, null, 2));
  const verBypass = await runQuanti(['compute', '--verify', '--run-dir', env.runDir]);
  assert.equal(verBypass.status, 1, 'dropping bucket_code under failed audit MUST fail compute --verify');
  assert.match(verBypass.stdout, /enriched_dataset_exploratory_columns_missing/);
  const chkBypass = await runQuanti(['check', env.runDir, '--stage', 'preflight', '--json']);
  assert.equal(chkBypass.status, 1, 'dropping bucket_code under failed audit MUST fail check --stage preflight');
  assert.match(chkBypass.stdout, /enriched_dataset_exploratory_columns_missing/);

  // 4g. Canonical audit consistency: status="passed" with an inconsistent row (initial !== reviewed yet agreed=true)
  //     MUST fail BOTH check (classification_audit_status_overclaimed) and compute (marks content_type exploratory)
  const badAgreedAudit = makeClassificationAudit(rids, { status: 'passed', round2Agreed: true });
  badAgreedAudit.review_rounds[1].sampled_rows[0].reviewed_label = '种草'; // contradicts initial_label='测评' while agreed=true!
  fs.writeFileSync(auditPath, JSON.stringify(badAgreedAudit, null, 2));
  assert.equal((await runQuanti(['compute', '--script', classifyScript, '--run-dir', env.runDir])).status, 0);
  const badAgreedDoc = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
  assert.deepEqual(badAgreedDoc.computation_trace.enriched_dataset.exploratory_columns, ['content_type']);
  const chkBadAgreed = await runQuanti(['check', env.runDir, '--stage', 'preflight', '--json']);
  assert.equal(chkBadAgreed.status, 1);
  assert.match(chkBadAgreed.stdout, /classification_row_consistency/);
  assert.match(chkBadAgreed.stdout, /classification_audit_status_overclaimed/);

  // 4h. Optional plan.json exploratory_columns propagates automatically without audit/__meta__ and cannot be dropped
  fs.rmSync(auditPath, { force: true });
  makeMinimalStandardPlanAndSpec(env.runDir, { classificationEnabled: false, exploratoryClaim: false });
  const planPath = path.join(env.runDir, 'plan.json');
  const planDoc = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  planDoc.exploratory_columns = ['rough_tag'];
  fs.writeFileSync(planPath, JSON.stringify(planDoc, null, 2));
  const designPlanExp = await runQuanti(['check', env.runDir, '--stage', 'design', '--json']);
  assert.equal(designPlanExp.status, 0, `plan.json with exploratory_columns must pass design gate:\n${designPlanExp.stdout}`);

  const planExpScript = path.join(env.runDir, 'work', 'plan_exp.mjs');
  fs.writeFileSync(planExpScript, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'analysis-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
fs.writeFileSync(
  process.env.QUANTI_DERIVED_OUT,
  rows.map((r) => JSON.stringify({ record_id: r.record_id, rough_tag: 'candidate', clean_score: r.likes })).join('\\n') + '\\n',
);
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'plan-exp-v1' },
  results: { total_notes: { contract_id: 'note-count', kind: 'scalar', value: rows.length } },
}));
`, 'utf8');
  const planExpComp = await runQuanti(['compute', '--script', planExpScript, '--run-dir', env.runDir]);
  assert.equal(planExpComp.status, 0, `compute with plan.json exploratory_columns failed: ${planExpComp.stderr}`);
  const planExpDoc = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
  assert.deepEqual(planExpDoc.computation_trace.enriched_dataset.exploratory_columns, ['rough_tag']);
  assert.equal((await runQuanti(['compute', '--verify', '--run-dir', env.runDir])).status, 0);

  // Tamper exploratory_columns: [] -> MUST fail BOTH compute --verify and check --stage preflight!
  planExpDoc.computation_trace.enriched_dataset.exploratory_columns = [];
  fs.writeFileSync(resultsPath, JSON.stringify(planExpDoc, null, 2));
  const verPlanDrop = await runQuanti(['compute', '--verify', '--run-dir', env.runDir]);
  assert.equal(verPlanDrop.status, 1, 'dropping plan.json exploratory_columns MUST fail compute --verify');
  assert.match(verPlanDrop.stdout, /enriched_dataset_exploratory_columns_missing/);
  const chkPlanDrop = await runQuanti(['check', env.runDir, '--stage', 'preflight', '--json']);
  assert.equal(chkPlanDrop.status, 1, 'dropping plan.json exploratory_columns MUST fail check --stage preflight');
  assert.match(chkPlanDrop.stdout, /enriched_dataset_exploratory_columns_missing/);
});

test('Slice 5: compute --verify and check --stage preflight|final verify enriched_dataset end-to-end and block tamper, truncation, deletion, path-traversal, base drift, record_id/origin mutation & schema violations', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-w2-s5-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const env = await scaffoldNormalizedRun(tmp, [
    'note_id,brand,likes,saves,text',
    'n1,BrandA,1200,300,实测缓震好',
    'n2,BrandA,800,100,通勤略硬',
    'n3,BrandB,1600,400,高藏低赞爆文',
    'n4,BrandB,400,50,普通分享',
  ].join('\n') + '\n');

  makeMinimalStandardPlanAndSpec(env.runDir, { classificationEnabled: false, exploratoryClaim: false });

  const scriptPath = path.join(env.runDir, 'work', 'calc_s5.mjs');
  fs.writeFileSync(scriptPath, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'analysis-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
fs.writeFileSync(
  process.env.QUANTI_DERIVED_OUT,
  rows.map((r) => JSON.stringify({
    record_id: r.record_id,
    viral_tier: r.likes >= 1200 ? 'top' : 'base',
    eng_rate: Number((r.saves / r.likes).toFixed(4)),
  })).join('\\n') + '\\n',
);
const avgLikes = rows.reduce((a, r) => a + r.likes, 0) / rows.length;
const brandAvg = (b) => {
  const sub = rows.filter((r) => r.brand === b);
  return sub.reduce((a, r) => a + r.likes, 0) / sub.length;
};
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 's5-v1' },
  results: {
    total_notes: { contract_id: 'note-count', kind: 'scalar', value: rows.length },
    avg_likes: { contract_id: 'avg-likes', kind: 'scalar', value: avgLikes },
    brand_likes_series: {
      contract_id: 'avg-likes',
      kind: 'series',
      value: [
        { label: 'BrandA', value: brandAvg('BrandA') },
        { label: 'BrandB', value: brandAvg('BrandB') },
      ],
    },
  },
}, null, 2));
`, 'utf8');

  // 5a. Clean full E2E: compute -> compute --verify -> preflight -> render -> final
  assert.equal((await runQuanti(['compute', '--script', scriptPath, '--run-dir', env.runDir])).status, 0);
  const verClean = await runQuanti(['compute', '--verify', '--run-dir', env.runDir]);
  assert.equal(verClean.status, 0, `clean verify failed:\n${verClean.stdout}\n${verClean.stderr}`);

  const prefClean = await runQuanti(['check', env.runDir, '--stage', 'preflight', '--json']);
  assert.equal(prefClean.status, 0, `clean preflight failed:\n${prefClean.stdout}\n${prefClean.stderr}`);
  const prefJson = JSON.parse(prefClean.stdout);
  assert.ok(
    prefJson.checks.some((c) => c.code === 'enriched_dataset_integrity' && c.ok === true),
    'check --stage preflight must record passing enriched_dataset_integrity check',
  );

  assert.equal((await runQuanti(['render', env.runDir])).status, 0);
  const finalClean = await runQuanti(['check', env.runDir, '--stage', 'final', '--no-handoff', '--json']);
  assert.equal(finalClean.status, 0, `clean final failed:\n${finalClean.stdout}\n${finalClean.stderr}`);
  const finalJson = JSON.parse(finalClean.stdout);
  assert.ok(
    finalJson.checks.some((c) => c.code === 'enriched_dataset_integrity' && c.ok === true),
    'check --stage final must record passing enriched_dataset_integrity check',
  );

  const enrichedPath = path.join(env.runDir, 'enriched-dataset.jsonl');
  const resultsPath = path.join(env.runDir, 'analysis-results.json');
  const origEnriched = fs.readFileSync(enrichedPath, 'utf8');
  const origResults = fs.readFileSync(resultsPath, 'utf8');
  const origBase = fs.readFileSync(env.baseDatasetPath, 'utf8');

  const restore = () => {
    fs.writeFileSync(enrichedPath, origEnriched, 'utf8');
    fs.writeFileSync(resultsPath, origResults, 'utf8');
    fs.writeFileSync(env.baseDatasetPath, origBase, 'utf8');
  };

  const assertAllVerifyAndCheckFail = async (label, expectedPattern) => {
    const v = await runQuanti(['compute', '--verify', '--run-dir', env.runDir]);
    assert.equal(v.status, 1, `${label}: compute --verify MUST fail`);
    assert.match(v.stdout + v.stderr, expectedPattern, `${label}: compute --verify mismatch`);

    const p = await runQuanti(['check', env.runDir, '--stage', 'preflight', '--json']);
    assert.equal(p.status, 1, `${label}: check --stage preflight MUST fail`);
    assert.match(p.stdout + p.stderr, expectedPattern, `${label}: preflight mismatch`);

    const f = await runQuanti(['check', env.runDir, '--stage', 'final', '--no-handoff', '--json']);
    assert.equal(f.status, 1, `${label}: check --stage final MUST fail`);
    assert.match(f.stdout + f.stderr, expectedPattern, `${label}: final mismatch`);
  };

  // 5b. Single-byte post-compute edit in enriched-dataset.jsonl -> BLOCKED
  fs.writeFileSync(enrichedPath, origEnriched.replace('"top"', '"low"'), 'utf8');
  await assertAllVerifyAndCheckFail('post-compute edit', /enriched_dataset_hash_mismatch/);
  restore();

  // 5c. Truncation (drop last row) of enriched-dataset.jsonl -> BLOCKED
  const lines = origEnriched.trim().split('\n');
  fs.writeFileSync(enrichedPath, `${lines.slice(0, -1).join('\n')}\n`, 'utf8');
  await assertAllVerifyAndCheckFail('truncation', /enriched_dataset_hash_mismatch/);
  restore();

  // 5d. Deletion of enriched-dataset.jsonl -> BLOCKED
  fs.rmSync(enrichedPath, { force: true });
  await assertAllVerifyAndCheckFail('deletion', /enriched_dataset_missing/);
  restore();

  // 5e. Path traversal in computation_trace.enriched_dataset.path (../outside.jsonl, absolute path, symlink escape) -> BLOCKED
  const outsideFile = path.join(tmp, 'outside.jsonl');
  fs.writeFileSync(outsideFile, origEnriched, 'utf8');
  for (const [lbl, badPath] of [
    ['relative traversal', '../outside.jsonl'],
    ['absolute path', outsideFile],
  ]) {
    const doc = JSON.parse(origResults);
    doc.computation_trace.enriched_dataset.path = badPath;
    fs.writeFileSync(resultsPath, JSON.stringify(doc, null, 2));
    await assertAllVerifyAndCheckFail(lbl, /enriched_dataset_path_traversal/);
    restore();
  }
  const symEscape = path.join(env.runDir, 'sym-out.jsonl');
  fs.symlinkSync(outsideFile, symEscape);
  {
    const doc = JSON.parse(origResults);
    doc.computation_trace.enriched_dataset.path = 'sym-out.jsonl';
    fs.writeFileSync(resultsPath, JSON.stringify(doc, null, 2));
    await assertAllVerifyAndCheckFail('symlink escape', /enriched_dataset_path_traversal/);
    fs.rmSync(symEscape, { force: true });
    restore();
  }

  // 5f. Base table tamper after compute -> BLOCKED
  fs.writeFileSync(env.baseDatasetPath, origBase.replace('1200', '9999'), 'utf8');
  await assertAllVerifyAndCheckFail('base table tamper', /enriched_dataset_base_table_hash_mismatch/);
  restore();

  // 5g. Sophisticated tamper: attacker edits enriched-dataset.jsonl AND rewrites ed.sha256 in analysis-results.json
  //     Case 1: drop 1 row + rewrite ed.sha256 & ed.row_count -> CAUGHT by base row_count / record_id parity!
  {
    const truncated = `${lines.slice(0, -1).join('\n')}\n`;
    fs.writeFileSync(enrichedPath, truncated, 'utf8');
    const doc = JSON.parse(origResults);
    doc.computation_trace.enriched_dataset.sha256 = sha256File(enrichedPath);
    doc.computation_trace.enriched_dataset.row_count = 3;
    fs.writeFileSync(resultsPath, JSON.stringify(doc, null, 2));
    await assertAllVerifyAndCheckFail('re-hashed row drop', /enriched_dataset_row_count_mismatch/);
    restore();
  }
  //     Case 2: swap record_id + rewrite ed.sha256 -> CAUGHT by record_id parity!
  {
    const mutatedRows = readJsonl(enrichedPath);
    mutatedRows[0].record_id = 'r_forged_00000001';
    fs.writeFileSync(enrichedPath, mutatedRows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    const doc = JSON.parse(origResults);
    doc.computation_trace.enriched_dataset.sha256 = sha256File(enrichedPath);
    fs.writeFileSync(resultsPath, JSON.stringify(doc, null, 2));
    await assertAllVerifyAndCheckFail('re-hashed record_id tamper', /enriched_dataset_record_id_mismatch/);
    restore();
  }
  //     Case 3: mutate original column (likes) + rewrite ed.sha256 -> CAUGHT by origin parity!
  {
    const mutatedRows = readJsonl(enrichedPath);
    mutatedRows[0].likes = 999999;
    fs.writeFileSync(enrichedPath, mutatedRows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    const doc = JSON.parse(origResults);
    doc.computation_trace.enriched_dataset.sha256 = sha256File(enrichedPath);
    fs.writeFileSync(resultsPath, JSON.stringify(doc, null, 2));
    await assertAllVerifyAndCheckFail('re-hashed origin column mutation', /enriched_dataset_origin_mutated/);
    restore();
  }

  // 5h. Schema additionalProperties: false enforcement on computation_trace & enriched_dataset
  {
    const doc = JSON.parse(origResults);
    doc.computation_trace.enriched_dataset.bogus_extra = true;
    fs.writeFileSync(resultsPath, JSON.stringify(doc, null, 2));
    const v = await runQuanti(['compute', '--verify', '--run-dir', env.runDir]);
    assert.equal(v.status, 1, 'unknown property in enriched_dataset MUST violate schema additionalProperties: false');
    assert.match(v.stdout, /results_schema|not allowed/i);
    restore();
  }
  {
    const doc = JSON.parse(origResults);
    doc.computation_trace.bogus_trace_prop = 'nope';
    fs.writeFileSync(resultsPath, JSON.stringify(doc, null, 2));
    const v = await runQuanti(['compute', '--verify', '--run-dir', env.runDir]);
    assert.equal(v.status, 1, 'unknown property in computation_trace MUST violate schema additionalProperties: false');
    assert.match(v.stdout, /results_schema|not allowed/i);
    restore();
  }

  // Verify clean state restored and passes again
  assert.equal((await runQuanti(['compute', '--verify', '--run-dir', env.runDir])).status, 0);

  // 5i. Backward compatibility: Standard run WITHOUT derived columns passes compute --verify + preflight + final!
  const plainScript = path.join(env.runDir, 'work', 'calc_plain.mjs');
  fs.writeFileSync(plainScript, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'analysis-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'plain-v1' },
  results: {
    total_notes: { contract_id: 'note-count', kind: 'scalar', value: rows.length },
    avg_likes: { contract_id: 'avg-likes', kind: 'scalar', value: 1000 },
    brand_likes_series: {
      contract_id: 'avg-likes',
      kind: 'series',
      value: [{ label: 'BrandA', value: 1000 }, { label: 'BrandB', value: 1000 }],
    },
  },
}, null, 2));
`, 'utf8');
  assert.equal((await runQuanti(['compute', '--script', plainScript, '--run-dir', env.runDir])).status, 0);
  assert.equal((await runQuanti(['compute', '--verify', '--run-dir', env.runDir])).status, 0);
  assert.equal((await runQuanti(['render', env.runDir])).status, 0);
  assert.equal((await runQuanti(['check', env.runDir, '--stage', 'preflight'])).status, 0);
  assert.equal((await runQuanti(['check', env.runDir, '--stage', 'final', '--no-handoff'])).status, 0);
});

test('Slice 6 (Ticket #02): check --stage final deterministically registers analysis_results & enriched analysis_dataset (with SHA-256, row_count, derived_columns, exploratory_columns) in verified-analysis.json while keeping source-index/4.0.0 schema strict', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-w2-s6-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const env = await scaffoldNormalizedRun(tmp, [
    'note_id,brand,likes,saves,text',
    'n1,BrandA,1200,300,横向对比实测参数',
    'n2,BrandA,800,100,种草好物分享',
    'n3,BrandB,1600,400,高藏低赞爆文实测',
    'n4,BrandB,400,50,日常开箱体验',
  ].join('\n') + '\n');

  makeMinimalStandardPlanAndSpec(env.runDir, { classificationEnabled: false, exploratoryClaim: false });

  const scriptPath = path.join(env.runDir, 'work', 'enrich_handoff.mjs');
  fs.writeFileSync(scriptPath, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'analysis-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
fs.writeFileSync(
  process.env.QUANTI_DERIVED_OUT,
  rows.map((r) => JSON.stringify({
    record_id: r.record_id,
    viral_tier: r.likes >= 1200 ? 'top_5pct' : 'baseline',
    eng_rate: Number((r.saves / r.likes).toFixed(4)),
  })).join('\\n') + '\\n',
);
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 's6-v1' },
  results: {
    total_notes: { contract_id: 'note-count', kind: 'scalar', value: rows.length },
    avg_likes: { contract_id: 'avg-likes', kind: 'scalar', value: 1000 },
    brand_likes_series: {
      contract_id: 'avg-likes',
      kind: 'series',
      value: [{ label: 'BrandA', value: 1000 }, { label: 'BrandB', value: 1000 }],
    },
  },
}, null, 2));
`, 'utf8');

  assert.equal((await runQuanti(['compute', '--script', scriptPath, '--run-dir', env.runDir])).status, 0);
  assert.equal((await runQuanti(['render', env.runDir])).status, 0);

  const finRes = await runQuanti(['check', env.runDir, '--stage', 'final', '--json']);
  assert.equal(finRes.status, 0, `check --stage final failed:\n${finRes.stdout}\n${finRes.stderr}`);
  const finJson = JSON.parse(finRes.stdout);
  assert.equal(finJson.handoff?.registered, true);
  assert.equal(finJson.handoff?.provenance, 'verified_derived');

  // 6a. verified-analysis.json carries exact wire shapes & disk SHA-256s for analysis_results, report_markdown, and analysis_dataset
  const vaPath = path.join(env.runDir, 'verified-analysis.json');
  const vaDoc = JSON.parse(fs.readFileSync(vaPath, 'utf8'));
  const resultsArt = vaDoc.artifacts.find((a) => a.role === 'analysis_results');
  const reportArt = vaDoc.artifacts.find((a) => a.role === 'report_markdown');
  const datasetArt = vaDoc.artifacts.find((a) => a.role === 'analysis_dataset');

  assert.deepEqual(resultsArt, {
    role: 'analysis_results',
    path: 'analysis-results.json',
    sha256: sha256File(path.join(env.runDir, 'analysis-results.json')),
  });
  assert.deepEqual(reportArt, {
    role: 'report_markdown',
    path: 'analysis-report.md',
    sha256: sha256File(path.join(env.runDir, 'analysis-report.md')),
  });
  assert.deepEqual(datasetArt, {
    role: 'analysis_dataset',
    path: 'enriched-dataset.jsonl',
    sha256: sha256File(path.join(env.runDir, 'enriched-dataset.jsonl')),
    row_count: 4,
    derived_columns: ['viral_tier', 'eng_rate'],
    exploratory_columns: [],
  });

  // 6b. source-index.json stays 100% valid under source-index/4.0.0 (only path/sha256/role on audit_layer.artifacts[])
  const siPath = path.join(env.runDir, 'source-index.json');
  const fcVal = await invokeFactCheck(['ledger', 'validate', siPath, '--strict-files']);
  assert.equal(fcVal.status, 0, `source-index.json failed strict validate:\n${fcVal.stdout}\n${fcVal.stderr}`);
  const siDoc = JSON.parse(fs.readFileSync(siPath, 'utf8'));
  const vaEntry = siDoc.sources.find((s) => s.audit_layer?.mode === 'verified_analysis');
  assert.ok(vaEntry, 'verified_analysis entry must exist in source-index.json');
  const siDatasetArt = vaEntry.audit_layer.artifacts.find((a) => a.role === 'analysis_dataset');
  assert.deepEqual(siDatasetArt, {
    path: 'enriched-dataset.jsonl',
    sha256: datasetArt.sha256,
    role: 'analysis_dataset',
  });

  // 6c. Idempotent re-run of check --stage final
  const finRes2 = await runQuanti(['check', env.runDir, '--stage', 'final', '--json']);
  assert.equal(finRes2.status, 0, `second check --stage final failed:\n${finRes2.stdout}\n${finRes2.stderr}`);

  // 6d. Downstream fact-check ledger import-analysis succeeds & produces valid source-index/4.0.0 pinning enriched-dataset.jsonl
  const downDir = path.join(tmp, 'downstream');
  fs.mkdirSync(path.join(downDir, 'raw'), { recursive: true });
  const downSi = path.join(downDir, 'source-index.json');
  assert.equal((await invokeFactCheck(['ledger', 'init', downSi, '--source-root', 'raw'])).status, 0);
  const impRes = await invokeFactCheck(['ledger', 'import-analysis', downSi, '--from-analysis', env.runDir, '--stamp', '--strict-files']);
  assert.equal(impRes.status, 0, `downstream import-analysis failed:\n${impRes.stdout}\n${impRes.stderr}`);
  const downVal = await invokeFactCheck(['ledger', 'validate', downSi, '--strict-files']);
  assert.equal(downVal.status, 0, `downstream source-index validate failed:\n${downVal.stdout}\n${downVal.stderr}`);
  const downDoc = JSON.parse(fs.readFileSync(downSi, 'utf8'));
  const downDatasetArt = downDoc.sources[0].audit_layer.artifacts.find((a) => a.role === 'analysis_dataset');
  assert.ok(downDatasetArt && downDatasetArt.sha256 === datasetArt.sha256, 'downstream ledger must pin enriched-dataset.jsonl SHA-256');

  // 6e. Post-handoff tamper of enriched-dataset.jsonl is caught by BOTH quanti source-index and downstream source-index strict validate!
  const enrichedPath = path.join(env.runDir, 'enriched-dataset.jsonl');
  const origEnriched = fs.readFileSync(enrichedPath, 'utf8');
  fs.writeFileSync(enrichedPath, origEnriched.replace('top_5pct', 'tampered'), 'utf8');
  const fcTamperSelf = await invokeFactCheck(['ledger', 'validate', siPath, '--strict-files']);
  assert.equal(fcTamperSelf.status, 1, 'tampering enriched-dataset.jsonl must fail quanti source-index strict validate');
  assert.match(fcTamperSelf.stdout, /artifact_hash_mismatch/);
  const fcTamperDown = await invokeFactCheck(['ledger', 'validate', downSi, '--strict-files']);
  assert.equal(fcTamperDown.status, 1, 'tampering enriched-dataset.jsonl must fail downstream source-index strict validate');
  assert.match(fcTamperDown.stdout, /artifact_hash_mismatch/);
  fs.writeFileSync(enrichedPath, origEnriched, 'utf8');

  // 6f. Downgraded classification-audit.json propagates exploratory_columns into verified-analysis.json analysis_dataset!
  const rids = readJsonl(env.baseDatasetPath).map((r) => r.record_id);
  makeMinimalStandardPlanAndSpec(env.runDir, { classificationEnabled: true, exploratoryClaim: true });
  fs.writeFileSync(
    path.join(env.runDir, 'classification-audit.json'),
    JSON.stringify(makeClassificationAudit(rids, { status: 'exploratory', round2Agreed: false }), null, 2),
  );
  const expScript = path.join(env.runDir, 'work', 'enrich_exp.mjs');
  fs.writeFileSync(expScript, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'analysis-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
const labels = ['测评', '种草', '测评', '种草'];
fs.writeFileSync(
  process.env.QUANTI_DERIVED_OUT,
  rows.map((r, i) => JSON.stringify({
    record_id: r.record_id,
    content_type: labels[i],
    eng_rate: Number((r.saves / r.likes).toFixed(4)),
  })).join('\\n') + '\\n',
);
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 's6-exp-v1' },
  results: {
    total_notes: { contract_id: 'note-count', kind: 'scalar', value: rows.length },
    avg_likes: { contract_id: 'avg-likes', kind: 'scalar', value: 1000 },
    brand_likes_series: {
      contract_id: 'avg-likes',
      kind: 'series',
      value: [{ label: 'BrandA', value: 1000 }, { label: 'BrandB', value: 1000 }],
    },
  },
}, null, 2));
`, 'utf8');
  assert.equal((await runQuanti(['compute', '--script', expScript, '--run-dir', env.runDir, '--out-dataset', 'custom-enriched.jsonl'])).status, 0);
  assert.equal((await runQuanti(['render', env.runDir])).status, 0);
  const finExp = await runQuanti(['check', env.runDir, '--stage', 'final', '--json']);
  assert.equal(finExp.status, 0, `exploratory final check failed:\n${finExp.stdout}\n${finExp.stderr}`);
  const vaExpDoc = JSON.parse(fs.readFileSync(vaPath, 'utf8'));
  const expDatasetArt = vaExpDoc.artifacts.find((a) => a.role === 'analysis_dataset');
  assert.deepEqual(expDatasetArt, {
    role: 'analysis_dataset',
    path: 'custom-enriched.jsonl',
    sha256: sha256File(path.join(env.runDir, 'custom-enriched.jsonl')),
    row_count: 4,
    derived_columns: ['content_type', 'eng_rate'],
    exploratory_columns: ['content_type'],
  });
  assert.equal((await invokeFactCheck(['ledger', 'validate', siPath, '--strict-files'])).status, 0);
});

test('Slice 7 (Ticket #02): single-table base fallback (derived_columns=[], exploratory_columns=[]), clean multi-table handling (without vs with --base-table enriched), and Quick tier --register-handoff', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-w2-s7-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // 7a. Single-table Standard run WITHOUT QUANTI_DERIVED_OUT -> falls back to canonical normalize base table
  const singleDir = path.join(tmp, 'single-fallback');
  const env = await scaffoldNormalizedRun(singleDir, [
    'note_id,brand,likes,saves,text',
    'n1,BrandA,1200,300,实测缓震好',
    'n2,BrandA,800,100,通勤略硬',
    'n3,BrandB,1600,400,高藏低赞',
    'n4,BrandB,400,50,开箱简评',
  ].join('\n') + '\n');
  makeMinimalStandardPlanAndSpec(env.runDir, { classificationEnabled: false, exploratoryClaim: false });

  const plainScript = path.join(env.runDir, 'work', 'plain.mjs');
  fs.writeFileSync(plainScript, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'analysis-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 's7-plain-v1' },
  results: {
    total_notes: { contract_id: 'note-count', kind: 'scalar', value: rows.length },
    avg_likes: { contract_id: 'avg-likes', kind: 'scalar', value: 1000 },
    brand_likes_series: {
      contract_id: 'avg-likes',
      kind: 'series',
      value: [{ label: 'BrandA', value: 1000 }, { label: 'BrandB', value: 1000 }],
    },
  },
}, null, 2));
`, 'utf8');
  assert.equal((await runQuanti(['compute', '--script', plainScript, '--run-dir', env.runDir])).status, 0);
  assert.equal((await runQuanti(['render', env.runDir])).status, 0);
  const singleFin = await runQuanti(['check', env.runDir, '--stage', 'final', '--json']);
  assert.equal(singleFin.status, 0, `single fallback final check failed:\n${singleFin.stdout}\n${singleFin.stderr}`);

  const singleVa = JSON.parse(fs.readFileSync(path.join(env.runDir, 'verified-analysis.json'), 'utf8'));
  const singleDatasetArt = singleVa.artifacts.find((a) => a.role === 'analysis_dataset');
  assert.deepEqual(singleDatasetArt, {
    role: 'analysis_dataset',
    path: 'analysis-dataset.jsonl',
    sha256: sha256File(env.baseDatasetPath),
    row_count: 4,
    derived_columns: [],
    exploratory_columns: [],
  });
  const singleResultsArt = singleVa.artifacts.find((a) => a.role === 'analysis_results');
  assert.deepEqual(singleResultsArt, {
    role: 'analysis_results',
    path: 'analysis-results.json',
    sha256: sha256File(path.join(env.runDir, 'analysis-results.json')),
  });
  assert.equal((await invokeFactCheck(['ledger', 'validate', path.join(env.runDir, 'source-index.json'), '--strict-files'])).status, 0);

  // Downstream import-analysis works cleanly on base-table fallback too!
  const downSingle = path.join(tmp, 'down-single');
  fs.mkdirSync(path.join(downSingle, 'raw'), { recursive: true });
  const downSingleSi = path.join(downSingle, 'source-index.json');
  assert.equal((await invokeFactCheck(['ledger', 'init', downSingleSi, '--source-root', 'raw'])).status, 0);
  assert.equal(
    (await invokeFactCheck(['ledger', 'import-analysis', downSingleSi, '--from-analysis', env.runDir, '--stamp', '--strict-files'])).status,
    0,
  );
  const downSingleDoc = JSON.parse(fs.readFileSync(downSingleSi, 'utf8'));
  assert.ok(
    downSingleDoc.sources[0].audit_layer.artifacts.some(
      (a) => a.role === 'analysis_dataset' && a.sha256 === singleDatasetArt.sha256,
    ),
    'downstream ledger must pin fallback base analysis-dataset.jsonl SHA-256',
  );

  // 7b. Multi-table run WITHOUT enriched_dataset -> cleanly omits analysis_dataset with warning (no guessing tables[0]), still passes final & strict ledger validate
  const multiBase = path.join(tmp, 'multi');
  const multiRaw = path.join(multiBase, 'raw');
  const multiRun = path.join(multiBase, 'run');
  fs.mkdirSync(multiRaw, { recursive: true });
  fs.mkdirSync(path.join(multiRun, 'work'), { recursive: true });
  const notesCsv = path.join(multiRaw, 'notes.csv');
  const kwCsv = path.join(multiRaw, 'keywords.csv');
  fs.writeFileSync(notesCsv, 'note_id,brand,likes\nn1,BrandA,1200\nn2,BrandB,800\n', 'utf8');
  fs.writeFileSync(kwCsv, 'kw_id,search_vol\nk1,2000\nk2,4000\n', 'utf8');
  assert.equal((await runQuanti(['inspect', notesCsv, kwCsv, '--output', path.join(multiRun, 'data-profile.json')])).status, 0);
  const multiProfile = JSON.parse(fs.readFileSync(path.join(multiRun, 'data-profile.json'), 'utf8'));
  const cfgPath = path.join(multiBase, 'inputs.json');
  fs.writeFileSync(cfgPath, JSON.stringify([
    { path: notesCsv, source_id: 'src-notes', table_id: 'notes', provenance: 'source', coverage: 'full' },
    { path: kwCsv, source_id: 'src-kw', table_id: 'keywords', provenance: 'source', coverage: 'full' },
  ]), 'utf8');
  assert.equal(
    (await runQuanti([
      'normalize', '--inputs-config', cfgPath,
      '--output', multiRun,
      '--source-snapshot', multiProfile.snapshot.sha256,
    ], { cwd: multiBase })).status,
    0,
  );
  makeMinimalStandardPlanAndSpec(multiRun, { classificationEnabled: false, exploratoryClaim: false });

  const multiPlainScript = path.join(multiRun, 'work', 'multi_plain.mjs');
  fs.writeFileSync(multiPlainScript, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 's7-multi-plain' },
  results: {
    total_notes: { contract_id: 'note-count', kind: 'scalar', value: 2 },
    avg_likes: { contract_id: 'avg-likes', kind: 'scalar', value: 1000 },
    brand_likes_series: {
      contract_id: 'avg-likes',
      kind: 'series',
      value: [{ label: 'BrandA', value: 1200 }, { label: 'BrandB', value: 800 }],
    },
  },
}, null, 2));
`, 'utf8');
  assert.equal((await runQuanti(['compute', '--script', multiPlainScript, '--run-dir', multiRun])).status, 0);
  assert.equal((await runQuanti(['render', multiRun])).status, 0);
  const multiFinPlain = await runQuanti(['check', multiRun, '--stage', 'final', '--json']);
  assert.equal(multiFinPlain.status, 0, `multi-table plain final check failed:\n${multiFinPlain.stdout}\n${multiFinPlain.stderr}`);
  const multiPlainReport = JSON.parse(multiFinPlain.stdout);
  assert.ok(
    multiPlainReport.warnings.some((w) => /多表|analysis_dataset|--base-table/.test(w)),
    `expected multi-table omission warning, got ${JSON.stringify(multiPlainReport.warnings)}`,
  );
  const multiPlainVa = JSON.parse(fs.readFileSync(path.join(multiRun, 'verified-analysis.json'), 'utf8'));
  assert.equal(
    multiPlainVa.artifacts.some((a) => a.role === 'analysis_dataset'),
    false,
    'multi-table run without enriched_dataset must NOT guess a single analysis_dataset',
  );
  assert.equal(multiPlainVa.artifacts.length, 2);
  assert.equal((await invokeFactCheck(['ledger', 'validate', path.join(multiRun, 'source-index.json'), '--strict-files'])).status, 0);

  // 7c. Same multi-table run WITH --base-table notes + QUANTI_DERIVED_OUT -> DOES register enriched analysis_dataset!
  const multiEnrichScript = path.join(multiRun, 'work', 'multi_enrich.mjs');
  fs.writeFileSync(multiEnrichScript, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'normalized-notes.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
fs.writeFileSync(
  process.env.QUANTI_DERIVED_OUT,
  rows.map((r) => JSON.stringify({ record_id: r.record_id, tier: r.likes >= 1000 ? 'high' : 'low' })).join('\\n') + '\\n',
);
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 's7-multi-enrich' },
  results: {
    total_notes: { contract_id: 'note-count', kind: 'scalar', value: rows.length },
    avg_likes: { contract_id: 'avg-likes', kind: 'scalar', value: 1000 },
    brand_likes_series: {
      contract_id: 'avg-likes',
      kind: 'series',
      value: [{ label: 'BrandA', value: 1200 }, { label: 'BrandB', value: 800 }],
    },
  },
}, null, 2));
`, 'utf8');
  assert.equal(
    (await runQuanti(['compute', '--script', multiEnrichScript, '--run-dir', multiRun, '--base-table', 'notes'])).status,
    0,
  );
  assert.equal((await runQuanti(['render', multiRun])).status, 0);
  const multiFinEnrich = await runQuanti(['check', multiRun, '--stage', 'final', '--json']);
  assert.equal(multiFinEnrich.status, 0, `multi-table enriched final check failed:\n${multiFinEnrich.stdout}\n${multiFinEnrich.stderr}`);
  const multiEnrichVa = JSON.parse(fs.readFileSync(path.join(multiRun, 'verified-analysis.json'), 'utf8'));
  const multiDsArt = multiEnrichVa.artifacts.find((a) => a.role === 'analysis_dataset');
  assert.deepEqual(multiDsArt, {
    role: 'analysis_dataset',
    path: 'enriched-dataset.jsonl',
    sha256: sha256File(path.join(multiRun, 'enriched-dataset.jsonl')),
    row_count: 2,
    derived_columns: ['tier'],
    exploratory_columns: [],
  });
  assert.equal((await invokeFactCheck(['ledger', 'validate', path.join(multiRun, 'source-index.json'), '--strict-files'])).status, 0);

  // 7d. Quick tier --register-handoff (no dataset-manifest.json) -> registers analysis_results & report_markdown with exact SHA-256s, cleanly omits analysis_dataset
  const quickDir = path.join(tmp, 'quick-handoff');
  fs.mkdirSync(quickDir, { recursive: true });
  assert.equal((await runQuanti(['inspect', notesCsv, '--output', path.join(quickDir, 'data-profile.json')])).status, 0);
  const quickProfile = JSON.parse(fs.readFileSync(path.join(quickDir, 'data-profile.json'), 'utf8'));
  const quickPlanSpec = makeMinimalStandardPlanAndSpec(quickDir, { classificationEnabled: false, exploratoryClaim: false });
  quickPlanSpec.plan.tier = 'quick';
  quickPlanSpec.spec.tier = 'quick';
  fs.writeFileSync(path.join(quickDir, 'plan.json'), JSON.stringify(quickPlanSpec.plan, null, 2), 'utf8');
  fs.writeFileSync(path.join(quickDir, 'report-spec.json'), JSON.stringify(quickPlanSpec.spec, null, 2), 'utf8');
  fs.writeFileSync(path.join(quickDir, 'analysis-results.json'), JSON.stringify({
    schema_version: '3.1',
    input: {
      data_snapshot_sha256: quickProfile.snapshot.sha256,
      plan_sha256: sha256File(path.join(quickDir, 'plan.json')),
      dataset_manifest_sha256: null,
      transformation_version: 's7-quick-v1',
    },
    results: {
      total_notes: { contract_id: 'note-count', kind: 'scalar', value: 2 },
      avg_likes: { contract_id: 'avg-likes', kind: 'scalar', value: 1000 },
      brand_likes_series: {
        contract_id: 'avg-likes',
        kind: 'series',
        value: [{ label: 'BrandA', value: 1200 }, { label: 'BrandB', value: 800 }],
      },
    },
  }, null, 2), 'utf8');
  assert.equal((await runQuanti(['render', quickDir])).status, 0);
  const quickFin = await runQuanti(['check', quickDir, '--stage', 'final', '--register-handoff', '--json']);
  assert.equal(quickFin.status, 0, `Quick --register-handoff final check failed:\n${quickFin.stdout}\n${quickFin.stderr}`);
  const quickVa = JSON.parse(fs.readFileSync(path.join(quickDir, 'verified-analysis.json'), 'utf8'));
  assert.deepEqual(quickVa.artifacts, [
    {
      role: 'analysis_results',
      path: 'analysis-results.json',
      sha256: sha256File(path.join(quickDir, 'analysis-results.json')),
    },
    {
      role: 'report_markdown',
      path: 'analysis-report.md',
      sha256: sha256File(path.join(quickDir, 'analysis-report.md')),
    },
  ]);
  assert.equal((await invokeFactCheck(['ledger', 'validate', path.join(quickDir, 'source-index.json'), '--strict-files'])).status, 0);
});

async function buildSyntheticQualiForHandoff(baseDir, {
  sources,
  verifiedProvenance = 'verified_derived',
  partialBlindSpot = null,
}) {
  const rawDir = path.join(baseDir, 'raw');
  const qDir = path.join(baseDir, 'quali-run');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(qDir, { recursive: true });

  const qNormLines = [
    { record_id: 'ds1__r1', source_id: 'ds1', dataset_id: 'ds1', locator: 'r1', actor_identity: 'U1', identity_status: 'verified', evidence_role: 'survey_open_ended', text: '续航扎实', context: 'Q2', raw_meta: { likes: 1200, saves: 300, brand: 'BrandA' } },
    { record_id: 'ds1__r2', source_id: 'ds1', dataset_id: 'ds1', locator: 'r2', actor_identity: 'U2', identity_status: 'verified', evidence_role: 'survey_open_ended', text: '偏重但稳', context: 'Q2', raw_meta: { likes: 800, saves: 100, brand: 'BrandB' } },
  ];
  const qDatasetLines = [
    { record_id: 'ds1__r1', primary_code: 'battery', codes: ['battery'] },
    { record_id: 'ds1__r2', primary_code: 'weight', codes: ['weight'] },
  ];
  fs.writeFileSync(path.join(qDir, 'normalized-corpus.jsonl'), qNormLines.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(qDir, 'analysis-dataset.jsonl'), qDatasetLines.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(qDir, 'report.md'), '# Quali Upstream Report\n\nSummary.\n', 'utf8');

  const qSi = path.join(qDir, 'source-index.json');
  assert.equal((await invokeFactCheck(['ledger', 'init', qSi, '--source-root', '..'])).status, 0);

  const batchItems = sources.map((src) => {
    const csvPath = path.join(rawDir, `${src.id}.csv`);
    fs.writeFileSync(csvPath, 'id,body\nr1,sample\n', 'utf8');
    const isPartial = src.coverage === 'partial';
    return {
      source_id: src.id,
      origin: { path: `raw/${src.id}.csv` },
      provenance: src.provenance,
      coverage: {
        status: src.coverage ?? 'full',
        read_scope: isPartial && partialBlindSpot ? partialBlindSpot.read_scope : null,
        reason: isPartial && partialBlindSpot ? partialBlindSpot.reason : null,
        impact_if_incomplete: isPartial && partialBlindSpot ? partialBlindSpot.impact : null,
      },
      audit_layer: {
        mode: 'normalized_corpus',
        path: 'normalized-corpus.jsonl',
        method: 'planners-quali-box/ingest',
        snapshot_sha256: 'b'.repeat(64),
      },
      meta: { kind: 'corpus', role: `${src.id} 定性原始输入` },
      ...(isPartial && partialBlindSpot ? {
        blind_spot: {
          source_id: src.id,
          gap_scope: partialBlindSpot.gap_scope,
          reason: partialBlindSpot.reason,
          impact: partialBlindSpot.impact,
        },
      } : {}),
    };
  });
  assert.equal(
    (await invokeFactCheck(['ledger', 'register', qSi, '--json-stdin', '--stamp', '--strict-files'], {
      stdin: JSON.stringify(batchItems),
    })).status,
    0,
  );

  const derivedIds = sources.map((s) => s.id);
  const qArts = [
    { role: 'analysis_dataset', path: 'analysis-dataset.jsonl' },
    { role: 'report_markdown', path: 'report.md' },
  ];
  fs.writeFileSync(path.join(qDir, 'verified-analysis.json'), JSON.stringify({
    contract_version: 'verified-analysis/1.0.0',
    source_id: 'quali-upstream',
    report_path: 'report.md',
    kind: 'document',
    role: '上游定性编码',
    method: 'planners-quali-box/v4',
    source_index: 'source-index.json',
    derived_from_sources: derivedIds,
    artifacts: qArts,
  }, null, 2));
  const regRes = await invokeFactCheck(
    ['ledger', 'register', qSi, '--json-stdin', '--stamp', '--strict-files'],
    {
      stdin: JSON.stringify({
        source_id: 'quali-upstream',
        origin: { path: 'quali-run/report.md' },
        provenance: verifiedProvenance,
        coverage: { status: 'full', read_scope: null, reason: null, impact_if_incomplete: null },
        audit_layer: {
          mode: 'verified_analysis',
          path: 'verified-analysis.json',
          method: 'planners-quali-box/v4',
          artifacts: qArts,
          derived_from_sources: derivedIds,
        },
        meta: { kind: 'document', role: '上游定性编码' },
      }),
    },
  );
  assert.equal(regRes.status, 0, `buildSyntheticQualiForHandoff register failed: ${regRes.stderr}\n${regRes.stdout}`);
  return { qDir, qSi };
}

test('Slice 8 (Ticket #02): recursive multi-hop blind_spots[] inheritance, strict anti-laundering (unverified_summary -> verified_derived blocked across all vectors), and clean context_id rename self-handoff handling', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-w2-s8-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const writeEnrichCalcScript = (runDir, version) => {
    const scriptPath = path.join(runDir, 'work', 'calc_s8.mjs');
    fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
    fs.writeFileSync(scriptPath, `
import fs from 'node:fs';
import path from 'node:path';
const rows = fs.readFileSync(path.join(process.env.QUANTI_RUN_DIR, 'analysis-dataset.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
fs.writeFileSync(
  process.env.QUANTI_DERIVED_OUT,
  rows.map((r) => JSON.stringify({ record_id: r.record_id, viral_tier: (r.likes ?? 0) >= 1000 ? 'top' : 'base' })).join('\\n') + '\\n',
);
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: ${JSON.stringify(version)} },
  results: {
    total_notes: { contract_id: 'note-count', kind: 'scalar', value: rows.length },
    avg_likes: { contract_id: 'avg-likes', kind: 'scalar', value: 1000 },
    brand_likes_series: {
      contract_id: 'avg-likes',
      kind: 'series',
      value: [{ label: 'BrandA', value: 1200 }, { label: 'BrandB', value: 800 }],
    },
  },
}, null, 2));
`, 'utf8');
    return scriptPath;
  };

  // 8a. 3-hop recursive blind_spots[] inheritance: Quali (BS1) -> Quanti (enriched + BS2) -> Downstream import-analysis
  const hopBase = path.join(tmp, 'hop3');
  const { qDir } = await buildSyntheticQualiForHandoff(hopBase, {
    sources: [{ id: 'ds1', provenance: 'source', coverage: 'partial' }],
    verifiedProvenance: 'verified_derived',
    partialBlindSpot: {
      read_scope: '2026年Q1–Q3华东样本',
      gap_scope: '2025年Q4与华南样本未纳入定性语料',
      reason: '历史导出截断',
      impact: '不可外推全年或华南区域结论',
    },
  });

  const quantiRun = path.join(hopBase, 'quanti-run');
  fs.mkdirSync(path.join(quantiRun, 'work'), { recursive: true });
  assert.equal(
    (await runQuanti(['normalize', '--from-quali-analysis', qDir, '--output', quantiRun], { cwd: hopBase })).status,
    0,
  );
  const quantiBaseDs = path.join(quantiRun, 'analysis-dataset.jsonl');
  const quantiManifest = JSON.parse(fs.readFileSync(path.join(quantiRun, 'dataset-manifest.json'), 'utf8'));
  // Create matching data-profile.json bound to the manifest snapshot
  fs.writeFileSync(path.join(quantiRun, 'data-profile.json'), JSON.stringify({
    schema_version: '2.0',
    input: 'analysis-dataset.jsonl',
    snapshot: { sha256: quantiManifest.source_snapshot_sha256, bytes: fs.statSync(quantiBaseDs).size },
    row_count: 2,
    column_count: 4,
    columns: [
      { name: 'record_id', non_null: 2, missing: 0, inferred_type: 'string' },
      { name: 'likes', non_null: 2, missing: 0, inferred_type: 'number' },
      { name: 'saves', non_null: 2, missing: 0, inferred_type: 'number' },
      { name: 'brand', non_null: 2, missing: 0, inferred_type: 'string' },
    ],
    viability: {
      status: 'ok',
      zero_variance_columns: [],
      single_value_columns: [],
      mixed_scale_columns: [],
      findings: [],
      data_needed: [],
    },
  }, null, 2));
  // Add a 2nd Quanti-level global blind spot BS2
  const quantiSi = path.join(quantiRun, 'source-index.json');
  assert.equal((await invokeFactCheck([
    'ledger', 'blind-spot', quantiSi,
    '--gap-scope', '缺少单篇曝光成本与广告投放花费字段',
    '--reason', '平台导出字段受限',
    '--impact', '无法计算单篇 ROI 或做预算归因',
    '--stamp', '--strict-files',
  ])).status, 0);

  makeMinimalStandardPlanAndSpec(quantiRun, { classificationEnabled: false, exploratoryClaim: false });
  const hopScript = writeEnrichCalcScript(quantiRun, 's8-hop3-v1');
  assert.equal((await runQuanti(['compute', '--script', hopScript, '--run-dir', quantiRun])).status, 0);
  assert.equal((await runQuanti(['render', quantiRun])).status, 0);
  const hopFin = await runQuanti(['check', quantiRun, '--stage', 'final', '--json']);
  assert.equal(hopFin.status, 0, `3-hop quanti final check failed:\n${hopFin.stdout}\n${hopFin.stderr}`);
  const hopFinJson = JSON.parse(hopFin.stdout);
  assert.equal(hopFinJson.handoff?.provenance, 'verified_derived');
  assert.ok(hopFinJson.handoff?.inherited_blind_spots >= 2, 'quanti handoff must report >=2 blind spots');

  // Hop 3: Downstream imports Quanti verified-analysis.json -> must inherit BOTH BS1 (Quali) and BS2 (Quanti)!
  const hop3Dir = path.join(tmp, 'hop3-downstream');
  fs.mkdirSync(path.join(hop3Dir, 'raw'), { recursive: true });
  const hop3Si = path.join(hop3Dir, 'source-index.json');
  assert.equal((await invokeFactCheck(['ledger', 'init', hop3Si, '--source-root', 'raw'])).status, 0);
  const hop3Imp = await invokeFactCheck(['ledger', 'import-analysis', hop3Si, '--from-analysis', quantiRun, '--stamp', '--strict-files']);
  assert.equal(hop3Imp.status, 0, `hop3 import-analysis failed:\n${hop3Imp.stdout}\n${hop3Imp.stderr}`);
  const hop3Doc = JSON.parse(fs.readFileSync(hop3Si, 'utf8'));
  assert.equal(hop3Doc.sources[0].provenance, 'verified_derived');
  assert.ok(
    hop3Doc.blind_spots.some((b) => b.gap_scope === '2025年Q4与华南样本未纳入定性语料'),
    `Hop 3 must recursively inherit Hop 1 Quali blind spot; got ${JSON.stringify(hop3Doc.blind_spots)}`,
  );
  assert.ok(
    hop3Doc.blind_spots.some((b) => b.gap_scope === '缺少单篇曝光成本与广告投放花费字段'),
    `Hop 3 must inherit Hop 2 Quanti blind spot; got ${JSON.stringify(hop3Doc.blind_spots)}`,
  );
  // Trying to escalate provenance to 'source' at Hop 3 MUST fail with verified_analysis_provenance_laundered!
  const escRes = await invokeFactCheck([
    'ledger', 'import-analysis', hop3Si,
    '--from-analysis', quantiRun,
    '--provenance', 'source',
    '--stamp', '--strict-files',
  ]);
  assert.notEqual(escRes.status, 0, 'escalating verified_derived -> source must fail');
  assert.match(escRes.stderr + escRes.stdout, /verified_analysis_provenance_laundered/);

  // 8b. Anti-laundering vector 1: direct active unverified_summary source + enriched compute -> check --stage final blocked, NO verified-analysis.json written!
  const directSumBase = path.join(tmp, 'direct-summary');
  const dsRaw = path.join(directSumBase, 'raw');
  const dsRun = path.join(directSumBase, 'run');
  fs.mkdirSync(dsRaw, { recursive: true });
  fs.mkdirSync(path.join(dsRun, 'work'), { recursive: true });
  const dsCsv = path.join(dsRaw, 'summary.csv');
  fs.writeFileSync(dsCsv, 'note_id,brand,likes\nn1,BrandA,1200\nn2,BrandB,800\n', 'utf8');
  assert.equal((await runQuanti(['inspect', dsCsv, '--output', path.join(dsRun, 'data-profile.json')])).status, 0);
  const dsProf = JSON.parse(fs.readFileSync(path.join(dsRun, 'data-profile.json'), 'utf8'));
  assert.equal(
    (await runQuanti([
      'normalize', dsCsv,
      '--output', dsRun,
      '--source-snapshot', dsProf.snapshot.sha256,
      '--provenance', 'unverified_summary',
    ], { cwd: directSumBase })).status,
    0,
  );
  makeMinimalStandardPlanAndSpec(dsRun, { classificationEnabled: false, exploratoryClaim: false });
  const dsScript = writeEnrichCalcScript(dsRun, 's8-direct-sum');
  assert.equal((await runQuanti(['compute', '--script', dsScript, '--run-dir', dsRun])).status, 0);
  assert.equal((await runQuanti(['render', dsRun])).status, 0);
  const dsFin = await runQuanti(['check', dsRun, '--stage', 'final', '--json']);
  assert.equal(dsFin.status, 1, 'direct unverified_summary run MUST fail check --stage final');
  assert.ok(JSON.parse(dsFin.stdout).errors.some((e) => e.code === 'summary_provenance_forbidden'));
  assert.equal(fs.existsSync(path.join(dsRun, 'verified-analysis.json')), false, 'must NOT write verified-analysis.json for unverified_summary run');

  // 8c. Anti-laundering vector 2: mixed Quali (source + unverified_summary -> ceiling unverified_summary) -> Quanti -> check --stage final MUST fail & never launder to verified_derived!
  const mixBase = path.join(tmp, 'mixed-summary');
  const { qDir: mixQDir } = await buildSyntheticQualiForHandoff(mixBase, {
    sources: [
      { id: 'ds1', provenance: 'source', coverage: 'full' },
      { id: 'ds2-sum', provenance: 'unverified_summary', coverage: 'full' },
    ],
    verifiedProvenance: 'unverified_summary',
  });
  const mixQuanti = path.join(mixBase, 'quanti-run');
  fs.mkdirSync(path.join(mixQuanti, 'work'), { recursive: true });
  const mixNorm = await runQuanti(['normalize', '--from-quali-analysis', mixQDir, '--output', mixQuanti], { cwd: mixBase });
  assert.equal(mixNorm.status, 0, `mixed summary normalize failed: ${mixNorm.stderr}`);
  assert.equal(JSON.parse(mixNorm.stdout).quali_handoff.provenance, 'unverified_summary');
  const mixManifest = JSON.parse(fs.readFileSync(path.join(mixQuanti, 'dataset-manifest.json'), 'utf8'));
  fs.writeFileSync(path.join(mixQuanti, 'data-profile.json'), JSON.stringify({
    schema_version: '2.0',
    input: 'analysis-dataset.jsonl',
    snapshot: { sha256: mixManifest.source_snapshot_sha256, bytes: 128 },
    row_count: 2,
    column_count: 4,
    columns: [
      { name: 'record_id', non_null: 2, missing: 0, inferred_type: 'string' },
      { name: 'likes', non_null: 2, missing: 0, inferred_type: 'number' },
      { name: 'saves', non_null: 2, missing: 0, inferred_type: 'number' },
      { name: 'brand', non_null: 2, missing: 0, inferred_type: 'string' },
    ],
    viability: { status: 'ok', zero_variance_columns: [], single_value_columns: [], mixed_scale_columns: [], findings: [], data_needed: [] },
  }, null, 2));
  makeMinimalStandardPlanAndSpec(mixQuanti, { classificationEnabled: false, exploratoryClaim: false });
  const mixScript = writeEnrichCalcScript(mixQuanti, 's8-mix-sum');
  assert.equal((await runQuanti(['compute', '--script', mixScript, '--run-dir', mixQuanti])).status, 0);
  assert.equal((await runQuanti(['render', mixQuanti])).status, 0);
  const mixFin = await runQuanti(['check', mixQuanti, '--stage', 'final', '--json']);
  assert.equal(mixFin.status, 1, 'mixed source+unverified_summary upstream MUST fail check --stage final');
  assert.ok(JSON.parse(mixFin.stdout).errors.some((e) => e.code === 'summary_provenance_forbidden'));
  assert.equal(fs.existsSync(path.join(mixQuanti, 'verified-analysis.json')), false, 'must NOT launder mixed summary into verified-analysis.json');

  // 8d. Anti-laundering vector 3: tampered source-index.json falsely claiming verified_derived while upstream_provenance contains unverified_summary!
  const mixSiPath = path.join(mixQuanti, 'source-index.json');
  const tamperedSi = JSON.parse(fs.readFileSync(mixSiPath, 'utf8'));
  tamperedSi.sources[0].provenance = 'verified_derived';
  fs.writeFileSync(mixSiPath, JSON.stringify(tamperedSi, null, 2), 'utf8');
  const tamperFin = await runQuanti(['check', mixQuanti, '--stage', 'final', '--json']);
  assert.equal(tamperFin.status, 1, 'tampered verified_derived over unverified_summary upstream MUST fail');
  const tamperErrs = JSON.parse(tamperFin.stdout).errors;
  assert.ok(
    tamperErrs.some((e) => e.code === 'summary_provenance_forbidden' || e.code === 'source_index_invalid'),
    `expected provenance laundering rejection, got ${JSON.stringify(tamperErrs)}`,
  );
  assert.equal(fs.existsSync(path.join(mixQuanti, 'verified-analysis.json')), false);

  // 8e. Anti-laundering vector 4: Quick tier --register-handoff --provenance unverified_summary blocked!
  const quickBlock = await runQuanti(['check', quantiRun, '--stage', 'final', '--register-handoff', '--provenance', 'unverified_summary']);
  assert.notEqual(quickBlock.status, 0, 'Quick --register-handoff --provenance unverified_summary must be blocked');

  // 8f. Renaming plan.context_id between final checks must NOT pollute derived_from_sources with stale self-handoff entry
  const renamedPlan = JSON.parse(fs.readFileSync(path.join(quantiRun, 'plan.json'), 'utf8'));
  renamedPlan.context_id = 'w2-renamed-ctx';
  fs.writeFileSync(path.join(quantiRun, 'plan.json'), JSON.stringify(renamedPlan, null, 2), 'utf8');
  const renamedSpec = JSON.parse(fs.readFileSync(path.join(quantiRun, 'report-spec.json'), 'utf8'));
  renamedSpec.context_id = 'w2-renamed-ctx';
  fs.writeFileSync(path.join(quantiRun, 'report-spec.json'), JSON.stringify(renamedSpec, null, 2), 'utf8');
  assert.equal((await runQuanti(['compute', '--script', hopScript, '--run-dir', quantiRun])).status, 0);
  assert.equal((await runQuanti(['render', quantiRun])).status, 0);
  const renameFin = await runQuanti(['check', quantiRun, '--stage', 'final', '--json']);
  assert.equal(renameFin.status, 0, `renamed context_id final check failed:\n${renameFin.stdout}\n${renameFin.stderr}`);
  const renameVa = JSON.parse(fs.readFileSync(path.join(quantiRun, 'verified-analysis.json'), 'utf8'));
  assert.equal(renameVa.source_id, 'quanti-w2-renamed-ctx');
  assert.deepEqual(
    renameVa.derived_from_sources,
    ['quali-upstream', 'quali-upstream-analysis-dataset'],
    `derived_from_sources must exclude prior self-handoff quanti-w2-enriched-test; got ${JSON.stringify(renameVa.derived_from_sources)}`,
  );
  assert.equal((await invokeFactCheck(['ledger', 'validate', quantiSi, '--strict-files'])).status, 0);
});

test('Slice 9 (Ticket #02): compute --help, SKILL.md (concise single-source), and references/stages.md accurately document QUANTI_DERIVED_OUT env-var-only protocol and verified-analysis.json handoff', async () => {
  // 9a. compute --help accurately states env-var-only QUANTI_DERIVED_OUT, exploratory_columns, and analysis_dataset handoff
  const helpRes = await runQuanti(['compute', '--help']);
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /QUANTI_DERIVED_OUT/);
  assert.match(helpRes.stdout, /仅通过环境变量|环境变量.*非\s*argv|不通过\s*argv/i);
  assert.match(helpRes.stdout, /exploratory_columns/);
  assert.match(helpRes.stdout, /analysis_dataset|verified-analysis\.json/);

  // 9b. SKILL.md stays concise (<= 88 lines), updates Tools compute & Playbook step 3 with QUANTI_DERIVED_OUT without leaking CLI flag bloat
  const skillMd = fs.readFileSync(path.join(ROOT, 'SKILL.md'), 'utf8');
  const skillLines = skillMd.trimEnd().split(/\r?\n/);
  assert.ok(skillLines.length <= 88, `SKILL.md must stay concise (<= 88 lines), got ${skillLines.length}`);
  assert.match(skillMd, /QUANTI_DERIVED_OUT/);
  assert.match(skillMd, /enriched-dataset\.jsonl/);
  assert.equal(/--conflict-prefix|--out-dataset/.test(skillMd), false, 'SKILL.md must keep CLI flag details in --help and references/stages.md (single source of truth)');

  // 9c. references/stages.md documents QUANTI_DERIVED_OUT env-var-only protocol, exploratory_columns, and verified-analysis.json analysis_dataset handoff
  const stagesMd = fs.readFileSync(path.join(ROOT, 'references', 'stages.md'), 'utf8');
  assert.match(stagesMd, /QUANTI_DERIVED_OUT/);
  assert.match(stagesMd, /enriched-dataset\.jsonl/);
  assert.match(stagesMd, /exploratory_columns/);
  assert.match(stagesMd, /analysis_dataset/);
  assert.match(stagesMd, /analysis_results/);
});








