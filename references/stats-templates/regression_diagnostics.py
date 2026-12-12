#!/usr/bin/env python3
"""Reusable OLS regression & diagnostics operator using centered/standardized Householder QR.

Produces associational estimates only; never asserts causality without an identification design.
Provides:
- Centered & standardized Householder QR solver (immune to mixed-scale normal-equation blowup)
- Categorical predictor automatic dummy encoding (--cat-x) with explicit reference level reporting
- Classic & HC3 heteroskedasticity-robust SEs, exact t-stats, exact t-distribution p-values,
  95% CIs, standardized betas, QR-based VIFs, overall F-test
- Hat diagonal leverages h_ii, Cook's distances & high-influence observation ID list
- Shapley / LMG R^2 relative importance decomposition (exact for m <= 8, fixed-seed permutation for m > 8)
"""

from __future__ import annotations

import argparse
from collections import Counter
import os
import sys

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

import _stats_common as sc

compute_vif = sc.compute_vifs_qr


def _parse_ref_levels(raw: str | None) -> dict[str, str]:
    if not raw:
        return {}
    mapping: dict[str, str] = {}
    for part in raw.split(","):
        part = part.strip()
        if not part:
            continue
        if "=" not in part:
            raise SystemExit(f"Invalid --ref-levels entry {part!r}; expected col=level")
        k, v = part.split("=", 1)
        mapping[k.strip()] = v.strip()
    return mapping


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Householder QR OLS regression with HC3 SE, exact p/CI, VIF, leverage, Cook's D, --cat-x & Shapley LMG"
    )
    parser.add_argument("--run-dir", default=os.environ.get("QUANTI_RUN_DIR", "."))
    parser.add_argument("--out", default=os.environ.get("QUANTI_OUT", "analysis-results.json"))
    parser.add_argument("--table", default=None)
    parser.add_argument("--y", required=True, help="Outcome column name")
    parser.add_argument("--x", default="", help="Comma-separated numeric predictor column names")
    parser.add_argument(
        "--cat-x",
        default="",
        help="Optional comma-separated categorical predictor columns (auto dummy-encoded with explicit reference level)",
    )
    parser.add_argument(
        "--ref-levels",
        default=None,
        help="Optional explicit reference levels for --cat-x as col=level,col2=level2",
    )
    parser.add_argument(
        "--id-col",
        default=None,
        help="Optional observation ID column for high-influence point reporting (defaults to row_id or 1-based row index)",
    )
    parser.add_argument("--alpha", type=float, default=0.05)
    parser.add_argument("--shapley-seed", type=int, default=42)
    parser.add_argument("--contract-id", default="regression-diagnostics")
    parser.add_argument("--include-duplicates", action="store_true")
    args = parser.parse_args()

    num_x_names = [c.strip() for c in args.x.split(",") if c.strip()]
    cat_x_names = [c.strip() for c in args.cat_x.split(",") if c.strip()]
    if not num_x_names and not cat_x_names:
        raise SystemExit("Provide at least one predictor via --x and/or --cat-x")
    if not (0.0 < args.alpha < 0.5):
        raise SystemExit(f"--alpha must be in (0, 0.5), got {args.alpha}")
    ref_overrides = _parse_ref_levels(args.ref_levels)

    solver_engine = sc.detect_solver_engine()
    rows = sc.load_table_rows(args.run_dir, args.table, args.include_duplicates)

    complete_records: list[tuple[str, float, list[float], list[str]]] = []
    for row_idx, r in enumerate(rows, start=1):
        yv = sc.to_finite(r.get(args.y), allow_bool=True)
        if yv is None:
            continue
        xv = [sc.to_finite(r.get(c), allow_bool=True) for c in num_x_names]
        if any(v is None for v in xv):
            continue
        cv: list[str] = []
        missing_cat = False
        for c in cat_x_names:
            raw_c = r.get(c)
            if raw_c is None or str(raw_c).strip() == "":
                missing_cat = True
                break
            cv.append(str(raw_c).strip())
        if missing_cat:
            continue

        if args.id_col and r.get(args.id_col) is not None and str(r.get(args.id_col)).strip() != "":
            obs_id = str(r.get(args.id_col)).strip()
        elif r.get("record_id") is not None and str(r.get("record_id")).strip() != "":
            obs_id = str(r.get("record_id")).strip()
        elif r.get("row_id") is not None and str(r.get("row_id")).strip() != "":
            obs_id = str(r.get("row_id")).strip()
        else:
            obs_id = f"row_{row_idx}"

        complete_records.append((obs_id, yv, [float(v) for v in xv if v is not None], cv))

    n = len(complete_records)
    if n < 3:
        raise SystemExit(f"Insufficient complete observations for OLS: n={n}")

    obs_ids = [rec[0] for rec in complete_records]
    y_vals = [rec[1] for rec in complete_records]

    # Build encoded design columns + metadata + Shapley predictor groups (gracefully isolating zero-variance constant columns)
    raw_cols: list[list[float]] = []
    encoded_names: list[str] = []
    encoded_types: list[str] = []
    encoded_refs: list[str | None] = []
    const_numeric_names: list[str] = []
    shapley_group_names: list[str] = []
    shapley_group_col_indices: list[list[int]] = []

    for j, name in enumerate(num_x_names):
        col_vals = [rec[2][j] for rec in complete_records]
        if sc.is_constant_column(col_vals):
            const_numeric_names.append(name)
            continue
        col_idx_1based = len(raw_cols) + 1
        raw_cols.append(col_vals)
        encoded_names.append(name)
        encoded_types.append("numeric")
        encoded_refs.append(None)
        shapley_group_names.append(name)
        shapley_group_col_indices.append([col_idx_1based])

    cat_ref_series = []
    for c_idx, col_name in enumerate(cat_x_names):
        vals = [rec[3][c_idx] for rec in complete_records]
        counts = Counter(vals)
        if len(counts) < 2:
            raise SystemExit(
                f"Categorical predictor {col_name!r} has fewer than 2 levels ({list(counts.keys())})"
            )
        if col_name in ref_overrides:
            ref_level = ref_overrides[col_name]
            if ref_level not in counts:
                raise SystemExit(
                    f"Specified reference level {ref_level!r} not found in {col_name!r} (levels: {sorted(counts.keys())})"
                )
        else:
            # Deterministic: highest frequency level, alphabetical tie-break
            ref_level = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]

        non_ref_levels = sorted(lvl for lvl in counts.keys() if lvl != ref_level)
        dummy_cols_names: list[str] = []
        dummy_col_indices: list[int] = []
        for lvl in non_ref_levels:
            d_name = f"{col_name}={lvl}"
            col_idx_1based = len(raw_cols) + 1
            raw_cols.append([1.0 if v == lvl else 0.0 for v in vals])
            encoded_names.append(d_name)
            encoded_types.append("categorical_dummy")
            encoded_refs.append(ref_level)
            dummy_cols_names.append(d_name)
            dummy_col_indices.append(col_idx_1based)

        shapley_group_names.append(col_name)
        shapley_group_col_indices.append(dummy_col_indices)
        cat_ref_series.append(
            {
                "label": col_name,
                "reference_level": ref_level,
                "reference_n": counts[ref_level],
                "levels": sorted(counts.keys()),
                "dummy_columns": dummy_cols_names,
                "value": len(counts),
            }
        )

    k = len(raw_cols)
    if k == 0:
        raise SystemExit(
            f"All predictor columns have zero variance (constant): {', '.join(const_numeric_names)}"
        )
    if n <= k + 1:
        raise SystemExit(
            f"Insufficient complete observations for OLS: n={n}, encoded_predictors={k}"
        )

    try:
        fit = sc.qr_ols(raw_cols, y_vals, col_names=encoded_names, alpha=args.alpha)
    except ValueError as err:
        raise SystemExit(str(err))

    vifs = sc.compute_vifs_qr(raw_cols)
    finite_vifs = [v for v in vifs if v is not None]
    max_vif = max(finite_vifs) if finite_vifs else 1.0

    # Shapley / LMG R^2 relative importance
    shapley_vals, shapley_method = sc.shapley_lmg_r2(
        fit["r_std"],
        fit["qty_std"],
        fit["sse"],
        fit["sst"],
        shapley_group_col_indices,
        seed=args.shapley_seed,
    )
    r2_full = fit["r2"]
    shapley_series = []
    for g_name, phi in zip(shapley_group_names, shapley_vals):
        pct = (phi / r2_full) if r2_full > 0.0 else 0.0
        shapley_series.append(
            {
                "label": g_name,
                "value": sc.r6(phi),
                "r2_share_pct": sc.r6(pct),
                "method": shapley_method,
            }
        )
    shapley_series.sort(key=lambda item: item["value"], reverse=True)

    # Coefficients table (intercept + encoded predictors)
    coef_series = [
        {
            "label": "intercept",
            "value": sc.r6(fit["beta"][0]),
            "std_err": sc.r6(fit["std_err"][0]),
            "t_stat": sc.r6(fit["t_stat"][0]),
            "p_value": sc.r6(fit["p_value"][0]),
            "ci_low": sc.r6(fit["ci_low"][0]),
            "ci_high": sc.r6(fit["ci_high"][0]),
            "hc3_se": sc.r6(fit["hc3_se"][0]),
            "hc3_t_stat": sc.r6(fit["hc3_t_stat"][0]),
            "hc3_p_value": sc.r6(fit["hc3_p_value"][0]),
            "hc3_ci_low": sc.r6(fit["hc3_ci_low"][0]),
            "hc3_ci_high": sc.r6(fit["hc3_ci_high"][0]),
            "standardized_beta": None,
            "vif": None,
            "predictor_type": "intercept",
            "reference_level": None,
        }
    ]
    for i, name in enumerate(encoded_names):
        j = i + 1
        sb = fit["standardized_beta"][j]
        coef_series.append(
            {
                "label": name,
                "value": sc.r6(fit["beta"][j]),
                "std_err": sc.r6(fit["std_err"][j]),
                "t_stat": sc.r6(fit["t_stat"][j]),
                "p_value": sc.r6(fit["p_value"][j]),
                "ci_low": sc.r6(fit["ci_low"][j]),
                "ci_high": sc.r6(fit["ci_high"][j]),
                "hc3_se": sc.r6(fit["hc3_se"][j]),
                "hc3_t_stat": sc.r6(fit["hc3_t_stat"][j]),
                "hc3_p_value": sc.r6(fit["hc3_p_value"][j]),
                "hc3_ci_low": sc.r6(fit["hc3_ci_low"][j]),
                "hc3_ci_high": sc.r6(fit["hc3_ci_high"][j]),
                "standardized_beta": sc.r6(sb) if sb is not None else None,
                "vif": sc.r6(vifs[i]) if vifs[i] is not None else None,
                "is_constant": False,
                "predictor_type": encoded_types[i],
                "reference_level": encoded_refs[i],
            }
        )
    for cname in const_numeric_names:
        coef_series.append(
            {
                "label": cname,
                "value": 0.0,
                "std_err": None,
                "t_stat": None,
                "p_value": None,
                "ci_low": None,
                "ci_high": None,
                "hc3_se": None,
                "hc3_t_stat": None,
                "hc3_p_value": None,
                "hc3_ci_low": None,
                "hc3_ci_high": None,
                "standardized_beta": None,
                "vif": None,
                "is_constant": True,
                "predictor_type": "numeric",
                "reference_level": None,
            }
        )

    # Leverage & Cook's distance influence diagnostics
    cooks_threshold = 4.0 / n
    leverage_threshold = (2.0 * fit["p"]) / n
    influence_rows = []
    for i in range(n):
        cd = fit["cooks_d"][i]
        lv = fit["leverages"][i]
        res_i = fit["residuals"][i]
        influence_rows.append(
            {
                "label": obs_ids[i],
                "obs_id": obs_ids[i],
                "value": sc.r6(cd),
                "cooks_d": sc.r6(cd),
                "leverage": sc.r6(lv),
                "residual": sc.r6(res_i),
                "high_influence": bool(cd > cooks_threshold),
                "high_leverage": bool(lv > leverage_threshold),
            }
        )
    influence_rows.sort(key=lambda item: item["cooks_d"], reverse=True)
    high_influence_pts = [pt for pt in influence_rows if pt["high_influence"]]
    max_leverage = max(fit["leverages"]) if fit["leverages"] else 0.0
    max_cooks_d = max(fit["cooks_d"]) if fit["cooks_d"] else 0.0

    non_causal_note = (
        "Associational OLS only (non-causal; centered/standardized Householder QR + HC3 SE): "
        "estimates partial linear associations, not causal effects, without an explicit identification design."
    )

    cid = args.contract_id
    results: dict = {
        "ols-n": {"contract_id": cid, "kind": "scalar", "value": n},
        "ols-df-residual": {"contract_id": cid, "kind": "scalar", "value": fit["df_resid"]},
        "ols-r2": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(fit["r2"]),
            "computation_trace": f"{fit['engine']}; {non_causal_note}",
        },
        "ols-adj-r2": {"contract_id": cid, "kind": "scalar", "value": sc.r6(fit["adj_r2"])},
        "ols-rmse": {"contract_id": cid, "kind": "scalar", "value": sc.r6(fit["rmse"])},
        "ols-f-stat": {"contract_id": cid, "kind": "scalar", "value": sc.r6(fit["f_stat"])},
        "ols-f-p-value": {"contract_id": cid, "kind": "scalar", "value": sc.r6(fit["f_p_value"])},
        "ols-max-vif": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(max_vif),
            **(
                {"computation_trace": f"excluded zero-variance constant predictor(s) from VIF/OLS: {', '.join(const_numeric_names)}"}
                if const_numeric_names
                else {}
            ),
        },
        "ols-max-leverage": {"contract_id": cid, "kind": "scalar", "value": sc.r6(max_leverage)},
        "ols-max-cooks-d": {"contract_id": cid, "kind": "scalar", "value": sc.r6(max_cooks_d)},
        "ols-cooks-d-threshold": {"contract_id": cid, "kind": "scalar", "value": sc.r6(cooks_threshold)},
        "ols-high-influence-count": {
            "contract_id": cid,
            "kind": "scalar",
            "value": len(high_influence_pts),
        },
        "ols-non-causal-note": {
            "contract_id": cid,
            "kind": "scalar",
            "value": non_causal_note,
        },
        "ols-coefficients-series": {
            "contract_id": cid,
            "kind": "series",
            "value": coef_series,
            "computation_trace": (
                f"{fit['engine']}; classic & HC3 SEs; exact Student-t df={fit['df_resid']}; "
                f"{int(round((1 - args.alpha) * 100))}% CIs"
            ),
        },
        "ols-shapley-r2-series": {
            "contract_id": cid,
            "kind": "series",
            "value": shapley_series,
            "computation_trace": f"Shapley / LMG R^2 relative importance ({shapley_method}); sums to R^2={sc.r6(r2_full)}",
        },
        "ols-top-influence-series": {
            "contract_id": cid,
            "kind": "series",
            "value": influence_rows[: min(10, len(influence_rows))],
            "computation_trace": (
                f"Top observations by Cook's D (threshold 4/n={sc.r6(cooks_threshold)}, "
                f"leverage threshold 2p/n={sc.r6(leverage_threshold)})"
            ),
        },
    }

    if high_influence_pts:
        results["ols-high-influence-points"] = {
            "contract_id": cid,
            "kind": "series",
            "value": high_influence_pts,
            "computation_trace": f"Observations exceeding Cook's D > 4/n ({sc.r6(cooks_threshold)})",
        }

    if cat_ref_series:
        results["ols-categorical-reference-series"] = {
            "contract_id": cid,
            "kind": "series",
            "value": cat_ref_series,
        }

    sc.write_results_json(
        args.out,
        results,
        transformation_version="template-regression-diagnostics-v2",
        solver_engine=solver_engine,
    )


if __name__ == "__main__":
    main()
