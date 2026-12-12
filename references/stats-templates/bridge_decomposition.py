#!/usr/bin/env python3
"""Reusable deterministic commercial growth-bridge decomposition operator.

Supports three exact, zero-residual decomposition modes:
1. --mode pvm: Price x Volume x Mix revenue decomposition across segments
   (default: symmetric Bennet/Marshall-Edgeworth; optional: sequential Laspeyres or LMDI-I),
   emitting both additive effects and exact multiplicative indices when R0, R1 > 0.
2. --mode lmdi: Exact k-factor multiplicative bridge (e.g., Penetration x Frequency x Spend)
   via LMDI-I (Ang 2004) with automatic exact Shapley fallback when any factor <= 0,
   and automatic Ehrenberg-Bass Double Jeopardy caveat when penetration/frequency factors appear.
3. --mode kitagawa: Exact Kitagawa (1955) Rate-vs-Mix decomposition for overall rate shifts
   from (--numerator-col, --denominator-col) or (--rate-col, --weight-col).

All modes emit a waterfall-ready `bridge-waterfall-series` compatible with `charts.mjs`
whose factor deltas close strictly to `current - base` (< 1e-6).
"""

from __future__ import annotations

import argparse
import itertools
import math
import os
import random
import re
import sys

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

import _stats_common as sc

_DOUBLE_JEOPARDY_RE = re.compile(
    r"(penetr|freq|reach|buyer|repeat|渗透|频次|复购|购买率)",
    re.IGNORECASE,
)


def _log_mean(a: float, b: float) -> float:
    """Logarithmic mean L(a, b) = (a - b) / (ln a - ln b) for a > 0, b > 0."""
    if a <= 0.0 or b <= 0.0:
        raise ValueError(f"Logarithmic mean requires positive inputs, got a={a}, b={b}")
    scale = max(abs(a), abs(b), 1.0)
    if abs(a - b) <= 1e-12 * scale:
        return 0.5 * (a + b)
    return (a - b) / (math.log(a) - math.log(b))


def _norm_str(v) -> str | None:
    if v is None:
        return None
    s = str(v).strip()
    return s if s != "" else None


def _exact_product_shapley(base_vec: list[float], curr_vec: list[float], seed: int = 42, n_perms: int = 2000) -> list[float]:
    """Exact Shapley decomposition of prod(curr_vec) - prod(base_vec) for arbitrary (incl. zero/negative) factors."""
    k = len(base_vec)
    if k == 0:
        return []
    if k == 1:
        return [curr_vec[0] - base_vec[0]]

    if k <= 12:
        # Cache v(mask) for all 2^k subsets
        n_states = 1 << k
        vals = [1.0] * n_states
        for mask in range(n_states):
            prod = 1.0
            for j in range(k):
                prod *= curr_vec[j] if (mask & (1 << j)) else base_vec[j]
            vals[mask] = prod

        fact = [math.factorial(i) for i in range(k + 1)]
        denom = float(fact[k])
        phi = [0.0] * k
        for j in range(k):
            bit_j = 1 << j
            others = [idx for idx in range(k) if idx != j]
            acc = 0.0
            for s_size in range(k):
                w = (fact[s_size] * fact[k - s_size - 1]) / denom
                for comb in itertools.combinations(others, s_size):
                    mask = 0
                    for idx in comb:
                        mask |= 1 << idx
                    acc += w * (vals[mask | bit_j] - vals[mask])
            phi[j] = acc
        return phi

    rng = random.Random(seed)
    phi = [0.0] * k
    order = list(range(k))
    for _ in range(n_perms):
        rng.shuffle(order)
        cur = list(base_vec)
        prev_val = math.prod(cur)
        for idx in order:
            cur[idx] = curr_vec[idx]
            new_val = math.prod(cur)
            phi[idx] += new_val - prev_val
            prev_val = new_val
    return [p / n_perms for p in phi]


def _round_deltas_closed(base_val: float, curr_val: float, raw_deltas: list[float]) -> list[float]:
    """Round factor deltas to 6 decimals while keeping sum(deltas) strictly closed to r6(curr) - r6(base)."""
    r_base = sc.r6(base_val)
    r_curr = sc.r6(curr_val)
    target = round(r_curr - r_base, 6)
    rounded = [sc.r6(d) for d in raw_deltas]
    if not rounded:
        return rounded
    drift = round(target - sum(rounded), 6)
    if abs(drift) > 0.0 and abs(drift) <= len(rounded) * 2e-6:
        # Absorb sub-1e-6 rounding remainder on the largest-magnitude delta
        idx = max(range(len(rounded)), key=lambda i: abs(raw_deltas[i]))
        rounded[idx] = sc.r6(rounded[idx] + drift)
    return rounded


def _build_waterfall(
    base_period: str,
    curr_period: str,
    base_val: float,
    curr_val: float,
    factors: list[tuple[str, str, float]],
) -> tuple[list[dict], float]:
    """Construct charts.mjs-ready waterfall series and exact raw closure error."""
    raw_deltas = [d for _, _, d in factors]
    total_change = curr_val - base_val
    closure_err = abs(sum(raw_deltas) - total_change)
    closed_deltas = _round_deltas_closed(base_val, curr_val, raw_deltas)

    series = [
        {
            "label": f"期初 ({base_period})",
            "value": sc.r6(base_val),
            "kind": "start",
            "type": "total",
            "factor": "base",
        }
    ]
    for (factor_key, label, raw_d), rd in zip(factors, closed_deltas):
        share = (raw_d / total_change) if abs(total_change) > 1e-15 else 0.0
        series.append(
            {
                "label": label,
                "value": rd,
                "kind": "delta",
                "type": "delta",
                "factor": factor_key,
                "share_of_change": sc.r6(share),
            }
        )
    series.append(
        {
            "label": f"期末 ({curr_period})",
            "value": sc.r6(curr_val),
            "kind": "total",
            "type": "total",
            "factor": "current",
        }
    )
    return series, closure_err


def _run_pvm(args, rows: list[dict]) -> tuple[dict, str]:
    if not args.volume_col:
        raise SystemExit("--mode pvm requires --volume-col")
    if not args.revenue_col and not args.price_col:
        raise SystemExit("--mode pvm requires --revenue-col and/or --price-col")

    base_p = args.base_period
    curr_p = args.current_period
    seg_col = args.segment_col

    agg: dict[str, dict[str, list[float]]] = {}
    for r in rows:
        p = _norm_str(r.get(args.period_col))
        if p not in (base_p, curr_p):
            continue
        seg = _norm_str(r.get(seg_col)) if seg_col else "__all__"
        if seg is None:
            continue
        vol = sc.to_finite(r.get(args.volume_col), allow_bool=False)
        if vol is None:
            continue
        if vol < 0.0:
            raise SystemExit(f"--mode pvm requires non-negative volume in {args.volume_col!r}, found {vol}")
        if args.revenue_col:
            rev = sc.to_finite(r.get(args.revenue_col), allow_bool=False)
            if rev is None:
                continue
        else:
            prc = sc.to_finite(r.get(args.price_col), allow_bool=False)
            if prc is None:
                continue
            rev = prc * vol
        bucket = agg.setdefault(seg, {base_p: [0.0, 0.0], curr_p: [0.0, 0.0]})
        bucket[p][0] += vol
        bucket[p][1] += rev

    if not agg:
        raise SystemExit(f"No valid observations found for periods {base_p!r} and {curr_p!r}")

    q0_tot = sum(v[base_p][0] for v in agg.values())
    r0_tot = sum(v[base_p][1] for v in agg.values())
    q1_tot = sum(v[curr_p][0] for v in agg.values())
    r1_tot = sum(v[curr_p][1] for v in agg.values())
    if q0_tot <= 0.0 or q1_tot <= 0.0:
        raise SystemExit(f"--mode pvm requires positive total volume in both periods (base={q0_tot}, current={q1_tot})")

    p0_avg = r0_tot / q0_tot
    p1_avg = r1_tot / q1_tot
    q_mid = 0.5 * (q0_tot + q1_tot)
    p_mid = 0.5 * (p0_avg + p1_avg)

    all_seg_positive = all(
        v[base_p][0] > 0.0 and v[curr_p][0] > 0.0 and v[base_p][1] > 0.0 and v[curr_p][1] > 0.0
        for v in agg.values()
    )
    requested_method = args.pvm_method
    if requested_method == "lmdi" and all_seg_positive:
        used_method = "lmdi-i"
    elif requested_method == "sequential":
        used_method = "sequential-laspeyres"
    else:
        used_method = "symmetric-bennet"

    vol_eff = 0.0
    mix_eff = 0.0
    price_eff = 0.0
    seg_rows: list[dict] = []

    if used_method == "lmdi-i":
        ln_q_ratio = math.log(q1_tot / q0_tot)
        for seg in sorted(agg.keys()):
            q0, r0 = agg[seg][base_p]
            q1, r1 = agg[seg][curr_p]
            w0, w1 = q0 / q0_tot, q1 / q1_tot
            p0, p1 = r0 / q0, r1 / q1
            lm = _log_mean(r1, r0)
            s_vol = lm * ln_q_ratio
            s_mix = lm * math.log(w1 / w0)
            s_prc = lm * math.log(p1 / p0)
            vol_eff += s_vol
            mix_eff += s_mix
            price_eff += s_prc
            seg_rows.append(
                {
                    "label": seg,
                    "base_volume": sc.r6(q0),
                    "current_volume": sc.r6(q1),
                    "base_revenue": sc.r6(r0),
                    "current_revenue": sc.r6(r1),
                    "base_price": sc.r6(p0),
                    "current_price": sc.r6(p1),
                    "base_mix_share": sc.r6(w0),
                    "current_mix_share": sc.r6(w1),
                    "volume_effect": sc.r6(s_vol),
                    "mix_effect": sc.r6(s_mix),
                    "price_effect": sc.r6(s_prc),
                    "value": sc.r6(r1 - r0),
                }
            )
    elif used_method == "sequential-laspeyres":
        vol_eff = (q1_tot - q0_tot) * p0_avg
        for seg in sorted(agg.keys()):
            q0, r0 = agg[seg][base_p]
            q1, r1 = agg[seg][curr_p]
            w0, w1 = q0 / q0_tot, q1 / q1_tot
            p0 = (r0 / q0) if q0 > 0.0 else (r1 / q1 if q1 > 0.0 else p0_avg)
            p1 = (r1 / q1) if q1 > 0.0 else p0
            s_vol = (q1_tot - q0_tot) * w0 * p0
            s_mix = q1_tot * (w1 - w0) * (p0 - p0_avg)
            s_prc = q1 * (p1 - p0)
            mix_eff += q1_tot * (w1 - w0) * p0
            price_eff += s_prc
            seg_rows.append(
                {
                    "label": seg,
                    "base_volume": sc.r6(q0),
                    "current_volume": sc.r6(q1),
                    "base_revenue": sc.r6(r0),
                    "current_revenue": sc.r6(r1),
                    "base_price": sc.r6(p0) if q0 > 0.0 else None,
                    "current_price": sc.r6(p1) if q1 > 0.0 else None,
                    "base_mix_share": sc.r6(w0),
                    "current_mix_share": sc.r6(w1),
                    "volume_effect": sc.r6(s_vol),
                    "mix_effect": sc.r6(s_mix),
                    "price_effect": sc.r6(s_prc),
                    "value": sc.r6(r1 - r0),
                }
            )
    else:
        # Exact symmetric Bennet / Marshall-Edgeworth PVM (handles new/exited segments with 0 residual)
        vol_eff = (q1_tot - q0_tot) * p_mid
        for seg in sorted(agg.keys()):
            q0, r0 = agg[seg][base_p]
            q1, r1 = agg[seg][curr_p]
            w0, w1 = q0 / q0_tot, q1 / q1_tot
            if q0 > 0.0 and q1 > 0.0:
                p0, p1 = r0 / q0, r1 / q1
                seg_status = "continuing"
            elif q1 > 0.0:
                p1 = r1 / q1
                p0 = p1
                seg_status = "new"
            elif q0 > 0.0:
                p0 = r0 / q0
                p1 = p0
                seg_status = "exited"
            else:
                p0 = p1 = 0.0
                seg_status = "inactive"
            p_seg_mid = 0.5 * (p0 + p1)
            w_seg_mid = 0.5 * (w0 + w1)
            # Centered per-segment mix attribution sums identically to q_mid * sum((w1-w0)*p_seg_mid)
            s_mix_centered = q_mid * (w1 - w0) * (p_seg_mid - p_mid)
            s_mix_raw = q_mid * (w1 - w0) * p_seg_mid
            s_prc = q_mid * (p1 - p0) * w_seg_mid
            # Segment volume attribution sums identically to (q1_tot - q0_tot) * p_mid
            s_vol = (q1_tot - q0_tot) * 0.5 * (w0 * p0 + w1 * p1)
            mix_eff += s_mix_raw
            price_eff += s_prc
            seg_rows.append(
                {
                    "label": seg,
                    "status": seg_status,
                    "base_volume": sc.r6(q0),
                    "current_volume": sc.r6(q1),
                    "base_revenue": sc.r6(r0),
                    "current_revenue": sc.r6(r1),
                    "base_price": sc.r6(p0) if q0 > 0.0 else None,
                    "current_price": sc.r6(p1) if q1 > 0.0 else None,
                    "base_mix_share": sc.r6(w0),
                    "current_mix_share": sc.r6(w1),
                    "volume_effect": sc.r6(s_vol),
                    "mix_effect": sc.r6(s_mix_centered),
                    "price_effect": sc.r6(s_prc),
                    "value": sc.r6(r1 - r0),
                }
            )

    total_change = r1_tot - r0_tot
    factors_spec = [
        ("volume", "销量效应 (Volume)", vol_eff),
        ("mix", "结构效应 (Mix)", mix_eff),
        ("price", "价格效应 (Price)", price_eff),
    ]
    wf_series, closure_err = _build_waterfall(base_p, curr_p, r0_tot, r1_tot, factors_spec)

    # Exact multiplicative closure via logarithmic mean when R0 > 0 and R1 > 0
    has_mult = r0_tot > 0.0 and r1_tot > 0.0
    if has_mult:
        lm_tot = _log_mean(r1_tot, r0_tot)
        vol_mult = math.exp(vol_eff / lm_tot)
        mix_mult = math.exp(mix_eff / lm_tot)
        prc_mult = math.exp(price_eff / lm_tot)
    else:
        vol_mult = mix_mult = prc_mult = None

    cid = args.contract_id
    factor_series = []
    for (fkey, flabel, feff), fmult in zip(factors_spec, (vol_mult, mix_mult, prc_mult)):
        item: dict = {
            "label": flabel,
            "factor": fkey,
            "value": sc.r6(feff),
            "share_of_change": sc.r6(feff / total_change) if abs(total_change) > 1e-15 else 0.0,
        }
        if fmult is not None:
            item["multiplier"] = sc.r6(fmult)
        factor_series.append(item)

    note = (
        f"Exact zero-residual PVM decomposition ({used_method}): "
        f"Volume + Mix + Price = {sc.r6(total_change)} (closure error={closure_err:.2e})."
    )
    if requested_method == "lmdi" and not all_seg_positive:
        note += " Zero/new/exited segments present; safely used symmetric Bennet fallback."

    results: dict = {
        "bridge-mode": {"contract_id": cid, "kind": "scalar", "value": "pvm"},
        "bridge-method": {"contract_id": cid, "kind": "scalar", "value": used_method},
        "bridge-base-period": {"contract_id": cid, "kind": "scalar", "value": base_p},
        "bridge-current-period": {"contract_id": cid, "kind": "scalar", "value": curr_p},
        "bridge-base-value": {"contract_id": cid, "kind": "scalar", "value": sc.r6(r0_tot)},
        "bridge-current-value": {"contract_id": cid, "kind": "scalar", "value": sc.r6(r1_tot)},
        "bridge-total-change": {"contract_id": cid, "kind": "scalar", "value": sc.r6(total_change)},
        "bridge-relative-change": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(total_change / abs(r0_tot)) if r0_tot != 0.0 else 0.0,
        },
        "bridge-base-volume": {"contract_id": cid, "kind": "scalar", "value": sc.r6(q0_tot)},
        "bridge-current-volume": {"contract_id": cid, "kind": "scalar", "value": sc.r6(q1_tot)},
        "bridge-base-avg-price": {"contract_id": cid, "kind": "scalar", "value": sc.r6(p0_avg)},
        "bridge-current-avg-price": {"contract_id": cid, "kind": "scalar", "value": sc.r6(p1_avg)},
        "bridge-volume-effect": {"contract_id": cid, "kind": "scalar", "value": sc.r6(vol_eff)},
        "bridge-mix-effect": {"contract_id": cid, "kind": "scalar", "value": sc.r6(mix_eff)},
        "bridge-price-effect": {"contract_id": cid, "kind": "scalar", "value": sc.r6(price_eff)},
        "bridge-closure-error": {"contract_id": cid, "kind": "scalar", "value": sc.r6(closure_err)},
        "bridge-double-jeopardy-caveat-active": {"contract_id": cid, "kind": "scalar", "value": False},
        "bridge-methodology-note": {"contract_id": cid, "kind": "scalar", "value": note},
        "bridge-factor-series": {
            "contract_id": cid,
            "kind": "series",
            "value": factor_series,
            "computation_trace": note,
        },
        "bridge-waterfall-series": {
            "contract_id": cid,
            "kind": "series",
            "value": wf_series,
            "computation_trace": note,
        },
    }
    if has_mult:
        assert vol_mult is not None and mix_mult is not None and prc_mult is not None
        results["bridge-volume-multiplier"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(vol_mult)}
        results["bridge-mix-multiplier"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(mix_mult)}
        results["bridge-price-multiplier"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(prc_mult)}
    if seg_col and seg_rows:
        results["bridge-segment-series"] = {
            "contract_id": cid,
            "kind": "series",
            "value": seg_rows,
        }
    return results, "template-bridge-decomposition-v1"


def _run_lmdi(args, rows: list[dict]) -> tuple[dict, str]:
    factor_cols = [c.strip() for c in (args.factors or "").split(",") if c.strip()]
    if len(factor_cols) < 2:
        raise SystemExit("--mode lmdi requires at least 2 comma-separated columns in --factors")

    base_p = args.base_period
    curr_p = args.current_period
    seg_col = args.segment_col

    seg_records: dict[str, dict[str, list[float]]] = {}
    for r in rows:
        p = _norm_str(r.get(args.period_col))
        if p not in (base_p, curr_p):
            continue
        seg = _norm_str(r.get(seg_col)) if seg_col else "__all__"
        if seg is None:
            continue
        vec: list[float] = []
        valid = True
        for fc in factor_cols:
            v = sc.to_finite(r.get(fc), allow_bool=False)
            if v is None:
                valid = False
                break
            vec.append(v)
        if not valid:
            continue
        slot = seg_records.setdefault(seg, {})
        if p in slot:
            raise SystemExit(
                f"--mode lmdi found multiple rows for period={p!r}, segment={seg!r}; "
                "pre-aggregate multiplicative factors to one row per period (or pass --segment-col)."
            )
        slot[p] = vec

    if not seg_records:
        raise SystemExit(f"No valid factor rows found for periods {base_p!r} and {curr_p!r}")

    k = len(factor_cols)
    any_nonpositive = False
    for seg, slot in seg_records.items():
        b_vec = slot.get(base_p, [0.0] * k)
        c_vec = slot.get(curr_p, [0.0] * k)
        if any(v <= 0.0 for v in b_vec) or any(v <= 0.0 for v in c_vec):
            any_nonpositive = True
            break

    use_shapley = (args.lmdi_method == "shapley") or any_nonpositive
    used_method = "shapley-fallback" if (any_nonpositive and args.lmdi_method != "shapley") else (
        "shapley" if use_shapley else "lmdi-i"
    )

    base_total = 0.0
    curr_total = 0.0
    factor_totals = [0.0] * k
    seg_rows: list[dict] = []

    for seg in sorted(seg_records.keys()):
        slot = seg_records[seg]
        b_vec = slot.get(base_p, [0.0] * k)
        c_vec = slot.get(curr_p, [0.0] * k)
        y0 = math.prod(b_vec)
        y1 = math.prod(c_vec)
        base_total += y0
        curr_total += y1

        if use_shapley:
            seg_deltas = _exact_product_shapley(b_vec, c_vec)
        else:
            lm = _log_mean(y1, y0)
            seg_deltas = [lm * math.log(c_vec[j] / b_vec[j]) for j in range(k)]

        for j in range(k):
            factor_totals[j] += seg_deltas[j]

        if seg_col:
            seg_entry: dict = {
                "label": seg,
                "base_value": sc.r6(y0),
                "current_value": sc.r6(y1),
                "value": sc.r6(y1 - y0),
            }
            for j, fc in enumerate(factor_cols):
                seg_entry[f"delta_{fc}"] = sc.r6(seg_deltas[j])
            seg_rows.append(seg_entry)

    total_change = curr_total - base_total
    factors_spec = [(fc, f"{fc} 效应", factor_totals[j]) for j, fc in enumerate(factor_cols)]
    wf_series, closure_err = _build_waterfall(base_p, curr_p, base_total, curr_total, factors_spec)

    single_seg = seg_records.get("__all__") if not seg_col else None
    factor_series = []
    for j, fc in enumerate(factor_cols):
        delta = factor_totals[j]
        item: dict = {
            "label": f"{fc} 效应",
            "factor": fc,
            "value": sc.r6(delta),
            "share_of_change": sc.r6(delta / total_change) if abs(total_change) > 1e-15 else 0.0,
        }
        if single_seg and base_p in single_seg and curr_p in single_seg:
            bv = single_seg[base_p][j]
            cv = single_seg[curr_p][j]
            item["base_factor"] = sc.r6(bv)
            item["current_factor"] = sc.r6(cv)
            if bv > 0.0 and cv > 0.0:
                item["ratio"] = sc.r6(cv / bv)
        factor_series.append(item)

    dj_active = any(_DOUBLE_JEOPARDY_RE.search(fc) for fc in factor_cols)
    note = (
        f"Exact residual-free multiplicative factor bridge ({used_method}) over "
        f"{' x '.join(factor_cols)}; closure error={closure_err:.2e}."
    )
    if any_nonpositive:
        note += " Zero or non-positive factor value detected; used exact Shapley fallback to avoid log(0)."
    if dj_active:
        note += (
            " Ehrenberg-Bass Double Jeopardy caveat (双重劣势警示): Penetration and purchase frequency "
            "are algebraically separable in this bridge, but empirically co-move (smaller brands experience "
            "both lower penetration and lower repeat frequency). Do not treat frequency as an independent "
            "growth lever divorced from penetration acquisition."
        )

    cid = args.contract_id
    results: dict = {
        "bridge-mode": {"contract_id": cid, "kind": "scalar", "value": "lmdi"},
        "bridge-method": {"contract_id": cid, "kind": "scalar", "value": used_method},
        "bridge-base-period": {"contract_id": cid, "kind": "scalar", "value": base_p},
        "bridge-current-period": {"contract_id": cid, "kind": "scalar", "value": curr_p},
        "bridge-factor-count": {"contract_id": cid, "kind": "scalar", "value": k},
        "bridge-zero-fallback-used": {"contract_id": cid, "kind": "scalar", "value": bool(any_nonpositive)},
        "bridge-base-value": {"contract_id": cid, "kind": "scalar", "value": sc.r6(base_total)},
        "bridge-current-value": {"contract_id": cid, "kind": "scalar", "value": sc.r6(curr_total)},
        "bridge-total-change": {"contract_id": cid, "kind": "scalar", "value": sc.r6(total_change)},
        "bridge-relative-change": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(total_change / abs(base_total)) if base_total != 0.0 else 0.0,
        },
        "bridge-closure-error": {"contract_id": cid, "kind": "scalar", "value": sc.r6(closure_err)},
        "bridge-double-jeopardy-caveat-active": {"contract_id": cid, "kind": "scalar", "value": dj_active},
        "bridge-methodology-note": {"contract_id": cid, "kind": "scalar", "value": note},
        "bridge-factor-series": {
            "contract_id": cid,
            "kind": "series",
            "value": factor_series,
            "computation_trace": note,
        },
        "bridge-waterfall-series": {
            "contract_id": cid,
            "kind": "series",
            "value": wf_series,
            "computation_trace": note,
        },
    }
    if seg_col and seg_rows:
        results["bridge-segment-series"] = {
            "contract_id": cid,
            "kind": "series",
            "value": seg_rows,
        }
    return results, "template-bridge-decomposition-v1"


def _run_kitagawa(args, rows: list[dict]) -> tuple[dict, str]:
    if not args.segment_col:
        raise SystemExit("--mode kitagawa requires --segment-col")
    has_num_den = bool(args.numerator_col and args.denominator_col)
    has_rate_wt = bool(args.rate_col and args.weight_col)
    if not has_num_den and not has_rate_wt:
        raise SystemExit(
            "--mode kitagawa requires either (--numerator-col and --denominator-col) or (--rate-col and --weight-col)"
        )

    base_p = args.base_period
    curr_p = args.current_period
    agg: dict[str, dict[str, list[float]]] = {}

    for r in rows:
        p = _norm_str(r.get(args.period_col))
        if p not in (base_p, curr_p):
            continue
        seg = _norm_str(r.get(args.segment_col))
        if seg is None:
            continue
        if has_num_den:
            num = sc.to_finite(r.get(args.numerator_col), allow_bool=True)
            den = sc.to_finite(r.get(args.denominator_col), allow_bool=False)
            if num is None or den is None:
                continue
            if den < 0.0:
                raise SystemExit(f"--mode kitagawa requires non-negative denominator in {args.denominator_col!r}, found {den}")
            wt = den
            weighted_rate_num = num
        else:
            rate = sc.to_finite(r.get(args.rate_col), allow_bool=True)
            wt = sc.to_finite(r.get(args.weight_col), allow_bool=False)
            if rate is None or wt is None:
                continue
            if wt < 0.0:
                raise SystemExit(f"--mode kitagawa requires non-negative weight in {args.weight_col!r}, found {wt}")
            weighted_rate_num = rate * wt

        bucket = agg.setdefault(seg, {base_p: [0.0, 0.0], curr_p: [0.0, 0.0]})
        bucket[p][0] += weighted_rate_num
        bucket[p][1] += wt

    if not agg:
        raise SystemExit(f"No valid observations found for periods {base_p!r} and {curr_p!r}")

    w0_tot = sum(v[base_p][1] for v in agg.values())
    w1_tot = sum(v[curr_p][1] for v in agg.values())
    if w0_tot <= 0.0 or w1_tot <= 0.0:
        raise SystemExit(
            f"--mode kitagawa requires positive total weight in both periods (base={w0_tot}, current={w1_tot})"
        )

    r0_overall = sum(v[base_p][0] for v in agg.values()) / w0_tot
    r1_overall = sum(v[curr_p][0] for v in agg.values()) / w1_tot
    r_mid_overall = 0.5 * (r0_overall + r1_overall)

    rate_eff = 0.0
    mix_eff = 0.0
    seg_rows: list[dict] = []

    for seg in sorted(agg.keys()):
        num0, den0 = agg[seg][base_p]
        num1, den1 = agg[seg][curr_p]
        w0 = den0 / w0_tot
        w1 = den1 / w1_tot
        if den0 > 0.0 and den1 > 0.0:
            r0 = num0 / den0
            r1 = num1 / den1
            seg_status = "continuing"
        elif den1 > 0.0:
            r1 = num1 / den1
            r0 = r1
            seg_status = "new"
        elif den0 > 0.0:
            r0 = num0 / den0
            r1 = r0
            seg_status = "exited"
        else:
            r0 = r1 = 0.0
            seg_status = "inactive"

        s_rate = (r1 - r0) * 0.5 * (w0 + w1)
        s_mix_raw = (w1 - w0) * 0.5 * (r0 + r1)
        s_mix_centered = (w1 - w0) * (0.5 * (r0 + r1) - r_mid_overall)
        rate_eff += s_rate
        mix_eff += s_mix_raw
        seg_rows.append(
            {
                "label": seg,
                "status": seg_status,
                "base_rate": sc.r6(r0) if den0 > 0.0 else None,
                "current_rate": sc.r6(r1) if den1 > 0.0 else None,
                "base_weight": sc.r6(den0),
                "current_weight": sc.r6(den1),
                "base_weight_share": sc.r6(w0),
                "current_weight_share": sc.r6(w1),
                "rate_effect": sc.r6(s_rate),
                "mix_effect": sc.r6(s_mix_centered),
                "value": sc.r6(s_rate + s_mix_centered),
            }
        )

    total_change = r1_overall - r0_overall
    factors_spec = [
        ("rate", "分群内率效 (Rate Effect)", rate_eff),
        ("mix", "构成漂移效应 (Mix Effect)", mix_eff),
    ]
    wf_series, closure_err = _build_waterfall(base_p, curr_p, r0_overall, r1_overall, factors_spec)

    factor_series = [
        {
            "label": label,
            "factor": key,
            "value": sc.r6(eff),
            "share_of_change": sc.r6(eff / total_change) if abs(total_change) > 1e-15 else 0.0,
        }
        for key, label, eff in factors_spec
    ]

    direction_reversal = (rate_eff * total_change) < 0.0
    note = (
        f"Exact Kitagawa (1955) Rate-vs-Mix decomposition: "
        f"Rate Effect ({sc.r6(rate_eff)}) + Mix Effect ({sc.r6(mix_eff)}) = {sc.r6(total_change)} "
        f"(closure error={closure_err:.2e})."
    )
    if direction_reversal:
        note += " Mix-shift reversal detected: within-segment rate trend opposes overall headline rate shift."

    cid = args.contract_id
    results: dict = {
        "bridge-mode": {"contract_id": cid, "kind": "scalar", "value": "kitagawa"},
        "bridge-method": {"contract_id": cid, "kind": "scalar", "value": "kitagawa-symmetric"},
        "bridge-base-period": {"contract_id": cid, "kind": "scalar", "value": base_p},
        "bridge-current-period": {"contract_id": cid, "kind": "scalar", "value": curr_p},
        "bridge-base-value": {"contract_id": cid, "kind": "scalar", "value": sc.r6(r0_overall)},
        "bridge-current-value": {"contract_id": cid, "kind": "scalar", "value": sc.r6(r1_overall)},
        "bridge-total-change": {"contract_id": cid, "kind": "scalar", "value": sc.r6(total_change)},
        "bridge-relative-change": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(total_change / abs(r0_overall)) if r0_overall != 0.0 else 0.0,
        },
        "bridge-base-weight-total": {"contract_id": cid, "kind": "scalar", "value": sc.r6(w0_tot)},
        "bridge-current-weight-total": {"contract_id": cid, "kind": "scalar", "value": sc.r6(w1_tot)},
        "bridge-rate-effect": {"contract_id": cid, "kind": "scalar", "value": sc.r6(rate_eff)},
        "bridge-mix-effect": {"contract_id": cid, "kind": "scalar", "value": sc.r6(mix_eff)},
        "bridge-mix-reversal-detected": {"contract_id": cid, "kind": "scalar", "value": direction_reversal},
        "bridge-closure-error": {"contract_id": cid, "kind": "scalar", "value": sc.r6(closure_err)},
        "bridge-double-jeopardy-caveat-active": {"contract_id": cid, "kind": "scalar", "value": False},
        "bridge-methodology-note": {"contract_id": cid, "kind": "scalar", "value": note},
        "bridge-factor-series": {
            "contract_id": cid,
            "kind": "series",
            "value": factor_series,
            "computation_trace": note,
        },
        "bridge-waterfall-series": {
            "contract_id": cid,
            "kind": "series",
            "value": wf_series,
            "computation_trace": note,
        },
        "bridge-segment-series": {
            "contract_id": cid,
            "kind": "series",
            "value": seg_rows,
        },
    }
    return results, "template-bridge-decomposition-v1"


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Zero-residual commercial growth-bridge decomposition (PVM, LMDI/Shapley, Kitagawa Rate-vs-Mix) with waterfall-ready output"
    )
    parser.add_argument("--run-dir", default=os.environ.get("QUANTI_RUN_DIR", "."))
    parser.add_argument("--out", default=os.environ.get("QUANTI_OUT", "analysis-results.json"))
    parser.add_argument("--table", default=None)
    parser.add_argument(
        "--mode",
        required=True,
        choices=("pvm", "lmdi", "kitagawa"),
        help="Decomposition mode: pvm (Price-Volume-Mix), lmdi (k-factor LMDI/Shapley), or kitagawa (Rate-vs-Mix)",
    )
    parser.add_argument("--period-col", required=True, help="Period identifier column name")
    parser.add_argument("--base-period", required=True, help="Baseline period label")
    parser.add_argument("--current-period", required=True, help="Current period label")
    parser.add_argument("--segment-col", default=None, help="Segment column (optional for PVM/LMDI; required for Kitagawa)")
    # PVM arguments
    parser.add_argument("--revenue-col", default=None, help="[pvm] Revenue / GMV column")
    parser.add_argument("--price-col", default=None, help="[pvm] Unit price column (used if --revenue-col omitted)")
    parser.add_argument("--volume-col", default=None, help="[pvm] Volume / quantity column")
    parser.add_argument(
        "--pvm-method",
        choices=("symmetric", "sequential", "lmdi"),
        default="symmetric",
        help="[pvm] PVM formula: symmetric (default Bennet/Marshall-Edgeworth), sequential (Laspeyres), or lmdi (Ang LMDI-I)",
    )
    # LMDI arguments
    parser.add_argument(
        "--factors",
        default=None,
        help="[lmdi] Comma-separated multiplicative factor columns (e.g., penetration,frequency,spend)",
    )
    parser.add_argument(
        "--lmdi-method",
        choices=("auto", "lmdi", "shapley"),
        default="auto",
        help="[lmdi] auto (LMDI-I with automatic Shapley fallback on <=0) or explicit shapley",
    )
    # Kitagawa arguments
    parser.add_argument("--rate-col", default=None, help="[kitagawa] Segment rate column (paired with --weight-col)")
    parser.add_argument("--weight-col", default=None, help="[kitagawa] Segment weight / volume column (paired with --rate-col)")
    parser.add_argument("--numerator-col", default=None, help="[kitagawa] Numerator column (paired with --denominator-col)")
    parser.add_argument("--denominator-col", default=None, help="[kitagawa] Denominator column (paired with --numerator-col)")

    parser.add_argument("--contract-id", default="bridge-decomposition")
    parser.add_argument("--include-duplicates", action="store_true")
    args = parser.parse_args()

    if args.base_period == args.current_period:
        raise SystemExit(f"--base-period and --current-period must differ (both were {args.base_period!r})")

    solver_engine = sc.detect_solver_engine()
    rows = sc.load_table_rows(args.run_dir, args.table, args.include_duplicates)

    if args.mode == "pvm":
        results, trans_ver = _run_pvm(args, rows)
    elif args.mode == "lmdi":
        results, trans_ver = _run_lmdi(args, rows)
    else:
        results, trans_ver = _run_kitagawa(args, rows)

    sc.write_results_json(
        args.out,
        results,
        transformation_version=trans_ver,
        solver_engine=solver_engine,
    )


if __name__ == "__main__":
    main()
