"""Kết quả THAM CHIẾU của bản Python cho test tầng app (web/tests/app_*.test.cjs).

    .venv/bin/python web/tools/app_pyref.py <lệnh.json>      -> in JSON ra stdout

Lệnh (JSON):
  {"op": "excel",   "file": "...xlsx", "reads": [{sheet, column_map, start_row}],
                    "masters": [{sheet, start_row, column_map}]}
  {"op": "compare", "file": "...xlsx", "sheet": "...", "column_map": {...}, "start_row": 2,
                    "export_plain": "out.xlsx"?, "export_template": {"template": "...", "out": "..."}?}
  {"op": "search",  "queries": [["hoạt chất", "hàm lượng"], ...]}
  {"op": "import",  "file": "...xlsx", "sheet"?, "start_row"?, "column_map"?}

Chỉ ĐỌC mã Python trong src/ (không sửa gì). Master dùng bản sao tạm của packaging/seed/toolexcel.db.
"""
from __future__ import annotations

import json
import re
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

SEED = ROOT / "packaging" / "seed" / "toolexcel.db"


def _err(e: BaseException) -> dict:
    return {"error": f"{type(e).__name__}: {e}"}


def op_excel(cmd: dict) -> dict:
    from src.core import excel_reader
    from src.master_importer import read_master
    p = Path(cmd["file"])
    out: dict = {"sheets": excel_reader.list_sheets(p), "per_sheet": {}, "reads": [], "masters": []}
    for s in out["sheets"]:
        try:
            hdr, rows = excel_reader.peek(p, s, 12)
            out["per_sheet"][s] = {"peek": {"headers": hdr, "rows": rows},
                                   "guess_columns": excel_reader.guess_columns(p, s)}
        except Exception as e:                       # noqa: BLE001
            out["per_sheet"][s] = _err(e)
    for r in cmd.get("reads", []):
        try:
            out["reads"].append(excel_reader.read_rows(p, r["sheet"], r["column_map"], r["start_row"]))
        except Exception as e:                       # noqa: BLE001
            out["reads"].append(_err(e))
    for m in cmd.get("masters", []):
        try:
            rows, rejects, stats = read_master(p, m.get("sheet", "Products"), m.get("start_row", 4),
                                               m.get("column_map"))
            out["masters"].append({"rows": rows, "rejects": rejects, "stats": stats})
        except Exception as e:                       # noqa: BLE001
            out["masters"].append(_err(e))
    return out


def _seed_conn(tmp: Path) -> sqlite3.Connection:
    from src.core import master_store
    from src.db import connect, init_schema
    db = tmp / "t.db"
    shutil.copy(SEED, db)
    conn = connect(db)
    init_schema(conn)
    master_store.ensure_fresh(conn)
    return conn


def op_compare(cmd: dict) -> dict:
    from src.core.pipeline import run_compare
    from src.core.settings import Settings
    with tempfile.TemporaryDirectory() as td:
        conn = _seed_conn(Path(td))
        s = Settings()
        s.ai_enabled = False
        phases = []

        def cb(ph, d, t):
            phases.append([ph, d, t])
            return True
        out = run_compare(conn, s, Path(cmd["file"]), cmd["sheet"], cmd["column_map"], cmd["start_row"],
                          progress=cb, persist=False)
        conn.close()
    from src.core import exporter
    if cmd.get("export_plain"):
        exporter.export_plain(out.results, Path(cmd["export_plain"]))
    if cmd.get("export_template"):
        exporter.export_with_template(out.results, Path(cmd["export_template"]["template"]),
                                      Path(cmd["export_template"]["out"]))
    return {"counts": out.counts(), "phases": phases,
            "rows": [dict(r.to_row(), final_label=r.final_label()) for r in out.results]}


def op_search(cmd: dict) -> dict:
    src = (ROOT / "src" / "ui" / "tab_master.py").read_text(encoding="utf-8")
    sql = re.search(r'_SQL = """(.*?)""" % MAX_ROWS', src, re.S).group(1)
    max_rows = int(re.search(r"^MAX_ROWS = (\d+)", src, re.M).group(1))
    sql = sql.replace("\\\\", "\\") % max_rows
    ns: dict = {}
    exec(re.search(r"(def like_pattern\(.*?\n)\n\n", src, re.S).group(1), ns)     # chỉ hàm thuần, không Qt
    like_pattern = ns["like_pattern"]
    out = []
    with tempfile.TemporaryDirectory() as td:
        conn = _seed_conn(Path(td))
        health = {r["Status"]: r["c"] for r in conn.execute(
            "SELECT Status, COUNT(*) c FROM MasterParseStatus GROUP BY Status")}
        health["special"] = conn.execute("SELECT COUNT(DISTINCT ProductCode) FROM MasterSpecialRule").fetchone()[0]
        for a, b in cmd["queries"]:
            rows = conn.execute(sql, (like_pattern(a), like_pattern(b))).fetchall()
            out.append([{k: r[k] for k in r.keys()} for r in rows])
        conn.close()
    return {"health": health, "results": out}


def op_import(cmd: dict) -> dict:
    """Nạp master vào bản sao DB hạt giống (import_and_normalize) -> thứ tự ProductMaster + số liệu."""
    from src.core import master_store
    with tempfile.TemporaryDirectory() as td:
        conn = _seed_conn(Path(td))
        try:
            res = master_store.import_and_normalize(conn, Path(cmd["file"]), cmd.get("sheet", "Products"),
                                                    cmd.get("start_row", 4), cmd.get("column_map"))
        except Exception as e:                       # noqa: BLE001
            conn.close()
            return _err(e)
        products = [dict(r) for r in conn.execute(
            "SELECT ProductCode, ProductName, ActiveIngredient, Strength, SourceRow FROM ProductMaster")]
        conn.close()
    res.pop("import_id", None)
    return {"result": res, "products": products}


def main() -> None:
    cmd = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    res = {"excel": op_excel, "compare": op_compare, "search": op_search, "import": op_import}[cmd["op"]](cmd)
    sys.stdout.write(json.dumps(res, ensure_ascii=False, default=str))


if __name__ == "__main__":
    main()
