#!/usr/bin/env python3
"""ToolExcel — điểm khởi chạy giao diện.

    python app.py          (hoặc double-click run.bat trên Windows)
"""
import os
import sys
from pathlib import Path

os.environ.setdefault("PYTHONUTF8", "1")
sys.path.insert(0, str(Path(__file__).resolve().parent))


def _fix_qt_plugin_path() -> None:
    """Qt dò plugin theo vị trí binary python, nên venv tạo từ Python framework
    (macOS CommandLineTools) sẽ tìm nhầm chỗ và báo 'no Qt platform plugin'.
    Chỉ thẳng vào thư mục plugin của PySide6 cho chắc."""
    try:
        import PySide6
        plugins = Path(PySide6.__file__).resolve().parent / "Qt" / "plugins"
        if plugins.is_dir():
            os.environ.setdefault("QT_PLUGIN_PATH", str(plugins))
            os.environ.setdefault("QT_QPA_PLATFORM_PLUGIN_PATH",
                                  str(plugins / "platforms"))
    except Exception:
        pass


def main() -> int:
    if not getattr(sys, "frozen", False):
        _fix_qt_plugin_path()
    if "--selftest" in sys.argv:
        from src.selftest import run
        return run()
    from PySide6.QtWidgets import QApplication
    from src.ui.main_window import MainWindow

    app = QApplication(sys.argv)
    app.setApplicationName("ToolExcel")
    from src.ui.style import APP_QSS, light_palette
    app.setStyle("Fusion")                 # giao diện nhất quán macOS/Windows; chỉ dùng bảng màu SÁNG
    app.setPalette(light_palette())
    app.setStyleSheet(APP_QSS)
    w = MainWindow()
    w.show()
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
