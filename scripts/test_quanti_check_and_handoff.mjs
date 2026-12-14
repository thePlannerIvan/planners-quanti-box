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

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function makeProfile(overrides = {}) {
  return {
    schema_version: '2.0',
    input: 'fixture.csv',
    snapshot: { sha256: 'a'.repeat(64), bytes: 128 },
    row_count: 8,
    column_count: 3,
    columns: [
      { name: 'channel', non_null: 8, missing: 0, inferred_type: 'string' },
      { name: 'notes', non_null: 8, missing: 0, inferred_type: 'number' },
      { name: 'engagement', non_null: 8, missing: 0, inferred_type: 'number' },
    ],
    viability: {
      status: 'ok',
      zero_variance_columns: [],
      single_value_columns: [],
      mixed_scale_columns: [],
      findings: [],
      data_needed: [],
    },
    ...overrides,
  };
}

function makePlan(overrides = {}) {
  return {
    schema_version: '1.0',
    context_id: 'channel-audit',
    tier: 'quick',
    decision_question: '当前渠道规模与月度波动是否足以支持渠道优劣排名？',
    decision_context: {
      known: ['拥有两个渠道四个自然月的月度汇总记录'],
      unknown: ['缺少单篇内容曝光与投放成本明细'],
    },
    primary_method: 'descriptive-comparative',
    secondary_methods: [],
    classification_enabled: false,
    viability: {
      status: 'ok',
      fatal_override_approved: false,
      fork_scope: null,
    },
    dedup_policy: {
      entity_key: null,
      policy: 'none',
    },
    metric_contracts: [
      {
        contract_id: 'channel-volume',
        observation_unit: '渠道×月',
        definition: '按渠道求和笔记数',
        denominator: null,
        allowed_uses: ['样本规模描述'],
        forbidden_uses: ['渠道效果排名', '因果归因'],
      },
      {
        contract_id: 'channel-share',
        observation_unit: '渠道×月',
        definition: '渠道笔记数 / 总笔记数',
        denominator: '总笔记数',
        allowed_uses: ['样本构成描述'],
        forbidden_uses: ['市场份额外推'],
      },
      {
        contract_id: 'monthly-engagement',
        observation_unit: '渠道×月',
        definition: '月度互动量',
        denominator: null,
        allowed_uses: ['异常波动敏感性检查'],
        forbidden_uses: ['效果排名', '因果归因'],
      },
    ],
    planned_views: [
      {
        view_id: 'channel-scale-view',
        relation: '渠道维度与累计笔记规模的对比关系',
        status: 'keep',
        omission_reason: null,
      },
      {
        view_id: 'channel-sensitivity-view',
        relation: 'B 渠道逐月互动波动与异常单点关系',
        status: 'keep',
        omission_reason: null,
      },
      {
        view_id: 'dropped-roi-view',
        relation: '渠道花费与成交转化效率关系',
        status: 'rejected',
        omission_reason: '原始表无花费与成交字段',
      },
    ],
    confirmation_scope: '用户确认仅执行规模与异常敏感性描述，不输出渠道效果排名与因果归因。',
    ...overrides,
  };
}

test('Slice 1: obsolete scaffolding schemas and legacy scripts retired, check/render/visual-smoke --help exit 0, and Gate 1 blocks unapproved fatal viability bypass', async () => {
  // 1. Obsolete schemas & legacy standalone scripts must be deleted; new plan.schema.json & visual-smoke-core.mjs & evals/build_chart_gallery.mjs must exist
  const contractsDir = path.join(ROOT, 'contracts');
  for (const retired of [
    'relation-map.schema.json',
    'analytical-views.schema.json',
    'findings-ledger.schema.json',
    'judgment-ledger.schema.json',
    'execution-brief.schema.json',
  ]) {
    assert.equal(fs.existsSync(path.join(contractsDir, retired)), false, `retired schema still exists: ${retired}`);
  }
  assert.equal(fs.existsSync(path.join(contractsDir, 'plan.schema.json')), true, 'plan.schema.json must exist');

  for (const retiredScript of [
    'scripts/inspect_data.mjs',
    'scripts/normalize_data.mjs',
    'scripts/render_report.mjs',
    'scripts/validate_run.mjs',
    'scripts/visual_smoke.mjs',
    'scripts/build_chart_gallery.mjs',
  ]) {
    assert.equal(fs.existsSync(path.join(ROOT, retiredScript)), false, `retired script still exists: ${retiredScript}`);
  }
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts', 'lib', 'visual-smoke-core.mjs')), true, 'scripts/lib/visual-smoke-core.mjs must exist');
  assert.equal(fs.existsSync(path.join(ROOT, 'evals', 'build_chart_gallery.mjs')), true, 'evals/build_chart_gallery.mjs must exist');

  // 2. CLI --help exits 0 and rejects unknown flags with code 2 (keep real subprocess smoke check on --help & bogus flag)
  const cliHelp = runQuantiSubprocess(['--help']);
  assert.equal(cliHelp.status, 0, `--help subprocess failed: ${cliHelp.stderr}`);
  assert.match(cliHelp.stdout, /用法|Usage/i);
  assert.equal(runQuantiSubprocess(['check', '--bogus-flag-xyz', '.']).status, 2);
  for (const argv of [['--help'], ['inspect', '--help'], ['normalize', '--help'], ['compute', '--help'], ['check', '--help'], ['render', '--help'], ['visual-smoke', '--help']]) {
    const res = await runQuanti(argv);
    assert.equal(res.status, 0, `${argv.join(' ')} failed: ${res.stderr}`);
    assert.match(res.stdout, /用法|Usage/i);
  }
  assert.equal((await runQuanti(['check', '--bogus-flag-xyz', '.'])).status, 2);
  assert.equal((await runQuanti(['render', '--bogus-flag-xyz', '.'])).status, 2);

  // 3. Design stage & Gate 1 (fatal viability bypass blocking)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-s1-'));
  try {
    const runDir = path.join(tmp, 'run');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, 'data-profile.json'), JSON.stringify(makeProfile(), null, 2));

    // Missing plan.json rejected
    assert.equal((await runQuanti(['check', runDir, '--stage', 'design'])).status, 1);

    // Valid design stage passes
    fs.writeFileSync(path.join(runDir, 'plan.json'), JSON.stringify(makePlan(), null, 2));
    const okRes = await runQuanti(['check', runDir, '--stage', 'design']);
    assert.equal(okRes.status, 0, `valid design stage failed:\n${okRes.stdout}\n${okRes.stderr}`);

    // Fatal viability in plan.json without fatal_override_approved=true + fork_scope -> HARD FAIL
    const fatalPlan = makePlan({
      viability: { status: 'fatal', fatal_override_approved: false, fork_scope: null },
    });
    fs.writeFileSync(path.join(runDir, 'plan.json'), JSON.stringify(fatalPlan, null, 2));
    const fatalRes1 = await runQuanti(['check', runDir, '--stage', 'design']);
    assert.equal(fatalRes1.status, 1);
    assert.match(fatalRes1.stdout + fatalRes1.stderr, /fatal/i);

    // Approved=true but empty fork_scope -> STILL HARD FAIL
    const fatalNoFork = makePlan({
      viability: { status: 'fatal', fatal_override_approved: true, fork_scope: '   ' },
    });
    fs.writeFileSync(path.join(runDir, 'plan.json'), JSON.stringify(fatalNoFork, null, 2));
    assert.equal((await runQuanti(['check', runDir, '--stage', 'design'])).status, 1);

    // Profile says fatal while plan tries to silently downgrade to ok -> HARD FAIL
    const fatalProfile = makeProfile({
      viability: {
        status: 'fatal',
        zero_variance_columns: ['engagement'],
        single_value_columns: [],
        mixed_scale_columns: [],
        findings: [{ code: 'zero_variance_outcome', severity: 'fatal', column: 'engagement', message: 'all zero' }],
        data_needed: ['补充非零互动数据'],
      },
    });
    fs.writeFileSync(path.join(runDir, 'data-profile.json'), JSON.stringify(fatalProfile, null, 2));
    fs.writeFileSync(path.join(runDir, 'plan.json'), JSON.stringify(makePlan(), null, 2));
    const downgradeRes = await runQuanti(['check', runDir, '--stage', 'design']);
    assert.equal(downgradeRes.status, 1);
    assert.match(downgradeRes.stdout + downgradeRes.stderr, /fatal/i);

    // Explicit fatal_override_approved=true AND non-empty fork_scope -> PASSES design stage
    const approvedForkPlan = makePlan({
      viability: {
        status: 'fatal',
        fatal_override_approved: true,
        fork_scope: '用户确认放弃效果对比，改为独立探索性文本概览分叉任务',
      },
    });
    fs.writeFileSync(path.join(runDir, 'plan.json'), JSON.stringify(approvedForkPlan, null, 2));
    const forkOk = await runQuanti(['check', runDir, '--stage', 'design']);
    assert.equal(forkOk.status, 0, `approved fatal fork should pass:\n${forkOk.stdout}\n${forkOk.stderr}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function makeResults(planSha, snapshotSha = 'a'.repeat(64), manifestSha = null, extraResults = {}) {
  return {
    schema_version: '3.1',
    input: {
      data_snapshot_sha256: snapshotSha,
      plan_sha256: planSha,
      dataset_manifest_sha256: manifestSha,
      transformation_version: 'test-v1',
    },
    results: {
      'a-notes': { contract_id: 'channel-volume', kind: 'scalar', value: 95 },
      'b-notes': { contract_id: 'channel-volume', kind: 'scalar', value: 18 },
      'total-notes': { contract_id: 'channel-volume', kind: 'scalar', value: 113 },
      'b-share': { contract_id: 'channel-share', kind: 'scalar', value: 0.1593 },
      'b-jan': { contract_id: 'monthly-engagement', kind: 'scalar', value: 720 },
      'b-feb': { contract_id: 'monthly-engagement', kind: 'scalar', value: 610 },
      'b-mar': { contract_id: 'monthly-engagement', kind: 'scalar', value: 1500 },
      'b-apr': { contract_id: 'monthly-engagement', kind: 'scalar', value: 760 },
      'channel-scale-series': {
        contract_id: 'channel-volume',
        kind: 'series',
        value: [
          { label: 'A', value: 95, highlight: true },
          { label: 'B', value: 18 },
        ],
      },
      'channel-sensitivity-series': {
        contract_id: 'monthly-engagement',
        kind: 'series',
        value: [
          { label: '1月', value: 720 },
          { label: '2月', value: 610 },
          { label: '3月', value: 1500, highlight: true },
          { label: '4月', value: 760 },
        ],
      },
      ...extraResults,
    },
  };
}

function makeReportSpec(overrides = {}) {
  return {
    schema_version: '3.1',
    context_id: 'channel-audit',
    title: '渠道表现快速审计',
    subtitle: '单源双格式测试样例。',
    tier: 'quick',
    confirmation_scope: '用户确认仅执行规模与异常敏感性描述，不输出渠道效果排名与因果归因。',
    meta: { '数据来源': '测试数据 · 渠道月度汇总', '时间窗口': '2026年1–4月' },
    metrics: {
      'a-notes': { result_id: 'a-notes', unit: '篇', digits: 0, format: 'number' },
      'b-notes': { result_id: 'b-notes', unit: '篇', digits: 0, format: 'number' },
      'total-notes': { result_id: 'total-notes', unit: '篇', digits: 0, format: 'number' },
      'b-share': { result_id: 'b-share', format: 'percent', input_scale: 'fraction', digits: 1 },
      'b-mar': { result_id: 'b-mar', digits: 0, format: 'number' },
    },
    facts: [
      {
        fact_id: 'scale-fact',
        type: 'fact',
        robustness_status: 'verified',
        title: 'A 渠道承担主要内容规模',
        text: '2026年1–4月期间，A 渠道累计 {{metric:a-notes}}，B 渠道累计 {{metric:b-notes}}，B 渠道占总样本 {{metric:b-share}}。',
        result_refs: ['a-notes', 'b-notes', 'total-notes', 'b-share', 'channel-scale-series'],
        source: '渠道月度汇总表',
        limitations: ['规模差异不等于单篇投放效率'],
      },
      {
        fact_id: 'sensitivity-fact',
        type: 'interpretation',
        robustness_status: 'conditional',
        title: 'B 渠道均值对 3 月单点高度敏感',
        text: 'B 渠道 3 月互动达到 {{metric:b-mar}}，显著高于相邻月份，按第 2 轮核查仍属单月异常值，不证明渠道结构变化。',
        result_refs: ['b-jan', 'b-feb', 'b-mar', 'b-apr', 'channel-sensitivity-series'],
        source: '渠道月度汇总表（B 渠道）',
        limitations: ['仅有四个月度点，无法判断 3 月是否可持续'],
      },
    ],
    judgments: [
      {
        judgment_id: 'scale-judgment',
        title: 'A 渠道承担样本主要内容规模，但规模差异本身不能说明渠道效果更优',
        fact_refs: ['scale-fact'],
        result_refs: ['a-notes', 'b-notes', 'b-share'],
        interpretation: 'A 渠道内容分母明显更大，规模与效率必须分开解读。',
        decision_change: '停止按内容总量或简单均值做渠道优劣排序。',
        counterevidence: ['缺少单篇曝光与成本分母，无法排除高投入驱动高规模。'],
        limitation: '仅反映样本内发帖量构成，不可外推全平台份额。',
        claim_status: 'verified',
        action_status: 'no-action',
      },
      {
        judgment_id: 'sensitivity-judgment',
        title: 'B 渠道高互动集中在 3 月单点，现有均值不足以支持渠道优劣排名',
        fact_refs: ['sensitivity-fact'],
        result_refs: ['b-mar', 'channel-sensitivity-series'],
        interpretation: 'B 渠道均值受 3 月峰值 {{metric:b-mar}} 拉动，Top 3 样本外其余月份表现平稳。',
        decision_change: '暂缓渠道预算重分配，待补齐笔记级分布与中位数后再复评。',
        counterevidence: ['若 3 月存在大型促销活动，剔除活动期后 B 渠道优势可能消失。'],
        limitation: '仅有月度聚合数据，无法做因果归因或稳健中位数检验。',
        claim_status: 'conditional',
        action_status: 'data-needed',
        action: '补充单篇笔记级互动明细，并在包含与排除 3 月两种口径下复算 P50 与 IQR。',
      },
    ],
    hero: {
      judgment_id: 'sensitivity-judgment',
      eyebrow: 'DECISION REPORT',
      // Intentionally omit headline, action_status, action, limitation to verify auto-derivation!
      answer: 'A 渠道承担主要内容规模（{{metric:a-notes}}），B 渠道高均值受 3 月异常峰值（{{metric:b-mar}}）拉动，当前数据不足以支持渠道优劣排名。',
      evidence: [
        'A 渠道 {{metric:a-notes}}，B 渠道 {{metric:b-notes}}（占比 {{metric:b-share}}）。',
        'B 渠道 3 月互动 {{metric:b-mar}}，显著偏离相邻月份。',
      ],
      kpis: [
        { label: 'A 渠道笔记数', metric: 'a-notes', note: '1–4月合计' },
        { label: 'B 渠道份额', metric: 'b-share', note: '{{metric:b-notes}} / {{metric:total-notes}}' },
        { label: 'B 渠道 3 月峰值', metric: 'b-mar', note: '单月异常高点' },
      ],
      conclusions: [
        { judgment_id: 'scale-judgment', summary: '规模与效率分开看。', target: 'scale' },
        { judgment_id: 'sensitivity-judgment', summary: '均值对单点敏感。', target: 'sensitivity' },
      ],
    },
    sections: [
      {
        id: 'scale',
        judgment_id: 'scale-judgment',
        nav: '规模构成',
        // Intentionally omit title & fact_refs to test auto-derivation from judgment!
        lede: '先核对分母与样本构成，再讨论效率对比。',
        charts: [
          {
            view_id: 'channel-scale-view',
            type: 'bar',
            kicker: 'VOLUME',
            title: 'A 渠道累计笔记量高于 B 渠道',
            subtitle: '2026年1–4月合计',
            reading_guide: {
              focus: '先看 A 渠道高亮柱长。',
              comparison: '在同一横轴上对比 A 与 B 的累计篇数。',
              signal: 'A 柱长远超 B，表明当前样本主要由 A 渠道构成。',
            },
            result_refs: ['a-notes', 'b-notes'],
            data_ref: 'channel-scale-series',
            source: '渠道月度汇总表',
            denominator: '两个渠道四个月度记录',
            note: '按渠道求和笔记数。',
          },
        ],
        table: {
          title: '渠道规模核心指标对照',
          columns: ['渠道', '累计笔记数', '样本占比'],
          rows: [
            ['A 渠道', { metric: 'a-notes' }, '主体样本'],
            ['B 渠道', { metric: 'b-notes' }, { metric: 'b-share' }],
          ],
          note: '不含未曝光草稿。',
        },
      },
      {
        id: 'sensitivity',
        judgment_id: 'sensitivity-judgment',
        nav: '异常敏感性',
        lede: '检查均值是否被单月峰值主导。',
        charts: [
          {
            view_id: 'channel-sensitivity-view',
            type: 'line',
            kicker: 'SENSITIVITY',
            title: 'B 渠道 3 月单点偏离相邻月份',
            reading_guide: {
              focus: '先看 3 月高亮点位置。',
              comparison: '比较 3 月与 1 月、2 月及 4 月的纵轴高度。',
              signal: '仅 3 月显著抬升，说明均值对单点高度敏感。',
            },
            result_refs: ['b-jan', 'b-feb', 'b-mar', 'b-apr'],
            data_ref: 'channel-sensitivity-series',
            source: '渠道月度汇总表',
            denominator: 'B 渠道四个月度记录',
            note: '仅描述波动，不证明原因。',
          },
        ],
      },
    ],
    methodology: [
      {
        title: '数据口径与计算方法',
        content: ['笔记数按渠道求和，互动量按月度记录原值对比。', '不以观察汇总替代单篇分布与因果识别。'],
      },
    ],
    next_steps: ['补充单篇笔记级互动明细并复算稳健中位数。'],
    ...overrides,
  };
}

async function runComputeFixture(runDir, extraResults = {}) {
  const workDir = path.join(runDir, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  const scriptPath = path.join(workDir, 'fixture-compute.mjs');
  const payload = {
    schema_version: '3.1',
    input: { transformation_version: 'fixture-v1' },
    results: {
      'a-notes': { contract_id: 'channel-volume', kind: 'scalar', value: 95 },
      'b-notes': { contract_id: 'channel-volume', kind: 'scalar', value: 18 },
      'total-notes': { contract_id: 'channel-volume', kind: 'scalar', value: 113 },
      'b-share': { contract_id: 'channel-share', kind: 'scalar', value: 0.1593 },
      'b-jan': { contract_id: 'monthly-engagement', kind: 'scalar', value: 720 },
      'b-feb': { contract_id: 'monthly-engagement', kind: 'scalar', value: 610 },
      'b-mar': { contract_id: 'monthly-engagement', kind: 'scalar', value: 1500 },
      'b-apr': { contract_id: 'monthly-engagement', kind: 'scalar', value: 760 },
      'channel-scale-series': {
        contract_id: 'channel-volume',
        kind: 'series',
        value: [{ label: 'A', value: 95, highlight: true }, { label: 'B', value: 18 }],
      },
      'channel-sensitivity-series': {
        contract_id: 'monthly-engagement',
        kind: 'series',
        value: [
          { label: '1月', value: 720 },
          { label: '2月', value: 610 },
          { label: '3月', value: 1500, highlight: true },
          { label: '4月', value: 760 },
        ],
      },
      ...extraResults,
    },
  };
  fs.writeFileSync(
    scriptPath,
    `import fs from 'node:fs';\nfs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify(${JSON.stringify(payload)}, null, 2));\n`,
    'utf8',
  );
  const comp = await runQuanti(['compute', '--script', scriptPath, '--run-dir', runDir]);
  assert.equal(comp.status, 0, `runComputeFixture failed:\n${comp.stdout}\n${comp.stderr}`);
  return scriptPath;
}

function setupQuickRun(runDir, { profileOverrides, planOverrides, specOverrides, mutateSpec, extraResults } = {}) {
  fs.mkdirSync(runDir, { recursive: true });
  const profile = makeProfile(profileOverrides);
  const plan = makePlan(planOverrides);
  const planText = JSON.stringify(plan, null, 2);
  const results = makeResults(sha256(planText), profile.snapshot.sha256, null, extraResults);
  const spec = makeReportSpec(specOverrides);
  if (mutateSpec) mutateSpec(spec);
  fs.writeFileSync(path.join(runDir, 'data-profile.json'), JSON.stringify(profile, null, 2));
  fs.writeFileSync(path.join(runDir, 'plan.json'), planText);
  fs.writeFileSync(path.join(runDir, 'analysis-results.json'), JSON.stringify(results, null, 2));
  fs.writeFileSync(path.join(runDir, 'report-spec.json'), JSON.stringify(spec, null, 2));
  return { profile, plan, results, spec };
}

test('Slice 2A: Gate 2 blocks provenance=unverified_summary active inputs and invalid source-index, while permitting excluded unverified_summary', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-s2a-'));
  try {
    const csvPath = path.join(tmp, 'raw.csv');
    const summaryCsv = path.join(tmp, 'summary_notes.csv');
    fs.writeFileSync(csvPath, 'note_id,channel,notes,engagement\nn1,A,95,720\nn2,B,18,1500\n', 'utf8');
    fs.writeFileSync(summaryCsv, 'note_id,channel,notes,engagement\ns1,A,999,9999\n', 'utf8');

    // Case 1: Standard run with an active provenance=unverified_summary source -> MUST BE HARD-BLOCKED
    const badDir = path.join(tmp, 'bad-summary');
    fs.mkdirSync(badDir, { recursive: true });
    assert.equal((await runQuanti(['inspect', summaryCsv, '--output', path.join(badDir, 'data-profile.json')])).status, 0);
    const badProf = JSON.parse(fs.readFileSync(path.join(badDir, 'data-profile.json'), 'utf8'));
    assert.equal(
      (await runQuanti([
        'normalize', summaryCsv,
        '--output', path.join(badDir, 'normalized-dataset.jsonl'),
        '--manifest', path.join(badDir, 'dataset-manifest.json'),
        '--source-index', path.join(badDir, 'source-index.json'),
        '--source-snapshot', badProf.snapshot.sha256,
        '--provenance', 'unverified_summary',
      ])).status,
      0,
    );
    const stdPlan = makePlan({ tier: 'standard' });
    const stdPlanText = JSON.stringify(stdPlan, null, 2);
    fs.writeFileSync(path.join(badDir, 'plan.json'), stdPlanText);
    await runComputeFixture(badDir);
    fs.writeFileSync(path.join(badDir, 'report-spec.json'), JSON.stringify(makeReportSpec({ tier: 'standard' }), null, 2));

    const sumFail = await runQuanti(['check', badDir, '--stage', 'preflight', '--json']);
    assert.equal(sumFail.status, 1);
    const sumReport = JSON.parse(sumFail.stdout);
    assert.ok(sumReport.errors.some((e) => e.code === 'summary_provenance_forbidden'), `expected summary_provenance_forbidden, got ${JSON.stringify(sumReport.errors)}`);

    // Case 2: Standard run where source input is active and unverified_summary source is coverage=excluded -> MUST PASS
    const goodDir = path.join(tmp, 'good-excl-summary');
    fs.mkdirSync(goodDir, { recursive: true });
    assert.equal((await runQuanti(['inspect', csvPath, '--output', path.join(goodDir, 'data-profile.json')])).status, 0);
    const goodProf = JSON.parse(fs.readFileSync(path.join(goodDir, 'data-profile.json'), 'utf8'));
    const cfgPath = path.join(tmp, 'inputs.json');
    fs.writeFileSync(cfgPath, JSON.stringify([
      { path: csvPath, source_id: 'src-raw', provenance: 'source', coverage: 'full', role: '一手渠道汇总' },
      { path: summaryCsv, source_id: 'src-sum-excl', provenance: 'unverified_summary', coverage: 'excluded', reason: '无原件摘要不得进入分析', impact: '仅作检索线索，不影响计算' },
    ]), 'utf8');
    assert.equal(
      (await runQuanti([
        'normalize', '--inputs-config', cfgPath,
        '--output', path.join(goodDir, 'normalized-dataset.jsonl'),
        '--manifest', path.join(goodDir, 'dataset-manifest.json'),
        '--source-index', path.join(goodDir, 'source-index.json'),
        '--source-snapshot', goodProf.snapshot.sha256,
      ])).status,
      0,
    );
    fs.writeFileSync(path.join(goodDir, 'plan.json'), stdPlanText);
    await runComputeFixture(goodDir);
    fs.writeFileSync(path.join(goodDir, 'report-spec.json'), JSON.stringify(makeReportSpec({ tier: 'standard' }), null, 2));

    const okRes = await runQuanti(['check', goodDir, '--stage', 'preflight']);
    assert.equal(okRes.status, 0, `expected excluded-summary standard run to pass:\n${okRes.stdout}\n${okRes.stderr}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 2B: Gates 3, 4, 5 block series metric overrides, contract-vs-result confusion, unbound raw prose numbers, and omitted keep views', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-s2b-'));
  try {
    // Baseline clean quick run must pass preflight
    const cleanDir = path.join(tmp, 'clean');
    setupQuickRun(cleanDir);
    const baseOk = await runQuanti(['check', cleanDir, '--stage', 'preflight']);
    assert.equal(baseOk.status, 0, `baseline clean quick run failed:\n${baseOk.stdout}\n${baseOk.stderr}`);

    // Gate 3a: Series point scalar metric override (QT10 bug)
    const seriesBugDir = path.join(tmp, 'series-bug');
    setupQuickRun(seriesBugDir, {
      extraResults: {
        'channel-scale-series': {
          contract_id: 'channel-volume',
          kind: 'series',
          value: [{ label: 'A', value: 95, metric: 'a-notes' }, { label: 'B', value: 18 }],
        },
      },
    });
    const r3a = await runQuanti(['check', seriesBugDir, '--stage', 'preflight', '--json']);
    assert.equal(r3a.status, 1);
    assert.ok(JSON.parse(r3a.stdout).errors.some((e) => e.code === 'series_scalar_metric_override'));

    // Gate 3b: Metric contract vs result binding confusion (metrics[].result_id points to contract_id!)
    const confuseDir = path.join(tmp, 'contract-confuse');
    const badSpec3b = makeReportSpec();
    badSpec3b.metrics['a-notes'] = { result_id: 'channel-volume', unit: '篇', digits: 0, format: 'number' };
    setupQuickRun(confuseDir, { specOverrides: badSpec3b });
    const r3b = await runQuanti(['check', confuseDir, '--stage', 'preflight', '--json']);
    assert.equal(r3b.status, 1);
    assert.ok(JSON.parse(r3b.stdout).errors.some((e) => e.code === 'metric_contract_result_confusion'));

    // Gate 4: Unbound raw prose numbers in facts[].text, judgments[], hero.answer, hero.conclusions[].summary, sections[].lede, sections[].table.rows (string cells), next_steps[], and hero.kpis
    const rawProseCases = [
      ['facts[0].text', (s) => { s.facts[0].text = 'A 渠道累计 95 篇，B 渠道累计 18 篇。'; }],
      ['judgments[0].interpretation', (s) => { s.judgments[0].interpretation = 'A 渠道领先 77 篇，占比高达 84.1%。'; }],
      ['hero.answer', (s) => { s.hero.answer = 'A 渠道共有 95 篇，B 渠道 3 月互动 1500。'; }],
      ['hero.conclusions[0].summary', (s) => { s.hero.conclusions[0].summary = 'A 渠道领先 77 篇，规模与效率分开看。'; }],
      ['sections[0].lede', (s) => { s.sections[0].lede = '本节对比 113 篇样本分布。'; }],
      ['sections[0].table.rows string cell', (s) => { s.sections[0].table.rows[0][2] = '占全部样本 84.1%（95篇）'; }],
      ['next_steps[0]', (s) => { s.next_steps[0] = '补充至少 500 条单篇笔记明细并复算稳健中位数。'; }],
      ['hero.kpis raw numeric value', (s) => { s.hero.kpis[0] = { label: 'A 笔记', value: 95, note: '无绑定' }; }],
    ];
    for (const [label, mutate] of rawProseCases) {
      const d = path.join(tmp, `raw-${label.replace(/[^a-z0-9]/gi, '_')}`);
      const s = makeReportSpec();
      mutate(s);
      setupQuickRun(d, { specOverrides: s });
      const r = await runQuanti(['check', d, '--stage', 'preflight', '--json']);
      assert.equal(r.status, 1, `expected unbound raw prose number in ${label} to fail`);
      const parsed = JSON.parse(r.stdout);
      assert.ok(
        parsed.errors.some((e) => e.code === 'unbound_prose_number' || e.code === 'kpi_unbound_value'),
        `expected unbound_prose_number for ${label}, got ${JSON.stringify(parsed.errors)}`,
      );
    }

    // Calendar date ranges (e.g. 2026年6月9日至30日) in next_steps must remain cleanly exempted
    const dateRangeDir = path.join(tmp, 'date-range-ok');
    const dateRangeSpec = makeReportSpec();
    dateRangeSpec.next_steps = ['补采 2026年6月9日至30日与 7月1日-15日 样本明细后复算。'];
    setupQuickRun(dateRangeDir, { specOverrides: dateRangeSpec });
    const rDateOk = await runQuanti(['check', dateRangeDir, '--stage', 'preflight']);
    assert.equal(rDateOk.status, 0, `expected Chinese date range in next_steps to pass:\n${rDateOk.stdout}\n${rDateOk.stderr}`);

    // Gate 5: planned_views[] closure
    // 5a. keep view omitted without omission_reason -> HARD FAIL
    const omitDir = path.join(tmp, 'omit-view');
    const omitPlan = makePlan();
    omitPlan.planned_views.push({
      view_id: 'unrendered-keep-view',
      relation: '渠道月度留存趋势',
      status: 'keep',
      omission_reason: null,
    });
    setupQuickRun(omitDir, { planOverrides: omitPlan });
    const r5a = await runQuanti(['check', omitDir, '--stage', 'preflight', '--json']);
    assert.equal(r5a.status, 1);
    assert.ok(JSON.parse(r5a.stdout).errors.some((e) => e.code === 'planned_view_omitted'));

    // 5b. Same keep view WITH explicit omission_reason -> PASSES
    const omitReasonDir = path.join(tmp, 'omit-view-ok');
    const omitOkPlan = makePlan();
    omitOkPlan.planned_views.push({
      view_id: 'unrendered-keep-view',
      relation: '渠道月度留存趋势',
      status: 'keep',
      omission_reason: '原始表缺少用户复访字段，已在确认后移出正文图表',
    });
    setupQuickRun(omitReasonDir, { planOverrides: omitOkPlan });
    assert.equal((await runQuanti(['check', omitReasonDir, '--stage', 'preflight'])).status, 0);

    // 5c. Chart binding a rejected view -> HARD FAIL
    const rejViewDir = path.join(tmp, 'rejected-view');
    const rejSpec = makeReportSpec();
    rejSpec.sections[0].charts[0].view_id = 'dropped-roi-view';
    setupQuickRun(rejViewDir, { specOverrides: rejSpec });
    const r5c = await runQuanti(['check', rejViewDir, '--stage', 'preflight', '--json']);
    assert.equal(r5c.status, 1);
    assert.ok(JSON.parse(r5c.stdout).errors.some((e) => e.code === 'chart_view_not_retained'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 2C: Gate 6 blocks failed facts in judgments, uses behavior-only classification triggers, enforces record_id/row_id & chance-corrected metrics, and locks exploratory judgments', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-s2c-'));
  try {
    // 6a. Failed fact entering a judgment -> HARD FAIL
    const failFactDir = path.join(tmp, 'failed-fact');
    const sFail = makeReportSpec();
    sFail.facts[0].robustness_status = 'failed';
    setupQuickRun(failFactDir, { specOverrides: sFail });
    const r6a = await runQuanti(['check', failFactDir, '--stage', 'preflight', '--json']);
    assert.equal(r6a.status, 1);
    assert.ok(JSON.parse(r6a.stdout).errors.some((e) => e.code === 'failed_fact_in_judgment'));

    // 6b-1. Numeric clustering/RFM ("数值分层 / RFM") with classification_enabled=false & no audit file MUST NOT trigger text classification audit!
    const rfmDir = path.join(tmp, 'rfm-numeric-seg');
    setupQuickRun(rfmDir, {
      planOverrides: {
        primary_method: '数值分层 / RFM',
        secondary_methods: ['客户聚类分层'],
        classification_enabled: false,
      },
    });
    const r6b1 = await runQuanti(['check', rfmDir, '--stage', 'preflight', '--json']);
    assert.equal(r6b1.status, 0, `numeric RFM/分层 should NOT trigger text classification audit:\n${r6b1.stdout}\n${r6b1.stderr}`);

    // 6b-2. Explicit classification_enabled=true without classification-audit.json -> HARD FAIL
    const enabledNoAuditDir = path.join(tmp, 'cls-enabled-no-audit');
    setupQuickRun(enabledNoAuditDir, {
      planOverrides: { primary_method: 'descriptive-comparative', classification_enabled: true },
    });
    const r6b2 = await runQuanti(['check', enabledNoAuditDir, '--stage', 'preflight', '--json']);
    assert.equal(r6b2.status, 1);
    assert.ok(JSON.parse(r6b2.stdout).errors.some((e) => e.code === 'classification_audit_missing'));

    // 6b-3. Presence of classification-audit.json ALWAYS triggers full validation even when classification_enabled=false
    const filePresentDir = path.join(tmp, 'cls-file-present');
    setupQuickRun(filePresentDir, {
      planOverrides: { primary_method: 'descriptive-comparative', classification_enabled: false },
    });
    fs.writeFileSync(
      path.join(filePresentDir, 'classification-audit.json'),
      JSON.stringify({ schema_version: '2.0', sample_plan: 'bad', review_rounds: [], revision_delta: {}, disagreements: [], status: 'passed' }, null, 2),
    );
    const r6b3 = await runQuanti(['check', filePresentDir, '--stage', 'preflight', '--json']);
    assert.equal(r6b3.status, 1, 'classification-audit.json present must ALWAYS trigger full validation even when classification_enabled=false');
    assert.ok(JSON.parse(r6b3.stdout).errors.some((e) => e.code === 'classification_audit_schema'));

    // 6c. Real normalized dataset + classification_enabled=true -> verify row_id/record_id binding, 2 rounds, baseline alignment, exploratory lock
    const csvPath = path.join(tmp, 'posts.csv');
    fs.writeFileSync(csvPath, 'note_id,brand,likes,title\nn1,A,95,跑鞋测评\nn2,B,18,开箱分享\nn3,A,120,场景种草\nn4,B,40,日常穿搭\n', 'utf8');
    const clsDir = path.join(tmp, 'cls-run');
    fs.mkdirSync(clsDir, { recursive: true });
    assert.equal((await runQuanti(['inspect', csvPath, '--output', path.join(clsDir, 'data-profile.json')])).status, 0);
    const prof = JSON.parse(fs.readFileSync(path.join(clsDir, 'data-profile.json'), 'utf8'));
    assert.equal(
      (await runQuanti([
        'normalize', csvPath,
        '--output', path.join(clsDir, 'normalized-dataset.jsonl'),
        '--manifest', path.join(clsDir, 'dataset-manifest.json'),
        '--source-index', path.join(clsDir, 'source-index.json'),
        '--source-snapshot', prof.snapshot.sha256,
        '--provenance', 'source',
      ])).status,
      0,
    );
    const normRows = fs.readFileSync(path.join(clsDir, 'normalized-dataset.jsonl'), 'utf8')
      .trim().split('\n').map((l) => JSON.parse(l));
    const realIds = normRows.map((r) => r.row_id);

    const clsPlan = makePlan({ tier: 'deep', classification_enabled: true });
    const clsPlanText = JSON.stringify(clsPlan, null, 2);
    fs.writeFileSync(path.join(clsDir, 'plan.json'), clsPlanText);
    await runComputeFixture(clsDir);
    fs.writeFileSync(path.join(clsDir, 'report-spec.json'), JSON.stringify(makeReportSpec({ tier: 'deep' }), null, 2));

    // Missing audit -> fail
    assert.equal((await runQuanti(['check', clsDir, '--stage', 'preflight'])).status, 1);

    // Fabricated row_id not in normalized-dataset.jsonl -> HARD FAIL
    const fakeRowAudit = {
      schema_version: '2.0',
      sample_plan: '每类分层抽取边界与随机样本',
      agreement_threshold: 0.85,
      review_rounds: [
        {
          round: 1,
          sampled_rows: [
            { row_id: 'r_fabricated_999999', initial_label: '种草', reviewed_label: '种草', agreed: true, note: '编造行号' },
          ],
        },
        {
          round: 2,
          sampled_rows: [
            { row_id: realIds[0], initial_label: '种草', reviewed_label: '种草', agreed: true, note: '复核一致' },
          ],
        },
      ],
      revision_delta: { changed_rows: 1, total_rows: 4, share_changed: 0.25, class_shift_summary: '1条改判' },
      disagreements: [],
      status: 'passed',
    };
    fs.writeFileSync(path.join(clsDir, 'classification-audit.json'), JSON.stringify(fakeRowAudit, null, 2));
    const rFakeRow = await runQuanti(['check', clsDir, '--stage', 'preflight', '--json']);
    assert.equal(rFakeRow.status, 1);
    assert.ok(JSON.parse(rFakeRow.stdout).errors.some((e) => e.code === 'classification_unknown_row_id'));

    // Real row_ids (all 4 rows of 4-row synthetic dataset), but Round 2 fails agreement threshold (50% < 85%) while status claims 'passed' -> HARD FAIL
    const failThresholdAudit = {
      schema_version: '2.0',
      sample_plan: '两轮全量分层复核（4 行微样本）',
      agreement_threshold: 0.85,
      kappa_threshold: 0.7,
      macro_f1_threshold: 0.75,
      threshold_rationale: '项目确认：用于正式对比时需达到 85% 一致率、κ ≥ 0.70 且 macro-F1 ≥ 0.75',
      review_rounds: [
        {
          round: 1,
          sampled_rows: [
            { row_id: realIds[0], initial_label: '测评', reviewed_label: '种草', agreed: false, note: '首轮误判' },
            { row_id: realIds[1], initial_label: '开箱', reviewed_label: '开箱', agreed: true, note: '一致' },
            { row_id: realIds[2], initial_label: '种草', reviewed_label: '种草', agreed: true, note: '一致' },
            { row_id: realIds[3], initial_label: '穿搭', reviewed_label: '穿搭', agreed: true, note: '一致' },
          ],
        },
        {
          round: 2,
          sampled_rows: [
            { row_id: realIds[0], initial_label: '测评', reviewed_label: '种草', agreed: false, note: '二轮仍有分歧' },
            { row_id: realIds[1], initial_label: '开箱', reviewed_label: '穿搭', agreed: false, note: '二轮分歧' },
            { row_id: realIds[2], initial_label: '种草', reviewed_label: '种草', agreed: true, note: '一致' },
            { row_id: realIds[3], initial_label: '穿搭', reviewed_label: '穿搭', agreed: true, note: '一致' },
          ],
        },
      ],
      revision_delta: { changed_rows: 1, total_rows: 4, share_changed: 0.25, class_shift_summary: '首轮修正1条' },
      disagreements: ['测评与种草边界模糊'],
      status: 'passed',
    };
    fs.writeFileSync(path.join(clsDir, 'classification-audit.json'), JSON.stringify(failThresholdAudit, null, 2));
    const rOverclaim = await runQuanti(['check', clsDir, '--stage', 'preflight', '--json']);
    assert.equal(rOverclaim.status, 1);
    assert.ok(JSON.parse(rOverclaim.stdout).errors.some((e) => e.code === 'classification_audit_status_overclaimed'));

    // Honest exploratory audit, but judgments NOT locked to exploratory -> HARD FAIL
    failThresholdAudit.status = 'exploratory';
    fs.writeFileSync(path.join(clsDir, 'classification-audit.json'), JSON.stringify(failThresholdAudit, null, 2));
    const rNotLocked = await runQuanti(['check', clsDir, '--stage', 'preflight', '--json']);
    assert.equal(rNotLocked.status, 1);
    assert.ok(JSON.parse(rNotLocked.stdout).errors.some((e) => e.code === 'classification_exploratory_lock'));

    // Lock all judgments to exploratory (and non-direct) -> PASSES (proves tiny 4-row dataset sampling all 4 rows works cleanly)!
    const expSpec = makeReportSpec({ tier: 'deep' });
    for (const j of expSpec.judgments) {
      j.claim_status = 'exploratory';
      if (j.action_status === 'direct') j.action_status = 'test-first';
    }
    fs.writeFileSync(path.join(clsDir, 'report-spec.json'), JSON.stringify(expSpec, null, 2));
    const rLockedOk = await runQuanti(['check', clsDir, '--stage', 'preflight']);
    assert.equal(rLockedOk.status, 0, `exploratory locked classification run should pass:\n${rLockedOk.stdout}\n${rLockedOk.stderr}`);

    // Inconsistent agreed boolean (initial_label !== reviewed_label yet agreed: true) -> HARD FAIL
    const badAgreedAudit = JSON.parse(JSON.stringify(failThresholdAudit));
    badAgreedAudit.review_rounds[0].sampled_rows[0].agreed = true;
    fs.writeFileSync(path.join(clsDir, 'classification-audit.json'), JSON.stringify(badAgreedAudit, null, 2));
    const rBadAgreed = await runQuanti(['check', clsDir, '--stage', 'preflight', '--json']);
    assert.equal(rBadAgreed.status, 1);
    assert.ok(JSON.parse(rBadAgreed.stdout).errors.some((e) => e.code === 'classification_row_consistency'));

    // Round 2 passes (100% multi-class, all 4 rows), BUT baseline blind alignment fails (0.65 < 0.80) while claiming passed -> HARD FAIL
    const allFourPassRows = [
      { row_id: realIds[0], initial_label: '测评', reviewed_label: '测评', agreed: true, note: '一致' },
      { row_id: realIds[1], initial_label: '开箱', reviewed_label: '开箱', agreed: true, note: '一致' },
      { row_id: realIds[2], initial_label: '种草', reviewed_label: '种草', agreed: true, note: '一致' },
      { row_id: realIds[3], initial_label: '穿搭', reviewed_label: '穿搭', agreed: true, note: '一致' },
    ];
    const failBaselineAudit = {
      schema_version: '2.0',
      sample_plan: '两轮全量分层复核 + baseline 盲对齐',
      agreement_threshold: 0.85,
      kappa_threshold: 0.75,
      macro_f1_threshold: 0.8,
      threshold_rationale: '项目确认：需要两轮一致率、机会校正门槛与基线盲对齐双重达标',
      review_rounds: [
        { round: 1, sampled_rows: allFourPassRows },
        { round: 2, sampled_rows: allFourPassRows },
      ],
      revision_delta: { changed_rows: 0, total_rows: 4, share_changed: 0, class_shift_summary: '无变更' },
      disagreements: [],
      baseline_alignment: {
        has_baseline: true,
        threshold: 0.8,
        agreement_rate: 0.65,
        confusion_matrix: { 测评: { 测评: 13, 种草: 7 } },
        passed: false,
      },
      status: 'passed',
    };
    fs.writeFileSync(path.join(clsDir, 'classification-audit.json'), JSON.stringify(failBaselineAudit, null, 2));
    const rBaseFail = await runQuanti(['check', clsDir, '--stage', 'preflight', '--json']);
    assert.equal(rBaseFail.status, 1);
    assert.ok(JSON.parse(rBaseFail.stdout).errors.some((e) => e.code === 'classification_audit_status_overclaimed'));

    // Canonical record_id in classification-audit.json sampled_rows is accepted alongside legacy row_id, and fabricated record_id is blocked
    const realRecordIds = normRows.map((r) => r.record_id);
    const allFourRecordIdRows = [
      { record_id: realRecordIds[0], initial_label: '测评', reviewed_label: '测评', agreed: true, note: '一致' },
      { record_id: realRecordIds[1], initial_label: '开箱', reviewed_label: '开箱', agreed: true, note: '一致' },
      { record_id: realRecordIds[2], initial_label: '种草', reviewed_label: '种草', agreed: true, note: '一致' },
      { record_id: realRecordIds[3], initial_label: '穿搭', reviewed_label: '穿搭', agreed: true, note: '一致' },
    ];
    const recIdPassAudit = {
      schema_version: '2.0',
      sample_plan: '使用规范主键 record_id 执行两轮分层抽样复核',
      agreement_threshold: 0.85,
      kappa_threshold: 0.75,
      macro_f1_threshold: 0.8,
      threshold_rationale: '项目确认：使用规范主键 record_id 达到 κ≥0.75 且 macro-F1≥0.80',
      review_rounds: [
        { round: 1, sampled_rows: allFourRecordIdRows.map((r) => ({ ...r })) },
        { round: 2, sampled_rows: allFourRecordIdRows.map((r) => ({ ...r })) },
      ],
      revision_delta: { changed_rows: 0, total_rows: 4, share_changed: 0, class_shift_summary: '无变更' },
      disagreements: [],
      status: 'passed',
    };
    fs.writeFileSync(path.join(clsDir, 'classification-audit.json'), JSON.stringify(recIdPassAudit, null, 2));
    const rRecIdOk = await runQuanti(['check', clsDir, '--stage', 'preflight', '--json']);
    assert.equal(rRecIdOk.status, 0, `record_id classification audit should pass:\n${rRecIdOk.stdout}\n${rRecIdOk.stderr}`);

    recIdPassAudit.review_rounds[0].sampled_rows[0].record_id = 'r_fabricated_record_id';
    fs.writeFileSync(path.join(clsDir, 'classification-audit.json'), JSON.stringify(recIdPassAudit, null, 2));
    const rRecIdFake = await runQuanti(['check', clsDir, '--stage', 'preflight', '--json']);
    assert.equal(rRecIdFake.status, 1);
    assert.ok(JSON.parse(rRecIdFake.stdout).errors.some((e) => e.code === 'classification_unknown_row_id'));

    // 6d. Chance-corrected classification audit on realistic 20-row dataset & 200-row quick table:
    //     unique record_id/row_id per round, min sample size, Cohen's kappa, macro-F1, single_class_trivial, explicit threshold + rationale
    const csv20Path = path.join(tmp, 'posts20.csv');
    const csv20Lines = ['note_id,brand,likes,title'];
    for (let i = 1; i <= 20; i += 1) {
      csv20Lines.push(`n${i},${i % 2 === 0 ? 'A' : 'B'},${50 + i * 10},笔记标题${i}`);
    }
    fs.writeFileSync(csv20Path, `${csv20Lines.join('\n')}\n`, 'utf8');

    const cls20Dir = path.join(tmp, 'cls20-run');
    fs.mkdirSync(cls20Dir, { recursive: true });
    assert.equal((await runQuanti(['inspect', csv20Path, '--output', path.join(cls20Dir, 'data-profile.json')])).status, 0);
    const prof20 = JSON.parse(fs.readFileSync(path.join(cls20Dir, 'data-profile.json'), 'utf8'));
    assert.equal(
      (await runQuanti([
        'normalize', csv20Path,
        '--output', path.join(cls20Dir, 'normalized-dataset.jsonl'),
        '--manifest', path.join(cls20Dir, 'dataset-manifest.json'),
        '--source-index', path.join(cls20Dir, 'source-index.json'),
        '--source-snapshot', prof20.snapshot.sha256,
        '--provenance', 'source',
      ])).status,
      0,
    );
    const ids20 = fs.readFileSync(path.join(cls20Dir, 'normalized-dataset.jsonl'), 'utf8')
      .trim().split('\n').map((l) => JSON.parse(l).record_id);
    fs.writeFileSync(path.join(cls20Dir, 'plan.json'), JSON.stringify(makePlan({ tier: 'deep', classification_enabled: true }), null, 2));
    await runComputeFixture(cls20Dir);
    const directSpec = makeReportSpec({ tier: 'deep' });
    directSpec.judgments[0].claim_status = 'verified';
    directSpec.judgments[0].action_status = 'direct';
    directSpec.judgments[0].action = '按文本打标结果直接调整预算分配。';
    fs.writeFileSync(path.join(cls20Dir, 'report-spec.json'), JSON.stringify(directSpec, null, 2));

    const makeRow = (id, initLbl, revLbl) => ({
      record_id: id,
      initial_label: initLbl,
      reviewed_label: revLbl,
      agreed: initLbl === revLbl,
      note: initLbl === revLbl ? '复核一致' : '边界分歧',
    });

    const round1Valid10 = [
      makeRow(ids20[0], '测评', '测评'),
      makeRow(ids20[1], '测评', '测评'),
      makeRow(ids20[2], '测评', '种草'),
      makeRow(ids20[3], '测评', '测评'),
      makeRow(ids20[4], '种草', '种草'),
      makeRow(ids20[5], '种草', '种草'),
      makeRow(ids20[6], '种草', '种草'),
      makeRow(ids20[7], '开箱', '开箱'),
      makeRow(ids20[8], '开箱', '开箱'),
      makeRow(ids20[9], '开箱', '开箱'),
    ];

    // 6d-1. Duplicate record_id inflating sample count -> HARD FAIL classification_duplicate_row_id
    const dupRowAudit = {
      schema_version: '2.0',
      sample_plan: '每轮抽检 10 条',
      agreement_threshold: 0.85,
      kappa_threshold: 0.75,
      macro_f1_threshold: 0.8,
      threshold_rationale: '项目确认门槛：一致率≥85%，κ≥0.75，macro-F1≥0.80',
      review_rounds: [
        { round: 1, sampled_rows: round1Valid10 },
        {
          round: 2,
          sampled_rows: [
            ...round1Valid10.slice(0, 9),
            makeRow(ids20[0], '测评', '测评'), // duplicate ids20[0]!
          ],
        },
      ],
      revision_delta: { changed_rows: 1, total_rows: 20, share_changed: 0.05, class_shift_summary: '首轮修正1条' },
      disagreements: [],
      status: 'passed',
    };
    fs.writeFileSync(path.join(cls20Dir, 'classification-audit.json'), JSON.stringify(dupRowAudit, null, 2));
    const rDup = await runQuanti(['check', cls20Dir, '--stage', 'preflight', '--json']);
    assert.equal(rDup.status, 1);
    assert.ok(JSON.parse(rDup.stdout).errors.some((e) => e.code === 'classification_duplicate_row_id'));

    // 6d-2. Insufficient sample size per round on 20-row manifest (only 2 rows < min(20, 10)=10) -> HARD FAIL classification_min_samples
    const tinySampleAudit = {
      ...dupRowAudit,
      review_rounds: [
        { round: 1, sampled_rows: [makeRow(ids20[0], '测评', '测评'), makeRow(ids20[1], '种草', '种草')] },
        { round: 2, sampled_rows: [makeRow(ids20[2], '测评', '测评'), makeRow(ids20[3], '种草', '种草')] },
      ],
    };
    fs.writeFileSync(path.join(cls20Dir, 'classification-audit.json'), JSON.stringify(tinySampleAudit, null, 2));
    const rTiny = await runQuanti(['check', cls20Dir, '--stage', 'preflight', '--json']);
    assert.equal(rTiny.status, 1);
    assert.ok(JSON.parse(rTiny.stdout).errors.some((e) => e.code === 'classification_min_samples'));

    // 6d-2b. Quick run without manifest on 200-row table sampling only 2 rows -> HARD FAIL classification_min_samples
    const quick200Dir = path.join(tmp, 'quick-200-tiny');
    setupQuickRun(quick200Dir, { planOverrides: { classification_enabled: true } });
    fs.writeFileSync(
      path.join(quick200Dir, 'classification-audit.json'),
      JSON.stringify({
        schema_version: '2.0',
        sample_plan: '抽检 2 条',
        agreement_threshold: 0.85,
        threshold_rationale: '项目确认门槛',
        review_rounds: [
          { round: 1, sampled_rows: [makeRow('r1', '测评', '测评'), makeRow('r2', '种草', '种草')] },
          { round: 2, sampled_rows: [makeRow('r3', '测评', '测评'), makeRow('r4', '种草', '种草')] },
        ],
        revision_delta: { changed_rows: 0, total_rows: 200, share_changed: 0, class_shift_summary: '无变更' },
        disagreements: [],
        status: 'passed',
      }, null, 2),
    );
    const rQuick200 = await runQuanti(['check', quick200Dir, '--stage', 'preflight', '--json']);
    assert.equal(rQuick200.status, 1);
    assert.ok(JSON.parse(rQuick200.stdout).errors.some((e) => e.code === 'classification_min_samples'));

    // 6d-3. Majority-class blind guess (9/10 raw agreement = 90% >= 85%, yet Cohen's kappa = 0.0, macro-F1 = 0.474) -> BLOCKS passed & locks exploratory!
    const majorityGuessRows = ids20.slice(10, 20).map((id, idx) => (
      idx === 9 ? makeRow(id, '种草', '测评') : makeRow(id, '种草', '种草')
    ));
    const majorityAudit = {
      schema_version: '2.0',
      sample_plan: '每轮抽检 10 条',
      agreement_threshold: 0.85,
      threshold_rationale: '项目确认门槛：原始一致率≥85%',
      review_rounds: [
        { round: 1, sampled_rows: round1Valid10 },
        { round: 2, sampled_rows: majorityGuessRows },
      ],
      revision_delta: { changed_rows: 1, total_rows: 20, share_changed: 0.05, class_shift_summary: '多数类预测' },
      disagreements: ['少数类漏判'],
      status: 'passed',
    };
    fs.writeFileSync(path.join(cls20Dir, 'classification-audit.json'), JSON.stringify(majorityAudit, null, 2));
    const rMaj = await runQuanti(['check', cls20Dir, '--stage', 'preflight', '--json']);
    assert.equal(rMaj.status, 1);
    const majErrors = JSON.parse(rMaj.stdout).errors;
    assert.ok(majErrors.some((e) => e.code === 'classification_audit_status_overclaimed'), `expected overclaimed for kappa=0, got ${JSON.stringify(majErrors)}`);
    assert.ok(majErrors.some((e) => e.code === 'classification_exploratory_lock'), `expected exploratory lock for kappa=0, got ${JSON.stringify(majErrors)}`);

    // 6d-4. Perfect single-class trivial agreement (10/10 identical single class) -> BLOCKS passed with single_class_trivial & kappa=0!
    const trivialRows = ids20.slice(10, 20).map((id) => makeRow(id, '种草', '种草'));
    const trivialAudit = {
      ...majorityAudit,
      review_rounds: [
        { round: 1, sampled_rows: round1Valid10 },
        { round: 2, sampled_rows: trivialRows },
      ],
      status: 'passed',
    };
    fs.writeFileSync(path.join(cls20Dir, 'classification-audit.json'), JSON.stringify(trivialAudit, null, 2));
    const rTriv = await runQuanti(['check', cls20Dir, '--stage', 'preflight', '--json']);
    assert.equal(rTriv.status, 1);
    const trivErrors = JSON.parse(rTriv.stdout).errors;
    assert.ok(
      trivErrors.some((e) => e.code === 'classification_single_class_trivial' || /single_class_trivial/.test(e.message)),
      `expected single_class_trivial flag, got ${JSON.stringify(trivErrors)}`,
    );

    // 6d-5. Missing explicit threshold_rationale (silent 0.85 bypass) when claiming status="passed" -> HARD FAIL classification_threshold_undeclared
    const round2Strong10 = [
      makeRow(ids20[10], '测评', '测评'),
      makeRow(ids20[11], '测评', '测评'),
      makeRow(ids20[12], '测评', '测评'),
      makeRow(ids20[13], '测评', '测评'),
      makeRow(ids20[14], '种草', '种草'),
      makeRow(ids20[15], '种草', '种草'),
      makeRow(ids20[16], '种草', '种草'),
      makeRow(ids20[17], '种草', '测评'), // 1 disagreement -> raw=0.90, kappa=0.84375, macroF1=0.9153
      makeRow(ids20[18], '开箱', '开箱'),
      makeRow(ids20[19], '开箱', '开箱'),
    ];
    const noRationaleAudit = {
      schema_version: '2.0',
      sample_plan: '两轮各分层抽检 10 条',
      agreement_threshold: 0.85,
      review_rounds: [
        { round: 1, sampled_rows: round1Valid10 },
        { round: 2, sampled_rows: round2Strong10 },
      ],
      revision_delta: { changed_rows: 1, total_rows: 20, share_changed: 0.05, class_shift_summary: '首轮修正1条' },
      disagreements: [],
      status: 'passed',
    };
    fs.writeFileSync(path.join(cls20Dir, 'classification-audit.json'), JSON.stringify(noRationaleAudit, null, 2));
    const rNoRat = await runQuanti(['check', cls20Dir, '--stage', 'preflight', '--json']);
    assert.equal(rNoRat.status, 1);
    assert.ok(JSON.parse(rNoRat.stdout).errors.some((e) => e.code === 'classification_threshold_undeclared'));

    // 6d-5b. Declaring ONLY agreement_threshold=0.80 (omitting kappa_threshold & macro_f1_threshold) with near-random kappa=0.0625 > 0 -> MUST BE BLOCKED!
    const rawOnlyBypassDir = path.join(tmp, 'quick-raw-agreement-only');
    const rawOnlySpec = makeReportSpec();
    rawOnlySpec.judgments[0].claim_status = 'verified';
    rawOnlySpec.judgments[0].action_status = 'direct';
    rawOnlySpec.judgments[0].action = '按文本打标直接执行投放预算切换。';
    setupQuickRun(rawOnlyBypassDir, {
      planOverrides: { classification_enabled: true },
      specOverrides: rawOnlySpec,
    });
    const nearRandomRows30 = [
      ...Array.from({ length: 24 }, (_, i) => makeRow(`r2_${i + 1}`, '种草', '种草')),
      ...Array.from({ length: 4 }, (_, i) => makeRow(`r2_${25 + i}`, '种草', '测评')),
      makeRow('r2_29', '测评', '种草'),
      makeRow('r2_30', '测评', '开箱'),
    ];
    const round1Clean10 = Array.from({ length: 10 }, (_, i) => makeRow(`r1_${i + 1}`, i < 5 ? '种草' : '测评', i < 5 ? '种草' : '测评'));
    fs.writeFileSync(
      path.join(rawOnlyBypassDir, 'classification-audit.json'),
      JSON.stringify({
        schema_version: '2.0',
        sample_plan: '每轮抽检 30 条',
        agreement_threshold: 0.8,
        threshold_rationale: '只声明原始一致率 >= 0.80，刻意省略 kappa_threshold 与 macro_f1_threshold',
        review_rounds: [
          { round: 1, sampled_rows: round1Clean10 },
          { round: 2, sampled_rows: nearRandomRows30 },
        ],
        revision_delta: { changed_rows: 1, total_rows: 30, share_changed: 0.0333, class_shift_summary: '多数类占优' },
        disagreements: ['少数类近乎全漏'],
        status: 'passed',
      }, null, 2),
    );
    const rRawOnly = await runQuanti(['check', rawOnlyBypassDir, '--stage', 'preflight', '--json']);
    assert.equal(rRawOnly.status, 1, 'agreement_threshold-only audit with near-random kappa=0.0625 MUST BE BLOCKED');
    const rawOnlyErrs = JSON.parse(rRawOnly.stdout).errors;
    assert.ok(rawOnlyErrs.some((e) => e.code === 'classification_threshold_undeclared'), `expected classification_threshold_undeclared, got ${JSON.stringify(rawOnlyErrs)}`);
    assert.ok(rawOnlyErrs.some((e) => e.code === 'classification_audit_status_overclaimed'), `expected classification_audit_status_overclaimed, got ${JSON.stringify(rawOnlyErrs)}`);
    assert.ok(rawOnlyErrs.some((e) => e.code === 'classification_exploratory_lock'), `expected classification_exploratory_lock, got ${JSON.stringify(rawOnlyErrs)}`);

    // 6d-5c. Declaring kappa_threshold without macro_f1_threshold when claiming status="passed" -> MUST BE BLOCKED!
    const noMacroThresholdAudit = {
      ...noRationaleAudit,
      kappa_threshold: 0.75,
      threshold_rationale: '声明了 kappa 但漏掉 macro_f1_threshold',
    };
    fs.writeFileSync(path.join(cls20Dir, 'classification-audit.json'), JSON.stringify(noMacroThresholdAudit, null, 2));
    const rNoMacroThr = await runQuanti(['check', cls20Dir, '--stage', 'preflight', '--json']);
    assert.equal(rNoMacroThr.status, 1, 'omitting macro_f1_threshold when claiming passed MUST BE BLOCKED');
    assert.ok(JSON.parse(rNoMacroThr.stdout).errors.some((e) => e.code === 'classification_threshold_undeclared'));

    // 6d-6. Macro-F1 below declared macro_f1_threshold (raw=0.80 >= 0.75, kappa=0.565 >= 0.50, macro-F1=0.50 < 0.70) -> BLOCKS passed!
    const lowMacroF1Rows = [
      makeRow(ids20[10], 'A', 'A'),
      makeRow(ids20[11], 'A', 'A'),
      makeRow(ids20[12], 'A', 'A'),
      makeRow(ids20[13], 'A', 'A'),
      makeRow(ids20[14], 'A', 'A'),
      makeRow(ids20[15], 'A', 'A'),
      makeRow(ids20[16], 'A', 'A'),
      makeRow(ids20[17], 'B', 'B'),
      makeRow(ids20[18], 'B', 'C'),
      makeRow(ids20[19], 'C', 'B'),
    ];
    const lowMacroAudit = {
      schema_version: '2.0',
      sample_plan: '两轮各抽检 10 条',
      agreement_threshold: 0.75,
      kappa_threshold: 0.5,
      macro_f1_threshold: 0.7,
      threshold_rationale: '项目确认：需要同时覆盖少数类召回（macro-F1 ≥ 0.70）',
      review_rounds: [
        { round: 1, sampled_rows: round1Valid10 },
        { round: 2, sampled_rows: lowMacroF1Rows },
      ],
      revision_delta: { changed_rows: 2, total_rows: 20, share_changed: 0.1, class_shift_summary: '少数类存在混淆' },
      disagreements: ['B/C 类别边界混淆'],
      status: 'passed',
    };
    fs.writeFileSync(path.join(cls20Dir, 'classification-audit.json'), JSON.stringify(lowMacroAudit, null, 2));
    const rLowMacro = await runQuanti(['check', cls20Dir, '--stage', 'preflight', '--json']);
    assert.equal(rLowMacro.status, 1);
    assert.ok(JSON.parse(rLowMacro.stdout).errors.some((e) => e.code === 'classification_audit_status_overclaimed'));

    // 6d-7. Strong multi-class audit meeting agreement (0.90 >= 0.85), Cohen's kappa (0.844 >= 0.75), macro-F1 (0.915 >= 0.80), min_samples_per_round=10 & rationale -> PASSES!
    const strongPassAudit = {
      schema_version: '2.0',
      sample_plan: '两轮各分层抽检 10 条（覆盖 3 类）',
      agreement_threshold: 0.85,
      kappa_threshold: 0.75,
      macro_f1_threshold: 0.8,
      min_samples_per_round: 10,
      threshold_rationale: '项目确认：用于核心渠道结构判断，要求一致率≥85%、Cohen κ≥0.75 且宏平均 F1≥0.80',
      review_rounds: [
        { round: 1, sampled_rows: round1Valid10 },
        { round: 2, sampled_rows: round2Strong10 },
      ],
      revision_delta: { changed_rows: 1, total_rows: 20, share_changed: 0.05, class_shift_summary: '首轮修正1条，排序未翻转' },
      disagreements: ['种草与测评边界微调'],
      status: 'passed',
    };
    fs.writeFileSync(path.join(cls20Dir, 'classification-audit.json'), JSON.stringify(strongPassAudit, null, 2));
    const rStrongPass = await runQuanti(['check', cls20Dir, '--stage', 'preflight', '--json']);
    assert.equal(rStrongPass.status, 0, `strong multi-class audit should pass:\n${rStrongPass.stdout}\n${rStrongPass.stderr}`);
    const passCheck = JSON.parse(rStrongPass.stdout).checks.find((c) => c.code === 'classification_audit_passed');
    assert.ok(passCheck && /kappa=0\.844/.test(passCheck.detail) && /macro_f1=0\.915/.test(passCheck.detail), `expected exact kappa=0.844 & macro_f1=0.915 in detail, got ${JSON.stringify(passCheck)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 2D: Gates 7 & 8 verify computation_trace tampering/drift, confirmation_scope presence, and substantiated causal diagnostics guard', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-s2d-'));
  try {
    // Gate 7: real compute -> check passes -> tamper results -> check fails -> restore & edit script -> check fails
    const csvPath = path.join(tmp, 'sales.csv');
    fs.writeFileSync(csvPath, 'channel,notes,engagement\nA,95,720\nB,18,1500\n', 'utf8');
    const runDir = path.join(tmp, 'comp-run');
    fs.mkdirSync(path.join(runDir, 'work'), { recursive: true });
    assert.equal((await runQuanti(['inspect', csvPath, '--output', path.join(runDir, 'data-profile.json')])).status, 0);
    const prof = JSON.parse(fs.readFileSync(path.join(runDir, 'data-profile.json'), 'utf8'));
    assert.equal(
      (await runQuanti([
        'normalize', csvPath,
        '--output', path.join(runDir, 'normalized-dataset.jsonl'),
        '--manifest', path.join(runDir, 'dataset-manifest.json'),
        '--source-index', path.join(runDir, 'source-index.json'),
        '--source-snapshot', prof.snapshot.sha256,
        '--provenance', 'source',
      ])).status,
      0,
    );
    const plan = makePlan({ tier: 'standard' });
    fs.writeFileSync(path.join(runDir, 'plan.json'), JSON.stringify(plan, null, 2));
    const scriptPath = path.join(runDir, 'work', 'calc.mjs');
    fs.writeFileSync(scriptPath, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'trace-v1' },
  results: {
    'a-notes': { contract_id: 'channel-volume', kind: 'scalar', value: 95 },
    'b-notes': { contract_id: 'channel-volume', kind: 'scalar', value: 18 },
    'total-notes': { contract_id: 'channel-volume', kind: 'scalar', value: 113 },
    'b-share': { contract_id: 'channel-share', kind: 'scalar', value: 0.1593 },
    'b-jan': { contract_id: 'monthly-engagement', kind: 'scalar', value: 720 },
    'b-feb': { contract_id: 'monthly-engagement', kind: 'scalar', value: 610 },
    'b-mar': { contract_id: 'monthly-engagement', kind: 'scalar', value: 1500 },
    'b-apr': { contract_id: 'monthly-engagement', kind: 'scalar', value: 760 },
    'channel-scale-series': { contract_id: 'channel-volume', kind: 'series', value: [{ label: 'A', value: 95, highlight: true }, { label: 'B', value: 18 }] },
    'channel-sensitivity-series': { contract_id: 'monthly-engagement', kind: 'series', value: [{ label: '1月', value: 720 }, { label: '2月', value: 610 }, { label: '3月', value: 1500, highlight: true }, { label: '4月', value: 760 }] },
  }
}, null, 2));
`, 'utf8');
    assert.equal((await runQuanti(['compute', '--script', scriptPath, '--run-dir', runDir])).status, 0);
    fs.writeFileSync(path.join(runDir, 'report-spec.json'), JSON.stringify(makeReportSpec({ tier: 'standard' }), null, 2));

    const traceOk = await runQuanti(['check', runDir, '--stage', 'preflight']);
    assert.equal(traceOk.status, 0, `valid traced run failed:\n${traceOk.stdout}\n${traceOk.stderr}`);

    // Tamper analysis-results.json value
    const resPath = path.join(runDir, 'analysis-results.json');
    const origResText = fs.readFileSync(resPath, 'utf8');
    const tampered = JSON.parse(origResText);
    tampered.results['a-notes'].value = 888;
    fs.writeFileSync(resPath, JSON.stringify(tampered, null, 2));
    const rTamper = await runQuanti(['check', runDir, '--stage', 'preflight', '--json']);
    assert.equal(rTamper.status, 1);
    assert.ok(JSON.parse(rTamper.stdout).errors.some((e) => e.code === 'computation_trace_invalid'));

    // Restore results; mutate script -> script drift caught!
    fs.writeFileSync(resPath, origResText);
    fs.appendFileSync(scriptPath, '\n// drifted after execution\n');
    const rDrift = await runQuanti(['check', runDir, '--stage', 'preflight', '--json']);
    assert.equal(rDrift.status, 1);
    assert.ok(JSON.parse(rDrift.stdout).errors.some((e) => e.code === 'computation_trace_invalid'));

    // Missing computation_trace on Standard tier -> HARD FAIL computation_trace_required (Quick tier warns only)
    const noTraceDoc = JSON.parse(origResText);
    delete noTraceDoc.computation_trace;
    fs.writeFileSync(resPath, JSON.stringify(noTraceDoc, null, 2));
    const rNoTraceStd = await runQuanti(['check', runDir, '--stage', 'preflight', '--json']);
    assert.equal(rNoTraceStd.status, 1, 'Standard tier without computation_trace MUST fail');
    assert.ok(
      JSON.parse(rNoTraceStd.stdout).errors.some((e) => e.code === 'computation_trace_required'),
      `expected computation_trace_required on Standard tier, got ${rNoTraceStd.stdout}`,
    );

    const quickNoTraceDir = path.join(tmp, 'quick-no-trace');
    setupQuickRun(quickNoTraceDir);
    const rNoTraceQuick = await runQuanti(['check', quickNoTraceDir, '--stage', 'preflight', '--json']);
    assert.equal(rNoTraceQuick.status, 0, 'Quick tier without computation_trace should warn only and pass');
    assert.ok(JSON.parse(rNoTraceQuick.stdout).warnings.some((w) => /computation_trace/.test(w)));

    // Gate 8a: Missing Plan Sign-off confirmation scope in plan, spec, and methodology -> HARD FAIL
    const noScopeDir = path.join(tmp, 'no-scope');
    setupQuickRun(noScopeDir, {
      planOverrides: { confirmation_scope: null },
      mutateSpec: (s) => { delete s.confirmation_scope; },
    });
    const r8a = await runQuanti(['check', noScopeDir, '--stage', 'preflight', '--json']);
    assert.equal(r8a.status, 1);
    assert.ok(JSON.parse(r8a.stdout).errors.some((e) => e.code === 'confirmation_scope_missing'));

    // Gate 8b-1: Causal overclaim without causal identification design -> HARD FAIL
    const causalDir = path.join(tmp, 'causal-overclaim');
    const causalSpec = makeReportSpec();
    causalSpec.judgments[0].interpretation = '高发帖频率直接导致了互动效率提升，证明了投放规模的因果效应。';
    setupQuickRun(causalDir, { specOverrides: causalSpec });
    const r8b = await runQuanti(['check', causalDir, '--stage', 'preflight', '--json']);
    assert.equal(r8b.status, 1);
    assert.ok(JSON.parse(r8b.stdout).errors.some((e) => e.code === 'causal_overclaim'));

    // Gate 8b-2: Method-name regex backdoor ("AB测试") without causal_design/diagnostics -> STILL blocked by causal_overclaim
    const methodBackdoorDir = path.join(tmp, 'causal-method-backdoor');
    setupQuickRun(methodBackdoorDir, {
      planOverrides: { primary_method: 'AB测试 / 因果实验' },
      specOverrides: causalSpec,
    });
    const rBackdoor = await runQuanti(['check', methodBackdoorDir, '--stage', 'preflight', '--json']);
    assert.equal(rBackdoor.status, 1);
    assert.ok(JSON.parse(rBackdoor.stdout).errors.some((e) => e.code === 'causal_overclaim'));

    // Gate 8b-3: Self-declaring causal_design='ab-test' WITHOUT real diagnostic evidence -> HARD FAIL (causal_diagnostics_missing + causal_overclaim)!
    const bareRctDir = path.join(tmp, 'causal-rct-bare');
    setupQuickRun(bareRctDir, {
      planOverrides: { causal_design: 'ab-test' },
      specOverrides: causalSpec,
    });
    const rBareRct = await runQuanti(['check', bareRctDir, '--stage', 'preflight', '--json']);
    assert.equal(rBareRct.status, 1, 'self-declared causal_design without diagnostics must FAIL');
    const bareErrs = JSON.parse(rBareRct.stdout).errors;
    assert.ok(bareErrs.some((e) => e.code === 'causal_diagnostics_missing'), `expected causal_diagnostics_missing, got ${JSON.stringify(bareErrs)}`);
    assert.ok(bareErrs.some((e) => e.code === 'causal_overclaim'), `expected causal_overclaim alongside missing diagnostics, got ${JSON.stringify(bareErrs)}`);

    // Gate 8b-4: causal_diagnostics with verified=false OR missing result_id -> HARD FAIL (causal_diagnostics_missing + causal_overclaim)
    const unverifiedDidDir = path.join(tmp, 'causal-did-unverified');
    setupQuickRun(unverifiedDidDir, {
      planOverrides: {
        causal_design: 'did',
        analysis_angles: ['时序对比', '双重差分'],
        causal_diagnostics: {
          required_checks: ['pretrend', 'balance'],
          result_ids: ['did-pretrend-p'],
          verified: false,
          summary: '前趋势检验未通过',
        },
      },
      extraResults: {
        'did-pretrend-p': { contract_id: 'monthly-engagement', kind: 'scalar', value: 0.01 },
      },
      specOverrides: causalSpec,
    });
    const rUnverDid = await runQuanti(['check', unverifiedDidDir, '--stage', 'preflight', '--json']);
    assert.equal(rUnverDid.status, 1);
    const unverErrs = JSON.parse(rUnverDid.stdout).errors;
    assert.ok(unverErrs.some((e) => e.code === 'causal_diagnostics_missing'));
    assert.ok(unverErrs.some((e) => e.code === 'causal_overclaim'));

    const missingIdRctDir = path.join(tmp, 'causal-rct-missing-id');
    setupQuickRun(missingIdRctDir, {
      planOverrides: {
        causal_design: 'ab-test',
        causal_diagnostics: {
          required_checks: ['srm'],
          result_ids: ['nonexistent-srm-check'],
          verified: true,
          summary: '引用了不存在的结果 ID',
        },
      },
      specOverrides: causalSpec,
    });
    const rMissingId = await runQuanti(['check', missingIdRctDir, '--stage', 'preflight', '--json']);
    assert.equal(rMissingId.status, 1);
    const missErrs = JSON.parse(rMissingId.stdout).errors;
    assert.ok(missErrs.some((e) => e.code === 'causal_diagnostics_missing'));
    assert.ok(missErrs.some((e) => e.code === 'causal_overclaim'));

    // Gate 8b-5: Explicit causal_design='ab-test' WITH verified causal_diagnostics pointing to passing diagnostic result -> PASSES!
    const validRctDir = path.join(tmp, 'causal-rct-verified');
    setupQuickRun(validRctDir, {
      planOverrides: {
        causal_design: 'ab-test',
        analysis_angles: ['分群对比', '随机对照实验'],
        causal_diagnostics: {
          required_checks: ['srm', 'balance'],
          result_ids: ['srm-p-value', 'balance-smd'],
          verified: true,
          summary: 'SRM 检验 p=0.42 通过，协变量平衡度 SMD=0.06 <= 0.1',
        },
      },
      extraResults: {
        'srm-p-value': { contract_id: 'monthly-engagement', kind: 'scalar', value: 0.42 },
        'balance-smd': { contract_id: 'monthly-engagement', kind: 'scalar', value: 0.06 },
      },
      specOverrides: causalSpec,
    });
    const rValidRct = await runQuanti(['check', validRctDir, '--stage', 'preflight']);
    assert.equal(rValidRct.status, 0, `verified causal_diagnostics should allow causal wording:\n${rValidRct.stdout}\n${rValidRct.stderr}`);

    // Gate 8b-5b: Path A bypasses MUST BE BLOCKED:
    //   (i) Generic non-diagnostic metric (total-notes) listed in result_ids with verified=true
    const genericIdBypassDir = path.join(tmp, 'causal-generic-id-bypass');
    setupQuickRun(genericIdBypassDir, {
      planOverrides: {
        causal_design: 'ab-test',
        causal_diagnostics: {
          required_checks: ['srm'],
          result_ids: ['total-notes'],
          verified: true,
          summary: '伪装普通计数指标为因果诊断',
        },
      },
      specOverrides: causalSpec,
    });
    const rGenericBypass = await runQuanti(['check', genericIdBypassDir, '--stage', 'preflight', '--json']);
    assert.equal(rGenericBypass.status, 1, 'generic metric total-notes MUST NOT pass as causal diagnostic');
    const genericErrs = JSON.parse(rGenericBypass.stdout).errors;
    assert.ok(genericErrs.some((e) => e.code === 'causal_diagnostics_missing'), `expected causal_diagnostics_missing, got ${JSON.stringify(genericErrs)}`);
    assert.ok(genericErrs.some((e) => e.code === 'causal_overclaim'), `expected causal_overclaim, got ${JSON.stringify(genericErrs)}`);

    //   (ii) Failing SRM p-value (0.0001 < 0.05) with verified=true MUST BE BLOCKED!
    const failingSrmBypassDir = path.join(tmp, 'causal-failing-srm-bypass');
    setupQuickRun(failingSrmBypassDir, {
      planOverrides: {
        causal_design: 'ab-test',
        causal_diagnostics: {
          required_checks: ['srm'],
          result_ids: ['srm-p-value'],
          verified: true,
          summary: '虽然 SRM p=0.0001 失衡但仍强行标 verified=true',
        },
      },
      extraResults: {
        'srm-p-value': { contract_id: 'monthly-engagement', kind: 'scalar', value: 0.0001 },
      },
      specOverrides: causalSpec,
    });
    const rFailSrm = await runQuanti(['check', failingSrmBypassDir, '--stage', 'preflight', '--json']);
    assert.equal(rFailSrm.status, 1, 'failing srm-p-value=0.0001 MUST BE BLOCKED even when verified=true');
    const srmErrs = JSON.parse(rFailSrm.stdout).errors;
    assert.ok(srmErrs.some((e) => e.code === 'causal_diagnostics_missing'), `expected causal_diagnostics_missing for failing SRM, got ${JSON.stringify(srmErrs)}`);
    assert.ok(srmErrs.some((e) => e.code === 'causal_overclaim'), `expected causal_overclaim for failing SRM, got ${JSON.stringify(srmErrs)}`);

    //   (iii) Failing covariate balance SMD (0.25 > 0.1) with verified=true MUST BE BLOCKED!
    const failingSmdBypassDir = path.join(tmp, 'causal-failing-smd-bypass');
    setupQuickRun(failingSmdBypassDir, {
      planOverrides: {
        causal_design: 'quasi-experimental',
        causal_diagnostics: {
          required_checks: ['balance'],
          result_ids: ['balance-smd'],
          verified: true,
          summary: '虽然 SMD=0.25 失衡但强行标 verified=true',
        },
      },
      extraResults: {
        'balance-smd': { contract_id: 'monthly-engagement', kind: 'scalar', value: 0.25 },
      },
      specOverrides: causalSpec,
    });
    const rFailSmd = await runQuanti(['check', failingSmdBypassDir, '--stage', 'preflight', '--json']);
    assert.equal(rFailSmd.status, 1, 'failing balance-smd=0.25 MUST BE BLOCKED even when verified=true');
    const smdErrs = JSON.parse(rFailSmd.stdout).errors;
    assert.ok(smdErrs.some((e) => e.code === 'causal_diagnostics_missing'));
    assert.ok(smdErrs.some((e) => e.code === 'causal_overclaim'));

    // Gate 8b-6: causal_design='did' with recognized diagnostic result key passing in analysis-results.json -> PASSES; failing -> BLOCKS!
    const validDidKeyDir = path.join(tmp, 'causal-did-key-pass');
    setupQuickRun(validDidKeyDir, {
      planOverrides: { causal_design: 'did' },
      extraResults: {
        'did-pretrend-check': { contract_id: 'monthly-engagement', kind: 'scalar', value: 'passed' },
      },
      specOverrides: causalSpec,
    });
    const rValidDidKey = await runQuanti(['check', validDidKeyDir, '--stage', 'preflight']);
    assert.equal(rValidDidKey.status, 0, `recognized passing diagnostic key should pass:\n${rValidDidKey.stdout}\n${rValidDidKey.stderr}`);

    const failDidKeyDir = path.join(tmp, 'causal-did-key-fail');
    setupQuickRun(failDidKeyDir, {
      planOverrides: { causal_design: 'did' },
      extraResults: {
        'did-pretrend-check': { contract_id: 'monthly-engagement', kind: 'scalar', value: false },
      },
      specOverrides: causalSpec,
    });
    const rFailDidKey = await runQuanti(['check', failDidKeyDir, '--stage', 'preflight', '--json']);
    assert.equal(rFailDidKey.status, 1);
    assert.ok(JSON.parse(rFailDidKey.stdout).errors.some((e) => e.code === 'causal_diagnostics_missing'));
    assert.ok(JSON.parse(rFailDidKey.stdout).errors.some((e) => e.code === 'causal_overclaim'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 3: quanti.mjs render compiles synchronized HTML + full Markdown (KPIs, section tables, chart data tables, counterevidence, slope) & final check verifies fingerprints and bidirectional numbers', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-s3-'));
  try {
    const runDir = path.join(tmp, 'render-run');
    const slopePlan = makePlan();
    slopePlan.planned_views.push({
      view_id: 'slope-shift-view',
      relation: '渠道前后期互动位移对比',
      status: 'appendix',
      omission_reason: null,
    });
    const slopeSpec = makeReportSpec();
    slopeSpec.sections[1].charts.push({
      view_id: 'slope-shift-view',
      type: 'slope',
      kicker: 'SHIFT',
      title: 'B 渠道 1 月至 3 月互动变化',
      reading_guide: {
        focus: '先看起终点斜率。',
        comparison: '对比 1 月起点与 3 月终点。',
        signal: '斜率显著上扬反映单月峰值拉升。',
      },
      result_refs: ['b-jan', 'b-mar'],
      data_ref: 'slope-shift-series',
      source: '渠道月度汇总表',
      denominator: 'B 渠道 1 月与 3 月',
    });

    setupQuickRun(runDir, {
      planOverrides: slopePlan,
      specOverrides: slopeSpec,
      extraResults: {
        'slope-shift-series': {
          contract_id: 'monthly-engagement',
          kind: 'series',
          value: [{ label: 'B 渠道', start: 720, end: 1500 }],
        },
      },
    });

    // Preflight must pass
    const preRes = await runQuanti(['check', runDir, '--stage', 'preflight']);
    assert.equal(preRes.status, 0, `preflight failed:\n${preRes.stdout}\n${preRes.stderr}`);

    // Render BOTH HTML and Markdown
    const renRes = await runQuanti(['render', runDir]);
    assert.equal(renRes.status, 0, `render failed:\n${renRes.stdout}\n${renRes.stderr}`);

    const htmlPath = path.join(runDir, 'analysis-report.html');
    const mdPath = path.join(runDir, 'analysis-report.md');
    assert.ok(fs.existsSync(htmlPath), 'analysis-report.html must be created');
    assert.ok(fs.existsSync(mdPath), 'analysis-report.md must be created');

    const html = fs.readFileSync(htmlPath, 'utf8');
    const md = fs.readFileSync(mdPath, 'utf8');

    // Auto-derived hero headline/action/limitation & section title/facts appear in BOTH HTML and MD
    const expectedShared = [
      'B 渠道高互动集中在 3 月单点，现有均值不足以支持渠道优劣排名',
      'A 渠道承担样本主要内容规模，但规模差异本身不能说明渠道效果更优',
      'A 渠道内容分母明显更大，规模与效率必须分开解读。', // interpretation
      '停止按内容总量或简单均值做渠道优劣排序。', // decision_change
      '缺少单篇曝光与成本分母，无法排除高投入驱动高规模。', // counterevidence
      '仅反映样本内发帖量构成，不可外推全平台份额。', // limitation
      '若 3 月存在大型促销活动，剔除活动期后 B 渠道优势可能消失。', // counterevidence 2
      '补充单篇笔记级互动明细，并在包含与排除 3 月两种口径下复算 P50 与 IQR。', // action
      '用户确认仅执行规模与异常敏感性描述，不输出渠道效果排名与因果归因。', // Plan Sign-off confirmation scope
      '95篇',
      '18篇',
      '15.9%',
      '1,500',
    ];
    for (const needle of expectedShared) {
      assert.ok(html.includes(needle), `HTML missing "${needle}"`);
      assert.ok(md.includes(needle), `Markdown missing "${needle}"`);
    }

    // Markdown MUST include KPI table, section.table, AND underlying chartRows data tables (including slope!)
    assert.match(md, /\|\s*指标\s*\|\s*数值\s*\|\s*说明\s*\|/);
    assert.match(md, /\|\s*A 渠道笔记数\s*\|\s*95篇\s*\|/);
    assert.match(md, /\|\s*渠道\s*\|\s*累计笔记数\s*\|\s*样本占比\s*\|/);
    assert.match(md, /\|\s*B 渠道\s*\|\s*18篇\s*\|\s*15\.9%\s*\|/);
    // Chart underlying data tables in Markdown
    assert.match(md, /\|\s*项目\s*\|\s*数值\s*\|/);
    assert.match(md, /\|\s*3月\s*\|\s*1,500\s*\|/);
    // Slope chart data table did NOT crash and emitted start/end!
    assert.match(md, /\|\s*项目\s*\|\s*起点\s*\|\s*终点\s*\|/);
    assert.match(md, /\|\s*B 渠道\s*\|\s*720\s*\|\s*1,500\s*\|/);

    // HTML fingerprints & canonical watermark & artifact-version & zero reader-facing engineering tokens
    assert.ok(html.includes('阿祖不看 TVC · demyth.info'), 'HTML missing canonical watermark');
    assert.match(html, /<meta\s+name="quanti-spec-sha256"\s+content="[a-f0-9]{64}"/i);
    assert.match(html, /<meta\s+name="quanti-results-sha256"\s+content="[a-f0-9]{64}"/i);
    assert.match(html, /<meta\s+name="quanti-plan-sha256"\s+content="[a-f0-9]{64}"/i);
    assert.match(html, /<meta\s+name="artifact-version"\s+content="sha256:[a-f0-9]{16,64}"/i);

    assert.equal(html.includes('QUANTI BOX'), false, 'HTML masthead must NOT expose QUANTI BOX');
    assert.ok(html.includes('定量决策分析'), 'HTML masthead must use clean Chinese label 定量决策分析');
    const retiredSignoffLabel = `${'CP'}0 方案确认范围`;
    assert.equal(html.includes(retiredSignoffLabel), false, 'HTML must NOT expose retired sign-off label');
    assert.equal(md.includes(retiredSignoffLabel), false, 'Markdown must NOT expose retired sign-off label');
    assert.ok(html.includes('分析确认范围') && md.includes('分析确认范围'), 'HTML and Markdown must use 分析确认范围');
    assert.ok(html.includes('>事实</span>') && html.includes('>解读</span>'), 'HTML fact badges must humanize fact/interpretation');
    assert.ok(html.includes('>已稳健验证</span>') && html.includes('>条件成立</span>'), 'HTML robustness badges must humanize verified/conditional');
    assert.equal(html.includes('>verified</span>') || html.includes('>conditional</span>'), false, 'HTML must NOT expose raw robustness enum');
    assert.ok(md.includes('（事实 · 已稳健验证）') && md.includes('（解读 · 条件成立）'), 'Markdown fact headings must humanize type and robustness');
    assert.equal(md.includes('（fact / verified）'), false, 'Markdown must NOT expose raw fact/verified tokens');

    // Final stage check passes!
    const finalOk = await runQuanti(['check', runDir, '--stage', 'final']);
    assert.equal(finalOk.status, 0, `final check failed:\n${finalOk.stdout}\n${finalOk.stderr}`);

    // Bidirectional whole-number drift in rendered Markdown (e.g. hand-edited 95篇 -> 777篇) MUST be caught by final check!
    fs.writeFileSync(mdPath, md.replace('95篇', '777篇'), 'utf8');
    const mdDrift = await runQuanti(['check', runDir, '--stage', 'final', '--json']);
    assert.equal(mdDrift.status, 1);
    const mdDriftReport = JSON.parse(mdDrift.stdout);
    assert.ok(
      mdDriftReport.errors.some((e) => e.code === 'markdown_number_drift' || e.code === 'markdown_sync_mismatch'),
      `expected markdown drift error, got ${JSON.stringify(mdDriftReport.errors)}`,
    );

    // Restore MD; tamper HTML chart fingerprint -> caught by final check!
    fs.writeFileSync(mdPath, md, 'utf8');
    fs.writeFileSync(htmlPath, html.replace(/data-render-values-sha256="[a-f0-9]{64}"/, `data-render-values-sha256="${'0'.repeat(64)}"`), 'utf8');
    const htmlDrift = await runQuanti(['check', runDir, '--stage', 'final']);
    assert.equal(htmlDrift.status, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 4: check --stage final auto-registers verified_analysis (preserving provenance ceiling & blind spots) and passes fact-check validate/import-analysis/surface, including Quick --register-handoff', async () => {
  const runFc = (args) => invokeFactCheck(args);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-s4-'));
  try {
    // 1. Standard tier E2E: inspect -> normalize (secondary + partial blind spot) -> compute -> render -> check --stage final -> downstream import-analysis & surface
    const rawDir = path.join(tmp, 'raw');
    fs.mkdirSync(rawDir, { recursive: true });
    const csvPath = path.join(rawDir, 'channels.csv');
    fs.writeFileSync(csvPath, 'channel,month,notes,engagement\nA,1月,95,720\nB,3月,18,1500\n', 'utf8');

    const runDir = path.join(tmp, 'std-run');
    fs.mkdirSync(path.join(runDir, 'work'), { recursive: true });
    assert.equal((await runQuanti(['inspect', csvPath, '--output', path.join(runDir, 'data-profile.json')])).status, 0);
    const prof = JSON.parse(fs.readFileSync(path.join(runDir, 'data-profile.json'), 'utf8'));
    assert.equal(
      (await runQuanti([
        'normalize', csvPath,
        '--output', path.join(runDir, 'normalized-dataset.jsonl'),
        '--manifest', path.join(runDir, 'dataset-manifest.json'),
        '--source-index', path.join(runDir, 'source-index.json'),
        '--source-snapshot', prof.snapshot.sha256,
        '--provenance', 'source',
        '--coverage', 'partial',
        '--read-scope', '2026年1–4月华东渠道汇总',
        '--gap-scope', '2026年5–12月与华南渠道缺失',
        '--reason', '数据导出时间窗截断',
        '--impact', '不可外推全年或全国渠道表现',
      ])).status,
      0,
    );

    const stdPlan = makePlan({ tier: 'standard' });
    fs.writeFileSync(path.join(runDir, 'plan.json'), JSON.stringify(stdPlan, null, 2));

    const calcScript = path.join(runDir, 'work', 'calc.mjs');
    fs.writeFileSync(calcScript, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'handoff-v1' },
  results: {
    'a-notes': { contract_id: 'channel-volume', kind: 'scalar', value: 95 },
    'b-notes': { contract_id: 'channel-volume', kind: 'scalar', value: 18 },
    'total-notes': { contract_id: 'channel-volume', kind: 'scalar', value: 113 },
    'b-share': { contract_id: 'channel-share', kind: 'scalar', value: 0.1593 },
    'b-jan': { contract_id: 'monthly-engagement', kind: 'scalar', value: 720 },
    'b-feb': { contract_id: 'monthly-engagement', kind: 'scalar', value: 610 },
    'b-mar': { contract_id: 'monthly-engagement', kind: 'scalar', value: 1500 },
    'b-apr': { contract_id: 'monthly-engagement', kind: 'scalar', value: 760 },
    'channel-scale-series': { contract_id: 'channel-volume', kind: 'series', value: [{ label: 'A', value: 95, highlight: true }, { label: 'B', value: 18 }] },
    'channel-sensitivity-series': { contract_id: 'monthly-engagement', kind: 'series', value: [{ label: '1月', value: 720 }, { label: '2月', value: 610 }, { label: '3月', value: 1500, highlight: true }, { label: '4月', value: 760 }] },
  }
}, null, 2));
`, 'utf8');
    assert.equal((await runQuanti(['compute', '--script', calcScript, '--run-dir', runDir])).status, 0);
    fs.writeFileSync(path.join(runDir, 'report-spec.json'), JSON.stringify(makeReportSpec({ tier: 'standard' }), null, 2));
    assert.equal((await runQuanti(['render', runDir])).status, 0);

    // Run check --stage final -> must pass AND auto-write verified-analysis.json + register into source-index.json
    const finalRes = await runQuanti(['check', runDir, '--stage', 'final', '--json']);
    assert.equal(finalRes.status, 0, `final check failed:\n${finalRes.stdout}\n${finalRes.stderr}`);
    const finalReport = JSON.parse(finalRes.stdout);
    assert.equal(finalReport.handoff?.registered, true, `expected handoff.registered=true, got ${JSON.stringify(finalReport.handoff)}`);
    assert.equal(finalReport.handoff?.provenance, 'verified_derived');

    const manifestFile = path.join(runDir, 'verified-analysis.json');
    assert.ok(fs.existsSync(manifestFile), 'verified-analysis.json must be written');
    const vaManifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    assert.equal(vaManifest.contract_version, 'verified-analysis/1.0.0');
    assert.equal(vaManifest.report_path, 'analysis-report.md');
    const artPaths = vaManifest.artifacts.map((a) => (typeof a === 'string' ? a : a.path));
    assert.ok(artPaths.includes('analysis-results.json'));
    assert.ok(artPaths.includes('analysis-report.md'));

    const siPath = path.join(runDir, 'source-index.json');
    const siDoc = JSON.parse(fs.readFileSync(siPath, 'utf8'));
    const vaEntry = siDoc.sources.find((s) => s.audit_layer?.mode === 'verified_analysis');
    assert.ok(vaEntry, 'source-index.json must contain verified_analysis entry');
    assert.equal(vaEntry.provenance, 'verified_derived', 'provenance must be verified_derived for verified_analysis');

    // Must pass planners-fact-check ledger validate --strict-files
    const fcVal = await runFc(['ledger', 'validate', siPath, '--strict-files']);
    assert.equal(fcVal.status, 0, `fact-check ledger validate failed:\n${fcVal.stdout}\n${fcVal.stderr}`);

    // Idempotency: re-running check --stage final must still pass cleanly
    const finalRes2 = await runQuanti(['check', runDir, '--stage', 'final']);
    assert.equal(finalRes2.status, 0, `second check --stage final failed:\n${finalRes2.stdout}\n${finalRes2.stderr}`);

    // Downstream proposal imports analysis via fact-check.mjs ledger import-analysis
    const propDir = path.join(tmp, 'proposal');
    fs.mkdirSync(path.join(propDir, 'raw'), { recursive: true });
    const propIdx = path.join(propDir, 'source-index.json');
    assert.equal((await runFc(['ledger', 'init', propIdx, '--source-root', 'raw'])).status, 0);
    const impRes = await runFc(['ledger', 'import-analysis', propIdx, '--from-analysis', runDir, '--stamp', '--strict-files']);
    assert.equal(impRes.status, 0, `import-analysis failed:\n${impRes.stdout}\n${impRes.stderr}`);
    const propDoc = JSON.parse(fs.readFileSync(propIdx, 'utf8'));
    assert.equal(propDoc.sources[0].provenance, 'verified_derived');
    assert.ok(
      propDoc.blind_spots.some((b) => b.gap_scope === '2026年5–12月与华南渠道缺失'),
      `expected inherited blind spot in proposal source-index: ${JSON.stringify(propDoc.blind_spots)}`,
    );

    // Downstream fact-check surface recognizes computed stats (15.9%, 95, 1500) and catches drift (88.8%)!
    const deckPath = path.join(propDir, 'deck.md');
    fs.writeFileSync(deckPath, '# 渠道提案\n\nA 渠道 95 篇，B 渠道占比 15.9%，3 月峰值 1,500；虚构数字 88.8%。\n', 'utf8');
    const surfRes = await runFc(['surface', deckPath, '--source-index', propIdx]);
    assert.equal(surfRes.status, 0, `surface failed: ${surfRes.stderr}`);
    const orphans = (JSON.parse(surfRes.stdout).unmatched_in_sources || []).map((u) => u.surface);
    assert.equal(orphans.includes('95'), false, `95 should match verified_analysis; orphans=${JSON.stringify(orphans)}`);
    assert.equal(orphans.includes('15.9'), false, `15.9% should match verified_analysis 0.1593; orphans=${JSON.stringify(orphans)}`);
    assert.equal(orphans.includes('1,500'), false, `1,500 should match verified_analysis; orphans=${JSON.stringify(orphans)}`);
    assert.equal(orphans.includes('88.8'), true, `fabricated 88.8 must be caught as orphan; orphans=${JSON.stringify(orphans)}`);

    // 2. Quick tier with --register-handoff auto-creates minimal source-index.json + verified-analysis.json
    const quickDir = path.join(tmp, 'quick-handoff');
    fs.mkdirSync(quickDir, { recursive: true });
    assert.equal((await runQuanti(['inspect', csvPath, '--output', path.join(quickDir, 'data-profile.json')])).status, 0);
    const qProf = JSON.parse(fs.readFileSync(path.join(quickDir, 'data-profile.json'), 'utf8'));
    const qPlan = makePlan({ tier: 'quick' });
    const qPlanText = JSON.stringify(qPlan, null, 2);
    fs.writeFileSync(path.join(quickDir, 'plan.json'), qPlanText);
    fs.writeFileSync(
      path.join(quickDir, 'analysis-results.json'),
      JSON.stringify(makeResults(sha256(qPlanText), qProf.snapshot.sha256, null), null, 2),
    );
    fs.writeFileSync(path.join(quickDir, 'report-spec.json'), JSON.stringify(makeReportSpec({ tier: 'quick' }), null, 2));
    assert.equal((await runQuanti(['render', quickDir])).status, 0);
    assert.equal(fs.existsSync(path.join(quickDir, 'source-index.json')), false);

    const qFinal = await runQuanti(['check', quickDir, '--stage', 'final', '--register-handoff', '--provenance', 'source', '--json']);
    assert.equal(qFinal.status, 0, `quick --register-handoff failed:\n${qFinal.stdout}\n${qFinal.stderr}`);
    const qReport = JSON.parse(qFinal.stdout);
    assert.equal(qReport.handoff?.registered, true);
    assert.equal(qReport.handoff?.provenance, 'verified_derived');
    assert.ok(fs.existsSync(path.join(quickDir, 'source-index.json')), 'Quick --register-handoff must auto-create source-index.json');
    assert.ok(fs.existsSync(path.join(quickDir, 'verified-analysis.json')), 'Quick --register-handoff must create verified-analysis.json');
    const qFcVal = await runFc(['ledger', 'validate', path.join(quickDir, 'source-index.json'), '--strict-files']);
    assert.equal(qFcVal.status, 0, `Quick auto-created source-index failed validate:\n${qFcVal.stdout}\n${qFcVal.stderr}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 5A: judgment_title_consistency allows concise short headlines anchored by judgment_id across preflight, render, and final', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-s5a-'));
  try {
    const runDir = path.join(tmp, 'short-titles');
    const shortSpec = makeReportSpec();
    // Long conditional judgment titles stay in judgments[]
    shortSpec.judgments[0].title = 'A 渠道承担样本主要内容规模，累计笔记量显著高于 B 渠道，但规模差异本身不能说明渠道效果更优';
    shortSpec.judgments[1].title = 'B 渠道高互动集中在 3 月单点，现有均值不足以支持渠道优劣排名（仅四个月度点）';
    // Concise magazine short headlines (<=22 chars) in hero, conclusions, and sections
    shortSpec.hero.headline = 'B 渠道均值受单月峰值扭曲，暂难排名';
    shortSpec.hero.conclusions[0].title = 'A 渠道占样本主体，规模不等同效率';
    shortSpec.hero.conclusions[1].title = '3 月单点推高均值，暂缓渠道排名';
    shortSpec.sections[0].title = 'A 渠道累计 {{metric:a-notes}}，规模不等同效率';
    shortSpec.sections[1].title = 'B 渠道均值对 3 月单点高度敏感';

    setupQuickRun(runDir, { specOverrides: shortSpec });

    const pre = await runQuanti(['check', runDir, '--stage', 'preflight', '--json']);
    assert.equal(pre.status, 0, `concise short headlines should pass preflight:\n${pre.stdout}\n${pre.stderr}`);

    const ren = await runQuanti(['render', runDir]);
    assert.equal(ren.status, 0, `concise short headlines should render cleanly:\n${ren.stdout}\n${ren.stderr}`);

    const html = fs.readFileSync(path.join(runDir, 'analysis-report.html'), 'utf8');
    const md = fs.readFileSync(path.join(runDir, 'analysis-report.md'), 'utf8');
    assert.ok(html.includes('B 渠道均值受单月峰值扭曲，暂难排名'), 'HTML must render concise hero headline');
    assert.ok(md.includes('B 渠道均值受单月峰值扭曲，暂难排名'), 'Markdown must render concise hero headline');
    assert.ok(html.includes('A 渠道占样本主体，规模不等同效率'), 'HTML must render concise conclusion title');
    assert.ok(md.includes('A 渠道累计 95篇，规模不等同效率'), 'Markdown must resolve bound metric in concise section title');

    const fin = await runQuanti(['check', runDir, '--stage', 'final', '--no-handoff', '--json']);
    assert.equal(fin.status, 0, `concise short headlines should pass final check:\n${fin.stdout}\n${fin.stderr}`);

    // Equivalent comparative inversion with swapped subjects ("B 渠道累计笔记量低于 A 渠道") must also pass
    const swapDir = path.join(tmp, 'swap-subjects');
    const swapSpec = makeReportSpec();
    swapSpec.judgments[0].title = 'A 渠道累计笔记量显著高于 B 渠道，反映当前样本构成不均衡';
    swapSpec.sections[0].title = 'B 渠道累计笔记量低于 A 渠道';
    setupQuickRun(swapDir, { specOverrides: swapSpec });
    const swapPre = await runQuanti(['check', swapDir, '--stage', 'preflight', '--json']);
    assert.equal(swapPre.status, 0, `swapped equivalent comparison should pass preflight:\n${swapPre.stdout}\n${swapPre.stderr}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 5B: judgment_title_consistency strictly blocks dangling/missing judgment_id, action_status conflict, direction inversion, cross-judgment metric drift, blank titles, and causal short-title overclaims', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-s5b-'));
  try {
    const blockedCases = [
      ['dangling hero judgment_id', (s) => { s.hero.judgment_id = 'ghost-judgment'; }],
      ['dangling conclusion judgment_id', (s) => { s.hero.conclusions[0].judgment_id = 'ghost-judgment'; }],
      ['dangling section judgment_id', (s) => { s.sections[0].judgment_id = 'ghost-judgment'; }],
      ['missing hero judgment_id', (s) => { delete s.hero.judgment_id; }],
      ['missing conclusion judgment_id', (s) => { delete s.hero.conclusions[0].judgment_id; }],
      ['missing section judgment_id', (s) => { delete s.sections[0].judgment_id; }],
      ['hero.action_status mismatch', (s) => { s.hero.action_status = 'direct'; }],
      ['no-action vs immediate rollout title', (s) => {
        s.sections[0].title = 'A 渠道规模大，建议立即全量加码投放';
      }],
      ['data-needed vs immediate budget shift headline', (s) => {
        s.hero.headline = 'B 渠道表现突出，立即重配预算';
      }],
      ['test-first vs skip-test full rollout title', (s) => {
        s.judgments[0].action_status = 'test-first';
        s.judgments[0].action = '先小步试投验证单篇效率。';
        s.sections[0].title = 'A 渠道领先，跳过验证直接全量上线';
      }],
      ['direct vs no-action refusal title', (s) => {
        s.judgments[0].action_status = 'direct';
        s.judgments[0].action = '扩大 A 渠道常青内容配比。';
        s.sections[0].title = '暂不行动，数据不足无法决策';
      }],
      ['support polarity flip (unsupported vs supported)', (s) => {
        s.hero.headline = 'B 渠道均值足以支持优劣排名';
      }],
      ['trend polarity flip (up vs down)', (s) => {
        s.judgments[0].title = 'A 渠道内容复购率较前期显著上升';
        s.sections[0].title = 'A 渠道内容复购率显著下降';
      }],
      ['trend direct negation flip (up vs not-up)', (s) => {
        s.judgments[0].title = 'A 渠道内容复购率较前期显著上升';
        s.sections[0].title = 'A 渠道内容复购率并未上升';
      }],
      ['comparative polarity flip same subject order (higher vs lower)', (s) => {
        s.judgments[0].title = 'A 渠道累计笔记量高于 B 渠道';
        s.sections[0].title = 'A 渠道累计笔记量低于 B 渠道';
      }],
      ['comparative subject inversion with same comparator (A>B turned into B>A)', (s) => {
        s.judgments[0].title = 'A 渠道累计笔记量高于 B 渠道';
        s.sections[0].title = 'B 渠道累计笔记量高于 A 渠道';
      }],
      ['correlation sign flip (positive vs negative)', (s) => {
        s.judgments[0].title = '内容频次与样本互动率呈正相关';
        s.sections[0].title = '内容频次与样本互动率呈负相关';
      }],
      ['cross-judgment unbound metric in section short title', (s) => {
        s.sections[0].title = 'B 渠道单点 {{metric:b-mar}} 拉高均值';
      }],
      ['whitespace-only explicit headline', (s) => {
        s.hero.headline = '   ';
      }],
    ];

    for (const [label, mutate] of blockedCases) {
      const dir = path.join(tmp, `block-${label.replace(/[^a-z0-9]/gi, '_')}`);
      const spec = makeReportSpec();
      mutate(spec);
      setupQuickRun(dir, { specOverrides: spec });
      const res = await runQuanti(['check', dir, '--stage', 'preflight', '--json']);
      assert.equal(res.status, 1, `expected "${label}" to fail preflight`);
      const parsed = JSON.parse(res.stdout);
      assert.ok(
        parsed.errors.some((e) => e.code === 'judgment_title_consistency'),
        `expected judgment_title_consistency for "${label}", got ${JSON.stringify(parsed.errors)}`,
      );
    }

    // Render must also refuse contradictory short titles
    const badRenderDir = path.join(tmp, 'bad-render');
    const badRenderSpec = makeReportSpec();
    badRenderSpec.hero.headline = 'B 渠道均值足以支持优劣排名';
    setupQuickRun(badRenderDir, { specOverrides: badRenderSpec });
    const badRender = await runQuanti(['render', badRenderDir]);
    assert.notEqual(badRender.status, 0, 'render must refuse contradictory hero headline');

    // Negated full-rollout phrasing on test-first must NOT false-positive
    const negOkDir = path.join(tmp, 'neg-test-first-ok');
    const negOkSpec = makeReportSpec();
    negOkSpec.judgments[0].action_status = 'test-first';
    negOkSpec.judgments[0].action = '先做小步试投验证效率。';
    negOkSpec.sections[0].title = '先小步验证，暂不全量上线';
    setupQuickRun(negOkDir, { specOverrides: negOkSpec });
    const negOk = await runQuanti(['check', negOkDir, '--stage', 'preflight', '--json']);
    assert.equal(negOk.status, 0, `negated rollout phrasing on test-first should pass:\n${negOk.stdout}\n${negOk.stderr}`);

    // Causal overclaim hidden inside concise section title must still be caught by causal_overclaim
    const causalTitleDir = path.join(tmp, 'causal-short-title');
    const causalTitleSpec = makeReportSpec();
    causalTitleSpec.sections[0].title = '高发帖规模直接导致了互动飙升';
    setupQuickRun(causalTitleDir, { specOverrides: causalTitleSpec });
    const causalRes = await runQuanti(['check', causalTitleDir, '--stage', 'preflight', '--json']);
    assert.equal(causalRes.status, 1);
    assert.ok(
      JSON.parse(causalRes.stdout).errors.some((e) => e.code === 'causal_overclaim'),
      `expected causal_overclaim for causal short section title, got ${causalRes.stdout}`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 5C: unbound_prose_number whitelists word-bounded product spec tokens (Speed 2K/4K/8K/3D/5G/1080P) while strictly blocking statistical counts, percentages, fractions, and numeric lookalikes', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-s5c-'));
  try {
    // 1. Positive: legitimate product technical spec tokens pass preflight, render, and final cleanly
    const okDir = path.join(tmp, 'spec-tokens-ok');
    const okSpec = makeReportSpec();
    okSpec.hero.headline = 'Speed 2K 与 4K/8K 机型走势待验证';
    okSpec.hero.answer = '旗舰Speed 2K跑鞋、4K 画质、8K 视频与 3D 打印、5G 套餐在样本中均有讨论，Users prefer Speed 2K. A 渠道累计 {{metric:a-notes}}。';
    okSpec.facts[0].text = 'Speed 2K / 4K 画质 / 8K / 2D / 3D 打印 / 4D / 2G / 3G / 4G / 5G 套餐 / 6G 与 1080P、720P 词边界受控放行，A 渠道累计 {{metric:a-notes}}。';
    okSpec.sections[0].title = 'Speed 2K 与 3D 缓震样本构成';
    okSpec.next_steps = ['补充 Speed 2K 元气配色与 4G/5G 机型单篇明细后复算。'];
    setupQuickRun(okDir, { specOverrides: okSpec });

    const preOk = await runQuanti(['check', okDir, '--stage', 'preflight', '--json']);
    assert.equal(preOk.status, 0, `valid product spec tokens should pass preflight:\n${preOk.stdout}\n${preOk.stderr}`);
    const renOk = await runQuanti(['render', okDir]);
    assert.equal(renOk.status, 0, `valid product spec tokens should render cleanly:\n${renOk.stdout}\n${renOk.stderr}`);
    const finOk = await runQuanti(['check', okDir, '--stage', 'final', '--no-handoff', '--json']);
    assert.equal(finOk.status, 0, `valid product spec tokens should pass final:\n${finOk.stdout}\n${finOk.stderr}`);

    // 2. Negative: metric lookalikes, counts, percentages, fractions, weights, durations, and currency amounts MUST fail unbound_prose_number
    const blockedProse = [
      ['metric thousands 10K/50K', '差评数达 10K，曝光超 50K。'],
      ['metric thousands 5K/12K', '单月预算 5K，累计互动 12K。'],
      ['decimal thousands 2.4K', '环比净增 2.4K 条互动。'],
      ['currency prefix ¥4K / $2K', '旗舰定价 ¥4K，海外售价 $2K。'],
      ['spaced currency ¥ 4K / RMB 4K', '活动门槛 ¥ 4K，代理报价 RMB 4K。'],
      ['currency suffix 4K元 / 2K块 / 4K 元', '客单价约 4K元，起售价 2K块，上限 4K 元。'],
      ['signed/plus/percent +2K / -4K / 2K+ / 4K%', '环比 +2K，同比 -4K，曝光 2K+，异常 4K%。'],
      ['non-spec units 4KB / 5GB / 2Km / 4Kg / 3Days', '缓存 4KB，内存 5GB，距离 2Km，重 4Kg，期 3Days。'],
      ['shoe weights 240g / 15g', '单只鞋重 240g，较上一代轻 15g。'],
      ['retention durations 7D / 30D', '核心用户 7D 留存高于 30D 复购。'],
      ['space-separated 2 K / 5 g', '共筛选 2 K 篇笔记与 5 g 样本。'],
      ['mixed spec token + unbound count/pct/fraction', 'Speed 2K 共有 120 条评论，好评率 82.5%，得分 3/5。'],
      ['quantified lowercase count 流失 4k 人', '本季流失 4k 人导致复购承压。'],
      ['uppercase K with classifier 2K 条评论', '样本池新增 2K 条评论待清洗。'],
      ['lowercase grams 重 5g', '单只鞋垫重 5g 较上一代更轻。'],
      ['lowercase days 留存 3d', '冷启动新客留存 3d 偏低。'],
      ['lowercase 4k without classifier', '低配版本仅支持 4k 导出。'],
      ['quantity prefix before uppercase K 约 4K / 累计 8K', '核心词条累计 8K，覆盖约 4K 样本。'],
    ];

    for (const [label, prose] of blockedProse) {
      const dir = path.join(tmp, `block-${label.replace(/[^a-z0-9]/gi, '_')}`);
      const s = makeReportSpec();
      s.facts[0].text = prose;
      setupQuickRun(dir, { specOverrides: s });
      const res = await runQuanti(['check', dir, '--stage', 'preflight', '--json']);
      assert.equal(res.status, 1, `expected "${label}" to fail unbound_prose_number`);
      const parsed = JSON.parse(res.stdout);
      assert.ok(
        parsed.errors.some((e) => e.code === 'unbound_prose_number'),
        `expected unbound_prose_number for "${label}", got ${JSON.stringify(parsed.errors)}`,
      );
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 2F: renaming plan.context_id (even after cleaning old report/manifest or with null audit_layer.path same-project verified_analysis) never self-locks design/preflight/final or pollutes derived_from_sources', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-ctx-rename-'));
  try {
    const csvPath = path.join(tmp, 'raw.csv');
    fs.writeFileSync(csvPath, 'note_id,channel,notes,engagement\nn1,A,95,720\nn2,B,18,1500\n', 'utf8');
    const runDir = path.join(tmp, 'run');
    fs.mkdirSync(runDir, { recursive: true });

    assert.equal((await runQuanti(['inspect', csvPath, '--output', path.join(runDir, 'data-profile.json')])).status, 0);
    const prof = JSON.parse(fs.readFileSync(path.join(runDir, 'data-profile.json'), 'utf8'));
    const cfgPath = path.join(tmp, 'inputs.json');
    fs.writeFileSync(cfgPath, JSON.stringify([
      { path: csvPath, source_id: 'src-raw', provenance: 'source', coverage: 'full', role: '一手渠道汇总' },
    ]), 'utf8');
    assert.equal(
      (await runQuanti([
        'normalize', '--inputs-config', cfgPath,
        '--output', path.join(runDir, 'analysis-dataset.jsonl'),
        '--manifest', path.join(runDir, 'dataset-manifest.json'),
        '--source-index', path.join(runDir, 'source-index.json'),
        '--source-snapshot', prof.snapshot.sha256,
      ])).status,
      0,
    );

    fs.writeFileSync(path.join(runDir, 'plan.json'), JSON.stringify(makePlan({ tier: 'standard', context_id: 'ctx-v1' }), null, 2));
    await runComputeFixture(runDir);
    fs.writeFileSync(path.join(runDir, 'report-spec.json'), JSON.stringify(makeReportSpec({ tier: 'standard', context_id: 'ctx-v1' }), null, 2));
    assert.equal((await runQuanti(['render', runDir])).status, 0);
    const fin1 = await runQuanti(['check', runDir, '--stage', 'final', '--json']);
    assert.equal(fin1.status, 0, `initial final check failed:\n${fin1.stdout}\n${fin1.stderr}`);

    // Also simulate a historical same-project verified_analysis entry with null audit_layer.path (no upstream_source_index)
    const siPath = path.join(runDir, 'source-index.json');
    const siDoc1 = JSON.parse(fs.readFileSync(siPath, 'utf8'));
    const selfEntry = structuredClone(siDoc1.sources.find((s) => s.source_id === 'quanti-ctx-v1'));
    selfEntry.source_id = 'quanti-legacy-self';
    selfEntry.audit_layer.path = null;
    selfEntry.audit_layer.sha256 = null;
    siDoc1.sources.push(selfEntry);
    fs.writeFileSync(siPath, `${JSON.stringify(siDoc1, null, 2)}\n`, 'utf8');
    assert.equal((await invokeFactCheck(['ledger', 'validate', siPath, '--stamp', '--strict-files'])).status, 0);

    // Rename context_id -> ctx-v2 and remove stale rendered outputs before design/preflight re-checks
    fs.rmSync(path.join(runDir, 'analysis-report.md'), { force: true });
    fs.rmSync(path.join(runDir, 'analysis-report.html'), { force: true });
    fs.rmSync(path.join(runDir, 'verified-analysis.json'), { force: true });
    fs.writeFileSync(path.join(runDir, 'plan.json'), JSON.stringify(makePlan({ tier: 'standard', context_id: 'ctx-v2' }), null, 2));
    fs.writeFileSync(path.join(runDir, 'report-spec.json'), JSON.stringify(makeReportSpec({ tier: 'standard', context_id: 'ctx-v2' }), null, 2));

    const des2 = await runQuanti(['check', runDir, '--stage', 'design', '--json']);
    assert.equal(des2.status, 0, `design check after context_id rename self-locked:\n${des2.stdout}\n${des2.stderr}`);

    await runComputeFixture(runDir);
    const pre2 = await runQuanti(['check', runDir, '--stage', 'preflight', '--json']);
    assert.equal(pre2.status, 0, `preflight check after context_id rename self-locked:\n${pre2.stdout}\n${pre2.stderr}`);

    assert.equal((await runQuanti(['render', runDir])).status, 0);
    const fin2 = await runQuanti(['check', runDir, '--stage', 'final', '--json']);
    assert.equal(fin2.status, 0, `final check after context_id rename self-locked:\n${fin2.stdout}\n${fin2.stderr}`);

    const va2 = JSON.parse(fs.readFileSync(path.join(runDir, 'verified-analysis.json'), 'utf8'));
    assert.equal(va2.source_id, 'quanti-ctx-v2');
    assert.deepEqual(va2.derived_from_sources, ['src-raw'], `derived_from_sources must exclude all same-project verified_analysis entries, got ${JSON.stringify(va2.derived_from_sources)}`);
    const siDoc2 = JSON.parse(fs.readFileSync(siPath, 'utf8'));
    assert.deepEqual(siDoc2.sources.map((s) => s.source_id), ['src-raw', 'quanti-ctx-v2']);
    assert.equal((await invokeFactCheck(['ledger', 'validate', siPath, '--strict-files'])).status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 2G: IV first-stage relevance (p < 0.05 or F >= 10) vs SRM/balance (p >= 0.05) and honest exploratory downgrade when causal diagnostics fail', async () => {
  const checkCore = await import('./lib/check-core.mjs');
  assert.equal(typeof checkCore.classifyDiagnosticResult, 'function', 'check-core.mjs must export classifyDiagnosticResult');

  // 1. Defect A: IV first-stage / weak-IV relevance direction vs SRM / pretrend / balance direction
  assert.equal(checkCore.classifyDiagnosticResult('iv-first-stage-p', { kind: 'scalar', value: 0.001 }), 'pass');
  assert.equal(checkCore.classifyDiagnosticResult('iv-first-stage-p', { kind: 'scalar', value: 0.42 }), 'fail');
  assert.equal(checkCore.classifyDiagnosticResult('weak_iv_p_value', { kind: 'scalar', value: 0.001 }), 'pass');
  assert.equal(checkCore.classifyDiagnosticResult('weak_iv_p_value', { kind: 'scalar', value: 0.42 }), 'fail');
  assert.equal(checkCore.classifyDiagnosticResult('iv-first-stage-f', { kind: 'scalar', value: 18.4 }), 'pass');
  assert.equal(checkCore.classifyDiagnosticResult('iv-first-stage-f', { kind: 'scalar', value: 4.2 }), 'fail');
  assert.equal(checkCore.classifyDiagnosticResult('weak_iv_f_stat', { kind: 'scalar', value: 18.4 }), 'pass');
  assert.equal(checkCore.classifyDiagnosticResult('weak_iv_f_stat', { kind: 'scalar', value: 4.2 }), 'fail');
  assert.equal(checkCore.classifyDiagnosticResult('srm-p-value', { kind: 'scalar', value: 0.001 }), 'fail');
  assert.equal(checkCore.classifyDiagnosticResult('srm-p-value', { kind: 'scalar', value: 0.50 }), 'pass');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-s2g-'));
  try {
    const causalSpec = makeReportSpec();
    causalSpec.judgments[0].interpretation = '高发帖频率直接导致了互动效率提升，证明了投放规模的因果效应。';

    // End-to-end IV check: strong IV (p=0.001, F=18.4) PASSES; weak IV (p=0.42 or F=4.2) FAILS
    const ivPassDir = path.join(tmp, 'iv-pass');
    setupQuickRun(ivPassDir, {
      planOverrides: {
        causal_design: 'iv',
        causal_diagnostics: {
          required_checks: ['first_stage'],
          result_ids: ['iv-first-stage-p', 'iv-first-stage-f'],
          verified: true,
          summary: '一阶段相关性 F=18.4 >= 10 且 p=0.001 < 0.05 拒绝弱工具变量',
        },
      },
      extraResults: {
        'iv-first-stage-p': { contract_id: 'monthly-engagement', kind: 'scalar', value: 0.001 },
        'iv-first-stage-f': { contract_id: 'monthly-engagement', kind: 'scalar', value: 18.4 },
      },
      specOverrides: causalSpec,
    });
    const rIvPass = await runQuanti(['check', ivPassDir, '--stage', 'preflight']);
    assert.equal(rIvPass.status, 0, `strong IV first-stage should pass:\n${rIvPass.stdout}\n${rIvPass.stderr}`);

    const ivWeakPDir = path.join(tmp, 'iv-weak-p');
    setupQuickRun(ivWeakPDir, {
      planOverrides: {
        causal_design: 'iv',
        causal_diagnostics: {
          required_checks: ['first_stage'],
          result_ids: ['iv-first-stage-p'],
          verified: true,
          summary: '弱工具变量 p=0.42 >= 0.05 伪称通过',
        },
      },
      extraResults: {
        'iv-first-stage-p': { contract_id: 'monthly-engagement', kind: 'scalar', value: 0.42 },
      },
      specOverrides: causalSpec,
    });
    const rIvWeakP = await runQuanti(['check', ivWeakPDir, '--stage', 'preflight', '--json']);
    assert.equal(rIvWeakP.status, 1, 'weak IV first-stage p=0.42 MUST fail');

    const ivWeakFDir = path.join(tmp, 'iv-weak-f');
    setupQuickRun(ivWeakFDir, {
      planOverrides: {
        causal_design: 'iv',
        causal_diagnostics: {
          required_checks: ['first_stage'],
          result_ids: ['iv-first-stage-f'],
          verified: true,
          summary: '弱工具变量 F=4.2 < 10 伪称通过',
        },
      },
      extraResults: {
        'iv-first-stage-f': { contract_id: 'monthly-engagement', kind: 'scalar', value: 4.2 },
      },
      specOverrides: causalSpec,
    });
    const rIvWeakF = await runQuanti(['check', ivWeakFDir, '--stage', 'preflight', '--json']);
    assert.equal(rIvWeakF.status, 1, 'weak IV first-stage F=4.2 < 10 MUST fail');

    // 2. Defect B: Honest downgrade path when causal diagnostics fail or are missing
    //   (i) Negative: SRM failed (p=0.001), observational wording (0 causal overclaims), BUT judgments NOT downgraded to exploratory -> MUST FAIL
    const notExploratoryDir = path.join(tmp, 'srm-fail-not-exploratory');
    setupQuickRun(notExploratoryDir, {
      planOverrides: {
        causal_design: 'ab-test',
        causal_diagnostics: {
          required_checks: ['srm'],
          result_ids: ['srm-p-value'],
          verified: false,
          summary: 'SRM p=0.001 发生分流失衡',
        },
      },
      extraResults: {
        'srm-p-value': { contract_id: 'monthly-engagement', kind: 'scalar', value: 0.001 },
      },
      // Default makeReportSpec() has observational wording, but judgments[0].claim_status='verified' & judgments[1]='conditional'
    });
    const rNotExploratory = await runQuanti(['check', notExploratoryDir, '--stage', 'preflight', '--json']);
    assert.equal(rNotExploratory.status, 1, 'failed causal diagnostics with non-exploratory claim_status MUST fail');
    const notExpErrs = JSON.parse(rNotExploratory.stdout).errors;
    assert.ok(
      notExpErrs.some((e) => e.code === 'causal_exploratory_lock' || e.code === 'causal_diagnostics_missing'),
      `expected causal exploratory lock error, got ${JSON.stringify(notExpErrs)}`,
    );

    //   (ii) Negative: SRM failed (p=0.001), ALL judgments downgraded to exploratory, BUT prose still makes causal overclaims -> MUST FAIL
    const exploratoryWithOverclaimDir = path.join(tmp, 'srm-fail-exploratory-overclaim');
    const expOverclaimSpec = makeReportSpec();
    for (const j of expOverclaimSpec.judgments) {
      j.claim_status = 'exploratory';
      if (j.action_status === 'direct') j.action_status = 'test-first';
    }
    expOverclaimSpec.judgments[0].interpretation = '实验组投放直接导致了转化率飙升，证明了因果效应。';
    setupQuickRun(exploratoryWithOverclaimDir, {
      planOverrides: {
        causal_design: 'ab-test',
        causal_diagnostics: {
          required_checks: ['srm'],
          result_ids: ['srm-p-value'],
          verified: false,
          summary: 'SRM p=0.001 发生分流失衡',
        },
      },
      extraResults: {
        'srm-p-value': { contract_id: 'monthly-engagement', kind: 'scalar', value: 0.001 },
      },
      specOverrides: expOverclaimSpec,
    });
    const rExpOverclaim = await runQuanti(['check', exploratoryWithOverclaimDir, '--stage', 'preflight', '--json']);
    assert.equal(rExpOverclaim.status, 1, 'exploratory judgments that still assert causal overclaim verbs MUST fail');
    assert.ok(JSON.parse(rExpOverclaim.stdout).errors.some((e) => e.code === 'causal_overclaim'));

    //   (iii) Positive: SRM failed (p=0.001), analyst honestly uses observational associative wording (0 causal overclaims)
    //         AND locks ALL judgments to claim_status='exploratory' -> MUST PASS with exploratory warning!
    const honestDowngradeDir = path.join(tmp, 'srm-fail-honest-exploratory');
    const honestExpSpec = makeReportSpec();
    for (const j of honestExpSpec.judgments) {
      j.claim_status = 'exploratory';
      if (j.action_status === 'direct') j.action_status = 'test-first';
    }
    setupQuickRun(honestDowngradeDir, {
      planOverrides: {
        causal_design: 'ab-test',
        causal_diagnostics: {
          required_checks: ['srm'],
          result_ids: ['srm-p-value'],
          verified: false,
          summary: 'SRM p=0.001 发生分流失衡，全篇退回观察性探索复盘',
        },
      },
      extraResults: {
        'srm-p-value': { contract_id: 'monthly-engagement', kind: 'scalar', value: 0.001 },
      },
      specOverrides: honestExpSpec,
    });
    const rHonest = await runQuanti(['check', honestDowngradeDir, '--stage', 'preflight', '--json']);
    assert.equal(rHonest.status, 0, `honestly downgraded exploratory run should pass without deadlock:\n${rHonest.stdout}\n${rHonest.stderr}`);
    const honestPayload = JSON.parse(rHonest.stdout);
    assert.equal(honestPayload.valid, true);
    assert.ok(
      honestPayload.warnings.some((w) => /exploratory|探索性降级/.test(w)),
      `expected exploratory downgrade warning in check output, got ${JSON.stringify(honestPayload.warnings)}`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 2H (v4.0): verified quantitative outputs explicitly materialize derived ratio/rate scalars and block bare numerator/denominator entries so fact-check surface matches cleanly with zero special-casing', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-slice2h-ratio-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // 1. coded_corpus_quant.py explicitly materializes percentage (including 100% edge case) alongside value
  const codedCsv = path.join(tmp, 'coded.csv');
  fs.writeFileSync(codedCsv, [
    'record_id,primary_code,code__alpha,code__beta',
    'r1,主题甲,1,1',
    'r2,主题甲,1,0',
    'r3,主题甲,1,1',
    'r4,主题乙,1,0',
    'r5,主题乙,1,0',
    'r6,主题甲,1,1',
    'r7,主题甲,1,0',
    'r8,主题乙,1,0',
  ].join('\n') + '\n', 'utf8');
  const codedRun = path.join(tmp, 'coded-run');
  fs.mkdirSync(codedRun, { recursive: true });
  assert.equal((await runQuanti(['inspect', codedCsv, '--output', path.join(codedRun, 'data-profile.json')])).status, 0);
  assert.equal((await runQuanti(['normalize', codedCsv, '--output', codedRun, '--provenance', 'source'])).status, 0);
  const codedPlan = makePlan({ tier: 'standard', context_id: 'coded-ratio-mat' });
  codedPlan.metric_contracts.push({
    contract_id: 'coded-prevalence',
    observation_unit: '编码记录',
    definition: '各主题占比',
    denominator: '总编码记录数',
    allowed_uses: ['主题占比对比'],
    forbidden_uses: ['因果推断'],
  });
  fs.writeFileSync(path.join(codedRun, 'plan.json'), JSON.stringify(codedPlan, null, 2));
  const templatePath = path.join(ROOT, 'references', 'stats-templates', 'coded_corpus_quant.py');
  const compTpl = await runQuanti([
    'compute',
    '--script', templatePath,
    '--run-dir', codedRun,
    '--',
    '--contract-id', 'coded-prevalence',
  ]);
  assert.equal(compTpl.status, 0, `coded_corpus_quant compute failed:\n${compTpl.stderr}\n${compTpl.stdout}`);
  const codedResDoc = JSON.parse(fs.readFileSync(path.join(codedRun, 'analysis-results.json'), 'utf8'));
  const primarySeries = codedResDoc.results['primary-code-series']?.value ?? [];
  const themeA = primarySeries.find((x) => x.label === '主题甲');
  assert.equal(themeA?.value, 0.625);
  assert.equal(themeA?.percentage, 62.5, 'primary-code-series MUST explicitly materialize percentage scalar');
  const mlSeries = codedResDoc.results['multilabel-theme-series']?.value ?? [];
  const mlAlpha = mlSeries.find((x) => x.label === 'alpha');
  assert.equal(mlAlpha?.value, 1);
  assert.equal(mlAlpha?.percentage, 100, 'multilabel-theme-series MUST materialize percentage=100 for 100% coverage');

  // Verify downstream fact-check surface matches 62.5%, 37.5%, AND 100% from analysis-results.json alone (zero box-internal special-casing!)
  const surfRun = path.join(tmp, 'surf-only');
  fs.mkdirSync(surfRun, { recursive: true });
  fs.copyFileSync(path.join(codedRun, 'analysis-results.json'), path.join(surfRun, 'analysis-results.json'));
  fs.writeFileSync(path.join(surfRun, 'stub-report.md'), '# Stub Report\n\n仅占位正文不含百分比。\n', 'utf8');
  fs.writeFileSync(path.join(surfRun, 'raw.csv'), 'a\n1\n', 'utf8');
  const surfSi = path.join(surfRun, 'source-index.json');
  assert.equal((await invokeFactCheck(['ledger', 'init', surfSi, '--source-root', '.'])).status, 0);
  assert.equal((await invokeFactCheck(['ledger', 'register', surfSi, '--id', 'raw-src', '--path', 'raw.csv', '--provenance', 'source', '--stamp', '--strict-files'])).status, 0);
  fs.writeFileSync(path.join(surfRun, 'verified-analysis.json'), JSON.stringify({
    contract_version: 'verified-analysis/1.0.0',
    source_id: 'va-coded-ratios',
    report_path: 'stub-report.md',
    source_index: 'source-index.json',
    derived_from_sources: ['raw-src'],
    artifacts: [
      { role: 'analysis_results', path: 'analysis-results.json' },
      { role: 'report_markdown', path: 'stub-report.md' },
    ],
  }, null, 2));
  assert.equal((await invokeFactCheck(['ledger', 'register', surfSi, '--json-stdin', '--stamp', '--strict-files'], {
    stdin: JSON.stringify({
      source_id: 'va-coded-ratios',
      origin: { path: 'stub-report.md' },
      provenance: 'verified_derived',
      coverage: { status: 'full', read_scope: null, reason: null, impact_if_incomplete: null },
      audit_layer: {
        mode: 'verified_analysis',
        path: 'verified-analysis.json',
        method: 'planners-quanti-box/v4',
        artifacts: [
          { role: 'analysis_results', path: 'analysis-results.json' },
          { role: 'report_markdown', path: 'stub-report.md' },
        ],
        derived_from_sources: ['raw-src'],
      },
    }),
  })).status, 0);
  const draftMd = path.join(surfRun, 'draft.md');
  fs.writeFileSync(draftMd, '# 摘要\n\n主题甲占比 62.5%，主题乙占比 37.5%，全量标签 alpha 覆盖率达 100%。\n', 'utf8');
  const surfCheck = await invokeFactCheck(['surface', draftMd, '--source-index', surfSi]);
  assert.equal(surfCheck.status, 0, `fact-check surface failed: ${surfCheck.stderr}`);
  assert.deepEqual(
    JSON.parse(surfCheck.stdout).unmatched_in_sources,
    [],
    `materialized ratio/percentage scalars (62.5%, 37.5%, 100%) MUST match cleanly in fact-check surface with zero orphans`,
  );

  // 2. Bare { numerator, denominator } series entry WITHOUT materialized scalar MUST be rejected by compute AND check
  const bareDir = path.join(tmp, 'bare-ratio');
  fs.mkdirSync(path.join(bareDir, 'work'), { recursive: true });
  const bareCsv = path.join(tmp, 'bare.csv');
  fs.writeFileSync(bareCsv, 'id,val\n1,10\n2,20\n', 'utf8');
  assert.equal((await runQuanti(['inspect', bareCsv, '--output', path.join(bareDir, 'data-profile.json')])).status, 0);
  const bareProf = JSON.parse(fs.readFileSync(path.join(bareDir, 'data-profile.json'), 'utf8'));
  const barePlan = makePlan({ tier: 'quick', context_id: 'bare-ratio-test' });
  fs.writeFileSync(path.join(bareDir, 'plan.json'), JSON.stringify(barePlan, null, 2));
  const bareScript = path.join(bareDir, 'work', 'bare.mjs');
  fs.writeFileSync(bareScript, `
import fs from 'node:fs';
fs.writeFileSync(process.env.QUANTI_OUT, JSON.stringify({
  schema_version: '3.1',
  input: { transformation_version: 'bare-v1' },
  results: {
    'channel-notes-series': {
      contract_id: 'channel-note-count',
      kind: 'series',
      value: [{ label: 'A', numerator: 78, denominator: 120 }],
    },
  },
}));
`, 'utf8');
  const bareComp = await runQuanti(['compute', '--script', bareScript, '--run-dir', bareDir]);
  assert.notEqual(bareComp.status, 0, 'quanti compute MUST reject bare { numerator, denominator } without materialized scalar');
  assert.match(bareComp.stderr + bareComp.stdout, /numerator|denominator|物化/);

  // Hand-written analysis-results.json with bare { numerator, denominator } is also blocked by check --stage preflight
  const barePlanSha = sha256(fs.readFileSync(path.join(bareDir, 'plan.json'), 'utf8'));
  fs.writeFileSync(path.join(bareDir, 'analysis-results.json'), JSON.stringify({
    schema_version: '3.1',
    input: { data_snapshot_sha256: bareProf.snapshot.sha256, plan_sha256: barePlanSha, dataset_manifest_sha256: null, transformation_version: 'manual' },
    results: {
      ...makeResults(bareProf.snapshot.sha256, barePlanSha).results,
      'bare-ratio-series': {
        contract_id: 'channel-note-count',
        kind: 'series',
        value: [{ label: 'A', numerator: 78, denominator: 120 }],
      },
    },
  }, null, 2));
  fs.writeFileSync(path.join(bareDir, 'report-spec.json'), JSON.stringify(makeReportSpec({ tier: 'quick', context_id: 'bare-ratio-test' }), null, 2));
  const bareChk = await runQuanti(['check', bareDir, '--stage', 'preflight', '--json']);
  assert.equal(bareChk.status, 1, 'quanti check MUST block bare { numerator, denominator } without materialized scalar');
  assert.ok(
    JSON.parse(bareChk.stdout).errors.some((e) => e.code === 'unmaterialized_ratio_result'),
    `expected unmaterialized_ratio_result error, got ${bareChk.stdout}`,
  );
});






