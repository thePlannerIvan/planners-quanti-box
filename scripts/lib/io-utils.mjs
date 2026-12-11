/**
 * planners-quanti-box 路径安全、非有限数扫描与 JSONL 解析共享工具模块（零外部依赖）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { cliFail } from './cli-args.mjs';

export function toPosix(p) {
  return p.split(path.sep).join('/');
}

export function resolveCanonicalPath(targetPath, depth = 0) {
  if (depth > 16) return path.resolve(targetPath);
  const abs = path.resolve(targetPath);
  try {
    return fs.realpathSync(abs);
  } catch {
    try {
      const lst = fs.lstatSync(abs);
      if (lst.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(abs);
        return resolveCanonicalPath(path.resolve(path.dirname(abs), linkTarget), depth + 1);
      }
    } catch {
      // Path does not exist yet
    }
    const parent = path.dirname(abs);
    if (parent === abs) return abs;
    return path.join(resolveCanonicalPath(parent, depth + 1), path.basename(abs));
  }
}

export function isSubpath(childPath, parentPath) {
  const rel = path.relative(parentPath, childPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function findNonFiniteValues(value, at = 'value', out = []) {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    out.push(`${at} 包含非有限数（${value}）`);
  } else if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      findNonFiniteValues(value[i], `${at}[${i}]`, out);
    }
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      findNonFiniteValues(v, `${at}.${k}`, out);
    }
  }
  return out;
}

/**
 * 统一 JSONL 严格解析器：支持对象行校验、NaN/Infinity 诊断提示与可选递归非有限数检查。
 */
export function readJsonlRows(absPath, label, { checkNonFinite = false } = {}) {
  let raw;
  try {
    raw = fs.readFileSync(absPath, 'utf8');
  } catch (err) {
    return { ok: false, rows: [], error: `无法读取 ${label}：${err.message}` };
  }
  const lines = raw.split(/\r?\n/);
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      const hasNonFiniteToken = /(?:[:,[\s])(?:-?Infinity|NaN)(?=[,}\]\s]|$)/.test(line);
      if (hasNonFiniteToken) {
        return {
          ok: false,
          rows: [],
          error: `${label} 第 ${i + 1} 行包含非法非有限数（NaN / Infinity）：${err.message}`,
        };
      }
      return { ok: false, rows: [], error: `${label} 第 ${i + 1} 行不是合法 JSON：${err.message}` };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, rows: [], error: `${label} 第 ${i + 1} 行必须是 JSON 对象` };
    }
    if (checkNonFinite) {
      const nonFinite = findNonFiniteValues(parsed, `${label}:${i + 1}`);
      if (nonFinite.length > 0) {
        return { ok: false, rows: [], error: `${label} 含非有限数：${nonFinite.join('；')}` };
      }
    }
    rows.push({ lineNumber: i + 1, value: parsed });
  }
  return { ok: true, rows, error: null };
}

export function loadJsonlRowsStrict(absPath, label, options = {}) {
  const res = readJsonlRows(absPath, label, options);
  if (!res.ok) cliFail(res.error, 1);
  return res.rows;
}
