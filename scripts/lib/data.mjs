/**
 * ADR-0019 Sibling Sync Pair [delimited-parser]:
 *   - 01-data-analysis/planners-quali-box/scripts/lib/ingest-core.mjs (parseDelimited)
 *   - 01-data-analysis/planners-quanti-box/scripts/lib/data.mjs (parseDelimitedRaw / parseDelimited)
 * Cross-repo parity test: _maintenance/test_shared_primitives_parity.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const READ_EXCEL_PY = path.join(HERE, 'read_excel.py');

const NULL_SENTINELS = new Set([
  '', '-', '--', '---', '—', '–', 'n/a', 'na', 'null', 'none', 'nan', 'nil',
  '无', '暂无', '未知', '缺', '缺失', '空', '/',
]);

const CURRENCY_PREFIX_RE = /^(?:(US\$|HK\$|RMB|CNY|USD|EUR|GBP|JPY|人民币)|([¥￥$€£]))\s*/i;
const CURRENCY_SUFFIX_RE = /\s*(?:(RMB|CNY|USD|EUR|GBP|JPY|元|块|人民币))$/i;

const CURRENCY_MAP = {
  '¥': 'CNY',
  '￥': 'CNY',
  '元': 'CNY',
  '块': 'CNY',
  '人民币': 'CNY',
  rmb: 'CNY',
  cny: 'CNY',
  '$': 'USD',
  'us$': 'USD',
  usd: 'USD',
  'hk$': 'HKD',
  '€': 'EUR',
  eur: 'EUR',
  '£': 'GBP',
  gbp: 'GBP',
  jpy: 'JPY',
};

const MAGNITUDE_MULTIPLIERS = [
  ['万亿', 1e12],
  ['千万', 1e7],
  ['百万', 1e6],
  ['十万', 1e5],
  ['亿', 1e8],
  ['万', 1e4],
  ['千', 1e3],
  ['w', 1e4],
  ['W', 1e4],
  ['k', 1e3],
  ['K', 1e3],
];

const BOOL_PAIRS = new Map([
  ['true', { value: true, pair: 'en_bool' }],
  ['false', { value: false, pair: 'en_bool' }],
  ['yes', { value: true, pair: 'en_yn' }],
  ['no', { value: false, pair: 'en_yn' }],
  ['是', { value: true, pair: 'zh_shifou' }],
  ['否', { value: false, pair: 'zh_shifou' }],
  ['真', { value: true, pair: 'zh_zhenjia' }],
  ['假', { value: false, pair: 'zh_zhenjia' }],
]);

export const DATE_HEADER_HINT_RE = /(?:日期|时间|date|time|day|month|week|year|发布|创建|统计周期|月份|created|updated|timestamp)/i;

function normalizeFullwidth(str) {
  return str
    .replace(/\u3000/g, ' ')
    .replace(/％/g, '%')
    .replace(/＋/g, '+')
    .replace(/[－−]/g, '-')
    .replace(/，/g, ',')
    .replace(/￥/g, '¥')
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .trim();
}

export function isNullSentinel(value) {
  if (value === null || value === undefined) return true;
  if (typeof value === 'number') return !Number.isFinite(value);
  if (typeof value === 'boolean') return false;
  const cleaned = normalizeFullwidth(String(value)).toLowerCase();
  return NULL_SENTINELS.has(cleaned);
}

function normalizeCurrencyToken(tok) {
  if (!tok) return null;
  return CURRENCY_MAP[tok.toLowerCase()] ?? CURRENCY_MAP[tok] ?? null;
}

/**
 * 解析商业表格中的脏数值（中文量级 万/亿/千/w/k、货币符号、千分位逗号、会计负号括号、显式百分比尺度）。
 *
 * 纪律：
 * - 缺失占位符（- / N/A / 无 / 空）一律返回 null，绝不静默转 0；
 * - 带 % 结尾的数值打标 scale: 'percent'，显式分离 fraction_value (0.125) 与 percent_value (12.5)，
 *   绝不与普通小数静默混算。
 */
export function parseNumericValue(raw) {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return {
      value: raw,
      raw_number: raw,
      scale: 'number',
      percent_value: null,
      fraction_value: null,
      unit_multiplier: 1,
      unit_label: null,
      currency: null,
    };
  }
  const normalized = normalizeFullwidth(String(raw));
  if (!normalized || NULL_SENTINELS.has(normalized.toLowerCase())) return null;

  let s = normalized;
  let negativeFromParens = false;
  if (s.startsWith('(') && s.endsWith(')') && s.length > 2) {
    negativeFromParens = true;
    s = s.slice(1, -1).trim();
  }

  // Handle leading sign before currency like "-¥1.2万" or "+$500"
  let explicitSign = 1;
  let hasExplicitSign = false;
  if (s.startsWith('-')) {
    explicitSign = -1;
    hasExplicitSign = true;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) {
    hasExplicitSign = true;
    s = s.slice(1).trim();
  }

  let currency = null;
  const preMatch = s.match(CURRENCY_PREFIX_RE);
  if (preMatch) {
    currency = normalizeCurrencyToken(preMatch[1] || preMatch[2]);
    s = s.slice(preMatch[0].length).trim();
  }
  // Sign can also appear right after currency prefix: "¥-120", but disallow duplicate signs like "-¥-100"
  if (s.startsWith('-') || s.startsWith('+')) {
    if (hasExplicitSign) return null;
    explicitSign = s.startsWith('-') ? -1 : 1;
    hasExplicitSign = true;
    s = s.slice(1).trim();
  }

  const sufMatch = s.match(CURRENCY_SUFFIX_RE);
  if (sufMatch) {
    currency = currency ?? normalizeCurrencyToken(sufMatch[1]);
    s = s.slice(0, s.length - sufMatch[0].length).trim();
  }

  let isPercent = false;
  if (s.endsWith('%')) {
    if (currency) return null; // "$12%" is malformed
    isPercent = true;
    s = s.slice(0, -1).trim();
  }

  let unitMultiplier = 1;
  let unitLabel = null;
  if (!isPercent) {
    for (const [label, mult] of MAGNITUDE_MULTIPLIERS) {
      if (s.endsWith(label)) {
        unitLabel = label;
        unitMultiplier = mult;
        s = s.slice(0, s.length - label.length).trim();
        break;
      }
    }
    // Allow currency + "M"/"B" (e.g. "$2.5M"), without misparsing brand names like "3M"
    if (!unitLabel && currency) {
      if (/[mM]$/.test(s)) {
        unitLabel = s.slice(-1);
        unitMultiplier = 1e6;
        s = s.slice(0, -1).trim();
      } else if (/[bB]$/.test(s)) {
        unitLabel = s.slice(-1);
        unitMultiplier = 1e9;
        s = s.slice(0, -1).trim();
      }
    }
  }

  // Reject zero-padded IDs/zipcodes (e.g. "000123") when no decimal/unit/percent/currency is present
  if (!currency && !unitLabel && !isPercent && /^0\d{3,}$/.test(s)) {
    return null;
  }

  // Validate numeric body: standard comma-grouped digits, OR plain/leading-decimal with optional scientific notation
  if (!/^(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)$/.test(s)) {
    return null;
  }
  const numStr = s.replace(/,/g, '');
  const baseNum = Number(numStr);
  if (!Number.isFinite(baseNum)) return null;

  // Accounting parentheses always denote negative: "(¥-100)" / "(-100)" is -100, NEVER double-negated +100
  if (negativeFromParens && hasExplicitSign && explicitSign > 0) return null;
  const sign = negativeFromParens ? -1 : explicitSign;
  const signedBase = baseNum === 0 ? 0 : sign * baseNum;

  if (isPercent) {
    const fraction = signedBase / 100;
    return {
      value: fraction,
      raw_number: signedBase,
      scale: 'percent',
      percent_value: signedBase,
      fraction_value: fraction,
      unit_multiplier: 0.01,
      unit_label: '%',
      currency: null,
    };
  }

  const finalValue = signedBase * unitMultiplier;
  if (!Number.isFinite(finalValue)) return null;
  return {
    value: finalValue,
    raw_number: signedBase,
    scale: 'number',
    percent_value: null,
    fraction_value: null,
    unit_multiplier: unitMultiplier,
    unit_label: unitLabel,
    currency,
  };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function isValidCalendarDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1900 || year > 2150 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year
    && dt.getUTCMonth() === month - 1
    && dt.getUTCDate() === day
  );
}

/**
 * 解析日期列值：支持 ISO、斜杠、点分、中文 YYYY年M月D日 / YYYY年M月，以及显式允许时的 Excel 序列日期。
 */
export function parseDateValue(raw, { allowExcelSerial = false } = {}) {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null;

  if (typeof raw === 'number') {
    if (!allowExcelSerial || !Number.isFinite(raw)) return null;
    if (raw < 20000 || raw > 65000) return null;
    const wholeDays = Math.floor(raw);
    // Excel 1900 date system: serial 60 is the non-existent 1900-02-29; epoch offset 1899-12-30 UTC for >= 60.
    const epochMs = Date.UTC(1899, 11, wholeDays >= 60 ? 30 : 31);
    const ms = epochMs + wholeDays * 86400000;
    const dt = new Date(ms);
    const iso = `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
    return { iso, timestamp_ms: ms, granularity: 'day', source_format: 'excel_serial' };
  }

  const s = normalizeFullwidth(String(raw));
  if (!s || NULL_SENTINELS.has(s.toLowerCase())) return null;

  if (allowExcelSerial && /^\d{5}(?:\.\d+)?$/.test(s)) {
    return parseDateValue(Number(s), { allowExcelSerial: true });
  }

  // ISO / slash / dot YYYY-M-D with optional time & optional timezone offset (Z / +HH:MM / +HHMM)
  let m = s.match(/^(\d{4})([-/\.])(\d{1,2})\2(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.(\d+))?(Z|z|[+-]\d{2}:?\d{2})?)?$/);
  if (m) {
    const [, yStr, sep, mStr, dStr, hh, mm, ss, frac, tzRaw] = m;
    const y = Number(yStr);
    const mo = Number(mStr);
    const d = Number(dStr);
    if (!isValidCalendarDate(y, mo, d)) return null;
    if (hh !== undefined) {
      const hNum = Number(hh);
      const minNum = Number(mm);
      const secNum = Number(ss ?? 0);
      if (hNum > 23 || minNum > 59 || secNum > 59) return null;
      const msPart = frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0;
      const fracSuffix = frac ? `.${frac}` : '';

      let offsetMinutes = null;
      let normalizedTz = '';
      if (tzRaw) {
        if (tzRaw === 'Z' || tzRaw === 'z') {
          offsetMinutes = 0;
          normalizedTz = 'Z';
        } else {
          const tzm = tzRaw.match(/^([+-])(\d{2}):?(\d{2})$/);
          if (!tzm) return null;
          const tzH = Number(tzm[2]);
          const tzM = Number(tzm[3]);
          if (tzH > 23 || tzM > 59) return null;
          offsetMinutes = (tzm[1] === '+' ? 1 : -1) * (tzH * 60 + tzM);
          normalizedTz = `${tzm[1]}${pad2(tzH)}:${pad2(tzM)}`;
        }
      }

      const localUtcMs = Date.UTC(y, mo - 1, d, hNum, minNum, secNum, msPart);
      const timestampMs = offsetMinutes !== null ? localUtcMs - offsetMinutes * 60000 : localUtcMs;
      const iso = `${y}-${pad2(mo)}-${pad2(d)}T${pad2(hNum)}:${pad2(minNum)}:${pad2(secNum)}${fracSuffix}${normalizedTz}`;
      const utcDt = new Date(timestampMs);
      const utcIso = `${utcDt.getUTCFullYear()}-${pad2(utcDt.getUTCMonth() + 1)}-${pad2(utcDt.getUTCDate())}T${pad2(utcDt.getUTCHours())}:${pad2(utcDt.getUTCMinutes())}:${pad2(utcDt.getUTCSeconds())}${fracSuffix}Z`;
      return {
        iso,
        timestamp_ms: timestampMs,
        ...(offsetMinutes !== null ? { timezone_offset_minutes: offsetMinutes, utc_iso: utcIso } : {}),
        granularity: 'datetime',
        source_format: sep === '-' ? 'iso_datetime' : 'delimited_datetime',
      };
    }
    const iso = `${y}-${pad2(mo)}-${pad2(d)}`;
    return {
      iso,
      timestamp_ms: Date.UTC(y, mo - 1, d),
      granularity: 'day',
      source_format: sep === '-' ? 'iso_date' : sep === '/' ? 'slash_date' : 'dot_date',
    };
  }

  // Chinese YYYY年M月D日
  m = s.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日?$/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (!isValidCalendarDate(y, mo, d)) return null;
    const iso = `${y}-${pad2(mo)}-${pad2(d)}`;
    return { iso, timestamp_ms: Date.UTC(y, mo - 1, d), granularity: 'day', source_format: 'zh_date' };
  }

  // Year-month: YYYY-MM, YYYY/MM, YYYY年M月
  m = s.match(/^(\d{4})(?:[-/]|年)(\d{1,2})月?$/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (y < 1900 || y > 2150 || mo < 1 || mo > 12) return null;
    const iso = `${y}-${pad2(mo)}`;
    return { iso, timestamp_ms: Date.UTC(y, mo - 1, 1), granularity: 'month', source_format: 'year_month' };
  }

  return null;
}

export function parseBooleanValue(raw) {
  if (typeof raw === 'boolean') return { value: raw, pair: 'native_bool' };
  if (raw === null || raw === undefined || typeof raw === 'number') return null;
  const s = normalizeFullwidth(String(raw)).toLowerCase();
  if (!s) return null;
  return BOOL_PAIRS.get(s) ?? null;
}

function buildUniqueHeaders(rawHeaders) {
  const seen = new Map();
  return rawHeaders.map((cell, i) => {
    const base = String(cell ?? '').trim() || `column_${i + 1}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base}__${count}`;
  });
}

export function parseDelimitedRaw(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let atFieldStart = true;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && atFieldStart) {
      quoted = true;
      atFieldStart = false;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
      atFieldStart = true;
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      atFieldStart = true;
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      atFieldStart = true;
    } else {
      cell += ch;
      atFieldStart = false;
    }
  }
  if (quoted) {
    throw new Error('Malformed delimited input: unclosed quoted field.');
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  while (rows.length && rows.at(-1).every((v) => v === '')) rows.pop();
  return rows;
}

export function parseDelimited(text, delimiter = ',', options = {}) {
  const rawRows = parseDelimitedRaw(text, delimiter);
  if (!rawRows.length) return [];
  let headerRow = 1;
  if (options.headerRow !== undefined && options.headerRow !== null && options.headerRow !== 'auto') {
    const num = Number(options.headerRow);
    if (!Number.isInteger(num) || num < 1) {
      throw new Error(`Requested header_row ${options.headerRow} must be a 1-based integer >= 1 (top row is 1).`);
    }
    headerRow = num;
  }
  const headerIdx = headerRow - 1;
  if (headerIdx < 0 || headerIdx >= rawRows.length) {
    throw new Error(`Requested 1-based header_row ${headerRow} out of range for delimited file (${rawRows.length} rows).`);
  }
  const headers = buildUniqueHeaders(rawRows[headerIdx]);
  return rawRows
    .slice(headerIdx + 1)
    .filter((values) => values.some((v) => String(v ?? '').trim() !== ''))
    .map((values) => Object.fromEntries(headers.map((h, i) => [h, values[i] ?? ''])));
}

function normalizeJson(value) {
  if (Array.isArray(value)) return value.filter((v) => v && typeof v === 'object' && !Array.isArray(v));
  if (value && Array.isArray(value.data)) return normalizeJson(value.data);
  if (value && Array.isArray(value.rows)) return normalizeJson(value.rows);
  throw new Error('JSON must be an array of objects or contain a data/rows array.');
}

function loadExcelViaPython(input, options = {}) {
  const pythonBin = options.pythonBin || process.env.QUANTI_PYTHON || 'python3';
  const headerSpec = options.headerRow === undefined || options.headerRow === null ? 'auto' : String(options.headerRow);
  if (headerSpec !== 'auto') {
    const parsedHr = Number(headerSpec);
    if (!Number.isInteger(parsedHr) || parsedHr < 1) {
      throw new Error(`Requested header_row ${options.headerRow} must be a 1-based integer >= 1 or "auto".`);
    }
  }
  const args = [
    READ_EXCEL_PY,
    input,
    '--sheet',
    String(options.sheet ?? 0),
    '--header-row',
    headerSpec,
  ];
  if (options.metaOnly) args.push('--meta-only');
  if (options.inspectSheets) args.push('--inspect-sheets');

  const proc = spawnSync(pythonBin, args, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  if (proc.error) {
    throw new Error(`Unable to invoke Python (${pythonBin}) to read Excel file: ${proc.error.message}`);
  }
  if (proc.status !== 0) {
    const msg = (proc.stderr || proc.stdout || '').trim();
    throw new Error(msg || `Excel reader failed with exit code ${proc.status}`);
  }
  const parsed = JSON.parse(proc.stdout);
  return {
    rows: parsed.rows,
    columns: parsed.selected_sheet.headers,
    format: path.extname(input).toLowerCase().slice(1),
    engine: parsed.engine,
    sheet: parsed.selected_sheet.name,
    sheets: parsed.sheets,
    selected_sheet: parsed.selected_sheet,
    header_row: parsed.selected_sheet.header_row,
    header_detection_reason: parsed.selected_sheet.header_detection_reason,
  };
}

/**
 * 统一数据表加载入口（零 qsv 依赖）：
 * - CSV / TSV / JSON / JSONL / NDJSON 100% 纯 Node ESM 解析；
 * - .xlsx / .xlsm / .xls 通过可选标准 Python reader 解析并探测全部工作表与非首行表头。
 */
export function loadTable(input, options = {}) {
  if (!fs.existsSync(input)) throw new Error(`Input does not exist: ${input}`);
  const ext = path.extname(input).toLowerCase();
  if (['.xlsx', '.xlsm', '.xls'].includes(ext)) {
    return loadExcelViaPython(input, options);
  }
  if (['.xlsb', '.ods'].includes(ext)) {
    throw new Error(`Unsupported spreadsheet format ${ext}; please export to .xlsx or .csv first.`);
  }

  const text = fs.readFileSync(input, 'utf8').replace(/^\uFEFF/, '');
  let rows;
  let format = ext.slice(1) || 'txt';
  let headerRow = null;

  if (ext === '.json') {
    rows = normalizeJson(JSON.parse(text));
  } else if (ext === '.jsonl' || ext === '.ndjson') {
    rows = text.split(/\r\n|\r|\n/).filter((l) => l.trim().length > 0).map((line, i) => {
      const value = JSON.parse(line);
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`JSONL line ${i + 1} is not an object.`);
      }
      return value;
    });
  } else if (ext === '.tsv' || ext === '.csv' || ext === '.txt') {
    const delimiter = ext === '.tsv' || (ext === '.txt' && text.includes('\t')) ? '\t' : ',';
    if (options.headerRow !== undefined && options.headerRow !== null && options.headerRow !== 'auto') {
      const explicitHeader = Number(options.headerRow);
      if (!Number.isInteger(explicitHeader) || explicitHeader < 1) {
        throw new Error(`Requested header_row ${options.headerRow} must be a 1-based integer >= 1 (top row is 1).`);
      }
      headerRow = explicitHeader;
    } else {
      headerRow = 1;
    }
    rows = parseDelimited(text, delimiter, { headerRow });
    format = delimiter === '\t' ? 'tsv' : 'csv';
  } else {
    throw new Error(`Unsupported input format: ${ext || '(none)'}`);
  }

  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return {
    rows,
    columns,
    format,
    engine: 'node-esm',
    sheet: null,
    sheets: null,
    selected_sheet: null,
    header_row: headerRow,
    header_detection_reason: headerRow === null
      ? 'structured json/jsonl'
      : (headerRow === 1 ? 'row 1 header' : `explicit header_row=${headerRow}`),
  };
}

export function loadRows(input, options = {}) {
  return loadTable(input, options).rows;
}

export function writeJson(output, value) {
  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  fs.writeFileSync(output, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export function toNumber(value) {
  const parsed = parseNumericValue(value);
  return parsed ? parsed.value : null;
}

export function quantile(sorted, p) {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (index - lo);
}

export function summarizeNumericArray(nums, { scale = 'number' } = {}) {
  const clean = nums.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const sum = clean.reduce((a, b) => a + b, 0);
  const mean = sum / clean.length;
  const q1 = quantile(clean, 0.25);
  const median = quantile(clean, 0.5);
  const q3 = quantile(clean, 0.75);
  const variance = clean.reduce((acc, v) => acc + (v - mean) ** 2, 0) / clean.length;
  const std = Math.sqrt(variance);
  return {
    scale,
    count: clean.length,
    unique_numeric: new Set(clean).size,
    min: clean[0],
    q1,
    median,
    mean,
    q3,
    iqr: q3 - q1,
    max: clean.at(-1),
    std,
    sum,
    zeros: clean.filter((v) => v === 0).length,
    negatives: clean.filter((v) => v < 0).length,
  };
}

export function summarizeNumbers(values) {
  const parsed = values.map(parseNumericValue).filter(Boolean);
  if (!parsed.length) return null;
  const pct = parsed.filter((p) => p.scale === 'percent');
  const nonZeroPlain = parsed.filter((p) => p.scale === 'number' && p.value !== 0);
  if (pct.length > 0 && nonZeroPlain.length > 0) {
    return null; // Refuse silently mixing percent and plain numbers!
  }
  const scale = pct.length > 0 ? 'fraction' : 'number';
  return summarizeNumericArray(parsed.map((p) => p.value), { scale });
}
