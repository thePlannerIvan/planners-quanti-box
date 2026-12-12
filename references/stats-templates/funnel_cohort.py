#!/usr/bin/env python3
"""Reusable funnel conversion & cohort retention operator.

Fixes & capabilities:
- Funnel missing stage values default to unreached 0 (instead of listwise-deleting non-converters);
  use --strict-aligned to explicitly opt into listwise complete-case alignment.
- Closed-funnel monotonicity verification: flags open funnels when stage i > stage i-1 and
  refuses to emit illegal negative drop_rate values.
- Cohort retention supports BOTH wide retention columns (--cohort + --retention-cols) AND raw
  entity event logs (--entity-col + --event-time-col --period day|week|month) with --cutoff-date
  right-censoring maturity masking so immature cohorts are marked censored and excluded from
  complete-cohort period averages.
"""

from __future__ import annotations

import argparse
import calendar
import datetime as dt
import os
import re
import sys

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

import _stats_common as sc

_ISO_DATE_RE = re.compile(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})")
_YEAR_MONTH_RE = re.compile(r"^(\d{4})[-/.](\d{1,2})$")
_ISO_WEEK_RE = re.compile(r"^(\d{4})-?W(\d{1,2})$", re.IGNORECASE)
_RET_OFFSET_RE = re.compile(r"(?:^|[_-])(d|day|w|week|m|month)(\d+)$", re.IGNORECASE)


def _month_end(year: int, month: int) -> dt.date:
    return dt.date(year, month, calendar.monthrange(year, month)[1])


def _add_months(year: int, month: int, offset: int) -> tuple[int, int]:
    total = (year * 12 + (month - 1)) + offset
    return total // 12, (total % 12) + 1


def _parse_date_with_granularity(raw) -> tuple[dt.date, str] | None:
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    m = _ISO_DATE_RE.match(s)
    if m:
        try:
            return dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3))), "day"
        except ValueError:
            return None
    m = _YEAR_MONTH_RE.match(s)
    if m:
        try:
            return dt.date(int(m.group(1)), int(m.group(2)), 1), "month"
        except ValueError:
            return None
    m = _ISO_WEEK_RE.match(s)
    if m:
        try:
            return dt.date.fromisocalendar(int(m.group(1)), int(m.group(2)), 1), "week"
        except ValueError:
            return None
    return None


def _parse_cutoff_date(raw: str | None) -> dt.date | None:
    if not raw:
        return None
    parsed = _parse_date_with_granularity(raw)
    if parsed is None:
        raise SystemExit(f"Invalid --cutoff-date format: {raw!r} (expected YYYY-MM-DD or YYYY-MM)")
    d, gran = parsed
    if gran == "month":
        return _month_end(d.year, d.month)
    if gran == "week":
        return d + dt.timedelta(days=6)
    return d


def _parse_retention_col_offset(col_name: str, fallback_period: str) -> tuple[str, int] | None:
    m = _RET_OFFSET_RE.search(col_name.strip())
    if not m:
        return None
    tok = m.group(1).lower()
    k = int(m.group(2))
    if tok in ("d", "day"):
        return "day", k
    if tok in ("w", "week"):
        return "week", k
    if tok in ("m", "month"):
        return "month", k
    return fallback_period, k


def _wide_cell_is_mature(cohort_str: str, col_name: str, cutoff: dt.date, fallback_period: str) -> bool | None:
    """Return True/False maturity for a wide cohort cell against cutoff_date, or None if unparseable."""
    parsed_c = _parse_date_with_granularity(cohort_str)
    parsed_off = _parse_retention_col_offset(col_name, fallback_period)
    if parsed_c is None or parsed_off is None:
        return None
    c_date, c_gran = parsed_c
    off_unit, k = parsed_off
    if c_gran == "month":
        c_end = _month_end(c_date.year, c_date.month)
    elif c_gran == "week":
        c_end = c_date + dt.timedelta(days=6)
    else:
        c_end = c_date

    if off_unit == "day":
        req_end = c_end + dt.timedelta(days=k)
    elif off_unit == "week":
        req_end = c_end + dt.timedelta(days=7 * k)
    else:
        if c_gran == "month":
            ty, tm = _add_months(c_date.year, c_date.month, k)
            req_end = _month_end(ty, tm)
        else:
            req_end = c_end + dt.timedelta(days=30 * k)
    return req_end <= cutoff


def _compute_funnel(rows: list[dict], stages: list[str], strict_aligned: bool, cid: str) -> dict:
    missing_counts = [0] * len(stages)
    usable_rows: list[list[float]] = []

    for r in rows:
        raw_vals = [sc.to_finite(r.get(col), allow_bool=True) for col in stages]
        if strict_aligned:
            if all(v is not None for v in raw_vals):
                usable_rows.append([float(v) for v in raw_vals if v is not None])
        else:
            # Skip completely blank rows where no stage has any finite value
            if all(v is None for v in raw_vals):
                continue
            filled: list[float] = []
            for i, v in enumerate(raw_vals):
                if v is None:
                    missing_counts[i] += 1
                    filled.append(0.0)
                else:
                    filled.append(v)
            usable_rows.append(filled)

    if not usable_rows:
        raise SystemExit("No usable rows found for funnel stage columns")

    stage_totals = [sum(vals[i] for vals in usable_rows) for i in range(len(stages))]
    top_total = stage_totals[0]
    funnel_series = []
    violation_stages: list[str] = []

    for i, name in enumerate(stages):
        tot = stage_totals[i]
        prev = stage_totals[i - 1] if i > 0 else tot
        raw_step_ratio = (tot / prev) if prev > 0.0 else 0.0
        raw_cum_ratio = (tot / top_total) if top_total > 0.0 else 0.0
        step_violation = bool(i > 0 and tot > prev)
        cum_violation = bool(i > 0 and tot > top_total)
        monotonic_violation = step_violation or cum_violation
        if step_violation:
            violation_stages.append(f"{stages[i - 1]}({sc.r6(prev)})->{name}({sc.r6(tot)})")
            step_conversion = None
            drop_rate = None
            net_inflow = sc.r6(tot - prev)
        else:
            step_conversion = sc.r6(raw_step_ratio)
            drop_rate = sc.r6(1.0 - raw_step_ratio) if i > 0 else 0.0
            net_inflow = 0.0

        if cum_violation:
            if not step_violation:
                violation_stages.append(f"{stages[0]}({sc.r6(top_total)})<{name}({sc.r6(tot)})")
            cumulative_conversion = None
        else:
            cumulative_conversion = sc.r6(raw_cum_ratio)

        funnel_series.append(
            {
                "label": name,
                "value": sc.r6(tot),
                "step_conversion": step_conversion,
                "cumulative_conversion": cumulative_conversion,
                "stage_ratio_vs_prev": sc.r6(raw_step_ratio),
                "stage_ratio_vs_top": sc.r6(raw_cum_ratio),
                "drop_rate": drop_rate,
                "monotonic_violation": monotonic_violation,
                "net_inflow_above_prev": net_inflow,
                "missing_as_zero_count": missing_counts[i],
            }
        )

    is_monotonic = len(violation_stages) == 0
    policy = "strict-aligned" if strict_aligned else "unreached-zero"
    trace_note = f"policy={policy}; rows={len(usable_rows)}; {stages[-1]} / {stages[0]}"
    if not is_monotonic:
        trace_note += f"; OPEN FUNNEL VIOLATIONS: {', '.join(violation_stages)}"

    end_exceeds_top = bool(stage_totals[-1] > top_total)
    if end_exceeds_top:
        end_to_end_val = None
        raw_end_ratio = sc.r6(stage_totals[-1] / top_total) if top_total > 0.0 else None
        end_trace = (
            f"{trace_note}; end-to-end conversion suppressed (open funnel final stage "
            f"{sc.r6(stage_totals[-1])} > top stage {sc.r6(top_total)}"
            f"{f', raw_ratio={raw_end_ratio}' if raw_end_ratio is not None else ''})"
        )
    else:
        end_to_end_val = sc.r6(stage_totals[-1] / top_total) if top_total > 0.0 else 0.0
        end_trace = trace_note

    return {
        "funnel-aligned-n": {"contract_id": cid, "kind": "scalar", "value": len(usable_rows)},
        "funnel-missing-policy": {"contract_id": cid, "kind": "scalar", "value": policy},
        "funnel-monotonic": {"contract_id": cid, "kind": "scalar", "value": is_monotonic},
        "funnel-structure": {
            "contract_id": cid,
            "kind": "scalar",
            "value": "closed-funnel" if is_monotonic else "open-funnel",
        },
        "funnel-end-to-end-rate": {
            "contract_id": cid,
            "kind": "scalar",
            "value": end_to_end_val,
            "computation_trace": end_trace,
        },
        "funnel-stage-series": {
            "contract_id": cid,
            "kind": "series",
            "value": funnel_series,
            "computation_trace": trace_note,
        },
    }


def _build_complete_period_averages(
    cohort_series: list[dict], period_order: list[str], cid: str, cutoff_str: str | None
) -> dict:
    avg_rows = []
    for p_lbl in period_order:
        cells = [c for c in cohort_series if c["period"] == p_lbl]
        mature = [c for c in cells if not c["censored"] and c["value"] is not None]
        censored_n = sum(1 for c in cells if c["censored"])
        if mature:
            tot_retained = sum(c["retained_n"] for c in mature)
            tot_base = sum(c["n"] for c in mature)
            w_avg = (tot_retained / tot_base) if tot_base > 0 else 0.0
            u_avg = sc.mean([float(c["value"]) for c in mature])
            avg_rows.append(
                {
                    "label": p_lbl,
                    "value": sc.r6(w_avg),
                    "weighted_avg": sc.r6(w_avg),
                    "unweighted_avg": sc.r6(u_avg),
                    "mature_cohort_count": len(mature),
                    "censored_cohort_count": censored_n,
                    "mature_base_n": tot_base,
                }
            )
        else:
            avg_rows.append(
                {
                    "label": p_lbl,
                    "value": None,
                    "weighted_avg": None,
                    "unweighted_avg": None,
                    "mature_cohort_count": 0,
                    "censored_cohort_count": censored_n,
                    "mature_base_n": 0,
                }
            )
    if not avg_rows:
        return {}
    return {
        "cohort-complete-period-avg-series": {
            "contract_id": cid,
            "kind": "series",
            "value": avg_rows,
            "computation_trace": (
                f"complete-cohort period averages excluding right-censored cells "
                f"(cutoff_date={cutoff_str or 'none'})"
            ),
        }
    }


def _compute_wide_cohort(
    rows: list[dict],
    cohort_col: str,
    ret_cols: list[str],
    cutoff: dt.date | None,
    period: str,
    cid: str,
) -> dict:
    cohorts: dict[str, list[dict]] = {}
    for r in rows:
        cval = r.get(cohort_col)
        if cval is None or str(cval).strip() == "":
            continue
        cohorts.setdefault(str(cval).strip(), []).append(r)

    if not cohorts:
        raise SystemExit(f"No valid cohort values found in column {cohort_col!r}")

    cohort_series = []
    censored_count = 0
    for cohort_name in sorted(cohorts.keys()):
        c_rows = cohorts[cohort_name]
        n_c = len(c_rows)
        for rc in ret_cols:
            valid = [sc.to_finite(r.get(rc), allow_bool=True) for r in c_rows]
            valid_nums = [v for v in valid if v is not None]
            retained_n = sum(1 for v in valid_nums if v > 0.0)
            obs_rate = (retained_n / len(valid_nums)) if valid_nums else 0.0

            is_censored = False
            if cutoff is not None:
                mature = _wide_cell_is_mature(cohort_name, rc, cutoff, period)
                if mature is False:
                    is_censored = True
                    censored_count += 1

            cohort_series.append(
                {
                    "label": f"{cohort_name} | {rc}",
                    "cohort": cohort_name,
                    "period": rc,
                    "n": len(valid_nums),
                    "cohort_size": n_c,
                    "retained_n": retained_n,
                    "censored": is_censored,
                    "value": None if is_censored else sc.r6(obs_rate),
                    "observed_rate_censored": sc.r6(obs_rate) if is_censored else None,
                }
            )

    res: dict = {
        "cohort-mode": {"contract_id": cid, "kind": "scalar", "value": "wide-table"},
        "cohort-censored-cell-count": {"contract_id": cid, "kind": "scalar", "value": censored_count},
        "cohort-retention-series": {
            "contract_id": cid,
            "kind": "series",
            "value": cohort_series,
        },
    }
    if cutoff is not None:
        res["cohort-cutoff-date"] = {"contract_id": cid, "kind": "scalar", "value": cutoff.isoformat()}
    res.update(
        _build_complete_period_averages(
            cohort_series, ret_cols, cid, cutoff.isoformat() if cutoff else None
        )
    )
    return res


def _date_to_bucket(d: dt.date, period: str) -> tuple[str, int, dt.date]:
    """Return (cohort_label, ordinal_index, period_start_date)."""
    if period == "day":
        return d.isoformat(), d.toordinal(), d
    if period == "week":
        mon = d - dt.timedelta(days=d.weekday())
        iso_y, iso_w, _ = d.isocalendar()
        return f"{iso_y}-W{iso_w:02d}", mon.toordinal() // 7, mon
    return f"{d.year:04d}-{d.month:02d}", d.year * 12 + (d.month - 1), dt.date(d.year, d.month, 1)


def _event_period_end(cohort_start: dt.date, offset: int, period: str) -> dt.date:
    if period == "day":
        return cohort_start + dt.timedelta(days=offset)
    if period == "week":
        return cohort_start + dt.timedelta(days=7 * (offset + 1) - 1)
    ty, tm = _add_months(cohort_start.year, cohort_start.month, offset)
    return _month_end(ty, tm)


def _compute_event_log_cohort(
    rows: list[dict],
    entity_col: str,
    time_col: str,
    period: str,
    cutoff: dt.date | None,
    max_periods: int | None,
    cid: str,
) -> dict:
    parsed_events: list[tuple[str, dt.date]] = []
    for r in rows:
        ent = r.get(entity_col)
        if ent is None or str(ent).strip() == "":
            continue
        parsed_d = _parse_date_with_granularity(r.get(time_col))
        if parsed_d is None:
            continue
        parsed_events.append((str(ent).strip(), parsed_d[0]))

    if not parsed_events:
        raise SystemExit(
            f"No valid (entity, date) events found in columns {entity_col!r} and {time_col!r}"
        )

    inferred_cutoff = cutoff is None
    eff_cutoff = cutoff if cutoff is not None else max(d for _, d in parsed_events)

    excluded_after_cutoff = 0
    entity_dates: dict[str, list[dt.date]] = {}
    for ent, d in parsed_events:
        if d > eff_cutoff:
            excluded_after_cutoff += 1
            continue
        entity_dates.setdefault(ent, []).append(d)

    if not entity_dates:
        raise SystemExit(f"No events on or before cutoff date {eff_cutoff.isoformat()}")

    cohort_entities: dict[str, set[str]] = {}
    cohort_meta: dict[str, tuple[int, dt.date]] = {}
    cohort_activity: dict[str, dict[int, set[str]]] = {}

    for ent, dates in entity_dates.items():
        first_d = min(dates)
        c_lbl, c_idx, c_start = _date_to_bucket(first_d, period)
        cohort_entities.setdefault(c_lbl, set()).add(ent)
        cohort_meta[c_lbl] = (c_idx, c_start)
        act_map = cohort_activity.setdefault(c_lbl, {})
        for d in dates:
            _, ev_idx, _ = _date_to_bucket(d, period)
            offset = ev_idx - c_idx
            if offset >= 0:
                act_map.setdefault(offset, set()).add(ent)

    min_c_idx = min(meta[0] for meta in cohort_meta.values())
    _, cutoff_idx, _ = _date_to_bucket(eff_cutoff, period)
    max_possible_k = max(0, cutoff_idx - min_c_idx)
    max_k = min(max_possible_k, max_periods) if max_periods is not None else max_possible_k

    prefix = {"day": "D", "week": "W", "month": "M"}[period]
    period_labels = [f"{prefix}{k}" for k in range(max_k + 1)]
    sorted_cohorts = sorted(cohort_entities.keys(), key=lambda c: cohort_meta[c][0])

    cohort_series = []
    censored_count = 0
    for c_lbl in sorted_cohorts:
        c_size = len(cohort_entities[c_lbl])
        _, c_start = cohort_meta[c_lbl]
        act_map = cohort_activity[c_lbl]
        for k in range(max_k + 1):
            p_lbl = f"{prefix}{k}"
            retained_n = len(act_map.get(k, set()))
            obs_rate = retained_n / c_size if c_size > 0 else 0.0
            p_end = _event_period_end(c_start, k, period)
            is_censored = p_end > eff_cutoff
            if is_censored:
                censored_count += 1
            cohort_series.append(
                {
                    "label": f"{c_lbl} | {p_lbl}",
                    "cohort": c_lbl,
                    "period": p_lbl,
                    "period_offset": k,
                    "n": c_size,
                    "cohort_size": c_size,
                    "retained_n": retained_n,
                    "censored": is_censored,
                    "value": None if is_censored else sc.r6(obs_rate),
                    "observed_rate_censored": sc.r6(obs_rate) if is_censored else None,
                }
            )

    trace = (
        f"event-log cohort (entity={entity_col}, time={time_col}, period={period}, "
        f"cutoff={eff_cutoff.isoformat()}{' [inferred]' if inferred_cutoff else ''}, "
        f"excluded_post_cutoff_events={excluded_after_cutoff}, censored_cells={censored_count})"
    )
    res: dict = {
        "cohort-mode": {"contract_id": cid, "kind": "scalar", "value": f"event-log:{period}"},
        "cohort-cutoff-date": {"contract_id": cid, "kind": "scalar", "value": eff_cutoff.isoformat()},
        "cohort-entity-count": {"contract_id": cid, "kind": "scalar", "value": len(entity_dates)},
        "cohort-censored-cell-count": {"contract_id": cid, "kind": "scalar", "value": censored_count},
        "cohort-retention-series": {
            "contract_id": cid,
            "kind": "series",
            "value": cohort_series,
            "computation_trace": trace,
        },
    }
    res.update(_build_complete_period_averages(cohort_series, period_labels, cid, eff_cutoff.isoformat()))
    return res


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Funnel conversion (missing-as-unreached & monotonicity guard) and cohort retention (wide or event-log with right-censoring)"
    )
    parser.add_argument("--run-dir", default=os.environ.get("QUANTI_RUN_DIR", "."))
    parser.add_argument("--out", default=os.environ.get("QUANTI_OUT", "analysis-results.json"))
    parser.add_argument("--table", default=None)
    parser.add_argument(
        "--stages",
        default=None,
        help="Comma-separated numeric stage columns in funnel order (missing defaults to unreached 0)",
    )
    parser.add_argument(
        "--strict-aligned",
        action="store_true",
        help="Opt into legacy listwise deletion dropping rows with any missing funnel stage",
    )
    parser.add_argument("--cohort", default=None, help="Wide-table cohort grouping column")
    parser.add_argument(
        "--retention-cols",
        default=None,
        help="Comma-separated binary retention columns for wide-table cohort mode",
    )
    parser.add_argument("--entity-col", default=None, help="Entity ID column for raw event-log cohort mode")
    parser.add_argument(
        "--event-time-col",
        default=None,
        help="Event date/timestamp column for raw event-log cohort mode",
    )
    parser.add_argument(
        "--period",
        choices=("day", "week", "month"),
        default="month",
        help="Cohort period granularity for event-log mode or wide fallback (default: month)",
    )
    parser.add_argument(
        "--cutoff-date",
        default=None,
        help="Observation cutoff date (YYYY-MM-DD or YYYY-MM) for right-censoring maturity mask",
    )
    parser.add_argument(
        "--max-periods",
        type=int,
        default=None,
        help="Optional max period offset in event-log cohort mode",
    )
    parser.add_argument("--contract-id", default="funnel-cohort")
    parser.add_argument("--include-duplicates", action="store_true")
    args = parser.parse_args()

    has_funnel = bool(args.stages)
    has_wide_cohort = bool(args.cohort and args.retention_cols)
    has_event_cohort = bool(args.entity_col and args.event_time_col)

    if bool(args.cohort) != bool(args.retention_cols):
        raise SystemExit("--cohort and --retention-cols must be provided together")
    if bool(args.entity_col) != bool(args.event_time_col):
        raise SystemExit("--entity-col and --event-time-col must be provided together")
    if not (has_funnel or has_wide_cohort or has_event_cohort):
        raise SystemExit(
            "Provide --stages, wide cohort (--cohort + --retention-cols), or event-log cohort (--entity-col + --event-time-col)"
        )

    cutoff = _parse_cutoff_date(args.cutoff_date)
    solver_engine = sc.detect_solver_engine()
    rows = sc.load_table_rows(args.run_dir, args.table, args.include_duplicates)
    cid = args.contract_id
    results: dict = {}

    if has_funnel:
        stages = [s.strip() for s in args.stages.split(",") if s.strip()]
        if len(stages) < 2:
            raise SystemExit("--stages requires at least 2 ordered stage columns")
        results.update(_compute_funnel(rows, stages, args.strict_aligned, cid))

    if has_event_cohort:
        results.update(
            _compute_event_log_cohort(
                rows, args.entity_col, args.event_time_col, args.period, cutoff, args.max_periods, cid
            )
        )
    elif has_wide_cohort:
        ret_cols = [c.strip() for c in args.retention_cols.split(",") if c.strip()]
        if not ret_cols:
            raise SystemExit("--retention-cols requires at least 1 retention column")
        results.update(_compute_wide_cohort(rows, args.cohort, ret_cols, cutoff, args.period, cid))

    sc.write_results_json(
        args.out,
        results,
        transformation_version="template-funnel-cohort-v2",
        solver_engine=solver_engine,
    )


if __name__ == "__main__":
    main()
