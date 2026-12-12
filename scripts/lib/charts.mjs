/**
 * planners-quanti-box 克制出版图表语法（Restrained Editorial Chart Craft）内联 SVG 图表编译深模块。
 *
 * 统一视觉语法（与 planners-quali-box 共享瑞士纸白出版家族）：
 *   1. Strict 1:1 696px Editorial Plate（#FAFAF8 纸底 / #FFFFFF 零圆角画布 / max-width: 696px 禁止放大）
 *   2. 5-Step Warm Architectural Stone Grayscale + Single Restrained Vermilion（#1A1A18/#2D2D2A/#4A4A45/#767670/#9A9A92/#C6C6BE/#DCDCD4 + 唯一低饱和朱红 #AE3A28 / #DFB6AE 专标负向/风险/单点焦点，单图严守 ≤2 色相）
 *   3. Direct Labeling Without Halos（直接标注数值与标签，零白描边光晕；标注位于开放留白区并用简洁垂直指引线落点，严禁穿越数值标签）
 *   4. Whisper Hairlines & Strong Zero Baseline（#EFEFE9 发丝网格 / #E2E2DA 结构线 / 1.2px #1A1A18 主轴与 0 轴）
 *   5. Crisp 10–11.5px Real Screen Typography（axisTick: 10, valueLabel: 10.5, categoryLabel: 11, callout: 10.5；tabular-nums 对齐小数；~60–65% 紧凑柱宽比）
 *
 * 五条硬工艺底线：
 *   1. 自适应画布高度与柱宽 + 中英文混合动态留白 + 负值左留白与零轴双向基线
 *   2. 确定性标签防碰撞（Y 推开与二维散点/气泡避让 + 右边界基准线翻转 + 标注指引线零穿字检测）
 *   3. 全局唯一数字格式器（formatChartNumber / formatTickValue / compileMetrics 同源，缓存 Intl.NumberFormat，拦截重复单位）
 *   4. Fail-fast：拦截 NaN / Infinity / undefined / [object Object] / 非有限坐标 / 重复单位（含 万万/亿亿） / 未舍入长浮点（放行 p=0.0001） / 轴压扁 (<15%)
 *   5. 单一真源数据推导（chartTableHeads / chartTableRows / deriveFunnelStages / deriveEcdfPoints / extractChartValues）
 */

import crypto from 'node:crypto';
import { truncateCjkWithKinsoku, wrapBalancedCjkLines } from './cjk-line-break.mjs';

export const CHART_TYPES = [
  'bar', 'line', 'dot', 'diverging-bar', 'scatter', 'dumbbell',
  'stacked-bar', 'normalized-stacked-bar', 'heatmap', 'histogram',
  'ecdf', 'box', 'interval', 'strip', 'small-multiple-line',
  'slope', 'bubble', 'quadrant',
  'waterfall', 'funnel', 'combo-bar-line', 'grouped-bar',
];

export const CHART_CRAFT_TOKENS = Object.freeze({
  canvas: Object.freeze({
    paper: '#FAFAF8',
    plate: '#FFFFFF',
    svgWidth: 696,
  }),
  typographyPx: Object.freeze({
    axisTick: 10,
    valueLabel: 10.5,
    categoryLabel: 11,
    callout: 10.5,
    chartTitle: 16.5,
    chartSub: 12,
    footerLink: 10.5,
  }),
  ink: Object.freeze({
    primary: '#1A1A18',
    secondary: '#4A4A45',
    muted: '#767670',
    grid: '#EFEFE9',
    rule: '#E2E2DA',
  }),
  accent: Object.freeze({
    focusVermilion: '#AE3A28',
    softVermilion: '#DFB6AE',
  }),
  grayscaleRamp: Object.freeze({
    divergingPos: Object.freeze({ focus: '#4A4A45', soft: '#C6C6BE' }),
    divergingNeg: Object.freeze({ focus: '#AE3A28', soft: '#DFB6AE' }),
    groupedSeries: Object.freeze(['#D6D6CE', '#8D8D86', '#AE3A28']),
    stacked4Step: Object.freeze(['#2D2D2A', '#9A9A92', '#DCDCD4', '#AE3A28']),
    heatmap5Step: Object.freeze(['#F7F7F3', '#E6E6DE', '#C2C2B8', '#75756E', '#2B2B28']),
  }),
});

export const CHART_SVG_WIDTH = CHART_CRAFT_TOKENS.canvas.svgWidth;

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
  paper: CHART_CRAFT_TOKENS.canvas.paper,
  surface: CHART_CRAFT_TOKENS.canvas.plate,
  surfaceSubtle: '#F5F5F0',
  ink: CHART_CRAFT_TOKENS.ink.primary,
  inkDeep: '#2D2D2A',
  inkSecondary: CHART_CRAFT_TOKENS.ink.secondary,
  inkMuted: CHART_CRAFT_TOKENS.ink.muted,
  gridHairline: CHART_CRAFT_TOKENS.ink.grid,
  ruleSubtle: CHART_CRAFT_TOKENS.ink.rule,
  axisStrong: CHART_CRAFT_TOKENS.ink.primary,
  accent: CHART_CRAFT_TOKENS.accent.focusVermilion,
  accentSoft: '#FAF2F0',
  accentLight: CHART_CRAFT_TOKENS.accent.softVermilion,
  barNeutral: CHART_CRAFT_TOKENS.grayscaleRamp.divergingPos.soft,
  barContrast: '#8D8D86',
  groupedSeries: CHART_CRAFT_TOKENS.grayscaleRamp.groupedSeries,
  groupedNonHighlight: Object.freeze(['#D6D6CE', '#8D8D86', '#BDBDB5', '#E6E6DE']),
  stacked4Step: CHART_CRAFT_TOKENS.grayscaleRamp.stacked4Step,
  stackedNeutral6Step: Object.freeze(['#2D2D2A', '#686862', '#9A9A92', '#C2C2B8', '#DCDCD4', '#EFEFE9']),
  funnelStages: Object.freeze(['#2D2D2A', '#4A4A45', '#767670', '#9A9A92', '#C6C6BE']),
  comboBarNeutral: '#DCDCD4',
  comboBarHighlight: '#C2C2B8',
  heatmap5Step: CHART_CRAFT_TOKENS.grayscaleRamp.heatmap5Step,
  heatmapStart: CHART_CRAFT_TOKENS.grayscaleRamp.heatmap5Step[0],
  heatmapEnd: CHART_CRAFT_TOKENS.grayscaleRamp.heatmap5Step[4],
});

/**
 * Calibrated OKLCH low-chroma architectural mineral categorical palette (C <= 0.055 across all mineral tones,
 * paired with family restrained vermilion #AE3A28 for negative/risk/focus emphasis).
 * Activated ONLY on unordered parallel categorical charts with >= 4 categories when grayscale is not explicitly locked.
 */
export const OKLCH_MINERAL_PALETTE = Object.freeze([
  Object.freeze({ id: 'charcoal', name: '深暖石炭', hex: '#2D2D2A', textColor: '#FFFFFF' }),
  Object.freeze({ id: 'slate-blue', name: '岩灰蓝', hex: '#425971', textColor: '#FFFFFF' }),
  Object.freeze({ id: 'sage-olive', name: '鼠尾草灰绿', hex: '#60785D', textColor: '#FFFFFF' }),
  Object.freeze({ id: 'warm-ochre', name: '暖赭石棕', hex: '#A78F70', textColor: '#1A1A18' }),
  Object.freeze({ id: 'plum-stone', name: '紫灰褐石', hex: '#705970', textColor: '#FFFFFF' }),
  Object.freeze({ id: 'teal-shale', name: '青灰页岩', hex: '#6C9596', textColor: '#1A1A18' }),
  Object.freeze({ id: 'linen-stone', name: '亚麻浅暖石', hex: '#D1CCBC', textColor: '#1A1A18' }),
  Object.freeze({ id: 'vermilion', name: '克制朱红', hex: '#AE3A28', textColor: '#FFFFFF' }),
]);

const MINERAL_NON_VERMILION = Object.freeze(
  OKLCH_MINERAL_PALETTE.filter((entry) => entry.hex !== '#AE3A28'),
);
const MINERAL_MARK_SEQUENCE = Object.freeze(
  MINERAL_NON_VERMILION.filter((entry) => entry.id !== 'linen-stone'),
);

function isGrayscalePaletteLocked(chart) {
  if (!chart || typeof chart !== 'object') return false;
  return (
    chart.grayscale === true
    || chart.monochrome === true
    || chart.palette === 'grayscale'
    || chart.color_mode === 'grayscale'
  );
}

function shouldUseMineralPalette(chart, categoryCount) {
  return Number(categoryCount) >= 4 && !isGrayscalePaletteLocked(chart);
}

function getNumberFormatter(safeDigits, notation, safeMinDigits = 0) {
  const key = notation || safeMinDigits > 0
    ? `${safeDigits}|${safeMinDigits}|${notation ?? ''}`
    : String(safeDigits);
  let formatter = NUMBER_FORMAT_CACHE.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat('zh-CN', {
      maximumFractionDigits: safeDigits,
      ...(safeMinDigits > 0 ? { minimumFractionDigits: safeMinDigits } : {}),
      ...(notation ? { notation } : {}),
    });
    NUMBER_FORMAT_CACHE.set(key, formatter);
  }
  return formatter;
}

export function formatNumber(value, digits = 1, notation = undefined, minDigits = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Non-finite numeric value: ${value}`);
  }
  const safeDigits = Math.max(0, Math.min(3, Number.isInteger(digits) ? digits : 1));
  const safeMinDigits = Math.max(0, Math.min(safeDigits, Number.isInteger(minDigits) ? minDigits : 0));
  return getNumberFormatter(safeDigits, notation, safeMinDigits).format(Object.is(value, -0) ? 0 : value);
}

export function formatChartNumber(value, item = {}, { signed = false, minDigits = 0 } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Chart value is non-finite: ${value}`);
  }
  const digits = Math.max(0, Math.min(3, Number.isInteger(item.digits) ? item.digits : 1));
  const safeMinDigits = Math.max(0, Math.min(digits, Number.isInteger(minDigits) ? minDigits : 0));
  const format = item.format ?? 'number';
  let unit = item.unit ?? '';
  const numVal = Object.is(value, -0) ? 0 : value;
  let display;

  if (format === 'percent') {
    if (!item.input_scale) {
      throw new Error('Chart percent values must declare input_scale=fraction|percent.');
    }
    const scaled = item.input_scale === 'fraction' ? numVal * 100 : numVal;
    display = formatNumber(scaled, digits, undefined, safeMinDigits);
    unit = '%';
  } else if (format === 'compact') {
    display = CHINESE_MAGNITUDE_UNIT_RE.test(unit)
      ? formatNumber(numVal, digits, undefined, safeMinDigits)
      : formatNumber(numVal, digits, 'compact', 0);
  } else if (format === 'currency') {
    display = formatNumber(numVal, digits, undefined, safeMinDigits);
    unit ||= '元';
  } else {
    display = formatNumber(numVal, digits, undefined, safeMinDigits);
  }

  const signPrefix = signed && numVal > 0 ? '+' : '';
  const formatted = `${signPrefix}${display}${unit}`;
  if (DUPLICATE_UNIT_RE.test(formatted) || (unit && formatted.endsWith(`${unit}${unit}`))) {
    throw new Error(`Duplicate unit detected in formatted value: ${formatted}`);
  }
  return { value: numVal, display: `${signPrefix}${display}`, unit, formatted };
}

function inferAlignedMinDigits(values, item = {}) {
  const format = item.format ?? 'number';
  if (format === 'compact') return 0;
  const digits = Math.max(0, Math.min(3, Number.isInteger(item.digits) ? item.digits : 1));
  if (digits === 0) return 0;
  const scale = format === 'percent' && item.input_scale === 'fraction' ? 100 : 1;
  let hasFrac = false;
  for (const v of values) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const scaled = v * scale;
    if (Math.abs(scaled - Math.round(scaled)) > 1e-6) {
      hasFrac = true;
      break;
    }
  }
  return hasFrac ? Math.min(digits, 1) : 0;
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
  if (!isInt && clean > 0 && clean < 1) {
    const needed = Math.min(3, Math.max(maxDigits, Math.ceil(-Math.log10(clean) - 1e-9)));
    return formatChartNumber(clean, { ...fmt, format, digits: needed }).formatted;
  }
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
  return truncateCjkWithKinsoku(text, maxPx, fontSize, {
    measureText: estimateTextWidth,
    ellipsis: '…',
  });
}

export function wrapLabelLines(text, maxPx = 200, fontSize = 12, maxLines = 2) {
  return wrapBalancedCjkLines(text, maxPx, {
    fontSize,
    maxLines,
    measureText: estimateTextWidth,
  });
}

export function wrapChartTitleLines(
  text,
  maxPx = CHART_SVG_WIDTH,
  fontSize = CHART_CRAFT_TOKENS.typographyPx.chartTitle,
  maxLines = 3,
) {
  return wrapBalancedCjkLines(text, maxPx, {
    fontSize,
    maxLines,
    measureText: estimateTextWidth,
  });
}

export function wrapChartSubtitleLines(
  text,
  maxPx = CHART_SVG_WIDTH,
  fontSize = CHART_CRAFT_TOKENS.typographyPx.chartSub,
  maxLines = 2,
) {
  return wrapBalancedCjkLines(text, maxPx, {
    fontSize,
    maxLines,
    measureText: estimateTextWidth,
  });
}

export function renderMultilineText(lines, x, yCenter, {
  anchor = 'end',
  cls = 'chart-label',
  lineHeight = 15,
  extraAttrs = '',
  baselineOffset = 4,
} = {}) {
  const safeLines = Array.isArray(lines) ? lines : [String(lines ?? '')];
  if (safeLines.length === 1) {
    return `<text x="${coord(x, 'tx')}" y="${coord(yCenter + baselineOffset, 'ty')}" text-anchor="${anchor}" class="${cls}"${extraAttrs}>${esc(safeLines[0])}</text>`;
  }
  const startY = yCenter - ((safeLines.length - 1) * lineHeight) / 2 + baselineOffset;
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

function segmentIntersectsBox(x1, y1, x2, y2, box, pad = 1) {
  const minX = box.x1 - pad;
  const maxX = box.x2 + pad;
  const minY = box.y1 - pad;
  const maxY = box.y2 + pad;
  // Liang-Barsky line clipping against axis-aligned box
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const checks = [
    [-dx, x1 - minX],
    [dx, maxX - x1],
    [-dy, y1 - minY],
    [dy, maxY - y1],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

function makeTextBox(x, y, text, { anchor = 'start', fontSize = 10.5, height = null } = {}) {
  const w = estimateTextWidth(text, fontSize);
  const h = height ?? Math.ceil(fontSize * 1.25);
  const x1 = anchor === 'start' ? x : (anchor === 'end' ? x - w : x - w / 2);
  return { x1, y1: y - h + 2.5, x2: x1 + w, y2: y + 2.5 };
}

function place2DLabels(targets, obstacles, bounds, { fontSize = CHART_CRAFT_TOKENS.typographyPx.valueLabel, avoidLines = [] } = {}) {
  // targets: [{ cx, cy, r, text, priority }]
  // bounds: { left, right, top, bottom }
  const placed = [];
  const ordered = targets.map((t, idx) => ({ ...t, _idx: idx })).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a._idx - b._idx);
  const results = Array(targets.length);
  const h = Math.ceil(fontSize * 1.25);

  for (const t of ordered) {
    const w = estimateTextWidth(t.text, fontSize);
    const gap = (t.r ?? 5) + 5;
    const candidates = [
      { x: t.cx + gap, y: t.cy + 3.5, anchor: 'start' },
      { x: t.cx, y: t.cy - gap - 2, anchor: 'middle' },
      { x: t.cx - gap, y: t.cy + 3.5, anchor: 'end' },
      { x: t.cx, y: t.cy + gap + h - 2, anchor: 'middle' },
      { x: t.cx + gap, y: t.cy - gap, anchor: 'start' },
      { x: t.cx - gap, y: t.cy - gap, anchor: 'end' },
      { x: t.cx + gap, y: t.cy + gap + h - 4, anchor: 'start' },
      { x: t.cx - gap, y: t.cy + gap + h - 4, anchor: 'end' },
      { x: t.cx, y: t.cy - gap - h - 2, anchor: 'middle' },
      { x: t.cx, y: t.cy + gap + h + 10, anchor: 'middle' },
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
        if (boxesOverlap(box, p, 3)) penalty += 120;
      }
      for (const ob of obstacles) {
        if (ob === t._obstacle) continue;
        if (boxesOverlap(box, ob, 3)) penalty += 70;
      }
      for (const ln of avoidLines) {
        if (segmentIntersectsBox(ln.x1, ln.y1, ln.x2, ln.y2, box, 2)) penalty += 22;
      }
      const dist = Math.hypot((x1 + x2) / 2 - t.cx, (y1 + y2) / 2 - t.cy);
      const needsLeader = dist > (t.r ?? 5) + w * 0.5 + 14;
      if (needsLeader) {
        const anchorX = Math.max(x1, Math.min(x2, t.cx));
        const anchorY = Math.max(y1, Math.min(y2, t.cy));
        for (const p of placed) {
          if (segmentIntersectsBox(t.cx, t.cy, anchorX, anchorY, p, 1)) penalty += 60;
        }
      }
      penalty += dist * 0.02;

      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        best = { lx, ly, anchor: c.anchor, box, needsLeader };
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

const LOG_SUPPORTED_CHARTS = new Set(['bar', 'dot', 'line', 'scatter', 'bubble', 'quadrant']);

function resolveScaleType(explicit, fallback = 'linear', label = 'axis') {
  const mode = explicit ?? fallback ?? 'linear';
  if (mode !== 'linear' && mode !== 'log') {
    throw new Error(`Unsupported axis scale "${mode}" for ${label}; allowed: linear | log.`);
  }
  return mode;
}

export function logTicks(minVal, maxVal, {
  minOverride = null,
  maxOverride = null,
  padLowerForBar = false,
} = {}) {
  const pow10Val = (k, m = 1) => Number((m * (10 ** k)).toPrecision(10));
  const minExp = Math.log10(minVal);
  const maxExp = Math.log10(maxVal);

  let loExp = Math.floor(minExp + 1e-9);
  let hiExp = Math.ceil(maxExp - 1e-9);
  if (padLowerForBar && minOverride == null && (minExp - loExp) < 0.15) {
    loExp -= 1;
  }
  if (loExp === hiExp) {
    loExp -= 1;
    hiExp += 1;
  }

  const decades = hiExp - loExp + 1;
  let ticks = [];
  if (decades >= 4 && decades <= 7) {
    for (let k = loExp; k <= hiExp; k += 1) ticks.push(pow10Val(k, 1));
  } else if (decades > 7) {
    const step = Math.ceil((hiExp - loExp) / 6);
    const alignedHi = loExp + Math.ceil((hiExp - loExp) / step) * step;
    for (let k = loExp; k <= alignedHi; k += step) ticks.push(pow10Val(k, 1));
  } else {
    const buildSubTicks = (mults) => {
      const cands = [];
      for (let k = loExp - 1; k <= hiExp + 1; k += 1) {
        for (const m of mults) cands.push(pow10Val(k, m));
      }
      cands.sort((a, b) => a - b);
      let loIdx = 0;
      for (let i = 0; i < cands.length; i += 1) {
        if (padLowerForBar && minOverride == null) {
          if (cands[i] < minVal * (1 - 1e-9)) loIdx = i;
        } else if (cands[i] <= minVal * (1 + 1e-9)) {
          loIdx = i;
        }
      }
      let hiIdx = cands.length - 1;
      for (let i = cands.length - 1; i >= 0; i -= 1) {
        if (cands[i] >= maxVal * (1 - 1e-9)) hiIdx = i;
      }
      return cands.slice(loIdx, Math.max(loIdx + 2, hiIdx + 1));
    };
    ticks = buildSubTicks([1, 2, 5]);
    if (ticks.length > 8) ticks = buildSubTicks([1, 5]);
    if (ticks.length > 8) ticks = buildSubTicks([1]);
  }

  const axisMin = minOverride != null ? Number(minOverride) : ticks[0];
  const axisMax = maxOverride != null ? Number(maxOverride) : ticks.at(-1);
  if (minOverride != null || maxOverride != null) {
    ticks = ticks.filter((t) => t >= axisMin * (1 - 1e-9) && t <= axisMax * (1 + 1e-9));
    if (ticks.length < 2) ticks = [axisMin, axisMax];
  }
  return { min: axisMin, max: axisMax, ticks };
}

export function computeAxisScale(values, {
  scaleType = 'linear',
  zeroBaseline,
  minOverride = null,
  maxOverride = null,
  padRatio = 0.08,
  targetTicks = 5,
  allowFixedSpan = false,
  padLowerForBar = false,
  label = 'axis',
} = {}) {
  const mode = resolveScaleType(scaleType, 'linear', label);

  if (mode === 'log') {
    if (!Array.isArray(values) || values.length === 0) {
      throw new Error(`No values for logarithmic ${label}.`);
    }
    for (const v of values) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
        throw new Error(`Logarithmic scale (${label}) requires strictly positive finite values (> 0); found ${v}.`);
      }
    }
    if (minOverride != null) {
      const mo = Number(minOverride);
      if (!Number.isFinite(mo) || mo <= 0) {
        throw new Error(`Logarithmic scale (${label}) requires strictly positive min bound (> 0); found ${minOverride}.`);
      }
    }
    if (maxOverride != null) {
      const mx = Number(maxOverride);
      if (!Number.isFinite(mx) || mx <= 0) {
        throw new Error(`Logarithmic scale (${label}) requires strictly positive max bound (> 0); found ${maxOverride}.`);
      }
    }
    if (minOverride != null && maxOverride != null && Number(maxOverride) <= Number(minOverride)) {
      throw new Error(`Invalid explicit logarithmic bounds for ${label}: [${minOverride}, ${maxOverride}]`);
    }

    const dataMin = Math.min(...values);
    const dataMax = Math.max(...values);
    const loBound = minOverride != null ? Number(minOverride) : dataMin;
    const hiBound = maxOverride != null ? Number(maxOverride) : dataMax;
    const { min: axisMin, max: axisMax, ticks } = logTicks(loBound, hiBound, {
      minOverride,
      maxOverride,
      padLowerForBar,
    });
    const plotMin = Math.log10(axisMin);
    const plotMax = Math.log10(axisMax);
    const plotSpan = plotMax - plotMin || 1;

    if ((minOverride != null || maxOverride != null) && dataMax > dataMin && !allowFixedSpan) {
      const dataPlotSpan = Math.log10(dataMax) - Math.log10(dataMin);
      const coverage = dataPlotSpan / plotSpan;
      if (coverage < 0.15) {
        throw new Error(
          `Axis collapse guard (${label}): log-space data span (${dataMin}..${dataMax}) occupies ${(coverage * 100).toFixed(1)}% (< 15%) of axis [${axisMin}, ${axisMax}].`,
        );
      }
    }

    const toPlot = (v) => {
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
        throw new Error(`Logarithmic scale (${label}) requires strictly positive values (> 0); found ${v}.`);
      }
      return Math.log10(v);
    };
    return {
      min: axisMin,
      max: axisMax,
      ticks,
      dataMin,
      dataMax,
      scaleType: 'log',
      plotMin,
      plotMax,
      toPlot,
      normalize: (v) => (toPlot(v) - plotMin) / plotSpan,
    };
  }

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

  const span = axisMax - axisMin || 1;
  return {
    min: axisMin,
    max: axisMax,
    ticks,
    dataMin,
    dataMax,
    scaleType: 'linear',
    plotMin: axisMin,
    plotMax: axisMax,
    toPlot: (v) => v,
    normalize: (v) => (v - axisMin) / span,
  };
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
  if (type === 'line' && data.some((d) => Array.isArray(d?.points) || Array.isArray(d?.values))) {
    return data.flatMap((s, i) => (s.points ?? s.values ?? []).map((p, j) => num(p.value, `points[${i}][${j}]`)));
  }
  return data.map((d, i) => num(d.value, `value[${i}]`));
}

export function chartTableHeads(chartOrType) {
  const type = typeof chartOrType === 'string' ? chartOrType : chartOrType?.type;
  const chart = typeof chartOrType === 'object' ? chartOrType : null;
  if (type === 'bubble' || type === 'quadrant') return ['项目', chart?.x_label || 'X', chart?.y_label || 'Y', chart?.size_label || '规模'];
  if (type === 'scatter') {
    const hasSeries = chart?.data?.some((d) => String(d?.series ?? d?.group ?? d?.category ?? '').trim());
    return hasSeries
      ? ['项目', '系列', chart?.x_label || 'X', chart?.y_label || 'Y']
      : ['项目', chart?.x_label || 'X', chart?.y_label || 'Y'];
  }
  if (type === 'line' && chart?.data?.some((d) => Array.isArray(d?.points) || Array.isArray(d?.values) || String(d?.series ?? d?.group ?? d?.category ?? '').trim())) {
    return ['系列', '项目', '数值'];
  }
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
    const hasSeries = chart.data.some((d) => String(d?.series ?? d?.group ?? d?.category ?? '').trim());
    return chart.data.map((d) => (hasSeries
      ? [
        d.label,
        String(d.series ?? d.group ?? d.category ?? '默认'),
        formatChartNumber(Number(d.x), xf).formatted,
        formatChartNumber(Number(d.y), yf).formatted,
      ]
      : [
        d.label,
        formatChartNumber(Number(d.x), xf).formatted,
        formatChartNumber(Number(d.y), yf).formatted,
      ]));
  }
  if (chart.type === 'line') {
    if (chart.data.some((d) => Array.isArray(d?.points) || Array.isArray(d?.values))) {
      return chart.data.flatMap((s) => (s.points ?? s.values ?? []).map((p) => [
        s.series ?? s.label,
        p.label,
        resolveDatum(p).formatted,
      ]));
    }
    if (chart.data.some((d) => String(d?.series ?? d?.group ?? d?.category ?? '').trim())) {
      return chart.data.map((d) => [
        String(d.series ?? d.group ?? d.category ?? '默认'),
        d.label,
        resolveDatum(d).formatted,
      ]);
    }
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
  // Mode 1 Tufte compact bar-to-row proportions (~60%–65%) at exact 1:1 696px width
  let rowH;
  let barH;
  if (count <= 4) {
    rowH = 30;
    barH = 19;
  } else if (count <= 8) {
    rowH = 27;
    barH = 17;
  } else {
    rowH = Math.max(24, Math.min(26, Math.round(320 / count)));
    barH = Math.max(15, Math.round(rowH * 0.62));
  }
  if (hasWrappedLabels) {
    rowH = Math.max(rowH, 34);
    barH = Math.max(19, Math.round(rowH * 0.60));
  }
  return { rowH, barH };
}

function computeLeftMargin(
  labels,
  maxLabelPx = 156,
  minLeft = 74,
  maxLeft = 180,
  fontSize = CHART_CRAFT_TOKENS.typographyPx.categoryLabel,
) {
  const wrapped = labels.map((lbl) => wrapLabelLines(lbl, maxLabelPx, fontSize, 2));
  const maxLineW = Math.max(44, ...wrapped.flatMap((lines) => lines.map((l) => estimateTextWidth(l, fontSize))));
  const left = Math.max(minLeft, Math.min(maxLeft, Math.ceil(maxLineW + (fontSize <= 11 ? 18 : 22))));
  const hasWrapped = wrapped.some((lines) => lines.length > 1);
  return { left, wrapped, hasWrapped };
}

function renderWrappingLegend(items, { xStart, xEnd, yStart, swatch = 'rect', compact = true } = {}) {
  let cx = xStart;
  let cy = yStart;
  const fontSize = compact ? CHART_CRAFT_TOKENS.typographyPx.callout : 10.5;
  const lineH = compact ? 18 : 22;
  const boxSize = compact ? 8 : 10;
  const parts = [];
  for (const item of items) {
    const labelW = estimateTextWidth(item.label, fontSize);
    const swatchW = item.kind === 'line' ? 18 : (boxSize + 2);
    const itemW = swatchW + 5 + labelW + (compact ? 14 : 18);
    if (cx > xStart && cx + itemW > xEnd) {
      cx = xStart;
      cy += lineH;
    }
    if (item.kind === 'line') {
      const dotStyle = item.dotFill || item.stroke
        ? ` style="fill:${item.dotFill ?? item.stroke};stroke:${SWISS_PALETTE.surface}"`
        : '';
      parts.push(
        `<line x1="${coord(cx)}" y1="${coord(cy - 3.5)}" x2="${coord(cx + 15)}" y2="${coord(cy - 3.5)}" class="${item.cls}"${item.stroke ? ` style="stroke:${item.stroke}"` : ''}/>`
        + `<circle cx="${coord(cx + 7.5)}" cy="${coord(cy - 3.5)}" r="3" class="line-dot is-highlight"${dotStyle}/>`,
      );
    } else if (item.kind === 'circle' || swatch === 'circle') {
      parts.push(`<circle cx="${coord(cx + 4.5)}" cy="${coord(cy - 3.5)}" r="${compact ? 3.8 : 4.5}" class="${item.cls}"${item.fill ? ` style="fill:${item.fill}"` : ''}/>`);
    } else {
      parts.push(`<rect x="${coord(cx)}" y="${coord(cy - boxSize + 0.5)}" width="${boxSize}" height="${boxSize}" class="${item.cls}"${item.fill ? ` style="fill:${item.fill}"` : ''}/>`);
    }
    parts.push(`<text x="${coord(cx + swatchW + 4)}" y="${coord(cy)}" class="legend-label">${esc(item.label)}</text>`);
    cx += itemW;
  }
  return { svg: parts.join(''), bottomY: cy + (compact ? 10 : 14) };
}

function normalizeChartCallouts(chart) {
  const raw = [];
  if (chart.callout) {
    raw.push(typeof chart.callout === 'string' ? { text: chart.callout } : chart.callout);
  }
  if (Array.isArray(chart.annotations)) {
    for (const a of chart.annotations) {
      if (typeof a === 'string') raw.push({ text: a });
      else if (a && typeof a === 'object' && a.text) raw.push(a);
    }
  }
  return raw.filter((c) => c && String(c.text ?? '').trim());
}

/**
 * Places an editorial callout cleanly in open whitespace with a crisp vertical pointer hairline
 * (or horizontal hairline for opposite-zero diverging bars) guaranteed NEVER to cross any numeric
 * bar/point value label box in `avoidBoxes`.
 */
function renderVerticalEditorialCallout({
  targetX,
  tipY,
  text,
  subtext = null,
  accent = true,
  bounds,
  avoidBoxes = [],
}) {
  const fontSize = CHART_CRAFT_TOKENS.typographyPx.callout;
  const maxTextW = Math.max(80, bounds.right - bounds.left - 8);
  const calloutWrapW = Math.min(maxTextW, 310);
  const mainLines = wrapLabelLines(String(text).trim(), calloutWrapW, fontSize, 2);
  const lineGap = 13.5;
  const mainExtraH = (mainLines.length - 1) * lineGap;
  const sub = subtext ? truncateText(String(subtext).trim(), calloutWrapW, CHART_CRAFT_TOKENS.typographyPx.axisTick) : null;
  const labelW = Math.max(...mainLines.map((l) => estimateTextWidth(l, fontSize)));
  const subW = sub ? estimateTextWidth(sub, CHART_CRAFT_TOKENS.typographyPx.axisTick) : 0;
  const blockW = Math.max(labelW, subW);

  // Choose text anchor keeping the callout strictly within [bounds.left, bounds.right]
  let anchor = 'end';
  let tx = targetX;
  if (targetX - blockW < bounds.left) {
    if (targetX + blockW <= bounds.right) {
      anchor = 'start';
      tx = targetX;
    } else if (targetX - blockW / 2 >= bounds.left && targetX + blockW / 2 <= bounds.right) {
      anchor = 'middle';
      tx = targetX;
    } else {
      anchor = 'start';
      tx = bounds.left;
    }
  }
  if (anchor === 'end' && tx > bounds.right) tx = bounds.right;

  // Find clean open whitespace Y strictly above tipY and free of all avoidBoxes
  const minTextY = bounds.top + 11;
  const maxTextY = Math.max(minTextY, tipY - (sub ? 25 : 12) - mainExtraH);
  const candidateYs = [];
  for (let yPos = minTextY; yPos <= maxTextY; yPos += 4) candidateYs.push(yPos);
  if (!candidateYs.length) candidateYs.push(minTextY);

  let chosenY = minTextY;
  let chosenTipY = tipY;
  let bestScore = Infinity;

  for (const candY of candidateYs) {
    const mainBox = makeTextBox(tx, candY, mainLines[0], { anchor, fontSize, height: 13 });
    const fullBox = {
      x1: Math.min(mainBox.x1, anchor === 'end' ? tx - blockW : (anchor === 'middle' ? tx - blockW / 2 : tx)),
      x2: Math.max(mainBox.x2, anchor === 'start' ? tx + blockW : (anchor === 'middle' ? tx + blockW / 2 : tx)),
      y1: mainBox.y1,
      y2: candY + mainExtraH + (sub ? 18 : 3),
    };
    const lineStartY = candY + mainExtraH + (sub ? 19 : 4);
    const lineEndY = Math.max(lineStartY + 2, tipY);

    let penalty = 0;
    for (const ab of avoidBoxes) {
      if (boxesOverlap(fullBox, ab, 3)) penalty += 200;
      if (lineEndY > lineStartY + 2 && segmentIntersectsBox(targetX, lineStartY, targetX, lineEndY, ab, 2)) {
        penalty += 300;
      }
    }
    // Prefer higher open whitespace closer to top of plot, with crisp vertical drop
    penalty += (candY - minTextY) * 0.15;
    if (penalty < bestScore) {
      bestScore = penalty;
      chosenY = candY;
      chosenTipY = lineEndY;
    }
  }

  // Final guarantee: if vertical pointer still intersects any avoidBox, stop pointer strictly above the topmost blocking box
  const lineStartY = chosenY + mainExtraH + (sub ? 19 : 4);
  let safeEndY = chosenTipY;
  for (const ab of avoidBoxes) {
    if (segmentIntersectsBox(targetX, lineStartY, targetX, safeEndY, ab, 2)) {
      safeEndY = Math.min(safeEndY, ab.y1 - 4);
    }
  }

  const clsTone = accent ? ' is-accent' : '';
  const hasPointer = safeEndY >= lineStartY + 5;
  const pointerSvg = hasPointer
    ? `<line x1="${coord(targetX)}" y1="${coord(lineStartY)}" x2="${coord(targetX)}" y2="${coord(safeEndY)}" class="callout-line${clsTone}"/>`
      + `<circle cx="${coord(targetX)}" cy="${coord(safeEndY)}" r="1.8" class="callout-dot${clsTone}"/>`
    : '';
  const mainSvg = mainLines.length === 1
    ? `<text x="${coord(tx)}" y="${coord(chosenY)}" text-anchor="${anchor}" class="chart-callout${clsTone}">${esc(mainLines[0])}</text>`
    : `<text x="${coord(tx)}" y="${coord(chosenY)}" text-anchor="${anchor}" class="chart-callout${clsTone}">${mainLines.map((ln, idx) => `<tspan x="${coord(tx)}" dy="${idx === 0 ? 0 : lineGap}">${esc(ln)}</tspan>`).join('')}</text>`;
  const subSvg = sub
    ? `<text x="${coord(tx)}" y="${coord(chosenY + mainExtraH + 15.5)}" text-anchor="${anchor}" class="chart-callout-sub">${esc(sub)}</text>`
    : '';
  const box = {
    x1: anchor === 'start' ? tx : (anchor === 'end' ? tx - blockW : tx - blockW / 2),
    x2: anchor === 'start' ? tx + blockW : (anchor === 'end' ? tx : tx + blockW / 2),
    y1: chosenY - 11,
    y2: chosenY + mainExtraH + (sub ? 18 : 3),
  };
  return {
    svg: `<g class="editorial-callout">${mainSvg}${subSvg}${pointerSvg}</g>`,
    box,
  };
}

function heatmapStepInfo(value, min, max) {
  const stops = SWISS_PALETTE.heatmap5Step;
  const span = max - min;
  if (min >= 0 && Math.abs(value) < 1e-12) {
    return {
      step: 0,
      fill: stops[0],
      fg: '#9A9A92',
      subFg: '#B5B5AC',
      isDark: false,
      isZero: true,
    };
  }
  const norm = span > 1e-12 ? Math.max(0, Math.min(1, (value - min) / span)) : 0.5;
  let step;
  if (norm < 0.2) step = 0;
  else if (norm < 0.4) step = 1;
  else if (norm < 0.62) step = 2;
  else if (norm < 0.82) step = 3;
  else step = 4;
  const isDark = step >= 3;
  return {
    step,
    fill: stops[step],
    fg: isDark ? SWISS_PALETTE.surface : SWISS_PALETTE.ink,
    subFg: isDark ? 'rgba(255,255,255,0.82)' : SWISS_PALETTE.inkMuted,
    isDark,
    isZero: false,
  };
}

function wrapChartSvg(width, height, chart, plainText, body) {
  return `<svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(plainText(chart.alt ?? chart.title))}"><title>${esc(plainText(chart.title))}</title>${body}</svg>`;
}

function clampZero(scale) {
  return Math.max(scale.min, Math.min(scale.max, 0));
}

function computeNegativeLeftReserve(formattedNegLabels, fontSize = CHART_CRAFT_TOKENS.typographyPx.valueLabel, pad = 16) {
  if (!formattedNegLabels || formattedNegLabels.length === 0) return 0;
  const maxW = Math.max(...formattedNegLabels.map((s) => estimateTextWidth(s, fontSize)));
  return Math.ceil(maxW + pad);
}

function renderHorizontalGrid(ticks, tickLabels, { left, right, width, y, zeroAxis = false, tickGap = 8, baselineOffset = 3.5 }) {
  return ticks.map((v, idx) => {
    const isZero = zeroAxis && Math.abs(v) < 1e-9;
    const py = y(v);
    const linePart = isZero
      ? ''
      : `<line x1="${coord(left)}" y1="${coord(py)}" x2="${coord(width - right)}" y2="${coord(py)}" class="grid"/>`;
    const lblAttrs = isZero ? ' style="font-weight:600;fill:var(--ink)"' : '';
    return `${linePart}<text x="${coord(left - tickGap)}" y="${coord(py + baselineOffset)}" text-anchor="end" class="axis-label"${lblAttrs}>${esc(tickLabels[idx])}</text>`;
  }).join('');
}

function renderVerticalGrid(ticks, tickLabels, { top, bottom, height, x, zeroAxis = false, labelBottomOffset = 9 }) {
  return ticks.map((v, idx) => {
    const isZero = zeroAxis && Math.abs(v) < 1e-9;
    const px = x(v);
    const linePart = isZero
      ? ''
      : `<line x1="${coord(px)}" y1="${coord(top - 4)}" x2="${coord(px)}" y2="${coord(height - bottom)}" class="grid"/>`;
    const lblAttrs = isZero ? ' style="font-weight:600;fill:var(--ink)"' : '';
    return `${linePart}<text x="${coord(px)}" y="${coord(height - labelBottomOffset)}" text-anchor="middle" class="axis-label"${lblAttrs}>${esc(tickLabels[idx])}</text>`;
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
  fontSize = 10,
}) {
  if (!Number.isFinite(value)) return '';
  const bx = x(value);
  const text = label != null ? String(label) : defaultLabel;
  const y1 = lineTop ?? (top - 6);
  let textSvg = '';
  if (text) {
    const labelW = estimateTextWidth(text, fontSize);
    const rightBound = width - 8;
    const flipEnd = (bx + 6 + labelW > rightBound) || (bx > width - right - Math.max(76, labelW + 10));
    const anchor = flipEnd ? 'end' : 'start';
    const tx = flipEnd ? Math.max(labelW + 8, bx - 6) : Math.min(rightBound - labelW, bx + 6);
    const ly = labelY ?? (top - 10);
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
    const ly = by - 5 < top + 11 ? by + 13 : by - 5;
    textSvg = `<text x="${coord(width - right - 4)}" y="${coord(ly)}" text-anchor="end" class="benchmark-label">${esc(text)}</text>`;
  }
  return `<line x1="${coord(left)}" y1="${coord(by)}" x2="${coord(width - right)}" y2="${coord(by)}" class="benchmark"/>${textSvg}`;
}

function setupCartesianXYPlane(chart, xs, ys, {
  xFmt,
  yFmt,
  xBench = null,
  yBench = null,
  width = CHART_SVG_WIDTH,
  height = 322,
  padRatio = 0.12,
  top = 36,
  right = 28,
  minLeft = 54,
  yTitleY = null,
  xBenchLabelY = null,
  tickFontSize = CHART_CRAFT_TOKENS.typographyPx.axisTick,
  compact = true,
}) {
  const xVals = Number.isFinite(xBench) ? [...xs, xBench] : xs;
  const yVals = Number.isFinite(yBench) ? [...ys, yBench] : ys;

  const xScaleType = resolveScaleType(chart.x_scale ?? chart.scale, 'linear', `${chart.title}:x`);
  const yScaleType = resolveScaleType(chart.y_scale ?? chart.scale, 'linear', `${chart.title}:y`);
  const xScale = computeAxisScale(xVals, {
    scaleType: xScaleType,
    zeroBaseline: xScaleType === 'log' ? false : (chart.x_zero_baseline ?? chart.zero_baseline),
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio,
    targetTicks: 5,
    label: `${chart.title}:x`,
  });
  const yScale = computeAxisScale(yVals, {
    scaleType: yScaleType,
    zeroBaseline: yScaleType === 'log' ? false : (chart.y_zero_baseline ?? chart.zero_baseline),
    minOverride: chart.y_min ?? null,
    maxOverride: chart.y_max ?? null,
    padRatio,
    targetTicks: 5,
    label: `${chart.title}:y`,
  });

  const yTickLabels = yScale.ticks.map((v) => formatTickValue(v, yFmt));
  const xTickLabels = xScale.ticks.map((v) => formatTickValue(v, xFmt));
  const left = Math.max(minLeft, Math.min(compact ? 108 : 130, Math.ceil(Math.max(...yTickLabels.map((t) => estimateTextWidth(t, tickFontSize))) + (compact ? 14 : 20))));
  const effRight = Math.max(right, Math.ceil(estimateTextWidth(xTickLabels.at(-1) ?? '', tickFontSize) / 2 + 8));
  const bottom = compact ? (chart.x_label ? 50 : 34) : (chart.x_label ? 66 : 46);
  const plotW = width - left - effRight;
  const plotH = height - top - bottom;
  const x = (v) => left + plotW * xScale.normalize(v);
  const y = (v) => top + plotH * (1 - yScale.normalize(v));

  const yGrid = renderHorizontalGrid(yScale.ticks, yTickLabels, {
    left,
    right: effRight,
    width,
    y,
    tickGap: compact ? 7 : 10,
    baselineOffset: compact ? 3.5 : 4,
  });
  const xTicksSvg = xScale.ticks.map((v, idx) => (
    `<line x1="${coord(x(v))}" y1="${coord(height - bottom)}" x2="${coord(x(v))}" y2="${coord(height - bottom + 4)}" class="axis"/>`
    + `<text x="${coord(x(v))}" y="${coord(height - bottom + (compact ? 16 : 20))}" text-anchor="middle" class="axis-label">${esc(xTickLabels[idx])}</text>`
  )).join('');

  const benchSvg = renderVerticalBenchmark({
    value: xBench,
    label: chart.x_benchmark_label ?? null,
    x,
    top,
    bottom,
    height,
    width,
    right: effRight,
    lineTop: top,
    labelY: xBenchLabelY ?? (top + 12),
    fontSize: tickFontSize,
  }) + renderHorizontalBenchmark({
    value: yBench,
    label: chart.y_benchmark_label ?? null,
    y,
    left,
    right: effRight,
    width,
    top,
  });

  const yTitle = chart.y_label
    ? `<text x="${coord(left)}" y="${coord(yTitleY ?? (top - (compact ? 14 : 18)))}" text-anchor="start" class="axis-title">${esc(chart.y_label)}</text>`
    : '';
  const xTitle = chart.x_label
    ? `<text x="${coord(left + plotW / 2)}" y="${coord(height - (compact ? 10 : 12))}" text-anchor="middle" class="axis-title">${esc(chart.x_label)}</text>`
    : '';
  const xAxis = `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(width - effRight)}" y2="${coord(height - bottom)}" class="axis"/>`;

  return {
    xScale,
    yScale,
    left,
    right: effRight,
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

/**
 * Exact Liang-Barsky parametric clipping of segment (x0, y0) -> (x1, y1)
 * against axis-aligned viewport box [xMin, xMax] x [yMin, yMax].
 * Preserves the exact line equation y = slope * x + intercept with zero slope distortion.
 */
function clipSegmentToViewport(x0, y0, x1, y1, { xMin, xMax, yMin, yMax }) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const edges = [
    [-dx, x0 - xMin],
    [dx, xMax - x0],
    [-dy, y0 - yMin],
    [dy, yMax - y0],
  ];
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of edges) {
    if (Math.abs(p) < 1e-15) {
      if (q < -1e-12) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1 + 1e-12) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0 - 1e-12) return null;
      if (r < t1) t1 = r;
    }
  }
  if (t0 > t1) return null;
  const cx1 = x0 + t0 * dx;
  const cy1 = y0 + t0 * dy;
  const cx2 = x0 + t1 * dx;
  const cy2 = y0 + t1 * dy;
  if (Math.hypot(cx2 - cx1, cy2 - cy1) < 1e-12) return null;
  return { x1: cx1, y1: cy1, x2: cx2, y2: cy2 };
}

// ============================================================================
// 1..18 Upgraded Chart Compilers
// ============================================================================

function renderBarChart(chart, resolveDatum, plainText) {
  const xFmt = formatAxisFmt(chart);
  const rawData = chart.data.map((d) => ({ ...d, r: resolveDatum(d) }));
  if (!rawData.length || rawData.some((d) => typeof d.r.value !== 'number' || !Number.isFinite(d.r.value))) {
    throw new Error(`Chart ${chart.title} contains non-numeric or empty bar data.`);
  }
  const vals = rawData.map((d) => d.r.value);
  const minDigits = inferAlignedMinDigits(vals, xFmt);
  const data = rawData.map((d) => {
    if (d.r.metricId) return d;
    const itemFmt = {
      format: d.format ?? xFmt.format,
      input_scale: d.input_scale ?? xFmt.input_scale,
      unit: d.unit ?? xFmt.unit,
      digits: d.digits ?? xFmt.digits,
    };
    const aligned = formatChartNumber(d.r.value, itemFmt, { minDigits });
    return { ...d, r: { ...d.r, formatted: aligned.formatted } };
  });

  const width = CHART_SVG_WIDTH;
  const catFontPx = CHART_CRAFT_TOKENS.typographyPx.categoryLabel;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
  const tickFontPx = CHART_CRAFT_TOKENS.typographyPx.axisTick;
  const scaleType = resolveScaleType(chart.x_scale ?? chart.scale, 'linear', `${chart.title}:x`);
  const isLog = scaleType === 'log';
  const { left: labelColW, wrapped, hasWrapped } = computeLeftMargin(data.map((d) => d.label), 160, 74, 182, catFontPx);
  const negValues = data.filter((d) => d.r.value < 0);
  const posValues = data.filter((d) => d.r.value >= 0);
  const hasNeg = negValues.length > 0;
  const negReserve = computeNegativeLeftReserve(negValues.map((d) => d.r.formatted), valFontPx, 16);
  const plotLeft = labelColW + negReserve;
  const maxPosW = posValues.length
    ? Math.max(40, ...posValues.map((d) => estimateTextWidth(d.r.formatted, valFontPx)))
    : 26;
  const hasBench = Number.isFinite(chart.benchmark);
  const top = hasBench ? 28 : 14;
  const bottom = (hasNeg || isLog) ? 26 : 14;
  const { rowH, barH } = adaptiveRowMetrics(data.length, hasWrapped, { compact: true });
  const height = Math.max(132, top + data.length * rowH + bottom);

  const allVals = hasBench ? [...vals, chart.benchmark] : vals;
  const scale = computeAxisScale(allVals, {
    scaleType,
    zeroBaseline: !isLog,
    padLowerForBar: isLog,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: hasNeg ? 0.05 : 0.04,
    label: `${chart.title}:x`,
  });
  const lastTickHalfW = isLog
    ? Math.ceil(estimateTextWidth(formatTickValue(scale.ticks.at(-1), xFmt), tickFontPx) / 2 + 8)
    : 0;
  const right = Math.max(hasNeg ? 36 : 56, Math.ceil(maxPosW + 18), lastTickHalfW);
  const plotW = Math.max(160, width - plotLeft - right);
  const x = (v) => plotLeft + plotW * scale.normalize(v);
  const baseX = isLog ? plotLeft : x(clampZero(scale));

  const gridSvg = (hasNeg || isLog)
    ? renderVerticalGrid(
      scale.ticks,
      scale.ticks.map((v) => formatTickValue(v, xFmt)),
      { top, bottom, height, x, zeroAxis: !isLog, labelBottomOffset: 8 },
    ) + (isLog ? `<line x1="${coord(plotLeft)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>` : '')
    : '';
  const baseline = `<line x1="${coord(baseX)}" y1="${coord(top - 4)}" x2="${coord(baseX)}" y2="${coord(height - bottom)}" class="axis"/>`;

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
      lineTop: top - 4,
      labelY: top - 10,
      fontSize: tickFontPx,
    })
    : '';

  const hasExplicitNegHi = negValues.some((d) => d.highlight === true || chart.highlight === d.label);
  const deepestNegVal = hasNeg ? Math.min(...negValues.map((d) => d.r.value)) : 0;

  const rows = data.map((d, i) => {
    const v = d.r.value;
    const x1 = Math.min(baseX, x(v));
    const w = Math.max(2, Math.abs(x(v) - baseX));
    const yMid = top + i * rowH + rowH / 2;
    const barY = yMid - barH / 2;
    const hi = d.highlight === true || chart.highlight === d.label;
    const isFocalNeg = v < 0 && (hi || (!hasExplicitNegHi && v === deepestNegVal));
    const barCls = v < 0
      ? (isFocalNeg ? 'bar is-negative' : 'bar is-negative-soft')
      : (hi ? 'bar is-highlight' : 'bar');
    const valX = (v >= 0 || isLog) ? x(v) + 6 : x(v) - 6;
    const valAnchor = (v >= 0 || isLog) ? 'start' : 'end';
    const valCls = v < 0
      ? (isFocalNeg ? 'chart-value is-negative' : 'chart-value is-muted')
      : (hi ? (hasNeg ? 'chart-value is-strong' : 'chart-value is-accent') : 'chart-value');
    const focusAttr = (hi || isFocalNeg) ? ' data-focus="true"' : '';
    return renderMultilineText(wrapped[i], labelColW - 10, yMid, { cls: 'chart-label', extraAttrs: focusAttr, lineHeight: 13, baselineOffset: 3.5 })
      + `<rect x="${coord(x1)}" y="${coord(barY)}" width="${coord(w)}" height="${coord(barH)}" class="${barCls}"/>`
      + `<text x="${coord(valX)}" y="${coord(yMid + 3.5)}" text-anchor="${valAnchor}" class="${valCls}"${metricAttrs(d.r)}>${esc(d.r.formatted)}</text>`;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, `${gridSvg}${benchSvg}${rows}${baseline}`);
}

function renderDivergingBarChart(chart, resolveDatum, plainText) {
  const xFmt = formatAxisFmt(chart);
  const rawData = chart.data.map((d) => ({ ...d, r: resolveDatum(d) }));
  if (!rawData.length || rawData.some((d) => typeof d.r.value !== 'number' || !Number.isFinite(d.r.value))) {
    throw new Error(`Chart ${chart.title} contains non-numeric or empty diverging-bar data.`);
  }
  const minDigits = inferAlignedMinDigits(rawData.map((d) => d.r.value), xFmt);
  const data = rawData.map((d) => {
    const itemFmt = {
      format: d.format ?? xFmt.format,
      input_scale: d.input_scale ?? xFmt.input_scale,
      unit: d.unit ?? xFmt.unit,
      digits: d.digits ?? xFmt.digits,
    };
    const signedFmt = formatChartNumber(d.r.value, itemFmt, { signed: true, minDigits });
    return { ...d, signedFmt };
  });

  const width = CHART_SVG_WIDTH;
  const catFontPx = CHART_CRAFT_TOKENS.typographyPx.categoryLabel;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
  const labelDisplays = data.map((d) => (d.n != null ? `${d.label} (${d.n})` : d.label));
  const { left: labelColW, wrapped, hasWrapped } = computeLeftMargin(labelDisplays, 152, 76, 174, catFontPx);

  const negValues = data.filter((d) => d.r.value < 0);
  const posValues = data.filter((d) => d.r.value >= 0);
  const negReserve = computeNegativeLeftReserve(
    negValues.map((d) => d.signedFmt.formatted),
    valFontPx,
    18,
  );
  const maxPosLabelW = posValues.length
    ? Math.max(...posValues.map((d) => estimateTextWidth(d.signedFmt.formatted, valFontPx)))
    : 34;

  const plotLeft = labelColW + (negValues.length ? negReserve : 10);
  const right = Math.max(48, Math.ceil(maxPosLabelW + 18));
  const hasBench = Number.isFinite(chart.benchmark);
  const hasZoneHints = Boolean(chart.negative_label || chart.positive_label);
  const callouts = normalizeChartCallouts(chart);
  const top = (hasBench || hasZoneHints) ? 28 : 18;
  const bottom = 26;
  const { rowH, barH } = adaptiveRowMetrics(data.length, hasWrapped, { compact: true });
  const height = Math.max(146, top + data.length * rowH + bottom);

  const vals = data.map((d) => d.r.value);
  const allVals = hasBench ? [...vals, chart.benchmark, 0] : [...vals, 0];
  const scale = computeAxisScale(allVals, {
    zeroBaseline: true,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: 0.06,
    label: `${chart.title}:x`,
  });
  const plotW = Math.max(160, width - plotLeft - right);
  const x = (v) => plotLeft + (plotW * (v - scale.min)) / (scale.max - scale.min || 1);
  const zeroX = x(clampZero(scale));

  const gridSvg = renderVerticalGrid(
    scale.ticks,
    scale.ticks.map((v) => formatTickValue(v, xFmt)),
    { top, bottom, height, x, zeroAxis: true, labelBottomOffset: 8 },
  );
  const zeroLine = `<line x1="${coord(zeroX)}" y1="${coord(top - 4)}" x2="${coord(zeroX)}" y2="${coord(height - bottom)}" class="axis"/>`;

  const zoneHintsSvg = hasZoneHints
    ? (chart.negative_label ? `<text x="${coord(zeroX - 8)}" y="${coord(top - 10)}" text-anchor="end" class="zone-label is-negative">${esc(chart.negative_label)}</text>` : '')
      + (chart.positive_label ? `<text x="${coord(zeroX + 8)}" y="${coord(top - 10)}" text-anchor="start" class="zone-label">${esc(chart.positive_label)}</text>` : '')
    : '';

  const benchSvg = hasBench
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
      lineTop: top - 4,
      labelY: top - 10,
      fontSize: CHART_CRAFT_TOKENS.typographyPx.axisTick,
    })
    : '';

  const hasExplicitNegHi = negValues.some((d) => d.highlight === true || chart.highlight === d.label);
  const deepestNegVal = negValues.length ? Math.min(...negValues.map((d) => d.r.value)) : 0;

  const rowMeta = [];
  const avoidBoxes = [];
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
      : (hi ? 'bar is-positive-focus' : 'bar is-positive-soft');
    const valX = v >= 0 ? x(v) + 6 : x(v) - 6;
    const valAnchor = v >= 0 ? 'start' : 'end';
    const valCls = v < 0
      ? 'chart-value is-negative'
      : (hi ? 'chart-value is-strong' : 'chart-value');
    const valSoftAttr = v < 0 && !isFocalNeg ? ' data-soft="true"' : '';
    const focusAttr = (hi || isFocalNeg) ? ' data-focus="true"' : '';
    const labelSvg = (wrapped[i].length === 1 && d.n != null)
      ? `<text x="${coord(labelColW - 10)}" y="${coord(yMid + 3.5)}" text-anchor="end" class="chart-label"${focusAttr}>${esc(d.label)}<tspan font-size="10" fill="${SWISS_PALETTE.inkMuted}"> (${esc(d.n)})</tspan></text>`
      : renderMultilineText(wrapped[i], labelColW - 10, yMid, { cls: 'chart-label', extraAttrs: focusAttr, lineHeight: 13, baselineOffset: 3.5 });

    const valBox = makeTextBox(valX, yMid + 3.5, d.signedFmt.formatted, { anchor: valAnchor, fontSize: valFontPx, height: 13 });
    avoidBoxes.push(valBox, { x1, y1: barY, x2: x1 + w, y2: barY + barH });
    rowMeta.push({ d, i, v, yMid, barY, x1, w, hi, isFocalNeg });

    return labelSvg
      + `<rect x="${coord(x1)}" y="${coord(barY)}" width="${coord(w)}" height="${coord(barH)}" class="${barCls}"/>`
      + `<text x="${coord(valX)}" y="${coord(yMid + 3.5)}" text-anchor="${valAnchor}" class="${valCls}"${valSoftAttr}${metricAttrs(d.r)}>${esc(d.signedFmt.formatted)}</text>`;
  }).join('');

  // Open-whitespace callout rendering (opposite side of 0-axis for negative rows, guaranteed 0 label crossing)
  const calloutParts = [];
  for (const c of callouts) {
    const targetRow = rowMeta.find((rm) => rm.d.label === c.target)
      ?? rowMeta.find((rm) => rm.isFocalNeg)
      ?? rowMeta.find((rm) => rm.hi)
      ?? rowMeta[0];
    if (!targetRow) continue;
    const mainFont = CHART_CRAFT_TOKENS.typographyPx.callout;
    const subFont = CHART_CRAFT_TOKENS.typographyPx.axisTick;
    const rightSpaceStart = zeroX + 10;
    const rightSpaceAvail = (width - 8) - rightSpaceStart;
    if (targetRow.v < 0 && rightSpaceAvail >= 110) {
      const lineLen = Math.min(54, Math.max(22, Math.round(rightSpaceAvail * 0.22)));
      const lineX1 = rightSpaceStart;
      const lineX2 = rightSpaceStart + lineLen;
      const txtX = lineX2 + 6;
      const maxTxtW = Math.max(64, (width - 8) - txtX);
      const mainLines = wrapLabelLines(String(c.text).trim(), maxTxtW, mainFont, 2);
      const lineGap = 13.5;
      const mainExtraH = (mainLines.length - 1) * lineGap;
      const subTxt = c.subtext ? truncateText(String(c.subtext).trim(), maxTxtW, subFont) : null;
      const mainY = (subTxt ? targetRow.yMid - 2 : targetRow.yMid + 3.5) - mainExtraH / 2;
      const subY = mainY + mainExtraH + 15.5;
      const mainW = Math.max(...mainLines.map((l) => estimateTextWidth(l, mainFont)));
      const blockW = Math.max(mainW, subTxt ? estimateTextWidth(subTxt, subFont) : 0);
      const callBox = {
        x1: txtX,
        x2: txtX + blockW,
        y1: mainY - 11,
        y2: subTxt ? subY + 3 : mainY + mainExtraH + 3,
      };
      const lineClean = !avoidBoxes.some((ab) => segmentIntersectsBox(lineX1, targetRow.yMid, lineX2, targetRow.yMid, ab, 1.5));
      const boxClean = !avoidBoxes.some((ab) => boxesOverlap(callBox, ab, 2));
      if (lineClean && boxClean) {
        avoidBoxes.push(callBox);
        const mainTextSvg = mainLines.length === 1
          ? `<text x="${coord(txtX)}" y="${coord(mainY)}" text-anchor="start" class="chart-callout">${esc(mainLines[0])}</text>`
          : `<text x="${coord(txtX)}" y="${coord(mainY)}" text-anchor="start" class="chart-callout">${mainLines.map((ln, idx) => `<tspan x="${coord(txtX)}" dy="${idx === 0 ? 0 : lineGap}">${esc(ln)}</tspan>`).join('')}</text>`;
        calloutParts.push(
          `<g class="editorial-callout">`
          + `<line x1="${coord(lineX1)}" y1="${coord(targetRow.yMid)}" x2="${coord(lineX2)}" y2="${coord(targetRow.yMid)}" class="callout-line"/>`
          + mainTextSvg
          + (subTxt ? `<text x="${coord(txtX)}" y="${coord(subY)}" text-anchor="start" class="chart-callout-sub">${esc(subTxt)}</text>` : '')
          + `</g>`,
        );
      }
    }
  }

  return wrapChartSvg(width, height, chart, plainText, `${gridSvg}${zoneHintsSvg}${benchSvg}${rows}${calloutParts.join('')}${zeroLine}`);
}

function renderDotChart(chart, resolveDatum, plainText) {
  const xFmt = formatAxisFmt(chart);
  const rawData = chart.data.map((d) => ({ ...d, r: resolveDatum(d) }));
  if (!rawData.length || rawData.some((d) => typeof d.r.value !== 'number' || !Number.isFinite(d.r.value))) {
    throw new Error(`Chart ${chart.title} contains non-numeric or empty dot data.`);
  }
  const vals = rawData.map((d) => d.r.value);
  const minDigits = inferAlignedMinDigits(vals, xFmt);
  const data = rawData.map((d) => {
    if (d.r.metricId) return d;
    const itemFmt = {
      format: d.format ?? xFmt.format,
      input_scale: d.input_scale ?? xFmt.input_scale,
      unit: d.unit ?? xFmt.unit,
      digits: d.digits ?? xFmt.digits,
    };
    const aligned = formatChartNumber(d.r.value, itemFmt, { minDigits });
    return { ...d, r: { ...d.r, formatted: aligned.formatted } };
  });

  const width = CHART_SVG_WIDTH;
  const catFontPx = CHART_CRAFT_TOKENS.typographyPx.categoryLabel;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
  const tickFontPx = CHART_CRAFT_TOKENS.typographyPx.axisTick;
  const { left: labelColW, wrapped, hasWrapped } = computeLeftMargin(data.map((d) => d.label), 156, 74, 180, catFontPx);
  const negValues = data.filter((d) => d.r.value < 0);
  const posValues = data.filter((d) => d.r.value >= 0);
  const hasNeg = negValues.length > 0;
  const negReserve = computeNegativeLeftReserve(negValues.map((d) => d.r.formatted), valFontPx, 18);
  const plotLeft = labelColW + negReserve;
  const maxPosW = posValues.length
    ? Math.max(40, ...posValues.map((d) => estimateTextWidth(d.r.formatted, valFontPx)))
    : 28;
  const hasBench = Number.isFinite(chart.benchmark);
  const top = hasBench ? 28 : 14;
  const bottom = 26;
  const scaleType = resolveScaleType(chart.x_scale ?? chart.scale, 'linear', `${chart.title}:x`);
  const isLog = scaleType === 'log';

  const allVals = hasBench ? [...vals, chart.benchmark] : vals;
  const scale = computeAxisScale(allVals, {
    scaleType,
    zeroBaseline: isLog ? false : chart.zero_baseline,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: 0.04,
    targetTicks: 5,
    label: `${chart.title}:x`,
  });

  const lastTickHalfW = isLog
    ? Math.ceil(estimateTextWidth(formatTickValue(scale.ticks.at(-1), xFmt), tickFontPx) / 2 + 8)
    : 0;
  const right = Math.max(54, Math.ceil(maxPosW + 18), lastTickHalfW);
  const { rowH } = adaptiveRowMetrics(data.length, hasWrapped, { compact: true });
  const height = Math.max(132, top + data.length * rowH + bottom);
  const plotW = Math.max(160, width - plotLeft - right);
  const x = (v) => plotLeft + plotW * scale.normalize(v);
  const stemBaseX = isLog ? plotLeft : (scale.min <= 0 && scale.max >= 0 ? x(0) : plotLeft);

  const gridSvg = renderVerticalGrid(
    scale.ticks,
    scale.ticks.map((v) => formatTickValue(v, xFmt)),
    { top, bottom, height, x, zeroAxis: hasNeg, labelBottomOffset: 8 },
  );
  const baseline = `<line x1="${coord(stemBaseX)}" y1="${coord(top - 4)}" x2="${coord(stemBaseX)}" y2="${coord(height - bottom)}" class="axis"/>`;
  const bottomAxis = `<line x1="${coord(plotLeft)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>`;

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
      lineTop: top - 4,
      labelY: top - 10,
      fontSize: tickFontPx,
    })
    : '';

  const rows = data.map((d, i) => {
    const v = d.r.value;
    const yMid = top + i * rowH + rowH / 2;
    const cx = x(v);
    const hi = d.highlight === true || chart.highlight === d.label;
    const dotCls = v < 0
      ? 'dot is-negative'
      : (hi ? (hasNeg ? 'dot is-strong' : 'dot is-highlight') : 'dot');
    const valX = v < 0 ? cx - 9 : cx + (hi ? 9 : 8);
    const valAnchor = v < 0 ? 'end' : 'start';
    const valCls = v < 0
      ? 'chart-value is-negative'
      : (hi ? (hasNeg ? 'chart-value is-strong' : 'chart-value is-accent') : 'chart-value');
    const focusAttr = (hi || v < 0) ? ' data-focus="true"' : '';
    return renderMultilineText(wrapped[i], labelColW - 10, yMid, { cls: 'chart-label', extraAttrs: focusAttr, lineHeight: 13, baselineOffset: 3.5 })
      + `<line x1="${coord(stemBaseX)}" y1="${coord(yMid)}" x2="${coord(cx)}" y2="${coord(yMid)}" class="dot-stem"/>`
      + `<circle cx="${coord(cx)}" cy="${coord(yMid)}" r="${hi ? 4.8 : 3.8}" class="${dotCls}"${metricAttrs(d.r)}/>`
      + `<text x="${coord(valX)}" y="${coord(yMid + 3.5)}" text-anchor="${valAnchor}" class="${valCls}">${esc(d.r.formatted)}</text>`;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, `${gridSvg}${bottomAxis}${benchSvg}${rows}${baseline}`);
}

function extractMultiSeriesLineGroups(chart, resolveDatum, yFmt) {
  const rawArr = Array.isArray(chart.data) ? chart.data : [];
  const hasNested = rawArr.some((d) => Array.isArray(d?.points) || Array.isArray(d?.values));
  if (hasNested) {
    return rawArr.map((s) => ({
      name: String(s.series ?? s.label ?? '系列'),
      highlight: s.highlight === true,
      points: (s.points ?? s.values ?? []).map((p) => ({ ...p, r: resolveDatum(p) })),
    }));
  }
  const hasSeriesKey = rawArr.some((d) => String(d?.series ?? d?.group ?? d?.category ?? '').trim());
  if (!hasSeriesKey) return null;

  const grouped = new Map();
  for (const d of rawArr) {
    const sName = String(d?.series ?? d?.group ?? d?.category ?? '默认').trim() || '默认';
    if (!grouped.has(sName)) grouped.set(sName, []);
    grouped.get(sName).push({ ...d, r: resolveDatum(d) });
  }
  if (grouped.size <= 1) return null;
  return [...grouped.entries()].map(([name, pts]) => ({
    name,
    highlight: pts.some((p) => p.highlight === true),
    points: pts,
  }));
}

function resolveMultiSeriesMarkColors(chart, seriesNames) {
  const useMineral = shouldUseMineralPalette(chart, seriesNames.length);
  const explicitHi = (chart.highlight_series && seriesNames.includes(chart.highlight_series))
    ? chart.highlight_series
    : (chart.highlight && seriesNames.includes(chart.highlight) ? chart.highlight : null);
  const hiSeries = useMineral ? explicitHi : (explicitHi ?? seriesNames[0]);
  const graySequence = [SWISS_PALETTE.inkDeep, SWISS_PALETTE.barContrast, SWISS_PALETTE.barNeutral];
  const colorMap = new Map();
  let idx = 0;
  for (const name of seriesNames) {
    if (name === hiSeries) {
      colorMap.set(name, SWISS_PALETTE.accent);
      continue;
    }
    if (useMineral) {
      colorMap.set(name, MINERAL_MARK_SEQUENCE[idx % MINERAL_MARK_SEQUENCE.length].hex);
    } else {
      colorMap.set(name, graySequence[Math.min(idx, graySequence.length - 1)]);
    }
    idx += 1;
  }
  return { colorMap, hiSeries, useMineral };
}

function renderMultiSeriesLineChart(chart, seriesGroups, yFmt, plainText) {
  if (!seriesGroups.length || seriesGroups.some((g) => !g.points.length || g.points.some((p) => typeof p.r.value !== 'number' || !Number.isFinite(p.r.value)))) {
    throw new Error(`Chart ${chart.title} contains non-numeric or empty multi-series line data.`);
  }
  const allRawVals = seriesGroups.flatMap((g) => g.points.map((p) => p.r.value));
  const minDigits = inferAlignedMinDigits(allRawVals, yFmt);
  const alignedSeries = seriesGroups.map((g) => ({
    ...g,
    points: g.points.map((d) => {
      if (d.r.metricId) return d;
      const itemFmt = {
        format: d.format ?? yFmt.format,
        input_scale: d.input_scale ?? yFmt.input_scale,
        unit: d.unit ?? yFmt.unit,
        digits: d.digits ?? yFmt.digits,
      };
      const aligned = formatChartNumber(d.r.value, itemFmt, { minDigits });
      return { ...d, r: { ...d.r, formatted: aligned.formatted } };
    }),
  }));

  const width = CHART_SVG_WIDTH;
  const tickFontPx = CHART_CRAFT_TOKENS.typographyPx.axisTick;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;

  const xLabels = [];
  for (const g of alignedSeries) {
    for (const p of g.points) {
      const k = String(p.label);
      if (!xLabels.includes(k)) xLabels.push(k);
    }
  }
  const xIdxMap = new Map(xLabels.map((lbl, idx) => [lbl, idx]));

  const allScaleVals = [...allRawVals];
  if (Number.isFinite(chart.benchmark)) allScaleVals.push(chart.benchmark);
  const yScaleType = resolveScaleType(chart.y_scale ?? chart.scale, 'linear', `${chart.title}:y`);
  const scale = computeAxisScale(allScaleVals, {
    scaleType: yScaleType,
    zeroBaseline: yScaleType === 'log' ? false : chart.zero_baseline,
    minOverride: chart.y_min ?? null,
    maxOverride: chart.y_max ?? null,
    padRatio: 0.14,
    targetTicks: 5,
    label: `${chart.title}:y`,
  });

  const tickLabels = scale.ticks.map((v) => formatTickValue(v, yFmt));
  const maxTickW = Math.max(32, ...tickLabels.map((t) => estimateTextWidth(t, tickFontPx)));
  const left = Math.max(46, Math.min(102, Math.ceil(maxTickW + 14)));
  const maxTerminalValW = Math.max(32, ...alignedSeries.map((g) => estimateTextWidth(g.points.at(-1).r.formatted, valFontPx)));
  const right = Math.max(46, Math.min(96, Math.ceil(maxTerminalValW + 16)));

  const seriesNames = alignedSeries.map((g) => g.name);
  const { colorMap, hiSeries } = resolveMultiSeriesMarkColors(chart, seriesNames);
  const legend = renderWrappingLegend(
    seriesNames.map((name) => {
      const c = colorMap.get(name);
      return { label: name, kind: 'line', cls: 'line', stroke: c, dotFill: c };
    }),
    { xStart: left, xEnd: width - 16, yStart: 14, compact: true },
  );

  const top = legend.bottomY + (chart.y_label ? 20 : 8);
  const bottom = 36;
  const height = Math.max(276, top + 206 + bottom);
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const x = (i) => left + plotW * (xLabels.length <= 1 ? 0.5 : i / (xLabels.length - 1));
  const y = (v) => top + plotH * (1 - scale.normalize(v));

  const gridSvg = renderHorizontalGrid(scale.ticks, tickLabels, { left, right, width, y, tickGap: 7, baselineOffset: 3.5 });
  const yTitleSvg = chart.y_label
    ? `<text x="${coord(left)}" y="${coord(top - 10)}" text-anchor="start" class="axis-title">${esc(chart.y_label)}</text>`
    : '';

  let benchSvg = '';
  if (Number.isFinite(chart.benchmark)) {
    const by = y(chart.benchmark);
    const bLabel = chart.benchmark_label != null
      ? String(chart.benchmark_label)
      : `基准 ${formatTickValue(chart.benchmark, yFmt)}`;
    benchSvg = `<line x1="${coord(left)}" y1="${coord(by)}" x2="${coord(width - right)}" y2="${coord(by)}" class="benchmark"/>`
      + `<text x="${coord(left + 6)}" y="${coord(Math.max(top + 10, by - 5))}" text-anchor="start" class="benchmark-label">${esc(bLabel)}</text>`;
  }

  // Draw non-highlighted series first, highlighted series on top
  const orderedSeries = [...alignedSeries].sort((a, b) => {
    const ha = a.name === hiSeries || a.highlight ? 1 : 0;
    const hb = b.name === hiSeries || b.highlight ? 1 : 0;
    return ha - hb;
  });

  const terminalTargets = orderedSeries.map((g, idx) => {
    const lastPt = g.points.at(-1);
    const xi = xIdxMap.get(String(lastPt.label)) ?? (xLabels.length - 1);
    return { idx, g, lastPt, px: x(xi), desiredY: y(lastPt.r.value) };
  });
  const nudgedTerminals = nudgeVerticalPositions(terminalTargets, {
    minGap: 14,
    topBound: top + 6,
    bottomBound: height - bottom - 6,
  });

  const seriesSvg = orderedSeries.map((g, idx) => {
    const stroke = colorMap.get(g.name);
    const isHi = g.name === hiSeries || g.highlight;
    const strokeW = isHi ? 2.2 : 1.75;
    const coords = g.points.map((p) => {
      const xi = xIdxMap.get(String(p.label)) ?? 0;
      return { p, px: x(xi), py: y(p.r.value) };
    });
    const polyPts = coords.map((c) => `${coord(c.px)},${coord(c.py)}`).join(' ');
    const dots = coords.map((c, ci) => {
      const show = isHi || ci === 0 || ci === coords.length - 1 || coords.length <= 8;
      if (!show) return '';
      const r = (isHi && ci === coords.length - 1) ? 3.8 : 2.8;
      return `<circle cx="${coord(c.px)}" cy="${coord(c.py)}" r="${r}" class="line-dot" style="fill:${stroke};stroke:${SWISS_PALETTE.surface};stroke-width:1.3"${metricAttrs(c.p.r)}><title>${esc(g.name)} · ${esc(c.p.label)}: ${esc(c.p.r.formatted)}</title></circle>`;
    }).join('');
    const term = nudgedTerminals[idx];
    const termVal = `<text x="${coord(term.px + 7)}" y="${coord(term.y + 3.5)}" text-anchor="start" class="chart-value" style="fill:${isHi ? stroke : SWISS_PALETTE.inkSecondary};${isHi ? 'font-weight:650' : 'font-weight:500'}">${esc(term.lastPt.r.formatted)}</text>`;
    return `<polyline points="${polyPts}" class="line" style="stroke:${stroke};stroke-width:${strokeW}"/>${dots}${termVal}`;
  }).join('');

  const maxXLabelW = Math.max(20, ...xLabels.map((lbl) => estimateTextWidth(lbl, tickFontPx)));
  const maxVisibleX = Math.max(2, Math.floor(plotW / (maxXLabelW + 12)));
  const stepX = Math.max(1, Math.ceil(xLabels.length / maxVisibleX));
  const xLabelsSvg = xLabels.map((lbl, i) => {
    const isLast = i === xLabels.length - 1;
    const show = i === 0 || isLast || (i % stepX === 0 && (xLabels.length - 1 - i) >= Math.ceil(stepX * 0.55));
    if (!show) return '';
    return `<text x="${coord(x(i))}" y="${coord(height - 14)}" text-anchor="middle" class="axis-label">${esc(lbl)}</text>`;
  }).join('');
  const xAxisLine = `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>`;

  return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${gridSvg}${yTitleSvg}${benchSvg}${xAxisLine}${seriesSvg}${xLabelsSvg}`);
}

function renderLineChart(chart, resolveDatum, plainText) {
  const yFmt = formatAxisFmt(chart);
  const multiSeriesGroups = extractMultiSeriesLineGroups(chart, resolveDatum, yFmt);
  if (multiSeriesGroups) {
    return renderMultiSeriesLineChart(chart, multiSeriesGroups, yFmt, plainText);
  }
  const rawData = chart.data.map((d) => ({ ...d, r: resolveDatum(d) }));
  if (!rawData.length || rawData.some((d) => typeof d.r.value !== 'number' || !Number.isFinite(d.r.value))) {
    throw new Error(`Chart ${chart.title} contains non-numeric or empty line data.`);
  }
  const rawVals = rawData.map((d) => d.r.value);
  const minDigits = inferAlignedMinDigits(rawVals, yFmt);
  const data = rawData.map((d) => {
    if (d.r.metricId) return d;
    const itemFmt = {
      format: d.format ?? yFmt.format,
      input_scale: d.input_scale ?? yFmt.input_scale,
      unit: d.unit ?? yFmt.unit,
      digits: d.digits ?? yFmt.digits,
    };
    const aligned = formatChartNumber(d.r.value, itemFmt, { minDigits });
    return { ...d, r: { ...d.r, formatted: aligned.formatted } };
  });

  const width = CHART_SVG_WIDTH;
  const tickFontPx = CHART_CRAFT_TOKENS.typographyPx.axisTick;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;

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

  const callouts = [
    ...normalizeChartCallouts(chart),
    ...data.filter((d) => typeof d.annotation === 'string' && d.annotation.trim()).map((d) => ({
      target: d.label,
      text: d.annotation.trim(),
    })),
  ];
  const hasCallout = callouts.length > 0;

  const allVals = [...rawVals];
  if (hasBand) {
    for (const b of bandPoints) allVals.push(b.low, b.high);
  }
  if (Number.isFinite(chart.benchmark)) allVals.push(chart.benchmark);

  const yScaleType = resolveScaleType(chart.y_scale ?? chart.scale, 'linear', `${chart.title}:y`);
  const scale = computeAxisScale(allVals, {
    scaleType: yScaleType,
    zeroBaseline: yScaleType === 'log' ? false : chart.zero_baseline,
    minOverride: chart.y_min ?? null,
    maxOverride: chart.y_max ?? null,
    padRatio: hasCallout ? 0.28 : 0.12,
    targetTicks: 5,
    label: `${chart.title}:y`,
  });

  const tickLabels = scale.ticks.map((v) => formatTickValue(v, yFmt));
  const maxTickW = Math.max(32, ...tickLabels.map((t) => estimateTextWidth(t, tickFontPx)));
  const left = Math.max(46, Math.min(102, Math.ceil(maxTickW + 14)));
  const lastValW = estimateTextWidth(data.at(-1).r.formatted, valFontPx);
  const right = Math.max(44, Math.min(92, Math.ceil(lastValW + 14)));
  const hasEvents = Array.isArray(chart.events) && chart.events.length > 0;
  const hasShaded = (Array.isArray(chart.shaded_periods) && chart.shaded_periods.length > 0)
    || (Array.isArray(chart.partial_periods) && chart.partial_periods.length > 0);
  const top = (chart.y_label || hasEvents || hasShaded ? 38 : 22) + (hasCallout ? 18 : 0);
  const bottom = 36;
  const height = hasCallout ? 286 : 264;

  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const x = (i) => left + plotW * (data.length <= 1 ? 0.5 : i / (data.length - 1));
  const y = (v) => top + plotH * (1 - scale.normalize(v));

  const periods = chart.shaded_periods ?? chart.partial_periods ?? [];
  const labelToIdx = new Map(data.map((d, i) => [String(d.label), i]));
  const avoidBoxes = [];
  const shadedSvg = periods.map((p) => {
    const startIdx = typeof p === 'string' ? labelToIdx.get(p) : labelToIdx.get(String(p.start ?? p.label));
    const endIdx = typeof p === 'string' ? startIdx : labelToIdx.get(String(p.end ?? p.start ?? p.label));
    if (startIdx == null || endIdx == null) return '';
    const stepW = data.length > 1 ? plotW / (data.length - 1) : 40;
    const x1 = Math.max(left, x(Math.min(startIdx, endIdx)) - stepW * 0.25);
    const x2 = Math.min(width - right, x(Math.max(startIdx, endIdx)) + stepW * 0.15);
    const cx = (x1 + x2) / 2;
    let cap = '';
    if (typeof p === 'object' && p.label) {
      const capY = top - 8;
      avoidBoxes.push(makeTextBox(cx, capY, p.label, { anchor: 'middle', fontSize: tickFontPx, height: 12 }));
      cap = `<text x="${coord(cx)}" y="${coord(capY)}" text-anchor="middle" class="benchmark-label">${esc(p.label)}</text>`;
    }
    return `<rect x="${coord(x1)}" y="${coord(top)}" width="${coord(Math.max(6, x2 - x1))}" height="${coord(plotH)}" class="shaded-period"/>${cap}`;
  }).join('');

  const gridSvg = renderHorizontalGrid(scale.ticks, tickLabels, { left, right, width, y, tickGap: 7, baselineOffset: 3.5 });

  const yTitleY = (hasEvents || hasShaded || hasCallout) ? Math.max(12, top - 22) : Math.max(12, top - 12);
  const yTitleSvg = chart.y_label
    ? `<text x="${coord(left)}" y="${coord(yTitleY)}" text-anchor="start" class="axis-title">${esc(chart.y_label)}</text>`
    : '';
  if (chart.y_label) {
    avoidBoxes.push(makeTextBox(left, yTitleY, chart.y_label, { anchor: 'start', fontSize: CHART_CRAFT_TOKENS.typographyPx.callout, height: 13 }));
  }

  const eventIdxSet = new Set();
  const eventsSvg = (chart.events ?? []).map((ev) => {
    const idx = labelToIdx.get(String(ev.label ?? ev.x_label));
    if (idx == null) return '';
    eventIdxSet.add(idx);
    const ex = x(idx);
    const evText = String(ev.text ?? ev.label ?? '');
    const evW = estimateTextWidth(evText, tickFontPx);
    const anchor = ex + evW / 2 > width - right - 4 ? 'end' : (ex - evW / 2 < left + 4 ? 'start' : 'middle');
    const tx = anchor === 'end' ? ex - 5 : (anchor === 'start' ? ex + 5 : ex);
    const evY = top - 7;
    avoidBoxes.push(makeTextBox(tx, evY, evText, { anchor, fontSize: tickFontPx, height: 12 }));
    return `<line x1="${coord(ex)}" y1="${coord(top)}" x2="${coord(ex)}" y2="${coord(height - bottom)}" class="benchmark is-event"/>`
      + `<text x="${coord(tx)}" y="${coord(evY)}" text-anchor="${anchor}" class="benchmark-label is-event">${esc(evText)}</text>`;
  }).join('');

  let bandSvg = '';
  if (hasBand) {
    const upper = data.map((_, i) => `${coord(x(i))},${coord(y(bandPoints[i].high))}`);
    const lower = data.map((_, i) => `${coord(x(i))},${coord(y(bandPoints[i].low))}`).reverse();
    bandSvg = `<polygon points="${[...upper, ...lower].join(' ')}" class="confidence-band"/>`;
  }

  let areaSvg = '';
  if (chart.area === true && data.length >= 2) {
    const baseVal = (yScaleType === 'log' || chart.zero_baseline === false) ? scale.min : clampZero(scale);
    const baseY = y(baseVal);
    const topPts = data.map((d, i) => `${coord(x(i))},${coord(y(d.r.value))}`);
    const polyArea = [...topPts, `${coord(x(data.length - 1))},${coord(baseY)}`, `${coord(x(0))},${coord(baseY)}`].join(' ');
    areaSvg = `<polygon points="${polyArea}" class="area-fill"/>`;
  }

  const lineCoords = data.map((d, i) => ({ x: x(i), y: y(d.r.value) }));
  const polyPts = lineCoords.map((pt) => `${coord(pt.x)},${coord(pt.y)}`).join(' ');

  const countPolylineHits = (box, pad = 2) => {
    let hits = 0;
    for (let s = 0; s < lineCoords.length - 1; s += 1) {
      if (segmentIntersectsBox(lineCoords[s].x, lineCoords[s].y, lineCoords[s + 1].x, lineCoords[s + 1].y, box, pad)) {
        hits += 1;
      }
    }
    return hits;
  };

  const labelCandidates = [];
  data.forEach((d, i) => {
    const hi = d.highlight === true || chart.highlight === d.label;
    const show = hi || i === 0 || i === data.length - 1 || Boolean(d.annotation);
    if (show) {
      const px = lineCoords[i].x;
      const py = lineCoords[i].y;
      const isLast = i === data.length - 1;
      const isFirst = i === 0;
      const onEventLine = eventIdxSet.has(i) && !isLast;
      let anchor = isLast ? 'start' : (isFirst ? 'start' : 'middle');
      let lx = isLast ? px + 7 : px;
      let ly = isLast ? py + 3.5 : Math.max(top + 12, py - 10);
      if (onEventLine) {
        const lblW = estimateTextWidth(d.r.formatted, valFontPx);
        const fitsRight = px + 7 + lblW <= width - right - 4;
        anchor = fitsRight ? 'start' : 'end';
        lx = fitsRight ? px + 7 : px - 7;
        ly = Math.max(top + 12, py - 9);
      } else if (isFirst && lineCoords.length >= 2) {
        // Avoid slicing the start-point label when the initial segment shoots steeply up or down
        const startCands = [
          { lx: px, ly: Math.max(top + 12, py - 10), anchor: 'start', bias: 0 },
          { lx: px + 11, ly: Math.min(height - bottom - 3, py - 2), anchor: 'start', bias: 1 },
          { lx: px + 22, ly: Math.min(height - bottom - 3, py - 2), anchor: 'start', bias: 2 },
          { lx: px, ly: Math.min(height - bottom - 5, py + 16), anchor: 'start', bias: 3 },
          { lx: px, ly: Math.max(top + 12, py - 22), anchor: 'start', bias: 4 },
        ];
        let best = startCands[0];
        let bestScore = Infinity;
        for (const c of startCands) {
          const box = makeTextBox(c.lx, c.ly, d.r.formatted, { anchor: c.anchor, fontSize: valFontPx, height: 13 });
          let score = c.bias + countPolylineHits(box, 2) * 100;
          if (box.y1 < top - 4 || box.y2 > height - bottom + 1 || box.x2 > width - right) score += 40;
          if (score < bestScore) {
            bestScore = score;
            best = c;
          }
        }
        lx = best.lx;
        ly = best.ly;
        anchor = best.anchor;
      }
      labelCandidates.push({ i, d, hi, px, py, lx, ly, anchor, isLast });
    }
  });
  for (let a = 1; a < labelCandidates.length; a += 1) {
    const prev = labelCandidates[a - 1];
    const curr = labelCandidates[a];
    if (!curr.isLast && Math.abs(curr.lx - prev.lx) < 52 && Math.abs(curr.ly - prev.ly) < 14) {
      curr.ly = curr.py + 18 <= height - bottom - 6 ? curr.py + 18 : Math.max(top + 12, prev.ly - 15);
    }
  }
  const labelByIdx = new Map(labelCandidates.map((c) => [c.i, c]));
  const pointLabelBoxes = labelCandidates.map((lc) => (
    makeTextBox(lc.lx, lc.ly, lc.d.r.formatted, { anchor: lc.anchor, fontSize: valFontPx, height: 13 })
  ));
  for (const b of pointLabelBoxes) {
    avoidBoxes.push(b);
  }

  let benchSvg = '';
  if (Number.isFinite(chart.benchmark)) {
    const by = y(chart.benchmark);
    const bLabel = chart.benchmark_label != null
      ? String(chart.benchmark_label)
      : `基准 ${formatTickValue(chart.benchmark, yFmt)}`;
    const benchCands = [
      { lx: width - right - 4, ly: by - 5, anchor: 'end', bias: 0 },
      { lx: width - right - 4, ly: by + 13, anchor: 'end', bias: 1 },
      { lx: left + 6, ly: by - 5, anchor: 'start', bias: 2 },
      { lx: left + 6, ly: by + 13, anchor: 'start', bias: 3 },
    ];
    let bestBench = benchCands[0];
    let bestBenchScore = Infinity;
    for (const c of benchCands) {
      const box = makeTextBox(c.lx, c.ly, bLabel, { anchor: c.anchor, fontSize: tickFontPx, height: 12 });
      let score = c.bias + countPolylineHits(box, 3) * 100;
      for (const lb of avoidBoxes) {
        if (boxesOverlap(box, lb, 3)) score += 80;
      }
      for (const pt of lineCoords) {
        if (pt.x >= box.x1 - 5 && pt.x <= box.x2 + 5 && pt.y >= box.y1 - 5 && pt.y <= box.y2 + 5) score += 50;
      }
      if (box.y1 < top - 2 || box.y2 > height - bottom - 2) score += 60;
      if (score < bestBenchScore) {
        bestBenchScore = score;
        bestBench = c;
      }
    }
    avoidBoxes.push(makeTextBox(bestBench.lx, bestBench.ly, bLabel, { anchor: bestBench.anchor, fontSize: tickFontPx, height: 12 }));
    benchSvg = `<line x1="${coord(left)}" y1="${coord(by)}" x2="${coord(width - right)}" y2="${coord(by)}" class="benchmark"/>`
      + `<text x="${coord(bestBench.lx)}" y="${coord(bestBench.ly)}" text-anchor="${bestBench.anchor}" class="benchmark-label">${esc(bLabel)}</text>`;
  }

  const dotsSvg = data.map((d, i) => {
    const hi = d.highlight === true || chart.highlight === d.label;
    const px = x(i);
    const py = y(d.r.value);
    const showDot = hi || i === 0 || i === data.length - 1 || data.length <= 12;
    const lc = labelByIdx.get(i);
    const dotPart = showDot
      ? `<circle cx="${coord(px)}" cy="${coord(py)}" r="${hi ? 4.2 : 2.8}" class="line-dot${hi ? ' is-highlight' : ''}"${metricAttrs(d.r)}><title>${esc(d.label)}: ${esc(d.r.formatted)}</title></circle>`
      : '';
    const txtPart = lc
      ? `<text x="${coord(lc.lx)}" y="${coord(lc.ly)}" text-anchor="${lc.anchor}" class="chart-value${hi ? ' is-accent' : ''}">${esc(d.r.formatted)}</text>`
      : '';
    return dotPart + txtPart;
  }).join('');

  // Render open-whitespace editorial callouts with vertical pointer hairlines strictly above numeric point labels
  const calloutParts = [];
  for (const c of callouts) {
    const idx = labelToIdx.get(String(c.target ?? ''));
    const targetIdx = idx ?? data.findIndex((d) => d.highlight === true || chart.highlight === d.label);
    const resolvedIdx = targetIdx >= 0 ? targetIdx : data.length - 1;
    const px = x(resolvedIdx);
    const py = y(data[resolvedIdx].r.value);
    const lc = labelByIdx.get(resolvedIdx);
    const tipY = (lc && lc.ly < py) ? lc.ly - 13 : py - 8;
    const placed = renderVerticalEditorialCallout({
      targetX: px,
      tipY,
      text: c.text,
      subtext: c.subtext ?? null,
      accent: true,
      bounds: { left: left + 4, right: width - right, top: (chart.y_label ? yTitleY + 4 : 8), bottom: height - bottom - 4 },
      avoidBoxes,
    });
    avoidBoxes.push(placed.box);
    calloutParts.push(placed.svg);
  }

  const maxXLabelW = Math.max(20, ...data.map((d) => estimateTextWidth(d.label, tickFontPx)));
  const maxVisibleX = Math.max(2, Math.floor(plotW / (maxXLabelW + 12)));
  const stepX = Math.max(1, Math.ceil(data.length / maxVisibleX));
  const xLabelsSvg = data.map((d, i) => {
    const isLast = i === data.length - 1;
    const show = i === 0 || isLast || (i % stepX === 0 && (data.length - 1 - i) >= Math.ceil(stepX * 0.55));
    if (!show) return '';
    return `<text x="${coord(x(i))}" y="${coord(height - 14)}" text-anchor="middle" class="axis-label">${esc(d.label)}</text>`;
  }).join('');

  const xAxisLine = `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>`;

  return wrapChartSvg(width, height, chart, plainText, `${shadedSvg}${gridSvg}${yTitleSvg}${benchSvg}${eventsSvg}${bandSvg}${areaSvg}${xAxisLine}<polyline points="${polyPts}" class="line"/>${dotsSvg}${calloutParts.join('')}${xLabelsSvg}`);
}

function renderScatterChart(chart, _resolveDatum, plainText) {
  const xFmt = formatAxisFmt(chart, 'x');
  const yFmt = formatAxisFmt(chart, 'y');
  const data = chart.data.map((d) => ({
    ...d,
    _series: String(d.series ?? d.group ?? d.category ?? '').trim(),
    x: formatChartNumber(Number(d.x), xFmt),
    y: formatChartNumber(Number(d.y), yFmt),
  }));
  if (!data.length) throw new Error(`Chart ${chart.title} contains empty scatter data.`);

  const seriesNames = [...new Set(data.map((d) => d._series).filter(Boolean))];
  const isMultiGroup = seriesNames.length >= 2;
  const groupColors = isMultiGroup ? resolveMultiSeriesMarkColors(chart, seriesNames) : null;

  const callouts = normalizeChartCallouts(chart);
  const hasCallout = callouts.length > 0;
  const width = CHART_SVG_WIDTH;
  const xs = data.map((d) => d.x.value);
  const ys = data.map((d) => d.y.value);

  // Pre-calculate legend placement when multiple scatter groups are present
  const preLegend = isMultiGroup
    ? renderWrappingLegend(
      seriesNames.map((name) => ({ label: name, kind: 'circle', cls: 'dot', fill: groupColors.colorMap.get(name) })),
      { xStart: 56, xEnd: width - 28, yStart: 14, swatch: 'circle', compact: true },
    )
    : null;
  const legendExtraH = preLegend ? Math.max(0, preLegend.bottomY - 6) : 0;
  const height = (hasCallout ? 336 : 322) + legendExtraH;
  const baseTop = (chart.y_label ? 36 : 24) + (hasCallout ? 16 : 0) + legendExtraH;

  const plane = setupCartesianXYPlane(chart, xs, ys, {
    xFmt,
    yFmt,
    xBench: Number.isFinite(chart.x_benchmark) ? chart.x_benchmark : null,
    yBench: Number.isFinite(chart.y_benchmark) ? chart.y_benchmark : null,
    width,
    height,
    padRatio: hasCallout ? 0.16 : 0.12,
    top: baseTop,
    right: 28,
    minLeft: 56,
    yTitleY: hasCallout ? (14 + legendExtraH) : (preLegend ? preLegend.bottomY + 11 : null),
    tickFontSize: CHART_CRAFT_TOKENS.typographyPx.axisTick,
    compact: true,
  });
  const { xScale, yScale, left, right, top, bottom, plotW, plotH, x, y, yGrid, xTicksSvg, benchSvg, yTitle, xTitle, xAxis } = plane;
  const legendSvg = isMultiGroup
    ? renderWrappingLegend(
      seriesNames.map((name) => ({ label: name, kind: 'circle', cls: 'dot', fill: groupColors.colorMap.get(name) })),
      { xStart: left, xEnd: width - right, yStart: 14, swatch: 'circle', compact: true },
    ).svg
    : '';

  let trendSvg = '';
  const avoidLines = [];
  if (chart.trendline) {
    const plotXs = xs.map((v) => xScale.toPlot(v));
    const plotYs = ys.map((v) => yScale.toPlot(v));
    const fit = olsTrend(plotXs, plotYs);
    if (fit) {
      const rawX1 = Math.min(...plotXs);
      const rawX2 = Math.max(...plotXs);
      const clipped = clipSegmentToViewport(
        rawX1,
        fit.intercept + fit.slope * rawX1,
        rawX2,
        fit.intercept + fit.slope * rawX2,
        { xMin: xScale.plotMin, xMax: xScale.plotMax, yMin: yScale.plotMin, yMax: yScale.plotMax },
      );
      if (clipped) {
        const xSpanPlot = xScale.plotMax - xScale.plotMin || 1;
        const ySpanPlot = yScale.plotMax - yScale.plotMin || 1;
        const sx1 = left + (plotW * (clipped.x1 - xScale.plotMin)) / xSpanPlot;
        const sy1 = top + plotH * (1 - (clipped.y1 - yScale.plotMin) / ySpanPlot);
        const sx2 = left + (plotW * (clipped.x2 - xScale.plotMin)) / xSpanPlot;
        const sy2 = top + plotH * (1 - (clipped.y2 - yScale.plotMin) / ySpanPlot);
        avoidLines.push({ x1: sx1, y1: sy1, x2: sx2, y2: sy2 });
        trendSvg = `<line x1="${coord(sx1)}" y1="${coord(sy1)}" x2="${coord(sx2)}" y2="${coord(sy2)}" class="trendline"/>`;
      }
    }
  }
  if (Number.isFinite(chart.x_benchmark)) {
    const bx = x(chart.x_benchmark);
    avoidLines.push({ x1: bx, y1: top, x2: bx, y2: height - bottom });
  }
  if (Number.isFinite(chart.y_benchmark)) {
    const by = y(chart.y_benchmark);
    avoidLines.push({ x1: left, y1: by, x2: width - right, y2: by });
  }

  const obstacles = data.map((d) => {
    const cx = x(d.x.value);
    const cy = y(d.y.value);
    const rad = (d.highlight === true || chart.highlight === d.label) ? 5.6 : 4.4;
    return { x1: cx - rad, y1: cy - rad, x2: cx + rad, y2: cy + rad };
  });
  if (Number.isFinite(chart.x_benchmark) && chart.x_benchmark_label) {
    const bx = x(chart.x_benchmark);
    const bw = estimateTextWidth(chart.x_benchmark_label, CHART_CRAFT_TOKENS.typographyPx.axisTick);
    obstacles.push({ x1: bx - bw - 8, y1: top, x2: bx + bw + 8, y2: top + 16 });
  }
  if (Number.isFinite(chart.y_benchmark) && chart.y_benchmark_label) {
    const by = y(chart.y_benchmark);
    const bw = estimateTextWidth(chart.y_benchmark_label, CHART_CRAFT_TOKENS.typographyPx.axisTick);
    obstacles.push({ x1: width - right - bw - 8, y1: by - 16, x2: width - right, y2: by + 16 });
  }

  const labelTargets = [];
  data.forEach((d, i) => {
    const hi = d.highlight === true || chart.highlight === d.label;
    if (hi || data.length <= 8) {
      labelTargets.push({
        cx: x(d.x.value),
        cy: y(d.y.value),
        r: hi ? 5.6 : 4.4,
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
  }, { fontSize: CHART_CRAFT_TOKENS.typographyPx.valueLabel, avoidLines });

  const dotsSvg = data.map((d) => {
    const hi = d.highlight === true || chart.highlight === d.label || (isMultiGroup && d._series === groupColors.hiSeries);
    if (isMultiGroup) {
      const fill = groupColors.colorMap.get(d._series) ?? SWISS_PALETTE.barContrast;
      const titlePrefix = d._series ? `${esc(d._series)} · ` : '';
      return `<circle cx="${coord(x(d.x.value))}" cy="${coord(y(d.y.value))}" r="${hi ? 5.2 : 4.4}" class="dot${hi ? ' is-highlight' : ''}" style="fill:${fill}" fill-opacity="${hi ? '0.92' : '0.82'}"><title>${titlePrefix}${esc(d.label)}: ${esc(d.x.formatted)}, ${esc(d.y.formatted)}</title></circle>`;
    }
    return `<circle cx="${coord(x(d.x.value))}" cy="${coord(y(d.y.value))}" r="${hi ? 5.2 : 4.2}" class="dot${hi ? ' is-highlight' : ''}"${hi ? '' : ' fill-opacity="0.74"'}><title>${esc(d.label)}: ${esc(d.x.formatted)}, ${esc(d.y.formatted)}</title></circle>`;
  }).join('');

  const avoidBoxes = [...obstacles, ...placedLabels.map((p) => p.box)];
  const labelsSvg = placedLabels.map((p) => {
    let leader = '';
    if (p.needsLeader) {
      const edgeX = Math.max(p.box.x1, Math.min(p.box.x2, p.cx));
      const edgeY = Math.max(p.box.y1, Math.min(p.box.y2, p.cy));
      const dx = edgeX - p.cx;
      const dy = edgeY - p.cy;
      const len = Math.hypot(dx, dy) || 1;
      const startX = p.cx + (dx / len) * (p.r + 2);
      const startY = p.cy + (dy / len) * (p.r + 2);
      leader = `<line x1="${coord(startX)}" y1="${coord(startY)}" x2="${coord(edgeX)}" y2="${coord(edgeY)}" class="leader-line"/>`;
    }
    return `${leader}<text x="${coord(p.lx)}" y="${coord(p.ly)}" text-anchor="${p.anchor}" class="${p.hi ? 'chart-value is-accent' : 'chart-label chart-label-overlay'}">${esc(p.text)}</text>`;
  }).join('');

  const calloutParts = [];
  for (const c of callouts) {
    const targetPt = data.find((d) => d.label === c.target)
      ?? data.find((d) => d.highlight === true || chart.highlight === d.label)
      ?? data[0];
    if (!targetPt) continue;
    const tcx = x(targetPt.x.value);
    const tcy = y(targetPt.y.value);
    const ptLabel = placedLabels.find((p) => p.text === targetPt.label);
    const tipY = ptLabel && ptLabel.box.y1 < tcy ? ptLabel.box.y1 - 4 : tcy - 8;
    const placed = renderVerticalEditorialCallout({
      targetX: tcx,
      tipY,
      text: c.text,
      subtext: c.subtext ?? null,
      accent: true,
      bounds: { left: left + 4, right: width - right, top: (chart.y_label ? 20 : 8) + legendExtraH, bottom: height - bottom - 4 },
      avoidBoxes,
    });
    avoidBoxes.push(placed.box);
    calloutParts.push(placed.svg);
  }

  return wrapChartSvg(width, height, chart, plainText, `${legendSvg}${yGrid}${xAxis}${xTicksSvg}${benchSvg}${trendSvg}${dotsSvg}${labelsSvg}${calloutParts.join('')}${yTitle}${xTitle}`);
}

function renderDumbbellChart(chart, resolveDatum, plainText) {
  const xFmt = formatAxisFmt(chart);
  const rawData = chart.data.map((d) => ({ ...d, start: resolveDatum(d, 'start'), end: resolveDatum(d, 'end') }));
  if (!rawData.length || rawData.some((d) => !Number.isFinite(d.start.value) || !Number.isFinite(d.end.value))) {
    throw new Error(`Chart ${chart.title} contains non-numeric or empty dumbbell data.`);
  }
  const vals = rawData.flatMap((d) => [d.start.value, d.end.value]);
  const minDigits = inferAlignedMinDigits(vals, xFmt);
  const data = rawData.map((d) => {
    const itemFmt = {
      format: d.format ?? xFmt.format,
      input_scale: d.input_scale ?? xFmt.input_scale,
      unit: d.unit ?? xFmt.unit,
      digits: d.digits ?? xFmt.digits,
    };
    const startFmt = d.start.metricId ? d.start.formatted : formatChartNumber(d.start.value, itemFmt, { minDigits }).formatted;
    const endFmt = d.end.metricId ? d.end.formatted : formatChartNumber(d.end.value, itemFmt, { minDigits }).formatted;
    const deltaFmt = formatChartNumber(d.end.value - d.start.value, itemFmt, { signed: true, minDigits }).formatted;
    return {
      ...d,
      start: { ...d.start, formatted: startFmt },
      end: { ...d.end, formatted: endFmt },
      deltaFmt,
    };
  });

  const width = CHART_SVG_WIDTH;
  const catFontPx = CHART_CRAFT_TOKENS.typographyPx.categoryLabel;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
  const { left, wrapped, hasWrapped } = computeLeftMargin(data.map((d) => d.label), 152, 72, 174, catFontPx);

  const rightTexts = data.map((d) => `${d.end.formatted} (${d.deltaFmt})`);
  const maxRightW = Math.max(76, ...rightTexts.map((t) => estimateTextWidth(t, valFontPx)));
  const right = Math.max(94, Math.min(164, Math.ceil(maxRightW + 20)));

  const hasNegDelta = data.some((d) => d.end.value < d.start.value);
  const startLabel = chart.start_label ?? '起点';
  const endLabel = chart.end_label ?? '终点';
  const legend = renderWrappingLegend([
    { label: startLabel, cls: 'dot start', kind: 'circle' },
    { label: endLabel, cls: hasNegDelta ? 'dot is-strong' : 'dot is-highlight', kind: 'circle' },
  ], { xStart: left, xEnd: width - 16, yStart: 14, swatch: 'circle', compact: true });

  const top = legend.bottomY + 4;
  const bottom = 28;
  const { rowH: baseRowH } = adaptiveRowMetrics(data.length, hasWrapped, { compact: true });
  const rowH = Math.max(baseRowH, hasWrapped ? 34 : 28);
  const height = Math.max(152, top + data.length * rowH + bottom);

  const scale = computeAxisScale(vals, {
    zeroBaseline: chart.zero_baseline,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: 0.1,
    label: `${chart.title}:x`,
  });
  const plotW = Math.max(160, width - left - right);
  const x = (v) => left + (plotW * (v - scale.min)) / (scale.max - scale.min || 1);

  const gridSvg = renderVerticalGrid(
    scale.ticks,
    scale.ticks.map((v) => formatTickValue(v, xFmt)),
    { top, bottom, height, x, labelBottomOffset: 8 },
  );

  const rows = data.map((d, i) => {
    const yMid = top + i * rowH + rowH / 2;
    const x1 = x(d.start.value);
    const x2 = x(d.end.value);
    const diff = d.end.value - d.start.value;
    const lineCls = diff > 0 ? 'dumbbell-line is-positive' : (diff < 0 ? 'dumbbell-line is-negative' : 'dumbbell-line');
    const hi = d.highlight === true || chart.highlight === d.label;
    const endDotCls = diff < 0 ? 'dot is-negative' : (hi && !hasNegDelta ? 'dot is-highlight' : 'dot is-strong');
    const textX = Math.max(x1, x2) + 9;
    const deltaCls = diff < 0 ? 'chart-value is-negative' : (hi ? (hasNegDelta ? 'chart-value is-strong' : 'chart-value is-accent') : 'chart-value');
    const focusAttr = (hi || diff < 0) ? ' data-focus="true"' : '';
    return renderMultilineText(wrapped[i], left - 10, yMid, { cls: 'chart-label', extraAttrs: focusAttr, lineHeight: 13, baselineOffset: 3.5 })
      + `<line x1="${coord(x1)}" y1="${coord(yMid)}" x2="${coord(x2)}" y2="${coord(yMid)}" class="${lineCls}"/>`
      + `<circle cx="${coord(x1)}" cy="${coord(yMid)}" r="4.2" class="dot start"${metricAttrs(d.start)}><title>${esc(d.label)} ${esc(startLabel)}: ${esc(d.start.formatted)}</title></circle>`
      + `<circle cx="${coord(x2)}" cy="${coord(yMid)}" r="${hi ? 5.2 : 4.5}" class="${endDotCls}"${metricAttrs(d.end)}><title>${esc(d.label)} ${esc(endLabel)}: ${esc(d.end.formatted)}</title></circle>`
      + `<text x="${coord(textX)}" y="${coord(yMid + 3.5)}" text-anchor="start" class="${deltaCls}">${esc(rightTexts[i])}</text>`;
  }).join('');

  const baseAxis = `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>`;
  return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${gridSvg}${baseAxis}${rows}`);
}

function renderSlopeChart(chart, resolveDatum, plainText) {
  const fmt = formatAxisFmt(chart);
  const rawData = chart.data.map((d) => ({ ...d, start: resolveDatum(d, 'start'), end: resolveDatum(d, 'end') }));
  if (!rawData.length || rawData.some((d) => !Number.isFinite(d.start.value) || !Number.isFinite(d.end.value))) {
    throw new Error(`Chart ${chart.title} contains non-numeric or empty slope data.`);
  }
  const vals = rawData.flatMap((d) => [d.start.value, d.end.value]);
  const minDigits = inferAlignedMinDigits(vals, fmt);
  const data = rawData.map((d) => {
    const itemFmt = {
      format: d.format ?? fmt.format,
      input_scale: d.input_scale ?? fmt.input_scale,
      unit: d.unit ?? fmt.unit,
      digits: d.digits ?? fmt.digits,
    };
    const startFmt = d.start.metricId ? d.start.formatted : formatChartNumber(d.start.value, itemFmt, { minDigits }).formatted;
    const endFmt = d.end.metricId ? d.end.formatted : formatChartNumber(d.end.value, itemFmt, { minDigits }).formatted;
    const deltaFmt = formatChartNumber(d.end.value - d.start.value, itemFmt, { signed: true, minDigits }).formatted;
    return {
      ...d,
      start: { ...d.start, formatted: startFmt },
      end: { ...d.end, formatted: endFmt },
      deltaFmt,
    };
  });

  const width = CHART_SVG_WIDTH;
  const catFontPx = CHART_CRAFT_TOKENS.typographyPx.categoryLabel;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
  const startLabel = chart.start_label ?? '起点';
  const endLabel = chart.end_label ?? '终点';

  const rightTexts = data.map((d) => `${d.end.formatted} (${d.deltaFmt})`);
  const maxRightW = Math.max(88, Math.min(182, Math.ceil(Math.max(...rightTexts.map((t) => estimateTextWidth(t, valFontPx))) + 20)));
  const maxLeftColBudget = Math.max(120, Math.min(220, width - maxRightW - 180));
  const maxStartValW = Math.max(36, ...data.map((d) => estimateTextWidth(d.start.formatted, valFontPx)));
  const maxLabelPx = Math.max(76, maxLeftColBudget - maxStartValW - 28);
  const leftTexts = data.map((d) => `${truncateText(d.label, maxLabelPx, catFontPx)}  ${d.start.formatted}`);
  const maxLeftW = Math.max(100, Math.min(maxLeftColBudget, Math.ceil(Math.max(...leftTexts.map((t) => estimateTextWidth(t, catFontPx))) + 20)));
  const leftColX = maxLeftW;
  const rightColX = Math.max(leftColX + 160, width - maxRightW);

  const top = 38;
  const bottom = 22;
  const height = Math.max(210, Math.min(380, top + Math.max(data.length, 4) * 34 + bottom));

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
    { minGap: 17, topBound: top + 4, bottomBound: height - bottom - 4 },
  );
  const rightNudged = nudgeVerticalPositions(
    data.map((d, i) => ({ i, desiredY: y(d.end.value) })),
    { minGap: 17, topBound: top + 4, bottomBound: height - bottom - 4 },
  );

  const colGuides = `<line x1="${coord(leftColX)}" y1="${coord(top - 4)}" x2="${coord(leftColX)}" y2="${coord(height - bottom + 4)}" class="axis"/>`
    + `<line x1="${coord(rightColX)}" y1="${coord(top - 4)}" x2="${coord(rightColX)}" y2="${coord(height - bottom + 4)}" class="axis"/>`
    + `<text x="${coord(leftColX)}" y="18" text-anchor="middle" class="axis-title">${esc(startLabel)}</text>`
    + `<text x="${coord(rightColX)}" y="18" text-anchor="middle" class="axis-title">${esc(endLabel)}</text>`;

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
    const leftLeader = Math.abs(ly - y1) > 4
      ? `<line x1="${coord(leftColX - 4)}" y1="${coord(y1)}" x2="${coord(leftColX - 10)}" y2="${coord(ly)}" class="leader-line"/>`
      : '';
    const rightLeader = Math.abs(ry - y2) > 4
      ? `<line x1="${coord(rightColX + 4)}" y1="${coord(y2)}" x2="${coord(rightColX + 10)}" y2="${coord(ry)}" class="leader-line"/>`
      : '';
    const txtCls = hi ? (isNeg ? 'chart-value is-negative' : 'chart-value is-strong') : 'chart-label';
    return `<line x1="${coord(leftColX)}" y1="${coord(y1)}" x2="${coord(rightColX)}" y2="${coord(y2)}" class="${strokeCls}"/>`
      + `<circle cx="${coord(leftColX)}" cy="${coord(y1)}" r="${hi ? 4 : 3}" class="${dotCls}"${metricAttrs(d.start)}/>`
      + `<circle cx="${coord(rightColX)}" cy="${coord(y2)}" r="${hi ? 4 : 3}" class="${dotCls}"${metricAttrs(d.end)}/>`
      + leftLeader
      + `<text x="${coord(leftColX - 12)}" y="${coord(ly + 3.5)}" text-anchor="end" class="${txtCls}">${esc(leftTexts[i])}</text>`
      + rightLeader
      + `<text x="${coord(rightColX + 12)}" y="${coord(ry + 3.5)}" text-anchor="start" class="${txtCls}">${esc(rightTexts[i])}</text>`;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, `${colGuides}${marks}`);
}

const NEGATIVE_SEGMENT_RE = /(?:负向|负面|差评|不满意|投诉|风险|痛点|退货|流失|negative|churn|risk)/i;

function renderNormalizedStackedBarChart(chart, resolveDatum, plainText) {
  const rows = chart.data.map((row) => ({ ...row, segments: (row.segments ?? []).map((s) => ({ ...s, r: resolveDatum(s) })) }));
  if (!rows.length || rows.some((row) => !row.segments.length || row.segments.some((s) => !Number.isFinite(s.r.value)))) {
    throw new Error(`Chart ${chart.title} contains invalid stacked data.`);
  }
  const hasNeg = rows.some((row) => row.segments.some((s) => s.r.value < 0));
  if (hasNeg) {
    throw new Error(`Normalized stacked bar chart "${chart.title}" cannot render negative segment values; use stacked-bar or diverging-bar instead.`);
  }

  const width = CHART_SVG_WIDTH;
  const catFontPx = CHART_CRAFT_TOKENS.typographyPx.categoryLabel;
  const labelDisplays = rows.map((row) => (row.n != null ? `${row.label} (${row.n})` : row.label));
  const { left, wrapped, hasWrapped } = computeLeftMargin(labelDisplays, 152, 76, 174, catFontPx);
  const right = 14;
  const posSums = rows.map((row) => row.segments.reduce((n, s) => n + Math.max(0, s.r.value), 0));

  const segNames = [...new Set(rows.flatMap((row) => row.segments.map((s) => s.label)))];
  const isAccentSegment = (name) => (
    chart.highlight_series === name
    || chart.highlight === name
    || chart.negative_segment === name
    || rows.some((row) => row.segments.some((s) => s.label === name && (s.tone === 'negative' || s.highlight === true)))
    || NEGATIVE_SEGMENT_RE.test(name)
  );
  const accentName = segNames.find(isAccentSegment) ?? null;
  const neutralNames = segNames.filter((n) => n !== accentName);
  const useMineral = shouldUseMineralPalette(chart, segNames.length);
  const neutralRamp = neutralNames.length <= 3
    ? SWISS_PALETTE.stacked4Step.slice(0, 3) // ['#2D2D2A', '#9A9A92', '#DCDCD4']
    : SWISS_PALETTE.stackedNeutral6Step;

  const segStyleMap = new Map();
  neutralNames.forEach((name, idx) => {
    if (useMineral) {
      const mEntry = MINERAL_NON_VERMILION[idx % MINERAL_NON_VERMILION.length];
      segStyleMap.set(name, {
        fill: mEntry.hex,
        textColor: mEntry.textColor,
        cls: `segment-${Math.min(segNames.indexOf(name), 6)}`,
      });
      return;
    }
    const fill = neutralRamp[Math.min(idx, neutralRamp.length - 1)];
    const lightFill = neutralNames.length <= 3 ? idx >= 2 : idx >= 3;
    segStyleMap.set(name, {
      fill,
      textColor: lightFill ? '#3A3A36' : SWISS_PALETTE.surface,
      cls: `segment-${Math.min(segNames.indexOf(name), 6)}`,
    });
  });
  if (accentName != null) {
    segStyleMap.set(accentName, {
      fill: SWISS_PALETTE.accent,
      textColor: SWISS_PALETTE.surface,
      cls: `segment-${Math.min(segNames.indexOf(accentName), 6)} segment-accent`,
    });
  }

  const legendItems = segNames.map((label) => {
    const st = segStyleMap.get(label);
    return { label, cls: st.cls, fill: st.fill };
  });
  const legend = renderWrappingLegend(legendItems, { xStart: left, xEnd: width - right, yStart: 14, compact: true });

  const top = legend.bottomY + 4;
  const bottom = 24;
  const { rowH, barH } = adaptiveRowMetrics(rows.length, hasWrapped, { compact: true });
  const height = Math.max(136, top + rows.length * rowH + bottom);
  const inner = Math.max(180, width - left - right);

  const allPcts = rows.flatMap((row, i) => {
    const total = posSums[i] || 1;
    return row.segments.map((s) => (Math.max(0, s.r.value) / total) * 100);
  });
  const pctMinDigits = inferAlignedMinDigits(allPcts, { format: 'number', digits: 1 });

  const normAxis = `<line x1="${coord(left)}" y1="${coord(height - bottom + 2)}" x2="${coord(left + inner)}" y2="${coord(height - bottom + 2)}" class="axis"/>`
    + [0, 0.25, 0.5, 0.75, 1].map((p) => (
      `<text x="${coord(left + inner * p)}" y="${coord(height - 7)}" text-anchor="${p === 0 ? 'start' : (p === 1 ? 'end' : 'middle')}" class="axis-label">${Math.round(p * 100)}%</text>`
    )).join('');

  const body = rows.map((row, i) => {
    const total = posSums[i] || 1;
    const yMid = top + i * rowH + rowH / 2;
    const barY = yMid - barH / 2;
    let cursor = left;
    const segs = row.segments.map((s) => {
      const st = segStyleMap.get(s.label);
      const ratio = Math.max(0, s.r.value) / total;
      const rawW = Math.max(0, inner * ratio);
      const sx = cursor;
      cursor += rawW;
      const drawW = rawW > 1.5 ? rawW - 0.8 : rawW;
      const textStr = `${formatNumber(ratio * 100, 1, undefined, pctMinDigits)}%`;
      const fits = rawW >= estimateTextWidth(textStr, 10) + 8;
      const labelSvg = fits
        ? `<text x="${coord(sx + rawW / 2)}" y="${coord(yMid + 3.5)}" text-anchor="middle" style="font-size:10px;font-weight:500;fill:${st.textColor}">${esc(textStr)}</text>`
        : '';
      return `<rect x="${coord(sx)}" y="${coord(barY)}" width="${coord(drawW)}" height="${coord(barH)}" class="${st.cls}" style="fill:${st.fill}"${metricAttrs(s.r)}><title>${esc(row.label)} · ${esc(s.label)}: ${esc(textStr)}</title></rect>${labelSvg}`;
    }).join('');
    const labelSvg = (wrapped[i].length === 1 && row.n != null)
      ? `<text x="${coord(left - 10)}" y="${coord(yMid + 3.5)}" text-anchor="end" class="chart-label" data-focus="true">${esc(row.label)}<tspan font-size="10" fill="${SWISS_PALETTE.inkMuted}"> (${esc(row.n)})</tspan></text>`
      : renderMultilineText(wrapped[i], left - 10, yMid, { cls: 'chart-label', extraAttrs: ' data-focus="true"', lineHeight: 13, baselineOffset: 3.5 });
    return labelSvg + segs;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${body}${normAxis}`);
}

function renderStackedChart(chart, resolveDatum, plainText, normalized = false) {
  if (normalized) {
    return renderNormalizedStackedBarChart(chart, resolveDatum, plainText);
  }
  const rows = chart.data.map((row) => ({ ...row, segments: (row.segments ?? []).map((s) => ({ ...s, r: resolveDatum(s) })) }));
  if (!rows.length || rows.some((row) => !row.segments.length || row.segments.some((s) => !Number.isFinite(s.r.value)))) {
    throw new Error(`Chart ${chart.title} contains invalid stacked data.`);
  }
  const hasNeg = rows.some((row) => row.segments.some((s) => s.r.value < 0));

  const width = CHART_SVG_WIDTH;
  const xFmt = formatAxisFmt(chart);
  const catFontPx = CHART_CRAFT_TOKENS.typographyPx.categoryLabel;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
  const labelDisplays = rows.map((row) => (row.n != null ? `${row.label} (${row.n})` : row.label));
  const { left, wrapped, hasWrapped } = computeLeftMargin(labelDisplays, 152, 74, 174, catFontPx);
  const posSums = rows.map((row) => row.segments.reduce((n, s) => n + (s.r.value > 0 ? s.r.value : 0), 0));
  const negSums = rows.map((row) => row.segments.reduce((n, s) => n + (s.r.value < 0 ? s.r.value : 0), 0));
  const netTotals = rows.map((_, i) => posSums[i] + negSums[i]);
  const totalMinDigits = inferAlignedMinDigits(netTotals, xFmt);
  const formattedTotals = netTotals.map((t) => formatChartNumber(t, xFmt, { minDigits: totalMinDigits }).formatted);
  const right = Math.max(54, Math.ceil(Math.max(...formattedTotals.map((t) => estimateTextWidth(t, valFontPx))) + 16));

  const segNames = [...new Set(rows.flatMap((row) => row.segments.map((s) => s.label)))];
  const segHasNegValue = (name) => rows.some((row) => row.segments.some((s) => s.label === name && s.r.value < 0));
  const isAccentSegment = (name) => (
    segHasNegValue(name)
    || chart.highlight_series === name
    || chart.highlight === name
    || chart.negative_segment === name
    || rows.some((row) => row.segments.some((s) => s.label === name && (s.tone === 'negative' || s.highlight === true)))
    || NEGATIVE_SEGMENT_RE.test(name)
  );
  const negSegNames = hasNeg ? segNames.filter(segHasNegValue) : [];
  const accentName = negSegNames[0] ?? segNames.find(isAccentSegment) ?? null;
  const accentSet = new Set(hasNeg ? negSegNames : (accentName != null ? [accentName] : []));
  const neutralNames = segNames.filter((n) => !accentSet.has(n));
  const useMineral = shouldUseMineralPalette(chart, segNames.length);
  const neutralRamp = neutralNames.length <= 3
    ? SWISS_PALETTE.stacked4Step.slice(0, 3)
    : SWISS_PALETTE.stackedNeutral6Step;

  const segStyleMap = new Map();
  neutralNames.forEach((name, idx) => {
    if (useMineral) {
      const mEntry = MINERAL_NON_VERMILION[idx % MINERAL_NON_VERMILION.length];
      segStyleMap.set(name, {
        fill: mEntry.hex,
        textColor: mEntry.textColor,
        cls: `segment-${Math.min(segNames.indexOf(name), 6)}`,
      });
      return;
    }
    const fill = neutralRamp[Math.min(idx, neutralRamp.length - 1)];
    const lightFill = neutralNames.length <= 3 ? idx >= 2 : idx >= 3;
    segStyleMap.set(name, {
      fill,
      textColor: lightFill ? '#3A3A36' : SWISS_PALETTE.surface,
      cls: `segment-${Math.min(segNames.indexOf(name), 6)}`,
    });
  });
  let negIdx = 0;
  for (const name of accentSet) {
    const isPrimaryAccent = negIdx === 0;
    const fill = isPrimaryAccent ? SWISS_PALETTE.accent : SWISS_PALETTE.accentLight;
    segStyleMap.set(name, {
      fill,
      textColor: isPrimaryAccent ? SWISS_PALETTE.surface : SWISS_PALETTE.ink,
      cls: `segment-${Math.min(segNames.indexOf(name), 6)} segment-accent`,
    });
    negIdx += 1;
  }

  const legendItems = segNames.map((label) => {
    const st = segStyleMap.get(label);
    return { label, cls: st.cls, fill: st.fill };
  });
  const legend = renderWrappingLegend(legendItems, { xStart: left, xEnd: width - 14, yStart: 14, compact: true });

  const top = legend.bottomY + 4;
  const bottom = hasNeg ? 26 : 16;
  const { rowH, barH } = adaptiveRowMetrics(rows.length, hasWrapped, { compact: true });
  const height = Math.max(136, top + rows.length * rowH + bottom);
  const inner = Math.max(180, width - left - right);

  const renderRowLabel = (row, i, yMid) => ((wrapped[i].length === 1 && row.n != null)
    ? `<text x="${coord(left - 10)}" y="${coord(yMid + 3.5)}" text-anchor="end" class="chart-label" data-focus="true">${esc(row.label)}<tspan font-size="10" fill="${SWISS_PALETTE.inkMuted}"> (${esc(row.n)})</tspan></text>`
    : renderMultilineText(wrapped[i], left - 10, yMid, { cls: 'chart-label', extraAttrs: ' data-focus="true"', lineHeight: 13, baselineOffset: 3.5 }));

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
      { top, bottom, height, x, zeroAxis: true, labelBottomOffset: 8 },
    );
    const zeroAxis = `<line x1="${coord(zeroX)}" y1="${coord(top - 4)}" x2="${coord(zeroX)}" y2="${coord(height - bottom)}" class="axis"/>`;

    const body = rows.map((row, i) => {
      const yMid = top + i * rowH + rowH / 2;
      const barY = yMid - barH / 2;
      let posCursor = zeroX;
      let negCursor = zeroX;
      const segs = row.segments.map((s) => {
        const st = segStyleMap.get(s.label);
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
        const fits = w >= estimateTextWidth(textStr, 10) + 8;
        const labelSvg = fits
          ? `<text x="${coord(sx + w / 2)}" y="${coord(yMid + 3.5)}" text-anchor="middle" style="font-size:10px;font-weight:500;fill:${st.textColor}">${esc(textStr)}</text>`
          : '';
        return `<rect x="${coord(sx)}" y="${coord(barY)}" width="${coord(w)}" height="${coord(barH)}" class="${st.cls}" style="fill:${st.fill}"${v < 0 ? ' data-negative="true"' : ''}${metricAttrs(s.r)}><title>${esc(row.label)} · ${esc(s.label)}: ${esc(textStr)}</title></rect>${labelSvg}`;
      }).join('');
      const totalCls = netTotals[i] < 0 ? 'chart-value is-negative' : 'chart-value';
      const totalSvg = `<text x="${coord(Math.max(zeroX, posCursor) + 6)}" y="${coord(yMid + 3.5)}" text-anchor="start" class="${totalCls}">${esc(formattedTotals[i])}</text>`;
      return renderRowLabel(row, i, yMid) + segs + totalSvg;
    }).join('');

    return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${gridSvg}${body}${zeroAxis}`);
  }

  const max = Math.max(...posSums, 1e-9);
  const normAxis = `<line x1="${coord(left)}" y1="${coord(top - 4)}" x2="${coord(left)}" y2="${coord(height - bottom)}" class="axis"/>`;

  const body = rows.map((row, i) => {
    const yMid = top + i * rowH + rowH / 2;
    const barY = yMid - barH / 2;
    let cursor = left;
    const segs = row.segments.map((s) => {
      const st = segStyleMap.get(s.label);
      const ratio = Math.max(0, s.r.value) / max;
      const rawW = Math.max(0, inner * ratio);
      const sx = cursor;
      cursor += rawW;
      const drawW = rawW > 1.5 ? rawW - 0.8 : rawW;
      const textStr = s.r.formatted;
      const fits = rawW >= estimateTextWidth(textStr, 10) + 8;
      const labelSvg = fits
        ? `<text x="${coord(sx + rawW / 2)}" y="${coord(yMid + 3.5)}" text-anchor="middle" style="font-size:10px;font-weight:500;fill:${st.textColor}">${esc(textStr)}</text>`
        : '';
      return `<rect x="${coord(sx)}" y="${coord(barY)}" width="${coord(drawW)}" height="${coord(barH)}" class="${st.cls}" style="fill:${st.fill}"${metricAttrs(s.r)}><title>${esc(row.label)} · ${esc(s.label)}: ${esc(textStr)}</title></rect>${labelSvg}`;
    }).join('');
    const totalSvg = `<text x="${coord(cursor + 6)}" y="${coord(yMid + 3.5)}" text-anchor="start" class="chart-value">${esc(formattedTotals[i])}</text>`;
    return renderRowLabel(row, i, yMid) + segs + totalSvg;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${normAxis}${body}`);
}

function renderHeatmapChart(chart, resolveDatum, plainText, chartIndex = null) {
  const fmt = formatAxisFmt(chart);
  const rawData = chart.data.map((d) => ({ ...d, r: resolveDatum(d) }));
  if (!rawData.length || rawData.some((d) => !d.row || !d.column || !Number.isFinite(d.r.value))) {
    throw new Error(`Chart ${chart.title} contains invalid heatmap data.`);
  }
  const vals = rawData.map((d) => d.r.value);
  const minDigits = inferAlignedMinDigits(vals, fmt);
  const data = rawData.map((d) => {
    if (d.r.metricId) return d;
    const itemFmt = {
      format: d.format ?? fmt.format,
      input_scale: d.input_scale ?? fmt.input_scale,
      unit: d.unit ?? fmt.unit,
      digits: d.digits ?? fmt.digits,
    };
    const aligned = formatChartNumber(d.r.value, itemFmt, { minDigits });
    return { ...d, r: { ...d.r, formatted: aligned.formatted } };
  });

  const rows = [...new Set(data.map((d) => d.row))];
  const cols = [...new Set(data.map((d) => d.column))];
  const hasN = data.some((d) => d.n != null || d.denominator != null);
  const width = CHART_SVG_WIDTH;
  const catFontPx = CHART_CRAFT_TOKENS.typographyPx.categoryLabel;
  const { left, wrapped } = computeLeftMargin(rows, 146, 76, 160, catFontPx);
  const right = 14;
  const gridW = width - left - right;
  const cellW = gridW / cols.length;
  const tiltCols = cellW < 74 && cols.some((c) => estimateTextWidth(c, catFontPx) > cellW - 8);
  const hasMultiLineCol = !tiltCols && cols.some((c) => wrapLabelLines(c, Math.max(50, cellW - 8), catFontPx, 2).length > 1);
  const top = tiltCols ? 82 : (hasMultiLineCol ? 64 : 54);
  const cellH = hasN ? 38 : 32;
  const bottom = 12;
  const height = top + rows.length * cellH + bottom;

  const min = Math.min(...vals);
  const max = Math.max(...vals);

  // Compact top-right 5-step warm stone color-scale legend with collision-free deterministic gradient ID
  const scaleW = 100;
  const maxTickTxt = formatTickValue(max, fmt);
  const maxTickW = estimateTextWidth(maxTickTxt, CHART_CRAFT_TOKENS.typographyPx.axisTick);
  const scaleX = width - right - scaleW - Math.ceil(maxTickW) - 10;
  const gradHash = crypto
    .createHash('sha256')
    .update(JSON.stringify([chart.view_id ?? '', chartIndex ?? '', chart.title ?? '', rows, cols, vals]))
    .digest('hex')
    .slice(0, 12);
  const gradId = `hm-${gradHash}`;
  const stops = SWISS_PALETTE.heatmap5Step;
  const stopsSvg = stops.map((color, idx) => `<stop offset="${idx * 25}%" stop-color="${color}"/>`).join('');
  const legendSvg = `<defs><linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="0%">${stopsSvg}</linearGradient></defs>`
    + `<text x="${coord(scaleX - 6)}" y="15" text-anchor="end" class="axis-label">${esc(formatTickValue(min, fmt))}</text>`
    + `<rect x="${coord(scaleX)}" y="7" width="${scaleW}" height="8" fill="url(#${gradId})" stroke="${SWISS_PALETTE.ruleSubtle}" stroke-width="0.75"/>`
    + `<text x="${coord(scaleX + scaleW + 6)}" y="15" text-anchor="start" class="axis-label">${esc(maxTickTxt)}</text>`;

  const colLabels = cols.map((c, i) => {
    const cx = left + (i + 0.5) * cellW;
    if (tiltCols) {
      return `<text x="${coord(cx)}" y="${coord(top - 10)}" text-anchor="start" transform="rotate(-28 ${coord(cx)} ${coord(top - 10)})" class="axis-label">${esc(truncateText(c, 82, 10))}</text>`;
    }
    const lines = wrapLabelLines(c, Math.max(50, cellW - 8), catFontPx, 2);
    return renderMultilineText(lines, cx, top - (lines.length > 1 ? 18 : 13), {
      anchor: 'middle',
      cls: 'chart-label',
      extraAttrs: ' data-focus="true"',
      lineHeight: 13,
      baselineOffset: 3.5,
    });
  }).join('');

  const colIndexMap = new Map(cols.map((c, idx) => [c, idx]));
  const rowIndexMap = new Map(rows.map((r, idx) => [r, idx]));
  const cells = data.map((d) => {
    const cx = left + (colIndexMap.get(d.column) ?? -1) * cellW;
    const cy = top + (rowIndexMap.get(d.row) ?? -1) * cellH;
    const st = heatmapStepInfo(d.r.value, min, max);
    const nText = d.n != null ? `n=${d.n}` : (d.denominator != null ? String(d.denominator) : '');
    const valY = nText ? cy + cellH * 0.44 : cy + cellH * 0.5 + 3.5;
    const valWeight = st.step >= 3 ? 600 : 500;
    const valFontSize = st.step >= 3 ? 11.5 : 11;
    return `<rect x="${coord(cx + 1)}" y="${coord(cy + 1)}" width="${coord(Math.max(2, cellW - 2))}" height="${coord(Math.max(2, cellH - 2))}" class="heat-cell" style="fill:${st.fill}"${metricAttrs(d.r)}><title>${esc(d.row)} × ${esc(d.column)}: ${esc(d.r.formatted)}${nText ? ` (${esc(nText)})` : ''}</title></rect>`
      + `<text x="${coord(cx + cellW / 2)}" y="${coord(valY)}" text-anchor="middle" style="font-size:${valFontSize}px;font-weight:${valWeight};fill:${st.fg}">${esc(d.r.formatted)}</text>`
      + (nText ? `<text x="${coord(cx + cellW / 2)}" y="${coord(cy + cellH * 0.8)}" text-anchor="middle" style="font-size:10px;font-weight:450;fill:${st.subFg}">${esc(nText)}</text>` : '');
  }).join('');

  const rowLabels = rows.map((_, i) => renderMultilineText(wrapped[i], left - 10, top + (i + 0.5) * cellH, {
    cls: 'chart-label',
    extraAttrs: ' data-focus="true"',
    lineHeight: 13,
    baselineOffset: 3.5,
  })).join('');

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

  const width = CHART_SVG_WIDTH;
  const height = chart.x_label ? 284 : 268;
  const tickFontPx = CHART_CRAFT_TOKENS.typographyPx.axisTick;
  const yScale = computeAxisScale(bins.map((b) => b.value), {
    zeroBaseline: true,
    minOverride: chart.y_min ?? null,
    maxOverride: chart.y_max ?? null,
    padRatio: 0.14,
    targetTicks: 5,
    label: `${chart.title}:y`,
  });

  const yTickLabels = yScale.ticks.map((v) => formatTickValue(v, yFmt));
  const left = Math.max(44, Math.min(96, Math.ceil(Math.max(...yTickLabels.map((t) => estimateTextWidth(t, tickFontPx))) + 14)));
  const right = 16;
  const top = 32;
  const bottom = chart.x_label ? 50 : 34;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const y = (v) => top + plotH * (1 - (v - yScale.min) / (yScale.max - yScale.min || 1));
  const base = height - bottom;

  const gridSvg = renderHorizontalGrid(yScale.ticks, yTickLabels, { left, right, width, y, tickGap: 7, baselineOffset: 3.5 });

  const slotW = plotW / bins.length;
  const barW = isPreBinned
    ? Math.min(54, Math.max(14, slotW * 0.62))
    : Math.max(8, slotW - 2);
  const showDirect = bins.length <= 12;
  const maxBinLabelW = Math.max(...bins.map((b) => estimateTextWidth(b.label, tickFontPx)));
  const thinStep = maxBinLabelW + 8 > slotW ? Math.ceil((maxBinLabelW + 10) / slotW) : 1;

  const barsSvg = bins.map((b, i) => {
    const cx = left + (i + 0.5) * slotW;
    const bx = cx - barW / 2;
    const by = y(b.value);
    const bh = Math.max(0, base - by);
    const valSvg = showDirect && b.value > 0
      ? `<text x="${coord(cx)}" y="${coord(Math.max(top + 10, by - 5))}" text-anchor="middle" class="chart-value${b.highlight ? ' is-accent' : ''}">${esc(b.formatted)}</text>`
      : '';
    const showX = i === 0 || i === bins.length - 1 || i % thinStep === 0;
    const xLbl = showX
      ? `<text x="${coord(cx)}" y="${coord(base + 15)}" text-anchor="middle" class="axis-label">${esc(truncateText(b.label, Math.max(46, slotW * thinStep - 6), tickFontPx))}</text>`
      : '';
    return `<rect x="${coord(bx)}" y="${coord(by)}" width="${coord(barW)}" height="${coord(bh)}" class="bar${b.highlight ? ' is-highlight' : ''}"><title>${esc(b.label)}: ${esc(b.formatted)}</title></rect>${valSvg}${xLbl}`;
  }).join('');

  const yTitle = `<text x="${coord(left)}" y="${coord(top - 12)}" text-anchor="start" class="axis-title">${esc(chart.y_label ?? '频数')}</text>`;
  const xTitle = chart.x_label ? `<text x="${coord(left + plotW / 2)}" y="${coord(height - 10)}" text-anchor="middle" class="axis-title">${esc(chart.x_label)}</text>` : '';
  const xAxis = `<line x1="${coord(left)}" y1="${coord(base)}" x2="${coord(width - right)}" y2="${coord(base)}" class="axis"/>`;

  return wrapChartSvg(width, height, chart, plainText, `${gridSvg}${yTitle}${barsSvg}${xAxis}${xTitle}`);
}

function renderEcdfChart(chart, resolveDatum, plainText) {
  const { isPre, points } = deriveEcdfPoints(chart, resolveDatum);
  const xFmt = formatAxisFmt(chart);

  const width = CHART_SVG_WIDTH;
  const height = chart.x_label ? 292 : 276;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
  const xScale = computeAxisScale(points.map((pt) => pt.x), {
    zeroBaseline: chart.zero_baseline ?? false,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: 0.06,
    targetTicks: 5,
    label: `${chart.title}:x`,
  });

  const left = 48;
  const right = 24;
  const top = 30;
  const bottom = chart.x_label ? 50 : 34;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const x = (v) => left + (plotW * (v - xScale.min)) / (xScale.max - xScale.min || 1);
  const y = (p) => top + plotH * (1 - p);

  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const yGrid = yTicks.map((p) => (
    `<line x1="${coord(left)}" y1="${coord(y(p))}" x2="${coord(width - right)}" y2="${coord(y(p))}" class="grid"/>`
    + `<text x="${coord(left - 7)}" y="${coord(y(p) + 3.5)}" text-anchor="end" class="axis-label">${Math.round(p * 100)}%</text>`
  )).join('');

  const xTicks = xScale.ticks.map((v) => (
    `<line x1="${coord(x(v))}" y1="${coord(height - bottom)}" x2="${coord(x(v))}" y2="${coord(height - bottom + 4)}" class="axis"/>`
    + `<text x="${coord(x(v))}" y="${coord(height - bottom + 15)}" text-anchor="middle" class="axis-label">${esc(formatTickValue(v, xFmt))}</text>`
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
      + points.map((pt) => `<circle cx="${coord(x(pt.x))}" cy="${coord(y(pt.p))}" r="2.8" class="line-dot"><title>${esc(formatChartNumber(pt.x, xFmt).formatted)}: ${formatNumber(pt.p * 100, 1)}%</title></circle>`).join('');
  }

  // Interpolate P50 & P90 reference crosshairs with collision-checked placement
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
  const refBoxes = [];
  const refMarks = [
    { label: 'P50', q: 0.5, isAccent: false },
    { label: 'P90', q: 0.9, isAccent: true },
  ].map(({ label, q, isAccent }) => {
    const qxVal = quantileX(q);
    const qx = x(qxVal);
    const qy = y(q);
    const fmtX = formatChartNumber(qxVal, xFmt).formatted;
    const callout = `${label}: ${fmtX}`;
    const calloutW = estimateTextWidth(callout, valFontPx);
    // ECDF is monotonically increasing: top-left (x < qx, y > q) and bottom-right (x > qx, y < q) are curve-free
    const candidates = [
      { anchor: 'end', tx: qx - 8, ty: Math.max(top + 11, qy - 6) },
      { anchor: 'start', tx: qx + 8, ty: Math.min(height - bottom - 6, qy + 15) },
      { anchor: 'end', tx: qx - 8, ty: Math.min(height - bottom - 6, qy + 15) },
      { anchor: 'start', tx: qx + 8, ty: Math.max(top + 11, qy - 6) },
    ];
    let chosen = candidates[0];
    let bestPen = Infinity;
    for (const c of candidates) {
      let cx = c.tx;
      const cy = c.ty;
      let pen = 0;
      const box = makeTextBox(cx, cy, callout, { anchor: c.anchor, fontSize: valFontPx, height: 13 });
      if (box.x1 < left + 4) {
        const shift = left + 4 - box.x1;
        cx += shift;
        box.x1 += shift;
        box.x2 += shift;
        pen += 30;
      }
      if (box.x2 > width - right - 4) {
        const shift = box.x2 - (width - right - 4);
        cx -= shift;
        box.x1 -= shift;
        box.x2 -= shift;
        pen += 30;
      }
      for (const prev of refBoxes) {
        if (boxesOverlap(box, prev, 3)) pen += 200;
      }
      if (c.anchor === 'end' && qx - 8 - calloutW < left + 4) pen += 15;
      if (pen < bestPen) {
        bestPen = pen;
        chosen = { anchor: c.anchor, tx: cx, ty: cy, box };
      }
    }
    refBoxes.push(chosen.box);
    const dotCls = isAccent ? 'dot is-highlight' : 'dot is-strong';
    const valCls = isAccent ? 'chart-value is-accent' : 'chart-value is-strong';
    return `<line x1="${coord(left)}" y1="${coord(qy)}" x2="${coord(qx)}" y2="${coord(qy)}" class="benchmark"/>`
      + `<line x1="${coord(qx)}" y1="${coord(qy)}" x2="${coord(qx)}" y2="${coord(height - bottom)}" class="benchmark"/>`
      + `<circle cx="${coord(qx)}" cy="${coord(qy)}" r="3.8" class="${dotCls}"/>`
      + `<text x="${coord(chosen.tx)}" y="${coord(chosen.ty)}" text-anchor="${chosen.anchor}" class="${valCls}">${esc(callout)}</text>`;
  }).join('');

  const yTitle = `<text x="${coord(left)}" y="${coord(top - 12)}" text-anchor="start" class="axis-title">${esc(chart.y_label ?? '累计占比')}</text>`;
  const xTitle = chart.x_label ? `<text x="${coord(left + plotW / 2)}" y="${coord(height - 10)}" text-anchor="middle" class="axis-title">${esc(chart.x_label)}</text>` : '';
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
      const itemFmt = {
        format: d.format ?? xFmt.format,
        input_scale: d.input_scale ?? xFmt.input_scale,
        unit: d.unit ?? xFmt.unit,
        digits: d.digits ?? xFmt.digits,
      };
      return {
        label: d.label,
        min, q1, median, q3, max, outliers,
        highlight: d.highlight === true || chart.highlight === d.label,
        medianFmt: formatChartNumber(median, itemFmt).formatted,
        iqrFmt: `${formatChartNumber(q1, itemFmt).formatted}–${formatChartNumber(q3, itemFmt).formatted}`,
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

  const width = CHART_SVG_WIDTH;
  const catFontPx = CHART_CRAFT_TOKENS.typographyPx.categoryLabel;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
  const { left, wrapped, hasWrapped } = computeLeftMargin(rows.map((r) => r.label), 152, 72, 174, catFontPx);
  const rightTexts = rows.map((r) => `中位 ${r.medianFmt}`);
  const right = Math.max(88, Math.min(144, Math.ceil(Math.max(...rightTexts.map((t) => estimateTextWidth(t, valFontPx))) + 18)));
  const hasBench = Number.isFinite(chart.benchmark);
  const top = hasBench ? 28 : 18;
  const bottom = 28;
  const actualRowH = Math.max(hasWrapped ? 38 : 32, rows.length <= 4 ? 36 : 32);
  const height = Math.max(152, top + rows.length * actualRowH + bottom);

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
  const plotW = Math.max(160, width - left - right);
  const x = (v) => left + (plotW * (v - scale.min)) / (scale.max - scale.min || 1);

  const gridSvg = renderVerticalGrid(
    scale.ticks,
    scale.ticks.map((v) => formatTickValue(v, xFmt)),
    { top, bottom, height, x, labelBottomOffset: 8 },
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
      lineTop: top - 4,
      labelY: top - 10,
      fontSize: CHART_CRAFT_TOKENS.typographyPx.axisTick,
    })
    : '';

  const marks = rows.map((r, i) => {
    const yMid = top + i * actualRowH + actualRowH / 2;
    const xMin = x(r.min);
    const xQ1 = x(r.q1);
    const xMed = x(r.median);
    const xQ3 = x(r.q3);
    const xMax = x(r.max);
    const boxH = 18;
    const whiskers = `<line x1="${coord(xMin)}" y1="${coord(yMid)}" x2="${coord(xMax)}" y2="${coord(yMid)}" class="box-line"/>`
      + `<line x1="${coord(xMin)}" y1="${coord(yMid - 5)}" x2="${coord(xMin)}" y2="${coord(yMid + 5)}" class="box-line"/>`
      + `<line x1="${coord(xMax)}" y1="${coord(yMid - 5)}" x2="${coord(xMax)}" y2="${coord(yMid + 5)}" class="box-line"/>`;
    const box = `<rect x="${coord(xQ1)}" y="${coord(yMid - boxH / 2)}" width="${coord(Math.max(3, xQ3 - xQ1))}" height="${boxH}" class="box-fill${r.highlight ? ' is-highlight' : ''}"><title>${esc(r.label)} IQR: ${esc(r.iqrFmt)}, 中位: ${esc(r.medianFmt)}</title></rect>`;
    const med = `<line x1="${coord(xMed)}" y1="${coord(yMid - boxH / 2 - 1.5)}" x2="${coord(xMed)}" y2="${coord(yMid + boxH / 2 + 1.5)}" class="box-median${r.highlight ? ' is-highlight' : ''}"/>`;
    const outs = r.outliers.map((o) => `<circle cx="${coord(x(o))}" cy="${coord(yMid)}" r="3" class="dot start"><title>离群点: ${esc(formatChartNumber(o, xFmt).formatted)}</title></circle>`).join('');
    const directMed = `<text x="${coord(width - right + 10)}" y="${coord(yMid + 3.5)}" text-anchor="start" class="chart-value${r.highlight ? ' is-accent' : ''}">${esc(rightTexts[i])}</text>`;
    const focusAttr = r.highlight ? ' data-focus="true"' : '';
    return renderMultilineText(wrapped[i], left - 10, yMid, { cls: 'chart-label', extraAttrs: focusAttr, lineHeight: 13, baselineOffset: 3.5 }) + whiskers + box + med + outs + directMed;
  }).join('');

  const xAxis = `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>`;
  return wrapChartSvg(width, height, chart, plainText, `${gridSvg}${xAxis}${benchSvg}${marks}`);
}

function renderIntervalChart(chart, resolveDatum, plainText) {
  const xFmt = formatAxisFmt(chart);
  const rawData = chart.data.map((d) => ({
    ...d,
    low: resolveDatum(d, 'low'),
    mid: resolveDatum(d, 'mid'),
    high: resolveDatum(d, 'high'),
  }));
  if (!rawData.length || rawData.some((d) => [d.low, d.mid, d.high].some((v) => !Number.isFinite(v.value)))) {
    throw new Error(`Chart ${chart.title} contains invalid interval data.`);
  }
  const vals = rawData.flatMap((d) => [d.low.value, d.mid.value, d.high.value]);
  const minDigits = inferAlignedMinDigits(vals, xFmt);
  const data = rawData.map((d) => {
    const itemFmt = {
      format: d.format ?? xFmt.format,
      input_scale: d.input_scale ?? xFmt.input_scale,
      unit: d.unit ?? xFmt.unit,
      digits: d.digits ?? xFmt.digits,
    };
    const lowFmt = d.low.metricId ? d.low.formatted : formatChartNumber(d.low.value, itemFmt, { minDigits }).formatted;
    const midFmt = d.mid.metricId ? d.mid.formatted : formatChartNumber(d.mid.value, itemFmt, { minDigits }).formatted;
    const highFmt = d.high.metricId ? d.high.formatted : formatChartNumber(d.high.value, itemFmt, { minDigits }).formatted;
    return {
      ...d,
      low: { ...d.low, formatted: lowFmt },
      mid: { ...d.mid, formatted: midFmt },
      high: { ...d.high, formatted: highFmt },
    };
  });

  const width = CHART_SVG_WIDTH;
  const catFontPx = CHART_CRAFT_TOKENS.typographyPx.categoryLabel;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
  const tickFontPx = CHART_CRAFT_TOKENS.typographyPx.axisTick;
  const { left, wrapped, hasWrapped } = computeLeftMargin(data.map((d) => d.label), 148, 72, 166, catFontPx);
  const summaryTexts = data.map((d) => `${d.mid.formatted} [${d.low.formatted}, ${d.high.formatted}]`);
  const right = Math.max(124, Math.min(186, Math.ceil(Math.max(...summaryTexts.map((t) => estimateTextWidth(t, valFontPx))) + 18)));
  const hasBench = Number.isFinite(chart.benchmark);
  const top = hasBench ? 28 : 18;
  const bottom = 28;
  const actualRowH = Math.max(hasWrapped ? 36 : 30, data.length <= 4 ? 34 : 30);
  const height = Math.max(148, top + data.length * actualRowH + bottom);

  const allVals = hasBench ? [...vals, chart.benchmark] : vals;
  const scale = computeAxisScale(allVals, {
    zeroBaseline: chart.zero_baseline,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: 0.08,
    label: `${chart.title}:x`,
  });
  const plotW = Math.max(160, width - left - right);
  const x = (v) => left + (plotW * (v - scale.min)) / (scale.max - scale.min || 1);

  const gridSvg = renderVerticalGrid(
    scale.ticks,
    scale.ticks.map((v) => formatTickValue(v, xFmt)),
    { top, bottom, height, x, zeroAxis: hasBench && chart.benchmark === 0, labelBottomOffset: 8 },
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
      lineTop: top - 4,
      labelY: top - 10,
      fontSize: tickFontPx,
    })
    : '';

  const isNegRow = (d) => d.high.value < 0 || (d.mid.value < 0 && hasBench && chart.benchmark === 0);
  const hasNeg = data.some(isNegRow);

  const marks = data.map((d, i) => {
    const yMid = top + i * actualRowH + actualRowH / 2;
    const xLo = x(d.low.value);
    const xMi = x(d.mid.value);
    const xHi = x(d.high.value);
    const hi = d.highlight === true || chart.highlight === d.label;
    const neg = isNegRow(d);
    const dotCls = neg
      ? 'dot is-negative'
      : (hi ? (hasNeg ? 'dot is-strong' : 'dot is-highlight') : 'dot');
    const valCls = neg
      ? 'chart-value is-negative'
      : (hi ? (hasNeg ? 'chart-value is-strong' : 'chart-value is-accent') : 'chart-value');
    const lineStyle = neg ? ` style="stroke:${SWISS_PALETTE.accent}"` : (hi ? ` style="stroke:${SWISS_PALETTE.inkDeep}"` : '');
    const focusAttr = (hi || neg) ? ' data-focus="true"' : '';
    return renderMultilineText(wrapped[i], left - 10, yMid, { cls: 'chart-label', extraAttrs: focusAttr, lineHeight: 13, baselineOffset: 3.5 })
      + `<line x1="${coord(xLo)}" y1="${coord(yMid)}" x2="${coord(xHi)}" y2="${coord(yMid)}" class="box-line"${lineStyle}/>`
      + `<line x1="${coord(xLo)}" y1="${coord(yMid - 4.5)}" x2="${coord(xLo)}" y2="${coord(yMid + 4.5)}" class="box-line"${lineStyle}/>`
      + `<line x1="${coord(xHi)}" y1="${coord(yMid - 4.5)}" x2="${coord(xHi)}" y2="${coord(yMid + 4.5)}" class="box-line"${lineStyle}/>`
      + `<circle cx="${coord(xMi)}" cy="${coord(yMid)}" r="${hi || neg ? 4.8 : 4}" class="${dotCls}"${metricAttrs(d.mid)}><title>${esc(d.label)}: ${esc(summaryTexts[i])}</title></circle>`
      + `<text x="${coord(width - right + 10)}" y="${coord(yMid + 3.5)}" text-anchor="start" class="${valCls}">${esc(summaryTexts[i])}</text>`;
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

  const width = CHART_SVG_WIDTH;
  const catFontPx = CHART_CRAFT_TOKENS.typographyPx.categoryLabel;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
  const { left, wrapped, hasWrapped } = computeLeftMargin(groups, 168, 86, 186, catFontPx);
  const right = Math.max(84, Math.min(138, Math.ceil(Math.max(...groupMedians.map((m) => estimateTextWidth(m.formatted, valFontPx))) + 16)));
  const top = 18;
  const bottom = 28;
  const rowH = Math.max(hasWrapped ? 44 : 40, groups.length <= 3 ? 48 : 40);
  const height = Math.max(168, top + groups.length * rowH + bottom);

  const vals = data.map((d) => d.r.value);
  const scale = computeAxisScale(vals, {
    zeroBaseline: chart.zero_baseline,
    minOverride: chart.x_min ?? null,
    maxOverride: chart.x_max ?? null,
    padRatio: 0.08,
    label: `${chart.title}:x`,
  });
  const plotW = Math.max(160, width - left - right);
  const x = (v) => left + (plotW * (v - scale.min)) / (scale.max - scale.min || 1);
  const groupIndexMap = new Map(groups.map((g, idx) => [g, idx]));
  const yCenter = (g) => top + ((groupIndexMap.get(g) ?? -1) + 0.5) * rowH;

  const gridSvg = renderVerticalGrid(
    scale.ticks,
    scale.ticks.map((v) => formatTickValue(v, xFmt)),
    { top, bottom, height, x, labelBottomOffset: 8 },
  );

  const labelsSvg = groups.map((g, i) => {
    const ym = yCenter(g);
    const hi = chart.highlight === g;
    const bandSep = i > 0 ? `<line x1="${coord(left)}" y1="${coord(top + i * rowH)}" x2="${coord(width - right)}" y2="${coord(top + i * rowH)}" class="grid"/>` : '';
    return bandSep + renderMultilineText(wrapped[i], left - 10, ym, { cls: 'chart-label', extraAttrs: hi ? ' data-focus="true"' : '', lineHeight: 13, baselineOffset: 3.5 });
  }).join('');

  const pointsSvg = data.map((d, i) => {
    const hi = d.highlight === true || chart.highlight === d.label;
    const jitter = ((((i * 19 + 7) % 13) - 6) / 6) * 9.5;
    return `<circle cx="${coord(x(d.r.value))}" cy="${coord(yCenter(d.label) + jitter)}" r="3.4" class="strip-dot${hi ? ' is-highlight' : ''}"${metricAttrs(d.r)}><title>${esc(d.label)}: ${esc(d.r.formatted)}</title></circle>`;
  }).join('');

  const mediansSvg = groupMedians.map((gm) => {
    const ym = yCenter(gm.group);
    const xm = x(gm.median);
    const hi = chart.highlight === gm.group;
    return `<line x1="${coord(xm)}" y1="${coord(ym - 12)}" x2="${coord(xm)}" y2="${coord(ym + 12)}" class="box-median${hi ? ' is-highlight' : ''}"/>`
      + `<text x="${coord(width - right + 10)}" y="${coord(ym + 3.5)}" text-anchor="start" class="chart-value${hi ? ' is-accent' : ''}">${esc(gm.formatted)}</text>`;
  }).join('');

  const xAxis = `<line x1="${coord(left)}" y1="${coord(height - bottom)}" x2="${coord(width - right)}" y2="${coord(height - bottom)}" class="axis"/>`;
  return wrapChartSvg(width, height, chart, plainText, `${gridSvg}${labelsSvg}${xAxis}${pointsSvg}${mediansSvg}`);
}

function renderSmallMultipleLineChart(chart, resolveDatum, plainText) {
  const yFmt = formatAxisFmt(chart);
  const rawSeries = chart.data.map((s, si) => ({
    ...s,
    index: si,
    hi: s.highlight === true || chart.highlight === s.label,
    points: (s.points ?? []).map((p) => ({ ...p, r: resolveDatum(p) })),
  }));
  if (!rawSeries.length || rawSeries.some((s) => !s.points.length || s.points.some((p) => !Number.isFinite(p.r.value)))) {
    throw new Error(`Chart ${chart.title} contains invalid small-multiple-line data.`);
  }
  const allVals = rawSeries.flatMap((s) => s.points.map((p) => p.r.value));
  const minDigits = inferAlignedMinDigits(allVals, yFmt);
  const series = rawSeries.map((s) => ({
    ...s,
    points: s.points.map((p) => {
      if (p.r.metricId) return p;
      const itemFmt = {
        format: p.format ?? yFmt.format,
        input_scale: p.input_scale ?? yFmt.input_scale,
        unit: p.unit ?? yFmt.unit,
        digits: p.digits ?? yFmt.digits,
      };
      const aligned = formatChartNumber(p.r.value, itemFmt, { minDigits });
      return { ...p, r: { ...p.r, formatted: aligned.formatted } };
    }),
  }));

  const xLabels = [...new Set(series.flatMap((s) => s.points.map((p) => p.label)))];
  const xLabelIndexMap = new Map(xLabels.map((lbl, idx) => [lbl, idx]));
  const catFontPx = CHART_CRAFT_TOKENS.typographyPx.categoryLabel;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
  const tickFontPx = CHART_CRAFT_TOKENS.typographyPx.axisTick;

  const yScale = computeAxisScale(allVals, {
    zeroBaseline: chart.zero_baseline,
    minOverride: chart.y_min ?? null,
    maxOverride: chart.y_max ?? null,
    padRatio: 0.12,
    targetTicks: 4,
    label: `${chart.title}:y`,
  });
  const yTickLabels = yScale.ticks.map((v) => formatTickValue(v, yFmt));
  const leftAxisW = Math.max(42, Math.min(76, Math.ceil(Math.max(...yTickLabels.map((t) => estimateTextWidth(t, tickFontPx))) + 12)));

  const width = CHART_SVG_WIDTH;
  const cols = series.length <= 2 ? series.length : (series.length === 4 ? 2 : 3);
  const rowsCount = Math.ceil(series.length / cols);
  const colGap = cols === 3 ? 18 : 22;
  const rowGap = 22;
  const padRight = 10;
  const topPad = 10;
  const bottomPad = 10;
  const panelW = (width - leftAxisW - padRight - colGap * (cols - 1)) / cols;
  const panelH = 134;
  const headerH = 22;
  const footH = 20;
  const innerH = panelH - headerH - footH;
  const height = topPad + rowsCount * panelH + (rowsCount - 1) * rowGap + bottomPad;

  const panelsSvg = series.map((s, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const px0 = leftAxisW + col * (panelW + colGap);
    const py0 = topPad + row * (panelH + rowGap);
    const plotTop = py0 + headerH;
    const plotBot = py0 + headerH + innerH;

    const mapX = (lbl) => px0 + 5 + (panelW - 10) * (xLabels.length <= 1 ? 0.5 : (xLabelIndexMap.get(lbl) ?? -1) / (xLabels.length - 1));
    const mapY = (v) => plotTop + innerH * (1 - (v - yScale.min) / (yScale.max - yScale.min || 1));

    const headerRule = `<line x1="${coord(px0)}" y1="${coord(py0)}" x2="${coord(px0 + panelW)}" y2="${coord(py0)}" style="stroke:${s.hi ? SWISS_PALETTE.accent : SWISS_PALETTE.ruleSubtle};stroke-width:${s.hi ? 1.8 : 1}"/>`;
    const lastPt = s.points.at(-1);
    const endValW = estimateTextWidth(lastPt.r.formatted, valFontPx);
    const titleSvg = `<text x="${coord(px0)}" y="${coord(py0 + 15)}" text-anchor="start" class="panel-title"${s.hi ? ' data-highlight="true"' : ''}>${esc(truncateText(s.label, Math.max(54, panelW - endValW - 10), catFontPx))}</text>`
      + `<text x="${coord(px0 + panelW)}" y="${coord(py0 + 15)}" text-anchor="end" class="chart-value${s.hi ? ' is-accent' : ''}">${esc(lastPt.r.formatted)}</text>`;

    const grid = yScale.ticks.map((v, ti) => {
      const gy = mapY(v);
      const tickTxt = col === 0
        ? `<text x="${coord(px0 - 7)}" y="${coord(gy + 3.5)}" text-anchor="end" class="axis-label">${esc(yTickLabels[ti])}</text>`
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
    const lineStyle = s.hi ? '' : ` style="stroke:${SWISS_PALETTE.inkSecondary};stroke-width:1.6"`;
    const ownLine = `<polyline points="${ownPts}" class="${lineCls}"${lineStyle}/>`
      + `<circle cx="${coord(mapX(s.points[0].label))}" cy="${coord(mapY(s.points[0].r.value))}" r="2.4" class="line-dot"${s.hi ? ` style="stroke:${SWISS_PALETTE.accent}"` : ` style="stroke:${SWISS_PALETTE.inkSecondary}"`}/>`
      + `<circle cx="${coord(mapX(lastPt.label))}" cy="${coord(mapY(lastPt.r.value))}" r="3.2" class="line-dot${s.hi ? ' is-highlight' : ''}"${s.hi ? '' : ` style="fill:${SWISS_PALETTE.inkSecondary};stroke:${SWISS_PALETTE.inkSecondary}"`}${metricAttrs(lastPt.r)}><title>${esc(s.label)} ${esc(lastPt.label)}: ${esc(lastPt.r.formatted)}</title></circle>`;

    const baseAxis = `<line x1="${coord(px0)}" y1="${coord(plotBot)}" x2="${coord(px0 + panelW)}" y2="${coord(plotBot)}" class="axis"/>`;
    const xFoot = `<text x="${coord(px0 + 3)}" y="${coord(plotBot + 14)}" text-anchor="start" class="axis-label">${esc(xLabels[0])}</text>`
      + (xLabels.length > 1 ? `<text x="${coord(px0 + panelW - 3)}" y="${coord(plotBot + 14)}" text-anchor="end" class="axis-label">${esc(xLabels.at(-1))}</text>` : '');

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

  const width = CHART_SVG_WIDTH;
  const height = 352;
  const tickFontPx = CHART_CRAFT_TOKENS.typographyPx.axisTick;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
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
    top: 46,
    right: 24,
    minLeft: 52,
    yTitleY: 16,
    xBenchLabelY: 38,
    tickFontSize: tickFontPx,
    compact: true,
  });
  const { left, right, top, bottom, x, y, yGrid, xTicksSvg, benchSvg, yTitle, xTitle, xAxis } = plane;
  const radius = (s) => 5.5 + 14.5 * Math.sqrt(Math.max(0, s) / maxSize);

  // Bubble size legend neatly positioned in top-right header strip (guaranteed non-overlapping with yTitle)
  const midSize = (minSize + maxSize) / 2;
  const sizeTitle = chart.size_label ?? '气泡大小';
  const yTitleEnd = left + (chart.y_label ? estimateTextWidth(chart.y_label, valFontPx) : 0) + 18;
  const buildSizeLegend = (legendSizes) => {
    let legCursor = width - right;
    const parts = [];
    for (let idx = legendSizes.length - 1; idx >= 0; idx -= 1) {
      const sv = legendSizes[idx];
      const sr = Math.max(3.8, Math.min(9.5, radius(sv) * 0.48));
      const sTxt = formatTickValue(sv, sFmt);
      const txtW = estimateTextWidth(sTxt, tickFontPx);
      legCursor -= txtW;
      parts.push(`<text x="${coord(legCursor)}" y="16" text-anchor="start" class="axis-label">${esc(sTxt)}</text>`);
      legCursor -= (sr * 2 + 4);
      parts.push(`<circle cx="${coord(legCursor + sr)}" cy="12.5" r="${coord(sr)}" class="size-legend-circle"/>`);
      legCursor -= 10;
    }
    const titleStartX = legCursor + 4 - estimateTextWidth(`${sizeTitle}：`, valFontPx);
    parts.push(`<text x="${coord(legCursor + 4)}" y="16" text-anchor="end" class="legend-label">${esc(sizeTitle)}：</text>`);
    return { svg: `<g class="size-legend">${parts.join('')}</g>`, startX: titleStartX };
  };
  let sizeLegend = buildSizeLegend(minSize === maxSize ? [maxSize] : [minSize, midSize, maxSize]);
  if (minSize !== maxSize && sizeLegend.startX < yTitleEnd) {
    sizeLegend = buildSizeLegend([minSize, maxSize]);
  }
  const sizeLegendSvg = sizeLegend.svg;

  let quadSvg = '';
  const quadObstacles = [];
  if (quadrant) {
    const ql = Array.isArray(chart.quadrant_labels)
      ? { top_right: chart.quadrant_labels[0], top_left: chart.quadrant_labels[1], bottom_left: chart.quadrant_labels[2], bottom_right: chart.quadrant_labels[3] }
      : (chart.quadrant_labels ?? { top_right: '高 X · 高 Y', top_left: '低 X · 高 Y', bottom_left: '低 X · 低 Y', bottom_right: '高 X · 低 Y' });
    const qItems = [
      { x: width - right - 6, y: top + 14, anchor: 'end', text: ql.top_right ?? '第一象限' },
      { x: left + 6, y: top + 14, anchor: 'start', text: ql.top_left ?? '第二象限' },
      { x: left + 6, y: height - bottom - 8, anchor: 'start', text: ql.bottom_left ?? '第三象限' },
      { x: width - right - 6, y: height - bottom - 8, anchor: 'end', text: ql.bottom_right ?? '第四象限' },
    ];
    quadSvg = qItems.map((q) => {
      quadObstacles.push(makeTextBox(q.x, q.y, q.text, { anchor: q.anchor, fontSize: valFontPx, height: 13 }));
      return `<text x="${coord(q.x)}" y="${coord(q.y)}" text-anchor="${q.anchor}" class="quadrant-label">${esc(q.text)}</text>`;
    }).join('');
  }

  const avoidLines = [];
  const benchObstacles = [];
  if (Number.isFinite(xBench)) {
    const bx = x(xBench);
    avoidLines.push({ x1: bx, y1: top, x2: bx, y2: height - bottom });
    if (chart.x_benchmark_label) {
      const bw = estimateTextWidth(chart.x_benchmark_label, tickFontPx);
      benchObstacles.push({ x1: bx - bw - 8, y1: top - 12, x2: bx + bw + 8, y2: top + 4 });
    }
  }
  if (Number.isFinite(yBench)) {
    const by = y(yBench);
    avoidLines.push({ x1: left, y1: by, x2: width - right, y2: by });
    if (chart.y_benchmark_label) {
      const bw = estimateTextWidth(chart.y_benchmark_label, tickFontPx);
      benchObstacles.push({ x1: width - right - bw - 8, y1: by - 14, x2: width - right, y2: by + 14 });
    }
  }

  const bubbleObstacles = data.map((d) => {
    const cx = x(d.x.value);
    const cy = y(d.y.value);
    const rad = radius(d.size.value);
    return { x1: cx - rad, y1: cy - rad, x2: cx + rad, y2: cy + rad };
  });
  const obstacles = [...bubbleObstacles, ...quadObstacles, ...benchObstacles];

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
        _obstacle: bubbleObstacles[i],
      });
    }
  });
  const placedLabels = place2DLabels(labelTargets, obstacles, {
    left: left + 4,
    right: width - right - 4,
    top: top + (quadrant ? 22 : 4),
    bottom: height - bottom - (quadrant ? 20 : 4),
  }, { fontSize: valFontPx, avoidLines });

  // Draw larger bubbles behind smaller ones so small bubbles stay clickable/visible
  const drawOrder = data.map((d, i) => ({ d, i, rad: radius(d.size.value) })).sort((a, b) => b.rad - a.rad);
  const bubblesSvg = drawOrder.map(({ d, rad }) => {
    const hi = d.highlight === true || chart.highlight === d.label;
    return `<circle cx="${coord(x(d.x.value))}" cy="${coord(y(d.y.value))}" r="${coord(rad)}" class="bubble${hi ? ' is-highlight' : ''}"><title>${esc(d.label)}: ${esc(d.x.formatted)}, ${esc(d.y.formatted)}, ${esc(sizeTitle)}=${esc(d.size.formatted)}</title></circle>`;
  }).join('');

  const labelsSvg = placedLabels.map((p) => {
    let leader = '';
    if (p.needsLeader) {
      const edgeX = Math.max(p.box.x1, Math.min(p.box.x2, p.cx));
      const edgeY = Math.max(p.box.y1, Math.min(p.box.y2, p.cy));
      const dx = edgeX - p.cx;
      const dy = edgeY - p.cy;
      const len = Math.hypot(dx, dy) || 1;
      const startX = p.cx + (dx / len) * (p.r + 2);
      const startY = p.cy + (dy / len) * (p.r + 2);
      const endX = edgeX - (dx / len) * 2;
      const endY = edgeY - (dy / len) * 2;
      if (Math.hypot(endX - startX, endY - startY) >= 4) {
        leader = `<line x1="${coord(startX)}" y1="${coord(startY)}" x2="${coord(endX)}" y2="${coord(endY)}" class="leader-line"/>`;
      }
    }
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
    if (k === 'start' || k === 'total' || k === 'subtotal') {
      startY = 0;
      endY = s.r.value;
      running = endY;
    } else {
      startY = running;
      endY = running + s.r.value;
      running = endY;
    }
    const isTotal = k === 'start' || k === 'total' || k === 'subtotal';
    const itemFmt = {
      format: s.format ?? fmt.format,
      input_scale: s.input_scale ?? fmt.input_scale,
      unit: s.unit ?? fmt.unit,
      digits: s.digits ?? fmt.digits,
    };
    const displayFmt = formatChartNumber(s.r.value, itemFmt, { signed: !isTotal }).formatted;
    return { ...s, i, startY, endY, isTotal, displayFmt };
  });

  const width = CHART_SVG_WIDTH;
  const height = 298;
  const tickFontPx = CHART_CRAFT_TOKENS.typographyPx.axisTick;
  const allVals = steps.flatMap((s) => [0, s.startY, s.endY]);
  const yScale = computeAxisScale(allVals, {
    zeroBaseline: true,
    minOverride: chart.y_min ?? null,
    maxOverride: chart.y_max ?? null,
    padRatio: 0.16,
    targetTicks: 5,
    label: `${chart.title}:y`,
  });

  const yTickLabels = yScale.ticks.map((v) => formatTickValue(v, fmt));
  const left = Math.max(54, Math.min(106, Math.ceil(Math.max(...yTickLabels.map((t) => estimateTextWidth(t, tickFontPx))) + 14)));
  const right = 16;
  const legend = renderWrappingLegend([
    { label: '期初 / 合计', cls: 'bar is-total' },
    { label: '正向贡献', cls: 'bar is-highlight is-waterfall-pos' },
    { label: '负向损耗', cls: 'bar is-negative' },
  ], { xStart: left, xEnd: width - right, yStart: 14, compact: true });

  const top = legend.bottomY + (chart.y_label ? 20 : 10);
  const bottom = 48;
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
    tickGap: 7,
    baselineOffset: 3.5,
  });

  const slotW = plotW / steps.length;
  const barW = Math.min(44, Math.max(18, slotW * 0.60));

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
      : (s.r.value >= 0 ? 'bar is-highlight is-waterfall-pos' : 'bar is-negative');
    const valCls = s.isTotal
      ? 'chart-value'
      : (s.r.value >= 0 ? 'chart-value is-strong' : 'chart-value is-negative');
    const labelAbove = s.isTotal ? s.endY >= 0 : s.r.value >= 0;
    const labelY = labelAbove ? Math.max(top + 10, yTop - 6) : Math.min(height - bottom - 5, yBot + 13);
    const wrappedX = wrapLabelLines(s.label, Math.max(48, slotW - 6), tickFontPx, 2);
    const xLbl = renderMultilineText(wrappedX, cx, height - bottom + (wrappedX.length > 1 ? 18 : 14), {
      anchor: 'middle',
      cls: 'axis-label',
      lineHeight: 12.5,
      baselineOffset: 3.5,
    });
    return `<rect x="${coord(bx)}" y="${coord(yTop)}" width="${coord(barW)}" height="${coord(bh)}" class="${barCls}"${metricAttrs(s.r)}><title>${esc(s.label)}: ${esc(s.displayFmt)}</title></rect>`
      + `<text x="${coord(cx)}" y="${coord(labelY)}" text-anchor="middle" class="${valCls}">${esc(s.displayFmt)}</text>`
      + xLbl;
  }).join('');

  const yTitle = chart.y_label ? `<text x="${coord(left)}" y="${coord(top - 10)}" text-anchor="start" class="axis-title">${esc(chart.y_label)}</text>` : '';
  const zeroAxis = `<line x1="${coord(left)}" y1="${coord(zeroY)}" x2="${coord(width - right)}" y2="${coord(zeroY)}" class="axis"/>`;

  return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${yGrid}${yTitle}${connectors}${bars}${zeroAxis}`);
}

function renderFunnelChart(chart, resolveDatum, plainText) {
  const { stages: steps, maxBarVal, worstStepIdx } = deriveFunnelStages(chart, resolveDatum);
  const width = CHART_SVG_WIDTH;
  const catFontPx = CHART_CRAFT_TOKENS.typographyPx.categoryLabel;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
  const tickFontPx = CHART_CRAFT_TOKENS.typographyPx.axisTick;
  const { left, wrapped } = computeLeftMargin(steps.map((d) => d.label), 136, 74, 152, catFontPx);

  const maxStepW = Math.max(120, ...steps.filter((_, i) => i > 0).map((s) => estimateTextWidth(s.stepText, tickFontPx)));
  const railW = Math.max(150, Math.min(182, Math.ceil(maxStepW + 18)));
  const rightRailX = width - railW;
  const maxValW = Math.max(76, ...steps.map((s) => estimateTextWidth(s.valText, valFontPx)));
  const maxBarW = Math.max(120, rightRailX - left - maxValW - 18);

  const top = 28;
  const bottom = 16;
  const barH = 24;
  const gapH = 18;
  const rowStride = barH + gapH;
  const height = Math.max(166, top + steps.length * barH + Math.max(0, steps.length - 1) * gapH + bottom);

  const barW = (val) => Math.max(5, (maxBarW * val) / maxBarVal);

  // Header labels
  const headers = `<text x="${coord(left)}" y="14" text-anchor="start" class="axis-title">阶段留存规模（占首阶段比例）</text>`
    + `<text x="${coord(rightRailX + 8)}" y="14" text-anchor="start" class="axis-title">环节转化 / 流失</text>`;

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
    const stepDisplay = i > 0 ? truncateText(s.stepText, railW - 14, tickFontPx) : '';
    const stepCallout = i > 0
      ? `<text x="${coord(rightRailX + 8)}" y="${coord(yTop - gapH / 2 + 3.5)}" text-anchor="start" class="${i === worstStepIdx ? 'chart-value is-negative' : 'axis-label'}"${i === worstStepIdx ? ' style="font-size:10px"' : ''}>${esc(stepDisplay)}</text>`
      : '';
    return renderMultilineText(wrapped[i], left - 10, yMid, { cls: 'chart-label', extraAttrs: hi ? ' data-focus="true"' : '', lineHeight: 13, baselineOffset: 3.5 })
      + `<rect x="${coord(left)}" y="${coord(yTop)}" width="${coord(w)}" height="${barH}" style="fill:${fill}"${metricAttrs(s.r)}><title>${esc(s.label)}: ${esc(s.valText)}</title></rect>`
      + `<text x="${coord(left + w + 7)}" y="${coord(yMid + 3.5)}" text-anchor="start" class="${valCls}">${esc(s.valText)}</text>`
      + stepCallout;
  }).join('');

  return wrapChartSvg(width, height, chart, plainText, `${headers}${flows}${railRule}${baseline}${stagesSvg}`);
}

function renderComboBarLineChart(chart, _resolveDatum, plainText) {
  const barFmt = formatAxisFmt(chart, 'bar');
  const lineFmt = formatAxisFmt(chart, 'line');
  const barLabel = chart.bar_label ?? '规模（左轴）';
  const lineLabel = chart.line_label ?? '效率（右轴）';

  const rawData = chart.data.map((d) => ({
    ...d,
    barNum: Number(d.bar ?? d.bar_value ?? d.value),
    lineNum: Number(d.line ?? d.line_value),
  }));
  if (!rawData.length || rawData.some((d) => !Number.isFinite(d.barNum) || !Number.isFinite(d.lineNum))) {
    throw new Error(`Chart ${chart.title} contains empty or non-finite combo-bar-line data.`);
  }
  const barMinDigits = inferAlignedMinDigits(rawData.map((d) => d.barNum), barFmt);
  const lineMinDigits = inferAlignedMinDigits(rawData.map((d) => d.lineNum), lineFmt);
  const data = rawData.map((d) => ({
    ...d,
    bar: formatChartNumber(d.barNum, barFmt, { minDigits: barMinDigits }),
    line: formatChartNumber(d.lineNum, lineFmt, { minDigits: lineMinDigits }),
  }));

  const width = CHART_SVG_WIDTH;
  const height = 306;
  const tickFontPx = CHART_CRAFT_TOKENS.typographyPx.axisTick;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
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
    padRatio: 0.2,
    targetTicks: 5,
    label: `${chart.title}:line`,
  });

  const leftTickLabels = barScale.ticks.map((v) => formatTickValue(v, barFmt));
  const rightTickLabels = lineScale.ticks.map((v) => formatTickValue(v, lineFmt));
  const left = Math.max(48, Math.min(96, Math.ceil(Math.max(...leftTickLabels.map((t) => estimateTextWidth(t, tickFontPx))) + 14)));
  const right = Math.max(48, Math.min(96, Math.ceil(Math.max(...rightTickLabels.map((t) => estimateTextWidth(t, tickFontPx))) + 14)));

  const legend = renderWrappingLegend([
    { label: `${barLabel}（左轴）`, cls: 'bar', fill: SWISS_PALETTE.comboBarNeutral },
    { label: `${lineLabel}（右轴）`, cls: 'line', kind: 'line' },
  ], { xStart: left, xEnd: width - right, yStart: 14, compact: true });

  const top = legend.bottomY + 20;
  const bottom = 44;
  const plotW = width - left - right;
  const plotH = height - top - bottom;

  const slotW = plotW / data.length;
  const barW = Math.min(40, Math.max(14, slotW * 0.54));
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
    tickGap: 7,
    baselineOffset: 3.5,
  });

  const rightAxis = `<line x1="${coord(width - right)}" y1="${coord(top)}" x2="${coord(width - right)}" y2="${coord(base)}" class="grid"/>`
    + lineScale.ticks.map((v, i) => (
      `<text x="${coord(width - right + 7)}" y="${coord(yLine(v) + 3.5)}" text-anchor="start" class="axis-label axis-label-right">${esc(rightTickLabels[i])}</text>`
    )).join('');

  const axisTitles = `<text x="${coord(left)}" y="${coord(top - 10)}" text-anchor="start" class="axis-title">${esc(barLabel)}</text>`
    + `<text x="${coord(width - right)}" y="${coord(top - 10)}" text-anchor="end" class="axis-title axis-title-right">${esc(lineLabel)}</text>`;

  const lineSegments = data.slice(0, -1).map((d, i) => ({
    x1: xCenter(i),
    y1: yLine(d.line.value),
    x2: xCenter(i + 1),
    y2: yLine(data[i + 1].line.value),
  }));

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
    const isDarkBar = v < 0 && hi;
    barGeom[i] = { rectY, rectH, isDarkBar };
    const barFill = v < 0
      ? (hi ? SWISS_PALETTE.accent : SWISS_PALETTE.accentLight)
      : (hi ? SWISS_PALETTE.comboBarHighlight : SWISS_PALETTE.comboBarNeutral);
    const barTextColor = isDarkBar ? SWISS_PALETTE.surface : SWISS_PALETTE.ink;
    const lineY = yLine(d.line.value);
    const dotClearBox = { x1: cx - 7, y1: lineY - 7, x2: cx + 7, y2: lineY + 7 };
    let barValInside = '';
    if (rectH >= 20 && barW >= estimateTextWidth(d.bar.formatted, tickFontPx) + 6) {
      const candidates = v >= 0
        ? [zeroY - 6, rectY + 13]
        : [rectY + rectH - 5, zeroY + 13];
      const chosenY = candidates.find((candY) => {
        if (candY < rectY + 11 || candY > rectY + rectH - 3) return false;
        const txtBox = makeTextBox(cx, candY, d.bar.formatted, { anchor: 'middle', fontSize: tickFontPx, height: 11 });
        if (boxesOverlap(txtBox, dotClearBox, 1)) return false;
        if (lineSegments.some((seg) => segmentIntersectsBox(seg.x1, seg.y1, seg.x2, seg.y2, txtBox, 1.5))) return false;
        return true;
      });
      if (chosenY != null) {
        placedBarTextY[i] = chosenY;
        barValInside = `<text x="${coord(cx)}" y="${coord(chosenY)}" text-anchor="middle" style="font-size:10px;font-weight:550;fill:${barTextColor}">${esc(d.bar.formatted)}</text>`;
      }
    }
    return `<rect x="${coord(bx)}" y="${coord(rectY)}" width="${coord(barW)}" height="${coord(rectH)}" class="bar" style="fill:${barFill}"><title>${esc(d.label)} ${esc(barLabel)}: ${esc(d.bar.formatted)}</title></rect>${barValInside}`;
  }).join('');

  const polyPts = data.map((d, i) => `${coord(xCenter(i))},${coord(yLine(d.line.value))}`).join(' ');
  const showAllLineLabels = data.length <= 8;
  const placedLineBoxes = [];
  const lineDots = data.map((d, i) => {
    const cx = xCenter(i);
    const cy = yLine(d.line.value);
    const hi = d.highlight === true || chart.highlight === d.label;
    const showLbl = showAllLineLabels || hi || i === 0 || i === data.length - 1;
    const isValley = i > 0 && i < data.length - 1
      && data[i - 1].line.value > d.line.value
      && data[i + 1].line.value > d.line.value;
    let ly;
    if (isValley && cy + 16 <= base - 4 && (placedBarTextY[i] == null || Math.abs((cy + 16) - placedBarTextY[i]) >= 15)) {
      ly = cy + 16;
    } else {
      ly = cy - 9 >= top + 11 ? cy - 9 : cy + 16;
    }
    if (placedBarTextY[i] != null && Math.abs(ly - placedBarTextY[i]) < 15) {
      ly = ly < cy ? Math.min(base - 4, cy + 16) : Math.max(top + 11, cy - 10);
    }
    const bg = barGeom[i];
    const overlapsDarkBar = (candY) => bg.isDarkBar && (candY - 10 < bg.rectY + bg.rectH + 2) && (candY + 2 > bg.rectY - 2);
    let labelStyle = '';
    if (overlapsDarkBar(ly)) {
      const belowBar = bg.rectY + bg.rectH + 13;
      const aboveBar = bg.rectY - 7;
      if (belowBar <= base - 2 && (placedBarTextY[i] == null || Math.abs(belowBar - placedBarTextY[i]) >= 15)) {
        ly = belowBar;
      } else if (aboveBar >= top + 11 && (placedBarTextY[i] == null || Math.abs(aboveBar - placedBarTextY[i]) >= 15)) {
        ly = aboveBar;
      } else {
        labelStyle = ` style="fill:${SWISS_PALETTE.surface}"`;
      }
    }
    if (showLbl) {
      const box = makeTextBox(cx, ly, d.line.formatted, { anchor: 'middle', fontSize: valFontPx, height: 13 });
      if (placedLineBoxes.some((pb) => boxesOverlap(box, pb, 2))) {
        const altY = ly < cy ? Math.min(base - 4, cy + 16) : Math.max(top + 11, cy - 10);
        if (placedBarTextY[i] == null || Math.abs(altY - placedBarTextY[i]) >= 15) {
          ly = altY;
        }
      }
      placedLineBoxes.push(makeTextBox(cx, ly, d.line.formatted, { anchor: 'middle', fontSize: valFontPx, height: 13 }));
    }
    return `<circle cx="${coord(cx)}" cy="${coord(cy)}" r="${hi ? 4.4 : 3.2}" class="line-dot${hi ? ' is-highlight' : ''}"><title>${esc(d.label)} ${esc(lineLabel)}: ${esc(d.line.formatted)}</title></circle>`
      + (showLbl ? `<text x="${coord(cx)}" y="${coord(ly)}" text-anchor="middle" class="chart-value${hi ? ' is-accent' : ''}"${labelStyle}>${esc(d.line.formatted)}</text>` : '');
  }).join('');

  const xLabels = data.map((d, i) => {
    const wrappedX = wrapLabelLines(d.label, Math.max(40, slotW - 4), tickFontPx, 2);
    return renderMultilineText(wrappedX, xCenter(i), base + (wrappedX.length > 1 ? 18 : 14), { anchor: 'middle', cls: 'axis-label', lineHeight: 12.5, baselineOffset: 3.5 });
  }).join('');

  const zeroAxis = `<line x1="${coord(left)}" y1="${coord(zeroY)}" x2="${coord(width - right)}" y2="${coord(zeroY)}" class="axis"/>`;
  const bottomFrame = barHasNeg && Math.abs(zeroY - base) > 2
    ? `<line x1="${coord(left)}" y1="${coord(base)}" x2="${coord(width - right)}" y2="${coord(base)}" class="grid"/>`
    : '';

  return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${leftGrid}${rightAxis}${axisTitles}${bottomFrame}${barsSvg}${zeroAxis}<polyline points="${polyPts}" class="line"/>${lineDots}${xLabels}`);
}

function renderGroupedBarChart(chart, resolveDatum, plainText) {
  const fmt = formatAxisFmt(chart);
  const rawGroups = chart.data.map((d) => ({
    label: d.label,
    sub: d.sub ?? null,
    items: (d.values ?? d.bars ?? d.segments ?? []).map((s) => ({
      raw: s,
      series: String(s.series ?? s.label ?? ''),
      r: resolveDatum(s),
      highlight: s.highlight === true,
    })),
  }));
  if (!rawGroups.length || rawGroups.some((g) => !g.items.length || g.items.some((s) => !Number.isFinite(s.r.value)))) {
    throw new Error(`Chart ${chart.title} contains invalid grouped-bar data.`);
  }

  const allValsFlat = rawGroups.flatMap((g) => g.items.map((s) => s.r.value));
  const hasNeg = allValsFlat.some((v) => v < 0);
  const minDigits = inferAlignedMinDigits(allValsFlat, fmt);
  const groups = rawGroups.map((g) => ({
    ...g,
    items: g.items.map((it) => {
      if (it.r.metricId) return it;
      const itemFmt = {
        format: it.raw.format ?? fmt.format,
        input_scale: it.raw.input_scale ?? fmt.input_scale,
        unit: it.raw.unit ?? fmt.unit,
        digits: it.raw.digits ?? fmt.digits,
      };
      const aligned = formatChartNumber(it.r.value, itemFmt, { minDigits });
      return { ...it, r: { ...it.r, formatted: aligned.formatted } };
    }),
  }));

  const seriesNames = [...new Set(groups.flatMap((g) => g.items.map((s) => s.series)))];
  const useMineral = shouldUseMineralPalette(chart, seriesNames.length);
  const explicitHiSeries = chart.highlight_series != null && seriesNames.includes(chart.highlight_series)
    ? chart.highlight_series
    : null;
  const hiSeries = useMineral ? explicitHiSeries : (chart.highlight_series ?? seriesNames[0]);
  const nonHiPal = useMineral
    ? MINERAL_NON_VERMILION.map((entry) => entry.hex)
    : SWISS_PALETTE.groupedNonHighlight; // ['#D6D6CE', '#8D8D86', '#BDBDB5', '#E6E6DE']
  const nonHiIndexMap = new Map(seriesNames.filter((n) => n !== hiSeries).map((n, idx) => [n, idx]));
  const nonHiColorMap = new Map(seriesNames.filter((n) => n !== hiSeries).map((name) => {
    const idx = nonHiIndexMap.get(name) ?? 0;
    return [name, useMineral ? nonHiPal[idx % nonHiPal.length] : nonHiPal[Math.min(Math.max(0, idx), nonHiPal.length - 1)]];
  }));
  // Mode 1 (<=3 series or grayscale lock): all-positive uses groupedSeries ['#D6D6CE', '#8D8D86', '#AE3A28'];
  // >=4 unordered parallel series automatically uses OKLCH low-chroma mineral palette;
  // when negative values exist, vermilion (#AE3A28 / #DFB6AE) is reserved strictly for negatives!
  const seriesColor = (name, val = 1) => {
    if (hasNeg) {
      if (val < 0) return name === hiSeries ? SWISS_PALETTE.accent : SWISS_PALETTE.accentLight;
      if (name === hiSeries) return SWISS_PALETTE.inkDeep;
      return nonHiColorMap.get(name) ?? nonHiPal[nonHiPal.length - 1];
    }
    if (hiSeries != null && name === hiSeries) return SWISS_PALETTE.accent;
    return nonHiColorMap.get(name) ?? nonHiPal[nonHiPal.length - 1];
  };
  const groupItemMaps = groups.map((g) => {
    const map = new Map();
    for (const it of g.items) {
      if (!map.has(it.series)) map.set(it.series, it);
    }
    return map;
  });

  const width = CHART_SVG_WIDTH;
  const catFontPx = CHART_CRAFT_TOKENS.typographyPx.categoryLabel;
  const valFontPx = CHART_CRAFT_TOKENS.typographyPx.valueLabel;
  const tickFontPx = CHART_CRAFT_TOKENS.typographyPx.axisTick;
  const horizontal = chart.orientation === 'horizontal';

  if (horizontal) {
    const { left: labelColW, wrapped } = computeLeftMargin(groups.map((g) => g.label), 148, 72, 168, catFontPx);
    const allItems = groups.flatMap((g) => g.items);
    const negLabels = allItems.filter((s) => s.r.value < 0).map((s) => s.r.formatted);
    const posLabels = allItems.filter((s) => s.r.value >= 0).map((s) => s.r.formatted);
    const negReserve = computeNegativeLeftReserve(negLabels, valFontPx, 16);
    const plotLeft = labelColW + negReserve;
    const maxPosW = posLabels.length
      ? Math.max(42, ...posLabels.map((s) => estimateTextWidth(s, valFontPx)))
      : 26;
    const right = Math.max(hasNeg ? 36 : 54, Math.ceil(maxPosW + 16));

    const scale = computeAxisScale(allValsFlat, {
      zeroBaseline: true,
      minOverride: chart.x_min ?? null,
      maxOverride: chart.x_max ?? null,
      padRatio: 0.06,
      label: `${chart.title}:x`,
    });
    const legend = renderWrappingLegend(
      seriesNames.map((name) => ({ label: name, cls: 'bar', fill: seriesColor(name, 1) })),
      { xStart: labelColW, xEnd: width - 12, yStart: 14, compact: true },
    );
    const top = legend.bottomY + 6;
    const showBottomTicks = hasNeg || chart.x_min != null || chart.x_max != null;
    const bottom = showBottomTicks ? 26 : 16;
    const subBarH = 14;
    const subGap = 3;
    const groupH = seriesNames.length * subBarH + (seriesNames.length - 1) * subGap;
    const groupPad = 14;
    const stride = groupH + groupPad;
    const height = Math.max(160, top + groups.length * stride + bottom);
    const plotW = Math.max(160, width - plotLeft - right);
    const x = (v) => plotLeft + (plotW * (v - scale.min)) / (scale.max - scale.min || 1);
    const zeroX = x(clampZero(scale));

    const gridSvg = showBottomTicks
      ? renderVerticalGrid(
        scale.ticks,
        scale.ticks.map((v) => formatTickValue(v, fmt)),
        { top, bottom, height, x, zeroAxis: true, labelBottomOffset: 8 },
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
        const valX = v >= 0 ? bx + bw + 5 : bx - 5;
        const valAnchor = v >= 0 ? 'start' : 'end';
        const valCls = v < 0
          ? (isHi ? 'chart-value is-negative' : 'chart-value is-muted')
          : (isHi ? (hasNeg ? 'chart-value is-strong' : 'chart-value is-accent') : 'axis-label');
        return `<rect x="${coord(bx)}" y="${coord(by)}" width="${coord(bw)}" height="${subBarH}" style="fill:${seriesColor(sName, v)}"${metricAttrs(item.r)}><title>${esc(g.label)} · ${esc(sName)}: ${esc(item.r.formatted)}</title></rect>`
          + `<text x="${coord(valX)}" y="${coord(by + subBarH - 2.5)}" text-anchor="${valAnchor}" class="${valCls}" style="font-size:10px">${esc(item.r.formatted)}</text>`;
      }).join('');
      return renderMultilineText(wrapped[gi], labelColW - 10, yMid, { cls: 'chart-label', extraAttrs: ' data-focus="true"', lineHeight: 13, baselineOffset: 3.5 }) + bars;
    }).join('');
    const baseline = `<line x1="${coord(zeroX)}" y1="${coord(top - 4)}" x2="${coord(zeroX)}" y2="${coord(height - bottom)}" class="axis"/>`;
    return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${gridSvg}${rows}${baseline}`);
  }

  // Vertical clustered bars (exact Mode 1 696px proportions + open-whitespace vertical callout)
  const callouts = normalizeChartCallouts(chart);
  const hasCallout = callouts.length > 0;
  const hasSubs = groups.some((g) => Boolean(g.sub));
  const yScale = computeAxisScale(allValsFlat, {
    zeroBaseline: true,
    minOverride: chart.y_min ?? null,
    maxOverride: chart.y_max ?? null,
    padRatio: hasCallout ? 0.36 : (hasNeg ? 0.22 : 0.14),
    targetTicks: 5,
    label: `${chart.title}:y`,
  });
  const yTickLabels = yScale.ticks.map((v) => formatTickValue(v, fmt));
  const left = Math.max(42, Math.min(98, Math.ceil(Math.max(...yTickLabels.map((t) => estimateTextWidth(t, tickFontPx))) + 14)));
  const right = 16;
  const legend = renderWrappingLegend(
    seriesNames.map((name) => ({ label: name, cls: 'bar', fill: seriesColor(name, 1) })),
    { xStart: left, xEnd: width - right, yStart: 14, compact: true },
  );

  const top = legend.bottomY + (chart.y_label ? 20 : 8) + (hasCallout ? 18 : 0);
  const bottom = hasNeg ? 54 : (hasSubs ? 42 : 44);
  const height = hasNeg ? 302 : (hasCallout ? 278 : 258);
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
    tickGap: 7,
    baselineOffset: 3.5,
  });

  const slotW = plotW / groups.length;
  const groupPad = Math.max(18, slotW * 0.24);
  const usableGroupW = Math.max(24, slotW - groupPad);
  const intraGap = 3;
  const barW = Math.min(30, Math.max(10, (usableGroupW - intraGap * (seriesNames.length - 1)) / seriesNames.length));
  const totalClusterW = barW * seriesNames.length + intraGap * (seriesNames.length - 1);
  const maxValW = Math.max(...groups.flatMap((g) => g.items.map((s) => estimateTextWidth(s.r.formatted, tickFontPx))));
  const showAllVals = barW + intraGap >= maxValW + 2;

  const barMeta = [];
  const avoidBoxes = [];
  const clusters = groups.map((g, gi) => {
    const cx = left + (gi + 0.5) * slotW;
    const x0 = cx - totalClusterW / 2;
    const itemMap = groupItemMaps[gi];
    const bars = seriesNames.map((sName, si) => {
      const item = itemMap.get(sName);
      if (!item) return '';
      const v = item.r.value;
      const bx = x0 + si * (barW + intraGap);
      const bCenterX = bx + barW / 2;
      const vY = y(v);
      const rectY = v >= 0 ? Math.min(vY, zeroY) : zeroY;
      const rectH = Math.max(2, Math.abs(vY - zeroY));
      const isHi = sName === hiSeries;
      const showLbl = showAllVals || isHi;
      const lblY = v >= 0
        ? Math.max(top + 11, rectY - 4.5)
        : Math.min(base + 4, rectY + rectH + 12);
      const valCls = v < 0
        ? (isHi ? 'chart-value is-negative' : 'chart-value is-muted')
        : (isHi ? (hasNeg ? 'chart-value is-strong' : 'chart-value is-accent') : 'axis-label');
      if (showLbl) {
        avoidBoxes.push(makeTextBox(bCenterX, lblY, item.r.formatted, { anchor: 'middle', fontSize: tickFontPx, height: 12 }));
      }
      barMeta.push({ group: g.label, series: sName, cx: bCenterX, rectY, rectH, lblY, showLbl, isHi, v });
      return `<rect x="${coord(bx)}" y="${coord(rectY)}" width="${coord(barW)}" height="${coord(rectH)}" style="fill:${seriesColor(sName, v)}"${metricAttrs(item.r)}><title>${esc(g.label)} · ${esc(sName)}: ${esc(item.r.formatted)}</title></rect>`
        + (showLbl ? `<text x="${coord(bCenterX)}" y="${coord(lblY)}" text-anchor="middle" class="${valCls}" style="font-size:10px;${isHi ? 'font-weight:600' : 'font-weight:450'}">${esc(item.r.formatted)}</text>` : '');
    }).join('');
    if (g.sub) {
      const xMain = `<text x="${coord(cx)}" y="${coord(base + 18)}" text-anchor="middle" class="chart-label" data-focus="true">${esc(truncateText(g.label, Math.max(54, slotW - 6), catFontPx))}</text>`;
      const xSub = `<text x="${coord(cx)}" y="${coord(base + 31)}" text-anchor="middle" class="axis-label">${esc(truncateText(g.sub, Math.max(54, slotW - 6), tickFontPx))}</text>`;
      return bars + xMain + xSub;
    }
    const wrappedX = wrapLabelLines(g.label, Math.max(58, slotW - 8), catFontPx, 2);
    const xLblOffset = hasNeg ? (wrappedX.length > 1 ? 24 : 20) : (wrappedX.length > 1 ? 18 : 14);
    const xLbl = renderMultilineText(wrappedX, cx, base + xLblOffset, {
      anchor: 'middle',
      cls: 'chart-label',
      extraAttrs: ' data-focus="true"',
      lineHeight: 13,
      baselineOffset: 3.5,
    });
    return bars + xLbl;
  }).join('');

  // Render open-whitespace editorial callouts with vertical pointer hairlines stopping strictly above numeric bar labels
  const calloutParts = [];
  for (const c of callouts) {
    const targetBar = barMeta.find((b) => b.group === c.target && (!c.series || b.series === c.series))
      ?? barMeta.findLast((b) => b.isHi)
      ?? barMeta.at(-1);
    if (!targetBar) continue;
    const tipY = targetBar.showLbl ? targetBar.lblY - 13 : targetBar.rectY - 6;
    const placed = renderVerticalEditorialCallout({
      targetX: targetBar.cx,
      tipY,
      text: c.text,
      subtext: c.subtext ?? null,
      accent: !hasNeg || targetBar.v < 0,
      bounds: { left: left + 4, right: width - right, top: legend.bottomY + 4, bottom: base - 4 },
      avoidBoxes,
    });
    avoidBoxes.push(placed.box);
    calloutParts.push(placed.svg);
  }

  const yTitle = chart.y_label ? `<text x="${coord(left)}" y="${coord(top - 10)}" text-anchor="start" class="axis-title">${esc(chart.y_label)}</text>` : '';
  const zeroAxis = `<line x1="${coord(left)}" y1="${coord(zeroY)}" x2="${coord(width - right)}" y2="${coord(zeroY)}" class="axis"/>`;

  return wrapChartSvg(width, height, chart, plainText, `${legend.svg}${yGrid}${yTitle}${clusters}${calloutParts.join('')}${zeroAxis}`);
}

export function renderChartSvg(chart, { resolveDatum, plainText, chartIndex = null }) {
  const reqScales = [chart.scale, chart.x_scale, chart.y_scale].filter((s) => s != null);
  for (const s of reqScales) {
    resolveScaleType(s, 'linear', `${chart.title}:scale`);
  }
  if (reqScales.includes('log') && !LOG_SUPPORTED_CHARTS.has(chart.type)) {
    throw new Error(`Logarithmic axis scale is not supported for chart type "${chart.type}". Supported types: ${[...LOG_SUPPORTED_CHARTS].join(', ')}.`);
  }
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
