#!/usr/bin/env python3
"""Reusable deterministic bootstrap CI & two-group hypothesis test template."""

import argparse
import json
import math
import os
import random


def load_table_rows(run_dir, table_id=None, include_duplicates=False):
    manifest_path = os.path.join(run_dir, "dataset-manifest.json")
    data_path = os.path.join(run_dir, "normalized-dataset.jsonl")
    if os.path.isfile(manifest_path):
        manifest = json.load(open(manifest_path, encoding="utf-8"))
        tables = manifest.get("tables") or []
        chosen = (
            next((t for t in tables if t.get("table_id") == table_id), None)
            if table_id
            else (tables[0] if tables else None)
        )
        if chosen:
            data_path = os.path.join(run_dir, chosen["path"])
    rows = []
    with open(data_path, encoding="utf-8") as fh:
        for line in fh:
            if not line.strip():
                continue
            row = json.loads(line)
            if not include_duplicates and row.get("canonical_sample") is False:
                continue
            rows.append(row)
    return rows


def quantile(sorted_vals, p):
    idx = (len(sorted_vals) - 1) * p
    lo, hi = math.floor(idx), math.ceil(idx)
    if lo == hi:
        return sorted_vals[lo]
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (idx - lo)


def median(vals):
    return quantile(sorted(vals), 0.5)


def mean(vals):
    return sum(vals) / len(vals)


def sample_var(vals):
    if len(vals) < 2:
        return 0.0
    m = mean(vals)
    return sum((v - m) ** 2 for v in vals) / (len(vals) - 1)


def normal_two_sided_p(z):
    return math.erfc(abs(z) / math.sqrt(2.0))


def welch_test(a, b):
    try:
        from scipy import stats as sp_stats  # type: ignore

        res = sp_stats.ttest_ind(a, b, equal_var=False)
        return float(res.statistic), float(res.pvalue), "scipy.stats.ttest_ind"
    except Exception:
        va, vb = sample_var(a), sample_var(b)
        se = math.sqrt(va / len(a) + vb / len(b))
        if se == 0:
            return 0.0, 1.0, "normal-approx-fallback"
        t_stat = (mean(a) - mean(b)) / se
        return t_stat, normal_two_sided_p(t_stat), "normal-approx-fallback"


def mann_whitney_test(a, b):
    try:
        from scipy import stats as sp_stats  # type: ignore

        res = sp_stats.mannwhitneyu(a, b, alternative="two-sided")
        return float(res.statistic), float(res.pvalue), "scipy.stats.mannwhitneyu"
    except Exception:
        # Pure-Python U statistic with normal approximation
        na, nb = len(a), len(b)
        u = 0.0
        for x in a:
            for y in b:
                if x > y:
                    u += 1.0
                elif x == y:
                    u += 0.5
        mu = na * nb / 2.0
        sigma = math.sqrt(na * nb * (na + nb + 1.0) / 12.0)
        z = (u - mu) / sigma if sigma > 0 else 0.0
        return u, normal_two_sided_p(z), "normal-approx-fallback"


def r6(v):
    return round(float(v), 6)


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
