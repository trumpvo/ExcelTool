"""Cấu hình tập trung. Mọi hằng số nghiệp vụ nằm ở đây, không rải trong code."""
from pathlib import Path

import os
import sys

FROZEN = bool(getattr(sys, "frozen", False))      # chạy từ bản đóng gói (PyInstaller)


def _user_dir() -> Path:
    """Nơi GHI được và còn nguyên khi cập nhật bản mới: DB, config.json, special_rules.json, reports.

    - Chạy từ mã nguồn  : thư mục dự án (giữ nguyên hành vi cũ).
    - Bản đóng gói      : thư mục dữ liệu người dùng của hệ điều hành
      (macOS ~/Library/Application Support/ToolExcel, Windows %APPDATA%\\ToolExcel).
    - TOOLEXCEL_HOME    : ghi đè (kiểm thử, hoặc chạy nhiều bộ dữ liệu).
    """
    env = os.environ.get("TOOLEXCEL_HOME")
    if env:
        return Path(env).expanduser()
    if not FROZEN:
        return Path(__file__).resolve().parent.parent
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "ToolExcel"
    if sys.platform.startswith("win"):
        return Path(os.environ.get("APPDATA", str(Path.home()))) / "ToolExcel"
    return Path.home() / ".local" / "share" / "ToolExcel"


# Tài nguyên CHỈ ĐỌC đi kèm chương trình (schema.sql, bản gốc special_rules.json)
RESOURCE_ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent.parent))
USER_DIR = _user_dir()
PROJECT_ROOT = USER_DIR            # tên cũ: nơi chứa config.json / special_rules.json / reports
DATA_DIR = USER_DIR / "data"
DB_PATH = DATA_DIR / "toolexcel.db"
SCHEMA_PATH = RESOURCE_ROOT / "src" / "schema.sql"
SEED_DB_PATH = RESOURCE_ROOT / "seed" / "toolexcel.db"      # DB master đóng sẵn trong bản release

# --- Master data: file Excel nguồn -------------------------------
MASTER_SHEET = "Products"
MASTER_START_ROW = 4            # row 1-3 là tiêu đề (VN + EN), data bắt đầu row 4

# Cột Excel -> cột trong bảng ProductMaster.
# Chữ cái là cột thật trong file, KHÔNG phải thứ tự — đổi file thì sửa ở đây.
MASTER_COLUMN_MAP = {
    "ProductCode":      "C",    # Product Code
    "ProductName":      "D",    # Product Name (Web)
    "ActiveIngredient": "K",    # Active Ingredient
    "Strength":         "L",    # Strength
}

# Cột bắt buộc phải có giá trị, thiếu -> từ chối dòng (ghi vào ImportReject)
MASTER_REQUIRED = ("ProductCode", "ProductName")
