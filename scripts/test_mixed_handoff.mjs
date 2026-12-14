#!/usr/bin/env node
/**
 * Black-box mixed-method handoff tests (ADR-0016 & ADR-0014):
 *   Quali (`ingest` -> `coded-corpus.jsonl` + `corpus aggregate` -> `render` -> `check` registering `verified_analysis`)
 *   -> Quanti (`inspect` -> `normalize --from-quali-analysis` -> `compute` -> `render` -> `check` citing Quali `evidence_id`s)
 *   -> negative tests (unknown `evidence_id`, `summary`-backed Quali handoff, mixed-source `summary` evidence citation).
 */
import assert from 'node:assert/strict';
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

function runNode(script, args, { cwd = QUANTI_ROOT } = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

function rmDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

let cachedQualiV4 = null;
function qualiSupportsV4() {
  if (cachedQualiV4 !== null) return cachedQualiV4;
  if (!fs.existsSync(QUALI_CLI)) {
    cachedQualiV4 = false;
    return false;
  }
  const res = runNode(QUALI_CLI, ['ingest', '--help']);
  cachedQualiV4 = res.status === 0 && /source-index\/4\.0\.0|unverified_summary/.test(res.stdout || '');
  return cachedQualiV4;
}

/**
 * Builds a complete, check-passing source-index/4.0.0 planners-quali-box run with
 * `normalized-corpus.jsonl` (including `raw_meta`), `coded-corpus.jsonl`, `evidence-index.json`,
 * `report.md`, `source-index.json`, and `verified-analysis.json`.
 * Uses live `quali.mjs` CLI whenever planners-quali-box is at source-index/4.0.0;
 * otherwise constructs an identical 4.0.0 Quali run stamped via `planners-fact-check` CLI
 * so this test passes both in standalone/pre-merge branches and after cross-box merges.
 */
function buildQualiVerifiedRun(baseDir, {
  provenance = 'source',
  coverageStatus = 'partial',
  claimStatus = 'approved',
  extraSummarySource = false,
} = {}) {
  const rawDir = path.join(baseDir, 'raw');
  const runDir = path.join(baseDir, 'quali-run');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });

  const csvPath = path.join(rawDir, 'nps_mixed.csv');
  fs.writeFileSync(csvPath, [
    'id,author,role,thread,segment,time,engagement,nps_score,body,note',
    'r1,用户甲,survey_open_ended,th-1,贬损者,2026-03-01,120,2,自动续费前完全没有弹窗提醒，扣款后找客服还要等3天，但产品核心同步功能确实好用,NPS-Q2',
    'r2,用户乙,survey_open_ended,th-2,贬损者,2026-03-02,95,3,价格涨了却没有提前通知老用户，续费提示藏在邮箱垃圾箱里很劝退,NPS-Q2',
    'r3,用户丙,survey_open_ended,th-3,推荐者,2026-03-03,40,9,年付前两天收到了短信提醒，续费流程很清楚，是我用过最省心的工具,NPS-Q2',
    'r4,用户丁,survey_open_ended,th-4,贬损者,2026-03-04,150,4,移动端离线编辑经常同步冲突，导出PDF偶尔排版错位，电话联系13800138000也没人接,NPS-Q2',
    'r5,用户戊,survey_open_ended,th-5,中立者,2026-03-05,60,7,基础功能够用，但是移动端离线编辑还是会丢草稿,NPS-Q2',
    'r6,用户己,survey_open_ended,th-6,推荐者,2026-03-06,35,10,桌面端与移动端日常同步很稳，续费短信提前提醒非常透明,NPS-Q2',
  ].join('\n') + '\n', 'utf8');

  if (extraSummarySource) {
    const sumCsv = path.join(rawDir, 'digest_summary.csv');
    fs.writeFileSync(sumCsv, [
      'id,author,role,thread,segment,time,body,note',
      's1,内部周报摘要,secondary_summary,th-s1,摘要,2026-03-06,二手周报转述称超过半数客户抱怨续费提醒问题,周报',
    ].join('\n') + '\n', 'utf8');
  }

  const corpusPath = path.join(runDir, 'normalized-corpus.jsonl');
  const codedPath = path.join(runDir, 'coded-corpus.jsonl');
  // Intentionally omit `nps_score` and `note` from coded-corpus.jsonl so Quanti MUST enrich them via raw_meta!
  const codedRows = [
    { record_id: 'nps-open-q2__r1', primary_code: 'billing_alert', codes: ['billing_alert', 'core_value'], likes_display: '1.2千' },
    { record_id: 'nps-open-q2__r2', primary_code: 'billing_alert', codes: ['billing_alert'], likes_display: '950' },
    { record_id: 'nps-open-q2__r3', primary_code: 'billing_alert', codes: ['billing_alert', 'core_value'], likes_display: '400' },
    { record_id: 'nps-open-q2__r4', primary_code: 'mobile_sync', codes: ['mobile_sync'], likes_display: '1.5千' },
    { record_id: 'nps-open-q2__r5', primary_code: 'mobile_sync', codes: ['mobile_sync', 'core_value'], likes_display: '600' },
    { record_id: 'nps-open-q2__r6', primary_code: 'billing_alert', codes: ['billing_alert', 'core_value'], likes_display: '350' },
  ];

  const evidenceEntries = [
    {
      evidence_id: 'ev-01',
      record_id: 'nps-open-q2__r1',
      source_id: 'nps-open-q2',
      dataset_id: 'nps-open-q2',
      locator: 'r1',
      actor_identity: '用户甲',
      identity_status: 'verified',
      evidence_role: 'survey_open_ended',
      handle: 'E01',
      text: '自动续费前完全没有弹窗提醒，扣款后找客服还要等3天',
      context: 'NPS-Q2 | 贬损者',
    },
    {
      evidence_id: 'ev-02',
      record_id: 'nps-open-q2__r2',
      source_id: 'nps-open-q2',
      dataset_id: 'nps-open-q2',
      locator: 'r2',
      actor_identity: '用户乙',
      identity_status: 'verified',
      evidence_role: 'survey_open_ended',
      handle: 'E02',
      text: '价格涨了却没有提前通知老用户，续费提示藏在邮箱垃圾箱里很劝退',
      context: 'NPS-Q2 | 贬损者',
    },
    {
      evidence_id: 'ev-03',
      record_id: 'nps-open-q2__r3',
      source_id: 'nps-open-q2',
      dataset_id: 'nps-open-q2',
      locator: 'r3',
      actor_identity: '用户丙',
      identity_status: 'verified',
      evidence_role: 'survey_open_ended',
      handle: 'E03',
      text: '年付前两天收到了短信提醒，续费流程很清楚',
      context: 'NPS-Q2 | 推荐者',
    },
    {
      evidence_id: 'ev-04',
      record_id: 'nps-open-q2__r4',
      source_id: 'nps-open-q2',
      dataset_id: 'nps-open-q2',
      locator: 'r4',
      actor_identity: '用户丁',
      identity_status: 'verified',
      evidence_role: 'survey_open_ended',
      handle: 'E04',
      text: '移动端离线编辑经常同步冲突，导出PDF偶尔排版错位，电话联系[已脱敏]也没人接',
      context: 'NPS-Q2 | 贬损者',
      redaction_note: '隐去受访者原文中的11位手机号以保护隐私',
    },
    {
      evidence_id: 'ev-05',
      record_id: 'nps-open-q2__r5',
      source_id: 'nps-open-q2',
      dataset_id: 'nps-open-q2',
      locator: 'r5',
      actor_identity: '用户戊',
      identity_status: 'verified',
      evidence_role: 'survey_open_ended',
      handle: 'E05',
      text: '基础功能够用，但是移动端离线编辑还是会丢草稿',
      context: 'NPS-Q2 | 中立者',
    },
  ];
  if (extraSummarySource) {
    evidenceEntries.push({
      evidence_id: 'ev-sum-01',
      record_id: 'internal-digest__s1',
      source_id: 'internal-digest',
      dataset_id: 'internal-digest',
      locator: 's1',
      actor_identity: '内部周报摘要',
      identity_status: 'inferred',
      evidence_role: 'secondary_summary',
      handle: 'S01',
      text: '二手周报转述称超过半数客户抱怨续费提醒问题',
      context: '周报',
    });
  }

  if (!qualiSupportsV4()) {
    const rawItems = [
      { id: 'r1', author: '用户甲', role: 'survey_open_ended', thread: 'th-1', segment: '贬损者', time: '2026-03-01', engagement: 120, nps_score: '2', body: '自动续费前完全没有弹窗提醒，扣款后找客服还要等3天，但产品核心同步功能确实好用', note: 'NPS-Q2' },
      { id: 'r2', author: '用户乙', role: 'survey_open_ended', thread: 'th-2', segment: '贬损者', time: '2026-03-02', engagement: 95, nps_score: '3', body: '价格涨了却没有提前通知老用户，续费提示藏在邮箱垃圾箱里很劝退', note: 'NPS-Q2' },
      { id: 'r3', author: '用户丙', role: 'survey_open_ended', thread: 'th-3', segment: '推荐者', time: '2026-03-03', engagement: 40, nps_score: '9', body: '年付前两天收到了短信提醒，续费流程很清楚，是我用过最省心的工具', note: 'NPS-Q2' },
      { id: 'r4', author: '用户丁', role: 'survey_open_ended', thread: 'th-4', segment: '贬损者', time: '2026-03-04', engagement: 150, nps_score: '4', body: '移动端离线编辑经常同步冲突，导出PDF偶尔排版错位，电话联系13800138000也没人接', note: 'NPS-Q2' },
      { id: 'r5', author: '用户戊', role: 'survey_open_ended', thread: 'th-5', segment: '中立者', time: '2026-03-05', engagement: 60, nps_score: '7', body: '基础功能够用，但是移动端离线编辑还是会丢草稿', note: 'NPS-Q2' },
      { id: 'r6', author: '用户己', role: 'survey_open_ended', thread: 'th-6', segment: '推荐者', time: '2026-03-06', engagement: 35, nps_score: '10', body: '桌面端与移动端日常同步很稳，续费短信提前提醒非常透明', note: 'NPS-Q2' },
    ];
    const normLines = rawItems.map((it) => JSON.stringify({
      record_id: `nps-open-q2__${it.id}`,
      source_id: 'nps-open-q2',
      dataset_id: 'nps-open-q2',
      locator: it.id,
      actor_identity: it.author,
      identity_status: 'verified',
      evidence_role: it.role,
      parent_id: null,
      thread_id: it.thread,
      timestamp: it.time,
      engagement: it.engagement,
      group: it.segment,
      text: it.body,
      context: `${it.note} | ${it.segment}`,
      raw_meta: it,
    }));
    fs.writeFileSync(corpusPath, normLines.join('\n') + '\n', 'utf8');
    fs.writeFileSync(codedPath, codedRows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    fs.writeFileSync(path.join(runDir, 'evidence-index.json'), JSON.stringify({ schema_version: '2.0', entries: evidenceEntries }, null, 2));
    fs.writeFileSync(path.join(runDir, 'report.md'), '# Q2 NPS 开放题归纳主题诊断\n\n已验证定性分析报告。\n', 'utf8');

    const siPath = path.join(runDir, 'source-index.json');
    const runFc = (args, stdin) => {
      const r = spawnSync(process.execPath, [FACT_CHECK_CLI, ...args], {
        cwd: baseDir,
        encoding: 'utf8',
        input: stdin,
        maxBuffer: 16 * 1024 * 1024,
      });
      assert.equal(r.status, 0, `fact-check ${args.join(' ')} failed: ${r.stderr}\n${r.stdout}`);
      return r.stdout;
    };
    runFc(['ledger', 'init', siPath, '--source-root', '..']);
    const batch = [{
      source_id: 'nps-open-q2',
      origin: { path: 'raw/nps_mixed.csv' },
      provenance,
      coverage: {
        status: coverageStatus,
        read_scope: coverageStatus === 'partial' ? '2026年3月1日-6日前6条校准样本' : null,
        reason: coverageStatus === 'partial' ? '首批校准截断' : null,
        impact_if_incomplete: coverageStatus === 'partial' ? '月末大促期间用户反馈未覆盖' : null,
      },
      audit_layer: {
        mode: 'normalized_corpus',
        path: 'normalized-corpus.jsonl',
        method: 'planners-quali-box/ingest',
        snapshot_sha256: 'e'.repeat(64),
      },
      meta: { kind: 'corpus', role: 'Q2 NPS 开放题与评分原始样本' },
      ...(coverageStatus === 'partial'
        ? {
            blind_spot: {
              source_id: 'nps-open-q2',
              gap_scope: '3月7日之后未导出开放题',
              reason: '首批校准截断',
              impact: '月末大促期间用户反馈未覆盖',
            },
          }
        : {}),
    }];
    if (extraSummarySource) {
      batch.push({
        source_id: 'internal-digest',
        origin: { path: 'raw/digest_summary.csv' },
        provenance: 'unverified_summary',
        coverage: { status: 'full', read_scope: null, reason: null, impact_if_incomplete: null },
        audit_layer: {
          mode: 'normalized_corpus',
          path: 'normalized-corpus.jsonl',
          method: 'planners-quali-box/ingest',
          snapshot_sha256: 'e'.repeat(64),
        },
        meta: { kind: 'corpus', role: '内部二手周报摘录（仅检索线索）' },
      });
    }
    runFc(['ledger', 'register', siPath, '--json-stdin', '--stamp', '--strict-files'], JSON.stringify(batch));

    const derivedIds = extraSummarySource ? ['nps-open-q2', 'internal-digest'] : ['nps-open-q2'];
    const vaProv = (provenance === 'unverified_summary' || extraSummarySource) ? 'unverified_summary' : 'verified_derived';
    const vaId = 'quali-inductive-thematic';
    const artifacts = [
      { role: 'coded_corpus', path: 'coded-corpus.jsonl' },
      { role: 'evidence_index', path: 'evidence-index.json' },
      { role: 'report_markdown', path: 'report.md' },
    ];
    fs.writeFileSync(path.join(runDir, 'verified-analysis.json'), JSON.stringify({
      contract_version: 'verified-analysis/1.0.0',
      source_id: vaId,
      report_path: 'report.md',
      kind: 'document',
      role: 'Q2 NPS 开放题归纳主题诊断（已验证定性分析）',
      method: 'planners-quali-box/v4',
      source_index: 'source-index.json',
      derived_from_sources: derivedIds,
      artifacts,
    }, null, 2));
    runFc(
      ['ledger', 'register', siPath, '--json-stdin', '--stamp', '--strict-files'],
      JSON.stringify({
        source_id: vaId,
        origin: { path: 'quali-run/report.md' },
        provenance: vaProv,
        coverage: { status: 'full', read_scope: null, reason: null, impact_if_incomplete: null },
        audit_layer: {
          mode: 'verified_analysis',
          path: 'verified-analysis.json',
          method: 'planners-quali-box/v4',
          artifacts,
          derived_from_sources: derivedIds,
        },
        meta: { kind: 'document', role: 'Q2 NPS 开放题归纳主题诊断（已验证定性分析）' },
      }),
    );
    return {
      runDir,
      codedPath,
      handoff: {
        registered: true,
        source_id: vaId,
        provenance: vaProv,
      },
    };
  }

  const datasets = [{
    dataset_id: 'nps-open-q2',
    path: 'raw/nps_mixed.csv',
    format: 'csv',
    provenance,
    role: 'Q2 NPS 开放题与评分原始样本',
    text_fields: ['body'],
    locator_fields: ['id'],
    actor_field: 'author',
    identity_status: 'verified',
    evidence_role_field: 'role',
    thread_field: 'thread',
    group_field: 'segment',
    timestamp_field: 'time',
    engagement_field: 'engagement',
    context_fields: ['note', 'segment'],
    ...(coverageStatus === 'partial'
      ? {
          coverage_status: 'partial',
          read_scope: '2026年3月1日-6日前6条校准样本',
          gap_scope: '3月7日之后未导出开放题',
          coverage_reason: '首批校准截断',
          impact_if_incomplete: '月末大促期间用户反馈未覆盖',
        }
      : {}),
  }];

  if (extraSummarySource) {
    datasets.push({
      dataset_id: 'internal-digest',
      path: 'raw/digest_summary.csv',
      format: 'csv',
      provenance: 'unverified_summary',
      role: '内部二手周报摘录（仅检索线索）',
      text_fields: ['body'],
      locator_fields: ['id'],
      actor_field: 'author',
      identity_status: 'inferred',
      evidence_role_field: 'role',
      thread_field: 'thread',
      group_field: 'segment',
      timestamp_field: 'time',
      context_fields: ['note'],
    });
  }

  const cfgPath = path.join(baseDir, 'corpus-config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ datasets }, null, 2));

  const ing = runNode(QUALI_CLI, ['ingest', cfgPath, runDir], { cwd: baseDir });
  assert.equal(ing.status, 0, `quali ingest failed: ${ing.stderr}\n${ing.stdout}`);

  fs.writeFileSync(codedPath, codedRows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

  const metricsPath = path.join(runDir, 'metrics-ledger.json');
  const agg = runNode(QUALI_CLI, [
    'corpus', 'aggregate', codedPath,
    '--corpus', corpusPath,
    '--by', 'primary_code',
    '--partition', 'primary-theme',
    '--out', metricsPath,
  ], { cwd: baseDir });
  assert.equal(agg.status, 0, `quali corpus aggregate failed: ${agg.stderr}\n${agg.stdout}`);

  const aggMetricsDoc = JSON.parse(fs.readFileSync(metricsPath, 'utf8'));
  const mBilling = aggMetricsDoc.metrics.find((m) => m.label === 'billing_alert');
  const mMobile = aggMetricsDoc.metrics.find((m) => m.label === 'mobile_sync');
  assert.ok(mBilling && mMobile, 'aggregate must emit billing_alert and mobile_sync metrics');

  fs.writeFileSync(path.join(runDir, 'evidence-index.json'), JSON.stringify({
    schema_version: '2.0',
    entries: evidenceEntries,
  }, null, 2));

  const claims = [
    {
      claim_id: 'C01',
      title: '续费前通知触达落差主导贬损与推荐分化',
      claim: '续费前有效提醒触达与否是区分续费主题下贬损与推荐体验的关键分水岭。',
      reasoning: '两位独立贬损者指出续费扣款前缺少有效触达，而推荐者明确提到提前两天收到短信提醒。',
      support_ids: ['ev-01', 'ev-02'],
      counter_ids: ['ev-03'],
      confidence: '中',
      confidence_reason: '两位独立受访者原音一致且有推荐者正例对照，样本为首批6条校准语料。',
      boundary: '仅限本批 Q2 校准样本内的续费触达感知机制。',
      status: claimStatus,
    },
    {
      claim_id: 'C02',
      title: '移动端离线编辑冲突引发跨分群体验摩擦',
      claim: '移动端离线编辑同步冲突与草稿丢失在贬损者与中立者中均有出现。',
      reasoning: '两位独立用户均报告移动端离线编辑存在冲突或丢稿问题。',
      support_ids: ['ev-04', 'ev-05'],
      counter_ids: [],
      counter_search_note: '已检索全部6条语料中的「离线」「草稿」，未见称赞离线编辑稳定的反例。',
      confidence: '低',
      confidence_reason: '仅有两条记录提及离线编辑，需扩大移动端样本。',
      boundary: '仅限本批样本内的移动端离线体验。',
      status: claimStatus,
    },
  ];
  if (extraSummarySource) {
    claims.push({
      claim_id: 'C03',
      title: '内部周报摘要提示的待核线索',
      claim: '内部二手周报提示续费提醒抱怨偏高，但仅作待回源线索。',
      reasoning: '来源于内部周报二手摘录，未经原始记录核验，降级为 hypothesis。',
      support_ids: ['ev-sum-01'],
      counter_ids: [],
      counter_search_note: '待回查原始客服工单后核实。',
      confidence: '低',
      confidence_reason: '二手摘要不可作为正式结论依据。',
      boundary: '仅作检索线索。',
      status: 'hypothesis',
    });
  }

  fs.writeFileSync(path.join(runDir, 'claim-ledger.json'), JSON.stringify({
    schema_version: '2.0',
    claims,
  }, null, 2));

  const reportSpec = {
    schema_version: '2.0',
    method: 'inductive-thematic',
    meta: {
      title: 'Q2 NPS 开放题归纳主题诊断',
      subtitle: '围绕续费触达与移动端离线稳定性的开放题归纳编码',
      method_name: '通用归纳主题分析',
      report_type: '定性主题诊断报告',
      data_scope: 'Q2 NPS 问卷开放题',
      date_range: '2026-03-01 至 2026-03-06',
      sample_size: '6 条逻辑记录',
      analysis_date: '2026-12-07',
    },
    executive: {
      headline: '续费触达落差与移动端离线冲突构成开放题两大主主题。',
      summary: `在6条编码开放题中，billing_alert 占 ${mBilling.numerator}/${mBilling.denominator}（${mBilling.percentage}%），mobile_sync 占 ${mMobile.numerator}/${mMobile.denominator}（${mMobile.percentage}%）。`,
      key_conclusions: [
        `续费通知主题（${mBilling.numerator}/${mBilling.denominator}，${mBilling.percentage}%）体现触达渠道落差。`,
        `移动端离线同步主题（${mMobile.numerator}/${mMobile.denominator}，${mMobile.percentage}%）集中在冲突与丢稿。`,
        '本批为先导校准语料，编码结果将交接定量箱联动评分分析。',
      ],
      recommendations: [
        '在年付自动续费前增加短信与站内弹窗双通道提醒。',
        '复现移动端离线编辑冲突并加固本地草稿保护。',
      ],
      overall_confidence: '中',
      overall_confidence_note: '两条主题均有独立受访者原音支持及反证边界。',
      decision_boundary: '仅限本批 Q2 开放题校准样本，不直接代表全量付费用户构成。',
      confirmation_scope: '已在方案确认（Plan Sign-off）环节确认采用通用归纳主题分析并输出 coded-corpus 交接定量箱。',
    },
    data_sources: [
      {
        source_id: 'nps-open-q2',
        label: 'Q2 NPS 开放题与评分原始样本',
        provenance,
        coverage: coverageStatus,
        record_count: 6,
        evidence_role: 'survey_open_ended',
        notes: '包含推荐者、中立者与贬损者自述原声',
      },
    ],
    sample_ledger: ['共纳入 6 条逻辑记录，已全部完成主主题编码。'],
    field_and_role_ledger: ['开放题归属 survey_open_ended，说话者身份来自问卷实名回访记录。'],
    method_visual: {
      headline: '两大归纳主题分布剖面',
      diagnostic_level: 'full_thematic',
      codebook_summary: '基于全部 6 条开放题归纳出两类互斥主主题（billing_alert 与 mobile_sync）。',
      themes: [
        {
          theme_id: 'T1',
          name: '续费通知与价格透明',
          definition: '围绕续费前是否提前有效触达的感知。',
          count: mBilling.numerator,
          denominator: mBilling.denominator,
          percentage: mBilling.percentage,
          metric_id: mBilling.metric_id,
          tension: '认可同步价值但反感无提醒扣款。',
          segment_contrast: '贬损者漏看邮箱，推荐者收到短信提醒。',
          counter_note: '已有推荐者正例对照。',
          evidence_ids: ['ev-01', 'ev-02', 'ev-03'],
          claim_ids: ['C01'],
        },
        {
          theme_id: 'T2',
          name: '移动端离线与同步稳定',
          definition: '围绕移动端离线编辑冲突与草稿丢失的摩擦。',
          count: mMobile.numerator,
          denominator: mMobile.denominator,
          percentage: mMobile.percentage,
          metric_id: mMobile.metric_id,
          tension: '跨端场景承诺与离线丢稿体验落差。',
          segment_contrast: '贬损者与中立者均报告离线编辑问题。',
          counter_note: '全量检索未见反例。',
          evidence_ids: ['ev-04', 'ev-05'],
          claim_ids: ['C02'],
        },
      ],
    },
    claim_refs: claims.map((c) => c.claim_id),
    metric_refs: [mBilling.metric_id, mMobile.metric_id],
    appendix: {
      sampling: ['全量读取首批 6 条开放题并输出 coded-corpus.jsonl。'],
      parameters: ['通用归纳主题分析主路线，互斥主编码字段 primary_code。'],
      limitations: ['3月7日之后样本尚未导出，存在时间截断盲区。'],
      next_steps: ['将 coded-corpus.jsonl 与 verified_analysis 交接 planners-quanti-box 联动 NPS 评分分析。'],
    },
  };
  fs.writeFileSync(path.join(runDir, 'report-spec.json'), JSON.stringify(reportSpec, null, 2));

  const ren = runNode(QUALI_CLI, ['render', runDir], { cwd: baseDir });
  assert.equal(ren.status, 0, `quali render failed: ${ren.stderr}\n${ren.stdout}`);

  const chk = runNode(QUALI_CLI, ['check', runDir, '--strict-files'], { cwd: baseDir });
  assert.equal(chk.status, 0, `quali check failed: ${chk.stderr}\n${chk.stdout}`);
  const chkJson = JSON.parse(chk.stdout);
  assert.equal(chkJson.handoff.registered, true, 'quali check must register verified_analysis');

  return { runDir, codedPath, handoff: chkJson.handoff };
}

test('Slice 1: quanti normalize --from-quali-analysis ingests coded-corpus.jsonl, flattens codes/primary_code, and imports Quali verified_analysis with provenance & blind_spots', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-mixed-s1-'));
  t.after(() => rmDir(tmp));

  const quali = buildQualiVerifiedRun(path.join(tmp, 'quali-work'), {
    provenance: 'source',
    coverageStatus: 'partial',
  });

  const quantiDir = path.join(tmp, 'quanti-run');
  fs.mkdirSync(quantiDir, { recursive: true });
  const normOut = path.join(quantiDir, 'normalized.jsonl');

  const normRes = runNode(QUANTI_CLI, [
    'normalize',
    '--from-quali-analysis', quali.runDir,
    '--output', normOut,
  ], { cwd: tmp });
  assert.equal(normRes.status, 0, `quanti normalize --from-quali-analysis failed: ${normRes.stderr}\n${normRes.stdout}`);
  const normJson = JSON.parse(normRes.stdout);
  assert.equal(normJson.ok, true);
  assert.equal(normJson.quali_handoff.source_id, quali.handoff.source_id);
  assert.equal(normJson.quali_handoff.provenance, 'verified_derived');
  assert.equal(normJson.quali_handoff.inherited_blind_spots, 1);

  // Verify flattened tabular rows preserve record_id, source_id, primary_code, codes, code_count, code__* and raw_meta numeric coercion!
  const rows = fs.readFileSync(normOut, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 6);
  const r1 = rows.find((r) => r.record_id === 'nps-open-q2__r1');
  assert.ok(r1, 'normalized.jsonl must preserve Quali record_id');
  assert.equal(r1.source_id, 'nps-open-q2', 'normalized.jsonl must preserve original Quali source_id');
  assert.equal(r1.primary_code, 'billing_alert');
  assert.equal(r1.codes, 'billing_alert|core_value', 'multi-label codes[] must flatten deterministically into string');
  assert.equal(r1.code_count, 2);
  assert.equal(r1.code__billing_alert, 1);
  assert.equal(r1.code__core_value, 1);
  assert.equal(r1.code__mobile_sync, 0);
  assert.equal(r1.nps_score, 2, 'nps_score MUST flow cleanly from normalized-corpus.jsonl raw_meta even when absent from coded-corpus.jsonl');
  assert.equal(r1.note, 'NPS-Q2', 'attribute columns from raw_meta must also survive handoff');
  assert.equal(r1.likes_display, 1200, 'Chinese magnitude 1.2千 must coerce cleanly to 1200');
  assert.equal(r1.engagement, 120, 'missing corpus numeric/meta columns should enrich cleanly from normalized-corpus.jsonl');
  assert.equal(r1.group, '贬损者');

  // Verify dataset-manifest.json
  const manifest = JSON.parse(fs.readFileSync(path.join(quantiDir, 'dataset-manifest.json'), 'utf8'));
  assert.equal(manifest.quali_handoff.source_id, quali.handoff.source_id);
  assert.equal(manifest.quali_handoff.provenance, 'verified_derived');
  assert.equal(manifest.tables.length, 1);

  // Verify Quanti source-index.json passes fact-check ledger validate --strict-files & inherits provenance + blind_spots
  const siPath = path.join(quantiDir, 'source-index.json');
  const valRes = runNode(FACT_CHECK_CLI, ['ledger', 'validate', siPath, '--strict-files'], { cwd: tmp });
  assert.equal(valRes.status, 0, `fact-check ledger validate failed: ${valRes.stdout}\n${valRes.stderr}`);
  const siDoc = JSON.parse(fs.readFileSync(siPath, 'utf8'));
  assert.equal(siDoc.contract_version, 'source-index/4.0.0');
  const importedQuali = siDoc.sources.find((s) => s.source_id === quali.handoff.source_id);
  assert.ok(importedQuali, 'source-index.json must contain imported Quali verified_analysis');
  assert.equal(importedQuali.audit_layer.mode, 'verified_analysis');
  assert.equal(importedQuali.provenance, 'verified_derived');
  assert.ok(
    siDoc.blind_spots.some((b) => (b.gap_scope || b.scope) === '3月7日之后未导出开放题'),
    'Quanti source-index.json must inherit Quali blind_spots[]',
  );

  // Verify --quali-run alias works identically
  const quantiAliasDir = path.join(tmp, 'quanti-alias');
  fs.mkdirSync(quantiAliasDir, { recursive: true });
  const aliasRes = runNode(QUANTI_CLI, [
    'normalize',
    '--quali-run', quali.runDir,
    '--output', path.join(quantiAliasDir, 'normalized.jsonl'),
  ], { cwd: tmp });
  assert.equal(aliasRes.status, 0, `--quali-run alias failed: ${aliasRes.stderr}`);

  // Verify provenance laundering attempt on unverified_summary-backed Quali run is REJECTED by normalize!
  const sumQuali = buildQualiVerifiedRun(path.join(tmp, 'quali-summary'), {
    provenance: 'unverified_summary',
    coverageStatus: 'full',
    claimStatus: 'hypothesis',
  });
  const launderDir = path.join(tmp, 'quanti-launder');
  fs.mkdirSync(launderDir, { recursive: true });
  const launderRes = runNode(QUANTI_CLI, [
    'normalize',
    '--from-quali-analysis', sumQuali.runDir,
    '--provenance', 'verified_derived',
    '--output', path.join(launderDir, 'normalized.jsonl'),
  ], { cwd: tmp });
  assert.notEqual(launderRes.status, 0, 'trying to override unverified_summary Quali handoff with --provenance verified_derived MUST fail');
  assert.match(launderRes.stderr, /provenance|unverified_summary|上限|洗白/i);
});

/**
 * Helper to scaffold a full Quanti mixed-method run from a Quali verified run directory.
 */
function scaffoldQuantiFromQuali(quantiDir, quali, {
  factEvidenceRefs = ['ev-01', 'ev-02'],
  sectionEvidenceRefs = ['ev-03'],
} = {}) {
  fs.mkdirSync(quantiDir, { recursive: true });

  // 1. Inspect coded-corpus.jsonl
  const profilePath = path.join(quantiDir, 'data-profile.json');
  const insp = runNode(QUANTI_CLI, ['inspect', quali.codedPath, '--output', profilePath], { cwd: quantiDir });
  assert.equal(insp.status, 0, `quanti inspect failed: ${insp.stderr}`);

  // 2. Normalize --from-quali-analysis
  const normOut = path.join(quantiDir, 'normalized.jsonl');
  const norm = runNode(QUANTI_CLI, [
    'normalize',
    '--from-quali-analysis', quali.runDir,
    '--output', normOut,
  ], { cwd: quantiDir });
  assert.equal(norm.status, 0, `quanti normalize failed: ${norm.stderr}\n${norm.stdout}`);

  // 3. Write Plan Sign-off plan.json
  const plan = {
    schema_version: '1.0',
    context_id: 'nps-mixed-audit',
    tier: 'standard',
    decision_question: '不同定性主主题下的 NPS 评分与互动量是否存在显著分化？',
    decision_context: {
      known: ['拥有经 planners-quali-box 校准的 6 条 coded-corpus 编码记录与配套 NPS 评分'],
      unknown: ['3 月 7 日之后开放题尚未采集'],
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
      entity_key: 'record_id',
      policy: 'keep-first',
    },
    metric_contracts: [
      {
        contract_id: 'theme-count',
        observation_unit: '编码开放题记录',
        definition: '按 primary_code 分组计数',
        denominator: '总编码记录数',
        allowed_uses: ['主题构成描述'],
        forbidden_uses: ['全量用户占比外推'],
      },
      {
        contract_id: 'theme-avg-nps',
        observation_unit: '编码开放题记录',
        definition: '按 primary_code 计算平均 NPS 评分',
        denominator: null,
        allowed_uses: ['主题间体验对比'],
        forbidden_uses: ['因果归因'],
      },
      {
        contract_id: 'core-value-share',
        observation_unit: '编码开放题记录',
        definition: '多标签 code__core_value=1 占全部记录比例',
        denominator: '总编码记录数',
        allowed_uses: ['正向价值留存描述'],
        forbidden_uses: ['留存率因果预测'],
      },
    ],
    planned_views: [
      {
        view_id: 'theme-nps-bar',
        relation: '各定性主主题与平均 NPS 评分的对比关系',
        status: 'keep',
        omission_reason: null,
      },
    ],
    confirmation_scope: '用户在方案确认（Plan Sign-off）环节确认基于定性编码语料开展主题×评分描述对比，并引用已验证定性原音，不做因果推断。',
  };
  fs.writeFileSync(path.join(quantiDir, 'plan.json'), JSON.stringify(plan, null, 2));

  // 4. Compute via Node script reading flattened normalized.jsonl (primary_code + code__core_value + nps_score)
  const calcScriptPath = path.join(quantiDir, 'calc_mixed.mjs');
  fs.writeFileSync(calcScriptPath, `
import fs from 'node:fs';
import path from 'node:path';

const rdIdx = process.argv.indexOf('--run-dir');
const outIdx = process.argv.indexOf('--out');
const runDir = rdIdx >= 0 ? process.argv[rdIdx + 1] : process.cwd();
const outPath = outIdx >= 0 ? process.argv[outIdx + 1] : path.join(runDir, 'analysis-results.json');
const rows = fs.readFileSync(path.join(runDir, 'normalized.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));

const byTheme = new Map();
for (const r of rows) {
  const k = r.primary_code;
  if (!byTheme.has(k)) byTheme.set(k, []);
  byTheme.get(k).push(r);
}
const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
const billingRows = byTheme.get('billing_alert') || [];
const mobileRows = byTheme.get('mobile_sync') || [];
const billingAvg = Number(avg(billingRows.map((r) => r.nps_score)).toFixed(2));
const mobileAvg = Number(avg(mobileRows.map((r) => r.nps_score)).toFixed(2));
const coreValueShare = Number((rows.filter((r) => r.code__core_value === 1).length / rows.length).toFixed(4));

const out = {
  schema_version: '3.1',
  context_id: 'nps-mixed-audit',
  results: {
    total_records: { kind: 'scalar', contract_id: 'theme-count', value: rows.length },
    billing_count: { kind: 'scalar', contract_id: 'theme-count', value: billingRows.length },
    billing_avg_nps: { kind: 'scalar', contract_id: 'theme-avg-nps', value: billingAvg },
    mobile_avg_nps: { kind: 'scalar', contract_id: 'theme-avg-nps', value: mobileAvg },
    core_value_share: { kind: 'scalar', contract_id: 'core-value-share', value: coreValueShare },
    theme_nps_series: {
      kind: 'series',
      contract_id: 'theme-avg-nps',
      value: [
        { label: '续费通知与价格透明', value: billingAvg, highlight: true },
        { label: '移动端离线同步', value: mobileAvg },
      ],
    },
  },
};
fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
`, 'utf8');

  const comp = runNode(QUANTI_CLI, [
    'compute',
    '--script', calcScriptPath,
    '--run-dir', quantiDir,
  ], { cwd: quantiDir });
  assert.equal(comp.status, 0, `quanti compute failed: ${comp.stderr}\n${comp.stdout}`);

  // 5. Write unified report-spec.json citing Quali evidence_ids in BOTH facts[] AND sections[]!
  const reportSpec = {
    schema_version: '3.1',
    context_id: 'nps-mixed-audit',
    title: 'Q2 NPS 编码主题与评分联动诊断',
    subtitle: '基于 planners-quali-box 编码语料与原音证据的数音联动定量报告',
    tier: 'standard',
    confirmation_scope: '用户确认基于已验证定性编码语料执行主题与评分描述对比，不作因果推断。',
    meta: {
      样本规模: '{{metric:total_records}}',
      分析周期: '2026-03-01 至 2026-03-06',
    },
    metrics: {
      total_records: { result_id: 'total_records', format: 'number', digits: 0, unit: '条' },
      billing_count: { result_id: 'billing_count', format: 'number', digits: 0, unit: '条' },
      billing_avg_nps: { result_id: 'billing_avg_nps', format: 'number', digits: 1, unit: '分' },
      mobile_avg_nps: { result_id: 'mobile_avg_nps', format: 'number', digits: 1, unit: '分' },
      core_value_share: { result_id: 'core_value_share', format: 'percent', input_scale: 'fraction', digits: 1, unit: '%' },
    },
    facts: [
      {
        fact_id: 'f-theme-nps',
        type: 'fact',
        robustness_status: 'verified',
        title: '续费通知主题占主导且内部评分极化',
        text: '全部 {{metric:total_records}} 编码记录中，续费通知主题占 {{metric:billing_count}}，平均 NPS 为 {{metric:billing_avg_nps}}；移动端离线主题平均为 {{metric:mobile_avg_nps}}，且 {{metric:core_value_share}} 的记录同时肯定核心价值。',
        result_refs: ['total_records', 'billing_count', 'billing_avg_nps', 'mobile_avg_nps', 'core_value_share'],
        source: 'Q2 NPS 开放题编码语料与评分表（源自已验证定性分析）',
        limitations: ['首批先导样本量较小，尚未覆盖 3 月 7 日后新提交问卷。'],
        ...(factEvidenceRefs ? { evidence_refs: factEvidenceRefs } : {}),
      },
    ],
    judgments: [
      {
        judgment_id: 'j-billing-touchpoint',
        title: '应优先修复年付续费前触达漏斗，再推进移动端离线稳定性治理',
        fact_refs: ['f-theme-nps'],
        result_refs: ['billing_count', 'billing_avg_nps', 'mobile_avg_nps', 'core_value_share'],
        interpretation: '续费通知主题虽在总量上占比最高（{{metric:billing_count}}），但高分推荐者与低分贬损者共存，说明核心产品价值仍获 {{metric:core_value_share}} 受访者认可，阻力高度集中在续费触达体验。',
        decision_change: '将优先动作从全面重构定价改为补齐续费前两天双通道提醒并同步排期离线编辑修复。',
        counterevidence: ['首批样本仅 {{metric:total_records}}，若 3 月 7 日后大促新客集中反馈移动端崩溃，优先级排序需重新校准。'],
        limitation: '本判断基于先导校准样本的描述性对照，不能证明提醒改造单独带来固定幅度的 NPS 提升。',
        claim_status: 'conditional',
        action_status: 'test-first',
        action: '先在下一批年付续费队列中灰度上线站内弹窗与短信双通道提醒，追踪退订与客服工单变化。',
      },
    ],
    hero: {
      judgment_id: 'j-billing-touchpoint',
      eyebrow: 'MIXED-METHOD DECISION REPORT',
      answer: '在全部 {{metric:total_records}} 编码样本中，续费通知主题占 {{metric:billing_count}}（均分 {{metric:billing_avg_nps}}）且 {{metric:core_value_share}} 记录同时认可核心同步价值，优先试行续费前双通道提醒的投入产出比最高。',
      evidence: [
        '续费通知主题均分 {{metric:billing_avg_nps}}，移动端离线主题均分 {{metric:mobile_avg_nps}}。',
        '定性原音显示收到短信提醒的受访者体验顺畅，而未收到弹窗提醒者转为贬损。',
      ],
      kpis: [
        { label: '编码样本总量', metric: 'total_records', note: '对齐 Quali 规范语料' },
        { label: '续费主题均分', metric: 'billing_avg_nps', note: '内部呈推荐/贬损双峰' },
        { label: '移动端主题均分', metric: 'mobile_avg_nps', note: '集中在冲突与丢稿' },
        { label: '核心价值提及率', metric: 'core_value_share', note: '多标签展开统计' },
      ],
      conclusions: [
        {
          judgment_id: 'j-billing-touchpoint',
          summary: '数音联动显示核心同步体验仍有底座，续费提醒缺口是可快速验证的摩擦点。',
          target: 'theme-nps-section',
        },
      ],
    },
    sections: [
      {
        id: 'theme-nps-section',
        judgment_id: 'j-billing-touchpoint',
        nav: '主题与评分联动',
        lede: '将定性编码主主题与定量 NPS 评分交叉对照，并在证据区回溯原始受访者原音。',
        fact_refs: ['f-theme-nps'],
        ...(sectionEvidenceRefs ? { evidence_refs: sectionEvidenceRefs } : {}),
        charts: [
          {
            view_id: 'theme-nps-bar',
            type: 'bar',
            kicker: 'MIXED-METHOD VIEW',
            title: '两大定性主主题的平均 NPS 评分对比',
            reading_guide: {
              focus: '比较两条主题柱体的平均 NPS 评分高度。',
              comparison: '续费通知与移动端离线两类主题共处同一 0–10 分标尺。',
              signal: '续费通知均值略高但内部极化，需结合原音理解触达差异。',
            },
            result_refs: ['billing_avg_nps', 'mobile_avg_nps'],
            data_ref: 'theme_nps_series',
            unit: '分',
            digits: 1,
            source: 'Q2 NPS 编码语料（Quali verified_analysis 交接）',
            denominator: '全部 6 条已编码开放题记录',
          },
        ],
      },
    ],
    methodology: [
      {
        title: '跨箱数音联动口径',
        content: [
          '方案确认范围：基于 planners-quali-box 已验证编码语料与原音证据开展描述性联动对比。',
          '所有统计指标均由 calc_mixed.mjs 直出并锁定 computation_trace，定性原音经 source-index.json 回溯校验。',
        ],
      },
    ],
    next_steps: [
      '补采 3 月 7 日后开放题数据并复跑编码聚合与评分对比。',
    ],
  };

  fs.writeFileSync(path.join(quantiDir, 'report-spec.json'), JSON.stringify(reportSpec, null, 2));
  return { reportSpecPath: path.join(quantiDir, 'report-spec.json') };
}

test('Slice 2A: full mixed-method E2E (Quali -> Quanti compute/render/check with evidence_refs in facts & sections + 3-hop downstream import)', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-mixed-e2e-'));
  t.after(() => rmDir(tmp));

  const quali = buildQualiVerifiedRun(path.join(tmp, 'quali-work'), {
    provenance: 'source',
    coverageStatus: 'partial',
  });
  const quantiDir = path.join(tmp, 'quanti-run');
  scaffoldQuantiFromQuali(quantiDir, quali, {
    factEvidenceRefs: ['ev-01', 'ev-02'],
    sectionEvidenceRefs: ['ev-03'],
  });

  // 1. Preflight check resolves Quali evidence_refs cleanly
  const pre = runNode(QUANTI_CLI, ['check', quantiDir, '--stage', 'preflight', '--json'], { cwd: tmp });
  assert.equal(pre.status, 0, `quanti preflight failed: ${pre.stderr}\n${pre.stdout}`);
  const preJson = JSON.parse(pre.stdout);
  assert.equal(preJson.valid, true);
  assert.ok(
    preJson.checks.some((c) => c.code === 'quali_evidence_refs_resolved' && c.ok === true),
    'preflight must explicitly verify quali_evidence_refs_resolved',
  );

  // 2. Render generates BOTH analysis-report.html and analysis-report.md with verbatim Quali quotes & ZERO border-left
  const ren = runNode(QUANTI_CLI, ['render', quantiDir], { cwd: tmp });
  assert.equal(ren.status, 0, `quanti render failed: ${ren.stderr}\n${ren.stdout}`);

  const html = fs.readFileSync(path.join(quantiDir, 'analysis-report.html'), 'utf8');
  const md = fs.readFileSync(path.join(quantiDir, 'analysis-report.md'), 'utf8');

  // Verify calm monochrome editorial quote strip in HTML (ZERO decorative border-left on quote zone!)
  assert.doesNotMatch(html, /\.quali-evidence-zone\b[^}]*border-left\s*:/i, 'Quanti HTML quote zone MUST contain ZERO decorative border-left strips');
  assert.match(html, /class="quali-evidence-zone"/, 'HTML must render quali-evidence-zone');
  for (const [handle, actor, quote] of [
    ['[E01]', '用户甲', '自动续费前完全没有弹窗提醒，扣款后找客服还要等3天'],
    ['[E02]', '用户乙', '价格涨了却没有提前通知老用户，续费提示藏在邮箱垃圾箱里很劝退'],
    ['[E03]', '用户丙', '年付前两天收到了短信提醒，续费流程很清楚'],
  ]) {
    assert.ok(html.includes(handle), `HTML must include Quali handle ${handle}`);
    assert.ok(html.includes(actor), `HTML must include Quali actor ${actor}`);
    assert.ok(html.includes(quote), `HTML must include Quali verbatim quote for ${handle}`);
    assert.ok(md.includes(handle), `Markdown must include Quali handle ${handle}`);
    assert.ok(md.includes(actor), `Markdown must include Quali actor ${actor}`);
    assert.ok(md.includes(quote), `Markdown must include Quali verbatim quote for ${handle}`);
  }

  // 3. Final check passes AND registers Quanti's own verified_analysis into source-index.json
  const fin = runNode(QUANTI_CLI, ['check', quantiDir, '--stage', 'final', '--json'], { cwd: tmp });
  assert.equal(fin.status, 0, `quanti final check failed: ${fin.stderr}\n${fin.stdout}`);
  const finJson = JSON.parse(fin.stdout);
  assert.equal(finJson.valid, true);
  assert.equal(finJson.handoff?.registered, true, 'final check must register Quanti verified_analysis');
  assert.equal(finJson.handoff?.provenance, 'verified_derived');
  assert.ok(finJson.handoff?.inherited_blind_spots >= 1);

  // Verify Quanti source-index.json validates cleanly via fact-check CLI (multi-hop verified_analysis!)
  const quantiSiPath = path.join(quantiDir, 'source-index.json');
  const valSi = runNode(FACT_CHECK_CLI, ['ledger', 'validate', quantiSiPath, '--strict-files'], { cwd: tmp });
  assert.equal(valSi.status, 0, `Quanti source-index validate failed after final handoff: ${valSi.stdout}\n${valSi.stderr}`);

  // 4. 3-hop downstream import (Quali -> Quanti -> Bypage/Proposal ledger) preserves provenance & blind_spots[]!
  const downstreamDir = path.join(tmp, 'downstream-bypage');
  fs.mkdirSync(downstreamDir, { recursive: true });
  const downSi = path.join(downstreamDir, 'source-index.json');
  assert.equal(runNode(FACT_CHECK_CLI, ['ledger', 'init', downSi, '--source-root', '.'], { cwd: tmp }).status, 0);
  const impDown = runNode(FACT_CHECK_CLI, [
    'ledger', 'import-analysis', downSi,
    '--from-analysis', quantiDir,
    '--stamp', '--strict-files',
  ], { cwd: tmp });
  assert.equal(impDown.status, 0, `3-hop import-analysis failed: ${impDown.stderr}\n${impDown.stdout}`);
  const downDoc = JSON.parse(fs.readFileSync(downSi, 'utf8'));
  assert.ok(
    downDoc.blind_spots.some((b) => (b.gap_scope || b.scope) === '3月7日之后未导出开放题'),
    '3-hop downstream ledger must inherit original Quali blind spot',
  );
});

test('Slice 2B: negative mixed-method gates reject unknown evidence_id, summary-backed Quali handoff, and summary-backed individual evidence_id', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-mixed-neg-'));
  t.after(() => rmDir(tmp));

  // Neg 1: Unknown evidence_id in facts[].evidence_refs and sections[].evidence_refs
  {
    const quali = buildQualiVerifiedRun(path.join(tmp, 'q-primary'), { provenance: 'source', coverageStatus: 'full' });
    const qDir = path.join(tmp, 'quanti-unknown-ev');
    scaffoldQuantiFromQuali(qDir, quali, {
      factEvidenceRefs: ['ev-01', 'ev-nonexistent-99'],
      sectionEvidenceRefs: ['ev-ghost-sec'],
    });

    const pre = runNode(QUANTI_CLI, ['check', qDir, '--stage', 'preflight', '--json'], { cwd: tmp });
    assert.equal(pre.status, 1, 'unknown evidence_id MUST fail preflight check');
    const preJson = JSON.parse(pre.stdout);
    assert.ok(
      preJson.errors.some((e) => e.code === 'quali_evidence_not_found'),
      `expected quali_evidence_not_found, got: ${JSON.stringify(preJson.errors)}`,
    );

    const ren = runNode(QUANTI_CLI, ['render', qDir], { cwd: tmp });
    assert.notEqual(ren.status, 0, 'render MUST fail-fast on unknown Quali evidence_id');
  }

  // Neg 2: unverified_summary-backed Quali handoff MUST fail (no summary laundering across boxes!)
  {
    const sumQuali = buildQualiVerifiedRun(path.join(tmp, 'q-summary'), {
      provenance: 'unverified_summary',
      coverageStatus: 'full',
      claimStatus: 'hypothesis',
    });
    const qDir = path.join(tmp, 'quanti-summary-handoff');
    scaffoldQuantiFromQuali(qDir, sumQuali, {
      factEvidenceRefs: ['ev-01'],
      sectionEvidenceRefs: [],
    });

    const pre = runNode(QUANTI_CLI, ['check', qDir, '--stage', 'preflight', '--json'], { cwd: tmp });
    assert.equal(pre.status, 1, 'unverified_summary-backed Quali handoff MUST fail preflight check');
    const preJson = JSON.parse(pre.stdout);
    const errCodes = preJson.errors.map((e) => e.code);
    assert.ok(errCodes.includes('summary_provenance_forbidden'), `expected summary_provenance_forbidden, got ${JSON.stringify(errCodes)}`);
    assert.ok(errCodes.includes('quali_evidence_summary_forbidden'), `expected quali_evidence_summary_forbidden, got ${JSON.stringify(errCodes)}`);

    const ren = runNode(QUANTI_CLI, ['render', qDir], { cwd: tmp });
    assert.notEqual(ren.status, 0, 'render MUST refuse unverified_summary-backed Quali evidence');
  }

  // Neg 3: Mixed source + unverified_summary Quali run citing specifically the unverified_summary-origin evidence_id
  {
    const mixedQuali = buildQualiVerifiedRun(path.join(tmp, 'q-mixed-prov'), {
      provenance: 'source',
      coverageStatus: 'full',
      extraSummarySource: true,
    });
    const qDir = path.join(tmp, 'quanti-mixed-cite-summary');
    scaffoldQuantiFromQuali(qDir, mixedQuali, {
      factEvidenceRefs: ['ev-sum-01'],
      sectionEvidenceRefs: [],
    });

    const pre = runNode(QUANTI_CLI, ['check', qDir, '--stage', 'preflight', '--json'], { cwd: tmp });
    assert.equal(pre.status, 1, 'citing a summary-origin evidence_id inside a mixed Quali run MUST fail');
    const preJson = JSON.parse(pre.stdout);
    assert.ok(
      preJson.errors.some((e) => e.code === 'quali_evidence_summary_forbidden'),
      `expected quali_evidence_summary_forbidden, got: ${JSON.stringify(preJson.errors)}`,
    );

    const ren = runNode(QUANTI_CLI, ['render', qDir], { cwd: tmp });
    assert.notEqual(ren.status, 0, 'render MUST refuse citing a summary-origin evidence_id');
  }
});

test('Slice 2C (v4.0): quali-evidence provenance normalization strictly enforces source-index/4.0.0 and rejects retired 2.1.0/3.0.0 ledgers and legacy enums', async (t) => {
  const { resolveQualiEvidenceRefs } = await import('./lib/quali-evidence.mjs');
  const { normalizeProvenance } = await import('./lib/provenance.mjs');

  // Unit seam: normalizeProvenance strictly enforces source-index/4.0.0 and 3-value provenance
  assert.equal(normalizeProvenance('source', { contractVersion: 'source-index/4.0.0' }).value, 'source');
  assert.equal(normalizeProvenance('verified_derived', { contractVersion: 'source-index/4.0.0' }).value, 'verified_derived');
  assert.equal(normalizeProvenance('unverified_summary', { contractVersion: 'source-index/4.0.0' }).value, 'unverified_summary');
  for (const legacy of ['primary', 'secondary', 'press', 'summary']) {
    assert.equal(normalizeProvenance(legacy, { contractVersion: 'source-index/4.0.0' }).value, null, `source-index/4.0.0 MUST reject legacy enum ${legacy}`);
    assert.equal(normalizeProvenance(legacy, { contractVersion: 'source-index/2.1.0' }).value, null, `retired source-index/2.1.0 MUST be rejected`);
  }
  assert.equal(normalizeProvenance('source', { contractVersion: 'source-index/3.0.0' }).value, null, 'retired source-index/3.0.0 MUST be rejected');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-ev-ver-gate-'));
  t.after(() => rmDir(tmp));

  function buildScenario(name, { quantiContractVersion, quantiVaProv, qualiContractVersion, qualiOriginProv }) {
    const scDir = path.join(tmp, name);
    const qualiDir = path.join(scDir, 'quali');
    const quantiDir = path.join(scDir, 'quanti');
    fs.mkdirSync(qualiDir, { recursive: true });
    fs.mkdirSync(quantiDir, { recursive: true });

    const evPath = path.join(qualiDir, 'evidence-index.json');
    fs.writeFileSync(evPath, JSON.stringify({
      schema_version: '2.0',
      entries: [{
        evidence_id: 'ev-01',
        record_id: 'ds__r1',
        source_id: 'src-raw',
        dataset_id: 'src-raw',
        locator: 'r1',
        actor_identity: '受访者甲',
        identity_status: 'verified',
        evidence_role: 'survey_open_ended',
        handle: 'E01',
        text: '测试原音句子。',
        context: '回访',
      }],
    }), 'utf8');

    fs.writeFileSync(path.join(qualiDir, 'source-index.json'), JSON.stringify({
      contract_version: qualiContractVersion,
      source_root: '.',
      sources: [{
        source_id: 'src-raw',
        origin: { path: 'raw.csv', sha256: null },
        provenance: qualiOriginProv,
        audit_layer: { mode: 'source_file', path: null, sha256: null, derived_from_sha256: null, snapshot_sha256: null, method: null, anchor_marks: null },
        coverage: { status: 'full', read_scope: null, reason: null, impact_if_incomplete: null },
        meta: { kind: 'corpus', role: '原始语料' },
      }],
      blind_spots: [],
    }), 'utf8');

    fs.writeFileSync(path.join(quantiDir, 'source-index.json'), JSON.stringify({
      contract_version: quantiContractVersion,
      source_root: '.',
      sources: [{
        source_id: 'va-quali',
        origin: { path: '../quali/report.md', sha256: null },
        provenance: quantiVaProv,
        audit_layer: {
          mode: 'verified_analysis',
          path: null,
          sha256: null,
          derived_from_sha256: null,
          snapshot_sha256: null,
          method: 'planners-quali-box/v4',
          anchor_marks: null,
          derived_from_sources: ['src-raw'],
          upstream_source_index: { path: '../quali/source-index.json', index_sha256: null },
          artifacts: [{ path: '../quali/evidence-index.json', role: 'evidence_index' }],
        },
        coverage: { status: 'full', read_scope: null, reason: null, impact_if_incomplete: null },
        meta: { kind: 'document', role: '定性交接' },
      }],
      blind_spots: [],
    }), 'utf8');

    return resolveQualiEvidenceRefs(quantiDir, { facts: [{ fact_id: 'f1', evidence_refs: ['ev-01'] }], sections: [] });
  }

  // 1) Valid source-index/4.0.0 source + verified_derived resolves cleanly
  const rOk40 = buildScenario('ok40', {
    quantiContractVersion: 'source-index/4.0.0',
    quantiVaProv: 'verified_derived',
    qualiContractVersion: 'source-index/4.0.0',
    qualiOriginProv: 'source',
  });
  assert.equal(rOk40.resolved.size, 1);
  assert.equal(rOk40.summaryViolations.length, 0);

  // 2) Legacy enum inside a source-index/4.0.0 upstream Quali ledger MUST be rejected
  for (const legacy of ['primary', 'secondary', 'press', 'summary']) {
    const r = buildScenario(`up40-${legacy}`, {
      quantiContractVersion: 'source-index/4.0.0',
      quantiVaProv: 'verified_derived',
      qualiContractVersion: 'source-index/4.0.0',
      qualiOriginProv: legacy,
    });
    assert.equal(r.resolved.size, 0, `4.0.0 upstream ledger with legacy provenance=${legacy} MUST NOT resolve`);
    assert.equal(r.summaryViolations.length, 1, `4.0.0 upstream ledger with legacy provenance=${legacy} MUST record violation`);
  }

  // 3) Legacy enum on Quanti 4.0.0 verified_analysis entry MUST be rejected
  const rVa40 = buildScenario('va40-primary', {
    quantiContractVersion: 'source-index/4.0.0',
    quantiVaProv: 'primary',
    qualiContractVersion: 'source-index/4.0.0',
    qualiOriginProv: 'source',
  });
  assert.equal(rVa40.resolved.size, 0, '4.0.0 ledger with legacy provenance=primary on verified_analysis MUST be rejected');
  assert.equal(rVa40.summaryViolations.length, 1);

  // 4) Retired 2.1.0 and 3.0.0 upstream Quali ledgers are strictly rejected
  for (const [tag, ver, prov] of [
    ['up21-secondary', 'source-index/2.1.0', 'secondary'],
    ['up21-summary', 'source-index/2.1.0', 'summary'],
    ['up30-source', 'source-index/3.0.0', 'source'],
  ]) {
    const r = buildScenario(tag, {
      quantiContractVersion: 'source-index/4.0.0',
      quantiVaProv: 'verified_derived',
      qualiContractVersion: ver,
      qualiOriginProv: prov,
    });
    assert.equal(r.resolved.size, 0, `retired ${ver} upstream ledger MUST be rejected`);
    assert.equal(r.summaryViolations.length, 1);
  }
});

test('Slice 2D (T-03): overlapping evidence_refs across facts and sections render ONCE in collapsed <details> while Markdown stays 100% expanded and passes SHA-256 final gate', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-mixed-dedup-'));
  t.after(() => rmDir(tmp));

  const quali = buildQualiVerifiedRun(path.join(tmp, 'quali-work'), {
    provenance: 'source',
    coverageStatus: 'full',
  });
  const quantiDir = path.join(tmp, 'quanti-run');
  // Intentionally overlap ev-01 and ev-02 in BOTH facts[] AND sections[]!
  scaffoldQuantiFromQuali(quantiDir, quali, {
    factEvidenceRefs: ['ev-01', 'ev-02'],
    sectionEvidenceRefs: ['ev-01', 'ev-02', 'ev-03'],
  });

  // Also add a section table to verify progressive disclosure folding in HTML vs full expansion in MD
  const specPath = path.join(quantiDir, 'report-spec.json');
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  spec.sections[0].table = {
    title: '主题评分明细表',
    columns: ['主主题', '平均 NPS'],
    rows: [
      ['续费通知与价格透明', { metric: 'billing_avg_nps' }],
      ['移动端离线同步', { metric: 'mobile_avg_nps' }],
    ],
  };
  fs.writeFileSync(specPath, JSON.stringify(spec, null, 2));

  const ren = runNode(QUANTI_CLI, ['render', quantiDir], { cwd: tmp });
  assert.equal(ren.status, 0, `render failed: ${ren.stderr}\n${ren.stdout}`);

  const fin = runNode(QUANTI_CLI, ['check', quantiDir, '--stage', 'final', '--json'], { cwd: tmp });
  assert.equal(fin.status, 0, `final check failed: ${fin.stderr}\n${fin.stdout}`);

  const html = fs.readFileSync(path.join(quantiDir, 'analysis-report.html'), 'utf8');
  const md = fs.readFileSync(path.join(quantiDir, 'analysis-report.md'), 'utf8');

  // 1. Each cited evidence_id must render EXACTLY ONCE in HTML (zero duplication between facts & sections)
  for (const evId of ['ev-01', 'ev-02', 'ev-03']) {
    const matches = [...html.matchAll(new RegExp(`data-evidence-id="${evId}"`, 'g'))];
    assert.equal(matches.length, 1, `expected data-evidence-id="${evId}" to render exactly once in HTML, got ${matches.length}`);
  }
  const evZones = [...html.matchAll(/class="quali-evidence-zone"/g)];
  assert.equal(evZones.length, 1, `expected 1 deduplicated quali-evidence-zone in section, got ${evZones.length}`);

  // 2. Evidence zone, supporting facts list, and section data table are ALL wrapped inside default-collapsed <details> in HTML
  assert.match(html, /<details\b(?![^>]*\bopen\b)[^>]*class="[^"]*\bfold-evidence\b[^"]*"[^>]*>[\s\S]*?class="quali-evidence-zone"/, 'quali-evidence-zone must be wrapped in a default-collapsed <details class="...fold-evidence...">');
  assert.match(html, /<details\b(?![^>]*\bopen\b)[^>]*class="[^"]*\bfold-facts\b[^"]*"[^>]*>[\s\S]*?class="finding-list"/, 'supporting facts list must be wrapped in a default-collapsed <details class="...fold-facts...">');
  assert.match(html, /<details\b(?![^>]*\bopen\b)[^>]*class="[^"]*\bfold-table\b[^"]*"[^>]*>[\s\S]*?主题评分明细表/, 'section table must be wrapped in a default-collapsed <details class="...fold-table...">');

  // 3. Markdown stays 100% expanded (zero <details>) AND also deduplicates overlapping quotes!
  assert.equal(md.includes('<details'), false, 'single-source Markdown must stay 100% expanded (zero <details>)');
  for (const handle of ['[E01]', '[E02]', '[E03]']) {
    const mdMatches = [...md.matchAll(new RegExp(handle.replace(/[[\]]/g, '\\$&'), 'g'))];
    assert.equal(mdMatches.length, 1, `expected Markdown to render ${handle} once without facts/sections duplication, got ${mdMatches.length}`);
  }
  assert.ok(md.includes('### 支撑事实与证据'), 'Markdown must keep expanded facts section');
  assert.ok(md.includes('| 主主题 | 平均 NPS |'), 'Markdown must keep expanded section table');
});

test('Slice 3 (Wave 1 T-01): --from-quali-analysis prefers analysis-dataset.jsonl, falls back transparently to coded-corpus.jsonl, and preserves upstream record_id with row_id mirror', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-mixed-t01-'));
  t.after(() => rmDir(tmp));

  function buildAnalysisDatasetQualiRun(baseDir, { writeAnalysisDataset = true, writeLegacyCodedCorpus = false } = {}) {
    const rawDir = path.join(baseDir, 'raw');
    const runDir = path.join(baseDir, 'quali-run');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.mkdirSync(runDir, { recursive: true });

    fs.writeFileSync(path.join(rawDir, 'comments.csv'), 'id,body\nc1,续航稳但价格高\nc2,配色惊艳愿意复购\n', 'utf8');
    fs.writeFileSync(path.join(runDir, 'normalized-corpus.jsonl'), [
      JSON.stringify({
        record_id: 'social-q2__c1',
        source_id: 'social-q2',
        dataset_id: 'social-q2',
        locator: 'c1',
        actor_identity: '用户1',
        identity_status: 'verified',
        evidence_role: 'consumer_spontaneous',
        text: '续航稳但价格高',
        raw_meta: { id: 'c1', likes: '1.5千', price_tier: 'high' },
      }),
      JSON.stringify({
        record_id: 'social-q2__c2',
        source_id: 'social-q2',
        dataset_id: 'social-q2',
        locator: 'c2',
        actor_identity: '用户2',
        identity_status: 'verified',
        evidence_role: 'consumer_spontaneous',
        text: '配色惊艳愿意复购',
        raw_meta: { id: 'c2', likes: '800', price_tier: 'mid' },
      }),
    ].join('\n') + '\n', 'utf8');

    const analysisArtifacts = [
      { role: 'evidence_index', path: 'evidence-index.json' },
      { role: 'report_markdown', path: 'report.md' },
    ];
    if (writeAnalysisDataset) {
      fs.writeFileSync(path.join(runDir, 'analysis-dataset.jsonl'), [
        JSON.stringify({
          record_id: 'social-q2__c1',
          source_id: 'social-q2',
          primary_code: 'price_friction',
          codes: ['price_friction', 'battery_praise'],
          sentiment: 'mixed',
          brand_stance: 'neutral',
          friction_tags: ['price', 'value_gap'],
          dataset_origin_marker: 'from_analysis_dataset',
        }),
        JSON.stringify({
          record_id: 'social-q2__c2',
          source_id: 'social-q2',
          primary_code: 'design_appeal',
          codes: ['design_appeal'],
          sentiment: 'positive',
          brand_stance: 'promoter',
          friction_tags: [],
          dataset_origin_marker: 'from_analysis_dataset',
        }),
      ].join('\n') + '\n', 'utf8');
      analysisArtifacts.unshift({ role: 'analysis_dataset', path: 'analysis-dataset.jsonl' });
    }
    if (writeLegacyCodedCorpus) {
      fs.writeFileSync(path.join(runDir, 'coded-corpus.jsonl'), [
        JSON.stringify({
          record_id: 'social-q2__c1',
          primary_code: 'legacy_code',
          codes: ['legacy_code'],
          dataset_origin_marker: 'from_legacy_coded_corpus',
        }),
        JSON.stringify({
          record_id: 'social-q2__c2',
          primary_code: 'legacy_code',
          codes: ['legacy_code'],
          dataset_origin_marker: 'from_legacy_coded_corpus',
        }),
      ].join('\n') + '\n', 'utf8');
      analysisArtifacts.push({ role: 'coded_corpus', path: 'coded-corpus.jsonl' });
    }

    fs.writeFileSync(path.join(runDir, 'evidence-index.json'), JSON.stringify({
      schema_version: '2.0',
      entries: [{
        evidence_id: 'ev-1',
        record_id: 'social-q2__c1',
        source_id: 'social-q2',
        dataset_id: 'social-q2',
        locator: 'c1',
        actor_identity: '用户1',
        identity_status: 'verified',
        evidence_role: 'consumer_spontaneous',
        handle: 'E01',
        text: '续航稳但价格高',
        context: '社媒评论',
      }],
    }, null, 2), 'utf8');
    fs.writeFileSync(path.join(runDir, 'report.md'), '# Quali Analysis Dataset Report\n', 'utf8');

    const siPath = path.join(runDir, 'source-index.json');
    const fc = (args, stdin) => {
      const r = spawnSync(process.execPath, [FACT_CHECK_CLI, ...args], {
        cwd: baseDir,
        encoding: 'utf8',
        input: stdin,
        maxBuffer: 16 * 1024 * 1024,
      });
      assert.equal(r.status, 0, `fact-check ${args.join(' ')} failed: ${r.stderr}\n${r.stdout}`);
    };
    fc(['ledger', 'init', siPath, '--source-root', '..']);
    fc(['ledger', 'register', siPath, '--json-stdin', '--stamp', '--strict-files'], JSON.stringify([{
      source_id: 'social-q2',
      origin: { path: 'raw/comments.csv' },
      provenance: 'source',
      coverage: { status: 'full', read_scope: null, reason: null, impact_if_incomplete: null },
      audit_layer: {
        mode: 'normalized_corpus',
        path: 'normalized-corpus.jsonl',
        method: 'planners-quali-box/ingest',
        snapshot_sha256: 'c'.repeat(64),
      },
      meta: { kind: 'corpus', role: '社媒原始评论' },
    }]));
    fs.writeFileSync(path.join(runDir, 'verified-analysis.json'), JSON.stringify({
      contract_version: 'verified-analysis/1.0.0',
      source_id: 'quali-social-q2',
      report_path: 'report.md',
      kind: 'document',
      role: '社媒评论定性主题诊断',
      method: 'planners-quali-box/v4',
      source_index: 'source-index.json',
      derived_from_sources: ['social-q2'],
      artifacts: analysisArtifacts,
    }, null, 2), 'utf8');
    fc(
      ['ledger', 'register', siPath, '--json-stdin', '--stamp', '--strict-files'],
      JSON.stringify({
        source_id: 'quali-social-q2',
        origin: { path: 'quali-run/report.md' },
        provenance: 'verified_derived',
        coverage: { status: 'full', read_scope: null, reason: null, impact_if_incomplete: null },
        audit_layer: {
          mode: 'verified_analysis',
          path: 'verified-analysis.json',
          method: 'planners-quali-box/v4',
          artifacts: analysisArtifacts,
          derived_from_sources: ['social-q2'],
        },
        meta: { kind: 'document', role: '社媒评论定性主题诊断' },
      }),
    );
    return runDir;
  }

  // Case A: Quali run has ONLY analysis-dataset.jsonl (no coded-corpus.jsonl)
  const qualiOnlyAD = buildAnalysisDatasetQualiRun(path.join(tmp, 'case-a'), {
    writeAnalysisDataset: true,
    writeLegacyCodedCorpus: false,
  });
  const outA = path.join(tmp, 'quanti-a', 'analysis-dataset.jsonl');
  const resA = runNode(QUANTI_CLI, ['normalize', '--from-quali-analysis', qualiOnlyAD, '--output', outA], { cwd: tmp });
  assert.equal(resA.status, 0, `analysis-dataset only handoff failed:\n${resA.stderr}\n${resA.stdout}`);
  const outJsonA = JSON.parse(resA.stdout);
  assert.equal(outJsonA.quali_handoff.dataset_format, 'analysis-dataset');
  assert.match(outJsonA.quali_handoff.analysis_dataset_path, /analysis-dataset\.jsonl$/);
  const rowsA = fs.readFileSync(outA, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rowsA.length, 2);
  const c1A = rowsA.find((r) => r.record_id === 'social-q2__c1');
  assert.ok(c1A);
  assert.equal(c1A.row_id, 'social-q2__c1', 'row_id must mirror inherited upstream record_id (no competing r_* minted)');
  assert.equal(c1A.sentiment, 'mixed');
  assert.equal(c1A.brand_stance, 'neutral');
  assert.equal(c1A.friction_tags, 'price|value_gap');
  assert.equal(c1A.likes, 1500);
  assert.equal(c1A.code__price_friction, 1);
  assert.equal(c1A.code__battery_praise, 1);
  const manifestA = JSON.parse(fs.readFileSync(path.join(tmp, 'quanti-a', 'dataset-manifest.json'), 'utf8'));
  assert.equal(manifestA.primary_key, 'record_id');
  assert.equal(manifestA.tables[0].primary_key_source, 'inherited');

  // Case B: Quali run has BOTH analysis-dataset.jsonl AND legacy coded-corpus.jsonl -> MUST prefer analysis-dataset.jsonl
  const qualiBoth = buildAnalysisDatasetQualiRun(path.join(tmp, 'case-b'), {
    writeAnalysisDataset: true,
    writeLegacyCodedCorpus: true,
  });
  const outB = path.join(tmp, 'quanti-b', 'analysis-dataset.jsonl');
  const resB = runNode(QUANTI_CLI, ['normalize', '--from-quali-analysis', qualiBoth, '--output', outB], { cwd: tmp });
  assert.equal(resB.status, 0, `dual dataset handoff failed:\n${resB.stderr}\n${resB.stdout}`);
  const rowsB = fs.readFileSync(outB, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rowsB[0].dataset_origin_marker, 'from_analysis_dataset', 'must prioritize analysis-dataset.jsonl over legacy coded-corpus.jsonl');
  assert.equal(rowsB[0].row_id, rowsB[0].record_id);

  // Case C: Legacy Quali run has ONLY coded-corpus.jsonl -> transparent fallback, still inherits record_id + mirrors row_id
  const qualiLegacy = buildAnalysisDatasetQualiRun(path.join(tmp, 'case-c'), {
    writeAnalysisDataset: false,
    writeLegacyCodedCorpus: true,
  });
  const outC = path.join(tmp, 'quanti-c', 'analysis-dataset.jsonl');
  const resC = runNode(QUANTI_CLI, ['normalize', '--from-quali-analysis', qualiLegacy, '--output', outC], { cwd: tmp });
  assert.equal(resC.status, 0, `legacy coded-corpus handoff failed:\n${resC.stderr}\n${resC.stdout}`);
  const outJsonC = JSON.parse(resC.stdout);
  assert.equal(outJsonC.quali_handoff.dataset_format, 'coded-corpus');
  const rowsC = fs.readFileSync(outC, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rowsC[0].dataset_origin_marker, 'from_legacy_coded_corpus');
  assert.equal(rowsC[0].record_id, 'social-q2__c1');
  assert.equal(rowsC[0].row_id, 'social-q2__c1');

  // Case D: Explicit --analysis-dataset standalone flag
  const outD = path.join(tmp, 'quanti-d', 'analysis-dataset.jsonl');
  const resD = runNode(QUANTI_CLI, [
    'normalize',
    '--analysis-dataset', path.join(qualiOnlyAD, 'analysis-dataset.jsonl'),
    '--output', outD,
    '--provenance', 'source',
  ], { cwd: tmp });
  assert.equal(resD.status, 0, `--analysis-dataset standalone failed:\n${resD.stderr}\n${resD.stdout}`);
  const rowsD = fs.readFileSync(outD, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rowsD.map((r) => r.record_id), ['social-q2__c1', 'social-q2__c2']);
  assert.deepEqual(rowsD.map((r) => r.row_id), ['social-q2__c1', 'social-q2__c2']);
});

test('v3.1 Mixed-Method Operator E2E: Quali multi-label analysis-dataset.jsonl -> Quanti coded_corpus_quant.py -> render & final check with verbatim evidence_id quotes & blind-spot inheritance', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-v31-coded-quant-'));
  t.after(() => rmDir(tmp));

  const qualiBase = path.join(tmp, 'quali-v31');
  const qualiRaw = path.join(qualiBase, 'raw');
  const qualiRun = path.join(qualiBase, 'quali-run');
  const quantiRun = path.join(tmp, 'quanti-v31');
  fs.mkdirSync(qualiRaw, { recursive: true });
  fs.mkdirSync(qualiRun, { recursive: true });
  fs.mkdirSync(quantiRun, { recursive: true });

  const rawRecords = [
    { id: 'm1', author: '林岚', brand: '晨光冷萃', score: 9, primary: '冷萃香气足', codes: ['冷萃香气足', '提神不心悸'], body: '早高峰地铁口开瓶就能闻到干净冷萃花果香，喝完一上午提神也不心悸' },
    { id: 'm2', author: '周远', brand: '晨光冷萃', score: 9, primary: '冷萃香气足', codes: ['冷萃香气足', '提神不心悸'], body: '工位午后犯困来一瓶，冷萃香气很扎实，喝两瓶也没有手抖心慌的感觉' },
    { id: 'm3', author: '许诺', brand: '晨光冷萃', score: 8, primary: '冷萃香气足', codes: ['冷萃香气足', '提神不心悸'], body: '冷萃中烘豆香比普通瓶装咖啡层次更清亮，熬夜改方案提神很稳' },
    { id: 'm4', author: '陈澈', brand: '晨光冷萃', score: 10, primary: '冷萃香气足', codes: ['冷萃香气足', '提神不心悸'], body: '复购第三次了，香气不发酸且咖啡因刺激温和，早会前必带一瓶' },
    { id: 'm5', author: '赵宁', brand: '晨光冷萃', score: 9, primary: '冷萃香气足', codes: ['冷萃香气足', '提神不心悸'], body: '冷萃尾韵干净，下午三点开会前喝完思路清醒但不心悸' },
    { id: 'm6', author: '孙禾', brand: '晨光冷萃', score: 8, primary: '冷萃香气足', codes: ['冷萃香气足', '提神不心悸'], body: '冷藏后开盖咖啡香气扑面而来，比意式浓缩柔和不伤胃不心慌' },
    { id: 'm7', author: '吴言', brand: '晨光冷萃', score: 9, primary: '冷萃香气足', codes: ['冷萃香气足', '提神不心悸'], body: '出差高铁上带两瓶，冷萃豆香很正，提神续航久也没有心率飙升' },
    { id: 'm8', author: '郑清', brand: '晨光冷萃', score: 10, primary: '冷萃香气足', codes: ['冷萃香气足', '提神不心悸'], body: '香醇度和温和提神兼顾得很好，已经替掉楼下便利店美式' },
    { id: 'm9', author: '冯屿', brand: '晨光冷萃', score: 9, primary: '冷萃香气足', codes: ['冷萃香气足', '提神不心悸'], body: '冰镇饮用花香明显，连续加班喝完专注度够且不心悸' },
    { id: 'm10', author: '褚微', brand: '晨光冷萃', score: 8, primary: '冷萃香气足', codes: ['冷萃香气足', '提神不心悸'], body: '咖啡香气干净顺滑，晨间通勤喝一瓶醒神不发慌' },
    { id: 'm11', author: '卫川', brand: '晨光冷萃', score: 9, primary: '冷萃香气足', codes: ['冷萃香气足', '提神不心悸'], body: '冷萃香气在即饮线里很突出，提神体感平顺不心悸' },
    { id: 'm12', author: '蒋安', brand: '晨光冷萃', score: 8, primary: '冷萃香气足', codes: ['冷萃香气足', '零糖无负担'], body: '配料表只有水和咖啡豆零糖零脂，同时保留了扎实的冷萃香气' },
    { id: 'm13', author: '沈知', brand: '晨光冷萃', score: 8, primary: '零糖无负担', codes: ['零糖无负担', '提神不心悸'], body: '控糖期最看重零糖无负担，顺带下午提神不会心悸' },
    { id: 'm14', author: '韩溪', brand: '晨光冷萃', score: 7, primary: '零糖无负担', codes: ['零糖无负担', '提神不心悸'], body: '减脂期每天来一瓶零糖无心理负担，提神效果温和够用' },
    { id: 'm15', author: '杨帆', brand: '晨光冷萃', score: 4, primary: '包装漏液吐槽', codes: ['包装漏液吐槽'], body: '快递箱里有一瓶瓶盖拧得偏松，放进通勤包倒置渗出了一点咖啡液' },
    { id: 'm16', author: '朱墨', brand: '星野气泡', score: 2, primary: '包装漏液吐槽', codes: ['包装漏液吐槽', '零糖无负担'], body: '虽然主打零糖无负担，但拧开瞬间气泡冲顶喷了满手，放包里还漏液打湿文件' },
    { id: 'm17', author: '秦朗', brand: '星野气泡', score: 3, primary: '包装漏液吐槽', codes: ['包装漏液吐槽', '零糖无负担'], body: '零糖配方本身不错，可是瓶口密封圈偏薄，通勤背包颠簸后直接漏液' },
    { id: 'm18', author: '尤敏', brand: '星野气泡', score: 3, primary: '包装漏液吐槽', codes: ['包装漏液吐槽', '零糖无负担'], body: '买整箱图个零糖清爽，结果快递到手三瓶铝膜渗漏黏糊糊的' },
    { id: 'm19', author: '许青', brand: '星野气泡', score: 2, primary: '包装漏液吐槽', codes: ['包装漏液吐槽', '零糖无负担'], body: '零糖口感可以，但摇晃一点就从瓶盖缝隙冒气漏液，根本不敢带出门' },
    { id: 'm20', author: '何舟', brand: '星野气泡', score: 4, primary: '包装漏液吐槽', codes: ['包装漏液吐槽', '零糖无负担'], body: '零糖无负担是卖点，不过密封盖二次拧紧还是漏液，只敢在家里喝' },
    { id: 'm21', author: '吕明', brand: '星野气泡', score: 3, primary: '包装漏液吐槽', codes: ['包装漏液吐槽', '零糖无负担'], body: '健身后想喝点零糖气泡解腻，结果包里漏了一滩非常劝退' },
    { id: 'm22', author: '施雨', brand: '星野气泡', score: 2, primary: '包装漏液吐槽', codes: ['包装漏液吐槽', '零糖无负担'], body: '零糖喝着没压力，但封口工艺太松散，开箱就有漏液残渍' },
    { id: 'm23', author: '张越', brand: '星野气泡', score: 3, primary: '包装漏液吐槽', codes: ['包装漏液吐槽', '零糖无负担'], body: '配料确实零糖，然而喝一半拧回包里必然漏液，体验大打折扣' },
    { id: 'm24', author: '孔宁', brand: '星野气泡', score: 4, primary: '包装漏液吐槽', codes: ['包装漏液吐槽', '零糖无负担'], body: '冲着零糖买的，可惜瓶身抗压差挤压后盖口渗漏' },
    { id: 'm25', author: '曹峻', brand: '星野气泡', score: 2, primary: '包装漏液吐槽', codes: ['包装漏液吐槽', '零糖无负担'], body: '零糖无负担本来想回购，连续两单遇上运输漏液直接放弃' },
    { id: 'm26', author: '严舒', brand: '星野气泡', score: 6, primary: '零糖无负担', codes: ['零糖无负担'], body: '居家配餐喝冰镇零糖气泡很解腻，没有额外热量焦虑' },
    { id: 'm27', author: '华松', brand: '星野气泡', score: 7, primary: '零糖无负担', codes: ['零糖无负担'], body: '晚饭后想喝带气饮品，零糖无负担喝完心里踏实' },
    { id: 'm28', author: '金悦', brand: '星野气泡', score: 6, primary: '零糖无负担', codes: ['零糖无负担'], body: '聚餐解辣配零糖气泡挺合适，冷藏后气泡绵密' },
    { id: 'm29', author: '魏哲', brand: '星野气泡', score: 7, primary: '零糖无负担', codes: ['零糖无负担'], body: '控糖期替代甜汽水的固定选项，味道清爽不齁' },
    { id: 'm30', author: '陶然', brand: '星野气泡', score: 7, primary: '冷萃香气足', codes: ['冷萃香气足'], body: '这款气泡冷萃联名款的咖啡香气比普通气泡水更有层次感' },
  ];

  const rawCsv = path.join(qualiRaw, 'rtd_reviews_q3.csv');
  fs.writeFileSync(
    rawCsv,
    ['id,author,role,brand,time,satisfaction_score,body']
      .concat(rawRecords.map((r, idx) => `${r.id},${r.author},consumer_spontaneous,${r.brand},2026-08-${String((idx % 20) + 1).padStart(2, '0')},${r.score},"${r.body}"`))
      .join('\n') + '\n',
    'utf8',
  );

  const expectedGap = '2026年8月21日至31日线下商超渠道调研记录尚未回收';
  const corpusPath = path.join(qualiRun, 'normalized-corpus.jsonl');
  fs.writeFileSync(
    corpusPath,
    rawRecords.map((r, idx) => JSON.stringify({
      record_id: `rtd-q3-reviews__${r.id}`,
      source_id: 'rtd-q3-reviews',
      dataset_id: 'rtd-q3-reviews',
      locator: r.id,
      actor_identity: r.author,
      identity_status: 'verified',
      evidence_role: 'consumer_spontaneous',
      parent_id: null,
      thread_id: `th-${r.id}`,
      timestamp: `2026-08-${String((idx % 20) + 1).padStart(2, '0')}`,
      group: r.brand,
      text: r.body,
      context: r.brand,
      raw_meta: { id: r.id, author: r.author, brand: r.brand, satisfaction_score: r.score },
    })).join('\n') + '\n',
    'utf8',
  );

  const adPath = path.join(qualiRun, 'analysis-dataset.jsonl');
  fs.writeFileSync(
    adPath,
    rawRecords.map((r) => JSON.stringify({
      record_id: `rtd-q3-reviews__${r.id}`,
      primary_code: r.primary,
      codes: r.codes,
      brand: r.brand,
      satisfaction_score: r.score,
    })).join('\n') + '\n',
    'utf8',
  );

  fs.writeFileSync(path.join(qualiRun, 'evidence-index.json'), JSON.stringify({
    schema_version: '2.0',
    entries: [
      {
        evidence_id: 'ev-01',
        record_id: 'rtd-q3-reviews__m1',
        source_id: 'rtd-q3-reviews',
        dataset_id: 'rtd-q3-reviews',
        locator: 'm1',
        actor_identity: '林岚',
        identity_status: 'verified',
        evidence_role: 'consumer_spontaneous',
        handle: 'E01',
        text: '早高峰地铁口开瓶就能闻到干净冷萃花果香，喝完一上午提神也不心悸',
        context: '晨光冷萃 | 评分 9',
      },
      {
        evidence_id: 'ev-04',
        record_id: 'rtd-q3-reviews__m16',
        source_id: 'rtd-q3-reviews',
        dataset_id: 'rtd-q3-reviews',
        locator: 'm16',
        actor_identity: '朱墨',
        identity_status: 'verified',
        evidence_role: 'consumer_spontaneous',
        handle: 'E04',
        text: '虽然主打零糖无负担，但拧开瞬间气泡冲顶喷了满手，放包里还漏液打湿文件',
        context: '星野气泡 | 评分 2',
      },
    ],
  }, null, 2), 'utf8');
  fs.writeFileSync(path.join(qualiRun, 'report.md'), '# Q3 即饮双品牌定性主题诊断\n', 'utf8');

  const siPath = path.join(qualiRun, 'source-index.json');
  const fc = (args, stdin) => {
    const r = spawnSync(process.execPath, [FACT_CHECK_CLI, ...args], {
      cwd: qualiBase,
      encoding: 'utf8',
      input: stdin,
      maxBuffer: 16 * 1024 * 1024,
    });
    assert.equal(r.status, 0, `fact-check ${args.join(' ')} failed:\n${r.stderr}\n${r.stdout}`);
  };
  fc(['ledger', 'init', siPath, '--source-root', '..']);
  fc(['ledger', 'register', siPath, '--json-stdin', '--stamp', '--strict-files'], JSON.stringify([{
    source_id: 'rtd-q3-reviews',
    origin: { path: 'raw/rtd_reviews_q3.csv' },
    provenance: 'source',
    coverage: {
      status: 'partial',
      read_scope: '2026年8月1日至20日首批30条实名复购调研语料',
      reason: '线上调研先期截断',
      impact_if_incomplete: '线下即饮场景对便携度与价格敏感度的主题占比尚未覆盖',
    },
    audit_layer: {
      mode: 'normalized_corpus',
      path: 'normalized-corpus.jsonl',
      method: 'planners-quali-box/ingest',
      snapshot_sha256: 'd'.repeat(64),
    },
    meta: { kind: 'corpus', role: 'Q3 即饮咖啡与气泡饮双品牌实名用户反馈一手语料' },
    blind_spot: {
      source_id: 'rtd-q3-reviews',
      gap_scope: expectedGap,
      reason: '线上调研先期截断',
      impact: '线下即饮场景对便携度与价格敏感度的主题占比尚未覆盖',
    },
  }]));
  const qualiArtifacts = [
    { role: 'analysis_dataset', path: 'analysis-dataset.jsonl' },
    { role: 'evidence_index', path: 'evidence-index.json' },
    { role: 'report_markdown', path: 'report.md' },
  ];
  fs.writeFileSync(path.join(qualiRun, 'verified-analysis.json'), JSON.stringify({
    contract_version: 'verified-analysis/1.0.0',
    source_id: 'quali-rtd-q3',
    report_path: 'report.md',
    kind: 'document',
    role: 'Q3 双品牌定性主题诊断',
    method: 'planners-quali-box/v4',
    source_index: 'source-index.json',
    derived_from_sources: ['rtd-q3-reviews'],
    artifacts: qualiArtifacts,
  }, null, 2), 'utf8');
  fc(
    ['ledger', 'register', siPath, '--json-stdin', '--stamp', '--strict-files'],
    JSON.stringify({
      source_id: 'quali-rtd-q3',
      origin: { path: 'quali-run/report.md' },
      provenance: 'verified_derived',
      coverage: { status: 'full', read_scope: null, reason: null, impact_if_incomplete: null },
      audit_layer: {
        mode: 'verified_analysis',
        path: 'verified-analysis.json',
        method: 'planners-quali-box/v4',
        artifacts: qualiArtifacts,
        derived_from_sources: ['rtd-q3-reviews'],
      },
      meta: { kind: 'document', role: 'Q3 双品牌定性主题诊断' },
    }),
  );

  // Quanti pipeline: inspect -> normalize --from-quali-analysis -> compute coded_corpus_quant.py -> render -> check --stage final
  assert.equal(runNode(QUANTI_CLI, ['inspect', adPath, '--output', path.join(quantiRun, 'data-profile.json')], { cwd: quantiRun }).status, 0);
  const normRes = runNode(QUANTI_CLI, [
    'normalize',
    '--from-quali-analysis', qualiRun,
    '--output', path.join(quantiRun, 'analysis-dataset.jsonl'),
  ], { cwd: quantiRun });
  assert.equal(normRes.status, 0, `normalize failed:\n${normRes.stderr}\n${normRes.stdout}`);
  const normJson = JSON.parse(normRes.stdout);
  assert.equal(normJson.quali_handoff.dataset_format, 'analysis-dataset');
  assert.equal(normJson.quali_handoff.inherited_blind_spots, 1);

  fs.writeFileSync(path.join(quantiRun, 'plan.json'), JSON.stringify({
    schema_version: '1.0',
    context_id: 'rtd-v31-mixed-quant',
    tier: 'standard',
    decision_question: '双品牌在多标签定性主题上的结构性超配/低配、主题共现强度及对满意度评分的统计差异如何？',
    decision_context: {
      known: ['承接 planners-quali-box 已验证的 30 条多标签分析底表与原音证据'],
      unknown: [expectedGap],
    },
    primary_method: 'mixed-analysis-dataset-quant',
    secondary_methods: [],
    analysis_angles: ['定性编码量化', '分组显著性与效应量'],
    classification_enabled: false,
    viability: { status: 'ok', fatal_override_approved: false, fork_scope: null },
    dedup_policy: { entity_key: 'record_id', policy: 'keep-first' },
    metric_contracts: [
      {
        contract_id: 'analysis-dataset-semantic-quant',
        observation_unit: '已编码双品牌实名用户评论记录',
        definition: '多标签主题占比 Wilson 95% CI、共现 Lift/PMI、Brand×Theme 卡方与标准化 Pearson 残差、Cramér V 及 Theme×Score BH-FDR',
        denominator: '全部30条已编码实名评论记录',
        allowed_uses: ['品牌间主题结构差异、主题共现强度与满意度评分关联诊断'],
        forbidden_uses: ['全市场份额外推或因果归因'],
      },
    ],
    planned_views: [
      { view_id: 'theme-wilson-ci', relation: '多标签主题覆盖占比与 Wilson 95% 置信区间', status: 'keep', omission_reason: null },
      { view_id: 'cooccurrence-lift', relation: '多标签主题共现 Lift 倍数对比', status: 'keep', omission_reason: null },
    ],
    confirmation_scope: '方案确认（Plan Sign-off）承接定性分析底表运行 coded_corpus_quant.py 算子完成多标签量化并保留原音证据回溯。',
  }, null, 2), 'utf8');

  const codedQuantPy = path.join(QUANTI_ROOT, 'references', 'stats-templates', 'coded_corpus_quant.py');
  const compRes = runNode(QUANTI_CLI, [
    'compute',
    '--script', codedQuantPy,
    '--run-dir', quantiRun,
    '--',
    '--group-col', 'brand',
    '--metric-col', 'satisfaction_score',
    '--contract-id', 'analysis-dataset-semantic-quant',
  ], { cwd: quantiRun });
  assert.equal(compRes.status, 0, `coded_corpus_quant.py compute failed:\n${compRes.stderr}\n${compRes.stdout}`);

  const resDoc = JSON.parse(fs.readFileSync(path.join(quantiRun, 'analysis-results.json'), 'utf8'));
  const R = resDoc.results;
  assert.ok(resDoc.computation_trace?.solver_engine);
  assert.equal(R['corpus-n'].value, 30);
  assert.ok(Math.abs(R['contingency-chi2'].value - 17.337995) < 1e-4);
  assert.ok(Math.abs(R['contingency-cramers-v'].value - Math.sqrt(17.337995 / 30)) < 1e-4);

  fs.writeFileSync(path.join(quantiRun, 'report-spec.json'), JSON.stringify({
    schema_version: '3.1',
    context_id: 'rtd-v31-mixed-quant',
    title: 'Q3 即饮双品牌分析底表多标签量化与满意度关联诊断',
    subtitle: '由 coded_corpus_quant.py 算子驱动的 Wilson CI、共现 Lift、品牌残差与 BH-FDR 混合报告',
    tier: 'standard',
    confirmation_scope: '方案确认（Plan Sign-off）承接定性分析底表运行 coded_corpus_quant.py 算子完成多标签量化并保留原音证据回溯。',
    meta: {
      编码样本总量: '{{metric:corpus_n}}',
      人均标签数: '{{metric:avg_codes}}',
      品牌主题V值: '{{metric:cramers_v}}',
      FDR显著主题数: '{{metric:sig_fdr_cnt}}',
    },
    metrics: {
      corpus_n: { result_id: 'corpus-n', format: 'number', digits: 0, unit: '条' },
      avg_codes: { result_id: 'avg-codes-per-record', format: 'number', digits: 2, unit: '个' },
      chi2_stat: { result_id: 'contingency-chi2', format: 'number', digits: 2, unit: '' },
      cramers_v: { result_id: 'contingency-cramers-v', format: 'number', digits: 2, unit: '' },
      sig_cells: { result_id: 'contingency-significant-cell-count', format: 'number', digits: 0, unit: '格' },
      sig_fdr_cnt: { result_id: 'theme-metric-significant-fdr-count', format: 'number', digits: 0, unit: '项' },
    },
    facts: [
      {
        fact_id: 'f-brand-theme',
        type: 'fact',
        robustness_status: 'verified',
        title: '双品牌主主题分布强分化，且多个多标签主题在 BH-FDR 校正后与满意度评分显著关联',
        text: '全部 {{metric:corpus_n}} 实名评论平均每条携带 {{metric:avg_codes}} 标签；Brand×Theme 检验 χ² = {{metric:chi2_stat}}，效应量 Cramér\'s V = {{metric:cramers_v}}（{{metric:sig_cells}} 显著残差格），且 {{metric:sig_fdr_cnt}} 主题在 BH-FDR 校正后与满意度显著相关。',
        result_refs: ['corpus-n', 'avg-codes-per-record', 'contingency-chi2', 'contingency-cramers-v', 'contingency-significant-cell-count', 'theme-metric-significant-fdr-count', 'multilabel-theme-series', 'cooccurrence-matrix-series'],
        source: 'Q3 双品牌分析底表（Quali verified_analysis 交接 + coded_corpus_quant.py）',
        limitations: [expectedGap],
        evidence_refs: ['ev-01', 'ev-04'],
      },
    ],
    judgments: [
      {
        judgment_id: 'j-seal-and-aroma',
        title: '晨光稳固香气加不心悸高共现优势，星野须先补齐防漏密封再承接通勤入口',
        fact_refs: ['f-brand-theme'],
        result_refs: ['contingency-chi2', 'contingency-cramers-v', 'theme-metric-significant-fdr-count'],
        interpretation: '品牌与主题强关联（Cramér\'s V = {{metric:cramers_v}}，χ² = {{metric:chi2_stat}}），且 {{metric:sig_fdr_cnt}} 主题在 BH-FDR 校正后与满意度评分显著相关；原音回溯证实漏液痛点直接阻断零糖气泡的通勤便携场景。',
        decision_change: '优先对星野气泡启动瓶口密封件改款与小批通勤抗压实测，同时稳固晨光冷萃早高峰沟通资产。',
        counterevidence: ['星野气泡在居家配餐场景仍获正面评价。'],
        limitation: '当前仅覆盖线上实名调研，关联结果不构成因果增量证明。',
        claim_status: 'conditional',
        action_status: 'test-first',
        action: '围绕瓶口密封圈改款开展小规模通勤场景灰度验证，并补采线下商超样本后复算。',
      },
    ],
    hero: {
      judgment_id: 'j-seal-and-aroma',
      eyebrow: 'MIXED-METHOD QUANTIFICATION',
      answer: '基于 {{metric:corpus_n}} 多标签分析底表（人均 {{metric:avg_codes}} 标签），双品牌主题结构高度分化（χ² = {{metric:chi2_stat}}，Cramér\'s V = {{metric:cramers_v}}，{{metric:sig_cells}} 显著残差格），且 {{metric:sig_fdr_cnt}} 主题经 BH-FDR 校正后与满意度显著相关。',
      evidence: ['晨光冷萃高频共现冷萃香气足与提神不心悸，星野气泡集中暴露包装漏液痛点。'],
      kpis: [
        { label: '样本总量', metric: 'corpus_n', note: '对齐 Quali 分析底表' },
        { label: '品牌×主题 V', metric: 'cramers_v', note: '结构分化效应量' },
        { label: '显著残差格', metric: 'sig_cells', note: '|r| > 1.96' },
        { label: 'BH-FDR 显著项', metric: 'sig_fdr_cnt', note: '主题×评分检验' },
      ],
      conclusions: [
        { judgment_id: 'j-seal-and-aroma', summary: '香气加温和提神构筑高分壁垒，防漏密封是通勤入口硬门槛。', target: 'sec-mixed' },
      ],
    },
    sections: [
      {
        id: 'sec-mixed',
        judgment_id: 'j-seal-and-aroma',
        nav: '多标签量化',
        lede: '直接消费 coded_corpus_quant.py 产出的 Wilson 置信区间与多标签共现 Lift。',
        fact_refs: ['f-brand-theme'],
        evidence_refs: ['ev-01', 'ev-04'],
        charts: [
          {
            view_id: 'theme-wilson-ci',
            type: 'interval',
            kicker: 'WILSON 95% CI',
            title: '多标签主题覆盖占比与 Wilson 95% 置信区间',
            result_refs: ['multilabel-theme-series'],
            data_ref: 'multilabel-theme-series',
            format: 'percent',
            input_scale: 'fraction',
            digits: 1,
            source: 'coded_corpus_quant.py（Wilson 95% CI）',
            denominator: '全部 30 条已编码实名评论',
          },
          {
            view_id: 'cooccurrence-lift',
            type: 'bar',
            kicker: 'CO-OCCURRENCE LIFT',
            title: '冷萃香气足与提神不心悸呈最强正向共现',
            result_refs: ['cooccurrence-matrix-series'],
            data_ref: 'cooccurrence-matrix-series',
            benchmark: 1.0,
            benchmark_label: '独立基准 1.0',
            digits: 2,
            source: 'coded_corpus_quant.py（Lift）',
            denominator: '全部 30 条已编码实名评论',
          },
        ],
      },
    ],
    methodology: [
      {
        title: '混合研究量化口径',
        content: ['方案确认（Plan Sign-off）：承接定性分析底表运行 coded_corpus_quant.py 算子完成多标签量化并保留原音证据回溯。'],
      },
    ],
    next_steps: ['补采线下商超样本后复算。'],
  }, null, 2), 'utf8');

  const renRes = runNode(QUANTI_CLI, ['render', quantiRun], { cwd: quantiRun });
  assert.equal(renRes.status, 0, `render failed:\n${renRes.stderr}\n${renRes.stdout}`);

  const finRes = runNode(QUANTI_CLI, ['check', quantiRun, '--stage', 'final', '--json'], { cwd: quantiRun });
  assert.equal(finRes.status, 0, `final check failed:\n${finRes.stdout}\n${finRes.stderr}`);
  const finJson = JSON.parse(finRes.stdout);
  assert.equal(finJson.handoff.registered, true);
  assert.equal(finJson.handoff.inherited_blind_spots, 1);
  assert.equal(finJson.handoff.analysis_dataset?.role, 'analysis_dataset');
});


