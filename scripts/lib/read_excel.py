#!/usr/bin/env python3
"""Optional lightweight Excel workbook reader for planners-quanti-box.

Detects all sheet names, row counts, and non-row-0 header rows (skipping title,
banner, metadata, and blank rows automatically or honoring explicit --header-row).
Uses openpyxl for .xlsx/.xlsm and xlrd for legacy .xls, emitting a crisp 1-line
install hint if the optional reader package is absent.
"""

import argparse
import datetime
import json
import math
import os
import re
import sys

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
    if isinstance(val, (int, float)):
        if isinstance(val, float) and (math.isnan(val) or math.isinf(val)):
            return ""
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
    # Reject pure numbers formatted as strings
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


def detect_header_row(rows):
    preview = rows[:25]
    if not preview:
        return 0, "empty sheet"

    non_empty_counts = [sum(1 for c in r if not is_empty_cell(c)) for r in preview]
    max_cols = max(non_empty_counts) if non_empty_counts else 0
    if max_cols == 0:
        return 0, "sheet contains only empty cells"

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
        # Fallback to first non-empty row
        for idx, cnt in enumerate(non_empty_counts):
            if cnt > 0:
                best_idx = idx
                break
        if best_idx is None:
            best_idx = 0
        reason = f"fallback to first non-empty row {best_idx}"
    elif best_idx == 0:
        reason = "row 0 matched dense header criteria"
    else:
        reason = f"skipped {best_idx} title/metadata/blank row(s) before dense header at row {best_idx}"
    return best_idx, reason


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


def extract_sheet_records(raw_rows, header_row_spec):
    trimmed = [trim_trailing_empty(list(r)) for r in raw_rows]
    # Trim trailing completely empty rows
    while trimmed and len(trimmed[-1]) == 0:
        trimmed.pop()
    total_rows = len(trimmed)
    total_cols = max((len(r) for r in trimmed), default=0)

    if header_row_spec == "auto":
        header_idx, reason = detect_header_row(trimmed)
    else:
        header_idx = int(header_row_spec)
        if header_idx < 0 or (total_rows > 0 and header_idx >= total_rows):
            raise ValueError(
                f"Requested header_row {header_idx} out of range for sheet with {total_rows} row(s)."
            )
        reason = f"explicit header_row={header_idx}"

    if total_rows == 0:
        return {
            "total_rows": 0,
            "total_cols": 0,
            "header_row": 0,
            "header_detection_reason": reason,
            "headers": [],
            "rows": [],
        }

    header_cells = trimmed[header_idx]
    width = max(len(header_cells), total_cols)
    headers = build_headers(header_cells, width)

    data_rows = []
    for raw in trimmed[header_idx + 1 :]:
        if not raw or all(is_empty_cell(c) for c in raw):
            continue
        record = {}
        for i, h in enumerate(headers):
            val = raw[i] if i < len(raw) else None
            record[h] = serialize_cell(val)
        data_rows.append(record)

    return {
        "total_rows": total_rows,
        "total_cols": len(headers),
        "header_row": header_idx,
        "header_detection_reason": reason,
        "headers": headers,
        "rows": data_rows,
    }


def read_xlsx_sheets(file_path):
    try:
        import openpyxl  # type: ignore
    except ImportError:
        sys.stderr.write(
            'Missing Python package "openpyxl" required to read .xlsx/.xlsm files. '
            "Install with: python3 -m pip install openpyxl\n"
        )
        sys.exit(3)

    wb = openpyxl.load_workbook(file_path, data_only=True, read_only=True)
    try:
        sheets = []
        for name in wb.sheetnames:
            ws = wb[name]
            rows = [list(r) for r in ws.iter_rows(values_only=True)]
            sheets.append((name, rows))
        return "openpyxl", sheets
    finally:
        wb.close()


def read_xls_sheets(file_path):
    try:
        import xlrd  # type: ignore
    except ImportError:
        sys.stderr.write(
            'Missing Python package "xlrd" required to read legacy .xls files. '
            "Install with: python3 -m pip install xlrd\n"
        )
        sys.exit(3)

    wb = xlrd.open_workbook(file_path)
    sheets = []
    for sheet in wb.sheets():
        rows = []
        for r_idx in range(sheet.nrows):
            row = []
            for c_idx in range(sheet.ncols):
                cell = sheet.cell(r_idx, c_idx)
                if cell.ctype == xlrd.XL_CELL_DATE:
                    dt = xlrd.xldate_as_datetime(cell.value, wb.datemode)
                    row.append(dt)
                elif cell.ctype == xlrd.XL_CELL_BOOLEAN:
                    row.append(bool(cell.value))
                elif cell.ctype == xlrd.XL_CELL_EMPTY:
                    row.append(None)
                else:
                    row.append(cell.value)
            rows.append(row)
        sheets.append((sheet.name, rows))
    return "xlrd", sheets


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


def main():
    parser = argparse.ArgumentParser(description="Read Excel workbooks for planners-quanti-box.")
    parser.add_argument("input", help="Path to .xlsx / .xlsm / .xls file")
    parser.add_argument("--sheet", default="0", help="Sheet name or 0-based index (default: 0)")
    parser.add_argument(
        "--header-row",
        default="auto",
        help='0-based header row index or "auto" (default: auto)',
    )
    parser.add_argument("--meta-only", action="store_true", help="Return sheet metadata without row payloads")
    args = parser.parse_args()

    file_path = os.path.abspath(args.input)
    if not os.path.isfile(file_path):
        sys.stderr.write(f"Excel file does not exist: {file_path}\n")
        sys.exit(2)

    ext = os.path.splitext(file_path)[1].lower()
    if ext in (".xlsx", ".xlsm"):
        engine, raw_sheets = read_xlsx_sheets(file_path)
    elif ext == ".xls":
        engine, raw_sheets = read_xls_sheets(file_path)
    else:
        sys.stderr.write(
            f"Unsupported Excel extension {ext}; supported: .xlsx, .xlsm, .xls\n"
        )
        sys.exit(2)

    if not raw_sheets:
        sys.stderr.write(f"Workbook contains no sheets: {file_path}\n")
        sys.exit(1)

    sheet_names = [name for name, _ in raw_sheets]
    try:
        selected_idx = resolve_sheet_index(sheet_names, args.sheet)
    except ValueError as exc:
        sys.stderr.write(f"{exc}\n")
        sys.exit(1)

    sheets_meta = []
    selected_parsed = None
    for idx, (name, raw_rows) in enumerate(raw_sheets):
        spec = args.header_row if idx == selected_idx else "auto"
        try:
            parsed = extract_sheet_records(raw_rows, spec)
        except ValueError as exc:
            sys.stderr.write(f"{exc}\n")
            sys.exit(1)
        sheets_meta.append(
            {
                "index": idx,
                "name": name,
                "total_rows": parsed["total_rows"],
                "total_cols": parsed["total_cols"],
                "detected_header_row": parsed["header_row"],
                "header_detection_reason": parsed["header_detection_reason"],
                "data_row_count": len(parsed["rows"]),
                "headers": parsed["headers"],
            }
        )
        if idx == selected_idx:
            selected_parsed = parsed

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
            "data_row_count": len(selected_parsed["rows"]),
        },
        "rows": [] if args.meta_only else selected_parsed["rows"],
    }
    sys.stdout.write(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
