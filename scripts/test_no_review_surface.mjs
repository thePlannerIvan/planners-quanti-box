#!/usr/bin/env node
/**
 * 防回退：本 Skill 的方案确认（Plan Sign-off）永久留在对话里，不内置公共审阅桥、静态确认表单或自起审阅服务器。
 *
 * 边界说明：
 * - 严禁内置审阅桥注入点（`{{REVIEW_BRIDGE}}`）、`ReviewBridge` 全局对象、内置 `review-bridge` 副本、
 *   `review-surface.json` 契约、`review-host.mjs` / `serve-review.mjs` / `review-inbox.mjs`、自起 HTTP 服务器、
 *   或已退役的机器确认记录（`confirmation-record.schema.json` / 静态确认表单）。
 * - 成品静态 HTML 的 `<meta name="artifact-version">` 与文档中关于「交付后可选通过外部 `planners-annotate` 空间批注，
 *   收到修改意见后必须回写 `report-spec.json` 再重编译」的规程说明属合法交付后协作边界，不误报。
 *
 * 跑法：node scripts/test_no_review_surface.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SKIP = new Set(['.git', 'node_modules', '__pycache__']);
const TEXT = new Set(['.mjs', '.js', '.cjs', '.json', '.md', '.html', '.css', '.py', '.txt', '.jsonl']);
const SELF = path.relative(root, fileURLToPath(import.meta.url));

const MARKERS = [
  [/\{\{REVIEW_BRIDGE\}\}/, '内置审阅桥注入点（{{REVIEW_BRIDGE}}）'],
  [/\bReviewBridge\b/, '内置审阅桥全局对象（ReviewBridge）'],
  [/\breview-bridge\b/, '内置审阅桥副本（review-bridge）'],
  [/\breview-surface(?:\.json|\/[0-9])/, '内置审阅面契约（review-surface.json / review-surface/v）'],
  [/\bwriteSurface\b/, '审阅面生命周期 API（writeSurface）'],
  [/(?:review-host|serve-review|review-inbox)\.mjs/, '内置审阅宿主脚本（review-host/serve-review/review-inbox）'],
  [/\bcreateServer\b|\.listen\s*\(/, '页面或脚本自起 HTTP 服务器'],
  [/confirmation-record\.schema\.json|confirmation-record\.json/, '已退役的机器确认记录文件'],
  [/<form\b[^>]*cp[0]|cp[0][-_]form/i, '内置静态方案确认表单'],
];

const ADVISORY = [
  [/localStorage|sessionStorage/, '报告页不得依赖 web storage（在不透明帧或沙箱预览中会抛异常）'],
];

const ALLOW = {
  'SKILL.md': [/scripts\/test_no_review_surface\.mjs/],
  'README.md': [/scripts\/test_no_review_surface\.mjs/],
  'evals/run.mjs': [/test_no_review_surface\.mjs/],
  'CHANGELOG.md': [/confirmation-record/],
};

const allowed = (rel, line) => (ALLOW[rel] || []).some((p) => p.test(line));
const reds = [];
const notes = [];

function scanFile(file) {
  const rel = path.relative(root, file);
  if (rel === SELF) return;
  const base = path.basename(file);
  if (/^review-surface.*\.json$/.test(base) || /^review[-_]?(feedback|bridge)/i.test(base) || /^confirmation-record/i.test(base)) {
    reds.push({ rel, why: '禁止的内置审阅或机器确认记录文件', text: base });
    return;
  }
  if (!TEXT.has(path.extname(file).toLowerCase())) return;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  text.split('\n').forEach((line, i) => {
    const red = MARKERS.find(([p]) => p.test(line));
    if (red && !allowed(rel, line)) {
      reds.push({ rel, line: i + 1, why: red[1], text: line.trim().slice(0, 160) });
      return;
    }
    if (!/^scripts\/test_/.test(rel) && ['.html', '.mjs', '.js', '.cjs'].includes(path.extname(file).toLowerCase())) {
      const soft = ADVISORY.find(([p]) => p.test(line));
      if (soft) notes.push({ rel, line: i + 1, why: soft[1] });
    }
  });
}

function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.isFile()) scanFile(full);
  }
}

walk(root);

if (notes.length) {
  console.log(`NOTE 软提示 ${notes.length} 处（非审阅缝证据）：`);
  for (const n of notes) console.log(`  ${n.rel}:${n.line}  [${n.why}]`);
}
if (reds.length) {
  console.error('FAIL 检测到内置审阅桥、静态确认表单或自起服务器标志物：');
  for (const r of reds) {
    console.error(`  ${r.rel}${r.line ? `:${r.line}` : ''}  [${r.why}]`);
    if (r.text) console.error(`      ${r.text}`);
  }
  console.error(`\n共 ${reds.length} 处。方案确认（Plan Sign-off）必须留在对话中，成品 HTML 仅保持静态单文件（允许交付后由外部 planners-annotate 批注并回写 report-spec.json）。`);
  process.exit(1);
}
console.log(`PASS no embedded review bridge or static sign-off form (scanned whole Skill tree; advisory ${notes.length})`);
