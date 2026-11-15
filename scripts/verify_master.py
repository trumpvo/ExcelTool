#!/usr/bin/env python3
"""Đối chứng ProductMaster với file Excel gốc bằng đường đọc ĐỘC LẬP.

Không dùng lại master_importer: đọc thẳng bằng openpyxl, so từng ô.
Mục đích: nếu importer có bug thì script này phải phát hiện ra.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from openpyxl import load_workbook
from src.config import DB_PATH, MASTER_SHEET, MASTER_START_ROW
from src.db import connect

FIELDS = ["ProductCode", "ProductName", "ActiveIngredient", "Strength"]
COLS = {"ProductCode": 3, "ProductName": 4, "ActiveIngredient": 11, "Strength": 12}


def norm(v):
    if v is None:
        return None
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    s = " ".join(str(v).replace("\xa0", " ").split())
    return s or None


def main(xlsx: Path) -> int:
    wb = load_workbook(xlsx, read_only=True, data_only=True)
    ws = wb[MASTER_SHEET]
    from_file = {}
    for r in range(MASTER_START_ROW, ws.max_row + 1):
        rec = {f: norm(ws.cell(row=r, column=c).value) for f, c in COLS.items()}
        if all(v is None for v in rec.values()):
            continue
        from_file[rec["ProductCode"]] = (rec, r)
    wb.close()

    conn = connect(DB_PATH)
    from_db = {r["ProductCode"]: dict(r) for r in
               conn.execute("SELECT * FROM ProductMaster")}

    print(f"file: {len(from_file)} dòng   db: {len(from_db)} dòng")
    errs = []

    only_file = set(from_file) - set(from_db)
    only_db = set(from_db) - set(from_file)
    if only_file:
        errs.append(f"CÓ TRONG FILE, THIẾU TRONG DB: {sorted(only_file)[:10]}")
    if only_db:
        errs.append(f"CÓ TRONG DB, KHÔNG CÓ TRONG FILE: {sorted(only_db)[:10]}")

    mismatch = 0
    for code in set(from_file) & set(from_db):
        rec, row = from_file[code]
        for f in FIELDS:
            if rec[f] != from_db[code][f]:
                mismatch += 1
                if mismatch <= 10:
                    errs.append(f"  LỆCH row {row} [{code}] {f}: "
                                f"file={rec[f]!r} db={from_db[code][f]!r}")
        if from_db[code]["SourceRow"] != row:
            errs.append(f"  SourceRow sai [{code}]: db={from_db[code]['SourceRow']} file={row}")

    # đối soát số học
    log = conn.execute("SELECT * FROM ImportLog ORDER BY ImportId DESC LIMIT 1").fetchone()
    if log["RowsInserted"] + log["RowsSkipped"] != log["RowsRead"]:
        errs.append("ImportLog không cân: Inserted + Skipped != Read")
    if log["RowsInserted"] != len(from_db):
        errs.append("ImportLog.RowsInserted != số dòng thực trong ProductMaster")

    print(f"ô lệch: {mismatch}")
    if errs:
        print("\n=== FAIL ===")
        for e in errs[:20]:
            print(e)
        return 1
    print("\n=== PASS === DB khớp 100% với file gốc")
    return 0


if __name__ == "__main__":
    xlsx = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("/Users/trungvo/Downloads/products.xlsx")
    raise SystemExit(main(xlsx))
