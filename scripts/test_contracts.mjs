#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-contract-test-'));
const fixture = (n) => path.join(root, 'evals/fixtures', n);
const run = (script, args, expected = 0) => {
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', script), ...args], { encoding: 'utf8' });
  if (r.status !== expected) {
    process.stderr.write(r.stdout + r.stderr);
    throw new Error(`${script} returned ${r.status}; expected ${expected}`);
  }
};

try {
  const runDir = path.join(temp, 'run');
  fs.mkdirSync(runDir);
  const profile = {
    schema_version: '2.0',
    input: 'fixture',
    snapshot: { sha256: '45ab40f19e9058a7a00ba0cd4f8571db6bd02b7ca349d83c0cf481031cc1943d', bytes: 0 },
    row_count: 8,
    column_count: 2,
    columns: [{ name: 'channel', non_null: 8, missing: 0, inferred_type: 'string' }],
  };
  fs.writeFileSync(path.join(runDir, 'data-profile.json'), JSON.stringify(profile));
  fs.copyFileSync(fixture('smoke-plan.json'), path.join(runDir, 'plan.json'));
  run('quanti.mjs', ['check', runDir, '--stage', 'design']);

  // Upgraded plan.schema.json accepts optional analysis_angles & causal_diagnostics while keeping legacy primary_method/secondary_methods
  const v31Plan = JSON.parse(fs.readFileSync(fixture('smoke-plan.json'), 'utf8'));
  v31Plan.analysis_angles = ['规模与构成对比', '异常敏感性检验'];
  v31Plan.causal_design = 'ab-test';
  v31Plan.causal_diagnostics = {
    required_checks: ['srm', 'window'],
    result_ids: ['srm-p-value'],
    verified: true,
    summary: 'SRM p=0.64 通过',
  };
  fs.writeFileSync(path.join(runDir, 'plan.json'), JSON.stringify(v31Plan, null, 2));
  run('quanti.mjs', ['check', runDir, '--stage', 'design']);

  // Invalid causal_diagnostics extra property rejected
  const badPlan = JSON.parse(JSON.stringify(v31Plan));
  badPlan.causal_diagnostics.bogus_field = 123;
  fs.writeFileSync(path.join(runDir, 'plan.json'), JSON.stringify(badPlan, null, 2));
  run('quanti.mjs', ['check', runDir, '--stage', 'design'], 1);

  fs.rmSync(path.join(runDir, 'plan.json'));
  run('quanti.mjs', ['check', runDir, '--stage', 'design'], 1);

  // --- Static Deprecation Sweep & Thin-Compass Structure Check (v3.1 #02) ---
  const assert = (cond, msg) => {
    if (!cond) throw new Error(`Deprecation/structure contract failed: ${msg}`);
  };

  // 1. Retired directories & fragmented legacy files must not exist
  const retiredPaths = [
    'playbooks',
    'methods',
    'references/survey-quality-gate.md',
    'references/domain-packs/xhs-commercial.md',
    'references/domain-packs/content-journey.md',
    'stages',
  ];
  for (const rel of retiredPaths) {
    assert(!fs.existsSync(path.join(root, rel)), `retired path must be deleted: ${rel}`);
  }

  // 2. Thin compass, 3 on-demand trap cards, ADR-0004, and all 9 verified operators must exist
  const requiredAssets = [
    'references/analytical-compass.md',
    'references/stages.md',
    'references/domain-packs/social-commercial.md',
    'references/domain-packs/survey-tracking.md',
    'references/domain-packs/coding-and-clustering.md',
    'references/stats-templates/README.md',
    'references/stats-templates/_stats_common.py',
    'docs/adr/0004-thin-compass-thick-compute-and-behavioral-gates.md',
  ];
  const operators = [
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
  for (const rel of [...requiredAssets, ...operators.map((op) => `references/stats-templates/${op}`)]) {
    assert(fs.existsSync(path.join(root, rel)), `required asset missing: ${rel}`);
  }

  // 3. Analytical compass must map all 9 verified operators
  const compassText = fs.readFileSync(path.join(root, 'references/analytical-compass.md'), 'utf8');
  for (const op of operators) {
    assert(compassText.includes(op), `references/analytical-compass.md must reference verified operator: ${op}`);
  }

  // 4. SKILL.md stays concise (65..88 lines) and points to thin compass, 9-operator hub, stages, and all 3 trap cards
  const skillText = fs.readFileSync(path.join(root, 'SKILL.md'), 'utf8');
  const skillLines = skillText.trimEnd().split('\n').length;
  assert(skillLines >= 65 && skillLines <= 88, `SKILL.md must stay crisp (65..88 lines), got ${skillLines}`);
  for (const ptr of [
    '分析罗盘（Analytical Compass）',
    'references/analytical-compass.md',
    'references/stats-templates/README.md',
    'references/stages.md',
    'references/domain-packs/social-commercial.md',
    'references/domain-packs/survey-tracking.md',
    'references/domain-packs/coding-and-clustering.md',
  ]) {
    assert(skillText.includes(ptr), `SKILL.md must reference ${ptr}`);
  }

  // 5. Active docs & eval specs must have zero stale pointers to retired playbooks/registries/cards/CP0/07-SkillLab
  const stalePatterns = [
    /playbooks\//,
    /method-registry/,
    /decision-recipe-registry/,
    /experience-registry/,
    /survey-quality-gate\.md/,
    /xhs-commercial\.md/,
    /content-journey\.md/,
    /07-SkillLab/,
    /\bCP0\b/,
  ];
  const activeDocs = [
    'SKILL.md',
    'README.md',
    'references/stages.md',
    'references/analytical-compass.md',
    'references/relation-discovery.md',
    'references/evidence-and-causality.md',
    'references/chart-selection.md',
    'references/judgment-synthesis.md',
    'references/stats-templates/README.md',
    'references/domain-packs/social-commercial.md',
    'references/domain-packs/survey-tracking.md',
    'references/domain-packs/coding-and-clustering.md',
    'docs/adr/0004-thin-compass-thick-compute-and-behavioral-gates.md',
    'evals/evals.json',
    'evals/real-data-tests.json',
    'evals/runner-prompts.md',
  ];
  for (const rel of activeDocs) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const pat of stalePatterns) {
      assert(!pat.test(content), `${rel} contains stale retired reference matching ${pat}`);
    }
  }

  // 6. Viability check terminology unified to ok / warning / fatal (zero viable / conditional drift)
  const relDiscText = fs.readFileSync(path.join(root, 'references/relation-discovery.md'), 'utf8');
  assert(!/\bviable\b/i.test(relDiscText), 'references/relation-discovery.md must not use retired "viable" status');
  assert(!/`conditional`/i.test(relDiscText), 'references/relation-discovery.md must not use retired "conditional" viability status');
  for (const status of ['`ok`', '`warning`', '`fatal`']) {
    assert(relDiscText.includes(status), `references/relation-discovery.md must define ${status} viability status`);
  }

  // 7. Trap cards, GLOSSARY, and updated references stay bridged to verified operators and v3.1 behavioral/chart upgrades
  const socialCard = fs.readFileSync(path.join(root, 'references/domain-packs/social-commercial.md'), 'utf8');
  for (const token of ['grouped_comparison.py', 'bootstrap_ci_hypothesis.py', 'distribution_iqr.py', '--cluster-col']) {
    assert(socialCard.includes(token), `social-commercial.md must bridge to ${token}`);
  }
  const surveyCard = fs.readFileSync(path.join(root, 'references/domain-packs/survey-tracking.md'), 'utf8');
  for (const token of ['survey_weighted.py', 'DEFF', 'Kish', 'NPS', '--help']) {
    assert(surveyCard.includes(token), `survey-tracking.md must bridge to ${token}`);
  }
  const codingCard = fs.readFileSync(path.join(root, 'references/domain-packs/coding-and-clustering.md'), 'utf8');
  for (const token of ['classification_enabled: true', 'classification_enabled: false', 'coded_corpus_quant.py', 'Cohen', 'record_id']) {
    assert(codingCard.includes(token), `coding-and-clustering.md must cover ${token}`);
  }
  const chartDoc = fs.readFileSync(path.join(root, 'references/chart-selection.md'), 'utf8');
  assert(chartDoc.includes('scale: "log"') && chartDoc.includes('trendline: true'), 'chart-selection.md must document log scale & scatter trendline clipping');
  const causalDoc = fs.readFileSync(path.join(root, 'references/evidence-and-causality.md'), 'utf8');
  assert(causalDoc.includes('causal_diagnostics'), 'evidence-and-causality.md must document causal_diagnostics evidence gate');
  const glossaryDoc = fs.readFileSync(path.join(root, 'GLOSSARY.md'), 'utf8');
  for (const gTerm of [
    '分析罗盘（Analytical Compass）',
    '确定性统计算子（Verified Compute Operator）',
    '机会校正一致率（Cohen\'s κ）',
    '因果诊断凭证（Causal Diagnostic Evidence）',
  ]) {
    assert(glossaryDoc.includes(gTerm), `GLOSSARY.md must define ${gTerm}`);
  }

  console.log('PASS v3.1 contracts (design stage schema + thin compass + 3 trap cards + 9 operators + ADR-0004 + GLOSSARY + deprecation sweep)');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
