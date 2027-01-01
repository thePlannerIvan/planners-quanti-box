#!/usr/bin/env node
/**
 * Black-box post-delivery spatial annotation round-trip tests (Deliverable 2):
 *
 * Covers BOTH planners-quali-box (`report.html`) AND planners-quanti-box (`analysis-report.html`):
 *   1. Invokes external `planners-annotate/scripts/annotate.mjs --entry <htmlPath> --json`;
 *   2. Verifies exit 0, ordinary surface, and `validate-surface.mjs` PASS;
 *   3. Verifies original HTML SHA-256 bytes are 100% UNCHANGED;
 *   4. Verifies deterministic `<meta name="artifact-version">` SHA-256 fingerprint and zero web-storage usage;
 *   5. Simulates receiving `artifact-annotations/1` `text-edit` feedback, writes the edit back to
 *      `report-spec.json`, re-runs `render` + `check`, and verifies HTML + Markdown stay 100% synced
 *      while `<meta name="artifact-version">` updates deterministically.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { moduleScript } from './lib/planners-modules.mjs';

const QUANTI_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const QUANTI_CLI = path.join(QUANTI_ROOT, 'scripts', 'quanti.mjs');
const QUALI_ROOT = path.resolve(QUANTI_ROOT, '..', 'planners-quali-box');
const QUALI_CLI = path.join(QUALI_ROOT, 'scripts', 'quali.mjs');
const FACT_CHECK_CLI = moduleScript('planners-fact-check', 'scripts/fact-check.mjs');
const REVIEW_CORE_ROOT = path.resolve(QUANTI_ROOT, '..', '..', '00-system', 'planners-review-core');
const ANNOTATE_CLI = path.resolve(REVIEW_CORE_ROOT, '..', 'planners-annotate', 'scripts', 'annotate.mjs');
const VALIDATE_SURFACE_CLI = path.join(REVIEW_CORE_ROOT, 'scripts', 'validate-surface.mjs');

function runNode(script, args, { cwd = QUANTI_ROOT } = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function readArtifactVersion(html) {
  const m = html.match(/<meta\s+name=["']artifact-version["']\s+content=["']([^"']+)["']/i);
  return m ? m[1] : null;
}

function rmDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function assertCleanStaticArtifact(htmlPath, versionPattern) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const version = readArtifactVersion(html);
  assert.ok(version && versionPattern.test(version), `expected deterministic SHA-256 artifact-version matching ${versionPattern}, got: ${version}`);
  assert.doesNotMatch(html, /\b(?:localStorage|sessionStorage)\b/, 'delivered HTML must have zero web storage usage');
  return version;
}

function verifyAnnotationCopy(htmlPath, cwd) {
  const shaBefore = sha256File(htmlPath);
  const openRes = runNode(ANNOTATE_CLI, ['--entry', htmlPath, '--json'], { cwd });
  assert.equal(openRes.status, 0, `annotate.mjs failed: ${openRes.stderr}\n${openRes.stdout}`);
  const receipt = JSON.parse(openRes.stdout);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.source, htmlPath);
  assert.ok(receipt.surface && fs.existsSync(receipt.surface), 'surface descriptor must exist on disk');

  // Official validator must pass cleanly
  const valRes = runNode(VALIDATE_SURFACE_CLI, [receipt.surface], { cwd });
  assert.equal(valRes.status, 0, `validate-surface.mjs failed: ${valRes.stderr}\n${valRes.stdout}`);
  const valJson = JSON.parse(valRes.stdout);
  assert.equal(valJson.valid, true);

  const surfaceDoc = JSON.parse(fs.readFileSync(receipt.surface, 'utf8'));
  assert.equal(surfaceDoc.annotate, undefined);
  assert.notEqual(surfaceDoc.entry, path.basename(htmlPath));
  assert.match(fs.readFileSync(receipt.entry, 'utf8'), /ReviewAnnotate/);
  assert.equal(surfaceDoc.contract_version, ['review', 'surface/2.0.0'].join('-'));

  // Original HTML bytes MUST be 100% UNCHANGED!
  const shaAfter = sha256File(htmlPath);
  assert.equal(shaAfter, shaBefore, 'annotate.mjs MUST NOT mutate a single byte of the original HTML');

  return receipt;
}

function qualiSupportsV4() {
  if (!fs.existsSync(QUALI_CLI)) return false;
  const res = runNode(QUALI_CLI, ['ingest', '--help']);
  return res.status === 0 && /source-index\/4\.0\.0|unverified_summary/.test(res.stdout || '');
}

test('Quali report.html: annotate zero-mutation, deterministic artifact-version, and text-edit write-back to report-spec.json', (t) => {
  if (!qualiSupportsV4()) {
    t.skip('sibling planners-quali-box not yet on source-index/4.0.0 in this worktree');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'open-art-quali-'));
  t.after(() => rmDir(tmp));

  const rawDir = path.join(tmp, 'raw');
  const runDir = path.join(tmp, 'quali-run');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });

  fs.writeFileSync(path.join(rawDir, 'open.csv'), [
    'id,author,role,thread,segment,time,body,note',
    'r1,用户甲,survey_open_ended,th-1,贬损者,2026-03-01,自动续费前没有提醒，扣款后客服等待太久,Q2',
    'r2,用户乙,survey_open_ended,th-2,贬损者,2026-03-02,涨价前没有站内通知，老用户感觉被背刺,Q2',
    'r3,用户丙,survey_open_ended,th-3,推荐者,2026-03-03,年付前两天收到了短信提醒，续费流程清晰,Q2',
  ].join('\n') + '\n', 'utf8');

  const cfgPath = path.join(tmp, 'corpus-config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    datasets: [{
      dataset_id: 'open-q2',
      path: 'raw/open.csv',
      format: 'csv',
      provenance: 'source',
      role: 'Q2 开放题一手原声',
      text_fields: ['body'],
      locator_fields: ['id'],
      actor_field: 'author',
      identity_status: 'verified',
      evidence_role_field: 'role',
      thread_field: 'thread',
      group_field: 'segment',
      timestamp_field: 'time',
      context_fields: ['note', 'segment'],
    }],
  }, null, 2));

  assert.equal(runNode(QUALI_CLI, ['ingest', cfgPath, runDir], { cwd: tmp }).status, 0);

  fs.writeFileSync(path.join(runDir, 'evidence-index.json'), JSON.stringify({
    schema_version: '2.0',
    entries: [
      {
        evidence_id: 'ev-01',
        record_id: 'open-q2__r1',
        source_id: 'open-q2',
        dataset_id: 'open-q2',
        locator: 'r1',
        actor_identity: '用户甲',
        identity_status: 'verified',
        evidence_role: 'survey_open_ended',
        handle: 'E01',
        text: '自动续费前没有提醒，扣款后客服等待太久',
        context: 'Q2 | 贬损者',
      },
      {
        evidence_id: 'ev-02',
        record_id: 'open-q2__r2',
        source_id: 'open-q2',
        dataset_id: 'open-q2',
        locator: 'r2',
        actor_identity: '用户乙',
        identity_status: 'verified',
        evidence_role: 'survey_open_ended',
        handle: 'E02',
        text: '涨价前没有站内通知，老用户感觉被背刺',
        context: 'Q2 | 贬损者',
      },
      {
        evidence_id: 'ev-03',
        record_id: 'open-q2__r3',
        source_id: 'open-q2',
        dataset_id: 'open-q2',
        locator: 'r3',
        actor_identity: '用户丙',
        identity_status: 'verified',
        evidence_role: 'survey_open_ended',
        handle: 'E03',
        text: '年付前两天收到了短信提醒，续费流程清晰',
        context: 'Q2 | 推荐者',
      },
    ],
  }, null, 2));

  fs.writeFileSync(path.join(runDir, 'claim-ledger.json'), JSON.stringify({
    schema_version: '2.0',
    claims: [{
      claim_id: 'C01',
      title: '续费前触达缺口是贬损主因',
      claim: '贬损者反感集中在续费扣款前缺少清晰触达，而非否定核心产品体验。',
      support_ids: ['ev-01', 'ev-02'],
      counter_ids: ['ev-03'],
      confidence: '中',
      confidence_reason: '两条独立贬损者原音支持且有一条推荐者正面反证。',
      boundary: '仅限本批3条先导开放题样本。',
      status: 'approved',
    }],
  }, null, 2));

  fs.writeFileSync(path.join(runDir, 'metrics-ledger.json'), JSON.stringify({
    schema_version: '2.0',
    metrics: [{
      metric_id: 'billing-friction',
      kind: 'ratio',
      label: '续费通知摩擦',
      numerator: 2,
      denominator: 3,
      percentage: 66.7,
      filter: '全部有效开放题（n=3）',
      generation: 'manual calibration count',
      report_tokens: ['2/3', '66.7%'],
    }],
  }, null, 2));

  const oldHeadline = '续费前缺少有效提醒是当前开放题中最突出的体验阻力。';
  const newHeadline = '扣款前双通道提醒缺位是本批开放题的首要体验摩擦点。';

  const specPath = path.join(runDir, 'report-spec.json');
  const spec = {
    schema_version: '2.0',
    method: 'inductive-thematic',
    meta: {
      title: 'Q2 开放题主题诊断',
      subtitle: '围绕续费前触达机制的先导归纳分析',
      method_name: '通用归纳主题分析',
      report_type: '定性主题诊断报告',
      data_scope: 'Q2 问卷开放题',
      date_range: '2026-03-01 至 2026-03-03',
      sample_size: '3 条逻辑记录',
      analysis_date: '2026-12-07',
    },
    executive: {
      headline: oldHeadline,
      summary: '在全部3条样本中，续费通知摩擦占 2/3（66.7%），而提前收到短信提醒的受访者给出正面评价。',
      key_conclusions: [
        '续费通知摩擦（2/3，66.7%）主要体现在扣款前未触达。',
        '短信提前触达的推荐者对续费流程评价顺畅。',
        '当前仅3条先导样本，尚需扩大样本验证。',
      ],
      recommendations: ['在自动续费前增加短信与站内双通道提醒。'],
      overall_confidence: '中',
      decision_boundary: '仅限本批先导开放题诊断，不可直接外推全量用户。',
      confirmation_scope: '已在方案确认（Plan Sign-off）环节确认采用通用归纳主题分析。',
    },
    data_sources: [{
      source_id: 'open-q2',
      label: 'Q2 开放题一手原声',
      provenance: 'source',
      coverage: 'full',
      record_count: 3,
      evidence_role: 'survey_open_ended',
    }],
    sample_ledger: ['共纳入 3 条逻辑记录。'],
    field_and_role_ledger: ['全部开放题归属 survey_open_ended。'],
    method_visual: {
      headline: '主题分布',
      diagnostic_level: 'full_thematic',
      codebook_summary: '聚焦续费提醒触达主题。',
      themes: [{
        theme_id: 'T1',
        name: '续费通知摩擦',
        definition: '续费扣款前提醒是否到位。',
        count: 2,
        denominator: 3,
        percentage: 66.7,
        metric_id: 'billing-friction',
        tension: '缺少提前告知引发信任摩擦。',
        segment_contrast: '贬损者未收提醒，推荐者收到短信。',
        counter_note: '已有推荐者正例反证。',
        evidence_ids: ['ev-01', 'ev-02', 'ev-03'],
        claim_ids: ['C01'],
      }],
    },
    claim_refs: ['C01'],
    metric_refs: ['billing-friction'],
    appendix: {
      sampling: ['全量纳入3条开放题。'],
      parameters: ['通用归纳主题分析。'],
      limitations: ['先导样本量小。'],
      next_steps: ['扩大样本复验。'],
    },
  };
  fs.writeFileSync(specPath, JSON.stringify(spec, null, 2));

  assert.equal(runNode(QUALI_CLI, ['render', runDir], { cwd: tmp }).status, 0);
  assert.equal(runNode(QUALI_CLI, ['check', runDir, '--strict-files'], { cwd: tmp }).status, 0);

  const htmlPath = path.join(runDir, 'report.html');
  const mdPath = path.join(runDir, 'report.md');
  const v1 = assertCleanStaticArtifact(htmlPath, /^[a-f0-9]{32}$/);

  // Re-rendering without changes MUST produce identical deterministic artifact-version
  assert.equal(runNode(QUALI_CLI, ['render', runDir], { cwd: tmp }).status, 0);
  assert.equal(readArtifactVersion(fs.readFileSync(htmlPath, 'utf8')), v1, 'Quali artifact-version must be deterministic');

  // Open via planners-annotate annotate.mjs & assert zero HTML byte mutation
  const receipt = verifyAnnotationCopy(htmlPath, tmp);

  // Simulate receiving artifact-annotations/1 feedback (text-edit on headline)
  const feedbackPayload = {
    contract: 'artifact-annotations/1',
    bundle_id: 'quali-roundtrip-01',
    base: { version: v1, captured_at: '2026-12-07T10:30:00Z', draft_stale: false },
    artifact: { title: spec.meta.title, path: htmlPath },
    annotations: [{
      id: 'e1',
      kind: 'text-edit',
      intent: { verb: 'replace' },
      target: { selector: '#answer h2', tag: 'h2', text: oldHeadline },
      edit: { before: oldHeadline, after: newHeadline, markup_changed: false },
    }],
    stats: { total: 1, element: 0, region: 0, text: 0, edit: 1 },
  };
  fs.writeFileSync(receipt.feedback, JSON.stringify(feedbackPayload, null, 2));

  // Follow write-back iron rule: read feedback, verify base.version, apply edit to report-spec.json, re-render + check!
  const received = JSON.parse(fs.readFileSync(receipt.feedback, 'utf8'));
  assert.equal(received.base.version, v1);
  const edit = received.annotations[0].edit;
  const updatedSpec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  assert.equal(updatedSpec.executive.headline, edit.before);
  updatedSpec.executive.headline = edit.after;
  fs.writeFileSync(specPath, JSON.stringify(updatedSpec, null, 2));

  assert.equal(runNode(QUALI_CLI, ['render', runDir], { cwd: tmp }).status, 0);
  assert.equal(runNode(QUALI_CLI, ['check', runDir, '--strict-files'], { cwd: tmp }).status, 0);
  const qualiSiVal = runNode(FACT_CHECK_CLI, ['ledger', 'validate', path.join(runDir, 'source-index.json'), '--strict-files'], { cwd: tmp });
  assert.equal(qualiSiVal.status, 0, `Quali source-index must be freshly re-stamped after write-back: ${qualiSiVal.stdout}`);

  const html2 = fs.readFileSync(htmlPath, 'utf8');
  const md2 = fs.readFileSync(mdPath, 'utf8');
  const v2 = assertCleanStaticArtifact(htmlPath, /^[a-f0-9]{32}$/);
  assert.notEqual(v2, v1, 'Quali artifact-version MUST update deterministically after report-spec.json edit');
  assert.ok(html2.includes(newHeadline) && !html2.includes(oldHeadline), 'Quali HTML must reflect headline edit');
  assert.ok(md2.includes(newHeadline) && !md2.includes(oldHeadline), 'Quali Markdown must reflect headline edit identically');
});

test('Quanti analysis-report.html: annotate zero-mutation, deterministic artifact-version, and text-edit write-back to report-spec.json', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'open-art-quanti-'));
  t.after(() => rmDir(tmp));

  const runDir = path.join(tmp, 'quanti-run');
  fs.mkdirSync(runDir, { recursive: true });
  const csvPath = path.join(tmp, 'sales.csv');
  fs.writeFileSync(csvPath, 'channel,revenue\nA,1200\nB,800\nA,1400\nB,900\n', 'utf8');

  assert.equal(runNode(QUANTI_CLI, ['inspect', csvPath, '--output', path.join(runDir, 'data-profile.json')], { cwd: tmp }).status, 0);
  assert.equal(runNode(QUANTI_CLI, [
    'normalize', csvPath,
    '--provenance', 'source',
    '--output', path.join(runDir, 'normalized.jsonl'),
  ], { cwd: tmp }).status, 0);

  fs.writeFileSync(path.join(runDir, 'plan.json'), JSON.stringify({
    schema_version: '1.0',
    context_id: 'channel-rev',
    tier: 'standard',
    decision_question: '两个渠道的收入规模差异如何？',
    decision_context: { known: ['拥有 A/B 渠道 4 条记录'], unknown: ['缺少利润率'] },
    primary_method: 'descriptive-comparative',
    secondary_methods: [],
    classification_enabled: false,
    viability: { status: 'ok', fatal_override_approved: false, fork_scope: null },
    dedup_policy: { entity_key: null, policy: 'none' },
    metric_contracts: [{
      contract_id: 'rev-total',
      observation_unit: '渠道记录',
      definition: '按渠道求和收入',
      denominator: null,
      allowed_uses: ['规模比较'],
      forbidden_uses: ['因果归因'],
    }],
    planned_views: [{ view_id: 'rev-bar', relation: '渠道与收入规模关系', status: 'keep', omission_reason: null }],
    confirmation_scope: '用户在方案确认（Plan Sign-off）环节确认仅做渠道收入描述对比，不做利润推断。',
  }, null, 2));

  const calcScript = path.join(runDir, 'calc.mjs');
  fs.writeFileSync(calcScript, `
import fs from 'node:fs';
const outPath = process.argv[process.argv.indexOf('--out') + 1];
fs.writeFileSync(outPath, JSON.stringify({
  schema_version: '3.1',
  context_id: 'channel-rev',
  results: {
    rev_a: { kind: 'scalar', contract_id: 'rev-total', value: 2600 },
    rev_b: { kind: 'scalar', contract_id: 'rev-total', value: 1700 },
    rev_series: {
      kind: 'series',
      contract_id: 'rev-total',
      value: [
        { label: '渠道 A', value: 2600, highlight: true },
        { label: '渠道 B', value: 1700 },
      ],
    },
  },
}, null, 2));
`, 'utf8');
  assert.equal(runNode(QUANTI_CLI, ['compute', '--script', calcScript, '--run-dir', runDir], { cwd: tmp }).status, 0);

  const oldAnswer = '渠道 A 累计收入为 {{metric:rev_a}}，显著高于渠道 B 的 {{metric:rev_b}}，建议优先保障渠道 A 预算并同步核查利润率。';
  const newAnswer = '渠道 A 收入规模达到 {{metric:rev_a}}，领先渠道 B（{{metric:rev_b}}），应先维持渠道 A 资源配置并补齐成本口径。';
  const oldRenderedSnippet = '显著高于渠道 B 的';
  const newRenderedSnippet = '领先渠道 B（';

  const specPath = path.join(runDir, 'report-spec.json');
  const spec = {
    schema_version: '3.1',
    context_id: 'channel-rev',
    title: '渠道收入规模对比报告',
    tier: 'standard',
    confirmation_scope: '用户在方案确认（Plan Sign-off）环节确认仅做渠道收入描述对比，不做利润推断。',
    metrics: {
      rev_a: { result_id: 'rev_a', format: 'currency', digits: 0, unit: '元' },
      rev_b: { result_id: 'rev_b', format: 'currency', digits: 0, unit: '元' },
    },
    facts: [{
      fact_id: 'f-rev',
      type: 'fact',
      robustness_status: 'verified',
      title: '渠道 A 累计收入高于渠道 B',
      text: '渠道 A 累计收入 {{metric:rev_a}}，渠道 B 为 {{metric:rev_b}}。',
      result_refs: ['rev_a', 'rev_b'],
      source: '渠道收入原始明细表',
      limitations: ['未含渠道投放成本与毛利率。'],
    }],
    judgments: [{
      judgment_id: 'j-rev',
      title: '短期维持渠道 A 主力预算，但在补齐利润数据前暂不削减渠道 B',
      fact_refs: ['f-rev'],
      result_refs: ['rev_a', 'rev_b'],
      interpretation: '渠道 A 收入体量（{{metric:rev_a}}）高于渠道 B（{{metric:rev_b}}），但缺少利润率无法评估单位产出效率。',
      decision_change: '暂缓单凭收入规模削减渠道 B 预算的提议。',
      counterevidence: ['若渠道 B 的获客成本远低于渠道 A，则利润贡献排序可能反转。'],
      limitation: '仅基于收入流水描述，缺乏成本明细支撑盈利排序。',
      claim_status: 'conditional',
      action_status: 'data-needed',
      action: '补齐分渠道投放费用与退货率后再做预算重分配。',
    }],
    hero: {
      judgment_id: 'j-rev',
      answer: oldAnswer,
      evidence: ['渠道 A 收入 {{metric:rev_a}}，渠道 B 收入 {{metric:rev_b}}。'],
      kpis: [
        { label: '渠道 A 收入', metric: 'rev_a' },
        { label: '渠道 B 收入', metric: 'rev_b' },
      ],
      conclusions: [{ judgment_id: 'j-rev', target: 'rev-section', summary: '收入领先但缺成本验证。' }],
    },
    sections: [{
      id: 'rev-section',
      judgment_id: 'j-rev',
      nav: '渠道收入',
      fact_refs: ['f-rev'],
      charts: [{
        view_id: 'rev-bar',
        type: 'bar',
        title: 'A/B 渠道累计收入对比',
        reading_guide: { focus: '比较两条柱子长度', comparison: '两渠道共处同一金额轴', signal: '渠道 A 体量显著更大' },
        result_refs: ['rev_a', 'rev_b'],
        data_ref: 'rev_series',
        format: 'currency',
        unit: '元',
        digits: 0,
        source: '渠道收入明细表',
        denominator: '全部有效渠道记录',
      }],
    }],
    methodology: [{ title: '口径与范围', content: '方案确认范围：仅执行渠道收入规模描述对比。' }],
  };
  fs.writeFileSync(specPath, JSON.stringify(spec, null, 2));

  assert.equal(runNode(QUANTI_CLI, ['render', runDir], { cwd: tmp }).status, 0);
  assert.equal(runNode(QUANTI_CLI, ['check', runDir, '--stage', 'final'], { cwd: tmp }).status, 0);

  const htmlPath = path.join(runDir, 'analysis-report.html');
  const mdPath = path.join(runDir, 'analysis-report.md');
  const v1 = assertCleanStaticArtifact(htmlPath, /^sha256:[a-f0-9]{16}$/);

  // Re-rendering without changes MUST produce identical deterministic artifact-version
  assert.equal(runNode(QUANTI_CLI, ['render', runDir], { cwd: tmp }).status, 0);
  assert.equal(readArtifactVersion(fs.readFileSync(htmlPath, 'utf8')), v1, 'Quanti artifact-version must be deterministic');

  // Open via planners-annotate annotate.mjs & assert zero HTML byte mutation
  const receipt = verifyAnnotationCopy(htmlPath, tmp);

  // Simulate receiving artifact-annotations/1 feedback (text-edit on hero answer)
  const feedbackPayload = {
    contract: 'artifact-annotations/1',
    bundle_id: 'quanti-roundtrip-01',
    base: { version: v1, captured_at: '2026-12-07T10:35:00Z', draft_stale: false },
    artifact: { title: spec.title, path: htmlPath },
    annotations: [{
      id: 'e1',
      kind: 'text-edit',
      intent: { verb: 'replace' },
      target: { selector: '.hero p.answer', tag: 'p', text: '渠道 A 累计收入为 2,600元，显著高于渠道 B 的 1,700元，建议优先保障渠道 A 预算并同步核查利润率。' },
      edit: {
        before: '渠道 A 累计收入为 2,600元，显著高于渠道 B 的 1,700元，建议优先保障渠道 A 预算并同步核查利润率。',
        after: '渠道 A 收入规模达到 2,600元，领先渠道 B（1,700元），应先维持渠道 A 资源配置并补齐成本口径。',
        markup_changed: false,
      },
    }],
    stats: { total: 1, element: 0, region: 0, text: 0, edit: 1 },
  };
  fs.writeFileSync(receipt.feedback, JSON.stringify(feedbackPayload, null, 2));

  // Follow write-back iron rule: apply wording edit back to report-spec.json preserving {{metric:*}} bindings, re-render + check!
  const received = JSON.parse(fs.readFileSync(receipt.feedback, 'utf8'));
  assert.equal(received.base.version, v1);
  const updatedSpec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  updatedSpec.hero.answer = newAnswer;
  fs.writeFileSync(specPath, JSON.stringify(updatedSpec, null, 2));

  assert.equal(runNode(QUANTI_CLI, ['render', runDir], { cwd: tmp }).status, 0);
  const finRes = runNode(QUANTI_CLI, ['check', runDir, '--stage', 'final'], { cwd: tmp });
  assert.equal(finRes.status, 0, `quanti final check after edit failed: ${finRes.stderr}\n${finRes.stdout}`);
  const quantiSiVal = runNode(FACT_CHECK_CLI, ['ledger', 'validate', path.join(runDir, 'source-index.json'), '--strict-files'], { cwd: tmp });
  assert.equal(quantiSiVal.status, 0, `Quanti source-index must be freshly re-stamped after write-back: ${quantiSiVal.stdout}`);

  const html2 = fs.readFileSync(htmlPath, 'utf8');
  const md2 = fs.readFileSync(mdPath, 'utf8');
  const v2 = assertCleanStaticArtifact(htmlPath, /^sha256:[a-f0-9]{16}$/);
  assert.notEqual(v2, v1, 'Quanti artifact-version MUST update deterministically after report-spec.json edit');
  assert.ok(html2.includes(newRenderedSnippet) && !html2.includes(oldRenderedSnippet), 'Quanti HTML must reflect answer edit');
  assert.ok(md2.includes(newRenderedSnippet) && !md2.includes(oldRenderedSnippet), 'Quanti Markdown must reflect answer edit identically');
});
