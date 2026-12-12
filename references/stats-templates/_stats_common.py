#!/usr/bin/env python3
"""Shared deterministic statistical computing base for planners-quanti-box operators.

Design invariants:
- Zero mandatory external dependencies: every distribution tail, rank test, multiple-testing
  correction, and Householder QR regression solver has a mathematically exact pure-Python
  implementation verified against analytical ground truth.
- Runtime library probe: detects optional local scipy/numpy and records `solver_engine`
  metadata into `computation_trace`. Set `QUANTI_FORCE_PURE_PYTHON=1` to deterministically
  exercise the pure-Python exact solvers even when scipy/numpy are installed.
- Strict finiteness & canonical sample discipline: defaults to filtering
  `canonical_sample != False` and rejects non-finite outputs before emitting JSON.
"""

from __future__ import annotations

import itertools
import json
import math
import os
import platform
import random
import sys

# ---------------------------------------------------------------------------
# Runtime solver engine detection
# ---------------------------------------------------------------------------


def is_forced_pure_python() -> bool:
    return os.environ.get("QUANTI_FORCE_PURE_PYTHON", "").strip().lower() in (
        "1",
        "true",
        "yes",
    )


def detect_solver_engine(force_pure: bool | None = None) -> dict:
    """Probe local scipy/numpy availability unless pure-Python mode is forced."""
    forced = is_forced_pure_python() if force_pure is None else bool(force_pure)
    py_ver = platform.python_version()
    if forced:
        return {
            "mode": "pure-python",
            "forced_pure_python": True,
            "python_version": py_ver,
            "scipy_version": None,
            "numpy_version": None,
            "engine_label": "pure-python-exact",
        }

    numpy_ver = None
    scipy_ver = None
    try:
        import numpy as _np  # type: ignore

        numpy_ver = getattr(_np, "__version__", "installed")
    except Exception:
        numpy_ver = None

    try:
        import scipy as _sp  # type: ignore
        from scipy import stats as _sp_stats  # type: ignore  # noqa: F401

        scipy_ver = getattr(_sp, "__version__", "installed")
    except Exception:
        scipy_ver = None

    if scipy_ver is not None:
        mode = "scipy"
        label = f"scipy-{scipy_ver}"
    elif numpy_ver is not None:
        mode = "numpy"
        label = f"numpy-{numpy_ver}+pure-python-exact"
    else:
        mode = "pure-python"
        label = "pure-python-exact"

    return {
        "mode": mode,
        "forced_pure_python": False,
        "python_version": py_ver,
        "scipy_version": scipy_ver,
        "numpy_version": numpy_ver,
        "engine_label": label,
    }


def try_import_scipy_stats(force_pure: bool | None = None):
    forced = is_forced_pure_python() if force_pure is None else bool(force_pure)
    if forced:
        return None
    try:
        from scipy import stats as sp_stats  # type: ignore

        return sp_stats
    except Exception:
        return None


def try_import_numpy(force_pure: bool | None = None):
    forced = is_forced_pure_python() if force_pure is None else bool(force_pure)
    if forced:
        return None
    try:
        import numpy as np  # type: ignore

        return np
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Normalized table I/O & contract output helpers
# ---------------------------------------------------------------------------


def load_table_rows(run_dir: str, table_id: str | None = None, include_duplicates: bool = False) -> list[dict]:
    """Load normalized JSONL rows from run_dir, respecting dataset-manifest.json and canonical_sample."""
    manifest_path = os.path.join(run_dir, "dataset-manifest.json")
    analysis_path = os.path.join(run_dir, "analysis-dataset.jsonl")
    data_path = (
        analysis_path
        if os.path.isfile(analysis_path)
        else os.path.join(run_dir, "normalized-dataset.jsonl")
    )
    target_id = str(table_id).strip() if table_id is not None else ""
    if os.path.isfile(manifest_path):
        with open(manifest_path, encoding="utf-8") as mf:
            manifest = json.load(mf)
        tables = manifest.get("tables") or []
        chosen = None
        if target_id:
            chosen = next((t for t in tables if t.get("table_id") == target_id), None)
            if chosen is None:
                avail = ", ".join(str(t.get("table_id", "")) for t in tables if t.get("table_id")) or "(none)"
                sys.stderr.write(
                    f'Error: unknown --table "{target_id}" (not found in dataset-manifest.json; available tables: {avail})\n'
                )
                raise SystemExit(2)
        elif tables:
            chosen = tables[0]
        if chosen and chosen.get("path"):
            data_path = os.path.join(run_dir, chosen["path"])
    elif target_id:
        sys.stderr.write(
            f'Error: --table "{target_id}" specified, but dataset-manifest.json was not found in {run_dir}\n'
        )
        raise SystemExit(2)

    if not os.path.isfile(data_path):
        sys.stderr.write(f"Error: normalized dataset file not found: {data_path}\n")
        raise SystemExit(2)

    rows: list[dict] = []
    with open(data_path, encoding="utf-8") as fh:
        for line in fh:
            if not line.strip():
                continue
            row = json.loads(line)
            if not include_duplicates and row.get("canonical_sample") is False:
                continue
            rows.append(row)
    return rows


def is_finite_number(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def to_finite(v, allow_bool: bool = False) -> float | None:
    if isinstance(v, bool):
        return (1.0 if v else 0.0) if allow_bool else None
    if isinstance(v, (int, float)) and math.isfinite(v):
        return float(v)
    return None


def parse_binary(v, *, strict: bool = False, context: str = "") -> int | None:
    """Parse boolean, 0/1 numeric, or common binary strings into 0/1; return None for blank/missing."""
    if v is None:
        return None
    if isinstance(v, bool):
        return 1 if v else 0
    if isinstance(v, (int, float)) and math.isfinite(v):
        if v == 0 or v == 1:
            return int(v)
        if strict:
            prefix = f"{context} " if context else ""
            raise SystemExit(f"{prefix}requires binary 0/1 or boolean values, found {v!r}")
        return None
    if isinstance(v, str):
        s = v.strip().lower()
        if not s:
            return None
        if s in ("1", "true", "yes"):
            return 1
        if s in ("0", "false", "no"):
            return 0
    if strict:
        prefix = f"{context} " if context else ""
        raise SystemExit(f"{prefix}requires binary 0/1 or boolean values, found {v!r}")
    return None


def safe_round(v: float, digits: int = 6) -> float:
    val = round(float(v), digits)
    return 0.0 if val == 0.0 else val


def r6(v: float) -> float:
    return safe_round(v, 6)


def is_constant_column(vals: list[float], tol: float = 1e-12) -> bool:
    if not vals:
        return True
    lo = min(vals)
    hi = max(vals)
    scale = max(abs(lo), abs(hi), 1.0)
    return (hi - lo) <= tol * scale


def _check_finite_recursive(obj, at: str = "results") -> None:
    if isinstance(obj, bool) or obj is None or isinstance(obj, str):
        return
    if isinstance(obj, (int, float)):
        if not math.isfinite(obj):
            raise SystemExit(f"Non-finite numeric value detected at {at}: {obj!r}")
        return
    if isinstance(obj, list):
        for i, item in enumerate(obj):
            _check_finite_recursive(item, f"{at}[{i}]")
        return
    if isinstance(obj, dict):
        for k, v in obj.items():
            _check_finite_recursive(v, f"{at}.{k}")


def write_results_json(
    out_path: str,
    results: dict,
    transformation_version: str,
    solver_engine: dict | None = None,
    schema_version: str = "3.1",
) -> None:
    """Validate finiteness and write analysis-results/3.1 JSON payload."""
    _check_finite_recursive(results, "results")
    payload: dict = {
        "schema_version": schema_version,
        "input": {"transformation_version": transformation_version},
        "results": results,
    }
    if solver_engine is not None:
        payload["computation_trace"] = {"solver_engine": solver_engine}

    out_dir = os.path.dirname(os.path.abspath(out_path))
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)


# ---------------------------------------------------------------------------
# Basic descriptive statistics (unbiased sample defaults)
# ---------------------------------------------------------------------------


def quantile(sorted_vals: list[float], p: float) -> float | None:
    """Type-7 linear interpolation quantile on an already-sorted sequence."""
    if not sorted_vals:
        return None
    if p <= 0.0:
        return float(sorted_vals[0])
    if p >= 1.0:
        return float(sorted_vals[-1])
    idx = (len(sorted_vals) - 1) * p
    lo = math.floor(idx)
    hi = math.ceil(idx)
    if lo == hi:
        return float(sorted_vals[lo])
    return float(sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (idx - lo))


def mean(vals: list[float]) -> float:
    return sum(vals) / len(vals)


def median(vals: list[float]) -> float:
    s = sorted(vals)
    val = quantile(s, 0.5)
    assert val is not None
    return val


def sample_var(vals: list[float], ddof: int = 1) -> float:
    n = len(vals)
    if n <= ddof:
        return 0.0
    m = mean(vals)
    return sum((v - m) ** 2 for v in vals) / (n - ddof)


def sample_std(vals: list[float], ddof: int = 1) -> float:
    return math.sqrt(sample_var(vals, ddof=ddof))


def fisher_pearson_skewness(vals: list[float]) -> float:
    """Adjusted Fisher-Pearson standardized moment coefficient G1 (matches scipy.stats.skew(bias=False))."""
    n = len(vals)
    if n < 3:
        return 0.0
    m = mean(vals)
    s = sample_std(vals, ddof=1)
    if s <= 0.0:
        return 0.0
    m3_scaled = sum(((v - m) / s) ** 3 for v in vals)
    return (n / ((n - 1.0) * (n - 2.0))) * m3_scaled


def symmetric_trimmed_mean(sorted_vals: list[float], trim_pct: float = 0.05) -> float:
    """Symmetric alpha-trimmed mean removing floor(n * trim_pct) values from each tail."""
    n = len(sorted_vals)
    if n == 0:
        return 0.0
    k = int(math.floor(n * trim_pct))
    if 2 * k >= n:
        return mean(sorted_vals)
    sliced = sorted_vals[k : n - k]
    return mean(sliced)


def winsorized_mean(sorted_vals: list[float], trim_pct: float = 0.05) -> float:
    """Symmetric alpha-Winsorized mean clamping floor(n * trim_pct) values at each tail."""
    n = len(sorted_vals)
    if n == 0:
        return 0.0
    k = int(math.floor(n * trim_pct))
    if k == 0 or 2 * k >= n:
        return mean(sorted_vals)
    lo_val = sorted_vals[k]
    hi_val = sorted_vals[n - 1 - k]
    total = k * lo_val + sum(sorted_vals[k : n - k]) + k * hi_val
    return total / n


# ---------------------------------------------------------------------------
# Pure-Python exact special functions & probability distributions
# ---------------------------------------------------------------------------

_FPMIN = 1e-300
_CF_EPS = 3e-15
_CF_MAXIT = 400


def normal_cdf(z: float) -> float:
    return 0.5 * math.erfc(-z / math.sqrt(2.0))


def normal_two_sided_p(z: float) -> float:
    return math.erfc(abs(z) / math.sqrt(2.0))


def normal_ppf(p: float) -> float:
    """Exact inverse standard normal CDF via monotonic bisection (~1e-15 accuracy)."""
    if not (0.0 < p < 1.0):
        raise ValueError(f"normal_ppf requires 0 < p < 1, got {p}")
    if p == 0.5:
        return 0.0
    sign = 1.0 if p > 0.5 else -1.0
    target = p if p > 0.5 else 1.0 - p
    lo, hi = 0.0, 1.0
    while normal_cdf(hi) < target:
        hi *= 2.0
    for _ in range(90):
        mid = 0.5 * (lo + hi)
        if normal_cdf(mid) < target:
            lo = mid
        else:
            hi = mid
    return sign * 0.5 * (lo + hi)


def _betacf(a: float, b: float, x: float) -> float:
    """Modified Lentz's continued fraction for regularized incomplete beta I_x(a, b)."""
    qab = a + b
    qap = a + 1.0
    qam = a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < _FPMIN:
        d = _FPMIN
    d = 1.0 / d
    h = d
    for m in range(1, _CF_MAXIT + 1):
        m2 = 2 * m
        # Even step
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < _FPMIN:
            d = _FPMIN
        c = 1.0 + aa / c
        if abs(c) < _FPMIN:
            c = _FPMIN
        d = 1.0 / d
        h *= d * c
        # Odd step
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < _FPMIN:
            d = _FPMIN
        c = 1.0 + aa / c
        if abs(c) < _FPMIN:
            c = _FPMIN
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < _CF_EPS:
            break
    return h


def betainc(a: float, b: float, x: float) -> float:
    """Regularized incomplete beta function I_x(a, b) with symmetry transformation."""
    if a <= 0.0 or b <= 0.0:
        raise ValueError(f"betainc requires a > 0, b > 0; got a={a}, b={b}")
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    log_bt = (
        math.lgamma(a + b)
        - math.lgamma(a)
        - math.lgamma(b)
        + a * math.log(x)
        + b * math.log(1.0 - x)
    )
    bt = math.exp(log_bt) if log_bt > -745.0 else 0.0
    if x < (a + 1.0) / (a + b + 2.0):
        val = bt * _betacf(a, b, x) / a
    else:
        val = 1.0 - bt * _betacf(b, a, 1.0 - x) / b
    return min(1.0, max(0.0, val))


regularized_incomplete_beta = betainc


def t_two_sided_p(t_stat: float, df: float) -> float:
    """Exact two-sided Student's t distribution p-value via regularized incomplete beta."""
    if math.isnan(t_stat) or math.isnan(df):
        return math.nan
    if df <= 0.0:
        raise ValueError(f"df must be positive, got {df}")
    if math.isinf(t_stat):
        return 0.0 if (math.isfinite(df) and df > 0.0) else math.nan
    if math.isinf(df):
        return normal_two_sided_p(t_stat)
    at = abs(float(t_stat))
    if at == 0.0:
        return 1.0
    if df > 1e8:
        return normal_two_sided_p(at)
    x = df / (df + at * at)
    return betainc(0.5 * df, 0.5, x)


student_t_two_sided_p = t_two_sided_p


def student_t_cdf(t_val: float, df: float) -> float:
    """Exact Student-t cumulative distribution function P(T <= t)."""
    if math.isnan(t_val) or math.isnan(df):
        return math.nan
    if df <= 0.0:
        raise ValueError(f"df must be positive, got {df}")
    if math.isinf(t_val):
        if not math.isfinite(df):
            return math.nan
        return 1.0 if t_val > 0.0 else 0.0
    if t_val == 0.0:
        return 0.5
    p_two = t_two_sided_p(t_val, df)
    if math.isnan(p_two):
        return math.nan
    return 1.0 - 0.5 * p_two if t_val > 0.0 else 0.5 * p_two


def welch_satterthwaite_df(va: float, na: int, vb: float, nb: int) -> float:
    """Welch-Satterthwaite effective degrees of freedom for unequal-variance two-sample t-test."""
    ua = va / na
    ub = vb / nb
    denom = (ua * ua) / (na - 1.0) + (ub * ub) / (nb - 1.0)
    if denom <= 0.0:
        return float(na + nb - 2)
    return ((ua + ub) ** 2) / denom


def t_crit_two_sided(df: float, alpha: float = 0.05) -> float:
    """Exact two-sided Student's t critical value t_{1 - alpha/2, df} via bisection."""
    if not (0.0 < alpha < 1.0):
        raise ValueError(f"alpha must be in (0, 1), got {alpha}")
    if df > 1e8:
        return normal_ppf(1.0 - alpha / 2.0)
    lo, hi = 0.0, 2.0
    while t_two_sided_p(hi, df) > alpha:
        hi *= 2.0
    for _ in range(90):
        mid = 0.5 * (lo + hi)
        if t_two_sided_p(mid, df) > alpha:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def f_sf(f_stat: float, df1: float, df2: float) -> float:
    """Exact F-distribution upper tail probability P(F >= f_stat) via betainc."""
    if df1 <= 0.0 or df2 <= 0.0:
        raise ValueError(f"df1 and df2 must be positive, got {df1}, {df2}")
    if f_stat <= 0.0:
        return 1.0
    if not math.isfinite(f_stat):
        return 0.0
    x = df2 / (df2 + df1 * f_stat)
    return betainc(0.5 * df2, 0.5 * df1, x)


def gammaincc(a: float, x: float) -> float:
    """Regularized upper incomplete gamma function Q(a, x) = Gamma(a, x) / Gamma(a)."""
    if a <= 0.0:
        raise ValueError(f"gammaincc requires a > 0, got {a}")
    if x <= 0.0:
        return 1.0
    if not math.isfinite(x):
        return 0.0
    gln = math.lgamma(a)
    if x < a + 1.0:
        # Series representation for lower P(a, x), then Q = 1 - P
        ap = a
        term = 1.0 / a
        total = term
        for _ in range(1, _CF_MAXIT + 1):
            ap += 1.0
            term *= x / ap
            total += term
            if abs(term) < abs(total) * _CF_EPS:
                break
        log_pref = -x + a * math.log(x) - gln
        p_val = total * (math.exp(log_pref) if log_pref > -745.0 else 0.0)
        return min(1.0, max(0.0, 1.0 - p_val))
    else:
        # Modified Lentz continued fraction for upper Q(a, x)
        b = x + 1.0 - a
        c = 1.0 / _FPMIN
        d = 1.0 / b if abs(b) >= _FPMIN else 1.0 / _FPMIN
        h = d
        for i in range(1, _CF_MAXIT + 1):
            an = -i * (i - a)
            b += 2.0
            d = an * d + b
            if abs(d) < _FPMIN:
                d = _FPMIN
            c = b + an / c
            if abs(c) < _FPMIN:
                c = _FPMIN
            d = 1.0 / d
            delta = d * c
            h *= delta
            if abs(delta - 1.0) < _CF_EPS:
                break
        log_pref = -x + a * math.log(x) - gln
        q_val = (math.exp(log_pref) if log_pref > -745.0 else 0.0) * h
        return min(1.0, max(0.0, q_val))


def chi2_sf(x: float, df: float) -> float:
    """Exact Chi-square upper-tail survival function P(Chi2_df >= x)."""
    if df <= 0.0:
        raise ValueError(f"chi2_sf requires df > 0, got {df}")
    if x <= 0.0:
        return 1.0
    return gammaincc(0.5 * df, 0.5 * x)


# ---------------------------------------------------------------------------
# Ranking, hypothesis tests, effect sizes, CIs & multiple testing corrections
# ---------------------------------------------------------------------------


def rank_data(vals: list[float]) -> tuple[list[float], list[int]]:
    """Assign 1-based average ranks in O(N log N) and return (ranks, tie_group_sizes)."""
    n = len(vals)
    indexed = sorted(range(n), key=lambda i: vals[i])
    ranks = [0.0] * n
    tie_sizes: list[int] = []
    i = 0
    while i < n:
        j = i + 1
        vi = vals[indexed[i]]
        while j < n and vals[indexed[j]] == vi:
            j += 1
        avg_rank = 0.5 * (i + 1 + j)
        for k in range(i, j):
            ranks[indexed[k]] = avg_rank
        if j - i > 1:
            tie_sizes.append(j - i)
        i = j
    return ranks, tie_sizes


def welch_test(a: list[float], b: list[float], alpha: float = 0.05, force_pure: bool | None = None) -> dict:
    """Exact Welch-Satterthwaite two-sample t-test with exact t-distribution p-value and CI."""
    na, nb = len(a), len(b)
    if na < 2 or nb < 2:
        raise ValueError(f"welch_test requires >= 2 observations per group, got {na} and {nb}")
    ma, mb = mean(a), mean(b)
    va, vb = sample_var(a, ddof=1), sample_var(b, ddof=1)
    diff = ma - mb
    va_n = va / na
    vb_n = vb / nb
    se2 = va_n + vb_n

    if se2 <= 0.0:
        df = float(na + nb - 2)
        if diff == 0.0:
            return {
                "t_stat": 0.0,
                "df": df,
                "p_value": 1.0,
                "se": 0.0,
                "mean_diff": 0.0,
                "ci_low": 0.0,
                "ci_high": 0.0,
                "engine": "degenerate-zero-variance",
            }
        raise ValueError(
            "Both groups have zero variance with distinct means; Welch t-statistic is undefined (infinite)."
        )

    se = math.sqrt(se2)
    t_stat = diff / se
    denom = (va_n * va_n) / (na - 1.0) + (vb_n * vb_n) / (nb - 1.0)
    df = (se2 * se2) / denom if denom > 0.0 else float(na + nb - 2)

    sp_stats = try_import_scipy_stats(force_pure=force_pure)
    if sp_stats is not None:
        res = sp_stats.ttest_ind(a, b, equal_var=False)
        t_val = float(res.statistic)
        p_val = float(res.pvalue)
        df_val = float(getattr(res, "df", df))
        t_crit = float(sp_stats.t.ppf(1.0 - alpha / 2.0, df_val))
        engine = "scipy.stats.ttest_ind"
    else:
        t_val = t_stat
        df_val = df
        p_val = t_two_sided_p(t_val, df_val)
        t_crit = t_crit_two_sided(df_val, alpha=alpha)
        engine = "pure-python-welch-satterthwaite-betainc"

    return {
        "t_stat": t_val,
        "df": df_val,
        "p_value": p_val,
        "se": se,
        "mean_diff": diff,
        "ci_low": diff - t_crit * se,
        "ci_high": diff + t_crit * se,
        "engine": engine,
    }


def _mann_whitney_exact_two_sided_p(na: int, nb: int, u_a: int) -> float:
    """Exact Mann-Whitney two-sided p-value for small untied samples via subset-rank DP."""
    n_tot = na + nb
    max_u = na * nb
    u_min = min(u_a, max_u - u_a)
    # Subset of size na from {0, 1, ..., n_tot-1} with sum of indices = S => U = S - na*(na-1)/2.
    min_sum = na * (na - 1) // 2
    max_sum = min_sum + max_u
    ways = [[0] * (max_sum + 1) for _ in range(na + 1)]
    ways[0][0] = 1
    for idx in range(n_tot):
        for k in range(min(na, idx + 1), 0, -1):
            w_cur = ways[k]
            w_prev = ways[k - 1]
            for s in range(max_sum, idx - 1, -1):
                w_cur[s] += w_prev[s - idx]
    total = math.comb(n_tot, na)
    tail_sum = sum(ways[na][min_sum + u] for u in range(0, u_min + 1))
    return min(1.0, 2.0 * tail_sum / total)


def mann_whitney_test(a: list[float], b: list[float], force_pure: bool | None = None) -> dict:
    """O(N log N) rank-based Mann-Whitney U test with tie correction and continuity correction."""
    na, nb = len(a), len(b)
    if na < 1 or nb < 1:
        raise ValueError(f"mann_whitney_test requires non-empty groups, got {na} and {nb}")

    sp_stats = try_import_scipy_stats(force_pure=force_pure)
    if sp_stats is not None:
        res = sp_stats.mannwhitneyu(a, b, alternative="two-sided")
        # Determine tie presence cleanly for metadata
        combined = list(a) + list(b)
        has_ties = len(set(combined)) < len(combined)
        return {
            "u_stat": float(res.statistic),
            "p_value": float(res.pvalue),
            "tie_corrected": has_ties,
            "method": "exact" if (not has_ties and na <= 8 and nb <= 8) else "asymptotic-tie-corrected",
            "engine": "scipy.stats.mannwhitneyu",
        }

    combined = list(a) + list(b)
    n_tot = na + nb
    ranks, tie_sizes = rank_data(combined)
    rank_sum_a = sum(ranks[:na])
    u_a = rank_sum_a - na * (na + 1.0) / 2.0
    has_ties = len(tie_sizes) > 0

    if not has_ties and na <= 8 and nb <= 8:
        p_val = _mann_whitney_exact_two_sided_p(na, nb, int(round(u_a)))
        return {
            "u_stat": u_a,
            "p_value": p_val,
            "tie_corrected": False,
            "method": "exact",
            "engine": "pure-python-mann-whitney-exact",
        }

    mu = na * nb / 2.0
    tie_term = sum(t * t * t - t for t in tie_sizes)
    var_u = (na * nb / 12.0) * ((n_tot + 1.0) - tie_term / (n_tot * (n_tot - 1.0))) if n_tot > 1 else 0.0
    if var_u <= 0.0:
        return {
            "u_stat": u_a,
            "p_value": 1.0,
            "tie_corrected": has_ties,
            "method": "asymptotic-tie-corrected",
            "engine": "pure-python-mann-whitney-tie-corrected",
        }
    sigma = math.sqrt(var_u)
    diff = abs(u_a - mu)
    # Continuity correction matching scipy default use_continuity=True
    z = max(0.0, diff - 0.5) / sigma
    p_val = normal_two_sided_p(z)
    return {
        "u_stat": u_a,
        "p_value": p_val,
        "tie_corrected": has_ties,
        "method": "asymptotic-tie-corrected",
        "engine": "pure-python-mann-whitney-tie-corrected",
    }


def kruskal_wallis_test(groups: list[list[float]], force_pure: bool | None = None) -> dict:
    """Kruskal-Wallis H test across k >= 2 groups with exact tie correction and chi2 survival."""
    non_empty = [g for g in groups if len(g) > 0]
    k = len(non_empty)
    if k < 2:
        raise ValueError("kruskal_wallis_test requires at least 2 non-empty groups")
    df = k - 1

    # Check all values identical first (scipy raises ValueError on identical numbers!)
    combined = [v for g in non_empty for v in g]
    if len(set(combined)) <= 1:
        return {
            "h_stat": 0.0,
            "df": df,
            "p_value": 1.0,
            "engine": "degenerate-all-equal",
        }

    sp_stats = try_import_scipy_stats(force_pure=force_pure)
    if sp_stats is not None:
        res = sp_stats.kruskal(*non_empty)
        return {
            "h_stat": float(res.statistic),
            "df": df,
            "p_value": float(res.pvalue),
            "engine": "scipy.stats.kruskal",
        }

    n_tot = len(combined)
    ranks, tie_sizes = rank_data(combined)
    h_sum = 0.0
    offset = 0
    for g in non_empty:
        ng = len(g)
        rg = sum(ranks[offset : offset + ng])
        h_sum += (rg * rg) / ng
        offset += ng
    h_raw = (12.0 / (n_tot * (n_tot + 1.0))) * h_sum - 3.0 * (n_tot + 1.0)
    tie_term = sum(t * t * t - t for t in tie_sizes)
    denom_c = 1.0 - tie_term / (n_tot * n_tot * n_tot - n_tot) if n_tot > 1 else 1.0
    if denom_c <= 0.0:
        return {
            "h_stat": 0.0,
            "df": df,
            "p_value": 1.0,
            "engine": "pure-python-kruskal-wallis-chi2",
        }
    h_stat = max(0.0, h_raw / denom_c)
    p_val = chi2_sf(h_stat, float(df))
    return {
        "h_stat": h_stat,
        "df": df,
        "p_value": p_val,
        "engine": "pure-python-kruskal-wallis-chi2",
    }


def hedges_g(a: list[float], b: list[float]) -> float:
    """Hedges' g bias-corrected standardized mean difference."""
    na, nb = len(a), len(b)
    if na < 2 or nb < 2:
        return 0.0
    df = na + nb - 2
    va, vb = sample_var(a, ddof=1), sample_var(b, ddof=1)
    sp2 = ((na - 1.0) * va + (nb - 1.0) * vb) / df
    if sp2 <= 0.0:
        return 0.0
    d = (mean(a) - mean(b)) / math.sqrt(sp2)
    # Exact Hedges (1981) correction factor J(df) = Gamma(df/2) / (sqrt(df/2) * Gamma((df-1)/2))
    j = math.exp(math.lgamma(0.5 * df) - 0.5 * math.log(0.5 * df) - math.lgamma(0.5 * (df - 1.0))) if df >= 2 else 1.0
    return d * j


def cliffs_delta(a: list[float], b: list[float]) -> float:
    """Exact Cliff's delta in O(N log N) via rank identity: delta = 2*U_a/(na*nb) - 1."""
    na, nb = len(a), len(b)
    if na == 0 or nb == 0:
        return 0.0
    ranks, _ = rank_data(list(a) + list(b))
    rank_sum_a = sum(ranks[:na])
    u_a = rank_sum_a - na * (na + 1.0) / 2.0
    delta = (2.0 * u_a) / (na * nb) - 1.0
    return max(-1.0, min(1.0, delta))


def wilson_ci_effective(p_hat: float, n_eff: float, alpha: float = 0.05) -> tuple[float, float, float]:
    """Wilson score confidence interval for a weighted/effective-base proportion p_hat with n_eff > 0."""
    if n_eff <= 0.0 or not math.isfinite(n_eff):
        raise ValueError(f"wilson_ci_effective requires finite n_eff > 0, got {n_eff}")
    if p_hat < 0.0 or p_hat > 1.0 or not math.isfinite(p_hat):
        raise ValueError(f"wilson_ci_effective requires p_hat in [0, 1], got {p_hat}")
    z = normal_ppf(1.0 - alpha / 2.0)
    z2 = z * z
    denom = 1.0 + z2 / n_eff
    center = (p_hat + z2 / (2.0 * n_eff)) / denom
    margin = (z / denom) * math.sqrt((p_hat * (1.0 - p_hat)) / n_eff + z2 / (4.0 * n_eff * n_eff))
    return p_hat, max(0.0, center - margin), min(1.0, center + margin)


def wilson_ci(k: int, n: int, alpha: float = 0.05) -> tuple[float, float, float]:
    """Wilson score confidence interval for binomial proportion k / n."""
    if n <= 0:
        raise ValueError(f"wilson_ci requires n > 0, got {n}")
    if k < 0 or k > n:
        raise ValueError(f"wilson_ci requires 0 <= k <= n, got k={k}, n={n}")
    return wilson_ci_effective(k / n, float(n), alpha=alpha)


def fisher_exact_2x2(k1: int, n1: int, k2: int, n2: int, force_pure: bool | None = None) -> tuple[float, str]:
    """Exact two-sided Fisher's test p-value for 2x2 table [[k1, n1-k1], [k2, n2-k2]]."""
    sp_stats = try_import_scipy_stats(force_pure=force_pure)
    if sp_stats is not None:
        _, p_val = sp_stats.fisher_exact([[k1, n1 - k1], [k2, n2 - k2]], alternative="two-sided")
        return float(p_val), "scipy.stats.fisher_exact"

    total_k = k1 + k2
    total_n = n1 + n2

    def log_comb(nn: int, rr: int) -> float:
        return math.lgamma(nn + 1) - math.lgamma(rr + 1) - math.lgamma(nn - rr + 1)

    log_denom = log_comb(total_n, total_k)
    lo = max(0, total_k - n2)
    hi = min(n1, total_k)

    def pmf(x: int) -> float:
        return math.exp(log_comb(n1, x) + log_comb(n2, total_k - x) - log_denom)

    p_obs = pmf(k1)
    eps = 1e-12 * max(1.0, p_obs)
    p_two = sum(pmf(x) for x in range(lo, hi + 1) if pmf(x) <= p_obs + eps)
    return min(1.0, p_two), "pure-python-fisher-exact"


def two_proportion_test(
    k1: int, n1: int, k2: int, n2: int, force_pure: bool | None = None
) -> dict:
    """Two-proportion pooled z-test plus exact Fisher's 2x2 test."""
    p1 = k1 / n1
    p2 = k2 / n2
    diff = p1 - p2
    p_pool = (k1 + k2) / (n1 + n2)
    se_pool = math.sqrt(max(0.0, p_pool * (1.0 - p_pool) * (1.0 / n1 + 1.0 / n2)))
    if se_pool > 0.0:
        z_stat = diff / se_pool
        z_p = normal_two_sided_p(z_stat)
    else:
        z_stat = 0.0
        z_p = 1.0

    if min(n1, n2) <= 5000:
        fisher_p, fisher_engine = fisher_exact_2x2(k1, n1, k2, n2, force_pure=force_pure)
    else:
        fisher_p, fisher_engine = z_p, "z-approx-large-n"

    return {
        "p1": p1,
        "p2": p2,
        "diff": diff,
        "z_stat": z_stat,
        "z_p_value": z_p,
        "fisher_p_value": fisher_p,
        "engine": fisher_engine,
    }


def bh_fdr(pvals: list[float]) -> list[float]:
    """Benjamini-Hochberg FDR adjusted p-values (q-values)."""
    m = len(pvals)
    if m == 0:
        return []
    order = sorted(range(m), key=lambda i: pvals[i])
    adj = [0.0] * m
    running_min = 1.0
    for rank_rev in range(m - 1, -1, -1):
        idx = order[rank_rev]
        raw_q = pvals[idx] * m / (rank_rev + 1.0)
        running_min = min(running_min, raw_q)
        adj[idx] = min(1.0, max(0.0, running_min))
    return adj


def holm_adjust(pvals: list[float]) -> list[float]:
    """Holm-Bonferroni step-down family-wise error adjusted p-values."""
    m = len(pvals)
    if m == 0:
        return []
    order = sorted(range(m), key=lambda i: pvals[i])
    adj = [0.0] * m
    running_max = 0.0
    for rank in range(m):
        idx = order[rank]
        raw_q = pvals[idx] * (m - rank)
        running_max = max(running_max, raw_q)
        adj[idx] = min(1.0, max(0.0, running_max))
    return adj


def chi2_contingency_table(
    observed: list[list[int]], force_pure: bool | None = None
) -> dict:
    """Pearson chi-square contingency test, Cramér's V, expected counts & Haberman standardized Pearson residuals."""
    r_cnt = len(observed)
    if r_cnt < 2:
        raise ValueError(f"Contingency table requires >= 2 rows, got {r_cnt}")
    c_cnt = len(observed[0])
    if c_cnt < 2:
        raise ValueError(f"Contingency table requires >= 2 columns, got {c_cnt}")
    row_sums = [sum(row) for row in observed]
    col_sums = [sum(observed[r][c] for r in range(r_cnt)) for c in range(c_cnt)]
    total = sum(row_sums)
    if total <= 0:
        raise ValueError("Contingency table total count must be > 0")
    if any(rs <= 0 for rs in row_sums) or any(cs <= 0 for cs in col_sums):
        raise ValueError("Contingency table cannot have all-zero rows or columns")

    df = (r_cnt - 1) * (c_cnt - 1)
    expected = [[(row_sums[r] * col_sums[c]) / total for c in range(c_cnt)] for r in range(r_cnt)]

    sp_stats = try_import_scipy_stats(force_pure=force_pure)
    if sp_stats is not None:
        chi2_val, p_val, dof_val, _ = sp_stats.chi2_contingency(observed, correction=False)
        chi2_stat = float(chi2_val)
        p_value = float(p_val)
        df = int(dof_val)
        engine = "scipy.stats.chi2_contingency"
    else:
        chi2_stat = 0.0
        for r in range(r_cnt):
            for c in range(c_cnt):
                e_rc = expected[r][c]
                diff = observed[r][c] - e_rc
                chi2_stat += (diff * diff) / e_rc
        p_value = chi2_sf(chi2_stat, float(df))
        engine = "pure-python-chi2-gammaincc"

    min_dim = min(r_cnt - 1, c_cnt - 1)
    cramers_v = math.sqrt(max(0.0, chi2_stat) / (total * min_dim)) if min_dim > 0 else 0.0

    pearson_res: list[list[float]] = []
    std_res: list[list[float]] = []
    min_exp = float("inf")
    cells_exp_lt5 = 0
    for r in range(r_cnt):
        pr_row: list[float] = []
        sr_row: list[float] = []
        p_r = row_sums[r] / total
        for c in range(c_cnt):
            e_rc = expected[r][c]
            min_exp = min(min_exp, e_rc)
            if e_rc < 5.0:
                cells_exp_lt5 += 1
            p_c = col_sums[c] / total
            diff = observed[r][c] - e_rc
            pr_row.append(diff / math.sqrt(e_rc) if e_rc > 0.0 else 0.0)
            denom_std = e_rc * (1.0 - p_r) * (1.0 - p_c)
            sr_row.append(diff / math.sqrt(denom_std) if denom_std > 0.0 else 0.0)
        pearson_res.append(pr_row)
        std_res.append(sr_row)

    return {
        "n": total,
        "rows": r_cnt,
        "cols": c_cnt,
        "chi2": chi2_stat,
        "df": df,
        "p_value": p_value,
        "cramers_v": cramers_v,
        "expected": expected,
        "pearson_residuals": pearson_res,
        "standardized_residuals": std_res,
        "min_expected": min_exp,
        "cells_expected_lt5": cells_exp_lt5,
        "low_expected_warning": bool(min_exp < 5.0),
        "engine": engine,
    }


# ---------------------------------------------------------------------------
# Centered/Standardized Householder QR decomposition, OLS, HC3, VIF & Shapley
# ---------------------------------------------------------------------------


def householder_qr(mat: list[list[float]]) -> tuple[list[list[float]], list[list[float]]]:
    """Pure-Python reduced Householder QR factorization A = Q R (n x p, n >= p)."""
    n = len(mat)
    if n == 0:
        raise ValueError("Empty matrix for Householder QR")
    p = len(mat[0])
    if n < p:
        raise ValueError(f"Householder QR requires rows >= cols, got {n} x {p}")

    r_work = [list(row) for row in mat]
    reflectors: list[tuple[int, list[float] | None, float]] = []

    for j in range(p):
        x = [r_work[i][j] for i in range(j, n)]
        norm_x = math.hypot(*x)
        if norm_x == 0.0:
            reflectors.append((j, None, 0.0))
            continue
        sign = 1.0 if x[0] >= 0.0 else -1.0
        u0 = x[0] + sign * norm_x
        v = [1.0] + [xi / u0 for xi in x[1:]]
        v_norm2 = sum(vi * vi for vi in v)
        beta_h = 2.0 / v_norm2

        # Apply reflector to columns j..p-1
        for c in range(j, p):
            dot = 0.0
            for k in range(n - j):
                dot += v[k] * r_work[j + k][c]
            scale = beta_h * dot
            for k in range(n - j):
                r_work[j + k][c] -= scale * v[k]

        r_work[j][j] = -sign * norm_x
        for i in range(j + 1, n):
            r_work[i][j] = 0.0
        reflectors.append((j, v, beta_h))

    r_mat = [[r_work[i][c] for c in range(p)] for i in range(p)]

    # Accumulate thin Q (n x p) backwards from I_{n x p}
    q_mat = [[1.0 if i == c else 0.0 for c in range(p)] for i in range(n)]
    for j, v, beta_h in reversed(reflectors):
        if v is None:
            continue
        for c in range(j, p):
            dot = 0.0
            for k in range(n - j):
                dot += v[k] * q_mat[j + k][c]
            scale = beta_h * dot
            for k in range(n - j):
                q_mat[j + k][c] -= scale * v[k]

    return q_mat, r_mat


def back_substitute_upper(r_mat: list[list[float]], rhs: list[float]) -> list[float]:
    p = len(rhs)
    sol = [0.0] * p
    for i in range(p - 1, -1, -1):
        diag = r_mat[i][i]
        if abs(diag) < 1e-14:
            raise ValueError("Rank-deficient upper triangular matrix R; predictors are collinear.")
        s = rhs[i]
        for j in range(i + 1, p):
            s -= r_mat[i][j] * sol[j]
        sol[i] = s / diag
    return sol


def invert_upper_triangular(r_mat: list[list[float]]) -> list[list[float]]:
    p = len(r_mat)
    inv = [[0.0] * p for _ in range(p)]
    for col in range(p):
        e = [1.0 if i == col else 0.0 for i in range(p)]
        x = back_substitute_upper(r_mat, e)
        for i in range(p):
            inv[i][col] = x[i]
    return inv


def qr_ols(
    raw_x_cols: list[list[float]],
    y_vals: list[float],
    col_names: list[str] | None = None,
    alpha: float = 0.05,
    force_pure: bool | None = None,
) -> dict:
    """Numerically stable OLS via centered & standardized Householder QR.

    Computes unstandardized coefficients, classic & HC3 SEs, exact t-stats/p-values/CIs,
    standardized betas, hat diagonal leverages h_ii, Cook's distances, and overall F-test.
    """
    n = len(y_vals)
    k = len(raw_x_cols)
    p = k + 1
    if n <= p:
        raise ValueError(f"Insufficient complete observations for OLS: n={n}, parameters={p}")
    names = col_names if col_names is not None else [f"x{j + 1}" for j in range(k)]

    x_means: list[float] = []
    x_stds: list[float] = []
    for j, col in enumerate(raw_x_cols):
        mj = mean(col)
        sj = sample_std(col, ddof=1)
        if sj <= 1e-15:
            raise ValueError(f"Predictor {names[j]!r} has zero variance; cannot include in OLS.")
        x_means.append(mj)
        x_stds.append(sj)

    # Standardized design matrix Z = [1, (x_1 - mu_1)/s_1, ..., (x_k - mu_k)/s_k]
    z_mat = [
        [1.0] + [(raw_x_cols[j][i] - x_means[j]) / x_stds[j] for j in range(k)]
        for i in range(n)
    ]

    np_mod = try_import_numpy(force_pure=force_pure)
    sp_stats = try_import_scipy_stats(force_pure=force_pure)

    if np_mod is not None:
        z_arr = np_mod.asarray(z_mat, dtype=float)
        q_arr, r_arr = np_mod.linalg.qr(z_arr, mode="reduced")
        q_mat = q_arr.tolist()
        r_mat = r_arr.tolist()
        qr_engine = "numpy.linalg.qr"
    else:
        q_mat, r_mat = householder_qr(z_mat)
        qr_engine = "pure-python-householder-qr"

    diag_abs = [abs(r_mat[j][j]) for j in range(p)]
    max_diag = max(diag_abs)
    min_diag = min(diag_abs)
    if max_diag == 0.0 or min_diag / max_diag < 1e-11:
        raise ValueError(
            "Design matrix is rank-deficient or nearly perfectly collinear even after standardization."
        )

    # Solve R * gamma = Q^T * y
    qty = [sum(q_mat[i][j] * y_vals[i] for i in range(n)) for j in range(p)]
    gamma = back_substitute_upper(r_mat, qty)

    # Affine map M from standardized coords to unstandardized coords: Z = X * M, beta = M * gamma
    m_mat = [[0.0] * p for _ in range(p)]
    m_mat[0][0] = 1.0
    for j in range(k):
        m_mat[0][j + 1] = -x_means[j] / x_stds[j]
        m_mat[j + 1][j + 1] = 1.0 / x_stds[j]

    beta = [0.0] * p
    for j in range(k):
        beta[j + 1] = gamma[j + 1] / x_stds[j]
    beta[0] = gamma[0] - sum(beta[j + 1] * x_means[j] for j in range(k))

    # Fitted values & residuals computed in standardized space (maximum precision)
    fitted = [sum(z_mat[i][j] * gamma[j] for j in range(p)) for i in range(n)]
    residuals = [y_vals[i] - fitted[i] for i in range(n)]

    y_mean = mean(y_vals)
    y_std = sample_std(y_vals, ddof=1)
    sst = sum((y - y_mean) ** 2 for y in y_vals)
    sse = sum(e * e for e in residuals)
    df_resid = n - p
    mse = sse / df_resid
    rmse = math.sqrt(mse)
    r2 = 1.0 - (sse / sst) if sst > 0.0 else 0.0
    r2 = max(0.0, min(1.0, r2))
    adj_r2 = 1.0 - (1.0 - r2) * (n - 1.0) / df_resid if df_resid > 0 else r2

    if k > 0 and mse > 0.0 and sst > 0.0:
        ssr = max(0.0, sst - sse)
        f_stat = (ssr / k) / mse
        f_p = float(sp_stats.f.sf(f_stat, k, df_resid)) if sp_stats is not None else f_sf(f_stat, float(k), float(df_resid))
    else:
        f_stat = 0.0
        f_p = 1.0

    # A = M * R^{-1}; (X^T X)^{-1} = A * A^T; (X^T X)^{-1} X^T = A * Q^T
    r_inv = invert_upper_triangular(r_mat)
    a_mat = [
        [sum(m_mat[r][t] * r_inv[t][c] for t in range(p)) for c in range(p)]
        for r in range(p)
    ]

    # Classic SEs: sqrt(mse * sum_c A[j][c]^2)
    se_classic = [math.sqrt(max(0.0, mse * sum(a_mat[j][c] ** 2 for c in range(p)))) for j in range(p)]

    # Hat matrix diagonal leverages h_ii = ||q_i||_2^2
    leverages = [min(1.0, max(0.0, sum(q_mat[i][c] ** 2 for c in range(p)))) for i in range(n)]

    # HC3 heteroskedasticity-robust SEs: Var_HC3(beta_j) = sum_i (e_i * (A q_i)_j / (1 - h_ii))^2
    hc3_var = [0.0] * p
    for i in range(n):
        denom = max(1.0 - leverages[i], 1e-12)
        w = residuals[i] / denom
        qi = q_mat[i]
        for j in range(p):
            aq_ij = sum(a_mat[j][c] * qi[c] for c in range(p))
            term = w * aq_ij
            hc3_var[j] += term * term
    se_hc3 = [math.sqrt(max(0.0, v)) for v in hc3_var]

    # Cook's distances: D_i = (e_i^2 / (p * MSE)) * (h_ii / (1 - h_ii)^2)
    cooks_d = []
    for i in range(n):
        if mse <= 0.0:
            cooks_d.append(0.0)
        else:
            one_minus_h = max(1.0 - leverages[i], 1e-12)
            cooks_d.append((residuals[i] ** 2 / (p * mse)) * (leverages[i] / (one_minus_h * one_minus_h)))

    # Exact t-stats, two-sided p-values & 95% CIs (classic & HC3)
    t_crit = (
        float(sp_stats.t.ppf(1.0 - alpha / 2.0, df_resid))
        if sp_stats is not None
        else t_crit_two_sided(float(df_resid), alpha=alpha)
    )

    def _infer(se_vec):
        t_vec, p_vec, lo_vec, hi_vec = [], [], [], []
        for j in range(p):
            se_j = se_vec[j]
            if se_j > 0.0:
                tj = beta[j] / se_j
                pj = float(2.0 * sp_stats.t.sf(abs(tj), df_resid)) if sp_stats is not None else t_two_sided_p(tj, float(df_resid))
            else:
                tj = 0.0
                pj = 1.0 if beta[j] == 0.0 else 0.0
            t_vec.append(tj)
            p_vec.append(pj)
            lo_vec.append(beta[j] - t_crit * se_j)
            hi_vec.append(beta[j] + t_crit * se_j)
        return t_vec, p_vec, lo_vec, hi_vec

    t_classic, p_classic, ci_lo_classic, ci_hi_classic = _infer(se_classic)
    t_hc3, p_hc3, ci_lo_hc3, ci_hi_hc3 = _infer(se_hc3)

    std_beta: list[float | None] = [None]
    for j in range(k):
        std_beta.append((beta[j + 1] * x_stds[j] / y_std) if y_std > 0.0 else 0.0)

    return {
        "n": n,
        "k": k,
        "p": p,
        "df_resid": df_resid,
        "beta": beta,
        "std_err": se_classic,
        "t_stat": t_classic,
        "p_value": p_classic,
        "ci_low": ci_lo_classic,
        "ci_high": ci_hi_classic,
        "hc3_se": se_hc3,
        "hc3_t_stat": t_hc3,
        "hc3_p_value": p_hc3,
        "hc3_ci_low": ci_lo_hc3,
        "hc3_ci_high": ci_hi_hc3,
        "standardized_beta": std_beta,
        "r2": r2,
        "adj_r2": adj_r2,
        "rmse": rmse,
        "sse": sse,
        "sst": sst,
        "mse": mse,
        "f_stat": f_stat,
        "f_p_value": f_p,
        "residuals": residuals,
        "fitted": fitted,
        "leverages": leverages,
        "cooks_d": cooks_d,
        "r_std": r_mat,
        "qty_std": qty,
        "x_means": x_means,
        "x_stds": x_stds,
        "engine": qr_engine,
    }


def compute_vifs_qr(raw_x_cols: list[list[float]], force_pure: bool | None = None) -> list[float | None]:
    """Variance Inflation Factors computed via standardized Householder QR.

    Zero-variance constant columns receive None and are excluded from the predictor
    design matrix of non-constant columns so healthy predictors do not explode.
    """
    k = len(raw_x_cols)
    if k == 0:
        return []
    const_mask = [is_constant_column(col) for col in raw_x_cols]
    non_const_indices = [i for i in range(k) if not const_mask[i]]
    vifs: list[float | None] = []
    for idx in range(k):
        if const_mask[idx]:
            vifs.append(None)
            continue
        other_cols = [raw_x_cols[c] for c in non_const_indices if c != idx]
        if not other_cols:
            vifs.append(1.0)
            continue
        y_j = raw_x_cols[idx]
        try:
            fit = qr_ols(other_cols, y_j, force_pure=force_pure)
            r2_j = fit["r2"]
            vifs.append(1.0 / max(1.0 - r2_j, 1e-6))
        except ValueError:
            vifs.append(999999.0)
    return vifs


def _subset_r2_from_qr(
    r_std: list[list[float]],
    qty_std: list[float],
    sse_full: float,
    sst: float,
    col_indices: list[int],
) -> float:
    """Compute exact R^2 for a column subset (always including intercept 0) in O(p^3) via QR on R[:, S]."""
    if sst <= 0.0:
        return 0.0
    if not col_indices:
        return 0.0
    cols = [0] + sorted(col_indices)
    p = len(r_std)
    sub_mat = [[r_std[row][c] for c in cols] for row in range(p)]
    q_sub, _ = householder_qr(sub_mat)
    # Projection of qty_std onto col(sub_mat) has squared norm ||Q_sub^T * qty_std||^2
    proj_sq = 0.0
    for c in range(len(cols)):
        dot = sum(q_sub[r][c] * qty_std[r] for r in range(p))
        proj_sq += dot * dot
    qty_sq = sum(v * v for v in qty_std)
    sse_sub = max(0.0, qty_sq - proj_sq) + sse_full
    return max(0.0, min(1.0, 1.0 - sse_sub / sst))


def shapley_lmg_r2(
    r_std: list[list[float]],
    qty_std: list[float],
    sse_full: float,
    sst: float,
    group_col_indices: list[list[int]],
    seed: int = 42,
    n_perms: int = 512,
) -> tuple[list[float], str]:
    """Shapley / LMG R^2 relative importance decomposition.

    Exact over all 2^m subsets for m <= 8 predictor groups; fixed-seed permutation
    approximation for m > 8. Sum of returned contributions equals full model R^2.
    """
    m = len(group_col_indices)
    if m == 0:
        return [], "empty"
    if m == 1:
        r2_all = _subset_r2_from_qr(r_std, qty_std, sse_full, sst, group_col_indices[0])
        return [r2_all], "exact-lmg"

    if m <= 8:
        cache: dict[int, float] = {0: 0.0}
        for r_size in range(1, m + 1):
            for comb in itertools.combinations(range(m), r_size):
                mask = 0
                cols: list[int] = []
                for g_idx in comb:
                    mask |= 1 << g_idx
                    cols.extend(group_col_indices[g_idx])
                cache[mask] = _subset_r2_from_qr(r_std, qty_std, sse_full, sst, cols)

        fact = [math.factorial(i) for i in range(m + 1)]
        denom = float(fact[m])
        contrib = [0.0] * m
        for j in range(m):
            bit_j = 1 << j
            others = [idx for idx in range(m) if idx != j]
            phi_j = 0.0
            for s_size in range(m):
                weight = (fact[s_size] * fact[m - s_size - 1]) / denom
                for comb in itertools.combinations(others, s_size):
                    mask = 0
                    for g_idx in comb:
                        mask |= 1 << g_idx
                    phi_j += weight * (cache[mask | bit_j] - cache[mask])
            contrib[j] = phi_j
        return contrib, "exact-lmg"

    # Permutation Shapley approximation for m > 8
    rng = random.Random(seed)
    contrib = [0.0] * m
    order = list(range(m))
    cache_perm: dict[frozenset[int], float] = {frozenset(): 0.0}
    for _ in range(n_perms):
        rng.shuffle(order)
        prev_r2 = 0.0
        cur_set: list[int] = []
        cur_cols: list[int] = []
        for g_idx in order:
            cur_set.append(g_idx)
            cur_cols.extend(group_col_indices[g_idx])
            key = frozenset(cur_set)
            if key not in cache_perm:
                cache_perm[key] = _subset_r2_from_qr(r_std, qty_std, sse_full, sst, cur_cols)
            cur_r2 = cache_perm[key]
            contrib[g_idx] += cur_r2 - prev_r2
            prev_r2 = cur_r2
    return [c / n_perms for c in contrib], f"permutation-shapley(n={n_perms},seed={seed})"
