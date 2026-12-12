#!/usr/bin/env python3
"""Reusable deterministic bootstrap CI & hypothesis testing operator.

Supports:
- Continuous mean/median comparison with exact Welch-Satterthwaite t-test,
  O(N log N) tie-corrected Mann-Whitney U, Hedges' g, Cliff's delta, and 2,000-resample bootstrap CI
- Cluster Bootstrap (--cluster-col) for non-independent repeated entities (creators/stores/users)
- Proportion comparison (--mode proportion) with Wilson 95% CI, pooled two-proportion z-test & Fisher exact
- Ratio-of-Sums comparison (--mode ratio --numerator --denominator) with paired/cluster bootstrap & Delta-method SE
- Multi-group pairwise comparisons (--multi-group) with Benjamini-Hochberg FDR & Holm-Bonferroni corrections
"""

from __future__ import annotations

import argparse
import math
import os
import random
import sys

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

import _stats_common as sc


def welch_test(a: list[float], b: list[float], alpha: float = 0.05) -> tuple[float, float, str]:
    """Module-level tuple wrapper around _stats_common.welch_test."""
    res = sc.welch_test(a, b, alpha=alpha)
    return res["t_stat"], res["p_value"], res["engine"]


def mann_whitney_test(a: list[float], b: list[float]) -> tuple[float, float, str]:
    """Module-level tuple wrapper around _stats_common.mann_whitney_test."""
    res = sc.mann_whitney_test(a, b)
    return res["u_stat"], res["p_value"], res["engine"]


def _bootstrap_mean_median(
    a_units: list[list[float]],
    b_units: list[list[float]],
    resamples: int,
    seed: int,
    alpha: float,
) -> tuple[tuple[float, float], tuple[float, float]]:
    rng = random.Random(seed)
    ga, gb = len(a_units), len(b_units)
    is_singleton = all(len(u) == 1 for u in a_units) and all(len(u) == 1 for u in b_units)
    boot_mean_diffs = []
    boot_med_diffs = []

    if is_singleton:
        a_flat = [u[0] for u in a_units]
        b_flat = [u[0] for u in b_units]
        for _ in range(resamples):
            sa = [a_flat[rng.randrange(ga)] for _ in range(ga)]
            sb = [b_flat[rng.randrange(gb)] for _ in range(gb)]
            boot_mean_diffs.append(sc.mean(sa) - sc.mean(sb))
            boot_med_diffs.append(sc.median(sa) - sc.median(sb))
    else:
        for _ in range(resamples):
            sa = [v for _ in range(ga) for v in a_units[rng.randrange(ga)]]
            sb = [v for _ in range(gb) for v in b_units[rng.randrange(gb)]]
            boot_mean_diffs.append(sc.mean(sa) - sc.mean(sb))
            boot_med_diffs.append(sc.median(sa) - sc.median(sb))

    boot_mean_diffs.sort()
    boot_med_diffs.sort()
    lo_p = alpha / 2.0
    hi_p = 1.0 - alpha / 2.0
    m_lo, m_hi = sc.quantile(boot_mean_diffs, lo_p), sc.quantile(boot_mean_diffs, hi_p)
    d_lo, d_hi = sc.quantile(boot_med_diffs, lo_p), sc.quantile(boot_med_diffs, hi_p)
    assert m_lo is not None and m_hi is not None and d_lo is not None and d_hi is not None
    return (m_lo, m_hi), (d_lo, d_hi)


def _cluster_bootstrap_pair_inference(
    a_units: list[list[float]],
    b_units: list[list[float]],
    resamples: int,
    seed: int,
    alpha: float,
    *,
    include_median: bool = False,
) -> dict:
    """Cluster bootstrap percentile CI, SE, and coherent two-sided percentile p-value."""
    rng = random.Random(seed)
    ga, gb = len(a_units), len(b_units)
    a_stats = [(sum(u), len(u)) for u in a_units]
    b_stats = [(sum(u), len(u)) for u in b_units]
    boot_diffs: list[float] = []
    boot_med_diffs: list[float] = []

    if include_median:
        for _ in range(resamples):
            idx_a = [rng.randrange(ga) for _ in range(ga)]
            idx_b = [rng.randrange(gb) for _ in range(gb)]
            sa_sum = sum(a_stats[k][0] for k in idx_a)
            sa_cnt = sum(a_stats[k][1] for k in idx_a)
            sb_sum = sum(b_stats[k][0] for k in idx_b)
            sb_cnt = sum(b_stats[k][1] for k in idx_b)
            boot_diffs.append((sa_sum / sa_cnt) - (sb_sum / sb_cnt))
            sa_vals = [v for k in idx_a for v in a_units[k]]
            sb_vals = [v for k in idx_b for v in b_units[k]]
            boot_med_diffs.append(sc.median(sa_vals) - sc.median(sb_vals))
    else:
        for _ in range(resamples):
            sa_sum, sa_cnt = 0.0, 0
            for _ in range(ga):
                s_u, c_u = a_stats[rng.randrange(ga)]
                sa_sum += s_u
                sa_cnt += c_u
            sb_sum, sb_cnt = 0.0, 0
            for _ in range(gb):
                s_u, c_u = b_stats[rng.randrange(gb)]
                sb_sum += s_u
                sb_cnt += c_u
            boot_diffs.append((sa_sum / sa_cnt) - (sb_sum / sb_cnt))

    le_zero = sum(1 for d in boot_diffs if d <= 0.0)
    ge_zero = sum(1 for d in boot_diffs if d >= 0.0)
    p_boot = min(1.0, 2.0 * min((1 + le_zero) / (resamples + 1), (1 + ge_zero) / (resamples + 1)))
    boot_se = sc.sample_std(boot_diffs, ddof=1)
    boot_diffs.sort()
    lo_p = alpha / 2.0
    hi_p = 1.0 - alpha / 2.0
    ci_lo = sc.quantile(boot_diffs, lo_p)
    ci_hi = sc.quantile(boot_diffs, hi_p)
    assert ci_lo is not None and ci_hi is not None

    out = {
        "ci_low": ci_lo,
        "ci_high": ci_hi,
        "boot_se": boot_se,
        "p_value": p_boot,
    }
    if include_median:
        boot_med_diffs.sort()
        m_lo = sc.quantile(boot_med_diffs, lo_p)
        m_hi = sc.quantile(boot_med_diffs, hi_p)
        assert m_lo is not None and m_hi is not None
        out["median_ci_low"] = m_lo
        out["median_ci_high"] = m_hi
    return out


def _append_multigroup_fdr_summary(
    results: dict,
    cid: str,
    pairs: list[dict],
    raw_ps: list[float],
    alpha: float,
    trace: str,
    *,
    bh_key: str = "bh_fdr_p",
    holm_key: str = "holm_p",
    secondary_ps: tuple[list[float], str, str] | None = None,
) -> None:
    """Attach BH-FDR & Holm-Bonferroni adjusted p-values and summary scalars for multi-group runs."""
    bh_ps = sc.bh_fdr(raw_ps)
    holm_ps = sc.holm_adjust(raw_ps)
    for idx_p, item in enumerate(pairs):
        item[bh_key] = sc.r6(bh_ps[idx_p])
        item[holm_key] = sc.r6(holm_ps[idx_p])
    if secondary_ps is not None:
        sec_raw, sec_bh_key, sec_holm_key = secondary_ps
        sec_bh = sc.bh_fdr(sec_raw)
        sec_holm = sc.holm_adjust(sec_raw)
        for idx_p, item in enumerate(pairs):
            item[sec_bh_key] = sc.r6(sec_bh[idx_p])
            item[sec_holm_key] = sc.r6(sec_holm[idx_p])

    results["multi-group-pair-count"] = {"contract_id": cid, "kind": "scalar", "value": len(pairs)}
    results["multi-group-significant-raw-count"] = {
        "contract_id": cid,
        "kind": "scalar",
        "value": sum(1 for p in raw_ps if p < alpha),
    }
    results["multi-group-significant-fdr-count"] = {
        "contract_id": cid,
        "kind": "scalar",
        "value": sum(1 for p in bh_ps if p < alpha),
    }
    results["multi-group-significant-holm-count"] = {
        "contract_id": cid,
        "kind": "scalar",
        "value": sum(1 for p in holm_ps if p < alpha),
    }
    results["multi-group-pairwise-series"] = {
        "contract_id": cid,
        "kind": "series",
        "value": pairs,
        "computation_trace": trace,
    }


def _bootstrap_ratio(
    a_units: list[tuple[float, float]],
    b_units: list[tuple[float, float]],
    resamples: int,
    seed: int,
    alpha: float,
) -> tuple[tuple[float, float], tuple[float, float], tuple[float, float]]:
    """Bootstrap ratio-of-sums using pre-aggregated unit (num_sum, den_sum) tuples."""
    rng = random.Random(seed)
    ga, gb = len(a_units), len(b_units)
    diffs, r_as, r_bs = [], [], []
    for _ in range(resamples):
        na_s, da_s = 0.0, 0.0
        for _ in range(ga):
            nv, dv = a_units[rng.randrange(ga)]
            na_s += nv
            da_s += dv
        nb_s, db_s = 0.0, 0.0
        for _ in range(gb):
            nv, dv = b_units[rng.randrange(gb)]
            nb_s += nv
            db_s += dv
        if da_s == 0.0 or db_s == 0.0:
            continue
        ra = na_s / da_s
        rb = nb_s / db_s
        r_as.append(ra)
        r_bs.append(rb)
        diffs.append(ra - rb)

    if not diffs:
        raise SystemExit("All bootstrap resamples encountered zero denominator sum in ratio mode")

    diffs.sort()
    r_as.sort()
    r_bs.sort()
    lo_p = alpha / 2.0
    hi_p = 1.0 - alpha / 2.0
    return (
        (sc.quantile(diffs, lo_p) or 0.0, sc.quantile(diffs, hi_p) or 0.0),
        (sc.quantile(r_as, lo_p) or 0.0, sc.quantile(r_as, hi_p) or 0.0),
        (sc.quantile(r_bs, lo_p) or 0.0, sc.quantile(r_bs, hi_p) or 0.0),
    )


def _ratio_delta_var(units: list[tuple[float, float]]) -> tuple[float, float]:
    """Return (ratio_of_sums, delta_method_variance) over unit (num, den) pairs."""
    n = len(units)
    u = [p[0] for p in units]
    v = [p[1] for p in units]
    u_bar = sc.mean(u)
    v_bar = sc.mean(v)
    if v_bar == 0.0:
        raise SystemExit("Ratio denominator sum is zero; ratio-of-sums is undefined")
    r_hat = u_bar / v_bar
    if n < 2:
        return r_hat, 0.0
    su2 = sc.sample_var(u, ddof=1)
    sv2 = sc.sample_var(v, ddof=1)
    suv = sum((ui - u_bar) * (vi - v_bar) for ui, vi in units) / (n - 1.0)
    var_r = max(0.0, (su2 - 2.0 * r_hat * suv + r_hat * r_hat * sv2) / (n * v_bar * v_bar))
    return r_hat, var_r


def _group_units_scalar(rows: list[dict], group_col: str, metric_col: str, cluster_col: str | None, binary: bool = False):
    """Build per-group observation lists and cluster-grouped units."""
    obs_by_g: dict[str, list[float]] = {}
    clusters_by_g: dict[str, dict[str, list[float]]] = {}
    for idx, r in enumerate(rows):
        g = r.get(group_col)
        if g is None or str(g).strip() == "":
            continue
        g_str = str(g).strip()
        if binary:
            b = sc.parse_binary(r.get(metric_col), strict=True, context="--mode proportion")
            if b is None:
                continue
            val = float(b)
        else:
            v = sc.to_finite(r.get(metric_col), allow_bool=True)
            if v is None:
                continue
            val = v
        obs_by_g.setdefault(g_str, []).append(val)
        if cluster_col:
            c_raw = r.get(cluster_col)
            c_key = str(c_raw).strip() if (c_raw is not None and str(c_raw).strip() != "") else f"__row_{idx}"
        else:
            c_key = f"__row_{idx}"
        clusters_by_g.setdefault(g_str, {}).setdefault(c_key, []).append(val)
    return obs_by_g, clusters_by_g


def _group_units_ratio(
    rows: list[dict], group_col: str, num_col: str, den_col: str, cluster_col: str | None
):
    obs_by_g: dict[str, list[tuple[float, float]]] = {}
    clusters_by_g: dict[str, dict[str, list[tuple[float, float]]]] = {}
    for idx, r in enumerate(rows):
        g = r.get(group_col)
        if g is None or str(g).strip() == "":
            continue
        g_str = str(g).strip()
        nv = sc.to_finite(r.get(num_col), allow_bool=True)
        dv = sc.to_finite(r.get(den_col), allow_bool=True)
        if nv is None or dv is None:
            continue
        obs_by_g.setdefault(g_str, []).append((nv, dv))
        if cluster_col:
            c_raw = r.get(cluster_col)
            c_key = str(c_raw).strip() if (c_raw is not None and str(c_raw).strip() != "") else f"__row_{idx}"
        else:
            c_key = f"__row_{idx}"
        clusters_by_g.setdefault(g_str, {}).setdefault(c_key, []).append((nv, dv))
    return obs_by_g, clusters_by_g


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Bootstrap CI (i.i.d. or Cluster), exact Welch-Satterthwaite, tie-corrected Mann-Whitney, proportion/ratio & multi-group FDR"
    )
    parser.add_argument("--run-dir", default=os.environ.get("QUANTI_RUN_DIR", "."))
    parser.add_argument("--out", default=os.environ.get("QUANTI_OUT", "analysis-results.json"))
    parser.add_argument("--table", default=None)
    parser.add_argument("--group", required=True)
    parser.add_argument("--metric", default=None)
    parser.add_argument("--group-a", default=None)
    parser.add_argument("--group-b", default=None)
    parser.add_argument(
        "--mode",
        choices=("mean", "proportion", "ratio"),
        default="mean",
        help="Inference mode: mean (default), proportion (Wilson + Fisher), or ratio (numerator/denominator)",
    )
    parser.add_argument("--numerator", default=None, help="Numerator column for --mode ratio")
    parser.add_argument("--denominator", default=None, help="Denominator column for --mode ratio")
    parser.add_argument(
        "--cluster-col",
        default=None,
        help="Optional entity/cluster column for Cluster Bootstrap resampling",
    )
    parser.add_argument(
        "--multi-group",
        action="store_true",
        help="Run all pairwise group tests with Benjamini-Hochberg FDR and Holm-Bonferroni corrections",
    )
    parser.add_argument("--resamples", type=int, default=2000, help="Bootstrap resamples (default: 2000)")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--alpha", type=float, default=0.05)
    parser.add_argument("--contract-id", default="group-inference")
    parser.add_argument("--include-duplicates", action="store_true")
    args = parser.parse_args()

    if args.resamples < 20:
        raise SystemExit(f"--resamples must be >= 20, got {args.resamples}")
    if not (0.0 < args.alpha < 0.5):
        raise SystemExit(f"--alpha must be in (0, 0.5), got {args.alpha}")
    if args.mode == "ratio":
        if not (args.numerator and args.denominator):
            raise SystemExit("--mode ratio requires both --numerator and --denominator")
    else:
        if not args.metric:
            raise SystemExit(f"--mode {args.mode} requires --metric")
    if not args.multi_group and not (args.group_a and args.group_b):
        raise SystemExit("Provide both --group-a and --group-b (or pass --multi-group)")

    solver_engine = sc.detect_solver_engine()
    rows = sc.load_table_rows(args.run_dir, args.table, args.include_duplicates)
    cid = args.contract_id
    boot_unit = f"cluster:{args.cluster_col}" if args.cluster_col else "observation"
    results: dict = {
        "inference-mode": {"contract_id": cid, "kind": "scalar", "value": args.mode},
        "bootstrap-resamples": {"contract_id": cid, "kind": "scalar", "value": args.resamples},
        "bootstrap-unit": {"contract_id": cid, "kind": "scalar", "value": boot_unit},
    }

    # ---------------- MULTI-GROUP MODE ----------------
    if args.multi_group:
        if args.mode == "ratio":
            obs_by_g, clusters_by_g = _group_units_ratio(
                rows, args.group, args.numerator, args.denominator, args.cluster_col
            )
            valid_groups = sorted(
                g for g, vals in obs_by_g.items()
                if len(vals) >= 2 and (not args.cluster_col or len(clusters_by_g[g]) >= 2)
            )
            if len(valid_groups) < 2:
                raise SystemExit(
                    f"--multi-group requires >= 2 groups with >= 2 resampling units, found {len(valid_groups)}"
                )
            pairs = []
            raw_ps = []
            for i in range(len(valid_groups)):
                for j in range(i + 1, len(valid_groups)):
                    ga, gb = valid_groups[i], valid_groups[j]
                    ua = [
                        (sum(x[0] for x in vs), sum(x[1] for x in vs))
                        for vs in clusters_by_g[ga].values()
                    ]
                    ub = [
                        (sum(x[0] for x in vs), sum(x[1] for x in vs))
                        for vs in clusters_by_g[gb].values()
                    ]
                    ra, va = _ratio_delta_var(ua)
                    rb, vb = _ratio_delta_var(ub)
                    se = math.sqrt(va + vb)
                    z = (ra - rb) / se if se > 0.0 else 0.0
                    p_raw = sc.normal_two_sided_p(z) if se > 0.0 else 1.0
                    raw_ps.append(p_raw)
                    pair_item = {
                        "label": f"{ga} vs {gb}",
                        "group_a": ga,
                        "group_b": gb,
                        "ratio_a": sc.r6(ra),
                        "ratio_b": sc.r6(rb),
                        "diff": sc.r6(ra - rb),
                        "raw_p": sc.r6(p_raw),
                    }
                    if args.cluster_col:
                        pair_item["cluster_count_a"] = len(ua)
                        pair_item["cluster_count_b"] = len(ub)
                    pairs.append(pair_item)
            _append_multigroup_fdr_summary(
                results,
                cid,
                pairs,
                raw_ps,
                args.alpha,
                f"Ratio Delta-method pairwise tests (unit={boot_unit}, {len(pairs)} pairs) with BH-FDR & Holm",
            )
        elif args.mode == "proportion":
            obs_by_g, clusters_by_g = _group_units_scalar(
                rows, args.group, args.metric, args.cluster_col, binary=True
            )
            valid_groups = sorted(
                g for g, vals in obs_by_g.items()
                if len(vals) >= 2 and (not args.cluster_col or len(clusters_by_g[g]) >= 2)
            )
            if len(valid_groups) < 2:
                raise SystemExit(
                    f"--multi-group requires >= 2 groups with >= 2 resampling units, found {len(valid_groups)}"
                )
            pairs = []
            raw_ps = []
            pair_idx = 0
            for i in range(len(valid_groups)):
                for j in range(i + 1, len(valid_groups)):
                    ga, gb = valid_groups[i], valid_groups[j]
                    va, vb = obs_by_g[ga], obs_by_g[gb]
                    ka, na = int(sum(va)), len(va)
                    kb, nb = int(sum(vb)), len(vb)
                    pa, pb = ka / na, kb / nb
                    if args.cluster_col:
                        a_units = list(clusters_by_g[ga].values())
                        b_units = list(clusters_by_g[gb].values())
                        cb = _cluster_bootstrap_pair_inference(
                            a_units, b_units, args.resamples, args.seed + pair_idx, args.alpha
                        )
                        raw_ps.append(cb["p_value"])
                        pairs.append(
                            {
                                "label": f"{ga} vs {gb}",
                                "group_a": ga,
                                "group_b": gb,
                                "n_a": na,
                                "n_b": nb,
                                "cluster_count_a": len(a_units),
                                "cluster_count_b": len(b_units),
                                "p_a": sc.r6(pa),
                                "p_b": sc.r6(pb),
                                "diff": sc.r6(pa - pb),
                                "cluster_ci_low": sc.r6(cb["ci_low"]),
                                "cluster_ci_high": sc.r6(cb["ci_high"]),
                                "cluster_boot_se": sc.r6(cb["boot_se"]),
                                "raw_p": sc.r6(cb["p_value"]),
                                "raw_p_cluster_boot": sc.r6(cb["p_value"]),
                            }
                        )
                    else:
                        tp = sc.two_proportion_test(ka, na, kb, nb)
                        raw_ps.append(tp["fisher_p_value"])
                        pairs.append(
                            {
                                "label": f"{ga} vs {gb}",
                                "group_a": ga,
                                "group_b": gb,
                                "p_a": sc.r6(tp["p1"]),
                                "p_b": sc.r6(tp["p2"]),
                                "diff": sc.r6(tp["diff"]),
                                "raw_p_fisher": sc.r6(tp["fisher_p_value"]),
                                "raw_p_z": sc.r6(tp["z_p_value"]),
                            }
                        )
                    pair_idx += 1
            prop_trace = (
                f"Cluster Bootstrap pairwise proportion tests (unit={boot_unit}, resamples={args.resamples}, "
                f"seed={args.seed}, {len(pairs)} pairs) with BH-FDR & Holm"
                if args.cluster_col
                else f"Fisher exact pairwise tests ({len(pairs)} pairs) with BH-FDR & Holm"
            )
            _append_multigroup_fdr_summary(results, cid, pairs, raw_ps, args.alpha, prop_trace)
        else:
            obs_by_g, clusters_by_g = _group_units_scalar(
                rows, args.group, args.metric, args.cluster_col, binary=False
            )
            valid_groups = sorted(
                g for g, vals in obs_by_g.items()
                if len(vals) >= 2 and (not args.cluster_col or len(clusters_by_g[g]) >= 2)
            )
            if len(valid_groups) < 2:
                raise SystemExit(
                    f"--multi-group requires >= 2 groups with >= 2 resampling units, found {len(valid_groups)}"
                )
            if args.cluster_col:
                pairs = []
                raw_ps = []
                pair_idx = 0
                for i in range(len(valid_groups)):
                    for j in range(i + 1, len(valid_groups)):
                        ga, gb = valid_groups[i], valid_groups[j]
                        va, vb = obs_by_g[ga], obs_by_g[gb]
                        a_units = list(clusters_by_g[ga].values())
                        b_units = list(clusters_by_g[gb].values())
                        cb = _cluster_bootstrap_pair_inference(
                            a_units,
                            b_units,
                            args.resamples,
                            args.seed + pair_idx,
                            args.alpha,
                            include_median=True,
                        )
                        raw_ps.append(cb["p_value"])
                        pairs.append(
                            {
                                "label": f"{ga} vs {gb}",
                                "group_a": ga,
                                "group_b": gb,
                                "n_a": len(va),
                                "n_b": len(vb),
                                "cluster_count_a": len(a_units),
                                "cluster_count_b": len(b_units),
                                "mean_diff": sc.r6(sc.mean(va) - sc.mean(vb)),
                                "median_diff": sc.r6(sc.median(va) - sc.median(vb)),
                                "hedges_g": sc.r6(sc.hedges_g(va, vb)),
                                "cliffs_delta": sc.r6(sc.cliffs_delta(va, vb)),
                                "cluster_ci_low": sc.r6(cb["ci_low"]),
                                "cluster_ci_high": sc.r6(cb["ci_high"]),
                                "cluster_median_ci_low": sc.r6(cb["median_ci_low"]),
                                "cluster_median_ci_high": sc.r6(cb["median_ci_high"]),
                                "cluster_boot_se": sc.r6(cb["boot_se"]),
                                "raw_p": sc.r6(cb["p_value"]),
                                "raw_p_cluster_boot": sc.r6(cb["p_value"]),
                            }
                        )
                        pair_idx += 1
                _append_multigroup_fdr_summary(
                    results,
                    cid,
                    pairs,
                    raw_ps,
                    args.alpha,
                    (
                        f"Cluster Bootstrap pairwise mean/median tests (unit={boot_unit}, "
                        f"resamples={args.resamples}, seed={args.seed}, {len(pairs)} pairs) "
                        "with Benjamini-Hochberg FDR & Holm-Bonferroni corrections"
                    ),
                )
            else:
                kw = sc.kruskal_wallis_test([obs_by_g[g] for g in valid_groups])
                results["kruskal-wallis-h"] = {
                    "contract_id": cid,
                    "kind": "scalar",
                    "value": sc.r6(kw["h_stat"]),
                    "computation_trace": kw["engine"],
                }
                results["kruskal-wallis-p-value"] = {
                    "contract_id": cid,
                    "kind": "scalar",
                    "value": sc.r6(kw["p_value"]),
                    "computation_trace": kw["engine"],
                }
                pairs = []
                raw_welch = []
                raw_mw = []
                for i in range(len(valid_groups)):
                    for j in range(i + 1, len(valid_groups)):
                        ga, gb = valid_groups[i], valid_groups[j]
                        va, vb = obs_by_g[ga], obs_by_g[gb]
                        try:
                            wt = sc.welch_test(va, vb, alpha=args.alpha)
                            w_t, w_df, w_p = wt["t_stat"], wt["df"], wt["p_value"]
                        except ValueError:
                            w_t, w_df, w_p = 0.0, float(len(va) + len(vb) - 2), 0.0
                        mw = sc.mann_whitney_test(va, vb)
                        raw_welch.append(w_p)
                        raw_mw.append(mw["p_value"])
                        pairs.append(
                            {
                                "label": f"{ga} vs {gb}",
                                "group_a": ga,
                                "group_b": gb,
                                "n_a": len(va),
                                "n_b": len(vb),
                                "mean_diff": sc.r6(sc.mean(va) - sc.mean(vb)),
                                "median_diff": sc.r6(sc.median(va) - sc.median(vb)),
                                "hedges_g": sc.r6(sc.hedges_g(va, vb)),
                                "cliffs_delta": sc.r6(sc.cliffs_delta(va, vb)),
                                "welch_t": sc.r6(w_t),
                                "welch_df": sc.r6(w_df),
                                "raw_p_welch": sc.r6(w_p),
                                "raw_p_mw": sc.r6(mw["p_value"]),
                            }
                        )
                _append_multigroup_fdr_summary(
                    results,
                    cid,
                    pairs,
                    raw_welch,
                    args.alpha,
                    (
                        f"Pairwise Welch & tie-corrected Mann-Whitney ({len(pairs)} pairs) "
                        "with Benjamini-Hochberg FDR & Holm-Bonferroni corrections"
                    ),
                    bh_key="bh_fdr_p_welch",
                    holm_key="holm_p_welch",
                    secondary_ps=(raw_mw, "bh_fdr_p_mw", "holm_p_mw"),
                )

        sc.write_results_json(
            args.out,
            results,
            transformation_version="template-bootstrap-hypothesis-v2",
            solver_engine=solver_engine,
        )
        return

    # ---------------- TWO-GROUP MODES ----------------
    ga, gb = args.group_a, args.group_b

    if args.mode == "ratio":
        obs_by_g, clusters_by_g = _group_units_ratio(
            rows, args.group, args.numerator, args.denominator, args.cluster_col
        )
        a_obs = obs_by_g.get(ga, [])
        b_obs = obs_by_g.get(gb, [])
        if len(a_obs) < 2 or len(b_obs) < 2:
            raise SystemExit(f"Need >= 2 observations per group: {ga}={len(a_obs)}, {gb}={len(b_obs)}")
        a_units = [(sum(x[0] for x in vs), sum(x[1] for x in vs)) for vs in clusters_by_g[ga].values()]
        b_units = [(sum(x[0] for x in vs), sum(x[1] for x in vs)) for vs in clusters_by_g[gb].values()]
        if len(a_units) < 2 or len(b_units) < 2:
            raise SystemExit(f"Need >= 2 resampling units per group: {ga}={len(a_units)}, {gb}={len(b_units)}")

        ra, var_a = _ratio_delta_var(a_units)
        rb, var_b = _ratio_delta_var(b_units)
        obs_diff = ra - rb
        se_diff = math.sqrt(var_a + var_b)
        z_stat = obs_diff / se_diff if se_diff > 0.0 else 0.0
        z_p = sc.normal_two_sided_p(z_stat) if se_diff > 0.0 else 1.0
        (diff_lo, diff_hi), (ra_lo, ra_hi), (rb_lo, rb_hi) = _bootstrap_ratio(
            a_units, b_units, args.resamples, args.seed, args.alpha
        )

        results["obs-ratio-a"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(ra)}
        results["obs-ratio-b"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(rb)}
        results["obs-ratio-diff"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(obs_diff)}
        results["ratio-delta-z-stat"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(z_stat)}
        results["ratio-delta-p-value"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(z_p)}
        if args.cluster_col:
            results["cluster-count-a"] = {"contract_id": cid, "kind": "scalar", "value": len(a_units)}
            results["cluster-count-b"] = {"contract_id": cid, "kind": "scalar", "value": len(b_units)}
        results["bootstrap-diff-ci-series"] = {
            "contract_id": cid,
            "kind": "series",
            "value": [
                {
                    "label": f"比率差 ({ga} - {gb})",
                    "low": sc.r6(diff_lo),
                    "mid": sc.r6(obs_diff),
                    "high": sc.r6(diff_hi),
                },
                {"label": f"比率 ({ga})", "low": sc.r6(ra_lo), "mid": sc.r6(ra), "high": sc.r6(ra_hi)},
                {"label": f"比率 ({gb})", "low": sc.r6(rb_lo), "mid": sc.r6(rb), "high": sc.r6(rb_hi)},
            ],
            "computation_trace": (
                f"seed={args.seed}, resamples={args.resamples}, unit={boot_unit}, "
                f"ratio=sum({args.numerator})/sum({args.denominator}), 95% percentile bootstrap CI"
            ),
        }

    elif args.mode == "proportion":
        obs_by_g, clusters_by_g = _group_units_scalar(
            rows, args.group, args.metric, args.cluster_col, binary=True
        )
        a_vals = obs_by_g.get(ga, [])
        b_vals = obs_by_g.get(gb, [])
        if len(a_vals) < 2 or len(b_vals) < 2:
            raise SystemExit(f"Need >= 2 observations per group: {ga}={len(a_vals)}, {gb}={len(b_vals)}")
        a_units = list(clusters_by_g[ga].values())
        b_units = list(clusters_by_g[gb].values())
        if len(a_units) < 2 or len(b_units) < 2:
            raise SystemExit(f"Need >= 2 resampling units per group: {ga}={len(a_units)}, {gb}={len(b_units)}")

        ka, na = int(sum(a_vals)), len(a_vals)
        kb, nb = int(sum(b_vals)), len(b_vals)
        pa, wa_lo, wa_hi = sc.wilson_ci(ka, na, alpha=args.alpha)
        pb, wb_lo, wb_hi = sc.wilson_ci(kb, nb, alpha=args.alpha)
        tp = sc.two_proportion_test(ka, na, kb, nb)
        (boot_lo, boot_hi), _ = _bootstrap_mean_median(a_units, b_units, args.resamples, args.seed, args.alpha)

        results["obs-prop-a"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(pa)}
        results["obs-prop-b"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(pb)}
        results["obs-prop-diff"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(pa - pb)}
        results["two-prop-z-stat"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(tp["z_stat"])}
        results["two-prop-p-value"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(tp["z_p_value"])}
        results["fisher-exact-p-value"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(tp["fisher_p_value"]),
            "computation_trace": tp["engine"],
        }
        if args.cluster_col:
            results["cluster-count-a"] = {"contract_id": cid, "kind": "scalar", "value": len(a_units)}
            results["cluster-count-b"] = {"contract_id": cid, "kind": "scalar", "value": len(b_units)}
        results["proportion-wilson-ci-series"] = {
            "contract_id": cid,
            "kind": "series",
            "value": [
                {"label": ga, "k": ka, "n": na, "low": sc.r6(wa_lo), "mid": sc.r6(pa), "high": sc.r6(wa_hi)},
                {"label": gb, "k": kb, "n": nb, "low": sc.r6(wb_lo), "mid": sc.r6(pb), "high": sc.r6(wb_hi)},
            ],
            "computation_trace": f"Wilson score {int(round((1 - args.alpha) * 100))}% CI",
        }
        results["bootstrap-diff-ci-series"] = {
            "contract_id": cid,
            "kind": "series",
            "value": [
                {
                    "label": f"比例差 ({ga} - {gb})",
                    "low": sc.r6(boot_lo),
                    "mid": sc.r6(pa - pb),
                    "high": sc.r6(boot_hi),
                }
            ],
            "computation_trace": (
                f"seed={args.seed}, resamples={args.resamples}, unit={boot_unit}, 95% percentile bootstrap CI"
            ),
        }

    else:
        # Default continuous mean/median mode
        obs_by_g, clusters_by_g = _group_units_scalar(
            rows, args.group, args.metric, args.cluster_col, binary=False
        )
        a_vals = obs_by_g.get(ga, [])
        b_vals = obs_by_g.get(gb, [])
        if len(a_vals) < 2 or len(b_vals) < 2:
            raise SystemExit(
                f"Need >= 2 observations per group: {ga}={len(a_vals)}, {gb}={len(b_vals)}"
            )
        a_units = list(clusters_by_g[ga].values())
        b_units = list(clusters_by_g[gb].values())
        if len(a_units) < 2 or len(b_units) < 2:
            raise SystemExit(
                f"Need >= 2 resampling units per group: {ga}={len(a_units)}, {gb}={len(b_units)}"
            )

        (mean_ci_lo, mean_ci_hi), (med_ci_lo, med_ci_hi) = _bootstrap_mean_median(
            a_units, b_units, args.resamples, args.seed, args.alpha
        )
        obs_mean_diff = sc.mean(a_vals) - sc.mean(b_vals)
        obs_med_diff = sc.median(a_vals) - sc.median(b_vals)

        wt = sc.welch_test(a_vals, b_vals, alpha=args.alpha)
        mw = sc.mann_whitney_test(a_vals, b_vals)
        hg = sc.hedges_g(a_vals, b_vals)
        cd = sc.cliffs_delta(a_vals, b_vals)

        results["obs-mean-diff"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(obs_mean_diff)}
        results["obs-median-diff"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(obs_med_diff)}
        results["welch-t-stat"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(wt["t_stat"]),
            "computation_trace": wt["engine"],
        }
        results["welch-df"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(wt["df"]),
            "computation_trace": wt["engine"],
        }
        results["welch-p-value"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(wt["p_value"]),
            "computation_trace": f"{wt['engine']} (df={sc.r6(wt['df'])})",
        }
        results["welch-ci-low"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(wt["ci_low"])}
        results["welch-ci-high"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(wt["ci_high"])}
        results["mann-whitney-u"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(mw["u_stat"]),
            "computation_trace": f"{mw['engine']} ({mw['method']})",
        }
        results["mann-whitney-p-value"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(mw["p_value"]),
            "computation_trace": f"{mw['engine']} ({mw['method']}, tie_corrected={mw['tie_corrected']})",
        }
        results["hedges-g"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(hg)}
        results["cliffs-delta"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(cd)}
        if args.cluster_col:
            results["cluster-count-a"] = {"contract_id": cid, "kind": "scalar", "value": len(a_units)}
            results["cluster-count-b"] = {"contract_id": cid, "kind": "scalar", "value": len(b_units)}
        results["bootstrap-diff-ci-series"] = {
            "contract_id": cid,
            "kind": "series",
            "value": [
                {
                    "label": f"均值差 ({ga} - {gb})",
                    "low": sc.r6(mean_ci_lo),
                    "mid": sc.r6(obs_mean_diff),
                    "high": sc.r6(mean_ci_hi),
                },
                {
                    "label": f"中位数差 ({ga} - {gb})",
                    "low": sc.r6(med_ci_lo),
                    "mid": sc.r6(obs_med_diff),
                    "high": sc.r6(med_ci_hi),
                },
            ],
            "computation_trace": (
                f"seed={args.seed}, resamples={args.resamples}, unit={boot_unit}, "
                f"{int(round((1 - args.alpha) * 100))}% percentile bootstrap CI"
            ),
        }

    sc.write_results_json(
        args.out,
        results,
        transformation_version="template-bootstrap-hypothesis-v2",
        solver_engine=solver_engine,
    )


if __name__ == "__main__":
    main()
