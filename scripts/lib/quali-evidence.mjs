/**
 * 跨箱定性原音证据解析与来源等级校验共享模块（Quali verified_analysis -> Quanti）。
 *
 * 唯一真源：`<runDir>/source-index.json` 中以 `audit_layer.mode === "verified_analysis"`
 * 导入的 Quali 分析条目所绑定的 `evidence-index.json`（含上游 `source-index.json` 逐文件
 * provenance 核验，杜绝任何形式的 summary 跨箱洗白）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ALLOWED_FORMAL_PROVENANCE = new Set(['primary', 'secondary', 'press']);

const EVIDENCE_ROLE_LABELS = {
  survey_open_ended: '问卷开放题',
  consumer_spontaneous: '消费者自述',
  consumer_interview: '消费者访谈',
  brand_official: '品牌官方表达',
  brand_campaign: '品牌传播素材',
  community_member: '社群成员发言',
  counter_signal: '反证信号',
  behavioral_trace: '行为线索',
  secondary_summary: '二次摘要',
};

function isBlank(v) {
  return v === null || v === undefined || String(v).trim() === '';
}

function isSkippedCoverage(status) {
  return status === 'unread' || status === 'excluded';
}

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

export function humanizeQualiEvidenceRole(role) {
  const key = String(role ?? '').trim();
  return EVIDENCE_ROLE_LABELS[key] ?? (key || '原音证据');
}

export function formatQualiIdentityStatus(status) {
  if (status === 'verified') return '身份已确证';
  if (status === 'inferred') return '身份推断';
  return '身份未知';
}

export function collectSpecEvidenceRefs(spec) {
  const refs = [];
  for (const fact of spec?.facts ?? []) {
    for (const eid of fact?.evidence_refs ?? []) {
      refs.push({ ownerLabel: `facts.${fact.fact_id}`, evidence_id: String(eid) });
    }
  }
  for (const sec of spec?.sections ?? []) {
    for (const eid of sec?.evidence_refs ?? []) {
      refs.push({ ownerLabel: `sections.${sec.id}`, evidence_id: String(eid) });
    }
  }
  return refs;
}

function loadUpstreamProvenanceMap(indexDir, upstreamRef) {
  const map = new Map();
  if (!upstreamRef) return map;
  const relPath = typeof upstreamRef === 'string' ? upstreamRef : upstreamRef.path;
  if (isBlank(relPath)) return map;
  const absUp = path.resolve(indexDir, relPath);
  if (!fs.existsSync(absUp) || !fs.statSync(absUp).isFile()) return map;
  try {
    const upDoc = JSON.parse(fs.readFileSync(absUp, 'utf8'));
    for (const s of upDoc?.sources ?? []) {
      if (s?.source_id && s?.provenance) {
        map.set(s.source_id, s.provenance);
      }
    }
  } catch {
    // Handled by source-index ledger validator
  }
  return map;
}

export function loadImportedQualiEvidence(runDir) {
  const siPath = path.join(path.resolve(runDir), 'source-index.json');
  const byId = new Map();
  const integrityErrors = [];
  const verifiedSources = [];

  if (!fs.existsSync(siPath) || !fs.statSync(siPath).isFile()) {
    return { hasSourceIndex: false, byId, integrityErrors, verifiedSources };
  }

  let siDoc;
  try {
    siDoc = JSON.parse(fs.readFileSync(siPath, 'utf8'));
  } catch (err) {
    integrityErrors.push(`source-index.json 解析失败：${err.message}`);
    return { hasSourceIndex: true, byId, integrityErrors, verifiedSources };
  }

  const siDir = path.dirname(siPath);
  for (const src of siDoc?.sources ?? []) {
    if (isSkippedCoverage(src?.coverage?.status)) continue;
    if (src?.audit_layer?.mode !== 'verified_analysis') continue;
    const artifacts = Array.isArray(src.audit_layer.analysis_artifacts)
      ? src.audit_layer.analysis_artifacts
      : [];
    const evArtifacts = artifacts
      .map((item) => (typeof item === 'string' ? { path: item, sha256: null, role: null } : item))
      .filter((art) => art && !isBlank(art.path) && (
        art.role === 'evidence_index' || path.basename(art.path) === 'evidence-index.json'
      ));
    if (!evArtifacts.length) continue;

    verifiedSources.push({
      source_id: src.source_id,
      provenance: src.provenance ?? null,
    });
    const upstreamProvById = loadUpstreamProvenanceMap(siDir, src.audit_layer.upstream_source_index);

    for (const art of evArtifacts) {
      const absEv = path.resolve(siDir, art.path);
      if (!fs.existsSync(absEv) || !fs.statSync(absEv).isFile()) {
        integrityErrors.push(`导入的 verified_analysis (${src.source_id}) 缺少 evidence-index.json：${art.path}`);
        continue;
      }
      if (art.sha256 && sha256File(absEv) !== art.sha256) {
        integrityErrors.push(`导入的 evidence-index.json (${src.source_id}) 哈希与台账锁定值不一致：${art.path}`);
        continue;
      }
      let evDoc;
      try {
        evDoc = JSON.parse(fs.readFileSync(absEv, 'utf8'));
      } catch (err) {
        integrityErrors.push(`导入的 evidence-index.json (${src.source_id}) 不是合法 JSON：${err.message}`);
        continue;
      }
      for (const entry of evDoc?.entries ?? []) {
        if (!entry || isBlank(entry.evidence_id)) continue;
        const originProv = upstreamProvById.get(entry.source_id) ?? null;
        byId.set(entry.evidence_id, {
          ...entry,
          verified_source_id: src.source_id,
          verified_provenance: src.provenance ?? null,
          origin_provenance: originProv,
          evidence_index_path: absEv,
        });
      }
    }
  }

  return { hasSourceIndex: true, byId, integrityErrors, verifiedSources };
}

export function resolveQualiEvidenceRefs(runDir, spec) {
  const cited = collectSpecEvidenceRefs(spec);
  if (cited.length === 0) {
    return {
      citedCount: 0,
      resolved: new Map(),
      missing: [],
      summaryViolations: [],
      integrityErrors: [],
      verifiedSources: [],
    };
  }

  const loaded = loadImportedQualiEvidence(runDir);
  const resolved = new Map();
  const missing = [];
  const summaryViolations = [];

  for (const { ownerLabel, evidence_id: eid } of cited) {
    const entry = loaded.byId.get(eid);
    if (!entry) {
      missing.push(`${ownerLabel}->${eid}`);
      continue;
    }
    const verifiedProv = entry.verified_provenance;
    const originProv = entry.origin_provenance;
    if (
      verifiedProv === 'summary'
      || originProv === 'summary'
      || !ALLOWED_FORMAL_PROVENANCE.has(verifiedProv)
      || (originProv !== null && !ALLOWED_FORMAL_PROVENANCE.has(originProv))
    ) {
      summaryViolations.push(
        `${ownerLabel}->${eid} (verified_analysis=${entry.verified_source_id}, provenance=${verifiedProv}${originProv ? `, origin_source=${entry.source_id}:${originProv}` : ''})`,
      );
      continue;
    }
    resolved.set(eid, entry);
  }

  return {
    citedCount: cited.length,
    resolved,
    missing,
    summaryViolations,
    integrityErrors: loaded.integrityErrors,
    verifiedSources: loaded.verifiedSources,
  };
}
