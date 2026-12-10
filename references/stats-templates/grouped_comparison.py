#!/usr/bin/env python3
"""Reusable grouped comparison template (n, sum, share, mean, median, IQR, median ratio)."""

import argparse
import json
import math
import os
import sys

_TPL_DIR = os.path.dirname(os.path.abspath(__file__))
if _TPL_DIR not in sys.path:
    sys.path.insert(0, _TPL_DIR)

from _common import load_table_rows, quantile, r6  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description="Grouped comparison summary")
    parser.add_argument("--run-dir", default=os.environ.get("QUANTI_RUN_DIR", "."))
    parser.add_argument("--out", default=os.environ.get("QUANTI_OUT", "analysis-results.json"))
    parser.add_argument("--table", default=None)
    parser.add_argument("--group", required=True, help="Grouping column name")
    parser.add_argument("--metric", required=True, help="Numeric metric column name")
    parser.add_argument("--contract-id", default="grouped-comparison")
    parser.add_argument("--include-duplicates", action="store_true")
    args = parser.parse_args()

    rows = load_table_rows(args.run_dir, args.table, args.include_duplicates)
    buckets = {}
    for r in rows:
        g = r.get(args.group)
        v = r.get(args.metric)
        if g is None or str(g).strip() == "":
            continue
        if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v):
            buckets.setdefault(str(g).strip(), []).append(float(v))

    if len(buckets) < 2:
        raise SystemExit(
            f"Grouped comparison requires >= 2 valid groups in {args.group!r}; found {len(buckets)}"
        )

    total_sum = sum(sum(vs) for vs in buckets.values())
    total_n = sum(len(vs) for vs in buckets.values())
    summary_rows = []
    for grp, vs in sorted(buckets.items(), key=lambda kv: quantile(sorted(kv[1]), 0.5), reverse=True):
        s = sorted(vs)
        q25 = quantile(s, 0.25)
        med = quantile(s, 0.5)
        q75 = quantile(s, 0.75)
        mean = sum(s) / len(s)
        g_sum = sum(s)
        summary_rows.append(
            {
                "label": grp,
                "n": len(s),
                "value": r6(med),
                "mean": r6(mean),
                "sum": r6(g_sum),
                "share": r6(g_sum / total_sum) if total_sum != 0 else 0.0,
                "low": r6(q25),
                "mid": r6(med),
                "high": r6(q75),
                "iqr": r6(q75 - q25),
            }
        )

    top_med = summary_rows[0]["value"]
    bot_med = summary_rows[-1]["value"]
    median_gap = r6(top_med - bot_med)

    cid = args.contract_id
    out = {
        "schema_version": "3.1",
        "input": {"transformation_version": "template-grouped-comparison-v1"},
        "results": {
            "group-count": {"contract_id": cid, "kind": "scalar", "value": len(summary_rows)},
            "total-n": {"contract_id": cid, "kind": "scalar", "value": total_n},
            "top-vs-bottom-median-gap": {
                "contract_id": cid,
                "kind": "scalar",
                "value": median_gap,
                "computation_trace": f"{summary_rows[0]['label']} ({top_med}) - {summary_rows[-1]['label']} ({bot_med})",
            },
            "group-median-series": {
                "contract_id": cid,
                "kind": "series",
                "value": [
                    {"label": r["label"], "value": r["value"], "n": r["n"], "share": r["share"]}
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
        },
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
