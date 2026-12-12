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

test('Slice 2C: Gate 6 blocks failed facts in judgments, Chinese classification bypass, fabricated row_id, and unpassed audit without exploratory lock', async () => {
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

    // 6b. Chinese method name ("小红书内容分类") with classification_enabled=false STILL triggers classification audit!
    const zhClassDir = path.join(tmp, 'zh-class');
    setupQuickRun(zhClassDir, {
      planOverrides: { primary_method: '小红书内容文本分类', classification_enabled: false },
    });
    const r6b = await runQuanti(['check', zhClassDir, '--stage', 'preflight', '--json']);
    assert.equal(r6b.status, 1);
    assert.ok(JSON.parse(r6b.stdout).errors.some((e) => e.code === 'classification_audit_missing'));

    // 6c. Real normalized dataset + classification_enabled=true -> verify row_id binding, 2 rounds, baseline alignment, exploratory lock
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

    // Real row_ids, but Round 2 fails agreement threshold (50% < 85%) while status claims 'passed' -> HARD FAIL
    const failThresholdAudit = {
      schema_version: '2.0',
      sample_plan: '两轮分层复核',
      agreement_threshold: 0.85,
      review_rounds: [
        {
          round: 1,
          sampled_rows: [
            { row_id: realIds[0], initial_label: '测评', reviewed_label: '种草', agreed: false, note: '首轮误判' },
            { row_id: realIds[1], initial_label: '开箱', reviewed_label: '开箱', agreed: true, note: '一致' },
          ],
        },
        {
          round: 2,
          sampled_rows: [
            { row_id: realIds[2], initial_label: '测评', reviewed_label: '种草', agreed: false, note: '二轮仍有分歧' },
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

    // Lock all judgments to exploratory (and non-direct) -> PASSES!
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

    // Round 2 passes (100%), BUT baseline blind alignment fails (0.65 < 0.80) while claiming passed -> HARD FAIL
    const failBaselineAudit = {
      schema_version: '2.0',
      sample_plan: '两轮分层复核 + baseline 盲对齐',
      agreement_threshold: 0.85,
      review_rounds: [
        { round: 1, sampled_rows: [{ row_id: realIds[0], initial_label: '测评', reviewed_label: '测评', agreed: true, note: '一致' }] },
        { round: 2, sampled_rows: [{ row_id: realIds[1], initial_label: '开箱', reviewed_label: '开箱', agreed: true, note: '一致' }] },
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
    const recIdPassAudit = {
      schema_version: '2.0',
      sample_plan: '使用规范主键 record_id 执行两轮分层抽样复核',
      agreement_threshold: 0.85,
      review_rounds: [
        { round: 1, sampled_rows: [{ record_id: realRecordIds[0], initial_label: '测评', reviewed_label: '测评', agreed: true, note: '一致' }] },
        { round: 2, sampled_rows: [{ record_id: realRecordIds[1], initial_label: '开箱', reviewed_label: '开箱', agreed: true, note: '一致' }] },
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
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 2D: Gates 7 & 8 verify computation_trace tampering/drift, confirmation_scope presence, and causal overclaim guard', async () => {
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

    // Gate 8b: Causal overclaim without causal identification design -> HARD FAIL
    const causalDir = path.join(tmp, 'causal-overclaim');
    const causalSpec = makeReportSpec();
    causalSpec.judgments[0].interpretation = '高发帖频率直接导致了互动效率提升，证明了投放规模的因果效应。';
    setupQuickRun(causalDir, { specOverrides: causalSpec });
    const r8b = await runQuanti(['check', causalDir, '--stage', 'preflight', '--json']);
    assert.equal(r8b.status, 1);
    assert.ok(JSON.parse(r8b.stdout).errors.some((e) => e.code === 'causal_overclaim'));

    // Explicit causal_design='ab-test' allows causal wording
    const rctDir = path.join(tmp, 'causal-rct');
    setupQuickRun(rctDir, {
      planOverrides: { causal_design: 'ab-test' },
      specOverrides: causalSpec,
    });
    assert.equal((await runQuanti(['check', rctDir, '--stage', 'preflight'])).status, 0);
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
    const artPaths = vaManifest.analysis_artifacts.map((a) => (typeof a === 'string' ? a : a.path));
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
    assert.equal((await invokeFactCheck(['ledger', 'stamp', siPath, '--strict-files'])).status, 0);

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






