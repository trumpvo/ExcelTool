"""Kiểm tra giao diện bằng Qt offscreen trong TIẾN TRÌNH RIÊNG (thiếu plugin Qt làm abort cả tiến trình)."""
import os
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).with_name("ui_smoke_script.py")


def test_giao_dien_tuong_tac():
    pytest.importorskip("PySide6")
    p = subprocess.run([sys.executable, str(SCRIPT)], capture_output=True, text=True, timeout=120,
                       env={**os.environ, "QT_QPA_PLATFORM": "offscreen"})
    if "Could not find the Qt platform plugin" in p.stderr:
        pytest.skip("môi trường không nạp được plugin Qt (vd. macOS chặn thư mục ~/Documents)")
    assert p.returncode == 0 and "UI SMOKE OK" in p.stdout, p.stdout + "\n" + p.stderr
