#!/usr/bin/env python3
"""Shared zero-dependency helpers for planners-quanti-box Python stats templates.

Includes table loading, quantiles, summary statistics, constant-column detection,
and exact pure-Python Student-t CDF / two-sided p-value via Lentz continued fraction
for the regularized incomplete beta function I_x(a, b) (< 1e-10 vs scipy.stats.t).
"""

import json
import math
import os
import sys


def load_table_rows(run_dir, table_id=None, include_duplicates=False):
    manifest_path = os.path.join(run_dir, "dataset-manifest.json")
    analysis_path = os.path.join(run_dir, "analysis-dataset.jsonl")
    data_path = analysis_path if os.path.isfile(analysis_path) else os.path.join(run_dir, "normalized-dataset.jsonl")
    target_id = str(table_id).strip() if table_id is not None else ""
    if os.path.isfile(manifest_path):
        with open(manifest_path, encoding="utf-8") as mfh:
            manifest = json.load(mfh)
        tables = manifest.get("tables") or []
        if target_id:
            chosen = next((t for t in tables if t.get("table_id") == target_id), None)
            if chosen is None:
                avail = ", ".join(str(t.get("table_id", "")) for t in tables if t.get("table_id")) or "(none)"
                sys.stderr.write(
                    f'Error: unknown --table "{target_id}" (not found in dataset-manifest.json; available tables: {avail})\n'
                )
                raise SystemExit(2)
            data_path = os.path.join(run_dir, chosen["path"])
        elif tables:
            data_path = os.path.join(run_dir, tables[0]["path"])
    elif target_id:
        sys.stderr.write(
            f'Error: --table "{target_id}" specified, but dataset-manifest.json was not found in {run_dir}\n'
        )
        raise SystemExit(2)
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


def mean(vals):
    return sum(vals) / len(vals)


def median(vals):
    return quantile(sorted(vals), 0.5)


def sample_var(vals):
    if len(vals) < 2:
        return 0.0
    m = mean(vals)
    return sum((v - m) ** 2 for v in vals) / (len(vals) - 1)


def safe_round(v, digits=6):
    return round(float(v), digits)


def r6(v):
    return round(float(v), 6)


def is_constant_column(vals, tol=1e-12):
    if not vals:
        return True
    lo = min(vals)
    hi = max(vals)
    scale = max(abs(lo), abs(hi), 1.0)
    return (hi - lo) <= tol * scale


def normal_two_sided_p(z):
    return math.erfc(abs(z) / math.sqrt(2.0))


def _betacf(a, b, x, max_iter=200, eps=3e-15):
    """Modified Lentz continued fraction for the incomplete beta function."""
    fpmin = 1e-300
    qab = a + b
    qap = a + 1.0
    qam = a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < fpmin:
        d = fpmin
    d = 1.0 / d
    h = d
    for m in range(1, max_iter + 1):
        m2 = 2 * m
        # Even step
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        h *= d * c
        # Odd step
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < eps:
            break
    return h


def regularized_incomplete_beta(a, b, x):
    """Regularized incomplete beta function I_x(a, b) for 0 <= x <= 1, a > 0, b > 0."""
    if a <= 0.0 or b <= 0.0:
        raise ValueError("Beta parameters a and b must be positive.")
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    log_bt = (
        math.lgamma(a + b)
        - math.lgamma(a)
        - math.lgamma(b)
        + a * math.log(x)
        + b * math.log1p(-x)
    )
    bt = math.exp(log_bt) if log_bt > -745.0 else 0.0
    if x < (a + 1.0) / (a + b + 2.0):
        val = bt * _betacf(a, b, x) / a
    else:
        val = 1.0 - bt * _betacf(b, a, 1.0 - x) / b
    return min(1.0, max(0.0, val))


def student_t_two_sided_p(t_stat, df):
    """Exact two-sided Student-t p-value P(|T| >= |t|) = I_{df/(df+t^2)}(df/2, 1/2)."""
    if math.isnan(t_stat) or math.isnan(df):
        return math.nan
    if df <= 0.0:
        raise ValueError("Degrees of freedom df must be positive.")
    if math.isinf(t_stat):
        return 0.0 if (math.isfinite(df) and df > 0.0) else math.nan
    if t_stat == 0.0:
        return 1.0
    if df > 1e8:
        return normal_two_sided_p(t_stat)
    t2 = float(t_stat) * float(t_stat)
    x = float(df) / (float(df) + t2)
    return regularized_incomplete_beta(0.5 * float(df), 0.5, x)


def student_t_cdf(t_val, df):
    """Exact Student-t cumulative distribution function P(T <= t)."""
    if math.isnan(t_val) or math.isnan(df):
        return math.nan
    if df <= 0.0:
        raise ValueError("Degrees of freedom df must be positive.")
    if t_val == 0.0:
        return 0.5
    p_two = student_t_two_sided_p(t_val, df)
    if math.isnan(p_two):
        return math.nan
    return 1.0 - 0.5 * p_two if t_val > 0.0 else 0.5 * p_two


def welch_satterthwaite_df(va, na, vb, nb):
    """Welch-Satterthwaite effective degrees of freedom for unequal-variance two-sample t-test."""
    ua = va / na
    ub = vb / nb
    denom = (ua * ua) / (na - 1) + (ub * ub) / (nb - 1)
    if denom <= 0.0:
        return float(na + nb - 2)
    return ((ua + ub) ** 2) / denom
