/**
 * planners-quanti-box 数据清洗、规范去重、多表连接检查与批量 source-index/3.0.0 登记深模块。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliFail, listFlag, parseStrictArgs, strFlag } from './cli-args.mjs';
import {
  DATE_HEADER_HINT_RE,
  isNullSentinel,
  loadTable,
  parseBooleanValue,
  parseDateValue,
  parseNumericValue,
  writeJson,
} from './data.mjs';
import { extractCompositeKey, profileColumn } from './inspect-core.mjs';
import { invokeFactCheck, resolveFactCheckCli } from './fact-check-client.mjs';
import {
  PROVENANCE_RANK,
  VALID_PROVENANCES,
  VALID_RAW_PROVENANCES,
  computeProvenanceCeiling,
} from './provenance.mjs';
import { loadAndValidateSchema } from './schema.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST_SCHEMA = path.resolve(HERE, '../../contracts/dataset-manifest.schema.json');

const VALID_COVERAGES = new Set(['full', 'partial', 'sampled', 'excluded', 'unread']);
const VALID_KINDS = new Set(['document', 'workbook', 'corpus', 'image', 'media', 'other']);
const VALID_DEDUP_POLICIES = new Set([
  'keep-first',
  'keep-last',
  'keep-all-tagged',
  'error-on-duplicate',
  'group-entity',
]);
const DEDUP_ALIASES = {
  first: 'keep-first',
  'keep-all': 'keep-all-tagged',
};
const VALID_PERCENT_SCALES = new Set(['strict', 'fraction', 'percent']);
const TABLE_ID_RE = /^[a-z][a-z0-9_-]*$/;
const SAFE_SOURCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const NORMALIZE_HELP = `用法：
  node scripts/quanti.mjs normalize [INPUT...] --output <normalized.jsonl> [选项]
  node scripts/quanti.mjs normalize --inputs-config <inputs.json> --output <normalized-or-dir> [选项]
  node scripts/quanti.mjs normalize --from-quali-analysis <quali-run-dir> [INPUT...] --output <normalized-or-dir> [选项]

选项：
  --inputs-config <json>        逐文件声明 provenance/coverage/read_scope/gap_scope/reason/impact/sheet/table_id（支持 unread/excluded 零读盘）
  --from-quali-analysis <dir>   导入 planners-quali-box 运行目录（自动读取 verified-analysis.json 与 coded-corpus.jsonl，保留 record_id/source_id、展平 codes/primary_code 并自动经 fact-check import-analysis 继承 provenance 上限与全部 blind_spots[]）
  --quali-run <dir>             --from-quali-analysis 的别名
  --coded-corpus <jsonl>        可选：显式指定 coded-corpus.jsonl 路径（配合 --from-quali-analysis 或单独消费编码语料）
  --quali-source-id <id>        可选：覆盖导入 Quali verified_analysis 时写入 source-index.json 的 source_id
  --output <path>               输出规范化 JSONL 文件（单表）或输出目录（多表）
  --manifest <path>             输出 dataset-manifest.json 路径（默认与输出同目录）
  --source-index <path>         输出 source-index.json 路径（经 planners-fact-check 批量登记并盖章）
  --source-snapshot <sha256>    上游 data-profile 快照哈希（64 位小写 hex）
  --table-id <id>               单表默认 table_id（默认 observations）
  --observation-unit <str>      观察单位说明（默认 record）
  --sheet <name|index>          Excel 工作表名称或 0 基序号（默认 0）
  --header-row <row|auto>       1 基表头行号（>= 1，首行为 1）或 auto 自动探测（默认 auto）
  --entity-key <cols>           显式实体主键（多列用逗号分隔）；绝不隐式猜测复合键
  --dedup-policy <policy>       规范去重口径：keep-first | keep-last | keep-all-tagged | error-on-duplicate | group-entity（按 source_group + entity_key 分组内去重，保留跨品牌/跨批次同主键观测）
  --drop-duplicates             与 keep-first / keep-last / group-entity 配合时从输出移除非规范重复行（默认保留并标 canonical_sample=false）
  --join-keys <spec>            多表连接覆盖检查，格式 leftTable.col=rightTable.col 或共享列名（可重复）
  --percent-scale <mode>        百分比列归一化口径：strict（混合时拒算，默认）| fraction | percent
  --no-coerce                   禁用自动类型/单位清洗（仅裁剪空白并生成 row_id）
  --provenance <level>          全局来源等级：source | unverified_summary（导入 Quali 时可传 verified_derived | unverified_summary，严禁越过上游最差兜底上限）
  --coverage <status>           全局覆盖状态：full | partial | sampled | excluded | unread
  --read-scope <str>            已读范围（partial/sampled 必填）
  --gap-scope <str>             未读缺口（partial/sampled 必填，与 --read-scope 严格分离）
  --reason <str>                未读全/排除/未读原因
  --impact <str>                信息不全会让哪些判断不成立
  --role <str>                  默认来源用途说明
  --kind <kind>                 默认来源种类（默认 workbook）
  --help, -h                    显示帮助
`;

const CODED_STRING_PRESERVE_COLS = new Set([
  'record_id',
  'source_id',
  'dataset_id',
  'locator',
  'primary_code',
  'codes',
  'code',
  'actor_identity',
  'identity_status',
  'evidence_role',
  'thread_id',
  'parent_id',
  'text',
  'context',
]);

function firstExistingFile(candidates) {
  return candidates.find((p) => p && fs.existsSync(p) && fs.statSync(p).isFile()) ?? null;
}

function sanitizeCodeColumnName(label) {
  const cleaned = String(label ?? '')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^\p{L}\p{N}_-]+/gu, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'code';
}

function sanitizeSourceIdToken(raw) {
  const cleaned = String(raw ?? '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 112);
  return cleaned || 'quali-handoff';
}

function extractCodesList(row) {
  const rawList = [];
  const pushVal = (v) => {
    if (v === null || v === undefined) return;
    const s = String(v).trim();
    if (s && !rawList.includes(s)) rawList.push(s);
  };
  if (Array.isArray(row.codes)) {
    for (const item of row.codes) pushVal(item);
  } else if (typeof row.codes === 'string' && row.codes.trim()) {
    for (const part of row.codes.split(/[|;,，；]/)) pushVal(part);
  }
  if (!isBlank(row.primary_code)) {
    const pc = String(row.primary_code).trim();
    if (!rawList.includes(pc)) rawList.unshift(pc);
  } else if (!isBlank(row.code)) {
    const c = String(row.code).trim();
    if (!rawList.includes(c)) rawList.unshift(c);
  }
  const primaryCode = !isBlank(row.primary_code)
    ? String(row.primary_code).trim()
    : !isBlank(row.code)
      ? String(row.code).trim()
      : (rawList[0] ?? null);
  return { primaryCode, codesList: rawList };
}

function resolveQualiHandoffBundle(qualiRunArg, codedCorpusArg, customQualiSourceId) {
  let absManifest = path.resolve(qualiRunArg);
  if (fs.existsSync(absManifest) && fs.statSync(absManifest).isDirectory()) {
    absManifest = path.join(absManifest, 'verified-analysis.json');
  }
  if (!fs.existsSync(absManifest) || !fs.statSync(absManifest).isFile()) {
    cliFail(`找不到 Quali verified-analysis.json 清单：${absManifest}（请先运行 quali.mjs check 完成定性终检并登记 verified_analysis）`, 1);
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(absManifest, 'utf8'));
  } catch (err) {
    cliFail(`Quali verified-analysis.json 不是合法 JSON：${err.message}`, 1);
  }
  const qualiDir = path.dirname(absManifest);
  const qualiSourceId = customQualiSourceId || manifest.source_id;
  if (!SAFE_SOURCE_ID_RE.test(String(qualiSourceId || '')) || String(qualiSourceId || '').includes('..')) {
    cliFail(`Quali verified_analysis 的 source_id 非法：${JSON.stringify(qualiSourceId)}`, 1);
  }
  if (isBlank(manifest.source_index) || !Array.isArray(manifest.derived_from_sources) || !manifest.derived_from_sources.length) {
    cliFail(`Quali verified-analysis.json 缺少有效的 source_index 或 derived_from_sources：${absManifest}`, 1);
  }

  const absUpSourceIndex = path.resolve(qualiDir, manifest.source_index);
  if (!fs.existsSync(absUpSourceIndex) || !fs.statSync(absUpSourceIndex).isFile()) {
    cliFail(`Quali 上游 source-index.json 不存在：${absUpSourceIndex}`, 1);
  }
  let upDoc;
  try {
    upDoc = JSON.parse(fs.readFileSync(absUpSourceIndex, 'utf8'));
  } catch (err) {
    cliFail(`Quali 上游 source-index.json 解析失败：${err.message}`, 1);
  }

  const upById = new Map((upDoc.sources ?? []).map((s) => [s.source_id, s]));
  const upstreamProvs = [];
  for (const upId of manifest.derived_from_sources) {
    const upSrc = upById.get(upId);
    if (!upSrc) cliFail(`Quali verified-analysis.json 的 derived_from_sources 引用未知来源：${upId}`, 1);
    if (isSkippedCoverage(upSrc.coverage?.status)) {
      cliFail(`Quali verified-analysis.json 的 derived_from_sources 包含未读/已排除来源：${upId}`, 1);
    }
    if (upSrc.provenance) {
      upstreamProvs.push(upSrc.provenance);
    }
  }
  const provenanceCeiling = computeProvenanceCeiling(upstreamProvs);
  if (!provenanceCeiling) {
    cliFail('Quali 上游来源台账不含任何可读且带合法 provenance 的来源，无法导入', 1);
  }

  const codedArtifact = (manifest.analysis_artifacts ?? []).find(
    (a) => a && typeof a === 'object' && a.role === 'coded_corpus' && typeof a.path === 'string',
  );
  const codedPath = codedCorpusArg
    ? path.resolve(codedCorpusArg)
    : firstExistingFile([
        codedArtifact ? path.resolve(qualiDir, codedArtifact.path) : null,
        path.join(qualiDir, 'coded-corpus.jsonl'),
        path.join(qualiDir, 'work', '03_analysis', 'coded-corpus.jsonl'),
      ]);
  if (!codedPath || !fs.existsSync(codedPath) || !fs.statSync(codedPath).isFile()) {
    cliFail(`未在 Quali 运行目录找到 coded-corpus.jsonl（可用 --coded-corpus 显式指定）：${qualiDir}`, 1);
  }

  const normalizedCorpusCandidates = [
    path.join(qualiDir, 'normalized-corpus.jsonl'),
    path.join(qualiDir, 'work', '01_design', 'normalized-corpus.jsonl'),
  ];
  for (const upSrc of upDoc.sources ?? []) {
    if (upSrc?.audit_layer?.mode === 'normalized_corpus' && upSrc.audit_layer.path) {
      normalizedCorpusCandidates.push(path.resolve(path.dirname(absUpSourceIndex), upSrc.audit_layer.path));
    }
  }
  const normalizedCorpusPath = firstExistingFile(normalizedCorpusCandidates);

  return {
    qualiDir,
    manifestPath: absManifest,
    manifest,
    qualiSourceId,
    upstreamSourceIndexPath: absUpSourceIndex,
    provenanceCeiling,
    codedCorpusPath: codedPath,
    normalizedCorpusPath,
  };
}

function flattenCodedCorpusTable(loaded, { normalizedCorpusPath = null, fallbackSourceId = null } = {}) {
  let corpusByRecordId = null;
  if (normalizedCorpusPath && fs.existsSync(normalizedCorpusPath)) {
    const corpusTable = loadTable(normalizedCorpusPath);
    corpusByRecordId = new Map();
    for (const rec of corpusTable.rows) {
      if (!isBlank(rec.record_id)) {
        corpusByRecordId.set(String(rec.record_id).trim(), rec);
      }
    }
  }

  const seenRecordIds = new Set();
  const parsedCodes = [];
  const allDistinctCodes = new Set();

  for (let i = 0; i < loaded.rows.length; i += 1) {
    const row = loaded.rows[i];
    if (isBlank(row.record_id)) {
      cliFail(`coded-corpus.jsonl 第 ${i + 1} 行缺少非空 record_id`, 1);
    }
    const rid = String(row.record_id).trim();
    if (seenRecordIds.has(rid)) {
      cliFail(`coded-corpus.jsonl 存在重复 record_id：${rid}`, 1);
    }
    seenRecordIds.add(rid);
    if (corpusByRecordId && !corpusByRecordId.has(rid)) {
      cliFail(`coded-corpus.jsonl 第 ${i + 1} 行的 record_id "${rid}" 不存在于 Quali normalized-corpus.jsonl 中`, 1);
    }
    const extracted = extractCodesList(row);
    parsedCodes.push(extracted);
    for (const c of extracted.codesList) allDistinctCodes.add(c);
  }

  const sortedCodes = [...allDistinctCodes].sort((a, b) => a.localeCompare(b));
  const codeColumnMap = new Map();
  const usedColNames = new Set();
  for (const label of sortedCodes) {
    let colName = `code__${sanitizeCodeColumnName(label)}`;
    let suffix = 2;
    while (usedColNames.has(colName)) {
      colName = `code__${sanitizeCodeColumnName(label)}_${suffix}`;
      suffix += 1;
    }
    usedColNames.add(colName);
    codeColumnMap.set(label, colName);
  }

  const ENRICH_CORPUS_FIELDS = [
    'source_id',
    'dataset_id',
    'locator',
    'actor_identity',
    'identity_status',
    'evidence_role',
    'timestamp',
    'group',
    'engagement',
    'thread_id',
    'parent_id',
    'context',
    'text',
  ];

  const flattenedRows = loaded.rows.map((rawRow, idx) => {
    const rid = String(rawRow.record_id).trim();
    const corpusRec = corpusByRecordId?.get(rid) ?? null;
    const { primaryCode, codesList } = parsedCodes[idx];
    const out = {};

    // 1. Enrich missing metadata / numeric fields from Quali normalized-corpus.jsonl first
    // planners-quali-box ingest-core writes `raw_meta`; also merge legacy `extra` if present for backward safety
    if (corpusRec) {
      for (const field of ENRICH_CORPUS_FIELDS) {
        if (corpusRec[field] !== undefined && corpusRec[field] !== null && corpusRec[field] !== '') {
          out[field] = corpusRec[field];
        }
      }
      for (const metaBag of [corpusRec.raw_meta, corpusRec.extra]) {
        if (metaBag && typeof metaBag === 'object' && !Array.isArray(metaBag)) {
          for (const [ek, ev] of Object.entries(metaBag)) {
            if (!(ek in out) && ev !== undefined && (typeof ev !== 'object' || ev === null)) {
              out[ek] = ev;
            }
          }
        }
      }
    }

    // 2. Apply coded-corpus.jsonl columns on top (never losing coded values)
    for (const [k, v] of Object.entries(rawRow)) {
      if (k === 'codes' || k === 'primary_code') continue;
      if ((k === 'raw_meta' || k === 'extra') && v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [ek, ev] of Object.entries(v)) {
          if (!(ek in out)) {
            out[ek] = ev !== null && typeof ev === 'object' ? JSON.stringify(ev) : ev;
          }
        }
        continue;
      }
      if (Array.isArray(v)) {
        out[k] = v.map((item) => (item !== null && typeof item === 'object' ? JSON.stringify(item) : String(item ?? ''))).join('|');
      } else if (v !== null && typeof v === 'object') {
        out[k] = JSON.stringify(v);
      } else {
        out[k] = v;
      }
    }

    // 3. Canonical identifiers & flattened tabular coding columns
    out.record_id = rid;
    if (isBlank(out.source_id) && fallbackSourceId) {
      out.source_id = fallbackSourceId;
    }
    out.primary_code = primaryCode;
    out.codes = codesList.join('|');
    out.code_count = codesList.length;
    for (const [label, colName] of codeColumnMap.entries()) {
      out[colName] = codesList.includes(label) ? 1 : 0;
    }
    return out;
  });

  const columns = [...new Set(flattenedRows.flatMap((r) => Object.keys(r)))];
  return {
    ...loaded,
    rows: flattenedRows,
    columns,
    flattened_codes: sortedCodes,
    code_indicator_columns: [...codeColumnMap.values()],
  };
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function isBlank(v) {
  return v === null || v === undefined || String(v).trim() === '';
}

function isSkippedCoverage(status) {
  return status === 'unread' || status === 'excluded';
}

function slugifySourceId(absPath) {
  const base = path
    .basename(absPath, path.extname(absPath))
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 40) || 'file';
  const suffix = crypto.createHash('sha1').update(absPath).digest('hex').slice(0, 6);
  return `src-${base}-${suffix}`;
}

function normalizeDedupPolicy(raw) {
  if (!raw) return null;
  const key = DEDUP_ALIASES[raw] ?? raw;
  if (!VALID_DEDUP_POLICIES.has(key)) {
    cliFail(`非法 --dedup-policy "${raw}"；允许：keep-first | keep-last | keep-all-tagged | error-on-duplicate | group-entity`);
  }
  return key;
}

function parseHeaderRowSpec(raw) {
  if (raw === undefined || raw === null || raw === 'auto') return 'auto';
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) return raw;
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const num = Number.parseInt(raw.trim(), 10);
    if (num >= 1) return num;
  }
  cliFail(`header_row 必须是 >= 1 的 1 基整数（首行为 1）或 "auto"，收到：${raw}`);
}

function loadInputsConfig(configPath, defaults) {
  const absConfig = path.resolve(configPath);
  if (!fs.existsSync(absConfig) || !fs.statSync(absConfig).isFile()) {
    cliFail(`找不到 --inputs-config 文件：${absConfig}`);
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(absConfig, 'utf8'));
  } catch (err) {
    cliFail(`--inputs-config 不是合法 JSON：${err.message}`);
  }
  const configDir = path.dirname(absConfig);
  const items = Array.isArray(raw) ? raw : Array.isArray(raw?.inputs) ? raw.inputs : null;
  if (!items || !items.length) {
    cliFail('--inputs-config 必须是非空 JSON 数组或包含非空 inputs 数组的对象');
  }
  const globalBlindSpots = Array.isArray(raw?.blind_spots) ? raw.blind_spots : [];

  const specs = items.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      cliFail(`inputs-config[${idx}] 必须是 JSON 对象`);
    }
    const rawPath = item.path ?? item.input;
    if (isBlank(rawPath)) cliFail(`inputs-config[${idx}] 缺少 path`);
    const absPath = path.isAbsolute(String(rawPath))
      ? path.resolve(String(rawPath))
      : path.resolve(configDir, String(rawPath));
    const coverage = item.coverage ?? defaults.coverage ?? 'full';
    const provenance = item.provenance ?? defaults.provenance;
    const tableId = item.table_id ?? defaults.tableId ?? 'observations';
    return {
      index: idx,
      absPath,
      sourceId: item.source_id ?? item.id ?? slugifySourceId(absPath),
      tableId,
      observationUnit: item.observation_unit ?? defaults.observationUnit ?? 'record',
      sourceGroup: item.source_group ?? path.basename(absPath, path.extname(absPath)),
      kind: item.kind ?? defaults.kind ?? 'workbook',
      role: item.role ?? defaults.role ?? `${path.basename(absPath, path.extname(absPath))}（规范化输入）`,
      provenance,
      coverage,
      readScope: item.read_scope ?? defaults.readScope ?? null,
      gapScope: item.gap_scope ?? defaults.gapScope ?? null,
      reason: item.reason ?? defaults.reason ?? null,
      impact: item.impact ?? item.impact_if_incomplete ?? defaults.impact ?? null,
      sheet: item.sheet ?? defaults.sheet ?? 0,
      headerRow: parseHeaderRowSpec(item.header_row ?? defaults.headerRow ?? 'auto'),
      url: item.url ?? null,
      acquisition: item.acquisition ?? null,
      notes: item.notes ?? '',
    };
  });

  return { specs, globalBlindSpots };
}

function validateInputSpecs(specs) {
  const seenIds = new Set();
  for (const s of specs) {
    if (!SAFE_SOURCE_ID_RE.test(s.sourceId) || s.sourceId.includes('..')) {
      cliFail(`非法 source_id "${s.sourceId}"（仅允许字母数字与 ._- 且不含 ..）`);
    }
    if (seenIds.has(s.sourceId)) {
      cliFail(`source_id 重复：${s.sourceId}`);
    }
    seenIds.add(s.sourceId);

    if (!VALID_KINDS.has(s.kind)) {
      cliFail(`来源 ${s.sourceId} 的 kind 非法：${s.kind}`);
    }
    if (!VALID_COVERAGES.has(s.coverage)) {
      cliFail(`来源 ${s.sourceId} 的 coverage 非法：${s.coverage}`);
    }
    const skipped = isSkippedCoverage(s.coverage);
    if (!skipped && !TABLE_ID_RE.test(s.tableId)) {
      cliFail(`来源 ${s.sourceId} 的 table_id 非法：${s.tableId}（须匹配 ^[a-z][a-z0-9_-]*$）`);
    }
    if (s.provenance !== undefined && s.provenance !== null && !VALID_RAW_PROVENANCES.has(s.provenance)) {
      cliFail(`来源 ${s.sourceId} 的 provenance 非法：${s.provenance}（source-index/3.0.0 原始输入仅允许 source | unverified_summary）`);
    }
    if (!skipped && isBlank(s.provenance)) {
      cliFail(`来源 ${s.sourceId} 必须显式指定 provenance（source | unverified_summary），严禁静默缺省`);
    }
    if (s.coverage === 'partial' || s.coverage === 'sampled') {
      if (isBlank(s.readScope)) {
        cliFail(`来源 ${s.sourceId} coverage=${s.coverage} 必须提供 --read-scope / read_scope`);
      }
      if (isBlank(s.gapScope) || isBlank(s.reason) || isBlank(s.impact)) {
        cliFail(`来源 ${s.sourceId} coverage=${s.coverage} 必须独立提供 gap_scope、reason 与 impact（严禁把 read_scope 抄作 gap_scope）`);
      }
      if (String(s.gapScope).trim() === String(s.readScope).trim()) {
        cliFail(`来源 ${s.sourceId} 的 gap_scope 不得与 read_scope 相同（请分别说明已读区间与未读缺口）`);
      }
    }
    if (skipped) {
      if (isBlank(s.reason) || isBlank(s.impact)) {
        cliFail(`来源 ${s.sourceId} coverage=${s.coverage} 必须提供 reason 与 impact`);
      }
    }
  }
}

function coerceCellValue(rawVal, colProfile, { percentScale, isExcel }) {
  if (isNullSentinel(rawVal)) {
    const changed = rawVal !== null && rawVal !== undefined && String(rawVal).trim() !== '';
    return { value: null, changed, failed: false };
  }

  if (colProfile.inferred_type === 'boolean') {
    const b = parseBooleanValue(rawVal);
    if (!b) return { value: String(rawVal).trim(), changed: false, failed: true };
    return { value: b.value, changed: typeof rawVal !== 'boolean', failed: false };
  }

  if (colProfile.inferred_type === 'date') {
    const allowExcelSerial = isExcel && DATE_HEADER_HINT_RE.test(colProfile.name);
    const d = parseDateValue(rawVal, { allowExcelSerial });
    if (!d) return { value: String(rawVal).trim(), changed: false, failed: true };
    return { value: d.iso, changed: String(rawVal).trim() !== d.iso, failed: false };
  }

  if (colProfile.inferred_type === 'number') {
    const p = parseNumericValue(rawVal);
    if (!p || p.scale !== 'number') return { value: String(rawVal).trim(), changed: false, failed: true };
    return { value: p.value, changed: typeof rawVal !== 'number' || rawVal !== p.value, failed: false };
  }

  if (colProfile.inferred_type === 'percent') {
    const p = parseNumericValue(rawVal);
    if (!p) return { value: String(rawVal).trim(), changed: false, failed: true };
    if (p.scale === 'percent') {
      const target = percentScale === 'percent' ? p.percent_value : p.fraction_value;
      return { value: target, changed: true, failed: false };
    }
    // Plain number inside a percent column
    if (p.value === 0) {
      return { value: 0, changed: typeof rawVal !== 'number', failed: false };
    }
    if (percentScale === 'fraction') {
      if (Math.abs(p.value) > 1) {
        cliFail(
          `列 "${colProfile.name}" 在 --percent-scale=fraction 模式下遇到大于 1 的无 % 数值 (${rawVal})，无法安全判定尺度；请先清洗或改用 --percent-scale=percent`,
          1,
        );
      }
      return { value: p.value, changed: typeof rawVal !== 'number', failed: false };
    }
    if (percentScale === 'percent') {
      return { value: p.value, changed: typeof rawVal !== 'number', failed: false };
    }
    cliFail(
      `列 "${colProfile.name}" 混杂显式百分比与无 % 数值，--percent-scale=strict 拒绝静默混算`,
      1,
    );
  }

  const trimmed = typeof rawVal === 'string' ? rawVal.trim() : rawVal;
  return { value: trimmed, changed: false, failed: false };
}

function applyDedupPolicy(rows, { entityKey, dedupPolicy, dropDuplicates }) {
  const keyCols = entityKey
    ? String(entityKey).split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  const summary = {
    entity_key: keyCols.length ? keyCols.join(',') : null,
    policy: dedupPolicy ?? (keyCols.length ? 'keep-all-tagged' : 'none'),
    total_rows: rows.length,
    unique_entities: null,
    duplicate_entities: 0,
    duplicate_rows: 0,
    canonical_row_count: rows.length,
    dropped_duplicate_rows: 0,
  };

  if (!keyCols.length) {
    for (const row of rows) {
      row.duplicate_entity = false;
      row.canonical_sample = true;
    }
    return { rows, summary };
  }

  const effectivePolicy = dedupPolicy ?? 'keep-all-tagged';
  const groupIndices = new Map();
  const globalCounts = new Map();

  rows.forEach((row, idx) => {
    const rawKey = extractCompositeKey(row, keyCols);
    if (!rawKey) return;
    globalCounts.set(rawKey, (globalCounts.get(rawKey) ?? 0) + 1);
    const scopeKey = effectivePolicy === 'group-entity' ? `${row.source_group}\u0000${rawKey}` : rawKey;
    if (!groupIndices.has(scopeKey)) groupIndices.set(scopeKey, []);
    groupIndices.get(scopeKey).push(idx);
  });

  const duplicateKeys = [];
  let dupRows = 0;
  for (const [k, indices] of groupIndices.entries()) {
    if (indices.length > 1) {
      duplicateKeys.push({ key: k.replace(/\u0000/g, ' | '), count: indices.length });
      dupRows += indices.length - 1;
    }
  }

  summary.unique_entities = groupIndices.size;
  summary.duplicate_entities = duplicateKeys.length;
  summary.duplicate_rows = dupRows;

  if (effectivePolicy === 'error-on-duplicate' && duplicateKeys.length > 0) {
    const samples = duplicateKeys.slice(0, 8).map((d) => `${d.key} (x${d.count})`).join(', ');
    cliFail(
      `dedup-policy=error-on-duplicate 拦截到 ${duplicateKeys.length} 个重复实体主键（共 ${dupRows} 行重复）：${samples}`,
      1,
    );
  }

  for (const row of rows) {
    row.duplicate_entity = false;
    row.canonical_sample = true;
  }

  for (const indices of groupIndices.values()) {
    const isDup = indices.length > 1;
    const winnerIdx = effectivePolicy === 'keep-last' ? indices.at(-1) : indices[0];
    for (const idx of indices) {
      rows[idx].duplicate_entity = isDup;
      if (effectivePolicy === 'keep-all-tagged') {
        rows[idx].canonical_sample = true;
      } else {
        rows[idx].canonical_sample = idx === winnerIdx;
      }
    }
  }

  const canonicalCount = rows.filter((r) => r.canonical_sample).length;
  summary.canonical_row_count = canonicalCount;

  if (dropDuplicates && (effectivePolicy === 'keep-first' || effectivePolicy === 'keep-last' || effectivePolicy === 'group-entity')) {
    const kept = rows.filter((r) => r.canonical_sample);
    summary.dropped_duplicate_rows = rows.length - kept.length;
    return { rows: kept, summary };
  }

  return { rows, summary };
}

function parseJoinSpec(spec, tableNames) {
  const eqIdx = spec.indexOf('=');
  if (eqIdx > 0) {
    const leftRaw = spec.slice(0, eqIdx).trim();
    const rightRaw = spec.slice(eqIdx + 1).trim();
    const splitSide = (side) => {
      const m = side.match(/^([a-z][a-z0-9_-]*)[.:](.+)$/);
      if (!m) cliFail(`非法 --join-keys 格式 "${spec}"；应为 leftTable.col=rightTable.col`);
      return { table: m[1], column: m[2].trim() };
    };
    return { left: splitSide(leftRaw), right: splitSide(rightRaw) };
  }
  if (tableNames.length === 2) {
    const col = spec.trim();
    return {
      left: { table: tableNames[0], column: col },
      right: { table: tableNames[1], column: col },
    };
  }
  cliFail(`多于 2 张表时 --join-keys 必须显式指定表名（如 notes.note_id=keywords.note_id），收到：${spec}`);
}

function evaluateJoinCheck(spec, tablesById) {
  const { left, right } = parseJoinSpec(spec, [...tablesById.keys()]);
  const leftTable = tablesById.get(left.table);
  const rightTable = tablesById.get(right.table);
  if (!leftTable) cliFail(`--join-keys 引用了不存在的表：${left.table}`);
  if (!rightTable) cliFail(`--join-keys 引用了不存在的表：${right.table}`);

  const countKeys = (rows, col) => {
    const map = new Map();
    let missing = 0;
    for (const r of rows) {
      const v = r[col];
      if (isNullSentinel(v)) {
        missing += 1;
        continue;
      }
      const k = String(v).trim();
      map.set(k, (map.get(k) ?? 0) + 1);
    }
    return { map, missing };
  };

  const leftCol = leftTable.colRemap?.get(left.column) ?? left.column;
  const rightCol = rightTable.colRemap?.get(right.column) ?? right.column;
  const lInfo = countKeys(leftTable.rows, leftCol);
  const rInfo = countKeys(rightTable.rows, rightCol);

  const matched = [];
  const leftOnly = [];
  const rightOnly = [];
  for (const k of lInfo.map.keys()) {
    if (rInfo.map.has(k)) matched.push(k);
    else leftOnly.push(k);
  }
  for (const k of rInfo.map.keys()) {
    if (!lInfo.map.has(k)) rightOnly.push(k);
  }

  const leftHasMany = matched.some((k) => (lInfo.map.get(k) ?? 0) > 1);
  const rightHasMany = matched.some((k) => (rInfo.map.get(k) ?? 0) > 1);
  const cardinality = leftHasMany && rightHasMany
    ? 'M:N'
    : leftHasMany
      ? 'N:1'
      : rightHasMany
        ? '1:N'
        : '1:1';

  return {
    spec: `${left.table}.${left.column}=${right.table}.${right.column}`,
    left_table: left.table,
    left_column: left.column,
    right_table: right.table,
    right_column: right.column,
    left_unique_keys: lInfo.map.size,
    right_unique_keys: rInfo.map.size,
    left_missing_keys: lInfo.missing,
    right_missing_keys: rInfo.missing,
    matched_keys: matched.length,
    left_coverage: lInfo.map.size > 0 ? matched.length / lInfo.map.size : 0,
    right_coverage: rInfo.map.size > 0 ? matched.length / rInfo.map.size : 0,
    left_unmatched_count: leftOnly.length,
    right_unmatched_count: rightOnly.length,
    sample_left_unmatched: leftOnly.slice(0, 8),
    sample_right_unmatched: rightOnly.slice(0, 8),
    cardinality,
    fanout_warning: cardinality === 'M:N',
  };
}

export async function runNormalizeCommand(argv) {
  const parsed = parseStrictArgs(argv, {
    booleans: ['--drop-duplicates', '--no-coerce'],
    values: [
      '--inputs-config', '--from-quali-analysis', '--quali-run', '--coded-corpus', '--quali-source-id',
      '--output', '--manifest', '--source-index', '--source-snapshot',
      '--table-id', '--observation-unit', '--sheet', '--header-row',
      '--entity-key', '--dedup-policy', '--percent-scale',
      '--provenance', '--coverage', '--read-scope', '--gap-scope', '--reason', '--impact',
      '--role', '--kind',
    ],
    multiValues: ['--join-keys'],
  });
  if (parsed.help) return { code: 0, stdout: NORMALIZE_HELP.trimEnd() };

  const inputsConfig = strFlag(parsed.flags, '--inputs-config');
  const qualiRunArg = strFlag(parsed.flags, '--from-quali-analysis') ?? strFlag(parsed.flags, '--quali-run');
  const codedCorpusArg = strFlag(parsed.flags, '--coded-corpus');
  const qualiSourceIdArg = strFlag(parsed.flags, '--quali-source-id');
  const outputOpt = strFlag(parsed.flags, '--output');
  if (!outputOpt || (!inputsConfig && !parsed.positionals.length && !qualiRunArg && !codedCorpusArg)) {
    cliFail(`normalize 需要 --output 以及至少一个输入文件、--inputs-config、--from-quali-analysis 或 --coded-corpus。\n\n${NORMALIZE_HELP.trimEnd()}`);
  }

  const dedupPolicy = normalizeDedupPolicy(strFlag(parsed.flags, '--dedup-policy'));
  const entityKey = strFlag(parsed.flags, '--entity-key') ?? null;
  if (dedupPolicy && dedupPolicy !== 'keep-all-tagged' && !entityKey) {
    cliFail(`--dedup-policy ${dedupPolicy} 必须显式指定 --entity-key（禁止隐式猜测去重主键）`, 2);
  }

  const percentScale = strFlag(parsed.flags, '--percent-scale') ?? 'strict';
  if (!VALID_PERCENT_SCALES.has(percentScale)) {
    cliFail(`非法 --percent-scale "${percentScale}"；允许：strict | fraction | percent`);
  }
  const doCoerce = !parsed.flags['--no-coerce'];
  const dropDuplicates = Boolean(parsed.flags['--drop-duplicates']);

  const defaults = {
    tableId: strFlag(parsed.flags, '--table-id') ?? 'observations',
    observationUnit: strFlag(parsed.flags, '--observation-unit') ?? 'record',
    kind: strFlag(parsed.flags, '--kind') ?? 'workbook',
    role: strFlag(parsed.flags, '--role') ?? undefined,
    provenance: strFlag(parsed.flags, '--provenance') ?? undefined,
    coverage: strFlag(parsed.flags, '--coverage') ?? 'full',
    readScope: strFlag(parsed.flags, '--read-scope') ?? null,
    gapScope: strFlag(parsed.flags, '--gap-scope') ?? null,
    reason: strFlag(parsed.flags, '--reason') ?? null,
    impact: strFlag(parsed.flags, '--impact') ?? null,
    sheet: strFlag(parsed.flags, '--sheet') ?? 0,
    headerRow: parseHeaderRowSpec(strFlag(parsed.flags, '--header-row') ?? 'auto'),
  };

  let specs = [];
  let globalBlindSpots = [];
  if (inputsConfig) {
    const loadedCfg = loadInputsConfig(inputsConfig, defaults);
    specs = loadedCfg.specs;
    globalBlindSpots = loadedCfg.globalBlindSpots;
  }
  for (const rawInput of parsed.positionals) {
    const absPath = path.resolve(rawInput);
    specs.push({
      index: specs.length,
      absPath,
      sourceId: slugifySourceId(absPath),
      tableId: defaults.tableId,
      observationUnit: defaults.observationUnit,
      sourceGroup: path.basename(absPath, path.extname(absPath)),
      kind: defaults.kind,
      role: defaults.role ?? `${path.basename(absPath, path.extname(absPath))}（规范化输入）`,
      provenance: defaults.provenance,
      coverage: defaults.coverage,
      readScope: defaults.readScope,
      gapScope: defaults.gapScope,
      reason: defaults.reason,
      impact: defaults.impact,
      sheet: defaults.sheet,
      headerRow: defaults.headerRow,
      url: null,
      acquisition: null,
      notes: '',
    });
  }

  let qualiBundle = null;
  let qualiProvenanceOverride = null;
  if (qualiRunArg) {
    qualiBundle = resolveQualiHandoffBundle(qualiRunArg, codedCorpusArg, qualiSourceIdArg);
    const hasExtraRawInputs = Boolean(inputsConfig) || parsed.positionals.length > 0;
    if (!hasExtraRawInputs && defaults.provenance) {
      if (!VALID_PROVENANCES.has(defaults.provenance)) {
        cliFail(`非法 --provenance：${defaults.provenance}`);
      }
      if (PROVENANCE_RANK[defaults.provenance] > PROVENANCE_RANK[qualiBundle.provenanceCeiling]) {
        cliFail(
          `verified_analysis_provenance_laundered: --provenance=${defaults.provenance} 超过 Quali 上游上限 ${qualiBundle.provenanceCeiling}（禁止跨箱洗白来源等级）`,
          1,
        );
      }
      qualiProvenanceOverride = defaults.provenance;
    }
    const effectiveQualiProv = qualiProvenanceOverride ?? qualiBundle.provenanceCeiling;
    const codedTableProv = effectiveQualiProv === 'unverified_summary' ? 'unverified_summary' : 'source';
    const explicitTableId = strFlag(parsed.flags, '--table-id');
    const codedTableId = hasExtraRawInputs && !explicitTableId
      ? 'coded_corpus'
      : defaults.tableId;
    const codedSourceId = `${sanitizeSourceIdToken(qualiBundle.qualiSourceId)}-coded-corpus`;
    specs.push({
      index: specs.length,
      absPath: qualiBundle.codedCorpusPath,
      sourceId: codedSourceId,
      tableId: codedTableId,
      observationUnit: strFlag(parsed.flags, '--observation-unit') ?? 'coded_record',
      sourceGroup: path.basename(qualiBundle.codedCorpusPath, path.extname(qualiBundle.codedCorpusPath)),
      kind: 'corpus',
      role: `定性编码语料（源自 ${qualiBundle.qualiSourceId}）`,
      provenance: codedTableProv,
      coverage: 'full',
      readScope: null,
      gapScope: null,
      reason: null,
      impact: null,
      sheet: 0,
      headerRow: 1,
      url: null,
      acquisition: null,
      notes: `跨箱导入自 ${qualiBundle.qualiSourceId}（verified_analysis）`,
      isCodedCorpus: true,
      normalizedCorpusPath: qualiBundle.normalizedCorpusPath,
      qualiVerifiedSourceId: qualiBundle.qualiSourceId,
    });
  } else if (codedCorpusArg) {
    const absCoded = path.resolve(codedCorpusArg);
    specs.push({
      index: specs.length,
      absPath: absCoded,
      sourceId: slugifySourceId(absCoded),
      tableId: defaults.tableId,
      observationUnit: strFlag(parsed.flags, '--observation-unit') ?? 'coded_record',
      sourceGroup: path.basename(absCoded, path.extname(absCoded)),
      kind: 'corpus',
      role: defaults.role ?? `${path.basename(absCoded, path.extname(absCoded))}（定性编码语料输入）`,
      provenance: defaults.provenance,
      coverage: defaults.coverage,
      readScope: defaults.readScope,
      gapScope: defaults.gapScope,
      reason: defaults.reason,
      impact: defaults.impact,
      sheet: 0,
      headerRow: 1,
      url: null,
      acquisition: null,
      notes: '',
      isCodedCorpus: true,
      normalizedCorpusPath: null,
      qualiVerifiedSourceId: null,
    });
  }

  validateInputSpecs(specs);

  const activeSpecs = specs.filter((s) => !isSkippedCoverage(s.coverage));
  if (!activeSpecs.length) {
    cliFail('所有输入均为 unread 或 excluded，没有可规范化的有效数据表', 1);
  }

  // Load ONLY active inputs from disk; NEVER touch disk for unread/excluded entries!
  const loadedActive = activeSpecs.map((spec) => {
    let loaded = loadTable(spec.absPath, { sheet: spec.sheet, headerRow: spec.headerRow });
    if (!loaded.rows.length) {
      cliFail(`输入文件不含有效数据行：${spec.absPath}`, 1);
    }
    if (spec.isCodedCorpus) {
      loaded = flattenCodedCorpusTable(loaded, {
        normalizedCorpusPath: spec.normalizedCorpusPath,
        fallbackSourceId: spec.qualiVerifiedSourceId ?? spec.sourceId,
      });
    }
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(spec.absPath)).digest('hex');
    const bytes = fs.statSync(spec.absPath).size;
    return {
      ...spec,
      loaded,
      sha256,
      bytes,
      isExcel: ['xlsx', 'xlsm', 'xls'].includes(loaded.format),
    };
  });

  // Group loaded inputs by table_id
  const tableGroups = new Map();
  for (const item of loadedActive) {
    if (!tableGroups.has(item.tableId)) {
      tableGroups.set(item.tableId, {
        tableId: item.tableId,
        observationUnit: item.observationUnit,
        items: [],
      });
    }
    tableGroups.get(item.tableId).items.push(item);
  }

  const isMultiTable = tableGroups.size > 1;
  const absOutput = path.resolve(outputOpt);
  const outputDir = isMultiTable || !absOutput.endsWith('.jsonl')
    ? absOutput
    : path.dirname(absOutput);

  const manifestPath = path.resolve(
    strFlag(parsed.flags, '--manifest') ?? path.join(outputDir, 'dataset-manifest.json'),
  );
  const manifestDir = path.dirname(manifestPath);
  const indexPath = path.resolve(
    strFlag(parsed.flags, '--source-index') ?? path.join(manifestDir, 'source-index.json'),
  );

  // Build normalized rows, coerce, and apply dedup IN MEMORY FIRST so fail-fast leaves zero corrupt files
  const preparedTables = new Map();
  const rowRangesBySourceId = new Map();
  const tablePathBySourceId = new Map();
  const coercionOverview = {};
  const renamedColumnsOverview = {};
  const warnings = [];

  for (const [tableId, group] of tableGroups.entries()) {
    const tableOutPath = isMultiTable
      ? path.join(outputDir, `normalized-${tableId}.jsonl`)
      : absOutput.endsWith('.jsonl')
        ? absOutput
        : path.join(outputDir, `normalized-${tableId}.jsonl`);

    const rawRowsCombined = group.items.flatMap((it) => it.loaded.rows);
    const rawColNames = [...new Set(group.items.flatMap((it) => it.loaded.columns))];
    const anyExcel = group.items.some((it) => it.isExcel);
    const hasCodedCorpus = group.items.some((it) => it.isCodedCorpus);

    // Isolate user-supplied `row_id` column so it NEVER overwrites the generated system primary key `row_id`
    const colRemap = new Map();
    const reverseRemap = new Map();
    const usedOutCols = new Set(rawColNames.filter((c) => c !== 'row_id'));
    if (rawColNames.includes('row_id')) {
      let candidate = 'source_row_id';
      let suffix = 2;
      while (usedOutCols.has(candidate)) {
        candidate = `source_row_id_${suffix}`;
        suffix += 1;
      }
      colRemap.set('row_id', candidate);
      reverseRemap.set(candidate, 'row_id');
      usedOutCols.add(candidate);
      renamedColumnsOverview[tableId] = { row_id: candidate };
      warnings.push(`表 "${tableId}" 原始输入包含保留列名 "row_id"，已隔离重命名为 "${candidate}" 以保护系统主键 row_id`);
    }
    const colNames = rawColNames.map((c) => colRemap.get(c) ?? c);

    const colProfiles = new Map();
    for (const rawCol of rawColNames) {
      const col = colRemap.get(rawCol) ?? rawCol;
      if (hasCodedCorpus && CODED_STRING_PRESERVE_COLS.has(col)) {
        colProfiles.set(col, {
          name: col,
          inferred_type: 'string',
          scale_status: 'string',
          mixed_scale: false,
        });
        continue;
      }
      const prof = profileColumn(col, rawRowsCombined.map((r) => r[rawCol]), { isExcel: anyExcel });
      if (doCoerce && prof.mixed_scale && percentScale === 'strict') {
        cliFail(
          `表 "${tableId}" 列 "${col}" 同时包含带 % 数值（如 ${prof.scale_breakdown.percent_tagged.samples.slice(0, 3).join(', ')}）与无 % 数值（如 ${prof.scale_breakdown.plain_numeric.samples.slice(0, 3).join(', ')}）；禁止静默混算，请先清洗或显式传入 --percent-scale fraction|percent`,
          1,
        );
      }
      colProfiles.set(col, prof);
    }

    const seenRowIds = new Set();
    const tableRows = [];
    const colCoercionStats = Object.fromEntries(
      colNames.map((c) => [c, { inferred_type: colProfiles.get(c).inferred_type, coerced_cells: 0, failed_cells: 0 }]),
    );

    let cursor = 0;
    for (const item of group.items) {
      const startRow = cursor + 1;
      for (let i = 0; i < item.loaded.rows.length; i += 1) {
        const rawRow = item.loaded.rows[i];
        const base = `${item.index}:${item.sha256}:${item.sheet ?? 0}:${i + 1}`;
        const rowId = `r_${crypto.createHash('sha256').update(base).digest('hex').slice(0, 16)}`;
        if (seenRowIds.has(rowId)) cliFail(`内部 row_id 冲突：${rowId}`, 1);
        seenRowIds.add(rowId);

        const cleanRow = {
          row_id: rowId,
          source_id: item.sourceId,
          source_file: item.absPath,
          source_group: item.sourceGroup,
          source_row: (item.loaded.header_row ?? 0) + i + 1,
        };
        const rawAudit = {};

        for (const [rawKey, rawVal] of Object.entries(rawRow)) {
          const rawCol = String(rawKey).trim();
          const col = colRemap.get(rawCol) ?? rawCol;
          const prof = colProfiles.get(col);
          if (!doCoerce || !prof) {
            cleanRow[col] = typeof rawVal === 'string' ? rawVal.trim() : rawVal;
            continue;
          }
          const coerced = coerceCellValue(rawVal, prof, { percentScale, isExcel: item.isExcel });
          cleanRow[col] = coerced.value;
          if (coerced.changed) {
            rawAudit[col] = rawVal;
            colCoercionStats[col].coerced_cells += 1;
          }
          if (coerced.failed) {
            rawAudit[col] = rawVal;
            colCoercionStats[col].failed_cells += 1;
          }
        }

        if (Object.keys(rawAudit).length > 0) {
          cleanRow._raw = rawAudit;
        }
        tableRows.push(cleanRow);
        cursor += 1;
      }
      rowRangesBySourceId.set(item.sourceId, { start: startRow, end: cursor, rows: item.loaded.rows.length });
      tablePathBySourceId.set(item.sourceId, tableOutPath);
    }

    const effectiveEntityKey = entityKey
      ? String(entityKey).split(',').map((s) => {
          const k = s.trim();
          return colRemap.get(k) ?? k;
        }).filter(Boolean).join(',')
      : null;
    const deduped = applyDedupPolicy(tableRows, { entityKey: effectiveEntityKey, dedupPolicy, dropDuplicates });
    preparedTables.set(tableId, {
      tableId,
      observationUnit: group.observationUnit,
      outPath: tableOutPath,
      rows: deduped.rows,
      dedupSummary: deduped.summary,
      colRemap,
      columns: colNames.map((c) => ({
        name: c,
        ...(reverseRemap.has(c) ? { original_name: reverseRemap.get(c) } : {}),
        inferred_type: colProfiles.get(c).inferred_type,
        scale_status: colProfiles.get(c).scale_status,
        percent_scale: colProfiles.get(c).inferred_type === 'percent' ? (percentScale === 'percent' ? 'percent' : 'fraction') : null,
        coerced_cells: colCoercionStats[c].coerced_cells,
        failed_cells: colCoercionStats[c].failed_cells,
      })),
    });
    coercionOverview[tableId] = colCoercionStats;
  }

  // Evaluate join-key coverage checks BEFORE writing files
  const joinSpecs = listFlag(parsed.flags, '--join-keys');
  const joinChecks = joinSpecs.map((spec) => evaluateJoinCheck(spec, preparedTables));

  // Compute snapshot hashes
  const combinedSnapshotHash = loadedActive.length === 1
    ? loadedActive[0].sha256
    : crypto
        .createHash('sha256')
        .update(loadedActive.map((s) => `${s.index}:${s.absPath}:${s.sha256}`).join('\n'))
        .digest('hex');

  const sourceSnapshot = strFlag(parsed.flags, '--source-snapshot') ?? combinedSnapshotHash;
  if (!/^[a-f0-9]{64}$/.test(sourceSnapshot)) {
    cliFail('--source-snapshot 必须是 64 位小写十六进制 SHA-256');
  }

  // Write normalized JSONL files
  const manifestTables = [];
  for (const tbl of preparedTables.values()) {
    fs.mkdirSync(path.dirname(tbl.outPath), { recursive: true });
    const content = tbl.rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
    fs.writeFileSync(tbl.outPath, content, 'utf8');
    const outSha = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
    manifestTables.push({
      table_id: tbl.tableId,
      path: toPosix(path.relative(manifestDir, tbl.outPath) || path.basename(tbl.outPath)),
      sha256: outSha,
      row_count: tbl.rows.length,
      canonical_row_count: tbl.dedupSummary.canonical_row_count,
      duplicate_rows: tbl.dedupSummary.duplicate_rows,
      dropped_duplicate_rows: tbl.dedupSummary.dropped_duplicate_rows,
      entity_key: tbl.dedupSummary.entity_key,
      dedup_policy: tbl.dedupSummary.policy,
      observation_unit: tbl.observationUnit,
      columns: tbl.columns,
    });
  }

  // Write dataset-manifest.json
  const manifest = {
    schema_version: '2.0',
    source_snapshot_sha256: sourceSnapshot,
    dedup_policy: {
      entity_key: entityKey,
      policy: dedupPolicy ?? (entityKey ? 'keep-all-tagged' : 'none'),
      drop_duplicates: dropDuplicates,
    },
    coercion_summary: {
      enabled: doCoerce,
      percent_scale: percentScale,
      tables: coercionOverview,
      ...(Object.keys(renamedColumnsOverview).length > 0 ? { renamed_columns: renamedColumnsOverview } : {}),
    },
    join_checks: joinChecks,
    inputs: specs.map((s) => {
      const active = loadedActive.find((a) => a.sourceId === s.sourceId);
      return {
        source_id: s.sourceId,
        path: s.absPath,
        table_id: isSkippedCoverage(s.coverage) ? null : s.tableId,
        coverage: s.coverage,
        provenance: s.provenance ?? null,
        snapshot_sha256: active?.sha256 ?? null,
        row_count: active ? active.loaded.rows.length : 0,
      };
    }),
    tables: manifestTables,
    generated_at: new Date().toISOString(),
  };

  loadAndValidateSchema(MANIFEST_SCHEMA, manifest, 'dataset-manifest');
  writeJson(manifestPath, manifest);

  // Register ALL sources + blind spots + stamp in ONE batch via planners-fact-check!
  const indexDir = path.dirname(indexPath);
  fs.mkdirSync(indexDir, { recursive: true });
  const cwd = process.cwd();
  const sourceRoot = toPosix(path.relative(indexDir, cwd)) || '.';

  const batchItems = specs.map((s) => {
    const skipped = isSkippedCoverage(s.coverage);
    const originRel = toPosix(path.relative(cwd, s.absPath));
    const item = {
      source_id: s.sourceId,
      path: originRel,
      kind: s.kind,
      coverage: s.coverage,
      ...(s.provenance ? { provenance: s.provenance } : {}),
      ...(!skipped ? { role: s.role } : s.role ? { role: s.role } : {}),
      ...(s.readScope ? { read_scope: s.readScope } : {}),
      ...(s.gapScope ? { gap_scope: s.gapScope } : {}),
      ...(s.reason ? { reason: s.reason } : {}),
      ...(s.impact ? { impact: s.impact } : {}),
      ...(s.url ? { url: s.url } : {}),
      ...(s.acquisition ? { acquisition: s.acquisition } : {}),
      analysis_unit: s.observationUnit,
      conflicts: [],
      notes: s.notes ?? '',
    };

    if (skipped) {
      item.mode = 'source_file';
    } else {
      const range = rowRangesBySourceId.get(s.sourceId);
      const tableOut = tablePathBySourceId.get(s.sourceId);
      item.mode = 'normalized_table';
      item.audit_path = toPosix(path.relative(indexDir, tableOut));
      item.audit_method = 'planners-quanti-box/quanti-normalize';
      item.snapshot_sha256 = sourceSnapshot;
      item.counts = { rows: range.rows };
      item.anchors = [
        {
          kind: 'normalized-rows',
          value: `${range.start}-${range.end}`,
          note: `本输入在规范化表 ${s.tableId} 中的行区间`,
        },
      ];
    }
    return item;
  });

  const factCheckCli = resolveFactCheckCli();
  const runFactCheck = async (cliArgs, stdinText = undefined) => {
    const res = await invokeFactCheck(cliArgs, {
      cliPath: factCheckCli,
      stdin: stdinText,
    });
    if (res.status !== 0) {
      cliFail(`planners-fact-check 执行失败 (${cliArgs.join(' ')}): ${(res.stderr || res.stdout || '').trim()}`, 1);
    }
    return res.stdout;
  };

  await runFactCheck(['ledger', 'init', indexPath, '--source-root', sourceRoot]);

  let qualiHandoffReceipt = null;
  if (qualiBundle) {
    const importArgs = [
      'ledger', 'import-analysis', indexPath,
      '--manifest', qualiBundle.manifestPath,
      '--id', qualiBundle.qualiSourceId,
      ...(qualiProvenanceOverride ? ['--provenance', qualiProvenanceOverride] : []),
      '--strict-files',
    ];
    const importStdout = await runFactCheck(importArgs);
    const importParsed = JSON.parse(importStdout);
    qualiHandoffReceipt = {
      source_id: importParsed.source_id,
      manifest_path: toPosix(path.relative(manifestDir, qualiBundle.manifestPath)),
      coded_corpus_path: toPosix(path.relative(manifestDir, qualiBundle.codedCorpusPath)),
      provenance: importParsed.provenance,
      inherited_blind_spots: importParsed.inherited_blind_spots,
    };
    // Ensure coded-corpus batch item strictly reflects imported provenance (normalized_table uses source | unverified_summary)
    const codedBatchItem = batchItems.find((b) => b.source_id === `${sanitizeSourceIdToken(qualiBundle.qualiSourceId)}-coded-corpus`);
    if (codedBatchItem) {
      codedBatchItem.provenance = importParsed.provenance === 'unverified_summary' ? 'unverified_summary' : 'source';
    }
    manifest.quali_handoff = qualiHandoffReceipt;
    loadAndValidateSchema(MANIFEST_SCHEMA, manifest, 'dataset-manifest');
    writeJson(manifestPath, manifest);
  }

  const hasGlobalBlindSpots = globalBlindSpots.length > 0;
  await runFactCheck(
    ['ledger', 'register-batch', indexPath, ...(hasGlobalBlindSpots ? [] : ['--stamp', '--strict-files'])],
    JSON.stringify(batchItems),
  );
  if (hasGlobalBlindSpots) {
    for (const bs of globalBlindSpots) {
      const gap = bs.gap_scope ?? bs.scope;
      await runFactCheck([
        'ledger', 'blind-spot', indexPath,
        ...(bs.source_id ? ['--source-id', bs.source_id] : []),
        '--gap-scope', String(gap),
        '--reason', String(bs.reason),
        '--impact', String(bs.impact),
      ]);
    }
    await runFactCheck(['ledger', 'stamp', indexPath, '--strict-files']);
  }

  return {
    code: 0,
    stdout: JSON.stringify({
      ok: true,
      command: 'normalize',
      tables: manifestTables.map((t) => ({
        table_id: t.table_id,
        path: t.path,
        row_count: t.row_count,
        canonical_row_count: t.canonical_row_count,
        duplicate_rows: t.duplicate_rows,
      })),
      join_checks: joinChecks,
      manifest: manifestPath,
      source_index: indexPath,
      registered_sources: batchItems.length + (qualiHandoffReceipt ? 1 : 0),
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(qualiHandoffReceipt ? { quali_handoff: qualiHandoffReceipt } : {}),
    }, null, 2),
  };
}
