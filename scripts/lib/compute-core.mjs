/**
 * planners-quanti-box 可复现计算执行与 computation_trace 哈希绑定深模块。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cliFail, parseStrictArgs, strFlag } from './cli-args.mjs';
import { writeJson } from './data.mjs';
import { loadAndValidateSchema } from './schema.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_SCHEMA = path.resolve(HERE, '../../contracts/analysis-results.schema.json');

const FORBIDDEN_POINT_BINDINGS = new Set([
  'metric', 'x_metric', 'y_metric', 'size_metric',
  'start_metric', 'end_metric', 'low_metric', 'mid_metric', 'high_metric',
]);

export const COMPUTE_HELP = `用法：
  node scripts/quanti.mjs compute --script <work/compute.py|mjs> --run-dir <dir> [--out <analysis-results.json>] [-- <脚本附加参数>]
  node scripts/quanti.mjs compute --verify --run-dir <dir> [--out <analysis-results.json>]

选项：
  --script <path>                 待执行的 Python (.py) 或 Node (.mjs/.js/.cjs) 分析脚本
  --run-dir <dir>                 分析运行目录（自动绑定 data-profile.json / dataset-manifest.json / plan.json）
  --out <path>                    输出或验真的 analysis-results.json 路径（默认 <run-dir>/analysis-results.json）
  --transformation-version <str>  转换/计算版本号（若脚本未写则自动填入）
  --python <bin>                  指定 Python 解释器（默认 QUANTI_PYTHON 或 python3）
  --verify                        仅做确定性验真（校核 results_sha256、script_sha256 与上游快照绑定）
  --help, -h                      显示帮助
`;

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(absPath) {
  return sha256Buffer(fs.readFileSync(absPath));
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function computeResultsSha256(doc) {
  const payload = {
    schema_version: doc.schema_version,
    input: doc.input,
    results: doc.results,
  };
  return sha256Buffer(Buffer.from(canonicalJson(payload), 'utf8'));
}

function findNonFiniteNumbers(value, at = 'results', out = []) {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    out.push(`${at} is non-finite (${value})`);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => findNonFiniteNumbers(v, `${at}[${i}]`, out));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      findNonFiniteNumbers(v, `${at}.${k}`, out);
    }
  }
  return out;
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
      }
    }
    const nonFinite = findNonFiniteNumbers(doc.results, 'results');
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
    values: ['--script', '--run-dir', '--out', '--transformation-version', '--python'],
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

  const env = {
    ...process.env,
    QUANTI_RUN_DIR: absRunDir,
    QUANTI_OUT: absOut,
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
    results_sha256: resultsSha256,
    exit_code: 0,
  };

  const guardrailErrors = validateResultsGuardrails(doc);
  if (guardrailErrors.length > 0) {
    // Clean up invalid raw file written by script so broken artifact isn't mistaken as stamped
    if (fs.existsSync(absOut)) fs.rmSync(absOut, { force: true });
    cliFail(`计算结果未通过契约门禁：\n- ${guardrailErrors.join('\n- ')}`, 1);
  }

  writeJson(absOut, doc);
  return {
    code: 0,
    stdout: JSON.stringify({
      ok: true,
      command: 'compute',
      output: absOut,
      result_count: Object.keys(doc.results).length,
      computation_trace: doc.computation_trace,
    }, null, 2),
  };
}
