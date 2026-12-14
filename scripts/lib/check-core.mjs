/**
 * planners-quanti-box 唯一确定性校验门禁深模块（check）。
 *
 * 硬拦截项（design / preflight / final）：
 * 1. 未获显式探索性分叉批准的 fatal 证据可用性熔断绕过；
 * 2. source-index/4.0.0 合法性校验与禁止 provenance="unverified_summary" 活跃来源进入正式分析；
 * 3. series 序列点禁止标量 metric 覆盖（QT10）与指标口径契约/结果绑定混淆拦截；
 * 4. 正文未绑定裸数字扫描（facts / judgments / hero / sections / KPI，豁免日期年份序号与 {{metric:*}}）；
 * 5. planned_views[] 闭环（keep 视图必须成图或写明 omission_reason，禁止渲染 rejected 视图）；
 * 6. failed 事实禁止进入判断；行为触发分类复核（plan.classification_enabled=true 或存在 classification-audit.json）强制 record_id/row_id 绑定、双轮复核、机会校正一致率（Cohen's κ）与宏平均 F1 门槛及 exploratory 降级锁；
 * 7. computation_trace 哈希防篡改与脚本漂移校验（委托 compute-core.mjs）；
 * 8. 方案确认（Plan Sign-off）确认范围记录校验 + 实质化因果诊断凭证核验与无凭证因果越界断言拦截。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliFail, parseStrictArgs, strFlag } from './cli-args.mjs';
import { evaluateClassificationAuditFile } from './classification-audit.mjs';
import { findUnmaterializedRatioEntries, verifyComputationTrace } from './compute-core.mjs';
import { invokeFactCheck, resolveFactCheckCli } from './fact-check-client.mjs';
import { isSubpath, resolveCanonicalPath, toPosix } from './io-utils.mjs';
import { sha256 } from './json-hash.mjs';
import { CURRENT_SOURCE_INDEX_VERSION, computeProvenanceCeiling, normalizeProvenance } from './provenance.mjs';
import { extractChartValues, FORBIDDEN_POINT_KEYS } from './charts.mjs';
import { checkJudgmentTitleConsistency } from './judgment-consistency.mjs';
import { compileReportArtifacts, formatReadingGuide } from './render-core.mjs';
import { resolveQualiEvidenceRefs } from './quali-evidence.mjs';
import {
  REPAIR_ARTIFACT_ROLES,
  safeRealpath,
  sha256FileSync,
  validateRepairedLineageInSourceIndex,
} from './repaired-lineage.mjs';
import { validateReportHtml } from './report-assembly.mjs';
import { loadAndValidateSchema } from './schema.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

export const CHECK_HELP = `用法：
  node scripts/quanti.mjs check <RUN_DIRECTORY> [--stage auto|design|preflight|final] [--register-handoff] [--no-handoff] [--provenance source] [--json]

选项：
  --stage <stage>       校验阶段：auto（默认）| design | preflight | final
  --register-handoff    Quick 档通过 final 时自动补齐最小 source-index.json 并登记 verified_analysis
  --no-handoff          跳过 final 通过后的 verified_analysis 自动登记
  --provenance <level>  Quick 档自动建账时显式声明原始输入来源等级（默认 source）
  --json                以结构化 JSON 输出校验结果
  --help, -h            显示帮助
`;

const VALID_STAGES = new Set(['auto', 'design', 'preflight', 'final']);
const VALID_QUICK_PROVENANCES = new Set(['source']);
const STALE_SELF_HANDOFF_CODES = new Set([
  'origin_hash_mismatch',
  'origin_bytes_mismatch',
  'origin_file_absent',
  'artifact_hash_mismatch',
  'artifact_missing',
  'artifact_empty',
  'audit_layer_hash_mismatch',
  'audit_layer_missing',
]);

function isSelfHandoffEntry(s, siPath, runDir) {
  if (s?.audit_layer?.mode !== 'verified_analysis') return false;
  if (s.audit_layer.upstream_source_index) return false;
  if (!s.audit_layer.path) return true;
  const siDir = path.dirname(siPath);
  return path.resolve(siDir, s.audit_layer.path) === path.resolve(runDir, 'verified-analysis.json');
}

function findSelfHandoffPrefixes(siDoc, siPath, runDir) {
  const prefixes = new Set();
  (siDoc?.sources ?? []).forEach((s, idx) => {
    if (isSelfHandoffEntry(s, siPath, runDir)) {
      prefixes.add(`sources[${idx}](${s.source_id})`);
    }
  });
  return prefixes;
}

function isStaleSelfHandoffError(err, selfPrefixes) {
  if (!STALE_SELF_HANDOFF_CODES.has(err?.code)) return false;
  const msg = String(err?.message ?? '');
  for (const prefix of selfPrefixes) {
    if (msg.startsWith(prefix)) return true;
  }
  return false;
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

const FORBIDDEN_POINT_BINDINGS = new Set(FORBIDDEN_POINT_KEYS);

const CAUSAL_DESIGN_ALLOWED = new Set(['rct', 'ab-test', 'did', 'rdd', 'iv', 'quasi-experimental']);
const CAUSAL_DIAGNOSTIC_KEY_RE = /(?:^|[-_])(srm|sample[-_]?ratio|pretrend|pre[-_]?trend|parallel[-_]?trend|balance|covariate[-_]?balance|smd|placebo|falsification|sensitivity|mccrary|first[-_]?stage|weak[-_]?iv|overid|hausman|bandwidth|window[-_]?check|randomization)(?:$|[-_])/i;
const CAUSAL_DIAGNOSTIC_IV_RELEVANCE_RE = /(?:^|[-_])(first[-_]?stage|weak[-_]?iv)(?:$|[-_])/i;
const CAUSAL_DIAGNOSTIC_IV_F_RE = /(?:^|[-_])(f|f[-_]?stat|f[-_]?statistic|stat|wald|kleibergen[-_]?paap|cragg[-_]?donald)(?:$|[-_])/i;
const CAUSAL_DIAGNOSTIC_EXPLICIT_P_RE = /(?:^|[-_])(p|pval|p[-_]?val|p[-_]?value)(?:$|[-_])/i;
const CAUSAL_DIAGNOSTIC_PVALUE_KEY_RE = /(?:^|[-_])(srm|sample[-_]?ratio|pretrend|pre[-_]?trend|parallel[-_]?trend|placebo|falsification|mccrary|overid|hausman|randomization)(?:$|[-_])/i;
const CAUSAL_DIAGNOSTIC_SMD_KEY_RE = /(?:^|[-_])(smd|balance|covariate[-_]?balance)(?:$|[-_])/i;
const CAUSAL_DIAGNOSTIC_NON_P_STAT_RE = /(?:^|[-_])(stat|chi2|z[-_]?stat|t[-_]?stat|f[-_]?stat|count|n|ratio|diff|bias|se|std)(?:$|[-_])/i;
const CAUSAL_DIAGNOSTIC_PASS_RE = /^(?:pass|passed|ok|verified|balanced|valid|通过)$/i;
const CAUSAL_DIAGNOSTIC_FAIL_RE = /^(?:fail|failed|rejected|violated|imbalanced|invalid|不通过|未通过)$/i;
const CONFIRMATION_SCOPE_RE = /确认范围|确认口径|批准范围|方案确认|已确认|未批准|confirmation\s*scope|approved\s*scope/i;

const CAUSAL_NEGATION_RE = /(?:不证明|不能证明|无法证明|不足以证明|未证明|不构成因果|非因果|不是因果|不等于因果|不代表因果|不解释为.{0,8}因果|不做因果|无法做因果|禁止.{0,8}因果|不承诺因果|并非.{0,6}导致|并不导致|未必导致|不意味着.{0,6}导致|不能判断.{0,6}原因|不证明.{0,8}原因|cannot prove|does not prove|do not prove|not prove|not causal|no causal|non-causal)/i;
const CAUSAL_CLAIM_PATTERNS = [
  /证明(?:了)?[^，。！？；,.!?;]{0,16}(?:导致|引发|造成|推动|带来|提升|下降|因果)/,
  /(?:直接|显著|必然|确实|已经)?(?:导致了|引发了|造成了|促使了)/,
  /(?:因果效应|因果关系已成立|证明了?因果|具有因果作用|确认为因果)/,
  /\b(?:proves?|proved|demonstrates?)\s+that\b[^.!?;]{0,40}\b(?:causes?|caused|drives?|increases?|decreases?)\b/i,
  /\bcausally\s+(?:increases?|decreases?|drives?|improves?|reduces?|impacts?)\b/i,
];

function isBlank(v) {
  return v === null || v === undefined || String(v).trim() === '';
}

function isSkippedCoverage(status) {
  return status === 'unread' || status === 'excluded';
}

function validateRepairedLineage(runDir, siDoc, siPath, manifest, record) {
  const manifestRepairedById = new Map();
  for (const inp of manifest?.inputs ?? []) {
    if (inp && typeof inp === 'object' && inp.repaired_from) {
      manifestRepairedById.set(inp.source_id, inp);
    }
  }

  const siRes = siDoc && siPath
    ? validateRepairedLineageInSourceIndex(siDoc, siPath)
    : { errors: [], repairedSources: [] };

  const repairedIds = new Set([...siRes.repairedSources, ...manifestRepairedById.keys()]);
  if (repairedIds.size === 0) return;

  let anyFailure = false;
  const fail = (code, name, detail) => {
    anyFailure = true;
    record(code, name, false, detail);
  };

  for (const e of siRes.errors) {
    fail(e.code, e.code, e.message);
  }

  const sourcesById = new Map((siDoc?.sources ?? []).map((s) => [s.source_id, s]));
  for (const [sourceId, mfInput] of manifestRepairedById.entries()) {
    const mfRf = mfInput.repaired_from;
    const missingMf = ['path', 'sha256', 'repaired_path', 'repaired_sha256', 'script', 'script_sha256', 'log', 'log_sha256', 'summary']
      .filter((k) => isBlank(mfRf[k]));
    if (missingMf.length > 0) {
      fail('repaired_from_incomplete', 'repaired_from manifest metadata complete', `来源 ${sourceId} 的 dataset-manifest repaired_from 缺少字段：${missingMf.join(', ')}`);
      continue;
    }

    if (siDoc) {
      const siEntry = sourcesById.get(sourceId) ?? null;
      if (!siEntry) {
        fail('repaired_origin_missing', 'repaired_from source registered in source-index.json', `dataset-manifest.json 中声明了 repaired_from 的来源 ${sourceId} 未在 source-index.json 中登记`);
        continue;
      }
      const artifacts = Array.isArray(siEntry.audit_layer?.artifacts) ? siEntry.audit_layer.artifacts : [];
      const byRole = new Map(artifacts.filter((a) => a && typeof a === 'object').map((a) => [a.role, a]));
      const mismatches = [];
      if (siEntry.origin?.sha256 && siEntry.origin.sha256 !== mfRf.sha256) mismatches.push('raw_sha256');
      if (byRole.get(REPAIR_ARTIFACT_ROLES.WORKING_FILE)?.sha256 && byRole.get(REPAIR_ARTIFACT_ROLES.WORKING_FILE).sha256 !== mfRf.repaired_sha256) mismatches.push('repaired_sha256');
      if (byRole.get(REPAIR_ARTIFACT_ROLES.SCRIPT)?.sha256 && byRole.get(REPAIR_ARTIFACT_ROLES.SCRIPT).sha256 !== mfRf.script_sha256) mismatches.push('script_sha256');
      if (byRole.get(REPAIR_ARTIFACT_ROLES.LOG)?.sha256 && byRole.get(REPAIR_ARTIFACT_ROLES.LOG).sha256 !== mfRf.log_sha256) mismatches.push('log_sha256');
      if (mismatches.length > 0) {
        fail(
          'repaired_from_audit_layer_mismatch',
          'repaired_from hashes agree between source-index.json and dataset-manifest.json',
          `来源 ${sourceId} 的 repaired_from 哈希在 source-index.json 与 dataset-manifest.json 间不一致：${mismatches.join(', ')}`,
        );
      }
    } else {
      const checkManifestFile = (relPath, expectedSha, missingCode, hashCode, label, requireNonEmpty = false) => {
        const abs = path.resolve(runDir, String(relPath));
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
          fail(missingCode, `${label} exists on disk`, `来源 ${sourceId} 的 ${label} 不存在：${relPath}`);
          return null;
        }
        if (requireNonEmpty && fs.readFileSync(abs, 'utf8').trim().length === 0) {
          fail('repaired_log_empty', `${label} is non-empty`, `来源 ${sourceId} 的 ${label} 为空：${relPath}`);
        } else if (sha256FileSync(abs) !== expectedSha) {
          fail(hashCode, `${label} SHA-256 intact`, `来源 ${sourceId} 的 ${label} 哈希漂移：${relPath}`);
        }
        return abs;
      };
      const absRaw = checkManifestFile(mfRf.path, mfRf.sha256, 'repaired_origin_missing', 'repaired_origin_hash_mismatch', '未改动脏原件');
      const absWorking = checkManifestFile(mfRf.repaired_path, mfRf.repaired_sha256, 'repaired_working_file_missing', 'repaired_working_file_hash_mismatch', '修复工作文件');
      if (absRaw && absWorking && safeRealpath(absRaw) === safeRealpath(absWorking)) {
        fail('repaired_origin_in_place_mutation', 'repaired_from raw original and working file are distinct', `来源 ${sourceId} 的未改动脏原件与修复工作文件指向同一路径`);
      }
      checkManifestFile(mfRf.script, mfRf.script_sha256, 'repaired_script_missing', 'repaired_script_hash_mismatch', '修复脚本');
      checkManifestFile(mfRf.log, mfRf.log_sha256, 'repaired_log_missing', 'repaired_log_hash_mismatch', '修复日志', true);
    }
  }

  if (!anyFailure) {
    record(
      'repaired_from_integrity',
      'all repaired_from raw origins, repair scripts, and repair logs verified intact',
      true,
      `${repairedIds.size} 条修复溯源血统已核验`,
    );
  }
}

export { extractChartValues };

export function findForbiddenSeriesBindings(value, at = 'value') {
  const out = [];
  if (Array.isArray(value)) {
    value.forEach((v, i) => out.push(...findForbiddenSeriesBindings(v, `${at}[${i}]`)));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_POINT_BINDINGS.has(k)) out.push(`${at}.${k}`);
      if (k === 'segments' || k === 'points' || k === 'values' || k === 'bars') {
        out.push(...findForbiddenSeriesBindings(v, `${at}.${k}`));
      }
    }
  }
  return out;
}

/**
 * 扫描正文文本中绕过 {{metric:*}} 占位符的手写裸数字。
 * 干净豁免：{{metric:*}} 占位符、日期/年份/自然月/月区间/季度、序数（第N轮/步）、
 * 分位标签（P50/P90）、Top N、阶段/版本标签（Stage 3/v3.1/D7/L1）、字母前导标识符
 * 与严格大写且排除数量前后缀的非度量产品技术规格 token（2K/4K/8K、2D/3D/4D、2G-6G、720P-2160P）。
 */
const PRODUCT_SPEC_TOKEN_RE = /(?<![\d.,¥$€£+\-A-Za-z_])(?<![¥$€£][ \t]+)(?<!\b(?:RMB|USD|CNY|EUR|HKD|rmb|usd|cny|eur|hkd)[ \t]+)(?<!(?:约|近|超|达|破|共|满|流失|新增|覆盖|累计|重)[ \t]*)(?:(?:2|4|8)K|(?:2|3|4)D|(?:2|3|4|5|6)G|(?:720|1080|1440|2160)P)(?!(?:\.\d|[\d%+A-Za-z_]|[ \t]*(?:人|条|篇|次|个|名|笔|单|份|件|位|块|万|评论|样本|用户|订单|帖子|好评|差评|元(?![气旦素]))))/g;

export function findUnboundProseNumbers(text) {
  if (isBlank(text)) return [];
  let s = String(text);

  // 1. Bound metric tokens
  s = s.replace(/\{\{metric:[a-z][a-z0-9_-]*\}\}/g, ' ');

  // 2. ISO / slash / dot dates (e.g. 2026-01-15, 2026/03/08, 2026.01)
  s = s.replace(/\b(?:19|20)\d{2}[-/.]\d{1,2}(?:[-/.]\d{1,2})?\b/g, ' ');

  // 3. Chinese calendar years, year ranges, month ranges, calendar months & day ranges
  s = s.replace(/(?:19|20)\d{2}\s*[-–—~至到]\s*(?:19|20)\d{2}\s*年?/g, ' ');
  s = s.replace(/(?:19|20)\d{2}\s*年(?:\s*\d{1,2}\s*[-–—~至到]\s*\d{1,2}\s*月|\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*[日号](?:\s*[-–—~至到]\s*(?:\d{1,2}\s*月\s*)?\d{1,2}\s*[日号])?)?)?/g, ' ');
  s = s.replace(/(?<![\d.])(?:1[0-2]|[1-9])\s*[-–—~至到]\s*(?:1[0-2]|[1-9])\s*月/g, ' ');
  s = s.replace(/(?<![\d.])(?:1[0-2]|[1-9])\s*月(?:\s*(?:[12]\d|3[01]|[1-9])\s*[日号](?:\s*[-–—~至到]\s*(?:(?:1[0-2]|[1-9])\s*月\s*)?(?:[12]\d|3[01]|[1-9])\s*[日号])?)?/g, ' ');
  s = s.replace(/(?<![\d.])(?:19|20)\d{2}(?![\d.])/g, ' ');

  // 4. Quarters, halves, weeks, fiscal years
  s = s.replace(/\b(?:Q[1-4]|H[12]|W\d{1,2}|FY\d{2,4})\b/gi, ' ');

  // 5. Ordinals (第 1 步 / 第2轮 / line-start list ordinals)
  s = s.replace(/第\s*\d+\s*(?:轮|步|阶段|名|位|类|层|章|节|期|季|季度|周|天|月|年|组|项|条|次|梯队|批)/g, ' ');
  s = s.replace(/(?:^|\n)\s*\d+[.、)]\s+/g, ' ');

  // 6. Statistical / domain labels, technical codes & tightly bounded non-metric product spec tokens
  s = s.replace(/\bP(?:[1-9]\d?|99)(?:\.\d+)?\b/g, ' ');
  s = s.replace(/\b(?:Top|Bottom)\s*\d+\b/gi, ' ');
  s = s.replace(/\b(?:CP\d+|Stage\s*\d+|L[1-4]|T[+-]\d+|D\d{1,3}|v\d+(?:\.\d+)*)\b/gi, ' ');
  s = s.replace(/\b(?:4A|3C|2B|2C|B2B|B2C|O2O)\b/gi, ' ');
  s = s.replace(/\b[A-Za-z_][A-Za-z0-9_-]*\d[A-Za-z0-9_-]*\b/g, ' ');
  s = s.replace(PRODUCT_SPEC_TOKEN_RE, ' ');

  const found = [];
  for (const m of s.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    found.push(m[0]);
  }
  return found;
}

export function findCausalOverclaims(text) {
  if (isBlank(text)) return [];
  const clauses = String(text).split(/[。！？；.!?;，,]+/).map((c) => c.trim()).filter(Boolean);
  const hits = [];
  for (const clause of clauses) {
    if (CAUSAL_NEGATION_RE.test(clause)) continue;
    for (const pat of CAUSAL_CLAIM_PATTERNS) {
      if (pat.test(clause)) {
        hits.push(clause);
        break;
      }
    }
  }
  return hits;
}

function hasDeclaredCausalDesign(plan) {
  return Boolean(plan?.causal_design && CAUSAL_DESIGN_ALLOWED.has(plan.causal_design));
}

export function classifyDiagnosticResult(id, entry) {
  if (!entry || typeof entry !== 'object') return 'unknown';
  const key = String(id ?? '');
  const isIvRelevanceKey = CAUSAL_DIAGNOSTIC_IV_RELEVANCE_RE.test(key);

  if (entry.kind === 'scalar') {
    if (entry.value === false) return 'fail';
    if (typeof entry.value === 'string' && CAUSAL_DIAGNOSTIC_FAIL_RE.test(entry.value.trim())) return 'fail';
  }
  if (entry.computation_trace && typeof entry.computation_trace === 'object') {
    if (entry.computation_trace.passed === false) return 'fail';
    if (CAUSAL_DIAGNOSTIC_FAIL_RE.test(String(entry.computation_trace.status ?? '').trim())) return 'fail';
  }
  if (entry.kind === 'series' && Array.isArray(entry.value)) {
    const anySeriesFail = entry.value.some((it) => {
      if (!it || typeof it !== 'object') return false;
      if (it.passed === false || CAUSAL_DIAGNOSTIC_FAIL_RE.test(String(it.status ?? '').trim())) return true;
      if (isIvRelevanceKey) {
        if (typeof it.f_stat === 'number' && Number.isFinite(it.f_stat) && it.f_stat < 10) return true;
        if (typeof it.f === 'number' && Number.isFinite(it.f) && it.f < 10) return true;
        if (typeof it.p_value === 'number' && Number.isFinite(it.p_value) && (it.p_value < 0 || it.p_value >= 0.05)) return true;
        return false;
      }
      if (typeof it.p_value === 'number' && Number.isFinite(it.p_value) && (it.p_value < 0.05 || it.p_value > 1)) return true;
      if (typeof it.smd === 'number' && Number.isFinite(it.smd) && Math.abs(it.smd) > 0.1) return true;
      return false;
    });
    if (anySeriesFail) return 'fail';
  }

  let numericStatus = 'unknown';
  if (entry.kind === 'scalar' && typeof entry.value === 'number' && Number.isFinite(entry.value)) {
    const isExplicitP = CAUSAL_DIAGNOSTIC_EXPLICIT_P_RE.test(key);
    if (isIvRelevanceKey) {
      // IV first-stage / weak-IV test rejects weak-instrument null when F >= 10 or p < 0.05
      if (isExplicitP) {
        if (entry.value < 0 || entry.value >= 0.05) return 'fail';
        numericStatus = 'pass';
      } else if (CAUSAL_DIAGNOSTIC_IV_F_RE.test(key)) {
        if (entry.value < 10) return 'fail';
        numericStatus = 'pass';
      }
    } else {
      const isSmdKey = CAUSAL_DIAGNOSTIC_SMD_KEY_RE.test(key) && !isExplicitP;
      const isPvalKey = isExplicitP
        || (CAUSAL_DIAGNOSTIC_PVALUE_KEY_RE.test(key) && !isSmdKey && !CAUSAL_DIAGNOSTIC_NON_P_STAT_RE.test(key));

      if (isPvalKey) {
        if (entry.value < 0.05 || entry.value > 1) return 'fail';
        numericStatus = 'pass';
      } else if (isSmdKey) {
        if (Math.abs(entry.value) > 0.1) return 'fail';
        numericStatus = 'pass';
      }
    }
  }

  if (entry.kind === 'scalar') {
    if (entry.value === true) return 'pass';
    if (typeof entry.value === 'string' && CAUSAL_DIAGNOSTIC_PASS_RE.test(entry.value.trim())) return 'pass';
  }
  if (entry.computation_trace && typeof entry.computation_trace === 'object') {
    if (entry.computation_trace.passed === true) return 'pass';
    if (CAUSAL_DIAGNOSTIC_PASS_RE.test(String(entry.computation_trace.status ?? '').trim())) return 'pass';
  }
  if (numericStatus === 'pass') return 'pass';
  if (entry.kind === 'series' && Array.isArray(entry.value) && entry.value.length > 0) {
    const hasSeriesPass = entry.value.some((it) => {
      if (!it || typeof it !== 'object') return false;
      if (it.passed === true || CAUSAL_DIAGNOSTIC_PASS_RE.test(String(it.status ?? '').trim())) return true;
      if (isIvRelevanceKey) {
        if (typeof it.f_stat === 'number' && Number.isFinite(it.f_stat) && it.f_stat >= 10) return true;
        if (typeof it.f === 'number' && Number.isFinite(it.f) && it.f >= 10) return true;
        if (typeof it.p_value === 'number' && Number.isFinite(it.p_value) && it.p_value >= 0 && it.p_value < 0.05) return true;
        return false;
      }
      if (typeof it.p_value === 'number' && Number.isFinite(it.p_value) && it.p_value >= 0.05 && it.p_value <= 1) return true;
      if (typeof it.smd === 'number' && Number.isFinite(it.smd) && Math.abs(it.smd) <= 0.1) return true;
      return false;
    });
    if (hasSeriesPass) return 'pass';
  }
  return 'unknown';
}

function evaluateCausalDiagnostics(plan, results) {
  const resultMap = results?.results ?? {};
  const diag = plan?.causal_diagnostics;

  if (diag && typeof diag === 'object') {
    if (diag.verified !== true) {
      return {
        ok: false,
        reason: `plan.causal_design="${plan.causal_design}" 的 causal_diagnostics.verified 未确认通过（verified=${String(diag.verified)}），禁止豁免因果越界拦截`,
      };
    }
    const ids = Array.isArray(diag.result_ids) ? diag.result_ids.filter((id) => !isBlank(id)) : [];
    if (ids.length === 0) {
      return {
        ok: false,
        reason: `plan.causal_design="${plan.causal_design}" 的 causal_diagnostics 缺少绑定到 analysis-results.json 的 result_ids[]`,
      };
    }
    const missingIds = ids.filter((id) => !Object.prototype.hasOwnProperty.call(resultMap, id));
    if (missingIds.length > 0) {
      return {
        ok: false,
        reason: `plan.causal_diagnostics.result_ids 引用了 analysis-results.json 中不存在的诊断项：${missingIds.join(', ')}`,
      };
    }
    const nonDiagnosticIds = ids.filter((id) => !CAUSAL_DIAGNOSTIC_KEY_RE.test(id));
    if (nonDiagnosticIds.length > 0) {
      return {
        ok: false,
        reason: `plan.causal_diagnostics.result_ids 包含非因果诊断键（禁止用普通业务指标充当因果诊断凭证）：${nonDiagnosticIds.join(', ')}`,
      };
    }
    const verdicts = ids.map((id) => ({ id, status: classifyDiagnosticResult(id, resultMap[id]) }));
    const failedIds = verdicts.filter((v) => v.status === 'fail').map((v) => v.id);
    if (failedIds.length > 0) {
      return {
        ok: false,
        reason: `plan.causal_diagnostics.result_ids 指向的诊断项检验未通过：${failedIds.join(', ')}`,
      };
    }
    const unverifiedIds = verdicts.filter((v) => v.status !== 'pass').map((v) => v.id);
    if (unverifiedIds.length > 0) {
      return {
        ok: false,
        reason: `plan.causal_diagnostics.result_ids 指向的诊断项缺少显式通过状态或合规统计检验值（平衡/SRM/前趋势需 p >= 0.05 或 |SMD| <= 0.1；IV 一阶段需 F >= 10 或 p < 0.05；或显式 passed=true）：${unverifiedIds.join(', ')}`,
      };
    }
    return { ok: true, evidence: ids };
  }

  const recognized = Object.entries(resultMap)
    .filter(([id]) => CAUSAL_DIAGNOSTIC_KEY_RE.test(id))
    .map(([id, entry]) => ({ id, status: classifyDiagnosticResult(id, entry) }));
  const failedKeys = recognized.filter((r) => r.status === 'fail').map((r) => r.id);
  if (failedKeys.length > 0) {
    return {
      ok: false,
      reason: `analysis-results.json 中的因果识别诊断项未通过（${failedKeys.join(', ')}），禁止豁免因果越界拦截`,
    };
  }
  const passingKeys = recognized.filter((r) => r.status === 'pass').map((r) => r.id);
  if (passingKeys.length > 0) {
    return { ok: true, evidence: passingKeys };
  }

  return {
    ok: false,
    reason: `plan.causal_design="${plan.causal_design}" 未提供已验证的因果诊断凭证（请在 analysis-results.json 落盘 SRM / pretrend / balance / smd / placebo / sensitivity 诊断结果，并在 plan.causal_diagnostics 中绑定 result_ids 与 verified=true，或以显式通过状态的诊断键落盘）`,
  };
}

function isClassificationTriggered(plan, hasAuditFile) {
  if (hasAuditFile) return true;
  return plan?.classification_enabled === true;
}

async function validateSourceIndex(runDir, manifest, plan, options, record, warnings) {
  const siPath = path.join(runDir, 'source-index.json');
  const hasSi = fs.existsSync(siPath);
  const requireSi = plan?.tier !== 'quick';

  if (!hasSi) {
    if (requireSi) {
      record(
        'source_index_missing',
        'standard/deep run has source-index.json',
        false,
        'Standard/Deep 档必须通过 quanti.mjs normalize 生成 source-index.json',
      );
    }
    validateRepairedLineage(runDir, null, null, manifest, record);
    return null;
  }

  let siDoc = null;
  try {
    siDoc = JSON.parse(fs.readFileSync(siPath, 'utf8'));
  } catch (err) {
    record('source_index_parse', 'source-index.json readable', false, err.message);
    return null;
  }

  let factCheckCli;
  try {
    factCheckCli = resolveFactCheckCli();
  } catch (err) {
    record('fact_check_cli_missing', 'planners-fact-check CLI resolvable', false, err.message);
    return null;
  }

  const valProc = await invokeFactCheck(['ledger', 'validate', siPath, '--strict-files'], {
    cliPath: factCheckCli,
  });

  const valReport = valProc.json;

  if (Array.isArray(valReport?.warnings)) {
    for (const w of valReport.warnings) {
      warnings?.push(`source-index.json: [${w.code}] ${w.message}`);
    }
  }

  if (valProc.status !== 0 || !valReport?.valid) {
    const allowRefreshSelf = !options?.noHandoff;
    const selfPrefixes = allowRefreshSelf ? findSelfHandoffPrefixes(siDoc, siPath, runDir) : new Set();
    const realErrors = Array.isArray(valReport?.errors)
      ? valReport.errors.filter((e) => !(selfPrefixes.size > 0 && isStaleSelfHandoffError(e, selfPrefixes)))
      : null;

    if (realErrors && realErrors.length === 0 && (valReport?.errors?.length ?? 0) > 0) {
      warnings?.push('source-index.json 中旧自登记 verified_analysis 的报告哈希因重编译已过期；待全量门禁通过后将自动刷新并重新盖章');
      record('source_index_valid', 'source-index.json conforms to source-index/4.0.0', true, 'upstream sources intact; self verified_analysis pending refresh');
    } else {
      const detail = realErrors
        ? realErrors.map((e) => `[${e.code}] ${e.message}`).join('；')
        : (valProc.stderr || valProc.stdout || `exit ${valProc.status}`).trim();
      record('source_index_invalid', 'source-index.json conforms to source-index/4.0.0', false, detail);
      validateRepairedLineage(runDir, siDoc, siPath, manifest, record);
      return null;
    }
  } else {
    record('source_index_valid', 'source-index.json conforms to source-index/4.0.0', true);
  }

  // Gate 2b: Hard-block any active provenance="unverified_summary" source!
  const siContractVersion = siDoc.contract_version ?? CURRENT_SOURCE_INDEX_VERSION;
  const activeSummarySources = (siDoc.sources || []).filter((s) => {
    if (isSkippedCoverage(s.coverage?.status)) return false;
    if (normalizeProvenance(s.provenance, { contractVersion: siContractVersion }).value === 'unverified_summary') {
      return true;
    }
    if (Array.isArray(s.audit_layer?.upstream_provenance)) {
      return s.audit_layer.upstream_provenance.some(
        (up) => normalizeProvenance(up, { contractVersion: siContractVersion }).value === 'unverified_summary',
      );
    }
    return false;
  });
  record(
    'summary_provenance_forbidden',
    'no active provenance=unverified_summary sources used in formal analysis',
    activeSummarySources.length === 0,
    activeSummarySources.length === 0
      ? ''
      : `正式定量分析禁止以 provenance="unverified_summary"（无原件摘要）作为活跃来源（${activeSummarySources.map((s) => s.source_id).join(', ')}）；请回溯原始输入资料，或将其 coverage 设为 excluded 并记录原因`,
  );

  // Must have at least one active non-verified_analysis source
  const activeRawSources = (siDoc.sources || []).filter(
    (s) => !isSkippedCoverage(s.coverage?.status) && s.audit_layer?.mode !== 'verified_analysis',
  );
  record(
    'active_sources_present',
    'source-index.json contains at least one active readable source',
    activeRawSources.length > 0,
    activeRawSources.length > 0 ? '' : 'source-index.json 中没有处于可读覆盖状态的原始数据来源',
  );

  // Manifest <-> source-index binding for normalized tables
  if (manifest) {
    const siDir = path.dirname(siPath);
    const declared = new Set(manifest.tables.map((t) => path.resolve(runDir, t.path)));
    const claimed = (siDoc.sources || [])
      .filter((s) => !isSkippedCoverage(s.coverage?.status) && s.audit_layer?.mode === 'normalized_table' && s.audit_layer?.path)
      .map((s) => path.resolve(siDir, s.audit_layer.path));
    record(
      'source_index_manifest_claim',
      'every source-index normalized_table claim points at a manifest table',
      claimed.every((p) => declared.has(p)),
    );
    record(
      'manifest_claimed_by_source_index',
      'every manifest table is claimed by an active source in source-index.json',
      [...declared].every((p) => claimed.includes(p)),
    );
  }

  validateRepairedLineage(runDir, siDoc, siPath, manifest, record);

  return siDoc;
}

function validateClassificationGate(runDir, plan, spec, manifest, record, warnings) {
  const evalRes = evaluateClassificationAuditFile(runDir, { manifest });
  if (!isClassificationTriggered(plan, evalRes.exists)) return;

  if (!evalRes.exists) {
    record(
      'classification_audit_missing',
      'classification run has row-level classification-audit.json',
      false,
      '已启用文本分类（plan.classification_enabled=true），必须提供两轮行级抽样复核文件 classification-audit.json',
    );
    return;
  }

  if (!evalRes.schemaValid) {
    record('classification_audit_schema', 'classification-audit.json schema', false, evalRes.schemaError);
    return;
  }
  record('classification_audit_schema', 'classification-audit.json schema', true);

  const {
    audit,
    roundNums,
    hasTwoDistinctRounds,
    duplicateRowRounds,
    inconsistentRows,
    hasNormalizedTableIds,
    unknownRowIds,
    requiredMinSamples,
    underSampledRounds,
    finalRound,
    metrics,
    thresholdDeclared,
    hasBaseline,
    baselineComplete,
    failedReasons,
    meetsAllThresholds,
    passed: effectivePassed,
  } = evalRes;

  record(
    'classification_two_rounds',
    'classification audit includes Round 1 and Round 2 semantic reviews',
    hasTwoDistinctRounds,
    hasTwoDistinctRounds ? '' : `classification-audit.json 必须包含独立的第 1 轮与第 2 轮抽样复核（当前轮次：${[...roundNums].join(', ')}）`,
  );

  record(
    'classification_duplicate_row_id',
    'classification sampled_rows use unique record_ids/row_ids within each round',
    duplicateRowRounds.length === 0,
    duplicateRowRounds.length
      ? `classification-audit.json 单轮内存在重复 record_id/row_id（禁止重复计数虚增抽样量）：${duplicateRowRounds.join('; ')}`
      : '',
  );

  record(
    'classification_row_consistency',
    'classification sampled_rows agreed flags match initial vs reviewed labels',
    inconsistentRows.length === 0,
    inconsistentRows.length ? `抽样行 agreed 与标签是否一致矛盾：${inconsistentRows.join('; ')}` : '',
  );

  if (hasNormalizedTableIds) {
    record(
      'classification_unknown_row_id',
      'all classification sampled_rows bind real normalized record_ids/row_ids',
      unknownRowIds.length === 0,
      unknownRowIds.length ? `classification-audit.json 引用了规范化表中不存在的 record_id/row_id：${unknownRowIds.join(', ')}` : '',
    );
  }

  if (underSampledRounds.length > 0 && audit.status !== 'passed') {
    warnings?.push(
      `classification-audit.json 每轮唯一抽样行数低于正式放行门槛（要求至少 ${requiredMinSamples} 行：${underSampledRounds.join('; ')}），已保持 ${audit.status} 降级锁定`,
    );
  } else {
    record(
      'classification_min_samples',
      'each classification review round meets minimum unique sample size',
      underSampledRounds.length === 0,
      underSampledRounds.length
        ? `classification-audit.json 每轮唯一抽样行数不足（当前数据集要求每轮至少 ${requiredMinSamples} 行）：${underSampledRounds.join('; ')}`
        : '',
    );
  }

  if (audit.status === 'passed' && !thresholdDeclared) {
    record(
      'classification_threshold_undeclared',
      'classification audit claiming passed declares explicit kappa_threshold, macro_f1_threshold, and threshold_rationale',
      false,
      'classification-audit.json 宣称 status="passed" 时必须显式声明机会校正项目门槛（kappa_threshold > 0、macro_f1_threshold > 0）与 threshold_rationale，禁止仅凭原始一致率或隐式默认门槛放行',
    );
  }

  if (metrics.singleClassTrivial) {
    if (audit.status === 'passed') {
      record(
        'classification_single_class_trivial',
        'classification audit final round has multi-class variation (not single_class_trivial)',
        false,
        `第 ${finalRound.round} 轮初判与复核全部落入单一类别（single_class_trivial，kappa=0），无法证明多类区分能力，禁止 status="passed"`,
      );
    } else {
      warnings?.push(`classification-audit.json 第 ${finalRound.round} 轮仅观测到单一类别（single_class_trivial，kappa=0），已保持非正式降级状态`);
    }
  }

  if (hasBaseline) {
    record(
      'classification_baseline_complete',
      'baseline alignment provides confusion_matrix, agreement_rate, and threshold',
      baselineComplete,
      baselineComplete ? '' : '声明存在 baseline 时必须提供非空 confusion_matrix、agreement_rate 与 threshold',
    );
  }

  if (audit.status === 'passed' && !meetsAllThresholds) {
    record(
      'classification_audit_status_overclaimed',
      'classification audit status=passed matches measured agreement, Cohen kappa, macro-F1 & baseline thresholds',
      false,
      `classification-audit.json 宣称 status="passed"，但第 ${finalRound.round} 轮复算未达标（agreement=${(metrics.rawAgreement * 100).toFixed(1)}%, kappa=${metrics.kappa.toFixed(3)}, macro_f1=${metrics.macroF1.toFixed(3)}；原因：${failedReasons.join('；')}）；必须改为 exploratory 并将相关判断锁定为 exploratory`,
    );
  }

  if (!effectivePassed && spec?.judgments) {
    const violations = [];
    for (const j of spec.judgments) {
      if (j.classification_dependent === false) continue;
      if (j.claim_status !== 'exploratory' || j.action_status === 'direct') {
        violations.push(`${j.judgment_id}(claim_status=${j.claim_status}, action_status=${j.action_status})`);
      }
    }
    record(
      'classification_exploratory_lock',
      'unpassed classification locks dependent judgments to exploratory & non-direct',
      violations.length === 0,
      violations.length
        ? `文本分类未通过机会校正复核或基线盲对齐门槛，相关判断必须锁定为 claim_status="exploratory" 且禁止 action_status="direct"：${violations.join(', ')}`
        : '',
    );
  } else if (effectivePassed) {
    record(
      'classification_audit_passed',
      'classification audit passed chance-corrected thresholds',
      true,
      `round=${finalRound.round}, n=${metrics.n}, agreement=${(metrics.rawAgreement * 100).toFixed(1)}%, kappa=${metrics.kappa.toFixed(3)}, macro_f1=${metrics.macroF1.toFixed(3)}`,
    );
  }
}

async function runFactCheckSub(factCheckCli, args, stdinText = undefined) {
  return invokeFactCheck(args, { cliPath: factCheckCli, stdin: stdinText });
}

async function ensureQuickSourceIndex(runDir, profile, plan, quickProvenance, factCheckCli, record) {
  const siPath = path.join(runDir, 'source-index.json');
  const rawPaths = Array.isArray(profile?.files) && profile.files.length > 0
    ? profile.files.map((f) => f.input)
    : String(profile?.input ?? '').split(',').map((s) => s.trim()).filter(Boolean);

  const absFiles = rawPaths.map((p) => (path.isAbsolute(p) ? p : path.resolve(runDir, p)));
  const missing = absFiles.filter((p) => !fs.existsSync(p) || !fs.statSync(p).isFile());
  if (!absFiles.length || missing.length > 0) {
    record(
      'quick_handoff_source_missing',
      'Quick tier auto source-index requires real input files on disk',
      false,
      `无法为 Quick 档自动建账，输入文件不存在：${missing.join(', ') || '(empty)'}`,
    );
    return false;
  }

  const provenance = quickProvenance ?? plan?.source_provenance ?? 'source';
  const initRes = await runFactCheckSub(factCheckCli, ['ledger', 'init', siPath, '--source-root', '.']);
  if (initRes.status !== 0) {
    record('quick_handoff_init_failed', 'auto-init minimal source-index.json for Quick handoff', false, (initRes.stderr || initRes.stdout || '').trim());
    return false;
  }

  const batchItems = absFiles.map((absFile) => ({
    source_id: slugifySourceId(absFile),
    origin: { path: toPosix(path.relative(runDir, absFile)) },
    provenance,
    coverage: {
      status: 'full',
      read_scope: null,
      reason: null,
      impact_if_incomplete: null,
    },
    audit_layer: {
      mode: 'source_file',
    },
    meta: {
      kind: 'workbook',
      role: `${path.basename(absFile, path.extname(absFile))}（Quick 档直连原始输入）`,
      conflicts: [],
      notes: '由 quanti.mjs check --register-handoff 为 Quick 档自动补齐最小来源台账',
    },
  }));

  const regRes = await runFactCheckSub(
    factCheckCli,
    ['ledger', 'register', siPath, '--json-stdin', '--stamp', '--strict-files'],
    JSON.stringify(batchItems),
  );
  if (regRes.status !== 0) {
    record('quick_handoff_register_failed', 'auto-register Quick inputs into source-index.json', false, (regRes.stderr || regRes.stdout || '').trim());
    return false;
  }
  record('quick_handoff_source_index_created', 'auto-created minimal source-index.json for Quick tier handoff', true);
  return true;
}

function resolveHandoffDatasetArtifact(runDir, results, manifest, warnings) {
  const ed = results?.computation_trace?.enriched_dataset;
  if (ed && typeof ed === 'object' && typeof ed.path === 'string' && ed.path.trim()) {
    const absPath = path.resolve(runDir, ed.path);
    const canonRunDir = resolveCanonicalPath(runDir);
    const canonPath = resolveCanonicalPath(absPath);
    if (isSubpath(canonPath, canonRunDir) && fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
      return {
        role: 'analysis_dataset',
        path: toPosix(path.relative(runDir, absPath)),
        sha256: sha256FileSync(absPath),
        row_count: ed.row_count,
        derived_columns: Array.isArray(ed.derived_columns) ? [...ed.derived_columns] : [],
        exploratory_columns: Array.isArray(ed.exploratory_columns) ? [...ed.exploratory_columns] : [],
      };
    }
  }

  const tables = Array.isArray(manifest?.tables) ? manifest.tables : [];
  if (tables.length === 1) {
    const tbl = tables[0];
    if (tbl && typeof tbl.path === 'string' && tbl.path.trim()) {
      const absPath = path.resolve(runDir, tbl.path);
      const canonRunDir = resolveCanonicalPath(runDir);
      const canonPath = resolveCanonicalPath(absPath);
      if (isSubpath(canonPath, canonRunDir) && fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
        return {
          role: 'analysis_dataset',
          path: toPosix(path.relative(runDir, absPath)),
          sha256: sha256FileSync(absPath),
          row_count: tbl.row_count,
          derived_columns: [],
          exploratory_columns: [],
        };
      }
    }
  } else if (tables.length > 1) {
    const tableIds = tables.map((t) => t?.table_id).filter(Boolean).join(', ');
    warnings?.push(
      `多表规范化运行（${tableIds}）未写出 computation_trace.enriched_dataset，verified-analysis.json 已省略 analysis_dataset（如需向定性箱交接单一宽表，请在 compute 时指定 --base-table <table_id> 并写出 QUANTI_DERIVED_OUT）`,
    );
  }
  return null;
}

async function registerVerifiedAnalysisHandoff(runDir, { profile, plan, spec, results, manifest }, options, record, warnings) {
  const siPath = path.join(runDir, 'source-index.json');
  const hasSi = fs.existsSync(siPath);
  if (!hasSi && !options.registerHandoff) {
    return null;
  }

  let factCheckCli;
  try {
    factCheckCli = resolveFactCheckCli();
  } catch (err) {
    record('verified_analysis_handoff_failed', 'resolve planners-fact-check CLI for handoff', false, err.message);
    return null;
  }

  if (!hasSi) {
    const okInit = await ensureQuickSourceIndex(runDir, profile, plan, options.quickProvenance, factCheckCli, record);
    if (!okInit) return null;
  }

  let siDoc;
  try {
    siDoc = JSON.parse(fs.readFileSync(siPath, 'utf8'));
  } catch (err) {
    record('verified_analysis_handoff_failed', 'read source-index.json for handoff', false, err.message);
    return null;
  }

  const safeCtx = String(plan?.context_id || 'analysis')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 96) || 'analysis';
  const verifiedSourceId = `quanti-${safeCtx}`;

  const activeUpstreamSources = (siDoc.sources || []).filter(
    (s) => s.source_id !== verifiedSourceId && !isSelfHandoffEntry(s, siPath, runDir) && !isSkippedCoverage(s.coverage?.status),
  );
  const derivedFromSources = activeUpstreamSources.map((s) => s.source_id);
  const activeProvs = [];
  for (const s of activeUpstreamSources) {
    if (s.provenance) activeProvs.push(s.provenance);
    if (Array.isArray(s.audit_layer?.upstream_provenance)) {
      for (const up of s.audit_layer.upstream_provenance) {
        if (up) activeProvs.push(up);
      }
    }
  }
  const inheritedProvenance = computeProvenanceCeiling(activeProvs);
  if (!derivedFromSources.length || !inheritedProvenance) {
    record('verified_analysis_handoff_failed', 'compute upstream provenance ceiling for verified_analysis', false, 'source-index.json 缺少合法可读上游来源');
    return null;
  }

  // If plan.context_id changed, replace stale prior self-handoff IDs atomically inside fact-check ledger register
  const staleSelfIds = [
    ...new Set(
      (siDoc.sources || [])
        .filter((s) => s.source_id !== verifiedSourceId && isSelfHandoffEntry(s, siPath, runDir))
        .map((s) => s.source_id),
    ),
  ];

  const manifestPath = path.join(runDir, 'verified-analysis.json');
  const datasetArtifact = resolveHandoffDatasetArtifact(runDir, results, manifest, warnings);
  const analysisArtifacts = [
    {
      role: 'analysis_results',
      path: 'analysis-results.json',
      sha256: sha256FileSync(path.join(runDir, 'analysis-results.json')),
    },
    {
      role: 'report_markdown',
      path: 'analysis-report.md',
      sha256: sha256FileSync(path.join(runDir, 'analysis-report.md')),
    },
    ...(datasetArtifact ? [datasetArtifact] : []),
  ];
  // Project strictly to source-index/4.0.0 schema keys (additionalProperties: false)
  const ledgerArtifacts = analysisArtifacts.map(({ role, path: relPath, sha256: fileSha }) => ({
    role,
    path: relPath,
    sha256: fileSha,
  }));
  const roleLabel = `${spec?.title || plan?.context_id || '定量分析'}（已验证定量分析）`;

  const manifestDoc = {
    contract_version: 'verified-analysis/1.0.0',
    source_id: verifiedSourceId,
    report_path: 'analysis-report.md',
    kind: 'document',
    role: roleLabel,
    method: 'planners-quanti-box/v4',
    source_index: 'source-index.json',
    derived_from_sources: derivedFromSources,
    artifacts: analysisArtifacts,
  };
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifestDoc, null, 2)}\n`, 'utf8');

  const sourceRoot = path.resolve(runDir, siDoc.source_root || '.');
  const originRel = toPosix(path.relative(sourceRoot, path.join(runDir, 'analysis-report.md')));

  const regEntry = {
    source_id: verifiedSourceId,
    origin: { path: originRel },
    provenance: inheritedProvenance,
    coverage: {
      status: 'full',
      read_scope: null,
      reason: null,
      impact_if_incomplete: null,
    },
    audit_layer: {
      mode: 'verified_analysis',
      path: 'verified-analysis.json',
      method: 'planners-quanti-box/v4',
      artifacts: ledgerArtifacts,
      derived_from_sources: derivedFromSources,
    },
    meta: {
      kind: 'document',
      role: roleLabel,
    },
    ...(staleSelfIds.length > 0 ? { replaces: staleSelfIds } : {}),
  };

  const regRes = await runFactCheckSub(
    factCheckCli,
    ['ledger', 'register', siPath, '--json-stdin', '--stamp', '--strict-files'],
    JSON.stringify(regEntry),
  );

  if (regRes.status !== 0) {
    record(
      'verified_analysis_handoff_failed',
      'register verified_analysis into source-index.json',
      false,
      (regRes.stderr || regRes.stdout || `exit ${regRes.status}`).trim(),
    );
    return null;
  }

  const regJson = regRes.json;

  record(
    'verified_analysis_handoff_registered',
    'verified-analysis.json written and registered into source-index.json',
    true,
    `${verifiedSourceId} (provenance=${inheritedProvenance}, blind_spots=${(siDoc.blind_spots || []).length})`,
  );

  return {
    registered: true,
    source_id: verifiedSourceId,
    provenance: inheritedProvenance,
    manifest_path: manifestPath,
    source_index_path: siPath,
    derived_from_sources: derivedFromSources,
    artifacts: analysisArtifacts.map((a) => a.path),
    ...(datasetArtifact ? { analysis_dataset: datasetArtifact } : {}),
    inherited_blind_spots: (siDoc.blind_spots || []).length,
    index_sha256: regJson?.index_sha256 ?? null,
  };
}

export async function checkRun(runDirInput, options = {}) {
  const runDir = path.resolve(runDirInput ?? '.');
  const requestedStage = options.stage ?? 'auto';
  if (!VALID_STAGES.has(requestedStage)) {
    cliFail(`非法 --stage "${requestedStage}"；允许：auto | design | preflight | final`);
  }

  const file = (name) => path.join(runDir, name);
  const exists = (name) => fs.existsSync(file(name));
  const raw = (name) => fs.readFileSync(file(name), 'utf8');
  const readJson = (name) => JSON.parse(raw(name));

  const checks = [];
  const warnings = [];
  const errors = [];

  const record = (code, name, ok, detail = '') => {
    const entry = { code, name, ok: Boolean(ok), detail };
    checks.push(entry);
    if (!ok) errors.push({ code, name, message: detail || name });
  };

  const loadSchemaChecked = (contractFile, filename) => {
    if (!exists(filename)) {
      record(`${filename}_missing`, `${filename} present`, false, `缺少必需产物：${filename}`);
      return null;
    }
    try {
      const value = readJson(filename);
      loadAndValidateSchema(path.join(ROOT, 'contracts', contractFile), value, filename);
      record(`${filename}_schema`, `${filename} schema`, true);
      return value;
    } catch (err) {
      record(`${filename}_schema`, `${filename} schema`, false, err.message);
      return null;
    }
  };

  const stage = requestedStage === 'auto'
    ? (exists('analysis-report.html') || exists('analysis-report.md')
      ? 'final'
      : exists('report-spec.json')
        ? 'preflight'
        : 'design')
    : requestedStage;

  const profile = loadSchemaChecked('data-profile.schema.json', 'data-profile.json');
  const plan = loadSchemaChecked('plan.schema.json', 'plan.json');

  // Gate 1: Fatal viability bypass prevention (design, preflight, final)
  if (profile && plan) {
    const profileFatal = profile.viability?.status === 'fatal';
    const planFatal = plan.viability?.status === 'fatal';
    if (profileFatal && !planFatal) {
      record(
        'fatal_viability_downgraded',
        'plan preserves fatal viability status',
        false,
        'data-profile.json 已触发 fatal 证据可用性熔断，plan.json 禁止私自将其降级为 ok/warning',
      );
    } else {
      record('fatal_viability_consistency', 'plan preserves fatal viability status', true);
    }

    if (profileFatal || planFatal) {
      const approved = plan.viability?.fatal_override_approved === true;
      const forkScope = typeof plan.viability?.fork_scope === 'string' ? plan.viability.fork_scope.trim() : '';
      const ok = approved && forkScope.length >= 4;
      record(
        'fatal_viability_unapproved',
        'fatal viability requires explicit approved exploratory fork',
        ok,
        ok
          ? `已批准探索性分叉：${forkScope}`
          : '触发 fatal 证据可用性熔断，必须经用户显式批准（fatal_override_approved=true 且填写非空 fork_scope）方可进入探索性分叉，否则请停止并给出补数清单',
      );
    } else {
      record('fatal_viability_gate', 'viability gate clear', true);
    }

    // Check planned_views uniqueness & rejected omission_reason at design stage too
    const viewIds = plan.planned_views.map((v) => v.view_id);
    record(
      'planned_views_unique',
      'planned_views view_ids are unique',
      new Set(viewIds).size === viewIds.length,
    );
    const badRejected = plan.planned_views.filter((v) => v.status === 'rejected' && isBlank(v.omission_reason));
    record(
      'rejected_views_documented',
      'rejected planned_views state omission_reason',
      badRejected.length === 0,
      badRejected.length ? `status="rejected" 的视图缺少 omission_reason：${badRejected.map((v) => v.view_id).join(', ')}` : '',
    );
  }

  let results = null;
  let spec = null;
  let manifest = null;

  if (stage !== 'design') {
    results = loadSchemaChecked('analysis-results.schema.json', 'analysis-results.json');
    spec = loadSchemaChecked('report-spec.schema.json', 'report-spec.json');
    manifest = exists('dataset-manifest.json')
      ? loadSchemaChecked('dataset-manifest.schema.json', 'dataset-manifest.json')
      : null;

    if (plan && plan.tier !== 'quick') {
      record(
        'dataset_manifest_present',
        'standard/deep run has dataset-manifest.json',
        Boolean(manifest),
        manifest ? '' : 'Standard/Deep 档必须通过 quanti.mjs normalize 产出 dataset-manifest.json',
      );
    }

    if (manifest && profile) {
      record(
        'manifest_snapshot_binding',
        'dataset-manifest bound to data-profile snapshot',
        manifest.source_snapshot_sha256 === profile.snapshot.sha256,
      );
      const resolved = manifest.tables.map((t) => path.resolve(runDir, t.path));
      record(
        'manifest_paths_inside_run',
        'manifest table paths stay inside run directory',
        resolved.every((p) => p === runDir || p.startsWith(runDir + path.sep)),
      );
      record(
        'manifest_tables_exist',
        'all manifest tables exist on disk',
        resolved.every((p) => fs.existsSync(p)),
      );
      record(
        'manifest_table_hashes',
        'all manifest table sha256 match disk',
        manifest.tables.every((t, i) => fs.existsSync(resolved[i]) && sha256(fs.readFileSync(resolved[i])) === t.sha256),
      );
    }

    // Gate 2: source-index/4.0.0 validation & unverified_summary provenance ban
    await validateSourceIndex(runDir, manifest, plan, options, record, warnings);

    // Gate 3 & Gate 7: analysis-results bindings, computation_trace integrity, series metric ban, contract separation
    if (results && plan && profile) {
      record(
        'results_snapshot_binding',
        'results bound to data-profile snapshot',
        results.input.data_snapshot_sha256 === profile.snapshot.sha256,
      );
      const actualPlanSha = sha256(raw('plan.json'));
      if (results.input.plan_sha256 !== undefined && results.input.plan_sha256 !== null) {
        record(
          'results_plan_binding',
          'results bound to plan.json sha256',
          results.input.plan_sha256 === actualPlanSha,
          results.input.plan_sha256 === actualPlanSha
            ? ''
            : `analysis-results.json 的 plan_sha256 (${results.input.plan_sha256}) 与当前 plan.json (${actualPlanSha}) 不一致`,
        );
      } else {
        record(
          'results_plan_binding',
          'results bound to plan.json sha256',
          false,
          'analysis-results.json 缺少 input.plan_sha256（请在写入 plan.json 后通过 quanti.mjs compute 生成）',
        );
      }
      if (manifest) {
        const actualManifestSha = sha256(raw('dataset-manifest.json'));
        record(
          'results_manifest_binding',
          'results bound to dataset-manifest.json sha256',
          results.input.dataset_manifest_sha256 === actualManifestSha,
        );
      }

      // Gate 7: computation_trace hash verification (required on Standard/Deep; warn-only on Quick)
      if (results.computation_trace) {
        const traceVer = verifyComputationTrace(runDir, file('analysis-results.json'));
        record(
          'computation_trace_invalid',
          'computation_trace script_sha256 & results_sha256 integrity',
          traceVer.valid,
          traceVer.valid ? '' : traceVer.errors.map((e) => `[${e.code}] ${e.message}`).join('；'),
        );
        if (results.computation_trace.enriched_dataset) {
          const ed = results.computation_trace.enriched_dataset;
          const enrichedErrors = traceVer.errors.filter((e) => e.code.startsWith('enriched_dataset_'));
          record(
            'enriched_dataset_integrity',
            'computation_trace.enriched_dataset path, SHA-256, base table, row_count, record_id & exploratory_columns integrity',
            enrichedErrors.length === 0,
            enrichedErrors.length === 0
              ? `${ed.path} (${ed.row_count} rows, ${ed.derived_columns.length} derived cols)`
              : enrichedErrors.map((e) => `[${e.code}] ${e.message}`).join('；'),
          );
        }
      } else if (plan.tier === 'standard' || plan.tier === 'deep') {
        record(
          'computation_trace_required',
          'standard/deep run requires computation_trace from quanti.mjs compute',
          false,
          `tier="${plan.tier}" 要求 analysis-results.json 必须通过 quanti.mjs compute 执行脚本生成并携带完整 computation_trace（Quick 档仅警告）`,
        );
      } else {
        warnings.push('analysis-results.json 未携带 computation_trace（建议使用 quanti.mjs compute 执行脚本并自动锁死哈希）');
      }

      // Check metric_contracts binding & overloaded provenance ban & series forbidden scalar metric bindings
      const contractIds = new Set(plan.metric_contracts.map((m) => m.contract_id));
      const badContracts = Object.entries(results.results)
        .filter(([, r]) => !contractIds.has(r.contract_id))
        .map(([id, r]) => `${id}->${r.contract_id}`);
      record(
        'results_use_approved_contracts',
        'all results reference approved plan.metric_contracts',
        badContracts.length === 0,
        badContracts.length ? `未声明的 metric contract：${badContracts.join(', ')}` : '',
      );

      const badProvKeys = Object.entries(results.results)
        .filter(([, r]) => r && typeof r === 'object' && 'provenance' in r)
        .map(([id]) => id);
      record(
        'results_no_overloaded_provenance',
        'results use computation_trace instead of overloaded provenance field',
        badProvKeys.length === 0,
        badProvKeys.length ? `results 中禁止使用 provenance 字段：${badProvKeys.join(', ')}` : '',
      );

      const forbiddenSeriesPoints = Object.entries(results.results)
        .filter(([, r]) => r.kind === 'series')
        .flatMap(([id, r]) => findForbiddenSeriesBindings(r.value, `results.${id}.value`));
      record(
        'series_scalar_metric_override',
        'chart series points contain zero forbidden scalar metric overrides',
        forbiddenSeriesPoints.length === 0,
        forbiddenSeriesPoints.length
          ? `series 序列点禁止附带标量 metric 覆盖（QT10 缺陷）：${forbiddenSeriesPoints.join(', ')}`
          : '',
      );

      const unmaterializedRatios = Object.entries(results.results)
        .filter(([, r]) => r.kind === 'series')
        .flatMap(([id, r]) => findUnmaterializedRatioEntries(r.value, `results.${id}.value`));
      record(
        'unmaterialized_ratio_result',
        'ratio entries explicitly materialize scalar ratio/rate/percentage values',
        unmaterializedRatios.length === 0,
        unmaterializedRatios.length
          ? `results 存在仅含 numerator/denominator 但未显式物化标量比值/百分比（value / ratio / percentage）的条目：${unmaterializedRatios.join(', ')}`
          : '',
      );
    }

    // Unified report-spec checks (Gates 3b, 4, 5, 6, 8)
    if (!spec && exists('report-spec.json')) {
      try {
        const rawSpec = readJson('report-spec.json');
        const fallbackTitleConsistency = checkJudgmentTitleConsistency(rawSpec);
        if (!fallbackTitleConsistency.valid) {
          record(
            'judgment_title_consistency',
            'hero, conclusions, and sections anchor cleanly to judgments[] without status, metric, or direction drift',
            false,
            fallbackTitleConsistency.errors.join('；'),
          );
        }
      } catch {
        // Ignore unparseable JSON; already reported by report-spec.json_schema
      }
    }
    if (spec && results && plan) {
      const resultIds = new Set(Object.keys(results.results));
      const contractIds = new Set(plan.metric_contracts.map((m) => m.contract_id));

      record(
        'context_id_aligned',
        'report-spec context_id and tier match plan.json',
        spec.context_id === plan.context_id && spec.tier === plan.tier,
        spec.context_id === plan.context_id && spec.tier === plan.tier
          ? ''
          : `report-spec (${spec.context_id}/${spec.tier}) 与 plan (${plan.context_id}/${plan.tier}) 不一致`,
      );

      // Unique IDs in facts, judgments, sections
      const factIds = spec.facts.map((f) => f.fact_id);
      const judgmentIds = spec.judgments.map((j) => j.judgment_id);
      const sectionIds = spec.sections.map((s) => s.id);
      record('fact_ids_unique', 'fact_id values are unique', new Set(factIds).size === factIds.length);
      record('judgment_ids_unique', 'judgment_id values are unique', new Set(judgmentIds).size === judgmentIds.length);
      record('section_ids_unique', 'section id values are unique', new Set(sectionIds).size === sectionIds.length);

      const factMap = new Map(spec.facts.map((f) => [f.fact_id, f]));
      const judgmentMap = new Map(spec.judgments.map((j) => [j.judgment_id, j]));
      const sectionIdSet = new Set(sectionIds);

      // Gate 3b: Scalar metric bindings & contract-vs-result confusion check
      const metricConfusions = [];
      const metricErrors = [];
      for (const [mId, m] of Object.entries(spec.metrics)) {
        const resEntry = results.results[m.result_id];
        if (!resEntry) {
          if (contractIds.has(m.result_id)) {
            metricConfusions.push(`metrics.${mId}.result_id="${m.result_id}" 误填了 contract_id（应绑定 analysis-results.results 中的具体 scalar result_id）`);
          } else {
            metricErrors.push(`metrics.${mId}.result_id="${m.result_id}" 在 analysis-results.json 中不存在`);
          }
          continue;
        }
        if (resEntry.kind !== 'scalar') {
          metricErrors.push(`metrics.${mId}.result_id="${m.result_id}" 的 kind 是 ${resEntry.kind}，标量指标只能绑定 scalar`);
        }
        if (m.unit === '%' && m.format !== 'percent') {
          metricErrors.push(`metrics.${mId} 使用 unit="%" 时必须声明 format="percent"`);
        }
        if (m.format === 'percent' && !m.input_scale) {
          metricErrors.push(`metrics.${mId} 声明 format="percent" 时必须指定 input_scale="fraction"|"percent"`);
        }
      }

      // Also check contract-vs-result confusion in facts/judgments/charts result_refs
      const checkRefClosure = (ownerLabel, refs) => {
        const missing = [];
        for (const id of refs ?? []) {
          if (!resultIds.has(id)) {
            if (contractIds.has(id)) {
              metricConfusions.push(`${ownerLabel} 的 result_refs 误填了 contract_id "${id}"`);
            } else {
              missing.push(`${ownerLabel}:${id}`);
            }
          }
        }
        return missing;
      };
      const missingResultRefs = [
        ...spec.facts.flatMap((f) => checkRefClosure(`fact(${f.fact_id})`, f.result_refs)),
        ...spec.judgments.flatMap((j) => checkRefClosure(`judgment(${j.judgment_id})`, j.result_refs)),
        ...spec.sections.flatMap((s) => (s.charts ?? []).flatMap((c) => checkRefClosure(`chart(${c.view_id})`, c.result_refs))),
      ];

      if (metricConfusions.length > 0) {
        record(
          'metric_contract_result_confusion',
          'metric contracts and result bindings remain strictly separated',
          false,
          metricConfusions.join('；'),
        );
      } else {
        record('metric_contract_result_separation', 'metric contracts and result bindings remain strictly separated', true);
      }
      record(
        'report_metric_and_result_refs_close',
        'report scalar metric bindings and result_refs resolve',
        metricErrors.length === 0 && missingResultRefs.length === 0,
        [...metricErrors, ...missingResultRefs].join('；'),
      );

      // Gate 6a: Fact/Judgment closure & failed fact ban & action integrity
      const missingFactRefs = [];
      const failedFactUsages = [];
      for (const j of spec.judgments) {
        for (const fid of j.fact_refs) {
          const f = factMap.get(fid);
          if (!f) {
            missingFactRefs.push(`${j.judgment_id}->${fid}`);
          } else if (f.robustness_status === 'failed') {
            failedFactUsages.push(`${j.judgment_id}->${fid}`);
          }
        }
      }
      for (const s of spec.sections) {
        for (const fid of s.fact_refs ?? []) {
          const f = factMap.get(fid);
          if (!f) missingFactRefs.push(`section(${s.id})->${fid}`);
          else if (f.robustness_status === 'failed') failedFactUsages.push(`section(${s.id})->${fid}`);
        }
      }
      record(
        'fact_refs_close',
        'judgment and section fact_refs resolve to facts[]',
        missingFactRefs.length === 0,
        missingFactRefs.join(', '),
      );
      record(
        'failed_fact_in_judgment',
        'failed facts never enter judgments or report sections',
        failedFactUsages.length === 0,
        failedFactUsages.length ? `robustness_status="failed" 的事实禁止进入判断或正文：${failedFactUsages.join(', ')}` : '',
      );

      const actionViolations = [];
      for (const j of spec.judgments) {
        if (['direct', 'test-first', 'data-needed'].includes(j.action_status) && isBlank(j.action)) {
          actionViolations.push(`${j.judgment_id}: action_status=${j.action_status} 必须填写非空 action`);
        }
        if (j.claim_status === 'exploratory' && j.action_status === 'direct') {
          actionViolations.push(`${j.judgment_id}: claim_status="exploratory" 禁止升级为 action_status="direct"`);
        }
      }
      record(
        'judgment_action_integrity',
        'judgment action_status and exploratory discipline hold',
        actionViolations.length === 0,
        actionViolations.join('；'),
      );

      // Hero & Section judgment references + optional title/status consistency
      const allJudgmentRefs = [
        spec.hero.judgment_id,
        ...spec.hero.conclusions.map((c) => c.judgment_id),
        ...spec.sections.map((s) => s.judgment_id),
      ];
      const missingJudgments = allJudgmentRefs.filter((id) => !judgmentMap.has(id));
      record(
        'judgment_refs_close',
        'hero, conclusions, and sections reference declared judgments[]',
        missingJudgments.length === 0,
        missingJudgments.join(', '),
      );

      const badTargets = spec.hero.conclusions.filter((c) => !sectionIdSet.has(c.target)).map((c) => c.target);
      record(
        'conclusion_targets_close',
        'hero conclusions target existing section ids',
        badTargets.length === 0,
        badTargets.join(', '),
      );

      const titleConsistency = checkJudgmentTitleConsistency(spec);
      for (const w of titleConsistency.warnings) {
        warnings.push(w);
      }
      record(
        'judgment_title_consistency',
        'hero, conclusions, and sections anchor cleanly to judgments[] without status, metric, or direction drift',
        titleConsistency.valid,
        titleConsistency.errors.join('；'),
      );

      // Gate 4: Unbound raw prose numbers & {{metric:*}} token validity / duplicate unit check
      const metricTokenRe = /\{\{metric:([a-z][a-z0-9_-]*)\}\}/g;
      const unknownTokens = [];
      const dupUnits = [];
      const unboundProse = [];

      const inspectProseField = (label, value, { checkUnbound = true } = {}) => {
        if (isBlank(value)) return;
        const str = String(value);
        for (const m of str.matchAll(metricTokenRe)) {
          const metric = spec.metrics[m[1]];
          if (!metric) {
            unknownTokens.push(`${label}: {{metric:${m[1]}}}`);
            continue;
          }
          const unit = metric.format === 'percent' ? '%' : (metric.unit ?? '');
          if (unit) {
            const tail = str.slice(m.index + m[0].length);
            const escapedUnit = unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (new RegExp(`^\\s*${escapedUnit}`).test(tail)) {
              dupUnits.push(`${label}: {{metric:${m[1]}}} 后重复单位 "${unit}"`);
            }
          }
        }
        if (checkUnbound) {
          const rawNums = findUnboundProseNumbers(str);
          if (rawNums.length > 0) {
            unboundProse.push(`${label}: [${rawNums.join(', ')}]`);
          }
        }
      };

      inspectProseField('hero.headline', spec.hero.headline);
      inspectProseField('hero.answer', spec.hero.answer);
      inspectProseField('hero.action', spec.hero.action);
      inspectProseField('hero.limitation', spec.hero.limitation);
      (spec.hero.evidence ?? []).forEach((v, i) => inspectProseField(`hero.evidence[${i}]`, v));
      (spec.hero.conclusions ?? []).forEach((c, i) => {
        inspectProseField(`hero.conclusions[${i}].title`, c.title);
        inspectProseField(`hero.conclusions[${i}].summary`, c.summary);
      });
      spec.facts.forEach((f) => {
        inspectProseField(`facts.${f.fact_id}.title`, f.title);
        inspectProseField(`facts.${f.fact_id}.text`, f.text);
      });
      spec.judgments.forEach((j) => {
        inspectProseField(`judgments.${j.judgment_id}.title`, j.title);
        inspectProseField(`judgments.${j.judgment_id}.interpretation`, j.interpretation);
        inspectProseField(`judgments.${j.judgment_id}.decision_change`, j.decision_change);
        inspectProseField(`judgments.${j.judgment_id}.limitation`, j.limitation);
        inspectProseField(`judgments.${j.judgment_id}.action`, j.action);
        (j.counterevidence ?? []).forEach((c, i) => inspectProseField(`judgments.${j.judgment_id}.counterevidence[${i}]`, c));
      });
      spec.sections.forEach((s) => {
        inspectProseField(`sections.${s.id}.title`, s.title);
        inspectProseField(`sections.${s.id}.lede`, s.lede);
        if (s.table && Array.isArray(s.table.rows)) {
          s.table.rows.forEach((row, rIdx) => {
            if (!Array.isArray(row)) return;
            row.forEach((cell, cIdx) => {
              if (typeof cell === 'string') {
                inspectProseField(`sections.${s.id}.table.rows[${rIdx}][${cIdx}]`, cell);
              }
            });
          });
        }
      });
      (spec.next_steps ?? []).forEach((v, i) => inspectProseField(`next_steps[${i}]`, v));

      const unboundKpis = [];
      (spec.hero.kpis ?? []).forEach((k, i) => {
        if (k.metric) {
          if (!spec.metrics[k.metric]) unknownTokens.push(`hero.kpis[${i}].metric=${k.metric}`);
        } else if (k.value !== undefined && /\d/.test(String(k.value))) {
          unboundKpis.push(`hero.kpis[${i}]("${k.label}") 使用裸数字 value=${k.value} 而未绑定 metric`);
        }
        inspectProseField(`hero.kpis[${i}].note`, k.note, { checkUnbound: false });
      });

      record(
        'metric_tokens_valid',
        'all {{metric:*}} tokens resolve without duplicate units',
        unknownTokens.length === 0 && dupUnits.length === 0,
        [...unknownTokens, ...dupUnits].join('；'),
      );
      record(
        'unbound_prose_number',
        'prose fields contain zero unbound raw numbers outside {{metric:*}}',
        unboundProse.length === 0,
        unboundProse.length
          ? `正文存在未绑定 {{metric:*}} 占位符的手写裸数字（请绑定到 analysis-results.json 的指标）：${unboundProse.join('；')}`
          : '',
      );
      if (unboundKpis.length > 0) {
        record('kpi_unbound_value', 'hero KPIs bind scalar metrics instead of raw numeric values', false, unboundKpis.join('；'));
      }

      // Gate 5: Charts & planned_views[] closure
      const charts = spec.sections.flatMap((s) => s.charts ?? []);
      const planViewMap = new Map(plan.planned_views.map((v) => [v.view_id, v]));
      const renderedViewIds = new Set(charts.map((c) => c.view_id));

      const nonRetainedCharts = charts
        .filter((c) => {
          const pv = planViewMap.get(c.view_id);
          return !pv || !['keep', 'appendix'].includes(pv.status);
        })
        .map((c) => `${c.view_id}(status=${planViewMap.get(c.view_id)?.status ?? 'undeclared'})`);
      record(
        'chart_view_not_retained',
        'all rendered charts bind keep/appendix planned_views',
        nonRetainedCharts.length === 0,
        nonRetainedCharts.length ? `图表绑定了未声明或已拒绝的 view_id：${nonRetainedCharts.join(', ')}` : '',
      );

      const omittedKeepViews = plan.planned_views
        .filter((v) => v.status === 'keep' && !renderedViewIds.has(v.view_id) && isBlank(v.omission_reason))
        .map((v) => v.view_id);
      record(
        'planned_view_omitted',
        'all keep planned_views are rendered or explain omission_reason',
        omittedKeepViews.length === 0,
        omittedKeepViews.length
          ? `planned_views 中 status="keep" 的视图未呈现在 charts[] 中且缺少 omission_reason：${omittedKeepViews.join(', ')}`
          : '',
      );

      const chartSeries = charts.map((c) => results.results[c.data_ref]);
      record(
        'chart_series_resolve',
        'chart data_ref bindings resolve to non-empty series',
        chartSeries.every((r) => r?.kind === 'series' && Array.isArray(r.value) && r.value.length > 0),
      );
      const invalidReadingGuides = charts
        .filter((c) => c.reading_guide !== undefined && c.reading_guide !== null && !formatReadingGuide(c.reading_guide))
        .map((c) => c.view_id);
      record(
        'chart_reading_guides',
        'optional chart reading_guide (when provided) is non-empty string or valid legacy object',
        invalidReadingGuides.length === 0,
        invalidReadingGuides.length ? `图表 reading_guide 非法或为空：${invalidReadingGuides.join(', ')}` : '',
      );
      let expectedChartHashes = [];
      try {
        expectedChartHashes = charts.map((c, i) => {
          if (chartSeries[i]?.kind !== 'series') throw new Error(`missing series for ${c.data_ref}`);
          return sha256(JSON.stringify(extractChartValues(c.type, chartSeries[i].value)));
        });
        record('chart_series_shapes_valid', 'chart series numeric shapes are valid and finite', true);
      } catch (err) {
        record('chart_series_shapes_valid', 'chart series numeric shapes are valid and finite', false, err.message);
      }

      // Gate 6b: Classification audit (behavioral trigger + record_id/row_id binding + chance-corrected kappa/macro-F1 + exploratory lock)
      validateClassificationGate(runDir, plan, spec, manifest, record, warnings);

      // Gate 6c: Cross-box Quali evidence_refs[] resolution, evidence_role & provenance anti-laundering check
      const qualiEvRes = resolveQualiEvidenceRefs(runDir, spec);
      if (qualiEvRes.citedCount > 0) {
        const fileIntegrityErrors = qualiEvRes.fileIntegrityErrors ?? qualiEvRes.integrityErrors;
        const roleViolations = qualiEvRes.roleViolations ?? [];
        if (fileIntegrityErrors.length > 0) {
          record(
            'quali_evidence_integrity',
            'imported Quali verified_analysis evidence-index.json integrity',
            false,
            fileIntegrityErrors.join('；'),
          );
        }
        record(
          'quali_evidence_not_found',
          'all cited Quali evidence_refs resolve to imported verified_analysis evidence-index.json',
          qualiEvRes.missing.length === 0,
          qualiEvRes.missing.length
            ? `report-spec.json 引用了未在已导入 Quali verified_analysis (evidence-index.json) 中登记的 evidence_id：${qualiEvRes.missing.join(', ')}`
            : '',
        );
        record(
          'quali_evidence_invalid_role',
          'cited Quali evidence_refs carry valid non-empty, non-unassigned evidence_role',
          roleViolations.length === 0,
          roleViolations.length
            ? `禁止跨箱引用未分配或空白 evidence_role（不得为空或 "unassigned"）的定性原音证据：${roleViolations.join('；')}`
            : '',
        );
        record(
          'quali_evidence_summary_forbidden',
          'cited Quali evidence_refs never launder provenance=unverified_summary sources across boxes',
          qualiEvRes.summaryViolations.length === 0,
          qualiEvRes.summaryViolations.length
            ? `禁止跨箱引用 provenance="unverified_summary" 的定性原音证据（禁止洗白无原件摘要）：${qualiEvRes.summaryViolations.join('；')}`
            : '',
        );
        if (
          fileIntegrityErrors.length === 0
          && qualiEvRes.missing.length === 0
          && roleViolations.length === 0
          && qualiEvRes.summaryViolations.length === 0
        ) {
          record(
            'quali_evidence_refs_resolved',
            'all cited Quali evidence_refs traced cleanly to verified source/verified_derived evidence',
            true,
            `${qualiEvRes.resolved.size} 条定性原音证据已回源核验`,
          );
        }
      }

      // Gate 8a: Plan Sign-off confirmation scope presence
      const methodologyText = (spec.methodology ?? [])
        .map((m) => `${m.title} ${Array.isArray(m.content) ? m.content.join(' ') : m.content}`)
        .join('\n');
      const hasConfirmationScope = !isBlank(spec.confirmation_scope)
        || !isBlank(plan.confirmation_scope)
        || CONFIRMATION_SCOPE_RE.test(methodologyText);
      record(
        'confirmation_scope_missing',
        'report or plan records Plan Sign-off confirmation scope for methodology',
        hasConfirmationScope,
        hasConfirmationScope
          ? ''
          : '缺少方案确认（Plan Sign-off）范围（请在 plan.confirmation_scope、report-spec.confirmation_scope 或 methodology[] 中用一句话写明批准了什么、未批准什么）',
      );

      // Gate 8b: Causal identification diagnostic verification & causal overclaim / exploratory downgrade guard
      const collectCausalOverclaims = () => {
        const hits = [];
        for (const f of spec.facts) {
          if (f.evidence_level === 'causal') {
            hits.push(`facts.${f.fact_id}.evidence_level="causal"`);
          }
          for (const h of findCausalOverclaims(`${f.title}。${f.text}`)) {
            hits.push(`facts.${f.fact_id}: "${h}"`);
          }
        }
        for (const j of spec.judgments) {
          for (const h of findCausalOverclaims(`${j.title}。${j.interpretation}。${j.decision_change}`)) {
            hits.push(`judgments.${j.judgment_id}: "${h}"`);
          }
        }
        for (const h of findCausalOverclaims(`${spec.hero.headline ?? ''}。${spec.hero.answer}`)) {
          hits.push(`hero: "${h}"`);
        }
        for (const c of spec.hero.conclusions ?? []) {
          for (const h of findCausalOverclaims(c.title ?? '')) {
            hits.push(`conclusion(${c.judgment_id}): "${h}"`);
          }
        }
        for (const s of spec.sections ?? []) {
          for (const h of findCausalOverclaims(s.title ?? '')) {
            hits.push(`section(${s.id}): "${h}"`);
          }
        }
        return hits;
      };

      const declaredCausal = hasDeclaredCausalDesign(plan);
      let causalVerified = false;
      let diagCheck = null;
      if (declaredCausal) {
        diagCheck = evaluateCausalDiagnostics(plan, results);
        causalVerified = diagCheck.ok;
      }

      if (causalVerified) {
        record(
          'causal_diagnostics_verified',
          'declared causal_design is backed by verified diagnostic evidence in analysis-results.json',
          true,
          `causal_design=${plan.causal_design} 已核验诊断凭证：${diagCheck.evidence.join(', ')}`,
        );
      } else {
        const causalHits = collectCausalOverclaims();
        if (declaredCausal) {
          const nonExploratoryJudgments = spec.judgments.filter(
            (j) => j.claim_status !== 'exploratory' || j.action_status === 'direct',
          );
          const honestlyDowngraded = spec.judgments.length > 0
            && causalHits.length === 0
            && nonExploratoryJudgments.length === 0;

          if (honestlyDowngraded) {
            warnings.push(
              `plan.causal_design="${plan.causal_design}" 因果诊断未达标或缺失（${diagCheck.reason}）；全篇已退回观察性关联表述且全部判断已锁定为探索性降级（claim_status="exploratory"），按探索性复盘放行`,
            );
            record(
              'causal_exploratory_downgrade',
              'unverified causal_design honestly downgraded to observational wording and claim_status=exploratory',
              true,
              `causal_design=${plan.causal_design} 诊断未达标，已锁定全部判断为 exploratory 且零因果越界词`,
            );
          } else {
            record(
              'causal_diagnostics_missing',
              'declared causal_design is backed by verified diagnostic evidence in analysis-results.json',
              false,
              diagCheck.reason,
            );
            if (nonExploratoryJudgments.length > 0) {
              record(
                'causal_exploratory_lock',
                'unverified causal_design locks judgments to claim_status=exploratory and non-direct action_status',
                false,
                `plan.causal_design="${plan.causal_design}" 的因果诊断未通过或缺失，必须退回观察性关联表述并将全部判断锁定为 claim_status="exploratory"（且禁止 action_status="direct"）：${nonExploratoryJudgments.map((j) => `${j.judgment_id}(claim_status=${j.claim_status}, action_status=${j.action_status})`).join(', ')}`,
              );
            }
          }
        }
        record(
          'causal_overclaim',
          'observational or unverified-causal analysis avoids unqualified causal overclaims',
          causalHits.length === 0,
          causalHits.length
            ? (declaredCausal
              ? `当前方案虽声明 causal_design="${plan.causal_design}" 但缺少已通过的因果诊断凭证，仍禁止断言因果结论：${causalHits.join('；')}`
              : `当前方案未声明实验/准实验因果识别设计（causal_design），禁止断言因果结论：${causalHits.join('；')}`)
            : '',
        );
      }

      if (stage === 'preflight') {
        record('preflight_ready', 'preflight does not require rendered files', true);
      }

      if (stage === 'final') {
        const hasHtml = exists('analysis-report.html');
        const hasMd = exists('analysis-report.md');
        record('report_html_present', 'analysis-report.html present', hasHtml, hasHtml ? '' : '缺少 analysis-report.html（请先运行 quanti.mjs render）');
        record('report_md_present', 'analysis-report.md present', hasMd, hasMd ? '' : '缺少 analysis-report.md（请先运行 quanti.mjs render）');

        let compiledExpected = null;
        let compileError = null;
        if (hasHtml || hasMd) {
          try {
            const templatePath = path.join(ROOT, 'assets', 'report-shell.html');
            compiledExpected = compileReportArtifacts({
              specText: raw('report-spec.json'),
              resultsText: raw('analysis-results.json'),
              planText: raw('plan.json'),
              spec,
              results,
              plan,
              templateHtml: fs.readFileSync(templatePath, 'utf8'),
              qualiEvidence: qualiEvRes.resolved,
              qualiCitedCount: qualiEvRes.citedCount,
            });
            if (!compiledExpected.valid) {
              compileError = compiledExpected.error === 'external_dependency'
                ? `模板存在外部依赖：${(compiledExpected.externals || []).map((e) => e.message).join(' / ')}`
                : `模板存在未解析占位符：${(compiledExpected.unresolved || []).join(' ')}`;
              compiledExpected = null;
            }
          } catch (err) {
            compileError = err.message;
          }
        }

        if (hasHtml) {
          const html = raw('analysis-report.html');
          const readMeta = (name) => html.match(new RegExp(`<meta\\s+name=["']${name}["']\\s+content=["']([^"']+)["']`, 'i'))?.[1];
          for (const [metaName, fileName] of [
            ['quanti-spec-sha256', 'report-spec.json'],
            ['quanti-results-sha256', 'analysis-results.json'],
            ['quanti-plan-sha256', 'plan.json'],
          ]) {
            const actual = readMeta(metaName);
            const expectedHash = sha256(raw(fileName));
            record(
              `html_${metaName.replaceAll('-', '_')}`,
              `HTML ${metaName.replace('quanti-', '')} fingerprint`,
              actual === expectedHash,
              actual === expectedHash ? '' : `期望 ${expectedHash}，实际 ${actual ?? '缺失'}`,
            );
          }
          const artVer = readMeta('artifact-version');
          record(
            'html_artifact_version',
            'HTML includes deterministic artifact-version meta anchor',
            Boolean(artVer && /^sha256:[a-f0-9]{16,64}$/.test(artVer)),
            artVer ? '' : '缺少 <meta name="artifact-version" content="sha256:...">',
          );

          record(
            'html_basic_structure',
            'HTML basic structure',
            /<!doctype html>/i.test(html) && /<main[\s>]/i.test(html) && /<h1[\s>]/i.test(html),
          );

          const reportCheck = validateReportHtml(html, { path: file('analysis-report.html') });
          for (const w of reportCheck.warnings) {
            warnings.push(`analysis-report.html: [${w.code}] ${w.message}`);
          }
          record(
            'html_offline_contract',
            'analysis-report.html satisfies the offline contract',
            reportCheck.valid,
            (reportCheck.errors || []).map((e) => `[${e.code}] ${e.message}`).join('；'),
          );

          const hasUnresolvedHtml = /\{\{[A-Z0-9_:.-]+\}\}|(?:>\s*|=["'])(?:NaN|Infinity|undefined|null|\[object Object\])(?:\s*<|["'])/i.test(html);
          record('html_no_unresolved_output', 'HTML contains no unresolved tokens or NaN/undefined artifacts', !hasUnresolvedHtml);

          const renderedHashes = [...html.matchAll(/class="chart-card"[^>]*data-render-values-sha256="([a-f0-9]{64})"/g)].map((m) => m[1]);
          const chartsMatch = expectedChartHashes.length === renderedHashes.length
            && renderedHashes.every((v, i) => v === expectedChartHashes[i]);
          record(
            'html_chart_render_fingerprints',
            'rendered chart values match result series',
            chartsMatch,
            chartsMatch ? '' : `渲染图数量或逐点哈希不匹配（期望 ${expectedChartHashes.length} 张，实得 ${renderedHashes.length} 张）`,
          );

          if (compiledExpected) {
            const actualHtmlSha = sha256(html);
            const htmlByteMatch = html === compiledExpected.html && actualHtmlSha === compiledExpected.htmlSha256;
            record(
              'html_sync_mismatch',
              'analysis-report.html matches deterministic single-source compile (byte-exact SHA-256)',
              htmlByteMatch,
              htmlByteMatch
                ? ''
                : `analysis-report.html 与 report-spec.json 单源重编产物不一致（期望 sha256=${compiledExpected.htmlSha256}，磁盘 sha256=${actualHtmlSha}；禁止直接手改 HTML，请修改 report-spec.json 后重新执行 quanti.mjs render）`,
            );
          } else {
            record('html_compile_check', 'HTML single-source compile verification', false, compileError || 'unable to recompile HTML');
          }
        }

        if (hasMd) {
          const actualMd = raw('analysis-report.md');
          const hasUnresolvedMd = /\{\{metric:[a-z0-9_-]*\}\}|\{\{(?:REPORT_CONTENT|REPORT_STYLE|REPORT_FINGERPRINTS|TITLE)\}\}|\b(?:NaN|Infinity|undefined)\b|\[object Object\]/i.test(actualMd);
          record('markdown_no_unresolved_output', 'Markdown contains no unresolved tokens or NaN/undefined artifacts', !hasUnresolvedMd);

          if (compiledExpected) {
            const expectedMd = compiledExpected.markdown;
            const expectedNumbers = new Set(findUnboundProseNumbers(expectedMd).map((n) => n.replace(/,/g, '')));
            const actualNumbers = findUnboundProseNumbers(actualMd).map((n) => n.replace(/,/g, ''));
            const driftedNumbers = [...new Set(actualNumbers.filter((n) => !expectedNumbers.has(n)))];
            record(
              'markdown_number_drift',
              'rendered Markdown numbers match compiled single-source metrics and series',
              driftedNumbers.length === 0,
              driftedNumbers.length
                ? `analysis-report.md 中出现与单一事实源不符的漂移数字：${driftedNumbers.join(', ')}（禁止直接手改 Markdown，请修改 report-spec.json 后重新执行 quanti.mjs render）`
                : '',
            );
            const actualMdSha = sha256(actualMd);
            const mdByteMatch = actualMd === expectedMd && actualMdSha === compiledExpected.markdownSha256;
            record(
              'markdown_sync_mismatch',
              'analysis-report.md stays in exact sync with report-spec.json single-source compile (byte-exact SHA-256)',
              mdByteMatch,
              mdByteMatch
                ? ''
                : `analysis-report.md 与 report-spec.json 单源编译产物不一致（期望 sha256=${compiledExpected.markdownSha256}，磁盘 sha256=${actualMdSha}；请回写 report-spec.json 后运行 quanti.mjs render 重新编译）`,
            );
          } else {
            record('markdown_compile_check', 'Markdown single-source compile verification', false, compileError || 'unable to recompile Markdown');
          }
        }
      }
    }
  }

  let handoff = null;
  if (stage === 'final' && errors.length === 0 && !options.noHandoff) {
    handoff = await registerVerifiedAnalysisHandoff(
      runDir,
      { profile, plan, spec, results, manifest },
      options,
      record,
      warnings,
    );
  }

  return {
    valid: errors.length === 0,
    stage,
    run_dir: runDir,
    checks,
    warnings,
    errors,
    handoff,
  };
}

export function formatCheckReport(report, asJson = false) {
  if (asJson) return JSON.stringify(report, null, 2);
  const lines = [];
  for (const c of report.checks) {
    lines.push(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
  }
  for (const w of report.warnings) {
    lines.push(`WARN ${w}`);
  }
  if (!report.valid) {
    lines.push(`FAIL QuantiBox ${report.stage} check (${report.errors.length} failure(s) out of ${report.checks.length} checks).`);
  } else {
    lines.push(`PASS official QuantiBox ${report.stage} check (${report.checks.length} checks). It proves contracts, bindings, guardrails, and rendering integrity.`);
  }
  return lines.join('\n');
}

export async function runCheckCommand(argv) {
  const parsed = parseStrictArgs(argv, {
    booleans: ['--register-handoff', '--no-handoff', '--json'],
    values: ['--stage', '--provenance'],
  });
  if (parsed.help) return { code: 0, stdout: CHECK_HELP.trimEnd() };

  const runDir = parsed.positionals[0] ?? '.';
  const stage = strFlag(parsed.flags, '--stage') ?? 'auto';
  const quickProvenance = strFlag(parsed.flags, '--provenance');
  if (quickProvenance !== undefined && !VALID_QUICK_PROVENANCES.has(quickProvenance)) {
    cliFail(`非法 --provenance "${quickProvenance}"；source-index/4.0.0 原始输入允许：source`);
  }

  const report = await checkRun(runDir, {
    stage,
    registerHandoff: Boolean(parsed.flags['--register-handoff']),
    noHandoff: Boolean(parsed.flags['--no-handoff']),
    quickProvenance,
  });

  return {
    code: report.valid ? 0 : 1,
    stdout: formatCheckReport(report, Boolean(parsed.flags['--json'])),
  };
}
