"""Đọc master data từ Excel -> bảng ProductMaster.

Nguyên tắc:
  - Chỉ chuẩn hoá KHOẢNG TRẮNG (NBSP, tab, xuống dòng, space kép, strip).
    Không sửa nội dung, không đoán kiểu, không tự chuẩn hoá tên hoạt chất.
  - Không im lặng bỏ dòng nào: mọi dòng bị loại đều ghi vào ImportReject.
  - Công thức chưa có giá trị cache -> DỪNG, không coi là ô rỗng.
  - Nạp lại = thay toàn bộ (master là ảnh chụp danh mục), chạy trong 1 transaction.
"""
import hashlib
import json
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from openpyxl import load_workbook

from src.core.xlsx_safe import tolerant
from openpyxl.utils import column_index_from_string

from src.config import (
    MASTER_COLUMN_MAP,
    MASTER_REQUIRED,
    MASTER_SHEET,
    MASTER_START_ROW,
)

# ký tự ẩn cần gỡ: zero-width space, BOM, zero-width non-joiner
_INVISIBLE = dict.fromkeys(map(ord, "​‌﻿"), None)
_ERROR_CELLS = {"#N/A", "#REF!", "#VALUE!", "#DIV/0!", "#NAME?", "#NULL!", "#NUM!"}


def clean(value) -> Optional[str]:
    """Chuẩn hoá khoảng trắng. Trả None nếu rỗng sau khi chuẩn hoá."""
    if value is None:
        return None
    # số nguyên lưu dạng float (Excel hay làm vậy) -> bỏ đuôi .0
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    s = str(value)
    s = s.replace("\xa0", " ").translate(_INVISIBLE)
    s = re.sub(r"\s+", " ", s).strip()
    return s or None


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _assert_no_uncached_formula(path: Path, sheet: str, col_idx: Dict[str, int],
                                start_row: int) -> None:
    """Bẫy kinh điển: file do tool sinh ra, ô công thức chưa từng được Excel tính
    -> data_only=True trả None. Nếu im lặng coi là rỗng thì mất data mà không ai biết."""
    wb_v = load_workbook(path, read_only=True, data_only=True)
    wb_f = load_workbook(path, read_only=True, data_only=False)
    try:
        ws_v, ws_f = wb_v[sheet], wb_f[sheet]
        bad: List[str] = []
        for (rv, rf) in zip(
            ws_v.iter_rows(min_row=start_row), ws_f.iter_rows(min_row=start_row)
        ):
            for field, ci in col_idx.items():
                if ci - 1 >= len(rf):
                    continue
                cf = rf[ci - 1]
                if cf.data_type == "f" and rv[ci - 1].value is None:
                    bad.append(f"{cf.coordinate} ({field})")
                    if len(bad) >= 10:
                        raise RuntimeError(
                            "File có ô công thức CHƯA CÓ giá trị cache: "
                            + ", ".join(bad)
                            + " ... — mở file bằng Excel và Save lại, "
                            "hoặc export ra values, rồi nạp lại."
                        )
        if bad:
            raise RuntimeError(
                "File có ô công thức CHƯA CÓ giá trị cache: " + ", ".join(bad)
            )
    finally:
        wb_v.close()
        wb_f.close()


@tolerant
def read_master(path: Path, sheet: str = MASTER_SHEET,
                start_row: int = MASTER_START_ROW,
                column_map: Optional[Dict[str, str]] = None
                ) -> Tuple[List[dict], List[dict], dict]:
    """Đọc file -> (rows hợp lệ, rows bị loại, thống kê). Không đụng DB."""
    column_map = column_map or MASTER_COLUMN_MAP
    col_idx = {f: column_index_from_string(c) for f, c in column_map.items()}

    _assert_no_uncached_formula(path, sheet, col_idx, start_row)

    wb = load_workbook(path, read_only=True, data_only=True)
    try:
        if sheet not in wb.sheetnames:
            raise RuntimeError(
                f"Không có sheet {sheet!r}. Sheet hiện có: {wb.sheetnames}"
            )
        ws = wb[sheet]
        rows: List[dict] = []
        rejects: List[dict] = []
        seen: Dict[str, int] = {}
        stats = {"cells_whitespace_fixed": 0, "error_cells": 0, "rows_scanned": 0}

        for r_i, row in enumerate(ws.iter_rows(min_row=start_row), start=start_row):
            stats["rows_scanned"] += 1
            raw = {
                f: (row[ci - 1].value if ci - 1 < len(row) else None)
                for f, ci in col_idx.items()
            }
            rec = {}
            for f, v in raw.items():
                c = clean(v)
                if c is not None and c in _ERROR_CELLS:
                    stats["error_cells"] += 1
                    c = None
                if isinstance(v, str) and c is not None and c != v:
                    stats["cells_whitespace_fixed"] += 1
                rec[f] = c

            raw_json = json.dumps(
                {k: (str(v) if v is not None else None) for k, v in raw.items()},
                ensure_ascii=False,
            )

            if all(v is None for v in rec.values()):
                continue  # dòng trống hoàn toàn -> không phải lỗi, bỏ qua im lặng

            missing = [f for f in MASTER_REQUIRED if not rec.get(f)]
            if missing:
                rejects.append({"SourceRow": r_i,
                                "Reason": "MISSING_" + "_".join(missing).upper(),
                                "RawValues": raw_json})
                continue

            code = rec["ProductCode"]
            if code in seen:
                rejects.append({"SourceRow": r_i,
                                "Reason": f"DUPLICATE_CODE (trùng row {seen[code]})",
                                "RawValues": raw_json})
                continue

            seen[code] = r_i
            rec["SourceRow"] = r_i
            rows.append(rec)

        return rows, rejects, stats
    finally:
        wb.close()


def import_master(conn: sqlite3.Connection, path: Path,
                  sheet: str = MASTER_SHEET,
                  start_row: int = MASTER_START_ROW,
                  column_map: Optional[Dict[str, str]] = None) -> dict:
    """Nạp master vào DB, thay toàn bộ ProductMaster. Chạy trong 1 transaction."""
    path = Path(path)
    column_map = column_map or MASTER_COLUMN_MAP
    rows, rejects, stats = read_master(path, sheet, start_row, column_map)

    with conn:  # commit nếu ok, rollback nếu có exception
        cur = conn.execute(
            """INSERT INTO ImportLog
               (ImportedAt, SourcePath, SourceSha256, SheetName, StartRow,
                ColumnMap, RowsRead, RowsInserted, RowsSkipped, Notes)
               VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (
                datetime.now(timezone.utc).isoformat(timespec="seconds"),
                str(path), sha256_of(path), sheet, start_row,
                json.dumps(column_map, ensure_ascii=False),
                len(rows) + len(rejects), len(rows), len(rejects),
                json.dumps(stats, ensure_ascii=False),
            ),
        )
        import_id = cur.lastrowid

        # ĐỒNG BỘ TẠI CHỖ (không DELETE-hết-rồi-INSERT): các bảng chuẩn hoá (MasterIngredient...) tham
        # chiếu ProductMaster qua khoá ngoại, và công người đã duyệt nằm ở đó. Dòng còn trong file được
        # cập nhật; dòng không còn trong file bị xoá cùng dữ liệu chuẩn hoá của nó.
        old_codes = {r[0] for r in conn.execute("SELECT ProductCode FROM ProductMaster")}
        new_codes = {r["ProductCode"] for r in rows}
        gone = sorted(old_codes - new_codes)
        for table in ("MasterSpecialRule", "MasterEquivalent", "MasterIngredient", "MasterParseStatus"):
            conn.executemany(f"DELETE FROM {table} WHERE ProductCode = ?", [(c,) for c in gone])
        conn.executemany("DELETE FROM ProductMaster WHERE ProductCode = ?", [(c,) for c in gone])
        conn.executemany(
            """INSERT INTO ProductMaster
               (ProductCode, ProductName, ActiveIngredient, Strength,
                SourceRow, ImportId)
               VALUES (?,?,?,?,?,?)
               ON CONFLICT(ProductCode) DO UPDATE SET
                 ProductName = excluded.ProductName,
                 ActiveIngredient = excluded.ActiveIngredient,
                 Strength = excluded.Strength,
                 SourceRow = excluded.SourceRow,
                 ImportId = excluded.ImportId""",
            [(r["ProductCode"], r["ProductName"], r["ActiveIngredient"],
              r["Strength"], r["SourceRow"], import_id) for r in rows],
        )
        conn.executemany(
            """INSERT INTO ImportReject (ImportId, SourceRow, Reason, RawValues)
               VALUES (?,?,?,?)""",
            [(import_id, x["SourceRow"], x["Reason"], x["RawValues"])
             for x in rejects],
        )

    return {"import_id": import_id, "inserted": len(rows),
            "rejected": len(rejects), "stats": stats, "rejects": rejects}
