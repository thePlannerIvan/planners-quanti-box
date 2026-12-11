/**
 * planners-quanti-box 轻量封闭文本分类行级抽样复核（classification-audit.json）唯一权威评估模块。
 *
 * 同时服务于：
 * - `check-core.mjs` (`validateClassificationGate`)
 * - `derived-merge.mjs` (`deriveExploratoryColumns` / `verifyEnrichedDatasetTrace`)
 * 确保双轮复核、行级 agreed 一致性、门槛阈值、基线盲对齐与降级态判定永不漂移。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAndValidateSchema } from './schema.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AUDIT_SCHEMA = path.resolve(HERE, '../../contracts/classification-audit.schema.json');

export function evaluateClassificationAuditFile(absRunDir) {
  const auditPath = path.join(path.resolve(absRunDir), 'classification-audit.json');
  const labels = new Set();
  const rowLabels = new Map();

  if (!fs.existsSync(auditPath) || !fs.statSync(auditPath).isFile()) {
    return {
      exists: false,
      auditPath,
      schemaValid: false,
      schemaError: null,
      downgraded: false,
      passed: false,
      audit: null,
      labels,
      rowLabels,
      roundNums: new Set(),
      hasTwoDistinctRounds: false,
      inconsistentRows: [],
      rowsConsistent: true,
      finalRound: null,
      agreedCount: 0,
      finalAgreement: 0,
      threshold: 0.85,
      roundThresholdMet: false,
      hasBaseline: false,
      baselineComplete: true,
      baselinePassed: true,
      meetsAllThresholds: false,
    };
  }

  let audit;
  try {
    audit = JSON.parse(fs.readFileSync(auditPath, 'utf8'));
  } catch (err) {
    return {
      exists: true,
      auditPath,
      schemaValid: false,
      schemaError: err.message,
      downgraded: true,
      passed: false,
      audit: null,
      labels,
      rowLabels,
      roundNums: new Set(),
      hasTwoDistinctRounds: false,
      inconsistentRows: [],
      rowsConsistent: false,
      finalRound: null,
      agreedCount: 0,
      finalAgreement: 0,
      threshold: 0.85,
      roundThresholdMet: false,
      hasBaseline: false,
      baselineComplete: false,
      baselinePassed: false,
      meetsAllThresholds: false,
    };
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
    return {
      exists: true,
      auditPath,
      schemaValid: false,
      schemaError: err.message,
      downgraded: true,
      passed: false,
      audit,
      labels,
      rowLabels,
      roundNums: new Set(),
      hasTwoDistinctRounds: false,
      inconsistentRows: [],
      rowsConsistent: false,
      finalRound: null,
      agreedCount: 0,
      finalAgreement: 0,
      threshold: 0.85,
      roundThresholdMet: false,
      hasBaseline: false,
      baselineComplete: false,
      baselinePassed: false,
      meetsAllThresholds: false,
    };
  }

  const roundNums = new Set(audit.review_rounds.map((r) => r.round));
  const hasTwoDistinctRounds = roundNums.size >= 2 && roundNums.has(1) && roundNums.has(2);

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

  const sortedRounds = [...audit.review_rounds].sort((a, b) => a.round - b.round);
  const finalRound = sortedRounds.at(-1);
  const agreedCount = finalRound.sampled_rows.filter((r) => r.agreed).length;
  const finalAgreement = finalRound.sampled_rows.length > 0 ? agreedCount / finalRound.sampled_rows.length : 0;
  const threshold = audit.agreement_threshold ?? 0.85;
  const roundThresholdMet = hasTwoDistinctRounds && rowsConsistent && finalAgreement >= threshold;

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

  const meetsAllThresholds = roundThresholdMet && baselinePassed;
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
    inconsistentRows,
    rowsConsistent,
    finalRound,
    agreedCount,
    finalAgreement,
    threshold,
    roundThresholdMet,
    hasBaseline,
    baselineComplete,
    baselinePassed,
    meetsAllThresholds,
  };
}
