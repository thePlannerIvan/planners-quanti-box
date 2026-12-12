#!/usr/bin/env python3
"""Reusable grouped comparison operator with real effect sizes, Kruskal-Wallis, low-base guard,
negative-value protection, ratio-of-sums comparison, and Simpson's paradox stratification check.
"""

from __future__ import annotations

import argparse
import os
import sys

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

import _stats_common as sc


def _relative_lift(a: float, b: float) -> float | None:
    if b == 0.0:
        return None
    return (a - b) / abs(b)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Grouped comparison with Hedges' g, Cliff's delta, Kruskal-Wallis, low-base & Simpson guards"
    )
    parser.add_argument("--run-dir", default=os.environ.get("QUANTI_RUN_DIR", "."))
    parser.add_argument("--out", default=os.environ.get("QUANTI_OUT", "analysis-results.json"))
    parser.add_argument("--table", default=None)
    parser.add_argument("--group", required=True, help="Grouping column name")
    parser.add_argument(
        "--metric",
        default=None,
        help="Numeric metric column name (optional if both --numerator and --denominator are supplied)",
    )
    parser.add_argument(
        "--min-n",
        type=int,
        default=5,
        help="Minimum group sample size before low-base guard flags & excludes from extreme-gap lead (default: 5)",
    )
    parser.add_argument(
        "--numerator",
        default=None,
        help="Optional numerator column to contrast Ratio-of-Sums vs Mean-of-Ratios",
    )
    parser.add_argument(
        "--denominator",
        default=None,
        help="Optional denominator column paired with --numerator",
    )
    parser.add_argument(
        "--stratify",
        default=None,
        help="Optional stratification column to detect Simpson's paradox / mix-shift direction reversals",
    )
    parser.add_argument("--contract-id", default="grouped-comparison")
    parser.add_argument("--include-duplicates", action="store_true")
    args = parser.parse_args()

    if args.min_n < 1:
        raise SystemExit(f"--min-n must be >= 1, got {args.min_n}")
    if bool(args.numerator) != bool(args.denominator):
        raise SystemExit("--numerator and --denominator must be provided together")
    metric_col = args.metric or args.numerator
    if not metric_col:
        raise SystemExit("Provide --metric (or both --numerator and --denominator)")

    solver_engine = sc.detect_solver_engine()
    rows = sc.load_table_rows(args.run_dir, args.table, args.include_duplicates)

    buckets: dict[str, list[float]] = {}
    for r in rows:
        g = r.get(args.group)
        if g is None or str(g).strip() == "":
            continue
        v = sc.to_finite(r.get(metric_col), allow_bool=True)
        if v is not None:
            buckets.setdefault(str(g).strip(), []).append(v)

    if len(buckets) < 2:
        raise SystemExit(
            f"Grouped comparison requires >= 2 valid groups in {args.group!r}; found {len(buckets)}"
        )

    all_vals = [v for vs in buckets.values() for v in vs]
    has_negatives = any(v < 0.0 for v in all_vals)
    total_sum = sum(all_vals)
    total_n = len(all_vals)

    # Sort deterministically: median desc, mean desc, label asc
    sorted_groups = sorted(
        buckets.items(),
        key=lambda kv: (-sc.median(kv[1]), -sc.mean(kv[1]), kv[0]),
    )

    summary_rows = []
    for grp, vs in sorted_groups:
        s = sorted(vs)
        q25 = sc.quantile(s, 0.25)
        med = sc.quantile(s, 0.50)
        q75 = sc.quantile(s, 0.75)
        assert q25 is not None and med is not None and q75 is not None
        g_mean = sc.mean(s)
        g_std = sc.sample_std(s, ddof=1)
        g_sum = sum(s)
        zero_cnt = sum(1 for v in s if v == 0.0)
        low_base = len(s) < args.min_n
        if has_negatives:
            share_val = None
            net_contrib = sc.r6(g_sum)
        else:
            share_val = sc.r6(g_sum / total_sum) if total_sum != 0.0 else 0.0
            net_contrib = sc.r6(g_sum)

        summary_rows.append(
            {
                "label": grp,
                "n": len(s),
                "value": sc.r6(med),
                "mean": sc.r6(g_mean),
                "std": sc.r6(g_std),
                "sum": sc.r6(g_sum),
                "share": share_val,
                "net_contribution": net_contrib,
                "low": sc.r6(q25),
                "mid": sc.r6(med),
                "high": sc.r6(q75),
                "iqr": sc.r6(q75 - q25),
                "zero_count": zero_cnt,
                "zero_share": sc.r6(zero_cnt / len(s)),
                "low_base": low_base,
            }
        )

    low_base_count = sum(1 for r in summary_rows if r["low_base"])
    eligible_rows = [r for r in summary_rows if not r["low_base"]]
    used_low_base_fallback = len(eligible_rows) < 2
    ranking_pool = summary_rows if used_low_base_fallback else eligible_rows

    top_row = ranking_pool[0]
    bot_row = ranking_pool[-1]
    top_vals = buckets[top_row["label"]]
    bot_vals = buckets[bot_row["label"]]

    median_gap = sc.r6(top_row["value"] - bot_row["value"])
    rel_med_lift = _relative_lift(top_row["value"], bot_row["value"])
    rel_mean_lift = _relative_lift(top_row["mean"], bot_row["mean"])
    top_bot_hedges_g = sc.hedges_g(top_vals, bot_vals)
    top_bot_cliffs_delta = sc.cliffs_delta(top_vals, bot_vals)

    # Omnibus Kruskal-Wallis test across eligible groups (or all groups if < 2 eligible)
    kw_pool_labels = [r["label"] for r in ranking_pool]
    kw = sc.kruskal_wallis_test([buckets[lbl] for lbl in kw_pool_labels])

    # Pairwise effect sizes across ranking pool
    pairwise_effects = []
    for i in range(len(ranking_pool)):
        for j in range(i + 1, len(ranking_pool)):
            ra, rb = ranking_pool[i], ranking_pool[j]
            va, vb = buckets[ra["label"]], buckets[rb["label"]]
            rm_lift = _relative_lift(ra["value"], rb["value"])
            rn_lift = _relative_lift(ra["mean"], rb["mean"])
            pairwise_effects.append(
                {
                    "label": f"{ra['label']} vs {rb['label']}",
                    "group_a": ra["label"],
                    "group_b": rb["label"],
                    "n_a": ra["n"],
                    "n_b": rb["n"],
                    "median_diff": sc.r6(ra["value"] - rb["value"]),
                    "mean_diff": sc.r6(ra["mean"] - rb["mean"]),
                    "relative_median_lift": sc.r6(rm_lift) if rm_lift is not None else None,
                    "relative_mean_lift": sc.r6(rn_lift) if rn_lift is not None else None,
                    "hedges_g": sc.r6(sc.hedges_g(va, vb)),
                    "cliffs_delta": sc.r6(sc.cliffs_delta(va, vb)),
                    "low_base_pair": bool(ra["low_base"] or rb["low_base"]),
                }
            )

    gap_trace = (
        f"{top_row['label']} (n={top_row['n']}, med={top_row['value']}) - "
        f"{bot_row['label']} (n={bot_row['n']}, med={bot_row['value']})"
    )
    if used_low_base_fallback:
        gap_trace += f"; WARNING: <2 groups met min_n={args.min_n}, compared all groups"
    elif low_base_count > 0:
        excluded = [r["label"] for r in summary_rows if r["low_base"]]
        gap_trace += f"; excluded low-base groups (n<{args.min_n}): {excluded}"

    cid = args.contract_id
    results: dict = {
        "group-count": {"contract_id": cid, "kind": "scalar", "value": len(summary_rows)},
        "total-n": {"contract_id": cid, "kind": "scalar", "value": total_n},
        "low-base-threshold": {"contract_id": cid, "kind": "scalar", "value": args.min_n},
        "low-base-group-count": {"contract_id": cid, "kind": "scalar", "value": low_base_count},
        "has-negative-values": {"contract_id": cid, "kind": "scalar", "value": has_negatives},
        "share-metric-mode": {
            "contract_id": cid,
            "kind": "scalar",
            "value": "net-contribution-negatives-present" if has_negatives else "positive-share",
        },
        "top-vs-bottom-median-gap": {
            "contract_id": cid,
            "kind": "scalar",
            "value": median_gap,
            "computation_trace": gap_trace,
        },
        "top-vs-bottom-hedges-g": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(top_bot_hedges_g),
            "computation_trace": f"Hedges' g ({top_row['label']} vs {bot_row['label']})",
        },
        "top-vs-bottom-cliffs-delta": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(top_bot_cliffs_delta),
            "computation_trace": f"Cliff's delta ({top_row['label']} vs {bot_row['label']})",
        },
        "top-vs-bottom-relative-median-lift": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(rel_med_lift) if rel_med_lift is not None else 0.0,
            "computation_trace": (
                f"({top_row['value']} - {bot_row['value']}) / |{bot_row['value']}|"
                if rel_med_lift is not None
                else f"bottom median is 0 ({bot_row['label']}); relative lift undefined"
            ),
        },
        "top-vs-bottom-relative-mean-lift": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(rel_mean_lift) if rel_mean_lift is not None else 0.0,
            "computation_trace": (
                f"({top_row['mean']} - {bot_row['mean']}) / |{bot_row['mean']}|"
                if rel_mean_lift is not None
                else f"bottom mean is 0 ({bot_row['label']}); relative lift undefined"
            ),
        },
        "kruskal-wallis-h": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(kw["h_stat"]),
            "computation_trace": f"{kw['engine']}; groups={kw_pool_labels}",
        },
        "kruskal-wallis-df": {"contract_id": cid, "kind": "scalar", "value": kw["df"]},
        "kruskal-wallis-p-value": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(kw["p_value"]),
            "computation_trace": f"{kw['engine']}; df={kw['df']}",
        },
        "group-median-series": {
            "contract_id": cid,
            "kind": "series",
            "value": [
                {
                    "label": r["label"],
                    "value": r["value"],
                    "n": r["n"],
                    "mean": r["mean"],
                    "std": r["std"],
                    "sum": r["sum"],
                    "share": r["share"],
                    "net_contribution": r["net_contribution"],
                    "iqr": r["iqr"],
                    "zero_count": r["zero_count"],
                    "zero_share": r["zero_share"],
                    "low_base": r["low_base"],
                }
                for r in summary_rows
            ],
        },
        "group-iqr-interval-series": {
            "contract_id": cid,
            "kind": "series",
            "value": [
                {"label": r["label"], "low": r["low"], "mid": r["mid"], "high": r["high"]}
                for r in summary_rows
            ],
        },
        "group-pairwise-effect-series": {
            "contract_id": cid,
            "kind": "series",
            "value": pairwise_effects,
        },
    }

    # Optional Ratio-of-Sums vs Mean-of-Ratios comparison
    if args.numerator and args.denominator:
        ratio_buckets: dict[str, list[tuple[float, float]]] = {}
        for r in rows:
            g = r.get(args.group)
            if g is None or str(g).strip() == "":
                continue
            nv = sc.to_finite(r.get(args.numerator), allow_bool=True)
            dv = sc.to_finite(r.get(args.denominator), allow_bool=True)
            if nv is not None and dv is not None:
                ratio_buckets.setdefault(str(g).strip(), []).append((nv, dv))

        ratio_series = []
        for grp in sorted(ratio_buckets.keys()):
            pairs = ratio_buckets[grp]
            num_sum = sum(nv for nv, _ in pairs)
            den_sum = sum(dv for _, dv in pairs)
            zero_den = sum(1 for _, dv in pairs if dv == 0.0)
            row_ratios = [nv / dv for nv, dv in pairs if dv != 0.0]
            ros = (num_sum / den_sum) if den_sum != 0.0 else None
            mor = sc.mean(row_ratios) if row_ratios else None
            discrepancy = (ros - mor) if (ros is not None and mor is not None) else None
            ratio_series.append(
                {
                    "label": grp,
                    "n": len(pairs),
                    "numerator_sum": sc.r6(num_sum),
                    "denominator_sum": sc.r6(den_sum),
                    "value": sc.r6(ros) if ros is not None else None,
                    "ratio_of_sums": sc.r6(ros) if ros is not None else None,
                    "mean_of_ratios": sc.r6(mor) if mor is not None else None,
                    "zero_denominator_rows": zero_den,
                    "ratio_discrepancy": sc.r6(discrepancy) if discrepancy is not None else None,
                }
            )
        if ratio_series:
            results["group-ratio-comparison-series"] = {
                "contract_id": cid,
                "kind": "series",
                "value": ratio_series,
                "computation_trace": (
                    f"Ratio-of-Sums (sum({args.numerator})/sum({args.denominator})) vs "
                    f"row Mean-of-Ratios (dropping zero-denominator rows)"
                ),
            }

    # Optional Simpson's paradox / mix-shift stratification direction check
    if args.stratify:
        ga_lbl, gb_lbl = top_row["label"], bot_row["label"]
        strata_data: dict[str, dict[str, list[float]]] = {}
        for r in rows:
            g = r.get(args.group)
            st = r.get(args.stratify)
            if g is None or str(g).strip() == "" or st is None or str(st).strip() == "":
                continue
            g_str = str(g).strip()
            if g_str not in (ga_lbl, gb_lbl):
                continue
            v = sc.to_finite(r.get(metric_col), allow_bool=True)
            if v is not None:
                strata_data.setdefault(str(st).strip(), {ga_lbl: [], gb_lbl: []})[g_str].append(v)

        crude_diff = sc.mean(buckets[ga_lbl]) - sc.mean(buckets[gb_lbl])
        strat_rows = []
        shared_total_n = 0
        weighted_diff_sum = 0.0
        reversed_strata = 0
        nonzero_strata = 0

        for st_name in sorted(strata_data.keys()):
            va = strata_data[st_name][ga_lbl]
            vb = strata_data[st_name][gb_lbl]
            if not va or not vb:
                continue
            ma = sc.mean(va)
            mb = sc.mean(vb)
            s_diff = ma - mb
            s_n = len(va) + len(vb)
            shared_total_n += s_n
            weighted_diff_sum += s_n * s_diff
            direction_reversed = (crude_diff * s_diff) < 0.0
            if s_diff != 0.0:
                nonzero_strata += 1
                if direction_reversed:
                    reversed_strata += 1
            strat_rows.append(
                {
                    "label": st_name,
                    "group_a": ga_lbl,
                    "group_b": gb_lbl,
                    "n_a": len(va),
                    "n_b": len(vb),
                    "mean_a": sc.r6(ma),
                    "mean_b": sc.r6(mb),
                    "value": sc.r6(s_diff),
                    "direction_reversed": direction_reversed,
                }
            )

        adjusted_diff = (weighted_diff_sum / shared_total_n) if shared_total_n > 0 else crude_diff
        simpson_detected = bool(
            (crude_diff * adjusted_diff) < 0.0
            or (nonzero_strata > 0 and reversed_strata == nonzero_strata)
        )
        results["simpson-paradox-detected"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": simpson_detected,
            "computation_trace": (
                f"stratify={args.stratify}; focal={ga_lbl} vs {gb_lbl}; "
                f"crude_diff={sc.r6(crude_diff)}, mix_adjusted_diff={sc.r6(adjusted_diff)}, "
                f"reversed_strata={reversed_strata}/{nonzero_strata}"
            ),
        }
        results["stratified-crude-diff"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(crude_diff),
        }
        results["stratified-adjusted-diff"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(adjusted_diff),
        }
        if strat_rows:
            results["stratified-comparison-series"] = {
                "contract_id": cid,
                "kind": "series",
                "value": strat_rows,
            }

    sc.write_results_json(
        args.out,
        results,
        transformation_version="template-grouped-comparison-v2",
        solver_engine=solver_engine,
    )


if __name__ == "__main__":
    main()
