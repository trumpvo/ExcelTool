"""Cấu trúc dữ liệu dùng chung giữa parser / matcher / UI / exporter.

Dùng dataclass thuần để tầng core không phụ thuộc Qt hay pydantic.
(pydantic chỉ dùng ở ai_resolver để validate output của AI.)
"""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from decimal import Decimal
from typing import Tuple, Any, Dict, List, Optional

# --- phân tier độ khó của một dòng ------------------------------
TIER_SIMPLE = "A"      # đơn chất, 1 số 1 đơn vị          -> regex
TIER_SALT = "B"        # đơn chất + dạng muối trong ngoặc -> regex
TIER_MULTI = "C"       # đa chất, tách được bằng dấu      -> regex, fallback AI
TIER_FREEFORM = "D"    # mô tả tự do                      -> AI + bắt buộc người xem
TIER_EMPTY = "E"       # không có dữ liệu để đối chiếu

# --- trạng thái kết quả đối chiếu -------------------------------
ST_MATCH = "MATCH"
ST_REVIEW = "REVIEW"
ST_NO_MATCH = "NO_MATCH"
ST_ERROR = "ERROR"
ST_FOUND = "FOUND_NAME"         # tên hoạt chất CÓ trong master nhưng hàm lượng/dạng muối chưa khớp -> người đánh giá thêm
ST_INCOMPLETE = "INCOMPLETE"   # input thiếu hoạt chất / hàm lượng -> KHÔNG thể đối chiếu (khác NO_MATCH)

# --- số này tính trên cái gì ------------------------------------
BASIS_AS_STATED = "as_stated"
BASIS_BASE = "base"
BASIS_SALT = "salt"


@dataclass
class Equivalent:
    """Một mốc quy đổi: '(tương đương esomeprazol 40mg)'."""
    name: Optional[str]
    amount: Optional[Decimal]
    unit: Optional[str]
    raw: str = ""
    # mẫu số nồng độ của mốc: '(320mg I/ml)' -> 320 mg / 1 ml
    per_amount: Optional[Decimal] = None
    per_unit: Optional[str] = None
    # True = một cách viết KHÁC nhưng NGANG HÀNG với hàm lượng chính ('4.5% - 45mg'):
    # khớp ở đây được tính như khớp hàm lượng chính (không bị đẩy xuống CẦN DUYỆT).
    alternative: bool = False


@dataclass
class Ingredient:
    """Một thành phần đã bóc tách. name giữ NGUYÊN VĂN như trong file."""
    name: str
    amount: Optional[Decimal] = None
    unit: Optional[str] = None
    salt_form: Optional[str] = None
    # mẫu số của nồng độ: "500mg/5ml" -> amount=500 unit=mg, per=5 ml
    per_amount: Optional[Decimal] = None
    per_unit: Optional[str] = None
    basis: str = BASIS_AS_STATED
    equivalents: List[Equivalent] = field(default_factory=list)
    raw_span: str = ""
    warnings: List[str] = field(default_factory=list)
    # Khối lượng của DẠNG MUỐI khai trong '(dưới dạng ... 113,103mg)'.
    # KHÔNG phải hàm lượng của hoạt chất -> không được đếm vào hàm lượng.
    salt_amount: Optional[Decimal] = None
    salt_unit: Optional[str] = None

    def amount_display(self) -> str:
        if self.amount is None:
            return ""
        a = format(self.amount.normalize(), "f")
        out = f"{a}{self.unit or ''}"
        if self.per_amount is not None:
            # '2mg/ml' giữ NGUYÊN như ghi; chỉ hiện số khi mẫu số khác 1 ('500mg/100ml')
            per = "" if self.per_amount == 1 else format(self.per_amount.normalize(), "f")
            out += f"/{per}{self.per_unit or ''}"
        return out


@dataclass
class ParsedRow:
    """Kết quả parse một dòng input (gộp cả 2 cột hoạt chất + hàm lượng)."""
    row_id: int
    source_row: int
    raw_ingredient: str = ""
    raw_strength: str = ""
    tier: str = TIER_EMPTY
    ingredients: List[Ingredient] = field(default_factory=list)
    parse_source: str = "regex"          # regex | ai | failed
    warnings: List[str] = field(default_factory=list)
    extra: Dict[str, Any] = field(default_factory=dict)
    # Quy cách đóng gói của CẢ sản phẩm ('x 100ml', ', 50ml', '10% 250ml').
    # Không phải hàm lượng. Dùng làm tiêu chí ƯU TIÊN 2 khi xếp hạng ứng viên.
    pack_amount: Optional[Decimal] = None
    pack_unit: Optional[str] = None
    pack_raw: str = ""

    @property
    def ok(self) -> bool:
        return bool(self.ingredients) and self.parse_source != "failed"


@dataclass
class Candidate:
    """Một ứng viên trong master, kèm điểm và lý do."""
    product_code: str
    product_name: str
    active_ingredient: Optional[str]
    strength: Optional[str]
    score: float = 0.0
    score_detail: Dict[str, float] = field(default_factory=dict)
    reasons: List[str] = field(default_factory=list)
    # Xếp hạng khi nhiều ứng viên cùng qua cổng tiên quyết (2=khớp, 1=trung tính, 0=xung đột)
    eq_rank: int = 1            # ưu tiên 1: mốc quy đổi
    pack_rank: int = 1          # ưu tiên 2: quy cách đóng gói
    needs_review: bool = False  # không bao giờ tự MATCH dù điểm cao
    special_rule: Optional[str] = None
    # Chỉ có nghĩa ở dòng ST_FOUND: SALT_ONLY (tên chỉ khác dạng muối, hàm lượng KHỚP) |
    # STRENGTH_DIFF (tên khớp, hàm lượng khác) | SALT_AND_STRENGTH (cả hai lệch)
    found_kind: str = ""
    # (tên input, tên master) các cặp CHỈ khác dạng muối — ứng viên cho AliasMap
    alias_pairs: List[Tuple[str, str]] = field(default_factory=list)
    # Khớp nhưng có điểm người dùng nên kiểm tay (VD: input '600mg/15ml' vs master '600mg').
    # Không đổi trạng thái; chỉ được đẩy vào cột Cảnh báo.
    check_notes: List[str] = field(default_factory=list)
    # Tóm tắt cho người đọc, theo THỨ TỰ ƯU TIÊN người dùng chốt (2026-11-22):
    #   1) hoạt chất khớp tới đâu — sai hoạt chất thì hàm lượng khớp cũng vô nghĩa
    #   2) hàm lượng (chỉ xét khi hoạt chất khớp hoặc chỉ khác dạng muối)
    name_note: str = ""
    amount_note: str = ""


@dataclass
class MatchResult:
    """Kết quả đối chiếu một dòng."""
    row_id: int
    source_row: int
    parsed: Optional[ParsedRow] = None
    status: str = ST_NO_MATCH
    score: float = 0.0
    decided_by: str = ""                 # exact|normalized|alias|ai|manual
    matched_code: Optional[str] = None
    candidates: List[Candidate] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)
    review_decision: Optional[str] = None   # ACCEPT | REJECT | DEFER
    # Mã sản phẩm do NGƯỜI DÙNG chọn trong danh sách ứng viên khi xác nhận (None = ứng viên đầu)
    chosen_code: Optional[str] = None
    # Xác nhận NHIỀU sản phẩm trùng (cùng hoạt chất + hàm lượng) cùng lúc; rỗng = 1 sản phẩm (chosen_code)
    chosen_codes: List[str] = field(default_factory=list)

    def chosen_candidate(self) -> Optional["Candidate"]:
        """Ứng viên đang được xét: người dùng đã chọn, nếu không thì ứng viên xếp đầu."""
        if self.chosen_code:
            for c in self.candidates:
                if c.product_code == self.chosen_code:
                    return c
        return self.candidates[0] if self.candidates else None

    def chosen_candidates(self) -> List["Candidate"]:
        """Các sản phẩm đang xét: người dùng chọn nhiều (chosen_codes) / chọn 1 / ứng viên đầu."""
        if self.chosen_codes:
            by = {c.product_code: c for c in self.candidates}
            got = [by[k] for k in self.chosen_codes if k in by]
            if got:
                return got
        best = self.chosen_candidate()
        return [best] if best is not None else []

    def tie_group(self) -> List["Candidate"]:
        """Các ứng viên HOÀ TUYỆT ĐỐI với ứng viên đầu: cùng mọi tiêu chí xếp hạng VÀ cùng nhận xét hoạt chất /
        hàm lượng (chỉ khác mã/tên — vd Rivaroxaban 15mg: Xarelto & RIVACRYST). >= 2 mới tính, rỗng nếu không trùng.
        Ứng viên 'hàm lượng khác' có hàm lượng master khác nhau thì amount_note khác -> không tính là trùng."""
        if not self.candidates:
            return []
        def key(c: "Candidate"):
            return (c.score, c.needs_review, bool(c.check_notes), c.eq_rank, c.pack_rank, c.name_note, c.amount_note)
        k0 = key(self.candidates[0])
        tied = [c for c in self.candidates if key(c) == k0]
        return tied if len(tied) > 1 else []

    def tied_best(self) -> List["Candidate"]:
        """Dòng TỰ KHỚP có nhiều sản phẩm trùng (tie_group). Người dùng đã quyết thì không tính."""
        if self.status != ST_MATCH or self.review_decision:
            return []
        return self.tie_group()

    def match_summary(self) -> List[str]:
        """'Hoạt chất: …' rồi 'Hàm lượng: …' của ứng viên đang xét — đứng ĐẦU cột Cảnh báo."""
        best = self.chosen_candidate()
        if best is not None and best.name_note:
            out = [f"Hoạt chất: {best.name_note}"]
            if best.amount_note:
                out.append(f"Hàm lượng: {best.amount_note}")
            return out
        if self.status == ST_NO_MATCH:
            return ["Hoạt chất: không có trong master"]
        return []

    def confirmed_note(self) -> Optional[str]:
        """'User đã xác nhận: {mã}-{tên}' khi người dùng đã Xác nhận một sản phẩm, ngược lại None."""
        chosen = self.chosen_candidates()
        if self.review_decision == "ACCEPT" and chosen:
            return "User đã xác nhận: " + "; ".join(f"{c.product_code}-{c.product_name}" for c in chosen)
        return None

    def detail_warnings(self) -> List[str]:
        """Tóm tắt ưu tiên + các cảnh báo chi tiết (luôn đầy đủ — khung chi tiết dùng)."""
        return self.match_summary() + list(self.warnings)

    def display_warnings(self) -> List[str]:
        """Cột Cảnh báo (bảng + file Export). Đã xác nhận thì CHỈ còn dòng người dùng xác nhận."""
        note = self.confirmed_note()
        if note:
            return [note]
        if self.status == ST_MATCH:
            # Khớp thì không cần cảnh báo (người dùng chốt 2026-11-24) — TRỪ ghi chú "CẦN KIỂM TAY"
            # (tổng vs nồng độ, người dùng chốt 2026-11-15: khớp nhưng phải gắn cờ để kiểm tay).
            best = self.chosen_candidate()
            notes = set(best.check_notes) if best else set()
            return [w for w in self.warnings if w in notes]
        return self.detail_warnings()

    def final_label(self) -> str:
        """Kết quả CUỐI sau bước người dùng xác nhận.

        MATCH tự động giữ nguyên; REVIEW chờ người dùng: ACCEPT -> ĐÃ XÁC NHẬN, REJECT -> ĐÃ LOẠI.
        """
        if self.status == ST_REVIEW:
            return {"ACCEPT": "ĐÃ XÁC NHẬN", "REJECT": "ĐÃ LOẠI",
                    "DEFER": "ĐỂ SAU"}.get(self.review_decision or "", "CHỜ XÁC NHẬN")
        if self.status == ST_FOUND:
            return {"ACCEPT": "ĐÃ XÁC NHẬN", "REJECT": "ĐÃ LOẠI",
                    "DEFER": "ĐỂ SAU"}.get(self.review_decision or "", "TÌM THẤY TÊN – CẦN ĐÁNH GIÁ")
        if self.status == ST_INCOMPLETE:
            return "INPUT THIẾU THÔNG TIN"
        return self.status

    def to_row(self) -> Dict[str, Any]:
        """Dạng phẳng để đổ lên bảng UI / export."""
        best = self.chosen_candidate()
        return {
            "source_row": self.source_row,
            "raw_ingredient": self.parsed.raw_ingredient if self.parsed else "",
            "raw_strength": self.parsed.raw_strength if self.parsed else "",
            "tier": self.parsed.tier if self.parsed else "",
            "parsed": " + ".join(
                f"{i.name} {i.amount_display()}".strip()
                for i in (self.parsed.ingredients if self.parsed else [])
            ),
            "status": self.status,
            "score": round(self.score, 3),
            "decided_by": self.decided_by,
            # dòng CẦN DUYỆT chưa có matched_code chính thức: hiện mã ứng viên tốt nhất để người dùng xác nhận
            "matched_code": self.matched_code or (best.product_code if best and self.status in (ST_REVIEW, ST_FOUND) else ""),
            "candidates": " | ".join(f"[{c.product_code}] {c.product_name} ({c.score:.2f})"
                                     for c in self.candidates if c.score >= 0.5),
            "final": self.final_label(),
            "matched_name": best.product_name if best else "",
            "matched_ingredient": (best.active_ingredient or "") if best else "",
            "matched_strength": (best.strength or "") if best else "",
            "warnings": "; ".join(self.display_warnings()),
            "review": self.review_decision or "",
        }


def _enc(o: Any) -> Any:
    if isinstance(o, Decimal):
        return format(o.normalize(), "f")
    raise TypeError(f"không serialize được: {type(o)}")


def to_json(obj: Any) -> str:
    """Serialize dataclass -> JSON (Decimal thành chuỗi, không mất chính xác)."""
    return json.dumps(asdict(obj) if hasattr(obj, "__dataclass_fields__") else obj,
                      ensure_ascii=False, default=_enc)
