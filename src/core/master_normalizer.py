"""Chuẩn hoá ProductMaster -> MasterIngredient (+ MasterEquivalent).

Chạy MỘT LẦN sau mỗi lần nạp master. Kết quả là bảng đã bóc tách, có khoá
tính sẵn để index — đây mới là thứ dùng để đối chiếu.

Nguyên tắc:
  - ProductMaster giữ NGUYÊN VĂN, không bao giờ sửa. Bảng này là dạng dẫn xuất.
  - Dòng nào không chắc chắn -> ReviewStatus='PENDING', KHÔNG tự tin dùng.
  - Công duyệt của người được giữ qua các lần nạp lại nhờ SourceHash:
    chuỗi gốc không đổi -> giữ nguyên ReviewStatus/Amount đã sửa tay.
"""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal
from typing import Dict, List, Optional, Tuple

from src.core.models import TIER_EMPTY, TIER_FREEFORM, Ingredient, ParsedRow
from src.core.normalize import (
    W_MIXED_SEP, W_THREE_DIGIT, base_key, find_quantities, norm_key, to_base,
    unit_family, vn_latin_key,
)
from src.core.special_rules import (
    RULE_TYPE, load_representatives, load_rules, members_of, parse_representative, rule_for,
)
from src.core.parser import (
    W_COLUMN_CONFLICT, W_COUNT_MISMATCH, W_NO_NAME, W_NO_QUANTITY,
    W_SLASH_AMBIGUOUS, parse_row,
)

# --- trạng thái ---------------------------------------------------
ST_OK = "OK"
ST_PENDING = "PENDING"
ST_FIXED = "FIXED"
ST_SKIP = "SKIP"

PS_OK = "OK"
PS_REVIEW = "NEEDS_REVIEW"
PS_NODATA = "NO_DATA"

# Cảnh báo nào BẮT BUỘC phải có người xem.
# Mấy cái này không phải "parse hơi kém" mà là "không chắc đúng".
MUST_REVIEW = {
    W_COUNT_MISMATCH,      # số tên != số hàm lượng
    W_COLUMN_CONFLICT,     # 2 cột nói 2 giá trị khác nhau
    W_SLASH_AMBIGUOUS,     # '/' không rõ là nồng độ hay dấu tách
    W_MIXED_SEP,           # lẫn ',' và '.' làm thập phân
    W_THREE_DIGIT,         # '750,000' -> 750 hay 750 nghìn?
    W_NO_NAME,
}

# Đơn vị xuất hiện trong master nhưng hệ thống chưa quy đổi được
UNKNOWN_UNIT_HINTS = ("bào tử", "cfu", "đvqt", "ppm", "meq", "kcal")   # mmol đã được hỗ trợ


def source_hash(active_ingredient: Optional[str], strength: Optional[str]) -> str:
    blob = f"{active_ingredient or ''}\x1f{strength or ''}"
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:32]


def _dec(v: Optional[Decimal]) -> Optional[str]:
    return None if v is None else format(v.normalize(), "f")


@dataclass
class Review:
    """Lý do một thành phần cần người xem."""
    reasons: List[str]

    @property
    def needed(self) -> bool:
        return bool(self.reasons)


def assess(ing: Ingredient, row: ParsedRow, raw_text: str) -> Review:
    """Quyết định thành phần này có cần người duyệt không, và vì sao."""
    r: List[str] = []
    warns = set(ing.warnings) | set(row.warnings)

    if row.tier == TIER_FREEFORM:
        r.append("Mô tả tự do (tier D) — regex không xử được")
    if row.parse_source == "pending_ai":
        r.append("Chờ AI bóc tách")
    if ing.amount is None:
        r.append("Không xác định được hàm lượng")
    elif unit_family(ing.unit) is None:
        r.append(f"Đơn vị không quy đổi được: {ing.unit!r}")

    for w in sorted(warns & MUST_REVIEW):
        r.append({
            W_COUNT_MISMATCH:  "Số tên và số hàm lượng không khớp nhau",
            W_COLUMN_CONFLICT: "Cột hoạt chất và cột hàm lượng mâu thuẫn",
            W_SLASH_AMBIGUOUS: "Dấu '/' không rõ là nồng độ hay dấu tách",
            W_MIXED_SEP:       "Lẫn ',' và '.' làm dấu thập phân",
            W_THREE_DIGIT:     "Số dạng '750,000' — 750 hay 750 nghìn?",
            W_NO_NAME:         "Không tách được tên hoạt chất",
        }[w])

    low = (raw_text or "").lower()
    for hint in UNKNOWN_UNIT_HINTS:
        if hint in low:
            r.append(f"Có đơn vị chưa hỗ trợ: {hint!r}")
            break

    # tên còn lẫn số -> nhiều khả năng bóc chưa sạch
    # Chữ số dính liền chữ hoặc dấu gạch là một phần của TÊN hóa học
    # (17β-Estradiol, Isosorbide-5-mononitrate, Carbomer 974p, CNCM I-745, Vit B3).
    # Chỉ cờ khi có SỐ ĐỨNG RIÊNG ('Vitamin 500'), tức là rất có thể còn sót hàm lượng.
    # 'tuýp 1', 'type 14', 'serotype 3' = số hiệu serotype vaccine, là một phần của tên
    _nm = re.sub(r"\b(?:tuýp|type|serotype)\s+\d+[A-Za-z]?\b", " ", ing.name or "", flags=re.IGNORECASE)
    if ing.name and re.search(r"(?<![\w-])\d[\d.,]*(?![\w-])", _nm):
        r.append(f"Tên còn lẫn số: {ing.name!r}")

    # Mốc quy đổi đọc không ra giá trị -> xem từng dòng.
    if any(e.amount is None for e in ing.equivalents):
        r.append("Có mốc quy đổi nhưng không đọc được giá trị")

    # Mốc quy đổi đọc được + dạng muối KHÔNG đưa vào đây.
    # Đó là MỘT câu hỏi nghiệp vụ chung (base hay muối?), không phải 182 câu
    # hỏi lặp lại. Đánh dấu riêng ở cột Basis để một quyết định áp cho tất cả.

    # Thiếu quy cách đóng gói KHÔNG còn là lý do bắt duyệt: quy cách chỉ là ưu tiên 2
    # (xếp hạng), không phải điều kiện tiên quyết để đối chiếu.

    return Review(r)


def normalize_master(conn: sqlite3.Connection,
                     keep_reviewed: bool = True) -> dict:
    """Bóc tách toàn bộ ProductMaster vào MasterIngredient.

    keep_reviewed=True: giữ lại kết quả người đã duyệt/sửa cho những dòng có
    SourceHash không đổi (chuỗi gốc y nguyên).
    """
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")

    # --- giữ công duyệt cũ -------------------------------------
    # CHỈ giữ dòng do NGƯỜI xác nhận (ReviewedAt có giá trị). ReviewStatus='OK'
    # một mình không đủ: đó là trạng thái máy tự gán cho dòng không có cảnh báo,
    # nếu đóng băng nó thì mọi cải tiến parser sau này không bao giờ áp được.
    kept: Dict[Tuple[str, int], sqlite3.Row] = {}
    kept_eq: Dict[Tuple[str, int], List[tuple]] = {}
    if keep_reviewed:
        for r in conn.execute(
            "SELECT * FROM MasterIngredient "
            "WHERE ReviewStatus IN (?,?) AND ReviewedAt IS NOT NULL",
            (ST_OK, ST_FIXED),
        ):
            kept[(r["ProductCode"], r["SeqNo"])] = r
        for e in conn.execute(
            "SELECT ProductCode,SeqNo,EqNo,NameRaw,NameKey,NameBaseKey,Amount,Unit,"
            "AmountBase,PerAmount,PerUnit,RatioBase,IsAlternative,RawText FROM MasterEquivalent"
        ):
            if (e["ProductCode"], e["SeqNo"]) in kept:
                kept_eq.setdefault((e["ProductCode"], e["SeqNo"]), []).append(tuple(e))

    rows = conn.execute(
        "SELECT ProductCode, ProductName, SourceRow, ActiveIngredient, Strength "
        "FROM ProductMaster").fetchall()

    rules = load_rules()
    reps = load_representatives()
    ing_recs: List[tuple] = []
    eq_recs: List[tuple] = []
    st_recs: List[tuple] = []
    sp_recs: List[tuple] = []
    stats = {"products": len(rows), "special": 0, "ingredients": 0, "ok": 0, "pending": 0,
             "skip": 0, "kept_reviewed": 0, "equivalents": 0,
             "products_ok": 0, "products_review": 0, "products_nodata": 0}

    for i, r in enumerate(rows):
        code = r["ProductCode"]
        sh = source_hash(r["ActiveIngredient"], r["Strength"])

        # --- RULE ĐẶC THÙ (mỹ phẩm/vitamin): đúng 1 dòng cho ProductCode ---------
        rule = rule_for(r["ActiveIngredient"], rules, r["ProductCode"])
        if rule:
            k = r["ActiveIngredient"] or r["ProductName"]       # sản phẩm không có hoạt chất: dùng tên SP
            members = members_of(r["ActiveIngredient"])
            q = find_quantities(r["Strength"] or "")
            pa = _dec(q[0]["amount"]) if q else None
            pu = q[0]["unit"] if q else None
            ing_recs.append((
                code, 1, k, norm_key(k), vn_latin_key(k), base_key(k),
                None, None, None, None, None, None, None, None, None,
                "special", "special_rule",
                json.dumps([f"SPECIAL_RULE:{rule.id}"], ensure_ascii=False),
                ST_OK,
                json.dumps([f"Rule đặc thù {rule.id}: {rule.note}"], ensure_ascii=False),
                None, None, sh, now))
            sp_recs.append((code, rule.id, RULE_TYPE,
                            json.dumps(members, ensure_ascii=False),
                            1 if rule.skip_strength else 0, None,
                            r["Strength"], pa, pu, rule.note, now))
            st_recs.append((code, "S", 1, PS_OK, None, sh, now, pa, pu,
                            r["Strength"]))
            stats["special"] += 1
            stats["ingredients"] += 1
            stats["ok"] += 1
            stats["products_ok"] += 1
            continue

        rep = reps.get(str(code))
        p = (parse_representative(rep, i, r["SourceRow"]) if rep else
             parse_row(i, r["SourceRow"], r["ActiveIngredient"] or "", r["Strength"] or ""))
        pack_a = _dec(p.pack_amount)
        raw_text = f"{r['ActiveIngredient'] or ''} || {r['Strength'] or ''}"

        if not p.ingredients:
            status = PS_NODATA if p.tier == TIER_EMPTY else PS_REVIEW
            reasons = (["Cả hai cột đều trống — không đối chiếu được"]
                       if p.tier == TIER_EMPTY
                       else ["Không bóc tách được thành phần nào"])
            st_recs.append((code, p.tier, 0, status,
                            json.dumps(reasons, ensure_ascii=False), sh, now,
                            pack_a, p.pack_unit, p.pack_raw or None))
            stats["products_nodata" if status == PS_NODATA
                  else "products_review"] += 1
            continue

        prod_reasons: List[str] = []
        for seq, ing in enumerate(p.ingredients, start=1):
            if not ing.name:
                continue
            old = kept.get((code, seq))
            if old is not None and old["SourceHash"] == sh:
                # chuỗi gốc không đổi -> giữ nguyên bản đã duyệt
                ing_recs.append(tuple(old[k] for k in old.keys()))
                eq_recs.extend(kept_eq.get((code, seq), []))   # giữ cả mốc quy đổi
                stats["kept_reviewed"] += 1
                stats["ingredients"] += 1
                continue

            rev = assess(ing, p, raw_text)
            if p.tier == TIER_EMPTY:
                status = ST_SKIP
            elif rev.needed:
                status = ST_PENDING
            else:
                status = ST_OK
            stats[{"OK": "ok", "PENDING": "pending", "SKIP": "skip"}[status]] += 1
            if rev.needed:
                prod_reasons.extend(rev.reasons)

            ab, _ = to_base(ing.amount, ing.unit)
            pb, _ = to_base(ing.per_amount, ing.per_unit)
            ratio = _dec(ab / pb) if (ab is not None and pb) else None

            ing_recs.append((
                code, seq, ing.name,
                norm_key(ing.name), vn_latin_key(ing.name), base_key(ing.name),
                ing.salt_form,
                _dec(ing.amount), ing.unit, _dec(ab), unit_family(ing.unit),
                _dec(ing.per_amount), ing.per_unit, _dec(pb), ratio,
                ing.basis, p.parse_source,
                json.dumps(sorted(set(ing.warnings) | set(p.warnings)),
                           ensure_ascii=False) or None,
                status,
                json.dumps(rev.reasons, ensure_ascii=False) if rev.reasons else None,
                None, None, sh, now,
            ))
            stats["ingredients"] += 1

            for eqno, eq in enumerate(ing.equivalents, start=1):
                eab, _ = to_base(eq.amount, eq.unit)
                epb, _ = to_base(eq.per_amount, eq.per_unit)
                eratio = _dec(eab / epb) if (eab is not None and epb) else None
                eq_recs.append((code, seq, eqno, eq.name,
                                norm_key(eq.name) if eq.name else None,
                                base_key(eq.name) if eq.name else None,
                                _dec(eq.amount), eq.unit, _dec(eab),
                                _dec(eq.per_amount), eq.per_unit, eratio,
                                1 if eq.alternative else 0, eq.raw))
                stats["equivalents"] += 1

        pstatus = PS_REVIEW if prod_reasons else PS_OK
        stats["products_ok" if pstatus == PS_OK else "products_review"] += 1
        st_recs.append((code, p.tier, len(p.ingredients), pstatus,
                        json.dumps(sorted(set(prod_reasons)), ensure_ascii=False)
                        if prod_reasons else None, sh, now,
                        pack_a, p.pack_unit, p.pack_raw or None))

    with conn:
        conn.execute("DELETE FROM MasterSpecialRule")
        conn.execute("DELETE FROM MasterEquivalent")
        conn.execute("DELETE FROM MasterIngredient")
        conn.execute("DELETE FROM MasterParseStatus")
        conn.executemany(
            "INSERT INTO MasterIngredient VALUES (" + ",".join("?" * 24) + ")",
            ing_recs)
        conn.executemany(
            "INSERT INTO MasterEquivalent (ProductCode,SeqNo,EqNo,NameRaw,NameKey,"
            "NameBaseKey,Amount,Unit,AmountBase,PerAmount,PerUnit,RatioBase,IsAlternative,"
            "RawText) VALUES (" + ",".join("?" * 14) + ")", eq_recs)
        conn.executemany(
            "INSERT INTO MasterParseStatus (ProductCode,Tier,IngredientCount,Status,"
            "Reasons,SourceHash,NormalizedAt,PackAmount,PackUnit,PackRaw) "
            "VALUES (?,?,?,?,?,?,?,?,?,?)", st_recs)
        conn.executemany(
            "INSERT INTO MasterSpecialRule (ProductCode,RuleId,RuleType,Members,"
            "SkipStrength,StrengthNote,StrengthRaw,PackAmount,PackUnit,Note,AppliedAt) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?)", sp_recs)
    return stats
