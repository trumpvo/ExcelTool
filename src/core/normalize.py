"""Hàm chuẩn hoá THUẦN — không đọc DB, không gọi mạng, không I/O.

Đây là nơi duy nhất cần unit test kỹ: mọi quyết định "giống/khác" cuối cùng
đều đi qua đây.

Nguyên tắc: không bao giờ ĐOÁN im lặng. Chỗ nào mơ hồ thì vẫn trả kết quả
nhưng kèm warning để tầng trên đẩy sang người xem.
"""
from __future__ import annotations

import re
import unicodedata
from decimal import Decimal, InvalidOperation
from typing import List, Optional, Tuple

# ---------------------------------------------------------------
# Khoảng trắng & ký tự ẩn
# ---------------------------------------------------------------
_INVISIBLE = dict.fromkeys(map(ord, "​‌‍﻿"), None)


def clean_ws(s: Optional[str]) -> str:
    """NBSP -> space, gỡ zero-width, gộp mọi whitespace, strip."""
    if s is None:
        return ""
    s = str(s).replace("\xa0", " ").translate(_INVISIBLE)
    return re.sub(r"\s+", " ", s).strip()


def strip_accents(s: str) -> str:
    """Bỏ dấu tiếng Việt. Xử lý riêng đ/Đ vì không phải dấu tổ hợp."""
    s = s.replace("đ", "d").replace("Đ", "D")
    return "".join(c for c in unicodedata.normalize("NFD", s)
                   if not unicodedata.combining(c))


def norm_key(s: Optional[str]) -> str:
    """Khoá so sánh tên: NFKC + bỏ dấu + thường + gỡ dấu câu thừa.

    Dùng để tra AliasMap và so tên. KHÔNG dùng để hiển thị —
    giá trị hiển thị luôn là nguyên văn.
    """
    s = clean_ws(s)
    if not s:
        return ""
    s = unicodedata.normalize("NFKC", s)
    s = strip_accents(s).lower()
    s = re.sub(r"[^\w\s%/.+-]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


# ---------------------------------------------------------------
# Đơn vị
# ---------------------------------------------------------------
# family -> {đơn vị chuẩn: hệ số quy về base của family}
UNIT_FAMILIES = {
    "mass": {"mcg": Decimal(1), "mg": Decimal(1000),
             "g": Decimal(10) ** 6, "kg": Decimal(10) ** 9},
    "volume": {"ml": Decimal(1), "l": Decimal(1000)},
    "iu": {"iu": Decimal(1)},
    "percent": {"%": Decimal(1)},
    "dose": {"nhát xịt": Decimal(1), "liều": Decimal(1), "viên": Decimal(1)},
}

UNIT_ALIASES = {
    "µg": "mcg", "ug": "mcg", "μg": "mcg", "microgram": "mcg", "mcg": "mcg",
    "mg": "mg", "miligram": "mg", "milligram": "mg",
    "g": "g", "gam": "g", "gr": "g", "gram": "g",
    "kg": "kg",
    "ml": "ml", "mL": "ml", "millilit": "ml", "mililit": "ml",
    "l": "l", "lit": "l", "litre": "l", "liter": "l",
    "iu": "iu", "ui": "iu", "đvqt": "iu",
    "%": "%",
}

# Đơn vị ĐẶC THÙ 'USP unit' (enzym như alphachymotrypsin: '4200 USP unit'):
# giữ nguyên hàm lượng, chỉ so bằng nhau cùng đơn vị, không quy đổi sang đơn vị khác.
UNIT_FAMILIES["usp"] = {"usp": Decimal(1)}
UNIT_ALIASES.update({"usp unit": "usp", "usp units": "usp", "usp": "usp"})
# Đơn vị 'U' (Feiba: '500 U'): đơn vị hoạt lực riêng, chỉ so U với U.
UNIT_FAMILIES["unit"] = {"u": Decimal(1)}
UNIT_ALIASES["u"] = "u"

# Nồng độ mol (thuốc cản quang: '0,5mmol/ml'). Không quy đổi mol <-> khối lượng (cần phân tử khối),
# chỉ so mol với mol; 'mmol' là đơn vị gốc.
UNIT_FAMILIES["mole"] = {"mmol": Decimal(1), "mol": Decimal(1000), "umol": Decimal("0.001")}
UNIT_ALIASES.update({"mmol": "mmol", "mol": "mol", "umol": "umol", "µmol": "umol"})

# thứ tự quan trọng: đơn vị dài đứng trước để regex không ăn mất phần đuôi
_UNIT_PATTERN = "|".join(
    sorted((re.escape(u) for u in UNIT_ALIASES), key=len, reverse=True)
)

# hệ số nhân tiếng Việt
SCALE_WORDS = {"nghìn": Decimal(10) ** 3, "ngàn": Decimal(10) ** 3,
               "triệu": Decimal(10) ** 6, "tỷ": Decimal(10) ** 9,
               "tỉ": Decimal(10) ** 9}


def normalize_unit(u: Optional[str]) -> Optional[str]:
    """'µg' -> 'mcg', 'UI' -> 'iu'. Trả None nếu không nhận ra."""
    if not u:
        return None
    key = clean_ws(u).lower().rstrip(".")
    return UNIT_ALIASES.get(key)


def unit_family(unit: Optional[str]) -> Optional[str]:
    if not unit:
        return None
    for fam, units in UNIT_FAMILIES.items():
        if unit in units:
            return fam
    return None


def to_base(amount: Optional[Decimal], unit: Optional[str]
            ) -> Tuple[Optional[Decimal], Optional[str]]:
    """Quy về đơn vị gốc của family: mass->mcg, volume->ml. IU/% giữ nguyên."""
    if amount is None or not unit:
        return None, None
    fam = unit_family(unit)
    if fam is None:
        return None, None
    base_unit = next(iter(UNIT_FAMILIES[fam]))
    return amount * UNIT_FAMILIES[fam][unit], base_unit


# ---------------------------------------------------------------
# Số — phần nguy hiểm nhất
# ---------------------------------------------------------------
W_MIXED_SEP = "AMBIGUOUS_MIXED_SEPARATOR"
W_THREE_DIGIT = "AMBIGUOUS_3DIGIT_AFTER_COMMA"
W_NOT_A_NUMBER = "NOT_A_NUMBER"


def parse_number(token: str) -> Tuple[Optional[Decimal], List[str]]:
    """Chuỗi số -> Decimal + danh sách cảnh báo.

    File thật dùng LẪN LỘN ',' và '.' làm dấu thập phân, nên không thể
    cố định một locale. Luật:
      - có cả ',' và '.'  -> dấu xuất hiện SAU là thập phân, cảnh báo
      - chỉ ','           -> coi là thập phân (quy ước VN, đúng với data này)
                             nếu đúng 3 chữ số sau dấu -> cảnh báo (dễ nhầm dấu nghìn)
      - nhiều ','         -> đây là DANH SÁCH (vd '6,11,16,18'), không phải số
      - chỉ '.'           -> thập phân
    Decimal dựng từ chuỗi, không bao giờ từ float.
    """
    warns: List[str] = []
    s = clean_ws(token).replace(" ", "")
    if not s:
        return None, [W_NOT_A_NUMBER]

    n_comma, n_dot = s.count(","), s.count(".")

    if n_comma and n_dot:
        warns.append(W_MIXED_SEP)
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif n_comma > 1:
        return None, [W_NOT_A_NUMBER]          # '6,11,16,18' là danh sách
    elif n_comma == 1:
        int_part, frac = s.split(",")
        # '0,015' không thể là dấu nghìn (không ai viết 0 nghìn) -> không cảnh báo.
        if len(frac) == 3 and int_part.lstrip("0") != "":
            warns.append(W_THREE_DIGIT)        # 5,390 -> 5.390 (đúng với data này)
        s = s.replace(",", ".")

    if n_dot > 1:
        return None, [W_NOT_A_NUMBER]

    try:
        return Decimal(s), warns
    except InvalidOperation:
        return None, [W_NOT_A_NUMBER]


_QTY_RE = re.compile(
    r"(?P<num>\d[\d.,]*)\s*"
    r"(?P<scale>nghìn|ngàn|triệu|tỷ|tỉ)?\s*"
    r"(?P<unit>" + _UNIT_PATTERN + r")(?![a-zA-Z])",
    re.IGNORECASE,
)


def find_quantities(text: str) -> List[dict]:
    """Tìm mọi cụm <số [hệ số] đơn vị> trong chuỗi.

    Trả list dict: amount, unit, raw, span, warnings.
    Không quyết định cụm đó thuộc hoạt chất nào — việc đó của parser.
    """
    out: List[dict] = []
    for m in _QTY_RE.finditer(text or ""):
        unit = normalize_unit(m.group("unit"))
        raw_num = m.group("num")
        fam = unit_family(unit)
        # Dấu phẩy + đúng 3 chữ số: nghĩa phụ thuộc ĐƠN VỊ (đã kiểm trên dữ liệu thật):
        #   IU (đơn vị hoạt lực): '750,000 IU', '65,000 IU' là HÀNG NGHÌN -> 750000
        #   mg/g/%/ml/mmol      : '5,390mg', '11,120mg', '1,075g'  là SỐ THẬP PHÂN
        if fam == "iu" and re.fullmatch(r"\d{1,3}(?:,\d{3})+", raw_num):
            amount, warns = Decimal(raw_num.replace(",", "")), []
        else:
            amount, warns = parse_number(raw_num)
            if W_THREE_DIGIT in warns and fam in ("mass", "volume", "percent", "mole"):
                warns = [w for w in warns if w != W_THREE_DIGIT]
        if amount is None or unit is None:
            continue
        scale = m.group("scale")
        if scale:
            amount *= SCALE_WORDS[scale.lower()]
        out.append({"amount": amount, "unit": unit, "raw": m.group(0).strip(),
                    "span": m.span(), "warnings": warns})
    return out


def amounts_equal(a: Optional[Decimal], ua: Optional[str],
                  b: Optional[Decimal], ub: Optional[str]) -> bool:
    """So hàm lượng SAU khi quy về đơn vị gốc. Khác family -> không bằng.

    Không có tolerance nghiệp vụ: hàm lượng thuốc lệch là lệch.
    Decimal nên 0,5mg == 0,50mg tự khớp, không cần nới.
    """
    if a is None or b is None or not ua or not ub:
        return False
    fa, fb = unit_family(ua), unit_family(ub)
    if fa is None or fb is None or fa != fb:
        return False
    va, _ = to_base(a, ua)
    vb, _ = to_base(b, ub)
    return va is not None and vb is not None and va == vb


# ---------------------------------------------------------------
# Biến thể CÁCH VIẾT của tên hoạt chất
#
# Chỉ xử lý khác biệt về chính tả giữa quy ước Latin hoá VN (Dược điển VN)
# và INN quốc tế. KHÔNG xử lý đồng nghĩa dược lý:
#   Paracetamol / Acetaminophen  -> vẫn là HAI tên khác nhau.
#
# Đã kiểm trên 397 tên hoạt chất thật trong master: 0 trường hợp gộp nhầm
# hai thuốc khác nhau. 17 "va chạm" đều là cùng một thuốc được master ghi
# hai kiểu (amlodipin + amlodipine cùng tồn tại trong master).
# ---------------------------------------------------------------
SALT_SUFFIXES = (
    "hydroclorid", "hydrochlorid", "hydrochloride", "clorid", "chloride",
    "dihydroclorid", "dihydrochlorid", "dihydrochloride",
    "natri", "kali", "calci", "magnesi", "sodium", "potassium",
    "sulfat", "sulfate", "phosphat", "phosphate", "besilat", "besylate",
    "maleat", "maleate", "mesilat", "mesylate", "tartrat", "tartrate",
    "succinat", "succinate", "fumarat", "fumarate", "acetat", "acetate",
    "citrat", "citrate", "nitrat", "nitrate", "oxalat", "stearat",
    "lactat", "lactate", "gluconat", "bromid", "bromide", "iodid",
    "monohydrat", "dihydrat", "trihydrat", "heptahydrat", "hydrat",
    "monohydrate", "dihydrate", "trihydrate", "arginine", "arginin",
    "propanediol", "trihydrate",
)
_SALT_RE = re.compile(r"\s+(?:" + "|".join(sorted(SALT_SUFFIXES, key=len,
                                                  reverse=True)) + r")\b",
                      re.IGNORECASE)


def vn_latin_key(s: Optional[str]) -> str:
    """Khoá so sánh bỏ qua khác biệt quy ước Latin hoá VN <-> INN.

    amlodipin  == amlodipine     (bỏ -e cuối)
    amoxicilin == amoxicillin    (gộp phụ âm đôi)
    cefalexin  == cephalexin     (ph -> f)
    """
    k = norm_key(s)
    if not k:
        return ""
    k = k.replace("ph", "f")
    k = re.sub(r"(?<=[a-z])y(?=[a-z])", "i", k)
    k = re.sub(r"(.)\1+", r"\1", k)
    k = re.sub(r"e\b", "", k)
    k = re.sub(r"[^a-z0-9 ]", " ", k)
    return re.sub(r"\s+", " ", k).strip()


def strip_salt(s: Optional[str]) -> str:
    """Bỏ hậu tố dạng muối: 'Salbutamol sulfat' -> 'salbutamol'.

    Chỉ bỏ khi còn lại phần tên có nghĩa (>= 4 ký tự).
    """
    k = norm_key(s)
    if not k:
        return ""
    out = _SALT_RE.sub("", k).strip()
    return out if len(out) >= 4 else k


def base_key(s: Optional[str]) -> str:
    """Khoá lỏng nhất: bỏ muối + Latin hoá. Dùng cho vùng xám, KHÔNG auto-match."""
    return vn_latin_key(strip_salt(s))
