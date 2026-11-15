#!/usr/bin/env python3
"""Tạo DB "hạt giống" để đóng gói kèm bản release: CHỈ master data đã chuẩn hoá.

Lấy từ data/toolexcel.db, rồi bỏ mọi thứ thuộc về lần chạy / dữ liệu người dùng:
  RunLog, RunResult, RunCandidate, InputSample, AiCache   (kết quả chạy thử, dữ liệu input của gói thầu)
  ImportLog.SourcePath                                   (đường dẫn trên máy build -> chỉ giữ tên file)
Giữ: ProductMaster, MasterIngredient/Equivalent/ParseStatus/SpecialRule, MasterMeta, AliasMap, ImportLog, ImportReject.

Kết quả: packaging/seed/toolexcel.db  (journal_mode=DELETE, đã VACUUM — một file duy nhất).
Bản cài chỉ chép file này sang thư mục dữ liệu người dùng khi CHƯA có DB; không bao giờ ghi đè DB đang dùng.
"""
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from src.config import DB_PATH                                   # noqa: E402
from src.core.master_store import ensure_fresh, stale_reasons    # noqa: E402
from src.db import connect, init_schema                          # noqa: E402

OUT = ROOT / "packaging" / "seed" / "toolexcel.db"
DROP_ORDER = ["RunCandidate", "RunResult", "InputSample", "RunLog", "AiCache"]


def main() -> int:
    if not DB_PATH.exists():
        print(f"Không thấy {DB_PATH}"); return 1
    work = Path(tempfile.mkdtemp()) / "seed.db"
    src = sqlite3.connect(str(DB_PATH))
    dst = sqlite3.connect(str(work))
    src.backup(dst)                                  # bản sao nhất quán kể cả khi DB đang ở chế độ WAL
    src.close(); dst.close()

    conn = connect(work)
    init_schema(conn)
    conn.execute("PRAGMA journal_mode = DELETE")
    for t in DROP_ORDER:
        conn.execute(f"DELETE FROM {t}")
    conn.execute("DELETE FROM sqlite_sequence WHERE name IN (%s)" % ",".join("?" * len(DROP_ORDER)), DROP_ORDER)
    conn.execute("UPDATE ImportLog SET SourcePath = ?", ("products.xlsx",))   # bỏ đường dẫn máy build
    conn.commit()

    ensure_fresh(conn)                               # chuẩn hoá lại nếu parser/rule đã đổi sau lần nạp cuối
    left = stale_reasons(conn)
    assert not left, f"master chưa mới: {left}"
    n = conn.execute("SELECT COUNT(*) FROM ProductMaster").fetchone()[0]
    ing = conn.execute("SELECT COUNT(*) FROM MasterIngredient").fetchone()[0]
    ver = conn.execute("SELECT Value FROM MasterMeta WHERE Key='parser_version'").fetchone()[0]
    conn.commit()
    conn.execute("VACUUM")
    conn.close()

    OUT.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(work, OUT)
    # kiểm lại thành phẩm
    chk = sqlite3.connect(str(OUT))
    leaks = {t: chk.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in DROP_ORDER}
    path = chk.execute("SELECT SourcePath FROM ImportLog").fetchone()[0]
    chk.close()
    assert not any(leaks.values()), f"còn dữ liệu chạy thử: {leaks}"
    print(f"OK {OUT.relative_to(ROOT)}  {OUT.stat().st_size/1024:.0f} KB  |  {n} sản phẩm, {ing} thành phần, "
          f"parser {ver}  |  ImportLog.SourcePath={path!r}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
