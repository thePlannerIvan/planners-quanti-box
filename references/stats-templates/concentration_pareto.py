#!/usr/bin/env python3
"""Reusable deterministic concentration, Pareto, Lorenz & profitability Whale Curve operator.

Computes:
- Exact Lorenz Gini coefficient (and small-sample bias-corrected Gini)
- Exact Herfindahl-Hirschman Index (HHI on 0..1 and 0..10,000 scales, normalized HHI & 1/HHI effective count)
- Top 1% / 5% / 10% / 20% entity contribution shares (exact Lorenz share + discrete top-k count)
  and entities required to reach 80% of total metric
- Lorenz cumulative distribution curve (`lorenz-curve-series`, sorted ascending by metric)
- Optional profitability Whale Curve (`--profit-col`, sorted descending by entity profit):
  `whale-peak-profit-share`, `whale-peak-entity-share`, `loss-making-entity-count`,
  `tail-profit-erosion`, and `whale-curve-series`.
"""

from __future__ import annotations

import argparse
import math
import os
import sys

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

import _stats_common as sc


def _top_share_lorenz(sorted_desc: list[float], total: float, frac: float) -> tuple[float, int, float]:
    """Return (exact_lorenz_top_share, discrete_top_k, discrete_top_share) for top `frac` of entities."""
    n = len(sorted_desc)
    exact_pos = frac * n
    full_k = int(math.floor(exact_pos))
    rem = exact_pos - full_k
    exact_sum = sum(sorted_desc[:full_k])
    if full_k < n and rem > 0.0:
        exact_sum += rem * sorted_desc[full_k]
    exact_share = exact_sum / total if total > 0.0 else 0.0

    disc_k = max(1, min(n, int(math.ceil(exact_pos - 1e-12))))
    disc_share = sum(sorted_desc[:disc_k]) / total if total > 0.0 else 0.0
    return exact_share, disc_k, disc_share


def _fmt_pct_label(frac: float) -> str:
    pct = round(100.0 * frac, 1)
    if abs(pct - round(pct)) < 1e-9:
        return f"{int(round(pct))}%"
    return f"{pct:.1f}%"


def _downsample_indices(n: int, max_points: int, keep: set[int] | None = None) -> list[int]:
    """Return sorted 1-based step indices (always including n and any `keep` indices) up to max_points."""
    if n <= max_points:
        return list(range(1, n + 1))
    chosen: set[int] = {1, n}
    if keep:
        for idx in keep:
            if 1 <= idx <= n:
                chosen.add(idx)
    step = n / float(max(2, max_points))
    for i in range(1, max_points):
        idx = max(1, min(n, int(round(i * step))))
        chosen.add(idx)
    return sorted(chosen)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Deterministic concentration (Gini, HHI), Pareto Top 1/5/10/20%, Lorenz curve & Whale Curve operator"
    )
    parser.add_argument("--run-dir", default=os.environ.get("QUANTI_RUN_DIR", "."))
    parser.add_argument("--out", default=os.environ.get("QUANTI_OUT", "analysis-results.json"))
    parser.add_argument("--table", default=None)
    parser.add_argument("--metric", required=True, help="Non-negative numeric volume/revenue/GMV column")
    parser.add_argument(
        "--entity-col",
        default=None,
        help="Optional entity ID column (aggregates metric & optional profit by sum per entity; row-level if omitted)",
    )
    parser.add_argument(
        "--profit-col",
        default=None,
        help="Optional net profit / contribution margin column for profitability Whale Curve analysis",
    )
    parser.add_argument(
        "--max-curve-points",
        type=int,
        default=100,
        help="Maximum points emitted in Lorenz / Whale curve series (default: 100; endpoints & whale peak always preserved)",
    )
    parser.add_argument("--contract-id", default="concentration-pareto")
    parser.add_argument("--include-duplicates", action="store_true")
    args = parser.parse_args()

    if args.max_curve_points < 5:
        raise SystemExit(f"--max-curve-points must be >= 5, got {args.max_curve_points}")

    solver_engine = sc.detect_solver_engine()
    rows = sc.load_table_rows(args.run_dir, args.table, args.include_duplicates)

    entity_metric: dict[str, float] = {}
    entity_profit: dict[str, float] = {}
    entity_row_count: dict[str, int] = {}

    for row_idx, r in enumerate(rows, start=1):
        mv = sc.to_finite(r.get(args.metric), allow_bool=False)
        if mv is None:
            continue
        if args.profit_col:
            pv = sc.to_finite(r.get(args.profit_col), allow_bool=False)
            if pv is None:
                continue
        else:
            pv = None

        if args.entity_col:
            raw_e = r.get(args.entity_col)
            if raw_e is None or str(raw_e).strip() == "":
                continue
            ekey = str(raw_e).strip()
        else:
            raw_id = r.get("row_id") or r.get("id")
            ekey = str(raw_id).strip() if (raw_id is not None and str(raw_id).strip() != "") else f"row_{row_idx}"

        entity_metric[ekey] = entity_metric.get(ekey, 0.0) + mv
        entity_row_count[ekey] = entity_row_count.get(ekey, 0) + 1
        if pv is not None:
            entity_profit[ekey] = entity_profit.get(ekey, 0.0) + pv

    if not entity_metric:
        raise SystemExit(f"No valid observations found for metric {args.metric!r}")

    entities = sorted(entity_metric.keys())
    n = len(entities)
    metric_vals = [entity_metric[e] for e in entities]

    neg_entities = [e for e in entities if entity_metric[e] < 0.0]
    if neg_entities:
        raise SystemExit(
            f"Concentration metrics (Gini/HHI/Lorenz) require non-negative values in --metric {args.metric!r}; "
            f"found {len(neg_entities)} negative entity total(s) (e.g. {neg_entities[0]!r}={entity_metric[neg_entities[0]]}). "
            "Pass non-negative revenue/volume to --metric and put signed profit in --profit-col for Whale Curve."
        )

    total_metric = sum(metric_vals)
    if total_metric <= 0.0:
        raise SystemExit(f"Total metric sum in {args.metric!r} is 0; concentration indices are undefined.")

    # Exact Gini coefficient from sorted ascending sequence
    asc_vals = sorted(metric_vals)
    gini_num = sum((2 * i - n - 1) * x for i, x in enumerate(asc_vals, start=1))
    gini = gini_num / (n * total_metric)
    gini_adj = (n / (n - 1.0)) * gini if n > 1 else 0.0

    # Exact HHI (0..1 and 0..10,000 scales)
    hhi = sum((x / total_metric) ** 2 for x in asc_vals)
    hhi_10000 = 10000.0 * hhi
    hhi_norm = ((hhi - 1.0 / n) / (1.0 - 1.0 / n)) if n > 1 else 1.0
    eff_entity_count = 1.0 / hhi if hhi > 0.0 else float(n)

    # Top 1% / 5% / 10% / 20% contribution shares (sorted descending)
    desc_vals = list(reversed(asc_vals))
    top_specs = [
        ("top-1pct", "Top 1%", 0.01),
        ("top-5pct", "Top 5%", 0.05),
        ("top-10pct", "Top 10%", 0.10),
        ("top-20pct", "Top 20%", 0.20),
    ]
    top_scalars: dict[str, float] = {}
    pareto_top_series: list[dict] = []
    for key, label, frac in top_specs:
        exact_sh, disc_k, disc_sh = _top_share_lorenz(desc_vals, total_metric, frac)
        top_scalars[key] = exact_sh
        pareto_top_series.append(
            {
                "label": label,
                "entity_fraction": frac,
                "value": sc.r6(exact_sh),
                "discrete_top_k": disc_k,
                "discrete_entity_share": sc.r6(disc_k / n),
                "discrete_value_share": sc.r6(disc_sh),
            }
        )

    # Entities needed to reach 80% of total metric
    cum_desc = 0.0
    k_for_80 = n
    for idx, v in enumerate(desc_vals, start=1):
        cum_desc += v
        if cum_desc >= 0.80 * total_metric - 1e-12:
            k_for_80 = idx
            break
    share_entities_for_80 = k_for_80 / n

    # Lorenz cumulative curve series (ascending)
    cum_asc: list[float] = []
    running = 0.0
    for v in asc_vals:
        running += v
        cum_asc.append(running)

    # Preserve notable percentile indices (e.g., 20%, 50%, 80%, 90%, 95%, 99%) when downsampling
    keep_lorenz = {max(1, min(n, int(round(p * n)))) for p in (0.2, 0.5, 0.8, 0.9, 0.95, 0.99)}
    lorenz_idxs = _downsample_indices(n, args.max_curve_points, keep=keep_lorenz)
    lorenz_series = [
        {
            "label": "0%",
            "x": 0.0,
            "y": 0.0,
            "value": 0.0,
            "equality_line": 0.0,
            "entity_rank": 0,
        }
    ]
    for idx in lorenz_idxs:
        x_sh = idx / n
        y_sh = cum_asc[idx - 1] / total_metric
        lorenz_series.append(
            {
                "label": _fmt_pct_label(x_sh),
                "x": sc.r6(x_sh),
                "y": sc.r6(y_sh),
                "value": sc.r6(y_sh),
                "equality_line": sc.r6(x_sh),
                "entity_rank": idx,
            }
        )

    # Top entities summary table (up to 20)
    entities_by_metric_desc = sorted(entities, key=lambda e: (-entity_metric[e], e))
    top_entities_series = []
    cum_top = 0.0
    for rank, e in enumerate(entities_by_metric_desc[: min(20, n)], start=1):
        val = entity_metric[e]
        cum_top += val
        entry: dict = {
            "label": e,
            "entity_id": e,
            "rank": rank,
            "value": sc.r6(val),
            "share": sc.r6(val / total_metric),
            "cumulative_share": sc.r6(cum_top / total_metric),
            "row_count": entity_row_count[e],
        }
        if args.profit_col:
            entry["profit"] = sc.r6(entity_profit[e])
        top_entities_series.append(entry)

    cid = args.contract_id
    unit_desc = f"entity:{args.entity_col}" if args.entity_col else "row"
    results: dict = {
        "concentration-unit": {"contract_id": cid, "kind": "scalar", "value": unit_desc},
        "concentration-entity-count": {"contract_id": cid, "kind": "scalar", "value": n},
        "concentration-total-metric": {"contract_id": cid, "kind": "scalar", "value": sc.r6(total_metric)},
        "concentration-gini": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(gini),
            "computation_trace": f"Exact Lorenz Gini over n={n} ({unit_desc})",
        },
        "concentration-gini-bias-corrected": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(gini_adj),
            "computation_trace": f"Deltas (2003) small-sample adjusted Gini = n/(n-1) * Gini (n={n})",
        },
        "concentration-hhi": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(hhi),
            "computation_trace": "sum(share_i^2) on [1/n, 1] scale",
        },
        "concentration-hhi-10000": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(hhi_10000),
            "computation_trace": "10000 * sum(share_i^2) on [10000/n, 10000] antitrust scale",
        },
        "concentration-hhi-normalized": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(hhi_norm),
        },
        "concentration-effective-entity-count": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(eff_entity_count),
            "computation_trace": "1 / HHI (equivalent number of equal-sized entities)",
        },
        "concentration-top-1pct-share": {"contract_id": cid, "kind": "scalar", "value": sc.r6(top_scalars["top-1pct"])},
        "concentration-top-5pct-share": {"contract_id": cid, "kind": "scalar", "value": sc.r6(top_scalars["top-5pct"])},
        "concentration-top-10pct-share": {"contract_id": cid, "kind": "scalar", "value": sc.r6(top_scalars["top-10pct"])},
        "concentration-top-20pct-share": {"contract_id": cid, "kind": "scalar", "value": sc.r6(top_scalars["top-20pct"])},
        "concentration-entities-for-80pct-count": {"contract_id": cid, "kind": "scalar", "value": k_for_80},
        "concentration-entities-for-80pct-share": {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(share_entities_for_80),
        },
        "pareto-top-shares-series": {
            "contract_id": cid,
            "kind": "series",
            "value": pareto_top_series,
        },
        "lorenz-curve-series": {
            "contract_id": cid,
            "kind": "series",
            "value": lorenz_series,
            "computation_trace": f"Cumulative Lorenz curve sorted ascending by {args.metric} (n={n})",
        },
        "top-entities-series": {
            "contract_id": cid,
            "kind": "series",
            "value": top_entities_series,
        },
    }

    # Optional Whale Curve (--profit-col)
    if args.profit_col:
        profit_sorted_entities = sorted(entities, key=lambda e: (-entity_profit[e], -entity_metric[e], e))
        net_profit_total = sum(entity_profit[e] for e in profit_sorted_entities)
        profitable_count = sum(1 for e in profit_sorted_entities if entity_profit[e] > 0.0)
        breakeven_count = sum(1 for e in profit_sorted_entities if entity_profit[e] == 0.0)
        loss_count = sum(1 for e in profit_sorted_entities if entity_profit[e] < 0.0)

        cum_profits: list[float] = []
        run_p = 0.0
        peak_profit = 0.0
        peak_idx = 0  # 0 means no profitable entity
        for idx, e in enumerate(profit_sorted_entities, start=1):
            run_p += entity_profit[e]
            cum_profits.append(run_p)
            if run_p > peak_profit + 1e-12:
                peak_profit = run_p
                peak_idx = idx

        peak_entity_share = peak_idx / n
        tail_erosion = max(0.0, peak_profit - net_profit_total)
        net_pos = net_profit_total > 0.0

        keep_whale = {peak_idx} if peak_idx >= 1 else set()
        whale_idxs = _downsample_indices(n, args.max_curve_points, keep=keep_whale)
        whale_series = [
            {
                "label": "0%",
                "entity_id": None,
                "x": 0.0,
                "y": 0.0,
                "value": 0.0,
                "cum_profit": 0.0,
                "cum_profit_share": 0.0 if net_pos else None,
                "entity_profit": 0.0,
                "entity_revenue": 0.0,
            }
        ]
        for idx in whale_idxs:
            e = profit_sorted_entities[idx - 1]
            x_sh = idx / n
            cp = cum_profits[idx - 1]
            cp_share = (cp / net_profit_total) if net_pos else None
            y_val = cp_share if cp_share is not None else cp
            whale_series.append(
                {
                    "label": _fmt_pct_label(x_sh),
                    "entity_id": e,
                    "x": sc.r6(x_sh),
                    "y": sc.r6(y_val),
                    "value": sc.r6(y_val),
                    "cum_profit": sc.r6(cp),
                    "cum_profit_share": sc.r6(cp_share) if cp_share is not None else None,
                    "entity_profit": sc.r6(entity_profit[e]),
                    "entity_revenue": sc.r6(entity_metric[e]),
                }
            )

        results["whale-net-profit-positive"] = {"contract_id": cid, "kind": "scalar", "value": net_pos}
        results["whale-net-profit-total"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(net_profit_total)}
        results["whale-peak-profit"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(peak_profit)}
        results["whale-peak-entity-count"] = {"contract_id": cid, "kind": "scalar", "value": peak_idx}
        results["whale-peak-entity-share"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(peak_entity_share)}
        results["profitable-entity-count"] = {"contract_id": cid, "kind": "scalar", "value": profitable_count}
        results["breakeven-entity-count"] = {"contract_id": cid, "kind": "scalar", "value": breakeven_count}
        results["loss-making-entity-count"] = {"contract_id": cid, "kind": "scalar", "value": loss_count}
        results["loss-making-entity-share"] = {"contract_id": cid, "kind": "scalar", "value": sc.r6(loss_count / n)}
        results["tail-profit-erosion"] = {
            "contract_id": cid,
            "kind": "scalar",
            "value": sc.r6(tail_erosion),
            "computation_trace": (
                f"Profit destroyed by {loss_count} loss-making entities: "
                f"peak ({sc.r6(peak_profit)}) - net ({sc.r6(net_profit_total)}) = {sc.r6(tail_erosion)}"
            ),
        }
        if net_pos:
            results["whale-peak-profit-share"] = {
                "contract_id": cid,
                "kind": "scalar",
                "value": sc.r6(peak_profit / net_profit_total),
                "computation_trace": f"peak_profit / net_profit_total ({sc.r6(peak_profit)} / {sc.r6(net_profit_total)})",
            }
            results["tail-profit-erosion-share"] = {
                "contract_id": cid,
                "kind": "scalar",
                "value": sc.r6(tail_erosion / net_profit_total),
            }
        results["whale-curve-series"] = {
            "contract_id": cid,
            "kind": "series",
            "value": whale_series,
            "computation_trace": (
                f"Profitability Whale Curve sorted descending by {args.profit_col} (n={n}); "
                + (
                    f"peak={sc.r6(peak_profit / net_profit_total * 100)}% of net profit at top {sc.r6(peak_entity_share * 100)}% entities"
                    if net_pos
                    else f"overall portfolio net profit <= 0 ({sc.r6(net_profit_total)}); plotted on absolute cumulative profit"
                )
            ),
        }

    sc.write_results_json(
        args.out,
        results,
        transformation_version="template-concentration-pareto-v1",
        solver_engine=solver_engine,
    )


if __name__ == "__main__":
    main()
