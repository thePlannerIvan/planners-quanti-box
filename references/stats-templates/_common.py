#!/usr/bin/env python3
"""Compatibility re-export shim pointing directly to `_stats_common.py`."""

import os
import sys

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

from _stats_common import (  # noqa: E402, F401
    betainc,
    is_constant_column,
    load_table_rows,
    mean,
    median,
    normal_cdf,
    normal_ppf,
    normal_two_sided_p,
    quantile,
    r6,
    regularized_incomplete_beta,
    safe_round,
    sample_std,
    sample_var,
    student_t_cdf,
    student_t_two_sided_p,
    t_crit_two_sided,
    t_two_sided_p,
    welch_satterthwaite_df,
)
