/**
 * ADR-0019 Sibling Sync Pair [cli-args]:
 *   - 00-system/planners-fact-check/scripts/lib/cli-args.mjs
 *   - 01-data-analysis/planners-quali-box/scripts/lib/cli-args.mjs
 *   - 01-data-analysis/planners-quanti-box/scripts/lib/cli-args.mjs
 * Cross-repo parity test: _maintenance/test_shared_primitives_parity.mjs
 *
 * 统一严格 CLI 参数解析器（与 planners-fact-check 保持一致的参数纪律）。
 *
 * 纪律：
 * - 显式声明 booleans / values / multiValues 表：布尔选项永不吞掉紧跟其后的位置参数；
 * - 未知选项、布尔选项带 =value、值选项缺值均立即抛出 CliExit(2)；
 * - 支持 --flag=value、-- 分隔符、以及全路径 --help / -h（退出码 0）。
 */

export class CliExit extends Error {
  constructor(code, { stdout = null, stderr = null } = {}) {
    super(stderr || stdout || `exit ${code}`);
    this.code = code;
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

export function cliFail(message, code = 2) {
  throw new CliExit(code, { stderr: message });
}

export function parseStrictArgs(argv, { booleans = [], values = [], multiValues = [], aliases = {} } = {}) {
  const boolSet = new Set(booleans);
  const valSet = new Set(values);
  const multiSet = new Set(multiValues);
  const flags = {};
  const positionals = [];
  let passthrough = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      passthrough = argv.slice(i + 1);
      positionals.push(...passthrough);
      break;
    }
    if (token === '--help' || token === '-h') {
      return { help: true, flags, positionals, passthrough };
    }
    if (!token.startsWith('-') || token === '-') {
      positionals.push(token);
      continue;
    }
    if (!token.startsWith('--')) {
      cliFail(`未知短选项：${token}（请使用完整 --选项 或 --help 查看用法）`);
    }

    const eq = token.indexOf('=');
    const rawKey = eq >= 0 ? token.slice(0, eq) : token;
    const key = aliases[rawKey] ?? rawKey;
    const inlineVal = eq >= 0 ? token.slice(eq + 1) : null;

    if (boolSet.has(key)) {
      if (inlineVal !== null) {
        cliFail(`布尔选项 ${rawKey} 不支持赋值（收到 ${token}）`);
      }
      flags[key] = true;
      continue;
    }

    if (valSet.has(key) || multiSet.has(key)) {
      let val;
      if (inlineVal !== null) {
        val = inlineVal;
      } else {
        const next = argv[i + 1];
        if (next === undefined || next === '--') {
          cliFail(`选项 ${rawKey} 缺少参数值`);
        }
        if (next.startsWith('--')) {
          cliFail(`选项 ${rawKey} 缺少参数值（若值本身以 -- 开头，请写作 ${rawKey}=<值>）`);
        }
        val = next;
        i += 1;
      }
      if (multiSet.has(key)) {
        if (!Array.isArray(flags[key])) flags[key] = [];
        flags[key].push(val);
      } else {
        flags[key] = val;
      }
      continue;
    }

    if (rawKey === '--scope' || rawKey === '--coverage-scope') {
      cliFail(`选项 ${rawKey} 已升级分离；请明确使用 --read-scope（已读范围）与 --gap-scope（未读缺口）`);
    }
    cliFail(`未知参数：${rawKey}（使用 --help 查看支持的选项）`);
  }

  return { help: false, flags, positionals, passthrough };
}

export function strFlag(flags, key) {
  const v = flags[key];
  if (v === undefined || v === true) return undefined;
  return String(v);
}

export function listFlag(flags, key) {
  const v = flags[key];
  if (!v) return [];
  return Array.isArray(v) ? v.map(String) : [String(v)];
}

export function intFlag(flags, key, fallback = undefined) {
  const raw = strFlag(flags, key);
  if (raw === undefined) return fallback;
  if (!/^-?\d+$/.test(raw.trim())) {
    cliFail(`选项 ${key} 必须是整数，收到：${raw}`);
  }
  return Number.parseInt(raw.trim(), 10);
}

export function parseJsonFlag(flags, key) {
  const raw = strFlag(flags, key);
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw);
  } catch (e) {
    cliFail(`${key} 不是合法 JSON：${e.message}`);
  }
}
