import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runQuantiCli } from './quanti.mjs';

function makeTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function createFakeCliOnlyModulesHome(baseDir, realFactCheckDir) {
  const fakeHome = path.join(baseDir, 'fake-modules');
  const fakeFc = path.join(fakeHome, 'planners-fact-check');
  fs.mkdirSync(path.join(fakeFc, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(fakeFc, 'SKILL.md'), '# mock cli-only planners-fact-check\n', 'utf8');
  const realCli = path.join(realFactCheckDir, 'scripts', 'fact-check.mjs');
  fs.writeFileSync(
    path.join(fakeFc, 'scripts', 'fact-check.mjs'),
    `#!/usr/bin/env node\nimport { main } from ${JSON.stringify(new URL(`file://${realCli}`).href)};\nawait main();\n`,
    'utf8',
  );
  return fakeHome;
}

test('quanti-box fact-check-client uses in-process ESM by default and transparently falls back to CLI on PLANNERS_FORCE_CLI=1 or absent api.mjs', async () => {
  const { invokeFactCheck, resolveFactCheckCli } = await import('./lib/fact-check-client.mjs');
  const tmp = makeTempDir('quanti-fc-client-');
  try {
    const realCli = resolveFactCheckCli();
    const realFcDir = path.resolve(path.dirname(realCli), '..');

    const idxA = path.join(tmp, 'a', 'source-index.json');
    const esmRes = await invokeFactCheck(['ledger', 'init', idxA, '--source-root', '.']);
    assert.equal(esmRes.status, 0);
    assert.equal(esmRes.transport, 'esm', 'default invocation must use in-process ESM transport');

    const idxB = path.join(tmp, 'b', 'source-index.json');
    const forcedCliRes = await invokeFactCheck(['ledger', 'init', idxB, '--source-root', '.'], {
      env: { ...process.env, PLANNERS_FORCE_CLI: '1' },
    });
    assert.equal(forcedCliRes.status, 0);
    assert.equal(forcedCliRes.transport, 'cli', 'PLANNERS_FORCE_CLI=1 must use CLI subprocess fallback');
    assert.equal(fs.readFileSync(idxA, 'utf8'), fs.readFileSync(idxB, 'utf8'));

    const fakeHome = createFakeCliOnlyModulesHome(tmp, realFcDir);
    const idxC = path.join(tmp, 'c', 'source-index.json');
    const absentApiRes = await invokeFactCheck(['ledger', 'init', idxC, '--source-root', '.'], {
      env: { ...process.env, PLANNERS_MODULES_HOME: fakeHome, PLANNERS_FORCE_CLI: '' },
    });
    assert.equal(absentApiRes.status, 0, `absent api.mjs fallback failed: ${absentApiRes.stderr}`);
    assert.equal(absentApiRes.transport, 'cli', 'absent api.mjs must transparently fall back to CLI');
    assert.equal(fs.readFileSync(idxA, 'utf8'), fs.readFileSync(idxC, 'utf8'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('quanti-box normalize produces identical manifest and source-index under ESM mode (0 subprocesses) vs PLANNERS_FORCE_CLI=1', async () => {
  const { getFactCheckStats, resetFactCheckStats } = await import('./lib/fact-check-client.mjs');
  const runNormalize = async (forceCli) => {
    const tmp = makeTempDir(forceCli ? 'quanti-norm-cli-' : 'quanti-norm-esm-');
    const origForce = process.env.PLANNERS_FORCE_CLI;
    try {
      if (forceCli) process.env.PLANNERS_FORCE_CLI = '1';
      else delete process.env.PLANNERS_FORCE_CLI;

      const csvPath = path.join(tmp, 'sales.csv');
      fs.writeFileSync(csvPath, 'channel,orders,revenue\nA,120,1.2万\nB,80,8000\n', 'utf8');
      const outPath = path.join(tmp, 'run', 'normalized.jsonl');
      resetFactCheckStats();
      const res = await runQuantiCli([
        'normalize', csvPath,
        '--output', outPath,
        '--provenance', 'source',
        '--role', '渠道销售原始表',
      ]);
      assert.equal(res.code, 0, `normalize failed (forceCli=${forceCli}): ${res.stderr}\n${res.stdout}`);
      const stats = getFactCheckStats();
      if (forceCli) {
        assert.equal(stats.esm, 0, `expected 0 ESM calls in CLI mode: ${JSON.stringify(stats)}`);
        assert.ok(stats.cli >= 2, `expected >= 2 CLI calls in CLI mode: ${JSON.stringify(stats)}`);
      } else {
        assert.ok(stats.esm >= 2, `expected >= 2 ESM calls in ESM mode: ${JSON.stringify(stats)}`);
        assert.equal(stats.cli, 0, `expected 0 CLI calls in ESM mode: ${JSON.stringify(stats)}`);
      }
      const payload = JSON.parse(res.stdout);
      const si = JSON.parse(fs.readFileSync(payload.source_index, 'utf8'));
      const manifest = JSON.parse(fs.readFileSync(payload.manifest, 'utf8'));
      return { payload, si, manifest };
    } finally {
      if (origForce === undefined) delete process.env.PLANNERS_FORCE_CLI;
      else process.env.PLANNERS_FORCE_CLI = origForce;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };

  const esm = await runNormalize(false);
  const cli = await runNormalize(true);
  assert.equal(esm.payload.registered_sources, cli.payload.registered_sources);
  assert.equal(esm.si.contract_version, 'source-index/4.0.0');
  assert.equal(cli.si.contract_version, 'source-index/4.0.0');
  assert.equal(esm.si.sources[0].origin.sha256, cli.si.sources[0].origin.sha256);
  assert.equal(esm.manifest.tables[0].row_count, cli.manifest.tables[0].row_count);
});

test('quanti-box check + verified_analysis handoff behaves identically under ESM mode (0 subprocesses) vs PLANNERS_FORCE_CLI=1', async () => {
  const { getFactCheckStats, resetFactCheckStats } = await import('./lib/fact-check-client.mjs');
  const fxDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../evals/fixtures');

  const runCheckOnce = async (forceCli) => {
    const tmp = makeTempDir(forceCli ? 'quanti-chk-cli-' : 'quanti-chk-esm-');
    const origForce = process.env.PLANNERS_FORCE_CLI;
    try {
      if (forceCli) process.env.PLANNERS_FORCE_CLI = '1';
      else delete process.env.PLANNERS_FORCE_CLI;

      const dataCsv = path.join(tmp, 'smoke-data.csv');
      fs.copyFileSync(path.join(fxDir, 'smoke-data.csv'), dataCsv);
      const smokeResults = JSON.parse(fs.readFileSync(path.join(fxDir, 'smoke-analysis-results.json'), 'utf8'));
      const profile = {
        schema_version: '2.0',
        input: dataCsv,
        files: [{ input: dataCsv, label: 'smoke-data.csv' }],
        snapshot: { sha256: smokeResults.input.data_snapshot_sha256, bytes: fs.statSync(dataCsv).size },
        row_count: 8,
        column_count: 2,
        columns: [{ name: 'channel', non_null: 8, missing: 0, inferred_type: 'string' }],
      };
      fs.writeFileSync(path.join(tmp, 'data-profile.json'), JSON.stringify(profile, null, 2));
      for (const [src, dst] of [
        ['smoke-plan.json', 'plan.json'],
        ['smoke-analysis-results.json', 'analysis-results.json'],
        ['smoke-report-spec.json', 'report-spec.json'],
      ]) {
        fs.copyFileSync(path.join(fxDir, src), path.join(tmp, dst));
      }

      const ren = await runQuantiCli(['render', tmp]);
      assert.equal(ren.code, 0, ren.stderr);

      resetFactCheckStats();
      const chk = await runQuantiCli(['check', tmp, '--stage', 'final', '--register-handoff', '--json']);
      assert.equal(chk.code, 0, `check failed (forceCli=${forceCli}):\n${chk.stdout}\n${chk.stderr}`);
      const stats = getFactCheckStats();
      if (forceCli) {
        assert.equal(stats.esm, 0);
        assert.ok(stats.cli >= 3);
      } else {
        assert.ok(stats.esm >= 3);
        assert.equal(stats.cli, 0);
      }
      return JSON.parse(chk.stdout);
    } finally {
      if (origForce === undefined) delete process.env.PLANNERS_FORCE_CLI;
      else process.env.PLANNERS_FORCE_CLI = origForce;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };

  const esm = await runCheckOnce(false);
  const cli = await runCheckOnce(true);
  assert.equal(esm.valid, true);
  assert.equal(cli.valid, true);
  assert.equal(esm.handoff.registered, true);
  assert.equal(cli.handoff.registered, true);
  assert.equal(esm.handoff.provenance, cli.handoff.provenance);
  assert.equal(esm.handoff.source_id, cli.handoff.source_id);
});

test('quanti-box Excel & CSV unify explicit --header-row to human 1-based (>= 1) while preserving auto detection and on-demand single-sheet reading', async () => {
  const { spawnSync } = await import('node:child_process');
  const data = await import('./lib/data.mjs');
  const tmp = makeTempDir('quanti-excel-1based-');
  try {
    // 1. Multi-sheet workbook: 25 sheets x 400 rows; target sheet has 3 banner rows + header on Excel row 4
    const xlsxPath = path.join(tmp, 'multi25.xlsx');
    const py = spawnSync('python3', ['-c', `
import openpyxl, datetime
wb = openpyxl.Workbook()
wb.remove(wb.active)
for s in range(1, 26):
    ws = wb.create_sheet(title=f"Sheet_{s}")
    ws.append([f"2026Q1 报表 Sheet_{s}"])
    ws.append(["导出时间：2026-12-09", "口径：全渠道"])
    ws.append([])
    ws.append(["date", "brand", "gmv", "ctr"])
    for r in range(400):
        ws.append([datetime.date(2026, 1, 1 + (r % 28)), "BrandA" if r % 2 == 0 else "BrandB", f"{r + 1}千", "12.5%"])
wb.save(${JSON.stringify(xlsxPath)})
wb.close()
`], { encoding: 'utf8' });
    assert.equal(py.status, 0, `xlsx creation failed: ${py.stderr}`);

    // Auto detection -> 1-based header_row === 4
    const autoLoaded = data.loadTable(xlsxPath, { sheet: 'Sheet_25' });
    assert.equal(autoLoaded.header_row, 4, `expected 1-based header_row=4, got ${autoLoaded.header_row}`);
    assert.equal(autoLoaded.selected_sheet.header_row, 4);
    assert.equal(autoLoaded.sheets.length, 25);
    assert.equal(autoLoaded.rows.length, 400);
    assert.equal(autoLoaded.rows[0].brand, 'BrandA');

    // Explicit 1-based headerRow: 4 -> identical rows
    const explicitLoaded = data.loadTable(xlsxPath, { sheet: 'Sheet_25', headerRow: 4 });
    assert.equal(explicitLoaded.header_row, 4);
    assert.equal(explicitLoaded.rows.length, 400);
    assert.deepEqual(explicitLoaded.rows[0], autoLoaded.rows[0]);

    // 0-based headerRow: 0 MUST be rejected!
    assert.throws(
      () => data.loadTable(xlsxPath, { sheet: 'Sheet_25', headerRow: 0 }),
      /1|>= 1|1 基|1-based/i,
      'headerRow=0 must be rejected under unified 1-based contract',
    );

    // CLI inspect --header-row 0 MUST fail (exit 2), while --header-row 4 succeeds with header_row=4
    const profPath = path.join(tmp, 'profile.json');
    await assert.rejects(
      () => runQuantiCli(['inspect', xlsxPath, '--sheet', 'Sheet_25', '--header-row', '0', '--output', profPath]),
      (err) => err?.code === 2,
      'inspect --header-row 0 must reject with exit code 2',
    );
    const inspOk = await runQuantiCli(['inspect', xlsxPath, '--sheet', 'Sheet_25', '--header-row', '4', '--output', profPath]);
    assert.equal(inspOk.code, 0, inspOk.stderr);
    const prof = JSON.parse(fs.readFileSync(profPath, 'utf8'));
    assert.equal(prof.header_row, 4);
    assert.equal(prof.sheets.length, 25);
    assert.equal(prof.row_count, 400);

    // CLI normalize --header-row 4 sets source_row = 5 for the first data row (Excel row 5, right below header row 4)
    const normOut = path.join(tmp, 'norm', 'normalized.jsonl');
    const normOk = await runQuantiCli([
      'normalize', xlsxPath,
      '--sheet', 'Sheet_25',
      '--header-row', '4',
      '--output', normOut,
      '--provenance', 'source',
    ]);
    assert.equal(normOk.code, 0, normOk.stderr);
    const firstNormRow = JSON.parse(fs.readFileSync(normOut, 'utf8').trim().split('\n')[0]);
    assert.equal(firstNormRow.source_row, 5, `first data row below 1-based header row 4 must have source_row=5, got ${firstNormRow.source_row}`);

    // CSV explicit 1-based headerRow
    const csvPath = path.join(tmp, 'banner.csv');
    fs.writeFileSync(csvPath, '报表说明\nbrand,gmv\nBrandA,100\nBrandB,200\n', 'utf8');
    const csv2 = data.loadTable(csvPath, { headerRow: 2 });
    assert.equal(csv2.header_row, 2);
    assert.equal(csv2.rows.length, 2);
    assert.equal(csv2.rows[0].brand, 'BrandA');
    assert.throws(() => data.loadTable(csvPath, { headerRow: 0 }), /1|>= 1|out of range/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('quanti-box charts.mjs caches Intl.NumberFormat instances and renders heatmap/stacked/strip/small-multiple/grouped without O(N^2) regressions', async () => {
  const charts = await import('./lib/charts.mjs');

  // Verify Intl.NumberFormat caching across repeated formatNumber calls
  const OrigNF = Intl.NumberFormat;
  let nfConstructs = 0;
  Intl.NumberFormat = new Proxy(OrigNF, {
    construct(target, argArray, newTarget) {
      nfConstructs += 1;
      return Reflect.construct(target, argArray, newTarget);
    },
  });
  try {
    // Warm up and call 500 times across 4 (digits, notation) combinations
    for (let i = 0; i < 500; i += 1) {
      charts.formatNumber(1234.56 + i, i % 2, i % 4 === 0 ? 'compact' : undefined);
    }
  } finally {
    Intl.NumberFormat = OrigNF;
  }
  assert.ok(
    nfConstructs <= 4,
    `expected Intl.NumberFormat to be cached per (digits, notation) key (<=4 constructions), got ${nfConstructs}`,
  );

  // Verify exact formatting edge cases
  assert.equal(charts.formatNumber(-0, 1), '0');
  assert.equal(charts.formatNumber(12345.678, 2), '12,345.68');
  assert.equal(charts.formatNumber(12345.678, 0), '12,346');
  assert.throws(() => charts.formatNumber(Number.NaN), /Non-finite/);

  // Verify truncateText & wrapLabelLines consistency
  assert.equal(charts.truncateText('短标签', 120, 12), '短标签');
  assert.ok(charts.truncateText('这是一个非常非常非常非常长的中文类目标签名称用于测试截断行为', 80, 12).endsWith('…'));
  const wrapped = charts.wrapLabelLines('品牌旗舰店 · 华东大区核心渠道表现总览', 96, 12, 2);
  assert.equal(wrapped.length, 2);

  // Verify all refactored chart renderers produce valid SVGs
  const resolveDatum = (d) => charts.formatChartNumber(d.value, { digits: 1 });
  const plainText = (s) => String(s ?? '');

  const hmSvg = charts.renderChartSvg({
    type: 'heatmap',
    title: 'Heatmap Parity',
    data: [
      { row: 'R1', column: 'C1', value: 10 },
      { row: 'R1', column: 'C2', value: 20 },
      { row: 'R2', column: 'C1', value: 30 },
      { row: 'R2', column: 'C2', value: 40 },
    ],
  }, { resolveDatum, plainText });
  assert.ok(hmSvg.includes('<svg') && hmSvg.includes('R1') && hmSvg.includes('40'));

  const gbSvg = charts.renderChartSvg({
    type: 'grouped-bar',
    title: 'Grouped Parity',
    data: [
      { label: 'Q1', values: [{ series: 'S1', value: 12 }, { series: 'S2', value: 18 }] },
      { label: 'Q2', values: [{ series: 'S1', value: 24 }, { series: 'S2', value: 15 }] },
    ],
  }, { resolveDatum, plainText });
  assert.ok(gbSvg.includes('<svg') && gbSvg.includes('Q1') && gbSvg.includes('24'));

  const gbHorizSvg = charts.renderChartSvg({
    type: 'grouped-bar',
    orientation: 'horizontal',
    title: 'Grouped Horiz Parity',
    data: [
      { label: 'Q1', values: [{ series: 'S1', value: 12 }, { series: 'S2', value: 18 }] },
      { label: 'Q2', values: [{ series: 'S1', value: 24 }, { series: 'S2', value: 15 }] },
    ],
  }, { resolveDatum, plainText });
  assert.ok(gbHorizSvg.includes('<svg') && gbHorizSvg.includes('Q2') && gbHorizSvg.includes('18'));

  const sbSvg = charts.renderChartSvg({
    type: 'stacked-bar',
    title: 'Stacked Parity',
    data: [
      { label: 'G1', segments: [{ label: 'A', value: 30 }, { label: 'B', value: 70 }] },
      { label: 'G2', segments: [{ label: 'A', value: 55 }, { label: 'B', value: 45 }] },
    ],
  }, { resolveDatum, plainText });
  assert.ok(sbSvg.includes('<svg') && sbSvg.includes('G1') && sbSvg.includes('100'));

  const stripSvg = charts.renderChartSvg({
    type: 'strip',
    title: 'Strip Parity',
    data: [
      { label: 'Grp1', value: 12 },
      { label: 'Grp1', value: 18 },
      { label: 'Grp2', value: 22 },
      { label: 'Grp2', value: 28 },
    ],
  }, { resolveDatum, plainText });
  assert.ok(stripSvg.includes('<svg') && stripSvg.includes('Grp1'));

  const smSvg = charts.renderChartSvg({
    type: 'small-multiple-line',
    title: 'Small Multiple Parity',
    data: [
      { label: 'A', points: [{ label: 'M1', value: 10 }, { label: 'M2', value: 20 }] },
      { label: 'B', points: [{ label: 'M1', value: 15 }, { label: 'M2', value: 12 }] },
    ],
  }, { resolveDatum, plainText });
  assert.ok(smSvg.includes('<svg') && smSvg.includes('polyline'));
});

test('quanti-box normalize registers repaired_from audit_layer.artifacts natively in a single atomic ledger register --json-stdin call without post-batch re-stamp backdoor', async () => {
  const { getFactCheckStats, invokeFactCheck, resetFactCheckStats } = await import('./lib/fact-check-client.mjs');
  const tmp = makeTempDir('quanti-repaired-native-');
  const origForce = process.env.PLANNERS_FORCE_CLI;
  try {
    delete process.env.PLANNERS_FORCE_CLI;
    fs.mkdirSync(path.join(tmp, 'raw'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'work'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'raw', 'dirty.tsv'), 'id\tbrand\trev\n1\tA\t100\nid\tbrand\trev\n2\tB\t200\n', 'utf8');
    fs.writeFileSync(path.join(tmp, 'work', 'clean.tsv'), 'id\tbrand\trev\n1\tA\t100\n2\tB\t200\n', 'utf8');
    fs.writeFileSync(path.join(tmp, 'work', 'repair.py'), '#!/usr/bin/env python3\nprint("dedup stitched header")\n', 'utf8');
    const logPath = path.join(tmp, 'work', 'repair-log.md');
    fs.writeFileSync(logPath, '# Repair Log\n\n- Removed duplicate stitched header at line 3.\n', 'utf8');

    const cfgPath = path.join(tmp, 'inputs-config.json');
    fs.writeFileSync(cfgPath, JSON.stringify([
      {
        source_id: 'src-repaired',
        path: path.join(tmp, 'work', 'clean.tsv'),
        table_id: 'observations',
        kind: 'workbook',
        provenance: 'source',
        coverage: 'full',
        repaired_from: {
          path: path.join(tmp, 'raw', 'dirty.tsv'),
          script: path.join(tmp, 'work', 'repair.py'),
          log: logPath,
          summary: '去重拼接表头',
        },
      },
    ], null, 2), 'utf8');

    const outDir = path.join(tmp, 'run-esm');
    const siPath = path.join(outDir, 'source-index.json');
    resetFactCheckStats();
    const res = await runQuantiCli([
      'normalize',
      '--inputs-config', cfgPath,
      '--output', path.join(outDir, 'analysis-dataset.jsonl'),
      '--manifest', path.join(outDir, 'dataset-manifest.json'),
      '--source-index', siPath,
    ]);
    assert.equal(res.code, 0, `repaired_from normalize failed: ${res.stderr}\n${res.stdout}`);
    const stats = getFactCheckStats();
    assert.deepEqual(
      stats,
      { esm: 2, cli: 0 },
      `repaired_from normalize must invoke fact-check exactly twice (init + atomic register --json-stdin --stamp) with zero post-batch overwrite/re-stamp, got ${JSON.stringify(stats)}`,
    );

    const valClean = await invokeFactCheck(['ledger', 'validate', siPath, '--strict-files']);
    assert.equal(valClean.status, 0, `fact-check validate failed on native repaired_from entry: ${valClean.stdout}`);

    const siDoc = JSON.parse(fs.readFileSync(siPath, 'utf8'));
    assert.equal(siDoc.contract_version, 'source-index/4.0.0');
    assert.equal(siDoc.sources[0].audit_layer.artifacts.length, 3);
    assert.equal(siDoc.sources[0].audit_layer.artifacts.find((a) => a.role === 'repair_log')?.non_empty, true);

    fs.appendFileSync(logPath, '\n- tampered\n', 'utf8');
    const valTampered = await invokeFactCheck(['ledger', 'validate', siPath, '--strict-files']);
    assert.notEqual(valTampered.status, 0, 'fact-check validate --strict-files must reject tampered repair-log.md');
    assert.ok(valTampered.json?.errors?.some((e) => e.code === 'artifact_hash_mismatch'));
  } finally {
    if (origForce === undefined) delete process.env.PLANNERS_FORCE_CLI;
    else process.env.PLANNERS_FORCE_CLI = origForce;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
