#!/usr/bin/env node
/**
 * Zero-dependency seeded property-based test suite for planners-quanti-box.
 *
 * Covers Invariant Classes 10–17 (ADR-0019 / Wave 1 / Wave 2):
 *   10. CSV/delimited parser round-trip invariance (inch quotes `15" MacBook`, CR-only `\r`, quotes, newlines)
 *   11. Numeric/currency/percent/scientific/double-negation & ISO timezone date parsing invariants + `NaN`/`Infinity` schema rejection
 *   12. Pure-Python Student-t CDF & Welch p-value differential property test (< 1e-10 vs scipy) + VIF stability under random constant columns
 *   13. Single-pass `assembleReport` injection immunity + deterministic `.md`/`.html` byte-exact single-source equality + tamper rejection
 *   14. `raw_meta` coded-corpus handoff invariance (random numeric/string metadata keys survive `--from-quali-analysis` without colliding with system `row_id`)
 *   15. Quantitative chart compilation invariants (bar, line, scatter, grouped-bar, funnel, heatmap: zero NaN/Infinity/[object Object], well-formed SVG, deterministic bytes)
 *   16. Gate calibration invariants (product spec-token whitelist vs unbound statistics + judgment_title_consistency short-title anchoring & polarity)
 *   17. Wave 2 `compute` thin derived-column merge & tamper-proof verification invariants (100% row/order/origin parity, partial subset null-fill, upstream collision prefixing, single-byte SHA-256 tamper detection)
 *
 * Replay any failing seed deterministically via:
 *   PROP_SEED=<int> node --test scripts/test_quanti_properties.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runQuantiCli } from './quanti.mjs';
import { chartTableRows, formatChartNumber, renderChartSvg } from './lib/charts.mjs';
import { findUnboundProseNumbers } from './lib/check-core.mjs';
import { CliExit } from './lib/cli-args.mjs';
import { parseDateValue, parseDelimited, parseNumericValue } from './lib/data.mjs';
import { invokeFactCheck } from './lib/fact-check-client.mjs';
import { checkJudgmentTitleConsistency } from './lib/judgment-consistency.mjs';
import { assembleReport, CANONICAL_WATERMARK, validateReportHtml } from './lib/report-assembly.mjs';
import { validateAgainstSchema } from './lib/schema.mjs';
import { assertProperty, assertPropertyAsync, checkProperty, gen, resolveSeed } from '../evals/prop-engine.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const FX = (name) => path.join(ROOT, 'evals', 'fixtures', name);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

async function runQuanti(argv) {
  try {
    const res = await runQuantiCli(argv);
    return {
      status: res?.code ?? 0,
      stdout: res?.stdout !== undefined && res?.stdout !== null && res.stdout !== '' ? `${res.stdout}\n` : '',
      stderr: res?.stderr !== undefined && res?.stderr !== null && res.stderr !== '' ? `${res.stderr}\n` : '',
    };
  } catch (err) {
    if (err instanceof CliExit) {
      return {
        status: err.code,
        stdout: err.stdout ? `${err.stdout}\n` : '',
        stderr: err.stderr ? `${err.stderr}\n` : '',
      };
    }
    throw err;
  }
}

function encodeDelimitedCell(raw, delim) {
  const s = String(raw);
  if (s.includes(delim) || s.includes('\n') || s.includes('\r') || s.startsWith('"')) {
    return `"${s.replaceAll('"', '""')}"`;
  }
  return s;
}

test('Prop Engine: deterministic PROP_SEED replay and minimal counterexample shrinking', () => {
  const r1 = checkProperty(gen.int(0, 500), (x) => x < 13, { seed: 202612, runs: 60, ignoreEnv: true });
  const r2 = checkProperty(gen.int(0, 500), (x) => x < 13, { seed: 202612, runs: 60, ignoreEnv: true });
  assert.equal(r1.ok, false);
  assert.equal(r1.counterexample, 13);
  assert.equal(r1.counterexample, r2.counterexample);
  assert.match(r1.failureMessage, /PROP_SEED=202612/);
});

test('Class 10: CSV/delimited parser round-trip invariance (inch quotes, CR-only \\r, quotes, embedded newlines, unclosed-quote rejection)', () => {
  const headerGen = gen.uniqueArray(
    gen.string({ minLength: 1, maxLength: 8, alphabet: 'abcdef字段渠道指标0123' }),
    { minLength: 2, maxLength: 5 },
  );
  const cellGen = gen.oneOf(
    gen.string({ minLength: 0, maxLength: 12, alphabet: 'abc123华东旗舰店, \t' }),
    gen.constantFrom(
      '15" MacBook Pro',
      '27" 4K 显示器',
      '含"双引号"文本',
      '第一行\n第二行',
      '含,逗号,与"引号"',
      '¥12,345.67',
    ),
  );
  const tableGen = headerGen.flatMap((headers) => gen.record({
    headers: gen.constant(headers),
    rows: gen.array(
      gen.array(cellGen, { minLength: headers.length, maxLength: headers.length }).filter((r) => r.some((v) => String(v).trim() !== '')),
      { minLength: 1, maxLength: 8 },
    ),
    eol: gen.constantFrom('\n', '\r\n', '\r'),
    delim: gen.constantFrom(',', '\t'),
    bom: gen.bool(),
  }));

  assertProperty(tableGen, ({ headers, rows, eol, delim, bom }) => {
    const headerLine = headers.map((h) => encodeDelimitedCell(h, delim)).join(delim);
    const bodyLines = rows.map((r) => r.map((c) => encodeDelimitedCell(c, delim)).join(delim));
    const serialized = `${bom ? '\uFEFF' : ''}${[headerLine, ...bodyLines].join(eol)}${eol}`;
    const parsed = parseDelimited(serialized, delim);

    assert.equal(parsed.length, rows.length, `row count mismatch for eol=${JSON.stringify(eol)}`);
    for (let r = 0; r < rows.length; r += 1) {
      for (let c = 0; c < headers.length; c += 1) {
        assert.equal(parsed[r][headers[c].trim()], rows[r][c], `cell mismatch at row=${r}, col=${headers[c]}`);
      }
    }
  }, { name: 'quanti_csv_roundtrip', runs: 60 });

  // Unclosed quote MUST always throw
  const unclosedGen = gen.record({
    body: gen.string({ minLength: 1, maxLength: 12, alphabet: 'abc测试数据123,' }),
    eol: gen.constantFrom('\n', '\r\n', '\r'),
  });
  assertProperty(unclosedGen, ({ body, eol }) => {
    const csv = `col_a,col_b${eol}1,"${body}${eol}2,ok${eol}`;
    assert.throws(() => parseDelimited(csv, ','), /unclosed quoted/i);
  }, { name: 'quanti_csv_unclosed_reject', runs: 30 });
});

test('Class 11: numeric/currency/percent/scientific/double-negation & ISO timezone date parsing invariants + NaN/Infinity schema rejection', () => {
  // 11a. Leading decimals, scientific notation, accounting parentheses double-negation guard, magnitudes, percent
  const numGen = gen.record({
    intPart: gen.int(1, 999),
    fracDigits: gen.int(1, 99),
    exp: gen.int(-4, 6),
    currency: gen.constantFrom('¥', '$', 'RMB ', 'USD '),
    mag: gen.constantFrom(['万', 1e4], ['亿', 1e8], ['千', 1e3], ['w', 1e4], ['k', 1e3]),
  });

  assertProperty(numGen, ({ intPart, fracDigits, exp, currency, mag: [magLabel, magMult] }) => {
    // Leading decimal ".<frac>"
    const leadingStr = `.${fracDigits}`;
    const leadingRes = parseNumericValue(leadingStr);
    assert.ok(leadingRes && Math.abs(leadingRes.value - Number(leadingStr)) < 1e-12, `leading decimal failed: ${leadingStr}`);

    // Scientific notation "<intPart>.<fracDigits>e<exp>"
    const sciStr = `${intPart}.${fracDigits}e${exp}`;
    const sciRes = parseNumericValue(sciStr);
    assert.ok(sciRes && Math.abs(sciRes.value - Number(sciStr)) <= Math.abs(Number(sciStr)) * 1e-12 + 1e-12);

    // Accounting parentheses + currency + inner minus MUST remain negative (NEVER double-negated positive!)
    const dblNeg1 = parseNumericValue(`(${currency}-${intPart})`);
    assert.ok(dblNeg1 && dblNeg1.value === -intPart, `(${currency}-${intPart}) must parse to -${intPart}, got ${JSON.stringify(dblNeg1)}`);
    const dblNeg2 = parseNumericValue(`(-${intPart}.${fracDigits})`);
    assert.ok(dblNeg2 && Math.abs(dblNeg2.value - (-Number(`${intPart}.${fracDigits}`))) < 1e-12);

    // Chinese/Latin magnitudes
    const magRes = parseNumericValue(`${currency}${intPart}${magLabel}`);
    assert.ok(magRes && Math.abs(magRes.value - intPart * magMult) <= 1e-6 * magMult);

    // Percent scale separation
    const pctVal = Number(`${intPart % 100}.${fracDigits}`);
    const pctRes = parseNumericValue(`${pctVal}%`);
    assert.equal(pctRes?.scale, 'percent');
    assert.ok(Math.abs(pctRes.percent_value - pctVal) < 1e-12);
    assert.ok(Math.abs(pctRes.fraction_value - pctVal / 100) < 1e-12);
  }, { name: 'quanti_numeric_invariants', runs: 60 });

  // 11b. ISO timezone offset invariance: same UTC instant across Z / +08:00 / -05:00 / +05:30 / +09:00 yields identical timestamp_ms
  const OFFSETS = [
    { label: 'Z', mins: 0 },
    { label: '+08:00', mins: 480 },
    { label: '-05:00', mins: -300 },
    { label: '+05:30', mins: 330 },
    { label: '+09:00', mins: 540 },
    { label: '-07:00', mins: -420 },
  ];
  const pad2 = (n) => String(n).padStart(2, '0');
  const formatAtOffset = (utcMs, offset) => {
    const shifted = new Date(utcMs + offset.mins * 60000);
    return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}T${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}${offset.label}`;
  };

  const tzGen = gen.record({
    year: gen.int(2018, 2030),
    month: gen.int(1, 12),
    day: gen.int(1, 28),
    hour: gen.int(0, 23),
    minute: gen.int(0, 59),
    second: gen.int(0, 59),
    offA: gen.constantFrom(...OFFSETS),
    offB: gen.constantFrom(...OFFSETS),
  });

  assertProperty(tzGen, ({ year, month, day, hour, minute, second, offA, offB }) => {
    const utcMs = Date.UTC(year, month - 1, day, hour, minute, second);
    const parsedA = parseDateValue(formatAtOffset(utcMs, offA));
    const parsedB = parseDateValue(formatAtOffset(utcMs, offB));
    assert.ok(parsedA && parsedB);
    assert.equal(parsedA.timestamp_ms, utcMs);
    assert.equal(parsedB.timestamp_ms, utcMs);
    assert.equal(parsedA.utc_iso, parsedB.utc_iso);
    assert.equal(parsedA.timezone_offset_minutes, offA.mins);
  }, { name: 'quanti_iso_tz_invariance', runs: 60 });

  // 11c. Schema NaN / Infinity / -Infinity rejection across number & integer types
  const badNumSchema = {
    type: 'object',
    required: ['val'],
    properties: { val: { type: 'number' } },
  };
  const badIntSchema = {
    type: 'object',
    required: ['val'],
    properties: { val: { type: 'integer' } },
  };
  const nonFiniteGen = gen.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);
  assertProperty(nonFiniteGen, (badVal) => {
    assert.throws(() => validateAgainstSchema({ val: badVal }, badNumSchema));
    assert.throws(() => validateAgainstSchema({ val: badVal }, badIntSchema));
  }, { name: 'quanti_schema_nonfinite_reject', runs: 15 });
});

test('Class 12: pure-Python Student-t CDF & Welch p-value differential property test (< 1e-10 vs scipy) + VIF constant-column stability', () => {
  const seed = resolveSeed({ name: 'quanti_python_student_t_vif' });
  const pyBin = process.env.QUANTI_PYTHON || 'python3';
  const tplDir = path.join(ROOT, 'references', 'stats-templates');

  const pyScript = `
import importlib.util, math, os, random, sys

tpl_dir = sys.argv[1]
seed = int(sys.argv[2])
rng = random.Random(seed)

def load_mod(name, filename):
    spec = importlib.util.spec_from_file_location(name, os.path.join(tpl_dir, filename))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

common = load_mod("_common_prop", "_common.py")
reg = load_mod("_reg_prop", "regression_diagnostics.py")
boot = load_mod("_boot_prop", "bootstrap_ci_hypothesis.py")

try:
    from scipy import stats as sp_stats
    has_scipy = True
except ImportError:
    sp_stats = None
    has_scipy = False

# 1. Exact symmetry, midpoint, [0,1] bounds, monotonicity & differential accuracy against scipy / exact formulas
for i in range(150):
    bucket = i % 4
    if bucket == 0:
        df = rng.choice([1.0, 2.0, 3.0, 5.0, 10.0])
    elif bucket == 1:
        df = rng.uniform(1.1, 25.0)
    elif bucket == 2:
        df = rng.uniform(25.0, 200.0)
    else:
        df = rng.uniform(200.0, 5000.0)

    t1 = rng.uniform(-25.0, 25.0)
    t2 = t1 + rng.uniform(0.01, 5.0)

    c0 = common.student_t_cdf(0.0, df)
    assert abs(c0 - 0.5) < 1e-12, f"midpoint failed df={df}: {c0}"

    c1 = common.student_t_cdf(t1, df)
    c1_neg = common.student_t_cdf(-t1, df)
    c2 = common.student_t_cdf(t2, df)

    assert 0.0 <= c1 <= 1.0, f"bounds failed df={df} t={t1}: {c1}"
    assert abs((c1 + c1_neg) - 1.0) < 1e-12, f"symmetry failed df={df} t={t1}: {c1} + {c1_neg}"
    assert c1 <= c2 + 1e-15, f"monotonicity failed df={df} t1={t1} t2={t2}: {c1} > {c2}"

    if df == 1.0:
        exact_cauchy = 0.5 + math.atan(t1) / math.pi
        assert abs(c1 - exact_cauchy) < 1e-11, f"df=1 Cauchy mismatch t={t1}: {c1} vs {exact_cauchy}"
    elif df == 2.0:
        exact_df2 = 0.5 + t1 / (2.0 * math.sqrt(2.0 + t1 * t1))
        assert abs(c1 - exact_df2) < 1e-11, f"df=2 exact mismatch t={t1}: {c1} vs {exact_df2}"

    if has_scipy:
        ref_cdf = float(sp_stats.t.cdf(t1, df))
        assert abs(c1 - ref_cdf) < 1e-10, f"scipy CDF mismatch df={df} t={t1}: got={c1} ref={ref_cdf}"
        got_p = common.student_t_two_sided_p(t1, df)
        ref_p = float(2.0 * sp_stats.t.sf(abs(t1), df))
        assert abs(got_p - ref_p) < 1e-10, f"scipy two-sided p mismatch df={df} t={t1}: got={got_p} ref={ref_p}"

# 2. Pure-Python Welch two-sample t-test (with scipy explicitly blocked!) vs scipy reference on small samples
if has_scipy:
    saved_sp = sys.modules.get("scipy")
    saved_st = sys.modules.get("scipy.stats")
    for _ in range(40):
        na = rng.randint(3, 12)
        nb = rng.randint(3, 12)
        a = [rng.gauss(10.0, 2.5) for _ in range(na)]
        b = [rng.gauss(12.0, 4.0) for _ in range(nb)]
        ref_res = sp_stats.ttest_ind(a, b, equal_var=False)
        sys.modules["scipy"] = None
        sys.modules["scipy.stats"] = None
        try:
            t_got, p_got, impl = boot.welch_test(a, b)
        finally:
            if saved_sp is not None:
                sys.modules["scipy"] = saved_sp
            else:
                sys.modules.pop("scipy", None)
            if saved_st is not None:
                sys.modules["scipy.stats"] = saved_st
            else:
                sys.modules.pop("scipy.stats", None)
        assert impl != "normal-approx-fallback", "must never use normal approximation"
        assert abs(t_got - float(ref_res.statistic)) < 1e-10, f"Welch t mismatch: {t_got} vs {ref_res.statistic}"
        assert abs(p_got - float(ref_res.pvalue)) < 1e-10, f"Welch p mismatch: {p_got} vs {ref_res.pvalue}"

# 3. VIF stability under random constant columns
for _ in range(30):
    n = rng.randint(12, 30)
    # Construct two nearly orthogonal healthy predictors + 1..2 constant columns
    x1 = [float(k) + rng.uniform(-0.1, 0.1) for k in range(n)]
    x2 = [math.sin(k * 1.3) + rng.uniform(-0.05, 0.05) for k in range(n)]
    c1 = [rng.uniform(-500.0, 500.0)] * n
    c2 = [rng.choice([0.0, 1.0, -7.5, 42.0])] * n
    cols = [x1, c1, x2, c2]
    vifs = reg.compute_vif(cols)
    assert len(vifs) == 4
    assert vifs[1] is None, f"constant col 1 VIF must be None, got {vifs[1]}"
    assert vifs[3] is None, f"constant col 2 VIF must be None, got {vifs[3]}"
    assert vifs[0] is not None and math.isfinite(vifs[0]) and 1.0 <= vifs[0] < 10.0, f"healthy x1 VIF unstable: {vifs[0]}"
    assert vifs[2] is not None and math.isfinite(vifs[2]) and 1.0 <= vifs[2] < 10.0, f"healthy x2 VIF unstable: {vifs[2]}"

print(f"OK seed={seed} has_scipy={has_scipy}")
`;

  const proc = spawnSync(pyBin, ['-c', pyScript, tplDir, String(seed)], { encoding: 'utf8' });
  assert.equal(proc.status, 0, `Python Student-t/VIF property test failed (seed=${seed}):\n${proc.stderr}\n${proc.stdout}`);
});

test('Class 13: single-pass assembleReport injection immunity + deterministic .md/.html byte-exact equality + tamper rejection', async (t) => {
  // 13a. Single-pass assembleReport immunity
  const TOKENS = ['{{WATERMARK}}', '{{REPORT_CONTENT}}', '{{REPORT_STYLE}}', '{{FOO}}', '{{KPI_1}}', '$$', '$&', "$'", '$1', '同比 +12.5%'];
  const asmGen = gen.record({
    parts: gen.array(gen.constantFrom(...TOKENS), { minLength: 1, maxLength: 8 }),
    unbound: gen.string({ minLength: 3, maxLength: 8, alphabet: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_' }),
  });
  const frameHtml = '<!doctype html><html><head><style>@media print{} {{REPORT_STYLE}}</style></head><body><main>{{REPORT_CONTENT}}</main><footer>{{WATERMARK}}</footer></body></html>';

  assertProperty(asmGen, ({ parts, unbound }) => {
    const contentHtml = `<section><p>${parts.join(' / ')}</p></section>`;
    const res = assembleReport({ frameHtml, styleCss: 'body{color:#111}', contentHtml });
    assert.equal(res.valid, true);
    assert.ok(res.html.includes(`<main>${contentHtml}</main>`));
    assert.ok(res.html.includes(`<footer>${CANONICAL_WATERMARK}</footer>`));

    const allowed = new Map();
    for (const m of contentHtml.matchAll(/\{\{[A-Z0-9_]+\}\}/g)) {
      allowed.set(m[0], (allowed.get(m[0]) ?? 0) + 1);
    }
    const v = validateReportHtml(res.html, { allowedPlaceholderCounts: allowed });
    assert.equal(v.valid, true, `validateReportHtml failed: ${JSON.stringify(v.errors)}`);

    const bad = assembleReport({ frameHtml: `${frameHtml}<div>{{UNSET_${unbound}}}</div>`, contentHtml });
    assert.equal(bad.valid, false);
    assert.equal(bad.error, 'unresolved_placeholders');
  }, { name: 'quanti_assemble_single_pass', runs: 60 });

  // 13b. Deterministic dual-format .md/.html byte/SHA-256 equality + tamper rejection
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-prop-c13-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const baseSpec = JSON.parse(fs.readFileSync(FX('smoke-report-spec.json'), 'utf8'));
  const baseResults = JSON.parse(fs.readFileSync(FX('smoke-analysis-results.json'), 'utf8'));
  const basePlan = JSON.parse(fs.readFileSync(FX('smoke-plan.json'), 'utf8'));

  const renderCaseGen = gen.record({
    aNotes: gen.int(40, 200),
    bNotes: gen.int(10, 80),
    tamperTarget: gen.constantFrom('html_kpi', 'html_title', 'md_kpi', 'md_title'),
  });

  let iter = 0;
  await assertPropertyAsync(renderCaseGen, async ({ aNotes, bNotes, tamperTarget }) => {
    iter += 1;
    const runDir = path.join(tmp, `run-${iter}`);
    const out2Dir = path.join(tmp, `copy-${iter}`);
    fs.mkdirSync(runDir, { recursive: true });
    fs.mkdirSync(out2Dir, { recursive: true });

    const spec = structuredClone(baseSpec);
    const results = structuredClone(baseResults);
    const plan = structuredClone(basePlan);
    spec.tier = 'quick';
    plan.tier = 'quick';

    const shareVal = Number((bNotes / (aNotes + bNotes)).toFixed(4));
    results.results['a-notes'].value = aNotes;
    results.results['b-notes'].value = bNotes;
    if (results.results['total-notes']) results.results['total-notes'].value = aNotes + bNotes;
    if (results.results['b-share']) results.results['b-share'].value = shareVal;
    if (results.results['channel-scale-series']) {
      results.results['channel-scale-series'].value = [
        { label: 'A 渠道', value: aNotes },
        { label: 'B 渠道', value: bNotes },
      ];
    }

    const planText = JSON.stringify(plan, null, 2);
    results.input.plan_sha256 = sha256(planText);
    const profile = {
      schema_version: '2.0',
      input: 'fixture',
      snapshot: { sha256: results.input.data_snapshot_sha256, bytes: 128 },
      row_count: aNotes + bNotes,
      column_count: 4,
      columns: [{ name: 'channel', non_null: aNotes + bNotes, missing: 0, inferred_type: 'string' }],
    };

    fs.writeFileSync(path.join(runDir, 'data-profile.json'), JSON.stringify(profile, null, 2), 'utf8');
    fs.writeFileSync(path.join(runDir, 'plan.json'), planText, 'utf8');
    fs.writeFileSync(path.join(runDir, 'analysis-results.json'), JSON.stringify(results, null, 2), 'utf8');
    fs.writeFileSync(path.join(runDir, 'report-spec.json'), JSON.stringify(spec, null, 2), 'utf8');

    const r1 = await runQuanti(['render', runDir]);
    assert.equal(r1.status, 0, `render #1 failed: ${r1.stderr}`);
    const html2 = path.join(out2Dir, 'analysis-report.html');
    const md2 = path.join(out2Dir, 'analysis-report.md');
    const r2 = await runQuanti(['render', runDir, '--output', html2, '--markdown', md2]);
    assert.equal(r2.status, 0, `render #2 failed: ${r2.stderr}`);

    const htmlPath = path.join(runDir, 'analysis-report.html');
    const mdPath = path.join(runDir, 'analysis-report.md');
    const html1 = fs.readFileSync(htmlPath, 'utf8');
    const md1 = fs.readFileSync(mdPath, 'utf8');
    assert.equal(sha256(html1), sha256(fs.readFileSync(html2, 'utf8')), 'HTML render must be byte-deterministic');
    assert.equal(sha256(md1), sha256(fs.readFileSync(md2, 'utf8')), 'MD render must be byte-deterministic');

    const okFinal = await runQuanti(['check', runDir, '--stage', 'final', '--no-handoff']);
    assert.equal(okFinal.status, 0, `untampered final check failed:\n${okFinal.stdout}\n${okFinal.stderr}`);

    if (tamperTarget === 'html_kpi') {
      const next = html1.replace(`${aNotes}篇`, `${aNotes + 777}篇`);
      assert.notEqual(next, html1, 'html_kpi tamper must mutate file');
      fs.writeFileSync(htmlPath, next, 'utf8');
    } else if (tamperTarget === 'html_title') {
      const next = html1.replace(spec.title, `${spec.title}（热改）`);
      assert.notEqual(next, html1, 'html_title tamper must mutate file');
      fs.writeFileSync(htmlPath, next, 'utf8');
    } else if (tamperTarget === 'md_kpi') {
      const next = md1.replace(`${aNotes}篇`, `${aNotes + 777}篇`);
      assert.notEqual(next, md1, 'md_kpi tamper must mutate file');
      fs.writeFileSync(mdPath, next, 'utf8');
    } else {
      const next = md1.replace(spec.title, `${spec.title}（热改）`);
      assert.notEqual(next, md1, 'md_title tamper must mutate file');
      fs.writeFileSync(mdPath, next, 'utf8');
    }

    const badFinal = await runQuanti(['check', runDir, '--stage', 'final', '--no-handoff']);
    assert.notEqual(badFinal.status, 0, `tampering ${tamperTarget} MUST be blocked by final check`);
  }, { name: 'quanti_dual_format_deterministic_tamper', runs: 8 });
});

test('Class 14: raw_meta coded-corpus handoff invariance (random numeric/string keys survive --from-quali-analysis without colliding with system row_id)', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-prop-c14-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const keyGen = gen.string({ minLength: 3, maxLength: 8, alphabet: 'abcdefghij' });
  const handoffGen = gen.record({
    numKey: keyGen.map((s) => `num_${s}`),
    strKey: keyGen.map((s) => `cat_${s}`),
    rowsData: gen.array(
      gen.record({
        numVal: gen.int(1, 5000),
        strVal: gen.constantFrom('华东', '华南', '华北', '西南'),
        userRowId: gen.string({ minLength: 3, maxLength: 8, alphabet: 'XYZ012345' }),
        code: gen.constantFrom('theme_speed', 'theme_price', 'theme_quality'),
      }),
      { minLength: 3, maxLength: 8 },
    ),
  });

  let iter = 0;
  await assertPropertyAsync(handoffGen, async ({ numKey, strKey, rowsData }) => {
    iter += 1;
    const baseDir = path.join(tmp, `handoff-${iter}`);
    const rawDir = path.join(baseDir, 'raw');
    const qualiDir = path.join(baseDir, 'quali-run');
    const quantiOut = path.join(baseDir, 'quanti', 'normalized-dataset.jsonl');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.mkdirSync(qualiDir, { recursive: true });

    const normLines = rowsData.map((r, i) => JSON.stringify({
      record_id: `ds1__r${i + 1}`,
      source_id: 'ds1',
      dataset_id: 'ds1',
      locator: `r${i + 1}`,
      actor_identity: `U${i + 1}`,
      identity_status: 'inferred',
      evidence_role: 'survey_open_ended',
      text: `示例评论 ${i + 1}`,
      raw_meta: {
        [numKey]: r.numVal,
        [strKey]: r.strVal,
        row_id: r.userRowId,
      },
    }));
    const codedLines = rowsData.map((r, i) => JSON.stringify({
      record_id: `ds1__r${i + 1}`,
      primary_code: r.code,
      codes: [r.code],
    }));

    const normPath = path.join(qualiDir, 'normalized-corpus.jsonl');
    const codedPath = path.join(qualiDir, 'coded-corpus.jsonl');
    fs.writeFileSync(normPath, `${normLines.join('\n')}\n`, 'utf8');
    fs.writeFileSync(codedPath, `${codedLines.join('\n')}\n`, 'utf8');
    fs.writeFileSync(path.join(qualiDir, 'evidence-index.json'), JSON.stringify({
      schema_version: '2.0',
      entries: [{
        evidence_id: 'ev-1',
        record_id: 'ds1__r1',
        source_id: 'ds1',
        dataset_id: 'ds1',
        locator: 'r1',
        actor_identity: 'U1',
        identity_status: 'inferred',
        evidence_role: 'survey_open_ended',
        handle: 'E01',
        text: '示例评论 1',
        context: '测试',
      }],
    }, null, 2), 'utf8');
    fs.writeFileSync(path.join(qualiDir, 'report.md'), '# Quali Report\n\nDemo.\n', 'utf8');
    fs.writeFileSync(path.join(rawDir, 'ds1.csv'), 'id,body\nr1,sample\n', 'utf8');

    const siPath = path.join(qualiDir, 'source-index.json');
    const initRes = await invokeFactCheck(['ledger', 'init', siPath, '--source-root', '..']);
    assert.equal(initRes.status, 0, initRes.stderr);
    const batchRes = await invokeFactCheck(
      ['ledger', 'register', siPath, '--json-stdin', '--stamp', '--strict-files'],
      {
        stdin: JSON.stringify([{
          source_id: 'ds1',
          origin: { path: 'raw/ds1.csv' },
          provenance: 'source',
          coverage: { status: 'full', read_scope: null, reason: null, impact_if_incomplete: null },
          audit_layer: {
            mode: 'normalized_corpus',
            path: 'normalized-corpus.jsonl',
            method: 'planners-quali-box/ingest',
            snapshot_sha256: 'd'.repeat(64),
          },
          meta: { kind: 'corpus', role: '原始输入' },
        }]),
      },
    );
    assert.equal(batchRes.status, 0, batchRes.stderr);

    const analysisArtifacts = [
      { role: 'coded_corpus', path: 'coded-corpus.jsonl' },
      { role: 'evidence_index', path: 'evidence-index.json' },
      { role: 'report_markdown', path: 'report.md' },
    ];
    fs.writeFileSync(path.join(qualiDir, 'verified-analysis.json'), JSON.stringify({
      contract_version: 'verified-analysis/1.0.0',
      source_id: 'quali-handoff',
      report_path: 'report.md',
      kind: 'document',
      role: '定性编码交接',
      method: 'planners-quali-box/v4',
      source_index: 'source-index.json',
      derived_from_sources: ['ds1'],
      artifacts: analysisArtifacts,
    }, null, 2), 'utf8');

    const regVa = await invokeFactCheck(
      ['ledger', 'register', siPath, '--json-stdin', '--stamp', '--strict-files'],
      {
        stdin: JSON.stringify({
          source_id: 'quali-handoff',
          origin: { path: 'quali-run/report.md' },
          provenance: 'verified_derived',
          coverage: { status: 'full', read_scope: null, reason: null, impact_if_incomplete: null },
          audit_layer: {
            mode: 'verified_analysis',
            path: 'verified-analysis.json',
            method: 'planners-quali-box/v4',
            artifacts: analysisArtifacts,
            derived_from_sources: ['ds1'],
          },
          meta: { kind: 'document', role: '定性编码交接' },
        }),
      },
    );
    assert.equal(regVa.status, 0, regVa.stderr);

    const res = await runQuanti([
      'normalize',
      '--from-quali-analysis', qualiDir,
      '--output', quantiOut,
    ]);
    assert.equal(res.status, 0, `normalize --from-quali-analysis failed:\n${res.stdout}\n${res.stderr}`);

    const outRows = fs.readFileSync(quantiOut, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));

    assert.equal(outRows.length, rowsData.length);
    const sysRowIds = new Set();
    for (let i = 0; i < rowsData.length; i += 1) {
      const got = outRows[i];
      const exp = rowsData[i];
      assert.equal(got[numKey], exp.numVal, `raw_meta numeric key "${numKey}" lost or corrupted`);
      assert.equal(got[strKey], exp.strVal, `raw_meta string key "${strKey}" lost or corrupted`);
      assert.notEqual(got.row_id, exp.userRowId, 'user raw_meta.row_id MUST NOT overwrite system row_id');
      assert.equal(got.raw_row_id ?? got.source_row_id, exp.userRowId, `user raw_meta.row_id must be isolated cleanly, got keys=${JSON.stringify(Object.keys(got))}`);
      assert.ok(!sysRowIds.has(got.row_id), 'system row_id must remain unique');
      sysRowIds.add(got.row_id);
    }
  }, { name: 'quanti_raw_meta_handoff', runs: 10 });
});

test('Class 15: quantitative chart compilation invariants (negative bar/grouped-bar/combo-bar-line, line, scatter, non-monotonic funnel SVG==table parity, multi-heatmap unique gradient IDs)', () => {
  const resolveDatum = (d) => formatChartNumber(d.value, { digits: 1 });
  const plainText = (s) => String(s ?? '');

  const assertSvgInvariants = (svg, chartSpec, renderOpts = {}) => {
    assert.equal(typeof svg, 'string');
    assert.ok(svg.startsWith('<svg') && svg.trim().endsWith('</svg>'), `${chartSpec.type}: SVG envelope malformed`);
    assert.equal((svg.match(/<svg\b/g) ?? []).length, (svg.match(/<\/svg>/g) ?? []).length, `${chartSpec.type}: unbalanced <svg> tags`);
    const vbMatch = svg.match(/viewBox="([^"]+)"/);
    assert.ok(vbMatch, `${chartSpec.type}: missing viewBox`);
    const vbNums = vbMatch[1].trim().split(/\s+/).map(Number);
    assert.equal(vbNums.length, 4);
    assert.ok(vbNums.every((n) => Number.isFinite(n)) && vbNums[2] > 0 && vbNums[3] > 0, `${chartSpec.type}: invalid viewBox ${vbMatch[1]}`);

    for (const forbidden of ['NaN', 'Infinity', 'undefined', '[object Object]']) {
      assert.equal(svg.includes(forbidden), false, `${chartSpec.type}: SVG contains forbidden token "${forbidden}"`);
    }

    // All rendered <rect> elements must have non-negative finite width & height
    for (const rm of svg.matchAll(/<rect\b([^>]*)\/>/g)) {
      const attrs = rm[1];
      const w = Number((attrs.match(/\bwidth="([^"]+)"/) || [])[1]);
      const h = Number((attrs.match(/\bheight="([^"]+)"/) || [])[1]);
      if (Number.isFinite(w)) assert.ok(w >= 0, `${chartSpec.type}: negative rect width=${w}`);
      if (Number.isFinite(h)) assert.ok(h >= 0, `${chartSpec.type}: negative rect height=${h}`);
    }

    // Determinism: compiling identical spec twice must emit 100% identical bytes
    const svg2 = renderChartSvg(chartSpec, { resolveDatum, plainText, ...renderOpts });
    assert.equal(svg, svg2, `${chartSpec.type}: chart SVG compilation must be deterministic`);
  };

  // 15a. Bar chart (positive + randomized negative & mixed-sign values anchored at 0)
  const barGen = gen.array(gen.int(-2000, 2000), { minLength: 2, maxLength: 8 })
    .filter((vals) => vals.some((v) => v < 0) && vals.some((v) => v > 0));
  assertProperty(barGen, (vals) => {
    const spec = {
      type: 'bar',
      title: '渠道净增规模对比',
      data: vals.map((v, i) => ({ label: `渠道${i + 1}`, value: v, highlight: i === 0 })),
    };
    const svg = renderChartSvg(spec, { resolveDatum, plainText });
    assertSvgInvariants(svg, spec);
    assert.ok(svg.includes('class="bar is-negative"'), 'negative bar values must use negative styling');
    // Left category labels must stay strictly left of all bar rects
    const labelXs = [...svg.matchAll(/<text\b[^>]*class="chart-label"[^>]*x="([^"]+)"/g)].map((m) => Number(m[1]));
    const barXs = [...svg.matchAll(/<rect\b[^>]*class="bar[^"]*"[^>]*x="([^"]+)"/g)].map((m) => Number(m[1]));
    if (labelXs.length && barXs.length) {
      assert.ok(Math.min(...barXs) > Math.max(...labelXs), 'negative bar rect must not collide with left category labels');
    }
  }, { name: 'chart_bar_negative_invariants', runs: 30 });

  // 15b. Line chart (multi-point trend)
  const lineGen = gen.array(gen.int(10, 2000), { minLength: 3, maxLength: 10 });
  assertProperty(lineGen, (vals) => {
    const spec = {
      type: 'line',
      title: '月度走势',
      data: vals.map((v, i) => ({ label: `${i + 1}月`, value: v })),
    };
    assertSvgInvariants(renderChartSvg(spec, { resolveDatum, plainText }), spec);
  }, { name: 'chart_line_invariants', runs: 30 });

  // 15c. Scatter chart (varied x, y points)
  const scatterGen = gen.array(
    gen.record({ x: gen.int(1, 500), y: gen.int(1, 500) }),
    { minLength: 3, maxLength: 12 },
  ).filter((pts) => new Set(pts.map((p) => p.x)).size >= 2 && new Set(pts.map((p) => p.y)).size >= 2);
  assertProperty(scatterGen, (pts) => {
    const spec = {
      type: 'scatter',
      title: '投入与转化散点',
      x_label: '投入',
      y_label: '转化',
      data: pts.map((p, i) => ({ label: `P${i + 1}`, x: p.x, y: p.y })),
    };
    assertSvgInvariants(renderChartSvg(spec, { resolveDatum, plainText }), spec);
  }, { name: 'chart_scatter_invariants', runs: 30 });

  // 15d. Grouped-bar chart (vertical AND horizontal orientations with randomized negative values)
  const groupedGen = gen.record({
    orientation: gen.constantFrom('vertical', 'horizontal'),
    groups: gen.array(
      gen.record({ s1: gen.int(-800, 1000), s2: gen.int(-800, 1000) }),
      { minLength: 2, maxLength: 6 },
    ).filter((gs) => gs.some((g) => g.s1 < 0 || g.s2 < 0) && gs.some((g) => g.s1 > 0 || g.s2 > 0)),
  });
  assertProperty(groupedGen, ({ orientation, groups }) => {
    const spec = {
      type: 'grouped-bar',
      orientation,
      title: '季度分渠道净变动对比',
      data: groups.map((g, i) => ({
        label: `Q${i + 1}`,
        values: [
          { series: '线上', value: g.s1 },
          { series: '线下', value: g.s2 },
        ],
      })),
    };
    const svg = renderChartSvg(spec, { resolveDatum, plainText });
    assertSvgInvariants(svg, spec);
    assert.ok(svg.includes('class="axis"'), `grouped-bar (${orientation}) with negative values must draw 0-axis baseline`);
    const axisMatch = svg.match(/<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)" class="axis"\/>/);
    assert.ok(axisMatch, `grouped-bar (${orientation}) missing axis <line>`);
    const [, ax1, ay1] = axisMatch.map(Number);
    const barRects = [...svg.matchAll(/<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"[^>]*><title>/g)]
      .map((m) => ({ x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) }));
    assert.ok(barRects.length >= 4, `grouped-bar (${orientation}) expected bar rects`);
    if (orientation === 'vertical') {
      assert.ok(barRects.some((r) => Math.abs((r.y + r.h) - ay1) <= 2.1), 'vertical grouped-bar must anchor positive bars on zeroY');
      assert.ok(barRects.some((r) => Math.abs(r.y - ay1) <= 2.1), 'vertical grouped-bar must anchor negative bars downward from zeroY');
    } else {
      assert.ok(barRects.some((r) => Math.abs(r.x - ax1) <= 2.1), 'horizontal grouped-bar must anchor positive bars rightward from zeroX');
      assert.ok(barRects.some((r) => Math.abs((r.x + r.w) - ax1) <= 2.1), 'horizontal grouped-bar must anchor negative bars leftward from zeroX');
    }
  }, { name: 'chart_grouped_bar_negative_invariants', runs: 30 });

  // 15e. Combo-bar-line chart with randomized negative bars & varied line trend
  const comboGen = gen.array(
    gen.record({ bar: gen.int(-600, 900), line: gen.int(10, 95) }),
    { minLength: 3, maxLength: 7 },
  ).filter((pts) => pts.some((p) => p.bar < 0) && pts.some((p) => p.bar > 0));
  assertProperty(comboGen, (pts) => {
    const spec = {
      type: 'combo-bar-line',
      title: '净增额与转化率双轴趋势',
      bar_label: '净增额',
      line_label: '转化率',
      line_format: 'percent',
      line_input_scale: 'percent',
      data: pts.map((p, i) => ({ label: `M${i + 1}`, bar: p.bar, line: p.line })),
    };
    const svg = renderChartSvg(spec, { resolveDatum, plainText });
    assertSvgInvariants(svg, spec);
    const axisMatch = svg.match(/<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)" class="axis"\/>/);
    assert.ok(axisMatch, 'combo-bar-line with negative bars must draw 0-axis baseline');
    const zeroY = Number(axisMatch[2]);
    const barRects = [...svg.matchAll(/<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"[^>]*><title>/g)]
      .map((m) => ({ x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) }));
    assert.ok(barRects.some((r) => Math.abs((r.y + r.h) - zeroY) <= 2.1), 'combo-bar-line must anchor positive bars on zeroY');
    assert.ok(barRects.some((r) => Math.abs(r.y - zeroY) <= 2.1), 'combo-bar-line must anchor negative bars downward from zeroY');
  }, { name: 'chart_combo_bar_line_negative_invariants', runs: 30 });

  // 15f. Funnel chart (BOTH monotonic and randomized non-monotonic steps asserting SVG == table parity)
  const funnelGen = gen.array(gen.int(50, 2000), { minLength: 3, maxLength: 6 })
    .filter((counts) => counts.some((v, idx) => idx > 0 && v > counts[idx - 1]));
  assertProperty(funnelGen, (counts) => {
    const spec = {
      type: 'funnel',
      title: '含回流扩张的转化漏斗',
      format: 'number',
      digits: 0,
      data: counts.map((v, i) => ({ label: `阶段${i + 1}`, value: v, format: 'number', digits: 0 })),
    };
    const svg = renderChartSvg(spec, { resolveDatum, plainText });
    assertSvgInvariants(svg, spec);
    const tableRows = chartTableRows(spec, resolveDatum);
    assert.equal(tableRows.length, counts.length);
    for (let i = 0; i < tableRows.length; i += 1) {
      const [, countStr, ofTopStr] = tableRows[i];
      assert.ok(svg.includes(countStr), `funnel SVG missing stage count ${countStr} from table`);
      if (i > 0) {
        assert.ok(svg.includes(`(${ofTopStr})`), `funnel SVG of-top ratio must match table (${ofTopStr}) verbatim`);
      }
    }
    assert.ok(svg.includes('↑'), 'non-monotonic funnel expansion step must render upward indicator ↑');
  }, { name: 'chart_nonmonotonic_funnel_parity_invariants', runs: 30 });

  // 15g. Multi-heatmap unique gradient IDs (same rows × cols, distinct values or view_ids)
  const multiHeatmapGen = gen.record({
    rows: gen.int(2, 4),
    cols: gen.int(2, 4),
    valsA: gen.array(gen.int(0, 100), { minLength: 16, maxLength: 16 }),
    valsB: gen.array(gen.int(0, 100), { minLength: 16, maxLength: 16 }),
  });
  assertProperty(multiHeatmapGen, ({ rows, cols, valsA, valsB }) => {
    const buildData = (vals) => {
      const data = [];
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          data.push({ row: `R${r + 1}`, column: `C${c + 1}`, value: vals[r * 4 + c] });
        }
      }
      return data;
    };
    const specA = { type: 'heatmap', view_id: 'hm-alpha', title: '矩阵甲', data: buildData(valsA) };
    const specB = { type: 'heatmap', view_id: 'hm-beta', title: '矩阵乙', data: buildData(valsB) };
    const svgA = renderChartSvg(specA, { resolveDatum, plainText, chartIndex: 1 });
    const svgB = renderChartSvg(specB, { resolveDatum, plainText, chartIndex: 2 });
    assertSvgInvariants(svgA, specA, { chartIndex: 1 });
    assertSvgInvariants(svgB, specB, { chartIndex: 2 });
    const idA = (svgA.match(/<linearGradient id="([^"]+)"/) || [])[1];
    const idB = (svgB.match(/<linearGradient id="([^"]+)"/) || [])[1];
    assert.ok(idA && idB, 'both heatmaps must define linearGradient IDs');
    assert.notEqual(idA, idB, `same-dimension heatmaps collided on gradient id="${idA}"`);
    assert.ok(svgA.includes(`url(#${idA})`) && svgB.includes(`url(#${idB})`));
  }, { name: 'chart_multi_heatmap_unique_ids_invariants', runs: 30 });
});

test('Class 16: gate calibration invariants (product spec-token whitelist vs unbound statistics + judgment_title_consistency short-title anchoring & polarity)', () => {
  // 16a. findUnboundProseNumbers: uppercase word-bounded spec tokens pass while arbitrary unbound numbers, lowercase units, & quantified counts always fail
  const SPEC_TOKENS = ['2K', '4K', '8K', '2D', '3D', '4D', '2G', '3G', '4G', '5G', '6G', '720P', '1080P', '1440P', '2160P'];
  const specCaseGen = gen.record({
    tok1: gen.constantFrom(...SPEC_TOKENS),
    tok2: gen.constantFrom(...SPEC_TOKENS),
    wrap: gen.constantFrom('space', 'cjk', 'parens', 'slash', 'english_period'),
    statInt: gen.int(1, 1899),
    statFrac: gen.int(1, 99),
    badThousands: gen.constantFrom(1, 3, 5, 6, 7, 9, 10, 12, 25, 50, 100, 250),
    badWeight: gen.int(10, 450),
    badDays: gen.int(7, 180),
    classifier: gen.constantFrom('人', '条评论', '篇', '样本', '用户', '订单', '帖子', '好评', '差评'),
    qtyPrefix: gen.constantFrom('约', '近', '超', '达', '破', '共', '满', '流失', '新增', '覆盖', '累计'),
    lookalikeKind: gen.constantFrom(
      'thousands', 'currency_prefix', 'currency_suffix', 'percent_suffix', 'plus_suffix',
      'decimal_k', 'unit_suffix', 'weight_g', 'small_weight_g', 'days_d', 'small_days_d',
      'lower_k_count', 'upper_k_classifier', 'qty_prefix_k', 'fraction', 'bare_pct',
    ),
  });

  assertProperty(specCaseGen, ({
    tok1, tok2, wrap, statInt, statFrac, badThousands, badWeight, badDays, classifier, qtyPrefix, lookalikeKind,
  }) => {
    const t1 = tok1;
    const t2 = tok2;
    let cleanProse;
    if (wrap === 'space') cleanProse = `旗舰 Speed ${t1} 与 ${t2} 系列累计 {{metric:a-notes}}。`;
    else if (wrap === 'cjk') cleanProse = `轻量${t1}跑鞋与${t2}版本占比 {{metric:b-share}}。`;
    else if (wrap === 'parens') cleanProse = `核心机型（${t1}、${t2}）走势稳定，共 {{metric:a-notes}}。`;
    else if (wrap === 'slash') cleanProse = `对比 ${t1}/${t2} 规格版本，样本量 {{metric:total-notes}}。`;
    else cleanProse = `Users prefer Speed ${t1} and ${t2}. Bound total: {{metric:a-notes}}.`;

    assert.deepEqual(
      findUnboundProseNumbers(cleanProse),
      [],
      `clean spec-token prose must return []: ${cleanProse}`,
    );

    let dirtyTail;
    let expectedDigitNeedle;
    switch (lookalikeKind) {
      case 'thousands':
        dirtyTail = `曝光达 ${badThousands}K`;
        expectedDigitNeedle = String(badThousands);
        break;
      case 'currency_prefix':
        dirtyTail = '预算 ¥4K 售价 $2K';
        expectedDigitNeedle = '4';
        break;
      case 'currency_suffix':
        dirtyTail = '客单价 4K元 与 2K块';
        expectedDigitNeedle = '4';
        break;
      case 'percent_suffix':
        dirtyTail = '异常 4K%';
        expectedDigitNeedle = '4';
        break;
      case 'plus_suffix':
        dirtyTail = '评论数 2K+';
        expectedDigitNeedle = '2';
        break;
      case 'decimal_k':
        dirtyTail = `净增 ${statInt}.${statFrac}K`;
        expectedDigitNeedle = `${statInt}.${statFrac}`;
        break;
      case 'unit_suffix':
        dirtyTail = '缓存 4KB 内存 5GB 距离 2Km';
        expectedDigitNeedle = '4';
        break;
      case 'weight_g':
        dirtyTail = `鞋重 ${badWeight}g`;
        expectedDigitNeedle = String(badWeight);
        break;
      case 'small_weight_g':
        dirtyTail = '重 5g';
        expectedDigitNeedle = '5';
        break;
      case 'days_d':
        dirtyTail = `留存窗口 ${badDays}D`;
        expectedDigitNeedle = String(badDays);
        break;
      case 'small_days_d':
        dirtyTail = '留存 3d';
        expectedDigitNeedle = '3';
        break;
      case 'lower_k_count':
        dirtyTail = '流失 4k 人';
        expectedDigitNeedle = '4';
        break;
      case 'upper_k_classifier':
        dirtyTail = `收集 2K ${classifier}`;
        expectedDigitNeedle = '2';
        break;
      case 'qty_prefix_k':
        dirtyTail = `${qtyPrefix} 4K`;
        expectedDigitNeedle = '4';
        break;
      case 'fraction':
        dirtyTail = `抽检命中 ${statInt}/${statInt + 3}`;
        expectedDigitNeedle = String(statInt);
        break;
      default:
        dirtyTail = `好评率 ${statInt % 100}.${statFrac}%`;
        expectedDigitNeedle = `${statInt % 100}.${statFrac}`;
        break;
    }

    const dirtyProse = `${cleanProse} ${dirtyTail}。`;
    const found = findUnboundProseNumbers(dirtyProse);
    assert.ok(found.length > 0, `dirty prose (${lookalikeKind}) MUST be caught: ${dirtyProse}`);
    assert.ok(
      found.includes(expectedDigitNeedle),
      `expected "${expectedDigitNeedle}" in ${JSON.stringify(found)} for ${dirtyProse}`,
    );
  }, { name: 'quanti_spec_token_whitelist_invariants', runs: 100 });

  // 16b. checkJudgmentTitleConsistency: valid short titles pass; dangling/missing ID, status/metric/direction flips always fail
  const entityPairGen = gen.constantFrom(
    ['A 渠道', 'B 渠道'],
    ['华东区', '华南区'],
    ['Speed 2K', '竞品均值'],
    ['旗舰款', '基础款'],
  );
  const titlePropGen = gen.record({
    pair: entityPairGen,
    trendUp: gen.bool(),
    compHigher: gen.bool(),
    actionStatus: gen.constantFrom('no-action', 'data-needed', 'test-first', 'direct'),
  });

  assertProperty(titlePropGen, ({ pair: [left, right], trendUp, compHigher, actionStatus }) => {
    const compWord = compHigher ? '高于' : '低于';
    const flipCompWord = compHigher ? '低于' : '高于';
    const trendWord = trendUp ? '上升' : '下降';
    const flipTrendWord = trendUp ? '下降' : '上升';

    const makeBaseSpec = () => ({
      metrics: {
        'm-own': { result_id: 'res-own', format: 'number' },
        'm-other': { result_id: 'res-other', format: 'number' },
      },
      facts: [
        { fact_id: 'f-1', result_refs: ['res-own'] },
        { fact_id: 'f-2', result_refs: ['res-other'] },
      ],
      judgments: [
        {
          judgment_id: 'j-comp',
          title: `${left}在样本期内核心表现显著${compWord}${right}，需结合分母口径审慎解读`,
          fact_refs: ['f-1'],
          result_refs: ['res-own'],
          claim_status: actionStatus === 'direct' ? 'verified' : 'conditional',
          action_status: actionStatus,
        },
        {
          judgment_id: 'j-trend',
          title: `${left}近期复购率呈现持续${trendWord}走势，单月波动仍需追踪`,
          fact_refs: ['f-2'],
          result_refs: ['res-other'],
          claim_status: 'conditional',
          action_status: 'data-needed',
        },
      ],
      hero: {
        judgment_id: 'j-comp',
        headline: `${left}表现${compWord}${right}`,
        action_status: actionStatus,
        conclusions: [
          { judgment_id: 'j-comp', title: `${right}表现${flipCompWord}${left}`, target: 's-comp' },
          { judgment_id: 'j-trend', title: `${left}复购率持续${trendWord}`, target: 's-trend' },
        ],
      },
      sections: [
        { id: 's-comp', judgment_id: 'j-comp', title: `${left}指标 {{metric:m-own}} ${compWord}${right}` },
        { id: 's-trend', judgment_id: 'j-trend', title: `${left}复购呈${trendWord}态势` },
      ],
    });

    // 1. Valid concise headlines (including swapped equivalent comparison & anchored metric) ALWAYS pass
    const ok = checkJudgmentTitleConsistency(makeBaseSpec());
    assert.equal(ok.valid, true, `valid short headlines must pass, got ${JSON.stringify(ok.errors)}`);

    // 2. Same-order comparative flip AND swapped-subject same-comparator inversion ALWAYS fail
    const badComp = makeBaseSpec();
    badComp.sections[0].title = `${left}表现${flipCompWord}${right}`;
    assert.equal(checkJudgmentTitleConsistency(badComp).valid, false, 'same-order comparative flip must fail');

    const badSwapSameComp = makeBaseSpec();
    badSwapSameComp.sections[0].title = `${right}表现${compWord}${left}`;
    assert.equal(checkJudgmentTitleConsistency(badSwapSameComp).valid, false, 'swapped-subject same-comparator inversion must fail');

    // 3. Trend polarity flip ALWAYS fails
    const badTrend = makeBaseSpec();
    badTrend.sections[1].title = `${left}复购呈${flipTrendWord}态势`;
    assert.equal(checkJudgmentTitleConsistency(badTrend).valid, false, 'trend polarity flip must fail');

    // 4. Cross-judgment metric ALWAYS fails
    const badMetric = makeBaseSpec();
    badMetric.sections[0].title = `${left}指标 {{metric:m-other}} ${compWord}${right}`;
    assert.equal(checkJudgmentTitleConsistency(badMetric).valid, false, 'cross-judgment metric binding must fail');

    // 5. Dangling & missing judgment_id ALWAYS fail
    const badDangling = makeBaseSpec();
    badDangling.sections[0].judgment_id = 'ghost-j';
    assert.equal(checkJudgmentTitleConsistency(badDangling).valid, false, 'dangling judgment_id must fail');

    const badMissing = makeBaseSpec();
    delete badMissing.hero.conclusions[0].judgment_id;
    assert.equal(checkJudgmentTitleConsistency(badMissing).valid, false, 'missing judgment_id must fail');

    // 6. Conflicting action_status wording ALWAYS fails
    const badStatus = makeBaseSpec();
    badStatus.sections[0].title = actionStatus === 'direct'
      ? '暂不行动，数据不足无法决策'
      : actionStatus === 'test-first'
        ? `${left}领先，跳过验证直接全量上线`
        : `${left}领先，建议立即全量加码投放`;
    assert.equal(checkJudgmentTitleConsistency(badStatus).valid, false, `conflicting action_status wording must fail for ${actionStatus}`);
  }, { name: 'quanti_judgment_title_consistency_invariants', runs: 60 });
});

test('Class 17 (Wave 2 T-01): compute thin derived-column left-join merge invariants (100% row/order/origin equality, partial subset null-fill, upstream collision prefixing, and deterministic single-byte tamper detection)', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-prop-c17-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const rowGen = gen.record({
    brand: gen.constantFrom('BrandA', 'BrandB', 'BrandC'),
    score: gen.int(-500, 5000),
    noteText: gen.string({ minLength: 2, maxLength: 14, alphabet: 'abc测试评论数据123 ' }),
    upstreamCode: gen.constantFrom('theme_price', 'theme_quality', 'theme_service'),
    includeInSidecar: gen.bool(0.7),
    tierVal: gen.constantFrom('top', 'mid', '', null),
    metricVal: gen.oneOf(gen.int(-100, 1000), gen.constant(0), gen.constant(null)),
    flagVal: gen.constantFrom(true, false, null),
    tagsVal: gen.constantFrom(['hot', 'save'], ['base'], [], null),
    altCode: gen.constantFrom('re_price', 're_quality', 're_service'),
  });

  const caseGen = gen.record({
    rows: gen.array(rowGen, { minLength: 3, maxLength: 10 }).filter((rs) => rs.some((r) => r.includeInSidecar)),
    reverseSidecarOrder: gen.bool(),
    collideUpstream: gen.bool(),
    tamperOffset: gen.int(0, 10000),
  });

  let iter = 0;
  await assertPropertyAsync(caseGen, async ({ rows, reverseSidecarOrder, collideUpstream, tamperOffset }) => {
    iter += 1;
    const runDir = path.join(tmp, `run-${iter}`);
    fs.mkdirSync(path.join(runDir, 'work'), { recursive: true });

    const baseRows = rows.map((r, i) => ({
      record_id: `rec_${iter}_${i + 1}`,
      row_id: `rec_${iter}_${i + 1}`,
      source_id: 'src-prop',
      source_file: path.join(runDir, 'raw-virtual.csv'),
      source_group: 'prop',
      source_row: i + 2,
      brand: r.brand,
      score: r.score,
      text: r.noteText,
      primary_code: r.upstreamCode,
      duplicate_entity: false,
      canonical_sample: true,
    }));

    const basePath = path.join(runDir, 'analysis-dataset.jsonl');
    const baseText = `${baseRows.map((r) => JSON.stringify(r)).join('\n')}\n`;
    fs.writeFileSync(basePath, baseText, 'utf8');
    const baseSha = sha256(baseText);
    const snapSha = sha256(`snap-${iter}`);

    const profile = {
      schema_version: '2.0',
      input: 'prop.csv',
      snapshot: { sha256: snapSha, bytes: Buffer.byteLength(baseText) },
      row_count: baseRows.length,
      column_count: 4,
      columns: [
        { name: 'brand', non_null: baseRows.length, missing: 0, inferred_type: 'string' },
        { name: 'score', non_null: baseRows.length, missing: 0, inferred_type: 'number' },
        { name: 'text', non_null: baseRows.length, missing: 0, inferred_type: 'string' },
        { name: 'primary_code', non_null: baseRows.length, missing: 0, inferred_type: 'string' },
      ],
    };
    fs.writeFileSync(path.join(runDir, 'data-profile.json'), JSON.stringify(profile, null, 2), 'utf8');

    const manifest = {
      schema_version: '2.0',
      source_snapshot_sha256: snapSha,
      primary_key: 'record_id',
      tables: [{
        table_id: 'observations',
        path: 'analysis-dataset.jsonl',
        sha256: baseSha,
        row_count: baseRows.length,
        observation_unit: 'record',
        primary_key: 'record_id',
        primary_key_source: 'inherited',
        legacy_row_id_mirror: true,
        columns: [
          { name: 'brand', column_origin: 'origin', inferred_type: 'string' },
          { name: 'score', column_origin: 'origin', inferred_type: 'number' },
          { name: 'text', column_origin: 'origin', inferred_type: 'string' },
          { name: 'primary_code', column_origin: 'upstream_derived', inferred_type: 'string' },
        ],
      }],
    };
    const manifestPath = path.join(runDir, 'dataset-manifest.json');
    const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
    fs.writeFileSync(manifestPath, manifestText, 'utf8');

    let sidecarEntries = [];
    for (let i = 0; i < rows.length; i += 1) {
      if (!rows[i].includeInSidecar) continue;
      const entry = {
        record_id: baseRows[i].record_id,
        d_tier: rows[i].tierVal,
        d_metric: rows[i].metricVal,
        d_flag: rows[i].flagVal,
        d_tags: rows[i].tagsVal,
      };
      if (collideUpstream) entry.primary_code = rows[i].altCode;
      sidecarEntries.push(entry);
    }
    if (reverseSidecarOrder) sidecarEntries = sidecarEntries.slice().reverse();

    const sidecarPayload = `${sidecarEntries.map((e) => JSON.stringify(e)).join('\n')}\n`;
    const scriptPath = path.join(runDir, 'work', 'prop_enrich.mjs');
    fs.writeFileSync(scriptPath, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_DERIVED_OUT, ${JSON.stringify(sidecarPayload)}, 'utf8');
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'prop-c17-v1' },
  results: { row_count: { contract_id: 'c1', kind: 'scalar', value: ${baseRows.length} } },
}));
`, 'utf8');

    // Origin collision must ALWAYS be blocked even with --conflict-prefix
    const originBadScript = path.join(runDir, 'work', 'origin_bad.mjs');
    fs.writeFileSync(originBadScript, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_DERIVED_OUT, JSON.stringify({ record_id: ${JSON.stringify(baseRows[0].record_id)}, score: 99999 }) + '\\n', 'utf8');
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'origin-bad' },
  results: { row_count: { contract_id: 'c1', kind: 'scalar', value: ${baseRows.length} } },
}));
`, 'utf8');
    const originBadRes = await runQuanti([
      'compute', '--script', originBadScript, '--run-dir', runDir, '--out', path.join(runDir, 'bad-origin.json'), '--conflict-prefix', 'quanti_',
    ]);
    assert.notEqual(originBadRes.status, 0, 'origin column collision MUST fail even with --conflict-prefix');

    if (collideUpstream) {
      const noPrefixRes = await runQuanti(['compute', '--script', scriptPath, '--run-dir', runDir]);
      assert.notEqual(noPrefixRes.status, 0, 'upstream derived collision MUST fail without --conflict-prefix');
    }

    const compArgs = ['compute', '--script', scriptPath, '--run-dir', runDir];
    if (collideUpstream) compArgs.push('--conflict-prefix', 'quanti_');
    const compRes = await runQuanti(compArgs);
    assert.equal(compRes.status, 0, `compute failed: ${compRes.stderr}`);

    // (a) Base table and manifest MUST remain 100% byte-identical
    assert.equal(fs.readFileSync(basePath, 'utf8'), baseText, 'base table MUST stay untouched');
    assert.equal(fs.readFileSync(manifestPath, 'utf8'), manifestText, 'dataset-manifest.json MUST stay untouched');

    // (b) Enriched snapshot: 100% row count, exact record_id order, exact origin & upstream column equality, exact null-fill for unmatched rows
    const enrichedPath = path.join(runDir, 'enriched-dataset.jsonl');
    const enrichedText = fs.readFileSync(enrichedPath, 'utf8');
    const enrichedRows = enrichedText.trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(enrichedRows.length, baseRows.length);
    assert.deepEqual(enrichedRows.map((r) => r.record_id), baseRows.map((r) => r.record_id));

    for (let i = 0; i < baseRows.length; i += 1) {
      for (const [k, v] of Object.entries(baseRows[i])) {
        assert.deepEqual(enrichedRows[i][k], v, `row ${i} base column "${k}" drifted`);
      }
      if (rows[i].includeInSidecar) {
        assert.equal(enrichedRows[i].d_tier, rows[i].tierVal);
        assert.equal(enrichedRows[i].d_metric, rows[i].metricVal);
        assert.equal(enrichedRows[i].d_flag, rows[i].flagVal);
        assert.deepEqual(enrichedRows[i].d_tags, rows[i].tagsVal);
        if (collideUpstream) {
          assert.equal(enrichedRows[i].quanti_primary_code, rows[i].altCode);
        }
      } else {
        assert.equal(enrichedRows[i].d_tier, null);
        assert.equal(enrichedRows[i].d_metric, null);
        assert.equal(enrichedRows[i].d_flag, null);
        assert.equal(enrichedRows[i].d_tags, null);
        if (collideUpstream) {
          assert.equal(enrichedRows[i].quanti_primary_code, null);
        }
      }
    }

    // (c) compute --verify passes on untampered snapshot
    const verOk = await runQuanti(['compute', '--verify', '--run-dir', runDir]);
    assert.equal(verOk.status, 0, `compute --verify failed on untampered snapshot: ${verOk.stdout}`);

    // (d) Single-byte mutation ALWAYS fails compute --verify via SHA-256 tamper detection
    const buf = Buffer.from(enrichedText, 'utf8');
    const pos = tamperOffset % buf.length;
    buf[pos] = buf[pos] === 0x20 ? 0x21 : 0x20;
    fs.writeFileSync(enrichedPath, buf);
    const verBad = await runQuanti(['compute', '--verify', '--run-dir', runDir]);
    assert.equal(verBad.status, 1, 'single-byte mutation MUST fail compute --verify');
    assert.match(verBad.stdout, /enriched_dataset_hash_mismatch/);
  }, { name: 'quanti_compute_enriched_merge_invariants', runs: 15 });
});
