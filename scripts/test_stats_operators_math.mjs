#!/usr/bin/env node
/**
 * Black-box math ground-truth regression suite for planners-quanti-box statistical operators.
 *
 * Seam under test:
 * - `scripts/quanti.mjs inspect` (unbiased ddof=1 univariate std)
 * - `scripts/quanti.mjs compute` + `--verify` (all upgraded operators, both default & QUANTI_FORCE_PURE_PYTHON=1)
 * - Operator CLI `--help` exit 0
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hydrateChart, formatChartNumber, renderChartSvg, validateCompiledSvg } from './lib/charts.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const QUANTI_CLI = path.join(ROOT, 'scripts', 'quanti.mjs');
const TPL_DIR = path.join(ROOT, 'references', 'stats-templates');

function runQuanti(args, options = {}) {
  return spawnSync(process.execPath, [QUANTI_CLI, ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
}

function assertClose(actual, expected, tol = 1e-5, label = 'value') {
  assert.equal(typeof actual, 'number', `${label}: expected finite number, got ${typeof actual} (${actual})`);
  assert.ok(Number.isFinite(actual), `${label}: expected finite number, got ${actual}`);
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} ± ${tol}, got ${actual} (diff=${Math.abs(actual - expected)})`,
  );
}

function prepareRunDir(tmp, name, csvLines) {
  const dir = path.join(tmp, name);
  const runDir = path.join(dir, 'run');
  fs.mkdirSync(runDir, { recursive: true });
  const csvPath = path.join(dir, 'input.csv');
  fs.writeFileSync(csvPath, `${csvLines.join('\n')}\n`, 'utf8');

  const profPath = path.join(runDir, 'data-profile.json');
  const insp = runQuanti(['inspect', csvPath, '--output', profPath]);
  assert.equal(insp.status, 0, `inspect failed (${name}): ${insp.stderr}`);

  const norm = runQuanti([
    'normalize',
    csvPath,
    '--output',
    path.join(runDir, 'analysis-dataset.jsonl'),
    '--manifest',
    path.join(runDir, 'dataset-manifest.json'),
    '--source-index',
    path.join(runDir, 'source-index.json'),
    '--provenance',
    'source',
  ]);
  assert.equal(norm.status, 0, `normalize failed (${name}): ${norm.stderr}`);
  return { dir, runDir, csvPath, profPath };
}

function runTemplate(runDir, tplName, extraArgs, { outName = null, forcePure = false } = {}) {
  const scriptPath = path.join(TPL_DIR, tplName);
  const outPath = path.join(runDir, outName || `${tplName.replace('.py', '')}${forcePure ? '-pure' : ''}-results.json`);
  const env = forcePure
    ? { ...process.env, QUANTI_FORCE_PURE_PYTHON: '1' }
    : { ...process.env, QUANTI_FORCE_PURE_PYTHON: '' };
  const res = runQuanti(
    ['compute', '--script', scriptPath, '--run-dir', runDir, '--out', outPath, '--', ...extraArgs],
    { env },
  );
  assert.equal(
    res.status,
    0,
    `${tplName} (forcePure=${forcePure}) failed:\nstdout=${res.stdout}\nstderr=${res.stderr}`,
  );
  const ver = runQuanti(['compute', '--verify', '--run-dir', runDir, '--out', outPath], { env });
  assert.equal(
    ver.status,
    0,
    `${tplName} --verify failed (forcePure=${forcePure}):\nstdout=${ver.stdout}\nstderr=${ver.stderr}`,
  );
  return JSON.parse(fs.readFileSync(outPath, 'utf8'));
}

test('Slice 0: all 9 core templates exit 0 on --help and inspect uses unbiased sample std (ddof=1)', () => {
  const templates = [
    'distribution_iqr.py',
    'grouped_comparison.py',
    'bootstrap_ci_hypothesis.py',
    'funnel_cohort.py',
    'regression_diagnostics.py',
    'bridge_decomposition.py',
    'concentration_pareto.py',
    'survey_weighted.py',
    'coded_corpus_quant.py',
  ];
  for (const tpl of templates) {
    const res = spawnSync('python3', [path.join(TPL_DIR, tpl), '--help'], { encoding: 'utf8' });
    assert.equal(res.status, 0, `${tpl} --help must exit 0, stderr=${res.stderr}`);
    assert.match(res.stdout, /usage:/i);
  }

  // data.mjs / inspect univariate std must use ddof=1:
  // For [2, 4, 4, 4, 5, 5, 7, 9], mean=5, sum((x-5)^2)=32, sample var=32/7, sample std=sqrt(32/7)=2.138089935
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-math-s0-'));
  try {
    const { profPath } = prepareRunDir(tmp, 'ddof1', [
      'id,val',
      '1,2',
      '2,4',
      '3,4',
      '4,4',
      '5,5',
      '6,5',
      '7,7',
      '8,9',
    ]);
    const prof = JSON.parse(fs.readFileSync(profPath, 'utf8'));
    const valCol = prof.columns.find((c) => c.name === 'val');
    assertClose(valCol.numeric_summary.std, Math.sqrt(32 / 7), 1e-6, 'inspect ddof=1 std');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 1: distribution_iqr.py fixes ddof=1, Fisher-Pearson G1, full quantiles, and zero-inflated two-part guard', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-math-s1-'));
  try {
    // 1A. Skewed dataset with negative & zero values: [2, 4, 4, 4, 5, 5, 7, 9, 25]
    // Independent ground truth (SciPy / textbook):
    // mean = 65/9 = 7.222222, var(ddof=1) = 48.444444, std(ddof=1) = 6.960204, G1 = 2.554555
    const s1a = prepareRunDir(tmp, 'skew', [
      'id,metric',
      '1,2',
      '2,4',
      '3,4',
      '4,4',
      '5,5',
      '6,5',
      '7,7',
      '8,9',
      '9,25',
    ]);
    for (const forcePure of [false, true]) {
      const doc = runTemplate(s1a.runDir, 'distribution_iqr.py', ['--col', 'metric'], { forcePure });
      assert.ok(doc.computation_trace.solver_engine, 'solver_engine must be recorded in top-level computation_trace');
      if (forcePure) {
        assert.equal(doc.computation_trace.solver_engine.mode, 'pure-python');
      }
      assertClose(doc.results['dist-mean'].value, 65 / 9, 1e-5, 'dist-mean');
      assertClose(doc.results['dist-var'].value, 48.444444, 1e-5, 'dist-var (ddof=1)');
      assertClose(doc.results['dist-std'].value, 6.960204, 1e-5, 'dist-std (ddof=1)');
      assertClose(doc.results['dist-skewness'].value, 2.554555, 1e-5, 'dist-skewness (Fisher-Pearson G1)');
      assert.equal(doc.results['dist-min'].value, 2);
      assert.equal(doc.results['dist-max'].value, 25);
      assert.equal(doc.results['dist-zero-count'].value, 0);
      assert.equal(doc.results['dist-negative-count'].value, 0);
      const qLabels = doc.results['dist-quantiles-series'].value.map((pt) => pt.label);
      for (const expectedLabel of ['Min', 'P05', 'P25', 'Median', 'P75', 'P95', 'P99', 'Max']) {
        assert.ok(qLabels.includes(expectedLabel), `dist-quantiles-series missing ${expectedLabel}`);
      }
    }

    // 1B. Zero-inflated table: 80 zeros + 20 positive values [10, 20, ..., 200] (plus 0 negatives)
    // IQR = 0! Old Tukey cut off all 20 positives and produced trimmed-mean = 0!
    // Ground truth:
    // n=100, zero_count=80, zero_share=0.8, nonzero_count=20, nonzero_rate=0.2
    // nonzero_mean = 105, nonzero_median = 105
    // symmetric 5% trimmed mean: drop 5 zeros and top 5 (160..200) -> sum(10..150)=1200 / 90 = 13.333333
    // symmetric 5% Winsorized mean: bottom 5 -> 0, top 5 -> 150 -> (1200 + 5*150)/100 = 19.5
    const ziLines = ['id,gmv'];
    for (let i = 1; i <= 80; i += 1) ziLines.push(`z${i},0`);
    for (let i = 1; i <= 20; i += 1) ziLines.push(`p${i},${i * 10}`);
    const s1b = prepareRunDir(tmp, 'zero-inflated', ziLines);
    const ziDoc = runTemplate(s1b.runDir, 'distribution_iqr.py', ['--col', 'gmv'], { forcePure: true });

    assert.equal(ziDoc.results['dist-n'].value, 100);
    assert.equal(ziDoc.results['dist-iqr'].value, 0);
    assert.equal(ziDoc.results['dist-zero-count'].value, 80);
    assertClose(ziDoc.results['dist-zero-share'].value, 0.8, 1e-6, 'zero-share');
    assert.equal(ziDoc.results['dist-zero-inflated-guard'].value, true);
    assert.equal(ziDoc.results['dist-robust-strategy'].value, 'zero-inflated-two-part');
    assertClose(ziDoc.results['dist-nonzero-rate'].value, 0.2, 1e-6, 'nonzero-rate');
    assertClose(ziDoc.results['dist-nonzero-mean'].value, 105.0, 1e-6, 'nonzero-mean');
    assertClose(ziDoc.results['dist-nonzero-median'].value, 105.0, 1e-6, 'nonzero-median');
    assert.ok(ziDoc.results['dist-trimmed-mean'].value > 0, 'zero-inflated trimmed mean must NEVER wipe out all non-zero values');
    assertClose(ziDoc.results['dist-trimmed-mean'].value, 1200 / 90, 1e-5, 'symmetric 5% trimmed mean');
    assertClose(ziDoc.results['dist-winsorized-mean'].value, 19.5, 1e-5, 'symmetric 5% winsorized mean');
    assert.ok(ziDoc.results['dist-outlier-count'].value < 20, 'must not mark all 20 non-zero records as outliers');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 2: grouped_comparison.py computes Hedges g, Cliffs delta, Kruskal-Wallis, low-base guard, negative-value share ban, ratio-of-sums & Simpson paradox', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-math-s2-'));
  try {
    // 2A. 3 eligible groups (n=6 each) + 1 low-base outlier (n=1, value=99999)
    // Exact ground truth (G3 vs G1):
    // median gap = 32.5 - 12.5 = 20.0, rel median lift = 1.6, Cliffs delta = 1.0
    // Hedges' g = (20 / sqrt(3.5)) * J(10) = 9.864566
    // Kruskal-Wallis on eligible G1/G2/G3: H = 15.157895, df = 2, p = 0.000511
    const gLines = ['id,grp,val'];
    const g1 = [10, 12, 11, 14, 13, 15];
    const g2 = [20, 22, 21, 25, 24, 23];
    const g3 = [30, 32, 35, 31, 33, 34];
    let idx = 1;
    for (const v of g1) gLines.push(`r${idx++},G1,${v}`);
    for (const v of g2) gLines.push(`r${idx++},G2,${v}`);
    for (const v of g3) gLines.push(`r${idx++},G3,${v}`);
    gLines.push(`r${idx++},LowBase,99999`);

    const s2a = prepareRunDir(tmp, 'grouped-effect', gLines);
    for (const forcePure of [false, true]) {
      const doc = runTemplate(
        s2a.runDir,
        'grouped_comparison.py',
        ['--group', 'grp', '--metric', 'val', '--min-n', '5'],
        { forcePure },
      );
      assert.equal(doc.results['low-base-group-count'].value, 1);
      // LowBase (n=1) MUST NOT hijack top-vs-bottom median gap!
      assertClose(doc.results['top-vs-bottom-median-gap'].value, 20.0, 1e-6, 'top-vs-bottom-median-gap');
      assertClose(doc.results['top-vs-bottom-relative-median-lift'].value, 1.6, 1e-6, 'relative-median-lift');
      assertClose(doc.results['top-vs-bottom-cliffs-delta'].value, 1.0, 1e-6, 'cliffs-delta');
      assertClose(doc.results['top-vs-bottom-hedges-g'].value, 9.864566, 1e-4, 'hedges-g');
      assertClose(doc.results['kruskal-wallis-h'].value, 15.157895, 1e-4, 'kruskal-wallis-h');
      assert.equal(doc.results['kruskal-wallis-df'].value, 2);
      assertClose(doc.results['kruskal-wallis-p-value'].value, 0.000511, 1e-5, 'kruskal-wallis-p-value');
      const lowRow = doc.results['group-median-series'].value.find((r) => r.label === 'LowBase');
      assert.equal(lowRow.low_base, true);
    }

    // 2B. Negative profit values -> disable share division, report net_contribution
    const negLines = [
      'id,sku,profit',
      '1,LossMaker,-50',
      '2,LossMaker,-30',
      '3,LossMaker,-20',
      '4,LossMaker,-10',
      '5,LossMaker,-40',
      '6,CoreSKU,40',
      '7,CoreSKU,50',
      '8,CoreSKU,60',
      '9,CoreSKU,70',
      '10,CoreSKU,80',
    ];
    const s2b = prepareRunDir(tmp, 'grouped-neg', negLines);
    const negDoc = runTemplate(s2b.runDir, 'grouped_comparison.py', ['--group', 'sku', '--metric', 'profit'], {
      forcePure: true,
    });
    assert.equal(negDoc.results['has-negative-values'].value, true);
    assert.equal(negDoc.results['share-metric-mode'].value, 'net-contribution-negatives-present');
    for (const row of negDoc.results['group-median-series'].value) {
      assert.equal(row.share, null, `share must be null when negatives present (${row.label})`);
      assert.equal(typeof row.net_contribution, 'number');
    }

    // 2C. Ratio-of-sums vs mean-of-ratios (with zero-denominator rows)
    const ratioLines = [
      'id,channel,spend,engagements',
      '1,A,1000,1000',
      '2,A,1000,10',
      '3,A,500,0',
      '4,A,500,990',
      '5,A,1000,0',
      '6,B,500,500',
      '7,B,500,500',
      '8,B,500,500',
      '9,B,500,500',
      '10,B,500,500',
    ];
    const s2c = prepareRunDir(tmp, 'grouped-ratio', ratioLines);
    const ratioDoc = runTemplate(
      s2c.runDir,
      'grouped_comparison.py',
      ['--group', 'channel', '--metric', 'spend', '--numerator', 'spend', '--denominator', 'engagements'],
      { forcePure: true },
    );
    const ratioA = ratioDoc.results['group-ratio-comparison-series'].value.find((r) => r.label === 'A');
    assertClose(ratioA.ratio_of_sums, 2.0, 1e-6, 'ratio_of_sums');
    assertClose(ratioA.mean_of_ratios, (1.0 + 100.0 + 500 / 990) / 3, 1e-4, 'mean_of_ratios');
    assert.equal(ratioA.zero_denominator_rows, 2);

    // 2D. Simpson's paradox / mix-shift detection (--stratify)
    const simpLines = ['id,grp,segment,converted'];
    let sid = 1;
    // Easy stratum: A = 72/80 (90%), B = 19/20 (95%) => B > A
    for (let i = 0; i < 80; i += 1) simpLines.push(`s${sid++},A,Easy,${i < 72 ? 1 : 0}`);
    for (let i = 0; i < 20; i += 1) simpLines.push(`s${sid++},B,Easy,${i < 19 ? 1 : 0}`);
    // Hard stratum: A = 4/20 (20%), B = 24/80 (30%) => B > A
    for (let i = 0; i < 20; i += 1) simpLines.push(`s${sid++},A,Hard,${i < 4 ? 1 : 0}`);
    for (let i = 0; i < 80; i += 1) simpLines.push(`s${sid++},B,Hard,${i < 24 ? 1 : 0}`);
    const s2d = prepareRunDir(tmp, 'grouped-simpson', simpLines);
    const simpDoc = runTemplate(
      s2d.runDir,
      'grouped_comparison.py',
      ['--group', 'grp', '--metric', 'converted', '--stratify', 'segment'],
      { forcePure: true },
    );
    assert.equal(simpDoc.results['simpson-paradox-detected'].value, true);
    assertClose(simpDoc.results['stratified-crude-diff'].value, 0.33, 1e-6, 'crude diff A - B');
    assertClose(simpDoc.results['stratified-adjusted-diff'].value, -0.075, 1e-6, 'mix-adjusted diff A - B');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 3: bootstrap_ci_hypothesis.py exact Welch-Satterthwaite, tie-corrected O(N log N) Mann-Whitney, Cluster Bootstrap, Wilson/Fisher proportion, ratio & multi-group BH-FDR/Holm', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-math-s3-'));
  try {
    // 3A. Small-sample Welch (nA=3, nB=4): normal approx gave 0.000452 (55x wrong!); exact t is 0.025144
    const s3a = prepareRunDir(tmp, 'welch-small', [
      'id,grp,val',
      '1,A,10',
      '2,A,13',
      '3,A,11',
      '4,B,7',
      '5,B,9',
      '6,B,6',
      '7,B,8',
    ]);
    for (const forcePure of [false, true]) {
      const doc = runTemplate(
        s3a.runDir,
        'bootstrap_ci_hypothesis.py',
        ['--group', 'grp', '--metric', 'val', '--group-a', 'A', '--group-b', 'B'],
        { forcePure },
      );
      assert.equal(doc.results['bootstrap-resamples'].value, 2000, 'default resamples must be 2000');
      assertClose(doc.results['welch-t-stat'].value, 3.507467, 1e-5, 'welch-t-stat');
      assertClose(doc.results['welch-df'].value, 3.959315, 1e-5, 'welch-df');
      assertClose(doc.results['welch-p-value'].value, 0.025144, 1e-5, 'welch-p-value');
      assertClose(doc.results['cliffs-delta'].value, 1.0, 1e-6, 'cliffs-delta');
      assert.ok(doc.results['hedges-g'].value > 2.0, 'hedges-g must be positive & large');
    }

    // 3B. Heavy-tie Mann-Whitney U under QUANTI_FORCE_PURE_PYTHON=1 vs SciPy ground truth
    const tieLines = ['id,grp,val'];
    let tid = 1;
    const ta = [...Array(12).fill(0), 1, 1, 2, 3, 5, 5, 8, 10];
    const tb = [...Array(16).fill(0), 1, 2, 2, 4];
    for (const v of ta) tieLines.push(`a${tid++},A,${v}`);
    for (const v of tb) tieLines.push(`b${tid++},B,${v}`);
    const s3b = prepareRunDir(tmp, 'mw-ties', tieLines);
    for (const forcePure of [false, true]) {
      const doc = runTemplate(
        s3b.runDir,
        'bootstrap_ci_hypothesis.py',
        ['--group', 'grp', '--metric', 'val', '--group-a', 'A', '--group-b', 'B', '--resamples', '200'],
        { forcePure },
      );
      assertClose(doc.results['mann-whitney-u'].value, 246.0, 1e-5, 'mann-whitney-u');
      assertClose(doc.results['mann-whitney-p-value'].value, 0.128723, 1e-5, 'mann-whitney-p-value');
    }

    // 3C. Cluster Bootstrap vs naive i.i.d. bootstrap on correlated multi-post creators
    const clLines = ['id,grp,creator_id,eng'];
    let cid = 1;
    const aCreators = [10, 12, 14, 40, 45, 50];
    const bCreators = [8, 10, 12, 35, 40, 42];
    aCreators.forEach((val, idx) => {
      for (let k = 0; k < 15; k += 1) clLines.push(`r${cid++},A,ca_${idx},${val}`);
    });
    bCreators.forEach((val, idx) => {
      for (let k = 0; k < 15; k += 1) clLines.push(`r${cid++},B,cb_${idx},${val}`);
    });
    const s3c = prepareRunDir(tmp, 'cluster-boot', clLines);
    const iidDoc = runTemplate(
      s3c.runDir,
      'bootstrap_ci_hypothesis.py',
      ['--group', 'grp', '--metric', 'eng', '--group-a', 'A', '--group-b', 'B', '--resamples', '1000'],
      { outName: 'iid-results.json', forcePure: true },
    );
    const clDoc = runTemplate(
      s3c.runDir,
      'bootstrap_ci_hypothesis.py',
      [
        '--group', 'grp', '--metric', 'eng', '--group-a', 'A', '--group-b', 'B',
        '--cluster-col', 'creator_id', '--resamples', '1000',
      ],
      { outName: 'cluster-results.json', forcePure: true },
    );
    assert.equal(clDoc.results['bootstrap-unit'].value, 'cluster:creator_id');
    assert.equal(clDoc.results['cluster-count-a'].value, 6);
    assert.equal(clDoc.results['cluster-count-b'].value, 6);
    const iidWidth = iidDoc.results['bootstrap-diff-ci-series'].value[0].high
      - iidDoc.results['bootstrap-diff-ci-series'].value[0].low;
    const clWidth = clDoc.results['bootstrap-diff-ci-series'].value[0].high
      - clDoc.results['bootstrap-diff-ci-series'].value[0].low;
    assert.ok(
      clWidth > iidWidth * 2.5,
      `Cluster Bootstrap CI (${clWidth}) must be >2.5x wider than naive i.i.d. CI (${iidWidth})`,
    );

    // 3D. Proportion mode (Wilson 95% CI + Fisher exact), Ratio mode, and Multi-group BH-FDR/Holm
    const propLines = ['id,grp,conv'];
    let pid = 1;
    for (let i = 0; i < 20; i += 1) propLines.push(`p${pid++},A,${i < 12 ? 1 : 0}`);
    for (let i = 0; i < 20; i += 1) propLines.push(`p${pid++},B,${i < 3 ? 1 : 0}`);
    const s3dProp = prepareRunDir(tmp, 'prop-mode', propLines);
    for (const forcePure of [false, true]) {
      const pDoc = runTemplate(
        s3dProp.runDir,
        'bootstrap_ci_hypothesis.py',
        [
          '--group', 'grp', '--metric', 'conv', '--group-a', 'A', '--group-b', 'B',
          '--mode', 'proportion', '--resamples', '400',
        ],
        { forcePure },
      );
      assertClose(pDoc.results['fisher-exact-p-value'].value, 0.007912, 1e-5, 'fisher-exact-p-value');
      const wilA = pDoc.results['proportion-wilson-ci-series'].value.find((r) => r.label === 'A');
      assertClose(wilA.mid, 0.6, 1e-6, 'wilson p_a');
      assertClose(wilA.low, 0.386563, 1e-4, 'wilson low_a');
      assertClose(wilA.high, 0.781212, 1e-4, 'wilson high_a');
    }

    // Ratio mode
    const ratLines = [
      'id,grp,spend,clicks',
      '1,A,200,100',
      '2,A,220,100',
      '3,A,180,100',
      '4,A,210,100',
      '5,A,190,100',
      '6,B,100,100',
      '7,B,110,100',
      '8,B,90,100',
      '9,B,105,100',
      '10,B,95,100',
    ];
    const s3dRat = prepareRunDir(tmp, 'ratio-mode', ratLines);
    const rDoc = runTemplate(
      s3dRat.runDir,
      'bootstrap_ci_hypothesis.py',
      [
        '--group', 'grp', '--group-a', 'A', '--group-b', 'B',
        '--mode', 'ratio', '--numerator', 'spend', '--denominator', 'clicks', '--resamples', '500',
      ],
      { forcePure: true },
    );
    assertClose(rDoc.results['obs-ratio-a'].value, 2.0, 1e-6, 'obs-ratio-a');
    assertClose(rDoc.results['obs-ratio-b'].value, 1.0, 1e-6, 'obs-ratio-b');
    assertClose(rDoc.results['obs-ratio-diff'].value, 1.0, 1e-6, 'obs-ratio-diff');
    const ratCi = rDoc.results['bootstrap-diff-ci-series'].value[0];
    assert.ok(ratCi.low < 1.0 && ratCi.high > 1.0, 'ratio bootstrap CI should bracket observed diff 1.0');

    // Multi-group BH-FDR & Holm-Bonferroni
    const mgLines = ['id,grp,val'];
    let mid = 1;
    const groups = {
      G1: [10, 11, 12, 10, 11, 12],
      G2: [12, 13, 14, 12, 13, 14],
      G3: [20, 21, 22, 20, 21, 22],
      G4: [10.5, 11.5, 12.5, 10.5, 11.5, 12.5],
    };
    for (const [g, arr] of Object.entries(groups)) {
      for (const v of arr) mgLines.push(`m${mid++},${g},${v}`);
    }
    const s3dMg = prepareRunDir(tmp, 'multi-group', mgLines);
    const mgDoc = runTemplate(
      s3dMg.runDir,
      'bootstrap_ci_hypothesis.py',
      ['--group', 'grp', '--metric', 'val', '--multi-group'],
      { forcePure: true },
    );
    assert.equal(mgDoc.results['multi-group-pair-count'].value, 6);
    const pairs = mgDoc.results['multi-group-pairwise-series'].value;
    assert.equal(pairs.length, 6);
    for (const pair of pairs) {
      assert.ok(pair.raw_p_welch <= pair.bh_fdr_p_welch + 1e-6, 'raw <= bh_fdr');
      assert.ok(pair.bh_fdr_p_welch <= pair.holm_p_welch + 1e-6, 'bh_fdr <= holm');
      assert.ok(pair.holm_p_welch <= 1.0 + 1e-6, 'holm <= 1');
    }

    // 3D-2. Multi-group WITH --cluster-col must perform genuine Cluster Bootstrap inference (both mean & proportion modes!)
    const mgClMeanLines = ['id,grp,creator_id,eng'];
    let mcmId = 1;
    const mgMeanClusters = {
      G1: [10, 12, 14, 40, 45, 50],
      G2: [8, 10, 12, 35, 40, 42],
      G3: [95, 98, 100, 102, 105, 110],
    };
    for (const [g, cVals] of Object.entries(mgMeanClusters)) {
      cVals.forEach((v, idx) => {
        for (let k = 0; k < 15; k += 1) {
          mgClMeanLines.push(`mc${mcmId++},${g},${g}_c${idx},${v}`);
        }
      });
    }
    const s3dMgClMean = prepareRunDir(tmp, 'multi-group-cluster-mean', mgClMeanLines);
    const mgMeanRowDoc = runTemplate(
      s3dMgClMean.runDir,
      'bootstrap_ci_hypothesis.py',
      ['--group', 'grp', '--metric', 'eng', '--multi-group'],
      { outName: 'mg-mean-row.json', forcePure: true },
    );
    const mgMeanClDoc = runTemplate(
      s3dMgClMean.runDir,
      'bootstrap_ci_hypothesis.py',
      ['--group', 'grp', '--metric', 'eng', '--multi-group', '--cluster-col', 'creator_id', '--resamples', '1000'],
      { outName: 'mg-mean-cluster.json', forcePure: true },
    );
    assert.equal(mgMeanClDoc.results['bootstrap-unit'].value, 'cluster:creator_id');
    assert.equal(mgMeanClDoc.results['multi-group-pair-count'].value, 3);
    const meanClPairs = mgMeanClDoc.results['multi-group-pairwise-series'].value;
    assert.equal(meanClPairs.length, 3);
    for (const pair of meanClPairs) {
      assert.equal(pair.cluster_count_a, 6);
      assert.equal(pair.cluster_count_b, 6);
      assert.ok(typeof pair.cluster_ci_low === 'number' && typeof pair.cluster_ci_high === 'number', 'clustered mean pair must emit cluster_ci_low/high');
      assert.ok(pair.cluster_ci_low <= pair.cluster_ci_high);
      assert.ok(typeof pair.raw_p_cluster_boot === 'number', 'clustered mean pair must emit raw_p_cluster_boot');
      assert.ok(pair.raw_p <= pair.bh_fdr_p + 1e-6, 'cluster raw_p <= bh_fdr_p');
      assert.ok(pair.bh_fdr_p <= pair.holm_p + 1e-6, 'cluster bh_fdr_p <= holm_p');
      assert.ok(pair.holm_p <= 1.0 + 1e-6, 'cluster holm_p <= 1');
    }
    const clMean12 = meanClPairs.find((p) => p.group_a === 'G1' && p.group_b === 'G2');
    const rowMean12 = mgMeanRowDoc.results['multi-group-pairwise-series'].value.find((p) => p.group_a === 'G1' && p.group_b === 'G2');
    const clMean13 = meanClPairs.find((p) => p.group_a === 'G1' && p.group_b === 'G3');
    assert.ok(clMean12.cluster_ci_low < 0 && clMean12.cluster_ci_high > 0, 'G1 vs G2 clustered CI must bracket 0');
    assert.ok(clMean12.cluster_ci_high - clMean12.cluster_ci_low > 20, `expected widened clustered CI > 20, got ${clMean12.cluster_ci_high - clMean12.cluster_ci_low}`);
    assert.ok(clMean12.raw_p_cluster_boot > 0.30, `G1 vs G2 clustered p must be non-significant (>0.30), got ${clMean12.raw_p_cluster_boot}`);
    assert.ok(clMean12.raw_p_cluster_boot > rowMean12.raw_p_welch * 2.5, 'clustered p-value must exceed naive row-level Welch p-value');
    assert.ok(clMean13.bh_fdr_p < 0.01 && clMean13.holm_p < 0.01, `G1 vs G3 well-separated clusters must stay strongly significant, got bh=${clMean13.bh_fdr_p}`);

    // Clustered multi-group proportion mode: 6 clusters x 20 repeated binary rows per group
    // G1: 3 ones / 3 zeros (60/120=0.50); G2: 2 ones / 4 zeros (40/120=0.333); G3: 6 ones / 0 zeros (120/120=1.00)
    // Naive row-level Fisher gives G1 vs G2 p=0.013 (false positive!), while true Cluster Bootstrap gives p > 0.35 & CI crossing 0!
    const mgClPropLines = ['id,grp,creator_id,conv'];
    let mcpId = 1;
    const mgPropClusters = {
      G1: [1, 1, 1, 0, 0, 0],
      G2: [1, 1, 0, 0, 0, 0],
      G3: [1, 1, 1, 1, 1, 1],
    };
    for (const [g, cVals] of Object.entries(mgPropClusters)) {
      cVals.forEach((v, idx) => {
        for (let k = 0; k < 20; k += 1) {
          mgClPropLines.push(`mp${mcpId++},${g},${g}_c${idx},${v}`);
        }
      });
    }
    const s3dMgClProp = prepareRunDir(tmp, 'multi-group-cluster-prop', mgClPropLines);
    const mgPropRowDoc = runTemplate(
      s3dMgClProp.runDir,
      'bootstrap_ci_hypothesis.py',
      ['--group', 'grp', '--metric', 'conv', '--mode', 'proportion', '--multi-group'],
      { outName: 'mg-prop-row.json', forcePure: true },
    );
    const mgPropClDoc = runTemplate(
      s3dMgClProp.runDir,
      'bootstrap_ci_hypothesis.py',
      ['--group', 'grp', '--metric', 'conv', '--mode', 'proportion', '--multi-group', '--cluster-col', 'creator_id', '--resamples', '1000'],
      { outName: 'mg-prop-cluster.json', forcePure: true },
    );
    const rowProp12 = mgPropRowDoc.results['multi-group-pairwise-series'].value.find((p) => p.group_a === 'G1' && p.group_b === 'G2');
    assert.ok(rowProp12.raw_p_fisher < 0.02, `sanity: naive row-level Fisher gives false positive p < 0.02, got ${rowProp12.raw_p_fisher}`);
    const propClPairs = mgPropClDoc.results['multi-group-pairwise-series'].value;
    assert.equal(propClPairs.length, 3);
    for (const pair of propClPairs) {
      assert.equal(pair.cluster_count_a, 6);
      assert.equal(pair.cluster_count_b, 6);
      assert.ok(typeof pair.cluster_ci_low === 'number' && typeof pair.cluster_ci_high === 'number');
      assert.ok(pair.raw_p <= pair.bh_fdr_p + 1e-6);
      assert.ok(pair.bh_fdr_p <= pair.holm_p + 1e-6);
      assert.ok(pair.holm_p <= 1.0 + 1e-6);
    }
    const clProp12 = propClPairs.find((p) => p.group_a === 'G1' && p.group_b === 'G2');
    const clProp23 = propClPairs.find((p) => p.group_a === 'G2' && p.group_b === 'G3');
    assert.ok(clProp12.cluster_ci_low < 0 && clProp12.cluster_ci_high > 0, 'G1 vs G2 clustered proportion CI must bracket 0');
    assert.ok(clProp12.raw_p_cluster_boot > 0.30, `G1 vs G2 clustered proportion p must not false-positive (>0.30), got ${clProp12.raw_p_cluster_boot}`);
    assert.ok(clProp23.cluster_ci_high < 0, `G2 (0.333) vs G3 (1.0) clustered proportion CI must stay strictly below 0, got [${clProp23.cluster_ci_low}, ${clProp23.cluster_ci_high}]`);
    assert.ok(clProp23.bh_fdr_p < 0.05, `G2 vs G3 clustered proportion BH-FDR must remain significant, got ${clProp23.bh_fdr_p}`);

    // 3E. O(N log N) speed check on N=2000 rows under pure-Python fallback
    const bigLines = ['id,grp,val'];
    for (let i = 0; i < 1000; i += 1) {
      bigLines.push(`a${i},A,${(i % 10) + 1}`);
      bigLines.push(`b${i},B,${(i % 10)}`);
    }
    const s3e = prepareRunDir(tmp, 'mw-speed', bigLines);
    const t0 = Date.now();
    const bigDoc = runTemplate(
      s3e.runDir,
      'bootstrap_ci_hypothesis.py',
      ['--group', 'grp', '--metric', 'val', '--group-a', 'A', '--group-b', 'B', '--resamples', '50'],
      { forcePure: true },
    );
    const elapsedMs = Date.now() - t0;
    assert.ok(elapsedMs < 5000, `O(N log N) Mann-Whitney on N=2000 took too long (${elapsedMs}ms)`);
    assert.ok(bigDoc.results['mann-whitney-p-value'].value < 0.001);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 4: funnel_cohort.py treats missing stages as unreached 0 by default, detects open non-monotonic funnels, and masks right-censored cohorts in event-log & wide modes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-math-s4-'));
  try {
    // 4A. Missing stages = unreached 0 (100 viewed -> 40 clicked / 60 NULL -> 10 ordered / 90 NULL)
    const fnLines = ['id,viewed,clicked,ordered'];
    for (let i = 1; i <= 100; i += 1) {
      const c = i <= 40 ? '1' : '';
      const o = i <= 10 ? '1' : '';
      fnLines.push(`u${i},1,${c},${o}`);
    }
    const s4a = prepareRunDir(tmp, 'funnel-null', fnLines);
    const defDoc = runTemplate(
      s4a.runDir,
      'funnel_cohort.py',
      ['--stages', 'viewed,clicked,ordered'],
      { outName: 'default-funnel.json', forcePure: true },
    );
    assert.equal(defDoc.results['funnel-missing-policy'].value, 'unreached-zero');
    assert.equal(defDoc.results['funnel-aligned-n'].value, 100);
    assertClose(defDoc.results['funnel-end-to-end-rate'].value, 0.1, 1e-6, 'default end-to-end rate');
    assert.equal(defDoc.results['funnel-monotonic'].value, true);
    assert.equal(defDoc.results['funnel-structure'].value, 'closed-funnel');
    const stages = defDoc.results['funnel-stage-series'].value;
    assert.deepEqual(stages.map((s) => s.value), [100, 40, 10]);
    assert.deepEqual(stages.map((s) => s.missing_as_zero_count), [0, 60, 90]);

    // Legacy opt-in --strict-aligned drops incomplete rows
    const strictDoc = runTemplate(
      s4a.runDir,
      'funnel_cohort.py',
      ['--stages', 'viewed,clicked,ordered', '--strict-aligned'],
      { outName: 'strict-funnel.json', forcePure: true },
    );
    assert.equal(strictDoc.results['funnel-missing-policy'].value, 'strict-aligned');
    assert.equal(strictDoc.results['funnel-aligned-n'].value, 10);
    assertClose(strictDoc.results['funnel-end-to-end-rate'].value, 1.0, 1e-6, 'strict-aligned rate');

    // 4B. Non-monotonic open funnel (50 -> 80 -> 40) must NOT emit > 100% conversion rates or negative drop_rate!
    const openLines = [
      'id,visit,cart,pay',
      'd1,20,35,15',
      'd2,30,45,25',
    ];
    const s4b = prepareRunDir(tmp, 'funnel-open', openLines);
    const openDoc = runTemplate(s4b.runDir, 'funnel_cohort.py', ['--stages', 'visit,cart,pay'], {
      forcePure: true,
    });
    assert.equal(openDoc.results['funnel-monotonic'].value, false);
    assert.equal(openDoc.results['funnel-structure'].value, 'open-funnel');
    const openStages = openDoc.results['funnel-stage-series'].value;
    const cartStage = openStages.find((s) => s.label === 'cart');
    const payStage = openStages.find((s) => s.label === 'pay');
    assert.equal(cartStage.monotonic_violation, true);
    assert.equal(cartStage.step_conversion, null, 'open funnel 80/50 must emit step_conversion: null (never > 1.0)');
    assert.equal(cartStage.cumulative_conversion, null, 'open funnel 80/50 must emit cumulative_conversion: null (never > 1.0)');
    assert.equal(cartStage.drop_rate, null, 'open funnel violation must NOT emit negative drop_rate');
    assertClose(cartStage.net_inflow_above_prev, 30, 1e-6, 'net inflow above prev');
    assertClose(payStage.step_conversion, 0.5, 1e-6, 'pay step conversion 40/80');
    assertClose(payStage.cumulative_conversion, 0.8, 1e-6, 'pay cumulative conversion 40/50');
    assertClose(openDoc.results['funnel-end-to-end-rate'].value, 0.8, 1e-6, 'end-to-end rate 40/50');
    for (const st of openStages) {
      assert.ok(st.step_conversion === null || st.step_conversion <= 1.0, `step_conversion must never exceed 1.0 (${st.label}: ${st.step_conversion})`);
      assert.ok(st.cumulative_conversion === null || st.cumulative_conversion <= 1.0, `cumulative_conversion must never exceed 1.0 (${st.label}: ${st.cumulative_conversion})`);
    }

    // 4B-2. Open funnel where final stage also exceeds top stage (50 -> 80 -> 60) suppresses funnel-end-to-end-rate to null!
    const openEndLines = [
      'id,visit,cart,pay',
      'd1,20,35,25',
      'd2,30,45,35',
    ];
    const s4b2 = prepareRunDir(tmp, 'funnel-open-end', openEndLines);
    const openEndDoc = runTemplate(s4b2.runDir, 'funnel_cohort.py', ['--stages', 'visit,cart,pay'], {
      forcePure: true,
    });
    assert.equal(openEndDoc.results['funnel-monotonic'].value, false);
    assert.equal(openEndDoc.results['funnel-end-to-end-rate'].value, null, 'open funnel with final > top must suppress end-to-end rate to null');
    assert.match(openEndDoc.results['funnel-end-to-end-rate'].computation_trace, /open funnel|suppressed/i);
    const openEndStages = openEndDoc.results['funnel-stage-series'].value;
    const endPayStage = openEndStages.find((s) => s.label === 'pay');
    assert.equal(endPayStage.monotonic_violation, true);
    assertClose(endPayStage.step_conversion, 0.75, 1e-6, '60/80 step conversion valid');
    assert.equal(endPayStage.cumulative_conversion, null, '60/50 cumulative conversion must be null');
    for (const st of openEndStages) {
      assert.ok(st.step_conversion === null || st.step_conversion <= 1.0);
      assert.ok(st.cumulative_conversion === null || st.cumulative_conversion <= 1.0);
    }

    // 4C. Raw event-log cohort with --cutoff-date 2026-03-31 right-censoring maturity mask
    const evLines = [
      'event_id,user_id,event_date',
      'e1,u1,2026-01-10',
      'e2,u1,2026-02-12',
      'e3,u1,2026-03-15',
      'e4,u2,2026-01-20',
      'e5,u2,2026-02-22',
      'e6,u3,2026-02-05',
      'e7,u3,2026-03-08',
      'e8,u4,2026-02-18',
      'e9,u5,2026-03-01',
      'e10,u6,2026-03-12',
      'e11,u5,2026-04-05', // post-cutoff: must be excluded!
    ];
    const s4c = prepareRunDir(tmp, 'cohort-event-log', evLines);
    const evDoc = runTemplate(
      s4c.runDir,
      'funnel_cohort.py',
      [
        '--entity-col', 'user_id', '--event-time-col', 'event_date',
        '--period', 'month', '--cutoff-date', '2026-03-31',
      ],
      { forcePure: true },
    );
    assert.equal(evDoc.results['cohort-cutoff-date'].value, '2026-03-31');
    assert.equal(evDoc.results['cohort-censored-cell-count'].value, 3);
    const cells = evDoc.results['cohort-retention-series'].value;
    const febM2 = cells.find((c) => c.cohort === '2026-02' && c.period === 'M2');
    const marM1 = cells.find((c) => c.cohort === '2026-03' && c.period === 'M1');
    const janM2 = cells.find((c) => c.cohort === '2026-01' && c.period === 'M2');
    assert.equal(febM2.censored, true);
    assert.equal(febM2.value, null);
    assert.equal(marM1.censored, true);
    assert.equal(marM1.value, null);
    assert.equal(janM2.censored, false);
    assertClose(janM2.value, 0.5, 1e-6, 'jan M2 mature rate');

    // Complete-cohort period averages strictly exclude censored cells!
    const avgs = evDoc.results['cohort-complete-period-avg-series'].value;
    const avgM1 = avgs.find((a) => a.label === 'M1');
    const avgM2 = avgs.find((a) => a.label === 'M2');
    assert.equal(avgM1.mature_cohort_count, 2);
    assert.equal(avgM1.censored_cohort_count, 1);
    assertClose(avgM1.value, 0.75, 1e-6, 'complete-cohort M1 weighted avg (excludes 2026-03!)');
    assert.equal(avgM2.mature_cohort_count, 1);
    assert.equal(avgM2.censored_cohort_count, 2);
    assertClose(avgM2.value, 0.5, 1e-6, 'complete-cohort M2 weighted avg (excludes 2026-02 & 2026-03!)');

    // 4D. Wide-table cohort with --cutoff-date 2026-03-20 right-censoring
    const wideLines = [
      'id,cohort,retained_d7,retained_d30',
      'w1,2026-01,1,1',
      'w2,2026-01,1,0',
      'w3,2026-02,1,0',
      'w4,2026-02,0,0',
      'w5,2026-03,0,0',
      'w6,2026-03,0,0',
    ];
    const s4d = prepareRunDir(tmp, 'cohort-wide-censor', wideLines);
    const wideDoc = runTemplate(
      s4d.runDir,
      'funnel_cohort.py',
      ['--cohort', 'cohort', '--retention-cols', 'retained_d7,retained_d30', '--cutoff-date', '2026-03-20'],
      { forcePure: true },
    );
    const wCells = wideDoc.results['cohort-retention-series'].value;
    assert.equal(wCells.find((c) => c.cohort === '2026-01' && c.period === 'retained_d30').censored, false);
    assert.equal(wCells.find((c) => c.cohort === '2026-02' && c.period === 'retained_d7').censored, false);
    assert.equal(wCells.find((c) => c.cohort === '2026-02' && c.period === 'retained_d30').censored, true);
    assert.equal(wCells.find((c) => c.cohort === '2026-03' && c.period === 'retained_d7').censored, true);
    const wAvgs = wideDoc.results['cohort-complete-period-avg-series'].value;
    assertClose(wAvgs.find((a) => a.label === 'retained_d30').value, 0.5, 1e-6, 'wide complete-cohort d30 avg');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 5: regression_diagnostics.py Householder QR on ill-conditioned mixed scales, HC3 SE, exact p/CI, leverage, Cook D outlier catch, --cat-x dummies & Shapley LMG R2', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-math-s5-'));
  try {
    // 5A. Ill-conditioned mixed-scale OLS: x1 = 1e7 + offset, x2 ~ 1e-3 (normal equations lose ~63k on intercept!)
    const x1Off = [-3, -2, -1, 0, 1, 2, 3, -3, -2, -1, 0, 1, 2, 3, -2.5, 2.5, -1.5, 1.5, -0.5, 0.5];
    const x2Arr = [0.001, 0.005, 0.002, 0.004, 0.001, 0.005, 0.002, 0.004, 0.001, 0.005,
      0.002, 0.004, 0.001, 0.005, 0.003, 0.003, 0.0045, 0.0015, 0.0048, 0.0012];
    const errArr = [0.1, -0.2, 0.15, -0.1, 0.2, -0.15, 0.05, -0.05, 0.1, -0.1,
      0.2, -0.2, 0.15, -0.15, 0.05, -0.05, 0.1, -0.1, 0.05, -0.05];
    const olsLines = ['id,x1,x2,y'];
    for (let i = 0; i < x1Off.length; i += 1) {
      const x1 = 1e7 + x1Off[i];
      const x2 = x2Arr[i];
      const y = 10.0 + 2.5 * x1Off[i] + 400.0 * x2 + errArr[i];
      olsLines.push(`p${i + 1},${x1},${x2},${y}`);
    }
    const s5a = prepareRunDir(tmp, 'ols-illcond', olsLines);
    for (const forcePure of [false, true]) {
      const doc = runTemplate(
        s5a.runDir,
        'regression_diagnostics.py',
        ['--y', 'y', '--x', 'x1,x2', '--id-col', 'id'],
        { forcePure },
      );
      assertClose(doc.results['ols-r2'].value, 0.999614, 1e-5, 'ols-r2');
      assertClose(doc.results['ols-rmse'].value, 0.101737, 1e-5, 'ols-rmse');
      assert.equal(doc.results['ols-df-residual'].value, 17);
      const coefs = doc.results['ols-coefficients-series'].value;
      const b0 = coefs.find((c) => c.label === 'intercept');
      const b1 = coefs.find((c) => c.label === 'x1');
      const b2 = coefs.find((c) => c.label === 'x2');

      // Exact QR intercepts & slopes (normal equations blew up by >63,000!)
      assertClose(b0.value, -24860917.2, 1.0, 'intercept exact QR');
      assertClose(b1.value, 2.486093, 1e-5, 'x1 coef');
      assertClose(b2.value, 346.876547, 1e-4, 'x2 coef');
      assertClose(b1.std_err, 0.011876, 1e-5, 'x1 classic SE');
      assertClose(b2.std_err, 14.547479, 1e-4, 'x2 classic SE');
      assertClose(b1.hc3_se, 0.008502, 1e-5, 'x1 HC3 SE');
      assertClose(b2.hc3_se, 15.292803, 1e-4, 'x2 HC3 SE');
      assert.ok(b2.p_value < 1e-10 && b2.hc3_p_value < 1e-10, 'exact t p-values');
      assert.ok(b2.ci_low < b2.value && b2.value < b2.ci_high, '95% classic CI brackets estimate');
      assert.ok(b2.hc3_ci_low < b2.value && b2.value < b2.hc3_ci_high, '95% HC3 CI brackets estimate');
      assertClose(b1.standardized_beta, 0.997694, 1e-4, 'x1 standardized beta');
      assertClose(b2.standardized_beta, 0.113637, 1e-4, 'x2 standardized beta');

      // Shapley / LMG R^2 decomposition matches exact analytical values & sums to R^2
      const shap = doc.results['ols-shapley-r2-series'].value;
      const sh1 = shap.find((s) => s.label === 'x1');
      const sh2 = shap.find((s) => s.label === 'x2');
      assertClose(sh1.value, 0.990325, 1e-4, 'shapley x1');
      assertClose(sh2.value, 0.009289, 1e-4, 'shapley x2');
      assertClose(sh1.value + sh2.value, doc.results['ols-r2'].value, 1e-5, 'shapley sum == R2');
      assert.match(doc.results['ols-non-causal-note'].value, /non-causal|非因果|关联/i);
    }

    // 5B. Planted high-leverage / high-Cook's-D outlier caught by ID
    const infLines = ['obs_id,x,y'];
    for (let i = 1; i <= 14; i += 1) {
      const noise = i % 2 === 0 ? 0.1 : -0.1;
      infLines.push(`ok_${i},${i},${2 + 3 * i + noise}`);
    }
    infLines.push('OUTLIER_99,40,20');
    const s5b = prepareRunDir(tmp, 'ols-influence', infLines);
    const infDoc = runTemplate(
      s5b.runDir,
      'regression_diagnostics.py',
      ['--y', 'y', '--x', 'x', '--id-col', 'obs_id'],
      { forcePure: true },
    );
    assert.ok(infDoc.results['ols-high-influence-count'].value >= 1);
    const hiPts = infDoc.results['ols-high-influence-points'].value;
    const outlier = hiPts.find((p) => p.obs_id === 'OUTLIER_99');
    assert.ok(outlier, 'must identify planted OUTLIER_99 in ols-high-influence-points');
    assert.ok(outlier.cooks_d > 1.0, `expected Cook D > 1.0 for extreme outlier, got ${outlier.cooks_d}`);
    assert.ok(outlier.leverage > 0.5, `expected leverage > 0.5 for x=40 outlier, got ${outlier.leverage}`);

    // 5C. Categorical --cat-x dummy encoding with explicit reference level + Shapley R^2 closure
    const catLines = ['id,x,channel,y'];
    const chOffsets = [
      ['Organic', 0, 8],
      ['Paid', 10, 6],
      ['KOL', 25, 6],
    ];
    let cid = 1;
    for (const [ch, off, count] of chOffsets) {
      for (let k = 1; k <= count; k += 1) {
        const xVal = k;
        const eps = (k % 2 === 0 ? 0.1 : -0.1);
        catLines.push(`c${cid++},${xVal},${ch},${5 + 2 * xVal + off + eps}`);
      }
    }
    const s5c = prepareRunDir(tmp, 'ols-cat', catLines);
    const catDoc = runTemplate(
      s5c.runDir,
      'regression_diagnostics.py',
      ['--y', 'y', '--x', 'x', '--cat-x', 'channel'],
      { forcePure: true },
    );
    const refEntry = catDoc.results['ols-categorical-reference-series'].value.find((r) => r.label === 'channel');
    assert.equal(refEntry.reference_level, 'Organic');
    const catCoefs = catDoc.results['ols-coefficients-series'].value;
    assertClose(catCoefs.find((c) => c.label === 'x').value, 2.0, 0.05, 'cat-adjusted x slope');
    assertClose(catCoefs.find((c) => c.label === 'channel=Paid').value, 10.0, 0.15, 'Paid dummy');
    assertClose(catCoefs.find((c) => c.label === 'channel=KOL').value, 25.0, 0.15, 'KOL dummy');
    const catShapSum = catDoc.results['ols-shapley-r2-series'].value.reduce((a, s) => a + s.value, 0);
    assertClose(catShapSum, catDoc.results['ols-r2'].value, 1e-5, 'categorical Shapley sum == R2');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 6: bridge_decomposition.py computes exact zero-residual PVM, LMDI/Shapley (with Double Jeopardy caveat), Kitagawa Rate-vs-Mix & waterfall-ready series', () => {
  const helpRes = spawnSync('python3', [path.join(TPL_DIR, 'bridge_decomposition.py'), '--help'], { encoding: 'utf8' });
  assert.equal(helpRes.status, 0, `bridge_decomposition.py --help must exit 0, stderr=${helpRes.stderr}`);
  assert.match(helpRes.stdout, /usage:/i);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-math-s6-'));
  try {
    // 6A. PVM across 2 segments: 2025 -> 2026
    // Base: A(Q=100, R=1000, P=10), B(Q=100, R=2000, P=20) => Q0=200, R0=3000, P0=15
    // Curr: A(Q=120, R=1440, P=12), B(Q=180, R=3960, P=22) => Q1=300, R1=5400, P1=18
    // Exact symmetric Bennet PVM: Volume=+1650, Mix=+250, Price=+500, Total=+2400 (closure=0)
    const s6a = prepareRunDir(tmp, 'pvm', [
      'id,period,segment,volume,revenue',
      '1,2025,A,100,1000',
      '2,2025,B,100,2000',
      '3,2026,A,120,1440',
      '4,2026,B,180,3960',
    ]);
    for (const forcePure of [false, true]) {
      const doc = runTemplate(
        s6a.runDir,
        'bridge_decomposition.py',
        [
          '--mode', 'pvm',
          '--period-col', 'period', '--base-period', '2025', '--current-period', '2026',
          '--segment-col', 'segment', '--volume-col', 'volume', '--revenue-col', 'revenue',
        ],
        { forcePure },
      );
      assert.ok(doc.computation_trace.solver_engine, 'solver_engine must be recorded');
      assertClose(doc.results['bridge-base-value'].value, 3000.0, 1e-6, 'pvm base');
      assertClose(doc.results['bridge-current-value'].value, 5400.0, 1e-6, 'pvm current');
      assertClose(doc.results['bridge-total-change'].value, 2400.0, 1e-6, 'pvm total change');
      assertClose(doc.results['bridge-volume-effect'].value, 1650.0, 1e-5, 'pvm volume effect');
      assertClose(doc.results['bridge-mix-effect'].value, 250.0, 1e-5, 'pvm mix effect');
      assertClose(doc.results['bridge-price-effect'].value, 500.0, 1e-5, 'pvm price effect');
      assert.ok(doc.results['bridge-closure-error'].value < 1e-6, 'pvm closure error < 1e-6');

      // Multiplicative index closure: V * M * P == R1 / R0 == 1.8
      const multProd = doc.results['bridge-volume-multiplier'].value
        * doc.results['bridge-mix-multiplier'].value
        * doc.results['bridge-price-multiplier'].value;
      assertClose(multProd, 1.8, 1e-4, 'pvm multiplicative closure');

      // Waterfall-ready series closure & charts.mjs rendering
      const wf = doc.results['bridge-waterfall-series'].value;
      assert.equal(wf[0].kind, 'start');
      assert.equal(wf[0].type, 'total');
      assert.equal(wf.at(-1).kind, 'total');
      assert.equal(wf.at(-1).type, 'total');
      const deltaSteps = wf.filter((pt) => pt.kind === 'delta');
      assert.equal(deltaSteps.length, 3);
      for (const pt of deltaSteps) assert.equal(pt.type, 'delta');
      const deltaSum = deltaSteps.reduce((acc, pt) => acc + pt.value, 0);
      assertClose(deltaSum, 5400.0 - 3000.0, 1e-6, 'waterfall delta sum == current - base');

      // Render through charts.mjs waterfall renderer cleanly!
      const hydrated = hydrateChart(
        {
          type: 'waterfall',
          title: 'PVM 营收增长桥',
          data_ref: 'bridge-waterfall-series',
          unit: '元',
          digits: 0,
        },
        doc,
      );
      const svg = renderChartSvg(hydrated, {
        resolveDatum: (d) => formatChartNumber(Number(d.value), d),
        plainText: (s) => String(s ?? ''),
      });
      validateCompiledSvg(svg, 'PVM 营收增长桥');
      assert.ok(svg.includes('class="connector"'), 'waterfall SVG must include connectors');
      assert.ok(svg.includes('is-total') && svg.includes('is-highlight'));
    }

    // 6B. LMDI mode: Penetration * Frequency * Spend (exact positive LMDI-I + Double Jeopardy caveat)
    // 2025: 0.20 * 2.0 * 100 = 40; 2026: 0.25 * 2.5 * 120 = 75; delta = 35
    // L(75, 40) = 35 / ln(1.875) = 55.678440566...
    const s6b = prepareRunDir(tmp, 'lmdi-pos', [
      'id,period,penetration,frequency,spend',
      '1,2025,0.20,2.0,100',
      '2,2026,0.25,2.5,120',
    ]);
    const lmdiL = 35 / Math.log(75 / 40);
    for (const forcePure of [false, true]) {
      const doc = runTemplate(
        s6b.runDir,
        'bridge_decomposition.py',
        [
          '--mode', 'lmdi',
          '--period-col', 'period', '--base-period', '2025', '--current-period', '2026',
          '--factors', 'penetration,frequency,spend',
        ],
        { forcePure },
      );
      assert.equal(doc.results['bridge-method'].value, 'lmdi-i');
      assert.equal(doc.results['bridge-zero-fallback-used'].value, false);
      assert.equal(doc.results['bridge-double-jeopardy-caveat-active'].value, true);
      assert.match(doc.results['bridge-methodology-note'].value, /Double Jeopardy|双重劣势|Ehrenberg-Bass/i);
      const factors = doc.results['bridge-factor-series'].value;
      assertClose(factors.find((f) => f.factor === 'penetration').value, lmdiL * Math.log(1.25), 1e-4, 'lmdi penetration');
      assertClose(factors.find((f) => f.factor === 'frequency').value, lmdiL * Math.log(1.25), 1e-4, 'lmdi frequency');
      assertClose(factors.find((f) => f.factor === 'spend').value, lmdiL * Math.log(1.20), 1e-4, 'lmdi spend');
      const wf = doc.results['bridge-waterfall-series'].value;
      const dSum = wf.filter((p) => p.kind === 'delta').reduce((a, p) => a + p.value, 0);
      assertClose(dSum, 35.0, 1e-6, 'lmdi waterfall closure');
      assert.ok(doc.results['bridge-closure-error'].value < 1e-6);
    }

    // 6C. LMDI mode with zero factor -> exact Shapley fallback!
    // 2025: 0 * 2 * 100 = 0; 2026: 0.25 * 4 * 100 = 100
    // Exact Shapley: penetration=75, frequency=25, spend=0
    const s6c = prepareRunDir(tmp, 'lmdi-zero', [
      'id,period,penetration,frequency,spend',
      '1,2025,0,2.0,100',
      '2,2026,0.25,4.0,100',
    ]);
    const zeroDoc = runTemplate(
      s6c.runDir,
      'bridge_decomposition.py',
      [
        '--mode', 'lmdi',
        '--period-col', 'period', '--base-period', '2025', '--current-period', '2026',
        '--factors', 'penetration,frequency,spend',
      ],
      { forcePure: true },
    );
    assert.equal(zeroDoc.results['bridge-method'].value, 'shapley-fallback');
    assert.equal(zeroDoc.results['bridge-zero-fallback-used'].value, true);
    const zFactors = zeroDoc.results['bridge-factor-series'].value;
    assertClose(zFactors.find((f) => f.factor === 'penetration').value, 75.0, 1e-5, 'shapley penetration');
    assertClose(zFactors.find((f) => f.factor === 'frequency').value, 25.0, 1e-5, 'shapley frequency');
    assertClose(zFactors.find((f) => f.factor === 'spend').value, 0.0, 1e-5, 'shapley spend');
    assert.ok(zeroDoc.results['bridge-closure-error'].value < 1e-6);

    // 6D. Kitagawa Rate-vs-Mix decomposition (Simpson reversal: both segments improve, overall rate drops -33pp)
    // Base: Easy 72/80 (0.90), Hard 4/20 (0.20) => R0=0.76
    // Curr: Easy 19/20 (0.95), Hard 24/80 (0.30) => R1=0.43
    // Exact Kitagawa: Rate Effect = +0.075, Mix Effect = -0.405, Total = -0.330
    const s6d = prepareRunDir(tmp, 'kitagawa', [
      'id,period,segment,converted,visits',
      '1,2025,Easy,72,80',
      '2,2025,Hard,4,20',
      '3,2026,Easy,19,20',
      '4,2026,Hard,24,80',
    ]);
    for (const forcePure of [false, true]) {
      const kDoc = runTemplate(
        s6d.runDir,
        'bridge_decomposition.py',
        [
          '--mode', 'kitagawa',
          '--period-col', 'period', '--base-period', '2025', '--current-period', '2026',
          '--segment-col', 'segment', '--numerator-col', 'converted', '--denominator-col', 'visits',
        ],
        { forcePure },
      );
      assertClose(kDoc.results['bridge-base-value'].value, 0.76, 1e-6, 'kitagawa base rate');
      assertClose(kDoc.results['bridge-current-value'].value, 0.43, 1e-6, 'kitagawa current rate');
      assertClose(kDoc.results['bridge-rate-effect'].value, 0.075, 1e-6, 'kitagawa rate effect');
      assertClose(kDoc.results['bridge-mix-effect'].value, -0.405, 1e-6, 'kitagawa mix effect');
      assertClose(kDoc.results['bridge-total-change'].value, -0.33, 1e-6, 'kitagawa total change');
      assert.ok(kDoc.results['bridge-closure-error'].value < 1e-6);
      const kwf = kDoc.results['bridge-waterfall-series'].value;
      const kdSum = kwf.filter((p) => p.kind === 'delta').reduce((a, p) => a + p.value, 0);
      assertClose(kdSum, -0.33, 1e-6, 'kitagawa waterfall closure');
    }

    // 6E. PVM with --price-col (no revenue col) + new segment entry closes strictly < 1e-6
    const s6e = prepareRunDir(tmp, 'pvm-newseg', [
      'id,period,segment,volume,price',
      '1,2025,Core,100,10',
      '2,2026,Core,100,10',
      '3,2026,NewTier,100,20',
    ]);
    const newSegDoc = runTemplate(
      s6e.runDir,
      'bridge_decomposition.py',
      [
        '--mode', 'pvm',
        '--period-col', 'period', '--base-period', '2025', '--current-period', '2026',
        '--segment-col', 'segment', '--volume-col', 'volume', '--price-col', 'price',
      ],
      { forcePure: true },
    );
    assertClose(newSegDoc.results['bridge-base-value'].value, 1000.0, 1e-6, 'newseg base');
    assertClose(newSegDoc.results['bridge-current-value'].value, 3000.0, 1e-6, 'newseg current');
    assertClose(newSegDoc.results['bridge-price-effect'].value, 0.0, 1e-6, 'newseg zero pure price');
    assertClose(newSegDoc.results['bridge-volume-effect'].value, 1250.0, 1e-5, 'newseg volume effect');
    assertClose(newSegDoc.results['bridge-mix-effect'].value, 750.0, 1e-5, 'newseg mix effect');
    assert.ok(newSegDoc.results['bridge-closure-error'].value < 1e-6);
    const segRows = newSegDoc.results['bridge-segment-series'].value;
    assertClose(
      segRows.reduce((a, s) => a + s.volume_effect, 0),
      newSegDoc.results['bridge-volume-effect'].value,
      1e-5,
      'segment volume sum closure',
    );
    assertClose(
      segRows.reduce((a, s) => a + s.mix_effect, 0),
      newSegDoc.results['bridge-mix-effect'].value,
      1e-5,
      'segment mix sum closure',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 7: concentration_pareto.py computes exact Gini, HHI (0..1 & 0..10000), Top 1/5/10/20% shares, Lorenz curve & Whale Curve with tail erosion', () => {
  const helpRes = spawnSync('python3', [path.join(TPL_DIR, 'concentration_pareto.py'), '--help'], { encoding: 'utf8' });
  assert.equal(helpRes.status, 0, `concentration_pareto.py --help must exit 0, stderr=${helpRes.stderr}`);
  assert.match(helpRes.stdout, /usage:/i);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-math-s7-'));
  try {
    // 7A. Uniform distribution: [100, 100, 100, 100] -> Gini=0, HHI=0.25, HHI_10000=2500
    const s7a = prepareRunDir(tmp, 'conc-uniform', [
      'id,gmv',
      '1,100',
      '2,100',
      '3,100',
      '4,100',
    ]);
    const uDoc = runTemplate(s7a.runDir, 'concentration_pareto.py', ['--metric', 'gmv'], { forcePure: true });
    assertClose(uDoc.results['concentration-gini'].value, 0.0, 1e-6, 'uniform gini');
    assertClose(uDoc.results['concentration-hhi'].value, 0.25, 1e-6, 'uniform hhi');
    assertClose(uDoc.results['concentration-hhi-10000'].value, 2500.0, 1e-4, 'uniform hhi-10000');
    assertClose(uDoc.results['concentration-effective-entity-count'].value, 4.0, 1e-6, 'uniform eff count');
    assertClose(uDoc.results['concentration-top-1pct-share'].value, 0.01, 1e-6, 'uniform top1%');
    assertClose(uDoc.results['concentration-top-20pct-share'].value, 0.20, 1e-6, 'uniform top20%');

    // 7B. Extreme concentration [0, 0, 0, 100] -> Gini=0.75 (bias-corrected=1.0), HHI=1.0, HHI_10000=10000
    const s7b = prepareRunDir(tmp, 'conc-extreme', [
      'id,gmv',
      '1,0',
      '2,0',
      '3,0',
      '4,100',
    ]);
    const eDoc = runTemplate(s7b.runDir, 'concentration_pareto.py', ['--metric', 'gmv'], { forcePure: true });
    assertClose(eDoc.results['concentration-gini'].value, 0.75, 1e-6, 'extreme gini');
    assertClose(eDoc.results['concentration-gini-bias-corrected'].value, 1.0, 1e-6, 'extreme bias-corrected gini');
    assertClose(eDoc.results['concentration-hhi'].value, 1.0, 1e-6, 'extreme hhi');
    assertClose(eDoc.results['concentration-hhi-10000'].value, 10000.0, 1e-4, 'extreme hhi-10000');

    // 7C. Exact 80/20 Pareto on 100 SKUs (20 SKUs * 40 = 800, 80 SKUs * 2.5 = 200; total = 1000)
    // Exact Gini = 0.60, HHI = 0.0325, HHI_10000 = 325.0, Top 1/5/10/20% = 0.04/0.20/0.40/0.80
    const pLines = ['sku,gmv'];
    for (let i = 1; i <= 20; i += 1) pLines.push(`TOP_${i},40`);
    for (let i = 1; i <= 80; i += 1) pLines.push(`TAIL_${i},2.5`);
    const s7c = prepareRunDir(tmp, 'conc-pareto100', pLines);
    for (const forcePure of [false, true]) {
      const pDoc = runTemplate(s7c.runDir, 'concentration_pareto.py', ['--entity-col', 'sku', '--metric', 'gmv'], { forcePure });
      assert.ok(pDoc.computation_trace.solver_engine, 'solver_engine must be recorded');
      assert.equal(pDoc.results['concentration-entity-count'].value, 100);
      assertClose(pDoc.results['concentration-gini'].value, 0.60, 1e-6, 'pareto80/20 gini');
      assertClose(pDoc.results['concentration-hhi'].value, 0.0325, 1e-6, 'pareto80/20 hhi');
      assertClose(pDoc.results['concentration-hhi-10000'].value, 325.0, 1e-4, 'pareto80/20 hhi-10000');
      assertClose(pDoc.results['concentration-top-1pct-share'].value, 0.04, 1e-6, 'top 1%');
      assertClose(pDoc.results['concentration-top-5pct-share'].value, 0.20, 1e-6, 'top 5%');
      assertClose(pDoc.results['concentration-top-10pct-share'].value, 0.40, 1e-6, 'top 10%');
      assertClose(pDoc.results['concentration-top-20pct-share'].value, 0.80, 1e-6, 'top 20%');
      const lorenz = pDoc.results['lorenz-curve-series'].value;
      assertClose(lorenz[0].x, 0.0, 1e-6, 'lorenz start x');
      assertClose(lorenz[0].y, 0.0, 1e-6, 'lorenz start y');
      assertClose(lorenz.at(-1).x, 1.0, 1e-6, 'lorenz end x');
      assertClose(lorenz.at(-1).y, 1.0, 1e-6, 'lorenz end y');
      const pt80 = lorenz.find((pt) => Math.abs(pt.x - 0.8) < 1e-6);
      assert.ok(pt80, 'lorenz curve must contain (0.8, 0.2) elbow point');
      assertClose(pt80.y, 0.20, 1e-6, 'lorenz y at x=0.8');
    }

    // 7D. Entity-aggregated Whale Curve with loss-making tail
    // C01 split across 2 rows -> rev=100, profit=50; 4 profitable sum=140, 2 breakeven=0, 4 loss-makers sum=-40 => net=100
    const wLines = [
      'order_id,customer_id,revenue,profit',
      'o1,C01,60,30',
      'o2,C01,40,20',
      'o3,C02,90,40',
      'o4,C03,80,30',
      'o5,C04,70,20',
      'o6,C05,50,0',
      'o7,C06,50,0',
      'o8,C07,40,-5',
      'o9,C08,40,-10',
      'o10,C09,40,-10',
      'o11,C10,40,-15',
    ];
    const s7d = prepareRunDir(tmp, 'conc-whale', wLines);
    for (const forcePure of [false, true]) {
      const wDoc = runTemplate(
        s7d.runDir,
        'concentration_pareto.py',
        ['--entity-col', 'customer_id', '--metric', 'revenue', '--profit-col', 'profit'],
        { forcePure },
      );
      assert.equal(wDoc.results['concentration-entity-count'].value, 10);
      assertClose(wDoc.results['whale-net-profit-total'].value, 100.0, 1e-6, 'whale net profit');
      assertClose(wDoc.results['whale-peak-profit'].value, 140.0, 1e-6, 'whale peak profit');
      assertClose(wDoc.results['whale-peak-profit-share'].value, 1.4, 1e-6, 'whale peak profit share');
      assert.equal(wDoc.results['whale-peak-entity-count'].value, 4);
      assertClose(wDoc.results['whale-peak-entity-share'].value, 0.4, 1e-6, 'whale peak entity share');
      assert.equal(wDoc.results['loss-making-entity-count'].value, 4);
      assertClose(wDoc.results['tail-profit-erosion'].value, 40.0, 1e-6, 'tail profit erosion');
      assertClose(wDoc.results['tail-profit-erosion-share'].value, 0.4, 1e-6, 'tail profit erosion share');
      const whale = wDoc.results['whale-curve-series'].value;
      assertClose(whale[0].x, 0.0, 1e-6, 'whale start x');
      assertClose(whale[0].cum_profit, 0.0, 1e-6, 'whale start profit');
      assertClose(whale.at(-1).x, 1.0, 1e-6, 'whale end x');
      assertClose(whale.at(-1).cum_profit, 100.0, 1e-6, 'whale end profit');
      assertClose(whale.at(-1).cum_profit_share, 1.0, 1e-6, 'whale end share');
      const peakPt = whale.find((pt) => Math.abs(pt.x - 0.4) < 1e-6);
      assert.ok(peakPt, 'whale curve must include peak point at x=0.4');
      assertClose(peakPt.cum_profit_share, 1.4, 1e-6, 'whale peak point share');
    }

    // 7E. Net-loss portfolio Whale Curve (no NaN / no division by zero) + negative --metric fail-fast
    const s7e = prepareRunDir(tmp, 'conc-netloss', [
      'sku,rev,profit',
      'S1,100,20',
      'S2,100,-50',
    ]);
    const nlDoc = runTemplate(
      s7e.runDir,
      'concentration_pareto.py',
      ['--entity-col', 'sku', '--metric', 'rev', '--profit-col', 'profit'],
      { forcePure: true },
    );
    assert.equal(nlDoc.results['whale-net-profit-positive'].value, false);
    assertClose(nlDoc.results['whale-net-profit-total'].value, -30.0, 1e-6, 'net-loss total');
    assertClose(nlDoc.results['whale-peak-profit'].value, 20.0, 1e-6, 'net-loss peak');
    assertClose(nlDoc.results['tail-profit-erosion'].value, 50.0, 1e-6, 'net-loss erosion');

    const badConc = runQuanti([
      'compute',
      '--script', path.join(TPL_DIR, 'concentration_pareto.py'),
      '--run-dir', s7e.runDir,
      '--out', path.join(s7e.runDir, 'bad-conc.json'),
      '--', '--metric', 'profit',
    ]);
    assert.notEqual(badConc.status, 0, 'negative values in --metric must fail fast');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 8: survey_weighted.py computes exact Kish n_eff, DEFF, low-effective-base flag, Top-2-Box Wilson CI, multinomial NPS variance CI & BH-FDR cross-wave tests', () => {
  const helpRes = spawnSync('python3', [path.join(TPL_DIR, 'survey_weighted.py'), '--help'], { encoding: 'utf8' });
  assert.equal(helpRes.status, 0, `survey_weighted.py --help must exit 0, stderr=${helpRes.stderr}`);
  assert.match(helpRes.stdout, /usage:/i);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-math-s8-'));
  try {
    // 8A. Weighted Top-2-Box (--mode top2box --min-value 4)
    // 50 rows w=1 (20 rated 5, 30 rated 3) + 50 rows w=3 (40 rated 4, 10 rated 2)
    // Exact: N=100, W=200, n_eff=80, DEFF=1.25, weighted p=0.70, Wilson 95% CI=[0.592318, 0.789354]
    const t2bLines = ['id,rating,wt'];
    let idx = 1;
    for (let i = 0; i < 20; i += 1) t2bLines.push(`r${idx++},5,1`);
    for (let i = 0; i < 30; i += 1) t2bLines.push(`r${idx++},3,1`);
    for (let i = 0; i < 40; i += 1) t2bLines.push(`r${idx++},4,3`);
    for (let i = 0; i < 10; i += 1) t2bLines.push(`r${idx++},2,3`);
    const s8a = prepareRunDir(tmp, 'survey-t2b', t2bLines);

    for (const forcePure of [false, true]) {
      const doc = runTemplate(
        s8a.runDir,
        'survey_weighted.py',
        ['--col', 'rating', '--mode', 'top2box', '--min-value', '4', '--weight-col', 'wt'],
        { forcePure },
      );
      assert.ok(doc.computation_trace.solver_engine, 'solver_engine must be recorded');
      assert.equal(doc.results['survey-unweighted-n'].value, 100);
      assertClose(doc.results['survey-weight-sum'].value, 200.0, 1e-6, 'weight sum');
      assertClose(doc.results['survey-kish-neff'].value, 80.0, 1e-6, 'Kish n_eff');
      assertClose(doc.results['survey-deff'].value, 1.25, 1e-6, 'DEFF');
      assert.equal(doc.results['survey-low-effective-base'].value, false);
      assertClose(doc.results['survey-estimate'].value, 0.70, 1e-6, 'weighted top2box');
      assertClose(doc.results['survey-ci-low'].value, 0.592318, 1e-4, 'Wilson eff low');
      assertClose(doc.results['survey-ci-high'].value, 0.789354, 1e-4, 'Wilson eff high');
    }

    // Trigger low-effective-base flag when --min-neff 100 > n_eff=80
    const lowFlagDoc = runTemplate(
      s8a.runDir,
      'survey_weighted.py',
      ['--col', 'rating', '--mode', 'top2box', '--min-value', '4', '--weight-col', 'wt', '--min-neff', '100'],
      { outName: 't2b-lowbase.json', forcePure: true },
    );
    assert.equal(lowFlagDoc.results['survey-low-effective-base'].value, true);

    // 8B. Weighted NPS across 3 waves (W1, W2, W3) with exact multinomial variance & BH-FDR
    // W1: N=100, n_eff=80, p+=0.4, p0=0.2, p-=0.4 -> NPS=0, Var=0.01, SE=10
    // W2: N=100, n_eff=100, p+=0.7, p0=0.2, p-=0.1 -> NPS=+60, Var=0.0044, SE=6.63325
    // W3: N=20, n_eff=16 (<30 low base!), p+=0.625, p-=0.375 -> NPS=+25, Var=0.05859375
    // W1 vs W2: |diff|=60, SE_diff=12, |z|=5.0, raw_p=5.733e-7
    const npsLines = ['id,wave,nps,wt'];
    let nid = 1;
    // W1
    for (let i = 0; i < 20; i += 1) npsLines.push(`n${nid++},W1,10,1`);
    for (let i = 0; i < 10; i += 1) npsLines.push(`n${nid++},W1,8,1`);
    for (let i = 0; i < 20; i += 1) npsLines.push(`n${nid++},W1,4,1`);
    for (let i = 0; i < 20; i += 1) npsLines.push(`n${nid++},W1,10,3`);
    for (let i = 0; i < 10; i += 1) npsLines.push(`n${nid++},W1,8,3`);
    for (let i = 0; i < 20; i += 1) npsLines.push(`n${nid++},W1,4,3`);
    // W2
    for (let i = 0; i < 70; i += 1) npsLines.push(`n${nid++},W2,9,1`);
    for (let i = 0; i < 20; i += 1) npsLines.push(`n${nid++},W2,7,1`);
    for (let i = 0; i < 10; i += 1) npsLines.push(`n${nid++},W2,6,1`);
    // W3 (low n_eff = 16 < 30)
    for (let i = 0; i < 10; i += 1) npsLines.push(`n${nid++},W3,9,1`);
    for (let i = 0; i < 5; i += 1) npsLines.push(`n${nid++},W3,9,3`);
    for (let i = 0; i < 5; i += 1) npsLines.push(`n${nid++},W3,5,3`);

    const s8b = prepareRunDir(tmp, 'survey-nps', npsLines);
    for (const forcePure of [false, true]) {
      const nDoc = runTemplate(
        s8b.runDir,
        'survey_weighted.py',
        ['--col', 'nps', '--mode', 'nps', '--weight-col', 'wt', '--group-col', 'wave'],
        { forcePure },
      );
      const grpSeries = nDoc.results['survey-group-series'].value;
      const w1 = grpSeries.find((g) => g.label === 'W1');
      const w2 = grpSeries.find((g) => g.label === 'W2');
      const w3 = grpSeries.find((g) => g.label === 'W3');
      assert.ok(w1 && w2 && w3, 'must emit W1, W2, W3 in survey-group-series');

      assertClose(w1.kish_neff, 80.0, 1e-6, 'W1 n_eff');
      assertClose(w1.deff, 1.25, 1e-6, 'W1 DEFF');
      assertClose(w1.promoter_share, 0.40, 1e-6, 'W1 p+');
      assertClose(w1.detractor_share, 0.40, 1e-6, 'W1 p-');
      assertClose(w1.value, 0.0, 1e-6, 'W1 NPS');
      assertClose(w1.multinomial_var, 0.01, 1e-6, 'W1 exact multinomial var');
      assertClose(w1.low, -19.59964, 1e-3, 'W1 NPS CI low');
      assertClose(w1.high, 19.59964, 1e-3, 'W1 NPS CI high');
      assert.equal(w1.low_effective_base, false);

      assertClose(w2.kish_neff, 100.0, 1e-6, 'W2 n_eff');
      assertClose(w2.value, 60.0, 1e-6, 'W2 NPS');
      assertClose(w2.multinomial_var, 0.0044, 1e-6, 'W2 exact multinomial var');

      assertClose(w3.kish_neff, 16.0, 1e-6, 'W3 n_eff');
      assert.equal(w3.low_effective_base, true, 'W3 n_eff=16 < 30 must set low_effective_base=true');
      assertClose(w3.value, 25.0, 1e-6, 'W3 NPS');
      assertClose(w3.multinomial_var, 0.05859375, 1e-6, 'W3 exact multinomial var');
      assert.equal(nDoc.results['survey-low-effective-base-group-count'].value, 1);

      const pairs = nDoc.results['survey-pairwise-tests-series'].value;
      assert.equal(pairs.length, 3);
      const p12 = pairs.find((p) => p.group_a === 'W1' && p.group_b === 'W2');
      assert.ok(p12, 'must contain W1 vs W2 test');
      assertClose(Math.abs(p12.z_stat), 5.0, 1e-4, 'W1 vs W2 |z|');
      assertClose(p12.raw_p, 0.000000573, 1e-5, 'W1 vs W2 raw_p');
      assert.ok(p12.bh_fdr_p < 1e-4, 'W1 vs W2 BH-FDR must remain strongly significant');
      for (const pair of pairs) {
        assert.ok(pair.raw_p <= pair.bh_fdr_p + 1e-6, 'raw_p <= bh_fdr_p');
        assert.ok(pair.bh_fdr_p <= 1.0 + 1e-6, 'bh_fdr_p <= 1');
      }
    }

    // 8C. Unweighted proportion mode defaults weights to 1.0 (DEFF=1.0, exact Wilson CI)
    const propLines = ['id,aware'];
    for (let i = 1; i <= 20; i += 1) propLines.push(`u${i},${i <= 12 ? 1 : 0}`);
    const s8c = prepareRunDir(tmp, 'survey-unweighted-prop', propLines);
    const pDoc = runTemplate(
      s8c.runDir,
      'survey_weighted.py',
      ['--col', 'aware', '--mode', 'proportion'],
      { forcePure: true },
    );
    assert.equal(pDoc.results['survey-unweighted-n'].value, 20);
    assertClose(pDoc.results['survey-kish-neff'].value, 20.0, 1e-6, 'unweighted n_eff == N');
    assertClose(pDoc.results['survey-deff'].value, 1.0, 1e-6, 'unweighted DEFF == 1');
    assert.equal(pDoc.results['survey-low-effective-base'].value, true, 'n_eff=20 < default 30');
    assertClose(pDoc.results['survey-estimate'].value, 0.6, 1e-6, 'prop=12/20');
    assertClose(pDoc.results['survey-ci-low'].value, 0.386563, 1e-4, 'Wilson low matches exact');
    assertClose(pDoc.results['survey-ci-high'].value, 0.781212, 1e-4, 'Wilson high matches exact');

    // 8D. Weighted mean pairwise test emits t_stat (not z_stat!) for Welch-t branch
    const meanLines = ['id,grp,score,wt'];
    for (let i = 1; i <= 10; i += 1) meanLines.push(`ma${i},A,${10 + (i % 3)},1`);
    for (let i = 1; i <= 10; i += 1) meanLines.push(`mb${i},B,${20 + (i % 3)},2`);
    const s8d = prepareRunDir(tmp, 'survey-mean-tstat', meanLines);
    const mDoc = runTemplate(
      s8d.runDir,
      'survey_weighted.py',
      ['--col', 'score', '--mode', 'mean', '--weight-col', 'wt', '--group-col', 'grp'],
      { forcePure: true },
    );
    const mPairs = mDoc.results['survey-pairwise-tests-series'].value;
    assert.equal(mPairs.length, 1);
    assert.equal(mPairs[0].test_type, 'kish-effective-welch-t');
    assert.equal(typeof mPairs[0].t_stat, 'number', 'mean Welch-t pairwise branch must emit t_stat');
    assert.equal(mPairs[0].z_stat, undefined, 'mean Welch-t pairwise branch must NOT label Student-t as z_stat');
    assert.ok(mPairs[0].raw_p < 1e-6);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 9: coded_corpus_quant.py computes exact Wilson CIs, multi-label co-occurrence Lift/PMI, Group x Theme chi2/Cramers V/standardized Pearson residuals & Theme x Metric BH-FDR + Cluster Bootstrap', () => {
  const helpRes = spawnSync('python3', [path.join(TPL_DIR, 'coded_corpus_quant.py'), '--help'], { encoding: 'utf8' });
  assert.equal(helpRes.status, 0, `coded_corpus_quant.py --help must exit 0, stderr=${helpRes.stderr}`);
  assert.match(helpRes.stdout, /usage:/i);
  assert.match(helpRes.stdout, /分析底表（Analysis Dataset）语义编码列量化/);
  assert.doesNotMatch(helpRes.stdout, /编码语料|coded-corpus/i, 'coded_corpus_quant.py --help must avoid retired coded-corpus / 编码语料 terminology');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-math-s9-'));
  try {
    // Build N=100 normalized analysis dataset with exact analytical ground truths:
    // Brand x primary_code:
    //   Alpha (50): price=30, quality=15, service=5
    //   Beta  (50): price=10, quality=25, service=15
    // Exact chi2=17.5, df=2, p=exp(-8.75)=0.00015846, Cramers V=sqrt(0.175)=0.418330
    // Exact Haberman standardized Pearson residuals:
    //   Alpha x price = +10/sqrt(6) = +4.082483, Alpha x service = -2.50, Beta x service = +2.50
    // Multi-label code__* (auto-detected!):
    //   code__price=1 on 40 rows (all primary_code==price)
    //   code__quality=1 on 50 rows (30 of price==1, 10 of primary_code==quality, 10 of primary_code==service)
    //   code__service=1 on 20 rows (all primary_code==service)
    // Exact co-occurrence:
    //   (price, quality): co=30, exp=20, Lift=1.5, PMI=log2(1.5)=0.5849625
    //   (quality, service): co=10, exp=10, Lift=1.0, PMI=0.0
    //   (price, service): co=0, Lift=0.0, PMI=null
    // Numeric metric nps_score: price==1 -> alternating 2/4 (mean=3), price==0 -> alternating 8/10 (mean=9)
    //   -> mean_diff=-6, median_diff=-6, cliffs_delta=-1.0, hedges_g=-5.894
    const rows = ['record_id,brand,creator_id,primary_code,code__price,code__quality,code__service,nps_score'];
    const spec = [
      // brand, primary, count, quality_hits, service_hits
      ['Alpha', 'price', 30, 22, 0],
      ['Beta', 'price', 10, 8, 0],
      ['Alpha', 'quality', 15, 5, 0],
      ['Beta', 'quality', 25, 5, 0],
      ['Alpha', 'service', 5, 2, 5],
      ['Beta', 'service', 15, 8, 15],
    ];
    let rid = 0;
    for (const [brand, primary, cnt, qHits, sHits] of spec) {
      for (let i = 0; i < cnt; i += 1) {
        rid += 1;
        const cPrice = primary === 'price' ? 1 : 0;
        const cQual = i < qHits ? 1 : 0;
        const cServ = i < sHits ? 1 : 0;
        const nps = cPrice === 1 ? (rid % 2 === 0 ? 2 : 4) : (rid % 2 === 0 ? 8 : 10);
        const creator = `cr_${String(Math.floor((rid - 1) / 5) + 1).padStart(2, '0')}`;
        rows.push(`rec_${rid},${brand},${creator},${primary},${cPrice},${cQual},${cServ},${nps}`);
      }
    }
    assert.equal(rid, 100);

    const s9 = prepareRunDir(tmp, 'analysis-dataset-quant', rows);
    for (const forcePure of [false, true]) {
      const doc = runTemplate(
        s9.runDir,
        'coded_corpus_quant.py',
        ['--group-col', 'brand', '--metric-col', 'nps_score', '--cluster-col', 'creator_id', '--resamples', '400'],
        { forcePure },
      );
      assert.ok(doc.computation_trace.solver_engine, 'solver_engine must be recorded');
      assert.equal(doc.results['corpus-n'].value, 100);
      assert.equal(doc.results['primary-theme-count'].value, 3);
      assert.equal(doc.results['multilabel-theme-count'].value, 3);

      // 1. Single-label & multi-label prevalence + Wilson 95% CI
      const ml = doc.results['multilabel-theme-series'].value;
      const mlPrice = ml.find((t) => t.theme === 'price');
      assert.ok(mlPrice, 'auto-detected code__price must appear in multilabel-theme-series');
      assert.equal(mlPrice.count, 40);
      assertClose(mlPrice.value, 0.40, 1e-6, 'price share');
      assertClose(mlPrice.low, 0.309401, 1e-4, 'price Wilson low');
      assertClose(mlPrice.high, 0.497997, 1e-4, 'price Wilson high');

      // 2. Co-occurrence matrix: Lift & PMI
      const cooc = doc.results['cooccurrence-matrix-series'].value;
      const pq = cooc.find((p) => p.theme_a === 'price' && p.theme_b === 'quality');
      const qs = cooc.find((p) => p.theme_a === 'quality' && p.theme_b === 'service');
      const ps = cooc.find((p) => p.theme_a === 'price' && p.theme_b === 'service');
      assert.ok(pq && qs && ps, 'all 3 unordered code pairs must appear');
      assert.equal(pq.co_count, 30);
      assertClose(pq.lift, 1.5, 1e-6, 'Lift(price, quality)');
      assertClose(pq.pmi, Math.log2(1.5), 1e-5, 'PMI(price, quality)');
      assert.equal(qs.co_count, 10);
      assertClose(qs.lift, 1.0, 1e-6, 'Lift(quality, service) independent');
      assertClose(qs.pmi, 0.0, 1e-6, 'PMI(quality, service) == 0');
      assert.equal(ps.co_count, 0);
      assertClose(ps.lift, 0.0, 1e-6, 'Lift(price, service) == 0');
      assert.equal(ps.pmi, null, 'PMI must be null when co_count == 0 (never -Infinity)');

      // 3. Group x Theme Contingency: chi2, exact p, Cramers V, standardized Pearson residuals
      assertClose(doc.results['contingency-chi2'].value, 17.5, 1e-5, 'chi2');
      assert.equal(doc.results['contingency-df'].value, 2);
      assertClose(doc.results['contingency-p-value'].value, Math.exp(-8.75), 1e-5, 'exact chi2 p-value');
      assertClose(doc.results['contingency-cramers-v'].value, Math.sqrt(0.175), 1e-5, 'Cramers V');
      const resCells = doc.results['contingency-residuals-series'].value;
      const alphaPrice = resCells.find((c) => c.row === 'Alpha' && c.column === 'price');
      const alphaServ = resCells.find((c) => c.row === 'Alpha' && c.column === 'service');
      const betaServ = resCells.find((c) => c.row === 'Beta' && c.column === 'service');
      assert.ok(alphaPrice && alphaServ && betaServ);
      assertClose(alphaPrice.standardized_residual, 10 / Math.sqrt(6), 1e-4, 'Alpha x price std residual');
      assert.equal(alphaPrice.significant, true);
      assert.equal(alphaPrice.direction, 'over-represented');
      assertClose(alphaServ.standardized_residual, -2.5, 1e-5, 'Alpha x service std residual');
      assert.equal(alphaServ.significant, true);
      assert.equal(alphaServ.direction, 'under-represented');
      assertClose(betaServ.standardized_residual, 2.5, 1e-5, 'Beta x service std residual');
      assert.equal(betaServ.significant, true);

      // 4. Theme x Numeric Metric association + BH-FDR + Cluster Bootstrap CI
      assert.equal(doc.results['theme-metric-bootstrap-unit'].value, 'cluster:creator_id');
      const tmSeries = doc.results['theme-metric-association-series'].value;
      const tmPrice = tmSeries.find((t) => t.theme === 'price');
      assert.ok(tmPrice, 'price must appear in theme-metric-association-series');
      assertClose(tmPrice.mean_with, 3.0, 1e-6, 'price mean_with');
      assertClose(tmPrice.mean_without, 9.0, 1e-6, 'price mean_without');
      assertClose(tmPrice.mean_diff, -6.0, 1e-6, 'price mean_diff');
      assertClose(tmPrice.median_diff, -6.0, 1e-6, 'price median_diff');
      assertClose(tmPrice.cliffs_delta, -1.0, 1e-6, 'price cliffs_delta');
      assert.ok(tmPrice.hedges_g < -5.5, `expected strong negative Hedges g, got ${tmPrice.hedges_g}`);
      assert.ok(tmPrice.raw_p_welch < 1e-6 && tmPrice.bh_fdr_p_welch < 1e-6);
      assert.ok(tmPrice.raw_p_mw < 1e-6 && tmPrice.bh_fdr_p_mw < 1e-6);
      assert.ok(
        tmPrice.cluster_ci_low <= -6.0 + 1e-6 && tmPrice.cluster_ci_high >= -6.0 - 1e-6,
        `Cluster Bootstrap CI [${tmPrice.cluster_ci_low}, ${tmPrice.cluster_ci_high}] must bracket -6.0`,
      );
      for (const item of tmSeries) {
        assert.ok(item.raw_p_welch <= item.bh_fdr_p_welch + 1e-6, 'raw_p_welch <= bh_fdr_p_welch');
        assert.ok(item.raw_p_mw <= item.bh_fdr_p_mw + 1e-6, 'raw_p_mw <= bh_fdr_p_mw');
      }
    }

    // 9B. Multi-label only table (no primary_code column) still runs prevalence, co-occurrence & Group x Theme chi2 cleanly
    const mlOnlyLines = ['record_id,segment,code__fast,code__safe'];
    for (let i = 1; i <= 40; i += 1) {
      const seg = i <= 20 ? 'G1' : 'G2';
      const f = (seg === 'G1' ? i <= 16 : i <= 24) ? 1 : 0;
      const s = i % 2 === 0 ? 1 : 0;
      mlOnlyLines.push(`m${i},${seg},${f},${s}`);
    }
    const s9b = prepareRunDir(tmp, 'coded-ml-only', mlOnlyLines);
    const mlOnlyDoc = runTemplate(
      s9b.runDir,
      'coded_corpus_quant.py',
      ['--group-col', 'segment'],
      { forcePure: true },
    );
    assert.equal(mlOnlyDoc.results['primary-theme-count'].value, 0);
    assert.equal(mlOnlyDoc.results['multilabel-theme-count'].value, 2);
    assert.ok(mlOnlyDoc.results['multilabel-group-chi2-series'].value.length === 2);
    assert.ok(mlOnlyDoc.results['contingency-residuals-series'].value.length >= 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
