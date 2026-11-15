"""Cửa sổ chính — 3 tab."""
from __future__ import annotations

from PySide6.QtWidgets import QMainWindow, QStatusBar, QTabWidget

from src.core.settings import Settings
from src.db import connect, init_schema
from src.ui.tab_compare import CompareTab
from src.ui.tab_master import MasterTab
from src.ui.tab_settings import SettingsTab

APP_TITLE = "ToolExcel — Đối chiếu dữ liệu với Master Data"


class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle(APP_TITLE)
        self.resize(1480, 900)

        conn = connect()
        init_schema(conn)          # tạo bảng nếu chưa có
        conn.close()

        self.settings = Settings.load()

        tabs = QTabWidget()
        tabs.setDocumentMode(True)
        self.tab_compare = CompareTab(self.settings)
        self.tab_master = MasterTab()
        self.tab_settings = SettingsTab(self.settings)
        self.tab_settings.saved.connect(self._status)
        tabs.addTab(self.tab_compare, "Đối chiếu")
        tabs.addTab(self.tab_master, "Master data")
        tabs.addTab(self.tab_settings, "Cấu hình")
        tabs.currentChanged.connect(self._on_tab)
        self.tabs = tabs
        self.setCentralWidget(tabs)

        self.setStatusBar(QStatusBar())
        self._status()

    def _on_tab(self, i: int) -> None:
        if self.tabs.widget(i) is self.tab_master:
            self.tab_master.refresh()
        self._status()

    def _status(self) -> None:
        conn = connect()
        n = conn.execute("SELECT COUNT(*) c FROM ProductMaster").fetchone()["c"]
        conn.close()
        has_key = self.settings.key_source() != "CHƯA CÓ"
        ai = f"AI: bật ({self.settings.model})" if has_key else "AI: tắt (chưa có API key — chạy hoàn toàn bằng rule)"
        self.statusBar().showMessage(f"Master: {n} sản phẩm   |   {ai}")
