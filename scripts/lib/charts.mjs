/**
 * planners-quanti-box 瑞士国际主义出版风（Swiss Editorial）内联 SVG 图表编译深模块。
 *
 * 统一视觉语法（与 planners-quali-box 共享瑞士出版家族）：
 *   1. Architectural Paper & Zero-Radius Plates（#FAFAF8 纸底 / #FFFFFF 零圆角画布 / 1px #111111 顶线）
 *   2. Charcoal Ink + Stone + Single Deep Vermilion（#111111 纯黑主阶 / #C9C9C3 石灰 / #73736D 对比灰 / #B8321A 印刷深朱红焦点）
 *   3. Direct Labeling Without Halos（直接标注数值与标签，零白描边光晕）
 *   4. Whisper Hairlines & Strong Zero Baseline（#F1F1EC 更淡发丝网格 / #E8E8E2 结构线 / 1.5px #111111 实黑主轴与 0 轴）
 *   5. Tabular Typographic Hierarchy（tabular-nums，最小字号 >= 11.5px）
 *
 * 五条硬工艺底线：
 *   1. 自适应画布高度与柱宽 + 中英文混合动态留白 + 负值左留白与零轴双向基线
 *   2. 确定性标签防碰撞（Y 推开与二维散点/气泡避让 + 右边界基准线翻转）
 *   3. 全局唯一数字格式器（formatChartNumber / formatTickValue / compileMetrics 同源，缓存 Intl.NumberFormat，拦截重复单位）
 *   4. Fail-fast：拦截 NaN / Infinity / undefined / [object Object] / 非有限坐标 / 重复单位（含 万万/亿亿） / 未舍入长浮点（放行 p=0.0001） / 轴压扁 (<15%)
 *   5. 单一真源数据推导（chartTableHeads / chartTableRows / deriveFunnelStages / deriveEcdfPoints / extractChartValues）
 */

import crypto from 'node:crypto';

export const CHART_TYPES = [
  'bar', 'line', 'dot', 'diverging-bar', 'scatter', 'dumbbell',
  'stacked-bar', 'normalized-stacked-bar', 'heatmap', 'histogram',
  'ecdf', 'box', 'interval', 'strip', 'small-multiple-line',
  'slope', 'bubble', 'quadrant',
  'waterfall', 'funnel', 'combo-bar-line', 'grouped-bar',
];

export const FORBIDDEN_POINT_KEYS = [
  'metric', 'x_metric', 'y_metric', 'size_metric',
  'start_metric', 'end_metric', 'low_metric', 'mid_metric', 'high_metric',
  'bar_metric', 'line_metric', 'count_metric', 'median_metric',
];

export const esc = (v) => String(v ?? '')
  .replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]))
  .replace(/\{\{/g, '&#123;&#123;');

export function coord(n, label = 'coord') {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new Error(`Non-finite SVG coordinate (${label}): ${n}`);
  }
  const rounded = Number(n.toFixed(2));
  return Object.is(rounded, -0) ? 0 : rounded;
}

const NUMBER_FORMAT_CACHE = new Map();
const CHINESE_MAGNITUDE_UNIT_RE = /[万亿]/;
const DUPLICATE_UNIT_RE = /万万|亿亿|%%|元元|篇篇|次次/;
const STAT_PRECISION_PREFIX_RE = /(?:^|[\s(（\[,;，；:：])(?:[pPqQ]|R²|R\^2|r²|r\^2|α|alpha|FDR)\s*(?:&lt;=|&gt;=|&lt;|&gt;|&le;|&ge;|<=|>=|[=<>≤≥])\s*$/;

const SWISS_PALETTE = Object.freeze({
  paper: '#FAFAF8',
  surface: '#FFFFFF',
  surfaceSubtle: '#F6F6F2',
  ink: '#111111',
  inkSecondary: '#4A4A45',
  inkMuted: '#686862',
  gridHairline: '#F1F1EC',
  ruleSubtle: '#E8E8E2',
  axisStrong: '#111111',
  accent: '#B8321A',
  accentSoft: '#FAF1EF',
  barNeutral: '#C9C9C3',
  barContrast: '#73736D',
  groupedNonHighlight: Object.freeze(['#C9C9C3', '#73736D', '#E2E2DC']),
  funnelStages: Object.freeze(['#111111', '#4A4A45', '#73736D', '#9B9B94', '#C9C9C3']),
  comboBarNeutral: '#D8D8D2',
  comboBarHighlight: '#B8B8B1',
  heatmapStart: '#F6F6F2',
  heatmapEnd: '#1F1F1D',
  heatmapRgbStart: Object.freeze([246, 246, 242]),
  heatmapRgbEnd: Object.freeze([31, 31, 29]),
});

function getNumberFormatter(safeDigits, notation) {
  const key = notation ? `${safeDigits}|${notation}` : String(safeDigits);
  let formatter = NUMBER_FORMAT_CACHE.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat('zh-CN', {
      maximumFractionDigits: safeDigits,
      ...(notation ? { notation } : {}),
    });
    NUMBER_FORMAT_CACHE.set(key, formatter);
  }
  return formatter;
}

export function formatNumber(value, digits = 1, notation = undefined) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Non-finite numeric value: ${value}`);
  }
  const safeDigits = Math.max(0, Math.min(3, Number.isInteger(digits) ? digits : 1));
  return getNumberFormatter(safeDigits, notation).format(Object.is(value, -0) ? 0 : value);
}

export function formatChartNumber(value, item = {}, { signed = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Chart value is non-finite: ${value}`);
  }
  const digits = Math.max(0, Math.min(3, Number.isInteger(item.digits) ? item.digits : 1));
  const format = item.format ?? 'number';
  let unit = item.unit ?? '';
  const numVal = Object.is(value, -0) ? 0 : value;
  let display;

  if (format === 'percent') {
    if (!item.input_scale) {
      throw new Error('Chart percent values must declare input_scale=fraction|percent.');
    }
    const scaled = item.input_scale === 'fraction' ? numVal * 100 : numVal;
    display = formatNumber(scaled, digits);
    unit = '%';
  } else if (format === 'compact') {
    display = CHINESE_MAGNITUDE_UNIT_RE.test(unit)
      ? formatNumber(numVal, digits)
      : formatNumber(numVal, digits, 'compact');
  } else if (format === 'currency') {
    display = formatNumber(numVal, digits);
    unit ||= '元';
  } else {
    display = formatNumber(numVal, digits);
  }

  const signPrefix = signed && numVal > 0 ? '+' : '';
  const formatted = `${signPrefix}${display}${unit}`;
  if (DUPLICATE_UNIT_RE.test(formatted) || (unit && formatted.endsWith(`${unit}${unit}`))) {
    throw new Error(`Duplicate unit detected in formatted value: ${formatted}`);
  }
  return { value: numVal, display: `${signPrefix}${display}`, unit, formatted };
}

export function formatTickValue(value, fmt = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Tick value is non-finite: ${value}`);
  }
  const clean = Math.abs(value) < 1e-12 ? 0 : value;
  const format = fmt.format ?? 'number';
  const maxDigits = Math.max(0, Math.min(3, Number.isInteger(fmt.digits) ? fmt.digits : 1));

  if (format === 'percent') {
    const inputScale = fmt.input_scale ?? 'percent';
    const scaled = inputScale === 'fraction' ? clean * 100 : clean;
    const isInt = Math.abs(scaled - Math.round(scaled)) < 1e-6;
    const tickDigits = isInt ? 0 : Math.min(2, Math.max(1, maxDigits));
    return formatChartNumber(clean, { ...fmt, format: 'percent', input_scale: inputScale, digits: tickDigits }).formatted;
  }
  if (format === 'compact') {
    const unit = fmt.unit ?? '';
    if (CHINESE_MAGNITUDE_UNIT_RE.test(unit)) {
      const isInt = Math.abs(clean - Math.round(clean)) < 1e-6;
      return formatChartNumber(clean, { ...fmt, format: 'compact', unit, digits: isInt ? 0 : maxDigits }).formatted;
    }
    const abs = Math.abs(clean);
    let tickDigits;
    if (abs >= 1e8) {
      tickDigits = Math.abs((clean / 1e8) % 1) < 1e-6 ? 0 : Math.max(1, Math.min(maxDigits || 1, 2));
    } else if (abs >= 1e4) {
      tickDigits = Math.abs((clean / 1e4) % 1) < 1e-6 ? 0 : Math.max(1, Math.min(maxDigits || 1, 2));
    } else {
      const isInt = Math.abs(clean - Math.round(clean)) < 1e-6;
      tickDigits = isInt ? 0 : maxDigits;
    }
    return formatChartNumber(clean, { ...fmt, format: 'compact', unit, digits: tickDigits }).formatted;
  }
  const isInt = Math.abs(clean - Math.round(clean)) < 1e-6;
  return formatChartNumber(clean, { ...fmt, format, digits: isInt ? 0 : maxDigits }).formatted;
}

const CJK_WIDE_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;
const UPPER_WIDE_RE = /[A-ZWM]/;
const NARROW_CHAR_RE = /[ilI.,:;|!'\s]/;

function charWidthUnits(ch) {
  if (CJK_WIDE_RE.test(ch)) return 1.05;
  if (UPPER_WIDE_RE.test(ch)) return 0.68;
  if (NARROW_CHAR_RE.test(ch)) return 0.34;
  return 0.58;
}

export function estimateTextWidth(text, fontSize = 12) {
  let units = 0;
  for (const ch of String(text ?? '')) {
    units += charWidthUnits(ch);
  }
  return units * fontSize;
}

export function truncateText(text, maxPx, fontSize = 12) {
  const raw = String(text ?? '');
  if (estimateTextWidth(raw, fontSize) <= maxPx) return raw;
  const ellW = charWidthUnits('…') * fontSize;
  let out = '';
  let units = 0;
  for (const ch of raw) {
    const nextUnits = units + charWidthUnits(ch);
    if (nextUnits * fontSize + ellW > maxPx) break;
    units = nextUnits;
    out += ch;
  }
  return `${out.trimEnd()}…`;
}

export function wrapLabelLines(text, maxPx = 200, fontSize = 12, maxLines = 2) {
  const raw = String(text ?? '').trim();
  if (!raw) return [''];
  if (estimateTextWidth(raw, fontSize) <= maxPx || maxLines <= 1) {
    return [truncateText(raw, maxPx, fontSize)];
  }
  const chars = [...raw];
  const lines = [];
  let current = '';
  let currentUnits = 0;
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    const nextUnits = currentUnits + charWidthUnits(ch);
    if (nextUnits * fontSize > maxPx && current.length > 0) {
      if (lines.length + 1 >= maxLines) {
        const remaining = current + chars.slice(i).join('');
        lines.push(truncateText(remaining, maxPx, fontSize));
        return lines;
      }
      const breakIdx = Math.max(
        current.lastIndexOf(' '),
        current.lastIndexOf('·'),
        current.lastIndexOf('/'),
        current.lastIndexOf('（'),
        current.lastIndexOf('('),
        current.lastIndexOf('、'),
      );
      if (breakIdx >= Math.floor(current.length * 0.45)) {
        const keepSep = current[breakIdx] === '（' || current[breakIdx] === '(' ? 0 : 1;
        lines.push(current.slice(0, breakIdx + keepSep).trim());
        current = current.slice(breakIdx + keepSep).trimStart() + ch;
      } else {
        lines.push(current.trim());
        current = ch.trimStart();
      }
      currentUnits = 0;
      for (const c of current) currentUnits += charWidthUnits(c);
    } else {
      current += ch;
      currentUnits = nextUnits;
    }
  }
  if (current.trim()) lines.push(truncateText(current.trim(), maxPx, fontSize));
  return lines.slice(0, maxLines);
}

export function renderMultilineText(lines, x, yCenter, {
  anchor = 'end',
  cls = 'chart-label',
  lineHeight = 15,
  extraAttrs = '',
} = {}) {
  const safeLines = Array.isArray(lines) ? lines : [String(lines ?? '')];
  if (safeLines.length === 1) {
    return `<text x="${coord(x, 'tx')}" y="${coord(yCenter + 4, 'ty')}" text-anchor="${anchor}" class="${cls}"${extraAttrs}>${esc(safeLines[0])}</text>`;
  }
  const startY = yCenter - ((safeLines.length - 1) * lineHeight) / 2 + 4;
  const tspans = safeLines.map((line, i) => (
    `<tspan x="${coord(x, 'tx')}" dy="${i === 0 ? 0 : lineHeight}">${esc(line)}</tspan>`
  )).join('');
  return `<text x="${coord(x, 'tx')}" y="${coord(startY, 'ty')}" text-anchor="${anchor}" class="${cls}"${extraAttrs}>${tspans}</text>`;
}

export function nudgeVerticalPositions(items, { minGap = 18, topBound = 24, bottomBound = 320 } = {}) {
  if (!items.length) return [];
  const indexed = items.map((item, idx) => ({ ...item, _idx: idx, y: item.desiredY }));
  indexed.sort((a, b) => a.desiredY - b.desiredY || a._idx - b._idx);

  for (let i = 0; i < indexed.length; i += 1) {
    const minY = i === 0 ? topBound : indexed[i - 1].y + minGap;
    if (indexed[i].y < minY) indexed[i].y = minY;
  }
  const overflow = indexed.at(-1).y - bottomBound;
  if (overflow > 0) {
    indexed.at(-1).y -= overflow;
    for (let i = indexed.length - 2; i >= 0; i -= 1) {
      const maxY = indexed[i + 1].y - minGap;
      if (indexed[i].y > maxY) indexed[i].y = maxY;
    }
    if (indexed[0].y < topBound) {
      const shift = topBound - indexed[0].y;
      for (const item of indexed) item.y += shift;
    }
  }
  const out = Array(items.length);
  for (const item of indexed) out[item._idx] = item;
  return out;
}

function boxesOverlap(a, b, pad = 2) {
  return !(
    a.x2 + pad < b.x1
    || a.x1 - pad > b.x2
    || a.y2 + pad < b.y1
    || a.y1 - pad > b.y2
  );
}

function place2DLabels(targets, obstacles, bounds) {
  // targets: [{ cx, cy, r, text, priority }]
  // bounds: { left, right, top, bottom }
  const placed = [];
  const ordered = targets.map((t, idx) => ({ ...t, _idx: idx })).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a._idx - b._idx);
  const results = Array(targets.length);

  for (const t of ordered) {
    const w = estimateTextWidth(t.text, 12);
    const h = 15;
    const gap = (t.r ?? 5) + 6;
    const candidates = [
      { x: t.cx + gap, y: t.cy + 4, anchor: 'start' },
      { x: t.cx, y: t.cy - gap - 2, anchor: 'middle' },
      { x: t.cx - gap, y: t.cy + 4, anchor: 'end' },
      { x: t.cx, y: t.cy + gap + 12, anchor: 'middle' },
      { x: t.cx + gap, y: t.cy - gap, anchor: 'start' },
      { x: t.cx - gap, y: t.cy - gap, anchor: 'end' },
      { x: t.cx + gap, y: t.cy + gap + 10, anchor: 'start' },
      { x: t.cx - gap, y: t.cy + gap + 10, anchor: 'end' },
      { x: t.cx, y: t.cy - gap - 18, anchor: 'middle' },
      { x: t.cx, y: t.cy + gap + 26, anchor: 'middle' },
    ];

    let best = null;
    let bestPenalty = Infinity;
    for (const c of candidates) {
      let x1 = c.anchor === 'start' ? c.x : (c.anchor === 'end' ? c.x - w : c.x - w / 2);
      let x2 = x1 + w;
      let y1 = c.y - h + 3;
      let y2 = c.y + 3;
      let lx = c.x;
      let ly = c.y;
      let penalty = 0;

      // Keep inside plot/SVG bounds cleanly
      if (x1 < bounds.left) {
        const shift = bounds.left - x1;
        x1 += shift; x2 += shift; lx += shift; penalty += 2;
      }
      if (x2 > bounds.right) {
        const shift = x2 - bounds.right;
        x1 -= shift; x2 -= shift; lx -= shift; penalty += 2;
      }
      if (y1 < bounds.top) {
        const shift = bounds.top - y1;
        y1 += shift; y2 += shift; ly += shift; penalty += 3;
      }
      if (y2 > bounds.bottom) {
        const shift = y2 - bounds.bottom;
        y1 -= shift; y2 -= shift; ly -= shift; penalty += 3;
      }

      const box = { x1, y1, x2, y2 };
      for (const p of placed) {
        if (boxesOverlap(box, p, 3)) penalty += 100;
      }
      for (const ob of obstacles) {
        if (ob === t._obstacle) continue;
        if (boxesOverlap(box, ob, 1)) penalty += 25;
      }
      const dist = Math.hypot((x1 + x2) / 2 - t.cx, (y1 + y2) / 2 - t.cy);
      penalty += dist * 0.02;

      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        best = { lx, ly, anchor: c.anchor, box, needsLeader: dist > (t.r ?? 5) + w * 0.5 + 14 };
      }
    }
    placed.push(best.box);
    results[t._idx] = { ...t, ...best };
  }
  return results;
}

export function niceTicks(min, max, target = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    throw new Error(`Invalid tick bounds: [${min}, ${max}]`);
  }
  if (min > max) [min, max] = [max, min];
  if (Math.abs(max - min) < 1e-12) {
    const pad = Math.abs(min) > 1e-12 ? Math.abs(min) * 0.2 : 1;
    min -= min === 0 ? 0 : pad;
    max += pad;
  }
  const rawStep = (max - min) / Math.max(1, target - 1);
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const mult = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
  const step = mult * magnitude;
  const start = Math.floor((min + step * 1e-9) / step) * step;
  const end = Math.ceil((max - step * 1e-9) / step) * step;
  const out = [];
  for (let i = 0; i <= 20; i += 1) {
    const v = start + i * step;
    if (v > end + step * 0.001) break;
    const clean = Math.abs(v) < step * 1e-6 ? 0 : Number(v.toPrecision(10));
    out.push(clean);
  }
  if (out.length < 2) return [Number(min.toPrecision(10)), Number(max.toPrecision(10))];
  return out;
}

export function computeAxisScale(values, {
  zeroBaseline,
  minOverride = null,
  maxOverride = null,
  padRatio = 0.08,
  targetTicks = 5,
  allowFixedSpan = false,
  label = 'axis',
} = {}) {
  const finite = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!finite.length) throw new Error(`No finite values for ${label}.`);

  const dataMin = Math.min(...finite);
  const dataMax = Math.max(...finite);
  const dataSpan = dataMax - dataMin;

  let lo;
  let hi;
  if (minOverride != null || maxOverride != null) {
    lo = minOverride != null ? Number(minOverride) : dataMin;
    hi = maxOverride != null ? Number(maxOverride) : dataMax;
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
      throw new Error(`Invalid explicit bounds for ${label}: [${lo}, ${hi}]`);
    }
  } else if (dataSpan === 0) {
    if (dataMin === 0) {
      lo = 0;
      hi = 1;
    } else if (dataMin > 0) {
      lo = zeroBaseline === false ? dataMin * 0.8 : 0;
      hi = dataMax * 1.2;
    } else {
      lo = dataMin * 1.2;
      hi = zeroBaseline === false ? dataMax * 0.8 : 0;
    }
  } else {
    const pad = dataSpan * padRatio;
    if (zeroBaseline === true) {
      lo = Math.min(0, dataMin - (dataMin < 0 ? pad : 0));
      hi = Math.max(0, dataMax + (dataMax > 0 ? pad : 0));
    } else if (zeroBaseline === false) {
      lo = dataMin >= 0 ? Math.max(0, dataMin - pad) : dataMin - pad;
      hi = dataMax <= 0 ? Math.min(0, dataMax + pad) : dataMax + pad;
    } else {
      const spansZero = dataMin <= 0 && dataMax >= 0;
      const nearZeroPos = dataMin >= 0 && dataMax > 0 && (dataSpan / dataMax >= 0.35);
      const nearZeroNeg = dataMax <= 0 && dataMin < 0 && (dataSpan / Math.abs(dataMin) >= 0.35);
      if (spansZero || nearZeroPos || nearZeroNeg) {
        lo = Math.min(0, dataMin - (dataMin < 0 ? pad : 0));
        hi = Math.max(0, dataMax + (dataMax > 0 ? pad : 0));
      } else {
        lo = dataMin >= 0 ? Math.max(0, dataMin - pad) : dataMin - pad;
        hi = dataMax <= 0 ? Math.min(0, dataMax + pad) : dataMax + pad;
      }
    }
  }

  let ticks = niceTicks(lo, hi, targetTicks);
  const axisMin = minOverride != null ? lo : ticks[0];
  const axisMax = maxOverride != null ? hi : ticks.at(-1);
  if (minOverride != null || maxOverride != null) {
    ticks = niceTicks(axisMin, axisMax, targetTicks).filter((t) => t >= axisMin - 1e-9 && t <= axisMax + 1e-9);
    if (ticks.length < 2) ticks = [axisMin, axisMax];
  }

  if (dataSpan > 0 && zeroBaseline !== true && !allowFixedSpan) {
    const axisSpan = axisMax - axisMin;
    const coverage = axisSpan > 0 ? dataSpan / axisSpan : 0;
    if (coverage < 0.15) {
      throw new Error(
        `Axis collapse guard (${label}): non-zero data span (${dataMin}..${dataMax}) occupies ${(coverage * 100).toFixed(1)}% (< 15%) of axis [${axisMin}, ${axisMax}]. Adjust bounds or explicitly set zero_baseline=true.`,
      );
    }
  }

  return { min: axisMin, max: axisMax, ticks, dataMin, dataMax };
}

function findUnroundedLongFloat(svg) {
  for (const m of svg.matchAll(/\b(?:x|y|x1|y1|x2|y2|cx|cy|r|width|height|points|d)="([^"]*)"/gi)) {
    const bad = m[1].match(/\d+\.\d{4,}/);
    if (bad) return bad[0];
  }
  for (const m of svg.matchAll(/>([^<]+)</g)) {
    const chunk = m[1];
    for (const numMatch of chunk.matchAll(/\d+\.\d{5,}/g)) {
      const before = chunk.slice(0, numMatch.index);
      if (STAT_PRECISION_PREFIX_RE.test(before)) continue;
      return numMatch[0];
    }
  }
  return null;
}

export function validateCompiledSvg(svg, title = '') {
  if (typeof svg !== 'string' || !svg.startsWith('<svg')) {
    throw new Error(`Compiled SVG for "${title}" is empty or malformed.`);
  }
  const textContents = [...svg.matchAll(/>([^<]+)</g)].map((m) => m[1]).join(' ');
  const badToken = textContents.match(/\b(?:NaN|Infinity|undefined)\b|\[object Object\]/);
  if (badToken) {
    throw new Error(`Chart "${title}" rendered invalid text artifact: ${badToken[0]}`);
  }
  const badAttr = svg.match(/(?:x|y|x1|y1|x2|y2|cx|cy|r|width|height|points|d)="[^"]*(?:NaN|Infinity|undefined)[^"]*"/i);
  if (badAttr) {
    throw new Error(`Chart "${title}" rendered non-finite SVG geometry: ${badAttr[0]}`);
  }
  const dupUnit = textContents.match(DUPLICATE_UNIT_RE);
  if (dupUnit) {
    throw new Error(`Chart "${title}" rendered duplicate unit: ${dupUnit[0]}`);
  }
  const longFloat = findUnroundedLongFloat(svg);
  if (longFloat) {
    throw new Error(`Chart "${title}" rendered unrounded long float: ${longFloat}`);
  }
  return svg;
}

export function hydrateChart(chart, results) {
  const binding = results?.results?.[chart.data_ref];
  if (!binding) throw new Error(`Unknown result_id: ${chart.data_ref}`);
  const raw = binding.value;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`Chart ${chart.title} data_ref must resolve to a non-empty array.`);
  }
  const decorate = (value, inheritedFmt) => {
    if (Array.isArray(value)) return value.map((v) => decorate(v, inheritedFmt));
    if (!value || typeof value !== 'object') return value;
    const forbidden = FORBIDDEN_POINT_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(value, key));
    if (forbidden.length) {
      throw new Error(`Chart ${chart.title} series point uses forbidden scalar metric binding (${forbidden.join(', ')}). Put specific evidence bindings in chart.result_refs and keep point values in the data_ref series.`);
    }
    const out = {
      ...value,
      digits: value.digits ?? inheritedFmt.digits,
      format: value.format ?? inheritedFmt.format,
      input_scale: value.input_scale ?? inheritedFmt.input_scale,
      unit: value.unit ?? inheritedFmt.unit,
    };
    if (out.segments) out.segments = decorate(out.segments, inheritedFmt);
    if (out.points) out.points = decorate(out.points, inheritedFmt);
    if (out.values) out.values = decorate(out.values, inheritedFmt);
    if (out.bars) out.bars = decorate(out.bars, inheritedFmt);
    return out;
  };
  const baseFmt = {
    digits: chart.digits ?? 1,
    format: chart.format ?? 'number',
    input_scale: chart.input_scale,
    unit: chart.unit ?? '',
  };
  return { ...chart, data: decorate(raw, baseFmt) };
}

export function extractChartValues(type, data) {
  const num = (v, label) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error(`invalid ${label}`);
    }
    return v;
  };
  if (type === 'scatter') {
    return data.flatMap((d, i) => [num(d.x, `x[${i}]`), num(d.y, `y[${i}]`)]);
  }
  if (type === 'bubble' || type === 'quadrant') {
    return data.flatMap((d, i) => [
      num(d.x, `x[${i}]`),
      num(d.y, `y[${i}]`),
      d.size == null ? 1 : num(d.size, `size[${i}]`),
    ]);
  }
  if (type === 'dumbbell' || type === 'slope') {
    return data.flatMap((d, i) => [num(d.start, `start[${i}]`), num(d.end, `end[${i}]`)]);
  }
  if (type === 'box') {
    return data.flatMap((d, i) => {
      if (d.q1 != null && d.median != null && d.q3 != null) {
        return [
          num(d.min ?? d.q1, `min[${i}]`),
          num(d.q1, `q1[${i}]`),
          num(d.median, `median[${i}]`),
          num(d.q3, `q3[${i}]`),
          num(d.max ?? d.q3, `max[${i}]`),
        ];
      }
      return [num(d.low, `low[${i}]`), num(d.mid, `mid[${i}]`), num(d.high, `high[${i}]`)];
    });
  }
  if (type === 'interval') {
    return data.flatMap((d, i) => [num(d.low, `low[${i}]`), num(d.mid, `mid[${i}]`), num(d.high, `high[${i}]`)]);
  }
  if (type === 'stacked-bar' || type === 'normalized-stacked-bar') {
    return data.flatMap((d, i) => (d.segments ?? []).map((s, j) => num(s.value, `segments[${i}][${j}]`)));
  }
  if (type === 'small-multiple-line') {
    return data.flatMap((s, i) => (s.points ?? []).map((p, j) => num(p.value, `points[${i}][${j}]`)));
  }
  if (type === 'histogram') {
    return data.map((d, i) => num(d.count ?? d.value, `histogram[${i}]`));
  }
  if (type === 'ecdf') {
    return data.flatMap((d, i) => (
      d.x != null && (d.cumulative_pct != null || d.y != null)
        ? [num(d.x, `x[${i}]`), num(d.cumulative_pct ?? d.y, `cumulative_pct[${i}]`)]
        : [num(d.value, `value[${i}]`)]
    ));
  }
  if (type === 'combo-bar-line') {
    return data.flatMap((d, i) => [
      num(d.bar ?? d.bar_value ?? d.value, `bar[${i}]`),
      num(d.line ?? d.line_value, `line[${i}]`),
    ]);
  }
  if (type === 'grouped-bar') {
    return data.flatMap((d, i) => (d.values ?? d.bars ?? d.segments ?? []).map((s, j) => num(s.value, `values[${i}][${j}]`)));
  }
  return data.map((d, i) => num(d.value, `value[${i}]`));
}

export function chartTableHeads(chartOrType) {
  const type = typeof chartOrType === 'string' ? chartOrType : chartOrType?.type;
  const chart = typeof chartOrType === 'object' ? chartOrType : null;
  if (type === 'bubble' || type === 'quadrant') return ['项目', chart?.x_label || 'X', chart?.y_label || 'Y', chart?.size_label || '规模'];
  if (type === 'scatter') return ['项目', chart?.x_label || 'X', chart?.y_label || 'Y'];
  if (type === 'dumbbell' || type === 'slope') return ['项目', '起点', '终点'];
  if (type === 'box') {
    const isFive = chart?.data?.some((d) => d.q1 != null && d.median != null && d.q3 != null);
    return isFive ? ['项目', '最小值', 'Q1', '中位数', 'Q3', '最大值'] : ['项目', '下界', '中心', '上界'];
  }
  if (type === 'interval') return ['项目', '下界', '中心', '上界'];
  if (type === 'stacked-bar' || type === 'normalized-stacked-bar') return ['项目', '构成', '数值'];
  if (type === 'heatmap') {
    const hasN = chart?.data?.some((d) => d.n != null || d.denominator != null);
    return hasN ? ['行', '列', '数值', '样本量'] : ['行', '列', '数值'];
  }
  if (type === 'small-multiple-line') return ['系列', '时间', '数值'];
  if (type === 'histogram') {
    const isPreBinned = chart?.data?.some((d) => d.bin_label != null || d.count != null);
    return isPreBinned ? ['区间', '频数/占比'] : ['项目', '数值'];
  }
  if (type === 'ecdf') {
    const isPre = chart?.data?.some((d) => d.x != null && (d.cumulative_pct != null || d.y != null));
    return isPre ? ['数值', '累计占比'] : ['项目', '数值'];
  }
  if (type === 'waterfall') return ['项目', '类型', '数值'];
  if (type === 'funnel') return ['阶段', '数值', '总转化率', '环节转化率'];
  if (type === 'combo-bar-line') return ['项目', chart?.bar_label || '柱图指标', chart?.line_label || '折线指标'];
  if (type === 'grouped-bar') return ['项目', '系列', '数值'];
  return ['项目', '数值'];
}

const WATERFALL_KIND_LABELS = {
  start: '期初',
  delta: '增减',
  subtotal: '小计',
  total: '合计',
};

function formatAxisFmt(chart, prefix = '') {
  if (!prefix) {
    return {
      format: chart.format ?? 'number',
      unit: chart.unit ?? '',
      digits: chart.digits ?? 1,
      input_scale: chart.input_scale,
    };
  }
  const hasExplicitFmt = chart[`${prefix}_format`] != null;
  return {
    format: chart[`${prefix}_format`] ?? chart.format ?? 'number',
    unit: chart[`${prefix}_unit`] ?? (hasExplicitFmt ? '' : (chart.unit ?? '')),
    digits: chart[`${prefix}_digits`] ?? chart.digits ?? 1,
    input_scale: chart[`${prefix}_input_scale`] ?? chart.input_scale,
  };
}

function deriveFunnelStages(chart, resolveDatum) {
  const data = (chart.data ?? []).map((d) => ({ ...d, r: resolveDatum(d) }));
  if (!data.length || data.some((d) => typeof d.r.value !== 'number' || !Number.isFinite(d.r.value) || d.r.value < 0)) {
    throw new Error(`Chart ${chart.title} contains invalid funnel data.`);
  }
  const firstVal = data[0].r.value;
  const maxBarVal = Math.max(firstVal, ...data.map((d) => d.r.value), 1e-9);
  const stages = data.map((d, i) => {
    const val = d.r.value;
    const ofTop = firstVal > 0 ? (val / firstVal) * 100 : (i === 0 ? 100 : 0);
    const ofTopText = firstVal > 0 ? `${formatNumber(ofTop, 1)}%` : (i === 0 ? '100%' : '—');
    const prev = i === 0 ? val : data[i - 1].r.value;
    const conv = i === 0 ? 100 : (prev > 0 ? (val / prev) * 100 : null);
    const stepPctText = i === 0 ? '100%' : (conv != null ? `${formatNumber(conv, 1)}%` : '—');
    const drop = (i === 0 || conv == null) ? 0 : Math.max(0, 100 - conv);
    let stepText = '';
    if (i > 0) {
      if (conv == null) {
        stepText = '—';
      } else if (conv > 100) {
        stepText = `↑ 转化 ${formatNumber(conv, 1)}% · 增量 +${formatNumber(conv - 100, 1)}%`;
      } else {
        stepText = `↓ 转化 ${formatNumber(conv, 1)}% · 流失 ${formatNumber(drop, 1)}%`;
      }
    }
    return {
      ...d,
      ofTop,
      ofTopText,
      conv,
      stepPctText,
      drop,
      valText: `${d.r.formatted} (${ofTopText})`,
      stepText,
    };
  });
  let worstStepIdx = -1;
  let maxDrop = 0;
  for (let i = 1; i < stages.length; i += 1) {
    if (stages[i].drop > maxDrop) {
      maxDrop = stages[i].drop;
      worstStepIdx = i;
    }
  }
  return { stages, firstVal, maxBarVal, worstStepIdx };
}

function deriveEcdfPoints(chart, resolveDatum) {
  const isPre = (chart.data ?? []).some((d) => d.x != null && (d.cumulative_pct != null || d.y != null));
  if (isPre) {
    const raw = (chart.data ?? []).map((d) => {
      const xv = Number(d.x);
      const rawP = Number(d.cumulative_pct ?? d.y);
      if (!Number.isFinite(xv) || !Number.isFinite(rawP)) {
        throw new Error(`Chart ${chart.title} has non-finite ECDF point.`);
      }
      return { d, x: xv, rawP };
    });
    if (!raw.length) throw new Error(`Chart ${chart.title} has invalid ECDF values.`);
    const maxRawP = Math.max(...raw.map((pt) => pt.rawP));
    const pctScale = chart.y_input_scale ?? (maxRawP > 1.001 ? 'percent' : 'fraction');
    const ordered = raw.map((pt) => {
      const p = Math.max(0, Math.min(1, pctScale === 'percent' ? pt.rawP / 100 : pt.rawP));
      return {
        x: pt.x,
        p,
        xFormatted: formatChartNumber(pt.x, pt.d).formatted,
        pctFormatted: formatChartNumber(pt.rawP, { format: 'percent', input_scale: pctScale, digits: 1 }).formatted,
      };
    });
    const sortedPoints = [...ordered].sort((a, b) => a.x - b.x);
    return { isPre: true, pctScale, ordered, points: sortedPoints };
  }
  const entries = (chart.data ?? []).map((d) => {
    const r = resolveDatum(d);
    const val = Number(r.value);
    if (!Number.isFinite(val)) throw new Error(`Chart ${chart.title} has invalid ECDF values.`);
    return { label: d.label, value: val, formatted: r.formatted };
  });
  if (!entries.length) throw new Error(`Chart ${chart.title} has invalid ECDF values.`);
  const vals = entries.map((e) => e.value).sort((a, b) => a - b);
  const points = vals.map((v, i) => ({ x: v, p: (i + 1) / vals.length }));
  return { isPre: false, pctScale: 'fraction', ordered: entries, points };
}

export function chartTableRows(chart, resolveDatum) {
  if (chart.type === 'scatter') {
    const xf = formatAxisFmt(chart, 'x'), yf = formatAxisFmt(chart, 'y');
    return chart.data.map((d) => [
      d.label,
      formatChartNumber(Number(d.x), xf).formatted,
      formatChartNumber(Number(d.y), yf).formatted,
    ]);
  }
  if (chart.type === 'bubble' || chart.type === 'quadrant') {
    const xf = formatAxisFmt(chart, 'x'), yf = formatAxisFmt(chart, 'y'), sf = formatAxisFmt(chart, 'size');
    return chart.data.map((d) => [
      d.label,
      formatChartNumber(Number(d.x), xf).formatted,
      formatChartNumber(Number(d.y), yf).formatted,
      d.size != null ? formatChartNumber(Number(d.size), sf).formatted : '1',
    ]);
  }
  if (chart.type === 'dumbbell' || chart.type === 'slope') {
    return chart.data.map((d) => [d.label, resolveDatum(d, 'start').formatted, resolveDatum(d, 'end').formatted]);
  }
  if (chart.type === 'box') {
    const isFive = chart.data.some((d) => d.q1 != null && d.median != null && d.q3 != null);
    if (isFive) {
      return chart.data.map((d) => [
        d.label,
        formatChartNumber(Number(d.min ?? d.q1), d).formatted,
        formatChartNumber(Number(d.q1), d).formatted,
        formatChartNumber(Number(d.median), d).formatted,
        formatChartNumber(Number(d.q3), d).formatted,
        formatChartNumber(Number(d.max ?? d.q3), d).formatted,
      ]);
    }
    return chart.data.map((d) => [d.label, resolveDatum(d, 'low').formatted, resolveDatum(d, 'mid').formatted, resolveDatum(d, 'high').formatted]);
  }
  if (chart.type === 'interval') {
    return chart.data.map((d) => [d.label, resolveDatum(d, 'low').formatted, resolveDatum(d, 'mid').formatted, resolveDatum(d, 'high').formatted]);
  }
  if (chart.type === 'stacked-bar' || chart.type === 'normalized-stacked-bar') {
    return chart.data.flatMap((d) => (d.segments ?? []).map((s) => [d.label, s.label, resolveDatum(s).formatted]));
  }
  if (chart.type === 'heatmap') {
    const hasN = chart.data.some((d) => d.n != null || d.denominator != null);
    return chart.data.map((d) => {
      const base = [d.row, d.column, resolveDatum(d).formatted];
      if (hasN) base.push(d.n != null ? `n=${d.n}` : (d.denominator != null ? String(d.denominator) : '—'));
      return base;
    });
  }
  if (chart.type === 'small-multiple-line') {
    return chart.data.flatMap((s) => (s.points ?? []).map((p) => [s.label, p.label, resolveDatum(p).formatted]));
  }
  if (chart.type === 'histogram') {
    const isPre = chart.data.some((d) => d.bin_label != null || d.count != null);
    if (isPre) {
      return chart.data.map((d) => [
        d.bin_label ?? d.label,
        formatChartNumber(Number(d.count ?? d.value), d).formatted,
      ]);
    }
    return chart.data.map((d) => [d.label, resolveDatum(d).formatted]);
  }
  if (chart.type === 'ecdf') {
    const derived = deriveEcdfPoints(chart, resolveDatum);
    if (derived.isPre) {
      return derived.ordered.map((pt) => [pt.xFormatted, pt.pctFormatted]);
    }
    return derived.ordered.map((e) => [e.label, e.formatted]);
  }
  if (chart.type === 'waterfall') {
    return chart.data.map((d) => {
      const kind = d.kind ?? d.type ?? 'delta';
      const signed = kind === 'delta';
      return [d.label, WATERFALL_KIND_LABELS[kind] ?? kind, formatChartNumber(Number(d.value), d, { signed }).formatted];
    });
  }
  if (chart.type === 'funnel') {
    const { stages } = deriveFunnelStages(chart, resolveDatum);
    return stages.map((s) => [s.label, s.r.formatted, s.ofTopText, s.stepPctText]);
  }
  if (chart.type === 'combo-bar-line') {
    const bf = formatAxisFmt(chart, 'bar');
    const lf = formatAxisFmt(chart, 'line');
    return chart.data.map((d) => [
      d.label,
      formatChartNumber(Number(d.bar ?? d.bar_value ?? d.value), bf).formatted,
      formatChartNumber(Number(d.line ?? d.line_value), lf).formatted,
    ]);
  }
  if (chart.type === 'grouped-bar') {
    return chart.data.flatMap((d) => (d.values ?? d.bars ?? d.segments ?? []).map((s) => [
      d.label,
      s.series ?? s.label,
      resolveDatum(s).formatted,
    ]));
  }
  return chart.data.map((d) => [d.label, resolveDatum(d).formatted]);
}

function metricAttrs(resolved) {
  return resolved?.metricId
    ? ` data-metric-id="${esc(resolved.metricId)}" data-metric-value="${esc(resolved.value)}"`
    : '';
}

function adaptiveRowMetrics(count, hasWrappedLabels) {
  let rowH;
  let barH;
  if (count <= 4) {
    rowH = 44;
    barH = 22;
  } else if (count <= 10) {
    rowH = 38;
    barH = 20;
  } else {
    rowH = Math.max(32, Math.min(36, Math.round(460 / count)));
    barH = Math.max(15, Math.min(18, Math.round(rowH * 0.54)));
  }
  if (hasWrappedLabels) rowH = Math.max(rowH, 44);
  return { rowH, barH };
}

function computeLeftMargin(labels, maxLabelPx = 216, minLeft = 86, maxLeft = 246) {
  const wrapped = labels.map((lbl) => wrapLabelLines(lbl, maxLabelPx, 12, 2));
  const maxLineW = Math.max(48, ...wrapped.flatMap((lines) => lines.map((l) => estimateTextWidth(l, 12))));
  const left = Math.max(minLeft, Math.min(maxLeft, Math.ceil(maxLineW + 22)));
  const hasWrapped = wrapped.some((lines) => lines.length > 1);
  return { left, wrapped, hasWrapped };
}

function renderWrappingLegend(items, { xStart, xEnd, yStart, swatch = 'rect' }) {
  let cx = xStart;
  let cy = yStart;
  const lineH = 22;
  const parts = [];
  for (const item of items) {
    const labelW = estimateTextWidth(item.label, 12);
    const swatchW = item.kind === 'line' ? 20 : 12;
    const itemW = swatchW + 6 + labelW + 18;
    if (cx > xStart && cx + itemW > xEnd) {
      cx = xStart;
      cy += lineH;
    }
    if (item.kind === 'line') {
      parts.push(
        `<line x1="${coord(cx)}" y1="${coord(cy - 4)}" x2="${coord(cx + 16)}" y2="${coord(cy - 4)}" class="${item.cls}"${item.stroke ? ` style="stroke:${item.stroke}"` : ''}/>`
        + `<circle cx="${coord(cx + 8)}" cy="${coord(cy - 4)}" r="3.5" class="line-dot is-highlight"/>`,
      );
    } else if (item.kind === 'circle' || swatch === 'circle') {
      parts.push(`<circle cx="${coord(cx + 5)}" cy="${coord(cy - 4)}" r="4.5" class="${item.cls}"/>`);
    } else {
      parts.push(`<rect x="${coord(cx)}" y="${coord(cy - 9)}" width="10" height="10" class="${item.cls}"${item.fill ? ` style="fill:${item.fill}"` : ''}/>`);
    }
    parts.push(`<text x="${coord(cx + swatchW + 5)}" y="${coord(cy)}" class="legend-label">${esc(item.label)}</text>`);
    cx += itemW;
  }
  return { svg: parts.join(''), bottomY: cy + 14 };
}

function wrapChartSvg(width, height, chart, plainText, body) {
  return `<svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(plainText(chart.alt ?? chart.title))}"><title>${esc(plainText(chart.title))}</title>${body}</svg>`;
}

function clampZero(scale) {
  return Math.max(scale.min, Math.min(scale.max, 0));
}

function computeNegativeLeftReserve(formattedNegLabels, fontSize = 12.5, pad = 20) {
  if (!formattedNegLabels || formattedNegLabels.length === 0) return 0;
  const maxW = Math.max(...formattedNegLabels.map((s) => estimateTextWidth(s, fontSize)));
  return Math.ceil(maxW + pad);
}

function renderHorizontalGrid(ticks, tickLabels, { left, right, width, y, zeroAxis = false }) {
  return ticks.map((v, idx) => {
    const isZero = zeroAxis && Math.abs(v) < 1e-9;
    const py = y(v);
    const linePart = isZero
      ? ''
      : `<line x1="${coord(left)}" y1="${coord(py)}" x2="${coord(width - right)}" y2="${coord(py)}" class="grid"/>`;
    const lblAttrs = isZero ? ' style="font-weight:700;fill:var(--ink)"' : '';
    return `${linePart}<text x="${coord(left - 10)}" y="${coord(py + 4)}" text-anchor="end" class="axis-label"${lblAttrs}>${esc(tickLabels[idx])}</text>`;
  }).join('');
}

function renderVerticalGrid(ticks, tickLabels, { top, bottom, height, x, zeroAxis = false }) {
  return ticks.map((v, idx) => {
    const isZero = zeroAxis && Math.abs(v) < 1e-9;
    const px = x(v);
    const linePart = isZero
      ? ''
      : `<line x1="${coord(px)}" y1="${coord(top - 4)}" x2="${coord(px)}" y2="${coord(height - bottom)}" class="grid"/>`;
    const lblAttrs = isZero ? ' style="font-weight:700;fill:var(--ink)"' : '';
    return `${linePart}<text x="${coord(px)}" y="${coord(height - 10)}" text-anchor="middle" class="axis-label"${lblAttrs}>${esc(tickLabels[idx])}</text>`;
  }).join('');
}

function renderVerticalBenchmark({
  value,
  label = null,
  defaultLabel = null,
  x,
  top,
  bottom,
  height,
  width,
  right = 16,
  labelY = null,
  lineTop = null,
}) {
  if (!Number.isFinite(value)) return '';
  const bx = x(value);
  const text = label != null ? String(label) : defaultLabel;
  const y1 = lineTop ?? (top - 8);
  let textSvg = '';
  if (text) {
    const labelW = estimateTextWidth(text, 11.5);
    const rightBound = width - 10;
    const flipEnd = (bx + 6 + labelW > rightBound) || (bx > width - right - Math.max(85, labelW + 10));
    const anchor = flipEnd ? 'end' : 'start';
    const tx = flipEnd ? Math.max(labelW + 8, bx - 6) : Math.min(rightBound - labelW, bx + 6);
    const ly = labelY ?? (top - 12);
    textSvg = `<text x="${coord(tx)}" y="${coord(ly)}" text-anchor="${anchor}" class="benchmark-label">${esc(text)}</text>`;
  }
  return `<line x1="${coord(bx)}" y1="${coord(y1)}" x2="${coord(bx)}" y2="${coord(height - bottom)}" class="benchmark"/>${textSvg}`;
}

function renderHorizontalBenchmark({
  value,
  label = null,
  defaultLabel = null,
  y,
  left,
  right,
  width,
  top = 0,
}) {
  if (!Number.isFinite(value)) return '';
  const by = y(value);
  const text = label != null ? String(label) : defaultLabel;
  let textSvg = '';
  if (text) {
    const ly = by - 6 < top + 12 ? by + 15 : by - 6;
    textSvg = `<text x="${coord(width - right - 4)}" y="${coord(ly)}" text-anchor="end" class="benchmark-label">${esc(text)}</text>`;
  }
  return `<line x1="${coord(left)}" y1="${coord(by)}" x2="${coord(width - right)}" y2="${coord(by)}" class="benchmark"/>${textSvg}`;
}

function setupCartesianXYPlane(chart, xs, ys, {
  xFmt,
  yFmt,
  xBench = null,
  yBench = null,
  width = 820,
  height = 388,
  padRatio = 0.12,
  top = 42,
  right = 42,
  minLeft = 68,
  yTitleY = null,
  xBenchLabelY = null,
}) {
  const xVals = Number.isFinite(xBench) ? [...xs, xBench] : xs;
  const yVals = Number.isFinite(yBench) ? [...ys, yBench] : ys;

  const xScale = computeAxisScale(xVals, {
    zeroBaseline: chart.x_zero_baseline ?? chart.zero_baseline,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio,
    targetTicks: 5,
    label: `${chart.title}:x`,
  });
  const yScale = computeAxisScale(yVals, {
    zeroBaseline: chart.y_zero_baseline ?? chart.zero_baseline,
    minOverride: chart.y_min ?? null,
    maxOverride: chart.y_max ?? null,
    padRatio,
    targetTicks: 5,
    label: `${chart.title}:y`,
  });

  const yTickLabels = yScale.ticks.map((v) => formatTickValue(v, yFmt));
  const xTickLabels = xScale.ticks.map((v) => formatTickValue(v, xFmt));
  const left = Math.max(minLeft, Math.min(130, Math.ceil(Math.max(...yTickLabels.map((t) => estimateTextWidth(t, 12))) + 20)));
  const bottom = chart.x_label ? 66 : 46;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const x = (v) => left + (plotW * (v - xScale.min)) / (xScale.max - xScale.min || 1);
  const y = (v) => top + plotH * (1 - (v - yScale.min) / (yScale.max - yScale.min || 1));

  const yGrid = renderHorizontalGrid(yScale.ticks, yTickLabels, { left, right, width, y });
  const xTicksSvg = xScale.ticks.map((v, idx) => (
    `<line x1="${coord(x(v))}" y1="${coord(height - bottom)}" x2="${coord(x(v))}" y2="${coord(height - bottom + 5)}" class="axis"/>`
    + `<text x="${coord(x(v))}" y="${coord(height - bottom + 20)}" text-anchor="middle" class="axis-label">${esc(xTickLabels[idx])}</text>`
  )).join('');

  const benchSvg = renderVerticalBenchmark({
    value: xBench,
    label: chart.x_benchmark_label ?? null,
    x,
    top,
    bottom,
    height,
    width,
    right,
    lineTop: top,
    labelY: xBenchLabelY ?? (top + 13),
  }) + renderHorizontalBenchmark({
    value: yBench,
    label: chart.y_benchmark_label ?? null,
    y,
    left,
    right,
    width,
    top,
  });

  const yTitle = chart.y_label
    ? `<text x="${coord(left)}" y="${coord(yTitleY ?? (top - 18))}" text-anchor="start" class="axis-title">${esc(chart.y_label)}</text>`
    : '';
  const xTitle = chart.x_label
    ? `<text x="${coord(left + plotW / 2)}" y="${coord(height - 12)}" text-anchor="middle" class="axis-title">${esc(chart.x_label)}</text>`
    : '';
  const xAxis = `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>`;

  return {
    xScale,
    yScale,
    left,
    right,
    top,
    bottom,
    plotW,
    plotH,
    x,
    y,
    yGrid,
    xTicksSvg,
    benchSvg,
    yTitle,
    xTitle,
    xAxis,
  };
}

function medianOf(nums) {
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function olsTrend(xs, ys) {
  const n = xs.length;
  if (n < 2) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i += 1) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) ** 2;
  }
  if (Math.abs(den) < 1e-12) return null;
  const slope = num / den;
  const intercept = my - slope * mx;
  return { slope, intercept };
}

// ============================================================================
// 1..18 Upgraded Chart Compilers
// ============================================================================

function renderBarChart(chart, resolveDatum, plainText) {
  const data = chart.data.map((d) => ({ ...d, r: resolveDatum(d) }));
  if (!data.length || data.some((d) => typeof d.r.value !== 'number' || !Number.isFinite(d.r.value))) {
    throw new Error(`Chart ${chart.title} contains non-numeric or empty bar data.`);
  }
  const width = 820;
  const xFmt = formatAxisFmt(chart);
  const { left: labelColW, wrapped, hasWrapped } = computeLeftMargin(data.map((d) => d.label));
  const negValues = data.filter((d) => d.r.value < 0);
  const posValues = data.filter((d) => d.r.value >= 0);
  const hasNeg = negValues.length > 0;
  const negReserve = computeNegativeLeftReserve(negValues.map((d) => d.r.formatted), 12.5, 20);
  const plotLeft = labelColW + negReserve;
  const maxPosW = posValues.length
    ? Math.max(48, ...posValues.map((d) => estimateTextWidth(d.r.formatted, 12.5)))
    : 28;
  const right = Math.max(hasNeg ? 40 : 72, Math.ceil(maxPosW + 22));
  const hasBench = Number.isFinite(chart.benchmark);
  const top = hasBench ? 34 : 18;
  const bottom = hasNeg ? 30 : 20;
  const { rowH, barH } = adaptiveRowMetrics(data.length, hasWrapped);
  const height = Math.max(168, top + data.length * rowH + bottom);

  const vals = data.map((d) => d.r.value);
  const allVals = hasBench ? [...vals, chart.benchmark] : vals;
  const scale = computeAxisScale(allVals, {
    zeroBaseline: true,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: hasNeg ? 0.05 : 0.04,
    label: `${chart.title}:x`,
  });
  const span = scale.max - scale.min || 1;
  const plotW = Math.max(180, width - plotLeft - right);
  const x = (v) => plotLeft + (plotW * (v - scale.min)) / span;
  const zeroX = x(clampZero(scale));

  const gridSvg = hasNeg
    ? renderVerticalGrid(
      scale.ticks,
      scale.ticks.map((v) => formatTickValue(v, xFmt)),
      { top, bottom, height, x, zeroAxis: true },
    )
    : '';
  const baseline = `<line x1="${coord(zeroX)}" y1="${coord(top - 6)}" x2="${coord(zeroX)}" y2="${coord(height - bottom)}" class="axis"/>`;

  const benchSvg = hasBench
    ? renderVerticalBenchmark({
      value: chart.benchmark,
      label: chart.benchmark_label ?? null,
      defaultLabel: `基准 ${formatTickValue(chart.benchmark, xFmt)}`,
      x,
      top,
      bottom,
      height,
      width,
      right,
    })
    : '';

  const hasExplicitNegHi = negValues.some((d) => d.highlight === true || chart.highlight === d.label);
  const deepestNegVal = hasNeg ? Math.min(...negValues.map((d) => d.r.value)) : 0;

  const rows = data.map((d, i) => {
    const v = d.r.value;
    const x1 = Math.min(zeroX, x(v));
    const w = Math.max(2, Math.abs(x(v) - zeroX));
    const yMid = top + i * rowH + rowH / 2;
    const barY = yMid - barH / 2;
    const hi = d.highlight === true || chart.highlight === d.label;
    const isFocalNeg = v < 0 && (hi || (!hasExplicitNegHi && v === deepestNegVal));
    const barCls = v < 0
      ? (isFocalNeg ? 'bar is-negative' : 'bar is-negative-soft')
      : (hi ? 'bar is-highlight' : 'bar');
    const valX = v >= 0 ? x(v) + 8 : x(v) - 8;
    const valAnchor = v >= 0 ? 'start' : 'end';
    const valCls = v < 0
      ? (isFocalNeg ? 'chart-value is-negative' : 'chart-value is-muted')
      : (hi ? (hasNeg ? 'chart-value is-strong' : 'chart-value is-accent') : 'chart-value');
    return renderMultilineText(wrapped[i], labelColW - 12, yMid)
      + `<rect x="${coord(x1)}" y="${coord(barY)}" width="${coord(w)}" height="${coord(barH)}" class="${barCls}"/>`
      + `<text x="${coord(valX)}" y="${coord(yMid + 4.5)}" text-anchor="${valAnchor}" class="${valCls}"${metricAttrs(d.r)}>${esc(d.r.formatted)}</text>`;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, `${gridSvg}${benchSvg}${rows}${baseline}`);
}

function renderDivergingBarChart(chart, resolveDatum, plainText) {
  const data = chart.data.map((d) => ({ ...d, r: resolveDatum(d) }));
  if (!data.length || data.some((d) => typeof d.r.value !== 'number' || !Number.isFinite(d.r.value))) {
    throw new Error(`Chart ${chart.title} contains non-numeric or empty diverging-bar data.`);
  }
  const width = 820;
  const xFmt = formatAxisFmt(chart);
  const { left: labelColW, wrapped, hasWrapped } = computeLeftMargin(data.map((d) => d.label), 196, 86, 222);

  const negValues = data.filter((d) => d.r.value < 0);
  const posValues = data.filter((d) => d.r.value >= 0);
  const negReserve = computeNegativeLeftReserve(
    negValues.map((d) => formatChartNumber(d.r.value, d, { signed: true }).formatted),
    12.5,
    20,
  );
  const maxPosLabelW = posValues.length
    ? Math.max(...posValues.map((d) => estimateTextWidth(formatChartNumber(d.r.value, d, { signed: true }).formatted, 12.5)))
    : 40;

  const plotLeft = labelColW + (negValues.length ? negReserve : 10);
  const right = Math.max(66, Math.ceil(maxPosLabelW + 22));
  const top = Number.isFinite(chart.benchmark) ? 34 : 28;
  const bottom = 30;
  const { rowH, barH } = adaptiveRowMetrics(data.length, hasWrapped);
  const height = Math.max(176, top + data.length * rowH + bottom);

  const vals = data.map((d) => d.r.value);
  const allVals = Number.isFinite(chart.benchmark) ? [...vals, chart.benchmark, 0] : [...vals, 0];
  const scale = computeAxisScale(allVals, {
    zeroBaseline: true,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: 0.05,
    label: `${chart.title}:x`,
  });
  const plotW = Math.max(180, width - plotLeft - right);
  const x = (v) => plotLeft + (plotW * (v - scale.min)) / (scale.max - scale.min || 1);
  const zeroX = x(clampZero(scale));

  const gridSvg = renderVerticalGrid(
    scale.ticks,
    scale.ticks.map((v) => formatTickValue(v, xFmt)),
    { top, bottom, height, x, zeroAxis: true },
  );
  const zeroLine = `<line x1="${coord(zeroX)}" y1="${coord(top - 6)}" x2="${coord(zeroX)}" y2="${coord(height - bottom)}" class="axis"/>`;

  const benchSvg = Number.isFinite(chart.benchmark)
    ? renderVerticalBenchmark({
      value: chart.benchmark,
      label: chart.benchmark_label ?? null,
      defaultLabel: '基准',
      x,
      top,
      bottom,
      height,
      width,
      right,
      lineTop: top - 6,
      labelY: top - 10,
    })
    : '';

  const hasExplicitNegHi = negValues.some((d) => d.highlight === true || chart.highlight === d.label);
  const deepestNegVal = negValues.length ? Math.min(...negValues.map((d) => d.r.value)) : 0;

  const rows = data.map((d, i) => {
    const v = d.r.value;
    const signedFmt = formatChartNumber(v, d, { signed: true });
    const x1 = Math.min(zeroX, x(v));
    const w = Math.max(2, Math.abs(x(v) - zeroX));
    const yMid = top + i * rowH + rowH / 2;
    const barY = yMid - barH / 2;
    const hi = d.highlight === true || chart.highlight === d.label;
    const isFocalNeg = v < 0 && (hi || (!hasExplicitNegHi && v === deepestNegVal));
    const barCls = v < 0
      ? (isFocalNeg ? 'bar is-negative' : 'bar is-negative-soft')
      : (hi ? 'bar is-highlight' : 'bar is-positive-soft');
    const valX = v >= 0 ? x(v) + 8 : x(v) - 8;
    const valAnchor = v >= 0 ? 'start' : 'end';
    const valCls = v < 0 ? 'chart-value is-negative' : (hi ? 'chart-value is-strong' : 'chart-value');
    return renderMultilineText(wrapped[i], labelColW - 12, yMid)
      + `<rect x="${coord(x1)}" y="${coord(barY)}" width="${coord(w)}" height="${coord(barH)}" class="${barCls}"/>`
      + `<text x="${coord(valX)}" y="${coord(yMid + 4.5)}" text-anchor="${valAnchor}" class="${valCls}"${metricAttrs(d.r)}>${esc(signedFmt.formatted)}</text>`;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, `${gridSvg}${benchSvg}${rows}${zeroLine}`);
}

function renderDotChart(chart, resolveDatum, plainText) {
  const data = chart.data.map((d) => ({ ...d, r: resolveDatum(d) }));
  if (!data.length || data.some((d) => typeof d.r.value !== 'number' || !Number.isFinite(d.r.value))) {
    throw new Error(`Chart ${chart.title} contains non-numeric or empty dot data.`);
  }
  const width = 820;
  const { left, wrapped, hasWrapped } = computeLeftMargin(data.map((d) => d.label));
  const maxValW = Math.max(50, ...data.map((d) => estimateTextWidth(d.r.formatted, 12.5)));
  const right = Math.max(76, Math.ceil(maxValW + 24));
  const hasBench = Number.isFinite(chart.benchmark);
  const top = hasBench ? 34 : 20;
  const xFmt = formatAxisFmt(chart);

  const vals = data.map((d) => d.r.value);
  const allVals = hasBench ? [...vals, chart.benchmark] : vals;
  const scale = computeAxisScale(allVals, {
    zeroBaseline: chart.zero_baseline,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: 0.03,
    targetTicks: 5,
    label: `${chart.title}:x`,
  });

  const nonZeroBase = Math.abs(scale.min) > 1e-12;
  const bottom = nonZeroBase ? 36 : 22;
  const { rowH } = adaptiveRowMetrics(data.length, hasWrapped);
  const height = Math.max(176, top + data.length * rowH + bottom);
  const plotW = width - left - right;
  const x = (v) => left + (plotW * (v - scale.min)) / (scale.max - scale.min || 1);
  const stemBaseX = scale.min <= 0 && scale.max >= 0 ? x(0) : left;

  const baseline = `<line x1="${coord(stemBaseX)}" y1="${coord(top - 6)}" x2="${coord(stemBaseX)}" y2="${coord(height - bottom)}" class="axis"/>`;
  const bottomTicks = nonZeroBase
    ? `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>`
      + scale.ticks.map((v) => `<text x="${coord(x(v))}" y="${coord(height - 10)}" text-anchor="middle" class="axis-label">${esc(formatTickValue(v, xFmt))}</text>`).join('')
    : '';

  const benchSvg = hasBench
    ? renderVerticalBenchmark({
      value: chart.benchmark,
      label: chart.benchmark_label ?? null,
      defaultLabel: `基准 ${formatTickValue(chart.benchmark, xFmt)}`,
      x,
      top,
      bottom,
      height,
      width,
      right,
    })
    : '';

  const rows = data.map((d, i) => {
    const yMid = top + i * rowH + rowH / 2;
    const cx = x(d.r.value);
    const hi = d.highlight === true || chart.highlight === d.label;
    return renderMultilineText(wrapped[i], left - 12, yMid)
      + `<line x1="${coord(stemBaseX)}" y1="${coord(yMid)}" x2="${coord(cx)}" y2="${coord(yMid)}" class="dot-stem"/>`
      + `<circle cx="${coord(cx)}" cy="${coord(yMid)}" r="${hi ? 6.5 : 5}" class="dot${hi ? ' is-highlight' : ''}"${metricAttrs(d.r)}/>`
      + `<text x="${coord(cx + (hi ? 12 : 10))}" y="${coord(yMid + 4.5)}" text-anchor="start" class="chart-value${hi ? ' is-accent' : ''}">${esc(d.r.formatted)}</text>`;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, `${baseline}${bottomTicks}${benchSvg}${rows}`);
}

function renderLineChart(chart, resolveDatum, plainText) {
  const data = chart.data.map((d) => ({ ...d, r: resolveDatum(d) }));
  if (!data.length || data.some((d) => typeof d.r.value !== 'number' || !Number.isFinite(d.r.value))) {
    throw new Error(`Chart ${chart.title} contains non-numeric or empty line data.`);
  }
  const width = 820;
  const height = 344;
  const yFmt = formatAxisFmt(chart);

  const bandByLabel = new Map();
  if (Array.isArray(chart.confidence_band)) {
    for (const b of chart.confidence_band) {
      if (b && b.label != null && Number.isFinite(Number(b.low)) && Number.isFinite(Number(b.high))) {
        bandByLabel.set(String(b.label), { low: Number(b.low), high: Number(b.high) });
      }
    }
  }
  const bandPoints = data.map((d) => {
    if (Number.isFinite(Number(d.low)) && Number.isFinite(Number(d.high))) {
      return { low: Number(d.low), high: Number(d.high) };
    }
    return bandByLabel.get(String(d.label)) ?? null;
  });
  const hasBand = bandPoints.every((b) => b !== null);

  const rawVals = data.map((d) => d.r.value);
  const allVals = [...rawVals];
  if (hasBand) {
    for (const b of bandPoints) allVals.push(b.low, b.high);
  }
  if (Number.isFinite(chart.benchmark)) allVals.push(chart.benchmark);

  const scale = computeAxisScale(allVals, {
    zeroBaseline: chart.zero_baseline,
    minOverride: chart.y_min ?? null,
    maxOverride: chart.y_max ?? null,
    padRatio: 0.12,
    targetTicks: 5,
    label: `${chart.title}:y`,
  });

  const tickLabels = scale.ticks.map((v) => formatTickValue(v, yFmt));
  const maxTickW = Math.max(40, ...tickLabels.map((t) => estimateTextWidth(t, 12)));
  const left = Math.max(66, Math.min(126, Math.ceil(maxTickW + 18)));
  const lastValW = estimateTextWidth(data.at(-1).r.formatted, 12.5);
  const right = Math.max(54, Math.min(112, Math.ceil(lastValW + 18)));
  const hasEvents = Array.isArray(chart.events) && chart.events.length > 0;
  const hasShaded = (Array.isArray(chart.shaded_periods) && chart.shaded_periods.length > 0)
    || (Array.isArray(chart.partial_periods) && chart.partial_periods.length > 0);
  const top = (chart.y_label || hasEvents || hasShaded) ? 48 : 34;
  const bottom = 52;

  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const x = (i) => left + plotW * (data.length <= 1 ? 0.5 : i / (data.length - 1));
  const y = (v) => top + plotH * (1 - (v - scale.min) / (scale.max - scale.min || 1));

  const periods = chart.shaded_periods ?? chart.partial_periods ?? [];
  const labelToIdx = new Map(data.map((d, i) => [String(d.label), i]));
  const shadedSvg = periods.map((p) => {
    const startIdx = typeof p === 'string' ? labelToIdx.get(p) : labelToIdx.get(String(p.start ?? p.label));
    const endIdx = typeof p === 'string' ? startIdx : labelToIdx.get(String(p.end ?? p.start ?? p.label));
    if (startIdx == null || endIdx == null) return '';
    const stepW = data.length > 1 ? plotW / (data.length - 1) : 40;
    const x1 = Math.max(left, x(Math.min(startIdx, endIdx)) - stepW * 0.25);
    const x2 = Math.min(width - right, x(Math.max(startIdx, endIdx)) + stepW * 0.15);
    const cap = typeof p === 'object' && p.label ? `<text x="${coord((x1 + x2) / 2)}" y="${coord(top - 10)}" text-anchor="middle" class="benchmark-label">${esc(p.label)}</text>` : '';
    return `<rect x="${coord(x1)}" y="${coord(top)}" width="${coord(Math.max(6, x2 - x1))}" height="${coord(plotH)}" class="shaded-period"/>${cap}`;
  }).join('');

  const gridSvg = renderHorizontalGrid(scale.ticks, tickLabels, { left, right, width, y });

  const yTitleSvg = chart.y_label
    ? `<text x="${coord(left)}" y="${coord(top - 24)}" text-anchor="start" class="axis-title">${esc(chart.y_label)}</text>`
    : '';

  const benchSvg = Number.isFinite(chart.benchmark)
    ? renderHorizontalBenchmark({
      value: chart.benchmark,
      label: chart.benchmark_label ?? null,
      defaultLabel: `基准 ${formatTickValue(chart.benchmark, yFmt)}`,
      y,
      left,
      right,
      width,
      top,
    })
    : '';

  const eventsSvg = (chart.events ?? []).map((ev) => {
    const idx = labelToIdx.get(String(ev.label ?? ev.x_label));
    if (idx == null) return '';
    const ex = x(idx);
    const evText = String(ev.text ?? ev.label ?? '');
    const evW = estimateTextWidth(evText, 11.5);
    const anchor = ex + evW / 2 > width - right - 4 ? 'end' : (ex - evW / 2 < left + 4 ? 'start' : 'middle');
    const tx = anchor === 'end' ? ex - 5 : (anchor === 'start' ? ex + 5 : ex);
    return `<line x1="${coord(ex)}" y1="${coord(top)}" x2="${coord(ex)}" y2="${coord(height - bottom)}" class="benchmark is-event"/>`
      + `<text x="${coord(tx)}" y="${coord(top - 8)}" text-anchor="${anchor}" class="benchmark-label is-event">${esc(evText)}</text>`;
  }).join('');

  let bandSvg = '';
  if (hasBand) {
    const upper = data.map((_, i) => `${coord(x(i))},${coord(y(bandPoints[i].high))}`);
    const lower = data.map((_, i) => `${coord(x(i))},${coord(y(bandPoints[i].low))}`).reverse();
    bandSvg = `<polygon points="${[...upper, ...lower].join(' ')}" class="confidence-band"/>`;
  }

  const polyPts = data.map((d, i) => `${coord(x(i))},${coord(y(d.r.value))}`).join(' ');

  const labelCandidates = [];
  data.forEach((d, i) => {
    const hi = d.highlight === true || chart.highlight === d.label;
    const show = hi || i === 0 || i === data.length - 1 || Boolean(d.annotation);
    if (show) {
      const px = x(i);
      const py = y(d.r.value);
      const isLast = i === data.length - 1;
      const isFirst = i === 0;
      const anchor = isLast ? 'start' : (isFirst ? 'start' : 'middle');
      const lx = isLast ? px + 8 : px;
      const ly = isLast ? py + 4 : Math.max(top + 14, py - 13);
      labelCandidates.push({ i, d, hi, px, py, lx, ly, anchor, isLast });
    }
  });
  for (let a = 1; a < labelCandidates.length; a += 1) {
    const prev = labelCandidates[a - 1];
    const curr = labelCandidates[a];
    if (!curr.isLast && Math.abs(curr.lx - prev.lx) < 58 && Math.abs(curr.ly - prev.ly) < 16) {
      curr.ly = curr.py + 20 <= height - bottom - 6 ? curr.py + 20 : Math.max(top + 14, prev.ly - 17);
    }
  }
  const labelByIdx = new Map(labelCandidates.map((c) => [c.i, c]));

  const dotsSvg = data.map((d, i) => {
    const hi = d.highlight === true || chart.highlight === d.label;
    const px = x(i);
    const py = y(d.r.value);
    const showDot = hi || i === 0 || i === data.length - 1 || data.length <= 12;
    const lc = labelByIdx.get(i);
    const dotPart = showDot
      ? `<circle cx="${coord(px)}" cy="${coord(py)}" r="${hi ? 5 : 3.2}" class="line-dot${hi ? ' is-highlight' : ''}"${metricAttrs(d.r)}><title>${esc(d.label)}: ${esc(d.r.formatted)}</title></circle>`
      : '';
    const txtPart = lc
      ? `<text x="${coord(lc.lx)}" y="${coord(lc.ly)}" text-anchor="${lc.anchor}" class="chart-value${hi ? ' is-accent' : ''}">${esc(d.r.formatted)}</text>`
      : '';
    return dotPart + txtPart;
  }).join('');

  const maxXLabelW = Math.max(24, ...data.map((d) => estimateTextWidth(d.label, 12)));
  const maxVisibleX = Math.max(2, Math.floor(plotW / (maxXLabelW + 14)));
  const stepX = Math.max(1, Math.ceil(data.length / maxVisibleX));
  const xLabelsSvg = data.map((d, i) => {
    const isLast = i === data.length - 1;
    const show = i === 0 || isLast || (i % stepX === 0 && (data.length - 1 - i) >= Math.ceil(stepX * 0.55));
    if (!show) return '';
    return `<text x="${coord(x(i))}" y="${coord(height - 20)}" text-anchor="middle" class="axis-label">${esc(d.label)}</text>`;
  }).join('');

  const xAxisLine = `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>`;

  return wrapChartSvg(width, height, chart, plainText, `${shadedSvg}${gridSvg}${yTitleSvg}${benchSvg}${eventsSvg}${bandSvg}${xAxisLine}<polyline points="${polyPts}" class="line"/>${dotsSvg}${xLabelsSvg}`);
}

function renderScatterChart(chart, _resolveDatum, plainText) {
  const xFmt = formatAxisFmt(chart, 'x');
  const yFmt = formatAxisFmt(chart, 'y');
  const data = chart.data.map((d) => ({
    ...d,
    x: formatChartNumber(Number(d.x), xFmt),
    y: formatChartNumber(Number(d.y), yFmt),
  }));
  if (!data.length) throw new Error(`Chart ${chart.title} contains empty scatter data.`);

  const width = 820;
  const height = 388;
  const xs = data.map((d) => d.x.value);
  const ys = data.map((d) => d.y.value);
  const plane = setupCartesianXYPlane(chart, xs, ys, {
    xFmt,
    yFmt,
    xBench: Number.isFinite(chart.x_benchmark) ? chart.x_benchmark : null,
    yBench: Number.isFinite(chart.y_benchmark) ? chart.y_benchmark : null,
    width,
    height,
    padRatio: 0.12,
    top: chart.y_label ? 42 : 28,
    right: 42,
    minLeft: 68,
  });
  const { xScale, yScale, left, right, top, bottom, x, y, yGrid, xTicksSvg, benchSvg, yTitle, xTitle, xAxis } = plane;

  let trendSvg = '';
  if (chart.trendline) {
    const fit = olsTrend(xs, ys);
    if (fit) {
      const tx1 = Math.max(xScale.min, Math.min(...xs));
      const tx2 = Math.min(xScale.max, Math.max(...xs));
      const ty1 = Math.max(yScale.min, Math.min(yScale.max, fit.intercept + fit.slope * tx1));
      const ty2 = Math.max(yScale.min, Math.min(yScale.max, fit.intercept + fit.slope * tx2));
      trendSvg = `<line x1="${coord(x(tx1))}" y1="${coord(y(ty1))}" x2="${coord(x(tx2))}" y2="${coord(y(ty2))}" class="trendline"/>`;
    }
  }

  const obstacles = data.map((d) => {
    const cx = x(d.x.value);
    const cy = y(d.y.value);
    const rad = (d.highlight === true || chart.highlight === d.label) ? 7 : 5;
    return { x1: cx - rad, y1: cy - rad, x2: cx + rad, y2: cy + rad };
  });

  const labelTargets = [];
  data.forEach((d, i) => {
    const hi = d.highlight === true || chart.highlight === d.label;
    if (hi || data.length <= 8) {
      labelTargets.push({
        cx: x(d.x.value),
        cy: y(d.y.value),
        r: hi ? 7 : 5,
        text: d.label,
        hi,
        priority: hi ? 10 : 1,
        _obstacle: obstacles[i],
      });
    }
  });
  const placedLabels = place2DLabels(labelTargets, obstacles, {
    left: left + 4,
    right: width - right - 4,
    top: top + 4,
    bottom: height - bottom - 4,
  });

  const dotsSvg = data.map((d) => {
    const hi = d.highlight === true || chart.highlight === d.label;
    return `<circle cx="${coord(x(d.x.value))}" cy="${coord(y(d.y.value))}" r="${hi ? 6.5 : 5}" class="dot${hi ? ' is-highlight' : ''}"${hi ? '' : ' fill-opacity="0.72"'}><title>${esc(d.label)}: ${esc(d.x.formatted)}, ${esc(d.y.formatted)}</title></circle>`;
  }).join('');

  const labelsSvg = placedLabels.map((p) => {
    const leader = p.needsLeader
      ? `<line x1="${coord(p.cx)}" y1="${coord(p.cy)}" x2="${coord(p.lx)}" y2="${coord(p.ly - 4)}" class="leader-line"/>`
      : '';
    return `${leader}<text x="${coord(p.lx)}" y="${coord(p.ly)}" text-anchor="${p.anchor}" class="${p.hi ? 'chart-value is-accent' : 'chart-label chart-label-overlay'}">${esc(p.text)}</text>`;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, `${yGrid}${xAxis}${xTicksSvg}${benchSvg}${trendSvg}${dotsSvg}${labelsSvg}${yTitle}${xTitle}`);
}

function renderDumbbellChart(chart, resolveDatum, plainText) {
  const data = chart.data.map((d) => ({ ...d, start: resolveDatum(d, 'start'), end: resolveDatum(d, 'end') }));
  if (!data.length || data.some((d) => !Number.isFinite(d.start.value) || !Number.isFinite(d.end.value))) {
    throw new Error(`Chart ${chart.title} contains non-numeric or empty dumbbell data.`);
  }
  const width = 820;
  const xFmt = formatAxisFmt(chart);
  const { left, wrapped, hasWrapped } = computeLeftMargin(data.map((d) => d.label));

  const deltas = data.map((d) => formatChartNumber(d.end.value - d.start.value, d, { signed: true }).formatted);
  const rightTexts = data.map((d, i) => `${d.end.formatted} (${deltas[i]})`);
  const maxRightW = Math.max(88, ...rightTexts.map((t) => estimateTextWidth(t, 12)));
  const right = Math.max(108, Math.min(186, Math.ceil(maxRightW + 24)));

  const startLabel = chart.start_label ?? '起点';
  const endLabel = chart.end_label ?? '终点';
  const legend = renderWrappingLegend([
    { label: startLabel, cls: 'dot start', kind: 'circle' },
    { label: endLabel, cls: 'dot is-highlight', kind: 'circle' },
  ], { xStart: left, xEnd: width - 20, yStart: 18, swatch: 'circle' });

  const top = legend.bottomY + 6;
  const bottom = 36;
  const { rowH } = adaptiveRowMetrics(data.length, hasWrapped);
  const height = Math.max(196, top + data.length * rowH + bottom);

  const vals = data.flatMap((d) => [d.start.value, d.end.value]);
  const scale = computeAxisScale(vals, {
    zeroBaseline: chart.zero_baseline,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: 0.1,
    label: `${chart.title}:x`,
  });
  const plotW = width - left - right;
  const x = (v) => left + (plotW * (v - scale.min)) / (scale.max - scale.min || 1);

  const gridSvg = renderVerticalGrid(
    scale.ticks,
    scale.ticks.map((v) => formatTickValue(v, xFmt)),
    { top, bottom, height, x },
  );

  const rows = data.map((d, i) => {
    const yMid = top + i * rowH + rowH / 2;
    const x1 = x(d.start.value);
    const x2 = x(d.end.value);
    const diff = d.end.value - d.start.value;
    const lineCls = diff > 0 ? 'dumbbell-line is-positive' : (diff < 0 ? 'dumbbell-line is-negative' : 'dumbbell-line');
    const hi = d.highlight === true || chart.highlight === d.label;
    const textX = Math.max(x1, x2) + 12;
    const deltaCls = diff < 0 ? 'chart-value is-negative' : (hi ? 'chart-value is-accent' : 'chart-value');
    return renderMultilineText(wrapped[i], left - 12, yMid)
      + `<line x1="${coord(x1)}" y1="${coord(yMid)}" x2="${coord(x2)}" y2="${coord(yMid)}" class="${lineCls}"/>`
      + `<circle cx="${coord(x1)}" cy="${coord(yMid)}" r="5" class="dot start"${metricAttrs(d.start)}><title>${esc(d.label)} ${esc(startLabel)}: ${esc(d.start.formatted)}</title></circle>`
      + `<circle cx="${coord(x2)}" cy="${coord(yMid)}" r="${hi ? 6.5 : 5.5}" class="dot is-highlight"${metricAttrs(d.end)}><title>${esc(d.label)} ${esc(endLabel)}: ${esc(d.end.formatted)}</title></circle>`
      + `<text x="${coord(textX)}" y="${coord(yMid + 4.5)}" text-anchor="start" class="${deltaCls}">${esc(rightTexts[i])}</text>`;
  }).join('');

  const baseAxis = `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>`;
  return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${gridSvg}${baseAxis}${rows}`);
}

function renderSlopeChart(chart, resolveDatum, plainText) {
  const data = chart.data.map((d) => ({ ...d, start: resolveDatum(d, 'start'), end: resolveDatum(d, 'end') }));
  if (!data.length || data.some((d) => !Number.isFinite(d.start.value) || !Number.isFinite(d.end.value))) {
    throw new Error(`Chart ${chart.title} contains non-numeric or empty slope data.`);
  }
  const width = 820;
  const startLabel = chart.start_label ?? '起点';
  const endLabel = chart.end_label ?? '终点';

  const leftTexts = data.map((d) => `${truncateText(d.label, 175, 12)}  ${d.start.formatted}`);
  const rightTexts = data.map((d) => {
    const delta = formatChartNumber(d.end.value - d.start.value, d, { signed: true }).formatted;
    return `${d.end.formatted} (${delta})`;
  });

  const maxLeftW = Math.max(110, Math.min(255, Math.ceil(Math.max(...leftTexts.map((t) => estimateTextWidth(t, 12))) + 24)));
  const maxRightW = Math.max(110, Math.min(210, Math.ceil(Math.max(...rightTexts.map((t) => estimateTextWidth(t, 12))) + 24)));
  const leftColX = maxLeftW;
  const rightColX = Math.max(leftColX + 240, width - maxRightW);

  const top = 46;
  const bottom = 28;
  const height = Math.max(260, Math.min(460, top + Math.max(data.length, 4) * 44 + bottom));

  const vals = data.flatMap((d) => [d.start.value, d.end.value]);
  const scale = computeAxisScale(vals, {
    zeroBaseline: chart.zero_baseline ?? false,
    minOverride: chart.y_min ?? null,
    maxOverride: chart.y_max ?? null,
    padRatio: 0.1,
    label: `${chart.title}:y`,
  });
  const plotH = height - top - bottom;
  const y = (v) => top + plotH * (1 - (v - scale.min) / (scale.max - scale.min || 1));

  // Deterministic Y-nudging on BOTH left and right columns so close items NEVER overlap!
  const leftNudged = nudgeVerticalPositions(
    data.map((d, i) => ({ i, desiredY: y(d.start.value) })),
    { minGap: 20, topBound: top + 4, bottomBound: height - bottom - 4 },
  );
  const rightNudged = nudgeVerticalPositions(
    data.map((d, i) => ({ i, desiredY: y(d.end.value) })),
    { minGap: 20, topBound: top + 4, bottomBound: height - bottom - 4 },
  );

  const colGuides = `<line x1="${coord(leftColX)}" y1="${coord(top - 6)}" x2="${coord(leftColX)}" y2="${coord(height - bottom + 6)}" class="axis"/>`
    + `<line x1="${coord(rightColX)}" y1="${coord(top - 6)}" x2="${coord(rightColX)}" y2="${coord(height - bottom + 6)}" class="axis"/>`
    + `<text x="${coord(leftColX)}" y="${coord(22)}" text-anchor="middle" class="axis-title">${esc(startLabel)}</text>`
    + `<text x="${coord(rightColX)}" y="${coord(22)}" text-anchor="middle" class="axis-title">${esc(endLabel)}</text>`;

  // Draw non-highlighted lines first, highlighted lines on top
  const order = data.map((_, i) => i).sort((a, b) => {
    const ha = data[a].highlight === true || chart.highlight === data[a].label ? 1 : 0;
    const hb = data[b].highlight === true || chart.highlight === data[b].label ? 1 : 0;
    return ha - hb || a - b;
  });

  const marks = order.map((i) => {
    const d = data[i];
    const y1 = y(d.start.value);
    const y2 = y(d.end.value);
    const hi = d.highlight === true || chart.highlight === d.label;
    const isNeg = d.tone === 'negative' || (hi && d.end.value < d.start.value);
    const strokeCls = hi ? (isNeg ? 'slope-line line-negative' : 'slope-line line') : 'slope-line line-muted';
    const dotCls = hi ? (isNeg ? 'dot is-negative' : 'dot is-strong') : 'dot';
    const ly = leftNudged[i].y;
    const ry = rightNudged[i].y;
    const leftLeader = Math.abs(ly - y1) > 5
      ? `<line x1="${coord(leftColX - 4)}" y1="${coord(y1)}" x2="${coord(leftColX - 11)}" y2="${coord(ly)}" class="leader-line"/>`
      : '';
    const rightLeader = Math.abs(ry - y2) > 5
      ? `<line x1="${coord(rightColX + 4)}" y1="${coord(y2)}" x2="${coord(rightColX + 11)}" y2="${coord(ry)}" class="leader-line"/>`
      : '';
    const txtCls = hi ? (isNeg ? 'chart-value is-negative' : 'chart-value is-strong') : 'chart-label';
    return `<line x1="${coord(leftColX)}" y1="${coord(y1)}" x2="${coord(rightColX)}" y2="${coord(y2)}" class="${strokeCls}"/>`
      + `<circle cx="${coord(leftColX)}" cy="${coord(y1)}" r="${hi ? 4.5 : 3.5}" class="${dotCls}"${metricAttrs(d.start)}/>`
      + `<circle cx="${coord(rightColX)}" cy="${coord(y2)}" r="${hi ? 4.5 : 3.5}" class="${dotCls}"${metricAttrs(d.end)}/>`
      + leftLeader
      + `<text x="${coord(leftColX - 13)}" y="${coord(ly + 4)}" text-anchor="end" class="${txtCls}">${esc(leftTexts[i])}</text>`
      + rightLeader
      + `<text x="${coord(rightColX + 13)}" y="${coord(ry + 4)}" text-anchor="start" class="${txtCls}">${esc(rightTexts[i])}</text>`;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, `${colGuides}${marks}`);
}

function renderStackedChart(chart, resolveDatum, plainText, normalized = false) {
  const rows = chart.data.map((row) => ({ ...row, segments: (row.segments ?? []).map((s) => ({ ...s, r: resolveDatum(s) })) }));
  if (!rows.length || rows.some((row) => !row.segments.length || row.segments.some((s) => !Number.isFinite(s.r.value)))) {
    throw new Error(`Chart ${chart.title} contains invalid stacked data.`);
  }
  const hasNeg = rows.some((row) => row.segments.some((s) => s.r.value < 0));
  if (normalized && hasNeg) {
    throw new Error(`Normalized stacked bar chart "${chart.title}" cannot render negative segment values; use stacked-bar or diverging-bar instead.`);
  }

  const width = 820;
  const xFmt = formatAxisFmt(chart);
  const { left, wrapped, hasWrapped } = computeLeftMargin(rows.map((row) => row.label));
  const posSums = rows.map((row) => row.segments.reduce((n, s) => n + (s.r.value > 0 ? s.r.value : 0), 0));
  const negSums = rows.map((row) => row.segments.reduce((n, s) => n + (s.r.value < 0 ? s.r.value : 0), 0));
  const netTotals = rows.map((_, i) => posSums[i] + negSums[i]);
  const formattedTotals = netTotals.map((t) => formatChartNumber(t, xFmt).formatted);
  const right = normalized
    ? 28
    : Math.max(66, Math.ceil(Math.max(...formattedTotals.map((t) => estimateTextWidth(t, 12.5))) + 20));

  const segNames = [...new Set(rows.flatMap((row) => row.segments.map((s) => s.label)))];
  const legendItems = segNames.map((label, i) => ({ label, cls: `segment-${Math.min(i, 6)}` }));
  const legend = renderWrappingLegend(legendItems, { xStart: left, xEnd: width - 16, yStart: 18 });

  const top = legend.bottomY + 8;
  const bottom = (normalized || hasNeg) ? 34 : 22;
  const { rowH, barH } = adaptiveRowMetrics(rows.length, hasWrapped);
  const barHeight = Math.max(22, barH);
  const height = Math.max(190, top + rows.length * rowH + bottom);
  const inner = Math.max(180, width - left - right);

  if (hasNeg) {
    const scale = computeAxisScale([...posSums, ...negSums, 0], {
      zeroBaseline: true,
      minOverride: chart.x_min ?? null,
      maxOverride: chart.x_max ?? null,
      padRatio: 0.06,
      label: `${chart.title}:x`,
    });
    const x = (v) => left + (inner * (v - scale.min)) / (scale.max - scale.min || 1);
    const zeroX = x(clampZero(scale));
    const gridSvg = renderVerticalGrid(
      scale.ticks,
      scale.ticks.map((v) => formatTickValue(v, xFmt)),
      { top, bottom, height, x, zeroAxis: true },
    );
    const zeroAxis = `<line x1="${coord(zeroX)}" y1="${coord(top - 4)}" x2="${coord(zeroX)}" y2="${coord(height - bottom)}" class="axis"/>`;

    const body = rows.map((row, i) => {
      const yMid = top + i * rowH + rowH / 2;
      const barY = yMid - barHeight / 2;
      let posCursor = zeroX;
      let negCursor = zeroX;
      const segs = row.segments.map((s) => {
        const segIdx = Math.min(segNames.indexOf(s.label), 6);
        const v = s.r.value;
        const w = Math.abs(x(v) - zeroX);
        let sx;
        if (v < 0) {
          negCursor -= w;
          sx = negCursor;
        } else {
          sx = posCursor;
          posCursor += w;
        }
        const textStr = s.r.formatted;
        const darkFill = segIdx <= 2;
        const textColor = darkFill ? SWISS_PALETTE.surface : SWISS_PALETTE.ink;
        const fits = w >= estimateTextWidth(textStr, 11.5) + 12;
        const labelSvg = fits
          ? `<text x="${coord(sx + w / 2)}" y="${coord(yMid + 4)}" text-anchor="middle" style="font-size:11.5px;font-weight:700;fill:${textColor}">${esc(textStr)}</text>`
          : '';
        return `<rect x="${coord(sx)}" y="${coord(barY)}" width="${coord(w)}" height="${coord(barHeight)}" class="segment-${segIdx}"${v < 0 ? ' data-negative="true"' : ''}${metricAttrs(s.r)}><title>${esc(row.label)} · ${esc(s.label)}: ${esc(textStr)}</title></rect>${labelSvg}`;
      }).join('');
      const totalCls = netTotals[i] < 0 ? 'chart-value is-negative' : 'chart-value';
      const totalSvg = `<text x="${coord(Math.max(zeroX, posCursor) + 8)}" y="${coord(yMid + 4.5)}" text-anchor="start" class="${totalCls}">${esc(formattedTotals[i])}</text>`;
      return renderMultilineText(wrapped[i], left - 12, yMid) + segs + totalSvg;
    }).join('');

    return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${gridSvg}${body}${zeroAxis}`);
  }

  const max = normalized ? 1 : Math.max(...posSums, 1e-9);
  const normAxis = normalized
    ? `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(left + inner)}" y2="${coord(height - bottom)}" class="axis"/>`
      + [0, 0.5, 1].map((p) => (
        `<text x="${coord(left + inner * p)}" y="${coord(height - 10)}" text-anchor="${p === 0 ? 'start' : (p === 1 ? 'end' : 'middle')}" class="axis-label">${p * 100}%</text>`
      )).join('')
    : `<line x1="${coord(left)}" y1="${coord(top - 4)}" x2="${coord(left)}" y2="${coord(height - bottom)}" class="axis"/>`;

  const segIndexMap = new Map(segNames.map((name, idx) => [name, idx]));
  const body = rows.map((row, i) => {
    const total = posSums[i] || 1;
    const yMid = top + i * rowH + rowH / 2;
    const barY = yMid - barHeight / 2;
    let cursor = left;
    const segs = row.segments.map((s) => {
      const segIdx = Math.min(segIndexMap.get(s.label) ?? -1, 6);
      const ratio = normalized ? Math.max(0, s.r.value) / total : Math.max(0, s.r.value) / max;
      const w = Math.max(0, inner * ratio);
      const sx = cursor;
      cursor += w;
      const textStr = normalized ? `${formatNumber(ratio * 100, 1)}%` : s.r.formatted;
      const darkFill = segIdx <= 2;
      const textColor = darkFill ? SWISS_PALETTE.surface : SWISS_PALETTE.ink;
      const fits = w >= estimateTextWidth(textStr, 11.5) + 12;
      const labelSvg = fits
        ? `<text x="${coord(sx + w / 2)}" y="${coord(yMid + 4)}" text-anchor="middle" style="font-size:11.5px;font-weight:700;fill:${textColor}">${esc(textStr)}</text>`
        : '';
      return `<rect x="${coord(sx)}" y="${coord(barY)}" width="${coord(w)}" height="${coord(barHeight)}" class="segment-${segIdx}"${metricAttrs(s.r)}><title>${esc(row.label)} · ${esc(s.label)}: ${esc(textStr)}</title></rect>${labelSvg}`;
    }).join('');
    const totalSvg = normalized
      ? ''
      : `<text x="${coord(cursor + 8)}" y="${coord(yMid + 4.5)}" text-anchor="start" class="chart-value">${esc(formattedTotals[i])}</text>`;
    return renderMultilineText(wrapped[i], left - 12, yMid) + segs + totalSvg;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${normAxis}${body}`);
}

function renderHeatmapChart(chart, resolveDatum, plainText, chartIndex = null) {
  const data = chart.data.map((d) => ({ ...d, r: resolveDatum(d) }));
  if (!data.length || data.some((d) => !d.row || !d.column || !Number.isFinite(d.r.value))) {
    throw new Error(`Chart ${chart.title} contains invalid heatmap data.`);
  }
  const rows = [...new Set(data.map((d) => d.row))];
  const cols = [...new Set(data.map((d) => d.column))];
  const hasN = data.some((d) => d.n != null || d.denominator != null);
  const width = 820;
  const { left, wrapped } = computeLeftMargin(rows, 196, 86, 220);
  const right = 24;
  const gridW = width - left - right;
  const cellW = gridW / cols.length;
  const tiltCols = cellW < 84 && cols.some((c) => estimateTextWidth(c, 12) > cellW - 8);
  const top = tiltCols ? 88 : 74;
  const cellH = hasN ? 52 : 42;
  const bottom = 22;
  const height = top + rows.length * cellH + bottom;

  const vals = data.map((d) => d.r.value);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  const fmt = formatAxisFmt(chart);

  // Swiss architectural alabaster-to-charcoal sequential ramp (#F6F6F2 -> #1F1F1D)
  const [r0, g0, b0] = SWISS_PALETTE.heatmapRgbStart;
  const [r1, g1, b1] = SWISS_PALETTE.heatmapRgbEnd;
  const cellColor = (t) => {
    const cl = Math.max(0, Math.min(1, t));
    const rCh = Math.round(r0 + (r1 - r0) * cl);
    const gCh = Math.round(g0 + (g1 - g0) * cl);
    const bCh = Math.round(b0 + (b1 - b0) * cl);
    return `rgb(${rCh},${gCh},${bCh})`;
  };

  // Compact top-right color-scale legend with collision-free deterministic gradient ID
  const scaleW = 120;
  const scaleX = width - right - scaleW - 56;
  const gradHash = crypto
    .createHash('sha256')
    .update(JSON.stringify([chart.view_id ?? '', chartIndex ?? '', chart.title ?? '', rows, cols, vals]))
    .digest('hex')
    .slice(0, 12);
  const gradId = `hm-${gradHash}`;
  const legendSvg = `<defs><linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="${SWISS_PALETTE.heatmapStart}"/><stop offset="100%" stop-color="${SWISS_PALETTE.heatmapEnd}"/></linearGradient></defs>`
    + `<text x="${coord(scaleX - 8)}" y="20" text-anchor="end" class="axis-label">${esc(formatTickValue(min, fmt))}</text>`
    + `<rect x="${coord(scaleX)}" y="11" width="${scaleW}" height="10" fill="url(#${gradId})" stroke="${SWISS_PALETTE.ruleSubtle}" stroke-width="0.75"/>`
    + `<text x="${coord(scaleX + scaleW + 8)}" y="20" text-anchor="start" class="axis-label">${esc(formatTickValue(max, fmt))}</text>`;

  const colLabels = cols.map((c, i) => {
    const cx = left + (i + 0.5) * cellW;
    if (tiltCols) {
      return `<text x="${coord(cx)}" y="${coord(top - 12)}" text-anchor="start" transform="rotate(-28 ${coord(cx)} ${coord(top - 12)})" class="axis-label">${esc(truncateText(c, 92, 11.5))}</text>`;
    }
    const lines = wrapLabelLines(c, Math.max(54, cellW - 10), 12, 2);
    return renderMultilineText(lines, cx, top - (lines.length > 1 ? 22 : 16), { anchor: 'middle', cls: 'axis-label', lineHeight: 14 });
  }).join('');

  const colIndexMap = new Map(cols.map((c, idx) => [c, idx]));
  const rowIndexMap = new Map(rows.map((r, idx) => [r, idx]));
  const cells = data.map((d) => {
    const cx = left + (colIndexMap.get(d.column) ?? -1) * cellW;
    const cy = top + (rowIndexMap.get(d.row) ?? -1) * cellH;
    const norm = (d.r.value - min) / span;
    const dark = norm > 0.52;
    const fg = dark ? SWISS_PALETTE.surface : SWISS_PALETTE.ink;
    const subFg = dark ? 'rgba(255,255,255,0.88)' : SWISS_PALETTE.inkSecondary;
    const nText = d.n != null ? `n=${d.n}` : (d.denominator != null ? String(d.denominator) : '');
    const valY = nText ? cy + cellH * 0.44 : cy + cellH * 0.5 + 4.5;
    return `<rect x="${coord(cx)}" y="${coord(cy)}" width="${coord(cellW)}" height="${coord(cellH)}" class="heat-cell" style="fill:${cellColor(norm)}"${metricAttrs(d.r)}><title>${esc(d.row)} × ${esc(d.column)}: ${esc(d.r.formatted)}${nText ? ` (${esc(nText)})` : ''}</title></rect>`
      + `<text x="${coord(cx + cellW / 2)}" y="${coord(valY)}" text-anchor="middle" style="font-size:12.5px;font-weight:700;fill:${fg}">${esc(d.r.formatted)}</text>`
      + (nText ? `<text x="${coord(cx + cellW / 2)}" y="${coord(cy + cellH * 0.77)}" text-anchor="middle" style="font-size:11.5px;font-weight:500;fill:${subFg}">${esc(nText)}</text>` : '');
  }).join('');

  const rowLabels = rows.map((_, i) => renderMultilineText(wrapped[i], left - 12, top + (i + 0.5) * cellH)).join('');

  return wrapChartSvg(width, height, chart, plainText, `${legendSvg}${colLabels}${rowLabels}${cells}`);
}

function renderHistogramChart(chart, resolveDatum, plainText) {
  const isPreBinned = chart.data.some((d) => d.bin_label != null || d.count != null);
  const yFmt = isPreBinned ? formatAxisFmt(chart) : { format: 'number', unit: '', digits: 0 };
  const xFmt = formatAxisFmt(chart);

  let bins;
  if (isPreBinned) {
    bins = chart.data.map((d) => {
      const val = Number(d.count ?? d.value);
      if (!Number.isFinite(val)) throw new Error(`Chart ${chart.title} contains non-finite histogram count.`);
      return {
        label: String(d.bin_label ?? d.label ?? ''),
        value: val,
        formatted: formatChartNumber(val, d).formatted,
        highlight: d.highlight === true || chart.highlight === (d.bin_label ?? d.label),
      };
    });
  } else {
    const rawVals = chart.data.map((d) => Number(resolveDatum(d).value));
    if (!rawVals.length || rawVals.some((v) => !Number.isFinite(v))) {
      throw new Error(`Chart ${chart.title} contains invalid histogram values.`);
    }
    const min = Math.min(...rawVals);
    const max = Math.max(...rawVals);
    const binCount = Math.max(5, Math.min(16, Math.ceil(Math.sqrt(rawVals.length))));
    const ticks = niceTicks(min, max, binCount + 1);
    const lo = ticks[0];
    const hi = ticks.at(-1);
    const span = hi - lo || 1;
    const step = span / binCount;
    const counts = Array(binCount).fill(0);
    for (const v of rawVals) {
      const idx = Math.min(binCount - 1, Math.max(0, Math.floor(((v - lo) / span) * binCount)));
      counts[idx] += 1;
    }
    const peak = Math.max(...counts);
    bins = counts.map((count, i) => ({
      label: `${formatTickValue(lo + i * step, xFmt)}–${formatTickValue(lo + (i + 1) * step, xFmt)}`,
      value: count,
      formatted: formatNumber(count, 0),
      highlight: count === peak && peak > 0,
    }));
  }

  const width = 820;
  const height = 340;
  const yScale = computeAxisScale(bins.map((b) => b.value), {
    zeroBaseline: true,
    minOverride: chart.y_min ?? null,
    maxOverride: chart.y_max ?? null,
    padRatio: 0.12,
    targetTicks: 5,
    label: `${chart.title}:y`,
  });

  const yTickLabels = yScale.ticks.map((v) => formatTickValue(v, yFmt));
  const left = Math.max(64, Math.min(118, Math.ceil(Math.max(...yTickLabels.map((t) => estimateTextWidth(t, 12))) + 18)));
  const right = 32;
  const top = 40;
  const bottom = chart.x_label ? 68 : 48;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const y = (v) => top + plotH * (1 - (v - yScale.min) / (yScale.max - yScale.min || 1));
  const base = height - bottom;

  const gridSvg = renderHorizontalGrid(yScale.ticks, yTickLabels, { left, right, width, y });

  const slotW = plotW / bins.length;
  const barW = Math.min(isPreBinned ? 64 : 56, Math.max(12, slotW - (isPreBinned ? 12 : 3)));
  const showDirect = bins.length <= 12;
  const maxBinLabelW = Math.max(...bins.map((b) => estimateTextWidth(b.label, 11.5)));
  const thinStep = maxBinLabelW + 8 > slotW ? Math.ceil((maxBinLabelW + 10) / slotW) : 1;

  const barsSvg = bins.map((b, i) => {
    const cx = left + (i + 0.5) * slotW;
    const bx = cx - barW / 2;
    const by = y(b.value);
    const bh = Math.max(0, base - by);
    const valSvg = showDirect && b.value > 0
      ? `<text x="${coord(cx)}" y="${coord(Math.max(top + 12, by - 7))}" text-anchor="middle" class="chart-value${b.highlight ? ' is-accent' : ''}">${esc(b.formatted)}</text>`
      : '';
    const showX = i === 0 || i === bins.length - 1 || i % thinStep === 0;
    const xLbl = showX
      ? `<text x="${coord(cx)}" y="${coord(base + 18)}" text-anchor="middle" class="axis-label">${esc(truncateText(b.label, Math.max(54, slotW * thinStep - 6), 11.5))}</text>`
      : '';
    return `<rect x="${coord(bx)}" y="${coord(by)}" width="${coord(barW)}" height="${coord(bh)}" class="bar${b.highlight ? ' is-highlight' : ''}"><title>${esc(b.label)}: ${esc(b.formatted)}</title></rect>${valSvg}${xLbl}`;
  }).join('');

  const yTitle = `<text x="${coord(left)}" y="${coord(top - 16)}" text-anchor="start" class="axis-title">${esc(chart.y_label ?? '频数')}</text>`;
  const xTitle = chart.x_label ? `<text x="${coord(left + plotW / 2)}" y="${coord(height - 12)}" text-anchor="middle" class="axis-title">${esc(chart.x_label)}</text>` : '';
  const xAxis = `<line x1="${coord(left)}" y1="${coord(base)}" x2="${coord(width - right)}" y2="${coord(base)}" class="axis"/>`;

  return wrapChartSvg(width, height, chart, plainText, `${gridSvg}${yTitle}${barsSvg}${xAxis}${xTitle}`);
}

function renderEcdfChart(chart, resolveDatum, plainText) {
  const { isPre, points } = deriveEcdfPoints(chart, resolveDatum);
  const xFmt = formatAxisFmt(chart);

  const width = 820;
  const height = 348;
  const xScale = computeAxisScale(points.map((pt) => pt.x), {
    zeroBaseline: chart.zero_baseline ?? false,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: 0.06,
    targetTicks: 5,
    label: `${chart.title}:x`,
  });

  const left = 68;
  const right = 42;
  const top = 38;
  const bottom = chart.x_label ? 66 : 48;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const x = (v) => left + (plotW * (v - xScale.min)) / (xScale.max - xScale.min || 1);
  const y = (p) => top + plotH * (1 - p);

  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const yGrid = yTicks.map((p) => (
    `<line x1="${coord(left)}" y1="${coord(y(p))}" x2="${coord(width - right)}" y2="${coord(y(p))}" class="grid"/>`
    + `<text x="${coord(left - 10)}" y="${coord(y(p) + 4)}" text-anchor="end" class="axis-label">${Math.round(p * 100)}%</text>`
  )).join('');

  const xTicks = xScale.ticks.map((v) => (
    `<line x1="${coord(x(v))}" y1="${coord(height - bottom)}" x2="${coord(x(v))}" y2="${coord(height - bottom + 5)}" class="axis"/>`
    + `<text x="${coord(x(v))}" y="${coord(height - bottom + 20)}" text-anchor="middle" class="axis-label">${esc(formatTickValue(v, xFmt))}</text>`
  )).join('');

  // Step-after curve for raw ECDF, clean monotonic polyline for pre-computed percentiles
  let curveSvg;
  if (!isPre) {
    const pathParts = [`M ${coord(x(points[0].x))} ${coord(y(0))}`];
    for (let i = 0; i < points.length; i += 1) {
      const px = coord(x(points[i].x));
      const py = coord(y(points[i].p));
      pathParts.push(`L ${px} ${py}`);
      if (i + 1 < points.length) pathParts.push(`L ${coord(x(points[i + 1].x))} ${py}`);
    }
    curveSvg = `<path d="${pathParts.join(' ')}" class="line"/>`;
  } else {
    const poly = points.map((pt) => `${coord(x(pt.x))},${coord(y(pt.p))}`).join(' ');
    curveSvg = `<polyline points="${poly}" class="line"/>`
      + points.map((pt) => `<circle cx="${coord(x(pt.x))}" cy="${coord(y(pt.p))}" r="3.5" class="line-dot"><title>${esc(formatChartNumber(pt.x, xFmt).formatted)}: ${formatNumber(pt.p * 100, 1)}%</title></circle>`).join('');
  }

  // Interpolate P50 & P90 reference crosshairs
  const quantileX = (q) => {
    for (let i = 0; i < points.length; i += 1) {
      if (points[i].p >= q) {
        if (i === 0 || !isPre) return points[i].x;
        const prev = points[i - 1];
        const ratio = (q - prev.p) / Math.max(1e-9, points[i].p - prev.p);
        return prev.x + ratio * (points[i].x - prev.x);
      }
    }
    return points.at(-1).x;
  };
  const refMarks = [
    { label: 'P50', q: 0.5 },
    { label: 'P90', q: 0.9 },
  ].map(({ label, q }) => {
    const qxVal = quantileX(q);
    const qx = x(qxVal);
    const qy = y(q);
    const fmtX = formatChartNumber(qxVal, xFmt).formatted;
    const callout = `${label}: ${fmtX}`;
    const calloutW = estimateTextWidth(callout, 12.5);
    // ECDF is monotonically increasing: top-left (x < qx, y > q) and bottom-right (x > qx, y < q) are strictly curve-free!
    const useTopLeft = (qx - 10 - calloutW) >= (left + 6);
    const anchor = useTopLeft ? 'end' : 'start';
    const tx = useTopLeft ? qx - 10 : qx + 10;
    const ty = useTopLeft ? Math.max(top + 13, qy - 8) : Math.min(height - bottom - 8, qy + 18);
    return `<line x1="${coord(left)}" y1="${coord(qy)}" x2="${coord(qx)}" y2="${coord(qy)}" class="benchmark"/>`
      + `<line x1="${coord(qx)}" y1="${coord(qy)}" x2="${coord(qx)}" y2="${coord(height - bottom)}" class="benchmark"/>`
      + `<circle cx="${coord(qx)}" cy="${coord(qy)}" r="4.5" class="dot is-highlight"/>`
      + `<text x="${coord(tx)}" y="${coord(ty)}" text-anchor="${anchor}" class="chart-value is-accent">${esc(callout)}</text>`;
  }).join('');

  const yTitle = `<text x="${coord(left)}" y="${coord(top - 16)}" text-anchor="start" class="axis-title">${esc(chart.y_label ?? '累计占比')}</text>`;
  const xTitle = chart.x_label ? `<text x="${coord(left + plotW / 2)}" y="${coord(height - 12)}" text-anchor="middle" class="axis-title">${esc(chart.x_label)}</text>` : '';
  const xAxis = `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>`;

  return wrapChartSvg(width, height, chart, plainText, `${yGrid}${yTitle}${refMarks}${curveSvg}${xAxis}${xTicks}${xTitle}`);
}

function renderBoxChart(chart, resolveDatum, plainText) {
  const xFmt = formatAxisFmt(chart);
  const rows = chart.data.map((d) => {
    const isFive = d.q1 != null && d.median != null && d.q3 != null;
    if (isFive) {
      const min = Number(d.min ?? d.q1);
      const q1 = Number(d.q1);
      const median = Number(d.median);
      const q3 = Number(d.q3);
      const max = Number(d.max ?? d.q3);
      const outliers = Array.isArray(d.outliers) ? d.outliers.map(Number).filter(Number.isFinite) : [];
      if ([min, q1, median, q3, max].some((v) => !Number.isFinite(v))) {
        throw new Error(`Chart ${chart.title} contains non-finite 5-number box data.`);
      }
      return {
        label: d.label,
        min, q1, median, q3, max, outliers,
        highlight: d.highlight === true || chart.highlight === d.label,
        medianFmt: formatChartNumber(median, d).formatted,
        iqrFmt: `${formatChartNumber(q1, d).formatted}–${formatChartNumber(q3, d).formatted}`,
      };
    }
    const low = resolveDatum(d, 'low');
    const mid = resolveDatum(d, 'mid');
    const high = resolveDatum(d, 'high');
    return {
      label: d.label,
      min: low.value, q1: low.value, median: mid.value, q3: high.value, max: high.value, outliers: [],
      highlight: d.highlight === true || chart.highlight === d.label,
      medianFmt: mid.formatted,
      iqrFmt: `${low.formatted}–${high.formatted}`,
    };
  });

  const width = 820;
  const { left, wrapped, hasWrapped } = computeLeftMargin(rows.map((r) => r.label));
  const rightTexts = rows.map((r) => `中位 ${r.medianFmt}`);
  const right = Math.max(108, Math.min(168, Math.ceil(Math.max(...rightTexts.map((t) => estimateTextWidth(t, 12))) + 20)));
  const hasBench = Number.isFinite(chart.benchmark);
  const top = hasBench ? 36 : 28;
  const bottom = 38;
  const { rowH } = adaptiveRowMetrics(rows.length, hasWrapped);
  const actualRowH = Math.max(46, rowH);
  const height = Math.max(196, top + rows.length * actualRowH + bottom);

  const allVals = rows.flatMap((r) => [r.min, r.q1, r.median, r.q3, r.max, ...r.outliers]);
  if (hasBench) allVals.push(chart.benchmark);
  const scale = computeAxisScale(allVals, {
    zeroBaseline: chart.zero_baseline,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: 0.03,
    targetTicks: 5,
    label: `${chart.title}:x`,
  });
  const plotW = width - left - right;
  const x = (v) => left + (plotW * (v - scale.min)) / (scale.max - scale.min || 1);

  const gridSvg = renderVerticalGrid(
    scale.ticks,
    scale.ticks.map((v) => formatTickValue(v, xFmt)),
    { top, bottom, height, x },
  );

  const benchSvg = hasBench
    ? renderVerticalBenchmark({
      value: chart.benchmark,
      label: chart.benchmark_label ?? null,
      defaultLabel: `基准 ${formatTickValue(chart.benchmark, xFmt)}`,
      x,
      top,
      bottom,
      height,
      width,
      right,
    })
    : '';

  const marks = rows.map((r, i) => {
    const yMid = top + i * actualRowH + actualRowH / 2;
    const xMin = x(r.min);
    const xQ1 = x(r.q1);
    const xMed = x(r.median);
    const xQ3 = x(r.q3);
    const xMax = x(r.max);
    const boxH = 22;
    const whiskers = `<line x1="${coord(xMin)}" y1="${coord(yMid)}" x2="${coord(xMax)}" y2="${coord(yMid)}" class="box-line"/>`
      + `<line x1="${coord(xMin)}" y1="${coord(yMid - 6)}" x2="${coord(xMin)}" y2="${coord(yMid + 6)}" class="box-line"/>`
      + `<line x1="${coord(xMax)}" y1="${coord(yMid - 6)}" x2="${coord(xMax)}" y2="${coord(yMid + 6)}" class="box-line"/>`;
    const box = `<rect x="${coord(xQ1)}" y="${coord(yMid - boxH / 2)}" width="${coord(Math.max(3, xQ3 - xQ1))}" height="${boxH}" class="box-fill${r.highlight ? ' is-highlight' : ''}"><title>${esc(r.label)} IQR: ${esc(r.iqrFmt)}, 中位: ${esc(r.medianFmt)}</title></rect>`;
    const med = `<line x1="${coord(xMed)}" y1="${coord(yMid - boxH / 2 - 2)}" x2="${coord(xMed)}" y2="${coord(yMid + boxH / 2 + 2)}" class="box-median${r.highlight ? ' is-highlight' : ''}"/>`;
    const outs = r.outliers.map((o) => `<circle cx="${coord(x(o))}" cy="${coord(yMid)}" r="3.5" class="dot start"><title>离群点: ${esc(formatChartNumber(o, xFmt).formatted)}</title></circle>`).join('');
    const directMed = `<text x="${coord(width - right + 14)}" y="${coord(yMid + 4.5)}" text-anchor="start" class="chart-value${r.highlight ? ' is-accent' : ''}">${esc(rightTexts[i])}</text>`;
    return renderMultilineText(wrapped[i], left - 12, yMid) + whiskers + box + med + outs + directMed;
  }).join('');

  const xAxis = `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>`;
  return wrapChartSvg(width, height, chart, plainText, `${gridSvg}${xAxis}${benchSvg}${marks}`);
}

function renderIntervalChart(chart, resolveDatum, plainText) {
  const data = chart.data.map((d) => ({
    ...d,
    low: resolveDatum(d, 'low'),
    mid: resolveDatum(d, 'mid'),
    high: resolveDatum(d, 'high'),
  }));
  if (!data.length || data.some((d) => [d.low, d.mid, d.high].some((v) => !Number.isFinite(v.value)))) {
    throw new Error(`Chart ${chart.title} contains invalid interval data.`);
  }
  const width = 820;
  const xFmt = formatAxisFmt(chart);
  const { left, wrapped, hasWrapped } = computeLeftMargin(data.map((d) => d.label));
  const summaryTexts = data.map((d) => `${d.mid.formatted} [${d.low.formatted}, ${d.high.formatted}]`);
  const right = Math.max(150, Math.min(220, Math.ceil(Math.max(...summaryTexts.map((t) => estimateTextWidth(t, 11.5))) + 22)));
  const hasBench = Number.isFinite(chart.benchmark);
  const top = hasBench ? 36 : 24;
  const bottom = 38;
  const { rowH } = adaptiveRowMetrics(data.length, hasWrapped);
  const actualRowH = Math.max(46, rowH);
  const height = Math.max(196, top + data.length * actualRowH + bottom);

  const vals = data.flatMap((d) => [d.low.value, d.mid.value, d.high.value]);
  if (hasBench) vals.push(chart.benchmark);
  const scale = computeAxisScale(vals, {
    zeroBaseline: chart.zero_baseline,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: 0.08,
    label: `${chart.title}:x`,
  });
  const plotW = width - left - right;
  const x = (v) => left + (plotW * (v - scale.min)) / (scale.max - scale.min || 1);

  const gridSvg = renderVerticalGrid(
    scale.ticks,
    scale.ticks.map((v) => formatTickValue(v, xFmt)),
    { top, bottom, height, x },
  );

  const benchSvg = hasBench
    ? renderVerticalBenchmark({
      value: chart.benchmark,
      label: chart.benchmark_label ?? null,
      defaultLabel: `参考线 ${formatTickValue(chart.benchmark, xFmt)}`,
      x,
      top,
      bottom,
      height,
      width,
      right,
    })
    : '';

  const marks = data.map((d, i) => {
    const yMid = top + i * actualRowH + actualRowH / 2;
    const xLo = x(d.low.value);
    const xMi = x(d.mid.value);
    const xHi = x(d.high.value);
    const hi = d.highlight === true || chart.highlight === d.label;
    const neg = d.high.value < 0 || (d.mid.value < 0 && hasBench && chart.benchmark === 0);
    const dotCls = hi ? 'dot is-highlight' : 'dot';
    const valCls = hi ? 'chart-value is-accent' : (neg ? 'chart-value is-negative' : 'chart-value');
    return renderMultilineText(wrapped[i], left - 12, yMid)
      + `<line x1="${coord(xLo)}" y1="${coord(yMid)}" x2="${coord(xHi)}" y2="${coord(yMid)}" class="box-line"/>`
      + `<line x1="${coord(xLo)}" y1="${coord(yMid - 5)}" x2="${coord(xLo)}" y2="${coord(yMid + 5)}" class="box-line"/>`
      + `<line x1="${coord(xHi)}" y1="${coord(yMid - 5)}" x2="${coord(xHi)}" y2="${coord(yMid + 5)}" class="box-line"/>`
      + `<circle cx="${coord(xMi)}" cy="${coord(yMid)}" r="${hi ? 6 : 5}" class="${dotCls}"${metricAttrs(d.mid)}><title>${esc(d.label)}: ${esc(summaryTexts[i])}</title></circle>`
      + `<text x="${coord(width - right + 14)}" y="${coord(yMid + 4)}" text-anchor="start" class="${valCls}" style="font-size:11.5px">${esc(summaryTexts[i])}</text>`;
  }).join('');

  const xAxis = `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>`;
  return wrapChartSvg(width, height, chart, plainText, `${gridSvg}${xAxis}${benchSvg}${marks}`);
}

function renderStripChart(chart, resolveDatum, plainText) {
  const data = chart.data.map((d) => ({ ...d, r: resolveDatum(d) }));
  if (!data.length || data.some((d) => !d.label || !Number.isFinite(d.r.value))) {
    throw new Error(`Chart ${chart.title} contains invalid strip data.`);
  }
  const groups = [...new Set(data.map((d) => d.label))];
  const xFmt = formatAxisFmt(chart);
  const groupMedians = groups.map((g) => {
    const vals = data.filter((d) => d.label === g).map((d) => d.r.value);
    const med = medianOf(vals);
    return { group: g, median: med, formatted: `中位 ${formatChartNumber(med, xFmt).formatted}` };
  });

  const width = 820;
  const { left, wrapped, hasWrapped } = computeLeftMargin(groups, 210, 96, 240);
  const right = Math.max(108, Math.min(168, Math.ceil(Math.max(...groupMedians.map((m) => estimateTextWidth(m.formatted, 12))) + 20)));
  const top = 28;
  const bottom = 38;
  const rowH = Math.max(hasWrapped ? 54 : 48, groups.length <= 3 ? 64 : 50);
  const height = Math.max(200, top + groups.length * rowH + bottom);

  const vals = data.map((d) => d.r.value);
  const scale = computeAxisScale(vals, {
    zeroBaseline: chart.zero_baseline,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: 0.08,
    label: `${chart.title}:x`,
  });
  const plotW = width - left - right;
  const x = (v) => left + (plotW * (v - scale.min)) / (scale.max - scale.min || 1);
  const groupIndexMap = new Map(groups.map((g, idx) => [g, idx]));
  const yCenter = (g) => top + ((groupIndexMap.get(g) ?? -1) + 0.5) * rowH;

  const gridSvg = renderVerticalGrid(
    scale.ticks,
    scale.ticks.map((v) => formatTickValue(v, xFmt)),
    { top, bottom, height, x },
  );

  const labelsSvg = groups.map((g, i) => {
    const ym = yCenter(g);
    const bandSep = i > 0 ? `<line x1="${coord(left)}" y1="${coord(top + i * rowH)}" x2="${coord(width - right)}" y2="${coord(top + i * rowH)}" class="grid"/>` : '';
    return bandSep + renderMultilineText(wrapped[i], left - 12, ym);
  }).join('');

  const pointsSvg = data.map((d, i) => {
    const hi = d.highlight === true || chart.highlight === d.label;
    const jitter = ((((i * 19 + 7) % 13) - 6) / 6) * 12;
    return `<circle cx="${coord(x(d.r.value))}" cy="${coord(yCenter(d.label) + jitter)}" r="4.2" class="strip-dot${hi ? ' is-highlight' : ''}"${metricAttrs(d.r)}><title>${esc(d.label)}: ${esc(d.r.formatted)}</title></circle>`;
  }).join('');

  const mediansSvg = groupMedians.map((gm) => {
    const ym = yCenter(gm.group);
    const xm = x(gm.median);
    const hi = chart.highlight === gm.group;
    return `<line x1="${coord(xm)}" y1="${coord(ym - 15)}" x2="${coord(xm)}" y2="${coord(ym + 15)}" class="box-median is-highlight"/>`
      + `<text x="${coord(width - right + 14)}" y="${coord(ym + 4.5)}" text-anchor="start" class="chart-value${hi ? ' is-accent' : ''}">${esc(gm.formatted)}</text>`;
  }).join('');

  const xAxis = `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>`;
  return wrapChartSvg(width, height, chart, plainText, `${gridSvg}${labelsSvg}${xAxis}${pointsSvg}${mediansSvg}`);
}

function renderSmallMultipleLineChart(chart, resolveDatum, plainText) {
  const series = chart.data.map((s, si) => ({
    ...s,
    index: si,
    hi: s.highlight === true || chart.highlight === s.label,
    points: (s.points ?? []).map((p) => ({ ...p, r: resolveDatum(p) })),
  }));
  if (!series.length || series.some((s) => !s.points.length || s.points.some((p) => !Number.isFinite(p.r.value)))) {
    throw new Error(`Chart ${chart.title} contains invalid small-multiple-line data.`);
  }
  const xLabels = [...new Set(series.flatMap((s) => s.points.map((p) => p.label)))];
  const xLabelIndexMap = new Map(xLabels.map((lbl, idx) => [lbl, idx]));
  const yFmt = formatAxisFmt(chart);

  const allVals = series.flatMap((s) => s.points.map((p) => p.r.value));
  const yScale = computeAxisScale(allVals, {
    zeroBaseline: chart.zero_baseline,
    minOverride: chart.y_min ?? null,
    maxOverride: chart.y_max ?? null,
    padRatio: 0.12,
    targetTicks: 4,
    label: `${chart.title}:y`,
  });
  const yTickLabels = yScale.ticks.map((v) => formatTickValue(v, yFmt));
  const leftAxisW = Math.max(54, Math.min(92, Math.ceil(Math.max(...yTickLabels.map((t) => estimateTextWidth(t, 11.5))) + 14)));

  const width = 820;
  const cols = series.length <= 2 ? series.length : (series.length === 4 ? 2 : 3);
  const rowsCount = Math.ceil(series.length / cols);
  const colGap = 24;
  const rowGap = 28;
  const padRight = 16;
  const topPad = 14;
  const bottomPad = 12;
  const panelW = (width - leftAxisW - padRight - colGap * (cols - 1)) / cols;
  const panelH = 158;
  const headerH = 26;
  const footH = 24;
  const innerH = panelH - headerH - footH;
  const height = topPad + rowsCount * panelH + (rowsCount - 1) * rowGap + bottomPad;

  const panelsSvg = series.map((s, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const px0 = leftAxisW + col * (panelW + colGap);
    const py0 = topPad + row * (panelH + rowGap);
    const plotTop = py0 + headerH;
    const plotBot = py0 + headerH + innerH;

    const mapX = (lbl) => px0 + 6 + (panelW - 12) * (xLabels.length <= 1 ? 0.5 : (xLabelIndexMap.get(lbl) ?? -1) / (xLabels.length - 1));
    const mapY = (v) => plotTop + innerH * (1 - (v - yScale.min) / (yScale.max - yScale.min || 1));

    const headerRule = `<line x1="${coord(px0)}" y1="${coord(py0)}" x2="${coord(px0 + panelW)}" y2="${coord(py0)}" style="stroke:${s.hi ? SWISS_PALETTE.accent : SWISS_PALETTE.ruleSubtle};stroke-width:${s.hi ? 2 : 1}"/>`;
    const lastPt = s.points.at(-1);
    const titleSvg = `<text x="${coord(px0)}" y="${coord(py0 + 18)}" text-anchor="start" class="panel-title"${s.hi ? ' data-highlight="true"' : ''}>${esc(truncateText(s.label, panelW - 72, 12.5))}</text>`
      + `<text x="${coord(px0 + panelW)}" y="${coord(py0 + 18)}" text-anchor="end" class="chart-value${s.hi ? ' is-accent' : ''}">${esc(lastPt.r.formatted)}</text>`;

    const grid = yScale.ticks.map((v, ti) => {
      const gy = mapY(v);
      const tickTxt = col === 0
        ? `<text x="${coord(px0 - 8)}" y="${coord(gy + 4)}" text-anchor="end" class="axis-label" style="font-size:11.5px">${esc(yTickLabels[ti])}</text>`
        : '';
      return `<line x1="${coord(px0)}" y1="${coord(gy)}" x2="${coord(px0 + panelW)}" y2="${coord(gy)}" class="grid"/>${tickTxt}`;
    }).join('');

    // Ghost peer reference lines behind the panel's focal series
    const ghosts = series.filter((other) => other.index !== s.index).map((other) => {
      const pts = other.points.map((p) => `${coord(mapX(p.label))},${coord(mapY(p.r.value))}`).join(' ');
      return `<polyline points="${pts}" class="line-ghost"/>`;
    }).join('');

    const ownPts = s.points.map((p) => `${coord(mapX(p.label))},${coord(mapY(p.r.value))}`).join(' ');
    const lineCls = s.hi ? 'line is-accent' : 'line';
    const lineStyle = s.hi ? '' : ` style="stroke:${SWISS_PALETTE.inkSecondary};stroke-width:1.9"`;
    const ownLine = `<polyline points="${ownPts}" class="${lineCls}"${lineStyle}/>`
      + `<circle cx="${coord(mapX(s.points[0].label))}" cy="${coord(mapY(s.points[0].r.value))}" r="2.8" class="line-dot"${s.hi ? ` style="stroke:${SWISS_PALETTE.accent}"` : ` style="stroke:${SWISS_PALETTE.inkSecondary}"`}/>`
      + `<circle cx="${coord(mapX(lastPt.label))}" cy="${coord(mapY(lastPt.r.value))}" r="3.8" class="line-dot${s.hi ? ' is-highlight' : ''}"${s.hi ? '' : ` style="fill:${SWISS_PALETTE.inkSecondary};stroke:${SWISS_PALETTE.inkSecondary}"`}${metricAttrs(lastPt.r)}><title>${esc(s.label)} ${esc(lastPt.label)}: ${esc(lastPt.r.formatted)}</title></circle>`;

    const baseAxis = `<line x1="${coord(px0)}" y1="${coord(plotBot)}" x2="${coord(px0 + panelW)}" y2="${coord(plotBot)}" class="axis"/>`;
    const xFoot = `<text x="${coord(px0 + 4)}" y="${coord(plotBot + 16)}" text-anchor="start" class="axis-label" style="font-size:11.5px">${esc(xLabels[0])}</text>`
      + (xLabels.length > 1 ? `<text x="${coord(px0 + panelW - 4)}" y="${coord(plotBot + 16)}" text-anchor="end" class="axis-label" style="font-size:11.5px">${esc(xLabels.at(-1))}</text>` : '');

    return `<g class="small-multiple-panel">${headerRule}${titleSvg}${grid}${ghosts}${ownLine}${baseAxis}${xFoot}</g>`;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, panelsSvg);
}

function renderBubbleChart(chart, _resolveDatum, plainText, quadrant = false) {
  const xFmt = formatAxisFmt(chart, 'x');
  const yFmt = formatAxisFmt(chart, 'y');
  const sFmt = formatAxisFmt(chart, 'size');

  const data = chart.data.map((d) => ({
    ...d,
    x: formatChartNumber(Number(d.x), xFmt),
    y: formatChartNumber(Number(d.y), yFmt),
    size: d.size != null ? formatChartNumber(Math.max(0, Number(d.size)), sFmt) : { value: 1, formatted: '1' },
  }));
  if (!data.length) throw new Error(`Chart ${chart.title} contains empty bubble data.`);

  const width = 820;
  const height = 420;
  const xs = data.map((d) => d.x.value);
  const ys = data.map((d) => d.y.value);
  const sizes = data.map((d) => d.size.value);
  const maxSize = Math.max(...sizes, 1);
  const minSize = Math.min(...sizes);

  const xBench = quadrant ? (Number.isFinite(chart.x_benchmark) ? chart.x_benchmark : medianOf(xs)) : (Number.isFinite(chart.x_benchmark) ? chart.x_benchmark : null);
  const yBench = quadrant ? (Number.isFinite(chart.y_benchmark) ? chart.y_benchmark : medianOf(ys)) : (Number.isFinite(chart.y_benchmark) ? chart.y_benchmark : null);

  const plane = setupCartesianXYPlane(chart, xs, ys, {
    xFmt,
    yFmt,
    xBench,
    yBench,
    width,
    height,
    padRatio: 0.16,
    top: 54,
    right: 44,
    minLeft: 70,
    yTitleY: 24,
    xBenchLabelY: 46,
  });
  const { left, right, top, bottom, x, y, yGrid, xTicksSvg, benchSvg, yTitle, xTitle, xAxis } = plane;
  const radius = (s) => 6 + 18 * Math.sqrt(Math.max(0, s) / maxSize);

  // Bubble size legend neatly positioned in top-right header strip
  const midSize = (minSize + maxSize) / 2;
  const legendSizes = minSize === maxSize ? [maxSize] : [minSize, midSize, maxSize];
  const sizeTitle = chart.size_label ?? '气泡大小';
  let legCursor = width - right;
  const sizeLegendParts = [];
  for (let idx = legendSizes.length - 1; idx >= 0; idx -= 1) {
    const sv = legendSizes[idx];
    const sr = Math.max(4.5, Math.min(13, radius(sv) * 0.56));
    const sTxt = formatTickValue(sv, sFmt);
    const txtW = estimateTextWidth(sTxt, 11.5);
    legCursor -= txtW;
    sizeLegendParts.push(`<text x="${coord(legCursor)}" y="24" text-anchor="start" class="axis-label" style="font-size:11.5px">${esc(sTxt)}</text>`);
    legCursor -= (sr * 2 + 5);
    sizeLegendParts.push(`<circle cx="${coord(legCursor + sr)}" cy="20" r="${coord(sr)}" class="size-legend-circle"/>`);
    legCursor -= 14;
  }
  sizeLegendParts.push(`<text x="${coord(legCursor + 6)}" y="24" text-anchor="end" class="legend-label">${esc(sizeTitle)}：</text>`);
  const sizeLegendSvg = `<g class="size-legend">${sizeLegendParts.join('')}</g>`;

  let quadSvg = '';
  if (quadrant) {
    const ql = Array.isArray(chart.quadrant_labels)
      ? { top_right: chart.quadrant_labels[0], top_left: chart.quadrant_labels[1], bottom_left: chart.quadrant_labels[2], bottom_right: chart.quadrant_labels[3] }
      : (chart.quadrant_labels ?? { top_right: '高 X · 高 Y', top_left: '低 X · 高 Y', bottom_left: '低 X · 低 Y', bottom_right: '高 X · 低 Y' });
    quadSvg = [
      `<text x="${coord(width - right - 6)}" y="${coord(top + 16)}" text-anchor="end" class="quadrant-label">${esc(ql.top_right ?? '第一象限')}</text>`,
      `<text x="${coord(left + 8)}" y="${coord(top + 16)}" text-anchor="start" class="quadrant-label">${esc(ql.top_left ?? '第二象限')}</text>`,
      `<text x="${coord(left + 8)}" y="${coord(height - bottom - 10)}" text-anchor="start" class="quadrant-label">${esc(ql.bottom_left ?? '第三象限')}</text>`,
      `<text x="${coord(width - right - 6)}" y="${coord(height - bottom - 10)}" text-anchor="end" class="quadrant-label">${esc(ql.bottom_right ?? '第四象限')}</text>`,
    ].join('');
  }

  const obstacles = data.map((d) => {
    const cx = x(d.x.value);
    const cy = y(d.y.value);
    const rad = radius(d.size.value);
    return { x1: cx - rad, y1: cy - rad, x2: cx + rad, y2: cy + rad };
  });

  const labelTargets = [];
  data.forEach((d, i) => {
    const hi = d.highlight === true || chart.highlight === d.label;
    if (hi || data.length <= 10) {
      labelTargets.push({
        cx: x(d.x.value),
        cy: y(d.y.value),
        r: radius(d.size.value),
        text: d.label,
        hi,
        priority: hi ? 10 : 1,
        _obstacle: obstacles[i],
      });
    }
  });
  const placedLabels = place2DLabels(labelTargets, obstacles, {
    left: left + 6,
    right: width - right - 6,
    top: top + (quadrant ? 24 : 6),
    bottom: height - bottom - (quadrant ? 22 : 6),
  });

  // Draw larger bubbles behind smaller ones so small bubbles stay clickable/visible
  const drawOrder = data.map((d, i) => ({ d, i, rad: radius(d.size.value) })).sort((a, b) => b.rad - a.rad);
  const bubblesSvg = drawOrder.map(({ d, rad }) => {
    const hi = d.highlight === true || chart.highlight === d.label;
    return `<circle cx="${coord(x(d.x.value))}" cy="${coord(y(d.y.value))}" r="${coord(rad)}" class="bubble${hi ? ' is-highlight' : ''}"><title>${esc(d.label)}: ${esc(d.x.formatted)}, ${esc(d.y.formatted)}, ${esc(sizeTitle)}=${esc(d.size.formatted)}</title></circle>`;
  }).join('');

  const labelsSvg = placedLabels.map((p) => {
    const leader = p.needsLeader
      ? `<line x1="${coord(p.cx)}" y1="${coord(p.cy)}" x2="${coord(p.lx)}" y2="${coord(p.ly - 4)}" class="leader-line"/>`
      : '';
    return `${leader}<text x="${coord(p.lx)}" y="${coord(p.ly)}" text-anchor="${p.anchor}" class="${p.hi ? 'chart-value is-accent' : 'chart-label chart-label-overlay'}">${esc(p.text)}</text>`;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, `${yGrid}${xAxis}${xTicksSvg}${benchSvg}${quadSvg}${bubblesSvg}${labelsSvg}${yTitle}${sizeLegendSvg}${xTitle}`);
}

// ============================================================================
// 19..22 New High-Frequency Consulting Chart Compilers
// ============================================================================

function renderWaterfallChart(chart, resolveDatum, plainText) {
  const fmt = formatAxisFmt(chart);
  const rawSteps = chart.data.map((d) => ({ ...d, r: resolveDatum(d), kind: d.kind ?? d.type ?? 'delta' }));
  if (!rawSteps.length || rawSteps.some((s) => !Number.isFinite(s.r.value))) {
    throw new Error(`Chart ${chart.title} contains invalid waterfall data.`);
  }

  let running = 0;
  const steps = rawSteps.map((s, i) => {
    const k = s.kind;
    let startY;
    let endY;
    if (k === 'start') {
      startY = 0;
      endY = s.r.value;
      running = endY;
    } else if (k === 'total' || k === 'subtotal') {
      startY = 0;
      endY = s.r.value;
      running = endY;
    } else {
      startY = running;
      endY = running + s.r.value;
      running = endY;
    }
    const isTotal = k === 'start' || k === 'total' || k === 'subtotal';
    const displayFmt = formatChartNumber(s.r.value, s, { signed: !isTotal }).formatted;
    return { ...s, i, startY, endY, isTotal, displayFmt };
  });

  const width = 820;
  const height = 376;
  const allVals = steps.flatMap((s) => [0, s.startY, s.endY]);
  const yScale = computeAxisScale(allVals, {
    zeroBaseline: true,
    minOverride: chart.y_min ?? null,
    maxOverride: chart.y_max ?? null,
    padRatio: 0.14,
    targetTicks: 5,
    label: `${chart.title}:y`,
  });

  const yTickLabels = yScale.ticks.map((v) => formatTickValue(v, fmt));
  const left = Math.max(72, Math.min(130, Math.ceil(Math.max(...yTickLabels.map((t) => estimateTextWidth(t, 12))) + 20)));
  const right = 28;
  const legend = renderWrappingLegend([
    { label: '期初 / 合计', cls: 'bar is-total' },
    { label: '正向贡献', cls: 'bar is-highlight' },
    { label: '负向损耗', cls: 'bar is-negative' },
  ], { xStart: left, xEnd: width - right, yStart: 18 });

  const top = legend.bottomY + (chart.y_label ? 24 : 12);
  const bottom = 64;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const y = (v) => top + plotH * (1 - (v - yScale.min) / (yScale.max - yScale.min || 1));
  const zeroY = y(0);

  const yGrid = renderHorizontalGrid(yScale.ticks, yTickLabels, {
    left,
    right,
    width,
    y,
    zeroAxis: true,
  });

  const slotW = plotW / steps.length;
  const barW = Math.min(54, Math.max(22, slotW * 0.56));

  const connectors = steps.slice(0, -1).map((s, i) => {
    const cx1 = left + (i + 0.5) * slotW + barW / 2;
    const cx2 = left + (i + 1.5) * slotW - barW / 2;
    const cy = y(s.endY);
    return `<line x1="${coord(cx1)}" y1="${coord(cy)}" x2="${coord(cx2)}" y2="${coord(cy)}" class="connector"/>`;
  }).join('');

  const bars = steps.map((s, i) => {
    const cx = left + (i + 0.5) * slotW;
    const bx = cx - barW / 2;
    const yTop = Math.min(y(s.startY), y(s.endY));
    const yBot = Math.max(y(s.startY), y(s.endY));
    const bh = Math.max(3, yBot - yTop);
    const barCls = s.isTotal
      ? 'bar is-total'
      : (s.r.value >= 0 ? 'bar is-highlight' : 'bar is-negative');
    const valCls = s.isTotal
      ? 'chart-value'
      : (s.r.value >= 0 ? 'chart-value is-strong' : 'chart-value is-negative');
    const labelAbove = s.isTotal ? s.endY >= 0 : s.r.value >= 0;
    const labelY = labelAbove ? Math.max(top + 12, yTop - 8) : Math.min(height - bottom - 6, yBot + 16);
    const wrappedX = wrapLabelLines(s.label, Math.max(58, slotW - 6), 11.5, 2);
    const xLbl = renderMultilineText(wrappedX, cx, height - bottom + (wrappedX.length > 1 ? 22 : 16), {
      anchor: 'middle',
      cls: 'axis-label',
      lineHeight: 14,
    });
    return `<rect x="${coord(bx)}" y="${coord(yTop)}" width="${coord(barW)}" height="${coord(bh)}" class="${barCls}"${metricAttrs(s.r)}><title>${esc(s.label)}: ${esc(s.displayFmt)}</title></rect>`
      + `<text x="${coord(cx)}" y="${coord(labelY)}" text-anchor="middle" class="${valCls}">${esc(s.displayFmt)}</text>`
      + xLbl;
  }).join('');

  const yTitle = chart.y_label ? `<text x="${coord(left)}" y="${coord(top - 12)}" text-anchor="start" class="axis-title">${esc(chart.y_label)}</text>` : '';
  const zeroAxis = `<line x1="${coord(left)}" y1="${coord(zeroY)}" x2="${coord(width - right)}" y2="${coord(zeroY)}" class="axis"/>`;

  return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${yGrid}${yTitle}${connectors}${bars}${zeroAxis}`);
}

function renderFunnelChart(chart, resolveDatum, plainText) {
  const { stages: steps, maxBarVal, worstStepIdx } = deriveFunnelStages(chart, resolveDatum);
  const width = 820;
  const { left, wrapped } = computeLeftMargin(steps.map((d) => d.label), 186, 96, 206);

  const railW = 204;
  const rightRailX = width - railW;
  const maxValW = Math.max(96, ...steps.map((s) => estimateTextWidth(s.valText, 12)));
  const maxBarW = Math.max(140, rightRailX - left - maxValW - 28);

  const top = 30;
  const bottom = 22;
  const barH = 30;
  const gapH = 22;
  const rowStride = barH + gapH;
  const height = Math.max(210, top + steps.length * barH + Math.max(0, steps.length - 1) * gapH + bottom);

  const barW = (val) => Math.max(6, (maxBarW * val) / maxBarVal);

  // Header labels
  const headers = `<text x="${coord(left)}" y="16" text-anchor="start" class="axis-title">阶段留存规模（占首阶段比例）</text>`
    + `<text x="${coord(rightRailX + 10)}" y="16" text-anchor="start" class="axis-title">环节转化 / 流失</text>`;

  // Subtle tapering trapezoid flow connectors between consecutive stages
  const flows = steps.slice(0, -1).map((s, i) => {
    const next = steps[i + 1];
    const y1 = top + i * rowStride + barH;
    const y2 = top + (i + 1) * rowStride;
    const w1 = barW(s.r.value);
    const w2 = barW(next.r.value);
    const pts = `${coord(left)},${coord(y1)} ${coord(left + w1)},${coord(y1)} ${coord(left + w2)},${coord(y2)} ${coord(left)},${coord(y2)}`;
    return `<polygon points="${pts}" class="funnel-flow"/>`;
  }).join('');

  const railRule = `<line x1="${coord(rightRailX)}" y1="${coord(top - 4)}" x2="${coord(rightRailX)}" y2="${coord(height - bottom)}" class="grid"/>`;
  const baseline = `<line x1="${coord(left)}" y1="${coord(top - 4)}" x2="${coord(left)}" y2="${coord(height - bottom)}" class="axis"/>`;

  const stageShades = SWISS_PALETTE.funnelStages;
  const stagesSvg = steps.map((s, i) => {
    const yTop = top + i * rowStride;
    const yMid = yTop + barH / 2;
    const w = barW(s.r.value);
    const hi = s.highlight === true || chart.highlight === s.label;
    const fill = hi ? SWISS_PALETTE.accent : stageShades[Math.min(i, stageShades.length - 1)];
    const valCls = hi ? 'chart-value is-accent' : 'chart-value';
    const stepCallout = i > 0
      ? `<text x="${coord(rightRailX + 10)}" y="${coord(yTop - gapH / 2 + 4)}" text-anchor="start" class="${i === worstStepIdx ? 'chart-value is-negative' : 'axis-label'}" style="font-size:11.5px">${esc(s.stepText)}</text>`
      : '';
    return renderMultilineText(wrapped[i], left - 12, yMid)
      + `<rect x="${coord(left)}" y="${coord(yTop)}" width="${coord(w)}" height="${barH}" style="fill:${fill}"${metricAttrs(s.r)}><title>${esc(s.label)}: ${esc(s.valText)}</title></rect>`
      + `<text x="${coord(left + w + 10)}" y="${coord(yMid + 4.5)}" text-anchor="start" class="${valCls}">${esc(s.valText)}</text>`
      + stepCallout;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, `${headers}${flows}${railRule}${baseline}${stagesSvg}`);
}

function renderComboBarLineChart(chart, _resolveDatum, plainText) {
  const barFmt = formatAxisFmt(chart, 'bar');
  const lineFmt = formatAxisFmt(chart, 'line');
  const barLabel = chart.bar_label ?? '规模（左轴）';
  const lineLabel = chart.line_label ?? '效率（右轴）';

  const data = chart.data.map((d) => ({
    ...d,
    bar: formatChartNumber(Number(d.bar ?? d.bar_value ?? d.value), barFmt),
    line: formatChartNumber(Number(d.line ?? d.line_value), lineFmt),
  }));
  if (!data.length) throw new Error(`Chart ${chart.title} contains empty combo-bar-line data.`);

  const width = 820;
  const height = 376;
  const barHasNeg = data.some((d) => d.bar.value < 0);

  const barScale = computeAxisScale(data.map((d) => d.bar.value), {
    zeroBaseline: true,
    minOverride: chart.bar_min ?? null,
    maxOverride: chart.bar_max ?? null,
    padRatio: 0.14,
    targetTicks: 5,
    label: `${chart.title}:bar`,
  });
  const lineScale = computeAxisScale(data.map((d) => d.line.value), {
    zeroBaseline: chart.line_zero_baseline ?? chart.zero_baseline,
    minOverride: chart.line_min ?? null,
    maxOverride: chart.line_max ?? null,
    padRatio: 0.18,
    targetTicks: 5,
    label: `${chart.title}:line`,
  });

  const leftTickLabels = barScale.ticks.map((v) => formatTickValue(v, barFmt));
  const rightTickLabels = lineScale.ticks.map((v) => formatTickValue(v, lineFmt));
  const left = Math.max(66, Math.min(118, Math.ceil(Math.max(...leftTickLabels.map((t) => estimateTextWidth(t, 12))) + 18)));
  const right = Math.max(66, Math.min(118, Math.ceil(Math.max(...rightTickLabels.map((t) => estimateTextWidth(t, 12))) + 18)));

  const legend = renderWrappingLegend([
    { label: `${barLabel}（左轴）`, cls: 'bar', fill: SWISS_PALETTE.comboBarNeutral },
    { label: `${lineLabel}（右轴）`, cls: 'line', kind: 'line' },
  ], { xStart: left, xEnd: width - right, yStart: 18 });

  const top = legend.bottomY + 24;
  const bottom = 52;
  const plotW = width - left - right;
  const plotH = height - top - bottom;

  const slotW = plotW / data.length;
  const barW = Math.min(48, Math.max(16, slotW * 0.52));
  const xCenter = (i) => left + (i + 0.5) * slotW;
  const yBar = (v) => top + plotH * (1 - (v - barScale.min) / (barScale.max - barScale.min || 1));
  const yLine = (v) => top + plotH * (1 - (v - lineScale.min) / (lineScale.max - lineScale.min || 1));
  const base = height - bottom;
  const zeroY = yBar(clampZero(barScale));

  const leftGrid = renderHorizontalGrid(barScale.ticks, leftTickLabels, {
    left,
    right,
    width,
    y: yBar,
    zeroAxis: true,
  });

  const rightAxis = `<line x1="${coord(width - right)}" y1="${coord(top)}" x2="${coord(width - right)}" y2="${coord(base)}" class="grid"/>`
    + lineScale.ticks.map((v, i) => (
      `<text x="${coord(width - right + 10)}" y="${coord(yLine(v) + 4)}" text-anchor="start" class="axis-label axis-label-right">${esc(rightTickLabels[i])}</text>`
    )).join('');

  const axisTitles = `<text x="${coord(left)}" y="${coord(top - 12)}" text-anchor="start" class="axis-title">${esc(barLabel)}</text>`
    + `<text x="${coord(width - right)}" y="${coord(top - 12)}" text-anchor="end" class="axis-title axis-title-right">${esc(lineLabel)}</text>`;

  const placedBarTextY = Array(data.length).fill(null);
  const barGeom = Array(data.length);
  const barsSvg = data.map((d, i) => {
    const cx = xCenter(i);
    const bx = cx - barW / 2;
    const v = d.bar.value;
    const vY = yBar(v);
    const rectY = v >= 0 ? Math.min(vY, zeroY) : zeroY;
    const rectH = Math.max(2, Math.abs(vY - zeroY));
    const hi = d.highlight === true || chart.highlight === d.label;
    const isDarkBar = v < 0;
    barGeom[i] = { rectY, rectH, isDarkBar };
    const barFill = isDarkBar
      ? (hi ? SWISS_PALETTE.accent : SWISS_PALETTE.barContrast)
      : (hi ? SWISS_PALETTE.comboBarHighlight : SWISS_PALETTE.comboBarNeutral);
    const barTextColor = isDarkBar ? SWISS_PALETTE.surface : SWISS_PALETTE.ink;
    const lineY = yLine(d.line.value);
    let barValInside = '';
    if (rectH >= 24 && barW >= estimateTextWidth(d.bar.formatted, 11.5) + 6) {
      const candidates = v >= 0
        ? [zeroY - 8, rectY + 15]
        : [rectY + rectH - 6, zeroY + 15];
      const chosenY = candidates.find((candY) => (
        candY >= rectY + 12
        && candY <= rectY + rectH - 4
        && Math.abs(candY - lineY) >= 24
      ));
      if (chosenY != null) {
        placedBarTextY[i] = chosenY;
        barValInside = `<text x="${coord(cx)}" y="${coord(chosenY)}" text-anchor="middle" style="font-size:11.5px;font-weight:600;fill:${barTextColor}">${esc(d.bar.formatted)}</text>`;
      }
    }
    return `<rect x="${coord(bx)}" y="${coord(rectY)}" width="${coord(barW)}" height="${coord(rectH)}" class="bar" style="fill:${barFill}"><title>${esc(d.label)} ${esc(barLabel)}: ${esc(d.bar.formatted)}</title></rect>${barValInside}`;
  }).join('');

  const polyPts = data.map((d, i) => `${coord(xCenter(i))},${coord(yLine(d.line.value))}`).join(' ');
  const showAllLineLabels = data.length <= 8;
  const lineDots = data.map((d, i) => {
    const cx = xCenter(i);
    const cy = yLine(d.line.value);
    const hi = d.highlight === true || chart.highlight === d.label;
    const showLbl = showAllLineLabels || hi || i === 0 || i === data.length - 1;
    let ly = cy - 11 >= top + 12 ? cy - 11 : cy + 18;
    if (placedBarTextY[i] != null && Math.abs(ly - placedBarTextY[i]) < 16) {
      ly = ly < cy ? Math.min(base - 4, cy + 18) : Math.max(top + 12, cy - 12);
    }
    const bg = barGeom[i];
    const overlapsDarkBar = (candY) => bg.isDarkBar && (candY - 11 < bg.rectY + bg.rectH + 2) && (candY + 2 > bg.rectY - 2);
    let labelStyle = '';
    if (overlapsDarkBar(ly)) {
      const belowBar = bg.rectY + bg.rectH + 15;
      const aboveBar = bg.rectY - 8;
      if (belowBar <= base - 2 && (placedBarTextY[i] == null || Math.abs(belowBar - placedBarTextY[i]) >= 16)) {
        ly = belowBar;
      } else if (aboveBar >= top + 12 && (placedBarTextY[i] == null || Math.abs(aboveBar - placedBarTextY[i]) >= 16)) {
        ly = aboveBar;
      } else {
        labelStyle = ` style="fill:${SWISS_PALETTE.surface}"`;
      }
    }
    return `<circle cx="${coord(cx)}" cy="${coord(cy)}" r="${hi ? 5.2 : 4}" class="line-dot${hi ? ' is-highlight' : ''}"><title>${esc(d.label)} ${esc(lineLabel)}: ${esc(d.line.formatted)}</title></circle>`
      + (showLbl ? `<text x="${coord(cx)}" y="${coord(ly)}" text-anchor="middle" class="chart-value${hi ? ' is-accent' : ''}"${labelStyle}>${esc(d.line.formatted)}</text>` : '');
  }).join('');

  const xLabels = data.map((d, i) => {
    const wrappedX = wrapLabelLines(d.label, Math.max(46, slotW - 4), 12, 2);
    return renderMultilineText(wrappedX, xCenter(i), base + (wrappedX.length > 1 ? 22 : 16), { anchor: 'middle', cls: 'axis-label', lineHeight: 14 });
  }).join('');

  const zeroAxis = `<line x1="${coord(left)}" y1="${coord(zeroY)}" x2="${coord(width - right)}" y2="${coord(zeroY)}" class="axis"/>`;
  const bottomFrame = barHasNeg && Math.abs(zeroY - base) > 2
    ? `<line x1="${coord(left)}" y1="${coord(base)}" x2="${coord(width - right)}" y2="${coord(base)}" class="grid"/>`
    : '';

  return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${leftGrid}${rightAxis}${axisTitles}${bottomFrame}${barsSvg}${zeroAxis}<polyline points="${polyPts}" class="line"/>${lineDots}${xLabels}`);
}

function renderGroupedBarChart(chart, resolveDatum, plainText) {
  const fmt = formatAxisFmt(chart);
  const groups = chart.data.map((d) => ({
    label: d.label,
    items: (d.values ?? d.bars ?? d.segments ?? []).map((s) => ({
      series: String(s.series ?? s.label ?? ''),
      r: resolveDatum(s),
      highlight: s.highlight === true,
    })),
  }));
  if (!groups.length || groups.some((g) => !g.items.length || g.items.some((s) => !Number.isFinite(s.r.value)))) {
    throw new Error(`Chart ${chart.title} contains invalid grouped-bar data.`);
  }

  const seriesNames = [...new Set(groups.flatMap((g) => g.items.map((s) => s.series)))];
  const hiSeries = chart.highlight_series ?? seriesNames[0];
  const nonHiPal = SWISS_PALETTE.groupedNonHighlight;
  const nonHiIndexMap = new Map(seriesNames.filter((n) => n !== hiSeries).map((n, idx) => [n, idx]));
  const nonHiColorMap = new Map(seriesNames.filter((n) => n !== hiSeries).map((name) => {
    const idx = nonHiIndexMap.get(name) ?? 0;
    return [name, nonHiPal[Math.min(Math.max(0, idx), nonHiPal.length - 1)]];
  }));
  const seriesColor = (name, val = 1) => {
    if (name === hiSeries) return val < 0 ? SWISS_PALETTE.accent : SWISS_PALETTE.ink;
    return nonHiColorMap.get(name) ?? nonHiPal[nonHiPal.length - 1];
  };
  const groupItemMaps = groups.map((g) => {
    const map = new Map();
    for (const it of g.items) {
      if (!map.has(it.series)) map.set(it.series, it);
    }
    return map;
  });

  const width = 820;
  const horizontal = chart.orientation === 'horizontal';

  if (horizontal) {
    const { left: labelColW, wrapped } = computeLeftMargin(groups.map((g) => g.label));
    const allItems = groups.flatMap((g) => g.items);
    const allVals = allItems.map((s) => s.r.value);
    const negLabels = allItems.filter((s) => s.r.value < 0).map((s) => s.r.formatted);
    const posLabels = allItems.filter((s) => s.r.value >= 0).map((s) => s.r.formatted);
    const hasNeg = negLabels.length > 0;
    const negReserve = computeNegativeLeftReserve(negLabels, 11.5, 18);
    const plotLeft = labelColW + negReserve;
    const maxPosW = posLabels.length
      ? Math.max(46, ...posLabels.map((s) => estimateTextWidth(s, 11.5)))
      : 28;
    const right = Math.max(hasNeg ? 40 : 66, Math.ceil(maxPosW + 18));

    const scale = computeAxisScale(allVals, {
      zeroBaseline: true,
      minOverride: chart.x_min ?? null,
      maxOverride: chart.x_max ?? null,
      padRatio: 0.06,
      label: `${chart.title}:x`,
    });
    const legend = renderWrappingLegend(
      seriesNames.map((name) => ({ label: name, cls: 'bar', fill: seriesColor(name, 1) })),
      { xStart: labelColW, xEnd: width - 16, yStart: 18 },
    );
    const top = legend.bottomY + 8;
    const showBottomTicks = hasNeg || chart.x_min != null || chart.x_max != null;
    const bottom = showBottomTicks ? 30 : 22;
    const subBarH = 16;
    const subGap = 4;
    const groupH = seriesNames.length * subBarH + (seriesNames.length - 1) * subGap;
    const groupPad = 20;
    const stride = groupH + groupPad;
    const height = Math.max(200, top + groups.length * stride + bottom);
    const plotW = Math.max(180, width - plotLeft - right);
    const x = (v) => plotLeft + (plotW * (v - scale.min)) / (scale.max - scale.min || 1);
    const zeroX = x(clampZero(scale));

    const gridSvg = showBottomTicks
      ? renderVerticalGrid(
        scale.ticks,
        scale.ticks.map((v) => formatTickValue(v, fmt)),
        { top, bottom, height, x, zeroAxis: true },
      )
      : '';

    const rows = groups.map((g, gi) => {
      const y0 = top + gi * stride;
      const yMid = y0 + groupH / 2;
      const itemMap = groupItemMaps[gi];
      const bars = seriesNames.map((sName, si) => {
        const item = itemMap.get(sName);
        if (!item) return '';
        const v = item.r.value;
        const by = y0 + si * (subBarH + subGap);
        const vx = x(v);
        const bw = Math.max(2, Math.abs(vx - zeroX));
        const bx = Math.min(zeroX, vx);
        const isHi = sName === hiSeries;
        const valX = v >= 0 ? bx + bw + 6 : bx - 6;
        const valAnchor = v >= 0 ? 'start' : 'end';
        const valCls = v < 0
          ? (isHi ? 'chart-value is-negative' : 'chart-value is-muted')
          : (isHi ? 'chart-value' : 'axis-label');
        return `<rect x="${coord(bx)}" y="${coord(by)}" width="${coord(bw)}" height="${subBarH}" style="fill:${seriesColor(sName, v)}"${metricAttrs(item.r)}><title>${esc(g.label)} · ${esc(sName)}: ${esc(item.r.formatted)}</title></rect>`
          + `<text x="${coord(valX)}" y="${coord(by + subBarH - 3)}" text-anchor="${valAnchor}" class="${valCls}" style="font-size:11.5px">${esc(item.r.formatted)}</text>`;
      }).join('');
      return renderMultilineText(wrapped[gi], labelColW - 12, yMid) + bars;
    }).join('');
    const baseline = `<line x1="${coord(zeroX)}" y1="${coord(top - 4)}" x2="${coord(zeroX)}" y2="${coord(height - bottom)}" class="axis"/>`;
    return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${gridSvg}${rows}${baseline}`);
  }

  // Vertical clustered bars
  const allVals = groups.flatMap((g) => g.items.map((s) => s.r.value));
  const hasNeg = allVals.some((v) => v < 0);
  const height = hasNeg ? 384 : 368;
  const yScale = computeAxisScale(allVals, {
    zeroBaseline: true,
    minOverride: chart.y_min ?? null,
    maxOverride: chart.y_max ?? null,
    padRatio: hasNeg ? 0.22 : 0.14,
    targetTicks: 5,
    label: `${chart.title}:y`,
  });
  const yTickLabels = yScale.ticks.map((v) => formatTickValue(v, fmt));
  const left = Math.max(66, Math.min(118, Math.ceil(Math.max(...yTickLabels.map((t) => estimateTextWidth(t, 12))) + 18)));
  const right = 24;
  const legend = renderWrappingLegend(
    seriesNames.map((name) => ({ label: name, cls: 'bar', fill: seriesColor(name, 1) })),
    { xStart: left, xEnd: width - right, yStart: 18 },
  );

  const top = legend.bottomY + (chart.y_label ? 24 : 12);
  const bottom = hasNeg ? 66 : 56;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const y = (v) => top + plotH * (1 - (v - yScale.min) / (yScale.max - yScale.min || 1));
  const base = height - bottom;
  const zeroY = y(clampZero(yScale));

  const yGrid = renderHorizontalGrid(yScale.ticks, yTickLabels, {
    left,
    right,
    width,
    y,
    zeroAxis: true,
  });

  const slotW = plotW / groups.length;
  const groupPad = Math.max(22, slotW * 0.22);
  const usableGroupW = Math.max(24, slotW - groupPad);
  const intraGap = 4;
  const barW = Math.min(36, Math.max(10, (usableGroupW - intraGap * (seriesNames.length - 1)) / seriesNames.length));
  const totalClusterW = barW * seriesNames.length + intraGap * (seriesNames.length - 1);
  const maxValW = Math.max(...groups.flatMap((g) => g.items.map((s) => estimateTextWidth(s.r.formatted, 11.5))));
  const showAllVals = barW + intraGap >= maxValW - 2;

  const clusters = groups.map((g, gi) => {
    const cx = left + (gi + 0.5) * slotW;
    const x0 = cx - totalClusterW / 2;
    const itemMap = groupItemMaps[gi];
    const bars = seriesNames.map((sName, si) => {
      const item = itemMap.get(sName);
      if (!item) return '';
      const v = item.r.value;
      const bx = x0 + si * (barW + intraGap);
      const vY = y(v);
      const rectY = v >= 0 ? Math.min(vY, zeroY) : zeroY;
      const rectH = Math.max(2, Math.abs(vY - zeroY));
      const isHi = sName === hiSeries;
      const showLbl = showAllVals || isHi;
      const lblY = v >= 0
        ? Math.max(top + 12, rectY - 6)
        : Math.min(base + 4, rectY + rectH + 14);
      const valCls = v < 0
        ? (isHi ? 'chart-value is-negative' : 'chart-value is-muted')
        : (isHi ? 'chart-value' : 'axis-label');
      return `<rect x="${coord(bx)}" y="${coord(rectY)}" width="${coord(barW)}" height="${coord(rectH)}" style="fill:${seriesColor(sName, v)}"${metricAttrs(item.r)}><title>${esc(g.label)} · ${esc(sName)}: ${esc(item.r.formatted)}</title></rect>`
        + (showLbl ? `<text x="${coord(bx + barW / 2)}" y="${coord(lblY)}" text-anchor="middle" class="${valCls}" style="font-size:11.5px;${isHi ? 'font-weight:700' : ''}">${esc(item.r.formatted)}</text>` : '');
    }).join('');
    const wrappedX = wrapLabelLines(g.label, Math.max(64, slotW - 8), 12, 2);
    const xLblOffset = hasNeg ? (wrappedX.length > 1 ? 26 : 22) : (wrappedX.length > 1 ? 22 : 16);
    const xLbl = renderMultilineText(wrappedX, cx, base + xLblOffset, { anchor: 'middle', cls: 'axis-label', lineHeight: 14 });
    return bars + xLbl;
  }).join('');

  const yTitle = chart.y_label ? `<text x="${coord(left)}" y="${coord(top - 12)}" text-anchor="start" class="axis-title">${esc(chart.y_label)}</text>` : '';
  const zeroAxis = `<line x1="${coord(left)}" y1="${coord(zeroY)}" x2="${coord(width - right)}" y2="${coord(zeroY)}" class="axis"/>`;

  return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${yGrid}${yTitle}${clusters}${zeroAxis}`);
}

export function renderChartSvg(chart, { resolveDatum, plainText, chartIndex = null }) {
  let svg;
  switch (chart.type) {
    case 'bar':
      svg = renderBarChart(chart, resolveDatum, plainText);
      break;
    case 'diverging-bar':
      svg = renderDivergingBarChart(chart, resolveDatum, plainText);
      break;
    case 'dot':
      svg = renderDotChart(chart, resolveDatum, plainText);
      break;
    case 'line':
      svg = renderLineChart(chart, resolveDatum, plainText);
      break;
    case 'scatter':
      svg = renderScatterChart(chart, resolveDatum, plainText);
      break;
    case 'dumbbell':
      svg = renderDumbbellChart(chart, resolveDatum, plainText);
      break;
    case 'slope':
      svg = renderSlopeChart(chart, resolveDatum, plainText);
      break;
    case 'stacked-bar':
      svg = renderStackedChart(chart, resolveDatum, plainText, false);
      break;
    case 'normalized-stacked-bar':
      svg = renderStackedChart(chart, resolveDatum, plainText, true);
      break;
    case 'heatmap':
      svg = renderHeatmapChart(chart, resolveDatum, plainText, chartIndex);
      break;
    case 'histogram':
      svg = renderHistogramChart(chart, resolveDatum, plainText);
      break;
    case 'ecdf':
      svg = renderEcdfChart(chart, resolveDatum, plainText);
      break;
    case 'box':
      svg = renderBoxChart(chart, resolveDatum, plainText);
      break;
    case 'interval':
      svg = renderIntervalChart(chart, resolveDatum, plainText);
      break;
    case 'strip':
      svg = renderStripChart(chart, resolveDatum, plainText);
      break;
    case 'small-multiple-line':
      svg = renderSmallMultipleLineChart(chart, resolveDatum, plainText);
      break;
    case 'bubble':
      svg = renderBubbleChart(chart, resolveDatum, plainText, false);
      break;
    case 'quadrant':
      svg = renderBubbleChart(chart, resolveDatum, plainText, true);
      break;
    case 'waterfall':
      svg = renderWaterfallChart(chart, resolveDatum, plainText);
      break;
    case 'funnel':
      svg = renderFunnelChart(chart, resolveDatum, plainText);
      break;
    case 'combo-bar-line':
      svg = renderComboBarLineChart(chart, resolveDatum, plainText);
      break;
    case 'grouped-bar':
      svg = renderGroupedBarChart(chart, resolveDatum, plainText);
      break;
    default:
      throw new Error(`Unsupported chart type: ${chart.type}`);
  }
  return validateCompiledSvg(svg, chart.title);
}
