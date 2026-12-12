#!/usr/bin/env node
/**
 * planners-quanti-box 唯一回归验收总入口。
 *
 * 一次顺序执行全部 17 套确定性单元 / 9 套统计算子数学真值 / 契约 / 22 图表 / 瑞士出版视觉与薄原语 / 无头 Chromium 29 图巡检 / 端到端管线 / 行级衍生列回写与验真 / 跨箱混合接力 / 交付后空间批注 / 防内置审阅缝 / 公共模组适配器 / 深度加固 / ESM+Excel+热点性能 / Python 精确统计 / 零依赖种子性质测试。
 *
 * 用法：
 *   node evals/run.mjs
 *   node evals/run.mjs --help
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('用法：node evals/run.mjs\n\n一次运行 planners-quanti-box 全部 17 套回归测试（零外部 npm 依赖）。');
  process.exit(0);
}

const SUITES = [
  { name: 'ingest & compute (dirty data, Excel, viability, dedup, trace, stats templates)', script: 'scripts/test_quanti_ingest_compute.mjs' },
  { name: 'stats operators math ground-truth (9 operators: 5 core + PVM/LMDI/Kitagawa, Gini/HHI/Whale, Kish/NPS, analysis-dataset quant)', script: 'scripts/test_stats_operators_math.mjs' },
  { name: 'compute enriched dataset write-back (QUANTI_DERIVED_OUT left-join, realpathSync guards, collision rules, exploratory_columns, tamper verify)', script: 'scripts/test_quanti_compute_enriched.mjs' },
  { name: 'check & handoff (10->4 collapse, 8 hard gates, MD sync, verified_analysis)', script: 'scripts/test_quanti_check_and_handoff.mjs' },
  { name: 'mixed-method handoff (Quali analysis-dataset / legacy coded-corpus + evidence_id -> Quanti + 3-hop & anti-summary)', script: 'scripts/test_mixed_handoff.mjs' },
  { name: 'post-delivery open-artifact round-trip (Quali + Quanti zero-mutation & report-spec write-back)', script: 'scripts/test_open_artifact_roundtrip.mjs' },
  { name: 'contracts (design stage schema & binding)', script: 'scripts/test_contracts.mjs' },
  { name: '22 charts & editorial shell (all 22 SVGs, guardrails, taste invariants)', script: 'scripts/test_chart_types.mjs' },
  { name: 'Swiss Editorial visual family & thin chart primitives (6 bug classes + deterministic render)', script: 'scripts/test_swiss_editorial_and_primitives.mjs' },
  { name: 'headless Chromium visual-smoke (detectors + 22 baseline + 29 edge-case gallery zero defects)', script: 'scripts/test_visual_smoke_blindspots.mjs' },
  { name: 'report pipeline & offline HTML contract', script: 'scripts/test_report_pipeline.mjs' },
  { name: 'no embedded review bridge or static sign-off form', script: 'scripts/test_no_review_surface.mjs' },
  { name: 'planners-modules read-only adapter', script: 'scripts/lib/planners-modules.test.mjs' },
  { name: 'quanti hardening (CSV/numeric/TZ/schema/record_id, anti-fake-stamp, HTML SHA-256 gate, raw_meta & 3.0.0)', script: 'scripts/test_quanti_hardening.mjs' },
  { name: 'fact-check ESM/CLI parity, Excel on-demand 1-based header-row & chart perf', script: 'scripts/test_fact_check_esm_and_excel.mjs' },
  { name: 'Python stats templates (_common exact Student-t CDF & constant-column robust VIF)', script: 'scripts/test_stats_templates.py', runner: process.env.QUANTI_PYTHON || 'python3' },
  { name: 'quanti property tests (Classes 10-17: CSV, numeric/TZ, Python t/VIF, assembly/HTML tamper, raw_meta, charts, gates, enriched compute)', script: 'scripts/test_quanti_properties.mjs' },
];

let failed = 0;
const startedAt = Date.now();

for (const [idx, suite] of SUITES.entries()) {
  const fullPath = path.join(ROOT, suite.script);
  const label = `[${idx + 1}/${SUITES.length}] ${suite.name}`;
  process.stdout.write(`=== ${label} (${suite.script}) ===\n`);
  const bin = suite.runner || process.execPath;
  const res = spawnSync(bin, [fullPath], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  if (res.status !== 0) {
    failed += 1;
    process.stderr.write(`FAIL ${label} (exit ${res.status})\n\n`);
  } else {
    process.stdout.write(`OK ${label}\n\n`);
  }
}

const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
if (failed > 0) {
  console.error(`FAIL planners-quanti-box evals: ${failed}/${SUITES.length} suite(s) failed (${elapsedSec}s)`);
  process.exit(1);
}
console.log(`PASS planners-quanti-box evals: all ${SUITES.length}/${SUITES.length} suites green (${elapsedSec}s)`);
