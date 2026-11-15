#!/usr/bin/env python3
"""Chạy đối chiếu bằng dòng lệnh — DÙNG CHUNG core với GUI.

Mục đích: verify lại kết quả bằng đường không qua UI, và chạy hàng loạt.

    python cli.py input.xlsx --sheet Sheet1 --ingredient C --strength D \
                  --start-row 2 --out reports/kq.xlsx
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from src.core.exporter import default_out_name, export_plain, export_with_template
from src.core.models import ST_ERROR, ST_MATCH, ST_NO_MATCH, ST_REVIEW
from src.core.pipeline import run_compare
from src.core.settings import Settings
from src.db import connect, init_schema


def main() -> int:
    p = argparse.ArgumentParser(description="Đối chiếu Excel với ProductMaster")
    p.add_argument("excel", type=Path)
    p.add_argument("--sheet", required=True)
    p.add_argument("--ingredient", required=True, help="cột hoạt chất, vd C")
    p.add_argument("--strength", default="", help="cột hàm lượng, vd D")
    p.add_argument("--start-row", type=int, default=2)
    p.add_argument("--out", type=Path)
    p.add_argument("--template", type=Path)
    p.add_argument("--no-ai", action="store_true")
    a = p.parse_args()

    if not a.excel.exists():
        print(f"Không thấy file: {a.excel}", file=sys.stderr)
        return 1

    s = Settings.load()
    if a.no_ai:
        s.ai_enabled = False

    conn = connect()
    init_schema(conn)
    if conn.execute("SELECT COUNT(*) c FROM ProductMaster").fetchone()["c"] == 0:
        print("ProductMaster rỗng — chạy scripts/import_master.py trước.",
              file=sys.stderr)
        return 2

    cols = {"ActiveIngredient": a.ingredient}
    if a.strength:
        cols["Strength"] = a.strength

    def cb(phase, done, total):
        print(f"\r{phase}: {done}/{total}   ", end="", flush=True)
        return True

    out = run_compare(conn, s, a.excel, a.sheet, cols, a.start_row, progress=cb)
    print()

    c = out.counts()
    print(f"RunId {out.run_id}  |  tổng {len(out.results)}")
    for st, label in [(ST_MATCH, "Khớp"), (ST_REVIEW, "Cần duyệt"),
                      (ST_NO_MATCH, "Không khớp"), (ST_ERROR, "Lỗi")]:
        print(f"  {label:<12} {c.get(st, 0)}")
    if out.ai_stats:
        print("  AI:", out.ai_stats)

    dest = a.out or Path(s.export_dir) / default_out_name(a.excel)
    if a.template:
        export_with_template(out.results, a.template, dest)
    else:
        export_plain(out.results, dest)
    print(f"Đã xuất: {dest}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
