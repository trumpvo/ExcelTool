#!/usr/bin/env python3
"""Nạp master data từ file Excel vào ProductMaster.

    python3 scripts/import_master.py <đường_dẫn.xlsx> [--sheet Products] [--start-row 4]
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.config import MASTER_COLUMN_MAP, MASTER_SHEET, MASTER_START_ROW, DB_PATH
from src.db import connect, init_schema
from src.core.master_store import import_and_normalize


def main() -> int:
    p = argparse.ArgumentParser(description="Nạp master data vào ProductMaster")
    p.add_argument("excel", type=Path, help="đường dẫn file .xlsx")
    p.add_argument("--sheet", default=MASTER_SHEET)
    p.add_argument("--start-row", type=int, default=MASTER_START_ROW)
    p.add_argument("--db", type=Path, default=DB_PATH)
    args = p.parse_args()

    if not args.excel.exists():
        print(f"Không thấy file: {args.excel}", file=sys.stderr)
        return 1

    conn = connect(args.db)
    init_schema(conn)
    try:
        res = import_and_normalize(conn, args.excel, args.sheet, args.start_row)
    except RuntimeError as e:
        print(f"NẠP THẤT BẠI: {e}", file=sys.stderr)
        return 2

    print(f"DB            : {args.db}")
    print(f"Sheet         : {args.sheet}   (data từ row {args.start_row})")
    print(f"Mapping       : " + ", ".join(f"{v}->{k}" for k, v in MASTER_COLUMN_MAP.items()))
    print(f"ImportId      : {res['import_id']}")
    print(f"Đã nạp        : {res['inserted']} dòng")
    print(f"Bị loại       : {res['rejected']} dòng")
    n = res["normalize"]
    print(f"Chuẩn hoá     : {n['products']} sản phẩm -> {n['ingredients']} thành phần, giữ {n['kept_reviewed']} dòng đã duyệt")
    for k, v in res["stats"].items():
        print(f"  {k:26}: {v}")
    if res["rejects"]:
        print("\nCác dòng bị loại (tối đa 20):")
        for x in res["rejects"][:20]:
            print(f"  row {x['SourceRow']:>4}  {x['Reason']}")
            print(f"        {x['RawValues'][:140]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
