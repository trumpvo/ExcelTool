#!/usr/bin/env python3
"""Danh sách sản phẩm master CHƯA bóc tách (không có dòng thành phần), phân họ + đề xuất xử lý.

Chỉ ĐỌC, không đổi dữ liệu và không đổi parser. Cột 'Bóc thử' cho thấy kết quả nếu áp luật đề xuất.
"""
import re
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

import src.core.parser as parser
from src.db import connect

HEAD = re.compile(r"^\s*(?:Sau khi hoàn nguyên[^,:]{0,40}[,:]?\s*)?(?:Mỗi|Một)\b[^:]{0,80}?\b(?:có\s+)?(?:chứa|chưa)\b\s*:?\s*", re.I)

FAMILIES = {
 "A": ("A. Thuốc thường — bóc được nếu bỏ tiền tố 'Mỗi ... chứa' ở cả K và L", "C6EFCE",
       "BẬT: bỏ tiền tố mô tả ở K và L rồi bóc như thường. Thuốc thật — HSMT sẽ hỏi."),
 "B": ("B. Thuốc thường — cần luật riêng theo từng ca", "FFEB9C",
       "Luật riêng nhỏ cho từng ca (xem cột Ghi chú). Thuốc thật."),
 "C": ("C. Phân đoạn flavonoid (Daflon, Henex)", "FFEB9C",
       "Luật riêng: 'Các flavonoid biểu thị bằng hesperidin 50mg' -> Diosmin + hesperidin. HSMT r58 cần."),
 "I": ("I. Dịch truyền / amino acid nhiều thành phần", "FCE4D6",
       "Hồ sơ đại diện: Smoflipid -> 'Nhũ dịch lipid' 20%; amino acid -> 'Acid amin'. HSMT r117, r9 hỏi."),
 "D": ("D. Vitamin tổng hợp (Elevit, Berocca)", "D9D9D9",
       "KHÔNG so 'trùng 1 hoạt chất': Vitamin C/E dùng chung sẽ khớp nhầm HSMT r167-168. Hoãn."),
 "E": ("E. Vắc xin", "D9D9D9",
       "Hoãn: HSMT chỉ có 1 dòng (r163 uốn ván), master không có vắc xin đơn. Nếu cần: hồ sơ đại diện theo bệnh."),
 "F": ("F. Dinh dưỡng (Fresubin, Diben...)", "D9D9D9",
       "Hoãn: HSMT không có sản phẩm dinh dưỡng nào."),
 "G": ("G. Mỹ phẩm / trang thiết bị có danh sách thành phần", "DDEBF7",
       "special_rules.json (so tên, bỏ qua hàm lượng) như mỹ phẩm đã làm. Rẻ nhưng HSMT không hỏi."),
 "H": ("H. Mỹ phẩm KHÔNG có cột hoạt chất", "D9D9D9",
       "Không có gì để so tên -> coi như 'không có data'."),
}
ORDER = list("ABCIDEFGH")
NOTES = {
 "coveram": "';' đứng trước '(tương ứng ...)': ngoặc thuộc hoạt chất liền trước, không phải thành phần mới",
 "augmentin es": "'mỗi 5 mL ... chứa 600mg ...': mẫu số lấy từ phần 'mỗi 5 mL' cho mọi hàm lượng",
 "otipax": "K có '4g/100g (4%)': tên bị trống vì số đứng trước từ khoá",
 "glotadol flu": "4 hoạt chất dính liền không có dấu ngăn",
 "cyclo progynova": "2 loại viên (trắng/nâu): K lặp 'Mỗi viên ... chứa' hai lần",
 "estraceptin": "2 loại viên: 'Viên màu trắng có hoạt tính' và 'Viên màu ...'",
 "trelegy": "'chưa' (sai chính tả) thay 'chứa'; hàm lượng đứng trước tên",
 "eylea": "L: 'Aflibercept 40mg/ml tương đương với mỗi lọ chứa ...'",
 "primovist": "L: 'Mỗi ml chứa 0,25mmol tương đương 181,43mg' (mmol/mg ngang hàng)",
 "feiba": "K: '1 lọ feiba 500U sau khi pha...' — đơn vị U",
}


def fam_of(r, A_ok):
    n = (r["ProductName"] or "").lower()
    if not (r["K"] or "").strip() or r["K"] == "None":
        return "H"
    if A_ok:
        return "A"
    if re.search(r"priorix|infanrix|boostrix|prevenar|abrysvo|arexvy|synflorix|rotateq|gardasil|rotarix|imojev|bexsero|shingrix|qdenga|vaxneuvance|twinrix|nimenrix|vắc xin|vaccin", n):
        return "E"
    if re.search(r"tiêu chí kỹ thuật", (r["K"] or "").lower()):
        return "F"
    if re.search(r"vaminolact|aminosteril|nephrosteril|smofkabiven|aminomix|volulyte|smoflipid|ketosteril", n):
        return "I"
    if re.search(r"daflon|henex", n):
        return "C"
    if re.search(r"elevit|berocca", n):
        return "D"
    if re.search(r"saforelle|papilocare|atopiclair|calecim|ialuril", n):
        return "G"
    return "B"


def plausible_either(p, l):
    """Hai cách đếm số lượng bổ sung cho nhau (cách 1 đếm cả mẫu số, cách 2 hiểu '50mcg/ 500mcg' là nồng độ)."""
    if parser.is_plausible(p, l):
        return True
    if not p.ingredients or not all(i.amount is not None for i in p.ingredients):
        return False
    if {"COUNT_MISMATCH", "NO_QUANTITY"} & set(p.warnings):
        return False
    if any(len(i.name) < 3 or len(i.name) > 50 or parser._BAD_NAME.search(i.name) for i in p.ingredients):
        return False
    nq = len(parser._qtys_with_per(l))
    return len(p.ingredients) == nq or (p.pack_amount is not None and len(p.ingredients) == nq - 1)


def main() -> int:
    conn = connect()
    rows = conn.execute("""
        SELECT mps.ProductCode, pm.ProductName, pm.ActiveIngredient K, pm.Strength L
        FROM MasterParseStatus mps JOIN ProductMaster pm USING (ProductCode)
        WHERE mps.Status = 'NEEDS_REVIEW'
          AND NOT EXISTS (SELECT 1 FROM MasterIngredient mi WHERE mi.ProductCode = mps.ProductCode)
        ORDER BY mps.ProductCode""").fetchall()

    items = []
    for r in rows:
        K = r["K"] if r["K"] not in (None, "None") else ""
        L = r["L"] if r["L"] not in (None, "None") else ""
        trial = None
        for K2, L2 in [(K, L), (K, HEAD.sub("", L)), (HEAD.sub("", K), HEAD.sub("", L)), (HEAD.sub("", K), L)]:
            p = parser._parse_row(0, 0, K2, L2, gate=False)
            if plausible_either(p, L2):
                trial = p
                break
        fam = fam_of(r, trial is not None)
        items.append((fam, r, trial))
    items.sort(key=lambda x: (ORDER.index(x[0]), x[1]["ProductCode"]))

    cols = [("STT", 5), ("Họ sản phẩm", 30), ("ProductCode", 12), ("ProductName", 32),
            ("ActiveIngredient (cột K)", 42), ("Strength (cột L)", 42),
            ("Bóc thử (nếu áp luật đề xuất)", 46), ("Đề xuất / ghi chú ca", 52), ("Đ / S", 7), ("Bạn ghi chú", 24)]
    wb = Workbook(); ws = wb.active; ws.title = "90 san pham"
    ws["A1"] = f"{len(items)} SẢN PHẨM MASTER CHƯA BÓC TÁCH — phân họ và đề xuất cách xử lý"
    ws["A1"].font = Font(bold=True, size=13)
    ws["A2"] = ("Input (HSMT) luôn là tên hoạt chất chung + hàm lượng đơn giản, không có mô tả dài; "
                "khó khăn nằm ở phía master. Cột 'Bóc thử' chỉ có ở họ A.")
    ws["A2"].font = Font(italic=True, color="666666")
    for j, (label, w) in enumerate(cols, start=1):
        c = ws.cell(row=4, column=j, value=label)
        c.font = Font(bold=True, size=10); c.fill = PatternFill("solid", fgColor="BDD7EE")
        c.alignment = Alignment(wrap_text=True, vertical="center")
        ws.column_dimensions[get_column_letter(j)].width = w
    for n, (fam, r, trial) in enumerate(items, start=1):
        title, color, rule = FAMILIES[fam]
        note = next((v for k, v in NOTES.items() if k in (r["ProductName"] or "").lower()), "")
        prev = " ; ".join(f"{i.name} {i.amount_display() or '∅'}" for i in trial.ingredients) if trial else ""
        vals = [n, title, r["ProductCode"], r["ProductName"], r["K"], r["L"], prev,
                (note + " | " if note else "") + rule]
        for j, v in enumerate(vals, start=1):
            c = ws.cell(row=4 + n, column=j, value=v)
            c.alignment = Alignment(wrap_text=True, vertical="top"); c.font = Font(size=9)
        ws.cell(row=4 + n, column=2).fill = PatternFill("solid", fgColor=color)
    ws.freeze_panes = "A5"
    ws.auto_filter.ref = f"A4:{get_column_letter(len(cols))}{4 + len(items)}"
    out = Path("reports/unparsed_products.xlsx"); out.parent.mkdir(exist_ok=True); wb.save(out)

    cnt = Counter(f for f, *_ in items)
    print(f"Đã tạo: {out.resolve()}  ({len(items)} sản phẩm)")
    for f in ORDER:
        print(f"  {cnt[f]:>3}  {FAMILIES[f][0]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
