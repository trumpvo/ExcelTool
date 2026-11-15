"""Plugin pytest: ghi lại MỌI lời gọi parse_row trong bộ test Python.

Chạy:  PYTHONPATH=web/tools .venv/bin/python -m pytest -q -p record_plugin
Ghi:   web/golden/test_calls.json  — danh sách [ingredient, strength] không trùng, theo thứ tự gặp.

Mục đích: các chuỗi người đã viết tay trong test là những ca khó nhất; bản JS phải cho kết quả
giống Python trên ĐÚNG những chuỗi đó.
"""
import json
from pathlib import Path

from src.core import parser as _parser

_CALLS = []
_SEEN = set()
_orig = _parser.parse_row


def _wrapped(row_id, source_row, ingredient, strength, *a, **k):
    key = (ingredient if isinstance(ingredient, str) else ("" if ingredient is None else str(ingredient)),
           strength if isinstance(strength, str) else ("" if strength is None else str(strength)))
    if key not in _SEEN:
        _SEEN.add(key)
        _CALLS.append(list(key))
    return _orig(row_id, source_row, ingredient, strength, *a, **k)


_parser.parse_row = _wrapped


def pytest_sessionfinish(session, exitstatus):
    out = Path(__file__).resolve().parents[1] / "golden" / "test_calls.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(_CALLS, ensure_ascii=False, indent=0), encoding="utf-8")
