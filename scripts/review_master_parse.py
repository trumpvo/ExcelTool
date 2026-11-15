#!/usr/bin/env python3
"""Rà soát ĐỘC LẬP kết quả bóc tách master: record nào MẠNH, record nào chưa đảm bảo.

Độc lập = không dùng lại logic parser để tự chấm chính nó. Với mỗi sản phẩm, lấy chuỗi gốc (cột K, L,
tên) rồi tự rút MỌI cặp <số><đơn vị> bằng regex riêng, đối chiếu với những gì bảng chuẩn hoá ĐÃ LƯU
(bảng mà matcher thật sự đọc). Chiều thuận: số trong chuỗi gốc có được ghi nhận không? Chiều ngược: số
đã lưu có thật sự nằm trong chuỗi gốc không? Thêm: tên có nằm trong chuỗi gốc, số thành phần, mốc quy đổi...

Phân hạng:
  MẠNH      không cờ nào
  CẦN LƯỚT  chỉ có cờ mềm (thường là ghi chú trong ngoặc, quyết định đã chốt) — liếc là đủ
  YẾU       có cờ cứng — có thể SAI hàm lượng/tên → phải duyệt
  RULE      sản phẩm theo rule đặc thù / hồ sơ đại diện (người dùng đã chốt, so theo rule riêng)
  KHÔNG DỮ LIỆU  không có thông tin để đối chiếu
Chỉ đọc DB, ghi reports/master_parse_review.xlsx.
"""
import json
import re
import sys
from collections import Counter
from decimal import Decimal, InvalidOperation
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import openpyxl
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

from src.core import master_store
from src.core.normalize import base_key, norm_key, vn_latin_key
from src.db import connect

UNITS = r"(?:mcg|µg|μg|ug|mg|kg|gam|g|ml|l|iu|ui|%|mmol|mol|umol|usp|u)"
RE_Q = re.compile(rf"(?<![\w.,])(\d+(?:[.,]\d+)*)\s*({UNITS})(?![a-zà-ỹ])", re.I)
RE_SALT_CTX = re.compile(r"(dưới\s+dạng|ở\s+dạng|dạng|as)\s*[^()]*$", re.I)


_MASS = {"mcg": 1, "µg": 1, "μg": 1, "ug": 1, "mg": 1000, "g": 1e6, "gam": 1e6, "kg": 1e9}
_VOL = {"ml": 1, "l": 1000}


def _fam(u):
    u = (u or "").lower()
    if u in _MASS: return "mass"
    if u in _VOL: return "volume"
    if u in ("iu", "ui"): return "iu"
    if u == "%": return "percent"
    return u or "?"


def _base(v, u):
    u = (u or "").lower()
    x = float(Decimal(str(v)))
    return x * (_MASS.get(u) or _VOL.get(u) or 1)


def _near(a, b):
    return abs(a - b) <= 0.001 * max(abs(a), abs(b), 1e-9)


def _vals(token: str):
    """Các giá trị số khả dĩ của một token ('750,000' có thể là 750 hoặc 750000)."""
    out = set()
    t = token
    cands = {t.replace(",", "."), t.replace(",", "")}
    if t.count(",") + t.count(".") > 1:
        cands.add(t.replace(".", "").replace(",", "."))
        cands.add(t.replace(",", "").replace(".", ""))
    for c in cands:
        try:
            out.add(Decimal(c).normalize())
        except InvalidOperation:
            pass
    return out


def paren_depth_map(s: str):
    d, out = 0, []
    for ch in s:
        if ch == "(":
            d += 1
        out.append(d)
        if ch == ")":
            d = max(0, d - 1)
    return out


def raw_quantities(text: str):
    """[(giá trị khả dĩ, đơn vị, trong_ngoặc?, ngữ cảnh muối?, nguyên văn)]"""
    depth = paren_depth_map(text)
    res = []
    for m in RE_Q.finditer(text):
        before = text[:m.start()]
        in_p = depth[m.start()] > 0
        salt_ctx = bool(in_p and RE_SALT_CTX.search(before[before.rfind("("):]))
        res.append((_vals(m.group(1)), m.group(2).lower(), in_p, salt_ctx, m.group(0)))
    return res


def captured_values(ings, eqs, pack):
    s = set()
    for i in ings:
        for v in (i["Amount"], i["PerAmount"]):
            if v not in (None, ""):
                s.add(Decimal(v).normalize())
    for e in eqs:
        for v in (e["Amount"], e["PerAmount"]):
            if v not in (None, ""):
                s.add(Decimal(v).normalize())
    if pack:
        s.add(Decimal(pack).normalize())
    return s


def main() -> int:
    conn = connect()
    master_store.ensure_fresh(conn)
    prods = {r["ProductCode"]: r for r in conn.execute(
        "SELECT ProductCode, ProductName, ActiveIngredient K, Strength L, SourceRow FROM ProductMaster")}
    ings, eqs = {}, {}
    for r in conn.execute("SELECT * FROM MasterIngredient ORDER BY ProductCode, SeqNo"):
        ings.setdefault(r["ProductCode"], []).append(r)
    for r in conn.execute("SELECT * FROM MasterEquivalent ORDER BY ProductCode, SeqNo, EqNo"):
        eqs.setdefault(r["ProductCode"], []).append(r)
    status = {r["ProductCode"]: r for r in conn.execute("SELECT * FROM MasterParseStatus")}
    special = {r["ProductCode"] for r in conn.execute("SELECT ProductCode FROM MasterSpecialRule")}
    reps = set(master_store.load_rules_reps()) if hasattr(master_store, "load_rules_reps") else set()
    from src.core.special_rules import load_representatives
    reps = {str(k) for k in load_representatives()}

    out = []
    for code, p in prods.items():
        K, L, N = p["K"] or "", p["L"] or "", p["ProductName"] or ""
        raw = f"{K} || {L}"
        st = status.get(code)
        I = [i for i in ings.get(code, []) if i["Basis"] != "special"]
        E = eqs.get(code, [])
        hard, soft = [], []
        grade = None

        if code in special:
            grade = "RULE"; soft.append("rule đặc thù — so theo danh sách hoạt chất, bỏ qua hàm lượng")
        elif code in reps:
            grade = "RULE"; soft.append("hồ sơ đại diện (người dùng chốt)")
        elif not I:
            grade = "KHÔNG DỮ LIỆU"
            hard.append("không bóc được thành phần nào" if (K.strip() or L.strip()) else "cả K và L đều trống")
        else:
            # --- tên ---
            kn = norm_key(K) + " " + norm_key(L) + " " + norm_key(N)
            for i in I:
                if not norm_key(i["NameRaw"]) or norm_key(i["NameRaw"]) not in kn:
                    hard.append(f"tên '{i['NameRaw'][:30]}' không nằm trong chuỗi gốc")
                if i["Amount"] in (None, ""):
                    hard.append(f"'{i['NameRaw'][:30]}' không có hàm lượng")
                if len(i["NameRaw"]) > 90:
                    hard.append(f"tên quá dài ({len(i['NameRaw'])} ký tự)")
                elif len(i["NameRaw"]) > 60:
                    soft.append(f"tên dài ({len(i['NameRaw'])} ký tự)")
                if len(re.findall(r"[A-Za-zÀ-ỹ]", i["NameRaw"])) < 3:
                    hard.append(f"tên gần như không có chữ '{i['NameRaw'][:30]}'")
            keys = [norm_key(i["NameRaw"]) for i in I]
            if len(set(keys)) < len(keys) and code not in ("21251232",):
                soft.append("trùng tên giữa các thành phần (ca ghép đôi đã chốt?)")

            # --- số: chiều thuận ---
            cap = captured_values(I, E, st["PackAmount"] if st else None)
            # K và L: dùng nguyên chuỗi; tính cả số trong tên sản phẩm chỉ để nhận diện quy cách
            rq = raw_quantities(K) + raw_quantities(L)
            salt_unrecorded = []
            for vals, unit, in_p, salt_ctx, txt in rq:
                if vals & cap:
                    continue
                if salt_ctx:
                    salt_unrecorded.append(vals)    # khối lượng dạng muối — không phải hàm lượng (đã chốt); xét riêng bên dưới
                    continue
                pos = (K + " || " + L).find(txt)
                ctx = (K + " || " + L)[max(0, pos - 16):pos].lower() if pos >= 0 else ""
                if unit in ("ml", "l") or (unit in ("g", "gam", "kg") and re.search(r"mỗi|hộp|gói|tuýp|chai|lọ|túi|ống|bơm", ctx)):
                    soft.append(f"quy cách/thể tích '{txt}' chưa lưu (ưu tiên 2, không bắt buộc)")
                    continue
                (soft if in_p else hard).append(
                    f"số {'trong ngoặc ' if in_p else ''}'{txt}' không được ghi nhận")
            # --- số: chiều ngược ---
            allraw = set()
            for vals, *_ in raw_quantities(K + " " + L + " " + N):
                allraw |= vals
            for v in cap:
                if v == 1:
                    continue
                if v not in allraw and not any(abs(v - a) / (abs(a) or 1) < Decimal("0.0001") for a in allraw):
                    soft.append(f"số đã lưu {v} không thấy trong chuỗi gốc (quy đổi/suy ra?)")
            # --- đối chiếu SỐ TRONG TÊN SẢN PHẨM (độc lập với K/L): tên thường ghi hàm lượng bán ra ---
            # Số trong tên được coi là "giải thích được" nếu: bằng một số đã lưu (sau quy đổi đơn vị) |
            # bằng TỔNG các hàm lượng cùng loại (Augmentin 625 = 500+125) | bằng nồng độ × thể tích trong tên.
            name_q = raw_quantities(N)
            stored = []                     # (họ đơn vị, giá trị gốc)
            for i in I:
                if i["Amount"]:
                    stored.append((_fam(i["Unit"]), _base(i["Amount"], i["Unit"])))
            for e in E:
                if e["Amount"]:
                    stored.append((_fam(e["Unit"]), _base(e["Amount"], e["Unit"])))
            sums = {}
            for i in I:
                if i["Amount"] and not i["PerAmount"]:
                    f = _fam(i["Unit"])
                    sums[f] = sums.get(f, 0) + _base(i["Amount"], i["Unit"])
            vols = [_base(next(iter(v)), u) for v, u, *_ in name_q if _fam(u) == "volume"]
            concs = [_base(i["Amount"], i["Unit"]) / max(_base(i["PerAmount"], i["PerUnit"]), 1e-12)
                     for i in I if i["Amount"] and i["PerAmount"] and _fam(i["Unit"]) == "mass"
                     and _fam(i["PerUnit"]) == "volume"]
            unexplained = []
            for v, u, _p, _s, t in name_q:
                f = _fam(u)
                if f not in ("mass", "iu", "percent"):
                    continue
                x = _base(next(iter(v)), u)
                ok = any(sf == f and _near(sv, x) for sf, sv in stored) or _near(sums.get(f, -1), x) \
                    or any(_near(c * vol, x) for c in concs for vol in vols)
                if not ok:
                    unexplained.append((t, v))
            if unexplained:
                salt_vals = set().union(*salt_unrecorded) if salt_unrecorded else set()
                if any(vals & salt_vals for _t, vals in unexplained):
                    hard.append("số trong tên SP (" + ", ".join(t for t, _ in unexplained) +
                                ") trùng số trong ngoặc 'dưới dạng' nhưng đã lưu số khác — nghi lưu NHẦM khối lượng muối thay vì hàm lượng")
                else:
                    soft.append("số trong tên SP chưa giải thích được: " + ", ".join(t for t, _ in unexplained))
            # --- thứ tự ghép tên—hàm lượng (chỉ sản phẩm nhiều thành phần): dãy số trong TÊN SP phải cùng thứ tự ---
            if len([i for i in I if i["Amount"] and not i["PerAmount"]]) >= 2:
                seq_name = [_base(next(iter(v)), u) for v, u, *_ in name_q if _fam(u) == "mass"]
                seq_st = [_base(i["Amount"], i["Unit"]) for i in I if i["Amount"] and _fam(i["Unit"]) == "mass"]
                if len(seq_name) == len(seq_st) >= 2 and sorted(seq_name) == sorted(seq_st) \
                        and any(not _near(a, b) for a, b in zip(seq_name, seq_st)):
                    soft.append("thứ tự hàm lượng trong TÊN SP khác thứ tự thành phần (thường chỉ là thứ tự thương hiệu — liếc cho chắc)")
            # --- trộn nồng độ/tổng giữa các thành phần của CÙNG sản phẩm (R10: hai trục không so lẫn nhau) ---
            if len(I) >= 2 and len({bool(i["PerAmount"]) for i in I}) > 1:
                hard.append("thành phần TRỘN nồng độ (x/y) và tổng — input ghi cùng kiểu sẽ không khớp thành phần còn lại")
            # --- tên có chú thích trong ngoặc: input không kèm chú thích sẽ bị coi KHÁC TÊN ---
            for i in I:
                if "(" in i["NameRaw"]:
                    soft.append(f"tên có chú thích trong ngoặc '{i['NameRaw'][:40]}' — input không kèm chú thích sẽ KHÁC TÊN")
                    break
            # --- mốc quy đổi ---
            n_kw = len(re.findall(r"tương\s+(?:đương|ứng)|equivalent", K + " " + L, re.I))
            if n_kw and not E:
                soft.append("chuỗi gốc có 'tương đương/tương ứng' nhưng không lưu mốc quy đổi")
            # --- cột K vs L ---
            warns = set()
            for i in I:
                try:
                    warns |= set(json.loads(i["Warnings"] or "[]"))
                except ValueError:
                    pass
            if "AMOUNT_FROM_STRENGTH_COLUMN" in warns or "COLUMN_CONFLICT" in warns:
                soft.append("K và L mâu thuẫn — đã lấy theo cột L (quy tắc đã chốt)")
            if "FREEFORM_ACCEPTED" in warns or "W_FREEFORM_ACCEPTED" in warns:
                hard.append("mô tả tự do — qua cổng hợp lý nhưng chưa phải dạng chuẩn")
            if st and st["Tier"] == "D":
                hard.append("tier D (mô tả tự do)")
            # --- dấu phẩy nghìn mơ hồ ---
            if re.search(r"\d,\d{3}(?!\d)", K + " " + L):
                soft.append("có số dạng 'x,xxx' (nghìn hay thập phân)")
            # --- đơn vị lạ / số lạ ---
            for i in I:
                if i["Unit"] and i["UnitFamily"] in (None, "", "unknown"):
                    hard.append(f"đơn vị lạ '{i['Unit']}'")
                try:
                    a = Decimal(i["Amount"]) if i["Amount"] else None
                except InvalidOperation:
                    a = None
                if a is not None and i["Unit"] == "mg" and (a > 5000 or a < Decimal("0.001")):
                    soft.append(f"hàm lượng bất thường {a}mg")
            # --- số thành phần so với số đoạn tách ở K (ngoài ngoặc) ---
            flat = re.sub(r"\([^()]*\)", "", K)
            segs = [x for x in re.split(r"[;+]|,\s(?!\d)", flat) if x.strip()]
            if len(segs) > len(I) + 1 or (len(I) > len(segs) + 1 and not L.strip()):
                soft.append(f"K tách ~{len(segs)} đoạn nhưng lưu {len(I)} thành phần")
            if st and st["Status"] in ("NEEDS_REVIEW",):
                hard.append("đã bị chuẩn hoá đánh dấu NEEDS_REVIEW")
            if any(i["ReviewStatus"] == "PENDING" for i in I):
                hard.append("còn PENDING duyệt")
            if "AMOUNT_FROM_STRENGTH_COLUMN" in warns or "COLUMN_CONFLICT" in warns:
                # K và L khác nhau, đã lấy L theo quy tắc đã chốt -> số chỉ có ở K (khối lượng muối...) là cờ mềm
                moved = [h for h in hard if re.match(r"số '.*' không được ghi nhận$", h)]
                hard = [h for h in hard if h not in moved]
                soft.extend(f"(K≠L, đã lấy L) {h}" for h in moved)
            grade = "YẾU" if hard else ("CẦN LƯỚT" if soft else "MẠNH")

        parsed = " ; ".join(
            f"{i['NameRaw']} {i['Amount'] or '?'}{i['Unit'] or ''}"
            + (f"/{i['PerAmount']}{i['PerUnit']}" if i["PerAmount"] else "") for i in I)
        eqtxt = " | ".join(f"{e['RawText'] or (e['Amount'] or '')+(e['Unit'] or '')}" for e in E)
        out.append(dict(code=code, name=N, K=K, L=L, parsed=parsed, eq=eqtxt,
                        pack=(f"{st['PackAmount']}{st['PackUnit'] or ''}" if st and st["PackAmount"] else ""),
                        tier=st["Tier"] if st else "", grade=grade,
                        hard="; ".join(dict.fromkeys(hard)), soft="; ".join(dict.fromkeys(soft)), row=p["SourceRow"]))

    # --- đối chiếu CHÉO tên giữa các sản phẩm: nghi lỗi chính tả / khoảng trắng trong master ---
    import difflib
    name_of = {}
    for code, rows_ in ings.items():
        if code in special:
            continue
        for r in rows_:
            name_of.setdefault(norm_key(r["NameRaw"]), []).append((r["NameRaw"], code))
    keys = sorted(name_of)
    sus = {}
    for ia, a in enumerate(keys):
        for b in keys[ia + 1:]:
            if len(a) < 8 or abs(len(a) - len(b)) > 2 or a[:2] != b[:2]:
                continue
            if re.sub(r"[^a-zà-ỹ]", "", a) == re.sub(r"[^a-zà-ỹ]", "", b) and re.sub(r"\D", "", a) != re.sub(r"\D", "", b):
                continue                     # chỉ khác chữ số (huyết thanh 3/4/5, vitamin B1/B12): không phải lỗi chính tả
            if vn_latin_key(name_of[a][0][0]) == vn_latin_key(name_of[b][0][0]) \
                    or base_key(name_of[a][0][0]) == base_key(name_of[b][0][0]):
                continue                     # Latin/Việt hoặc chỉ khác dạng muối: matcher đã xử lý đúng
            same_letters = re.sub(r"\s", "", a) == re.sub(r"\s", "", b)
            if same_letters or (difflib.SequenceMatcher(None, a, b).ratio() >= 0.94
                                and re.sub(r"\d", "", a) != re.sub(r"\d", "", b)):
                for (n1, c1) in name_of[a]:
                    sus.setdefault(c1, []).append(f"tên '{n1}' gần giống '{name_of[b][0][0]}' ở SP {name_of[b][0][1]} (lỗi chính tả / khoảng trắng?)")
                for (n2, c2) in name_of[b]:
                    sus.setdefault(c2, []).append(f"tên '{n2}' gần giống '{name_of[a][0][0]}' ở SP {name_of[a][0][1]} (lỗi chính tả / khoảng trắng?)")
    for o in out:
        if o["code"] in sus and o["grade"] in ("MẠNH", "CẦN LƯỚT"):
            o["soft"] = "; ".join(dict.fromkeys(([o["soft"]] if o["soft"] else []) + sus[o["code"]]))
            o["grade"] = "CẦN LƯỚT"

    # --- KẾT LUẬN THỦ CÔNG của người rà soát (đọc từng record) — ghi đè nhận định tự động ---
    MANUAL = {
        "21247645": ("ĐÚNG", "Người duyệt chốt 2026-11-15: hàm lượng = số NGOÀI ngoặc (20,205mg); 15mg là ghi chú"),
        "21247646": ("ĐÚNG", "Như trên: 40,410mg"),
        "21247647": ("ĐÚNG", "Như trên: 80,820mg"),
        "21245562": ("ĐÚNG", "Đã sửa 2026-11-15: giữ chữ 'tuýp' trong tên serotype, bỏ tiền tố 'Cộng với'"),
        "21285366": ("ĐÚNG", "Người duyệt chấp nhận 2026-11-15 (lưu ý: Sáp phụ gia bị gán 20mg, master ghi 3 hoạt chất)"),
        "21242677": ("ĐÚNG", "Người duyệt chấp nhận 2026-11-15: tổng 30g/túi 500ml"),
        "21277068": ("ĐÚNG", "Người duyệt chấp nhận; input tổng vs master nồng độ cùng tử số → MATCH kèm cảnh báo kiểm tay (§31)"),
        "21277069": ("ĐÚNG", "Như trên"),
        "21193949": ("ĐÚNG", "90%/10% là tỉ lệ phân đoạn flavonoid, không phải hàm lượng — cờ báo thừa"),
        "21205040": ("ĐÚNG", "1000mg là tổng phân đoạn, 90%/10% là tỉ lệ — đã lấy 900mg + 100mg đúng"),
        "21245988": ("ĐÚNG", "500mg là tổng phân đoạn; 450mg + 50mg đã lưu đúng"),
        "21256623": ("ĐÚNG", "92/55/22mcg là liều phát ra thực tế, không phải hàm lượng — cờ báo thừa"),
    }
    for o in out:
        if o["code"] in MANUAL:
            v, why = MANUAL[o["code"]]
            o["manual"] = f"{v}: {why}"
            o["grade"] = {"SAI": "YẾU", "PHẢI DUYỆT": "YẾU", "ĐÚNG": "CẦN LƯỚT"}[v]
        else:
            o["manual"] = ""

    cnt = Counter(o["grade"] for o in out)
    print("=== RÀ SOÁT BÓC TÁCH MASTER (độc lập) ===")
    for g in ("MẠNH", "CẦN LƯỚT", "YẾU", "RULE", "KHÔNG DỮ LIỆU"):
        print(f"  {g:14} {cnt.get(g, 0):4}")
    print(f"  {'TỔNG':14} {len(out):4}")

    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    cols = [("code", "ProductCode", 12), ("grade", "Hạng", 11), ("manual", "Kết luận của người rà soát", 52), ("hard", "Cờ CỨNG (có thể sai)", 50),
            ("soft", "Cờ mềm (liếc)", 46), ("K", "Cột K — Hoạt chất (gốc)", 52), ("L", "Cột L — Hàm lượng (gốc)", 30),
            ("parsed", "Tool bóc ra", 52), ("eq", "Mốc quy đổi", 24), ("pack", "Quy cách", 10),
            ("tier", "Tier", 5), ("name", "Tên sản phẩm", 34), ("row", "Dòng file", 8)]
    fills = {"YẾU": "FCE4E4", "CẦN LƯỚT": "FFF4D6", "MẠNH": "DEF7E5", "RULE": "E8E8F8", "KHÔNG DỮ LIỆU": "EBEBEB"}
    for title, grade in (("1 YẾU - phải duyệt", "YẾU"), ("2 CẦN LƯỚT", "CẦN LƯỚT"), ("3 MẠNH", "MẠNH"),
                         ("4 RULE", "RULE"), ("5 KHÔNG DỮ LIỆU", "KHÔNG DỮ LIỆU")):
        ws = wb.create_sheet(title)
        ws.append([c[1] for c in cols] + ["Người duyệt: ĐÚNG / SAI", "Sửa lại thành"])
        for c in range(1, len(cols) + 3):
            ws.cell(row=1, column=c).font = Font(bold=True)
        for o in out:
            if o["grade"] == grade:
                ws.append([o[c[0]] for c in cols] + ["", ""])
                for c in range(1, len(cols) + 3):
                    ws.cell(row=ws.max_row, column=c).fill = PatternFill("solid", fgColor=fills[grade])
        for i, c in enumerate(cols, 1):
            ws.column_dimensions[get_column_letter(i)].width = c[2]
        ws.column_dimensions[get_column_letter(len(cols) + 1)].width = 22
        ws.column_dimensions[get_column_letter(len(cols) + 2)].width = 30
        ws.freeze_panes = "C2"
    path = Path(__file__).resolve().parent.parent / "reports" / "master_parse_review.xlsx"
    wb.save(path)
    print("Đã ghi:", path)
    json.dump(out, open(Path(__file__).resolve().parent.parent / "reports" / "master_parse_review.json", "w"),
              ensure_ascii=False)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
