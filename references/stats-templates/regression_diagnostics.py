#!/usr/bin/env python3
"""Reusable OLS regression & multicollinearity (VIF) / residual diagnostics template.

Produces associational estimates only; never asserts causality without an identification design.
"""

import argparse
import json
import math
import os
import sys

_TPL_DIR = os.path.dirname(os.path.abspath(__file__))
if _TPL_DIR not in sys.path:
    sys.path.insert(0, _TPL_DIR)

from _common import is_constant_column, load_table_rows, r6  # noqa: E402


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
    """Compute VIF per predictor; zero-variance constant columns receive None and are excluded
    from the normal-equation design matrix for non-constant predictors so healthy columns do not explode."""
    k = len(raw_x_cols)
    if k == 0:
        return []
    const_mask = [is_constant_column(col) for col in raw_x_cols]
    non_const_indices = [i for i in range(k) if not const_mask[i]]
    n = len(raw_x_cols[0])
    vifs = []
    for idx in range(k):
        if const_mask[idx]:
            vifs.append(None)
            continue
        other_indices = [c for c in non_const_indices if c != idx]
        if not other_indices:
            vifs.append(1.0)
            continue
        y_j = raw_x_cols[idx]
        x_other = [
            [1.0] + [raw_x_cols[c][r] for c in other_indices]
            for r in range(n)
        ]
        try:
            _, r2_j, _, _, _ = fit_ols(x_other, y_j)
            vif = 1.0 / max(1.0 - r2_j, 1e-6)
        except ValueError:
            vif = 999999.0
        vifs.append(vif)
    return vifs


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
    const_mask = [is_constant_column(col) for col in raw_cols]
    active_indices = [i for i in range(len(x_names)) if not const_mask[i]]
    const_names = [x_names[i] for i in range(len(x_names)) if const_mask[i]]
    if not active_indices:
        raise SystemExit(f"All predictor columns have zero variance (constant): {', '.join(const_names)}")
    if n <= len(active_indices) + 1:
        raise SystemExit(
            f"Insufficient complete observations for OLS: n={n}, non-constant predictors={len(active_indices)}"
        )

    active_x_mat = [
        [1.0] + [raw_cols[i][r] for i in active_indices]
        for r in range(n)
    ]
    beta, r2, adj_r2, rmse, _ = fit_ols(active_x_mat, y_vals)
    vifs = compute_vif(raw_cols)
    finite_vifs = [v for v in vifs if v is not None]
    max_vif = max(finite_vifs) if finite_vifs else 1.0

    beta_by_orig_idx = {orig_i: beta[pos + 1] for pos, orig_i in enumerate(active_indices)}
    coef_series = [{"label": "intercept", "value": r6(beta[0]), "vif": None}]
    for i, name in enumerate(x_names):
        if const_mask[i]:
            coef_series.append({"label": name, "value": 0.0, "vif": None, "is_constant": True})
        else:
            coef_series.append({"label": name, "value": r6(beta_by_orig_idx[i]), "vif": r6(vifs[i]), "is_constant": False})

    cid = args.contract_id
    max_vif_entry = {"contract_id": cid, "kind": "scalar", "value": r6(max_vif)}
    if const_names:
        max_vif_entry["computation_trace"] = f"excluded zero-variance constant predictor(s) from VIF/OLS: {', '.join(const_names)}"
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
            "ols-max-vif": max_vif_entry,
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
