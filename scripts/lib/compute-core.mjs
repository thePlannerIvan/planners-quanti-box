/**
 * planners-quanti-box 可复现计算执行与 computation_trace 哈希绑定深模块。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cliFail, parseStrictArgs, strFlag } from './cli-args.mjs';
import { writeJson } from './data.mjs';
import {
  finalizeDerivedWriteback,
  prepareDerivedWritebackContext,
  verifyEnrichedDatasetTrace,
} from './derived-merge.mjs';
import { findNonFiniteValues, toPosix } from './io-utils.mjs';
import { canonical as canonicalJson, sha256, sha256File } from './json-hash.mjs';
import { loadAndValidateSchema } from './schema.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_SCHEMA = path.resolve(HERE, '../../contracts/analysis-results.schema.json');

const FORBIDDEN_POINT_BINDINGS = new Set([
  'metric', 'x_metric', 'y_metric', 'size_metric',
  'start_metric', 'end_metric', 'low_metric', 'mid_metric', 'high_metric',
]);

export const COMPUTE_HELP = `用法：
  node scripts/quanti.mjs compute --script <work/compute.py|mjs> --run-dir <dir> [--out <analysis-results.json>] [--out-dataset <enriched-dataset.jsonl>] [--base-table <table_id>] [--conflict-prefix <prefix>] [-- <脚本附加参数>]
  node scripts/quanti.mjs compute --verify --run-dir <dir> [--out <analysis-results.json>]

选项：
  --script <path>                 待执行的 Python (.py) 或 Node (.mjs/.js/.cjs) 分析脚本
  --run-dir <dir>                 分析运行目录（自动绑定 data-profile.json / dataset-manifest.json / plan.json）
  --out <path>                    输出或验真的 analysis-results.json 路径（默认 <run-dir>/analysis-results.json）
  --out-dataset <path>            行级衍生列合并后的不可变富化快照路径（脚本写出 QUANTI_DERIVED_OUT 时默认 <run-dir>/enriched-dataset.jsonl）
  --base-table <table_id>         多表规范化时指定待富化的基表 table_id（单表自动解析）
  --conflict-prefix <prefix>      可选：当衍生列与上游非原始派生列重名时统一加前缀避让（原始/系统列始终禁止覆盖）
  --transformation-version <str>  转换/计算版本号（若脚本未写则自动填入）
  --python <bin>                  指定 Python 解释器（默认 QUANTI_PYTHON 或 python3）
  --verify                        仅做确定性验真（校核 results_sha256、script_sha256、上游快照与 enriched_dataset 绑定）
  --help, -h                      显示帮助

行级衍生列瘦写出协议：
  compute 仅通过环境变量 QUANTI_DERIVED_OUT（不通过 argv，兼容严格 argparse 模板）向脚本提供临时 JSONL 路径。
  脚本按行写出 { "record_id": "...", "<derived_col>": <primitive|array|null> }（可选首行 { "__meta__": { "exploratory_columns": [...] } }），
  由 compute 确定性左连接合并回不可变 normalize 基表（未命中行补 null，拦截重复/未知 record_id、NaN/Infinity 与原列覆盖），
  将哈希与 exploratory_columns（未通过 classification-audit.json 时自动写入）锁入 computation_trace.enriched_dataset，
  并由 check --stage final 自动登记为 verified-analysis.json 的 role="analysis_dataset" 供定性箱反向消费。
`;

export { canonicalJson };

export function computeResultsSha256(doc) {
  const payload = {
    schema_version: doc.schema_version,
    input: doc.input,
    results: doc.results,
  };
  return sha256(Buffer.from(canonicalJson(payload), 'utf8'));
}

function findForbiddenSeriesKeys(value, at = 'value', out = []) {
  if (Array.isArray(value)) {
    value.forEach((v, i) => findForbiddenSeriesKeys(v, `${at}[${i}]`, out));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_POINT_BINDINGS.has(k)) out.push(`${at}.${k}`);
      if (k === 'segments' || k === 'points') findForbiddenSeriesKeys(v, `${at}.${k}`, out);
    }
  }
  return out;
}

const MATERIALIZED_RATIO_KEYS = [
  'value', 'ratio', 'rate', 'percentage', 'pct', 'proportion', 'share', 'ratio_of_sums', 'mid',
];

export function findUnmaterializedRatioEntries(value, at = 'value', out = []) {
  if (Array.isArray(value)) {
    value.forEach((v, i) => findUnmaterializedRatioEntries(v, `${at}[${i}]`, out));
    return out;
  }
  if (value && typeof value === 'object') {
    const hasNum = typeof value.numerator === 'number' && Number.isFinite(value.numerator);
    const hasDen = typeof value.denominator === 'number' && Number.isFinite(value.denominator) && value.denominator !== 0;
    if (hasNum && hasDen) {
      const hasMaterialized = MATERIALIZED_RATIO_KEYS.some(
        (k) => typeof value[k] === 'number' && Number.isFinite(value[k]),
      );
      if (!hasMaterialized) {
        out.push(`${at} (numerator=${value.numerator}, denominator=${value.denominator})`);
      }
    }
    for (const [k, v] of Object.entries(value)) {
      if (v && typeof v === 'object') {
        findUnmaterializedRatioEntries(v, `${at}.${k}`, out);
      }
    }
  }
  return out;
}

function validateResultsGuardrails(doc) {
  const errors = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return ['analysis-results.json 顶层必须是 JSON 对象'];
  }
  if (doc.results && typeof doc.results === 'object') {
    for (const [id, entry] of Object.entries(doc.results)) {
      if (entry && typeof entry === 'object' && 'provenance' in entry) {
        errors.push(`results.${id} 使用了已禁止的重载字段 provenance；请改用 computation_trace`);
      }
      if (entry?.kind === 'series') {
        const badKeys = findForbiddenSeriesKeys(entry.value, `results.${id}.value`);
        for (const bk of badKeys) {
          errors.push(`series 序列点禁止附带标量覆盖绑定：${bk}`);
        }
        const unmat = findUnmaterializedRatioEntries(entry.value, `results.${id}.value`);
        for (const item of unmat) {
          errors.push(`比值条目缺少显式物化的标量比值/百分比字段（如 value / ratio / percentage，下游 fact-check surface 不再对 numerator/denominator 做特判）：${item}`);
        }
      }
    }
    const nonFinite = findNonFiniteValues(doc.results, 'results');
    errors.push(...nonFinite);
  }
  try {
    loadAndValidateSchema(RESULTS_SCHEMA, doc, 'analysis-results');
  } catch (err) {
    errors.push(err.message);
  }
  return errors;
}

function readRunDirBindings(absRunDir) {
  const bindings = {
    input_snapshot_sha256: null,
    dataset_manifest_sha256: null,
    plan_sha256: null,
  };
  const profilePath = path.join(absRunDir, 'data-profile.json');
  if (fs.existsSync(profilePath)) {
    const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
    if (profile?.snapshot?.sha256) bindings.input_snapshot_sha256 = profile.snapshot.sha256;
  }
  const manifestPath = path.join(absRunDir, 'dataset-manifest.json');
  if (fs.existsSync(manifestPath)) {
    bindings.dataset_manifest_sha256 = sha256File(manifestPath);
    if (!bindings.input_snapshot_sha256) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (manifest?.source_snapshot_sha256) bindings.input_snapshot_sha256 = manifest.source_snapshot_sha256;
    }
  }
  const planPath = path.join(absRunDir, 'plan.json');
  if (fs.existsSync(planPath)) {
    bindings.plan_sha256 = sha256File(planPath);
  }
  return bindings;
}

function resolveScriptPath(runDir, storedScriptPath) {
  if (path.isAbsolute(storedScriptPath)) return storedScriptPath;
  return path.resolve(runDir, storedScriptPath);
}

export function verifyComputationTrace(runDir, resultsPath) {
  const absRunDir = path.resolve(runDir);
  const absOut = path.resolve(resultsPath ?? path.join(absRunDir, 'analysis-results.json'));
  const errors = [];
  const checks = [];

  const record = (code, ok, detail) => {
    checks.push({ code, ok, detail });
    if (!ok) errors.push({ code, message: detail });
  };

  if (!fs.existsSync(absOut)) {
    record('results_missing', false, `找不到分析结果文件：${absOut}`);
    return { valid: false, errors, checks };
  }

  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(absOut, 'utf8'));
  } catch (err) {
    record('results_invalid_json', false, `analysis-results.json 不是合法 JSON：${err.message}`);
    return { valid: false, errors, checks };
  }

  const guardrailErrors = validateResultsGuardrails(doc);
  record('results_schema', guardrailErrors.length === 0, guardrailErrors.join('; ') || 'schema & guardrails ok');

  const trace = doc.computation_trace;
  if (!trace || typeof trace !== 'object') {
    record('computation_trace_missing', false, '缺少顶层 computation_trace（请通过 quanti.mjs compute 执行脚本生成并盖章）');
    return { valid: false, errors, checks };
  }

  record('exit_code_zero', trace.exit_code === 0, `exit_code=${trace.exit_code}`);

  const actualResultsHash = computeResultsSha256(doc);
  record(
    'results_hash_mismatch',
    actualResultsHash === trace.results_sha256,
    actualResultsHash === trace.results_sha256
      ? 'results_sha256 verified'
      : `analysis-results.json 内容已被手动修改或篡改（期望 ${trace.results_sha256}，实算 ${actualResultsHash}）`,
  );

  const absScript = resolveScriptPath(absRunDir, trace.script_path);
  if (!fs.existsSync(absScript) || !fs.statSync(absScript).isFile()) {
    record('script_missing', false, `计算脚本不存在：${trace.script_path}`);
  } else {
    const actualScriptHash = sha256File(absScript);
    record(
      'script_hash_mismatch',
      actualScriptHash === trace.script_sha256,
      actualScriptHash === trace.script_sha256
        ? 'script_sha256 verified'
        : `计算脚本在执行后发生漂移（记录 ${trace.script_sha256}，当前磁盘 ${actualScriptHash}）：${trace.script_path}`,
    );
  }

  const bindings = readRunDirBindings(absRunDir);
  if (bindings.input_snapshot_sha256 && trace.input_snapshot_sha256) {
    record(
      'snapshot_hash_mismatch',
      bindings.input_snapshot_sha256 === trace.input_snapshot_sha256,
      bindings.input_snapshot_sha256 === trace.input_snapshot_sha256
        ? 'input_snapshot_sha256 verified'
        : `输入快照已漂移（trace=${trace.input_snapshot_sha256}，当前=${bindings.input_snapshot_sha256}）`,
    );
  }
  if (bindings.dataset_manifest_sha256 && trace.dataset_manifest_sha256) {
    record(
      'manifest_hash_mismatch',
      bindings.dataset_manifest_sha256 === trace.dataset_manifest_sha256,
      bindings.dataset_manifest_sha256 === trace.dataset_manifest_sha256
        ? 'dataset_manifest_sha256 verified'
        : `dataset-manifest.json 已漂移（trace=${trace.dataset_manifest_sha256}，当前=${bindings.dataset_manifest_sha256}）`,
    );
  }
  if (bindings.plan_sha256) {
    const tracePlanSha = trace.plan_sha256 ?? null;
    const inputPlanSha = doc.input?.plan_sha256 ?? null;
    const planMatches = tracePlanSha === bindings.plan_sha256
      && (inputPlanSha === null || inputPlanSha === bindings.plan_sha256);
    record(
      'plan_hash_mismatch',
      planMatches,
      planMatches
        ? 'plan_sha256 verified'
        : tracePlanSha
          ? `plan.json 已漂移（trace=${tracePlanSha}，当前=${bindings.plan_sha256}）`
          : `run-dir 存在 plan.json，但 computation_trace 缺少 plan_sha256 绑定（请重新执行 quanti.mjs compute）`,
    );
  } else if (trace.plan_sha256) {
    record(
      'plan_hash_mismatch',
      false,
      `computation_trace 绑定了 plan_sha256=${trace.plan_sha256}，但当前 run-dir 缺少 plan.json`,
    );
  }

  if (trace.enriched_dataset) {
    verifyEnrichedDatasetTrace(absRunDir, trace.enriched_dataset, record);
  }

  return {
    valid: errors.length === 0,
    path: absOut,
    errors,
    checks,
  };
}

export function runComputeCommand(argv) {
  const parsed = parseStrictArgs(argv, {
    booleans: ['--verify'],
    values: [
      '--script',
      '--run-dir',
      '--out',
      '--out-dataset',
      '--base-table',
      '--conflict-prefix',
      '--transformation-version',
      '--python',
    ],
  });
  if (parsed.help) return { code: 0, stdout: COMPUTE_HELP.trimEnd() };

  const runDirOpt = strFlag(parsed.flags, '--run-dir');
  if (!runDirOpt) {
    cliFail(`compute 需要 --run-dir <dir>。\n\n${COMPUTE_HELP.trimEnd()}`);
  }
  const absRunDir = path.resolve(runDirOpt);
  if (!fs.existsSync(absRunDir) || !fs.statSync(absRunDir).isDirectory()) {
    cliFail(`找不到 --run-dir 目录：${absRunDir}`, 1);
  }

  const outOpt = strFlag(parsed.flags, '--out');
  const absOut = path.resolve(outOpt ?? path.join(absRunDir, 'analysis-results.json'));

  if (parsed.flags['--verify']) {
    const verification = verifyComputationTrace(absRunDir, absOut);
    return {
      code: verification.valid ? 0 : 1,
      stdout: JSON.stringify(verification, null, 2),
    };
  }

  const scriptOpt = strFlag(parsed.flags, '--script');
  if (!scriptOpt) {
    cliFail(`执行模式需要 --script <work/compute.py|mjs>（或使用 --verify 验真）。\n\n${COMPUTE_HELP.trimEnd()}`);
  }
  const absScript = path.resolve(scriptOpt);
  if (!fs.existsSync(absScript) || !fs.statSync(absScript).isFile()) {
    cliFail(`找不到计算脚本：${absScript}`, 1);
  }

  const outDatasetOpt = strFlag(parsed.flags, '--out-dataset') ?? null;
  const baseTableOpt = strFlag(parsed.flags, '--base-table') ?? null;
  const conflictPrefixOpt = strFlag(parsed.flags, '--conflict-prefix') ?? null;

  const ext = path.extname(absScript).toLowerCase();
  let runnerBin;
  let runtime;
  if (ext === '.py') {
    runnerBin = strFlag(parsed.flags, '--python') || process.env.QUANTI_PYTHON || 'python3';
    runtime = 'python3';
  } else if (['.mjs', '.js', '.cjs'].includes(ext)) {
    runnerBin = process.execPath;
    runtime = 'node';
  } else {
    cliFail(`不支持的计算脚本扩展名 "${ext}"；仅支持 .py / .mjs / .js / .cjs`);
  }

  const writebackCtx = prepareDerivedWritebackContext({
    absRunDir,
    absOut,
    absScript,
    outDatasetOpt,
    baseTableOpt,
    conflictPrefixOpt,
  });

  const scriptSha256 = sha256File(absScript);
  const bindings = readRunDirBindings(absRunDir);

  // Store clean relative script_path when inside runDir, otherwise relative to runDir
  const storedScriptPath = toPosix(path.relative(absRunDir, absScript));
  const extraArgs = parsed.passthrough || [];
  const childArgs = [absScript, '--run-dir', absRunDir, '--out', absOut, ...extraArgs];
  const displayCommand = [
    runtime,
    storedScriptPath,
    '--run-dir',
    '.',
    '--out',
    toPosix(path.relative(absRunDir, absOut)),
    ...extraArgs,
  ].join(' ');

  // Unconditionally remove any stale output BEFORE running so an empty/no-op script can NEVER re-stamp old results
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  if (fs.existsSync(absOut)) {
    fs.rmSync(absOut, { force: true });
  }

  const derivedTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-derived-'));
  const derivedTmpPath = path.join(derivedTmpDir, 'derived-columns.jsonl');
  let stampedOutput = false;

  try {
    const env = {
      ...process.env,
      QUANTI_RUN_DIR: absRunDir,
      QUANTI_OUT: absOut,
      QUANTI_DERIVED_OUT: derivedTmpPath,
      ...(fs.existsSync(path.join(absRunDir, 'dataset-manifest.json'))
        ? { QUANTI_MANIFEST: path.join(absRunDir, 'dataset-manifest.json') }
        : {}),
      ...(fs.existsSync(path.join(absRunDir, 'data-profile.json'))
        ? { QUANTI_PROFILE: path.join(absRunDir, 'data-profile.json') }
        : {}),
    };

    const proc = spawnSync(runnerBin, childArgs, {
      cwd: absRunDir,
      env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });

    if (proc.error) {
      cliFail(`无法启动计算脚本（${runnerBin}）：${proc.error.message}`, 1);
    }
    if (proc.status !== 0) {
      cliFail(
        `计算脚本执行失败（exit ${proc.status}）：\n${(proc.stderr || proc.stdout || '').trim()}`,
        1,
      );
    }

    let emitted;
    const wroteFreshFile = fs.existsSync(absOut) && fs.statSync(absOut).size > 0;
    if (wroteFreshFile) {
      try {
        emitted = JSON.parse(fs.readFileSync(absOut, 'utf8'));
      } catch (err) {
        cliFail(`计算脚本写出的 ${absOut} 不是合法 JSON：${err.message}`, 1);
      }
    } else if (proc.stdout && proc.stdout.trim().startsWith('{')) {
      try {
        emitted = JSON.parse(proc.stdout.trim());
      } catch (err) {
        cliFail(`计算脚本未写出 --out 且 stdout 不是合法 JSON：${err.message}`, 1);
      }
    } else {
      cliFail(`计算脚本退出码为 0，但未写出结果文件 ${absOut} 且 stdout 无 JSON 结果`, 1);
    }

    if (!emitted || typeof emitted !== 'object' || Array.isArray(emitted)) {
      cliFail('计算脚本输出必须是 JSON 对象', 1);
    }

    // Handle optional thin derived-column sidecar emitted to QUANTI_DERIVED_OUT
    const { enrichedWrite, enrichedTrace } = finalizeDerivedWriteback(writebackCtx, {
      derivedSidecarPath: derivedTmpPath,
      emittedExploratory: emitted.exploratory_columns,
    });

    const transVersion = strFlag(parsed.flags, '--transformation-version')
      ?? emitted.input?.transformation_version
      ?? `script-${scriptSha256.slice(0, 8)}`;

    const dataSnapshotSha = emitted.input?.data_snapshot_sha256 ?? bindings.input_snapshot_sha256;
    if (!dataSnapshotSha) {
      cliFail('缺少 input.data_snapshot_sha256（请在 run-dir 提供 data-profile.json / dataset-manifest.json 或由脚本显式写入）', 1);
    }
    if (bindings.input_snapshot_sha256 && dataSnapshotSha !== bindings.input_snapshot_sha256) {
      cliFail(
        `脚本输出的 data_snapshot_sha256 (${dataSnapshotSha}) 与 run-dir 快照 (${bindings.input_snapshot_sha256}) 不一致`,
        1,
      );
    }

    const manifestSha = emitted.input?.dataset_manifest_sha256 ?? bindings.dataset_manifest_sha256 ?? null;
    if (bindings.dataset_manifest_sha256 && manifestSha !== bindings.dataset_manifest_sha256) {
      cliFail(
        `脚本输出的 dataset_manifest_sha256 (${manifestSha}) 与 run-dir dataset-manifest.json (${bindings.dataset_manifest_sha256}) 不一致`,
        1,
      );
    }

    if (bindings.plan_sha256 && emitted.input?.plan_sha256 && emitted.input.plan_sha256 !== bindings.plan_sha256) {
      cliFail(
        `脚本输出的 plan_sha256 (${emitted.input.plan_sha256}) 与 run-dir plan.json (${bindings.plan_sha256}) 不一致`,
        1,
      );
    }

    const stampedInput = {
      data_snapshot_sha256: dataSnapshotSha,
      dataset_manifest_sha256: manifestSha,
      ...(bindings.plan_sha256 ? { plan_sha256: bindings.plan_sha256 } : emitted.input?.plan_sha256 ? { plan_sha256: emitted.input.plan_sha256 } : {}),
      transformation_version: transVersion,
    };

    const doc = {
      schema_version: emitted.schema_version ?? '3.1',
      input: stampedInput,
      results: emitted.results,
    };

    const emittedSolverEngine = emitted.computation_trace?.solver_engine ?? emitted.solver_engine ?? null;
    const resultsSha256 = computeResultsSha256(doc);
    doc.computation_trace = {
      script_path: storedScriptPath,
      script_sha256: scriptSha256,
      command: displayCommand,
      runtime,
      executed_at: new Date().toISOString(),
      input_snapshot_sha256: dataSnapshotSha,
      dataset_manifest_sha256: manifestSha,
      ...(bindings.plan_sha256 ? { plan_sha256: bindings.plan_sha256 } : {}),
      transformation_version: transVersion,
      ...(emittedSolverEngine ? { solver_engine: emittedSolverEngine } : {}),
      results_sha256: resultsSha256,
      exit_code: 0,
      ...(enrichedTrace ? { enriched_dataset: enrichedTrace } : {}),
    };

    const guardrailErrors = validateResultsGuardrails(doc);
    if (guardrailErrors.length > 0) {
      // Clean up invalid raw file written by script so broken artifact isn't mistaken as stamped
      if (fs.existsSync(absOut)) fs.rmSync(absOut, { force: true });
      cliFail(`计算结果未通过契约门禁：\n- ${guardrailErrors.join('\n- ')}`, 1);
    }

    if (enrichedWrite) {
      fs.mkdirSync(path.dirname(enrichedWrite.absPath), { recursive: true });
      fs.writeFileSync(enrichedWrite.absPath, enrichedWrite.content, 'utf8');
    }
    writeJson(absOut, doc);
    stampedOutput = true;
    return {
      code: 0,
      stdout: JSON.stringify({
        ok: true,
        command: 'compute',
        output: absOut,
        result_count: Object.keys(doc.results).length,
        ...(enrichedTrace ? { enriched_dataset: enrichedTrace } : {}),
        computation_trace: doc.computation_trace,
      }, null, 2),
    };
  } finally {
    fs.rmSync(derivedTmpDir, { recursive: true, force: true });
    if (!stampedOutput && fs.existsSync(absOut)) {
      fs.rmSync(absOut, { force: true });
    }
  }
}
