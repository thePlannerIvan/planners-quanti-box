#!/usr/bin/env python3
"""Unit & CLI tests for references/stats-templates/ (_common.py, exact pure-Python Student-t CDF, robust VIF)."""

import importlib.util
import json
import math
import os
import subprocess
import sys
import tempfile
import unittest

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(SCRIPT_DIR)
TPL_DIR = os.path.join(ROOT_DIR, "references", "stats-templates")


def load_module(name, filename):
    path = os.path.join(TPL_DIR, filename)
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Cannot load {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestStatsTemplatesHardening(unittest.TestCase):
    def test_common_module_exists_and_exposes_exact_student_t(self):
        common = load_module("_common_test", "_common.py")
        self.assertTrue(callable(getattr(common, "student_t_cdf", None)))
        self.assertTrue(callable(getattr(common, "student_t_two_sided_p", None)))
        self.assertTrue(callable(getattr(common, "regularized_incomplete_beta", None)))
        self.assertTrue(callable(getattr(common, "load_table_rows", None)))
        self.assertTrue(callable(getattr(common, "quantile", None)))

        # Exact closed-form & high-precision tabulated values (two-sided 95% critical t -> p == 0.05)
        exact_cases = [
            # (df, t, expected_two_sided_p)
            (1.0, 1.0, 0.5),
            (1.0, math.sqrt(3.0), 1.0 / 3.0),
            (2.0, math.sqrt(2.0), 1.0 - 1.0 / math.sqrt(2.0)),
            (1.0, 12.706204736432095, 0.05),
            (2.0, 4.302652729911275, 0.05),
            (3.0, 3.182446305284263, 0.05),
            (5.0, 2.570581835636314, 0.05),
            (10.0, 2.2281388519649385, 0.05),
            (30.0, 2.0422724563012373, 0.05),
            (100.0, 1.9839715184496334, 0.05),
        ]
        for df, t_val, expected_p in exact_cases:
            p = common.student_t_two_sided_p(t_val, df)
            self.assertLess(
                abs(p - expected_p),
                1e-10,
                f"student_t_two_sided_p(t={t_val}, df={df})={p}, expected {expected_p}",
            )
            cdf_pos = common.student_t_cdf(t_val, df)
            cdf_neg = common.student_t_cdf(-t_val, df)
            self.assertLess(abs(cdf_pos - (1.0 - expected_p / 2.0)), 1e-10)
            self.assertLess(abs(cdf_neg - (expected_p / 2.0)), 1e-10)
            self.assertLess(abs((cdf_pos + cdf_neg) - 1.0), 1e-12)

        # Symmetry & boundary sanity
        self.assertEqual(common.student_t_cdf(0.0, 5.0), 0.5)
        self.assertEqual(common.student_t_two_sided_p(0.0, 5.0), 1.0)

        # Cross-check against scipy.stats.t.cdf if scipy is available
        try:
            from scipy import stats as sp_stats  # type: ignore

            for df in [1, 1.5, 2, 2.45, 3, 5, 10, 30, 100]:
                for t_val in [-8.0, -3.5, -1.25, -0.1, 0.0, 0.25, 1.75, 4.2, 12.0]:
                    got_cdf = common.student_t_cdf(t_val, df)
                    ref_cdf = float(sp_stats.t.cdf(t_val, df))
                    self.assertLess(
                        abs(got_cdf - ref_cdf),
                        1e-10,
                        f"CDF mismatch at df={df}, t={t_val}: got={got_cdf}, scipy={ref_cdf}",
                    )
                    got_p = common.student_t_two_sided_p(t_val, df)
                    ref_p = float(2.0 * sp_stats.t.sf(abs(t_val), df))
                    self.assertLess(
                        abs(got_p - ref_p),
                        1e-10,
                        f"two-sided p mismatch at df={df}, t={t_val}: got={got_p}, scipy={ref_p}",
                    )
        except ImportError:
            pass

    def test_student_t_nan_and_infinity_handling(self):
        common = load_module("_common_nan_test", "_common.py")

        # NaN in either t_stat or df MUST return math.nan (NEVER false-significant 0.0!)
        for t_val, df in [
            (math.nan, 5.0),
            (math.nan, 1.0),
            (2.0, math.nan),
            (0.0, math.nan),
            (math.nan, math.nan),
            (math.inf, math.nan),
            (-math.inf, math.nan),
        ]:
            self.assertTrue(
                math.isnan(common.student_t_two_sided_p(t_val, df)),
                f"student_t_two_sided_p({t_val}, {df}) must be NaN",
            )
            self.assertTrue(
                math.isnan(common.student_t_cdf(t_val, df)),
                f"student_t_cdf({t_val}, {df}) must be NaN",
            )

        # +/-inf t_stat with finite positive df returns exact 0.0 two-sided p and 1.0/0.0 CDF
        self.assertEqual(common.student_t_two_sided_p(math.inf, 5.0), 0.0)
        self.assertEqual(common.student_t_two_sided_p(-math.inf, 5.0), 0.0)
        self.assertEqual(common.student_t_cdf(math.inf, 5.0), 1.0)
        self.assertEqual(common.student_t_cdf(-math.inf, 5.0), 0.0)

        # +/-inf t_stat with non-finite df must NOT silently return 0.0
        self.assertTrue(math.isnan(common.student_t_two_sided_p(math.inf, math.inf)))
        self.assertTrue(math.isnan(common.student_t_cdf(math.inf, math.inf)))
        self.assertTrue(math.isnan(common.student_t_cdf(-math.inf, math.inf)))

        # Non-positive df still raises ValueError
        with self.assertRaises(ValueError):
            common.student_t_two_sided_p(math.inf, 0.0)
        with self.assertRaises(ValueError):
            common.student_t_cdf(1.0, -2.0)

    def test_welch_without_scipy_matches_exact_student_t_for_n3(self):
        # Block scipy completely so bootstrap_ci_hypothesis.py MUST use its pure-Python path
        boot = load_module("boot_no_scipy", "bootstrap_ci_hypothesis.py")
        a = [10.0, 12.0, 14.0]
        b = [2.0, 4.0, 6.0]

        saved_scipy = sys.modules.get("scipy")
        saved_stats = sys.modules.get("scipy.stats")
        sys.modules["scipy"] = None  # type: ignore
        sys.modules["scipy.stats"] = None  # type: ignore
        try:
            t_stat, p_val, impl = boot.welch_test(a, b)
        finally:
            if saved_scipy is not None:
                sys.modules["scipy"] = saved_scipy
            else:
                sys.modules.pop("scipy", None)
            if saved_stats is not None:
                sys.modules["scipy.stats"] = saved_stats
            else:
                sys.modules.pop("scipy.stats", None)

        # For a=[10,12,14], b=[2,4,6]: mean_a=12, mean_b=4, var_a=4, var_b=4, n=3 each
        # se = sqrt(4/3 + 4/3) = sqrt(8/3), t = 8 / sqrt(8/3) = sqrt(24) = 4.898979485566356
        # Welch df = 4.0 exactly!
        # Exact two-sided Student-t p(t=sqrt(24), df=4) = 0.008049893100837717
        # (Normal approximation falsely gives erfc(sqrt(24)/sqrt(2)) = 9.63e-7 — 8355x too small!)
        expected_t = math.sqrt(24.0)
        # Exact closed-form for df=4: P(|T|>=t) = 1 - (t/sqrt(t^2+4))*(1 + 2/(t^2+4))
        # At t^2 = 24: t^2+4 = 28 -> 1 - (sqrt(24)/sqrt(28)) * (30/28)
        expected_p = 1.0 - (math.sqrt(24.0 / 28.0) * (30.0 / 28.0))
        self.assertNotEqual(impl, "normal-approx-fallback", "must NOT fall back to normal approximation")
        self.assertLess(abs(t_stat - expected_t), 1e-10)
        self.assertLess(
            abs(p_val - expected_p),
            1e-10,
            f"n=3 Welch p without scipy was {p_val}, expected exact Student-t {expected_p}",
        )

    def test_compute_vif_constant_column_marked_none_and_healthy_predictors_preserved(self):
        reg = load_module("reg_diag_test", "regression_diagnostics.py")
        # Healthy orthogonal-ish predictors x1, x2 plus a constant zero-variance column c=[5,5,...]
        x1 = [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0]
        x2 = [2.0, 1.0, 4.0, 3.0, 6.0, 5.0, 8.0, 7.0]
        # Make x1 and x2 genuinely low-correlation:
        x2 = [1.0, -1.0, -1.0, 1.0, 1.0, -1.0, -1.0, 1.0]
        const_col = [5.0] * len(x1)

        vifs = reg.compute_vif([x1, x2, const_col])
        self.assertEqual(len(vifs), 3)
        self.assertIsNone(vifs[2], f"constant column VIF MUST be None, got {vifs[2]}")
        self.assertIsNotNone(vifs[0])
        self.assertIsNotNone(vifs[1])
        self.assertLess(vifs[0], 1.5, f"healthy predictor x1 VIF exploded to {vifs[0]}")
        self.assertLess(vifs[1], 1.5, f"healthy predictor x2 VIF exploded to {vifs[1]}")

        # True collinear predictors MUST still produce huge VIF
        x_dup = [2.0 * v + 3.0 for v in x1]
        vifs_col = reg.compute_vif([x1, x_dup, const_col])
        self.assertIsNone(vifs_col[2])
        self.assertGreater(vifs_col[0], 100000.0)
        self.assertGreater(vifs_col[1], 100000.0)

    def test_regression_diagnostics_cli_with_constant_column(self):
        with tempfile.TemporaryDirectory(prefix="quanti-vif-cli-") as tmp:
            data_path = os.path.join(tmp, "normalized-dataset.jsonl")
            rows = [
                {"y": 3.0 + 2.0 * i + (1.5 if i % 2 == 0 else -1.5), "x1": float(i), "x2": (1.0 if i % 2 == 0 else -1.0), "const_col": 7.0}
                for i in range(1, 11)
            ]
            with open(data_path, "w", encoding="utf-8") as fh:
                for r in rows:
                    fh.write(json.dumps(r) + "\n")
            out_path = os.path.join(tmp, "out.json")
            proc = subprocess.run(
                [
                    sys.executable,
                    os.path.join(TPL_DIR, "regression_diagnostics.py"),
                    "--run-dir", tmp,
                    "--out", out_path,
                    "--y", "y",
                    "--x", "x1,x2,const_col",
                ],
                cwd=tmp,
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 0, f"regression_diagnostics.py failed: {proc.stderr}\n{proc.stdout}")
            with open(out_path, encoding="utf-8") as fh:
                doc = json.load(fh)
            coefs = {c["label"]: c for c in doc["results"]["ols-coefficients-series"]["value"]}
            self.assertEqual(coefs["const_col"]["vif"], None)
            self.assertEqual(coefs["const_col"]["is_constant"], True)
            self.assertLess(coefs["x1"]["vif"], 1.5)
            self.assertLess(coefs["x2"]["vif"], 1.5)
            self.assertLess(doc["results"]["ols-max-vif"]["value"], 1.5)

    def test_all_nine_templates_run_directly_via_python3_from_unrelated_cwd(self):
        with tempfile.TemporaryDirectory(prefix="quanti-tpl-direct-") as tmp:
            data_path = os.path.join(tmp, "analysis-dataset.jsonl")
            rows = [
                {"record_id": "r1", "entity": "E1", "period": "2025", "group": "A", "cohort": "2026-01", "spend": 100, "impressions": 1000, "clicks": 120, "orders": 18, "ret7": 1, "profit": 25, "nps": 10, "wt": 1, "primary_code": "T1", "code__T1": 1, "code__T2": 0},
                {"record_id": "r2", "entity": "E2", "period": "2025", "group": "A", "cohort": "2026-01", "spend": 140, "impressions": 1400, "clicks": 170, "orders": 26, "ret7": 1, "profit": 35, "nps": 9, "wt": 2, "primary_code": "T1", "code__T1": 1, "code__T2": 1},
                {"record_id": "r3", "entity": "E3", "period": "2026", "group": "A", "cohort": "2026-02", "spend": 180, "impressions": 1900, "clicks": 220, "orders": 35, "ret7": 0, "profit": 50, "nps": 8, "wt": 1, "primary_code": "T2", "code__T1": 0, "code__T2": 1},
                {"record_id": "r4", "entity": "E1", "period": "2025", "group": "B", "cohort": "2026-01", "spend": 90, "impressions": 950, "clicks": 80, "orders": 9, "ret7": 0, "profit": -10, "nps": 5, "wt": 1, "primary_code": "T2", "code__T1": 0, "code__T2": 1},
                {"record_id": "r5", "entity": "E2", "period": "2026", "group": "B", "cohort": "2026-02", "spend": 120, "impressions": 1200, "clicks": 105, "orders": 14, "ret7": 1, "profit": 15, "nps": 6, "wt": 2, "primary_code": "T1", "code__T1": 1, "code__T2": 0},
                {"record_id": "r6", "entity": "E3", "period": "2026", "group": "B", "cohort": "2026-02", "spend": 150, "impressions": 1500, "clicks": 135, "orders": 19, "ret7": 1, "profit": 20, "nps": 10, "wt": 1, "primary_code": "T2", "code__T1": 1, "code__T2": 1},
            ]
            with open(data_path, "w", encoding="utf-8") as fh:
                for r in rows:
                    fh.write(json.dumps(r) + "\n")

            cases = [
                ("distribution_iqr.py", ["--col", "orders"]),
                ("grouped_comparison.py", ["--group", "group", "--metric", "orders"]),
                ("bootstrap_ci_hypothesis.py", ["--group", "group", "--metric", "orders", "--group-a", "A", "--group-b", "B", "--resamples", "100"]),
                ("funnel_cohort.py", ["--stages", "impressions,clicks,orders", "--cohort", "cohort", "--retention-cols", "ret7"]),
                ("regression_diagnostics.py", ["--y", "orders", "--x", "spend,clicks"]),
                ("bridge_decomposition.py", ["--mode", "pvm", "--period-col", "period", "--base-period", "2025", "--current-period", "2026", "--segment-col", "group", "--volume-col", "orders", "--revenue-col", "spend"]),
                ("concentration_pareto.py", ["--entity-col", "entity", "--metric", "spend", "--profit-col", "profit"]),
                ("survey_weighted.py", ["--col", "nps", "--mode", "nps", "--weight-col", "wt", "--group-col", "group"]),
                ("coded_corpus_quant.py", ["--group-col", "group", "--metric-col", "orders"]),
            ]
            for name, extra in cases:
                out_path = os.path.join(tmp, f"{name}.json")
                proc = subprocess.run(
                    [sys.executable, os.path.join(TPL_DIR, name), "--run-dir", tmp, "--out", out_path, *extra],
                    cwd=tmp,
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(proc.returncode, 0, f"{name} failed: {proc.stderr}\n{proc.stdout}")
                self.assertTrue(os.path.isfile(out_path))

    def test_unknown_table_id_exits_2_with_stderr_diagnostic_and_never_falls_back(self):
        with tempfile.TemporaryDirectory(prefix="quanti-unknown-table-") as tmp:
            # Create analysis-dataset.jsonl (decoy fallback) AND dataset-manifest.json with two explicit tables
            decoy_path = os.path.join(tmp, "analysis-dataset.jsonl")
            orders_path = os.path.join(tmp, "normalized-orders.jsonl")
            users_path = os.path.join(tmp, "normalized-users.jsonl")
            for p, val in [(decoy_path, 999), (orders_path, 10), (users_path, 20)]:
                with open(p, "w", encoding="utf-8") as fh:
                    for i in range(4):
                        fh.write(json.dumps({"group": "A" if i < 2 else "B", "orders": val + i}) + "\n")
            manifest = {
                "tables": [
                    {"table_id": "orders", "path": "normalized-orders.jsonl"},
                    {"table_id": "users", "path": "normalized-users.jsonl"},
                ]
            }
            with open(os.path.join(tmp, "dataset-manifest.json"), "w", encoding="utf-8") as fh:
                json.dump(manifest, fh)

            # 1. Valid --table users succeeds and reads normalized-users.jsonl
            ok_out = os.path.join(tmp, "ok.json")
            ok_proc = subprocess.run(
                [
                    sys.executable,
                    os.path.join(TPL_DIR, "distribution_iqr.py"),
                    "--run-dir", tmp,
                    "--out", ok_out,
                    "--table", "users",
                    "--col", "orders",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(ok_proc.returncode, 0, ok_proc.stderr)

            # 2. Unknown --table typo_orders MUST exit 2 with clear diagnostic on stderr and write NO output file
            bad_out = os.path.join(tmp, "bad.json")
            bad_proc = subprocess.run(
                [
                    sys.executable,
                    os.path.join(TPL_DIR, "distribution_iqr.py"),
                    "--run-dir", tmp,
                    "--out", bad_out,
                    "--table", "typo_orders",
                    "--col", "orders",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(bad_proc.returncode, 2, f"expected exit 2 for unknown --table, got {bad_proc.returncode}")
            self.assertIn("typo_orders", bad_proc.stderr)
            self.assertIn("orders", bad_proc.stderr)
            self.assertFalse(os.path.exists(bad_out), "must NOT write output file on unknown --table")

            # 3. Unknown --table when dataset-manifest.json is absent MUST also exit 2 (never silently load default table)
            os.remove(os.path.join(tmp, "dataset-manifest.json"))
            no_mf_out = os.path.join(tmp, "no_mf.json")
            no_mf_proc = subprocess.run(
                [
                    sys.executable,
                    os.path.join(TPL_DIR, "grouped_comparison.py"),
                    "--run-dir", tmp,
                    "--out", no_mf_out,
                    "--table", "typo_orders",
                    "--group", "group",
                    "--metric", "orders",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(no_mf_proc.returncode, 2, f"expected exit 2 without manifest, got {no_mf_proc.returncode}")
            self.assertIn("typo_orders", no_mf_proc.stderr)
            self.assertFalse(os.path.exists(no_mf_out))

    def test_mann_whitney_without_scipy_applies_tie_variance_correction_and_handles_all_equal_ties(self):
        boot = load_module("boot_mw_ties", "bootstrap_ci_hypothesis.py")
        common = load_module("_common_mw_ref", "_common.py")

        # Heavy ties across groups:
        # a = [5, 5, 5, 5, 10] (na = 5), b = [5, 5, 5, 5, 1] (nb = 5), n_total = 10
        # Tied value 5 appears t = 8 times -> t^3 - t = 512 - 8 = 504; n_total^3 - n_total = 990
        # Untied var = 5 * 5 * 11 / 12 = 275 / 12
        # Tie-corrected var = (275 / 12) * (1 - 504 / 990) = (275 / 12) * (486 / 990) = 11.25 -> sigma = sqrt(11.25)
        # U count:
        # - each of four 5s in a vs four 5s in b (4 * 4 * 0.5 = 8.0) + vs 1 in b (4 * 1 * 1.0 = 4.0) = 12.0
        # - 10 in a vs all 5 in b = 5.0 -> total U = 17.0, mu = 12.5
        a = [5.0, 5.0, 5.0, 5.0, 10.0]
        b = [5.0, 5.0, 5.0, 5.0, 1.0]
        all_eq_a = [7.0, 7.0, 7.0, 7.0]
        all_eq_b = [7.0, 7.0, 7.0]

        saved_scipy = sys.modules.get("scipy")
        saved_stats = sys.modules.get("scipy.stats")
        sys.modules["scipy"] = None  # type: ignore
        sys.modules["scipy.stats"] = None  # type: ignore
        try:
            u_stat, p_val, impl = boot.mann_whitney_test(a, b)
            u_deg, p_deg, impl_deg = boot.mann_whitney_test(all_eq_a, all_eq_b)
        finally:
            if saved_scipy is not None:
                sys.modules["scipy"] = saved_scipy
            else:
                sys.modules.pop("scipy", None)
            if saved_stats is not None:
                sys.modules["scipy.stats"] = saved_stats
            else:
                sys.modules.pop("scipy.stats", None)

        expected_u = 17.0
        expected_sigma = math.sqrt((5.0 * 5.0 * 11.0 / 12.0) * (1.0 - 504.0 / 990.0))
        # Continuity correction (|U - mu| - 0.5) / sigma matches scipy.stats.mannwhitneyu default
        expected_z = max(0.0, abs(expected_u - 12.5) - 0.5) / expected_sigma
        expected_p = common.normal_two_sided_p(expected_z)

        self.assertEqual(impl, "pure-python-mann-whitney-tie-corrected")
        self.assertEqual(u_stat, expected_u)
        self.assertLess(
            abs(p_val - expected_p),
            1e-12,
            f"tie-corrected Mann-Whitney p was {p_val}, expected {expected_p} (untied would wrongly be 0.402)",
        )

        # Degenerate all-equal tie case: sigma == 0 -> no ZeroDivisionError, U = na*nb/2 = 6.0, p = 1.0
        self.assertEqual(impl_deg, "pure-python-mann-whitney-tie-corrected")
        self.assertEqual(u_deg, 6.0)
        self.assertEqual(p_deg, 1.0)


if __name__ == "__main__":
    unittest.main()
