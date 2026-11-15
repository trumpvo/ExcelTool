#!/usr/bin/env python3
"""Kiểm tra lại các dòng NO_MATCH của HSMT: có THẬT SỰ không có trong master không?

Hai đường độc lập:
  (1) phân loại theo chính logic của bộ so khớp: vì sao mỗi dòng không khớp (tên / số thành phần / hàm lượng)
  (2) tìm THẲNG trong chuỗi gốc của master (cột K, L), không qua bộ bóc tách — bắt các sản phẩm mà
      bộ bóc tách bỏ sót (chưa bóc, rule đặc thù, mô tả dài)
Chỉ đọc, không đổi dữ liệu.
"""
import difflib
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.core.matcher import MasterIndex, _name_relation, match_row
from src.core.normalize import base_key, find_quantities, norm_key, to_base, vn_latin_key
from src.core.parser import parse_row
from src.db import connect

CATS = {
 "A": "Input bóc tách thiếu (không có hoạt chất hoặc thiếu hàm lượng)",
 "C": "Tên + số thành phần khớp, HÀM LƯỢNG khác",
 "D": "Chỉ lệch DẠNG MUỐI (hàm lượng khớp)",
 "D2": "Chỉ lệch dạng muối, hàm lượng cũng khác",
 "B": "Khác SỐ THÀNH PHẦN (master có đủ tên nhưng là tổ hợp khác)",
 "B2": "Master chỉ có MỘT PHẦN hoạt chất của input",
 "E": "Tên chỉ thấy trong chuỗi mô tả của sản phẩm phức tạp / chưa bóc",
 "F": "Tên GẦN GIỐNG một tên trong master (nghi sai chính tả)",
 "G": "Tên không có trong master",
}


def amounts_base(ings):
    out = []
    for i in ings:
        a, _ = to_base(i.amount, i.unit)
        out.append(a)
    return out


def main(save=True):
    conn = connect()
    idx = MasterIndex.from_db(conn)
    master = {r["ProductCode"]: r for r in conn.execute(
        "SELECT ProductCode, ProductName, ActiveIngredient K, Strength L FROM ProductMaster")}
    raw_key = {c: vn_latin_key((r["K"] or "") + " " + (r["ProductName"] or "")) for c, r in master.items()}
    all_ing_keys = {}
    for e in idx.entries:
        for i in e.parsed.ingredients:
            if i.name:
                all_ing_keys.setdefault(vn_latin_key(i.name), e.product_code)
    for sp in idx.special:
        for m in sp.members:
            all_ing_keys.setdefault(vn_latin_key(m), sp.product_code)

    rows = conn.execute("SELECT SourceRow, ActiveIngredient D, Strength E FROM InputSample ORDER BY SourceRow").fetchall()
    out = []
    for x in rows:
        p = parse_row(0, x["SourceRow"], x["D"], x["E"])
        r = match_row(p, idx, 0.97, 0.80)
        if r.status != "NO_MATCH":
            continue
        names = [i.name for i in p.ingredients if i.name]
        info = {"row": x["SourceRow"], "D": x["D"], "E": x["E"], "parsed": " ; ".join(
            f"{i.name} {i.amount_display() or '∅'}" for i in p.ingredients), "cat": "", "near": "", "why": ""}
        if not names or any(i.amount is None for i in p.ingredients):
            info["cat"] = "A"; out.append(info); continue

        n_in = len(p.ingredients)
        full = []        # tên đều khớp (cho phép) + đúng số thành phần
        salt_full = []   # như trên nhưng chấp nhận lệch muối
        partial = []     # master có ít nhất 1 hoạt chất (kể cả lệch muối)
        containing = []  # chứa đủ tên (cho phép/muối) nhưng khác số thành phần
        for e in idx.entries:
            ents = e.parsed.ingredients
            ok_all = salt_all = True
            hit_any = False
            for nm in names:
                rel = salt = False
                for en in ents:
                    if _name_relation(nm, en.name, idx.alias):
                        rel = True
                    elif base_key(nm) and base_key(nm) == base_key(en.name):
                        salt = True
                if rel: hit_any = True
                if not rel: ok_all = False
                if not (rel or salt): salt_all = False
                if salt: hit_any = True
            if ok_all and len(ents) == n_in: full.append(e)
            elif salt_all and len(ents) == n_in: salt_full.append(e)
            elif salt_all: containing.append(e)
            elif hit_any: partial.append(e)

        in_amt = sorted(a for a in amounts_base(p.ingredients) if a is not None)

        def strengths(es): return "; ".join(f"[{e.product_code}] {e.strength}" for e in es[:3])

        if full:
            info["cat"] = "C"; info["near"] = strengths(full)
            # nghi vấn: có sản phẩm cùng tập hàm lượng gốc mà vẫn bị loại (R10 tổng/nồng độ?)
            for e in full:
                if sorted(a for a in amounts_base(e.parsed.ingredients) if a is not None) == in_amt:
                    info["why"] = "NGHI: cùng tập hàm lượng gốc nhưng bị loại (tổng ≠ nồng độ?)"; break
        elif salt_full:
            same = any(sorted(a for a in amounts_base(e.parsed.ingredients) if a is not None) == in_amt for e in salt_full)
            info["cat"] = "D" if same else "D2"; info["near"] = strengths(salt_full)
        elif containing:
            info["cat"] = "B"; info["near"] = strengths(containing)
        elif partial:
            info["cat"] = "B2"; info["near"] = strengths(partial)
        else:
            # đường độc lập: tìm thẳng trong chuỗi gốc của master
            keys = [vn_latin_key(n) for n in names]
            hits = [c for c, rk in raw_key.items() if all(k and k in rk for k in keys)]
            if hits:
                info["cat"] = "E"; info["near"] = "; ".join(f"[{c}] {master[c]['ProductName'][:30]}" for c in hits[:3])
            else:
                near = []
                for k in keys:
                    cm = difflib.get_close_matches(k, list(all_ing_keys), n=1, cutoff=0.84)
                    if cm: near.append(f"{k} ~ {cm[0]} [{all_ing_keys[cm[0]]}]")
                if near:
                    info["cat"] = "F"; info["near"] = "; ".join(near)
                else:
                    info["cat"] = "G"
        out.append(info)

    cnt = Counter(i["cat"] for i in out)
    print(f"{len(out)} dòng NO_MATCH\n")
    for k in ["G", "F", "E", "B2", "B", "D", "D2", "C", "A"]:
        print(f"  {cnt.get(k,0):>3}  {k:<3} {CATS[k]}")
    if save:
        from openpyxl import Workbook
        from openpyxl.styles import Alignment, Font, PatternFill
        wb = Workbook(); ws = wb.active; ws.title = "NO_MATCH audit"
        hdr = ["Dòng HSMT", "Nhóm", "Ý nghĩa nhóm", "Hoạt chất (HSMT)", "Hàm lượng (HSMT)", "Tool bóc", "Master gần nhất / ghi chú", "Nghi vấn", "Đ / S", "Ghi chú"]
        ws.append(hdr)
        for c in ws[1]:
            c.font = Font(bold=True); c.fill = PatternFill("solid", fgColor="BDD7EE")
        order = {k: n for n, k in enumerate(["C", "D", "D2", "B", "B2", "E", "F", "A", "G"])}
        for i in sorted(out, key=lambda z: (order[z["cat"]], z["row"])):
            ws.append([i["row"], i["cat"], CATS[i["cat"]], i["D"], i["E"], i["parsed"], i["near"], i["why"], "", ""])
        for col, w in zip("ABCDEFGHIJ", [9, 7, 44, 38, 24, 40, 70, 40, 7, 20]):
            ws.column_dimensions[col].width = w
        for row in ws.iter_rows(min_row=2):
            for c in row: c.alignment = Alignment(wrap_text=True, vertical="top"); c.font = Font(size=9)
        ws.freeze_panes = "A2"; ws.auto_filter.ref = f"A1:J{len(out)+1}"
        Path("reports").mkdir(exist_ok=True); wb.save("reports/no_match_audit.xlsx")
    return out


if __name__ == "__main__":
    main()
