/**
 * planners-quanti-box 数据强体检与证据可用性熔断核心深模块。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliFail, intFlag, listFlag, parseStrictArgs, strFlag } from './cli-args.mjs';
import {
  DATE_HEADER_HINT_RE,
  isNullSentinel,
  loadTable,
  parseBooleanValue,
  parseDateValue,
  parseNumericValue,
  summarizeNumericArray,
  writeJson,
} from './data.mjs';
import { loadAndValidateSchema } from './schema.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROFILE_SCHEMA = path.resolve(HERE, '../../contracts/data-profile.schema.json');

export const INSPECT_HELP = `用法：
  node scripts/quanti.mjs inspect <INPUT...> --output <data-profile.json> [选项]

选项：
  --output <path>             输出 data-profile.json 路径（必填）
  --sheet <name|index>        Excel 工作表名称或 0 基序号（默认 0）
  --header-row <row|auto>     1 基表头行号（>= 1，首行为 1）或 auto 自动探测（默认 auto）
  --outcome <col>             声明结果变量列，用于零变异可用性熔断检测（可重复）
  --group <col>               声明分组对比列，用于单分组无对照熔断检测（可重复）
  --entity-key <col>          声明实体主键，用于表内/跨表重复检测（多列可用逗号分隔）
  --time-col <col>            声明日期时间列，用于跨文件时间窗口同质性检测
  --unique-limit <n>          单列唯一值统计上限（默认 10000）
  --fail-on-fatal             命中 fatal 可用性熔断时返回退出码 1（仍写出 profile 文件）
  --json                      stdout 输出完整 profile JSON
  --help, -h                  显示帮助
`;

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function splitKeyColumns(spec) {
  if (!spec) return [];
  return String(spec).split(',').map((s) => s.trim()).filter(Boolean);
}

export function extractCompositeKey(row, keyCols) {
  if (!keyCols.length) return '';
  const parts = keyCols.map((col) => {
    const v = row[col];
    return isNullSentinel(v) ? '' : String(v).trim();
  });
  if (parts.every((p) => p === '')) return '';
  return parts.join('\u0000');
}

export function profileColumn(name, values, { uniqueLimit = 10000, isExcel = false } = {}) {
  const total = values.length;
  const nonEmpty = [];
  for (const v of values) {
    if (!isNullSentinel(v)) nonEmpty.push(v);
  }
  const nonNull = nonEmpty.length;
  const missing = total - nonNull;
  const missingShare = total > 0 ? missing / total : 0;

  const rawUnique = new Set();
  for (let i = 0; i < Math.min(nonNull, uniqueLimit); i += 1) {
    rawUnique.add(String(nonEmpty[i]).trim());
  }

  if (nonNull === 0) {
    return {
      name,
      non_null: 0,
      missing,
      missing_share: missingShare,
      inferred_type: 'string',
      mixed_scale: false,
      scale_status: 'empty',
      numeric_share: 0,
      unique_count_observed: 0,
      unique_non_null: 0,
      unique_count_capped: false,
      zero_variance: false,
      all_zero: false,
      sample_values: [],
      numeric_summary: null,
      detected_units: [],
      detected_currencies: [],
    };
  }

  // 1. Boolean check
  let boolCount = 0;
  const boolPairs = new Set();
  const boolUnique = new Set();
  for (const v of nonEmpty) {
    const b = parseBooleanValue(v);
    if (b) {
      boolCount += 1;
      boolPairs.add(b.pair);
      boolUnique.add(b.value);
    }
  }
  const boolShare = boolCount / nonNull;

  // 2. Date check (only allow Excel serial numbers when column header hints date and input came from Excel)
  const allowExcelSerial = isExcel && DATE_HEADER_HINT_RE.test(name);
  const parsedDates = [];
  for (const v of nonEmpty) {
    const d = parseDateValue(v, { allowExcelSerial });
    if (d) parsedDates.push(d);
  }
  const dateShare = parsedDates.length / nonNull;

  // 3. Numeric / Percent check
  const percentItems = [];
  const plainItems = [];
  const parseFailureSamples = [];
  const unitSet = new Set();
  const currencySet = new Set();

  for (const v of nonEmpty) {
    const p = parseNumericValue(v);
    if (!p) {
      if (parseFailureSamples.length < 5) parseFailureSamples.push(String(v).trim());
      continue;
    }
    if (p.unit_label) unitSet.add(p.unit_label);
    if (p.currency) currencySet.add(p.currency);
    if (p.scale === 'percent') percentItems.push({ raw: String(v).trim(), parsed: p });
    else plainItems.push({ raw: String(v).trim(), parsed: p });
  }

  const numericTotal = percentItems.length + plainItems.length;
  const numericShare = numericTotal / nonNull;
  const nonZeroPlain = plainItems.filter((item) => item.parsed.value !== 0);

  let inferredType = 'string';
  let mixedScale = false;
  let scaleStatus = 'string';
  let numericSummary = null;
  let percentPointsSummary = null;
  let scaleBreakdown = null;
  let dateSummary = null;
  let uniqueNonNull = rawUnique.size;
  let allZero = false;

  if (boolShare >= 0.95 && boolPairs.size <= 2) {
    inferredType = 'boolean';
    scaleStatus = 'boolean';
    uniqueNonNull = boolUnique.size;
  } else if (dateShare >= 0.9) {
    inferredType = 'date';
    scaleStatus = 'date';
    const sorted = [...parsedDates].sort((a, b) => a.timestamp_ms - b.timestamp_ms);
    const minItem = sorted[0];
    const maxItem = sorted.at(-1);
    const spanDays = Math.round((maxItem.timestamp_ms - minItem.timestamp_ms) / 86400000);
    const isoUnique = new Set(parsedDates.map((d) => d.iso));
    uniqueNonNull = isoUnique.size;
    dateSummary = {
      count: parsedDates.length,
      min: minItem.iso,
      max: maxItem.iso,
      min_timestamp_ms: minItem.timestamp_ms,
      max_timestamp_ms: maxItem.timestamp_ms,
      span_days: spanDays,
      granularities: [...new Set(parsedDates.map((d) => d.granularity))],
    };
  } else if (numericShare >= 0.9) {
    if (percentItems.length > 0 && nonZeroPlain.length > 0) {
      inferredType = 'percent';
      mixedScale = true;
      scaleStatus = 'mixed_conflict';
      numericSummary = null; // Explicitly refuse silent mixing of 0.125 and 12.5!
      scaleBreakdown = {
        percent_tagged: {
          count: percentItems.length,
          samples: [...new Set(percentItems.map((x) => x.raw))].slice(0, 5),
          fraction_summary: summarizeNumericArray(percentItems.map((x) => x.parsed.fraction_value), { scale: 'fraction' }),
          percent_points_summary: summarizeNumericArray(percentItems.map((x) => x.parsed.percent_value), { scale: 'percent' }),
        },
        plain_numeric: {
          count: plainItems.length,
          samples: [...new Set(plainItems.map((x) => x.raw))].slice(0, 5),
          summary: summarizeNumericArray(plainItems.map((x) => x.parsed.value), { scale: 'number' }),
        },
      };
      uniqueNonNull = rawUnique.size;
    } else if (percentItems.length > 0) {
      inferredType = 'percent';
      scaleStatus = 'percent_symbol';
      const fractions = [
        ...percentItems.map((x) => x.parsed.fraction_value),
        ...plainItems.map((x) => x.parsed.value),
      ];
      const points = [
        ...percentItems.map((x) => x.parsed.percent_value),
        ...plainItems.map((x) => x.parsed.value),
      ];
      numericSummary = summarizeNumericArray(fractions, { scale: 'fraction' });
      percentPointsSummary = summarizeNumericArray(points, { scale: 'percent' });
      uniqueNonNull = numericSummary ? numericSummary.unique_numeric : rawUnique.size;
      allZero = Boolean(numericSummary && numericSummary.min === 0 && numericSummary.max === 0);
    } else {
      inferredType = 'number';
      scaleStatus = 'number';
      numericSummary = summarizeNumericArray(plainItems.map((x) => x.parsed.value), { scale: 'number' });
      uniqueNonNull = numericSummary ? numericSummary.unique_numeric : rawUnique.size;
      allZero = Boolean(numericSummary && numericSummary.min === 0 && numericSummary.max === 0);
    }
  }

  return {
    name,
    non_null: nonNull,
    missing,
    missing_share: missingShare,
    inferred_type: inferredType,
    mixed_scale: mixedScale,
    scale_status: scaleStatus,
    numeric_share: numericShare,
    unique_count_observed: rawUnique.size,
    unique_non_null: uniqueNonNull,
    unique_count_capped: nonNull > uniqueLimit,
    zero_variance: nonNull > 0 && uniqueNonNull <= 1,
    all_zero: allZero,
    sample_values: [...rawUnique].slice(0, 8),
    numeric_summary: numericSummary,
    ...(percentPointsSummary ? { percent_points_summary: percentPointsSummary } : {}),
    ...(scaleBreakdown ? { scale_breakdown: scaleBreakdown } : {}),
    ...(dateSummary ? { date_summary: dateSummary } : {}),
    detected_units: [...unitSet],
    detected_currencies: [...currencySet],
    ...(inferredType === 'string' && numericShare >= 0.3 && parseFailureSamples.length
      ? { parse_failures_sample: parseFailureSamples }
      : {}),
  };
}

function evaluateTimeWindows(fileEntries, timeCol, columnsByName) {
  if (fileEntries.length < 2) return { windows: [], homogeneous: true, time_col: timeCol ?? null };
  let targetCol = timeCol;
  if (!targetCol) {
    const dateCols = Object.values(columnsByName).filter((c) => c.inferred_type === 'date').map((c) => c.name);
    if (dateCols.length === 1) targetCol = dateCols[0];
  }
  if (!targetCol) return { windows: [], homogeneous: true, time_col: null };

  const windows = [];
  for (const entry of fileEntries) {
    const allowExcelSerial = entry.isExcel && DATE_HEADER_HINT_RE.test(targetCol);
    const parsed = [];
    for (const row of entry.rows) {
      if (!(targetCol in row)) continue;
      const d = parseDateValue(row[targetCol], { allowExcelSerial });
      if (d) parsed.push(d);
    }
    if (!parsed.length) {
      windows.push({ file: entry.label, min: null, max: null, span_days: null, count: 0 });
      continue;
    }
    parsed.sort((a, b) => a.timestamp_ms - b.timestamp_ms);
    const minD = parsed[0];
    const maxD = parsed.at(-1);
    windows.push({
      file: entry.label,
      min: minD.iso,
      max: maxD.iso,
      min_ms: minD.timestamp_ms,
      max_ms: maxD.timestamp_ms,
      span_days: Math.round((maxD.timestamp_ms - minD.timestamp_ms) / 86400000),
      count: parsed.length,
    });
  }

  const valid = windows.filter((w) => w.min_ms !== undefined);
  if (valid.length < 2) return { windows, homogeneous: true, time_col: targetCol };

  let homogeneous = true;
  let mismatchReason = null;
  for (let i = 0; i < valid.length; i += 1) {
    for (let j = i + 1; j < valid.length; j += 1) {
      const a = valid[i];
      const b = valid[j];
      // Disjoint windows
      if (a.max_ms < b.min_ms || b.max_ms < a.min_ms) {
        homogeneous = false;
        mismatchReason = `${a.file} (${a.min}..${a.max}) 与 ${b.file} (${b.min}..${b.max}) 时间窗口完全不重叠`;
        break;
      }
      const minSpan = Math.min(a.span_days, b.span_days);
      const maxSpan = Math.max(a.span_days, b.span_days);
      if (maxSpan - minSpan >= 14 && maxSpan / Math.max(minSpan, 1) >= 2.5) {
        homogeneous = false;
        mismatchReason = `${a.file}（跨度 ${a.span_days} 天：${a.min}..${a.max}）与 ${b.file}（跨度 ${b.span_days} 天：${b.min}..${b.max}）时间跨度量级不一致`;
        break;
      }
      const startDiffDays = Math.abs(a.min_ms - b.min_ms) / 86400000;
      const endDiffDays = Math.abs(a.max_ms - b.max_ms) / 86400000;
      if (minSpan >= 7 && (startDiffDays > minSpan * 0.5 || endDiffDays > minSpan * 0.5)) {
        homogeneous = false;
        mismatchReason = `${a.file} (${a.min}..${a.max}) 与 ${b.file} (${b.min}..${b.max}) 起止时间边界显著偏移`;
        break;
      }
    }
    if (!homogeneous) break;
  }

  return {
    time_col: targetCol,
    windows: windows.map(({ min_ms, max_ms, ...rest }) => rest),
    homogeneous,
    mismatch_reason: mismatchReason,
  };
}

function evaluateEntityDuplicates(fileEntries, entityKeySpec) {
  const keyCols = splitKeyColumns(entityKeySpec);
  if (!keyCols.length) return null;

  const totalCountByKey = new Map();
  const filesByKey = new Map();
  let missingKeyRows = 0;

  for (const entry of fileEntries) {
    for (const row of entry.rows) {
      const key = extractCompositeKey(row, keyCols);
      if (!key) {
        missingKeyRows += 1;
        continue;
      }
      totalCountByKey.set(key, (totalCountByKey.get(key) ?? 0) + 1);
      if (!filesByKey.has(key)) filesByKey.set(key, new Set());
      filesByKey.get(key).add(entry.label);
    }
  }

  const intraOrAnyDupKeys = [];
  const crossFileDupKeys = [];
  const pairCounts = new Map();
  let totalDupRows = 0;

  for (const [key, count] of totalCountByKey.entries()) {
    if (count > 1) {
      intraOrAnyDupKeys.push(key);
      totalDupRows += count - 1;
    }
    const fileSet = filesByKey.get(key);
    if (fileSet.size > 1) {
      crossFileDupKeys.push(key);
      const sortedFiles = [...fileSet].sort();
      for (let i = 0; i < sortedFiles.length; i += 1) {
        for (let j = i + 1; j < sortedFiles.length; j += 1) {
          const pairKey = `${sortedFiles[i]} <-> ${sortedFiles[j]}`;
          pairCounts.set(pairKey, (pairCounts.get(pairKey) ?? 0) + 1);
        }
      }
    }
  }

  return {
    entity_key: keyCols.join(','),
    unique_entities: totalCountByKey.size,
    missing_key_rows: missingKeyRows,
    duplicate_entity_count: fileEntries.length > 1 ? crossFileDupKeys.length : intraOrAnyDupKeys.length,
    any_duplicate_entity_count: intraOrAnyDupKeys.length,
    cross_file_duplicate_entity_count: crossFileDupKeys.length,
    duplicate_row_count: totalDupRows,
    sample_duplicate_keys: (fileEntries.length > 1 ? crossFileDupKeys : intraOrAnyDupKeys)
      .slice(0, 10)
      .map((k) => k.replace(/\u0000/g, ' | ')),
    overlap_pairs: [...pairCounts.entries()].map(([pair, shared_entities]) => ({ pair, shared_entities })),
  };
}

export function evaluateViability(columns, fileEntries, { outcomes = [], groups = [], entityKey = null, timeCol = null } = {}) {
  const byName = Object.fromEntries(columns.map((c) => [c.name, c]));
  const findings = [];
  const dataNeeded = [];

  const zeroVarianceColumns = columns
    .filter((c) => c.non_null > 0 && c.zero_variance && (c.inferred_type === 'number' || c.inferred_type === 'percent'))
    .map((c) => c.name);
  const singleValueColumns = columns
    .filter((c) => c.non_null > 0 && c.zero_variance)
    .map((c) => c.name);
  const mixedScaleColumns = columns
    .filter((c) => c.mixed_scale)
    .map((c) => c.name);

  for (const colName of mixedScaleColumns) {
    const col = byName[colName];
    findings.push({
      code: 'percent_scale_conflict',
      severity: 'warning',
      column: colName,
      message: `列 "${colName}" 同时混有显式百分比（如 ${col.scale_breakdown.percent_tagged.samples.slice(0, 3).join(', ')}）与无 % 数值（如 ${col.scale_breakdown.plain_numeric.samples.slice(0, 3).join(', ')}）；已禁止静默混算，请在 normalize 阶段显式确认尺度口径。`,
      evidence: {
        percent_count: col.scale_breakdown.percent_tagged.count,
        plain_count: col.scale_breakdown.plain_numeric.count,
      },
    });
  }

  for (const outcome of outcomes) {
    const col = byName[outcome];
    if (!col) {
      findings.push({
        code: 'missing_declared_column',
        severity: 'fatal',
        column: outcome,
        message: `声明的结果变量 "${outcome}" 在数据中不存在。`,
      });
      dataNeeded.push(`补齐结果变量列 "${outcome}"，或在方案确认（Plan Sign-off）环节重新确认实际指标列名。`);
      continue;
    }
    if (col.non_null === 0) {
      findings.push({
        code: 'empty_declared_column',
        severity: 'fatal',
        column: outcome,
        message: `声明的结果变量 "${outcome}" 全部为空值，无法计算或建模。`,
      });
      dataNeeded.push(`补齐结果变量 "${outcome}" 的有效非空观测值。`);
      continue;
    }
    if (col.zero_variance) {
      const valDesc = col.all_zero ? '全部为 0' : `仅单一取值 (${col.sample_values[0]})`;
      findings.push({
        code: 'zero_variance_outcome',
        severity: 'fatal',
        column: outcome,
        message: `结果变量 "${outcome}" 零变异（${valDesc}，有效行数 ${col.non_null}），无法支撑比较、驱动或归因分析。`,
        evidence: { non_null: col.non_null, unique_non_null: col.unique_non_null, all_zero: col.all_zero, sample: col.sample_values[0] ?? null },
      });
      dataNeeded.push(`补齐具备真实变异的结果变量 "${outcome}" 数据（当前 ${valDesc}，触发证据可用性熔断）。`);
    } else if (col.missing_share >= 0.5) {
      findings.push({
        code: 'high_missing_outcome',
        severity: 'warning',
        column: outcome,
        message: `结果变量 "${outcome}" 缺失率达 ${(col.missing_share * 100).toFixed(1)}%（${col.missing}/${col.non_null + col.missing}）。`,
      });
    }
  }

  for (const group of groups) {
    const col = byName[group];
    if (!col) {
      findings.push({
        code: 'missing_declared_column',
        severity: 'fatal',
        column: group,
        message: `声明的分组对比列 "${group}" 在数据中不存在。`,
      });
      dataNeeded.push(`补齐分组列 "${group}"，或在方案确认（Plan Sign-off）环节重新确认分组维度。`);
      continue;
    }
    if (col.non_null === 0) {
      findings.push({
        code: 'empty_declared_column',
        severity: 'fatal',
        column: group,
        message: `声明的分组对比列 "${group}" 全为空值，无法分组比较。`,
      });
      dataNeeded.push(`补齐分组列 "${group}" 的有效标签。`);
      continue;
    }
    if (col.unique_non_null <= 1) {
      findings.push({
        code: 'single_value_group',
        severity: 'fatal',
        column: group,
        message: `分组对比列 "${group}" 仅包含 1 个取值（${col.sample_values[0]}），缺少有效对照分组，无法进行组间比较。`,
        evidence: { non_null: col.non_null, unique_non_null: col.unique_non_null, sole_value: col.sample_values[0] ?? null },
      });
      dataNeeded.push(`补充至少 2 个有效对照分组的 "${group}" 数据（当前仅含 "${col.sample_values[0]}"，触发证据可用性熔断）。`);
    }
  }

  // Automatic warning if all numeric/percent columns have zero variance (even when --outcome wasn't passed)
  const numericCols = columns.filter((c) => c.inferred_type === 'number' || c.inferred_type === 'percent');
  if (outcomes.length === 0 && numericCols.length > 0 && numericCols.every((c) => c.zero_variance)) {
    findings.push({
      code: 'all_numeric_zero_variance',
      severity: 'warning',
      column: null,
      message: `全部 ${numericCols.length} 个数值列均呈零变异（${numericCols.map((c) => c.name).join(', ')}）；如用于核心效果/对比分析将在数据可行性检查（Fail-fast viability check）触发可用性熔断。`,
    });
  }

  // Entity key duplication check
  const dupCheck = evaluateEntityDuplicates(fileEntries, entityKey);
  if (dupCheck) {
    if (fileEntries.length > 1 && dupCheck.cross_file_duplicate_entity_count > 0) {
      findings.push({
        code: 'cross_file_duplicate_entity',
        severity: 'warning',
        column: dupCheck.entity_key,
        message: `跨文件检测到 ${dupCheck.cross_file_duplicate_entity_count} 个重复实体主键（共 ${dupCheck.duplicate_row_count} 行重复），请在方案确认（Plan Sign-off）环节锁定 --dedup-policy 与 --entity-key。`,
        evidence: {
          duplicate_entity_count: dupCheck.cross_file_duplicate_entity_count,
          duplicate_row_count: dupCheck.duplicate_row_count,
          overlap_pairs: dupCheck.overlap_pairs,
          samples: dupCheck.sample_duplicate_keys,
        },
      });
    } else if (dupCheck.any_duplicate_entity_count > 0) {
      findings.push({
        code: 'intra_file_duplicate_entity',
        severity: 'warning',
        column: dupCheck.entity_key,
        message: `表内检测到 ${dupCheck.any_duplicate_entity_count} 个重复实体主键（共 ${dupCheck.duplicate_row_count} 行重复），请在方案确认（Plan Sign-off）环节确认去重口径。`,
        evidence: {
          duplicate_entity_count: dupCheck.any_duplicate_entity_count,
          duplicate_row_count: dupCheck.duplicate_row_count,
          samples: dupCheck.sample_duplicate_keys,
        },
      });
    }
  }

  // Multi-file time window homogeneity check
  const timeCheck = evaluateTimeWindows(fileEntries, timeCol, byName);
  if (fileEntries.length > 1 && !timeCheck.homogeneous) {
    findings.push({
      code: 'time_window_mismatch',
      severity: 'warning',
      column: timeCheck.time_col,
      message: `跨文件时间窗口不同质：${timeCheck.mismatch_reason}；请勿直接将不同时间跨度的累计值横向对比。`,
      evidence: { windows: timeCheck.windows },
    });
  }

  const hasFatal = findings.some((f) => f.severity === 'fatal');
  const hasWarning = findings.some((f) => f.severity === 'warning');
  const status = hasFatal ? 'fatal' : hasWarning ? 'warning' : 'ok';

  return {
    status,
    declared_outcomes: outcomes,
    declared_groups: groups,
    zero_variance_columns: zeroVarianceColumns,
    single_value_columns: singleValueColumns,
    mixed_scale_columns: mixedScaleColumns,
    findings,
    cross_file: {
      file_count: fileEntries.length,
      entity_key: dupCheck?.entity_key ?? null,
      duplicate_entity_count: dupCheck?.duplicate_entity_count ?? 0,
      duplicate_row_count: dupCheck?.duplicate_row_count ?? 0,
      overlap_pairs: dupCheck?.overlap_pairs ?? [],
      time_col: timeCheck.time_col,
      time_windows: timeCheck.windows,
      time_window_homogeneous: timeCheck.homogeneous,
    },
    data_needed: dataNeeded,
  };
}

export function inspectInputs(inputPaths, options = {}) {
  if (!inputPaths.length) {
    cliFail('inspect 至少需要一个输入文件。使用 --help 查看用法。');
  }
  const uniqueLimit = options.uniqueLimit ?? 10000;
  const headerRowOpt = options.headerRow ?? 'auto';
  const sheetOpt = options.sheet ?? 0;

  const fileEntries = inputPaths.map((rawPath, idx) => {
    const abs = path.resolve(rawPath);
    const loaded = loadTable(abs, {
      sheet: sheetOpt,
      headerRow: headerRowOpt,
      inspectSheets: true,
      pythonBin: options.pythonBin,
    });
    if (!loaded.rows.length) {
      throw new Error(`Input contains no data rows: ${abs}`);
    }
    const sha256 = sha256File(abs);
    const bytes = fs.statSync(abs).size;
    return {
      index: idx,
      input: abs,
      label: path.basename(abs),
      format: loaded.format,
      engine: loaded.engine,
      sheet: loaded.sheet,
      sheets: loaded.sheets,
      selected_sheet: loaded.selected_sheet,
      header_row: loaded.header_row,
      header_detection_reason: loaded.header_detection_reason,
      isExcel: ['xlsx', 'xlsm', 'xls'].includes(loaded.format),
      snapshot: { sha256, bytes },
      row_count: loaded.rows.length,
      columns: loaded.columns,
      rows: loaded.rows,
    };
  });

  const allRows = fileEntries.flatMap((e) => e.rows);
  const allColumns = [...new Set(fileEntries.flatMap((e) => e.columns))];
  const anyExcel = fileEntries.some((e) => e.isExcel);

  const columnProfiles = allColumns.map((colName) =>
    profileColumn(colName, allRows.map((r) => r[colName]), { uniqueLimit, isExcel: anyExcel }),
  );

  const viability = evaluateViability(columnProfiles, fileEntries, {
    outcomes: options.outcomes ?? [],
    groups: options.groups ?? [],
    entityKey: options.entityKey ?? null,
    timeCol: options.timeCol ?? null,
  });

  const single = fileEntries.length === 1 ? fileEntries[0] : null;
  const combinedHash = single
    ? single.snapshot.sha256
    : crypto
        .createHash('sha256')
        .update(fileEntries.map((e) => `${e.index}:${e.input}:${e.snapshot.sha256}`).join('\n'))
        .digest('hex');
  const totalBytes = fileEntries.reduce((acc, e) => acc + e.snapshot.bytes, 0);

  const result = {
    schema_version: '2.0',
    input: single ? single.input : fileEntries.map((e) => e.input).join(','),
    ...(single?.sheet !== null && single?.sheet !== undefined ? { sheet: single.sheet } : {}),
    ...(single?.sheets ? { sheets: single.sheets } : {}),
    ...(single?.selected_sheet ? { selected_sheet: single.selected_sheet } : {}),
    header_row: single ? single.header_row : null,
    snapshot: {
      sha256: combinedHash,
      bytes: totalBytes,
    },
    files: fileEntries.map(({ rows, isExcel, ...meta }) => meta),
    row_count: allRows.length,
    column_count: allColumns.length,
    columns: columnProfiles,
    viability,
    generated_at: new Date().toISOString(),
    notes: [
      'Type inference and viability checks are deterministic and mechanical; business meaning is confirmed at Plan Sign-off.',
      'Percent-tagged values and plain numeric values are never silently combined when mixed in one column.',
    ],
  };

  loadAndValidateSchema(PROFILE_SCHEMA, result, 'data-profile');
  return result;
}

export function runInspectCommand(argv) {
  const parsed = parseStrictArgs(argv, {
    booleans: ['--fail-on-fatal', '--json'],
    values: ['--output', '--sheet', '--header-row', '--entity-key', '--time-col', '--unique-limit'],
    multiValues: ['--outcome', '--group'],
  });
  if (parsed.help) return { code: 0, stdout: INSPECT_HELP.trimEnd() };

  const inputs = parsed.positionals;
  const output = strFlag(parsed.flags, '--output');
  if (!inputs.length || !output) {
    cliFail(`缺少必要参数（至少一个输入文件与 --output）。\n\n${INSPECT_HELP.trimEnd()}`);
  }

  const headerRowRaw = strFlag(parsed.flags, '--header-row');
  let headerRow = 'auto';
  if (headerRowRaw !== undefined && headerRowRaw !== 'auto') {
    if (!/^\d+$/.test(headerRowRaw.trim()) || Number.parseInt(headerRowRaw.trim(), 10) < 1) {
      cliFail(`--header-row 必须是 >= 1 的 1 基整数（首行为 1）或 auto，收到：${headerRowRaw}`);
    }
    headerRow = Number.parseInt(headerRowRaw.trim(), 10);
  }

  const uniqueLimit = intFlag(parsed.flags, '--unique-limit', 10000);
  if (uniqueLimit < 1) cliFail('--unique-limit 必须 >= 1');

  const profile = inspectInputs(inputs, {
    sheet: strFlag(parsed.flags, '--sheet') ?? 0,
    headerRow,
    uniqueLimit,
    outcomes: listFlag(parsed.flags, '--outcome'),
    groups: listFlag(parsed.flags, '--group'),
    entityKey: strFlag(parsed.flags, '--entity-key') ?? null,
    timeCol: strFlag(parsed.flags, '--time-col') ?? null,
  });

  const outPath = path.resolve(output);
  writeJson(outPath, profile);

  const summary = {
    ok: profile.viability.status !== 'fatal',
    command: 'inspect',
    output: outPath,
    files: profile.files.length,
    row_count: profile.row_count,
    column_count: profile.column_count,
    snapshot_sha256: profile.snapshot.sha256,
    viability_status: profile.viability.status,
    findings_count: profile.viability.findings.length,
    data_needed: profile.viability.data_needed,
  };

  const exitCode = parsed.flags['--fail-on-fatal'] && profile.viability.status === 'fatal' ? 1 : 0;
  return {
    code: exitCode,
    stdout: JSON.stringify(parsed.flags['--json'] ? profile : summary, null, 2),
  };
}
