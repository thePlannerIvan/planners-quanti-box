#!/usr/bin/env python3
"""Reusable funnel conversion & cohort retention template with aligned denominators."""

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


def to_finite(v):
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    if isinstance(v, (int, float)) and math.isfinite(v):
        return float(v)
    return None


def r6(v):
    return round(float(v), 6)


def main():
    parser = argparse.ArgumentParser(description="Funnel conversion & cohort retention")
    parser.add_argument("--run-dir", default=os.environ.get("QUANTI_RUN_DIR", "."))
    parser.add_argument("--out", default=os.environ.get("QUANTI_OUT", "analysis-results.json"))
    parser.add_argument("--table", default=None)
    parser.add_argument("--stages", required=True, help="Comma-separated numeric stage columns in funnel order")
    parser.add_argument("--cohort", default=None, help="Optional cohort grouping column")
    parser.add_argument("--retention-cols", default=None, help="Optional comma-separated binary retention columns")
    parser.add_argument("--contract-id", default="funnel-cohort")
    parser.add_argument("--include-duplicates", action="store_true")
    args = parser.parse_args()

    rows = load_table_rows(args.run_dir, args.table, args.include_duplicates)
    stages = [s.strip() for s in args.stages.split(",") if s.strip()]
    if len(stages) < 2:
        raise SystemExit("--stages requires at least 2 ordered stage columns")

    # Aligned rows: only rows where all funnel stages are non-null so denominators match!
    aligned = []
    for r in rows:
        vals = [to_finite(r.get(col)) for col in stages]
        if all(v is not None for v in vals):
            aligned.append((r, vals))
    if not aligned:
        raise SystemExit("No aligned rows with all funnel stage columns present")

    stage_totals = [sum(vals[i] for _, vals in aligned) for i in range(len(stages))]
    top_total = stage_totals[0]
    funnel_series = []
    for i, name in enumerate(stages):
        tot = stage_totals[i]
        prev = stage_totals[i - 1] if i > 0 else tot
        step_rate = (tot / prev) if prev > 0 else 0.0
        cum_rate = (tot / top_total) if top_total > 0 else 0.0
        funnel_series.append(
            {
                "label": name,
                "value": r6(tot),
                "step_conversion": r6(step_rate),
                "cumulative_conversion": r6(cum_rate),
                "drop_rate": r6(1.0 - step_rate) if i > 0 else 0.0,
            }
        )

    cid = args.contract_id
    results = {
        "funnel-aligned-n": {"contract_id": cid, "kind": "scalar", "value": len(aligned)},
        "funnel-end-to-end-rate": {
            "contract_id": cid,
            "kind": "scalar",
            "value": r6(stage_totals[-1] / top_total) if top_total > 0 else 0.0,
            "computation_trace": f"aligned rows={len(aligned)}; {stages[-1]} / {stages[0]}",
        },
        "funnel-stage-series": {"contract_id": cid, "kind": "series", "value": funnel_series},
    }

    if args.cohort and args.retention_cols:
        ret_cols = [c.strip() for c in args.retention_cols.split(",") if c.strip()]
        cohorts = {}
        for r in rows:
            cval = r.get(args.cohort)
            if cval is None or str(cval).strip() == "":
                continue
            cohorts.setdefault(str(cval).strip(), []).append(r)

        cohort_series = []
        for cohort_name in sorted(cohorts.keys()):
            c_rows = cohorts[cohort_name]
            n_c = len(c_rows)
            for rc in ret_cols:
                valid = [to_finite(r.get(rc)) for r in c_rows]
                valid = [v for v in valid if v is not None]
                rate = (sum(1 for v in valid if v > 0) / len(valid)) if valid else 0.0
                cohort_series.append(
                    {
                        "label": f"{cohort_name} | {rc}",
                        "cohort": cohort_name,
                        "period": rc,
                        "n": len(valid),
                        "cohort_size": n_c,
                        "value": r6(rate),
                    }
                )
        if cohort_series:
            results["cohort-retention-series"] = {
                "contract_id": cid,
                "kind": "series",
                "value": cohort_series,
            }

    out = {
        "schema_version": "3.1",
        "input": {"transformation_version": "template-funnel-cohort-v1"},
        "results": results,
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
