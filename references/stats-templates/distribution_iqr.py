#!/usr/bin/env python3
"""Reusable robust distribution, quantile/IQR, skewness, and outlier sensitivity template."""

import argparse
import json
import math
import os


def load_table_rows(run_dir, table_id=None, include_duplicates=False):
    manifest_path = os.path.join(run_dir, "dataset-manifest.json")
    data_path = os.path.join(run_dir, "normalized-dataset.jsonl")
    if os.path.isfile(manifest_path):
        manifest = json.load(open(manifest_path, encoding="utf-8"))
        tables = manifest.get("tables") or []
        chosen = None
        if table_id:
            chosen = next((t for t in tables if t.get("table_id") == table_id), None)
        elif tables:
            chosen = tables[0]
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
    if not sorted_vals:
        return None
    idx = (len(sorted_vals) - 1) * p
    lo = math.floor(idx)
    hi = math.ceil(idx)
    if lo == hi:
        return sorted_vals[lo]
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (idx - lo)


def safe_round(v, digits=6):
    return round(float(v), digits)


def main():
    parser = argparse.ArgumentParser(description="Distribution, IQR, skewness & outlier sensitivity")
    parser.add_argument("--run-dir", default=os.environ.get("QUANTI_RUN_DIR", "."))
    parser.add_argument("--out", default=os.environ.get("QUANTI_OUT", "analysis-results.json"))
    parser.add_argument("--table", default=None)
    parser.add_argument("--col", required=True, help="Numeric column name")
    parser.add_argument("--contract-id", default="distribution-summary")
    parser.add_argument("--include-duplicates", action="store_true")
    args = parser.parse_args()

    rows = load_table_rows(args.run_dir, args.table, args.include_duplicates)
    vals = sorted(
        float(r[args.col])
        for r in rows
        if isinstance(r.get(args.col), (int, float))
        and not isinstance(r.get(args.col), bool)
        and math.isfinite(r.get(args.col))
    )
    if not vals:
        raise SystemExit(f"No finite numeric values found in column {args.col!r}")

    n = len(vals)
    mean = sum(vals) / n
    q05 = quantile(vals, 0.05)
    q25 = quantile(vals, 0.25)
    med = quantile(vals, 0.50)
    q75 = quantile(vals, 0.75)
    q95 = quantile(vals, 0.95)
    iqr = q75 - q25
    upper_fence = q75 + 1.5 * iqr
    lower_fence = q25 - 1.5 * iqr
    outliers = [v for v in vals if v > upper_fence or v < lower_fence]
    trimmed = [v for v in vals if lower_fence <= v <= upper_fence]
    trimmed_mean = sum(trimmed) / len(trimmed) if trimmed else mean

    var = sum((v - mean) ** 2 for v in vals) / n
    std = math.sqrt(var)
    skewness = (
        sum(((v - mean) / std) ** 3 for v in vals) / n if std > 0 else 0.0
    )

    cid = args.contract_id
    out = {
        "schema_version": "3.1",
        "input": {"transformation_version": "template-distribution-iqr-v1"},
        "results": {
            "dist-n": {"contract_id": cid, "kind": "scalar", "value": n},
            "dist-mean": {"contract_id": cid, "kind": "scalar", "value": safe_round(mean)},
            "dist-median": {"contract_id": cid, "kind": "scalar", "value": safe_round(med)},
            "dist-iqr": {"contract_id": cid, "kind": "scalar", "value": safe_round(iqr)},
            "dist-std": {"contract_id": cid, "kind": "scalar", "value": safe_round(std)},
            "dist-skewness": {"contract_id": cid, "kind": "scalar", "value": safe_round(skewness)},
            "dist-outlier-count": {"contract_id": cid, "kind": "scalar", "value": len(outliers)},
            "dist-trimmed-mean": {
                "contract_id": cid,
                "kind": "scalar",
                "value": safe_round(trimmed_mean),
                "computation_trace": f"Tukey 1.5*IQR fence [{safe_round(lower_fence)}, {safe_round(upper_fence)}]",
            },
            "dist-quantiles-series": {
                "contract_id": cid,
                "kind": "series",
                "value": [
                    {"label": "P05", "value": safe_round(q05)},
                    {"label": "P25", "value": safe_round(q25)},
                    {"label": "Median", "value": safe_round(med)},
                    {"label": "P75", "value": safe_round(q75)},
                    {"label": "P95", "value": safe_round(q95)},
                ],
            },
        },
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
