"""Tầng AI: parse chuỗi bẩn + phán tên ở vùng xám.

Giới hạn quyền của AI (cố ý):
  - AI KHÔNG bao giờ thấy master data -> không thể "tự map" và bỏ sót im lặng.
  - AI KHÔNG được phán về hàm lượng đã parse ra số. Số lệch là lệch.
  - AI KHÔNG được đổi tên hoạt chất sang tên đồng nghĩa dược lý
    (Paracetamol != Acetaminophen). Cổng 4 bên dưới chặn việc này.
  - Mọi output đi qua 5 cổng kiểm bằng code trước khi được dùng.

Tiết kiệm token: dedup theo chuỗi gốc -> tra cache SQLite -> chỉ hỏi phần còn lại,
chia batch. Chạy lại cùng file gần như không tốn gì.
"""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Callable, Dict, List, Optional, Sequence, Tuple

from pydantic import BaseModel, Field

from src.core.models import Ingredient, ParsedRow
from src.core.normalize import (
    clean_ws, norm_key, normalize_unit, strip_accents, unit_family,
)

PROMPT_VERSION = "p0.1"

# --- cổng kiểm ---------------------------------------------------
G_NUMBER_NOT_IN_SOURCE = "AI_NUMBER_NOT_IN_SOURCE"
G_UNKNOWN_UNIT = "AI_UNKNOWN_UNIT"
G_COUNT_MISMATCH = "AI_NAME_AMOUNT_COUNT_MISMATCH"
G_NAME_NOT_IN_SOURCE = "AI_NAME_NOT_IN_SOURCE"
G_ROWID_MISMATCH = "AI_ROWID_MISMATCH"
G_REFUSAL = "AI_REFUSAL"


# =================================================================
# Schema output — AI bắt buộc trả đúng dạng này
# =================================================================
class AiIngredient(BaseModel):
    name: str = Field(description="Tên hoạt chất, CHÉP NGUYÊN VĂN từ chuỗi gốc")
    amount: Optional[str] = Field(None, description="Số, dạng chuỗi, vd '4.5'")
    unit: Optional[str] = Field(None, description="mg|mcg|g|ml|l|IU|%")
    salt_form: Optional[str] = Field(None, description="Dạng muối nếu có")


class AiParsedRow(BaseModel):
    row_id: int
    ingredients: List[AiIngredient]
    note: Optional[str] = None


class AiParseBatch(BaseModel):
    rows: List[AiParsedRow]


class AiNameVerdict(BaseModel):
    pair_id: int
    same_name: bool = Field(
        description="True CHỈ KHI hai chuỗi là cùng MỘT tên viết khác cách")
    reason_code: str = Field(
        description="whitespace|case|accent|spelling|abbreviation|different")
    evidence: str


class AiNameBatch(BaseModel):
    verdicts: List[AiNameVerdict]


ALLOWED_REASONS = {"whitespace", "case", "accent", "spelling", "abbreviation"}

PARSE_SYSTEM = """\
Bạn bóc tách dữ liệu dược phẩm tiếng Việt thành cấu trúc. Chỉ BÓC TÁCH, không diễn giải.

QUY TẮC BẮT BUỘC:
1. `name` phải CHÉP NGUYÊN VĂN từ chuỗi gốc. Tuyệt đối KHÔNG dịch, KHÔNG đổi sang
   tên chuẩn quốc tế, KHÔNG đổi sang tên đồng nghĩa.
   Gốc ghi "Paracetamol" thì trả "Paracetamol", KHÔNG BAO GIỜ trả "Acetaminophen".
2. `amount` phải là con số XUẤT HIỆN TRONG chuỗi gốc. Không tự tính, không quy đổi.
   Trả dạng chuỗi với dấu chấm thập phân: "4,5" -> "4.5".
3. Số nằm trong TÊN thì không phải hàm lượng: "Vitamin B1", "HPV6", "protein L1",
   "Rotavirus G1" — số đó thuộc về tên.
4. Bỏ các từ đóng gói khỏi tên: gói, viên, ống, lọ, chai, tuýp, hộp, vỉ, liều, nhát xịt.
5. `salt_form`: phần trong "(dưới dạng X)" hoặc "(dạng X)".
6. Không chắc thì để `amount`/`unit` = null và ghi lý do vào `note`. KHÔNG đoán.
7. Trả về ĐÚNG và ĐỦ số dòng được đưa vào, giữ nguyên `row_id`.
"""

NAME_SYSTEM = """\
Bạn so sánh hai chuỗi TÊN HOẠT CHẤT và trả lời DUY NHẤT một câu hỏi:

    Hai chuỗi này có phải CÙNG MỘT TÊN được viết theo hai quy ước chính tả khác nhau?

QUY TẮC BẮT BUỘC:
- CẤM dùng kiến thức dược lý về tương đương. Nếu là HAI TÊN KHÁC NHAU thì trả
  same_name=false, KỂ CẢ KHI chúng là cùng một hoạt chất về mặt dược lý.
    Paracetamol vs Acetaminophen      -> false (different)
    Vitamin C vs Acid ascorbic        -> false (different)
    Vitamin B1 vs Thiamin             -> false (different)
- Chỉ trả true cho khác biệt về CÁCH VIẾT:
    Amlodipin vs Amlodipine           -> true  (spelling)
    Cefalexin vs Cephalexin           -> true  (spelling)
    PARACETAMOL vs Paracetamol        -> true  (case)
- Tên khác nhau ở một hình vị là HAI CHẤT KHÁC NHAU:
    Cefixim vs Cefuroxim              -> false
    Nifedipin vs Nimodipin            -> false
- Dạng muối KHÁC tên gốc:
    Amlodipin vs Amlodipin besilat    -> false
- Không chắc -> false.
reason_code phải thuộc: whitespace|case|accent|spelling|abbreviation|different
"""


# =================================================================
# Cache
# =================================================================
def _key(kind: str, model: str, payload) -> str:
    blob = json.dumps({"k": kind, "m": model, "v": PROMPT_VERSION, "p": payload},
                      ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def cache_get(conn: sqlite3.Connection, key: str) -> Optional[dict]:
    r = conn.execute("SELECT OutputJson FROM AiCache WHERE CacheKey = ?",
                     (key,)).fetchone()
    return json.loads(r["OutputJson"]) if r else None


def cache_put(conn: sqlite3.Connection, key: str, kind: str, model: str,
              inp, out) -> None:
    with conn:
        conn.execute(
            "INSERT OR REPLACE INTO AiCache "
            "(CacheKey,Kind,PromptVersion,Model,InputJson,OutputJson,CreatedAt) "
            "VALUES (?,?,?,?,?,?,?)",
            (key, kind, PROMPT_VERSION, model,
             json.dumps(inp, ensure_ascii=False),
             json.dumps(out, ensure_ascii=False),
             datetime.now(timezone.utc).isoformat(timespec="seconds")))


# =================================================================
# 5 cổng kiểm output của AI
# =================================================================
def _digits(s: str) -> set:
    """Tập các chuỗi số xuất hiện trong text (đã bỏ dấu phân cách)."""
    return {re.sub(r"[.,]", "", m) for m in re.findall(r"\d[\d.,]*", s or "")}


def verify_ai_row(ai: AiParsedRow, source_text: str) -> Tuple[List[Ingredient], List[str]]:
    """Kiểm output AI bằng code. Trả (ingredients hợp lệ, cảnh báo)."""
    warns: List[str] = []
    src_digits = _digits(source_text)
    src_key = norm_key(source_text)
    out: List[Ingredient] = []

    for a in ai.ingredients:
        w: List[str] = []

        # cổng 1: số phải xuất hiện trong chuỗi gốc
        amount: Optional[Decimal] = None
        if a.amount is not None and str(a.amount).strip():
            raw = str(a.amount).strip().replace(",", ".")
            try:
                amount = Decimal(raw)
            except InvalidOperation:
                amount = None
                w.append(G_UNKNOWN_UNIT)
            if amount is not None:
                flat = re.sub(r"[.,]", "", str(a.amount))
                if flat not in src_digits and flat.lstrip("0") not in {
                        d.lstrip("0") for d in src_digits}:
                    w.append(G_NUMBER_NOT_IN_SOURCE)
                    amount = None

        # cổng 2: đơn vị phải thuộc tập đóng
        unit = normalize_unit(a.unit) if a.unit else None
        if a.unit and (unit is None or unit_family(unit) is None):
            w.append(G_UNKNOWN_UNIT)
            unit = None

        # cổng 4: tên phải là chuỗi con của nguồn (sau bỏ dấu, thường hoá)
        name = clean_ws(a.name)
        if name:
            nk = norm_key(name)
            tokens = [t for t in nk.split() if len(t) > 2]
            if tokens and not any(t in src_key for t in tokens):
                w.append(G_NAME_NOT_IN_SOURCE)

        warns.extend(w)
        if name:
            out.append(Ingredient(name=name, amount=amount, unit=unit,
                                  salt_form=clean_ws(a.salt_form) or None,
                                  raw_span=source_text, warnings=w))

    # cổng 3: số tên vs số hàm lượng
    if out and sum(1 for i in out if i.amount is not None) not in (0, len(out)):
        warns.append(G_COUNT_MISMATCH)

    return out, sorted(set(warns))


# =================================================================
# Client
# =================================================================
class AiResolver:
    """Bọc Anthropic client. Không có key -> mọi hàm trả rỗng, không lỗi."""

    def __init__(self, conn: sqlite3.Connection, api_key: Optional[str],
                 model: str = "claude-opus-5", batch_size: int = 40,
                 max_tokens: int = 16000):
        self.conn = conn
        self.model = model
        self.batch_size = max(1, batch_size)
        self.max_tokens = max_tokens
        self._client = None
        self.stats = {"calls": 0, "cache_hits": 0,
                      "in_tokens": 0, "out_tokens": 0}
        if api_key:
            try:
                import anthropic
                self._client = anthropic.Anthropic(api_key=api_key)
            except Exception:
                self._client = None

    @property
    def available(self) -> bool:
        return self._client is not None

    # ---------------------------------------------------------
    def _call(self, system: str, user: str, schema):
        resp = self._client.messages.parse(
            model=self.model,
            max_tokens=self.max_tokens,
            system=system,
            messages=[{"role": "user", "content": user}],
            output_format=schema,
        )
        if getattr(resp, "stop_reason", None) == "refusal":
            raise RuntimeError(G_REFUSAL)
        u = getattr(resp, "usage", None)
        if u:
            self.stats["in_tokens"] += getattr(u, "input_tokens", 0) or 0
            self.stats["out_tokens"] += getattr(u, "output_tokens", 0) or 0
        self.stats["calls"] += 1
        return resp.parsed_output

    # ---------------------------------------------------------
    def parse_rows(self, rows: Sequence[ParsedRow],
                   progress: Optional[Callable[[int, int], bool]] = None
                   ) -> Dict[int, Tuple[List[Ingredient], List[str]]]:
        """Parse các dòng regex không xử được. Trả {row_id: (ingredients, warns)}."""
        out: Dict[int, Tuple[List[Ingredient], List[str]]] = {}
        if not rows:
            return out

        # dedup theo nội dung: nhiều dòng trùng chuỗi gốc
        by_text: Dict[str, List[ParsedRow]] = {}
        for r in rows:
            by_text.setdefault(f"{r.raw_ingredient} || {r.raw_strength}", []).append(r)

        pending: List[Tuple[str, List[ParsedRow]]] = []
        for text, group in by_text.items():
            ck = _key("parse", self.model, text)
            hit = cache_get(self.conn, ck)
            if hit is not None:
                self.stats["cache_hits"] += 1
                ai = AiParsedRow(row_id=group[0].row_id, **hit)
                ings, warns = verify_ai_row(ai, text)
                for r in group:
                    out[r.row_id] = (ings, warns)
            else:
                pending.append((text, group))

        if not pending or not self.available:
            return out

        done = 0
        for i in range(0, len(pending), self.batch_size):
            chunk = pending[i:i + self.batch_size]
            payload = [{"row_id": idx, "text": t} for idx, (t, _) in enumerate(chunk)]
            user = ("Bóc tách các dòng sau. Trả đúng và đủ "
                    f"{len(payload)} dòng, giữ nguyên row_id.\n\n"
                    + json.dumps(payload, ensure_ascii=False, indent=1))
            try:
                batch = self._call(PARSE_SYSTEM, user, AiParseBatch)
            except Exception as e:
                for t, group in chunk:
                    for r in group:
                        out[r.row_id] = ([], [f"AI_ERROR: {e}"])
                continue

            # cổng 5: row_id trả về phải khớp tập đã gửi
            got = {r.row_id for r in batch.rows}
            if got != set(range(len(chunk))):
                for t, group in chunk:
                    for r in group:
                        out[r.row_id] = ([], [G_ROWID_MISMATCH])
                continue

            for ai in batch.rows:
                text, group = chunk[ai.row_id]
                ings, warns = verify_ai_row(ai, text)
                cache_put(self.conn, _key("parse", self.model, text),
                          "parse", self.model, text,
                          ai.model_dump(exclude={"row_id"}))
                for r in group:
                    out[r.row_id] = (ings, warns)

            done += len(chunk)
            if progress and not progress(done, len(pending)):
                break
        return out

    # ---------------------------------------------------------
    def resolve_names(self, pairs: Sequence[Tuple[str, str]]
                      ) -> Dict[Tuple[str, str], Tuple[bool, str, str]]:
        """Phán các cặp tên vùng xám. Trả {(a,b): (same, reason, evidence)}."""
        out: Dict[Tuple[str, str], Tuple[bool, str, str]] = {}
        if not pairs:
            return out

        uniq = list(dict.fromkeys(pairs))
        pending: List[Tuple[str, str]] = []
        for p in uniq:
            ck = _key("name", self.model, list(p))
            hit = cache_get(self.conn, ck)
            if hit is not None:
                self.stats["cache_hits"] += 1
                out[p] = (bool(hit["same"]), hit["reason"], hit.get("evidence", ""))
            else:
                pending.append(p)

        if not pending or not self.available:
            return out

        for i in range(0, len(pending), self.batch_size):
            chunk = pending[i:i + self.batch_size]
            payload = [{"pair_id": j, "a": a, "b": b}
                       for j, (a, b) in enumerate(chunk)]
            user = ("So sánh từng cặp tên dưới đây.\n\n"
                    + json.dumps(payload, ensure_ascii=False, indent=1))
            try:
                batch = self._call(NAME_SYSTEM, user, AiNameBatch)
            except Exception:
                continue
            if {v.pair_id for v in batch.verdicts} != set(range(len(chunk))):
                continue

            for v in batch.verdicts:
                p = chunk[v.pair_id]
                reason = (v.reason_code or "").strip().lower()
                # chỉ chấp nhận lý do thuộc tập đóng
                same = bool(v.same_name) and reason in ALLOWED_REASONS
                out[p] = (same, reason, v.evidence or "")
                cache_put(self.conn, _key("name", self.model, list(p)),
                          "resolve_name", self.model, list(p),
                          {"same": same, "reason": reason,
                           "evidence": v.evidence or ""})
        return out
