"""Phân loại độ khó của một dòng. Deterministic, không gọi AI.

Mục đích: quyết định dòng nào regex xử được (rẻ, chắc chắn) và dòng nào
phải đẩy sang AI. Phân sai tier không làm sai kết quả — chỉ làm tốn token
hoặc tốn công người xem.
"""
from __future__ import annotations

import re

from src.core.models import (
    TIER_EMPTY, TIER_FREEFORM, TIER_MULTI, TIER_SALT, TIER_SIMPLE,
)
from src.core.normalize import clean_ws, find_quantities

# "Mỗi viên nén bao phim 1155mg chứa:", "Mỗi 2ml dung dịch chứa:"
RE_CONTAINS = re.compile(r"mỗi\s+.{0,40}?\s*chứa", re.IGNORECASE)
# "(dưới dạng X)", "(dạng X)"
RE_SALT = re.compile(r"\(\s*(?:dưới\s+)?dạng\b", re.IGNORECASE)
# "tương đương", "tương ứng"
RE_EQUIV = re.compile(r"tương\s*[đd]ương|tương\s*ứng", re.IGNORECASE)
RE_SEPARATOR = re.compile(r"[;+]|\bvà\b", re.IGNORECASE)
# "Vitamin B1: 15 mg; B2: 15 mg" — kiểu liệt kê tên: giá trị
RE_LABELLED_LIST = re.compile(r"\w\s*:\s*\d")

FREEFORM_LEN = 120
FREEFORM_MAX_QTY = 4


def classify(ingredient: str, strength: str) -> str:
    """Trả về TIER_*. Gộp cả 2 cột vì thông tin nằm rải ở cả hai."""
    ing = clean_ws(ingredient)
    st = clean_ws(strength)
    both = f"{ing} || {st}"

    if not ing and not st:
        return TIER_EMPTY

    n_qty = len(find_quantities(both))

    # D — mô tả tự do: có mệnh đề "Mỗi ... chứa", liệt kê "tên: giá trị",
    #     quá dài, hoặc quá nhiều cụm số (vitamin tổng hợp, vắc xin)
    if (RE_CONTAINS.search(both)
            or RE_LABELLED_LIST.search(both)
            or len(ing) > FREEFORM_LEN
            or n_qty > FREEFORM_MAX_QTY):
        return TIER_FREEFORM

    # C — đa chất
    if n_qty >= 2 or RE_SEPARATOR.search(ing) or RE_SEPARATOR.search(st):
        return TIER_MULTI

    # B — đơn chất nhưng có dạng muối / quy đổi
    if RE_SALT.search(both) or RE_EQUIV.search(both):
        return TIER_SALT

    # A — đơn giản nhất
    return TIER_SIMPLE
