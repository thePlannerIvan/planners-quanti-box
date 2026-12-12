#!/usr/bin/env python3
"""Optional lightweight Excel workbook reader for planners-quanti-box.

ADR-0019 Sibling Sync Pair [excel-reader]:
  - 01-data-analysis/planners-quali-box/scripts/lib/read_excel.py
  - 01-data-analysis/planners-quanti-box/scripts/lib/read_excel.py
Cross-repo parity test: _maintenance/test_shared_primitives_parity.mjs
两仓显式 `--header-row` 统一采用面向人类的 1-based 行号（>= 1，首行为 1）；
定量箱额外支持 `--header-row auto` 自动跳过标题/元信息/空行。

Performance:
  - Uses openpyxl(read_only=True, data_only=True) and xlrd(on_demand=True).
  - Resolves target sheet from workbook sheetnames BEFORE reading any cell XML.
  - Only streams full rows of the requested target sheet; unselected sheets
    never materialize all rows (dimensions-only by default, or <=25-row
    preview when --inspect-sheets / --meta-only is set).
"""

import argparse
import datetime
import json
import math
import os
import re
import sys

PREVIEW_ROWS = 25

METADATA_RE = re.compile(
    r"(?:导出时间|导出日期|制表人|数据口径|统计周期|报表说明|单位[:：]|[:：]\s*\S+)"
)


def is_empty_cell(val):
    if val is None:
        return True
    if isinstance(val, str) and val.strip() == "":
        return True
    return False


def serialize_cell(val):
    if val is None:
        return ""
    if isinstance(val, bool):
        return val
    if isinstance(val, datetime.datetime):
        if val.hour == 0 and val.minute == 0 and val.second == 0 and val.microsecond == 0:
            return val.strftime("%Y-%m-%d")
        return val.strftime("%Y-%m-%dT%H:%M:%S")
    if isinstance(val, datetime.date):
        return val.strftime("%Y-%m-%d")
    if isinstance(val, datetime.time):
        return val.isoformat()
    if isinstance(val, (int, float)):
        if isinstance(val, float):
            if math.isnan(val) or math.isinf(val):
                return ""
            if val.is_integer():
                return int(val)
        return val
    return str(val).strip()


def is_header_label_cell(val):
    if is_empty_cell(val):
        return False
    if isinstance(val, (bool, int, float, datetime.date, datetime.datetime)):
        return False
    s = str(val).strip()
    if not s or len(s) > 64:
        return False
    if METADATA_RE.search(s):
        return False
    if re.fullmatch(r"[-+]?[\d,]+(?:\.\d+)?%?", s):
        return False
    return True


def is_data_like_cell(val):
    if is_empty_cell(val):
        return False
    if isinstance(val, (bool, int, float, datetime.date, datetime.datetime)):
        return True
    s = str(val).strip()
    if re.search(r"\d", s):
        return True
    return False


def trim_trailing_empty(row):
    end = len(row)
    while end > 0 and is_empty_cell(row[end - 1]):
        end -= 1
    return row[:end]


def detect_header_row(preview_rows):
    """Return 1-based header row number (or None for empty sheet) and reason."""
    preview = preview_rows[:PREVIEW_ROWS]
    if not preview:
        return None, "empty sheet"

    non_empty_counts = [sum(1 for c in r if not is_empty_cell(c)) for r in preview]
    max_cols = max(non_empty_counts) if non_empty_counts else 0
    if max_cols == 0:
        return None, "sheet contains only empty cells"

    min_cols = 1 if max_cols == 1 else max(2, math.ceil(max_cols * 0.6))
    best_idx = None
    best_score = -1e9

    for idx, row in enumerate(preview):
        ne_vals = [c for c in row if not is_empty_cell(c)]
        ne = len(ne_vals)
        if ne < min_cols:
            continue
        str_vals = [str(c).strip() for c in ne_vals]
        unique_ratio = len(set(str_vals)) / ne
        if unique_ratio < 0.7:
            continue
        label_ratio = sum(1 for c in ne_vals if is_header_label_cell(c)) / ne
        meta_hits = sum(1 for s in str_vals if METADATA_RE.search(s))
        width_ratio = ne / max_cols

        next_bonus = 0.0
        for nxt in preview[idx + 1 : idx + 4]:
            nxt_ne = [c for c in nxt if not is_empty_cell(c)]
            if len(nxt_ne) >= max(1, math.floor(ne * 0.5)):
                data_ratio = sum(1 for c in nxt_ne if is_data_like_cell(c)) / len(nxt_ne)
                next_bonus = 2.0 + data_ratio * 2.0
                break

        score = (
            width_ratio * 5.0
            + label_ratio * 5.0
            + unique_ratio * 2.0
            + next_bonus
            - meta_hits * 4.0
            - idx * 0.08
        )
        if score > best_score:
            best_score = score
            best_idx = idx

    if best_idx is None:
        for idx, cnt in enumerate(non_empty_counts):
            if cnt > 0:
                best_idx = idx
                break
        if best_idx is None:
            return None, "sheet contains only empty cells"
        header_row = best_idx + 1
        reason = f"fallback to first non-empty row {header_row}"
    elif best_idx == 0:
        header_row = 1
        reason = "row 1 matched dense header criteria"
    else:
        header_row = best_idx + 1
        reason = f"skipped {best_idx} title/metadata/blank row(s) before dense header at row {header_row}"
    return header_row, reason


def build_headers(header_cells, width):
    raw_headers = list(header_cells) + [""] * max(0, width - len(header_cells))
    seen = {}
    headers = []
    for i, cell in enumerate(raw_headers):
        base = "" if is_empty_cell(cell) else str(serialize_cell(cell)).strip()
        if not base:
            base = f"column_{i + 1}"
        count = seen.get(base, 0) + 1
        seen[base] = count
        headers.append(base if count == 1 else f"{base}__{count}")
    return headers


def parse_header_row_arg(raw):
    text = str(raw).strip()
    if text.lower() == "auto":
        return "auto"
    if not re.fullmatch(r"\d+", text):
        raise ValueError(f'--header-row 必须是 >= 1 的 1 基整数或 "auto"，收到：{raw}')
    val = int(text)
    if val < 1:
        raise ValueError(f'--header-row 必须是 >= 1 的 1 基整数或 "auto"（首行为 1），收到：{raw}')
    return val


def stream_selected_sheet(row_iter, header_row_spec, *, start_row=1, meta_only=False, declared_max_row=None, declared_max_col=None):
    """Stream rows from a single target sheet without duplicating full workbook memory."""
    if header_row_spec == "auto":
        preview = []
        last_non_empty_row = 0
        max_col = 0
        for offset, raw in enumerate(row_iter):
            row_num = start_row + offset
            t = trim_trailing_empty(list(raw))
            if t:
                last_non_empty_row = row_num
                if len(t) > max_col:
                    max_col = len(t)
            preview.append(t)
            if len(preview) >= PREVIEW_ROWS:
                break

        if last_non_empty_row == 0 and not any(preview):
            return {
                "total_rows": 0,
                "total_cols": 0,
                "header_row": None,
                "header_detection_reason": "empty sheet",
                "headers": [],
                "rows": [],
                "data_row_count": 0,
            }

        header_row, reason = detect_header_row(preview)
        if header_row is None:
            return {
                "total_rows": 0,
                "total_cols": 0,
                "header_row": None,
                "header_detection_reason": reason,
                "headers": [],
                "rows": [],
                "data_row_count": 0,
            }
        header_idx = header_row - 1
        header_cells = preview[header_idx]
        width = max(len(header_cells), max_col)
        headers = build_headers(header_cells, width)

        if meta_only:
            total_rows = declared_max_row if isinstance(declared_max_row, int) and declared_max_row >= last_non_empty_row else last_non_empty_row
            total_cols = max(len(headers), declared_max_col if isinstance(declared_max_col, int) else 0)
            return {
                "total_rows": total_rows,
                "total_cols": total_cols,
                "header_row": header_row,
                "header_detection_reason": reason,
                "headers": headers,
                "rows": [],
                "data_row_count": max(0, total_rows - header_row),
            }

        data_rows = []
        raw_after_header = preview[header_idx + 1 :]

        def append_record(trimmed_row):
            nonlocal max_col, headers
            if not trimmed_row:
                return
            if len(trimmed_row) > len(headers):
                old_len = len(headers)
                headers = build_headers(header_cells, len(trimmed_row))
                for prev_rec in data_rows:
                    for extra_i in range(old_len, len(headers)):
                        prev_rec[headers[extra_i]] = ""
            rec = {}
            for i, h in enumerate(headers):
                val = trimmed_row[i] if i < len(trimmed_row) else None
                rec[h] = serialize_cell(val)
            data_rows.append(rec)

        for t in raw_after_header:
            append_record(t)

        row_num = start_row + len(preview)
        for raw in row_iter:
            t = trim_trailing_empty(list(raw))
            if t:
                last_non_empty_row = row_num
                if len(t) > max_col:
                    max_col = len(t)
                append_record(t)
            row_num += 1

        return {
            "total_rows": last_non_empty_row,
            "total_cols": len(headers),
            "header_row": header_row,
            "header_detection_reason": reason,
            "headers": headers,
            "rows": data_rows,
            "data_row_count": len(data_rows),
        }

    # Explicit 1-based header_row >= 1; caller may have started iteration at start_row == header_row
    header_row = int(header_row_spec)
    reason = f"explicit header_row={header_row}"
    header_cells = None
    last_non_empty_row = 0
    max_col = 0
    headers = []
    data_rows = []

    for offset, raw in enumerate(row_iter):
        row_num = start_row + offset
        if row_num < header_row:
            t_pre = trim_trailing_empty(list(raw))
            if t_pre:
                last_non_empty_row = row_num
            continue
        t = trim_trailing_empty(list(raw))
        if row_num == header_row:
            header_cells = t
            if t:
                last_non_empty_row = row_num
                max_col = len(t)
            headers = build_headers(header_cells, len(header_cells))
            if meta_only:
                break
            continue
        if t:
            last_non_empty_row = row_num
            if len(t) > max_col:
                max_col = len(t)
            if len(t) > len(headers):
                old_len = len(headers)
                headers = build_headers(header_cells, len(t))
                for prev_rec in data_rows:
                    for extra_i in range(old_len, len(headers)):
                        prev_rec[headers[extra_i]] = ""
            rec = {}
            for i, h in enumerate(headers):
                val = t[i] if i < len(t) else None
                rec[h] = serialize_cell(val)
            data_rows.append(rec)

    if header_cells is None:
        raise ValueError(
            f"Requested 1-based header_row {header_row} out of range for sheet."
        )

    total_rows = last_non_empty_row
    if meta_only and isinstance(declared_max_row, int) and declared_max_row >= total_rows:
        total_rows = declared_max_row

    return {
        "total_rows": total_rows,
        "total_cols": len(headers),
        "header_row": header_row,
        "header_detection_reason": reason,
        "headers": headers,
        "rows": [] if meta_only else data_rows,
        "data_row_count": max(0, total_rows - header_row) if meta_only else len(data_rows),
    }


def preview_unselected_sheet(preview_iter, idx, name, declared_max_row=None, declared_max_col=None):
    preview = []
    last_non_empty = 0
    max_col = 0
    for row_num, raw in enumerate(preview_iter, start=1):
        t = trim_trailing_empty(list(raw))
        if t:
            last_non_empty = row_num
            if len(t) > max_col:
                max_col = len(t)
        preview.append(t)
        if len(preview) >= PREVIEW_ROWS:
            break

    header_row, reason = detect_header_row(preview)
    if header_row is None:
        headers = []
        total_rows = 0
        total_cols = 0
        data_row_count = 0
    else:
        header_cells = preview[header_row - 1]
        width = max(len(header_cells), max_col)
        headers = build_headers(header_cells, width)
        total_rows = (
            declared_max_row
            if isinstance(declared_max_row, int) and declared_max_row >= last_non_empty
            else last_non_empty
        )
        total_cols = max(len(headers), declared_max_col if isinstance(declared_max_col, int) else 0)
        data_row_count = max(0, total_rows - header_row)

    return {
        "index": idx,
        "name": name,
        "total_rows": total_rows,
        "total_cols": total_cols,
        "detected_header_row": header_row,
        "header_detection_reason": reason,
        "data_row_count": data_row_count,
        "headers": headers,
    }


def resolve_sheet_index(sheet_names, sheet_arg):
    if sheet_arg is None or sheet_arg == "":
        return 0
    if sheet_arg in sheet_names:
        return sheet_names.index(sheet_arg)
    if re.fullmatch(r"\d+", str(sheet_arg)):
        idx = int(sheet_arg)
        if 0 <= idx < len(sheet_names):
            return idx
        raise ValueError(
            f"Sheet index {idx} out of range (workbook has {len(sheet_names)} sheet(s): {sheet_names})."
        )
    raise ValueError(
        f'Sheet "{sheet_arg}" not found in workbook. Available sheets: {sheet_names}'
    )


def process_xlsx(file_path, sheet_arg, header_row_spec, *, meta_only=False, inspect_sheets=False):
    try:
        import openpyxl  # type: ignore
    except ImportError:
        sys.stderr.write(
            'Missing Python package "openpyxl" required to read .xlsx/.xlsm files. '
            "Install with: python3 -m pip install openpyxl\n"
        )
        sys.exit(1)

    wb = openpyxl.load_workbook(file_path, data_only=True, read_only=True)
    try:
        sheet_names = list(wb.sheetnames)
        if not sheet_names:
            raise ValueError(f"Workbook contains no sheets: {file_path}")
        selected_idx = resolve_sheet_index(sheet_names, sheet_arg)

        sheets_meta = []
        selected_parsed = None
        for idx, name in enumerate(sheet_names):
            ws = wb[name]
            decl_rows = ws.max_row if isinstance(ws.max_row, int) else None
            decl_cols = ws.max_column if isinstance(ws.max_column, int) else None

            if idx == selected_idx:
                if meta_only:
                    max_r = PREVIEW_ROWS if header_row_spec == "auto" else int(header_row_spec)
                    row_iter = ws.iter_rows(max_row=max_r, values_only=True)
                    start_row = 1
                elif header_row_spec != "auto":
                    start_row = int(header_row_spec)
                    row_iter = ws.iter_rows(min_row=start_row, values_only=True)
                else:
                    start_row = 1
                    row_iter = ws.iter_rows(values_only=True)
                selected_parsed = stream_selected_sheet(
                    row_iter,
                    header_row_spec,
                    start_row=start_row,
                    meta_only=meta_only,
                    declared_max_row=decl_rows,
                    declared_max_col=decl_cols,
                )
                sheets_meta.append(
                    {
                        "index": idx,
                        "name": name,
                        "total_rows": selected_parsed["total_rows"],
                        "total_cols": selected_parsed["total_cols"],
                        "detected_header_row": selected_parsed["header_row"],
                        "header_detection_reason": selected_parsed["header_detection_reason"],
                        "data_row_count": selected_parsed["data_row_count"],
                        "headers": selected_parsed["headers"],
                    }
                )
            elif inspect_sheets or meta_only:
                preview_iter = ws.iter_rows(max_row=PREVIEW_ROWS, values_only=True)
                sheets_meta.append(
                    preview_unselected_sheet(
                        preview_iter,
                        idx,
                        name,
                        declared_max_row=decl_rows,
                        declared_max_col=decl_cols,
                    )
                )
            else:
                # Zero cell XML reads on unselected sheets during single-sheet load!
                sheets_meta.append(
                    {
                        "index": idx,
                        "name": name,
                        "total_rows": decl_rows,
                        "total_cols": decl_cols,
                        "detected_header_row": None,
                        "header_detection_reason": "unselected (skipped on-demand)",
                        "data_row_count": None,
                        "headers": [],
                    }
                )

        return "openpyxl", selected_idx, sheets_meta, selected_parsed
    finally:
        wb.close()


def _iter_xlrd_rows(sheet, datemode, *, start_row=1, max_row=None):
    import xlrd  # type: ignore

    end_r = sheet.nrows if max_row is None else min(sheet.nrows, max_row)
    for r_idx in range(start_row - 1, end_r):
        row = []
        for c_idx in range(sheet.ncols):
            cell = sheet.cell(r_idx, c_idx)
            if cell.ctype == xlrd.XL_CELL_DATE:
                row.append(xlrd.xldate_as_datetime(cell.value, datemode))
            elif cell.ctype == xlrd.XL_CELL_BOOLEAN:
                row.append(bool(cell.value))
            elif cell.ctype == xlrd.XL_CELL_EMPTY:
                row.append(None)
            else:
                row.append(cell.value)
        yield row


def process_xls(file_path, sheet_arg, header_row_spec, *, meta_only=False, inspect_sheets=False):
    try:
        import xlrd  # type: ignore
    except ImportError:
        sys.stderr.write(
            'Missing Python package "xlrd" required to read legacy .xls files. '
            "Install with: python3 -m pip install xlrd\n"
        )
        sys.exit(1)

    wb = xlrd.open_workbook(file_path, on_demand=True)
    try:
        sheet_names = list(wb.sheet_names())
        if not sheet_names:
            raise ValueError(f"Workbook contains no sheets: {file_path}")
        selected_idx = resolve_sheet_index(sheet_names, sheet_arg)

        sheets_meta = []
        selected_parsed = None
        for idx, name in enumerate(sheet_names):
            if idx == selected_idx:
                sh = wb.sheet_by_index(idx)
                try:
                    if meta_only:
                        max_r = PREVIEW_ROWS if header_row_spec == "auto" else int(header_row_spec)
                        row_iter = _iter_xlrd_rows(sh, wb.datemode, start_row=1, max_row=max_r)
                        start_row = 1
                    elif header_row_spec != "auto":
                        start_row = int(header_row_spec)
                        row_iter = _iter_xlrd_rows(sh, wb.datemode, start_row=start_row)
                    else:
                        start_row = 1
                        row_iter = _iter_xlrd_rows(sh, wb.datemode, start_row=1)
                    selected_parsed = stream_selected_sheet(
                        row_iter,
                        header_row_spec,
                        start_row=start_row,
                        meta_only=meta_only,
                        declared_max_row=sh.nrows,
                        declared_max_col=sh.ncols,
                    )
                finally:
                    wb.unload_sheet(idx)
                sheets_meta.append(
                    {
                        "index": idx,
                        "name": name,
                        "total_rows": selected_parsed["total_rows"],
                        "total_cols": selected_parsed["total_cols"],
                        "detected_header_row": selected_parsed["header_row"],
                        "header_detection_reason": selected_parsed["header_detection_reason"],
                        "data_row_count": selected_parsed["data_row_count"],
                        "headers": selected_parsed["headers"],
                    }
                )
            elif inspect_sheets or meta_only:
                sh = wb.sheet_by_index(idx)
                try:
                    preview_iter = _iter_xlrd_rows(sh, wb.datemode, start_row=1, max_row=PREVIEW_ROWS)
                    sheets_meta.append(
                        preview_unselected_sheet(
                            preview_iter,
                            idx,
                            name,
                            declared_max_row=sh.nrows,
                            declared_max_col=sh.ncols,
                        )
                    )
                finally:
                    wb.unload_sheet(idx)
            else:
                sheets_meta.append(
                    {
                        "index": idx,
                        "name": name,
                        "total_rows": None,
                        "total_cols": None,
                        "detected_header_row": None,
                        "header_detection_reason": "unselected (skipped on-demand)",
                        "data_row_count": None,
                        "headers": [],
                    }
                )

        return "xlrd", selected_idx, sheets_meta, selected_parsed
    finally:
        wb.release_resources()


def main():
    parser = argparse.ArgumentParser(description="Read Excel workbooks for planners-quanti-box.")
    parser.add_argument("input", help="Path to .xlsx / .xlsm / .xls file")
    parser.add_argument("--sheet", default="0", help="Sheet name or 0-based index (default: 0)")
    parser.add_argument(
        "--header-row",
        default="auto",
        help='1-based header row index (>= 1, top row is 1) or "auto" (default: auto)',
    )
    parser.add_argument("--meta-only", action="store_true", help="Return sheet metadata without row payloads")
    parser.add_argument(
        "--inspect-sheets",
        action="store_true",
        help="Also sample minimal preview rows (<=25) of unselected sheets for inspect metadata",
    )
    args = parser.parse_args()

    try:
        header_row_spec = parse_header_row_arg(args.header_row)
    except ValueError as exc:
        sys.stderr.write(f"{exc}\n")
        sys.exit(2)

    file_path = os.path.abspath(args.input)
    if not os.path.isfile(file_path):
        sys.stderr.write(f"Excel file does not exist: {file_path}\n")
        sys.exit(1)

    ext = os.path.splitext(file_path)[1].lower()
    try:
        if ext in (".xlsx", ".xlsm"):
            engine, selected_idx, sheets_meta, selected_parsed = process_xlsx(
                file_path,
                args.sheet,
                header_row_spec,
                meta_only=args.meta_only,
                inspect_sheets=args.inspect_sheets,
            )
        elif ext == ".xls":
            engine, selected_idx, sheets_meta, selected_parsed = process_xls(
                file_path,
                args.sheet,
                header_row_spec,
                meta_only=args.meta_only,
                inspect_sheets=args.inspect_sheets,
            )
        else:
            sys.stderr.write(
                f"Unsupported Excel extension {ext}; supported: .xlsx, .xlsm, .xls\n"
            )
            sys.exit(2)
    except ValueError as exc:
        sys.stderr.write(f"{exc}\n")
        sys.exit(1)

    selected_meta = sheets_meta[selected_idx]
    out = {
        "engine": engine,
        "sheets": sheets_meta,
        "selected_sheet": {
            "index": selected_idx,
            "name": selected_meta["name"],
            "header_row": selected_parsed["header_row"],
            "header_detection_reason": selected_parsed["header_detection_reason"],
            "headers": selected_parsed["headers"],
            "data_row_count": selected_parsed["data_row_count"],
        },
        "rows": [] if args.meta_only else selected_parsed["rows"],
    }
    sys.stdout.write(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
