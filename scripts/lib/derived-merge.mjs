/**
 * planners-quanti-box compute 瘦衍生列回写、确定性左连接合并与富化底表验真深模块（零外部依赖）。
 *
 * 公共深模块门面（仅暴露 3 个高层编排函数）：
 * - `prepareDerivedWritebackContext`: 执行前预检输出路径/基表并安全清理过期目标快照；
 * - `finalizeDerivedWriteback`: 执行后解析 QUANTI_DERIVED_OUT、左连接合并、派生 exploratory_columns；
 * - `verifyEnrichedDatasetTrace`: 独立验真富化快照路径安全、哈希、基表绑定、行/列完整性与防删列守卫。
 *
 * 核心不变量：
 * 1. 绝不改动不可变 normalize 基表与 dataset-manifest.json 哈希；
 * 2. realpathSync 守卫阻断 --out-dataset 覆写输入/基表/元数据或逃逸 --run-dir；
 * 3. 阻断重复 record_id、未知 record_id、非有限数（NaN/Infinity）及覆盖不可变原始/系统列；
 * 4. 上游非原始派生列同名冲突默认阻断，显式 --conflict-prefix 时一致加前缀避让；
 * 5. 失败/降级的 classification-audit.json 或 plan.json.exploratory_columns 自动派生 exploratory_columns 且验真阶段禁止静默删列。
 */
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { evaluateClassificationAuditFile } from './classification-audit.mjs';
import { cliFail } from './cli-args.mjs';
import {
  findNonFiniteValues,
  isSubpath,
  loadJsonlRowsStrict,
  readJsonlRows,
  resolveCanonicalPath,
  toPosix,
} from './io-utils.mjs';
import { sha256, sha256File } from './json-hash.mjs';

const IMMUTABLE_SYSTEM_COLUMNS = new Set([
  'record_id',
  'row_id',
  'source_id',
  'source_file',
  'source_group',
  'source_row',
  'duplicate_entity',
  'canonical_sample',
  '_raw',
  'dataset_id',
  'locator',
  'actor_identity',
  'identity_status',
  'evidence_role',
  'parent_id',
  'thread_id',
  'text',
  'context',
  'raw_meta',
]);

const FORBIDDEN_PROPERTY_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const KNOWN_UPSTREAM_DERIVED_EXACT = new Set([
  'primary_code',
  'codes',
  'code_count',
  'code',
  'is_noise',
  'noise_reason',
  'prepack_unit_id',
  'prepack_cluster_id',
]);

function resolveOutDatasetPath(absRunDir, outDatasetOpt) {
  if (!outDatasetOpt) return path.join(absRunDir, 'enriched-dataset.jsonl');
  if (path.isAbsolute(outDatasetOpt)) return path.resolve(outDatasetOpt);
  return path.resolve(absRunDir, outDatasetOpt);
}

function cleanStaleOutDatasetTarget(absRunDir, preResolvedOutDataset, forbiddenPaths) {
  if (preResolvedOutDataset) {
    if (fs.existsSync(preResolvedOutDataset.absPath)) {
      fs.rmSync(preResolvedOutDataset.absPath, { force: true });
    }
    return;
  }
  const defaultPath = resolveOutDatasetPath(absRunDir, null);
  let lst;
  try {
    lst = fs.lstatSync(defaultPath);
  } catch {
    return;
  }
  if (lst.isDirectory()) return;
  const absDefault = path.resolve(defaultPath);
  const canonDefault = resolveCanonicalPath(absDefault);
  const canonRunDir = resolveCanonicalPath(absRunDir);
  if (forbiddenPaths.has(absDefault) || forbiddenPaths.has(canonDefault)) return;
  if (!isSubpath(absDefault, path.resolve(absRunDir)) || !isSubpath(canonDefault, canonRunDir)) return;
  fs.rmSync(absDefault, { force: true });
}

function readManifestIfPresent(absRunDir) {
  const manifestPath = path.join(absRunDir, 'dataset-manifest.json');
  if (!fs.existsSync(manifestPath) || !fs.statSync(manifestPath).isFile()) {
    return { path: manifestPath, exists: false, doc: null };
  }
  try {
    const doc = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return { path: manifestPath, exists: true, doc };
  } catch (err) {
    cliFail(`dataset-manifest.json 不是合法 JSON：${err.message}`, 1);
  }
}

function readPlanExploratoryColumns(absRunDir) {
  const planPath = path.join(path.resolve(absRunDir), 'plan.json');
  if (!fs.existsSync(planPath) || !fs.statSync(planPath).isFile()) return [];
  try {
    const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
    if (!Array.isArray(plan?.exploratory_columns)) return [];
    return plan.exploratory_columns
      .filter((c) => typeof c === 'string' && c.trim() !== '')
      .map((c) => c.trim());
  } catch {
    return [];
  }
}

function collectForbiddenComputePaths(absRunDir, { absOut, absScript, manifest }) {
  const forbidden = new Set();
  const add = (p) => {
    if (!p || typeof p !== 'string') return;
    const abs = path.isAbsolute(p) ? path.resolve(p) : path.resolve(absRunDir, p);
    forbidden.add(abs);
    forbidden.add(resolveCanonicalPath(abs));
  };

  add(absRunDir);
  add(absOut);
  add(absScript);
  for (const metaFile of [
    'dataset-manifest.json',
    'data-profile.json',
    'plan.json',
    'source-index.json',
    'report-spec.json',
    'classification-audit.json',
    'verified-analysis.json',
  ]) {
    add(path.join(absRunDir, metaFile));
  }

  if (manifest && typeof manifest === 'object') {
    for (const tbl of manifest.tables ?? []) {
      if (tbl?.path) add(tbl.path);
    }
    for (const inp of manifest.inputs ?? []) {
      if (inp?.path) add(inp.path);
      if (inp?.repaired_from && typeof inp.repaired_from === 'object') {
        add(inp.repaired_from.path);
        add(inp.repaired_from.repaired_path);
        add(inp.repaired_from.script);
        add(inp.repaired_from.log);
      }
    }
    if (manifest.quali_handoff && typeof manifest.quali_handoff === 'object') {
      add(manifest.quali_handoff.manifest_path);
      add(manifest.quali_handoff.analysis_dataset_path);
      add(manifest.quali_handoff.coded_corpus_path);
    }
  }
  return forbidden;
}

function assertSafeOutDatasetPath(absOutDataset, absRunDir, forbiddenPaths) {
  const absTarget = path.resolve(absOutDataset);
  const canonTarget = resolveCanonicalPath(absTarget);

  if (forbiddenPaths.has(absTarget) || forbiddenPaths.has(canonTarget)) {
    cliFail(
      `拒绝原地覆写不可变输入/基表/元数据文件（${absTarget}）；--out-dataset 必须写入独立的新富化快照文件`,
      1,
    );
  }

  if (fs.existsSync(absTarget) && fs.statSync(absTarget).isDirectory()) {
    cliFail(`--out-dataset 必须是输出文件路径而非目录：${absTarget}`, 1);
  }

  const canonRunDir = resolveCanonicalPath(absRunDir);
  if (!isSubpath(absTarget, path.resolve(absRunDir)) || !isSubpath(canonTarget, canonRunDir)) {
    cliFail(
      `--out-dataset 路径越界（必须位于 --run-dir 目录内，禁止路径穿越或软链逃逸）：${absTarget}`,
      1,
    );
  }

  return {
    absPath: absTarget,
    canonicalPath: canonTarget,
    relPosixPath: toPosix(path.relative(canonRunDir, canonTarget)),
  };
}

function resolveBaseTableFromManifest(absRunDir, manifest, baseTableOpt) {
  if (!manifest || !Array.isArray(manifest.tables) || manifest.tables.length === 0) {
    cliFail('行级衍生列合并需要 run-dir 内存在包含有效 tables[] 的 dataset-manifest.json（请先运行 quanti.mjs normalize）', 1);
  }

  let tableMeta = null;
  if (baseTableOpt) {
    tableMeta = manifest.tables.find((t) => t?.table_id === baseTableOpt) ?? null;
    if (!tableMeta) {
      const avail = manifest.tables.map((t) => t.table_id).join(', ');
      cliFail(`--base-table "${baseTableOpt}" 在 dataset-manifest.json 中不存在（可用表：${avail}）`, 1);
    }
  } else if (manifest.tables.length === 1) {
    tableMeta = manifest.tables[0];
  } else {
    const avail = manifest.tables.map((t) => t.table_id).join(', ');
    cliFail(`当前 dataset-manifest.json 包含多张规范化表（${avail}），写出衍生列时必须显式指定 --base-table <table_id>`, 1);
  }

  const absTablePath = path.resolve(absRunDir, tableMeta.path);
  const canonRunDir = resolveCanonicalPath(absRunDir);
  const canonTablePath = resolveCanonicalPath(absTablePath);
  if (!isSubpath(absTablePath, path.resolve(absRunDir)) || !isSubpath(canonTablePath, canonRunDir)) {
    cliFail(`基表路径越界（必须位于 --run-dir 内）：${tableMeta.path}`, 1);
  }
  if (!fs.existsSync(absTablePath) || !fs.statSync(absTablePath).isFile()) {
    cliFail(`找不到基表文件：${absTablePath}`, 1);
  }

  const diskSha = sha256File(absTablePath);
  if (diskSha !== tableMeta.sha256) {
    cliFail(
      `基表 "${tableMeta.table_id}" (${tableMeta.path}) 磁盘 SHA-256 (${diskSha}) 与 dataset-manifest.json (${tableMeta.sha256}) 不一致；基表可能已被改动，拒绝合并`,
      1,
    );
  }

  return {
    tableMeta,
    absTablePath,
    canonicalTablePath: canonTablePath,
    diskSha,
  };
}

function parseDerivedSidecar(sidecarPath) {
  const rawEntries = loadJsonlRowsStrict(sidecarPath, 'QUANTI_DERIVED_OUT');
  const dataRows = [];
  const metaExploratory = [];

  for (const { lineNumber, value } of rawEntries) {
    const keys = Object.keys(value);
    if (
      keys.length === 1
      && keys[0] === '__meta__'
      && value.__meta__
      && typeof value.__meta__ === 'object'
      && !Array.isArray(value.__meta__)
    ) {
      if (value.__meta__.exploratory_columns !== undefined) {
        if (!Array.isArray(value.__meta__.exploratory_columns)) {
          cliFail(`QUANTI_DERIVED_OUT 第 ${lineNumber} 行 __meta__.exploratory_columns 必须是字符串数组`, 1);
        }
        for (const col of value.__meta__.exploratory_columns) {
          if (typeof col !== 'string' || !col.trim()) {
            cliFail(`QUANTI_DERIVED_OUT 第 ${lineNumber} 行 __meta__.exploratory_columns 包含非法列名`, 1);
          }
          metaExploratory.push(col);
        }
      }
      continue;
    }

    const nonFinite = findNonFiniteValues(value, `QUANTI_DERIVED_OUT:${lineNumber}`);
    if (nonFinite.length > 0) {
      cliFail(`衍生列 JSONL 存在非有限数（禁止 NaN/Infinity）：${nonFinite.join('；')}`, 1);
    }
    dataRows.push({ lineNumber, value });
  }

  return { rows: dataRows, metaExploratory };
}

function classifyBaseTableColumns(baseRows, tableMeta) {
  const allBaseCols = new Set();
  for (const row of baseRows) {
    for (const k of Object.keys(row)) allBaseCols.add(k);
  }

  const metaByName = new Map();
  for (const c of tableMeta?.columns ?? []) {
    if (c && typeof c.name === 'string') metaByName.set(c.name, c);
  }

  const immutableOriginCols = new Set();
  const upstreamDerivedCols = new Set();

  for (const col of allBaseCols) {
    if (IMMUTABLE_SYSTEM_COLUMNS.has(col)) {
      immutableOriginCols.add(col);
      continue;
    }
    const meta = metaByName.get(col);
    if (meta?.column_origin === 'upstream_derived' || meta?.upstream_derived === true) {
      upstreamDerivedCols.add(col);
      continue;
    }
    if (meta?.column_origin === 'origin') {
      immutableOriginCols.add(col);
      continue;
    }
    if (KNOWN_UPSTREAM_DERIVED_EXACT.has(col) || col.startsWith('code__')) {
      upstreamDerivedCols.add(col);
      continue;
    }
    immutableOriginCols.add(col);
  }

  return { allBaseCols, immutableOriginCols, upstreamDerivedCols };
}

function valueMatchesLabelSet(val, labelSet) {
  if (!labelSet || labelSet.size === 0) return false;
  if (typeof val === 'string') return labelSet.has(val.trim());
  if (Array.isArray(val)) return val.some((item) => typeof item === 'string' && labelSet.has(item.trim()));
  return false;
}

function detectAuditMatchedDerivedColumns(derivedColumns, mergedRows, auditInfo) {
  if (!auditInfo?.exists || !auditInfo.downgraded || derivedColumns.length === 0) return [];
  const strongMatches = [];
  const labelMatches = [];

  for (const col of derivedColumns) {
    let hitRow = false;
    let hitLabel = false;
    for (const row of mergedRows) {
      const val = row[col];
      if (val === null || val === undefined) continue;
      const rid = typeof row.record_id === 'string' ? row.record_id : (typeof row.row_id === 'string' ? row.row_id : null);
      if (rid && auditInfo.rowLabels.has(rid) && valueMatchesLabelSet(val, auditInfo.rowLabels.get(rid))) {
        hitRow = true;
        break;
      }
      if (!hitLabel && valueMatchesLabelSet(val, auditInfo.labels)) {
        hitLabel = true;
      }
    }
    if (hitRow) strongMatches.push(col);
    else if (hitLabel) labelMatches.push(col);
  }

  return strongMatches.length > 0 ? strongMatches : labelMatches;
}

function deriveExploratoryColumns({
  derivedColumns,
  mergedRows,
  explicitExploratory = [],
  planExploratory = [],
  auditInfo,
  columnRenameMap = new Map(),
}) {
  const derivedSet = new Set(derivedColumns);
  const exploratorySet = new Set();

  for (const rawCol of explicitExploratory) {
    const mapped = columnRenameMap.get(rawCol) ?? rawCol;
    if (!derivedSet.has(mapped)) {
      cliFail(`exploratory_columns 引用了本轮未产出的衍生列名："${rawCol}"`, 1);
    }
    exploratorySet.add(mapped);
  }

  for (const planCol of planExploratory) {
    const mapped = columnRenameMap.get(planCol) ?? planCol;
    if (derivedSet.has(mapped)) {
      exploratorySet.add(mapped);
    }
  }

  if (auditInfo?.exists && auditInfo.downgraded && derivedColumns.length > 0) {
    const auditMatched = detectAuditMatchedDerivedColumns(derivedColumns, mergedRows, auditInfo);
    const auditRequired = auditMatched.length > 0 ? auditMatched : derivedColumns;
    for (const c of auditRequired) exploratorySet.add(c);
  }

  return derivedColumns.filter((c) => exploratorySet.has(c));
}

function mergeDerivedOntoBaseTable({
  baseRows,
  tableMeta,
  derivedEntries,
  conflictPrefix = null,
}) {
  if (!Array.isArray(baseRows) || baseRows.length === 0) {
    cliFail('基表不含任何观测记录，无法执行衍生列左连接合并', 1);
  }

  const baseRecordIds = [];
  const baseRecordIdSet = new Set();
  for (let i = 0; i < baseRows.length; i += 1) {
    const row = baseRows[i];
    const rid = typeof row.record_id === 'string' && row.record_id.trim()
      ? row.record_id
      : (typeof row.row_id === 'string' && row.row_id.trim() ? row.row_id : null);
    if (!rid) {
      cliFail(`基表第 ${i + 1} 行缺少非空 record_id`, 1);
    }
    if (baseRecordIdSet.has(rid)) {
      cliFail(`基表存在重复 record_id：${rid}`, 1);
    }
    baseRecordIdSet.add(rid);
    baseRecordIds.push(rid);
  }

  const { allBaseCols, immutableOriginCols, upstreamDerivedCols } = classifyBaseTableColumns(baseRows, tableMeta);

  const derivedByRecordId = new Map();
  const rawDerivedCols = [];
  const rawDerivedColSet = new Set();

  for (const { lineNumber, value: dRow } of derivedEntries) {
    if (typeof dRow.record_id !== 'string' || dRow.record_id.trim() === '' || dRow.record_id !== dRow.record_id.trim()) {
      cliFail(`QUANTI_DERIVED_OUT 第 ${lineNumber} 行缺少合法非空字符串 record_id`, 1);
    }
    const rid = dRow.record_id;
    if (derivedByRecordId.has(rid)) {
      cliFail(`QUANTI_DERIVED_OUT 存在重复 record_id："${rid}"（第 ${lineNumber} 行）`, 1);
    }
    if (!baseRecordIdSet.has(rid)) {
      cliFail(`QUANTI_DERIVED_OUT 第 ${lineNumber} 行的 record_id "${rid}" 不存在于基表 "${tableMeta.table_id}" 中`, 1);
    }

    for (const [k, v] of Object.entries(dRow)) {
      if (k === 'record_id') continue;
      if (!k.trim() || k !== k.trim() || FORBIDDEN_PROPERTY_KEYS.has(k)) {
        cliFail(`QUANTI_DERIVED_OUT 第 ${lineNumber} 行包含非法衍生列名：${JSON.stringify(k)}`, 1);
      }
      if (v === undefined) continue;
      if (IMMUTABLE_SYSTEM_COLUMNS.has(k) || immutableOriginCols.has(k)) {
        cliFail(
          `衍生列 "${k}" 企图覆盖不可变原始列或系统保留列（禁止静默覆盖，即使传入 --conflict-prefix 也不允许；请改用独立新列名）`,
          1,
        );
      }
      if (!rawDerivedColSet.has(k)) {
        rawDerivedColSet.add(k);
        rawDerivedCols.push(k);
      }
    }
    derivedByRecordId.set(rid, dRow);
  }

  if (rawDerivedCols.length === 0) {
    cliFail('QUANTI_DERIVED_OUT 未包含任何本轮新增衍生列（除 record_id 外至少需提供 1 个衍生列）', 1);
  }

  // Resolve target column names consistently across ALL rows
  const columnRenameMap = new Map();
  const targetDerivedCols = [];
  const targetDerivedColSet = new Set();

  for (const rawCol of rawDerivedCols) {
    let targetCol = rawCol;
    if (upstreamDerivedCols.has(rawCol)) {
      if (!conflictPrefix) {
        cliFail(
          `衍生列 "${rawCol}" 与上游非原始派生列重名冲突（禁止静默覆盖上游列）；请改用独立新列名或显式传入 --conflict-prefix <前缀>`,
          1,
        );
      }
      targetCol = `${conflictPrefix}${rawCol}`;
      if (FORBIDDEN_PROPERTY_KEYS.has(targetCol) || IMMUTABLE_SYSTEM_COLUMNS.has(targetCol) || immutableOriginCols.has(targetCol)) {
        cliFail(`--conflict-prefix 生成的目标列名 "${targetCol}" 与不可变原始列或系统列重名`, 1);
      }
      if (allBaseCols.has(targetCol)) {
        cliFail(`--conflict-prefix 生成的目标列名 "${targetCol}" 仍与基表既有列重名，请更换前缀`, 1);
      }
    }
    if (targetDerivedColSet.has(targetCol)) {
      cliFail(`衍生列目标名冲突（重命名后出现重复列名 "${targetCol}"）`, 1);
    }
    targetDerivedColSet.add(targetCol);
    targetDerivedCols.push(targetCol);
    columnRenameMap.set(rawCol, targetCol);
  }

  // Deterministic left join preserving 100% of base rows, exact row order, and untouched base fields
  const mergedRows = [];
  for (let i = 0; i < baseRows.length; i += 1) {
    const baseRow = baseRows[i];
    const rid = baseRecordIds[i];
    const outRow = {};
    for (const [k, v] of Object.entries(baseRow)) {
      outRow[k] = structuredClone(v);
    }
    const dRow = derivedByRecordId.get(rid) ?? null;
    for (let c = 0; c < rawDerivedCols.length; c += 1) {
      const rawCol = rawDerivedCols[c];
      const targetCol = targetDerivedCols[c];
      if (dRow && Object.prototype.hasOwnProperty.call(dRow, rawCol) && dRow[rawCol] !== undefined) {
        outRow[targetCol] = structuredClone(dRow[rawCol]);
      } else {
        outRow[targetCol] = null;
      }
    }
    mergedRows.push(outRow);
  }

  const content = `${mergedRows.map((r) => JSON.stringify(r)).join('\n')}\n`;
  const contentSha = sha256(Buffer.from(content, 'utf8'));

  return {
    mergedRows,
    content,
    sha256: contentSha,
    rowCount: mergedRows.length,
    derivedColumns: targetDerivedCols,
    columnRenameMap,
  };
}

/**
 * Facade 1: 预检 compute 衍生列回写参数与受保护路径，并在执行脚本前安全清理过期目标快照。
 */
export function prepareDerivedWritebackContext({
  absRunDir,
  absOut,
  absScript,
  outDatasetOpt = null,
  baseTableOpt = null,
  conflictPrefixOpt = null,
}) {
  if (conflictPrefixOpt !== null && !conflictPrefixOpt.trim()) {
    cliFail('--conflict-prefix 不能为空字符串');
  }
  if (conflictPrefixOpt !== null && conflictPrefixOpt !== conflictPrefixOpt.trim()) {
    cliFail('--conflict-prefix 不能包含首尾空白字符');
  }

  const manifestInfo = readManifestIfPresent(absRunDir);
  const forbiddenPaths = collectForbiddenComputePaths(absRunDir, {
    absOut,
    absScript,
    manifest: manifestInfo.doc,
  });

  // Pre-validate explicit --out-dataset / --base-table BEFORE deleting any stale file or executing script
  let preResolvedOutDataset = null;
  let preResolvedBaseTable = null;
  if (outDatasetOpt !== null) {
    const candidateOutDataset = resolveOutDatasetPath(absRunDir, outDatasetOpt);
    preResolvedOutDataset = assertSafeOutDatasetPath(candidateOutDataset, absRunDir, forbiddenPaths);
    preResolvedBaseTable = resolveBaseTableFromManifest(absRunDir, manifestInfo.doc, baseTableOpt);
  } else if (baseTableOpt !== null) {
    preResolvedBaseTable = resolveBaseTableFromManifest(absRunDir, manifestInfo.doc, baseTableOpt);
  }

  cleanStaleOutDatasetTarget(absRunDir, preResolvedOutDataset, forbiddenPaths);

  return {
    absRunDir,
    outDatasetOpt,
    baseTableOpt,
    conflictPrefixOpt,
    manifestInfo,
    forbiddenPaths,
    preResolvedOutDataset,
    preResolvedBaseTable,
  };
}

/**
 * Facade 2: 解析脚本写出的 QUANTI_DERIVED_OUT、执行确定性左连接合并并生成 enriched_dataset 轨迹对象。
 */
export function finalizeDerivedWriteback(context, { derivedSidecarPath, emittedExploratory = null }) {
  const {
    absRunDir,
    outDatasetOpt,
    baseTableOpt,
    conflictPrefixOpt,
    manifestInfo,
    forbiddenPaths,
    preResolvedOutDataset,
    preResolvedBaseTable,
  } = context;

  const sidecarExists = fs.existsSync(derivedSidecarPath) && fs.statSync(derivedSidecarPath).isFile();
  const sidecarRaw = sidecarExists ? fs.readFileSync(derivedSidecarPath, 'utf8') : '';
  const sidecarHasContent = sidecarRaw.trim().length > 0;

  if (outDatasetOpt !== null && !sidecarHasContent) {
    cliFail(
      '显式指定了 --out-dataset，但计算脚本未向 QUANTI_DERIVED_OUT 写出任何有效衍生列 JSONL 记录',
      1,
    );
  }
  if (!sidecarHasContent) {
    return { enrichedWrite: null, enrichedTrace: null };
  }

  const targetOutDataset = preResolvedOutDataset
    ?? assertSafeOutDatasetPath(resolveOutDatasetPath(absRunDir, null), absRunDir, forbiddenPaths);
  const baseTable = preResolvedBaseTable
    ?? resolveBaseTableFromManifest(absRunDir, manifestInfo.doc, baseTableOpt);

  const baseRows = loadJsonlRowsStrict(baseTable.absTablePath, `基表 ${baseTable.tableMeta.table_id}`).map((r) => r.value);
  const parsedSidecar = parseDerivedSidecar(derivedSidecarPath);
  if (parsedSidecar.rows.length === 0) {
    cliFail('QUANTI_DERIVED_OUT 不含任何衍生数据行（仅含空行或元信息头）', 1);
  }

  const merged = mergeDerivedOntoBaseTable({
    baseRows,
    tableMeta: baseTable.tableMeta,
    derivedEntries: parsedSidecar.rows,
    conflictPrefix: conflictPrefixOpt,
  });

  const explicitExploratory = [...parsedSidecar.metaExploratory];
  if (Array.isArray(emittedExploratory)) {
    for (const c of emittedExploratory) {
      if (typeof c !== 'string' || !c.trim()) {
        cliFail('脚本输出中的 exploratory_columns 必须仅包含非空字符串列名', 1);
      }
      explicitExploratory.push(c);
    }
  }

  const auditInfo = evaluateClassificationAuditFile(absRunDir);
  const planExploratory = readPlanExploratoryColumns(absRunDir);
  const exploratoryColumns = deriveExploratoryColumns({
    derivedColumns: merged.derivedColumns,
    mergedRows: merged.mergedRows,
    explicitExploratory,
    planExploratory,
    auditInfo,
    columnRenameMap: merged.columnRenameMap,
  });

  return {
    enrichedWrite: {
      absPath: targetOutDataset.absPath,
      content: merged.content,
    },
    enrichedTrace: {
      path: targetOutDataset.relPosixPath,
      sha256: merged.sha256,
      row_count: merged.rowCount,
      base_table_id: baseTable.tableMeta.table_id,
      base_table_sha256: baseTable.diskSha,
      derived_columns: merged.derivedColumns,
      exploratory_columns: exploratoryColumns,
    },
  };
}

/**
 * Facade 3: 验真 computation_trace.enriched_dataset 路径安全、盘面 SHA-256、基表绑定、行/列零篡改与防删列不变量。
 */
export function verifyEnrichedDatasetTrace(absRunDir, ed, record) {
  if (!ed || typeof ed !== 'object') return;

  const relPath = ed.path;
  if (typeof relPath !== 'string' || !relPath.trim() || path.isAbsolute(relPath)) {
    record(
      'enriched_dataset_path_traversal',
      false,
      `computation_trace.enriched_dataset.path 必须是 run-dir 内相对路径，禁止绝对路径或空路径：${JSON.stringify(relPath)}`,
    );
    return;
  }

  const absEnriched = path.resolve(absRunDir, relPath);
  const canonRunDir = resolveCanonicalPath(absRunDir);
  if (!isSubpath(absEnriched, path.resolve(absRunDir))) {
    record(
      'enriched_dataset_path_traversal',
      false,
      `computation_trace.enriched_dataset.path 越界逃逸 run-dir：${relPath}`,
    );
    return;
  }

  const canonEnriched = resolveCanonicalPath(absEnriched);
  if (!isSubpath(canonEnriched, canonRunDir)) {
    record(
      'enriched_dataset_path_traversal',
      false,
      `computation_trace.enriched_dataset.path 经软链解析后逃逸 run-dir：${relPath}`,
    );
    return;
  }

  if (!fs.existsSync(absEnriched) || !fs.statSync(absEnriched).isFile()) {
    record(
      'enriched_dataset_missing',
      false,
      `找不到富化底表快照文件：${relPath}`,
    );
    return;
  }

  record('enriched_dataset_path_safe', true, `enriched_dataset path verified inside run-dir (${relPath})`);

  const actualEnrichedSha = sha256File(absEnriched);
  record(
    'enriched_dataset_hash_mismatch',
    actualEnrichedSha === ed.sha256,
    actualEnrichedSha === ed.sha256
      ? 'enriched_dataset.sha256 verified'
      : `富化底表快照 ${relPath} 在 compute 后已被篡改或截断（期望 ${ed.sha256}，磁盘 ${actualEnrichedSha}）`,
  );

  // Verify base table binding against dataset-manifest.json
  const manifestPath = path.join(absRunDir, 'dataset-manifest.json');
  if (!fs.existsSync(manifestPath) || !fs.statSync(manifestPath).isFile()) {
    record(
      'enriched_dataset_manifest_missing',
      false,
      'computation_trace.enriched_dataset 存在，但 run-dir 缺少 dataset-manifest.json',
    );
    return;
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    record('enriched_dataset_manifest_invalid', false, `dataset-manifest.json 解析失败：${err.message}`);
    return;
  }

  const baseTable = (manifest.tables ?? []).find((t) => t?.table_id === ed.base_table_id) ?? null;
  if (!baseTable) {
    record(
      'enriched_dataset_base_table_missing',
      false,
      `dataset-manifest.json 中找不到基表 base_table_id="${ed.base_table_id}"`,
    );
    return;
  }

  const absBase = path.resolve(absRunDir, baseTable.path);
  const canonBase = resolveCanonicalPath(absBase);
  if (canonBase === canonEnriched) {
    record(
      'enriched_dataset_overwrites_base',
      false,
      `enriched_dataset (${relPath}) 与不可变基表 (${baseTable.path}) 指向同一物理文件`,
    );
  }

  if (!isSubpath(absBase, path.resolve(absRunDir)) || !isSubpath(canonBase, canonRunDir)) {
    record('enriched_dataset_base_table_path_traversal', false, `基表路径越界：${baseTable.path}`);
    return;
  }
  if (!fs.existsSync(absBase) || !fs.statSync(absBase).isFile()) {
    record('enriched_dataset_base_table_missing', false, `基表文件不存在：${baseTable.path}`);
    return;
  }
  const baseDiskSha = sha256File(absBase);
  const baseHashOk = baseTable.sha256 === ed.base_table_sha256 && baseDiskSha === ed.base_table_sha256;
  record(
    'enriched_dataset_base_table_hash_mismatch',
    baseHashOk,
    baseHashOk
      ? 'enriched_dataset.base_table_sha256 verified'
      : `基表 "${ed.base_table_id}" 哈希已漂移（trace=${ed.base_table_sha256}，manifest=${baseTable.sha256}，磁盘=${baseDiskSha}）`,
  );

  // Strict row-level parity verification between enriched-dataset.jsonl and base table
  const parsedEnriched = readJsonlRows(absEnriched, relPath, { checkNonFinite: true });
  if (!parsedEnriched.ok) {
    record('enriched_dataset_invalid_jsonl', false, parsedEnriched.error);
    return;
  }
  const parsedBase = readJsonlRows(absBase, baseTable.path, { checkNonFinite: true });
  if (!parsedBase.ok) {
    record('enriched_dataset_base_invalid_jsonl', false, parsedBase.error);
    return;
  }

  const enrichedRows = parsedEnriched.rows.map((r) => r.value);
  const baseRows = parsedBase.rows.map((r) => r.value);

  const rowCountOk = enrichedRows.length === ed.row_count && enrichedRows.length === baseRows.length;
  record(
    'enriched_dataset_row_count_mismatch',
    rowCountOk,
    rowCountOk
      ? `enriched_dataset row_count verified (${enrichedRows.length})`
      : `富化底表行数不一致（trace=${ed.row_count}，富化表磁盘=${enrichedRows.length}，基表=${baseRows.length}）`,
  );

  const baseIds = baseRows.map((r) => (typeof r.record_id === 'string' ? r.record_id : r.row_id));
  const enrichedIds = enrichedRows.map((r) => (typeof r.record_id === 'string' ? r.record_id : r.row_id));
  const uniqueEnrichedIds = new Set(enrichedIds.filter((id) => typeof id === 'string' && id.trim() !== ''));
  const recordIdsMatch = enrichedIds.length === baseIds.length
    && uniqueEnrichedIds.size === baseIds.length
    && baseIds.every((id, i) => enrichedIds[i] === id);
  record(
    'enriched_dataset_record_id_mismatch',
    recordIdsMatch,
    recordIdsMatch
      ? 'enriched_dataset record_id set and order verified'
      : '富化底表的 record_id 集合、唯一性或行序与基表不一致',
  );

  if (rowCountOk && recordIdsMatch) {
    let originMutation = null;
    for (let i = 0; i < baseRows.length && !originMutation; i += 1) {
      const bRow = baseRows[i];
      const eRow = enrichedRows[i];
      for (const [k, v] of Object.entries(bRow)) {
        if (!Object.prototype.hasOwnProperty.call(eRow, k) || !isDeepStrictEqual(eRow[k], v)) {
          originMutation = `row ${i + 1} (${baseIds[i]}) 基表字段 "${k}" 与基表不一致`;
          break;
        }
      }
    }
    record(
      'enriched_dataset_origin_mutated',
      originMutation === null,
      originMutation ?? 'enriched_dataset base columns verified intact',
    );
  }

  const derivedCols = Array.isArray(ed.derived_columns) ? ed.derived_columns : [];
  const derivedColSet = new Set(derivedCols);
  const missingDerivedCols = [];
  for (const col of derivedCols) {
    const missingInRow = enrichedRows.some((r) => !Object.prototype.hasOwnProperty.call(r, col));
    if (missingInRow) missingDerivedCols.push(col);
  }
  record(
    'enriched_dataset_derived_column_missing',
    missingDerivedCols.length === 0,
    missingDerivedCols.length === 0
      ? 'enriched_dataset derived_columns present on all rows'
      : `富化底表缺少声明的衍生列：${missingDerivedCols.join(', ')}`,
  );

  const exploratoryCols = Array.isArray(ed.exploratory_columns) ? ed.exploratory_columns : [];
  const unknownExploratory = exploratoryCols.filter((c) => !derivedColSet.has(c));
  record(
    'enriched_dataset_exploratory_column_unknown',
    unknownExploratory.length === 0,
    unknownExploratory.length === 0
      ? 'enriched_dataset exploratory_columns subset of derived_columns'
      : `exploratory_columns 包含未在 derived_columns 中声明的列：${unknownExploratory.join(', ')}`,
  );

  // Anti-drop verification against classification-audit.json and optional plan.json exploratory_columns
  const declaredSet = new Set(exploratoryCols);
  const requiredExploratory = new Set();
  const auditInfo = evaluateClassificationAuditFile(absRunDir);
  if (auditInfo.exists && auditInfo.downgraded && derivedCols.length > 0) {
    const auditMatched = detectAuditMatchedDerivedColumns(derivedCols, enrichedRows, auditInfo);
    const auditRequired = auditMatched.length > 0 ? auditMatched : derivedCols;
    for (const c of auditRequired) requiredExploratory.add(c);
  }
  const planExploratory = readPlanExploratoryColumns(absRunDir);
  for (const c of planExploratory) {
    if (derivedColSet.has(c)) requiredExploratory.add(c);
  }

  if (requiredExploratory.size > 0) {
    const missingExploratory = [...requiredExploratory].filter((c) => !declaredSet.has(c));
    record(
      'enriched_dataset_exploratory_columns_missing',
      missingExploratory.length === 0,
      missingExploratory.length === 0
        ? 'enriched_dataset exploratory_columns covers failed/downgraded classification audit & plan declarations'
        : `classification-audit.json（未通过/降级）或 plan.json 声明了探索性列，但 computation_trace.enriched_dataset.exploratory_columns 遗漏：${missingExploratory.join(', ')}（请重新运行 quanti.mjs compute 刷新）`,
    );
  }
}
