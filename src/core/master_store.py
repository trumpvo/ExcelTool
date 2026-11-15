"""Master data đã chuẩn hoá — NGUỒN SỰ THẬT DUY NHẤT cho bộ so khớp.

    ProductMaster (file gốc) --normalize--> MasterIngredient/Equivalent/ParseStatus/SpecialRule
                                                  |
                                       load_entries()  (KHÔNG bóc tách lại)
                                                  |
                                             MasterIndex

Hệ quả có chủ đích: người duyệt sửa MasterIngredient (ReviewStatus=FIXED) thì lần đối chiếu sau
dùng đúng bản sửa; muốn đổi kết quả chỉ cần sửa dữ liệu/rule, không sửa code.

Tự cập nhật (ensure_fresh): so dấu vân tay trong MasterMeta với hiện trạng:
  - import_id / products_hash : master được nạp lại hoặc có dòng thêm/sửa/xoá
  - parser_version            : đổi logic bóc tách -> BUMP PARSER_VERSION
  - rules_hash                : sửa special_rules.json
Lệch -> normalize_master() chạy lại (giữ các dòng người đã duyệt có SourceHash không đổi).
"""
from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import datetime, timezone
from decimal import Decimal
from typing import Dict, List, Optional, Tuple

from src.core.models import Equivalent, Ingredient, ParsedRow
from src.core.special_rules import RULES_PATH, load_rules

# Tăng số này MỖI KHI đổi hành vi parser.py / normalize.py / master_normalizer.py.
# Master sẽ tự được bóc lại ở lần chạy kế tiếp (dòng người đã duyệt được giữ).
PARSER_VERSION = "2026-11-15.1"


def _dec(v) -> Optional[Decimal]:
    return Decimal(v) if v not in (None, "") else None


def products_hash(conn: sqlite3.Connection) -> str:
    """Vân tay nội dung ProductMaster: thêm/sửa/xoá dòng đều đổi."""
    h = hashlib.sha256()
    for r in conn.execute(
            "SELECT ProductCode, ProductName, ActiveIngredient, Strength "
            "FROM ProductMaster ORDER BY ProductCode"):
        h.update("\x1f".join("" if v is None else str(v) for v in tuple(r)).encode("utf-8"))
        h.update(b"\x1e")
    return h.hexdigest()


def rules_hash() -> str:
    try:
        # chuẩn hoá CRLF -> LF: cùng một nội dung thì cùng mã băm dù checkout trên Windows hay macOS
        return hashlib.sha256(RULES_PATH.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
    except OSError:
        return "missing"


def _meta(conn: sqlite3.Connection) -> Dict[str, str]:
    return {r["Key"]: r["Value"] for r in conn.execute("SELECT Key, Value FROM MasterMeta")}


def _latest_import_id(conn: sqlite3.Connection) -> str:
    r = conn.execute("SELECT MAX(ImportId) m FROM ImportLog").fetchone()
    return str(r["m"]) if r and r["m"] is not None else ""


def stale_reasons(conn: sqlite3.Connection) -> List[str]:
    """Vì sao bảng chuẩn hoá không còn khớp. Rỗng = còn mới."""
    m = _meta(conn)
    out = []
    if not m:
        return ["chưa từng chuẩn hoá"]
    if m.get("parser_version") != PARSER_VERSION:
        out.append("đổi phiên bản parser")
    if m.get("rules_hash") != rules_hash():
        out.append("special_rules.json thay đổi")
    if m.get("import_id") != _latest_import_id(conn) or m.get("products_hash") != products_hash(conn):
        out.append("ProductMaster thay đổi")
    return out


def refresh_master(conn: sqlite3.Connection, keep_reviewed: bool = True) -> dict:
    """Chuẩn hoá lại master và ghi dấu vân tay. An toàn khi gọi lặp lại."""
    from src.core.master_normalizer import normalize_master
    stats = normalize_master(conn, keep_reviewed=keep_reviewed)
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with conn:
        conn.execute("DELETE FROM MasterMeta")
        conn.executemany("INSERT INTO MasterMeta (Key, Value) VALUES (?,?)", [
            ("import_id", _latest_import_id(conn)),
            ("products_hash", products_hash(conn)),
            ("parser_version", PARSER_VERSION),
            ("rules_hash", rules_hash()),
            ("normalized_at", now),
        ])
    return stats


def ensure_fresh(conn: sqlite3.Connection) -> Optional[dict]:
    """Gọi trước mỗi lần đối chiếu. None = đã mới; dict = số liệu lần chuẩn hoá vừa chạy."""
    reasons = stale_reasons(conn)
    if not reasons:
        return None
    stats = refresh_master(conn)
    stats["reasons"] = reasons
    return stats


def import_and_normalize(conn: sqlite3.Connection, path, sheet: str, start_row: int,
                         column_map: Optional[dict] = None) -> dict:
    """Nạp file master RỒI chuẩn hoá — mọi đường nạp (UI, script, CLI) đều đi qua đây."""
    from src.master_importer import import_master
    res = import_master(conn, path, sheet, start_row, column_map)
    res["normalize"] = refresh_master(conn)
    return res


# ---------------------------------------------------------------------------
# Đọc bảng chuẩn hoá -> ParsedRow / SpecialEntry
# ---------------------------------------------------------------------------
def load_parsed(conn: sqlite3.Connection) -> Dict[str, ParsedRow]:
    """ProductCode -> ParsedRow dựng từ MasterIngredient/Equivalent/ParseStatus (không bóc lại)."""
    status = {r["ProductCode"]: r for r in conn.execute(
        "SELECT ProductCode, Tier, PackAmount, PackUnit, PackRaw FROM MasterParseStatus")}
    eqs: Dict[Tuple[str, int], List[Equivalent]] = {}
    for e in conn.execute(
            "SELECT ProductCode, SeqNo, NameRaw, Amount, Unit, PerAmount, PerUnit, IsAlternative, RawText "
            "FROM MasterEquivalent ORDER BY ProductCode, SeqNo, EqNo"):
        eqs.setdefault((e["ProductCode"], e["SeqNo"]), []).append(Equivalent(
            name=e["NameRaw"], amount=_dec(e["Amount"]), unit=e["Unit"], raw=e["RawText"] or "",
            per_amount=_dec(e["PerAmount"]), per_unit=e["PerUnit"], alternative=bool(e["IsAlternative"])))

    out: Dict[str, ParsedRow] = {}
    for i, r in enumerate(conn.execute(
            "SELECT ProductCode, SeqNo, NameRaw, SaltForm, Amount, Unit, PerAmount, PerUnit, "
            "Basis, ParseSource FROM MasterIngredient WHERE Basis <> 'special' "
            "ORDER BY ProductCode, SeqNo")):
        code = r["ProductCode"]
        row = out.get(code)
        if row is None:
            st = status.get(code)
            row = out[code] = ParsedRow(
                row_id=len(out), source_row=0, tier=st["Tier"] if st else "",
                parse_source=r["ParseSource"],
                pack_amount=_dec(st["PackAmount"]) if st else None,
                pack_unit=st["PackUnit"] if st else None,
                pack_raw=(st["PackRaw"] or "") if st else "")
        row.ingredients.append(Ingredient(
            name=r["NameRaw"], amount=_dec(r["Amount"]), unit=r["Unit"], salt_form=r["SaltForm"],
            per_amount=_dec(r["PerAmount"]), per_unit=r["PerUnit"], basis=r["Basis"],
            equivalents=eqs.get((code, r["SeqNo"]), [])))
    return out


def load_special(conn: sqlite3.Connection):
    """Danh sách SpecialEntry dựng từ MasterSpecialRule."""
    from src.core.matcher import SpecialEntry
    rules = {r.id: r for r in load_rules()}
    out = []
    for r in conn.execute(
            "SELECT s.ProductCode, s.RuleId, s.Members, s.StrengthRaw, s.PackAmount, s.PackUnit, "
            "p.ProductName, p.ActiveIngredient "
            "FROM MasterSpecialRule s JOIN ProductMaster p USING (ProductCode)"):
        rule = rules.get(r["RuleId"])
        if rule is None:        # rule bị xoá khỏi json -> ensure_fresh sẽ chuẩn hoá lại; bỏ qua ở đây
            continue
        out.append(SpecialEntry(
            product_code=r["ProductCode"], product_name=r["ProductName"],
            active_ingredient=r["ActiveIngredient"] or r["ProductName"], strength=r["StrengthRaw"],
            rule=rule, members=json.loads(r["Members"]),
            pack_amount=_dec(r["PackAmount"]), pack_unit=r["PackUnit"]))
    return out
