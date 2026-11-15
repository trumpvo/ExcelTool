#!/usr/bin/env python3
"""Nạp file input mẫu vào bảng tạm InputSample để phân tích/test.

    python3 scripts/load_input_sample.py <file.xlsx> --sheet "..." --start-row 6
"""
import argparse
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.core.excel_reader import read_rows, sha256_of
from src.db import connect, init_schema

COLS = {
    "Stt": "A", "LotCode": "B", "DrugCode": "C",
    "ActiveIngredient": "D", "Strength": "E",
    "Route": "F", "DosageForm": "G", "UnitOfMeasure": "H", "DrugGroup": "K",
}


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("excel", type=Path)
    p.add_argument("--sheet", required=True)
    p.add_argument("--start-row", type=int, default=6)
    p.add_argument("--replace", action="store_true",
                   help="xoá sạch InputSample trước khi nạp")
    a = p.parse_args()

    conn = connect()
    init_schema(conn)
    rows = read_rows(a.excel, a.sheet, COLS, a.start_row)
    # chỉ giữ dòng thực sự là data (STT là số)
    rows = [r for r in rows if (r.get("Stt") or "").strip().isdigit()]

    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    sha = sha256_of(a.excel)
    with conn:
        if a.replace:
            conn.execute("DELETE FROM InputSample")
        conn.executemany(
            """INSERT INTO InputSample (SourceFile,SourceSha256,SheetName,SourceRow,
                 Stt,LotCode,DrugCode,ActiveIngredient,Strength,Route,DosageForm,
                 UnitOfMeasure,DrugGroup,LoadedAt)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            [(str(a.excel), sha, a.sheet, r["SourceRow"], r.get("Stt"),
              r.get("LotCode"), r.get("DrugCode"), r.get("ActiveIngredient"),
              r.get("Strength"), r.get("Route"), r.get("DosageForm"),
              r.get("UnitOfMeasure"), r.get("DrugGroup"), now) for r in rows])

    n = conn.execute("SELECT COUNT(*) c FROM InputSample").fetchone()["c"]
    print(f"Nạp {len(rows)} dòng  |  InputSample hiện có {n} dòng")
    print(f"sha256 {sha[:16]}…  sheet {a.sheet!r}  từ row {a.start_row}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
