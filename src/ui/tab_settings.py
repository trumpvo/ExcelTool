"""Tab Cấu hình — chỉ những thứ người dùng thật sự cần chỉnh: AI (model + API key) và thư mục xuất.

Ngưỡng đối chiếu, batch AI, template... vẫn nằm trong config.json (giá trị mặc định), không hiện ở đây.
AI chỉ chạy khi CÓ API key; không có key thì tool chạy hoàn toàn bằng rule (0 token).
"""
from __future__ import annotations

from pathlib import Path

from PySide6.QtCore import Signal
from PySide6.QtWidgets import (
    QComboBox, QFileDialog, QFormLayout, QFrame, QHBoxLayout, QLabel, QLineEdit,
    QMessageBox, QPushButton, QVBoxLayout, QWidget,
)

from src.core.settings import Settings

# AI chỉ là phụ trợ (gợi ý, không quyết định) nên mẫu rẻ là đủ; vẫn cho gõ tay mã model khác.
MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"]


def _card(title: str, hint: str = "") -> tuple:
    f = QFrame()
    f.setObjectName("card")
    lay = QVBoxLayout(f)
    lay.setContentsMargins(16, 14, 16, 14)
    lay.setSpacing(10)
    t = QLabel(title)
    t.setObjectName("title")
    lay.addWidget(t)
    if hint:
        h = QLabel(hint)
        h.setObjectName("muted")
        h.setWordWrap(True)
        lay.addWidget(h)
    form = QFormLayout()
    form.setHorizontalSpacing(12)
    form.setVerticalSpacing(10)
    lay.addLayout(form)
    return f, form


class SettingsTab(QWidget):
    saved = Signal()                      # để cửa sổ chính cập nhật thanh trạng thái

    def __init__(self, settings: Settings, parent=None):
        super().__init__(parent)
        self.s = settings
        self._build()
        self._load()

    def _build(self) -> None:
        root = QVBoxLayout(self)
        root.setContentsMargins(16, 14, 16, 14)
        root.setSpacing(12)

        ai, f = _card("AI (tuỳ chọn)",
                      "AI chỉ gợi ý, không quyết định kết quả. Để trống API key thì tool chạy hoàn toàn "
                      "bằng rule, không tốn token.")
        self.cb_model = QComboBox()
        self.cb_model.setEditable(True)
        self.cb_model.addItems(MODELS)
        f.addRow("Model", self.cb_model)
        self.ed_key = QLineEdit(echoMode=QLineEdit.Password, placeholderText="sk-ant-…")
        f.addRow("API key", self.ed_key)
        root.addWidget(ai)

        ex, f3 = _card("Xuất báo cáo")
        row = QHBoxLayout()
        self.ed_out = QLineEdit()
        self.ed_out.setPlaceholderText("Thư mục lưu file Excel kết quả")
        b = QPushButton("Chọn thư mục…")
        b.clicked.connect(self._pick_dir)
        row.addWidget(self.ed_out, 1)
        row.addWidget(b)
        f3.addRow("Lưu vào thư mục", row)
        root.addWidget(ex)

        row = QHBoxLayout()
        self.lb_msg = QLabel("")
        self.lb_msg.setObjectName("muted")
        b2 = QPushButton("Lưu cấu hình")
        b2.setObjectName("primary")
        b2.clicked.connect(self._save)
        row.addWidget(self.lb_msg, 1)
        row.addWidget(b2)
        root.addLayout(row)
        root.addStretch(1)

    def _load(self) -> None:
        s = self.s
        self.cb_model.setCurrentText(s.model)
        self.ed_key.clear()
        self.ed_out.setText(s.export_dir)
        self._refresh_key_hint()

    def _refresh_key_hint(self) -> None:
        src = self.s.key_source()
        if src == "CHƯA CÓ":
            self.ed_key.setPlaceholderText("sk-ant-…   (chưa có key — AI đang tắt)")
        else:
            self.ed_key.setPlaceholderText(f"đã có key ({src}) — nhập key mới để thay")

    def _pick_dir(self) -> None:
        start = self.ed_out.text().strip() or str(Path.home())
        d = QFileDialog.getExistingDirectory(self, "Chọn thư mục lưu file export", start)
        if d:
            self.ed_out.setText(d)

    def _save(self) -> None:
        s = self.s
        out = self.ed_out.text().strip()
        if not out:
            QMessageBox.warning(self, "Thiếu thư mục", "Chọn thư mục lưu file export.")
            return
        try:
            Path(out).expanduser().mkdir(parents=True, exist_ok=True)
        except OSError as e:
            QMessageBox.warning(self, "Thư mục không dùng được", f"{out}\n\n{e}")
            return
        s.model = self.cb_model.currentText().strip() or s.model
        s.export_dir = out

        key = self.ed_key.text().strip()
        where = ""
        if key:
            # ưu tiên kho khoá của hệ điều hành (macOS Keychain); không được mới ghi vào config.json
            if Settings.store_in_keyring(key):
                s.api_key = ""
                where = "API key đã lưu vào Keychain của hệ điều hành."
            else:
                s.api_key = key
                where = "API key lưu trong config.json (không dùng được Keychain trên máy này)."
            self.ed_key.clear()
        path = s.save()
        self._refresh_key_hint()
        self.lb_msg.setText(f"Đã lưu. {where}".strip())
        self.saved.emit()
        QMessageBox.information(self, "Đã lưu", f"Đã ghi {path}\n{where}".strip())
