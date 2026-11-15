"""Rule ĐẶC THÙ và HỒ SƠ ĐẠI DIỆN, đọc từ special_rules.json.

1) Rule đặc thù — MỘT loại, không phân loại chức năng:
     input chỉ cần trùng MỘT hoạt chất của sản phẩm  ->  MATCH, KHÔNG kiểm tra hàm lượng,
     kèm cảnh báo để user kiểm tra lại.
   Sản phẩm nhận diện theo nguyên chuỗi ActiveIngredient (cột K), hoặc theo ProductCode
   (cho sản phẩm không có hoạt chất — ghi nhận là đặc thù, không đối chiếu được).

2) Hồ sơ đại diện — cho sản phẩm master phức tạp mà input chỉ viết tên chung:
     master 'Smoflipid 20%' gồm 4 loại dầu  <->  input 'Nhũ dịch lipid | 20%, 250ml'
   Mỗi sản phẩm được khai MỘT góc nhìn đơn giản {tên, hàm lượng, quy cách} giống cách HSMT viết,
   rồi chạy qua CÙNG bộ so khớp thông thường (cùng cổng tên, hàm lượng, xếp hạng quy cách).
   Chỉ dùng con số được ghi rõ trong tên/dữ liệu sản phẩm — không suy ra bằng phép cộng.

Dùng chung cho master_normalizer (ghi DB) và matcher (đối chiếu) để hai nơi không bao giờ lệch nhau.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from src.config import PROJECT_ROOT, RESOURCE_ROOT
from src.core import parser as _parser
from src.core.models import ParsedRow
from src.core.normalize import clean_ws, find_quantities, norm_key

RULES_PATH = PROJECT_ROOT / "special_rules.json"


def _seed_rules() -> None:
    """Bản đóng gói: special_rules.json nằm trong thư mục người dùng để SỬA được.
    Chưa có thì chép bản gốc đi kèm chương trình sang. Không bao giờ ghi đè bản đã sửa."""
    if RULES_PATH.exists():
        return
    src = RESOURCE_ROOT / "special_rules.json"
    if src.exists() and src != RULES_PATH:
        RULES_PATH.parent.mkdir(parents=True, exist_ok=True)
        RULES_PATH.write_bytes(src.read_bytes())


_seed_rules()
RULE_TYPE = "ANY_ONE"            # giá trị ghi vào MasterSpecialRule.RuleType


@dataclass(frozen=True)
class SpecialRule:
    id: str
    equals: Tuple[str, ...] = ()           # ActiveIngredient (cột K) trùng nguyên chuỗi
    products: Tuple[str, ...] = ()         # ProductCode (cho sản phẩm KHÔNG có cột hoạt chất)
    skip_strength: bool = True
    note: str = ""

    def applies_to(self, active_ingredient: Optional[str], product_code: Optional[str] = None) -> bool:
        if product_code and str(product_code) in self.products:
            return True
        k = norm_key(active_ingredient)
        return bool(k) and any(k == norm_key(e) for e in self.equals)


@dataclass(frozen=True)
class Representative:
    product: str
    name: str
    strength: Optional[str] = None
    pack: Optional[str] = None
    note: str = ""


def _read(path: Optional[Path]) -> dict:
    p = Path(path) if path else RULES_PATH
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}


def load_rules(path: Optional[Path] = None) -> List[SpecialRule]:
    """Đọc rule. File không có -> danh sách rỗng (không phải lỗi)."""
    data = _read(path)
    if not data:
        return []
    r = data.get("rule")
    items = data.get("active_ingredients", [])
    codes = data.get("product_codes", [])
    if not r or not r.get("id"):
        raise ValueError("special_rules.json: thiếu khối 'rule' có 'id'")
    if not all(isinstance(x, str) and x.strip() for x in items):
        raise ValueError("special_rules.json: 'active_ingredients' phải là danh sách chuỗi")
    return [SpecialRule(id=r["id"], equals=tuple(items), products=tuple(str(c) for c in codes),
                        skip_strength=bool(r.get("skip_strength", True)), note=r.get("note", ""))]


def load_representatives(path: Optional[Path] = None) -> Dict[str, Representative]:
    """ProductCode -> hồ sơ đại diện."""
    out: Dict[str, Representative] = {}
    for r in _read(path).get("representatives", []):
        if not r.get("product") or not r.get("name"):
            raise ValueError(f"special_rules.json: hồ sơ đại diện thiếu 'product' hoặc 'name': {r}")
        out[str(r["product"])] = Representative(
            product=str(r["product"]), name=r["name"], strength=r.get("strength"),
            pack=r.get("pack"), note=r.get("note", ""))
    return out


def rule_for(active_ingredient: Optional[str], rules: List[SpecialRule],
             product_code: Optional[str] = None) -> Optional[SpecialRule]:
    for r in rules:
        if r.applies_to(active_ingredient, product_code):
            return r
    return None


def parse_representative(rep: Representative, row_id: int = 0, source_row: int = 0) -> ParsedRow:
    """Bóc hồ sơ đại diện bằng ĐÚNG parser thông thường (giống cách HSMT viết)."""
    p = _parser.parse_row(row_id, source_row, rep.name, rep.strength or "")
    if rep.pack:
        q = find_quantities(rep.pack)
        if q:
            p.pack_amount, p.pack_unit, p.pack_raw = q[0]["amount"], q[0]["unit"], rep.pack
    p.parse_source = "representative"
    return p


_DEC = "\x00DEC\x00"
# hiệu lực/độ mạnh ghi ở đuôi tên: '≥ 10^3,3 PFU' — không thuộc TÊN hoạt chất
_RE_POTENCY_TAIL = re.compile(r"\s*[≥≤><]=?\s*[\d^.,\x00A-Za-z]+\s*[A-Za-z]+\s*$")
# ngoặc là GHI CHÚ (dạng muối, mốc quy đổi, tên khác) — không thuộc tên; '(nano)' thì giữ
_RE_NOTE_PAREN = re.compile(
    r"\(\s*(?:dưới\s+dạng|dạng|tương\s+đương|tương\s+ứng|tên\s+(?:gọi\s+)?khác)[^()]*\)", re.IGNORECASE)


def members_of(active_ingredient: Optional[str]) -> List[str]:
    """Danh sách hoạt chất dùng để đối chiếu, tách từ chuỗi K.

    - bỏ tiền tố mô tả ('Mỗi liều 0,5 ml chứa:', 'Tiêu chí kỹ thuật cơ bản:')
    - tách theo ',' ';' và ' - ' (NGOÀI ngoặc; dấu phẩy THẬP PHÂN không phải dấu tách)
    - bỏ số lượng đi kèm, 'nhãn: giá trị' lấy nhãn, bỏ ghi chú trong ngoặc
    'Polypodium leucotomos 240mg, Vit C' -> ['Polypodium leucotomos', 'Vit C']
    """
    t = clean_ws(active_ingredient)
    if not t:
        return []
    t = _parser.RE_HDR_MOI.sub(" ", t)
    t = re.sub(r"Tiêu chí kỹ thuật[^:]{0,80}:", " ", t, flags=re.IGNORECASE)
    t = re.sub(r"(?<=\d),(?=\d)", _DEC, t)
    hidden, store = _parser._hide_parens(t)
    out: List[str] = []
    for part in re.split(r"\s*[;,]\s*|\s+-\s+", hidden):
        part = _parser._show_parens(part, store).replace(_DEC, ",")
        part = _RE_NOTE_PAREN.sub(" ", part)
        if ":" in part:                              # 'Vitamin B1: 15 mg' -> 'Vitamin B1'
            left, right = part.split(":", 1)
            part = left if re.search(r"\d", right) else right
        name = part
        for q in sorted(find_quantities(part), key=lambda x: -x["span"][0]):
            a, b = q["span"]
            name = name[:a] + " " + name[b:]
        name = _RE_POTENCY_TAIL.sub("", clean_ws(name))
        name = re.sub(r"\s*[≥≤><=]+\s*$", "", name).strip(" -.:")        # '≥' còn sót sau khi bỏ số lượng
        if re.match(r"^(?:tính\s+trên|trong\s+\d)", name, re.IGNORECASE):
            continue                                  # nhãn của bảng dinh dưỡng, không phải hoạt chất
        if 3 <= len(name) <= 70 and re.search(r"[A-Za-zÀ-ỹ]", name) and name not in out:
            out.append(name)
    return out
