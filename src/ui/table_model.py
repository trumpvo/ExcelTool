"""Model cho bảng kết quả.

- Mặc định GOM NHÓM theo trạng thái (Khớp → Cần duyệt → Tìm thấy tên → Thiếu TT → Không khớp → Lỗi),
  trong nhóm theo số dòng input. Bấm tiêu đề cột khác thì sắp theo cột đó.
- Chỉ tô nhạt cả dòng; màu đậm dồn vào ô trạng thái để bảng không rối mắt.
- Cột 'Duyệt' sửa được.
"""
from __future__ import annotations

from typing import List, Optional

from PySide6.QtCore import QAbstractTableModel, QModelIndex, QSortFilterProxyModel, Qt
from PySide6.QtGui import QBrush, QColor, QFont

from src.core.models import (
    MatchResult, ST_ERROR, ST_FOUND, ST_INCOMPLETE, ST_MATCH, ST_NO_MATCH, ST_REVIEW,
)
from src.ui.style import (
    CONFIRMED_BG, REJECTED_BG, STATUS_INFO, STATUS_RANK, dup_note, duplicate_matches, qcolor, view_status, vn_final,
    vn_status, vn_warning,
)

# (khoá, tiêu đề, độ rộng). Tier / Điểm / Quyết bởi / ActiveIngredient(master) / Ứng viên
# không còn ở bảng: chi tiết nằm ở khung bên dưới (Điểm, Tier vẫn có trong file Export).
COLUMNS = [
    ("source_row", "Dòng", 54),
    ("raw_ingredient", "Hoạt chất (file)", 170),
    ("raw_strength", "Hàm lượng (file)", 120),
    ("parsed", "Sau bóc tách", 170),
    ("status", "Kết quả", 132),
    ("matched_ingredient", "Hoạt chất (master)", 170),
    ("matched_strength", "Hàm lượng (master)", 150),
    ("matched_code", "Mã SP", 92),
    ("matched_name", "Tên SP (master)", 170),
    ("warnings", "Cảnh báo", 240),
    ("review", "Duyệt", 92),
    ("final", "Kết quả cuối", 120),
]
KEYS = [k for k, _l, _w in COLUMNS]
COL = {k: i for i, k in enumerate(KEYS)}
REVIEW_COL = COL["review"]
STATUS_COL = COL["status"]
REVIEW_CHOICES = ["", "ACCEPT", "REJECT", "DEFER"]
REVIEW_LABEL = {"": "", "ACCEPT": "Xác nhận", "REJECT": "Loại", "DEFER": "Để sau"}

_BOLD = QFont()
_BOLD.setBold(True)


class ResultTableModel(QAbstractTableModel):
    def __init__(self, results: Optional[List[MatchResult]] = None, parent=None):
        super().__init__(parent)
        self._results: List[MatchResult] = list(results or [])
        self._rows = [r.to_row() for r in self._results]
        self.dup = duplicate_matches(self._results)

    # --- dữ liệu ------------------------------------------------
    def set_results(self, results: List[MatchResult]) -> None:
        self.beginResetModel()
        self._results = list(results)
        self._rows = [r.to_row() for r in self._results]
        self.dup = duplicate_matches(self._results)
        self.endResetModel()

    def results(self) -> List[MatchResult]:
        return self._results

    def result_at(self, row: int) -> Optional[MatchResult]:
        return self._results[row] if 0 <= row < len(self._results) else None

    def decide(self, row: int, decision: Optional[str], chosen_code: Optional[str] = None) -> None:
        """Ghi quyết định của người dùng cho một dòng (model gốc, không phải proxy)."""
        res = self._results[row]
        res.review_decision = (decision or None)
        # chỉ ACCEPT mới gắn với một sản phẩm cụ thể
        res.chosen_code = chosen_code if decision == "ACCEPT" else None
        self._rows[row] = res.to_row()
        # trùng sản phẩm giữa các dòng Khớp đổi theo quyết định -> vẽ lại cả bảng (vài trăm dòng, không đáng kể)
        self.dup = duplicate_matches(self._results)
        self.dataChanged.emit(self.index(0, 0), self.index(len(self._rows) - 1, len(COLUMNS) - 1),
                              [Qt.DisplayRole, Qt.BackgroundRole, Qt.ForegroundRole, Qt.FontRole])

    def warnings_of(self, res: MatchResult) -> List[str]:
        """Cột Cảnh báo = cảnh báo trùng sản phẩm (nếu có) + display_warnings()."""
        d = dup_note(res, self.dup)
        return ([d] if d else []) + res.display_warnings()

    # --- Qt -----------------------------------------------------
    def rowCount(self, parent=QModelIndex()) -> int:
        return 0 if parent.isValid() else len(self._rows)

    def columnCount(self, parent=QModelIndex()) -> int:
        return 0 if parent.isValid() else len(COLUMNS)

    def headerData(self, section, orientation, role=Qt.DisplayRole):
        if role == Qt.DisplayRole and orientation == Qt.Horizontal:
            return COLUMNS[section][1]
        return None

    def data(self, index: QModelIndex, role=Qt.DisplayRole):
        if not index.isValid():
            return None
        row = self._rows[index.row()]
        key = KEYS[index.column()]
        status = view_status(self._results[index.row()])

        if role == Qt.DisplayRole:
            v = row.get(key, "")
            v = "" if v is None else str(v)
            if key == "status":
                return vn_status(status)
            if key == "final":
                return vn_final(v)
            if key == "review":
                return REVIEW_LABEL.get(v, v)
            if key == "warnings":
                return "; ".join(vn_warning(w) for w in self.warnings_of(self._results[index.row()]))
            return v
        if role == Qt.EditRole:
            return row.get(key, "")
        if role == Qt.UserRole:                     # khoá sắp xếp
            return self._sort_key(index.row(), key)

        if role == Qt.BackgroundRole:
            final = row.get("final")
            if key == "status" and status in STATUS_INFO:
                return QBrush(qcolor(STATUS_INFO[status]["cell"]))
            if final == "ĐÃ XÁC NHẬN":
                return QBrush(qcolor(CONFIRMED_BG))
            if final == "ĐÃ LOẠI":
                return QBrush(qcolor(REJECTED_BG))
            if status in STATUS_INFO:
                return QBrush(qcolor(STATUS_INFO[status]["row"]))
            return None
        if role == Qt.ForegroundRole:
            if key == "status" and status in STATUS_INFO:
                return QBrush(qcolor(STATUS_INFO[status]["fg"]))
            if row.get("final") == "ĐÃ LOẠI":
                return QBrush(QColor("#71717a"))
            # dòng Khớp sạch chỉ có phần tóm tắt -> chữ thường; có cảnh báo thật hoặc chưa Khớp -> cam
            res_w = self._results[index.row()]
            if key == "warnings" and (dup_note(res_w, self.dup) or (
                    res_w.review_decision != "ACCEPT" and (res_w.warnings or status != ST_MATCH))):
                return QBrush(QColor("#9a3412"))
            return None
        if role == Qt.FontRole:
            if key in ("status", "final") and status in STATUS_INFO:
                return _BOLD
            return None
        if role == Qt.ToolTipRole:
            res = self._results[index.row()]
            lines = [f"Dòng {res.source_row} — {vn_status(view_status(res))}"]
            if self.warnings_of(res):
                lines.append("Cảnh báo:")
                lines += [f"  • {vn_warning(w)}" for w in self.warnings_of(res)]
            return "\n".join(lines)
        if role == Qt.TextAlignmentRole and key == "source_row":
            return int(Qt.AlignRight | Qt.AlignVCenter)
        return None

    def _sort_key(self, r: int, key: str):
        res = self._results[r]
        if key in ("status", "final"):
            return (STATUS_RANK.get(view_status(res), 99), res.source_row)
        if key == "source_row":
            return (res.source_row, 0)
        return (str(self._rows[r].get(key, "")).lower(), res.source_row)

    def flags(self, index: QModelIndex):
        base = Qt.ItemIsEnabled | Qt.ItemIsSelectable
        if index.column() == REVIEW_COL:
            res = self._results[index.row()]
            if res.status in (ST_REVIEW, ST_NO_MATCH, ST_FOUND):
                return base | Qt.ItemIsEditable
        return base

    def setData(self, index: QModelIndex, value, role=Qt.EditRole) -> bool:
        if role != Qt.EditRole or index.column() != REVIEW_COL:
            return False
        v = str(value or "").strip().upper()
        if v not in REVIEW_CHOICES:
            return False
        res = self._results[index.row()]
        # chọn từ ô bảng: giữ sản phẩm người dùng đã chọn ở khung chi tiết (nếu có)
        self.decide(index.row(), v, res.chosen_code)
        return True


class ResultFilterProxy(QSortFilterProxyModel):
    """Lọc theo trạng thái + tìm chuỗi; sắp xếp theo nhóm trạng thái rồi số dòng."""

    def __init__(self, parent=None):
        super().__init__(parent)
        self._allowed = {ST_MATCH, ST_REVIEW, ST_NO_MATCH, ST_ERROR, ST_INCOMPLETE, ST_FOUND}
        self._text = ""

    def set_allowed(self, allowed) -> None:
        self._allowed = set(allowed)
        self.invalidateFilter()

    def set_text(self, text: str) -> None:
        self._text = (text or "").strip().lower()
        self.invalidateFilter()

    def lessThan(self, left: QModelIndex, right: QModelIndex) -> bool:
        m = self.sourceModel()
        key = KEYS[left.column()]
        return m._sort_key(left.row(), key) < m._sort_key(right.row(), key)

    def filterAcceptsRow(self, source_row: int, parent: QModelIndex) -> bool:
        m = self.sourceModel()
        res = m.result_at(source_row)
        if res is None or view_status(res) not in self._allowed:
            return False
        if not self._text:
            return True
        hay = " ".join(str(v) for v in m._rows[source_row].values()) + " " + vn_status(view_status(res)) \
            + " " + vn_final(m._rows[source_row].get("final", ""))
        return self._text in hay.lower()
