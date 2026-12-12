/**
 * planners-quanti-box 单源双格式报告编译深模块（HTML + 完整 Markdown）。
 *
 * 消费精简核心产物：plan.json + analysis-results.json + 统一 report-spec.json（含 facts[] / judgments[] / sections[]），
 * 一次编译内容完全同源的 analysis-report.html 与带完整 KPI、章节表、图表底层数据表、业务解读、反证与边界的 analysis-report.md。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliFail, parseStrictArgs, strFlag } from './cli-args.mjs';
import {
  chartTableHeads,
  chartTableRows,
  esc,
  extractChartValues,
  formatChartNumber,
  formatNumber,
  hydrateChart,
  renderChartSvg,
  wrapChartSubtitleLines,
  wrapChartTitleLines,
} from './charts.mjs';
import { CANONICAL_WATERMARK, assembleReport, writeVerifiedReportPair } from './report-assembly.mjs';
import { checkJudgmentTitleConsistency } from './judgment-consistency.mjs';
import {
  formatQualiIdentityStatus,
  humanizeQualiEvidenceRole,
  resolveQualiEvidenceRefs,
} from './quali-evidence.mjs';
import { loadAndValidateSchema } from './schema.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

export { chartTableHeads, chartTableRows, hydrateChart };

export const RENDER_HELP = `用法：
  node scripts/quanti.mjs render <RUN_DIRECTORY> [--template <shell.html>] [--output <report.html>] [--markdown <report.md>]

选项：
  --template <path>   可选：自定义 HTML 外壳模板（默认 assets/report-shell.html）
  --output <path>     可选：HTML 输出路径（默认 <RUN_DIRECTORY>/analysis-report.html）
  --markdown <path>   可选：Markdown 输出路径（默认 <RUN_DIRECTORY>/analysis-report.md）
  --help, -h          显示帮助
`;

const ACTION_LABELS = {
  direct: '可直接决策',
  'test-first': '先小步验证',
  'data-needed': '需补充数据',
  'no-action': '暂不行动',
};

const CLAIM_LABELS = {
  verified: '已核验',
  conditional: '有条件成立',
  exploratory: '探索性线索',
};

const FACT_TYPE_LABELS = {
  fact: '事实',
  interpretation: '解读',
  hypothesis: '假设',
  recommendation: '建议',
};

const ROBUSTNESS_LABELS = {
  verified: '已稳健验证',
  conditional: '条件成立',
  exploratory: '探索性',
  failed: '未通过',
};

const TOKEN_PATTERN = /\{\{metric:([a-z][a-z0-9_-]*)\}\}/g;
const CONFIRMATION_SCOPE_RE = /确认范围|确认口径|批准范围|方案确认|已确认|未批准|confirmation\s*scope|approved\s*scope/i;
const NUMERIC_CELL_RE = /^[+-]?(?:¥|\$|RMB\s*)?\d[\d,]*(?:\.\d+)?(?:\s*(?:%|万|亿|千|元|篇|次|条|人|天|月|周|小时|件|倍|pp|pts?))?$/;

const escMdCell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

function isBlank(v) {
  return v === null || v === undefined || String(v).trim() === '';
}

function isNumericDisplayCell(text) {
  const s = String(text ?? '').trim();
  if (!s || s === '—' || s === '-') return false;
  return NUMERIC_CELL_RE.test(s) || /^n=\d[\d,]*$/i.test(s);
}

export function compileMetrics(spec, results) {
  return Object.fromEntries(Object.entries(spec.metrics ?? {}).map(([id, metric]) => {
    if (!/^[a-z][a-z0-9_-]*$/.test(id)) throw new Error(`Invalid metric id: ${id}`);
    if (results == null) throw new Error(`Metric ${id} requires analysis-results.json.`);
    const binding = results?.results?.[metric.result_id];
    if (!binding) throw new Error(`Unknown result_id: ${metric.result_id}`);
    if (binding.kind !== 'scalar') throw new Error(`Metric ${id} must bind a scalar result, got ${binding.kind}.`);
    const value = binding.value;
    if (value == null || (typeof value === 'number' && !Number.isFinite(value))) {
      throw new Error(`Metric ${id} resolved to an invalid value.`);
    }
    const digits = Number.isInteger(metric.digits) ? metric.digits : 1;
    const format = metric.format ?? 'number';
    if (metric.unit === '%' && format !== 'percent') {
      throw new Error(`Metric ${id} uses % but does not declare format=percent.`);
    }
    if (format === 'percent' && !metric.input_scale) {
      throw new Error(`Percent metric ${id} must declare input_scale=fraction|percent.`);
    }
    if (format === 'percent' && typeof value !== 'number') {
      throw new Error(`Percent metric ${id} must resolve to a number.`);
    }
    let display;
    let unit = metric.unit ?? '';
    if (metric.display != null) {
      display = metric.display;
    } else if (typeof value === 'number') {
      const formattedMetric = formatChartNumber(value, {
        format,
        unit,
        digits,
        input_scale: metric.input_scale,
      });
      display = formattedMetric.display;
      unit = formattedMetric.unit;
    } else {
      display = String(value);
    }
    return [id, { ...metric, value, format, unit, display: String(display), formatted: `${display}${unit}` }];
  }));
}

function resolveTextTokens(value, metrics, { formatPlain, formatMetric }) {
  if (value !== null && typeof value === 'object') {
    throw new Error('Report text cannot render an object value.');
  }
  const source = String(value ?? '');
  let cursor = 0;
  let out = '';
  for (const match of source.matchAll(TOKEN_PATTERN)) {
    out += formatPlain(source.slice(cursor, match.index));
    const id = match[1];
    const metric = metrics[id];
    if (!metric) throw new Error(`Unknown metric token: ${id}`);
    const tail = source.slice(match.index + match[0].length);
    if (metric.unit && new RegExp(`^\\s*${metric.unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(tail)) {
      throw new Error(`Duplicate unit after metric ${id}: ${metric.unit}`);
    }
    out += formatMetric(id, metric);
    cursor = match.index + match[0].length;
  }
  return out + formatPlain(source.slice(cursor));
}

function makeResolvers(metrics) {
  const htmlText = (value) => resolveTextTokens(value, metrics, {
    formatPlain: esc,
    formatMetric: (id, metric) => `<span class="metric" data-metric-id="${esc(id)}" data-metric-value="${esc(metric.value)}" data-metric-unit="${esc(metric.unit)}">${esc(metric.formatted)}</span>`,
  });

  const plainText = (value) => resolveTextTokens(value, metrics, {
    formatPlain: (chunk) => chunk,
    formatMetric: (_id, metric) => metric.formatted,
  });

  const resolveDatum = (item, prefix = '') => {
    const metricId = item?.[prefix ? `${prefix}_metric` : 'metric'];
    if (metricId) {
      if (!metrics[metricId]) throw new Error(`Unknown chart/table metric: ${metricId}`);
      return { ...metrics[metricId], metricId };
    }
    const value = item?.[prefix || 'value'];
    if (value == null || (typeof value === 'number' && !Number.isFinite(value))) {
      throw new Error('Chart/table value is invalid.');
    }
    if (typeof value === 'number') {
      return { ...formatChartNumber(value, item), metricId: null };
    }
    if (typeof value === 'string' && /^(?:NaN|Infinity|-Infinity)$/i.test(value.trim())) {
      throw new Error(`Chart/table value is non-finite string: ${value}`);
    }
    return { value, formatted: String(value), unit: item?.unit ?? '', metricId: null };
  };

  return { htmlText, plainText, resolveDatum };
}

function resolveDerivedSpec(spec, plan) {
  const factMap = new Map((spec.facts ?? []).map((f) => [f.fact_id, f]));
  const judgmentMap = new Map((spec.judgments ?? []).map((j) => [j.judgment_id, j]));

  const heroJudgment = judgmentMap.get(spec.hero.judgment_id);
  if (!heroJudgment) throw new Error(`Hero references unknown judgment: ${spec.hero.judgment_id}`);
  if (spec.hero.action_status && spec.hero.action_status !== heroJudgment.action_status) {
    throw new Error('Hero action_status must match its referenced judgment.');
  }
  const titleConsistency = checkJudgmentTitleConsistency(spec);
  if (!titleConsistency.valid) {
    throw new Error(titleConsistency.errors.join('；'));
  }

  const hero = {
    ...spec.hero,
    headline: spec.hero.headline ?? heroJudgment.title,
    action_status: spec.hero.action_status ?? heroJudgment.action_status,
    action: spec.hero.action ?? heroJudgment.action ?? null,
    limitation: spec.hero.limitation ?? heroJudgment.limitation ?? null,
    conclusions: (spec.hero.conclusions ?? []).map((c, idx) => {
      const cj = judgmentMap.get(c.judgment_id);
      if (!cj) throw new Error(`Conclusion ${idx + 1} references unknown judgment: ${c.judgment_id}`);
      return { ...c, title: c.title ?? cj.title };
    }),
  };

  const sectionIds = new Set((spec.sections ?? []).map((s) => s.id));
  if (sectionIds.size !== (spec.sections ?? []).length) throw new Error('Section ids must be unique.');
  for (const [idx, c] of hero.conclusions.entries()) {
    if (!sectionIds.has(c.target)) throw new Error(`Conclusion ${idx + 1} targets unknown section: ${c.target}`);
  }

  const sections = (spec.sections ?? []).map((s) => {
    const sj = judgmentMap.get(s.judgment_id);
    if (!sj) throw new Error(`Section ${s.id} references unknown judgment: ${s.judgment_id}`);
    const factRefs = s.fact_refs ?? sj.fact_refs;
    for (const fid of factRefs) {
      if (!factMap.has(fid)) throw new Error(`Section ${s.id} references unknown fact: ${fid}`);
    }
    return {
      ...s,
      title: s.title ?? sj.title,
      fact_refs: factRefs,
      judgment: sj,
    };
  });

  const confirmationScope = !isBlank(spec.confirmation_scope)
    ? String(spec.confirmation_scope).trim()
    : !isBlank(plan?.confirmation_scope)
      ? String(plan.confirmation_scope).trim()
      : null;

  const methodologyText = (spec.methodology ?? [])
    .map((m) => `${m.title} ${Array.isArray(m.content) ? m.content.join(' ') : m.content}`)
    .join('\n');
  const methodology = [...(spec.methodology ?? [])];
  if (confirmationScope && !CONFIRMATION_SCOPE_RE.test(methodologyText)) {
    methodology.unshift({
      title: '分析确认范围',
      content: confirmationScope,
    });
  }

  return { factMap, judgmentMap, heroJudgment, hero, sections, methodology, confirmationScope };
}

function renderMdTable(headers, rows) {
  const headerLine = `| ${headers.map(escMdCell).join(' | ')} |`;
  const sepLine = `| ${headers.map(() => '---').join(' | ')} |`;
  const bodyLines = rows.map((r) => `| ${r.map(escMdCell).join(' | ')} |`);
  return [headerLine, sepLine, ...bodyLines].join('\n');
}

export function formatReadingGuide(guide) {
  if (guide === null || guide === undefined) return null;
  if (typeof guide === 'string') {
    const trimmed = guide.trim();
    return trimmed || null;
  }
  if (typeof guide === 'object' && !Array.isArray(guide)) {
    const parts = [guide.focus, guide.comparison, guide.signal]
      .map((v) => String(v ?? '').trim().replace(/[。；;]+$/, ''))
      .filter(Boolean);
    if (parts.length === 0) return null;
    return `${parts.join('；')}。`;
  }
  return null;
}

function collectSectionEvidenceRefs(section, factMap) {
  const seen = new Set();
  const out = [];
  const add = (refs) => {
    if (!Array.isArray(refs)) return;
    for (const eid of refs) {
      if (!eid || seen.has(eid)) continue;
      seen.add(eid);
      out.push(eid);
    }
  };
  for (const fid of section.fact_refs ?? []) {
    add(factMap.get(fid)?.evidence_refs);
  }
  add(section.evidence_refs);
  return out;
}

function renderQualiQuotesMd(evidenceRefs, qualiEvidence) {
  if (!Array.isArray(evidenceRefs) || evidenceRefs.length === 0) return [];
  const items = [];
  for (const eid of evidenceRefs) {
    const ev = qualiEvidence?.get(eid);
    if (ev) {
      const roleLabel = humanizeQualiEvidenceRole(ev.evidence_role);
      const idLabel = formatQualiIdentityStatus(ev.identity_status);
      const ctx = ev.context ? `（语境：${ev.context}）` : '';
      const red = ev.redaction_note ? ' [已脱敏]' : '';
      items.push(`  - [${ev.handle}] ${ev.actor_identity}（${roleLabel} · ${idLabel}）：「${ev.text}」${ctx}${red}`);
    } else {
      items.push(`  - ${eid}`);
    }
  }
  return items;
}

function renderQualiQuotesHtml(evidenceRefs, qualiEvidence, { heading = '定性原音证据' } = {}) {
  if (!Array.isArray(evidenceRefs) || evidenceRefs.length === 0) return '';
  const itemsHtml = evidenceRefs.map((eid) => {
    const ev = qualiEvidence?.get(eid);
    if (!ev) {
      return `<li class="quali-quote-item" data-evidence-id="${esc(eid)}"><span class="quali-handle">${esc(eid)}</span></li>`;
    }
    const roleLabel = humanizeQualiEvidenceRole(ev.evidence_role);
    const idLabel = formatQualiIdentityStatus(ev.identity_status);
    const ctxHtml = ev.context ? `<span class="quali-quote-context">语境：${esc(ev.context)}</span>` : '';
    const redHtml = ev.redaction_note ? `<span class="quali-quote-redacted">[已脱敏]</span>` : '';
    return `<li class="quali-quote-item" data-evidence-id="${esc(ev.evidence_id)}" data-record-id="${esc(ev.record_id)}" data-quali-source="${esc(ev.verified_source_id || '')}"><div class="quali-quote-head"><code class="quali-handle">[${esc(ev.handle)}]</code><span class="quali-actor">${esc(ev.actor_identity)}</span><span class="quali-role">${esc(roleLabel)} · ${esc(idLabel)}</span>${redHtml}</div><p class="quali-quote-text">「${esc(ev.text)}」</p>${ctxHtml}</li>`;
  }).join('');
  return `<div class="quali-evidence-zone" aria-label="${esc(heading)}"><div class="quali-evidence-label">${esc(heading)}</div><ul class="quali-quote-list">${itemsHtml}</ul></div>`;
}

export function renderMarkdown(spec, metrics, results, plan = null, options = {}) {
  const { plainText, resolveDatum } = makeResolvers(metrics);
  const { factMap, hero, sections, methodology } = resolveDerivedSpec(spec, plan);
  const qualiEvidence = options?.qualiEvidence instanceof Map ? options.qualiEvidence : null;

  const lines = [`# ${plainText(spec.title)}`];
  if (spec.subtitle) lines.push('', plainText(spec.subtitle));

  if (spec.meta && Object.keys(spec.meta).length > 0) {
    lines.push('');
    for (const [k, v] of Object.entries(spec.meta)) {
      lines.push(`- **${k}**：${plainText(v)}`);
    }
  }

  lines.push('', `## ${plainText(hero.headline)}`, '', plainText(hero.answer));

  if (hero.evidence?.length) {
    lines.push('', '### 关键依据', ...hero.evidence.map((v) => `- ${plainText(v)}`));
  }

  if (hero.kpis?.length) {
    const kpiRows = hero.kpis.map((k) => {
      if (k.metric && !metrics[k.metric]) throw new Error(`Unknown KPI metric: ${k.metric}`);
      const val = k.metric ? metrics[k.metric].formatted : String(k.value ?? '');
      return [plainText(k.label), val, k.note ? plainText(k.note) : ''];
    });
    lines.push('', '### 核心指标', '', renderMdTable(['指标', '数值', '说明'], kpiRows));
  }

  const heroActionLabel = ACTION_LABELS[hero.action_status] ?? hero.action_status;
  lines.push(
    '',
    `**行动状态**：${heroActionLabel}${hero.action ? ` — ${plainText(hero.action)}` : ''}`,
  );
  if (hero.limitation) {
    lines.push('', `**重要边界**：${plainText(hero.limitation)}`);
  }

  if (hero.conclusions?.length) {
    lines.push('', '### 核心结论导航');
    hero.conclusions.forEach((c, idx) => {
      lines.push(`${idx + 1}. **${plainText(c.title)}**${c.summary ? ` — ${plainText(c.summary)}` : ''}（见章节 \`#${c.target}\`）`);
    });
  }

  for (const section of sections) {
    const prefix = section.appendix ? '[附录] ' : '';
    lines.push('', `## ${prefix}${plainText(section.title)}`);
    if (section.lede) lines.push('', plainText(section.lede));

    const j = section.judgment;
    const jActionLabel = ACTION_LABELS[j.action_status] ?? j.action_status;
    const jClaimLabel = CLAIM_LABELS[j.claim_status] ?? j.claim_status;
    lines.push(
      '',
      '### 决策判断',
      '',
      `- **判断状态**：${jClaimLabel} | **行动状态**：${jActionLabel}`,
      `- **业务解读**：${plainText(j.interpretation)}`,
      `- **决策改变**：${plainText(j.decision_change)}`,
    );
    if (j.action) {
      lines.push(`- **建议行动**：${plainText(j.action)}`);
    }
    lines.push('- **反证与竞争解释**：');
    for (const ce of j.counterevidence ?? []) {
      lines.push(`  - ${plainText(ce)}`);
    }
    lines.push(`- **局限与边界**：${plainText(j.limitation)}`);

    if (section.fact_refs?.length) {
      lines.push('', '### 支撑事实与证据');
      for (const fid of section.fact_refs) {
        const f = factMap.get(fid);
        const fTypeLabel = FACT_TYPE_LABELS[f.type] ?? f.type;
        const fRobustLabel = ROBUSTNESS_LABELS[f.robustness_status] ?? f.robustness_status;
        lines.push('', `#### ${plainText(f.title)}（${fTypeLabel} · ${fRobustLabel}）`, '', plainText(f.text));
        if (f.source) lines.push('', `- **数据来源**：${plainText(f.source)}`);
        if (f.limitations?.length) {
          lines.push(`- **证据局限**：${f.limitations.map((l) => plainText(l)).join('；')}`);
        }
      }
    }

    const sectionEvidenceIds = collectSectionEvidenceRefs(section, factMap);
    if (sectionEvidenceIds.length) {
      lines.push('', '### 定性原音证据', '', ...renderQualiQuotesMd(sectionEvidenceIds, qualiEvidence).map((line) => line.replace(/^  /, '')));
    }

    for (const rawChart of section.charts ?? []) {
      const chart = hydrateChart(rawChart, results);
      const heads = chartTableHeads(chart);
      const rows = chartTableRows(chart, resolveDatum);
      const guideLine = formatReadingGuide(chart.reading_guide);
      lines.push('', `#### 图表：${plainText(chart.title)}`);
      if (chart.subtitle) lines.push('', plainText(chart.subtitle));
      if (guideLine) lines.push('', `**怎么看**：${plainText(guideLine)}`);
      lines.push(
        '',
        renderMdTable(heads, rows),
        '',
        `数据来源：${plainText(chart.source)}；分母：${plainText(chart.denominator)}。`,
      );
      if (chart.note) lines.push(`说明：${plainText(chart.note)}`);
    }

    if (section.table) {
      const tblTitle = section.table.title ? `#### 表格：${plainText(section.table.title)}` : '#### 数据表';
      const cols = section.table.columns.map((c) => plainText(c));
      const rows = section.table.rows.map((row) =>
        row.map((cell) => {
          if (cell && typeof cell === 'object' && cell.metric) {
            return resolveDatum(cell).formatted;
          }
          return plainText(cell);
        }),
      );
      lines.push('', tblTitle, '', renderMdTable(cols, rows));
      if (section.table.note) lines.push('', `说明：${plainText(section.table.note)}`);
    }
  }

  lines.push('', '## 数据、口径与复算');
  for (const m of methodology) {
    lines.push('', `### ${plainText(m.title)}`);
    if (Array.isArray(m.content)) {
      lines.push('', ...m.content.map((v) => `- ${plainText(v)}`));
    } else {
      lines.push('', plainText(m.content));
    }
  }

  if (spec.next_steps?.length) {
    lines.push('', '## 下一步', '', ...spec.next_steps.map((v) => `- ${plainText(v)}`));
  }

  return `${lines.join('\n')}\n`;
}

export function renderHtmlContent(spec, metrics, results, plan = null, options = {}) {
  const { htmlText, plainText, resolveDatum } = makeResolvers(metrics);
  const { factMap, hero, sections, methodology } = resolveDerivedSpec(spec, plan);
  const qualiEvidence = options?.qualiEvidence instanceof Map ? options.qualiEvidence : null;
  const list = (items, renderText) => `<ul>${(items ?? []).map((v) => `<li>${renderText(v)}</li>`).join('')}</ul>`;
  const metricAttrs = (resolved) => (
    resolved.metricId ? ` data-metric-id="${esc(resolved.metricId)}" data-metric-value="${esc(resolved.value)}"` : ''
  );

  function renderHtmlTable(heads, rows, { resolveCells = false, caption = null, note = null } = {}) {
    const resolvedRows = rows.map((row) => row.map((cell) => {
      if (resolveCells && cell && typeof cell === 'object' && cell.metric) {
        const r = resolveDatum(cell);
        return { html: esc(r.formatted), plain: r.formatted, isNum: true, attrs: metricAttrs(r) };
      }
      const plain = resolveCells ? plainText(cell) : String(cell ?? '');
      const html = resolveCells ? htmlText(cell) : esc(plain);
      return { html, plain, isNum: isNumericDisplayCell(plain), attrs: '' };
    }));
    const colIsNum = heads.map((_, colIdx) => {
      if (colIdx === 0) return false;
      const nonEmpty = resolvedRows.map((r) => r[colIdx]).filter((c) => c && c.plain.trim() !== '' && c.plain.trim() !== '—');
      return nonEmpty.length > 0 && nonEmpty.every((c) => c.isNum);
    });
    const thead = `<thead><tr>${heads.map((h, i) => `<th${colIsNum[i] ? ' class="num"' : ''}>${resolveCells ? htmlText(h) : esc(h)}</th>`).join('')}</tr></thead>`;
    const tbody = `<tbody>${resolvedRows.map((row) => `<tr>${row.map((cell, i) => {
      if (i === 0 && !resolveCells) return `<th scope="row">${cell.html}</th>`;
      const cls = (colIsNum[i] || cell.isNum) ? ' class="num"' : '';
      return `<td${cls}${cell.attrs}>${cell.html}</td>`;
    }).join('')}</tr>`).join('')}</tbody>`;
    return `${caption ? `<p class="table-caption">${htmlText(caption)}</p>` : ''}<div class="table-scroll"><table>${thead}${tbody}</table></div>${note ? `<p class="chart-note">${htmlText(note)}</p>` : ''}`;
  }

  function renderBalancedHeadingHtml(rawValue, wrapFn) {
    const rawStr = String(rawValue ?? '');
    if (/\{\{\s*[a-z][a-z0-9_-]*\s*\}\}/.test(rawStr)) {
      return htmlText(rawValue);
    }
    const plain = plainText(rawValue);
    const lines = wrapFn(plain);
    if (lines.length <= 1) return htmlText(rawValue);
    return lines.map((ln) => `<span class="cjk-line">${esc(ln)}</span>`).join('');
  }

  function renderChart(rawChart, index) {
    const chart = hydrateChart(rawChart, results);
    const svg = renderChartSvg(chart, { resolveDatum, plainText, chartIndex: index });
    const heads = chartTableHeads(chart);
    const rows = chartTableRows(chart, resolveDatum);
    const tableHtml = renderHtmlTable(heads, rows, { resolveCells: false });
    const guideLine = formatReadingGuide(chart.reading_guide);
    const guideHtml = guideLine
      ? `<p class="chart-reading-guide" aria-label="读图要点"><b>读图要点：</b>${htmlText(guideLine)}</p>`
      : '';
    const titleHtml = renderBalancedHeadingHtml(chart.title, wrapChartTitleLines);
    const subHtml = chart.subtitle ? renderBalancedHeadingHtml(chart.subtitle, wrapChartSubtitleLines) : '';
    const valueFingerprint = sha256(JSON.stringify(extractChartValues(chart.type, chart.data)));
    return `<figure class="chart-card" data-chart-id="chart-${index}" data-chart-type="${esc(chart.type)}" data-view-id="${esc(chart.view_id)}" data-render-values-sha256="${valueFingerprint}"><figcaption><div class="chart-eyebrow"><span class="tag-bar" aria-hidden="true"></span><span>${esc(chart.kicker ?? '分析视图')}</span></div><h3>${titleHtml}</h3>${chart.subtitle ? `<p class="chart-sub">${subHtml}</p>` : ''}${guideHtml}</figcaption><div class="svg-box">${svg}</div><div class="chart-foot"><div class="chart-meta"><span class="chart-source">来源：${htmlText(chart.source)} · 分母：${htmlText(chart.denominator)}</span>${chart.note ? `<span class="chart-note">${htmlText(chart.note)}</span>` : ''}</div><div class="chart-tools" aria-label="图表数据与导出"><button type="button" class="chart-foot-link" data-action="toggle-table" aria-expanded="false">查看数据表</button><button type="button" class="chart-foot-link" data-action="copy-data">复制数据</button><button type="button" class="chart-foot-link" data-action="download-csv">下载 CSV</button><button type="button" class="chart-foot-link" data-action="download-svg">下载 SVG</button><span class="tool-status" aria-live="polite"></span></div></div><details class="data-table"><summary>查看数据表（${rows.length} 行）</summary>${tableHtml}</details></figure>`;
  }

  const meta = Object.entries(spec.meta ?? {}).map(([k, v]) => `<span><b>${esc(k)}</b>${htmlText(v)}</span>`).join('');
  const kpis = (hero.kpis ?? []).map((k) => {
    if (k.metric && !metrics[k.metric]) throw new Error(`Unknown KPI metric: ${k.metric}`);
    const v = k.metric ? metrics[k.metric].formatted : k.value;
    return `<article class="kpi"><span>${htmlText(k.label)}</span><strong${k.metric ? ` data-metric-id="${esc(k.metric)}" data-metric-value="${esc(metrics[k.metric].value)}"` : ''}>${esc(v)}</strong><small>${htmlText(k.note ?? '')}</small></article>`;
  }).join('');

  const conclusions = hero.conclusions.map((c, i) => (
    `<a class="conclusion-link" data-judgment-id="${esc(c.judgment_id)}" href="#${esc(c.target)}"><span>${String(i + 1).padStart(2, '0')}</span><strong>${htmlText(c.title)}</strong>${c.summary ? `<small>${htmlText(c.summary)}</small>` : ''}<em>查看证据 →</em></a>`
  )).join('');

  let chartIndex = 0;
  const sectionsHtml = sections.map((section, index) => {
    const j = section.judgment;
    const jActionLabel = ACTION_LABELS[j.action_status] ?? j.action_status;
    const jClaimLabel = CLAIM_LABELS[j.claim_status] ?? j.claim_status;
    const claimBadgeCls = j.claim_status === 'exploratory' ? 'badge exploratory' : 'badge interpretation';
    const counterList = (j.counterevidence ?? []).map((ce) => `<li>${htmlText(ce)}</li>`).join('');
    const judgmentBlock = `<div class="judgment-card" data-judgment-id="${esc(j.judgment_id)}" data-claim-status="${esc(j.claim_status)}" data-action-status="${esc(j.action_status)}"><div class="judgment-head"><span class="${claimBadgeCls}">${esc(jClaimLabel)}</span><span class="action-pill" data-action-status="${esc(j.action_status)}">${esc(jActionLabel)}</span></div><div class="judgment-grid"><p class="judgment-item judgment-interpretation"><b>业务解读</b>${htmlText(j.interpretation)}</p><p class="judgment-item judgment-decision"><b>决策改变</b>${htmlText(j.decision_change)}</p></div>${j.action ? `<p class="judgment-action"><b>建议行动</b>${htmlText(j.action)}</p>` : ''}<div class="judgment-counterevidence"><b>反证与竞争解释</b><ul>${counterList}</ul></div><p class="judgment-limitation"><b>局限与边界</b>${htmlText(j.limitation)}</p></div>`;

    const factRefs = section.fact_refs ?? [];
    const factsHtml = factRefs.map((fid) => {
      const f = factMap.get(fid);
      const fTypeLabel = FACT_TYPE_LABELS[f.type] ?? f.type;
      const fRobustLabel = ROBUSTNESS_LABELS[f.robustness_status] ?? f.robustness_status;
      const limHtml = f.limitations?.length ? `<p class="evidence">证据局限：${f.limitations.map((l) => htmlText(l)).join('；')}</p>` : '';
      return `<article class="finding" data-fact-id="${esc(f.fact_id)}" data-finding-id="${esc(f.fact_id)}"><div class="finding-head"><span class="badge ${esc(f.type)}">${esc(fTypeLabel)}</span><span class="confidence">${esc(fRobustLabel)}</span></div><h3>${htmlText(f.title)}</h3><p>${htmlText(f.text)}</p>${f.source ? `<p class="evidence">数据来源：${htmlText(f.source)}</p>` : ''}${limHtml}</article>`;
    }).join('');
    const factsFoldHtml = factRefs.length
      ? `<details class="fold fold-facts"><summary>展开 ${factRefs.length} 条支撑事实与检验明细</summary><div class="finding-list">${factsHtml}</div></details>`
      : '';

    const sectionEvidenceIds = collectSectionEvidenceRefs(section, factMap);
    const sectionEvidenceHtml = sectionEvidenceIds.length
      ? `<details class="fold fold-evidence"><summary>展开 ${sectionEvidenceIds.length} 条跨箱核验定性原音证据</summary>${renderQualiQuotesHtml(sectionEvidenceIds, qualiEvidence, { heading: '跨箱核验定性原音证据（源自已验证定性分析）' })}</details>`
      : '';

    const chartsHtml = (section.charts ?? []).map((c) => renderChart(c, ++chartIndex)).join('');
    const tableInnerHtml = section.table
      ? renderHtmlTable(section.table.columns, section.table.rows, {
        resolveCells: true,
        caption: section.table.title ?? null,
        note: section.table.note ?? null,
      })
      : '';
    const tableFoldHtml = section.table
      ? `<details class="fold fold-table"><summary>展开数据表：${section.table.title ? htmlText(section.table.title) : '章节明细数据表'}</summary>${tableInnerHtml}</details>`
      : '';

    return `<section id="${esc(section.id)}" tabindex="-1" data-judgment-id="${esc(section.judgment_id)}" class="${section.appendix ? 'appendix' : ''}"><div class="section-number">${section.appendix ? '附录' : String(index + 1).padStart(2, '0')}</div><h2>${htmlText(section.title)}</h2>${section.lede ? `<p class="lede">${htmlText(section.lede)}</p>` : ''}${judgmentBlock}${chartsHtml}${factsFoldHtml}${sectionEvidenceHtml}${tableFoldHtml}</section>`;
  }).join('');

  const methodsHtml = methodology.map((m) => (
    `<details class="fold fold-method"><summary>${htmlText(m.title)}</summary><div>${Array.isArray(m.content) ? list(m.content, htmlText) : `<p>${htmlText(m.content)}</p>`}</div></details>`
  )).join('');

  const actionBlock = `<div class="hero-action" data-action-status="${esc(hero.action_status)}"><span class="action-pill" data-action-status="${esc(hero.action_status)}">${esc(ACTION_LABELS[hero.action_status] ?? hero.action_status)}</span><span>${hero.action ? htmlText(hero.action) : htmlText(hero.answer)}</span></div>`;
  const watermark = String(options?.watermark ?? CANONICAL_WATERMARK).trim();

  const stripRedundantTocPrefix = (rawLabel, sectionNum, isAppendix) => {
    const label = String(rawLabel ?? '').trim();
    if (!label) return label;
    const stripped = isAppendix
      ? label.replace(/^\s*附录\s*[:：·.\-—]?\s*/, '')
      : label.replace(new RegExp(`^\\s*0?${sectionNum}(?:\\s+|\\s*[.、:：·]\\s*)`), '');
    return stripped.trim() ? stripped.trim() : label;
  };

  let mainSectionNum = 0;
  const tocItems = [
    { id: 'hero-summary', num: '00', label: '核心结论' },
    ...sections.map((s) => {
      if (s.appendix) return { id: s.id, num: '附', label: stripRedundantTocPrefix(plainText(s.nav ?? s.title), 0, true) };
      mainSectionNum += 1;
      return {
        id: s.id,
        num: String(mainSectionNum).padStart(2, '0'),
        label: stripRedundantTocPrefix(plainText(s.nav ?? s.title), mainSectionNum, false),
      };
    }),
    { id: 'method', num: '注', label: '方法与口径' },
    ...(spec.next_steps?.length ? [{ id: 'next-steps', num: '→', label: '后续行动' }] : []),
  ];
  const tocListHtml = tocItems.map((item, idx) => (
    `<li><a class="toc-link${idx === 0 ? ' is-active' : ''}"${idx === 0 ? ' aria-current="true"' : ''} href="#${esc(item.id)}"><span class="toc-num">${esc(item.num)}</span><span class="toc-text">${esc(item.label)}</span></a></li>`
  )).join('');

  const tocRailHtml = `<aside class="toc-rail" id="reportToc" aria-label="报告目录"><button class="toc-toggle" type="button" aria-expanded="false" aria-controls="tocNav"><span class="toc-toggle-label">目录导航</span><span class="toc-toggle-chevron" aria-hidden="true">▾</span></button><div class="toc-head" aria-hidden="true">目录导航</div><nav id="tocNav" class="toc-nav" aria-label="章节跳转"><ol class="toc-list">${tocListHtml}</ol></nav></aside>`;

  return `<header class="report-masthead"><div class="masthead-inner"><div class="brand"><span class="brand-mark" aria-hidden="true"></span>定量决策分析</div><div class="personal-watermark" aria-label="作者水印">${esc(watermark)}</div></div></header><div class="briefing-layout">${tocRailHtml}<main class="briefing-main"><section id="hero-summary" tabindex="-1" class="hero" data-judgment-id="${esc(hero.judgment_id)}"><div class="hero-top"><p class="eyebrow">${esc(hero.eyebrow ?? '定量决策分析')}</p>${meta ? `<div class="meta">${meta}</div>` : ''}</div><h1>${htmlText(hero.headline)}</h1><p class="answer">${htmlText(hero.answer)}</p><ul class="hero-evidence">${hero.evidence.map((v) => `<li>${htmlText(v)}</li>`).join('')}</ul>${actionBlock}${kpis ? `<div class="kpis">${kpis}</div>` : ''}<div class="conclusion-links">${conclusions}</div>${hero.limitation ? `<aside class="limitation"><b>重要边界</b>${htmlText(hero.limitation)}</aside>` : ''}</section>${sectionsHtml}<section id="method" tabindex="-1" class="method"><div class="section-number">方法与边界</div><h2>数据、口径与复算</h2>${methodsHtml}</section>${spec.next_steps?.length ? `<section id="next-steps" tabindex="-1" class="next"><div class="section-number">后续行动</div><h2>下一步</h2>${list(spec.next_steps, htmlText)}</section>` : ''}</main></div><footer class="report-footer"><div class="footer-inner">${htmlText(spec.footer ?? '本报告由已审核的判断与聚合结果生成。')}</div></footer>`;
}

/**
 * Deterministically compile BOTH HTML and Markdown artifacts in memory from raw source texts & parsed objects.
 * Used identically by `render` and by `check --stage final` for byte-exact / SHA-256 verification.
 */
export function compileReportArtifacts({
  specText,
  resultsText,
  planText,
  spec,
  results,
  plan,
  templateHtml,
  qualiEvidence = null,
  qualiCitedCount = 0,
  watermark = CANONICAL_WATERMARK,
}) {
  const metrics = compileMetrics(spec, results);
  const contentHtml = renderHtmlContent(spec, metrics, results, plan, { qualiEvidence, watermark });
  const markdown = renderMarkdown(spec, metrics, results, plan, { qualiEvidence });

  const citedEvPayload = qualiCitedCount > 0 && qualiEvidence instanceof Map
    ? `\n${JSON.stringify([...qualiEvidence.entries()].sort((a, b) => a[0].localeCompare(b[0])))}`
    : '';
  const artifactVersion = `sha256:${sha256(`${specText}\n${resultsText}\n${planText}${citedEvPayload}`).slice(0, 16)}`;
  const fingerprints = [
    `<meta name="artifact-version" content="${artifactVersion}">`,
    `<meta name="quanti-spec-sha256" content="${sha256(specText)}">`,
    `<meta name="quanti-results-sha256" content="${sha256(resultsText)}">`,
    `<meta name="quanti-plan-sha256" content="${sha256(planText)}">`,
  ].join('');

  const assembled = assembleReport({
    frameHtml: templateHtml,
    contentHtml,
    placeholders: { REPORT_FINGERPRINTS: fingerprints, TITLE: esc(spec.title) },
    watermark,
    outPath: null,
  });

  if (!assembled.valid) {
    return {
      valid: false,
      error: assembled.error,
      externals: assembled.externals,
      unresolved: assembled.unresolved,
      html: assembled.html,
      markdown,
      metrics,
      artifactVersion,
    };
  }

  return {
    valid: true,
    html: assembled.html,
    htmlSha256: sha256(assembled.html),
    bytes: assembled.bytes,
    watermark: assembled.watermark,
    markdown,
    markdownSha256: sha256(markdown),
    metrics,
    artifactVersion,
  };
}

export function renderReportFromFiles({
  specPath,
  resultsPath,
  planPath,
  templatePath = path.join(ROOT, 'assets', 'report-shell.html'),
  outputPath,
  markdownPath = null,
}) {
  const absSpec = path.resolve(specPath);
  const absResults = path.resolve(resultsPath);
  const absPlan = path.resolve(planPath);
  const absTemplate = path.resolve(templatePath);

  if (!fs.existsSync(absSpec)) throw new Error(`找不到 report-spec.json：${absSpec}`);
  if (!fs.existsSync(absResults)) throw new Error(`找不到 analysis-results.json：${absResults}`);
  if (!fs.existsSync(absPlan)) throw new Error(`找不到 plan.json：${absPlan}`);
  if (!fs.existsSync(absTemplate)) throw new Error(`找不到模板外壳：${absTemplate}`);

  const specText = fs.readFileSync(absSpec, 'utf8');
  const resultsText = fs.readFileSync(absResults, 'utf8');
  const planText = fs.readFileSync(absPlan, 'utf8');

  const spec = JSON.parse(specText);
  const results = JSON.parse(resultsText);
  const plan = JSON.parse(planText);

  loadAndValidateSchema(path.join(ROOT, 'contracts', 'report-spec.schema.json'), spec, 'report-spec.json');
  loadAndValidateSchema(path.join(ROOT, 'contracts', 'analysis-results.schema.json'), results, 'analysis-results.json');
  loadAndValidateSchema(path.join(ROOT, 'contracts', 'plan.schema.json'), plan, 'plan.json');

  if (spec.context_id !== plan.context_id) {
    throw new Error(`report-spec.context_id (${spec.context_id}) does not match plan.context_id (${plan.context_id}).`);
  }

  const runDir = path.dirname(absSpec);
  const qualiEvRes = resolveQualiEvidenceRefs(runDir, spec);
  if (qualiEvRes.citedCount > 0) {
    const evErrs = [
      ...qualiEvRes.integrityErrors,
      ...(qualiEvRes.missing.length ? [`未知定性原音 evidence_id：${qualiEvRes.missing.join(', ')}`] : []),
      ...(qualiEvRes.summaryViolations.length ? [`禁止引用 provenance="unverified_summary" 的定性原音证据：${qualiEvRes.summaryViolations.join('；')}`] : []),
    ];
    if (evErrs.length > 0) {
      throw new Error(`定性原音引用核验失败（未写盘）：${evErrs.join('；')}`);
    }
  }

  const compiled = compileReportArtifacts({
    specText,
    resultsText,
    planText,
    spec,
    results,
    plan,
    templateHtml: fs.readFileSync(absTemplate, 'utf8'),
    qualiEvidence: qualiEvRes.resolved,
    qualiCitedCount: qualiEvRes.citedCount,
  });

  if (!compiled.valid) {
    return {
      valid: false,
      error: compiled.error,
      externals: compiled.externals,
      unresolved: compiled.unresolved,
      written: false,
    };
  }

  const written = writeVerifiedReportPair({
    htmlPath: outputPath,
    htmlContent: compiled.html,
    mdPath: markdownPath || null,
    mdContent: markdownPath ? compiled.markdown : null,
  });
  const absOut = written.html.path;
  const absMd = written.markdown ? written.markdown.path : null;

  return {
    valid: true,
    out: absOut,
    markdown: absMd,
    bytes: compiled.bytes,
    html_sha256: compiled.htmlSha256,
    markdown_sha256: compiled.markdownSha256,
    watermark: compiled.watermark,
    artifact_version: compiled.artifactVersion,
    sections: spec.sections.length,
    judgments: spec.judgments.length,
    facts: spec.facts.length,
    metrics: Object.keys(compiled.metrics).length,
    primary_method: plan.primary_method,
  };
}

export function runRenderCommand(argv) {
  const parsed = parseStrictArgs(argv, {
    values: ['--template', '--output', '--markdown'],
  });
  if (parsed.help) return { code: 0, stdout: RENDER_HELP.trimEnd() };

  const runDirArg = parsed.positionals[0];
  if (!runDirArg) {
    cliFail(`render 需要 <RUN_DIRECTORY>。\n\n${RENDER_HELP.trimEnd()}`);
  }
  const runDir = path.resolve(runDirArg);
  if (!fs.existsSync(runDir) || !fs.statSync(runDir).isDirectory()) {
    cliFail(`找不到运行目录：${runDir}`, 1);
  }

  const outputPath = strFlag(parsed.flags, '--output') ?? path.join(runDir, 'analysis-report.html');
  const markdownPath = strFlag(parsed.flags, '--markdown') ?? path.join(runDir, 'analysis-report.md');
  const templatePath = strFlag(parsed.flags, '--template') ?? path.join(ROOT, 'assets', 'report-shell.html');

  let result;
  try {
    result = renderReportFromFiles({
      specPath: path.join(runDir, 'report-spec.json'),
      resultsPath: path.join(runDir, 'analysis-results.json'),
      planPath: path.join(runDir, 'plan.json'),
      templatePath,
      outputPath,
      markdownPath,
    });
  } catch (err) {
    cliFail(err.message, 1);
  }

  if (!result.valid) {
    const detail = result.error === 'external_dependency'
      ? `外部依赖：${result.externals.map((e) => e.message).join(' / ')} —— report.html 未写盘`
      : `未解析的占位符：${result.unresolved.join(' ')} —— report.html 未写盘`;
    return {
      code: 1,
      stdout: JSON.stringify(result, null, 2),
      stderr: detail,
    };
  }

  return {
    code: 0,
    stdout: JSON.stringify(result, null, 2),
  };
}
