"""AliasMap: nơi DUY NHẤT một cặp tên "khác dạng muối" trở thành "cùng tên".

Quy tắc đã chốt: tên hoạt chất sai là loại, không phán đoán. 'Metformin' vs 'Metformin
hydrochloride' mặc định là KHÁC TÊN. Chỉ khi NGƯỜI duyệt một lần (ghi vào AliasMap) thì
hai tên đó mới được coi là một — từ đó trở đi là dữ kiện, áp cho mọi lần chạy sau.
"""
from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from typing import Iterable, List, Sequence, Set, Tuple

from src.core.matcher import MasterIndex, mark_duplicate_matches, match_row, salt_alias_candidate
from src.core.models import MatchResult, ST_FOUND
from src.core.normalize import norm_key

REASON_SALT = "salt_form"


def alias_pairs_of(result: MatchResult) -> List[Tuple[str, str]]:
    """Các cặp (tên input, tên master) chỉ khác dạng muối của ứng viên tốt nhất của dòng."""
    if result.status != ST_FOUND or not result.candidates:
        return []
    return list(result.candidates[0].alias_pairs)


def approve_alias(conn: sqlite3.Connection, input_name: str, master_name: str,
                  approved_by: str = "user") -> bool:
    """Ghi 1 cặp vào AliasMap. True = thêm mới, False = đã có.

    Chỉ nhận cặp THẬT SỰ chỉ khác dạng muối; mọi kiểu khác (Paracetamol/Acetaminophen...) bị từ chối
    ở đây — nếu cần phải được thêm bằng đường riêng có kiểm soát.
    """
    if not salt_alias_candidate(input_name, master_name):
        raise ValueError(f"{input_name!r} ~ {master_name!r}: không phải cặp chỉ khác dạng muối")
    v, m = norm_key(input_name), norm_key(master_name)
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with conn:
        cur = conn.execute(
            "INSERT OR IGNORE INTO AliasMap (VariantNorm, MasterNorm, VariantRaw, MasterRaw, "
            "ReasonCode, Source, ApprovedBy, ApprovedAt) VALUES (?,?,?,?,?,?,?,?)",
            (v, m, input_name, master_name, REASON_SALT, "manual", approved_by, now))
    return cur.rowcount > 0


def approve_aliases(conn: sqlite3.Connection, pairs: Iterable[Tuple[str, str]],
                    approved_by: str = "user") -> int:
    """Duyệt nhiều cặp (bỏ trùng). Trả số cặp mới."""
    seen: Set[Tuple[str, str]] = set()
    n = 0
    for a, b in pairs:
        k = (norm_key(a), norm_key(b))
        if k in seen:
            continue
        seen.add(k)
        n += int(approve_alias(conn, a, b, approved_by))
    return n


def rematch(conn: sqlite3.Connection, results: Sequence[MatchResult],
            th_match: float, th_review: float) -> List[MatchResult]:
    """Đối chiếu lại các dòng (sau khi AliasMap đổi). Giữ nguyên quyết định người duyệt cũ."""
    index = MasterIndex.from_db(conn)
    out: List[MatchResult] = []
    for r in results:
        if r.parsed is None:
            out.append(r)
            continue
        n = match_row(r.parsed, index, th_match, th_review)
        n.review_decision = r.review_decision
        if r.chosen_code and any(c.product_code == r.chosen_code for c in n.candidates):
            n.chosen_code = r.chosen_code
        codes = {c.product_code for c in n.candidates}
        if r.chosen_codes and all(k in codes for k in r.chosen_codes):
            n.chosen_codes = list(r.chosen_codes)
        out.append(n)
    mark_duplicate_matches(out)
    return out
