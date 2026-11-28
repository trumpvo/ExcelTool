"""Tab Đối chiếu — màn hình chính.

Luồng: chọn file -> xác nhận cột -> Xử lý -> xem kết quả (gom theo nhóm) -> chọn dòng, xem ứng viên,
       chọn đúng sản phẩm rồi xác nhận -> Export.
"""
from __future__ import annotations

import html
import time
from pathlib import Path
from typing import List, Optional

from PySide6.QtCore import QModelIndex, Qt, QUrl
from PySide6.QtGui import QBrush, QColor, QDesktopServices
from PySide6.QtWidgets import (
    QAbstractItemView, QComboBox, QFileDialog, QFrame, QGridLayout, QHBoxLayout,
    QHeaderView, QLabel, QLineEdit, QMessageBox, QProgressBar, QPushButton, QSizePolicy,
    QSpinBox, QSplitter, QStyledItemDelegate, QTableView, QTableWidget, QTableWidgetItem,
    QTextBrowser, QVBoxLayout, QWidget,
)

from src.core import excel_reader
from src.core.exporter import ExportError, default_out_name, export_plain, \
    export_with_template
from src.core.models import MatchResult, ST_FOUND, ST_MATCH, ST_NO_MATCH, ST_REVIEW
from src.core.settings import Settings
from src.ui.style import STATUS_INFO, STATUS_ORDER, chip_qss, view_status, vn_status, vn_warning
from src.ui.table_model import (
    COL, COLUMNS, REVIEW_CHOICES, REVIEW_COL, REVIEW_LABEL, STATUS_COL,
    ResultFilterProxy, ResultTableModel,
)
from src.ui.worker import CompareWorker

COL_LETTERS = [""] + [chr(ord("A") + i) for i in range(26)] + \
              [f"A{chr(ord('A') + i)}" for i in range(26)]

DECIDABLE = (ST_REVIEW, ST_FOUND)          # dòng có ứng viên để người dùng chọn + xác nhận
FOUND_KIND_VN = {"SALT_ONLY": "chỉ khác dạng muối",
                 "STRENGTH_DIFF": "khác hàm lượng",
                 "SALT_AND_STRENGTH": "khác cả muối và hàm lượng"}


class ReviewDelegate(QStyledItemDelegate):
    """Ô 'Duyệt' là dropdown Xác nhận / Loại / Để sau."""

    def createEditor(self, parent, option, index):
        cb = QComboBox(parent)
        for c in REVIEW_CHOICES:
            cb.addItem(REVIEW_LABEL[c] or "—", c)
        return cb

    def setEditorData(self, editor, index):
        i = editor.findData(index.data(Qt.EditRole) or "")
        editor.setCurrentIndex(max(i, 0))

    def setModelData(self, editor, model, index):
        model.setData(index, editor.currentData(), Qt.EditRole)


def _card() -> QFrame:
    f = QFrame()
    f.setObjectName("card")
    return f


class CompareTab(QWidget):
    def __init__(self, settings: Settings, parent=None):
        super().__init__(parent)
        self.settings = settings
        self.path: Optional[Path] = None
        self.worker: Optional[CompareWorker] = None
        self._run_info = ""

        self.model = ResultTableModel()
        self.proxy = ResultFilterProxy()
        self.proxy.setSourceModel(self.model)
        self.model.dataChanged.connect(lambda *_: self._on_changed())
        self.model.modelReset.connect(lambda: self._on_changed())

        self._build()

    # ===========================================================
    #  Dựng giao diện
    # ===========================================================
    def _build(self) -> None:
        root = QVBoxLayout(self)
        root.setContentsMargins(12, 10, 12, 8)
        root.setSpacing(8)

        root.addWidget(self._build_setup())
        root.addLayout(self._build_filter_bar())

        split = QSplitter(Qt.Vertical)
        split.setChildrenCollapsible(False)
        split.addWidget(self._build_table())
        split.addWidget(self._build_detail())
        split.setStretchFactor(0, 5)
        split.setStretchFactor(1, 2)
        split.setSizes([480, 230])
        root.addWidget(split, 1)

        root.addLayout(self._build_bottom())
        self._show_detail(None)

    def _build_setup(self) -> QFrame:
        card = _card()
        g = QGridLayout(card)
        g.setContentsMargins(12, 10, 12, 10)
        g.setHorizontalSpacing(8)
        g.setVerticalSpacing(8)

        self.ed_path = QLineEdit(readOnly=True, placeholderText="Chưa chọn file Excel input…")
        btn = QPushButton("Chọn file…")
        btn.clicked.connect(self._pick_file)
        g.addWidget(QLabel("File input"), 0, 0)
        g.addWidget(self.ed_path, 0, 1, 1, 7)
        g.addWidget(btn, 0, 8)

        self.cb_sheet = QComboBox()
        self.cb_sheet.setMinimumWidth(220)
        self.cb_sheet.currentTextChanged.connect(self._on_sheet)
        self.sp_start = QSpinBox(minimum=1, maximum=100000, value=self.settings.input_start_row)
        self.sp_start.setToolTip("Dòng đầu tiên chứa DATA (không phải tiêu đề)")
        self.sp_start.setFixedWidth(84)
        self.sp_start.valueChanged.connect(lambda *_: self._preview())
        self.cb_ai = QComboBox()
        self.cb_st = QComboBox()
        for c in (self.cb_ai, self.cb_st):
            c.addItems(COL_LETTERS)
            c.setFixedWidth(76)
            c.currentIndexChanged.connect(lambda *_: self._preview())
        self.cb_ai.setToolTip("Cột chứa tên hoạt chất — bắt buộc xác nhận, header mỗi file một khác")
        self.cb_st.setToolTip("Cột chứa nồng độ / hàm lượng")

        self.btn_pv = QPushButton("Xem thử ▸")
        self.btn_pv.setCheckable(True)
        self.btn_pv.toggled.connect(self._toggle_preview)
        self.btn_run = QPushButton("▶  Xử lý")
        self.btn_run.setObjectName("primary")
        self.btn_run.clicked.connect(self._run)
        self.btn_cancel = QPushButton("Hủy")
        self.btn_cancel.setEnabled(False)
        self.btn_cancel.clicked.connect(self._cancel)

        row = QHBoxLayout()
        row.setSpacing(8)
        for text, w in (("Sheet", self.cb_sheet), ("Từ dòng", self.sp_start),
                        ("Hoạt chất", self.cb_ai), ("Hàm lượng", self.cb_st)):
            lb = QLabel(text)
            lb.setObjectName("muted")
            row.addWidget(lb)
            row.addWidget(w)
            row.addSpacing(6)
        row.addWidget(self.btn_pv)
        row.addStretch(1)
        row.addWidget(self.btn_cancel)
        row.addWidget(self.btn_run)
        g.addLayout(row, 1, 0, 1, 9)

        self.lb_preview = QLabel("")
        self.lb_preview.setObjectName("muted")
        self.lb_preview.setStyleSheet("font-family: Menlo, Consolas, monospace; font-size: 12px;")
        self.lb_preview.setWordWrap(True)
        self.bar = QProgressBar()
        self.bar.setRange(0, 1000)           # 1 thanh TỔNG cho cả 5 bước, mịn tới 0,1%
        self.bar.setTextVisible(True)
        self.bar.setFormat("%p%")
        self.bar.setFixedHeight(20)
        self.lb_phase = QLabel("")
        self.lb_phase.setObjectName("muted")
        self.lb_phase.setMinimumWidth(330)
        prog = QHBoxLayout()
        prog.setSpacing(10)
        prog.addWidget(self.bar, 1)
        prog.addWidget(self.lb_phase)
        self.extra = QWidget()               # ẩn hẳn khi không cần -> không chừa khoảng trống
        ev = QVBoxLayout(self.extra)
        ev.setContentsMargins(0, 0, 0, 0)
        ev.setSpacing(6)
        ev.addWidget(self.lb_preview)
        ev.addLayout(prog)
        self.lb_preview.setVisible(False)
        self.bar.setVisible(False)
        self.lb_phase.setVisible(False)
        self.extra.setVisible(False)
        g.addWidget(self.extra, 2, 0, 1, 9)
        g.setVerticalSpacing(8)
        return card

    def _build_filter_bar(self) -> QHBoxLayout:
        flt = QHBoxLayout()
        flt.setSpacing(6)
        self.chips = {}
        for st in STATUS_ORDER:
            c = QPushButton()
            c.setCheckable(True)
            c.setChecked(True)
            c.setCursor(Qt.PointingHandCursor)
            c.setStyleSheet(chip_qss(st))
            c.setToolTip("Bấm để ẩn / hiện nhóm này")
            c.toggled.connect(self._apply_filter)
            self.chips[st] = c
            flt.addWidget(c)
        flt.addSpacing(12)
        self.ed_find = QLineEdit(placeholderText="🔍  Tìm trong kết quả…")
        self.ed_find.setClearButtonEnabled(True)
        self.ed_find.textChanged.connect(self.proxy.set_text)
        flt.addWidget(self.ed_find, 1)
        self._refresh_chips()
        return flt

    def _build_table(self) -> QTableView:
        t = QTableView()
        t.setModel(self.proxy)
        t.setSortingEnabled(True)
        t.setAlternatingRowColors(False)
        t.setSelectionBehavior(QAbstractItemView.SelectRows)
        t.setItemDelegateForColumn(REVIEW_COL, ReviewDelegate(self))
        t.setEditTriggers(QAbstractItemView.DoubleClicked | QAbstractItemView.SelectedClicked
                          | QAbstractItemView.EditKeyPressed)
        t.setTextElideMode(Qt.ElideRight)
        t.setWordWrap(False)
        t.verticalHeader().setVisible(False)             # số thứ tự cũ trùng cột "Dòng" và lệch khi sắp xếp
        t.verticalHeader().setDefaultSectionSize(26)
        hh = t.horizontalHeader()
        hh.setSectionResizeMode(QHeaderView.Interactive)
        hh.setStretchLastSection(False)
        hh.setMinimumSectionSize(50)
        hh.setHighlightSections(False)
        for i, (_k, _l, w) in enumerate(COLUMNS):
            t.setColumnWidth(i, w)
        hh.setSectionResizeMode(COL["warnings"], QHeaderView.Stretch)   # cột cảnh báo lấp chỗ trống
        t.sortByColumn(STATUS_COL, Qt.AscendingOrder)
        t.selectionModel().currentRowChanged.connect(self._on_current)
        self.table = t
        return t

    def _build_detail(self) -> QFrame:
        card = _card()
        lay = QHBoxLayout(card)
        lay.setContentsMargins(10, 10, 10, 10)
        lay.setSpacing(10)

        self.info = QTextBrowser()
        self.info.setOpenLinks(False)
        self.info.setMinimumWidth(300)
        lay.addWidget(self.info, 2)

        right = QVBoxLayout()
        right.setSpacing(6)
        self.lb_cand = QLabel("Ứng viên trong master")
        self.lb_cand.setObjectName("title")
        right.addWidget(self.lb_cand)

        self.cands = QTableWidget(0, 5)
        self.cands.setHorizontalHeaderLabels(["Mã Sản Phẩm", "Tên Sản Phẩm", "Tên Hoạt Chất",
                                              "Nồng độ - Hàm lượng", "Ghi chú"])
        self.cands.setSelectionBehavior(QAbstractItemView.SelectRows)
        self.cands.setSelectionMode(QAbstractItemView.SingleSelection)
        self.cands.setEditTriggers(QAbstractItemView.NoEditTriggers)
        self.cands.verticalHeader().setVisible(False)
        self.cands.verticalHeader().setDefaultSectionSize(26)
        ch = self.cands.horizontalHeader()
        ch.setSectionResizeMode(QHeaderView.Interactive)
        ch.setSectionResizeMode(4, QHeaderView.Stretch)
        for i, w in enumerate((112, 230, 210, 110)):
            self.cands.setColumnWidth(i, w)
        self.cands.itemSelectionChanged.connect(self._sync_buttons)
        self.cands.itemDoubleClicked.connect(lambda *_: self._decide("ACCEPT"))
        right.addWidget(self.cands, 1)

        acts = QHBoxLayout()
        acts.setSpacing(6)
        self.btn_ok = QPushButton("✔  Xác nhận sản phẩm đã chọn")
        self.btn_ok.setObjectName("ok")
        self.btn_ok.clicked.connect(lambda: self._decide("ACCEPT"))
        self.btn_no = QPushButton("✖  Loại")
        self.btn_no.setObjectName("danger")
        self.btn_no.clicked.connect(lambda: self._decide("REJECT"))
        self.btn_later = QPushButton("Để sau")
        self.btn_later.clicked.connect(lambda: self._decide("DEFER"))
        self.btn_clear = QPushButton("Bỏ quyết định")
        self.btn_clear.clicked.connect(lambda: self._decide(None))
        for b in (self.btn_ok, self.btn_no, self.btn_later):
            acts.addWidget(b)
        acts.addStretch(1)
        acts.addWidget(self.btn_clear)
        right.addLayout(acts)
        lay.addLayout(right, 3)
        return card

    def _build_bottom(self) -> QHBoxLayout:
        bottom = QHBoxLayout()
        self.lb_sum = QLabel("Chưa chạy.")
        self.lb_sum.setObjectName("muted")
        self.lb_sum.setSizePolicy(QSizePolicy.Ignored, QSizePolicy.Preferred)
        self.btn_alias = QPushButton("Duyệt cùng tên (dòng chọn)")
        self.btn_alias.setToolTip("Dòng 'Tìm thấy tên' mà tên chỉ khác dạng muối: duyệt MỘT lần, "
                                  "áp cho mọi lần chạy sau (AliasMap).")
        self.btn_alias.setEnabled(False)
        self.btn_alias.clicked.connect(self._approve_alias)
        self.btn_exp = QPushButton("Export Excel")
        self.btn_exp.setObjectName("primary")
        self.btn_exp.setEnabled(False)
        self.btn_exp.clicked.connect(lambda: self._export(False))
        self.btn_exp_t = QPushButton("Export theo template")
        self.btn_exp_t.setEnabled(False)
        self.btn_exp_t.clicked.connect(lambda: self._export(True))
        bottom.addWidget(self.lb_sum, 1)
        bottom.addWidget(self.btn_alias)
        bottom.addWidget(self.btn_exp_t)
        bottom.addWidget(self.btn_exp)
        return bottom

    # ===========================================================
    #  Chọn file / xem thử
    # ===========================================================
    def _pick_file(self) -> None:
        p, _ = QFileDialog.getOpenFileName(self, "Chọn file Excel input", "", "Excel (*.xlsx *.xlsm)")
        if not p:
            return
        self.path = Path(p)
        self.ed_path.setText(p)
        try:
            sheets = excel_reader.list_sheets(self.path)
        except Exception as e:                       # noqa: BLE001
            QMessageBox.critical(self, "Lỗi đọc file", str(e))
            return
        self.cb_sheet.blockSignals(True)
        self.cb_sheet.clear()
        self.cb_sheet.addItems(sheets)
        self.cb_sheet.blockSignals(False)
        if sheets:
            self._on_sheet(sheets[0])

    def _on_sheet(self, sheet: str) -> None:
        if not self.path or not sheet:
            return
        try:
            guess = excel_reader.guess_columns(self.path, sheet)
        except Exception:                            # noqa: BLE001
            guess = {}
        if guess.get("ActiveIngredient"):
            self.cb_ai.setCurrentText(guess["ActiveIngredient"])
        if guess.get("Strength"):
            self.cb_st.setCurrentText(guess["Strength"])
        self._preview()

    def _column_map(self) -> dict:
        return {"ActiveIngredient": self.cb_ai.currentText(),
                "Strength": self.cb_st.currentText()}

    def _toggle_preview(self, on: bool) -> None:
        self.btn_pv.setText("Xem thử ▾" if on else "Xem thử ▸")
        self.lb_preview.setVisible(on)
        self._sync_extra()
        if on:
            self._preview()

    def _sync_extra(self) -> None:
        # isVisible() sai khi cha đang ẩn -> hỏi 'có được yêu cầu hiện trong khu này không'
        self.extra.setVisible(self.btn_pv.isChecked() or self.bar.isVisibleTo(self.extra))

    def _preview(self) -> None:
        if not self.btn_pv.isChecked():
            return
        if not self.path or not self.cb_sheet.currentText():
            self.lb_preview.setText("— chọn file trước —")
            return
        cm = {k: v for k, v in self._column_map().items() if v}
        if not cm:
            self.lb_preview.setText("— chọn ít nhất cột Hoạt chất —")
            return
        try:
            rows = excel_reader.read_rows(self.path, self.cb_sheet.currentText(),
                                          cm, self.sp_start.value())[:3]
        except Exception as e:                       # noqa: BLE001
            self.lb_preview.setText(f"Lỗi: {e}")
            return
        if not rows:
            self.lb_preview.setText("— không có dòng data nào từ vị trí này —")
            return
        self.lb_preview.setText("\n".join(
            f"dòng {r['SourceRow']}:  {str(r.get('ActiveIngredient'))[:70]!r}"
            f"   |   {str(r.get('Strength'))[:34]!r}" for r in rows))

    # ===========================================================
    #  Chạy
    # ===========================================================
    def _run(self) -> None:
        if not self.path:
            QMessageBox.warning(self, "Thiếu file", "Chọn file Excel input trước.")
            return
        if not self.cb_ai.currentText():
            QMessageBox.warning(self, "Thiếu mapping", "Chọn cột Hoạt chất.")
            return
        from src.db import connect
        conn = connect()
        try:
            n = conn.execute("SELECT COUNT(*) c FROM ProductMaster").fetchone()["c"]
        finally:
            conn.close()
        if n == 0:
            QMessageBox.warning(self, "Chưa có master",
                                "ProductMaster đang rỗng. Sang tab 'Master data' nạp trước.")
            return

        self.settings.input_start_row = self.sp_start.value()
        self.btn_run.setEnabled(False)
        self.btn_cancel.setEnabled(True)
        self._t0 = time.monotonic()
        self.bar.setValue(0)
        self.lb_phase.setText("Đang khởi động…")
        self._show_progress(True)

        self.worker = CompareWorker(self.settings, self.path, self.cb_sheet.currentText(),
                                    {k: v for k, v in self._column_map().items() if v},
                                    self.sp_start.value())
        self.worker.progress.connect(self._on_progress)
        self.worker.finished_ok.connect(self._on_done)
        self.worker.failed.connect(self._on_fail)
        self.worker.start()

    def _show_progress(self, on: bool) -> None:
        """Hiện / ẩn khu tiến trình. Sau khi chạy xong KHÔNG ẩn (xem _finish_progress) để người
        dùng còn thấy kết quả; chỉ ẩn khi on=False được gọi tường minh."""
        self.bar.setVisible(on)
        self.lb_phase.setVisible(on)
        self._sync_extra()

    # trọng số của từng bước trong thanh TỔNG (pipeline báo mỗi bước từ 0 tới N)
    _PHASES = [("Đọc file", 5), ("Phân tích", 25), ("Hỏi AI (bóc tách)", 15),
               ("Đối chiếu", 45), ("Hỏi AI (tên)", 10)]

    def _overall(self, phase: str, done: int, total: int) -> float:
        start = 0.0
        for name, w in self._PHASES:
            if name == phase:
                return start + w * (done / total if total else 1.0)
            start += w
        return start

    def _finish_progress(self, text: str, ok: bool) -> None:
        """Chạy xong / lỗi / hủy: giữ thanh lại với dòng kết quả thay vì nháy rồi mất."""
        if ok:
            self.bar.setValue(1000)
        self.lb_phase.setText(text)
        self._show_progress(True)

    def _cancel(self) -> None:
        if self.worker:
            self.worker.cancel()
            self.lb_phase.setText("Đang hủy…")

    def _on_progress(self, phase: str, done: int, total: int) -> None:
        pct = self._overall(phase, done, total)
        self.bar.setValue(int(pct * 10))
        names = [n for n, _w in self._PHASES]
        step = f"{names.index(phase) + 1}/{len(names)}" if phase in names else ""
        count = f" {done}/{total}" if total > 1 else ""
        el = time.monotonic() - getattr(self, "_t0", time.monotonic())
        self.lb_phase.setText(f"Bước {step} · {phase}{count} · {el:.1f}s")

    def _on_done(self, outcome) -> None:
        self.btn_run.setEnabled(True)
        self.btn_cancel.setEnabled(False)
        el = time.monotonic() - getattr(self, "_t0", time.monotonic())
        n = len(outcome.results)
        if outcome.cancelled:
            self._finish_progress(f"Đã hủy sau {el:.1f}s (đã xử lý {n} dòng)", ok=False)
        else:
            self._finish_progress(f"✔ Xong · {n} dòng · {el:.1f}s", ok=True)
        ai = outcome.ai_stats or {}
        info = []
        if ai:
            info.append(f"AI: {ai.get('calls', 0)} call, {ai.get('cache_hits', 0)} cache hit, "
                        f"{ai.get('in_tokens', 0)}in/{ai.get('out_tokens', 0)}out token")
        if outcome.run_id:
            info.append(f"RunId {outcome.run_id}")
        if outcome.cancelled:
            info.insert(0, "ĐÃ HỦY")
        self._run_info = "   |   ".join(info)
        self._set_results(outcome.results)
        ok = bool(outcome.results)
        for b in (self.btn_exp, self.btn_exp_t, self.btn_alias):
            b.setEnabled(ok)

    def _on_fail(self, msg: str) -> None:
        self.btn_run.setEnabled(True)
        self.btn_cancel.setEnabled(False)
        self._finish_progress("✖ Lỗi — xem thông báo", ok=False)
        QMessageBox.critical(self, "Xử lý thất bại", msg)

    def _set_results(self, results: List[MatchResult]) -> None:
        self.model.set_results(results)
        self._apply_filter()
        self.table.sortByColumn(STATUS_COL, Qt.AscendingOrder)       # gom nhóm theo trạng thái
        self._show_detail(None)

    # ===========================================================
    #  Lọc, đếm, tổng kết
    # ===========================================================
    def _apply_filter(self, *_a) -> None:
        self.proxy.set_allowed({s for s, c in self.chips.items() if c.isChecked()})

    def _on_changed(self) -> None:
        self._refresh_chips()
        self._refresh_summary()

    def _refresh_chips(self) -> None:
        counts = {s: 0 for s in STATUS_ORDER}
        for r in self.model.results():
            vs = view_status(r)
            counts[vs] = counts.get(vs, 0) + 1
        for st, c in self.chips.items():
            i = STATUS_INFO[st]
            c.setText(f"{i['icon']} {i['label']}  {counts.get(st, 0)}")

    def _refresh_summary(self) -> None:
        rs = self.model.results()
        if not rs:
            self.lb_sum.setText("Chưa chạy.")
            return
        dec = [r for r in rs if r.status in DECIDABLE]
        acc = sum(1 for r in dec if r.review_decision == "ACCEPT")
        rej = sum(1 for r in dec if r.review_decision == "REJECT")
        dfr = sum(1 for r in dec if r.review_decision == "DEFER")
        pend = len(dec) - acc - rej - dfr
        txt = (f"Tổng {len(rs)}   |   Cần quyết {len(dec)}: chưa quyết {pend} · "
               f"đã xác nhận {acc} · đã loại {rej} · để sau {dfr}")
        if self.model.dup:
            n_rows = sum(len(v) for v in self.model.dup.values())
            txt += f"   |   ⚠ {len(self.model.dup)} sản phẩm bị khớp trùng ({n_rows} dòng)"
        if self._run_info:
            txt += "   |   " + self._run_info
        self.lb_sum.setText(txt)

    # ===========================================================
    #  Khung chi tiết + chọn ứng viên
    # ===========================================================
    def _current_source_row(self) -> Optional[int]:
        idx = self.table.selectionModel().currentIndex()
        if not idx.isValid():
            return None
        return self.proxy.mapToSource(idx).row()

    def _on_current(self, current: QModelIndex, _prev: QModelIndex) -> None:
        self._show_detail(self.proxy.mapToSource(current).row() if current.isValid() else None)

    def _cand_note(self, res: MatchResult, c) -> str:
        if res.status == ST_FOUND and c.found_kind:
            return FOUND_KIND_VN.get(c.found_kind, c.found_kind)
        if c.special_rule:
            return "rule đặc thù (không kiểm hàm lượng)"
        if c.needs_review:
            return "khớp qua mốc quy đổi"
        if res.status == ST_MATCH:
            return f"khớp (điểm {c.score:.2f})"
        return f"điểm {c.score:.2f}"

    def _show_detail(self, row: Optional[int]) -> None:
        res = self.model.result_at(row) if row is not None else None
        self.cands.setRowCount(0)
        if res is None:
            self.info.setHtml("<p style='color:#6b7280'>Chọn một dòng trong bảng để xem chi tiết: "
                              "dữ liệu đã bóc tách, cảnh báo và các sản phẩm ứng viên.</p>")
            self.lb_cand.setText("Ứng viên trong master")
            self._sync_buttons()
            return

        info = STATUS_INFO.get(view_status(res), {})
        esc = html.escape
        p = res.parsed
        rows = [("Hoạt chất (file)", p.raw_ingredient if p else ""),
                ("Hàm lượng (file)", p.raw_strength if p else ""),
                ("Sau bóc tách", self.model._rows[row].get("parsed", ""))]
        trs = "".join(f"<tr><td style='color:#6b7280;padding-right:10px' valign='top'>{esc(k)}</td>"
                      f"<td>{esc(v or '—')}</td></tr>" for k, v in rows)
        # khung chi tiết: dòng "User đã xác nhận" (nếu có) rồi vẫn giữ đủ tóm tắt + cảnh báo để tham khảo
        note = res.confirmed_note()
        # Dòng Khớp: giống cột Cảnh báo trên bảng — chỉ điều cần chú ý; không còn gì thì ẩn cả mục "Cảnh báo"
        dw = (self.model.warnings_of(res) if view_status(res) == ST_MATCH
              else ([note] if note else []) + res.detail_warnings())
        warns = "".join(f"<li>{esc(vn_warning(w))}</li>" for w in dw)
        warn_html = f"<p style='margin-bottom:2px'><b>Cảnh báo</b></p><ul style='margin-top:0'>{warns}</ul>" if dw else ""
        decided = self.model._rows[row].get("final", "")
        meta = f"tier {p.tier if p else '—'} · điểm {res.score:.2f} · quyết bởi {res.decided_by or '—'}"
        self.info.setHtml(
            f"<p><b>Dòng {res.source_row}</b> &nbsp; "
            f"<span style='background-color:{info.get('cell', '#eee')};color:{info.get('fg', '#000')}'>"
            f"&nbsp;{esc(vn_status(view_status(res)))}&nbsp;</span>"
            f"{'&nbsp; → <b>' + esc(decided) + '</b>' if res.review_decision else ''}</p>"
            f"<table>{trs}</table>"
            f"{warn_html}"
            f"<p style='color:#9ca3af;font-size:11px'>{esc(meta)}</p>")

        cs = res.candidates if res.status in (ST_MATCH, ST_REVIEW, ST_FOUND) \
            else [c for c in res.candidates if c.score >= 0.3]
        self.lb_cand.setText(
            f"Ứng viên trong master ({len(cs)})" if cs else "Không có ứng viên trong master")
        self.cands.setRowCount(len(cs))
        pick = res.chosen_candidate()
        sel = 0
        # Chỉ dòng được quyết định (Cần duyệt — gồm dòng đã xác nhận) mới cho chọn ứng viên.
        # Dòng tool tự Khớp: khoá bảng ứng viên, tô xanh sản phẩm đã khớp (người dùng chốt 2026-11-28).
        locked = res.status not in DECIDABLE
        self.cands.clearSelection()
        self.cands.setSelectionMode(QAbstractItemView.NoSelection if locked else QAbstractItemView.SingleSelection)
        for i, c in enumerate(cs):
            note = self._cand_note(res, c)
            for j, v in enumerate((c.product_code, c.product_name, c.active_ingredient or "",
                                   c.strength or "", note)):
                it = QTableWidgetItem(v)
                it.setToolTip("\n".join(c.reasons) if c.reasons else v)
                if (res.review_decision == "ACCEPT" and c.product_code == res.chosen_code) or \
                        (res.status == ST_MATCH and c.product_code == res.matched_code):
                    # sản phẩm người dùng ĐÃ xác nhận / tool đã khớp: tô xanh như "Khớp"
                    it.setBackground(QBrush(QColor(STATUS_INFO[ST_MATCH]["cell"])))
                    it.setForeground(QBrush(QColor(STATUS_INFO[ST_MATCH]["fg"])))
                    f = it.font(); f.setBold(True); it.setFont(f)
                self.cands.setItem(i, j, it)
            if pick is not None and c.product_code == pick.product_code:
                sel = i
        if cs and not locked:
            self.cands.selectRow(sel)
        self._sync_buttons()

    def _selected_code(self) -> Optional[str]:
        r = self.cands.currentRow()
        it = self.cands.item(r, 0) if r >= 0 else None
        return it.text() if it else None

    def _sync_buttons(self) -> None:
        row = self._current_source_row()
        res = self.model.result_at(row) if row is not None else None
        can = res is not None and res.status in DECIDABLE and bool(res.candidates)
        self.btn_ok.setEnabled(can and self._selected_code() is not None)
        # đang chọn đúng sản phẩm đã xác nhận -> ẩn nút; chọn ứng viên khác -> hiện để đổi sản phẩm
        self.btn_ok.setVisible(not (res is not None and res.review_decision == "ACCEPT"
                                    and self._selected_code() == res.chosen_code))
        self.btn_no.setEnabled(can)
        self.btn_later.setEnabled(can)
        self.btn_clear.setEnabled(can and bool(res.review_decision))

    def _decide(self, decision: Optional[str]) -> None:
        row = self._current_source_row()
        res = self.model.result_at(row) if row is not None else None
        if res is None or res.status not in DECIDABLE:
            return
        code = self._selected_code() if decision == "ACCEPT" else None
        if decision == "ACCEPT" and not code:
            return
        # Tìm dòng chờ kế tiếp TRƯỚC khi quyết: dòng vừa duyệt đổi nhóm (Xác nhận -> Khớp) nên bảng
        # sắp/lọc lại và vị trí các dòng dịch đi.
        nxt = self._next_pending_source(self.table.selectionModel().currentIndex().row())
        self.model.decide(row, decision, code)
        self._advance_to(nxt)

    def _next_pending_source(self, from_prow: int) -> Optional[int]:
        """Dòng (trong model gốc) KẾ TIẾP còn chờ quyết, theo thứ tự đang hiển thị."""
        for r in range(from_prow + 1, self.proxy.rowCount()):
            src = self.proxy.mapToSource(self.proxy.index(r, 0)).row()
            res = self.model.result_at(src)
            if res and res.status in DECIDABLE and not res.review_decision:
                return src
        return None

    def _advance_to(self, src: Optional[int]) -> None:
        """Sau khi quyết: chọn lại dòng chờ đã nhớ ở vị trí mới. Không còn thì giữ dòng hiện tại."""
        if src is not None:
            p = self.proxy.mapFromSource(self.model.index(src, 0))
            if p.isValid():
                self.table.selectRow(p.row())
                self.table.scrollTo(p)
                return
        self._show_detail(self._current_source_row())

    # ===========================================================
    #  Duyệt cùng tên (AliasMap)
    # ===========================================================
    def _approve_alias(self) -> None:
        """Duyệt các cặp tên chỉ khác dạng muối của những dòng đang chọn -> AliasMap -> đối chiếu lại."""
        from src.core import alias_store
        from src.db import connect
        results = self.model.results()
        rows = {self.proxy.mapToSource(i).row() for i in self.table.selectionModel().selectedRows()}
        pairs = [p for r in rows for p in alias_store.alias_pairs_of(results[r])]
        if not pairs:
            QMessageBox.information(self, "Không có gì để duyệt",
                                    "Chọn dòng 'Tìm thấy tên' có tên chỉ khác dạng muối.")
            return
        uniq = sorted({(a, b) for a, b in pairs})
        text = "\n".join(f"  {a}  =  {b}" for a, b in uniq[:20])
        if QMessageBox.question(self, "Duyệt cùng tên",
                                f"Coi các cặp sau là CÙNG hoạt chất (áp cho mọi lần chạy sau)?\n\n{text}"
                                ) != QMessageBox.Yes:
            return
        conn = connect()
        try:
            alias_store.approve_aliases(conn, uniq)
            new = alias_store.rematch(conn, results, self.settings.threshold_match,
                                      self.settings.threshold_review)
        finally:
            conn.close()
        self._run_info = (self._run_info + "   |   " if self._run_info else "") + "đã đối chiếu lại sau khi duyệt alias"
        self._set_results(new)

    # ===========================================================
    #  Export
    # ===========================================================
    def _export(self, use_template: bool) -> None:
        results = self.model.results()
        if not results:
            return
        folder = Path(self.settings.export_dir).expanduser()
        try:
            folder.mkdir(parents=True, exist_ok=True)
        except OSError:
            folder = Path.home()
        default = default_out_name(self.path or Path("ketqua.xlsx"))
        out, _ = QFileDialog.getSaveFileName(self, "Lưu kết quả", str(folder / default),
                                             "Excel (*.xlsx)")
        if not out:
            return
        try:
            if use_template:
                tpl = self.settings.template_path
                if not tpl:
                    tpl, _ = QFileDialog.getOpenFileName(self, "Chọn file template", "",
                                                         "Excel (*.xlsx)")
                    if not tpl:
                        return
                export_with_template(results, Path(tpl), Path(out))
            else:
                export_plain(results, Path(out))
        except ExportError as e:
            QMessageBox.warning(self, "Không xuất được", str(e))
            return
        except Exception as e:                       # noqa: BLE001
            QMessageBox.critical(self, "Lỗi xuất file", f"{type(e).__name__}: {e}")
            return
        box = QMessageBox(QMessageBox.Information, "Đã xuất", f"Đã lưu:\n{out}", parent=self)
        open_btn = box.addButton("Mở thư mục", QMessageBox.ActionRole)
        box.addButton("Đóng", QMessageBox.AcceptRole)
        box.exec()
        if box.clickedButton() is open_btn:
            QDesktopServices.openUrl(QUrl.fromLocalFile(str(Path(out).parent)))
