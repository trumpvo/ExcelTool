#!/usr/bin/env python3
"""Xuất phiếu duyệt bóc tách master ra Excel.

Gom theo LÝ DO để duyệt hàng loạt: các ca cùng kiểu nằm cạnh nhau.
Cột 'SỬA ...' để bạn điền giá trị đúng, rồi nạp lại bằng import_master_review.py
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from src.db import connect

COLS = [
    ("ProductCode", "ProductCode", 12),
    ("SeqNo", "Seq", 5),
    ("ProductName", "ProductName  (quy cách thường nằm ở đây)", 34),
    ("ActiveIngredient", "Cột K gốc — ActiveIngredient", 34),
    ("Strength", "Cột L gốc — Strength", 24),
    ("NameRaw", "Tool bóc: tên", 22),
    ("AmountDisp", "Tool bóc: hàm lượng", 17),
    ("SaltForm", "Dạng muối", 16),
]
FIX = [("FixName", "SỬA tên", 20), ("FixAmount", "SỬA hàm lượng", 15),
       ("FixUnit", "SỬA đơn vị", 10), ("FixPer", "SỬA quy cách", 13),
       ("Verdict", "Đ / S", 7), ("Note", "Ghi chú", 24)]


def main() -> int:
    conn = connect()
    rows = conn.execute("""
        SELECT mi.ProductCode, mi.SeqNo, mi.NameRaw, mi.Amount, mi.Unit,
               mi.PerAmount, mi.PerUnit, mi.SaltForm, mi.ReviewNote,
               pm.ProductName, pm.ActiveIngredient, pm.Strength
        FROM MasterIngredient mi
        JOIN ProductMaster pm USING (ProductCode)
        WHERE mi.ReviewStatus = 'PENDING'
        ORDER BY mi.ProductCode, mi.SeqNo""").fetchall()

    # gom theo lý do ĐẦU TIÊN -> các ca cùng kiểu nằm cạnh nhau
    groups = {}
    for r in rows:
        reasons = json.loads(r["ReviewNote"] or "[]")
        key = (reasons[0].split("—")[0].split(":")[0].strip()
               if reasons else "Khác")
        groups.setdefault(key, []).append((r, reasons))

    wb = Workbook(); ws = wb.active; ws.title = "Duyet bóc tách master"
    ws["A1"] = "PHIẾU DUYỆT BÓC TÁCH MASTER DATA"
    ws["A1"].font = Font(bold=True, size=13)
    ws["A2"] = (f"{len(rows)} thành phần cần xem. Điền Đ nếu tool bóc đúng, "
                "S nếu sai (và điền các cột SỬA). Các ca cùng kiểu đã gom nhóm.")
    ws["A2"].font = Font(italic=True, color="666666")

    r = 4
    for gname, items in sorted(groups.items(), key=lambda x: -len(x[1])):
        ws.cell(row=r, column=1, value=f"▸ {gname}   ({len(items)} dòng)")
        ws.cell(row=r, column=1).font = Font(bold=True, size=11)
        ws.cell(row=r, column=1).fill = PatternFill("solid", fgColor="FFF2CC")
        ws.merge_cells(start_row=r, start_column=1, end_row=r,
                       end_column=len(COLS) + len(FIX))
        r += 1
        for j, (_k, label, _w) in enumerate(COLS + FIX, start=1):
            cc = ws.cell(row=r, column=j, value=label)
            cc.font = Font(bold=True, size=9)
            cc.fill = PatternFill("solid",
                                  fgColor="BDD7EE" if j > len(COLS) else "E7E6E6")
            cc.alignment = Alignment(wrap_text=True, vertical="center")
        r += 1
        for row, reasons in items:
            amt = f"{row['Amount'] or ''}{row['Unit'] or ''}"
            if row["PerAmount"]:
                per = "" if row["PerAmount"] in ("1", "1.0") else row["PerAmount"]   # '2mg/ml', không '2mg/1ml'
                amt += f"/{per}{row['PerUnit'] or ''}"
            vals = {**dict(row), "AmountDisp": amt or "(trống)"}
            for j, (k, _l, _w) in enumerate(COLS, start=1):
                cell = ws.cell(row=r, column=j, value=vals.get(k))
                cell.alignment = Alignment(wrap_text=True, vertical="top")
                cell.font = Font(size=9)
            for j in range(len(COLS) + 1, len(COLS) + len(FIX) + 1):
                ws.cell(row=r, column=j).fill = PatternFill("solid",
                                                            fgColor="DDEBF7")
            if len(reasons) > 1:
                ws.cell(row=r, column=len(COLS) + len(FIX)).value = \
                    "; ".join(reasons[1:])[:120]
            r += 1
        r += 1

    for j, (_k, _l, w) in enumerate(COLS + FIX, start=1):
        ws.column_dimensions[get_column_letter(j)].width = w
    ws.freeze_panes = "A5"
    out = Path("reports/master_review.xlsx")
    out.parent.mkdir(exist_ok=True)
    wb.save(out)
    print(f"Đã tạo: {out.resolve()}")
    print(f"  {len(rows)} thành phần, {len(groups)} nhóm lý do")
    for g, items in sorted(groups.items(), key=lambda x: -len(x[1])):
        print(f"    {len(items):>4}  {g}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
