#!/usr/bin/env python3
"""Reusable deterministic weighted survey & brand-tracking operator.

Computes:
- Unweighted N, weight sum, Kish effective sample size n_eff = (sum w)^2 / sum(w^2),
  Design Effect DEFF = N / n_eff, and low-effective-base warning flag (--min-neff, default 30)
- --mode proportion / top2box: weighted proportion + effective-base Wilson 95% CI
- --mode nps: weighted %Promoters (>=9), %Passives (7-8), %Detractors (<=6), weighted NPS (-100..+100),
  and exact multinomial variance Var(NPS_unit) = (p+ + p- - (p+ - p-)^2) / n_eff + 95% CI
- --mode mean: weighted mean + effective-base Student-t CI
- Optional --group-col (wave / segment): per-group tracking series & pairwise effective-base
  significance tests with Benjamini-Hochberg FDR & Holm-Bonferroni adjusted p-values.
"""

from __future__ import annotations

import argparse
import math
import os
import sys

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

import _stats_common as sc


def _kish_summary(weights: list[float]) -> tuple[int, float, float, float]:
    """Return (unweighted_n, weight_sum, kish_neff, deff)."""
    n = len(weights)
    if n == 0:
        raise SystemExit("No valid weighted observations found.")
    w_sum = sum(weights)
    w_sq = sum(w * w for w in weights)
    if w_sum <= 0.0 or w_sq <= 0.0:
        raise SystemExit("Sum of positive weights must be > 0.")
    n_eff = (w_sum * w_sum) / w_sq
    deff = n / n_eff
    return n, w_sum, n_eff, deff


def _matches_target(raw_val, target_set: set[str], target_nums: set[float]) -> bool:
    if isinstance(raw_val, bool):
        s = "true" if raw_val else "false"
        if s in target_set or ("1" if raw_val else "0") in target_set:
            return True
        return (1.0 if raw_val else 0.0) in target_nums
    if isinstance(raw_val, (int, float)) and math.isfinite(raw_val):
        f = float(raw_val)
        if f in target_nums:
            return True
        if str(raw_val).strip().lower() in target_set:
            return True
        if f.is_integer() and str(int(f)) in target_set:
            return True
        return False
    return str(raw_val).strip().lower() in target_set


def _parse_top_values(raw: str | None) -> tuple[set[str], set[float]]:
    str_set: set[str] = set()
    num_set: set[float] = set()
    if not raw:
        return str_set, num_set
    for part in raw.split(","):
        tok = part.strip()
        if not tok:
            continue
        str_set.add(tok.lower())
        try:
            fv = float(tok)
            if math.isfinite(fv):
                num_set.add(fv)
        except ValueError:
            pass
    return str_set, num_set


def _extract_observations(rows: list[dict], args) -> tuple[list[tuple[str, float, float]], str]:
    """Return list of (group_label, encoded_value, weight) and rule description."""
    group_col = args.group_col
    weight_col = args.weight_col
    mode = args.mode

    raw_items: list[tuple[str, object, float]] = []
    for r in rows:
        if group_col:
            g_raw = r.get(group_col)
            if g_raw is None or str(g_raw).strip() == "":
                continue
            g_label = str(g_raw).strip()
        else:
            g_label = "__overall__"

        if weight_col:
            wv = sc.to_finite(r.get(weight_col), allow_bool=False)
            if wv is None:
                continue
            if wv < 0.0:
                raise SystemExit(f"Negative survey weight detected in {weight_col!r}: {wv}")
            if wv == 0.0:
                continue
        else:
            wv = 1.0

        val = r.get(args.col)
        if val is None or (isinstance(val, str) and val.strip() == ""):
            continue
        raw_items.append((g_label, val, wv))

    if not raw_items:
        raise SystemExit(f"No valid observations found in column {args.col!r}")

    if mode == "nps":
        out: list[tuple[str, float, float]] = []
        for g_label, val, wv in raw_items:
            fv = sc.to_finite(val, allow_bool=False)
            if fv is None:
                continue
            if fv < 0.0 or fv > 10.0:
                raise SystemExit(f"--mode nps requires 0-10 scores in {args.col!r}, found {fv}")
            out.append((g_label, fv, wv))
        if not out:
            raise SystemExit(f"No valid numeric 0-10 NPS scores found in {args.col!r}")
        rule = f"Promoters >= {args.promoter_min}, Detractors <= {args.detractor_max} on 0-10 scale"
        return out, rule

    if mode == "mean":
        out = []
        for g_label, val, wv in raw_items:
            fv = sc.to_finite(val, allow_bool=True)
            if fv is not None:
                out.append((g_label, fv, wv))
        if not out:
            raise SystemExit(f"No valid numeric values found in {args.col!r}")
        return out, f"weighted mean of {args.col}"

    # proportion or top2box
    target_strs, target_nums = _parse_top_values(args.top_values)
    min_val = args.min_value

    if mode == "top2box" and not target_strs and min_val is None:
        num_vals = [sc.to_finite(val, allow_bool=False) for _, val, _ in raw_items]
        finite_nums = [v for v in num_vals if v is not None]
        if not finite_nums:
            raise SystemExit("--mode top2box requires --min-value or --top-values for non-numeric columns")
        mx = max(finite_nums)
        if mx <= 5.0:
            min_val = 4.0
        elif mx <= 7.0:
            min_val = 6.0
        elif mx <= 10.0:
            min_val = 9.0
        else:
            raise SystemExit(
                f"Cannot auto-infer top-2-box threshold for scale max={mx}; specify --min-value or --top-values."
            )

    out = []
    if min_val is not None:
        for g_label, val, wv in raw_items:
            fv = sc.to_finite(val, allow_bool=False)
            if fv is None:
                continue
            out.append((g_label, 1.0 if fv >= min_val else 0.0, wv))
        rule = f"indicator({args.col} >= {min_val})"
    elif target_strs:
        for g_label, val, wv in raw_items:
            hit = _matches_target(val, target_strs, target_nums)
            out.append((g_label, 1.0 if hit else 0.0, wv))
        rule = f"indicator({args.col} in {{{args.top_values}}})"
    else:
        # Binary 0/1 or boolean proportion
        for g_label, val, wv in raw_items:
            b = sc.parse_binary(
                val, strict=True, context="--mode proportion without --top-values/--min-value"
            )
            if b is not None:
                out.append((g_label, float(b), wv))
        rule = f"binary indicator({args.col} == 1)"

    if not out:
        raise SystemExit(f"No valid observations left after encoding {args.col!r}")
    return out, rule


def _estimate_bucket(
    obs: list[tuple[float, float]], mode: str, alpha: float, min_neff: float, promoter_min: float, detractor_max: float
) -> dict:
    """Compute weighted point estimate, Kish n_eff, DEFF, variance/SE, and CI for one bucket."""
    weights = [w for _, w in obs]
    n_unw, w_sum, n_eff, deff = _kish_summary(weights)
    low_base = n_eff < min_neff
    z_crit = sc.normal_ppf(1.0 - alpha / 2.0)

    if mode in ("proportion", "top2box"):
        w_pos = sum(w for v, w in obs if v == 1.0)
        p_hat = min(1.0, max(0.0, w_pos / w_sum))
        _, ci_lo, ci_hi = sc.wilson_ci_effective(p_hat, n_eff, alpha=alpha)
        se = math.sqrt(max(0.0, p_hat * (1.0 - p_hat) / n_eff))
        unw_p = sum(1 for v, _ in obs if v == 1.0) / n_unw
        return {
            "unweighted_n": n_unw,
            "weight_sum": w_sum,
            "kish_neff": n_eff,
            "deff": deff,
            "low_effective_base": low_base,
            "value": p_hat,
            "unweighted_value": unw_p,
            "se": se,
            "low": ci_lo,
            "mid": p_hat,
            "high": ci_hi,
        }

    if mode == "nps":
        w_prom = sum(w for v, w in obs if v >= promoter_min)
        w_det = sum(w for v, w in obs if v <= detractor_max)
        w_pas = max(0.0, w_sum - w_prom - w_det)
        p_pos = w_prom / w_sum
        p_neg = w_det / w_sum
        p_pas = w_pas / w_sum
        net_prop = p_pos - p_neg
        # Exact multinomial variance for S = p+ - p- under effective base n_eff
        multinom_var = max(0.0, (p_pos + p_neg - net_prop * net_prop) / n_eff)
        se_unit = math.sqrt(multinom_var)
        nps_score = 100.0 * net_prop
        nps_se = 100.0 * se_unit
        ci_lo = max(-100.0, nps_score - z_crit * nps_se)
        ci_hi = min(100.0, nps_score + z_crit * nps_se)
        unw_nps = 100.0 * (
            sum(1 for v, _ in obs if v >= promoter_min) - sum(1 for v, _ in obs if v <= detractor_max)
        ) / n_unw
        return {
            "unweighted_n": n_unw,
            "weight_sum": w_sum,
            "kish_neff": n_eff,
            "deff": deff,
            "low_effective_base": low_base,
            "value": nps_score,
            "unweighted_value": unw_nps,
            "net_proportion": net_prop,
            "promoter_share": p_pos,
            "passive_share": p_pas,
            "detractor_share": p_neg,
            "multinomial_var": multinom_var,
            "se": nps_se,
            "low": ci_lo,
            "mid": nps_score,
            "high": ci_hi,
        }

    # Weighted mean
    w_mean = sum(v * w for v, w in obs) / w_sum
    unw_mean = sum(v for v, _ in obs) / n_unw
    if n_eff > 1.0:
        # Unbiased reliability-weighted variance: (n_eff / (n_eff - 1)) * sum(w*(y - ybar)^2) / W
        w_var = (n_eff / (n_eff - 1.0)) * sum(w * (v - w_mean) ** 2 for v, w in obs) / w_sum
        se = math.sqrt(max(0.0, w_var / n_eff))
        t_crit = sc.t_crit_two_sided(max(1.0, n_eff - 1.0), alpha=alpha)
    else:
        w_var = 0.0
        se = 0.0
        t_crit = z_crit
    return {
        "unweighted_n": n_unw,
        "weight_sum": w_sum,
        "kish_neff": n_eff,
        "deff": deff,
        "low_effective_base": low_base,
        "value": w_mean,
        "unweighted_value": unw_mean,
        "weighted_var": w_var,
        "se": se,
        "low": w_mean - t_crit * se,
        "mid": w_mean,
        "high": w_mean + t_crit * se,
    }


def _pairwise_test(est_a: dict, est_b: dict, mode: str, alpha: float) -> dict:
    """Weighted pairwise significance test using Kish effective sample sizes."""
    z_crit = sc.normal_ppf(1.0 - alpha / 2.0)
    na = est_a["kish_neff"]
    nb = est_b["kish_neff"]

    if mode in ("proportion", "top2box"):
        pa, pb = est_a["value"], est_b["value"]
        diff = pa - pb
        p_pool = (na * pa + nb * pb) / (na + nb)
        se_pool = math.sqrt(max(0.0, p_pool * (1.0 - p_pool) * (1.0 / na + 1.0 / nb)))
        if se_pool > 0.0:
            z_stat = diff / se_pool
            raw_p = sc.normal_two_sided_p(z_stat)
        else:
            z_stat = 0.0
            raw_p = 1.0
        se_unpooled = math.sqrt(max(0.0, pa * (1.0 - pa) / na + pb * (1.0 - pb) / nb))
        return {
            "diff": diff,
            "se_diff": se_unpooled,
            "z_stat": z_stat,
            "raw_p": raw_p,
            "diff_ci_low": diff - z_crit * se_unpooled,
            "diff_ci_high": diff + z_crit * se_unpooled,
            "test_type": "kish-effective-two-proportion-z",
        }

    if mode == "nps":
        diff_nps = est_a["value"] - est_b["value"]
        diff_unit = est_a["net_proportion"] - est_b["net_proportion"]
        var_diff_unit = est_a["multinomial_var"] + est_b["multinomial_var"]
        se_unit = math.sqrt(max(0.0, var_diff_unit))
        se_nps = 100.0 * se_unit
        if se_unit > 0.0:
            z_stat = diff_unit / se_unit
            raw_p = sc.normal_two_sided_p(z_stat)
        else:
            z_stat = 0.0
            raw_p = 1.0
        return {
            "diff": diff_nps,
            "se_diff": se_nps,
            "z_stat": z_stat,
            "raw_p": raw_p,
            "diff_ci_low": diff_nps - z_crit * se_nps,
            "diff_ci_high": diff_nps + z_crit * se_nps,
            "test_type": "kish-effective-multinomial-nps-z",
        }

    # Weighted mean Welch-Satterthwaite using effective sample sizes
    diff = est_a["value"] - est_b["value"]
    va_n = (est_a["weighted_var"] / na) if na > 0.0 else 0.0
    vb_n = (est_b["weighted_var"] / nb) if nb > 0.0 else 0.0
    se2 = va_n + vb_n
    if se2 > 0.0:
        se = math.sqrt(se2)
        t_stat = diff / se
        denom = (
            ((va_n * va_n) / max(1.0, na - 1.0)) + ((vb_n * vb_n) / max(1.0, nb - 1.0))
        )
        df = (se2 * se2) / denom if denom > 0.0 else max(1.0, na + nb - 2.0)
        raw_p = sc.t_two_sided_p(t_stat, df)
        t_crit = sc.t_crit_two_sided(df, alpha=alpha)
    else:
        se = 0.0
        t_stat = 0.0
        df = max(1.0, na + nb - 2.0)
        raw_p = 1.0
        t_crit = z_crit
    return {
        "diff": diff,
        "se_diff": se,
        "t_stat": t_stat,
        "df": df,
        "raw_p": raw_p,
        "diff_ci_low": diff - t_crit * se,
        "diff_ci_high": diff + t_crit * se,
        "test_type": "kish-effective-welch-t",
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Weighted survey & brand-tracking operator: Kish n_eff, DEFF, Top-2-Box Wilson CI, exact multinomial NPS & BH-FDR cross-wave tests"
    )
    parser.add_argument("--run-dir", default=os.environ.get("QUANTI_RUN_DIR", "."))
    parser.add_argument("--out", default=os.environ.get("QUANTI_OUT", "analysis-results.json"))
    parser.add_argument("--table", default=None)
    parser.add_argument("--col", required=True, help="Survey item column name")
    parser.add_argument(
        "--mode",
        choices=("proportion", "top2box", "nps", "mean"),
        default="proportion",
        help="Metric mode: proportion (default), top2box, nps (0-10 multinomial variance), or mean",
    )
    parser.add_argument(
        "--weight-col",
        default=None,
        help="Optional design/post-stratification weight column (defaults to equal weight 1.0)",
    )
    parser.add_argument(
        "--group-col",
        default=None,
        help="Optional wave or segment column for tracking breakdown and BH-FDR pairwise tests",
    )
    parser.add_argument(
        "--top-values",
        default=None,
        help="[proportion|top2box] Comma-separated target values counted as 1 (e.g. '4,5' or 'Yes')",
    )
    parser.add_argument(
        "--min-value",
        type=float,
        default=None,
        help="[proportion|top2box] Numeric lower bound counted as 1 (e.g. --min-value 4 for 5-pt Top-2-Box)",
    )
    parser.add_argument("--promoter-min", type=float, default=9.0, help="[nps] Promoter cutoff (default: 9)")
    parser.add_argument("--detractor-max", type=float, default=6.0, help="[nps] Detractor cutoff (default: 6)")
    parser.add_argument(
        "--min-neff",
        type=float,
        default=30.0,
        help="Kish effective base threshold below which low-effective-base warning fires (default: 30)",
    )
    parser.add_argument("--alpha", type=float, default=0.05)
    parser.add_argument("--contract-id", default="survey-weighted")
    parser.add_argument("--include-duplicates", action="store_true")
    args = parser.parse_args()

    if args.min_neff <= 0.0:
        raise SystemExit(f"--min-neff must be > 0, got {args.min_neff}")
    if not (0.0 < args.alpha < 0.5):
        raise SystemExit(f"--alpha must be in (0, 0.5), got {args.alpha}")

    solver_engine = sc.detect_solver_engine()
    rows = sc.load_table_rows(args.run_dir, args.table, args.include_duplicates)
    obs_all, rule_desc = _extract_observations(rows, args)

    overall_pairs = [(v, w) for _, v, w in obs_all]
    ov = _estimate_bucket(
        overall_pairs, args.mode, args.alpha, args.min_neff, args.promoter_min, args.detractor_max
    )

    ci_pct = int(round((1.0 - args.alpha) * 100))
    weight_desc = f"weighted({args.weight_col})" if args.weight_col else "unweighted(w=1.0)"
    cid = args.contract_id

    results: dict = {
        "survey-mode": {"contract_id": cid, "kind": "scalar", "value": args.mode},
        "survey-weighting": {"contract_id": cid, "kind": "scalar", "value": weight_desc},
        "survey-unweighted-n": {"contract_id": cid, "kind": "scalar", "value": ov["unweighted_n"]},
        "survey-weight-sum": {"contract_id": cid, "kind": "scalar", "value": sc.r6(ov["weight_sum"])},
        "survey-kish-neff": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(ov["kish_neff"]),
            "computation_trace": f"Kish n_eff = (sum w)^2 / sum(w^2); {weight_desc}",
        },
        "survey-deff": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(ov["deff"]),
            "computation_trace": "Design Effect DEFF = N / n_eff",
        },
        "survey-min-neff-threshold": {"contract_id": cid, "kind": "scalar", "value": sc.r6(args.min_neff)},
        "survey-low-effective-base": {"contract_id": cid, "kind": "scalar", "value": ov["low_effective_base"]},
        "survey-estimate": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(ov["value"]),
            "computation_trace": f"{args.mode} ({rule_desc}); {weight_desc}",
        },
        "survey-unweighted-estimate": {"contract_id": cid, "kind": "scalar", "value": sc.r6(ov["unweighted_value"])},
        "survey-se": {"contract_id": cid, "kind": "scalar", "value": sc.r6(ov["se"])},
        "survey-ci-low": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(ov["low"]),
            "computation_trace": f"{ci_pct}% effective-base CI (n_eff={sc.r6(ov['kish_neff'])})",
        },
        "survey-ci-high": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(ov["high"]),
            "computation_trace": f"{ci_pct}% effective-base CI (n_eff={sc.r6(ov['kish_neff'])})",
        },
    }

    if args.mode == "nps":
        results["nps-score"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(ov["value"])}
        results["nps-net-proportion"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(ov["net_proportion"])}
        results["nps-promoter-share"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(ov["promoter_share"])}
        results["nps-passive-share"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(ov["passive_share"])}
        results["nps-detractor-share"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(ov["detractor_share"])}
        results["nps-multinomial-var"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(ov["multinomial_var"]),
            "computation_trace": "Exact multinomial Var(p+ - p-) = (p+ + p- - (p+ - p-)^2) / n_eff",
        }
        results["nps-se"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(ov["se"])}
        results["nps-ci-low"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(ov["low"])}
        results["nps-ci-high"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(ov["high"])}

    # Optional cross-wave / cross-segment breakdown + BH-FDR pairwise tests
    if args.group_col:
        by_group: dict[str, list[tuple[float, float]]] = {}
        for g_label, v, w in obs_all:
            by_group.setdefault(g_label, []).append((v, w))

        group_labels = sorted(by_group.keys())
        group_ests: dict[str, dict] = {}
        group_series: list[dict] = []
        low_base_groups = 0

        for g_label in group_labels:
            est = _estimate_bucket(
                by_group[g_label], args.mode, args.alpha, args.min_neff, args.promoter_min, args.detractor_max
            )
            group_ests[g_label] = est
            if est["low_effective_base"]:
                low_base_groups += 1
            entry: dict = {
                "label": g_label,
                "unweighted_n": est["unweighted_n"],
                "weight_sum": sc.r6(est["weight_sum"]),
                "kish_neff": sc.r6(est["kish_neff"]),
                "deff": sc.r6(est["deff"]),
                "low_effective_base": est["low_effective_base"],
                "value": sc.r6(est["value"]),
                "unweighted_value": sc.r6(est["unweighted_value"]),
                "se": sc.r6(est["se"]),
                "low": sc.r6(est["low"]),
                "mid": sc.r6(est["mid"]),
                "high": sc.r6(est["high"]),
            }
            if args.mode == "nps":
                entry["promoter_share"] = sc.r6(est["promoter_share"])
                entry["passive_share"] = sc.r6(est["passive_share"])
                entry["detractor_share"] = sc.r6(est["detractor_share"])
                entry["net_proportion"] = sc.r6(est["net_proportion"])
                entry["multinomial_var"] = sc.r6(est["multinomial_var"])
            group_series.append(entry)

        results["survey-group-count"] = {"contract_id": cid, "kind": "scalar", "value": len(group_labels)}
        results["survey-low-effective-base-group-count"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": low_base_groups,
        }
        results["survey-group-series"] = {
            "contract_id": cid,
            "kind": "series",
            "value": group_series,
            "computation_trace": f"Grouped by {args.group_col}; {weight_desc}; min_neff={args.min_neff}",
        }

        if len(group_labels) >= 2:
            pairs: list[dict] = []
            raw_ps: list[float] = []
            for i in range(len(group_labels)):
                for j in range(i + 1, len(group_labels)):
                    ga, gb = group_labels[i], group_labels[j]
                    ea, eb = group_ests[ga], group_ests[gb]
                    tst = _pairwise_test(ea, eb, args.mode, args.alpha)
                    raw_ps.append(tst["raw_p"])
                    pair_row = {
                        "label": f"{ga} vs {gb}",
                        "group_a": ga,
                        "group_b": gb,
                        "neff_a": sc.r6(ea["kish_neff"]),
                        "neff_b": sc.r6(eb["kish_neff"]),
                        "estimate_a": sc.r6(ea["value"]),
                        "estimate_b": sc.r6(eb["value"]),
                        "value": sc.r6(tst["diff"]),
                        "diff": sc.r6(tst["diff"]),
                        "se_diff": sc.r6(tst["se_diff"]),
                        "diff_ci_low": sc.r6(tst["diff_ci_low"]),
                        "diff_ci_high": sc.r6(tst["diff_ci_high"]),
                        "raw_p": sc.r6(tst["raw_p"]),
                        "test_type": tst["test_type"],
                        "low_effective_base_pair": bool(
                            ea["low_effective_base"] or eb["low_effective_base"]
                        ),
                    }
                    if "t_stat" in tst:
                        pair_row["t_stat"] = sc.r6(tst["t_stat"])
                        pair_row["df"] = sc.r6(tst["df"])
                    else:
                        pair_row["z_stat"] = sc.r6(tst["z_stat"])
                    pairs.append(pair_row)
            bh_ps = sc.bh_fdr(raw_ps)
            holm_ps = sc.holm_adjust(raw_ps)
            for idx_p, item in enumerate(pairs):
                item["bh_fdr_p"] = sc.r6(bh_ps[idx_p])
                item["holm_p"] = sc.r6(holm_ps[idx_p])
                item["significant_fdr"] = bool(bh_ps[idx_p] < args.alpha)

            results["survey-pairwise-count"] = {"contract_id": cid, "kind": "scalar", "value": len(pairs)}
            results["survey-pairwise-significant-raw-count"] = {
                "contract_id": cid,
                "kind": "scalar",
                "value": sum(1 for p in raw_ps if p < args.alpha),
            }
            results["survey-pairwise-significant-fdr-count"] = {
                "contract_id": cid,
                "kind": "scalar",
                "value": sum(1 for p in bh_ps if p < args.alpha),
            }
            results["survey-pairwise-tests-series"] = {
                "contract_id": cid,
                "kind": "series",
                "value": pairs,
                "computation_trace": (
                    f"Pairwise Kish effective-base tests ({len(pairs)} pairs) with "
                    f"Benjamini-Hochberg FDR & Holm-Bonferroni corrections (alpha={args.alpha})"
                ),
            }

    sc.write_results_json(
        args.out,
        results,
        transformation_version="template-survey-weighted-v1",
        solver_engine=solver_engine,
    )


if __name__ == "__main__":
    main()
