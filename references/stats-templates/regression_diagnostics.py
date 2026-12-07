#!/usr/bin/env python3
"""Reusable OLS regression & multicollinearity (VIF) / residual diagnostics template.

Produces associational estimates only; never asserts causality without an identification design.
"""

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


def solve_linear_system(a_mat, b_vec):
    """Gaussian elimination with partial pivoting (pure Python, zero external deps)."""
    n = len(b_vec)
    m = [list(a_mat[i]) + [b_vec[i]] for i in range(n)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(m[r][col]))
        if abs(m[pivot][col]) < 1e-12:
            raise ValueError("Design matrix is singular or collinear; cannot invert X'X.")
        m[col], m[pivot] = m[pivot], m[col]
        piv_val = m[col][col]
        for j in range(col, n + 1):
            m[col][j] /= piv_val
        for r in range(n):
            if r == col:
                continue
            factor = m[r][col]
            for j in range(col, n + 1):
                m[r][j] -= factor * m[col][j]
    return [m[i][n] for i in range(n)]


def fit_ols(x_rows, y_vals):
    n = len(y_vals)
    p = len(x_rows[0])
    xtx = [[0.0] * p for _ in range(p)]
    xty = [0.0] * p
    for row, y in zip(x_rows, y_vals):
        for i in range(p):
            xty[i] += row[i] * y
            for j in range(p):
                xtx[i][j] += row[i] * row[j]
    beta = solve_linear_system(xtx, xty)
    y_hat = [sum(row[j] * beta[j] for j in range(p)) for row in x_rows]
    residuals = [y - yh for y, yh in zip(y_vals, y_hat)]
    y_mean = sum(y_vals) / n
    sst = sum((y - y_mean) ** 2 for y in y_vals)
    sse = sum(e * e for e in residuals)
    r2 = 1.0 - (sse / sst) if sst > 0 else 0.0
    k = p - 1  # predictors excluding intercept
    adj_r2 = 1.0 - (1.0 - r2) * (n - 1) / (n - k - 1) if n > k + 1 else r2
    rmse = math.sqrt(sse / max(n - p, 1))
    return beta, r2, adj_r2, rmse, residuals


def compute_vif(raw_x_cols):
    k = len(raw_x_cols)
    if k <= 1:
        return [1.0] * k
    n = len(raw_x_cols[0])
    vifs = []
    for idx in range(k):
        y_j = raw_x_cols[idx]
        x_other = [
            [1.0] + [raw_x_cols[c][r] for c in range(k) if c != idx]
            for r in range(n)
        ]
        try:
            _, r2_j, _, _, _ = fit_ols(x_other, y_j)
            vif = 1.0 / max(1.0 - r2_j, 1e-6)
        except ValueError:
            vif = 999999.0
        vifs.append(vif)
    return vifs


def r6(v):
    return round(float(v), 6)


def main():
    parser = argparse.ArgumentParser(description="OLS regression & VIF/residual diagnostics")
    parser.add_argument("--run-dir", default=os.environ.get("QUANTI_RUN_DIR", "."))
    parser.add_argument("--out", default=os.environ.get("QUANTI_OUT", "analysis-results.json"))
    parser.add_argument("--table", default=None)
    parser.add_argument("--y", required=True, help="Outcome column name")
    parser.add_argument("--x", required=True, help="Comma-separated predictor column names")
    parser.add_argument("--contract-id", default="regression-diagnostics")
    parser.add_argument("--include-duplicates", action="store_true")
    args = parser.parse_args()

    x_names = [c.strip() for c in args.x.split(",") if c.strip()]
    if not x_names:
        raise SystemExit("--x requires at least one predictor column")

    rows = load_table_rows(args.run_dir, args.table, args.include_duplicates)
    x_mat, y_vals = [], []
    raw_cols = [[] for _ in x_names]
    for r in rows:
        yv = r.get(args.y)
        if not (isinstance(yv, (int, float)) and not isinstance(yv, bool) and math.isfinite(yv)):
            continue
        xv = [r.get(c) for c in x_names]
        if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in xv):
            continue
        y_vals.append(float(yv))
        x_mat.append([1.0] + [float(v) for v in xv])
        for i, v in enumerate(xv):
            raw_cols[i].append(float(v))

    n = len(y_vals)
    if n <= len(x_names) + 1:
        raise SystemExit(
            f"Insufficient complete observations for OLS: n={n}, predictors={len(x_names)}"
        )

    beta, r2, adj_r2, rmse, _ = fit_ols(x_mat, y_vals)
    vifs = compute_vif(raw_cols)
    max_vif = max(vifs) if vifs else 1.0

    coef_series = [{"label": "intercept", "value": r6(beta[0]), "vif": None}]
    for i, name in enumerate(x_names):
        coef_series.append({"label": name, "value": r6(beta[i + 1]), "vif": r6(vifs[i])})

    cid = args.contract_id
    out = {
        "schema_version": "3.1",
        "input": {"transformation_version": "template-regression-diagnostics-v1"},
        "results": {
            "ols-n": {"contract_id": cid, "kind": "scalar", "value": n},
            "ols-r2": {
                "contract_id": cid,
                "kind": "scalar",
                "value": r6(r2),
                "computation_trace": "associational OLS only; non-causal without identification design",
            },
            "ols-adj-r2": {"contract_id": cid, "kind": "scalar", "value": r6(adj_r2)},
            "ols-rmse": {"contract_id": cid, "kind": "scalar", "value": r6(rmse)},
            "ols-max-vif": {"contract_id": cid, "kind": "scalar", "value": r6(max_vif)},
            "ols-coefficients-series": {
                "contract_id": cid,
                "kind": "series",
                "value": coef_series,
            },
        },
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
