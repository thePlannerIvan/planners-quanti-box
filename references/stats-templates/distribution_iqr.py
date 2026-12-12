#!/usr/bin/env python3
"""Reusable robust distribution, quantile/IQR, skewness, and zero-inflated sensitivity operator."""

from __future__ import annotations

import argparse
import os
import sys

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

import _stats_common as sc


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Distribution, unbiased moments (ddof=1), full quantiles & zero-inflated sensitivity"
    )
    parser.add_argument("--run-dir", default=os.environ.get("QUANTI_RUN_DIR", "."))
    parser.add_argument("--out", default=os.environ.get("QUANTI_OUT", "analysis-results.json"))
    parser.add_argument("--table", default=None)
    parser.add_argument("--col", required=True, help="Numeric column name")
    parser.add_argument(
        "--trim-pct",
        type=float,
        default=0.05,
        help="Symmetric trim / Winsorization tail proportion (default: 0.05)",
    )
    parser.add_argument(
        "--zero-inflated-threshold",
        type=float,
        default=0.5,
        help="Zero-share threshold triggering two-part zero-inflated guard (default: 0.5)",
    )
    parser.add_argument("--contract-id", default="distribution-summary")
    parser.add_argument("--include-duplicates", action="store_true")
    args = parser.parse_args()

    if not (0.0 <= args.trim_pct < 0.5):
        raise SystemExit(f"--trim-pct must be in [0, 0.5), got {args.trim_pct}")
    if not (0.0 < args.zero_inflated_threshold <= 1.0):
        raise SystemExit(
            f"--zero-inflated-threshold must be in (0, 1], got {args.zero_inflated_threshold}"
        )

    solver_engine = sc.detect_solver_engine()
    rows = sc.load_table_rows(args.run_dir, args.table, args.include_duplicates)
    vals = sorted(float(r[args.col]) for r in rows if sc.is_finite_number(r.get(args.col)))
    if not vals:
        raise SystemExit(f"No finite numeric values found in column {args.col!r}")

    n = len(vals)
    mean_val = sc.mean(vals)
    var_val = sc.sample_var(vals, ddof=1)
    std_val = sc.sample_std(vals, ddof=1)
    skew_val = sc.fisher_pearson_skewness(vals)

    q_min = vals[0]
    q05 = sc.quantile(vals, 0.05)
    q25 = sc.quantile(vals, 0.25)
    med = sc.quantile(vals, 0.50)
    q75 = sc.quantile(vals, 0.75)
    q95 = sc.quantile(vals, 0.95)
    q99 = sc.quantile(vals, 0.99)
    q_max = vals[-1]
    assert q05 is not None and q25 is not None and med is not None and q75 is not None
    assert q95 is not None and q99 is not None
    iqr = q75 - q25

    zero_count = sum(1 for v in vals if v == 0.0)
    zero_share = zero_count / n
    neg_count = sum(1 for v in vals if v < 0.0)
    pos_vals = [v for v in vals if v > 0.0]
    nonzero_vals = [v for v in vals if v != 0.0]
    nonzero_count = len(nonzero_vals)
    nonzero_rate = nonzero_count / n
    pos_count = len(pos_vals)
    pos_rate = pos_count / n

    sym_trim_mean = sc.symmetric_trimmed_mean(vals, args.trim_pct)
    winsor_mean = sc.winsorized_mean(vals, args.trim_pct)

    zero_inflated_guard = (iqr == 0.0) or (zero_share >= args.zero_inflated_threshold)

    if zero_inflated_guard:
        robust_strategy = "zero-inflated-two-part"
        trimmed_mean = sym_trim_mean
        # Count extremes on non-zero subset when non-zero IQR > 0, else symmetric tail exceedance
        if len(nonzero_vals) >= 4:
            nz_q25 = sc.quantile(nonzero_vals, 0.25)
            nz_q75 = sc.quantile(nonzero_vals, 0.75)
            assert nz_q25 is not None and nz_q75 is not None
            nz_iqr = nz_q75 - nz_q25
            if nz_iqr > 0.0:
                nz_lo = nz_q25 - 1.5 * nz_iqr
                nz_hi = nz_q75 + 1.5 * nz_iqr
                outliers = [v for v in nonzero_vals if v < nz_lo or v > nz_hi]
                outlier_trace = (
                    f"zero-inflated guard active (iqr={sc.r6(iqr)}, zero_share={sc.r6(zero_share)}); "
                    f"non-zero Tukey 1.5*IQR fence [{sc.r6(nz_lo)}, {sc.r6(nz_hi)}]"
                )
            else:
                outliers = [v for v in nonzero_vals if v > q95 or v < q05]
                outlier_trace = (
                    f"zero-inflated guard active (iqr={sc.r6(iqr)}, non-zero iqr=0); "
                    f"tail exceedance outside [P05={sc.r6(q05)}, P95={sc.r6(q95)}]"
                )
        else:
            outliers = []
            outlier_trace = (
                f"zero-inflated guard active (iqr={sc.r6(iqr)}, nonzero_n={nonzero_count}); "
                "insufficient non-zero values for Tukey fence"
            )
        trimmed_trace = (
            f"zero-inflated two-part guard (iqr={sc.r6(iqr)}, zero_share={sc.r6(zero_share)}): "
            f"switched from Tukey IQR trim to symmetric {int(round(args.trim_pct * 100))}% trimmed mean"
        )
    else:
        robust_strategy = "tukey-iqr"
        upper_fence = q75 + 1.5 * iqr
        lower_fence = q25 - 1.5 * iqr
        outliers = [v for v in vals if v > upper_fence or v < lower_fence]
        trimmed = [v for v in vals if lower_fence <= v <= upper_fence]
        trimmed_mean = sc.mean(trimmed) if trimmed else mean_val
        trimmed_trace = f"Tukey 1.5*IQR fence [{sc.r6(lower_fence)}, {sc.r6(upper_fence)}]"
        outlier_trace = trimmed_trace

    cid = args.contract_id
    results: dict = {
        "dist-n": {"contract_id": cid, "kind": "scalar", "value": n},
        "dist-mean": {"contract_id": cid, "kind": "scalar", "value": sc.r6(mean_val)},
        "dist-median": {"contract_id": cid, "kind": "scalar", "value": sc.r6(med)},
        "dist-iqr": {"contract_id": cid, "kind": "scalar", "value": sc.r6(iqr)},
        "dist-var": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(var_val),
            "computation_trace": "unbiased sample variance (ddof=1)",
        },
        "dist-std": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(std_val),
            "computation_trace": "unbiased sample standard deviation (ddof=1)",
        },
        "dist-skewness": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(skew_val),
            "computation_trace": "adjusted Fisher-Pearson skewness G1",
        },
        "dist-min": {"contract_id": cid, "kind": "scalar", "value": sc.r6(q_min)},
        "dist-p05": {"contract_id": cid, "kind": "scalar", "value": sc.r6(q05)},
        "dist-p25": {"contract_id": cid, "kind": "scalar", "value": sc.r6(q25)},
        "dist-p75": {"contract_id": cid, "kind": "scalar", "value": sc.r6(q75)},
        "dist-p95": {"contract_id": cid, "kind": "scalar", "value": sc.r6(q95)},
        "dist-p99": {"contract_id": cid, "kind": "scalar", "value": sc.r6(q99)},
        "dist-max": {"contract_id": cid, "kind": "scalar", "value": sc.r6(q_max)},
        "dist-zero-count": {"contract_id": cid, "kind": "scalar", "value": zero_count},
        "dist-zero-share": {"contract_id": cid, "kind": "scalar", "value": sc.r6(zero_share)},
        "dist-negative-count": {"contract_id": cid, "kind": "scalar", "value": neg_count},
        "dist-positive-count": {"contract_id": cid, "kind": "scalar", "value": pos_count},
        "dist-positive-rate": {"contract_id": cid, "kind": "scalar", "value": sc.r6(pos_rate)},
        "dist-nonzero-count": {"contract_id": cid, "kind": "scalar", "value": nonzero_count},
        "dist-nonzero-rate": {"contract_id": cid, "kind": "scalar", "value": sc.r6(nonzero_rate)},
        "dist-zero-inflated-guard": {"contract_id": cid, "kind": "scalar", "value": zero_inflated_guard},
        "dist-robust-strategy": {"contract_id": cid, "kind": "scalar", "value": robust_strategy},
        "dist-outlier-count": {
            "contract_id": cid,
            "kind": "scalar",
            "value": len(outliers),
            "computation_trace": outlier_trace,
        },
        "dist-trimmed-mean": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(trimmed_mean),
            "computation_trace": trimmed_trace,
        },
        "dist-symmetric-trimmed-mean": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(sym_trim_mean),
            "computation_trace": f"symmetric {int(round(args.trim_pct * 100))}% trimmed mean",
        },
        "dist-winsorized-mean": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(winsor_mean),
            "computation_trace": f"symmetric {int(round(args.trim_pct * 100))}% Winsorized mean",
        },
        "dist-quantiles-series": {
            "contract_id": cid,
            "kind": "series",
            "value": [
                {"label": "Min", "value": sc.r6(q_min)},
                {"label": "P05", "value": sc.r6(q05)},
                {"label": "P25", "value": sc.r6(q25)},
                {"label": "Median", "value": sc.r6(med)},
                {"label": "P75", "value": sc.r6(q75)},
                {"label": "P95", "value": sc.r6(q95)},
                {"label": "P99", "value": sc.r6(q99)},
                {"label": "Max", "value": sc.r6(q_max)},
            ],
        },
    }

    if nonzero_count > 0:
        nz_q05 = sc.quantile(nonzero_vals, 0.05)
        nz_q25 = sc.quantile(nonzero_vals, 0.25)
        nz_med = sc.quantile(nonzero_vals, 0.50)
        nz_q75 = sc.quantile(nonzero_vals, 0.75)
        nz_q95 = sc.quantile(nonzero_vals, 0.95)
        nz_q99 = sc.quantile(nonzero_vals, 0.99)
        assert (
            nz_q05 is not None
            and nz_q25 is not None
            and nz_med is not None
            and nz_q75 is not None
            and nz_q95 is not None
            and nz_q99 is not None
        )
        results["dist-nonzero-mean"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(sc.mean(nonzero_vals)),
            "computation_trace": f"conditional mean on Y != 0 (n={nonzero_count})",
        }
        results["dist-nonzero-median"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(nz_med),
            "computation_trace": f"conditional median on Y != 0 (n={nonzero_count})",
        }
        results["dist-nonzero-std"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(sc.sample_std(nonzero_vals, ddof=1)),
            "computation_trace": f"conditional sample std (ddof=1) on Y != 0 (n={nonzero_count})",
        }
        results["dist-nonzero-iqr"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(nz_q75 - nz_q25),
        }
        results["dist-nonzero-quantiles-series"] = {
            "contract_id": cid,
            "kind": "series",
            "value": [
                {"label": "Min", "value": sc.r6(nonzero_vals[0])},
                {"label": "P05", "value": sc.r6(nz_q05)},
                {"label": "P25", "value": sc.r6(nz_q25)},
                {"label": "Median", "value": sc.r6(nz_med)},
                {"label": "P75", "value": sc.r6(nz_q75)},
                {"label": "P95", "value": sc.r6(nz_q95)},
                {"label": "P99", "value": sc.r6(nz_q99)},
                {"label": "Max", "value": sc.r6(nonzero_vals[-1])},
            ],
        }

    sc.write_results_json(
        args.out,
        results,
        transformation_version="template-distribution-iqr-v2",
        solver_engine=solver_engine,
    )


if __name__ == "__main__":
    main()
