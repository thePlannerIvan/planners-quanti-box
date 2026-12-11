/**
 * Calibrated judgment-title consistency rules shared by `check` and `render`.
 *
 * Allows concise scannable headlines (recommended <=22 full-width chars) across
 * hero, executive conclusions, and sections while preserving strict judgment_id
 * anchoring, action_status alignment, bound metric anchoring, and directional
 * polarity consistency with the referenced judgment card.
 */

const RECOMMENDED_SHORT_TITLE_UNITS = 22;
const METRIC_TOKEN_RE = /\{\{metric:([a-z][a-z0-9_-]*)\}\}/g;

const CLAUSE_NEGATION_RE = /(?:不|未|无|非|勿|切勿|莫|免|并非|并不|并未|没有|无法|不能|不足以|难言|难以|暂不|暂缓|暂停|暂未|尚不|尚未|停止|避免|禁止|无需|不等同|不代表|不意味)|\b(?:not|no|never|cannot|can't|won't|don't|doesn't|didn't|without|fail(?:s|ed)?\s+to|unable\s+to|insufficient\s+to|avoid|stop)\b/i;
const DIRECT_NEGATION_SUFFIX_RE = /(?:并未|没有|并不|并非|暂未|尚无|未|不|无|not\s+|never\s+|doesn't\s+|don't\s+|didn't\s+|no\s+)$/i;

const DIRECT_ACTION_RE = /(?:(?:立即|立刻|马上|直接|全面|全量)(?:加码|投入|投放|上线|推行|推进|执行|落地|重分配|重配|切换|扩量|扩大|铺开|放量|涨价|降价|调整预算|转向|采纳|实施|行动|决策))|(?:建议|应|可)直接(?:执行|落地|行动|决策|投放|上线|加码|重配)|\b(?:immediately|directly)\s+(?:launch|roll\s*out|scale|shift|reallocate|invest|execute|act)\b|\bfull\s+rollout\b/gi;
const SKIP_TEST_ROLLOUT_RE = /(?:(?:跳过|无需)(?:小步)?(?:验证|测试)(?:并|后)?(?:直接|立即)?(?:全面|全量)?(?:上线|推行|铺开|放量|投放|切换|落地|执行))|(?:(?:立即|立刻|直接)(?:全面|全量)(?:上线|推行|铺开|放量|投放|切换|落地|执行))|(?:全面放量|全量上线|全量铺开|直接全量)|\b(?:skip\s+(?:pilot|test|testing)|immediate\s+full\s+rollout)\b/gi;
const NO_ACTION_REFUSAL_RE = /(?:暂不行动|不建议行动|维持观察不动|暂缓一切动作|数据不足无法决策|暂无法决策|无需任何行动|停止推进)|\b(?:no\s+action|do\s+not\s+act|insufficient\s+data\s+to\s+act)\b/gi;

const UNSUPPORTED_RE = /(?:不足以(?:支持|说明|证明|判断|排名|支撑|证实|确认)|无法(?:支持|说明|证明|判断|确认|排名|排除)|不能(?:说明|证明|支持|判断|代表|等同|据此)|尚不足以|暂难(?:判断|排名|支持|确认|得出)|暂不支持|未见显著|无显著差异|未达显著|不显著|不成立|未成立|无明显差异|未见明显|难言(?:更优|优势|领先|差异)|不构成(?:优势|差异|支持)|不足以支撑|不支持(?:渠道)?(?:优劣)?排名)|\b(?:insufficient\s+to|cannot\s+(?:support|prove|confirm|rank)|does\s+not\s+(?:support|prove|indicate|show)|not\s+(?:statistically\s+)?significant|no\s+significant\s+difference|unsupported|inconclusive)\b/gi;
const SUPPORTED_RE = /(?:(?:足以|充分|明确)(?:支持|说明|证明|确认|支撑)|已(?:证实|确认|验证)(?:成立|优势|差异|有效)|支持(?:渠道)?(?:优劣)?排名|显著成立|具有显著优势|显著优于|已证明有效)|\b(?:sufficient\s+to\s+support|clearly\s+supports?|confirms?\s+(?:a\s+)?significant|statistically\s+significant|proven\s+superior)\b/gi;

const TREND_UP_RE = /(?:上升|上涨|增长|提升|提高|走高|攀升|激增|飙升|扩张|扩大|上扬|正增长|正相关|正向相关|正向驱动|正向显著)|\b(?:increas(?:ed|es|ing)?|rose|ris(?:es|ing)|grew|grow(?:s|th|ing)?|upward|positive\s+(?:growth|trend|correlation|lift))\b/gi;
const TREND_DOWN_RE = /(?:下降|下跌|下滑|减少|降低|走低|回落|萎缩|缩水|暴跌|骤降|收缩|下行|负增长|负相关|负向相关|负向驱动|负向显著)|\b(?:decreas(?:ed|es|ing)?|fell|fall(?:s|ing)?|declin(?:ed|es|ing)?|drop(?:s|ped|ping)?|shrunk|shrink(?:s|ing)?|downward|negative\s+(?:growth|trend|correlation|lift))\b/gi;

const COMP_HIGHER_RE = /(?:高于|优于|超过|领先于?|多于|强于|好于|胜于|大于)|\b(?:higher\s+than|greater\s+than|above|outperform(?:s|ed|ing)?|exceed(?:s|ed|ing)?|superior\s+to|better\s+than)\b/gi;
const COMP_LOWER_RE = /(?:低于|劣于|落后于?|少于|弱于|差于|逊于|小于)|\b(?:lower\s+than|less\s+than|below|underperform(?:s|ed|ing)?|inferior\s+to|worse\s+than|behind)\b/gi;

function isBlank(v) {
  return v === null || v === undefined || String(v).trim() === '';
}

function splitClauses(text) {
  return String(text ?? '')
    .split(/[。！？；.!?;，,]+/)
    .map((c) => c.trim())
    .filter(Boolean);
}

function hasUnnegatedMatch(text, regex, { allowNegation = false } = {}) {
  for (const clause of splitClauses(text)) {
    for (const m of clause.matchAll(regex)) {
      if (!allowNegation) {
        const prefix = clause.slice(0, m.index);
        if (CLAUSE_NEGATION_RE.test(prefix)) continue;
      }
      return m[0];
    }
  }
  return null;
}

function extractEntityTokens(segment) {
  const s = String(segment ?? '').replace(/\{\{metric:[a-z][a-z0-9_-]*\}\}/g, ' ');
  const tokens = new Set();
  for (const m of s.matchAll(/[A-Za-z0-9]+/g)) {
    tokens.add(m[0].toLowerCase());
  }
  for (const m of s.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const run = m[0];
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.add(run.slice(i, i + 2));
    }
  }
  return tokens;
}

function setDiff(a, b) {
  const out = new Set();
  for (const item of a) {
    if (!b.has(item)) out.add(item);
  }
  return out;
}

function intersects(a, b) {
  for (const item of a) {
    if (b.has(item)) return true;
  }
  return false;
}

function isSwappedComparison(jPair, candPair) {
  if (!jPair || !candPair) return false;
  const jLeftAll = extractEntityTokens(jPair.left);
  const jRightAll = extractEntityTokens(jPair.right);
  const cLeftAll = extractEntityTokens(candPair.left);
  const cRightAll = extractEntityTokens(candPair.right);
  if (jLeftAll.size === 0 || jRightAll.size === 0 || cLeftAll.size === 0 || cRightAll.size === 0) {
    return false;
  }
  const jLeftUnique = setDiff(jLeftAll, jRightAll);
  const jRightUnique = setDiff(jRightAll, jLeftAll);
  const cLeftUnique = setDiff(cLeftAll, cRightAll);
  const cRightUnique = setDiff(cRightAll, cLeftAll);
  return intersects(cLeftUnique, jRightUnique) && intersects(cRightUnique, jLeftUnique);
}

function analyzePolarity(text) {
  const clauses = splitClauses(text);
  let supported = false;
  let unsupported = false;
  let trendUp = false;
  let trendDown = false;
  let trendNotUp = false;
  let trendNotDown = false;
  const compHigher = [];
  const compLower = [];
  let compNotHigher = false;
  let compNotLower = false;

  for (const clause of clauses) {
    for (const _m of clause.matchAll(UNSUPPORTED_RE)) {
      unsupported = true;
    }
    for (const m of clause.matchAll(SUPPORTED_RE)) {
      const prefix = clause.slice(0, m.index);
      if (!CLAUSE_NEGATION_RE.test(prefix)) supported = true;
    }

    for (const m of clause.matchAll(TREND_UP_RE)) {
      const prefix = clause.slice(0, m.index);
      if (DIRECT_NEGATION_SUFFIX_RE.test(prefix)) trendNotUp = true;
      else if (!CLAUSE_NEGATION_RE.test(prefix)) trendUp = true;
    }
    for (const m of clause.matchAll(TREND_DOWN_RE)) {
      const prefix = clause.slice(0, m.index);
      if (DIRECT_NEGATION_SUFFIX_RE.test(prefix)) trendNotDown = true;
      else if (!CLAUSE_NEGATION_RE.test(prefix)) trendDown = true;
    }

    for (const m of clause.matchAll(COMP_HIGHER_RE)) {
      const prefix = clause.slice(0, m.index);
      const suffix = clause.slice(m.index + m[0].length);
      if (DIRECT_NEGATION_SUFFIX_RE.test(prefix)) compNotHigher = true;
      else if (!CLAUSE_NEGATION_RE.test(prefix)) compHigher.push({ left: prefix, right: suffix });
    }
    for (const m of clause.matchAll(COMP_LOWER_RE)) {
      const prefix = clause.slice(0, m.index);
      const suffix = clause.slice(m.index + m[0].length);
      if (DIRECT_NEGATION_SUFFIX_RE.test(prefix)) compNotLower = true;
      else if (!CLAUSE_NEGATION_RE.test(prefix)) compLower.push({ left: prefix, right: suffix });
    }
  }

  return {
    supported,
    unsupported,
    trendUp,
    trendDown,
    trendNotUp,
    trendNotDown,
    compHigher,
    compLower,
    compNotHigher,
    compNotLower,
  };
}

function detectDirectionConflict(canonicalTitle, candidateTitle) {
  const jPol = analyzePolarity(canonicalTitle);
  const cPol = analyzePolarity(candidateTitle);

  // 1. Support / sufficiency polarity
  const jStrictlyUnsupported = jPol.unsupported && !jPol.supported;
  const jStrictlySupported = jPol.supported && !jPol.unsupported;
  const cStrictlyUnsupported = cPol.unsupported && !cPol.supported;
  const cStrictlySupported = cPol.supported && !cPol.unsupported;
  if (jStrictlyUnsupported && cStrictlySupported) {
    return '判断卡结论为“不足以支持/未成立”，短题却断言“足以支持/显著成立”';
  }
  if (jStrictlySupported && cStrictlyUnsupported) {
    return '判断卡结论为“明确支持/显著成立”，短题却反向表述为“不足以支持/无显著差异”';
  }

  // 2. Unary trend / correlation sign polarity
  const jStrictlyUp = jPol.trendUp && !jPol.trendDown && !jPol.trendNotUp;
  const jStrictlyDown = jPol.trendDown && !jPol.trendUp && !jPol.trendNotDown;
  const jStrictlyNotUp = jPol.trendNotUp && !jPol.trendUp;
  const jStrictlyNotDown = jPol.trendNotDown && !jPol.trendDown;
  const cStrictlyUp = cPol.trendUp && !cPol.trendDown && !cPol.trendNotUp;
  const cStrictlyDown = cPol.trendDown && !cPol.trendUp && !cPol.trendNotDown;
  const cStrictlyNotUp = cPol.trendNotUp && !cPol.trendUp;
  const cStrictlyNotDown = cPol.trendNotDown && !cPol.trendDown;

  if (jStrictlyUp && (cStrictlyDown || cStrictlyNotUp)) {
    return '判断卡趋势/相关方向为正向（上升/正相关），短题却表述为反向或未上升';
  }
  if (jStrictlyDown && (cStrictlyUp || cStrictlyNotDown)) {
    return '判断卡趋势/相关方向为负向（下降/负相关），短题却表述为反向或未下降';
  }
  if (jStrictlyNotUp && cStrictlyUp) {
    return '判断卡明确否定上升/增长，短题却正向断言上升/增长';
  }
  if (jStrictlyNotDown && cStrictlyDown) {
    return '判断卡明确否定下降/减少，短题却正向断言下降/减少';
  }

  // 3. Binary comparative polarity (with subject-swap awareness: A > B <=> B < A)
  const jStrictlyHigher = jPol.compHigher.length > 0 && jPol.compLower.length === 0 && !jPol.compNotHigher;
  const jStrictlyLower = jPol.compLower.length > 0 && jPol.compHigher.length === 0 && !jPol.compNotLower;
  const jStrictlyNotHigher = jPol.compNotHigher && jPol.compHigher.length === 0;
  const jStrictlyNotLower = jPol.compNotLower && jPol.compLower.length === 0;
  const cStrictlyHigher = cPol.compHigher.length > 0 && cPol.compLower.length === 0 && !cPol.compNotHigher;
  const cStrictlyLower = cPol.compLower.length > 0 && cPol.compHigher.length === 0 && !cPol.compNotLower;
  const cStrictlyNotHigher = cPol.compNotHigher && cPol.compHigher.length === 0;
  const cStrictlyNotLower = cPol.compNotLower && cPol.compLower.length === 0;

  if (jStrictlyHigher && cStrictlyLower) {
    const swapped = jPol.compHigher.some((jp) => cPol.compLower.some((cp) => isSwappedComparison(jp, cp)));
    if (!swapped) {
      return '判断卡比较方向为“高于/领先”，短题在相同主客体顺序下翻转为“低于/落后”';
    }
  }
  if (jStrictlyLower && cStrictlyHigher) {
    const swapped = jPol.compLower.some((jp) => cPol.compHigher.some((cp) => isSwappedComparison(jp, cp)));
    if (!swapped) {
      return '判断卡比较方向为“低于/落后”，短题在相同主客体顺序下翻转为“高于/领先”';
    }
  }
  if (jStrictlyHigher && cStrictlyHigher) {
    const inverted = jPol.compHigher.some((jp) => cPol.compHigher.some((cp) => isSwappedComparison(jp, cp)));
    if (inverted) {
      return '短题在相同“高于/领先”方向下颠倒了判断卡的比较主客体顺序';
    }
  }
  if (jStrictlyLower && cStrictlyLower) {
    const inverted = jPol.compLower.some((jp) => cPol.compLower.some((cp) => isSwappedComparison(jp, cp)));
    if (inverted) {
      return '短题在相同“低于/落后”方向下颠倒了判断卡的比较主客体顺序';
    }
  }
  if ((jStrictlyHigher && cStrictlyNotHigher) || (jStrictlyNotHigher && cStrictlyHigher)) {
    return '短题与判断卡在“高于/不高于”方向上直接矛盾';
  }
  if ((jStrictlyLower && cStrictlyNotLower) || (jStrictlyNotLower && cStrictlyLower)) {
    return '短题与判断卡在“低于/不低于”方向上直接矛盾';
  }

  return null;
}

function detectActionStatusConflict(judgment, candidateTitle) {
  const status = judgment.action_status;
  const claim = judgment.claim_status;
  if (status === 'no-action' || status === 'data-needed' || claim === 'exploratory') {
    const hit = hasUnnegatedMatch(candidateTitle, DIRECT_ACTION_RE);
    if (hit) {
      return `短题出现直接行动表述"${hit}"，与 judgments.${judgment.judgment_id} 的 action_status="${status}" / claim_status="${claim}" 冲突`;
    }
  }
  if (status === 'test-first') {
    const hit = hasUnnegatedMatch(candidateTitle, SKIP_TEST_ROLLOUT_RE);
    if (hit) {
      return `短题出现跳过验证/全量推进表述"${hit}"，与 judgments.${judgment.judgment_id}.action_status="test-first" 冲突`;
    }
  }
  if (status === 'direct') {
    const hit = hasUnnegatedMatch(candidateTitle, NO_ACTION_REFUSAL_RE, { allowNegation: true });
    if (hit && !hasUnnegatedMatch(judgment.title ?? '', NO_ACTION_REFUSAL_RE, { allowNegation: true })) {
      return `短题出现暂缓/不行动表述"${hit}"，与 judgments.${judgment.judgment_id}.action_status="direct" 冲突`;
    }
  }
  return null;
}

/**
 * Estimate visual CJK-equivalent width (CJK/full-width = 1, ASCII = 0.5),
 * collapsing {{metric:*}} placeholders to a representative 3-unit span.
 */
export function measureHeadlineUnits(text) {
  const s = String(text ?? '')
    .trim()
    .replace(METRIC_TOKEN_RE, '000');
  let units = 0;
  for (const ch of s) {
    units += ch.charCodeAt(0) > 0x7f ? 1 : 0.5;
  }
  return Math.ceil(units);
}

/**
 * Validate hero, conclusions, and section title/status consistency against judgments[].
 * Returns { valid, errors, warnings }.
 */
export function checkJudgmentTitleConsistency(spec) {
  const errors = [];
  const warnings = [];
  if (!spec || typeof spec !== 'object') {
    return { valid: true, errors, warnings };
  }

  const metrics = spec.metrics && typeof spec.metrics === 'object' ? spec.metrics : {};
  const facts = Array.isArray(spec.facts) ? spec.facts : [];
  const factMap = new Map(
    facts
      .filter((f) => f && typeof f.fact_id === 'string' && !isBlank(f.fact_id))
      .map((f) => [f.fact_id, f]),
  );

  const judgments = Array.isArray(spec.judgments) ? spec.judgments : [];
  const judgmentMap = new Map(
    judgments
      .filter((j) => j && typeof j.judgment_id === 'string' && !isBlank(j.judgment_id))
      .map((j) => [j.judgment_id, j]),
  );

  const anchoredResultsForJudgment = (judgment) => {
    const ids = new Set();
    for (const rid of judgment.result_refs ?? []) ids.add(rid);
    for (const fid of judgment.fact_refs ?? []) {
      const f = factMap.get(fid);
      for (const rid of f?.result_refs ?? []) ids.add(rid);
    }
    for (const m of String(judgment.title ?? '').matchAll(METRIC_TOKEN_RE)) {
      const mDef = metrics[m[1]];
      if (mDef?.result_id) ids.add(mDef.result_id);
    }
    return ids;
  };

  const inspectHeadlineSlot = (slotLabel, rawTitle, judgment) => {
    if (rawTitle === undefined || rawTitle === null) return;
    const title = String(rawTitle).trim();
    if (!title) {
      errors.push(`${slotLabel} 不能为空白字符串`);
      return;
    }

    // Check bound {{metric:*}} tokens anchor cleanly to this judgment's result_refs / fact_refs
    const anchoredResults = anchoredResultsForJudgment(judgment);
    for (const m of title.matchAll(METRIC_TOKEN_RE)) {
      const metricId = m[1];
      const metricDef = metrics[metricId];
      if (!metricDef) {
        errors.push(`${slotLabel} 引用了未声明指标 {{metric:${metricId}}}`);
      } else if (!anchoredResults.has(metricDef.result_id)) {
        errors.push(
          `${slotLabel} 引用的指标 {{metric:${metricId}}}（result_id=${metricDef.result_id}）未锚定至 judgments.${judgment.judgment_id} 及其支撑事实的 result_refs`,
        );
      }
    }

    const canonicalTitle = String(judgment.title ?? '').trim();
    if (title === canonicalTitle) return;

    const statusConflict = detectActionStatusConflict(judgment, title);
    if (statusConflict) {
      errors.push(`${slotLabel}：${statusConflict}`);
    }

    const dirConflict = detectDirectionConflict(canonicalTitle, title);
    if (dirConflict) {
      errors.push(`${slotLabel} 与 judgments.${judgment.judgment_id}.title 方向矛盾：${dirConflict}`);
    }

    const units = measureHeadlineUnits(title);
    if (units > RECOMMENDED_SHORT_TITLE_UNITS) {
      warnings.push(
        `${slotLabel} 长度为 ${units} 字（建议 ≤${RECOMMENDED_SHORT_TITLE_UNITS} 字精炼短题，将完整条件句与样本边界保留在 judgments.${judgment.judgment_id}.title 中）`,
      );
    }
  };

  const hero = spec.hero;
  if (hero && typeof hero === 'object') {
    if (isBlank(hero.judgment_id)) {
      errors.push('hero 缺失 judgment_id 锚定');
    } else {
      const heroJ = judgmentMap.get(hero.judgment_id);
      if (!heroJ) {
        errors.push(`hero.judgment_id="${hero.judgment_id}" 悬空（未在 judgments[] 中声明）`);
      } else {
        if (hero.action_status && hero.action_status !== heroJ.action_status) {
          errors.push(`hero.action_status (${hero.action_status}) 与 judgments.${heroJ.judgment_id}.action_status (${heroJ.action_status}) 不一致`);
        }
        inspectHeadlineSlot('hero.headline', hero.headline, heroJ);
      }
    }

    for (const [idx, c] of (Array.isArray(hero.conclusions) ? hero.conclusions : []).entries()) {
      if (!c || typeof c !== 'object') continue;
      if (isBlank(c.judgment_id)) {
        errors.push(`hero.conclusions[${idx}] 缺失 judgment_id 锚定`);
        continue;
      }
      const cj = judgmentMap.get(c.judgment_id);
      if (!cj) {
        errors.push(`conclusion(${c.judgment_id}).judgment_id 悬空（未在 judgments[] 中声明）`);
        continue;
      }
      inspectHeadlineSlot(`conclusion(${c.judgment_id}).title`, c.title, cj);
    }
  }

  for (const [idx, s] of (Array.isArray(spec.sections) ? spec.sections : []).entries()) {
    if (!s || typeof s !== 'object') continue;
    const secLabel = s.id ? `section(${s.id})` : `sections[${idx}]`;
    if (isBlank(s.judgment_id)) {
      errors.push(`${secLabel} 缺失 judgment_id 锚定`);
      continue;
    }
    const sj = judgmentMap.get(s.judgment_id);
    if (!sj) {
      errors.push(`${secLabel}.judgment_id="${s.judgment_id}" 悬空（未在 judgments[] 中声明）`);
      continue;
    }
    inspectHeadlineSlot(`${secLabel}.title`, s.title, sj);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}
