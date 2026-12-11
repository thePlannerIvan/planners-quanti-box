#!/usr/bin/env node
/**
 * planners-quanti-box 唯一深模块主 CLI。
 *
 * 子命令：
 *   inspect      数据强体检与证据可用性熔断（中文量级 / % 尺度分离 / 日期 / 布尔 / 多 Sheet Excel）
 *   normalize    显式类型与单位清洗、规范去重、多表连接检查与批量 source-index/3.0.0 登记
 *   compute      执行或验真可复现统计脚本并锁死 computation_trace 哈希绑定
 *   check        运行统一硬门禁校验，并在 final 通过后自动生成与登记 verified_analysis 交接条目
 *   render       单源编译 HTML 与完整 Markdown 报告
 *   visual-smoke 无头 Chromium 多视口渲染自检
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CliExit, cliFail } from './lib/cli-args.mjs';
import { runInspectCommand } from './lib/inspect-core.mjs';
import { runNormalizeCommand } from './lib/normalize-core.mjs';
import { runComputeCommand } from './lib/compute-core.mjs';
import { runCheckCommand } from './lib/check-core.mjs';
import { runRenderCommand } from './lib/render-core.mjs';
import { runVisualSmokeCommand } from './lib/visual-smoke-core.mjs';

export const ROOT_HELP = `用法：
  node scripts/quanti.mjs <命令> [参数]
  node scripts/quanti.mjs <命令> --help
  node scripts/quanti.mjs --help

命令：
  inspect       数据强体检与证据可用性熔断（中文量级/百分比尺度/日期/布尔/多Sheet多表头 Excel → data-profile.json）
  normalize     类型与单位清洗、规范去重（--dedup-policy）、多表连接检查与批量 source-index/3.0.0 登记
  compute       执行 Python/Node 分析脚本、可选经 QUANTI_DERIVED_OUT 合并行级衍生列并锁死 computation_trace 哈希（支持 --verify 验真）
  check         统一硬门禁（design/preflight/final）：可用性熔断、来源等级、裸数字、视图闭环、分类复核与 verified_analysis 登记
  render        单源编译离线 HTML 与完整 Markdown 报告（消费 plan.json + analysis-results.json + report-spec.json）
  visual-smoke  无头 Chromium 多视口渲染自检（desktop 1440px + 390px + print，可选 --per-chart）
`;

export async function runQuantiCli(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    return { code: 0, stdout: ROOT_HELP.trimEnd() };
  }
  if (cmd === 'inspect') return runInspectCommand(rest);
  if (cmd === 'normalize') return runNormalizeCommand(rest);
  if (cmd === 'compute') return runComputeCommand(rest);
  if (cmd === 'check') return runCheckCommand(rest);
  if (cmd === 'render') return runRenderCommand(rest);
  if (cmd === 'visual-smoke') return runVisualSmokeCommand(rest);
  cliFail(`未知命令：${cmd}\n\n${ROOT_HELP.trimEnd()}`);
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const res = await runQuantiCli(argv);
    if (res?.stdout !== undefined && res?.stdout !== null && res.stdout !== '') console.log(res.stdout);
    if (res?.stderr !== undefined && res?.stderr !== null && res.stderr !== '') console.error(res.stderr);
    process.exit(res?.code ?? 0);
  } catch (err) {
    if (err instanceof CliExit) {
      if (err.stdout !== null) console.log(err.stdout);
      if (err.stderr !== null) console.error(err.stderr);
      process.exit(err.code);
    }
    console.error(err?.message || String(err));
    process.exit(2);
  }
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  await main();
}
