#!/usr/bin/env python3
"""Reusable deterministic mixed-method operator for Analysis Dataset（分析底表）semantic coding columns.

Reads normalized Analysis Dataset（分析底表）semantic coding columns (`primary_code` and/or auto-detected `code__*` binary
indicator columns, or explicit `--code-cols` / `--primary-code-col`) and computes:
1. Single-label (`primary_code`) & multi-label (`code__*`) theme counts, shares & Wilson 95% CIs
2. Multi-label co-occurrence matrix (`co_count`, `expected_count`, `lift`, `pmi` in bits, `jaccard`)
3. Optional `--group-col`: Group x Theme contingency table, Pearson chi-square & exact `chi2_sf`
   p-value, Cramér's V, and Haberman/Agresti standardized Pearson residuals (flagging |r| > 1.96)
4. Optional `--metric-col`: Theme (with vs without) x Numeric Metric association with mean/median
   diffs, Hedges' g, Cliff's delta, exact Welch & tie-corrected Mann-Whitney p-values,
   Benjamini-Hochberg FDR adjusted p-values, and optional `--cluster-col` Cluster Bootstrap CI.
"""

from __future__ import annotations

import argparse
import math
import os
import random
import sys

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

import _stats_common as sc


def _detect_code_columns(rows: list[dict], explicit_csv: str | None) -> list[tuple[str, str]]:
    """Return sorted list of (theme_name, column_name) pairs for binary multi-label indicators."""
    if explicit_csv:
        cols = [c.strip() for c in explicit_csv.split(",") if c.strip()]
        pairs = []
        for col in cols:
            theme = col[6:] if col.startswith("code__") else col
            pairs.append((theme, col))
        return pairs

    keys: set[str] = set()
    for r in rows:
        for k in r.keys():
            if k.startswith("code__"):
                keys.add(k)
    return [(k[6:], k) for k in sorted(keys)]


def _cluster_bootstrap_theme_metric(
    records: list[tuple[str, int, float]],
    resamples: int,
    seed: int,
    alpha: float,
) -> tuple[tuple[float, float], tuple[float, float], str]:
    """Cluster bootstrap CI for mean(with) - mean(without) and median(with) - median(without).

    records: list of (cluster_id, indicator_0_or_1, metric_value)
    Uses stratified cluster resampling if cluster sets for with/without are disjoint (and >=2 each);
    otherwise uses whole-corpus cluster resampling to preserve within-cluster theme co-variation.
    """
    rng = random.Random(seed)
    by_cluster: dict[str, list[tuple[int, float]]] = {}
    with_clusters: set[str] = set()
    without_clusters: set[str] = set()

    for cid, ind, val in records:
        by_cluster.setdefault(cid, []).append((ind, val))
        if ind == 1:
            with_clusters.add(cid)
        else:
            without_clusters.add(cid)

    disjoint = len(with_clusters.intersection(without_clusters)) == 0
    mean_diffs: list[float] = []
    med_diffs: list[float] = []

    if disjoint and len(with_clusters) >= 2 and len(without_clusters) >= 2:
        w_list = [[v for _, v in by_cluster[c]] for c in sorted(with_clusters)]
        wo_list = [[v for _, v in by_cluster[c]] for c in sorted(without_clusters)]
        nw, nwo = len(w_list), len(wo_list)
        for _ in range(resamples):
            sa = [v for _ in range(nw) for v in w_list[rng.randrange(nw)]]
            sb = [v for _ in range(nwo) for v in wo_list[rng.randrange(nwo)]]
            mean_diffs.append(sc.mean(sa) - sc.mean(sb))
            med_diffs.append(sc.median(sa) - sc.median(sb))
        scheme = "stratified-cluster-bootstrap"
    else:
        all_clusters = [by_cluster[c] for c in sorted(by_cluster.keys())]
        nc = len(all_clusters)
        for _ in range(resamples):
            sa: list[float] = []
            sb: list[float] = []
            for _ in range(nc):
                for ind, val in all_clusters[rng.randrange(nc)]:
                    if ind == 1:
                        sa.append(val)
                    else:
                        sb.append(val)
            if not sa or not sb:
                continue
            mean_diffs.append(sc.mean(sa) - sc.mean(sb))
            med_diffs.append(sc.median(sa) - sc.median(sb))
        scheme = "whole-corpus-cluster-bootstrap"

    if not mean_diffs:
        raise ValueError("Cluster bootstrap could not produce resamples containing both with/without theme rows.")

    mean_diffs.sort()
    med_diffs.sort()
    lo_p = alpha / 2.0
    hi_p = 1.0 - alpha / 2.0
    return (
        (sc.quantile(mean_diffs, lo_p) or 0.0, sc.quantile(mean_diffs, hi_p) or 0.0),
        (sc.quantile(med_diffs, lo_p) or 0.0, sc.quantile(med_diffs, hi_p) or 0.0),
        scheme,
    )


def main() -> None:
    parser = argparse.ArgumentParser(
        description="分析底表（Analysis Dataset）语义编码列量化：Wilson CIs, co-occurrence Lift/PMI, Group x Theme chi2/residuals & Theme x Metric BH-FDR/Cluster Bootstrap"
    )
    parser.add_argument("--run-dir", default=os.environ.get("QUANTI_RUN_DIR", "."))
    parser.add_argument("--out", default=os.environ.get("QUANTI_OUT", "analysis-results.json"))
    parser.add_argument("--table", default=None)
    parser.add_argument(
        "--primary-code-col",
        default="primary_code",
        help="Single-label primary theme column (default: primary_code; used if present)",
    )
    parser.add_argument(
        "--code-cols",
        default=None,
        help="Optional comma-separated multi-label binary columns (auto-detects code__* columns if omitted)",
    )
    parser.add_argument(
        "--group-col",
        default=None,
        help="Optional group column (brand / segment / NPS tier) for Group x Theme contingency & standardized residuals",
    )
    parser.add_argument(
        "--metric-col",
        default=None,
        help="Optional numeric metric column for Theme (with vs without) association & BH-FDR tests",
    )
    parser.add_argument(
        "--cluster-col",
        default=None,
        help="Optional entity/cluster column for Cluster Bootstrap CI in Theme x Metric association",
    )
    parser.add_argument("--alpha", type=float, default=0.05)
    parser.add_argument("--resamples", type=int, default=1000, help="Bootstrap resamples for --cluster-col (default: 1000)")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--contract-id", default="analysis-dataset-semantic-quant")
    parser.add_argument("--include-duplicates", action="store_true")
    args = parser.parse_args()

    if not (0.0 < args.alpha < 0.5):
        raise SystemExit(f"--alpha must be in (0, 0.5), got {args.alpha}")
    if args.resamples < 50:
        raise SystemExit(f"--resamples must be >= 50, got {args.resamples}")

    solver_engine = sc.detect_solver_engine()
    rows = sc.load_table_rows(args.run_dir, args.table, args.include_duplicates)
    if not rows:
        raise SystemExit("Normalized dataset contains 0 rows.")

    primary_col = args.primary_code_col
    has_primary = any(
        r.get(primary_col) is not None and str(r.get(primary_col)).strip() != ""
        for r in rows
    )
    code_pairs = _detect_code_columns(rows, args.code_cols)

    # Fallback: derive virtual binary indicators from pipe-separated `codes` column if no code__* columns exist
    virtual_codes_map: dict[str, list[int]] | None = None
    if not code_pairs and any(isinstance(r.get("codes"), str) and r.get("codes").strip() for r in rows):
        found_themes: set[str] = set()
        parsed_per_row: list[set[str]] = []
        for r in rows:
            raw_c = r.get("codes")
            if isinstance(raw_c, str) and raw_c.strip():
                tset = {tok.strip() for tok in raw_c.split("|") if tok.strip()}
            elif isinstance(raw_c, list):
                tset = {str(tok).strip() for tok in raw_c if str(tok).strip()}
            else:
                tset = set()
            found_themes.update(tset)
            parsed_per_row.append(tset)
        if found_themes:
            sorted_themes = sorted(found_themes)
            virtual_codes_map = {
                th: [1 if th in row_set else 0 for row_set in parsed_per_row]
                for th in sorted_themes
            }
            code_pairs = [(th, f"codes:{th}") for th in sorted_themes]

    if not has_primary and not code_pairs:
        raise SystemExit(
            f"No coded columns found: neither {primary_col!r} nor any 'code__*' / --code-cols columns were detected."
        )

    n_total = len(rows)
    cid = args.contract_id
    ci_pct = int(round((1.0 - args.alpha) * 100))
    z_crit = sc.normal_ppf(1.0 - args.alpha / 2.0)

    results: dict = {
        "corpus-n": {"contract_id": cid, "kind": "scalar", "value": n_total},
    }

    # ------------------------------------------------------------------
    # 1A. Single-label (primary_code) prevalence + Wilson CI
    # ------------------------------------------------------------------
    primary_counts: dict[str, int] = {}
    n_primary_valid = 0
    if has_primary:
        for r in rows:
            raw = r.get(primary_col)
            if raw is None or str(raw).strip() == "":
                continue
            code = str(raw).strip()
            primary_counts[code] = primary_counts.get(code, 0) + 1
            n_primary_valid += 1

        primary_series: list[dict] = []
        for code, cnt in sorted(primary_counts.items(), key=lambda kv: (-kv[1], kv[0])):
            p_hat, ci_lo, ci_hi = sc.wilson_ci(cnt, n_primary_valid, alpha=args.alpha)
            primary_series.append(
                {
                    "label": code,
                    "theme": code,
                    "count": cnt,
                    "denominator": n_primary_valid,
                    "value": sc.r6(p_hat),
                    "percentage": sc.r6(p_hat * 100.0),
                    "low": sc.r6(ci_lo),
                    "mid": sc.r6(p_hat),
                    "high": sc.r6(ci_hi),
                }
            )
        results["primary-coded-n"] = {"contract_id": cid, "kind": "scalar", "value": n_primary_valid}
        results["primary-theme-count"] = {"contract_id": cid, "kind": "scalar", "value": len(primary_series)}
        results["primary-code-series"] = {
            "contract_id": cid,
            "kind": "series",
            "value": primary_series,
            "computation_trace": f"Single-label {primary_col} prevalence & Wilson {ci_pct}% CI (N={n_primary_valid})",
        }
    else:
        results["primary-theme-count"] = {"contract_id": cid, "kind": "scalar", "value": 0}

    # ------------------------------------------------------------------
    # 1B. Multi-label (code__*) prevalence + Wilson CI & 2. Co-occurrence
    # ------------------------------------------------------------------
    code_vectors: dict[str, list[int | None]] = {}
    if code_pairs:
        ml_series: list[dict] = []
        for theme, col_name in code_pairs:
            if virtual_codes_map is not None:
                vec: list[int | None] = list(virtual_codes_map[theme])
            else:
                vec = [sc.parse_binary(r.get(col_name)) for r in rows]
            code_vectors[theme] = vec
            valid_vals = [v for v in vec if v is not None]
            denom = len(valid_vals)
            if denom == 0:
                continue
            cnt = sum(valid_vals)
            p_hat, ci_lo, ci_hi = sc.wilson_ci(cnt, denom, alpha=args.alpha)
            ml_series.append(
                {
                    "label": theme,
                    "theme": theme,
                    "column": col_name,
                    "count": cnt,
                    "denominator": denom,
                    "value": sc.r6(p_hat),
                    "percentage": sc.r6(p_hat * 100.0),
                    "low": sc.r6(ci_lo),
                    "mid": sc.r6(p_hat),
                    "high": sc.r6(ci_hi),
                }
            )
        ml_series.sort(key=lambda item: (-item["count"], item["theme"]))

        # Average codes per record across multi-label columns
        per_row_code_counts = [
            sum(1 for th, _ in code_pairs if (code_vectors[th][i] or 0) == 1)
            for i in range(n_total)
        ]
        results["multilabel-theme-count"] = {"contract_id": cid, "kind": "scalar", "value": len(ml_series)}
        results["avg-codes-per-record"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(sc.mean([float(x) for x in per_row_code_counts])),
        }
        if ml_series:
            results["multilabel-theme-series"] = {
                "contract_id": cid,
                "kind": "series",
                "value": ml_series,
                "computation_trace": f"Multi-label theme coverage & Wilson {ci_pct}% CI across {len(ml_series)} themes",
            }

        # Co-occurrence matrix (Lift & PMI in bits)
        theme_names = sorted(code_vectors.keys())
        cooc_series: list[dict] = []
        for i in range(len(theme_names)):
            for j in range(i + 1, len(theme_names)):
                ta, tb = theme_names[i], theme_names[j]
                va, vb = code_vectors[ta], code_vectors[tb]
                n_ab = 0
                c_a = 0
                c_b = 0
                c_ab = 0
                for xa, xb in zip(va, vb):
                    if xa is None or xb is None:
                        continue
                    n_ab += 1
                    c_a += xa
                    c_b += xb
                    if xa == 1 and xb == 1:
                        c_ab += 1
                if n_ab == 0:
                    continue
                exp_ab = (c_a * c_b) / n_ab
                union = c_a + c_b - c_ab
                jaccard = (c_ab / union) if union > 0 else 0.0
                if c_a > 0 and c_b > 0:
                    lift = (c_ab * n_ab) / (c_a * c_b)
                else:
                    lift = None
                if lift is not None and lift > 0.0:
                    pmi_bits = math.log2(lift)
                    pmi_nats = math.log(lift)
                else:
                    pmi_bits = None
                    pmi_nats = None
                cooc_series.append(
                    {
                        "label": f"{ta} & {tb}",
                        "theme_a": ta,
                        "theme_b": tb,
                        "n": n_ab,
                        "support_a": c_a,
                        "support_b": c_b,
                        "co_count": c_ab,
                        "expected_count": sc.r6(exp_ab),
                        "jaccard": sc.r6(jaccard),
                        "lift": sc.r6(lift) if lift is not None else None,
                        "value": sc.r6(lift) if lift is not None else 0.0,
                        "pmi": sc.r6(pmi_bits) if pmi_bits is not None else None,
                        "pmi_nats": sc.r6(pmi_nats) if pmi_nats is not None else None,
                    }
                )
        cooc_series.sort(key=lambda item: (-(item["lift"] or 0.0), -item["co_count"], item["label"]))
        if cooc_series:
            results["cooccurrence-pair-count"] = {"contract_id": cid, "kind": "scalar", "value": len(cooc_series)}
            results["cooccurrence-matrix-series"] = {
                "contract_id": cid,
                "kind": "series",
                "value": cooc_series,
                "computation_trace": "Multi-label co-occurrence matrix: Lift = P(A,B)/(P(A)P(B)); PMI = log2(Lift) bits (null when co_count=0)",
            }
    else:
        results["multilabel-theme-count"] = {"contract_id": cid, "kind": "scalar", "value": 0}

    # ------------------------------------------------------------------
    # 3. Optional Group x Theme Contingency Analysis (--group-col)
    # ------------------------------------------------------------------
    if args.group_col:
        g_col = args.group_col
        if has_primary:
            gt_counts: dict[tuple[str, str], int] = {}
            groups_seen: set[str] = set()
            themes_seen: set[str] = set()
            for r in rows:
                gr = r.get(g_col)
                pr = r.get(primary_col)
                if gr is None or str(gr).strip() == "" or pr is None or str(pr).strip() == "":
                    continue
                g_str = str(gr).strip()
                t_str = str(pr).strip()
                groups_seen.add(g_str)
                themes_seen.add(t_str)
                gt_counts[(g_str, t_str)] = gt_counts.get((g_str, t_str), 0) + 1

            g_list = sorted(groups_seen)
            t_list = sorted(themes_seen)
            if len(g_list) >= 2 and len(t_list) >= 2:
                obs_mat = [[gt_counts.get((g, t), 0) for t in t_list] for g in g_list]
                ct = sc.chi2_contingency_table(obs_mat)
                res_cells: list[dict] = []
                sig_cell_cnt = 0
                for ri, g in enumerate(g_list):
                    row_tot = sum(obs_mat[ri])
                    for ci, t in enumerate(t_list):
                        obs_v = obs_mat[ri][ci]
                        exp_v = ct["expected"][ri][ci]
                        pr_v = ct["pearson_residuals"][ri][ci]
                        sr_v = ct["standardized_residuals"][ri][ci]
                        is_sig = abs(sr_v) > z_crit
                        if is_sig:
                            sig_cell_cnt += 1
                            direction = "over-represented" if sr_v > 0.0 else "under-represented"
                        else:
                            direction = "neutral"
                        res_cells.append(
                            {
                                "label": f"{g} x {t}",
                                "row": g,
                                "column": t,
                                "observed": obs_v,
                                "expected": sc.r6(exp_v),
                                "row_share": sc.r6(obs_v / row_tot) if row_tot > 0 else 0.0,
                                "pearson_residual": sc.r6(pr_v),
                                "standardized_residual": sc.r6(sr_v),
                                "value": sc.r6(sr_v),
                                "significant": is_sig,
                                "direction": direction,
                            }
                        )

                results["contingency-n"] = {"contract_id": cid, "kind": "scalar", "value": ct["n"]}
                results["contingency-chi2"] = {
                    "contract_id": cid,
                    "kind": "scalar",
                    "value": sc.r6(ct["chi2"]),
                    "computation_trace": f"{ct['engine']}; {g_col} ({len(g_list)}) x {primary_col} ({len(t_list)})",
                }
                results["contingency-df"] = {"contract_id": cid, "kind": "scalar", "value": ct["df"]}
                results["contingency-p-value"] = {
                    "contract_id": cid,
                    "kind": "scalar",
                    "value": sc.r6(ct["p_value"]),
                    "computation_trace": f"{ct['engine']}; df={ct['df']}",
                }
                results["contingency-cramers-v"] = {
                    "contract_id": cid,
                    "kind": "scalar",
                    "value": sc.r6(ct["cramers_v"]),
                }
                results["contingency-min-expected"] = {
                    "contract_id": cid,
                    "kind": "scalar",
                    "value": sc.r6(ct["min_expected"]),
                }
                results["contingency-low-expected-warning"] = {
                    "contract_id": cid,
                    "kind": "scalar",
                    "value": ct["low_expected_warning"],
                }
                results["contingency-significant-cell-count"] = {
                    "contract_id": cid,
                    "kind": "scalar",
                    "value": sig_cell_cnt,
                }
                results["contingency-residuals-series"] = {
                    "contract_id": cid,
                    "kind": "series",
                    "value": res_cells,
                    "computation_trace": (
                        f"Haberman/Agresti standardized Pearson residuals r = (O-E)/sqrt(E(1-p_r)(1-p_c)); "
                        f"significant if |r| > {sc.r6(z_crit)} (alpha={args.alpha})"
                    ),
                }

        # Multi-label Group x Theme G x 2 tests with BH-FDR
        if code_vectors:
            ml_group_tests: list[dict] = []
            ml_raw_ps: list[float] = []
            ml_res_fallback: list[dict] = []
            for theme in sorted(code_vectors.keys()):
                vec = code_vectors[theme]
                g_buckets: dict[str, list[int]] = {}
                for r, ind in zip(rows, vec):
                    gr = r.get(g_col)
                    if gr is None or str(gr).strip() == "" or ind is None:
                        continue
                    g_buckets.setdefault(str(gr).strip(), []).append(ind)
                valid_gs = sorted(g for g, vals in g_buckets.items() if len(vals) > 0)
                if len(valid_gs) < 2:
                    continue
                obs_g2 = [[sum(g_buckets[g]), len(g_buckets[g]) - sum(g_buckets[g])] for g in valid_gs]
                tot_pos = sum(row[0] for row in obs_g2)
                tot_neg = sum(row[1] for row in obs_g2)
                if tot_pos == 0 or tot_neg == 0:
                    continue
                ct2 = sc.chi2_contingency_table(obs_g2)
                ml_raw_ps.append(ct2["p_value"])
                sig_groups = []
                for ri, g in enumerate(valid_gs):
                    sr = ct2["standardized_residuals"][ri][0]
                    is_sig = abs(sr) > z_crit
                    if is_sig:
                        sig_groups.append(f"{g}({'+' if sr > 0 else '-'}{sc.r6(abs(sr))})")
                    ml_res_fallback.append(
                        {
                            "label": f"{g} x {theme}",
                            "row": g,
                            "column": theme,
                            "observed": obs_g2[ri][0],
                            "expected": sc.r6(ct2["expected"][ri][0]),
                            "row_share": sc.r6(obs_g2[ri][0] / len(g_buckets[g])),
                            "pearson_residual": sc.r6(ct2["pearson_residuals"][ri][0]),
                            "standardized_residual": sc.r6(sr),
                            "value": sc.r6(sr),
                            "significant": is_sig,
                            "direction": ("over-represented" if sr > 0 else "under-represented") if is_sig else "neutral",
                        }
                    )
                ml_group_tests.append(
                    {
                        "label": theme,
                        "theme": theme,
                        "n": ct2["n"],
                        "chi2": sc.r6(ct2["chi2"]),
                        "df": ct2["df"],
                        "cramers_v": sc.r6(ct2["cramers_v"]),
                        "value": sc.r6(ct2["cramers_v"]),
                        "raw_p": sc.r6(ct2["p_value"]),
                        "low_expected_warning": ct2["low_expected_warning"],
                        "significant_cells": sig_groups,
                    }
                )
            if ml_group_tests:
                bh_ml = sc.bh_fdr(ml_raw_ps)
                for idx_m, item in enumerate(ml_group_tests):
                    item["bh_fdr_p"] = sc.r6(bh_ml[idx_m])
                    item["significant_fdr"] = bool(bh_ml[idx_m] < args.alpha)
                results["multilabel-group-chi2-series"] = {
                    "contract_id": cid,
                    "kind": "series",
                    "value": ml_group_tests,
                    "computation_trace": f"Per-theme {g_col} x Presence chi-square tests with Cramér's V & BH-FDR",
                }
                if "contingency-residuals-series" not in results and ml_res_fallback:
                    results["contingency-residuals-series"] = {
                        "contract_id": cid,
                        "kind": "series",
                        "value": ml_res_fallback,
                    }

    # ------------------------------------------------------------------
    # 4. Optional Theme x Numeric Metric Association (--metric-col)
    # ------------------------------------------------------------------
    if args.metric_col:
        m_col = args.metric_col
        c_col = args.cluster_col
        boot_unit = f"cluster:{c_col}" if c_col else "observation"
        results["theme-metric-bootstrap-unit"] = {"contract_id": cid, "kind": "scalar", "value": boot_unit}

        # Choose multi-label indicators if present, else one-vs-rest from primary_code
        if code_vectors:
            indicator_map = code_vectors
        else:
            indicator_map = {}
            for th in sorted(primary_counts.keys()):
                indicator_map[th] = [
                    (1 if str(r.get(primary_col)).strip() == th else 0)
                    if (r.get(primary_col) is not None and str(r.get(primary_col)).strip() != "")
                    else None
                    for r in rows
                ]

        assoc_rows: list[dict] = []
        raw_p_welch: list[float] = []
        raw_p_mw: list[float] = []

        for theme in sorted(indicator_map.keys()):
            vec = indicator_map[theme]
            with_vals: list[float] = []
            without_vals: list[float] = []
            cluster_recs: list[tuple[str, int, float]] = []

            for idx_r, (r, ind) in enumerate(zip(rows, vec)):
                if ind is None:
                    continue
                mv = sc.to_finite(r.get(m_col), allow_bool=True)
                if mv is None:
                    continue
                if ind == 1:
                    with_vals.append(mv)
                else:
                    without_vals.append(mv)
                if c_col:
                    raw_cl = r.get(c_col)
                    ck = str(raw_cl).strip() if (raw_cl is not None and str(raw_cl).strip() != "") else f"__row_{idx_r}"
                    cluster_recs.append((ck, ind, mv))

            if len(with_vals) < 2 or len(without_vals) < 2:
                continue

            m_with = sc.mean(with_vals)
            m_wo = sc.mean(without_vals)
            med_with = sc.median(with_vals)
            med_wo = sc.median(without_vals)
            mean_diff = m_with - m_wo
            med_diff = med_with - med_wo
            hg = sc.hedges_g(with_vals, without_vals)
            cd = sc.cliffs_delta(with_vals, without_vals)

            try:
                wt = sc.welch_test(with_vals, without_vals, alpha=args.alpha)
                w_t, w_df, w_p = wt["t_stat"], wt["df"], wt["p_value"]
            except ValueError:
                w_t, w_df, w_p = 0.0, float(len(with_vals) + len(without_vals) - 2), 0.0

            mw = sc.mann_whitney_test(with_vals, without_vals)
            raw_p_welch.append(w_p)
            raw_p_mw.append(mw["p_value"])

            entry: dict = {
                "label": theme,
                "theme": theme,
                "n_with": len(with_vals),
                "n_without": len(without_vals),
                "mean_with": sc.r6(m_with),
                "mean_without": sc.r6(m_wo),
                "mean_diff": sc.r6(mean_diff),
                "value": sc.r6(mean_diff),
                "median_with": sc.r6(med_with),
                "median_without": sc.r6(med_wo),
                "median_diff": sc.r6(med_diff),
                "hedges_g": sc.r6(hg),
                "cliffs_delta": sc.r6(cd),
                "welch_t": sc.r6(w_t),
                "welch_df": sc.r6(w_df),
                "raw_p_welch": sc.r6(w_p),
                "mann_whitney_u": sc.r6(mw["u_stat"]),
                "raw_p_mw": sc.r6(mw["p_value"]),
            }

            if c_col and cluster_recs:
                (ci_m_lo, ci_m_hi), (ci_d_lo, ci_d_hi), scheme = _cluster_bootstrap_theme_metric(
                    cluster_recs, args.resamples, args.seed, args.alpha
                )
                entry["cluster_ci_low"] = sc.r6(ci_m_lo)
                entry["cluster_ci_high"] = sc.r6(ci_m_hi)
                entry["cluster_median_ci_low"] = sc.r6(ci_d_lo)
                entry["cluster_median_ci_high"] = sc.r6(ci_d_hi)
                entry["cluster_bootstrap_scheme"] = scheme
                entry["low"] = sc.r6(ci_m_lo)
                entry["mid"] = sc.r6(mean_diff)
                entry["high"] = sc.r6(ci_m_hi)

            assoc_rows.append(entry)

        if assoc_rows:
            bh_w = sc.bh_fdr(raw_p_welch)
            holm_w = sc.holm_adjust(raw_p_welch)
            bh_mw = sc.bh_fdr(raw_p_mw)
            holm_mw = sc.holm_adjust(raw_p_mw)
            for idx_a, item in enumerate(assoc_rows):
                item["bh_fdr_p_welch"] = sc.r6(bh_w[idx_a])
                item["holm_p_welch"] = sc.r6(holm_w[idx_a])
                item["bh_fdr_p_mw"] = sc.r6(bh_mw[idx_a])
                item["holm_p_mw"] = sc.r6(holm_mw[idx_a])
                item["significant_fdr_welch"] = bool(bh_w[idx_a] < args.alpha)
                item["significant_fdr_mw"] = bool(bh_mw[idx_a] < args.alpha)

            assoc_rows.sort(key=lambda item: (-abs(item["cliffs_delta"]), item["bh_fdr_p_mw"], item["theme"]))
            results["theme-metric-tested-count"] = {"contract_id": cid, "kind": "scalar", "value": len(assoc_rows)}
            results["theme-metric-significant-fdr-count"] = {
                "contract_id": cid,
                "kind": "scalar",
                "value": sum(1 for item in assoc_rows if item["significant_fdr_mw"]),
            }
            results["theme-metric-association-series"] = {
                "contract_id": cid,
                "kind": "series",
                "value": assoc_rows,
                "computation_trace": (
                    f"Theme (with vs without) x {m_col}: Hedges' g, Cliff's delta, exact Welch & tie-corrected "
                    f"Mann-Whitney with BH-FDR & Holm corrections; unit={boot_unit}"
                ),
            }

        # Omnibus Kruskal-Wallis across primary_code themes on --metric-col
        if has_primary:
            kw_buckets: dict[str, list[float]] = {}
            for r in rows:
                pr = r.get(primary_col)
                mv = sc.to_finite(r.get(m_col), allow_bool=True)
                if pr is None or str(pr).strip() == "" or mv is None:
                    continue
                kw_buckets.setdefault(str(pr).strip(), []).append(mv)
            if len(kw_buckets) >= 2:
                kw = sc.kruskal_wallis_test([kw_buckets[k] for k in sorted(kw_buckets.keys())])
                results["primary-code-metric-kruskal-h"] = {
                    "contract_id": cid,
                    "kind": "scalar",
                    "value": sc.r6(kw["h_stat"]),
                    "computation_trace": kw["engine"],
                }
                results["primary-code-metric-kruskal-p"] = {
                    "contract_id": cid,
                    "kind": "scalar",
                    "value": sc.r6(kw["p_value"]),
                    "computation_trace": f"{kw['engine']}; df={kw['df']}",
                }

    sc.write_results_json(
        args.out,
        results,
        transformation_version="template-analysis-dataset-semantic-quant-v1",
        solver_engine=solver_engine,
    )


if __name__ == "__main__":
    main()
