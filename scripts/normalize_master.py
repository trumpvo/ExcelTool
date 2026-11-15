#!/usr/bin/env python3
"""Chuẩn hoá ProductMaster -> MasterIngredient.

    python3 scripts/normalize_master.py [--fresh]
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.core.master_normalizer import normalize_master
from src.db import connect, init_schema


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fresh", action="store_true",
                    help="bỏ qua kết quả người đã duyệt, bóc lại từ đầu")
    a = ap.parse_args()

    conn = connect()
    init_schema(conn)
    s = normalize_master(conn, keep_reviewed=not a.fresh)

    print("=== CHUẨN HOÁ MASTER ===")
    print(f"  Sản phẩm           : {s['products']}")
    print(f"    OK               : {s['products_ok']}")
    print(f"    cần duyệt        : {s['products_review']}")
    print(f"    không có data    : {s['products_nodata']}")
    print(f"  Thành phần         : {s['ingredients']}")
    print(f"    OK               : {s['ok']}")
    print(f"    PENDING (duyệt)  : {s['pending']}")
    print(f"    giữ từ lần duyệt : {s['kept_reviewed']}")
    print(f"  Mốc quy đổi        : {s['equivalents']}")
    print(f"  Rule đặc thù       : {s['special']} sản phẩm (1 dòng/ProductCode)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
