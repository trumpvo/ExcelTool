"""Đối chiếu dòng input với ProductMaster.

THỨ TỰ ƯU TIÊN của hàm lượng (người dùng chốt):

  TIÊN QUYẾT   hàm lượng chính           phải khớp, lệch là loại   (623,4mg/ml)
  ƯU TIÊN 1    mốc quy đổi               xếp hạng cao hơn nếu khớp (tương ứng 300mg Iod)
  ƯU TIÊN 2    quy cách đóng gói         xếp hạng cao hơn nếu khớp (, 50ml)

Ưu tiên 1 và 2 chỉ để XẾP HẠNG các ứng viên đã qua cổng tiên quyết, không loại ai.
Khớp CHỈ qua mốc quy đổi (hàm lượng chính lệch) không bao giờ tự MATCH -> CẦN DUYỆT.

Các cổng, cái rẻ và chắc chắn chạy trước:
  1. SỐ THÀNH PHẦN   khác nhau -> loại
  2. TÊN hoạt chất   khác tên  -> loại (ngoại lệ duy nhất: Latin hoá VN <-> INN)
  3. HÀM LƯỢNG chính lệch      -> loại, AI không được ghi đè
  4. xếp hạng theo mốc quy đổi, rồi quy cách

Rule ĐẶC THÙ (mỹ phẩm/vitamin, special_rules.json) đi đường riêng.
"""
from __future__ import annotations

import sqlite3
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Dict, List, Optional, Sequence, Tuple

from src.core.models import (
    Candidate, Ingredient, MatchResult, ParsedRow,
    ST_ERROR, ST_FOUND, ST_INCOMPLETE, ST_MATCH, ST_NO_MATCH, ST_REVIEW, TIER_EMPTY,
)
from src.core.normalize import (
    amounts_equal, base_key, norm_key, strip_salt, to_base, unit_family,
    vn_latin_key,
)
from src.core.normalize import find_quantities
from src.core.parser import parse_row
from src.core.special_rules import (
    SpecialRule, load_representatives, load_rules, members_of, parse_representative, rule_for,
)

# lý do
R_COUNT = "số thành phần lệch"
R_AMOUNT = "hàm lượng lệch"
R_NAME_EXACT = "tên khớp nguyên văn"
R_NAME_NORM = "tên khớp sau chuẩn hoá"
R_NAME_ALIAS = "tên khớp qua AliasMap"
R_NAME_LATIN = "tên khớp sau Latin-hoá VN"
R_NAME_SALT = "tên khớp sau bỏ dạng muối"      # ĐÃ TẮT — xem _name_relation
R_CONC_DIFF = "quy cách/nồng độ khác"
R_CONC_MISSING = "input là nồng độ, master không khai nồng độ"
R_NAME_DIFF = "tên khác"
R_NO_PARSE = "không parse được"


@dataclass
class MasterEntry:
    """Một dòng master đã parse sẵn (parse 1 lần lúc nạp index)."""
    product_code: str
    product_name: str
    active_ingredient: Optional[str]
    strength: Optional[str]
    parsed: ParsedRow
    name_keys: List[str]          # norm_key của từng tên thành phần


@dataclass
class SpecialEntry:
    """Sản phẩm thuộc rule đặc thù — KHÔNG đi qua parse thông thường."""
    product_code: str
    product_name: str
    active_ingredient: str
    strength: Optional[str]
    rule: SpecialRule
    members: List[str]
    pack_amount: Optional[Decimal] = None
    pack_unit: Optional[str] = None


class MasterIndex:
    """Index master trong RAM. 748 dòng -> không đáng kể."""

    def __init__(self, entries: List[MasterEntry],
                 alias: Optional[Dict[str, set]] = None,
                 special: Optional[List[SpecialEntry]] = None):
        self.entries = entries
        self.alias = alias or {}
        self.special = special or []
        # Index theo CẢ khoá chặt lẫn khoá lỏng. Blocking chỉ để THU HẸP ứng viên;
        # việc quyết định khớp hay không là của score_pair. Dùng khoá chặt ở đây
        # sẽ loại mất ứng viên chỉ khác cách viết (Amlodipin vs Amlodipine).
        self._by_key: Dict[str, List[MasterEntry]] = {}
        for e in entries:
            for i in e.parsed.ingredients:
                if not i.name:
                    continue
                for k in {norm_key(i.name), vn_latin_key(i.name), base_key(i.name)}:
                    if k:
                        self._by_key.setdefault(k, []).append(e)

    @classmethod
    def from_db(cls, conn: sqlite3.Connection, refresh: bool = True) -> "MasterIndex":
        """Dựng index từ master ĐÃ CHUẨN HOÁ trong DB (không bóc tách lại).

        refresh=True: nếu bảng chuẩn hoá lệch so với ProductMaster/parser/rule thì tự chuẩn hoá lại.
        """
        from src.core import master_store
        if refresh:
            master_store.ensure_fresh(conn)
        parsed = master_store.load_parsed(conn)
        entries: List[MasterEntry] = []
        for r in conn.execute("SELECT ProductCode, ProductName, ActiveIngredient, Strength FROM ProductMaster"):
            p = parsed.get(r["ProductCode"])
            if p is None:               # không bóc được thành phần nào / rule đặc thù -> không vào entries
                continue
            entries.append(MasterEntry(
                product_code=r["ProductCode"], product_name=r["ProductName"],
                active_ingredient=r["ActiveIngredient"], strength=r["Strength"],
                parsed=p, name_keys=[norm_key(i_.name) for i_ in p.ingredients]))
        return cls(entries, cls._load_alias(conn), master_store.load_special(conn))

    @staticmethod
    def _load_alias(conn: sqlite3.Connection) -> Dict[str, set]:
        alias: Dict[str, set] = {}
        for a in conn.execute("SELECT VariantNorm, MasterNorm FROM AliasMap"):
            alias.setdefault(a["VariantNorm"], set()).add(a["MasterNorm"])
            alias.setdefault(a["MasterNorm"], set()).add(a["VariantNorm"])
        return alias

    @classmethod
    def from_products(cls, conn: sqlite3.Connection) -> "MasterIndex":
        """ĐƯỜNG THAM CHIẾU: bóc tách thẳng ProductMaster, bỏ qua bảng chuẩn hoá.

        Chỉ dùng để đối chiếu với from_db (test tương đương) hoặc khi nghi bảng chuẩn hoá hỏng.
        """
        entries: List[MasterEntry] = []
        special: List[SpecialEntry] = []
        rules = load_rules()
        reps = load_representatives()
        rows = conn.execute(
            "SELECT ProductCode, ProductName, ActiveIngredient, Strength, SourceRow "
            "FROM ProductMaster").fetchall()
        for i, r in enumerate(rows):
            rule = rule_for(r["ActiveIngredient"], rules, r["ProductCode"])
            if rule:
                q = find_quantities(r["Strength"] or "")
                special.append(SpecialEntry(
                    product_code=r["ProductCode"], product_name=r["ProductName"],
                    active_ingredient=r["ActiveIngredient"] or r["ProductName"], strength=r["Strength"],
                    rule=rule, members=members_of(r["ActiveIngredient"]),
                    pack_amount=q[0]["amount"] if q else None,
                    pack_unit=q[0]["unit"] if q else None))
                continue
            rep = reps.get(str(r["ProductCode"]))
            p = (parse_representative(rep, i, r["SourceRow"]) if rep else
                 parse_row(i, r["SourceRow"], r["ActiveIngredient"] or "", r["Strength"] or ""))
            entries.append(MasterEntry(
                product_code=r["ProductCode"], product_name=r["ProductName"],
                active_ingredient=r["ActiveIngredient"], strength=r["Strength"],
                parsed=p, name_keys=[norm_key(i_.name) for i_ in p.ingredients],
            ))
        return cls(entries, cls._load_alias(conn), special)

    def candidates_for(self, names: Sequence[str]) -> List[MasterEntry]:
        """Blocking: master có ít nhất 1 tên trùng ở BẤT KỲ mức khoá nào."""
        seen, out = set(), []
        expanded = set()
        for n in names:
            for k in (norm_key(n), vn_latin_key(n), base_key(n)):
                if k:
                    expanded.add(k)
                    expanded |= self.alias.get(k, set())
        for k in expanded:
            for e in self._by_key.get(k, []):
                if e.product_code not in seen:
                    seen.add(e.product_code)
                    out.append(e)
        return out


# ---------------------------------------------------------------
# QUY TẮC TÊN (người dùng chốt): tên hoạt chất khác nhau là REJECT.
# Ngoại lệ DUY NHẤT: cùng một tên viết theo quy ước Latin hoá VN vs INN
# quốc tế (Amlodipin / Amlodipine).
#
# Khác dạng muối (Metformin / Metformin hydrochloride) KHÔNG còn là luật tự
# động — nó phải đi qua AliasMap, tức là có người duyệt một lần. Suy ra hai
# tên đó là một là PHÁN ĐOÁN; một dòng AliasMap đã duyệt là DỮ KIỆN.
NAME_SCORE = {
    R_NAME_EXACT: 1.0,
    R_NAME_NORM: 1.0,
    R_NAME_ALIAS: 1.0,     # đã có người duyệt -> tin tuyệt đối
    R_NAME_LATIN: 1.0,     # ngoại lệ được cho phép
}


def _name_relation(a: str, b: str, alias: Dict[str, set]) -> Optional[str]:
    """Quan hệ giữa 2 tên. None = KHÁC TÊN -> reject, không chấm điểm.

    Không có mức "gần giống". Hoặc là cùng một tên, hoặc là khác.
    """
    if a == b:
        return R_NAME_EXACT
    ka, kb = norm_key(a), norm_key(b)
    if ka and ka == kb:
        return R_NAME_NORM
    if kb in alias.get(ka, set()):
        return R_NAME_ALIAS
    la, lb = vn_latin_key(a), vn_latin_key(b)
    if la and la == lb:
        return R_NAME_LATIN
    return None


def salt_alias_candidate(a: str, b: str) -> bool:
    """Hai tên chỉ khác ở dạng muối -> ỨNG VIÊN cho AliasMap, chưa phải khớp.

    Dùng để gom danh sách cho người duyệt một lần, KHÔNG dùng để match.
    """
    if _name_relation(a, b, {}) is not None:
        return False
    sa, sb = base_key(a), base_key(b)
    return bool(sa) and sa == sb


# ---------------------------------------------------------------
# TÓM TẮT cho cột Cảnh báo (Candidate.name_note / amount_note).
# Thứ tự ưu tiên người dùng chốt: HOẠT CHẤT trước — sai hoạt chất thì hàm lượng khớp cũng vô nghĩa,
# nên hàm lượng chỉ được nói tới khi tên khớp (hoặc chỉ khác dạng muối).
AMOUNT_SKIP = "không xét (hoạt chất chưa khớp)"
_REL_LABEL = {R_NAME_LATIN: "khác cách viết", R_NAME_ALIAS: "cặp tên đã duyệt"}


def _partial_name_note(hits: List[str], n_in: int, n_master: int) -> str:
    """hits = tên hoạt chất của input có trong sản phẩm. n_in / n_master = số hoạt chất mỗi bên."""
    if not hits:
        return "KHÁC hoạt chất"
    names = ", ".join(hits)
    if len(hits) < n_in:
        tail = f"; master có {n_master} hoạt chất" if n_master != n_in else ""
        return f"chỉ khớp {len(hits)}/{n_in} hoạt chất của input ({names}){tail}"
    if n_master != n_in:
        return f"khớp {names} nhưng master có {n_master} hoạt chất, input có {n_in}"
    return "khớp hoàn toàn"


def _in_input_order(items: list, mine: List[Ingredient]) -> list:
    """Các cặp đã ghép theo tên sắp xếp -> trả về theo thứ tự hoạt chất trong file input."""
    pos = {id(x): i for i, x in enumerate(mine)}
    return sorted(items, key=lambda t: pos[id(t[0])])


def _amount_note(pairs: List[Tuple[Ingredient, Ingredient, Optional[str], bool]]) -> str:
    """pairs = (input, master, kind, nới_tổng_vs_nồng_độ). Cái tệ nhất được nói trước."""
    def show(x: Ingredient, y: Ingredient) -> str:
        pre = f"{x.name}: " if len(pairs) > 1 else ""
        return f"{pre}input {x.amount_display() or '?'} vs master {y.amount_display() or '?'}"
    fail = [show(x, y) for x, y, k, _m in pairs if k is None]
    if fail:
        return "KHÁC (" + "; ".join(fail) + ")"
    equiv = [show(x, y) for x, y, k, _m in pairs if k == "equivalent"]
    if equiv:
        return "chỉ khớp ở mốc quy đổi, hàm lượng chính khác (" + "; ".join(equiv) + ")"
    mixed = [show(x, y) for x, y, _k, m in pairs if m]
    if mixed:
        return "khớp nhưng CẦN KIỂM TAY quy cách (" + "; ".join(mixed) + ")"
    return "khớp (" + " + ".join(x.amount_display() or "?" for x, _y, _k, _m in pairs) + ")"


PERCENT_TO_MCG_PER_ML = Decimal(10000)      # 1% (w/v) = 1g/100ml = 10mg/ml = 10000 mcg/ml
PERCENT_W_W = Decimal(100)                  # 1% (w/w) = 1g/100g -> tỉ lệ 0,01 (cùng thang với mg/g: mcg/mcg)


def pack_is_mass(row: ParsedRow) -> bool:
    """Quy cách đóng gói của dòng tính bằng KHỐI LƯỢNG ('3,5g', 'tuýp 5g') -> '%' của dòng là w/w."""
    return row.pack_amount is not None and unit_family(row.pack_unit) == "mass"


def _conc(i: Ingredient, ww: bool = False):
    """Nồng độ chuẩn hoá để so sánh, hoặc None nếu đây là hàm lượng TỔNG.

    - '%' là một nồng độ (w/v): 1% ≡ 10mg/ml, 10% ≡ 100mg/ml.
    - ww=True: '%' này là KHỐI LƯỢNG/KHỐI LƯỢNG (w/w) — dòng có quy cách tính bằng khối lượng
      ('0.3%/3,5g' = thuốc mỡ tuýp 3,5g). 1% w/w = 10mg/g -> loại 'mass/mass', KHÔNG bằng mg/ml.
      (người dùng duyệt 2026-11-28: Ofloxacin 0.3%/3,5g không được khớp OFLOVID 15mg/5ml)
    - '<số><đv>/<số><đv>' quy về đơn vị gốc: 500mg/100ml ≡ 5mg/ml.
    Trả (loại, giá trị); hai nồng độ chỉ bằng nhau khi CÙNG loại và cùng giá trị.
    """
    if i.amount is None:
        return None
    if i.unit == "%":
        if ww:
            return ("mass/mass", i.amount / PERCENT_W_W)
        return ("mass/volume", i.amount * PERCENT_TO_MCG_PER_ML)
    if i.per_amount is not None:
        ab, _ = to_base(i.amount, i.unit)
        pb, _ = to_base(i.per_amount, i.per_unit)
        if ab is None or not pb:
            return None
        return (f"{unit_family(i.unit)}/{unit_family(i.per_unit)}", ab / pb)
    return None


def _quantity_matches(a: Ingredient, b: Ingredient, ww: Tuple[bool, bool] = (False, False)) -> bool:
    """So hàm lượng. Hai trục: TỔNG và NỒNG ĐỘ — không trộn lẫn.

    R10 — không phán đoán:
      cả hai là nồng độ          -> so NỒNG ĐỘ
        '500mg/100ml' == '5mg/ml';   '1%' == '10mg/ml';   '10%' == '100mg/ml'
      cả hai là hàm lượng tổng   -> so TỔNG:   '500mg' == '0,5g'
      một bên nồng độ, bên kia tổng -> KHÔNG khớp
        'Levofloxacin 500mg/100ml' (truyền) vs 'Levofloxacin 500mg' (viên)  ✗
      NGOẠI LỆ (người dùng duyệt 2026-11-15): '<tổng>/<thể tích>' (mẫu số ≠ 1, đơn vị thể tích)
      với tổng cùng tử số ('600mg/15ml' vs '600mg') -> vẫn khớp nhưng KÈM CẢNH BÁO
      (xem _mixed_total_equal); logic nằm ở score_pair, không ở hàm này.
      '%' w/w (ww, quy cách tính bằng khối lượng) KHÔNG bằng mg/ml; hai bên cùng ghi '%' thì vẫn so con số.
    """
    if a.unit == "%" and b.unit == "%":
        ww = (False, False)            # '1%' vs '1%': cùng cách ghi -> so con số như cũ
    ca, cb = _conc(a, ww[0]), _conc(b, ww[1])
    if ca is not None and cb is not None:
        return ca == cb
    if ca is None and cb is None:
        return amounts_equal(a.amount, a.unit, b.amount, b.unit)
    return False


def _mixed_total_equal(a: Ingredient, b: Ingredient, ww: Tuple[bool, bool] = (False, False)) -> bool:
    """Một bên là '<tổng>/<thể tích đóng gói>' (600mg/15ml), bên kia chỉ là tổng (600mg),
    và TỬ SỐ bằng nhau. Vẫn tính là khớp nhưng PHẢI kèm cảnh báo cho người dùng kiểm tay.

    Chỉ áp cho mẫu số có số lượng khác 1 ('mg/15ml'). '20mg/ml' là tốc độ/nồng độ thật,
    tử số bằng tổng chỉ khi thể tích đúng 1ml — không suy ra được -> vẫn KHÔNG khớp.
    """
    def has_pack_den(i: Ingredient) -> bool:
        return (i.per_amount is not None and i.per_amount != 1 and i.unit != "%"
                and unit_family(i.per_unit) == "volume")

    ca, cb = _conc(a, ww[0]), _conc(b, ww[1])
    if (ca is None) == (cb is None):
        return False
    conc, total = (a, b) if ca is not None else (b, a)
    if not has_pack_den(conc):
        return False
    return amounts_equal(conc.amount, conc.unit, total.amount, total.unit)


def _eq_as_ingredient(eq, name: str = "") -> Ingredient:
    """Mốc quy đổi -> Ingredient tạm, để so bằng ĐÚNG luật hai trục như hàm lượng chính."""
    return Ingredient(name=eq.name or name, amount=eq.amount, unit=eq.unit,
                      per_amount=eq.per_amount, per_unit=eq.per_unit)


def _amount_relation(a: Ingredient, b: Ingredient, ww: Tuple[bool, bool] = (False, False)) -> Optional[str]:
    """'primary' = khớp hàm lượng chính (TIÊN QUYẾT) · 'equivalent' = chỉ khớp qua
    mốc quy đổi · None = lệch.

    Mốc quy đổi đi qua _quantity_matches nên vẫn tuân R10: mốc '320mg/ml' không
    khớp với tổng '320mg'.
    """
    if _quantity_matches(a, b, ww):
        return "primary"
    found = None
    for eq in a.equivalents:
        if eq.amount is not None and _quantity_matches(_eq_as_ingredient(eq, a.name), b, ww):
            if eq.alternative:
                return "primary"          # cách viết ngang hàng, không phải mốc phụ
            found = "equivalent"
    for eq in b.equivalents:
        if eq.amount is not None and _quantity_matches(a, _eq_as_ingredient(eq, b.name), ww):
            if eq.alternative:
                return "primary"
            found = "equivalent"
    return found


def _eq_rank(a: Ingredient, b: Ingredient, ww: Tuple[bool, bool] = (False, False)) -> int:
    """ƯU TIÊN 1 — mốc quy đổi: 2 khớp · 1 trung tính (một bên không khai) · 0 xung đột."""
    if not a.equivalents or not b.equivalents:
        return 1
    for ea in a.equivalents:
        for eb in b.equivalents:
            if ea.amount is None or eb.amount is None:
                continue
            if _quantity_matches(_eq_as_ingredient(ea, a.name),
                                 _eq_as_ingredient(eb, b.name), ww):
                return 2
    return 0


def _pack_rank(pa: Optional[Decimal], ua: Optional[str],
               pb: Optional[Decimal], ub: Optional[str]) -> int:
    """ƯU TIÊN 2 — quy cách đóng gói: 2 khớp · 1 trung tính · 0 khác."""
    if pa is None or pb is None:
        return 1
    return 2 if amounts_equal(pa, ua, pb, ub) else 0


def score_pair(row: ParsedRow, entry: MasterEntry,
               alias: Dict[str, set]) -> Candidate:
    """Chấm điểm 1 cặp. score_detail tách theo trường để soi được."""
    cand = Candidate(product_code=entry.product_code,
                     product_name=entry.product_name,
                     active_ingredient=entry.active_ingredient,
                     strength=entry.strength)
    mine, theirs = row.ingredients, entry.parsed.ingredients

    # --- GATE 1: số thành phần ---------------------------------
    if len(mine) != len(theirs):
        cand.score = 0.0
        cand.score_detail = {"count": 0.0}
        cand.reasons.append(f"{R_COUNT} ({len(mine)} vs {len(theirs)})")
        hits = [x.name for x in mine if any(_name_relation(x.name, y.name, alias) for y in theirs)]
        cand.name_note = _partial_name_note(hits, len(mine), len(theirs))
        cand.amount_note = AMOUNT_SKIP
        return cand

    # sắp theo khoá tên để thứ tự không ảnh hưởng
    a_sorted = sorted(mine, key=lambda i: norm_key(i.name))
    b_sorted = sorted(theirs, key=lambda i: norm_key(i.name))

    n = len(a_sorted) or 1
    ww = (pack_is_mass(row), pack_is_mass(entry.parsed))     # '%' của bên nào là w/w
    name_hits = 0.0
    n_salt_only = 0
    n_primary = n_equiv = n_fail = 0
    eq_ranks: List[int] = []
    rels: List[Tuple[Ingredient, Ingredient, Optional[str]]] = []
    amounts: List[Tuple[Ingredient, Ingredient, Optional[str], bool]] = []
    for x, y in zip(a_sorted, b_sorted):
        rel = _name_relation(x.name, y.name, alias)
        rels.append((x, y, rel))
        if rel:
            name_hits += NAME_SCORE.get(rel, 1.0)
            cand.reasons.append(f"{x.name} ~ {y.name}: {rel}")
        else:
            if salt_alias_candidate(x.name, y.name):
                n_salt_only += 1
                cand.alias_pairs.append((x.name, y.name))
            cand.reasons.append(
                f"{R_NAME_DIFF}: {x.name!r} vs {y.name!r}"
                + ("  [chỉ khác dạng muối — cân nhắc thêm vào AliasMap]"
                   if salt_alias_candidate(x.name, y.name) else ""))
        kind = _amount_relation(x, y, ww)
        mixed = False
        if kind is None and _mixed_total_equal(x, y, ww):
            kind = "primary"
            mixed = True
            cand.check_notes.append(
                f"{x.name}: input {x.amount_display()} vs master {y.amount_display()} — "
                "một bên là nồng độ theo thể tích, bên kia là tổng; tử số bằng nhau nên coi là khớp, "
                "CẦN KIỂM TAY lại quy cách")
        if kind == "primary":
            n_primary += 1
        elif kind == "equivalent":
            n_equiv += 1
            cand.reasons.append(
                f"{x.name}: chỉ khớp ở MỐC QUY ĐỔI, hàm lượng chính (tiên quyết) "
                f"khác ({x.amount_display() or '?'} vs {y.amount_display() or '?'})")
        else:
            n_fail += 1
            ca, cb = _conc(x, ww[0]), _conc(y, ww[1])
            why = (R_CONC_MISSING if (ca is None) != (cb is None)
                   else R_CONC_DIFF if (ca is not None and cb is not None)
                   else "hàm lượng khác")
            cand.reasons.append(
                f"{x.name}: {why} "
                f"({x.amount_display() or '?'} vs {y.amount_display() or '?'})")
        eq_ranks.append(_eq_rank(x, y, ww))
        amounts.append((x, y, kind, mixed))

    name_score = name_hits / n
    amount_score = (n_primary + n_equiv) / n
    cand.score_detail = {"count": 1.0, "name": name_score, "amount": amount_score}

    # "TÌM THẤY TÊN": mọi cặp tên hoặc khớp, hoặc CHỈ khác dạng muối. Chỉ để báo người dùng —
    # không ảnh hưởng điểm, không bao giờ tự MATCH.
    if name_hits + n_salt_only == n:
        if name_score == 1.0 and n_fail:
            cand.found_kind = "STRENGTH_DIFF"
        elif name_score < 1.0 and not n_fail:
            cand.found_kind = "SALT_ONLY"
        elif name_score < 1.0:
            cand.found_kind = "SALT_AND_STRENGTH"

    # --- tóm tắt: hoạt chất trước, hàm lượng sau ----------------
    if name_score == 1.0:
        odd: Dict[str, List[str]] = {}
        for x, y, r in _in_input_order(rels, mine):
            if r in _REL_LABEL:
                odd.setdefault(_REL_LABEL[r], []).append(f"{x.name} ~ {y.name}")
        cand.name_note = ("khớp hoàn toàn" if not odd else
                          "khớp (" + "; ".join(f"{k}: {', '.join(v)}" for k, v in odd.items()) + ")")
        cand.amount_note = _amount_note(_in_input_order(amounts, mine))
    elif name_hits + n_salt_only == n:
        cand.name_note = "chỉ khác dạng muối (" + ", ".join(f"{a} ~ {b}" for a, b in cand.alias_pairs) + ")"
        cand.amount_note = _amount_note(_in_input_order(amounts, mine))
    else:
        hits = [x.name for x in mine if any(_name_relation(x.name, y.name, alias) for y in theirs)]
        cand.name_note = _partial_name_note(hits, len(mine), len(theirs))
        cand.amount_note = AMOUNT_SKIP

    # GATE TÊN: chỉ cần MỘT thành phần khác tên là loại cả sản phẩm.
    if name_score < 1.0:
        cand.score = 0.0
        return cand

    # --- GATE TIÊN QUYẾT: hàm lượng chính — AI không ghi đè -----
    if n_fail:
        cand.score = min(0.49, 0.3 * name_score)   # luôn dưới ngưỡng review
        cand.reasons.insert(0, R_AMOUNT)
        return cand

    # --- xếp hạng: ưu tiên 1 (mốc quy đổi), ưu tiên 2 (quy cách) -
    cand.eq_rank = min(eq_ranks) if eq_ranks else 1
    cand.pack_rank = _pack_rank(row.pack_amount, row.pack_unit,
                                entry.parsed.pack_amount, entry.parsed.pack_unit)
    if cand.pack_rank == 0:
        cand.reasons.append("quy cách đóng gói khác nhau (ưu tiên 2 — chỉ hạ thứ hạng)")
    if cand.eq_rank == 0:
        cand.reasons.append("mốc quy đổi khác nhau (ưu tiên 1 — chỉ hạ thứ hạng)")

    if n_equiv:
        # khớp CHỈ qua mốc quy đổi: không bao giờ tự MATCH, dù điểm ngưỡng chỉnh thế nào
        cand.score = min(0.9, 0.5 + 0.5 * name_score)
        cand.needs_review = True
        return cand

    cand.score = 0.5 + 0.5 * name_score            # hàm lượng chính khớp hết
    return cand


def _special_candidates(row: ParsedRow, index: MasterIndex
                        ) -> List[Tuple[Candidate, str]]:
    """Ứng viên theo rule ĐẶC THÙ (mỹ phẩm): trùng MỘT hoạt chất là khớp, bỏ qua hàm lượng."""
    out: List[Tuple[Candidate, str]] = []
    in_names = [(norm_key(i.name), vn_latin_key(i.name))
                for i in row.ingredients if i.name]
    for sp in index.special:
        hit: Optional[str] = None
        for mem in sp.members:
            mk, ml = norm_key(mem), vn_latin_key(mem)
            if any(nk == mk or nl == ml for nk, nl in in_names):
                hit = mem
                break
        if hit is None:
            continue
        c = Candidate(product_code=sp.product_code, product_name=sp.product_name,
                      active_ingredient=sp.active_ingredient, strength=sp.strength,
                      score=1.0, special_rule=sp.rule.id)
        c.score_detail = {"count": 1.0, "name": 1.0, "amount": 1.0}
        # Hàng mỹ phẩm không có "hàm lượng" thật: số lượng ở cột hàm lượng (7g, 200ml)
        # chính là QUY CÁCH -> chỉ dùng để xếp hạng (ưu tiên 2), không kiểm tra.
        in_pa, in_pu = row.pack_amount, row.pack_unit
        if in_pa is None and sp.rule.skip_strength:
            q = find_quantities(row.raw_strength or "")
            if q:
                in_pa, in_pu = q[0]["amount"], q[0]["unit"]
        c.pack_rank = _pack_rank(in_pa, in_pu, sp.pack_amount, sp.pack_unit)
        c.reasons.append(f"khớp 1 trong {len(sp.members)} hoạt chất: {hit} · {sp.rule.id}")
        keys = [(norm_key(m), vn_latin_key(m)) for m in sp.members]
        hits = [i.name for i in row.ingredients
                if i.name and any(norm_key(i.name) == mk or vn_latin_key(i.name) == ml for mk, ml in keys)]
        c.name_note = _partial_name_note(hits, len(in_names), len(sp.members)) + " · rule đặc thù"
        c.amount_note = "bỏ qua theo rule đặc thù — cần xác nhận"
        # Khớp theo rule đặc thù KHÔNG tự quyết: luôn đưa vào CẦN DUYỆT để người dùng xác nhận.
        c.needs_review = True
        out.append((c, f"[{sp.rule.id}] chỉ khớp 1/{len(sp.members)} hoạt chất ({hit}), "
                       f"BỎ QUA hàm lượng — user cần XÁC NHẬN"))
    return out


FOUND_TOP_N = 10
_FOUND_TEXT = {
    "SALT_ONLY": "tên chỉ khác dạng muối, hàm lượng KHỚP",
    "STRENGTH_DIFF": "tên khớp, hàm lượng khác",
    "SALT_AND_STRENGTH": "tên khác dạng muối và hàm lượng khác",
}


def _found_summary(near: List[Candidate]) -> str:
    n: Dict[str, int] = {}
    for c in near:
        n[c.found_kind] = n.get(c.found_kind, 0) + 1
    parts = [f"{_FOUND_TEXT[k]} ×{n[k]}" for k in ("SALT_ONLY", "STRENGTH_DIFF", "SALT_AND_STRENGTH") if k in n]
    return f"TÌM THẤY TÊN trong master ({len(near)} sản phẩm) nhưng chưa khớp: " + "; ".join(parts) + " — cần đánh giá thêm"


def mark_duplicate_matches(results: Sequence[MatchResult]) -> int:
    """Nhiều dòng TỰ KHỚP cùng một sản phẩm -> cả nhóm chuyển CẦN DUYỆT kèm cảnh báo (người dùng chốt 2026-11-28).

    Ví dụ Symbicort '120 liều' và '60 liều' cùng khớp sản phẩm 60 liều duy nhất trong master.
    Chạy SAU khi đã đối chiếu xong mọi dòng (luật giữa các dòng, không thuộc match_row). Trả số dòng bị chuyển.
    """
    groups: Dict[str, List[MatchResult]] = {}
    for r in results:
        if r.status == ST_MATCH and r.matched_code:
            groups.setdefault(r.matched_code, []).append(r)
    n = 0
    for code, rs in groups.items():
        if len(rs) < 2:
            continue
        rows = sorted(r.source_row for r in rs)
        for r in rs:
            others = ", ".join(str(x) for x in rows if x != r.source_row)
            r.status = ST_REVIEW
            r.matched_code = None
            r.decided_by = ""
            r.warnings.insert(0, f"TRÙNG SẢN PHẨM {code}: cũng khớp ở dòng {others} — kiểm tra lại")
            n += 1
    return n


def match_row(row: ParsedRow, index: MasterIndex,
              th_match: float, th_review: float, top_n: int = 5) -> MatchResult:
    res = MatchResult(row_id=row.row_id, source_row=row.source_row, parsed=row)
    res.warnings = list(row.warnings)

    specials = _special_candidates(row, index)

    if (row.tier == TIER_EMPTY or not row.ingredients) and not specials:
        if row.parse_source == "failed":
            res.status = ST_ERROR
        else:
            res.status = ST_INCOMPLETE
        res.warnings.insert(0, "INPUT THIẾU THÔNG TIN: dòng không có tên hoạt chất hoặc hàm lượng — không thể đối chiếu")
        res.warnings.append(R_NO_PARSE)
        return res

    names = [i.name for i in row.ingredients if i.name]
    cands = ([score_pair(row, e, index.alias) for e in index.candidates_for(names)]
             if row.ingredients else [])
    spec_msg = {c.product_code: m for c, m in specials}
    cands.extend(c for c, _ in specials)
    # tiên quyết -> điểm; ưu tiên 1 -> mốc quy đổi; ưu tiên 2 -> quy cách
    # Cùng điểm thì ứng viên KHÔNG cần duyệt đứng trước: khớp chắc chắn không bị rule đặc thù lấn át.
    # Khớp NỚI (tổng vs nồng độ, có check_notes) luôn đứng sau khớp chính xác cùng điểm.
    # Hoà tuyệt đối -> mã sản phẩm tăng dần. Không có khoá này, thứ tự phụ thuộc thứ tự duyệt set
    # trong candidates_for (đổi theo PYTHONHASHSEED) -> cùng dữ liệu, mỗi lần chạy ra mã khác.
    cands.sort(key=lambda c: (-c.score, c.needs_review, bool(c.check_notes), -c.eq_rank, -c.pack_rank,
                              c.product_code))
    res.candidates = cands[:top_n]

    if not cands or cands[0].score < th_review:
        missing = [i.name for i in row.ingredients if i.amount is None]
        if missing:
            # Input không có hàm lượng cho hoạt chất -> không thể kết luận "không có trong master"
            n_name = len(index.candidates_for(names))
            res.status = ST_INCOMPLETE
            raw = (row.raw_strength or "").strip()
            head = (f"INPUT KHÔNG ĐỌC ĐƯỢC HÀM LƯỢNG '{raw}' của: " if raw
                    else "INPUT THIẾU HÀM LƯỢNG cho: ") + ", ".join(missing)
            tail = (f"tên có trong master ({n_name} sản phẩm) nhưng không thể đối chiếu hàm lượng"
                    if n_name else "không thể đối chiếu hàm lượng")
            res.warnings.insert(0, f"{head} — {tail}; bổ sung/sửa hàm lượng rồi chạy lại")
            return res
        near = [c for c in cands if c.found_kind]
        if near:
            order = {"SALT_ONLY": 0, "STRENGTH_DIFF": 1, "SALT_AND_STRENGTH": 2}
            near.sort(key=lambda c: (order[c.found_kind], c.product_code))
            res.status = ST_FOUND
            res.candidates = near[:FOUND_TOP_N]
            res.warnings.insert(0, _found_summary(near))
            return res
        res.status = ST_NO_MATCH
        return res

    best = cands[0]
    res.score = best.score
    if best.special_rule:
        res.warnings.append(spec_msg[best.product_code])
        n_sp = sum(1 for c in cands if c.special_rule and c.score >= th_match)
        if n_sp > 1:
            res.warnings.append(f"{n_sp} sản phẩm cùng khớp theo rule đặc thù — chọn đúng sản phẩm khi xác nhận")
    # Ưu tiên 1/2 chỉ xếp hạng, không loại — nhưng nếu ứng viên TỐT NHẤT vẫn khác
    # input thì phải nói ra, không để im lặng.
    res.warnings.extend(best.check_notes)
    if best.eq_rank == 0:
        res.warnings.append("Mốc quy đổi khác input (ưu tiên 1 — chỉ hạ thứ hạng, không loại)")
    if best.pack_rank == 0:
        res.warnings.append("Quy cách đóng gói khác input (ưu tiên 2 — chỉ hạ thứ hạng, không loại)")
    # Khớp nhưng có cảnh báo LỆCH (tổng vs nồng độ, mốc quy đổi khác, quy cách khác) -> KHÔNG tự kết luận,
    # đưa vào CẦN DUYỆT để người dùng xác nhận (người dùng chốt 2026-11-28; thay luật 2026-11-15
    # "vẫn MATCH nhưng gắn cờ" của tổng vs nồng độ).
    flagged = bool(best.check_notes) or best.eq_rank == 0 or best.pack_rank == 0
    if best.score >= th_match and not best.needs_review and not flagged:
        res.status = ST_MATCH
        res.matched_code = best.product_code
        joined = " ".join(best.reasons)
        res.decided_by = ("special_rule" if best.special_rule
                          else "exact" if R_NAME_EXACT in joined
                          else "alias" if R_NAME_ALIAS in joined
                          else "normalized")
    else:
        res.status = ST_REVIEW
        if best.special_rule:
            res.decided_by = "special_rule"       # chờ người dùng xác nhận
    return res
