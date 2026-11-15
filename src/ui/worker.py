"""Chạy pipeline trong thread riêng để UI không đơ, và hủy được thật.

Không đưa logic nghiệp vụ vào đây — chỉ bọc pipeline + phát signal.
"""
from __future__ import annotations

from pathlib import Path
from typing import Dict

from PySide6.QtCore import QThread, Signal

from src.core.pipeline import RunOutcome, run_compare
from src.core.settings import Settings
from src.db import connect


class CompareWorker(QThread):
    progress = Signal(str, int, int)     # phase, done, total
    finished_ok = Signal(object)         # RunOutcome
    failed = Signal(str)

    def __init__(self, settings: Settings, path: Path, sheet: str,
                 column_map: Dict[str, str], start_row: int, parent=None):
        super().__init__(parent)
        self._s = settings
        self._path = Path(path)
        self._sheet = sheet
        self._cols = dict(column_map)
        self._start = start_row
        self._cancel = False

    def cancel(self) -> None:
        self._cancel = True

    def _cb(self, phase: str, done: int, total: int) -> bool:
        self.progress.emit(phase, done, total)
        return not self._cancel

    def run(self) -> None:          # chạy trong thread mới
        try:
            # sqlite3 connection không dùng chéo thread -> mở riêng ở đây
            conn = connect()
            outcome: RunOutcome = run_compare(
                conn, self._s, self._path, self._sheet, self._cols,
                self._start, progress=self._cb)
            conn.close()
            self.finished_ok.emit(outcome)
        except Exception as e:                       # noqa: BLE001
            self.failed.emit(f"{type(e).__name__}: {e}")


class ImportMasterWorker(QThread):
    """Nạp master data — cũng chạy nền vì file có thể lớn."""
    finished_ok = Signal(object)
    failed = Signal(str)

    def __init__(self, path: Path, sheet: str, start_row: int, column_map=None, parent=None):
        super().__init__(parent)
        self._path, self._sheet, self._start = Path(path), sheet, start_row
        self._cmap = dict(column_map) if column_map else None

    def run(self) -> None:
        try:
            from src.db import init_schema
            from src.core.master_store import import_and_normalize
            conn = connect()
            init_schema(conn)
            res = import_and_normalize(conn, self._path, self._sheet, self._start, self._cmap)
            conn.close()
            self.finished_ok.emit(res)
        except Exception as e:                       # noqa: BLE001
            self.failed.emit(f"{type(e).__name__}: {e}")
