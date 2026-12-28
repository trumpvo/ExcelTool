"""Sinh web/data/seed.js — master hạt giống đóng kèm bản HTML (giống packaging/seed/toolexcel.db của bản exe).

LƯU Ý (2026-12-28): bản web đã đổi master gốc sang 68 sp sheet "Full thầu" — sinh bằng web/tools/make_seed_xlsx.cjs.
Chạy script này sẽ GHI ĐÈ lại master 748 sp của Python (golden đã dùng bản chụp tests/fixtures/seed_golden.js).

Chạy:  .venv/bin/python web/tools/make_seed.py

Chỉ chứa: danh sách sản phẩm (C, D, K, L + số dòng), special_rules.json, thông tin lần nạp
(chỉ TÊN file, không đường dẫn máy cá nhân), cấu hình cột master mặc định.
Bảng chuẩn hoá KHÔNG đóng kèm: trình duyệt tự chuẩn hoá lại bằng lõi JS (cùng logic Python).
"""
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from src.config import MASTER_COLUMN_MAP, MASTER_REQUIRED, MASTER_SHEET, MASTER_START_ROW  # noqa: E402
from src.core.master_store import PARSER_VERSION  # noqa: E402

SEED_DB = ROOT / "packaging" / "seed" / "toolexcel.db"
RULES = ROOT / "special_rules.json"
OUT = ROOT / "web" / "data" / "seed.js"


def main() -> None:
    c = sqlite3.connect(SEED_DB)
    c.row_factory = sqlite3.Row
    products = [dict(r) for r in c.execute(
        "SELECT ProductCode, ProductName, ActiveIngredient, Strength, SourceRow FROM ProductMaster ORDER BY rowid")]
    log = c.execute("SELECT ImportedAt, SourcePath, SheetName, StartRow, RowsRead, RowsInserted, RowsSkipped "
                    "FROM ImportLog ORDER BY ImportId DESC LIMIT 1").fetchone()
    imp = dict(log) if log else {}
    if imp:
        imp["SourceName"] = Path(imp.pop("SourcePath")).name     # không lộ đường dẫn máy cá nhân
    seed = {
        "version": 1,
        "parser_version": PARSER_VERSION,
        "products": products,
        "special_rules": json.loads(RULES.read_text(encoding="utf-8")),
        "import_log": imp,
        "aliases": [dict(r) for r in c.execute(
            "SELECT VariantNorm, MasterNorm, VariantRaw, MasterRaw, ReasonCode, Source, ApprovedBy, ApprovedAt "
            "FROM AliasMap ORDER BY rowid")],
        "master_defaults": {"sheet": MASTER_SHEET, "start_row": MASTER_START_ROW,
                            "column_map": MASTER_COLUMN_MAP, "required": list(MASTER_REQUIRED)},
    }
    body = json.dumps(seed, ensure_ascii=False, separators=(",", ":"))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("/* Sinh tự động bởi web/tools/make_seed.py — không sửa tay. */\n"
                   f"globalThis.TX_SEED = {body};\n", encoding="utf-8")
    print(f"{OUT.relative_to(ROOT)}: {len(products)} sản phẩm, {OUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
