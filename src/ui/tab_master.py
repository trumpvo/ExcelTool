"""Tab Master data — nạp / cập nhật, xem chất lượng bóc tách, tìm kiếm LIKE theo hoạt chất & hàm lượng."""
from __future__ import annotations

from pathlib import Path
from typing import Optional

from PySide6.QtCore import Qt
from PySide6.QtGui import QBrush, QColor
from PySide6.QtWidgets import (
    QAbstractItemView, QComboBox, QFileDialog, QFrame, QHBoxLayout, QHeaderView, QLabel,
    QLineEdit, QMessageBox, QPushButton, QSpinBox, QTableWidget, QTableWidgetItem, QTextEdit,
    QVBoxLayout, QWidget,
)

from src.config import MASTER_COLUMN_MAP, MASTER_SHEET, MASTER_START_ROW
from src.core import excel_reader
from src.db import connect, init_schema
from src.ui.worker import ImportMasterWorker

COL_LETTERS = [chr(ord("A") + i) for i in range(26)] + [f"A{chr(ord('A') + i)}" for i in range(26)]
MAX_ROWS = 3000

PARSE_VN = {"OK": "Tốt", "NEEDS_REVIEW": "Cần duyệt", "NO_DATA": "Không có dữ liệu"}
PARSE_BG = {"NEEDS_REVIEW": "#ffe49a", "NO_DATA": "#e4e4e7"}

_SQL = """
SELECT p.ProductCode, p.ProductName, p.ActiveIngredient, p.Strength,
       (SELECT group_concat(i.NameRaw || ' ' || COALESCE(i.Amount, '') || COALESCE(i.Unit, '') ||
                CASE WHEN i.PerAmount IS NOT NULL THEN '/' || i.PerAmount || COALESCE(i.PerUnit, '') ELSE '' END,
                ' + ')
          FROM MasterIngredient i WHERE i.ProductCode = p.ProductCode) AS Parsed,
       s.Status,
       EXISTS (SELECT 1 FROM MasterSpecialRule r WHERE r.ProductCode = p.ProductCode) AS IsSpecial
FROM ProductMaster p
LEFT JOIN MasterParseStatus s ON s.ProductCode = p.ProductCode
WHERE COALESCE(p.ActiveIngredient, '') LIKE ? ESCAPE '\\' AND COALESCE(p.Strength, '') LIKE ? ESCAPE '\\'
ORDER BY p.SourceRow
LIMIT %d
""" % MAX_ROWS


def like_pattern(text: str) -> str:
    """Chuỗi người dùng gõ -> mẫu LIKE '%…%' (chứa chuỗi). Ký tự % _ \\ gõ vào được hiểu là chữ thường,
    để tìm '5%' hay 'a_b' ra đúng nghĩa."""
    t = (text or "").strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{t}%"


def _card() -> QFrame:
    f = QFrame()
    f.setObjectName("card")
    return f


class MasterTab(QWidget):
    def __init__(self, parent=None):
        super().__init__(parent)
        self.path: Optional[Path] = None
        self.worker: Optional[ImportMasterWorker] = None
        self._build()
        self.refresh()

    # ===========================================================
    def _build(self) -> None:
        root = QVBoxLayout(self)
        root.setContentsMargins(12, 10, 12, 8)
        root.setSpacing(8)
        root.addWidget(self._build_import())

        self.lb_stat = QLabel("—")
        self.lb_stat.setObjectName("title")
        root.addWidget(self.lb_stat)
        self.lb_health = QLabel("")
        self.lb_health.setObjectName("muted")
        root.addWidget(self.lb_health)

        self.log = QTextEdit(readOnly=True)
        self.log.setMaximumHeight(96)
        self.log.setStyleSheet("font-family: Menlo, Consolas, monospace; font-size: 11px;")
        self.log.setVisible(False)
        root.addWidget(self.log)

        # --- tìm kiếm ------------------------------------------
        sr = QHBoxLayout()
        sr.setSpacing(8)
        self.ed_ai = QLineEdit(placeholderText="🔍  Hoạt chất chứa…")
        self.ed_ai.setClearButtonEnabled(True)
        self.ed_st = QLineEdit(placeholderText="🔍  Hàm lượng chứa…  (vd: 500mg, 5%)")
        self.ed_st.setClearButtonEnabled(True)
        self.ed_ai.textChanged.connect(self.search)
        self.ed_st.textChanged.connect(self.search)
        self.lb_count = QLabel("")
        self.lb_count.setObjectName("muted")
        sr.addWidget(self.ed_ai, 3)
        sr.addWidget(self.ed_st, 2)
        sr.addWidget(self.lb_count)
        root.addLayout(sr)

        self.tbl = QTableWidget()
        self.tbl.setEditTriggers(QAbstractItemView.NoEditTriggers)
        self.tbl.setSelectionBehavior(QAbstractItemView.SelectRows)
        self.tbl.verticalHeader().setVisible(False)
        self.tbl.verticalHeader().setDefaultSectionSize(26)
        self.tbl.setTextElideMode(Qt.ElideRight)
        cols = ["ProductCode", "ProductName", "ActiveIngredient", "Strength", "Sau bóc tách", "Bóc tách"]
        self.tbl.setColumnCount(len(cols))
        self.tbl.setHorizontalHeaderLabels(cols)
        hh = self.tbl.horizontalHeader()
        hh.setSectionResizeMode(QHeaderView.Interactive)
        for i, w in enumerate((112, 260, 260, 150, 300, 120)):
            self.tbl.setColumnWidth(i, w)
        hh.setSectionResizeMode(4, QHeaderView.Stretch)
        root.addWidget(self.tbl, 1)

    def _build_import(self) -> QFrame:
        card = _card()
        lay = QVBoxLayout(card)
        lay.setContentsMargins(12, 10, 12, 10)
        lay.setSpacing(8)

        r1 = QHBoxLayout()
        self.ed_path = QLineEdit(readOnly=True, placeholderText="Chọn file master (products.xlsx)…")
        b = QPushButton("Chọn file…")
        b.clicked.connect(self._pick)
        r1.addWidget(QLabel("File master"))
        r1.addWidget(self.ed_path, 1)
        r1.addWidget(b)
        lay.addLayout(r1)

        r2 = QHBoxLayout()
        r2.setSpacing(8)
        self.cb_sheet = QComboBox()
        self.cb_sheet.setMinimumWidth(180)
        self.sp_start = QSpinBox(minimum=1, maximum=100000, value=MASTER_START_ROW)
        self.sp_start.setFixedWidth(84)
        self.cols = {}
        pairs = [("Sheet", self.cb_sheet), ("Từ dòng", self.sp_start)]
        for key, label in (("ProductCode", "Mã SP"), ("ProductName", "Tên SP"),
                           ("ActiveIngredient", "Hoạt chất"), ("Strength", "Hàm lượng")):
            cb = QComboBox()
            cb.addItems(COL_LETTERS)
            cb.setCurrentText(MASTER_COLUMN_MAP[key])
            cb.setFixedWidth(76)
            self.cols[key] = cb
            pairs.append((label, cb))
        for text, w in pairs:
            lb = QLabel(text)
            lb.setObjectName("muted")
            r2.addWidget(lb)
            r2.addWidget(w)
            r2.addSpacing(6)
        r2.addStretch(1)
        self.btn_imp = QPushButton("Nạp / cập nhật")
        self.btn_imp.setObjectName("primary")
        self.btn_imp.clicked.connect(self._import)
        r2.addWidget(self.btn_imp)
        lay.addLayout(r2)

        hint = QLabel("Cập nhật tại chỗ theo ProductCode: sản phẩm mới được thêm, sản phẩm đổi dữ liệu được sửa, "
                      "sản phẩm không còn trong file bị xoá. Các dòng đã duyệt tay được giữ nguyên.")
        hint.setObjectName("muted")
        hint.setWordWrap(True)
        lay.addWidget(hint)
        return card

    # ===========================================================
    def _pick(self) -> None:
        p, _ = QFileDialog.getOpenFileName(self, "Chọn file master", "", "Excel (*.xlsx *.xlsm)")
        if not p:
            return
        self.path = Path(p)
        self.ed_path.setText(p)
        try:
            sheets = excel_reader.list_sheets(self.path)
        except Exception as e:                       # noqa: BLE001
            QMessageBox.critical(self, "Lỗi đọc file", str(e))
            return
        self.cb_sheet.clear()
        self.cb_sheet.addItems(sheets)
        if MASTER_SHEET in sheets:
            self.cb_sheet.setCurrentText(MASTER_SHEET)

    def _import(self) -> None:
        if not self.path:
            QMessageBox.warning(self, "Thiếu file", "Chọn file master trước.")
            return
        if QMessageBox.question(
                self, "Xác nhận",
                "Cập nhật master từ file này?\n\nSản phẩm không còn trong file sẽ bị XOÁ khỏi database."
        ) != QMessageBox.Yes:
            return
        self.btn_imp.setEnabled(False)
        self.log.setVisible(True)
        self.log.setPlainText("Đang nạp…")
        cmap = {k: cb.currentText() for k, cb in self.cols.items()}
        self.worker = ImportMasterWorker(self.path, self.cb_sheet.currentText(),
                                         self.sp_start.value(), cmap)
        self.worker.finished_ok.connect(self._done)
        self.worker.failed.connect(self._fail)
        self.worker.start()

    def _done(self, res: dict) -> None:
        self.btn_imp.setEnabled(True)
        lines = [f"ImportId {res['import_id']}: nạp {res['inserted']}, loại {res['rejected']}"]
        lines += [f"  {k}: {v}" for k, v in res["stats"].items()]
        n = res.get("normalize") or {}
        if n:
            lines.append(f"Chuẩn hoá: {n.get('products')} sản phẩm -> {n.get('ingredients')} thành phần "
                         f"(cần duyệt {n.get('products_review')}, giữ {n.get('kept_reviewed')} dòng đã duyệt)")
        for x in res["rejects"][:15]:
            lines.append(f"  LOẠI row {x['SourceRow']}: {x['Reason']}")
        self.log.setPlainText("\n".join(lines))
        self.refresh()

    def _fail(self, msg: str) -> None:
        self.btn_imp.setEnabled(True)
        self.log.setVisible(True)
        self.log.setPlainText("THẤT BẠI: " + msg)
        QMessageBox.critical(self, "Nạp thất bại", msg)

    # ===========================================================
    def refresh(self) -> None:
        conn = connect()
        try:
            init_schema(conn)
            n = conn.execute("SELECT COUNT(*) c FROM ProductMaster").fetchone()["c"]
            log = conn.execute("SELECT * FROM ImportLog ORDER BY ImportId DESC LIMIT 1").fetchone()
            if log:
                self.lb_stat.setText(f"{n} sản phẩm   ·   nạp lúc {log['ImportedAt']}   ·   "
                                     f"{Path(log['SourcePath']).name}")
            else:
                self.lb_stat.setText(f"{n} sản phẩm   ·   chưa có lần nạp nào")
            st = {r["Status"]: r["c"] for r in conn.execute(
                "SELECT Status, COUNT(*) c FROM MasterParseStatus GROUP BY Status")}
            sp = conn.execute("SELECT COUNT(DISTINCT ProductCode) FROM MasterSpecialRule").fetchone()[0]
        finally:
            conn.close()
        if st:
            self.lb_health.setText(
                f"Chất lượng bóc tách:  {st.get('OK', 0)} tốt  ·  {st.get('NEEDS_REVIEW', 0)} cần duyệt  ·  "
                f"{st.get('NO_DATA', 0)} không có dữ liệu  ·  {sp} theo rule đặc thù")
        else:
            self.lb_health.setText("Chưa chuẩn hoá — nạp master để bắt đầu.")
        self.search()

    def search(self, *_a) -> None:
        conn = connect()
        try:
            rows = conn.execute(_SQL, (like_pattern(self.ed_ai.text()),
                                       like_pattern(self.ed_st.text()))).fetchall()
        finally:
            conn.close()
        filtered = bool(self.ed_ai.text().strip() or self.ed_st.text().strip())
        self.lb_count.setText(
            (f"{len(rows)} kết quả" if filtered else f"{len(rows)} sản phẩm")
            + (f"  (hiển thị tối đa {MAX_ROWS})" if len(rows) >= MAX_ROWS else ""))
        self.tbl.setRowCount(len(rows))
        for i, r in enumerate(rows):
            vals = [r["ProductCode"], r["ProductName"], r["ActiveIngredient"], r["Strength"],
                    (r["Parsed"] or "")[:220]]
            for j, v in enumerate(vals):
                it = QTableWidgetItem("" if v is None else str(v))
                it.setToolTip("" if v is None else str(v))
                self.tbl.setItem(i, j, it)
            status = PARSE_VN.get(r["Status"], "—")
            if r["IsSpecial"]:
                status = "Rule đặc thù"
            it = QTableWidgetItem(status)
            bg = PARSE_BG.get(r["Status"])
            if bg and not r["IsSpecial"]:
                it.setBackground(QBrush(QColor(bg)))
            self.tbl.setItem(i, 5, it)
