#!/usr/bin/env python3
"""Reusable deterministic bootstrap CI & two-group hypothesis test template."""

import argparse
import json
import math
import os
import random
import sys

_TPL_DIR = os.path.dirname(os.path.abspath(__file__))
if _TPL_DIR not in sys.path:
    sys.path.insert(0, _TPL_DIR)

from _common import (  # noqa: E402
    load_table_rows,
    mean,
    median,
    normal_two_sided_p,
    quantile,
    r6,
    sample_var,
    student_t_two_sided_p,
    welch_satterthwaite_df,
)


def welch_test(a, b):
    try:
        from scipy import stats as sp_stats  # type: ignore

        res = sp_stats.ttest_ind(a, b, equal_var=False)
        return float(res.statistic), float(res.pvalue), "scipy.stats.ttest_ind"
    except Exception:
        na, nb = len(a), len(b)
        va, vb = sample_var(a), sample_var(b)
        se = math.sqrt(va / na + vb / nb)
        if se == 0.0:
            return 0.0, 1.0, "pure-python-student-t"
        t_stat = (mean(a) - mean(b)) / se
        df = welch_satterthwaite_df(va, na, vb, nb)
        p_val = student_t_two_sided_p(t_stat, df)
        return t_stat, p_val, "pure-python-student-t"


def mann_whitney_test(a, b):
    try:
        from scipy import stats as sp_stats  # type: ignore

        res = sp_stats.mannwhitneyu(a, b, alternative="two-sided")
        return float(res.statistic), float(res.pvalue), "scipy.stats.mannwhitneyu"
    except Exception:
        # Pure-Python U statistic with tie-corrected normal approximation
        na, nb = len(a), len(b)
        n_total = na + nb
        u = 0.0
        for x in a:
            for y in b:
                if x > y:
                    u += 1.0
                elif x == y:
                    u += 0.5
        mu = na * nb / 2.0
        tie_counts = {}
        for v in a:
            tie_counts[v] = tie_counts.get(v, 0) + 1
        for v in b:
            tie_counts[v] = tie_counts.get(v, 0) + 1
        tie_sum = sum(t ** 3 - t for t in tie_counts.values() if t > 1)
        denom = n_total ** 3 - n_total
        tie_factor = (1.0 - tie_sum / denom) if denom > 0 else 0.0
        var_u = (na * nb * (n_total + 1.0) / 12.0) * max(0.0, tie_factor)
        sigma = math.sqrt(var_u)
        if sigma <= 0.0:
            return u, 1.0, "normal-approx-fallback"
        z = (u - mu) / sigma
        return u, normal_two_sided_p(z), "normal-approx-fallback"


def main():
    parser = argparse.ArgumentParser(description="Bootstrap CI & hypothesis tests for two groups")
    parser.add_argument("--run-dir", default=os.environ.get("QUANTI_RUN_DIR", "."))
    parser.add_argument("--out", default=os.environ.get("QUANTI_OUT", "analysis-results.json"))
    parser.add_argument("--table", default=None)
    parser.add_argument("--group", required=True)
    parser.add_argument("--metric", required=True)
    parser.add_argument("--group-a", required=True)
    parser.add_argument("--group-b", required=True)
    parser.add_argument("--resamples", type=int, default=1000)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--contract-id", default="group-inference")
    parser.add_argument("--include-duplicates", action="store_true")
    args = parser.parse_args()

    rows = load_table_rows(args.run_dir, args.table, args.include_duplicates)
    a_vals, b_vals = [], []
    for r in rows:
        g = str(r.get(args.group, "")).strip()
        v = r.get(args.metric)
        if not (isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)):
            continue
        if g == args.group_a:
            a_vals.append(float(v))
        elif g == args.group_b:
            b_vals.append(float(v))

    if len(a_vals) < 2 or len(b_vals) < 2:
        raise SystemExit(
            f"Need >= 2 observations per group: {args.group_a}={len(a_vals)}, {args.group_b}={len(b_vals)}"
        )

    rng = random.Random(args.seed)
    na, nb = len(a_vals), len(b_vals)
    boot_mean_diffs = []
    boot_med_diffs = []
    for _ in range(args.resamples):
        sa = [a_vals[rng.randrange(na)] for _ in range(na)]
        sb = [b_vals[rng.randrange(nb)] for _ in range(nb)]
        boot_mean_diffs.append(mean(sa) - mean(sb))
        boot_med_diffs.append(median(sa) - median(sb))
    boot_mean_diffs.sort()
    boot_med_diffs.sort()

    obs_mean_diff = mean(a_vals) - mean(b_vals)
    obs_med_diff = median(a_vals) - median(b_vals)
    mean_ci_lo, mean_ci_hi = quantile(boot_mean_diffs, 0.025), quantile(boot_mean_diffs, 0.975)
    med_ci_lo, med_ci_hi = quantile(boot_med_diffs, 0.025), quantile(boot_med_diffs, 0.975)

    t_stat, t_p, t_impl = welch_test(a_vals, b_vals)
    u_stat, u_p, u_impl = mann_whitney_test(a_vals, b_vals)

    cid = args.contract_id
    out = {
        "schema_version": "3.1",
        "input": {"transformation_version": "template-bootstrap-hypothesis-v1"},
        "results": {
            "obs-mean-diff": {"contract_id": cid, "kind": "scalar", "value": r6(obs_mean_diff)},
            "obs-median-diff": {"contract_id": cid, "kind": "scalar", "value": r6(obs_med_diff)},
            "welch-t-stat": {"contract_id": cid, "kind": "scalar", "value": r6(t_stat), "computation_trace": t_impl},
            "welch-p-value": {"contract_id": cid, "kind": "scalar", "value": r6(t_p), "computation_trace": t_impl},
            "mann-whitney-u": {"contract_id": cid, "kind": "scalar", "value": r6(u_stat), "computation_trace": u_impl},
            "mann-whitney-p-value": {"contract_id": cid, "kind": "scalar", "value": r6(u_p), "computation_trace": u_impl},
            "bootstrap-diff-ci-series": {
                "contract_id": cid,
                "kind": "series",
                "value": [
                    {
                        "label": f"均值差 ({args.group_a} - {args.group_b})",
                        "low": r6(mean_ci_lo),
                        "mid": r6(obs_mean_diff),
                        "high": r6(mean_ci_hi),
                    },
                    {
                        "label": f"中位数差 ({args.group_a} - {args.group_b})",
                        "low": r6(med_ci_lo),
                        "mid": r6(obs_med_diff),
                        "high": r6(med_ci_hi),
                    },
                ],
                "computation_trace": f"seed={args.seed}, resamples={args.resamples}, 95% percentile bootstrap CI",
            },
        },
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
