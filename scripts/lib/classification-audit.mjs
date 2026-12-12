/**
 * planners-quanti-box 轻量封闭文本分类行级抽样复核（classification-audit.json）唯一权威评估模块。
 *
 * 同时服务于：
 * - `check-core.mjs` (`validateClassificationGate`)
 * - `derived-merge.mjs` (`deriveExploratoryColumns` / `verifyEnrichedDatasetTrace`)
 * 确保双轮复核、唯一 record_id/row_id 计数、最小抽样量、机会校正一致率（Cohen's κ）、宏平均 F1、
 * 显式门槛说明、基线盲对齐与降级态判定永不漂移。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAndValidateSchema } from './schema.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AUDIT_SCHEMA = path.resolve(HERE, '../../contracts/classification-audit.schema.json');

function isBlank(v) {
  return v === null || v === undefined || String(v).trim() === '';
}

function loadManifestOrDefault(absRunDir, providedManifest) {
  if (providedManifest !== undefined) return providedManifest;
  const manifestPath = path.join(absRunDir, 'dataset-manifest.json');
  if (!fs.existsSync(manifestPath) || !fs.statSync(manifestPath).isFile()) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  }
}

export function collectNormalizedRowIds(absRunDir, manifest) {
  if (!manifest || !Array.isArray(manifest.tables)) {
    return { ids: null, rowCount: 0 };
  }
  const ids = new Set();
  let rowCount = 0;
  for (const tbl of manifest.tables) {
    if (!tbl || typeof tbl.path !== 'string') continue;
    const abs = path.resolve(absRunDir, tbl.path);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    const content = fs.readFileSync(abs, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj === 'object') {
          rowCount += 1;
          if (typeof obj.record_id === 'string' && obj.record_id.trim()) ids.add(obj.record_id);
          if (typeof obj.row_id === 'string' && obj.row_id.trim()) ids.add(obj.row_id);
        }
      } catch {
        // Ignore non-JSON lines if any
      }
    }
  }
  return { ids, rowCount };
}

export function computeClassificationMetrics(sampledRows) {
  const n = sampledRows.length;
  if (n === 0) {
    return {
      n: 0,
      classes: [],
      rawAgreement: 0,
      expectedAgreement: 0,
      kappa: 0,
      macroF1: 0,
      singleClassTrivial: false,
    };
  }

  const classSet = new Set();
  const initialCounts = new Map();
  const reviewedCounts = new Map();
  const tpCounts = new Map();
  let agreed = 0;

  for (const row of sampledRows) {
    const init = row.initial_label;
    const rev = row.reviewed_label;
    classSet.add(init);
    classSet.add(rev);
    initialCounts.set(init, (initialCounts.get(init) ?? 0) + 1);
    reviewedCounts.set(rev, (reviewedCounts.get(rev) ?? 0) + 1);
    if (init === rev) {
      agreed += 1;
      tpCounts.set(init, (tpCounts.get(init) ?? 0) + 1);
    }
  }

  const classes = [...classSet].sort();
  const rawAgreement = agreed / n;

  let expectedAgreement = 0;
  let f1Sum = 0;
  for (const c of classes) {
    const a = initialCounts.get(c) ?? 0;
    const b = reviewedCounts.get(c) ?? 0;
    const tp = tpCounts.get(c) ?? 0;
    expectedAgreement += (a / n) * (b / n);
    const denomF1 = a + b;
    f1Sum += denomF1 > 0 ? (2 * tp) / denomF1 : 0;
  }

  const macroF1 = classes.length > 0 ? f1Sum / classes.length : 0;
  const singleClassTrivial = classes.length <= 1 || (1 - expectedAgreement) <= 1e-12;
  const kappa = singleClassTrivial ? 0 : (rawAgreement - expectedAgreement) / (1 - expectedAgreement);

  return {
    n,
    classes,
    rawAgreement,
    expectedAgreement,
    kappa,
    macroF1,
    singleClassTrivial,
  };
}

function emptyEvalState(auditPath, overrides = {}) {
  return {
    exists: false,
    auditPath,
    schemaValid: false,
    schemaError: null,
    downgraded: false,
    passed: false,
    audit: null,
    labels: new Set(),
    rowLabels: new Map(),
    roundNums: new Set(),
    hasTwoDistinctRounds: false,
    duplicateRowRounds: [],
    inconsistentRows: [],
    rowsConsistent: true,
    hasNormalizedTableIds: false,
    unknownRowIds: [],
    requiredMinSamples: 5,
    underSampledRounds: [],
    finalRound: null,
    metrics: computeClassificationMetrics([]),
    agreedCount: 0,
    finalAgreement: 0,
    threshold: 0.85,
    thresholdDeclared: false,
    hasBaseline: false,
    baselineComplete: true,
    baselinePassed: true,
    failedReasons: [],
    meetsAllThresholds: false,
    ...overrides,
  };
}

export function evaluateClassificationAuditFile(absRunDir, options = {}) {
  const resolvedRunDir = path.resolve(absRunDir);
  const auditPath = path.join(resolvedRunDir, 'classification-audit.json');
  const labels = new Set();
  const rowLabels = new Map();

  if (!fs.existsSync(auditPath) || !fs.statSync(auditPath).isFile()) {
    return emptyEvalState(auditPath, { labels, rowLabels });
  }

  let audit;
  try {
    audit = JSON.parse(fs.readFileSync(auditPath, 'utf8'));
  } catch (err) {
    return emptyEvalState(auditPath, {
      exists: true,
      schemaError: err.message,
      downgraded: true,
      rowsConsistent: false,
      baselineComplete: false,
      baselinePassed: false,
      labels,
      rowLabels,
    });
  }

  if (Array.isArray(audit?.review_rounds)) {
    for (const round of audit.review_rounds) {
      for (const row of round?.sampled_rows ?? []) {
        const rid = row?.record_id ?? row?.row_id;
        for (const lbl of [row?.initial_label, row?.reviewed_label]) {
          if (typeof lbl === 'string' && lbl.trim()) {
            labels.add(lbl.trim());
            if (typeof rid === 'string' && rid.trim()) {
              if (!rowLabels.has(rid.trim())) rowLabels.set(rid.trim(), new Set());
              rowLabels.get(rid.trim()).add(lbl.trim());
            }
          }
        }
      }
    }
  }

  try {
    loadAndValidateSchema(AUDIT_SCHEMA, audit, 'classification-audit.json');
  } catch (err) {
    return emptyEvalState(auditPath, {
      exists: true,
      schemaError: err.message,
      downgraded: true,
      audit,
      rowsConsistent: false,
      baselineComplete: false,
      baselinePassed: false,
      labels,
      rowLabels,
    });
  }

  const roundNums = new Set(audit.review_rounds.map((r) => r.round));
  const hasTwoDistinctRounds = roundNums.size >= 2 && roundNums.has(1) && roundNums.has(2);

  const duplicateRowRounds = [];
  for (const round of audit.review_rounds) {
    const seen = new Set();
    const dups = [];
    for (const row of round.sampled_rows) {
      const sampleKey = row.record_id ?? row.row_id;
      if (seen.has(sampleKey)) dups.push(sampleKey);
      seen.add(sampleKey);
    }
    if (dups.length > 0) {
      duplicateRowRounds.push(`round${round.round}:[${[...new Set(dups)].join(', ')}]`);
    }
  }

  const inconsistentRows = [];
  for (const round of audit.review_rounds) {
    for (const row of round.sampled_rows) {
      const sampleKey = row.record_id ?? row.row_id;
      if (row.record_id && row.row_id && row.record_id !== row.row_id) {
        inconsistentRows.push(`round${round.round}:${sampleKey} (record_id=${row.record_id} 与 row_id=${row.row_id} 不一致)`);
      }
      const expectedAgreed = row.initial_label === row.reviewed_label;
      if (row.agreed !== expectedAgreed) {
        inconsistentRows.push(`round${round.round}:${sampleKey} (${row.initial_label} vs ${row.reviewed_label}, agreed=${row.agreed})`);
      }
    }
  }
  const rowsConsistent = inconsistentRows.length === 0;

  const manifest = loadManifestOrDefault(resolvedRunDir, options.manifest);
  const { ids: realRowIds, rowCount: manifestRowCount } = collectNormalizedRowIds(resolvedRunDir, manifest);
  const hasNormalizedTableIds = Boolean(realRowIds && realRowIds.size > 0);
  const unknownRowIds = [];
  if (hasNormalizedTableIds) {
    for (const round of audit.review_rounds) {
      for (const row of round.sampled_rows) {
        const sampleKey = row.record_id ?? row.row_id;
        if (!realRowIds.has(sampleKey)) {
          unknownRowIds.push(`round${round.round}:${sampleKey}`);
        }
      }
    }
  }

  const manifestSize = hasNormalizedTableIds && manifestRowCount > 0 ? manifestRowCount : null;
  const declaredTotal = Number.isInteger(audit.revision_delta?.total_rows) ? audit.revision_delta.total_rows : null;
  const systemMinSamples = manifestSize !== null
    ? Math.min(manifestSize, 10)
    : (declaredTotal !== null && declaredTotal <= 5 ? declaredTotal : 5);
  const requiredMinSamples = Math.max(
    systemMinSamples,
    Number.isInteger(audit.min_samples_per_round) ? audit.min_samples_per_round : 0,
  );
  const underSampledRounds = [];
  for (const round of audit.review_rounds) {
    const uniqueCount = new Set(round.sampled_rows.map((r) => r.record_id ?? r.row_id)).size;
    if (uniqueCount < requiredMinSamples) {
      underSampledRounds.push(`round${round.round}(unique=${uniqueCount} < min=${requiredMinSamples})`);
    }
  }

  const sortedRounds = [...audit.review_rounds].sort((a, b) => a.round - b.round);
  const finalRound = sortedRounds.at(-1);
  const metrics = computeClassificationMetrics(finalRound.sampled_rows);
  const agreedCount = finalRound.sampled_rows.filter((r) => r.agreed).length;
  const finalAgreement = metrics.rawAgreement;
  const threshold = audit.agreement_threshold ?? 0.85;

  const hasAgreementThreshold = typeof audit.agreement_threshold === 'number' && Number.isFinite(audit.agreement_threshold);
  const hasKappaThreshold = typeof audit.kappa_threshold === 'number' && Number.isFinite(audit.kappa_threshold) && audit.kappa_threshold > 0;
  const hasMacroF1Threshold = typeof audit.macro_f1_threshold === 'number' && Number.isFinite(audit.macro_f1_threshold) && audit.macro_f1_threshold > 0;
  const hasThresholdRationale = !isBlank(audit.threshold_rationale);
  const thresholdDeclared = hasKappaThreshold && hasMacroF1Threshold && hasThresholdRationale;

  const hasBaseline = audit.baseline_alignment?.has_baseline === true;
  let baselineComplete = true;
  let baselinePassed = true;
  if (hasBaseline) {
    const ba = audit.baseline_alignment;
    const hasMatrix = Boolean(
      ba.confusion_matrix && (
        (Array.isArray(ba.confusion_matrix) && ba.confusion_matrix.length > 0)
        || (typeof ba.confusion_matrix === 'object' && Object.keys(ba.confusion_matrix).length > 0)
      ),
    );
    const hasRates = typeof ba.agreement_rate === 'number' && typeof ba.threshold === 'number';
    baselineComplete = hasMatrix && hasRates;
    if (!baselineComplete || ba.passed === false || ba.agreement_rate < ba.threshold) {
      baselinePassed = false;
    }
  }

  const failedReasons = [];
  if (!hasTwoDistinctRounds) failedReasons.push('缺少独立两轮复核');
  if (duplicateRowRounds.length > 0) failedReasons.push('存在重复 record_id/row_id');
  if (underSampledRounds.length > 0) failedReasons.push('抽样量不足');
  if (inconsistentRows.length > 0) failedReasons.push('agreed 标记或主键矛盾');
  if (unknownRowIds.length > 0) failedReasons.push('存在无效 record_id/row_id');
  if (!thresholdDeclared) failedReasons.push('未显式声明 kappa_threshold、macro_f1_threshold 及 threshold_rationale');
  if (metrics.singleClassTrivial) failedReasons.push('single_class_trivial (kappa=0)');
  if (metrics.kappa <= 0) failedReasons.push(`Cohen κ=${metrics.kappa.toFixed(3)} <= 0（多数类盲猜或劣于随机）`);
  if (hasAgreementThreshold && metrics.rawAgreement < audit.agreement_threshold - 1e-12) {
    failedReasons.push(`原始一致率 ${(metrics.rawAgreement * 100).toFixed(1)}% < 门槛 ${(audit.agreement_threshold * 100).toFixed(1)}%`);
  }
  if (hasKappaThreshold && metrics.kappa < audit.kappa_threshold - 1e-12) {
    failedReasons.push(`Cohen κ=${metrics.kappa.toFixed(3)} < 门槛 ${audit.kappa_threshold.toFixed(3)}`);
  }
  if (hasMacroF1Threshold && metrics.macroF1 < audit.macro_f1_threshold - 1e-12) {
    failedReasons.push(`macro-F1=${metrics.macroF1.toFixed(3)} < 门槛 ${audit.macro_f1_threshold.toFixed(3)}`);
  }
  if (!baselinePassed) failedReasons.push('基线盲对齐未通过');

  const meetsAllThresholds = failedReasons.length === 0;
  const passed = audit.status === 'passed' && meetsAllThresholds;

  return {
    exists: true,
    auditPath,
    schemaValid: true,
    schemaError: null,
    downgraded: !passed,
    passed,
    audit,
    labels,
    rowLabels,
    roundNums,
    hasTwoDistinctRounds,
    duplicateRowRounds,
    inconsistentRows,
    rowsConsistent,
    hasNormalizedTableIds,
    unknownRowIds,
    requiredMinSamples,
    underSampledRounds,
    finalRound,
    metrics,
    agreedCount,
    finalAgreement,
    threshold,
    thresholdDeclared,
    hasBaseline,
    baselineComplete,
    baselinePassed,
    failedReasons,
    meetsAllThresholds,
  };
}
