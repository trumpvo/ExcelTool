"""Bóc tách cột hoạt chất + hàm lượng thành cấu trúc.

Hai cột KHÔNG độc lập: cột hoạt chất nhiều khi đã chứa sẵn hàm lượng, cột
hàm lượng nhiều khi chỉ là bản tóm tắt. Vì vậy parser đọc CẢ HAI rồi hợp
nhất, và dùng cột này để kiểm chéo cột kia.

Phạm vi hiện tại: tier A/B/C bằng regex. Tier D để AI xử (ai_resolver).

TODO(dược): hai luật dưới đây đang là GIẢ THUYẾT rút từ data, chờ trình
dược viên xác nhận (câu C1/C2 trong bộ câu hỏi):
  - "X (dưới dạng Y) ... N" -> N là hàm lượng của X (base)
  - "X Y-muối ... N"        -> N là hàm lượng của muối
Khi có câu trả lời, sửa _decide_basis() — không rải logic chỗ khác.
"""
from __future__ import annotations

import re
from decimal import Decimal
from typing import List, Optional, Tuple

from src.core.models import (
    BASIS_AS_STATED, BASIS_BASE, BASIS_SALT, Equivalent, Ingredient, ParsedRow,
    TIER_EMPTY, TIER_FREEFORM, TIER_MULTI,
)
from src.core.normalize import (
    _UNIT_PATTERN, clean_ws, find_quantities, norm_key, normalize_unit, parse_number,
    unit_family,
)
from src.core.normalize import amounts_equal, to_base
from src.core.tiering import classify

DEC = "\x00DEC\x00"          # placeholder bảo vệ dấu thập phân khi tách chuỗi

# "500mg/5ml", "200mcg/liều", "12,380g/gói 20g", "0,064% x 30g"
# -> phần sau dấu là MẪU SỐ (quy cách), không phải thành phần thứ hai.
RE_CONC = re.compile(
    r"^(?P<num>.*?\d[\d.,]*\s*(?:" + _UNIT_PATTERN + r"))"
    r"\s*[/x×]\s*"
    r"(?P<den>.+)$", re.IGNORECASE)

RE_SALT_PAREN = re.compile(r"\(\s*(?:dưới\s+)?dạng\s+(?P<salt>[^)]+?)\s*\)",
                           re.IGNORECASE)
RE_EQUIV_PAREN = re.compile(
    r"\(\s*tương\s*[đd]?[ưu]?[ơo]?ng|\(\s*tương\s*ứng", re.IGNORECASE)
RE_PAREN = re.compile(r"\(([^()]*)\)")
# mốc quy đổi KHÔNG có ngoặc: "647mg/ml tương đương Iod 300mg/ml"
RE_EQUIV_BARE = re.compile(
    r"\s*(?:tương\s*[đd][uư]?[ơo]?ng|tương\s*ứng(?:\s+với)?|t[uư][ơo]ng\s*đ[uư][ơo]ng)\s+"
    r"(?P<rest>.+)$", re.IGNORECASE)

# từ chỉ đóng gói / dạng bào chế — không mang thông tin định danh hoạt chất
# đơn vị đo viết trần, dùng để làm sạch tên
UNIT_WORDS = {"mg", "mcg", "g", "kg", "ml", "l", "iu", "ui", "mmol", "µg", "ug"}

PACKAGING_WORDS = {
    "gói", "viên", "ống", "lọ", "chai", "tuýp", "hộp", "vỉ", "túi", "bơm",
    "liều", "nhát", "xịt", "nang", "nén", "bao", "phim",
}

# cảnh báo
W_COUNT_MISMATCH = "COUNT_MISMATCH"      # số tên != số hàm lượng
W_NO_QUANTITY = "NO_QUANTITY"
W_NO_NAME = "NO_NAME"
W_COLUMN_CONFLICT = "COLUMN_CONFLICT"    # 2 cột nói 2 giá trị khác nhau
W_AMOUNT_FROM_STRENGTH = "AMOUNT_FROM_STRENGTH_COLUMN"   # K và L khác nhau -> đã lấy theo L
W_SLASH_AMBIGUOUS = "SLASH_AMBIGUOUS"
W_TIER_D = "TIER_D_NEEDS_REVIEW"
W_PACK_EXTRACTED = "PACK_SIZE_EXTRACTED"   # quy cách được TÁCH ra, không phải bỏ

# quy cách đóng gói viết sau dấu phân cách: "10%; 500ml", "2,5%, 15g",
# "100IU/ml; 3ml", "390mg; 336,6mg - 10ml"
RE_PACK_TAIL = re.compile(r"\s*[;,\-–]\s*$")


# ---------------------------------------------------------------
# tách chuỗi
# ---------------------------------------------------------------
def _protect(text: str) -> str:
    """Bảo vệ dấu phẩy thập phân trước khi tách bằng ','."""
    return re.sub(r"(?<=\d),(?=\d)", DEC, text)


def _unprotect(text: str) -> str:
    return text.replace(DEC, ",")


def split_concentration(text: str) -> Tuple[str, Optional[dict]]:
    """Tách "tử số / mẫu số" của nồng độ-quy cách.

    '500mg/5ml'       -> ('500mg',   {5 ml})
    '200mcg/liều'     -> ('200mcg',  None)      # 'liều' không phải đơn vị đo
    '12,380g/gói 20g' -> ('12,380g', {20 g})
    '0,064% x 30g'    -> ('0,064%',  {30 g})

    Trả (tử số, mẫu số hoặc None). Nếu không phải nồng độ -> (text, None).
    """
    m = RE_CONC.match(clean_ws(text))
    if not m:
        return text, None
    num, den = m.group("num").strip(), m.group("den").strip()
    den_q = find_quantities(den)
    # mẫu số phải là khối lượng/thể tích; cùng loại "mg/mg" thì KHÔNG phải nồng độ
    if den_q:
        du = den_q[0]["unit"]
        nq = find_quantities(num)
        if nq and unit_family(nq[0]["unit"]) == unit_family(du) \
                and unit_family(du) == "mass" \
                and not re.match(r"^\s*100\s*(?:g|ml)\b", den, re.IGNORECASE) \
                and not re.search(r"\b(gói|viên|ống|lọ|chai|tuýp|hộp|vỉ|túi)\b",
                                  den, re.IGNORECASE):
            return text, None          # '5mg/10mg' = 2 thành phần, không phải nồng độ
        return num, den_q[0]
    bare = normalize_unit(den)
    if bare and unit_family(bare) in ("mass", "volume"):
        from decimal import Decimal as _D
        return num, {"amount": _D(1), "unit": bare, "raw": den, "warnings": []}
    return num, None


# Mẫu số là TỪ chỉ liều/đóng gói, không phải đơn vị đo: '27,5 mcg/ liều xịt', '30mg/ miếng dán',
# '10mg/gói' -> bỏ phần '/ ...'. KHÔNG bỏ khi theo sau có số ('12,380g/gói 20g' là nồng độ trên 20g).
_DOSE_WORDS = (r"(?:liều\s+xịt|nhát\s+xịt|lần\s+xịt|liều|nhát|xịt|miếng\s+dán|miếng|"
               r"viên|gói|ống|lọ|chai|tuýp|hộp|vỉ|túi|bơm)")
RE_DOSE_DEN = re.compile(r"\s*/\s*" + _DOSE_WORDS + r"\b(?!\s*\d)", re.IGNORECASE)


def _strip_dose_den(text: str) -> str:
    return clean_ws(RE_DOSE_DEN.sub(" ", text or ""))


def _hide_parens(text: str) -> Tuple[str, List[str]]:
    """Thay mỗi nhóm '(...)' bằng placeholder để không bị cắt/đếm nhầm."""
    store: List[str] = []

    def sub(m):
        store.append(m.group(0))
        return f"\x01{len(store) - 1}\x01"

    return re.sub(r"\([^()]*\)", sub, text), store


def _show_parens(text: str, store: List[str]) -> str:
    return re.sub(r"\x01(\d+)\x01", lambda m: store[int(m.group(1))], text)


def _slash_is_clear(parts: List[str], fams: list) -> bool:
    """Dấu '/' có RÕ nghĩa không? Chỉ cờ 'mơ hồ' khi thực sự không rõ.

      '<tên>/<số>'            (Perindopril ... /10 mg) : '/' nối tên với hàm lượng
      '<số><đv>/<đơn vị trần>' (2mg/ml, 100mg/g)       : nồng độ — giữ nguyên
      '<số><đv>/<từ liều>'     (10mg/gói)              : từ đóng gói
    """
    if fams and fams[0] is None and any(fams[1:]):
        return True
    for p in parts[1:]:
        m = re.match(r"^\s*([A-Za-zµ]+)", p)
        if not m:
            return False
        tok = m.group(1)
        u = normalize_unit(tok)
        if u and unit_family(u) in ("mass", "volume"):
            continue
        if norm_key(tok) in {norm_key(w) for w in PACKAGING_WORDS}:
            continue
        return False
    return True


def _split_slash(text: str) -> Tuple[List[str], bool]:
    """'5mg/10mg' -> 2 thành phần;  '600mg/4ml' -> nồng độ, giữ nguyên.

    Phân biệt bằng family đơn vị: cùng family -> dấu phân cách,
    khác family -> nồng độ. Không chắc -> giữ nguyên + cảnh báo.

    Hai vùng KHÔNG tham gia:
      - nội dung trong ngoặc:  '652mg/ml (320mg I/ml)'  chỉ có một hàm lượng chính
      - mệnh đề 'tương đương ...': '647mg/ml tương đương Iod 300mg/ml' — vế sau là
        mốc quy đổi, không phải thành phần thứ hai.
    """
    hidden, store = _hide_parens(text)
    mb = RE_EQUIV_BARE.search(hidden)
    head, tail = (hidden[:mb.start()], hidden[mb.start():]) if mb else (hidden, "")
    if "/" not in head:
        return [text], False
    parts = [p for p in head.split("/") if p.strip()]
    fams = []
    for p in parts:
        q = find_quantities(p)
        fams.append(unit_family(q[0]["unit"]) if q else None)
    known = [f for f in fams if f]
    if len(known) >= 2 and len(set(known)) == 1:
        # '4g/100g (4%)': mẫu số 100g/100ml là CÁCH VIẾT PHẦN TRĂM, không phải thành phần thứ hai
        if all(re.match(r"^\s*100\s*(?:g|ml)\b", p2, re.I) for p2 in parts[1:]):
            return [text], False
        parts[-1] += tail                      # mệnh đề quy đổi đi theo phần cuối
        return [_show_parens(p, store) for p in parts], False
    if len(known) >= 2:
        return [text], False         # khác family -> nồng độ, giữ nguyên
    return [text], not _slash_is_clear(parts, fams)


# Chỉ đơn vị KHỐI LƯỢNG/THỂ TÍCH/hoạt lực — KHÔNG gồm '%': '20% Dầu Safflower' là một cụm tên, không phải hai chất.
_RE_QTY_THEN_CAP = re.compile(
    r"[A-Za-zÀ-ỹ\)]\s+(?i:\d[\d.,]*\s*(?:mcg|µg|ug|mg|kg|g|ml|l|iu|ui|usp|mmol))(?=\s+[A-ZĐÀ-Ỹ])")


def _split_qty_runs(part: str) -> List[str]:
    """'Paracetamol 500 mg Dextromethorphan HBr 15 mg' -> 2 thành phần.

    Cắt SAU một số lượng khi theo sau là chữ HOA và phía trước đã có tên (không cắt '3mg Ixazomib').
    """
    # chỉ xét phần NGOÀI ngoặc: '(dưới dạng 2386mg Ceftriaxon natri)' không được cắt
    hidden, store = _hide_parens(part)
    cuts = [m.end() for m in _RE_QTY_THEN_CAP.finditer(hidden)]
    if not cuts:
        return [part]
    pieces, prev = [], 0
    for c in cuts:
        pieces.append(_show_parens(hidden[prev:c], store).strip())
        prev = c
    pieces.append(_show_parens(hidden[prev:], store).strip())
    return [x for x in pieces if x]


def split_components(text: str, top_comma: bool = False
                     ) -> Tuple[List[str], List[str]]:
    """Tách chuỗi thành các thành phần. Trả (parts, warnings).

    top_comma=True: dấu ',' NGOÀI ngoặc vẫn được tách dù chuỗi có chứa ngoặc.
      cột hàm lượng: '623,4mg/ml (tương ứng với 300mg Iod), 50ml' -> hàm lượng + quy cách
      cột tên      : 'Amlodipine (dưới dạng amlodipine besylate), Valsartan' -> 2 hoạt chất
    Chuỗi KHÔNG có ngoặc thì luôn tách theo ',' như trước.
    """
    warns: List[str] = []
    s = _protect(clean_ws(text))
    if not s:
        return [], warns

    # Nội dung trong ngoặc là ghi chú ít ưu tiên: không bao giờ sinh thành phần mới.
    # 'Pancreatin (tương đương Amylase + Lipase + Protease)' là MỘT hoạt chất.
    hidden_all, store_all = _hide_parens(s)
    parts = [_show_parens(x, store_all)
             for x in re.split(r"\s*;\s*|\s*\+\s*|\s+và\s+", hidden_all)]
    out: List[str] = []
    for p in parts:
        sub, amb = _split_slash(p)
        if amb:
            warns.append(W_SLASH_AMBIGUOUS)
        out.extend(sub)

    # ',' chỉ tách khi KHÔNG nằm trong ngoặc và không phải dấu thập phân
    final: List[str] = []
    for p in out:
        if "," in p and not RE_PAREN.search(p):
            final.extend(x for x in p.split(",") if x.strip())
        elif "," in p and top_comma:
            hidden, store = _hide_parens(p)
            if "," in hidden:
                final.extend(_show_parens(x, store)
                             for x in hidden.split(",") if x.strip())
            else:
                final.append(p)
        else:
            final.append(p)

    res = [_unprotect(x).strip(" ,;+") for x in final if x.strip(" ,;+")]
    # '(tương đương 3,395mg perindopril)' đứng riêng giữa hai dấu ';' là ghi chú của hoạt chất liền trước
    merged: List[str] = []
    for part in res:
        if merged and re.fullmatch(r"\(.*\)", part.strip()):
            merged[-1] = merged[-1] + " " + part
        else:
            merged.append(part)
    # 'Paracetamol 500 mg Dextromethorphan HBr 15 mg ...': hoạt chất dính liền, không dấu ngăn
    out2: List[str] = []
    for part in merged:
        out2.extend(_split_qty_runs(part))
    return out2, warns


# ---------------------------------------------------------------
# bóc một thành phần
# ---------------------------------------------------------------
def _qtys_with_per(text: str) -> list:
    """Đọc MỌI <số><đơn vị> trong text, mỗi cái kèm mẫu số nồng độ ngay sau nó.

    '300mg/ml'                                 -> [(300 mg, per 1 ml)]
    '40mg/2ml'                                 -> [(40 mg, per 2 ml)]    # mẫu số dạng số
    '320mg I/ml'                               -> [(320 mg, per 1 ml)]   # 'I' bỏ qua
    '50mg metoprolol tartrate hoặc 39mg metoprolol'
                                               -> [(50 mg), (39 mg)]     # đủ cả hai mốc
    Danh sách rỗng nếu không có số lượng nào.
    """
    qs = find_quantities(text)
    out = []
    consumed = set()
    for k, q in enumerate(qs):
        if k in consumed:
            continue
        end = qs[k + 1]["span"][0] if k + 1 < len(qs) else len(text)
        after = text[q["span"][1]:end]
        per_amount = per_unit = None
        # '40mg/2ml': số lượng kế tiếp CHÍNH LÀ mẫu số (đứng ngay sau dấu '/')
        if k + 1 < len(qs) and re.match(r"^\s*(?:[A-Za-zÀ-ỹ]{1,12}\s*)?/\s*$", after):
            den = qs[k + 1]
            per_amount, per_unit = den["amount"], den["unit"]
            consumed.add(k + 1)
        else:
            m = re.match(r"^\s*(?:[A-Za-zÀ-ỹ]{1,12}\s*)?/\s*(?P<den>[^;,()]+)", after)
            if m:
                den = clean_ws(m.group("den"))
                dq = find_quantities(den)
                if dq and dq[0]["span"][0] == 0:
                    per_amount, per_unit = dq[0]["amount"], dq[0]["unit"]
                else:
                    bare = normalize_unit(den.split()[0]) if den else None
                    if bare and unit_family(bare) in ("mass", "volume"):
                        from decimal import Decimal as _D
                        per_amount, per_unit = _D(1), bare
        out.append((q, per_amount, per_unit))
    return out


def _qty_with_per(text: str):
    """Số lượng ĐẦU TIÊN kèm mẫu số, hoặc None."""
    r = _qtys_with_per(text)
    return r[0] if r else None


RE_SALT_INNER = re.compile(r"^(?:dưới\s+)?dạng\b", re.IGNORECASE)


def _extract_equivalents(text: str) -> Tuple[List[Equivalent], str]:
    """Bóc các mốc 'tương đương/tương ứng ...' ra khỏi chuỗi.

    Bắt cả hai dạng:
      có ngoặc  : '42,5mg (tương đương với esomeprazol 40mg)'
      không ngoặc: '647mg/ml tương đương Iod 300mg/ml'
    """
    eqs: List[Equivalent] = []
    rest = text
    for m in list(RE_PAREN.finditer(text)):
        inner = m.group(1)
        if not re.search(r"tương\s*[đd]?[ưu]?[ơo]?ng|tương\s*ứng", inner, re.I):
            continue
        got = _qtys_with_per(inner)
        name = re.sub(r"tương\s*[đd]?[ưu]?[ơo]?ng|tương\s*ứng|với|\d[\d.,]*\s*\w+",
                      " ", inner, flags=re.I)
        name = _clean_equiv_name(name)
        if got:
            for q, pa, pu in got:          # 'A hoặc B' -> đủ cả hai mốc
                eqs.append(Equivalent(name=name or None, amount=q["amount"],
                                      unit=q["unit"], raw=m.group(0),
                                      per_amount=pa, per_unit=pu))
        # không có số lượng (vd '(tương đương Amylase + Lipase)'): chỉ là ghi chú -> bỏ qua
        rest = rest.replace(m.group(0), " ")

    # Ngoặc chứa số lượng, đứng SAU một hàm lượng chính, KHÔNG có từ khoá:
    #   '652mg/ml (320mg I/ml)'   '1% (10mg/ml)'
    # -> mốc quy đổi. Bê nguyên sang, không làm mất thông tin.
    for m in list(RE_PAREN.finditer(rest)):
        inner = m.group(1)
        if RE_SALT_INNER.match(inner.strip()):
            continue                       # '(dưới dạng ...)' là dạng muối
        if not find_quantities(rest[:m.start()]):
            continue                       # chưa có hàm lượng chính phía trước
        got = _qtys_with_per(inner)
        if not got:
            continue
        name = inner
        for qq in sorted(find_quantities(inner), key=lambda x: -x["span"][0]):
            a, b = qq["span"]
            name = name[:a] + " " + name[b:]
        name = _clean_equiv_name(name) or None
        for q, pa, pu in got:
            eqs.append(Equivalent(name=name, amount=q["amount"], unit=q["unit"],
                                  raw=m.group(0), per_amount=pa, per_unit=pu))
        rest = rest.replace(m.group(0), " ")

    # dạng không ngoặc — chỉ xét phần còn lại sau khi đã gỡ các ngoặc
    mb = RE_EQUIV_BARE.search(rest)
    if mb:
        inner = mb.group("rest")
        # gỡ đuôi quy cách "x 50ml" / "× 100ml" trước khi đọc mốc quy đổi
        inner = re.sub(r"\s*[x×]\s*\d[\d.,]*\s*\w+\s*$", "", inner, flags=re.I)
        qs = find_quantities(inner)
        name = inner
        for q in sorted(qs, key=lambda x: -x["span"][0]):
            a, b = q["span"]
            name = name[:a] + " " + name[b:]
        name = _clean_equiv_name(name)
        got = _qty_with_per(inner)
        if got:
            q, pa, pu = got
            eqs.append(Equivalent(name=name or None, amount=q["amount"],
                                  unit=q["unit"], raw=mb.group(0).strip(),
                                  per_amount=pa, per_unit=pu))
        rest = rest[:mb.start()]

    return eqs, clean_ws(rest)


def _clean_equiv_name(text: str) -> str:
    """Gỡ đơn vị trần, dấu nối, từ đóng gói còn sót trong tên mốc quy đổi.

    'Iod /ml x ' -> 'Iod'
    """
    s = re.sub(r"[/,;×]", " ", text)
    drop = {norm_key(u) for u in UNIT_WORDS} | {norm_key(p) for p in PACKAGING_WORDS}
    drop |= {"x", "voi", "va"}
    drop |= {"w", "v", "kl", "tt"}        # ký hiệu w/v, v/v, kl/kl — không phải tên chất
    words = [w for w in clean_ws(s).split() if norm_key(w) not in drop]
    return clean_ws(" ".join(words)).strip(" ,;:-")


def _decide_basis(name: str, salt: Optional[str]) -> str:
    """Số đi kèm là của base hay của muối?  (GIẢ THUYẾT — chờ dược xác nhận)

    - có '(dưới dạng Y)'  -> tên chính là base  -> số là của base
    - tên tự nó là muối   -> số là của muối
    """
    if salt:
        return BASIS_BASE
    if re.search(r"\b(natri|kali|calci|magnesi|hydroclorid|hydrochlorid|"
                 r"besilat|besylate|maleat|mesilat|tartrate|tartrat|succinat|"
                 r"sulfat|sulfate|phosphat|phosphate|fumarate|fumarat|"
                 r"acetat|acetate|citrat|citrate|arginine|arginin)\b",
                 name, re.IGNORECASE):
        return BASIS_SALT
    return BASIS_AS_STATED


def _clean_name(text: str) -> str:
    """Gỡ số+đơn vị và từ đóng gói khỏi chuỗi để còn lại tên."""
    s = text
    for q in sorted(find_quantities(s), key=lambda x: -x["span"][0]):
        a, b = q["span"]
        s = s[:a] + " " + s[b:]
    s = RE_SALT_PAREN.sub(" ", s)
    s = re.sub(r"\(\s*tên\s+(?:gọi\s+)?khác[^)]*\)", " ", s, flags=re.IGNORECASE)   # '(tên gọi khác: ...)'
    s = re.sub(r"\s*/\s*(?:" + _UNIT_PATTERN + r")(?![A-Za-z])", " ", s, flags=re.IGNORECASE)  # '/mL' còn sót
    s = re.sub(r"\(\s*\)", " ", s)
    # tiền tố nối câu, không phải tên: 'Cộng với Protein vận chuyển CRM197'
    s = re.sub(r"^\s*(?:cộng\s+với|cùng\s+với)\s+", "", clean_ws(s), flags=re.IGNORECASE)
    pack = {norm_key(p) for p in PACKAGING_WORDS}
    toks = clean_ws(s).split()
    words = []
    for k, w in enumerate(toks):
        if norm_key(w) in pack:
            # 'tuýp 1', 'tuýp 6B' = serotype vaccine (Huyết thanh tuýp 1 ...), là một phần của TÊN
            nxt = toks[k + 1] if k + 1 < len(toks) else ""
            if norm_key(w) == "tuyp" and re.match(r"^\d+[A-Za-z]?$", nxt):
                words.append(w)
            continue
        words.append(w)
    return clean_ws(" ".join(words)).strip(" ,;:-/")


def _strip_salt_parens(text: str):
    """Gỡ '(dưới dạng ...)' khỏi chuỗi. Trả (chuỗi còn lại, danh sách muối).

    Số trong ngoặc muối là KHỐI LƯỢNG MUỐI, không phải hàm lượng hoạt chất:
      'Ceftriaxon (dưới dạng 2386mg Ceftriaxon natri)'  -> hoạt chất không có số
      '51,4mg (dưới dạng muối phức hợp ... natri 113,103mg)' -> chỉ 51,4mg là hàm lượng
    Mỗi muối: {text (đã bỏ số), amount, unit}.
    """
    salts = []

    def sub(m):
        inner = m.group("salt")
        qs = find_quantities(inner)
        name = inner
        for q in sorted(qs, key=lambda x: -x["span"][0]):
            a, b = q["span"]
            name = name[:a] + " " + name[b:]
        salts.append({"text": clean_ws(name),
                      "amount": qs[0]["amount"] if qs else None,
                      "unit": qs[0]["unit"] if qs else None})
        return " "

    return clean_ws(RE_SALT_PAREN.sub(sub, text)), salts


def _share_group_salt(ings: List[Ingredient]) -> None:
    """'A và B (dưới dạng muối phức hợp A B natri)': muối khai ở cuối, bao cả nhóm.

    Chỉ chia sẻ khi tên của MỌI thành phần đều xuất hiện trong tên muối —
    tức là đúng là một muối phức hợp chung, không phải muối riêng của một chất.
    """
    with_salt = [i for i in ings if i.salt_form]
    if len(ings) < 2 or len(with_salt) != 1:
        return
    src = with_salt[0]
    sk = norm_key(src.salt_form)
    if all(norm_key(i.name) and norm_key(i.name) in sk for i in ings):
        for i in ings:
            if not i.salt_form:
                i.salt_form, i.salt_amount, i.salt_unit = \
                    src.salt_form, src.salt_amount, src.salt_unit


def parse_component(text: str) -> Ingredient:
    """Một chuỗi thành phần -> Ingredient."""
    raw = clean_ws(text)
    eqs, rest = _extract_equivalents(raw)

    rest_ns, salts = _strip_salt_parens(rest)
    salt = (salts[0]["text"] or None) if salts else None

    num_text, den = split_concentration(rest_ns)
    qs = find_quantities(num_text)
    amount = qs[0]["amount"] if qs else None
    unit = qs[0]["unit"] if qs else None
    warns = list(qs[0]["warnings"]) if qs else []

    name = _clean_name(rest)
    if not name:
        warns.append(W_NO_NAME)

    return Ingredient(
        name=name, amount=amount, unit=unit, salt_form=salt,
        per_amount=den["amount"] if den else None,
        per_unit=den["unit"] if den else None,
        basis=_decide_basis(name, salt), equivalents=eqs,
        raw_span=raw, warnings=warns,
        salt_amount=salts[0]["amount"] if salts else None,
        salt_unit=salts[0]["unit"] if salts else None,
    )


# ---------------------------------------------------------------
# hợp nhất 2 cột
# ---------------------------------------------------------------
RE_GROUP_CONC = re.compile(
    r"^\s*\((?P<inner>[^()]+)\)\s*(?:[/x×]\s*(?P<den>.+))?$")

# Quy cách đóng gói viết ở CUỐI cột hàm lượng: '... x 100ml', '... x 30g'.
# Không phải hàm lượng và không dùng để đối chiếu -> bỏ.
RE_PACK_X_TAIL = re.compile(
    r"\s*(?<![A-Za-z])[x×]\s*\d[\d.,]*\s*"
    r"(?:ml|l|g|kg|gói|viên|ống|lọ|chai|tuýp|hộp|vỉ|túi|bơm)\s*$",
    re.IGNORECASE)


def _pop_pack_tail(text: str):
    """'652mg/ml (320mg I/ml) x 100ml' -> ('652mg/ml (320mg I/ml)', quy cách 100ml).

    Quy cách KHÔNG phải hàm lượng nên tách khỏi hàm lượng, nhưng KHÔNG vứt đi:
    nó là tiêu chí ưu tiên 2 khi xếp hạng ứng viên (Ultravist 300 50ml/100ml/500ml
    cùng hàm lượng, chỉ khác quy cách).
    """
    t = clean_ws(text)
    m = RE_PACK_X_TAIL.search(t)
    if not m:
        return t, None, ""
    qs = find_quantities(m.group(0))
    return t[:m.start()].strip(), (qs[0] if qs else None), m.group(0).strip()


# '10% 250ml': số lượng đứng liền sau phần trăm, không có dấu nối
RE_PCT_PACK = re.compile(
    r"^(?P<main>.*?\d[\d.,]*\s*%)\s+(?P<pack>\d[\d.,]*\s*(?:ml|l|g))\s*$",
    re.IGNORECASE)


RE_PAREN_DEN = re.compile(
    r"^(?P<main>.*\))\s*/\s*(?P<den>\d[\d.,]*\s*(?:ml|l|g|kg))\s*$", re.IGNORECASE)


def _pop_paren_den(text: str):
    """'Inclisiran 284mg (dưới dạng Inclisiran natri 300mg)/ 1,5ml'
       -> ('Inclisiran 284mg (dưới dạng ...)', quy cách 1,5ml)

    Dấu '/' đứng SAU một ngoặc ghi chú chỉ nối thêm thông tin bổ trợ (thể tích bơm tiêm),
    không biến 284mg thành nồng độ 284mg/1,5ml. Chỉ áp dụng khi đã có hàm lượng chính
    NGOÀI ngoặc — '( 5mg + 1mg)/1ml' (cả nhóm trong ngoặc) vẫn để _unwrap_group xử lý.
    """
    m = RE_PAREN_DEN.match(text)
    if not m:
        return text, None, ""
    hidden, _ = _hide_parens(m.group("main"))
    if not find_quantities(hidden):
        return text, None, ""
    qs = find_quantities(m.group("den"))
    return m.group("main").strip(), (qs[0] if qs else None), m.group("den").strip()


# '2,5g/100g gel 2,5% (w/w), 30g': CÙNG một hàm lượng viết 2 cách (nồng độ tổng và %),
# kèm quy cách. % là hàm lượng chính; nồng độ tổng là cách viết ngang hàng.
RE_CONC_THEN_PCT = re.compile(
    r"^\s*(?P<conc>\d[\d.,]*\s*(?:mg|mcg|µg|g)\s*/\s*\d[\d.,]*\s*(?:ml|g))\s+"
    r"(?:[^\d()%;,]{0,24}?)\s*(?P<pct>\d[\d.,]*\s*%)\s*(?:\([^()]*\))?\s*"
    r"(?:,\s*(?P<pk>\d[\d.,]*\s*(?:ml|l|g|kg)))?\s*$", re.IGNORECASE)

# '4.5% - 45mg (H-HA) + ...': hai cách viết NGANG HÀNG của cùng một hàm lượng;
# phần còn lại là thành phần không liên quan -> bỏ.
RE_PCT_DASH_MASS = re.compile(
    r"^\s*(?P<a>\d[\d.,]*\s*%)\s*[-–]\s*(?P<b>\d[\d.,]*\s*(?:mg|mcg|µg|g))(?![A-Za-z]).*$",
    re.IGNORECASE)


# '(0,3% + 0,1%); 7ml': CẢ NHÓM hàm lượng nằm trong ngoặc, theo sau là quy cách.
RE_GROUP_PACK = re.compile(
    r"^\s*\((?P<inner>[^()]+)\)\s*[;,]\s*(?P<den>\d[\d.,]*\s*(?:ml|l|g|kg))\s*$",
    re.IGNORECASE)


def _set_pack(row: ParsedRow, q, raw: str) -> None:
    """Ghi quy cách của sản phẩm. Chỉ ghi lần đầu — không đè."""
    if row.pack_amount is not None or row.pack_raw:
        return
    if q:
        row.pack_amount, row.pack_unit = q["amount"], q["unit"]
    row.pack_raw = raw


def _unwrap_group(text: str) -> str:
    """'( 5mg + 1mg)/1ml x 6ml' -> '5mg + 1mg';  '(2mg/ml)' -> '2mg/ml'.

    Nhóm đặt trong ngoặc bao trọn hàm lượng; phần sau (mẫu số/quy cách) bỏ qua.
    """
    m = RE_GROUP_CONC.match(clean_ws(text))
    return m.group("inner").strip() if m else text


def _protect_pack_dash(text: str) -> str:
    """'390mg; 336,6mg - 10ml' -> dấu '-' trước quy cách thành ';' để tách được."""
    return re.sub(r"\s+[-–]\s+(?=\d)", "; ", clean_ws(text))


PACK_UNITS = ("ml", "l", "g", "kg")      # mg/mcg/IU/% là HÀM LƯỢNG, không bao giờ là quy cách


def _is_pack_only(part: str) -> bool:
    """Phần này chỉ là quy cách đóng gói (số + ml/l/g/kg, không có tên chất)?"""
    qs = find_quantities(part)
    if len(qs) != 1 or qs[0]["unit"] not in PACK_UNITS:
        return False
    rest = clean_ws(part.replace(qs[0]["raw"], " "))
    rest = " ".join(w for w in rest.split()
                    if norm_key(w) not in {norm_key(p) for p in PACKAGING_WORDS})
    return not rest.strip(" ,;:-")


def _parse_row(row_id: int, source_row: int, ingredient: str, strength: str,
               gate: bool = True) -> ParsedRow:
    """Bóc một dòng. gate=True: tier D trả về rỗng (chờ AI). gate=False: bỏ cổng, cứ thử bóc."""
    ing_raw, st_raw = clean_ws(ingredient), clean_ws(strength)
    tier = classify(ing_raw, st_raw)
    if tier == TIER_FREEFORM and not gate:
        tier = TIER_MULTI
    row = ParsedRow(row_id=row_id, source_row=source_row,
                    raw_ingredient=ing_raw, raw_strength=st_raw, tier=tier)

    if tier == TIER_EMPTY:
        row.warnings.append(W_NO_NAME)
        return row
    if tier == TIER_FREEFORM:
        row.warnings.append(W_TIER_D)
        row.parse_source = "pending_ai"
        return row

    name_parts, w1 = split_components(_strip_dose_den(ing_raw), top_comma=True)
    st_parse, pack_q, pack_raw = _pop_pack_tail(_strip_dose_den(st_raw))
    if not pack_raw:
        mp = RE_PCT_PACK.match(st_parse)
        if mp:
            st_parse = mp.group("main").strip()
            pk = find_quantities(mp.group("pack"))
            pack_q, pack_raw = (pk[0] if pk else None), mp.group("pack").strip()
    if not pack_raw:
        st_parse, pack_q, pack_raw = _pop_paren_den(st_parse)
    if not pack_raw:
        mg = RE_GROUP_PACK.match(st_parse)
        if mg:
            st_parse = mg.group("inner").strip()           # '(0,3% + 0,1%)' -> '0,3% + 0,1%'
            gq = find_quantities(mg.group("den"))
            pack_q, pack_raw = (gq[0] if gq else None), mg.group("den").strip()
    alt = None                      # (số lượng, mẫu số, đơn vị mẫu số) của cách viết ngang hàng
    ma = RE_PCT_DASH_MASS.match(st_parse)
    if ma:
        bq = find_quantities(ma.group("b"))
        alt = (bq[0], None, None) if bq else None
        st_parse = ma.group("a").strip()
    else:
        mc = RE_CONC_THEN_PCT.match(st_parse)
        if mc:
            cq = _qtys_with_per(mc.group("conc"))
            alt = cq[0] if cq else None
            st_parse = mc.group("pct").strip()
            if mc.group("pk") and not pack_raw:
                pkq = find_quantities(mc.group("pk"))
                pack_q, pack_raw = (pkq[0] if pkq else None), mc.group("pk").strip()
    if pack_raw:
        _set_pack(row, pack_q, pack_raw)
        row.warnings.append(W_PACK_EXTRACTED)      # ghi vết, không bắt duyệt
    st_parts, w2 = split_components(_protect_pack_dash(_unwrap_group(st_parse)),
                                    top_comma=True)
    row.warnings.extend(set(w1 + w2))

    ings = [parse_component(p) for p in name_parts] or []

    # Quy cách đóng gói thừa ở CUỐI cột Strength: "10%; 500ml" với 1 hoạt chất
    # -> '500ml' là dung tích chai, không phải thành phần thứ hai.
    while ings and len(st_parts) > len(ings) and _is_pack_only(st_parts[-1]):
        pack = st_parts.pop()
        pq = find_quantities(pack)
        _set_pack(row, pq[0] if pq else None, pack)
        row.warnings.append(W_PACK_EXTRACTED)

    # Quy cách đứng ĐẦU (thứ tự ngược): '5g ; 0,05% (kl/kl)' -> quy cách 5g, hàm lượng 0,05%
    while ings and len(st_parts) > len(ings) and _is_pack_only(st_parts[0]):
        pack = st_parts.pop(0)
        pq = find_quantities(pack)
        _set_pack(row, pq[0] if pq else None, pack)
        row.warnings.append(W_PACK_EXTRACTED)

    # --- bóc mốc quy đổi khỏi cột Strength TRƯỚC khi đếm số lượng ----
    # "42,5mg (tương đương với esomeprazol 40mg)" phải ra 1 hàm lượng + 1 mốc,
    # không phải 2 hàm lượng.
    st_qty: List[dict] = []
    st_eqs: List[List[Equivalent]] = []
    st_dens: List[Optional[dict]] = []
    salt_amounts: List[dict] = []
    for p in st_parts:
        eqs, rest = _extract_equivalents(p)
        rest, st_salts = _strip_salt_parens(rest)      # khối lượng muối ≠ hàm lượng
        salt_amounts.extend(st_salts)
        rest = clean_ws(RE_PAREN.sub(" ", rest))       # ngoặc còn sót = ghi chú ít ưu tiên
        num_text, den = split_concentration(rest)
        qs = find_quantities(num_text)
        st_eqs.append(eqs)
        st_dens.append(den)
        st_qty.extend(qs)

    if ings:
        # mốc quy đổi từ cột Strength gán cho thành phần cùng vị trí
        if len(st_eqs) == len(ings):
            for ing, eqs in zip(ings, st_eqs):
                ing.equivalents.extend(eqs)
        elif len(ings) == 1:
            for eqs in st_eqs:
                ings[0].equivalents.extend(eqs)

        # mẫu số nồng độ từ cột Strength
        if len(st_dens) == len(ings):
            for ing, den in zip(ings, st_dens):
                if den and ing.per_amount is None:
                    ing.per_amount, ing.per_unit = den["amount"], den["unit"]
        elif len(ings) == 1:
            for den in st_dens:
                if den and ings[0].per_amount is None:
                    ings[0].per_amount, ings[0].per_unit = den["amount"], den["unit"]

        missing = [i for i in ings if i.amount is None]
        if missing and len(st_qty) == len(ings):
            for ing, q in zip(ings, st_qty):      # ghép theo vị trí
                if ing.amount is None:
                    ing.amount, ing.unit = q["amount"], q["unit"]
                    ing.warnings.extend(q["warnings"])
        elif missing and len(st_qty) == len(missing):
            for ing, q in zip(missing, st_qty):
                ing.amount, ing.unit = q["amount"], q["unit"]
                ing.warnings.extend(q["warnings"])
        elif missing:
            row.warnings.append(W_COUNT_MISMATCH)

    # --- 2 cột cùng ghi hàm lượng: CỘT HÀM LƯỢNG THẮNG (người dùng chốt) -------
    # Số bóc từ cột hoạt chất hay là khối lượng MUỐI hoặc ghi chú
    # ('Eltrombopag olamine 31,9mg (tương đương 25mg Eltrombopag)' | '25mg'),
    # còn cột hàm lượng mới là hàm lượng gốc -> lấy theo cột hàm lượng, không còn mâu thuẫn.
    if ings and st_qty and len(st_qty) == len(ings):
        for idx, (ing, q) in enumerate(zip(ings, st_qty)):
            if ing.amount is None or q["amount"] is None:
                continue
            same = (ing.unit == q["unit"] and ing.amount == q["amount"])
            if same or amounts_equal(ing.amount, ing.unit, q["amount"], q["unit"]):
                continue
            ing.amount, ing.unit = q["amount"], q["unit"]
            if len(st_dens) == len(ings):                 # mẫu số cũng theo cột hàm lượng
                den = st_dens[idx]
                ing.per_amount, ing.per_unit = ((den["amount"], den["unit"]) if den
                                                else (None, None))
            ing.warnings.extend(q["warnings"])
            row.warnings.append(W_AMOUNT_FROM_STRENGTH)   # ghi vết, KHÔNG bắt duyệt

    if not any(i.amount is not None for i in ings):
        row.warnings.append(W_NO_QUANTITY)

    if alt is not None and len(ings) == 1:
        aq, apa, apu = alt
        ings[0].equivalents.append(Equivalent(
            name=None, amount=aq["amount"], unit=aq["unit"], raw=aq["raw"],
            per_amount=apa, per_unit=apu, alternative=True))

    _share_group_salt(ings)
    # khối lượng muối khai ở cột hàm lượng -> gắn cho thành phần có muối mà chưa có số
    sa = [x for x in salt_amounts if x["amount"] is not None]
    if len(sa) == 1:
        for i in ings:
            if i.salt_form and i.salt_amount is None:
                i.salt_amount, i.salt_unit = sa[0]["amount"], sa[0]["unit"]

    for i in ings:
        # cả cột tên lẫn cột hàm lượng cùng ghi một mốc -> chỉ giữ một
        seen_eq, uniq = set(), []
        for e in i.equivalents:
            key = (e.amount, e.unit, e.per_amount, e.per_unit, e.alternative)
            if key not in seen_eq:
                seen_eq.add(key)
                uniq.append(e)
        i.equivalents = uniq
        # '%' là một NỒNG ĐỘ hoàn chỉnh. '5%/5g', '5%/250ml' : vế sau là QUY CÁCH
        # đóng gói chứ không phải mẫu số.
        if i.unit == "%" and i.per_amount is not None:
            _set_pack(row, {"amount": i.per_amount, "unit": i.per_unit},
                      f"{i.per_amount.normalize():f}{i.per_unit}")
            i.per_amount = i.per_unit = None
        # '279,3mg/ml tương đương 0,5mmol/ml': mol là cách viết khác của CÙNG một hàm lượng
        # (cùng chất, khác đơn vị) -> NGANG HÀNG, không phải mốc phụ như 'Iod 300mg/ml'.
        for e in i.equivalents:
            if e.amount is not None and {unit_family(e.unit), unit_family(i.unit)} == {"mass", "mole"}:
                e.alternative = True
            # cùng một NỒNG ĐỘ viết hai cách: '40mg/ml' và '11,120mg/0,278ml'; '4g/100g' và '4%'
            if e.amount is not None and i.amount is not None and i.per_amount is not None:
                a1, _ = to_base(i.amount, i.unit)
                p1, _ = to_base(i.per_amount, i.per_unit)
                if e.per_amount is not None:
                    a2, _ = to_base(e.amount, e.unit)
                    p2, _ = to_base(e.per_amount, e.per_unit)
                    if None not in (a1, p1, a2, p2) and p1 and p2 \
                            and unit_family(i.unit) == unit_family(e.unit) and a1 / p1 == a2 / p2:
                        e.alternative = True
                elif (e.unit == "%" and i.per_amount == 100 and e.amount == i.amount
                      and unit_family(i.unit) == "mass"):
                    e.alternative = True
        # '623,4mg/ml (tương ứng với 300mg Iod)': mốc quy đổi không ghi mẫu số thì
        # cùng mẫu số với hàm lượng chính (cùng một thể tích sản phẩm).
        if i.per_amount is not None:
            for e in i.equivalents:
                if (e.amount is not None and e.per_amount is None
                        and unit_family(e.unit) == "mass"):
                    e.per_amount, e.per_unit = i.per_amount, i.per_unit

    row.ingredients = ings
    row.parse_source = "regex" if ings else "failed"
    return row


# ---------------------------------------------------------------
# Cổng tier D: từ "đoán TRƯỚC khi bóc" sang "kiểm tra SAU khi bóc"
# ---------------------------------------------------------------
W_FREEFORM_ACCEPTED = "FREEFORM_ACCEPTED_BY_VALIDATION"

# Tiền tố mô tả ở cột hàm lượng: 'Mỗi tuýp 5g kem chứa: Lidocain 125mg; Prilocain 125mg'
RE_L_HEADER = re.compile(r"^\s*Mỗi\s+.{0,60}?\s*chứa\s*:\s*", re.IGNORECASE)

# Tên hoạt chất KHÔNG được chứa những từ này — nếu có thì đó là mô tả, không phải tên chất
_BAD_NAME = re.compile(
    r"\b(chứa|mỗi|một|sau khi|hoàn nguyên|có chứa|tiêu chí|dung dịch)\b|[:≥]", re.IGNORECASE)



# ---------------------------------------------------------------
# Chuẩn hoá MÔ TẢ DÀI trước khi bóc (chỉ dùng cho dòng bị coi là 'mô tả tự do')
# ---------------------------------------------------------------
# 'Mỗi tuýp 5g kem chứa:', 'Sau khi hoàn nguyên, mỗi 5 mL hỗn dịch thuốc chứa', 'Mỗi viên màu nâu chứa:'
RE_HDR_MOI = re.compile(
    r"(?:Sau khi hoàn nguyên[^,:;]{0,40}[,:]?\s*)?(?:Mỗi|Một)\b(?P<h>[^:;]{0,100}?)\b"
    r"(?:có\s+)?chứa\b\s*:?\s*", re.IGNORECASE)
RE_HDR_VIEN = re.compile(r"(?:^|(?<=;))\s*Viên\s[^:;]{0,50}:\s*", re.IGNORECASE)   # 'Viên màu trắng có hoạt tính:'
RE_HDR_LO = re.compile(r"^\s*\d+\s+(?:lọ|chai|ống|túi|viên)\b[^:]{0,100}:\s*", re.IGNORECASE)  # '1 lọ feiba 500U sau khi pha (...):'
RE_TY_LE = re.compile(r"\s*,?\s*tỷ lệ\s*\d+\s*:\s*\d+\s*$", re.IGNORECASE)            # ', tỷ lệ 14:1'
RE_SENTENCE_CUT = re.compile(r"\.\s+(?=[A-ZĐÀ-Ỹ])")                                       # câu thứ hai lặp lại (Trelegy)
_RE_HDR_DEN = re.compile(r"^\s*(?:(\d[\d.,]*)\s*)?(ml|l|g)\b", re.IGNORECASE)


def _flavonoid(t: str) -> str:
    """'Phân đoạn flavonoid ... ứng với: Diosmin 90% 450mg; Các flavonoid biểu thị bằng hesperidin 10% 50mg'
    -> 'Diosmin 450mg; Hesperidin 50mg' (bỏ tỷ lệ 90%/10% của phân đoạn)."""
    if not re.search(r"phân đoạn flavonoid", t, re.IGNORECASE):
        return t
    d = re.search(r"diosmin\s*(?:\d+\s*%\s*)?(\d[\d.,]*\s*mg)", t, re.IGNORECASE)
    h = re.search(r"hesperidin\s*(?:\d+\s*%\s*)?(\d[\d.,]*\s*mg)", t, re.IGNORECASE)
    return f"Diosmin {d.group(1)}; Hesperidin {h.group(1)}" if d and h else t


def _prepare_descriptive(text: str):
    """Chuẩn hoá chuỗi mô tả dài. Trả (chuỗi sạch, mẫu số từ tiền tố 'mỗi <số><ml|g>' hoặc None).

    Thể tích đứng NGAY sau 'mỗi' là mẫu số nồng độ ('mỗi 5 mL ... chứa 600mg' = 600mg/5mL);
    'Mỗi tuýp 5g kem chứa' (có từ chỉ vật chứa đứng trước) là quy cách, không phải mẫu số.
    """
    t = clean_ws(text)
    den = []

    def sub(m):
        if not den:
            dm = _RE_HDR_DEN.match(m.group("h"))
            if dm:
                num = dm.group(1)
                amount, _w = parse_number(num) if num else (Decimal(1), [])
                if amount is not None:
                    den.append((amount, normalize_unit(dm.group(2))))
        return " "

    t = RE_HDR_MOI.sub(sub, t)
    t = RE_HDR_VIEN.sub(" ", t)
    hidden, store = _hide_parens(t)                      # '(thể tích hoàn nguyên: 20ml):' chứa dấu ':'
    t = _show_parens(RE_HDR_LO.sub("", hidden), store)
    t = RE_SENTENCE_CUT.split(t)[0]
    t = RE_TY_LE.sub("", t)
    t = _flavonoid(t)
    return clean_ws(t), (den[0] if den else None)


def _apply_den(row: ParsedRow, den) -> None:
    """Gán mẫu số từ tiền tố cho các hoạt chất khối lượng chưa có mẫu số (và mốc quy đổi đi kèm)."""
    for i in row.ingredients:
        if i.per_amount is None and i.amount is not None and unit_family(i.unit) in ("mass", "mole"):
            i.per_amount, i.per_unit = den
        if i.per_amount is not None:
            for e in i.equivalents:
                if e.amount is not None and e.per_amount is None and unit_family(e.unit) in ("mass", "mole"):
                    e.per_amount, e.per_unit = i.per_amount, i.per_unit


def _count_options(text: str) -> set:
    """Có thể đếm số lượng hàm lượng theo nhiều cách (mẫu số, ngoặc, mệnh đề 'tương đương'); trả mọi khả năng."""
    t = clean_ws(text)
    if not t:
        return set()
    hidden, _ = _hide_parens(t)
    no_paren = re.sub(r"\x01\d+\x01", " ", hidden)
    no_eq = RE_EQUIV_BARE.sub("", no_paren)
    return {len(find_quantities(t)), len(_qtys_with_per(t)),
            len(find_quantities(no_eq)), len(_qtys_with_per(no_eq))} - {0}


def is_plausible(row: ParsedRow, strength_text: str, ingredient_text: str = "") -> bool:
    """Kết quả bóc có ĐÁNG TIN không? (dùng thay cho việc đoán 'mô tả tự do' trước khi bóc)

      - mọi hoạt chất có hàm lượng, không lệch số lượng
      - TÊN trông như tên hoạt chất (3-50 ký tự, không có 'chứa', 'mỗi', ':', '≥'...)
      - số hoạt chất khớp một cách đếm hợp lý số hàm lượng ở cột L (hoặc cột K nếu L không có số)
    Vắc xin, dinh dưỡng và mô tả dài kiểu liệt kê sẽ KHÔNG qua và ở lại chờ xử lý.
    """
    if not row.ingredients or not all(i.amount is not None for i in row.ingredients):
        return False
    if {W_COUNT_MISMATCH, W_NO_QUANTITY} & set(row.warnings):
        return False
    for i in row.ingredients:
        if len(i.name) < 3 or len(i.name) > 50 or _BAD_NAME.search(i.name):
            return False
    opts = _count_options(strength_text) or _count_options(ingredient_text)
    n = len(row.ingredients)
    return n in opts or (row.pack_amount is not None and n + 1 in opts)


def parse_row(row_id: int, source_row: int, ingredient: str, strength: str
              ) -> ParsedRow:
    """Parse một dòng input hoặc master.

    Dòng bị heuristic xếp 'mô tả tự do' (tier D) KHÔNG còn bị bỏ ngay: thử bóc theo vài biến thể
    (bỏ tiền tố ở cột L, rồi ở cả K và L), chỉ nhận khi kết quả qua is_plausible.
    Không qua thì giữ nguyên hành vi cũ (chờ xử lý).
    """
    row = _parse_row(row_id, source_row, ingredient, strength, gate=True)
    if row.parse_source != "pending_ai":
        return row
    st, ing = clean_ws(strength), clean_ws(ingredient)
    k_prep, k_den = _prepare_descriptive(ing)
    l_prep, l_den = _prepare_descriptive(st)
    variants = [
        (ing, st, None),                          # đã duyệt: bóc nguyên trạng
        (ing, RE_L_HEADER.sub("", st), None),     # đã duyệt: bỏ tiền tố ở cột hàm lượng
        (k_prep, l_prep, k_den or l_den),         # bỏ tiền tố ở cả K và L
        (k_prep, st, k_den),
        (ing, l_prep, l_den),
    ]
    den_all = k_den or l_den           # mẫu số từ tiền tố là thuộc tính của CHUỖI GỐC -> áp cho mọi biến thể
    seen = set()
    for k2, l2, den in variants:
        if (k2, l2) in seen:
            continue
        seen.add((k2, l2))
        alt = _parse_row(row_id, source_row, k2, l2, gate=False)
        if den or den_all:
            _apply_den(alt, den or den_all)
        if is_plausible(alt, l2, k2):
            alt.raw_strength, alt.raw_ingredient = st, ing    # luôn giữ nguyên văn
            alt.warnings.append(W_FREEFORM_ACCEPTED)
            return alt
    return row
