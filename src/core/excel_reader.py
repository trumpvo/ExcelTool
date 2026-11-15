"""Đọc file Excel input. Không chứa logic đối chiếu.

Dùng openpyxl read_only. Mọi giá trị trả về đã chuẩn hoá khoảng trắng,
nội dung giữ nguyên văn.
"""
from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from openpyxl import load_workbook
from openpyxl.utils import column_index_from_string, get_column_letter

from src.core.normalize import clean_ws
from src.core.xlsx_safe import tolerant

ERROR_CELLS = {"#N/A", "#REF!", "#VALUE!", "#DIV/0!", "#NAME?", "#NULL!", "#NUM!"}


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


@tolerant
def list_sheets(path: Path) -> List[str]:
    """Tên các sheet — để đổ vào dropdown trên UI."""
    wb = load_workbook(path, read_only=True, data_only=True)
    try:
        return list(wb.sheetnames)
    finally:
        wb.close()


@tolerant
def peek(path: Path, sheet: str, n_rows: int = 12,
         max_cols: int = 30) -> Tuple[List[str], List[List[str]]]:
    """Xem trước đầu sheet: (nhãn cột A,B,C..., các dòng đầu).

    Dùng cho bước map cột trên UI — user nhìn thấy data thật rồi mới chọn.
    """
    wb = load_workbook(path, read_only=True, data_only=True)
    try:
        ws = wb[sheet]
        ncol = min(ws.max_column or max_cols, max_cols)
        headers = [get_column_letter(c) for c in range(1, ncol + 1)]
        out: List[List[str]] = []
        for i, row in enumerate(ws.iter_rows(min_row=1, max_row=n_rows,
                                             max_col=ncol)):
            out.append([clean_ws(c.value) for c in row])
            if i + 1 >= n_rows:
                break
        return headers, out
    finally:
        wb.close()


@tolerant
def guess_columns(path: Path, sheet: str, header_row: int = 1
                  ) -> Dict[str, Optional[str]]:
    """Đoán cột hoạt chất / hàm lượng từ tiêu đề. Chỉ là GỢI Ý — user xác nhận."""
    hints = {
        "ActiveIngredient": ("hoạt chất", "hoat chat", "active ingredient",
                             "ingredient", "duoc chat", "dược chất"),
        "Strength": ("nồng độ", "nong do", "hàm lượng", "ham luong",
                     "strength", "concentration"),
        "ProductName": ("tên thuốc", "ten thuoc", "product name", "tên sp"),
        "ProductCode": ("mã sản phẩm", "ma san pham", "product code", "mã sp"),
    }
    wb = load_workbook(path, read_only=True, data_only=True)
    try:
        ws = wb[sheet]
        found: Dict[str, Optional[str]] = {k: None for k in hints}
        for row in ws.iter_rows(min_row=1, max_row=max(header_row, 5)):
            for cell in row:
                txt = clean_ws(cell.value).lower()
                if not txt:
                    continue
                for field, keys in hints.items():
                    if found[field] is None and any(k in txt for k in keys):
                        found[field] = get_column_letter(cell.column)
        return found
    finally:
        wb.close()


@tolerant
def read_rows(path: Path, sheet: str, column_map: Dict[str, str],
              start_row: int) -> List[dict]:
    """Đọc data theo mapping cột. Trả list dict + SourceRow.

    column_map: {"ActiveIngredient": "C", "Strength": "D", ...}
    """
    col_idx = {f: column_index_from_string(c) for f, c in column_map.items() if c}
    wb = load_workbook(path, read_only=True, data_only=True)
    try:
        if sheet not in wb.sheetnames:
            raise RuntimeError(f"Không có sheet {sheet!r}. Có: {wb.sheetnames}")
        ws = wb[sheet]
        out: List[dict] = []
        for r_i, row in enumerate(ws.iter_rows(min_row=start_row), start=start_row):
            rec = {}
            for f, ci in col_idx.items():
                v = row[ci - 1].value if ci - 1 < len(row) else None
                if isinstance(v, float) and v.is_integer():
                    v = int(v)
                s = clean_ws(v)
                rec[f] = None if (not s or s in ERROR_CELLS) else s
            if all(v is None for v in rec.values()):
                continue
            rec["SourceRow"] = r_i
            out.append(rec)
        return out
    finally:
        wb.close()
