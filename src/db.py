"""Kết nối SQLite + khởi tạo schema. Không chứa logic nghiệp vụ."""
import shutil
import sqlite3
from pathlib import Path
from typing import Optional

from src.config import DB_PATH, FROZEN, SCHEMA_PATH, SEED_DB_PATH


def seed_if_missing(path: Path) -> bool:
    """Bản release kèm sẵn DB master: lần chạy ĐẦU chưa có DB thì chép sang thư mục dữ liệu người dùng.
    Có DB rồi (kể cả rỗng) thì KHÔNG đụng tới — không bao giờ ghi đè dữ liệu người dùng.
    Chạy từ mã nguồn thì không seed. Trả True nếu vừa chép."""
    if not FROZEN or path.exists() or not SEED_DB_PATH.exists():
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".seeding")
    shutil.copyfile(SEED_DB_PATH, tmp)
    tmp.replace(path)                      # đổi tên nguyên tử: không để lại DB dở dang nếu bị ngắt
    return True


def connect(db_path: Optional[Path] = None) -> sqlite3.Connection:
    """Mở kết nối, bật foreign key, trả row dạng dict-like."""
    path = Path(db_path) if db_path else DB_PATH
    if path == DB_PATH:
        seed_if_missing(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


# Bảng DẪN XUẤT (sinh lại bằng normalize_master) -> cột mới nhất mà bảng phải có.
# Thiếu cột đó = cấu trúc cũ -> drop để schema.sql tạo lại. Dữ liệu gốc không bị động tới.
_DERIVED_TABLES = {
    "MasterEquivalent": "IsAlternative",
    "MasterParseStatus": "PackAmount",
}


def _migrate(conn: sqlite3.Connection) -> None:
    for table, newest_col in _DERIVED_TABLES.items():
        cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}
        if cols and newest_col not in cols:
            conn.execute(f"DROP TABLE {table}")


def init_schema(conn: sqlite3.Connection) -> None:
    """Chạy schema.sql (idempotent — CREATE TABLE IF NOT EXISTS)."""
    _migrate(conn)
    conn.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
    conn.commit()
