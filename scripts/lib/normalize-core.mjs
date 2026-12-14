/**
 * planners-quanti-box 数据清洗、规范去重、多表连接检查与批量 source-index/4.0.0 登记深模块。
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
  CURRENT_SOURCE_INDEX_VERSION,
  PROVENANCE_RANK,
  VALID_PROVENANCES,
  VALID_RAW_PROVENANCES,
  computeProvenanceCeiling,
} from './provenance.mjs';
import { loadAndValidateSchema } from './schema.mjs';
import {
  buildRepairedAnchors,
  buildRepairedAuditArtifacts,
  buildRepairedMeta,
  formatRepairedAuditMethod,
  resolveRepairedFromSpec,
  safeRealpath,
  toPosixRelative,
} from './repaired-lineage.mjs';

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
  node scripts/quanti.mjs normalize [INPUT...] --output <analysis-dataset.jsonl|dir> [选项]
  node scripts/quanti.mjs normalize --inputs-config <inputs.json> --output <analysis-dataset.jsonl|dir> [选项]
  node scripts/quanti.mjs normalize --from-quali-analysis <quali-run-dir> [INPUT...] --output <analysis-dataset.jsonl|dir> [选项]

选项：
  --inputs-config <json>        逐文件声明 provenance/coverage/read_scope/gap_scope/reason/impact/sheet/table_id 及可选 repaired_from（支持 unread/excluded 零读盘）
  --from-quali-analysis <dir>   导入 planners-quali-box 运行目录（优先读取 analysis-dataset.jsonl，透明兼容存量 coded-corpus.jsonl，原样保留 record_id/source_id、展平 codes/primary_code 并经 fact-check import-analysis 继承 provenance 上限与全部 blind_spots[]）
  --quali-run <dir>             --from-quali-analysis 的别名
  --analysis-dataset <jsonl>    可选：显式指定上游分析底表 analysis-dataset.jsonl 路径（配合 --from-quali-analysis 或单独消费）
  --coded-corpus <jsonl>        --analysis-dataset 的向后兼容别名（用于存量 coded-corpus.jsonl）
  --quali-source-id <id>        可选：覆盖导入 Quali verified_analysis 时写入 source-index.json 的 source_id
  --output <path>               输出规范化不可变 JSONL 文件或输出目录（单表默认目录输出 analysis-dataset.jsonl；自定义 --table-id 或多表输出 normalized-<table_id>.jsonl；严禁原地覆写任一输入文件）
  --out-dataset <path>          --output 的显式别名（指向不可变 analysis-dataset.jsonl 或输出目录）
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
  --no-coerce                   禁用自动类型/单位清洗（仅裁剪空白并赋予规范 record_id 主键与 row_id 兼容镜像）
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
  if (upDoc?.contract_version !== CURRENT_SOURCE_INDEX_VERSION) {
    cliFail(
      `unsupported_contract_version: Quali 上游 source-index.json 契约版本为 ${JSON.stringify(upDoc?.contract_version ?? null)}，仅支持 ${CURRENT_SOURCE_INDEX_VERSION}`,
      1,
    );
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
  const provenanceCeiling = computeProvenanceCeiling(upstreamProvs, { contractVersion: upDoc.contract_version });
  if (!provenanceCeiling) {
    cliFail('Quali 上游来源台账不含任何可读且带合法 provenance 的来源，无法导入', 1);
  }

  const artifacts = Array.isArray(manifest.artifacts) ? manifest.artifacts : [];
  const analysisDatasetArtifact = artifacts.find(
    (a) => a && typeof a === 'object' && typeof a.path === 'string' && (
      a.role === 'analysis_dataset' || path.basename(a.path) === 'analysis-dataset.jsonl'
    ),
  );
  const codedArtifact = artifacts.find(
    (a) => a && typeof a === 'object' && typeof a.path === 'string' && (
      a.role === 'coded_corpus' || path.basename(a.path) === 'coded-corpus.jsonl'
    ),
  );
  const codedPath = codedCorpusArg
    ? path.resolve(codedCorpusArg)
    : firstExistingFile([
        analysisDatasetArtifact ? path.resolve(qualiDir, analysisDatasetArtifact.path) : null,
        path.join(qualiDir, 'analysis-dataset.jsonl'),
        path.join(qualiDir, 'work', '03_analysis', 'analysis-dataset.jsonl'),
        codedArtifact ? path.resolve(qualiDir, codedArtifact.path) : null,
        path.join(qualiDir, 'coded-corpus.jsonl'),
        path.join(qualiDir, 'work', '03_analysis', 'coded-corpus.jsonl'),
      ]);
  if (!codedPath || !fs.existsSync(codedPath) || !fs.statSync(codedPath).isFile()) {
    cliFail(`未在 Quali 运行目录找到 analysis-dataset.jsonl 或 coded-corpus.jsonl（可用 --analysis-dataset / --coded-corpus 显式指定）：${qualiDir}`, 1);
  }
  const datasetFormat = path.basename(codedPath) === 'analysis-dataset.jsonl'
    || (analysisDatasetArtifact && path.resolve(qualiDir, analysisDatasetArtifact.path) === codedPath)
    ? 'analysis-dataset'
    : 'coded-corpus';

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
    datasetFormat,
    normalizedCorpusPath,
  };
}

function flattenCodedCorpusTable(loaded, { normalizedCorpusPath = null, fallbackSourceId = null, sourceLabel = 'analysis-dataset.jsonl' } = {}) {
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
      cliFail(`${sourceLabel} 第 ${i + 1} 行缺少非空 record_id`, 1);
    }
    const rid = String(row.record_id).trim();
    if (seenRecordIds.has(rid)) {
      cliFail(`${sourceLabel} 存在重复 record_id：${rid}`, 1);
    }
    seenRecordIds.add(rid);
    if (corpusByRecordId && !corpusByRecordId.has(rid)) {
      cliFail(`${sourceLabel} 第 ${i + 1} 行的 record_id "${rid}" 不存在于 Quali normalized-corpus.jsonl 中`, 1);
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

  const originColSet = new Set(['record_id', ...ENRICH_CORPUS_FIELDS]);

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
            originColSet.add(ek);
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
          originColSet.add(ek);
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
  const upstreamDerivedCols = columns.filter((c) => !originColSet.has(c));
  return {
    ...loaded,
    rows: flattenedRows,
    columns,
    origin_columns: [...originColSet],
    upstream_derived_columns: upstreamDerivedCols,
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

function resolveConfigPath(rawVal, configDir) {
  const s = String(rawVal).trim();
  return path.isAbsolute(s) ? path.resolve(s) : path.resolve(configDir, s);
}

function parseRepairedFromConfig(rawRepaired, configDir, itemLabel) {
  if (rawRepaired === undefined || rawRepaired === null) return null;
  if (typeof rawRepaired !== 'object' || Array.isArray(rawRepaired)) {
    cliFail(`${itemLabel}.repaired_from 必须是 JSON 对象（包含 path / script / log / summary）`, 1);
  }
  const missing = ['path', 'script', 'log', 'summary'].filter((k) => isBlank(rawRepaired[k]));
  if (missing.length > 0) {
    cliFail(`${itemLabel}.repaired_from 缺少必填字段：${missing.join(', ')}（必须提供 path / script / log / summary）`, 1);
  }
  return {
    rawAbsPath: resolveConfigPath(rawRepaired.path, configDir),
    scriptAbsPath: resolveConfigPath(rawRepaired.script, configDir),
    logAbsPath: resolveConfigPath(rawRepaired.log, configDir),
    summary: String(rawRepaired.summary).trim(),
  };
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
    const absPath = resolveConfigPath(rawPath, configDir);
    const coverage = item.coverage ?? defaults.coverage ?? 'full';
    const provenance = item.provenance ?? defaults.provenance;
    const tableId = item.table_id ?? defaults.tableId ?? 'observations';
    const repairedFrom = parseRepairedFromConfig(item.repaired_from, configDir, `inputs-config[${idx}]`);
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
      repairedFrom,
      repairedFromRaw: item.repaired_from ?? null,
      configDir,
    };
  });

  return { specs, globalBlindSpots };
}

function validateInputSpecs(specs) {
  const seenIds = new Set();
  const repairedRawPaths = new Set();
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
    if (s.repairedFrom) {
      if (skipped) {
        cliFail(`来源 ${s.sourceId} 声明了 repaired_from，禁止将脏原件或修复输入标为 ${s.coverage}；未改动脏原件必须保持 provenance="source" 锚定在 origin`, 1);
      }
      if (safeRealpath(s.repairedFrom.rawAbsPath) === safeRealpath(s.absPath)) {
        cliFail(`来源 ${s.sourceId} 的 repaired_from.path 与输入 path 指向同一文件（禁止原地改原件，必须保留未改动脏原件与修复后工作副本分离）：${s.absPath}`, 1);
      }
      repairedRawPaths.add(safeRealpath(s.repairedFrom.rawAbsPath));
    }
    if (!skipped && !TABLE_ID_RE.test(s.tableId)) {
      cliFail(`来源 ${s.sourceId} 的 table_id 非法：${s.tableId}（须匹配 ^[a-z][a-z0-9_-]*$）`);
    }
    if (s.provenance !== undefined && s.provenance !== null && !VALID_RAW_PROVENANCES.has(s.provenance)) {
      cliFail(`来源 ${s.sourceId} 的 provenance 非法：${s.provenance}（source-index/4.0.0 原始输入仅允许 source | unverified_summary，不新增第四级来源等级）`);
    }
    if (!skipped && isBlank(s.provenance)) {
      cliFail(`来源 ${s.sourceId} 必须显式指定 provenance（source | unverified_summary），严禁静默缺省`);
    }
    if (s.repairedFrom && s.provenance !== 'source') {
      cliFail(`来源 ${s.sourceId} 声明了 repaired_from，必须将未改动脏原件登记为 provenance="source"（收到：${s.provenance}）`, 1);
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

  for (const s of specs) {
    if (isSkippedCoverage(s.coverage) && repairedRawPaths.has(safeRealpath(s.absPath))) {
      cliFail(`来源 ${s.sourceId} 将已通过 repaired_from 锚定为未改动脏原件的文件错误标为 ${s.coverage}（禁止把脏原件标为 excluded/unread）：${s.absPath}`, 1);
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

const DEPRECATED_SCOPE_FLAGS = Object.freeze({
  '--scope': '请明确区分 --read-scope（已读范围）与 --gap-scope（未读缺口）',
  '--coverage-scope': '请明确区分 --read-scope（已读范围）与 --gap-scope（未读缺口）',
});

export async function runNormalizeCommand(argv) {
  const parsed = parseStrictArgs(argv, {
    booleans: ['--drop-duplicates', '--no-coerce'],
    values: [
      '--inputs-config', '--from-quali-analysis', '--quali-run', '--analysis-dataset', '--coded-corpus', '--quali-source-id',
      '--output', '--manifest', '--source-index', '--source-snapshot',
      '--table-id', '--observation-unit', '--sheet', '--header-row',
      '--entity-key', '--dedup-policy', '--percent-scale',
      '--provenance', '--coverage', '--read-scope', '--gap-scope', '--reason', '--impact',
      '--role', '--kind',
    ],
    multiValues: ['--join-keys'],
    aliases: {
      '--out-dataset': '--output',
    },
    deprecatedFlags: DEPRECATED_SCOPE_FLAGS,
  });
  if (parsed.help) return { code: 0, stdout: NORMALIZE_HELP.trimEnd() };

  const inputsConfig = strFlag(parsed.flags, '--inputs-config');
  const qualiRunArg = strFlag(parsed.flags, '--from-quali-analysis') ?? strFlag(parsed.flags, '--quali-run');
  const analysisDatasetOpt = strFlag(parsed.flags, '--analysis-dataset');
  const legacyCodedOpt = strFlag(parsed.flags, '--coded-corpus');
  if (analysisDatasetOpt && legacyCodedOpt && path.resolve(analysisDatasetOpt) !== path.resolve(legacyCodedOpt)) {
    cliFail('同时传入了指向不同路径的 --analysis-dataset 与 --coded-corpus；请仅指定其中一个', 2);
  }
  const codedCorpusArg = analysisDatasetOpt ?? legacyCodedOpt;
  const qualiSourceIdArg = strFlag(parsed.flags, '--quali-source-id');
  const outputOpt = strFlag(parsed.flags, '--output');
  if (!outputOpt || (!inputsConfig && !parsed.positionals.length && !qualiRunArg && !codedCorpusArg)) {
    cliFail(`normalize 需要 --output 以及至少一个输入文件、--inputs-config、--from-quali-analysis 或 --analysis-dataset/--coded-corpus。\n\n${NORMALIZE_HELP.trimEnd()}`);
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
  let qualiDatasetSourceId = null;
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
    const isCanonicalAnalysisDataset = qualiBundle.datasetFormat === 'analysis-dataset';
    const codedTableId = hasExtraRawInputs && !explicitTableId
      ? (isCanonicalAnalysisDataset ? 'analysis_dataset' : 'coded_corpus')
      : defaults.tableId;
    qualiDatasetSourceId = `${sanitizeSourceIdToken(qualiBundle.qualiSourceId)}-${isCanonicalAnalysisDataset ? 'analysis-dataset' : 'coded-corpus'}`;
    specs.push({
      index: specs.length,
      absPath: qualiBundle.codedCorpusPath,
      sourceId: qualiDatasetSourceId,
      tableId: codedTableId,
      observationUnit: strFlag(parsed.flags, '--observation-unit') ?? 'coded_record',
      sourceGroup: path.basename(qualiBundle.codedCorpusPath, path.extname(qualiBundle.codedCorpusPath)),
      kind: 'corpus',
      role: isCanonicalAnalysisDataset
        ? `上游定性分析底表（源自 ${qualiBundle.qualiSourceId}）`
        : `定性编码语料（源自 ${qualiBundle.qualiSourceId}）`,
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
      notes: `跨箱导入自 ${qualiBundle.qualiSourceId}（verified_analysis, ${qualiBundle.datasetFormat}）`,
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
      role: defaults.role ?? `${path.basename(absCoded, path.extname(absCoded))}（${path.basename(absCoded) === 'coded-corpus.jsonl' ? '存量编码语料输入' : '上游分析底表输入'}）`,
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
    const repairedFromMeta = spec.repairedFromRaw
      ? resolveRepairedFromSpec(
          { repaired_from: spec.repairedFromRaw },
          {
            sourceId: spec.sourceId,
            configDir: spec.configDir,
            absWorkingPath: spec.absPath,
            coverageStatus: spec.coverage,
            rawProvenance: spec.provenance,
          },
        )
      : null;
    let loaded = loadTable(spec.absPath, { sheet: spec.sheet, headerRow: spec.headerRow });
    if (!loaded.rows.length) {
      cliFail(`输入文件不含有效数据行：${spec.absPath}`, 1);
    }
    if (spec.isCodedCorpus) {
      loaded = flattenCodedCorpusTable(loaded, {
        normalizedCorpusPath: spec.normalizedCorpusPath,
        fallbackSourceId: spec.qualiVerifiedSourceId ?? spec.sourceId,
        sourceLabel: path.basename(spec.absPath),
      });
    }
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(spec.absPath)).digest('hex');
    const bytes = fs.statSync(spec.absPath).size;
    return {
      ...spec,
      loaded,
      sha256,
      bytes,
      repairedFromMeta,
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
  const explicitTableIdFlag = strFlag(parsed.flags, '--table-id');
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

  // Immutable realpathSync-safe in-place overwrite guard (before preparing/writing any artifact)
  const resolveCanonicalTarget = (p) => {
    const abs = path.resolve(p);
    if (fs.existsSync(abs)) return safeRealpath(abs);
    return path.join(safeRealpath(path.dirname(abs)), path.basename(abs));
  };
  const forbiddenInputPaths = new Set();
  const addForbiddenPath = (p) => {
    if (!p) return;
    forbiddenInputPaths.add(path.resolve(p));
    forbiddenInputPaths.add(safeRealpath(p));
  };
  for (const s of specs) addForbiddenPath(s.absPath);
  for (const active of loadedActive) {
    addForbiddenPath(active.absPath);
    if (active.repairedFromMeta) {
      addForbiddenPath(active.repairedFromMeta.rawPath);
      addForbiddenPath(active.repairedFromMeta.workingPath);
      addForbiddenPath(active.repairedFromMeta.scriptPath);
      addForbiddenPath(active.repairedFromMeta.logPath);
    }
  }
  if (qualiBundle) {
    addForbiddenPath(qualiBundle.codedCorpusPath);
    addForbiddenPath(qualiBundle.normalizedCorpusPath);
    addForbiddenPath(qualiBundle.manifestPath);
    addForbiddenPath(qualiBundle.upstreamSourceIndexPath);
  }
  const assertNotOverwritingInput = (outTarget) => {
    const absTarget = path.resolve(outTarget);
    const canonTarget = resolveCanonicalTarget(absTarget);
    if (forbiddenInputPaths.has(absTarget) || forbiddenInputPaths.has(canonTarget)) {
      cliFail(`拒绝原地覆写不可变输入文件（${absTarget}）；规范化输出必须写入独立新快照文件`, 1);
    }
  };
  assertNotOverwritingInput(absOutput);
  assertNotOverwritingInput(manifestPath);
  assertNotOverwritingInput(indexPath);

  // Build normalized rows, coerce, and apply dedup IN MEMORY FIRST so fail-fast leaves zero corrupt files
  const preparedTables = new Map();
  const rowRangesBySourceId = new Map();
  const tablePathBySourceId = new Map();
  const coercionOverview = {};
  const renamedColumnsOverview = {};
  const warnings = [];

  for (const [tableId, group] of tableGroups.entries()) {
    const useCanonicalDirFilename = !isMultiTable && !absOutput.endsWith('.jsonl') && !explicitTableIdFlag && tableId === 'observations';
    const tableOutPath = isMultiTable
      ? path.join(outputDir, `normalized-${tableId}.jsonl`)
      : absOutput.endsWith('.jsonl')
        ? absOutput
        : useCanonicalDirFilename
          ? path.join(outputDir, 'analysis-dataset.jsonl')
          : path.join(outputDir, `normalized-${tableId}.jsonl`);
    assertNotOverwritingInput(tableOutPath);

    const rawRowsCombined = group.items.flatMap((it) => it.loaded.rows);
    const rawColNames = [...new Set(group.items.flatMap((it) => it.loaded.columns))];
    const anyExcel = group.items.some((it) => it.isExcel);
    const hasCodedCorpus = group.items.some((it) => it.isCodedCorpus);

    // Isolate user-supplied `row_id` (and dirty duplicate/blank `record_id` on non-coded tables)
    // so system primary key `record_id` (and Wave 1 compat mirror `row_id`) is NEVER corrupted.
    const colRemap = new Map();
    const reverseRemap = new Map();
    const usedOutCols = new Set(rawColNames.filter((c) => c !== 'row_id'));
    const allocateIsolatedCol = (baseName) => {
      let candidate = baseName;
      let suffix = 2;
      while (usedOutCols.has(candidate)) {
        candidate = `${baseName}_${suffix}`;
        suffix += 1;
      }
      usedOutCols.add(candidate);
      return candidate;
    };
    if (rawColNames.includes('row_id')) {
      const candidate = allocateIsolatedCol('source_row_id');
      colRemap.set('row_id', candidate);
      reverseRemap.set(candidate, 'row_id');
      renamedColumnsOverview[tableId] = { ...(renamedColumnsOverview[tableId] ?? {}), row_id: candidate };
      warnings.push(`表 "${tableId}" 原始输入包含保留列名 "row_id"，已隔离重命名为 "${candidate}" 以保护规范主键 record_id 与兼容镜像 row_id`);
    }

    let inheritRecordIdCol = false;
    if (rawColNames.includes('record_id')) {
      if (hasCodedCorpus) {
        inheritRecordIdCol = true;
      } else {
        const seenUpstream = new Set();
        let allCleanUnique = rawRowsCombined.length > 0;
        for (const r of rawRowsCombined) {
          if (isBlank(r.record_id)) {
            allCleanUnique = false;
            break;
          }
          const v = String(r.record_id).trim();
          if (seenUpstream.has(v)) {
            allCleanUnique = false;
            break;
          }
          seenUpstream.add(v);
        }
        if (allCleanUnique) {
          inheritRecordIdCol = true;
        } else {
          usedOutCols.delete('record_id');
          const candidate = allocateIsolatedCol('source_record_id');
          colRemap.set('record_id', candidate);
          reverseRemap.set(candidate, 'record_id');
          renamedColumnsOverview[tableId] = { ...(renamedColumnsOverview[tableId] ?? {}), record_id: candidate };
          warnings.push(`表 "${tableId}" 原始输入中的 "record_id" 列包含空值或重复值，已隔离重命名为 "${candidate}" 并为每行确定性生成唯一规范主键 record_id`);
        }
      }
    }
    const colNames = rawColNames.map((c) => colRemap.get(c) ?? c);

    const colProfiles = new Map();
    for (const rawCol of rawColNames) {
      const col = colRemap.get(rawCol) ?? rawCol;
      if ((inheritRecordIdCol && col === 'record_id') || (hasCodedCorpus && CODED_STRING_PRESERVE_COLS.has(col))) {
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

    const seenRecordIds = new Set();
    let inheritedCount = 0;
    let generatedCount = 0;
    const tableRows = [];
    const colCoercionStats = Object.fromEntries(
      colNames.map((c) => [c, { inferred_type: colProfiles.get(c).inferred_type, coerced_cells: 0, failed_cells: 0 }]),
    );

    let cursor = 0;
    for (const item of group.items) {
      const startRow = cursor + 1;
      for (let i = 0; i < item.loaded.rows.length; i += 1) {
        const rawRow = item.loaded.rows[i];
        let recordId;
        if (inheritRecordIdCol && !isBlank(rawRow.record_id)) {
          recordId = String(rawRow.record_id).trim();
          inheritedCount += 1;
        } else {
          const base = `${item.index}:${item.sha256}:${item.sheet ?? 0}:${i + 1}`;
          recordId = `r_${crypto.createHash('sha256').update(base).digest('hex').slice(0, 16)}`;
          generatedCount += 1;
        }
        if (seenRecordIds.has(recordId)) cliFail(`规范主键 record_id 冲突：${recordId}`, 1);
        seenRecordIds.add(recordId);

        const cleanRow = {
          record_id: recordId,
          row_id: recordId,
          source_id: item.sourceId,
          source_file: item.absPath,
          source_group: item.sourceGroup,
          source_row: (item.loaded.header_row ?? 0) + i + 1,
        };
        const rawAudit = {};

        for (const [rawKey, rawVal] of Object.entries(rawRow)) {
          const rawCol = String(rawKey).trim();
          const col = colRemap.get(rawCol) ?? rawCol;
          if (inheritRecordIdCol && col === 'record_id') {
            cleanRow.record_id = recordId;
            continue;
          }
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

    const primaryKeySource = inheritedCount > 0 && generatedCount > 0
      ? 'mixed'
      : inheritedCount > 0
        ? 'inherited'
        : 'generated';

    const effectiveEntityKey = entityKey
      ? String(entityKey).split(',').map((s) => {
          const k = s.trim();
          return colRemap.get(k) ?? k;
        }).filter(Boolean).join(',')
      : null;
    const tableOriginCols = new Set();
    const tableUpstreamDerivedCols = new Set();
    for (const it of group.items) {
      if (it.isCodedCorpus && Array.isArray(it.loaded.upstream_derived_columns)) {
        for (const c of it.loaded.origin_columns ?? []) tableOriginCols.add(colRemap.get(c) ?? c);
        for (const c of it.loaded.upstream_derived_columns) tableUpstreamDerivedCols.add(colRemap.get(c) ?? c);
      } else {
        for (const c of it.loaded.columns ?? []) tableOriginCols.add(colRemap.get(c) ?? c);
      }
    }

    const deduped = applyDedupPolicy(tableRows, { entityKey: effectiveEntityKey, dedupPolicy, dropDuplicates });
    preparedTables.set(tableId, {
      tableId,
      observationUnit: group.observationUnit,
      primaryKeySource,
      outPath: tableOutPath,
      rows: deduped.rows,
      dedupSummary: deduped.summary,
      colRemap,
      columns: colNames.map((c) => ({
        name: c,
        ...(reverseRemap.has(c) ? { original_name: reverseRemap.get(c) } : {}),
        column_origin: tableOriginCols.has(c)
          ? 'origin'
          : (tableUpstreamDerivedCols.has(c) ? 'upstream_derived' : 'origin'),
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
      primary_key: 'record_id',
      primary_key_source: tbl.primaryKeySource,
      legacy_row_id_mirror: true,
      observation_unit: tbl.observationUnit,
      columns: tbl.columns,
    });
  }

  // Write dataset-manifest.json
  const manifest = {
    schema_version: '2.0',
    source_snapshot_sha256: sourceSnapshot,
    primary_key: 'record_id',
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
      const rf = active?.repairedFromMeta;
      return {
        source_id: s.sourceId,
        path: s.absPath,
        table_id: isSkippedCoverage(s.coverage) ? null : s.tableId,
        coverage: s.coverage,
        provenance: s.provenance ?? null,
        snapshot_sha256: active?.sha256 ?? null,
        row_count: active ? active.loaded.rows.length : 0,
        ...(rf
          ? {
              repaired_from: {
                path: toPosixRelative(manifestDir, rf.rawPath),
                sha256: rf.rawSha256,
                repaired_path: toPosixRelative(manifestDir, rf.workingPath),
                repaired_sha256: rf.workingSha256,
                script: toPosixRelative(manifestDir, rf.scriptPath),
                script_sha256: rf.scriptSha256,
                log: toPosixRelative(manifestDir, rf.logPath),
                log_sha256: rf.logSha256,
                summary: rf.summary,
              },
            }
          : {}),
      };
    }),
    tables: manifestTables,
    generated_at: new Date().toISOString(),
  };

  loadAndValidateSchema(MANIFEST_SCHEMA, manifest, 'dataset-manifest');
  writeJson(manifestPath, manifest);

  // Register ALL sources + blind spots + stamp atomically via planners-fact-check (source-index/4.0.0)!
  const indexDir = path.dirname(indexPath);
  fs.mkdirSync(indexDir, { recursive: true });
  const cwd = safeRealpath(process.cwd());

  const canonicalizePath = (p) => {
    const abs = path.resolve(p);
    if (fs.existsSync(abs)) return safeRealpath(abs);
    const parent = path.dirname(abs);
    if (parent === abs) return abs;
    return path.join(canonicalizePath(parent), path.basename(abs));
  };
  const isFsRoot = (dir) => path.dirname(dir) === dir;
  const commonAncestor = (dirs) => {
    if (!dirs.length) return null;
    let cur = dirs[0];
    for (let i = 1; i < dirs.length; i += 1) {
      const target = dirs[i];
      while (true) {
        const rel = path.relative(cur, target);
        if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) break;
        const parent = path.dirname(cur);
        if (parent === cur) return cur;
        cur = parent;
      }
    }
    return cur;
  };

  const canonIndexDir = canonicalizePath(indexDir);
  const inputRelDirs = [];
  for (const s of specs) {
    const active = loadedActive.find((a) => a.sourceId === s.sourceId);
    const rf = active?.repairedFromMeta ?? null;
    inputRelDirs.push(path.dirname(canonicalizePath(rf ? rf.rawPath : s.absPath)));
    if (rf) {
      inputRelDirs.push(
        path.dirname(canonicalizePath(rf.workingPath)),
        path.dirname(canonicalizePath(rf.scriptPath)),
        path.dirname(canonicalizePath(rf.logPath)),
      );
    }
  }
  const commonWithIdx = commonAncestor([canonIndexDir, ...inputRelDirs]);
  const commonInputsOnly = commonAncestor(inputRelDirs);
  const sourceRootAbs = (commonWithIdx && !isFsRoot(commonWithIdx))
    ? commonWithIdx
    : (commonInputsOnly && !isFsRoot(commonInputsOnly))
      ? commonInputsOnly
      : cwd;
  const sourceRoot = toPosixRelative(indexDir, sourceRootAbs);

  const batchItems = specs.map((s) => {
    const skipped = isSkippedCoverage(s.coverage);
    const active = loadedActive.find((a) => a.sourceId === s.sourceId);
    const rf = active?.repairedFromMeta ?? null;
    const originAbs = rf ? rf.rawPath : s.absPath;
    const originRel = toPosixRelative(sourceRootAbs, originAbs);
    const coverage = {
      status: s.coverage,
      read_scope: s.readScope ?? null,
      reason: s.reason ?? null,
      impact_if_incomplete: s.impact ?? null,
    };
    const baseMeta = {
      kind: s.kind,
      ...(s.role ? { role: s.role } : {}),
      ...(s.url ? { url: s.url } : {}),
      ...(s.acquisition ? { acquisition: s.acquisition } : {}),
      analysis_unit: s.observationUnit,
      conflicts: [],
      notes: s.notes ?? '',
    };
    const blindSpot = s.gapScope && s.reason && s.impact
      ? {
          source_id: s.sourceId,
          gap_scope: s.gapScope,
          reason: s.reason,
          impact: s.impact,
        }
      : null;

    if (skipped) {
      return {
        source_id: s.sourceId,
        origin: { path: originRel },
        ...(s.provenance ? { provenance: s.provenance } : {}),
        coverage,
        audit_layer: {
          mode: 'source_file',
          path: null,
        },
        meta: baseMeta,
        ...(blindSpot ? { blind_spot: blindSpot } : {}),
      };
    }

    const range = rowRangesBySourceId.get(s.sourceId);
    const tableOut = tablePathBySourceId.get(s.sourceId);
    const anchors = [
      {
        kind: 'normalized-rows',
        value: `${range.start}-${range.end}`,
        note: `本输入在规范化表 ${s.tableId} 中的行区间`,
      },
      ...(rf ? buildRepairedAnchors(rf, sourceRootAbs) : []),
    ];
    return {
      source_id: s.sourceId,
      origin: { path: originRel },
      ...(s.provenance ? { provenance: s.provenance } : {}),
      coverage,
      audit_layer: {
        mode: 'normalized_table',
        path: toPosixRelative(indexDir, tableOut),
        method: rf
          ? formatRepairedAuditMethod('planners-quanti-box/quanti-normalize', rf.summary)
          : 'planners-quanti-box/quanti-normalize',
        snapshot_sha256: rf ? rf.workingSha256 : sourceSnapshot,
        ...(rf ? { artifacts: buildRepairedAuditArtifacts(rf, indexDir) } : {}),
      },
      meta: {
        ...baseMeta,
        counts: { rows: range.rows },
        anchors,
        ...(rf ? { repaired_from: buildRepairedMeta(rf, sourceRootAbs) } : {}),
      },
      ...(blindSpot ? { blind_spot: blindSpot } : {}),
    };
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
    const relDatasetPath = toPosix(path.relative(manifestDir, qualiBundle.codedCorpusPath));
    qualiHandoffReceipt = {
      source_id: importParsed.source_id,
      manifest_path: toPosix(path.relative(manifestDir, qualiBundle.manifestPath)),
      analysis_dataset_path: relDatasetPath,
      coded_corpus_path: relDatasetPath,
      dataset_format: qualiBundle.datasetFormat,
      provenance: importParsed.provenance,
      inherited_blind_spots: importParsed.inherited_blind_spots,
    };
    // Ensure imported dataset batch item strictly reflects imported provenance (normalized_table uses source | unverified_summary)
    const codedBatchItem = batchItems.find((b) => b.source_id === qualiDatasetSourceId);
    if (codedBatchItem) {
      codedBatchItem.provenance = importParsed.provenance === 'unverified_summary' ? 'unverified_summary' : 'source';
    }
    manifest.quali_handoff = qualiHandoffReceipt;
    loadAndValidateSchema(MANIFEST_SCHEMA, manifest, 'dataset-manifest');
    writeJson(manifestPath, manifest);
  }

  const hasGlobalBlindSpots = globalBlindSpots.length > 0;
  await runFactCheck(
    ['ledger', 'register', indexPath, '--json-stdin', ...(hasGlobalBlindSpots ? [] : ['--stamp', '--strict-files'])],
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
    await runFactCheck(['ledger', 'validate', indexPath, '--stamp', '--strict-files']);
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
