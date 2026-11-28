"""Giao diện chung: màu theo trạng thái, nhãn tiếng Việt, bảng màu sáng + stylesheet.

Chỉ giao diện SÁNG (người dùng chọn): ép palette sáng để macOS Dark Mode không lẫn vào.
"""
from __future__ import annotations

from typing import Dict, List, Optional

from PySide6.QtGui import QColor, QPalette

from src.core.models import ST_ERROR, ST_FOUND, ST_INCOMPLETE, ST_MATCH, ST_NO_MATCH, ST_REVIEW

# Thứ tự NHÓM khi sắp xếp mặc định: chắc chắn nhất lên trước, lỗi xuống cuối
# Trên giao diện chỉ còn 4 nhóm (người dùng chốt 2026-11-24). Lõi vẫn giữ 6 trạng thái vì luật khác nhau
# (chỉ 'Tìm thấy tên' mới duyệt alias được, 'Thiếu thông tin' không có ứng viên); xem view_status.
STATUS_ORDER = [ST_MATCH, ST_REVIEW, ST_NO_MATCH, ST_ERROR]
MERGED_INTO = {ST_FOUND: ST_REVIEW, ST_INCOMPLETE: ST_NO_MATCH}
STATUS_RANK = {s: i for i, s in enumerate(STATUS_ORDER)}

# label · icon · nền cả dòng (rất nhạt) · nền ô trạng thái · chữ ô trạng thái
STATUS_INFO = {
    ST_MATCH:      dict(label="Khớp",              icon="✔", row="#f1faf4", cell="#c9eed6", fg="#14532d"),
    ST_REVIEW:     dict(label="Cần duyệt",         icon="❓", row="#fffbea", cell="#ffe49a", fg="#713f12"),
    ST_FOUND:      dict(label="Tìm thấy tên",      icon="🔎", row="#fff6ec", cell="#ffd3a8", fg="#7c2d12"),
    ST_INCOMPLETE: dict(label="Thiếu thông tin",   icon="⚠", row="#f3f6ff", cell="#c7d4f7", fg="#1e3a8a"),
    ST_NO_MATCH:   dict(label="Không khớp",        icon="✖", row="#ffffff", cell="#f6cccc", fg="#7f1d1d"),
    ST_ERROR:      dict(label="Lỗi",               icon="‼", row="#f4f4f5", cell="#d4d4d8", fg="#27272a"),
}

CONFIRMED_BG = "#d4f0dc"     # người dùng đã xác nhận
REJECTED_BG = "#e4e4e7"      # người dùng đã loại

_FINAL_VN = {
    ST_MATCH: "Khớp", ST_NO_MATCH: "Không khớp", ST_ERROR: "Lỗi",
    "TÌM THẤY TÊN – CẦN ĐÁNH GIÁ": "Chờ xác nhận", "CHỜ XÁC NHẬN": "Chờ xác nhận",
    "INPUT THIẾU THÔNG TIN": "Không khớp", "ĐÃ XÁC NHẬN": "Đã xác nhận",
    "ĐÃ LOẠI": "Đã loại", "ĐỂ SAU": "Để sau",
}


def view_status(res) -> str:
    """Trạng thái để HIỂN THỊ / gom nhóm / lọc / đếm trên bảng.

    Người dùng Xác nhận -> Khớp; Loại -> Không khớp. res.status (kết quả tự động) giữ nguyên cho file
    xuất và để 'Bỏ quyết định' đưa dòng về nhóm cũ.
    """
    if res.status in (ST_REVIEW, ST_FOUND, ST_NO_MATCH):
        if res.review_decision == "ACCEPT":
            return ST_MATCH
        if res.review_decision == "REJECT":
            return ST_NO_MATCH
    return MERGED_INTO.get(res.status, res.status)


def khop_code(res) -> Optional[str]:
    """Mã sản phẩm của dòng Khớp (tự khớp hoặc người dùng xác nhận), None nếu không Khớp."""
    if view_status(res) != ST_MATCH:
        return None
    c = res.chosen_candidate()
    return c.product_code if c else (res.matched_code or None)


def duplicate_matches(results) -> Dict[str, List[int]]:
    """Mã SP -> [số dòng input], chỉ giữ mã được TỪ 2 dòng Khớp trở lên cùng trỏ tới (người dùng chốt 2026-11-28)."""
    m: Dict[str, List[int]] = {}
    for r in results:
        code = khop_code(r)
        if code is not None:
            m.setdefault(code, []).append(r.source_row)
    return {k: sorted(v) for k, v in m.items() if len(v) > 1}


def dup_note(res, dup: Dict[str, List[int]]) -> Optional[str]:
    """Cảnh báo trùng sản phẩm cho một dòng, None nếu không trùng."""
    code = khop_code(res)
    if code is None or code not in dup:
        return None
    others = ", ".join(str(x) for x in dup[code] if x != res.source_row)
    return f"TRÙNG SẢN PHẨM {code}: cũng khớp ở dòng {others} — kiểm tra lại"


def vn_status(code: str) -> str:
    """Mã trạng thái -> nhãn có biểu tượng. Mã lạ giữ nguyên."""
    i = STATUS_INFO.get(code)
    return f"{i['icon']} {i['label']}" if i else code


def vn_final(label: str) -> str:
    """'Kết quả cuối' (đã có chữ Việt cho trạng thái người dùng quyết) -> nhãn gọn."""
    return _FINAL_VN.get(label, label)


_WARN_VN = {
    "COUNT_MISMATCH": "Số tên hoạt chất và số hàm lượng không khớp nhau",
    "NO_QUANTITY": "Không đọc được hàm lượng",
    "NO_NAME": "Không tách được tên hoạt chất",
    "NOT_A_NUMBER": "Có số không đọc được",
    "COLUMN_CONFLICT": "Cột hoạt chất và cột hàm lượng mâu thuẫn nhau",
    "AMOUNT_FROM_STRENGTH_COLUMN": "Hai cột ghi khác nhau — đã lấy theo cột hàm lượng",
    "SLASH_AMBIGUOUS": "Dấu '/' chưa rõ là nồng độ hay dấu tách",
    "AMBIGUOUS_MIXED_SEPARATOR": "Lẫn ',' và '.' làm dấu thập phân",
    "AMBIGUOUS_3DIGIT_AFTER_COMMA": "Số dạng '750,000' — 750 hay 750 nghìn?",
    "TIER_D_NEEDS_REVIEW": "Chuỗi mô tả tự do — cần xem lại",
    "PACK_SIZE_EXTRACTED": "Đã tách quy cách đóng gói ra khỏi hàm lượng",
    "FREEFORM_ACCEPTED_BY_VALIDATION": "Chuỗi mô tả tự do — đã qua kiểm tra hợp lý",
}


def vn_warning(w: str) -> str:
    """Cảnh báo -> câu tiếng Việt dễ hiểu (chỉ để HIỂN THỊ; file Export giữ nguyên bản gốc)."""
    w = (w or "").strip()
    if w in _WARN_VN:
        return _WARN_VN[w]
    for tag in ("[SPECIAL_ANY_ONE] ",):
        if w.startswith(tag):
            return w[len(tag):]
    return w


def qcolor(hex_: str) -> QColor:
    return QColor(hex_)


def light_palette() -> QPalette:
    p = QPalette()
    p.setColor(QPalette.Window, QColor("#f5f6f8"))
    p.setColor(QPalette.WindowText, QColor("#1f2328"))
    p.setColor(QPalette.Base, QColor("#ffffff"))
    p.setColor(QPalette.AlternateBase, QColor("#f6f8fa"))
    p.setColor(QPalette.Text, QColor("#1f2328"))
    p.setColor(QPalette.Button, QColor("#eef0f3"))
    p.setColor(QPalette.ButtonText, QColor("#1f2328"))
    p.setColor(QPalette.Highlight, QColor("#cfe3ff"))
    p.setColor(QPalette.HighlightedText, QColor("#0b1f3a"))
    p.setColor(QPalette.ToolTipBase, QColor("#ffffff"))
    p.setColor(QPalette.ToolTipText, QColor("#1f2328"))
    p.setColor(QPalette.PlaceholderText, QColor("#8b949e"))
    p.setColor(QPalette.Disabled, QPalette.Text, QColor("#9aa0a6"))
    p.setColor(QPalette.Disabled, QPalette.ButtonText, QColor("#9aa0a6"))
    return p


APP_QSS = """
QWidget { font-size: 13px; }
QFrame#card { background: #ffffff; border: 1px solid #dde1e6; border-radius: 8px; }
QLabel#muted { color: #6b7280; }
QLabel#title { font-size: 15px; font-weight: 600; }
QPushButton { background: #ffffff; border: 1px solid #cdd3da; border-radius: 6px; padding: 5px 12px; }
QPushButton:hover { background: #f1f4f8; }
QPushButton:disabled { color: #a3a9b0; background: #f3f4f6; }
QPushButton#primary { background: #1f6feb; color: #ffffff; border: 1px solid #1a5fcb; font-weight: 600; padding: 6px 18px; }
QPushButton#primary:hover { background: #2b7bf5; }
QPushButton#primary:disabled { background: #a9c6f5; border-color: #a9c6f5; color: #ffffff; }
QPushButton#ok { background: #1a7f37; color: #ffffff; border: 1px solid #176b2f; font-weight: 600; }
QPushButton#ok:hover { background: #218a3f; }
QPushButton#ok:disabled { background: #a8d5b5; border-color: #a8d5b5; color: #ffffff; }
QPushButton#danger { color: #b42318; }
QLineEdit, QComboBox, QSpinBox { background: #ffffff; border: 1px solid #cdd3da; border-radius: 6px; padding: 4px 8px; min-height: 22px; }
QLineEdit:focus, QComboBox:focus, QSpinBox:focus { border: 1px solid #1f6feb; }
QLineEdit:read-only { background: #f6f8fa; }
QTableView, QTableWidget { background: #ffffff; border: 1px solid #dde1e6; gridline-color: #eceff3;
    selection-background-color: #cfe3ff; selection-color: #0b1f3a; }
QHeaderView::section { background: #f3f5f8; color: #374151; border: 0; border-bottom: 1px solid #d5dae0;
    border-right: 1px solid #e5e8ec; padding: 6px 8px; font-weight: 600; }
QTextBrowser, QTextEdit { background: #ffffff; border: 1px solid #dde1e6; border-radius: 6px; }
QTabWidget::pane { border-top: 1px solid #dde1e6; }
QProgressBar { border: 1px solid #cdd3da; border-radius: 6px; background: #eef0f3; text-align: center;
    color: #1f2328; font-weight: 600; }
QProgressBar::chunk { background: #9cc2ff; border-radius: 5px; }
QStatusBar { background: #eef0f3; color: #4b5563; }
QSplitter::handle { background: #dde1e6; }
QSplitter::handle:vertical { height: 5px; }
"""


def chip_qss(status: str) -> str:
    """Nút lọc dạng 'viên thuốc' theo màu trạng thái (bật = đậm, tắt = mờ)."""
    i = STATUS_INFO[status]
    return (f"QPushButton {{ background: #f3f4f6; color: #9ca3af; border: 1px solid #e5e7eb; "
            f"border-radius: 13px; padding: 4px 12px; font-weight: 600; }}"
            f"QPushButton:checked {{ background: {i['cell']}; color: {i['fg']}; "
            f"border: 1px solid {i['fg']}55; }}"
            f"QPushButton:hover {{ border: 1px solid {i['fg']}; }}")
