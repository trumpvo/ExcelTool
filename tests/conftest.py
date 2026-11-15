"""Fixture dùng chung. Test KHÔNG được phụ thuộc data/toolexcel.db (DB dev, bị .gitignore, không có trên máy khác/CI)."""
import shutil
from pathlib import Path

import pytest

SEED_DB = Path(__file__).resolve().parent.parent / "packaging" / "seed" / "toolexcel.db"


@pytest.fixture
def master_conn(tmp_path):
    """Kết nối tới BẢN SAO của DB master đóng sẵn (748 sản phẩm) — có sẵn ở mọi máy vì nằm trong repo."""
    if not SEED_DB.exists():
        pytest.skip("chưa có packaging/seed/toolexcel.db (scripts/make_seed_db.py)")
    from src.db import connect
    dst = tmp_path / "master.db"
    shutil.copyfile(SEED_DB, dst)
    conn = connect(dst)
    yield conn
    conn.close()
