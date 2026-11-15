"""Sinh "kết quả chuẩn" (golden) từ lõi Python — bản JS phải cho kết quả GIỐNG HỆT.

Chạy (từ thư mục gốc dự án):
    PYTHONHASHSEED=0 .venv/bin/python web/tools/make_golden.py [--local HSMT.xlsx "Phạm vi.xlsx" products.xlsx]

Ghi vào web/golden/:
    units.json        hàm chuẩn hoá chữ/số trên mọi chuỗi trong corpus
    master_norm.json  bảng chuẩn hoá master (MasterIngredient/Equivalent/ParseStatus/SpecialRule) + thống kê
    cases.json        corpus input: [{id, src, ingredient, strength}]
    parse.json        parse_row(...) cho từng case
    match.json        match_row(...) với master hạt giống, chưa có alias
    alias.json        các cặp alias (từ dòng FOUND) + salt_alias_candidate + kết quả rematch sau khi duyệt hết
Với --local, thêm web/golden/local/ (dữ liệu THẬT của người dùng — không commit):
    cùng các file trên cho 2 file input thật + excel.json (list_sheets/peek/guess_columns/read_rows/read_master)

Corpus = chuỗi ghi lại từ bộ test (test_calls.json, sinh bằng record_plugin.py)
       + 748 dòng master dùng làm input (K, L) + (tuỳ chọn) dòng của các file thật.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sqlite3
import sys
import tempfile
from dataclasses import asdict
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from src.core import alias_store, excel_reader, master_store, tiering  # noqa: E402
from src.core.matcher import MasterIndex, match_row, salt_alias_candidate  # noqa: E402
from src.core.normalize import (  # noqa: E402
    base_key, clean_ws, find_quantities, norm_key, strip_salt, vn_latin_key,
)
from src.core.parser import parse_row  # noqa: E402
from src.core.special_rules import members_of  # noqa: E402
from src.master_importer import read_master  # noqa: E402

TH_MATCH, TH_REVIEW = 0.97, 0.80          # Settings mặc định
SEED = ROOT / "packaging" / "seed" / "toolexcel.db"
OUT = ROOT / "web" / "golden"


def enc(o):
    if isinstance(o, Decimal):
        return format(o.normalize(), "f")
    if isinstance(o, (set, frozenset)):
        return sorted(o)
    raise TypeError(type(o))


def dump(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, default=enc, indent=1), encoding="utf-8")
    print(f"  {path.relative_to(ROOT)}  ({path.stat().st_size // 1024} KB)")


def jsonable(o):
    return json.loads(json.dumps(o, ensure_ascii=False, default=enc))


def fresh_db() -> sqlite3.Connection:
    d = tempfile.mkdtemp(prefix="tx_golden_")
    p = Path(d) / "t.db"
    shutil.copy(SEED, p)
    c = sqlite3.connect(p)
    c.row_factory = sqlite3.Row
    master_store.ensure_fresh(c)
    return c


def qty_json(q):
    return [{k: (v if k != "span" else list(v)) for k, v in x.items()} for x in q]


def units_for(strings, k_strings):
    out = {}
    for s in sorted(strings):
        out[s] = {
            "clean_ws": clean_ws(s), "norm_key": norm_key(s), "vn_latin_key": vn_latin_key(s),
            "base_key": base_key(s), "strip_salt": strip_salt(s), "find_quantities": qty_json(find_quantities(s)),
        }
    members = {s: members_of(s) for s in sorted(k_strings)}
    return jsonable({"strings": out, "members_of": members})


def result_json(res):
    d = asdict(res)
    d.pop("parsed", None)
    d["final_label"] = res.final_label()
    d["to_row"] = res.to_row()
    return d


def run_cases(conn, cases):
    idx = MasterIndex.from_db(conn)
    parsed, matched = [], []
    results = []
    for i, c in enumerate(cases):
        p = parse_row(i, c["source_row"], c["ingredient"], c["strength"])
        parsed.append({"id": c["id"], "tier_classify": tiering.classify(c["ingredient"], c["strength"]),
                       "parsed": asdict(p)})
        r = match_row(p, idx, TH_MATCH, TH_REVIEW)
        results.append(r)
        matched.append({"id": c["id"], "result": result_json(r)})
    return idx, results, jsonable(parsed), jsonable(matched)


def alias_flow(conn, cases, results):
    pairs = []
    for r in results:
        for p in alias_store.alias_pairs_of(r):
            if list(p) not in pairs:
                pairs.append(list(p))
    cand = [{"pair": p, "salt_alias_candidate": salt_alias_candidate(*p)} for p in pairs]
    n_new = alias_store.approve_aliases(conn, [tuple(p) for p in pairs if salt_alias_candidate(*p)])
    after = alias_store.rematch(conn, results, TH_MATCH, TH_REVIEW)
    alias_rows = [dict(r) for r in conn.execute(
        "SELECT VariantNorm, MasterNorm, VariantRaw, MasterRaw, ReasonCode FROM AliasMap ORDER BY VariantNorm, MasterNorm")]
    return jsonable({"pairs": cand, "approved_new": n_new, "alias_rows": alias_rows,
                     "rematch": [{"id": c["id"], "result": result_json(r)} for c, r in zip(cases, after)]})


def master_norm(conn):
    def rows(sql):
        return [dict(r) for r in conn.execute(sql)]
    stats = master_store.refresh_master(conn)
    return jsonable({
        "stats": stats,
        "MasterIngredient": rows("SELECT ProductCode,SeqNo,NameRaw,NameKey,NameLatinKey,NameBaseKey,SaltForm,"
                                 "Amount,Unit,AmountBase,UnitFamily,PerAmount,PerUnit,PerBase,RatioBase,Basis,"
                                 "ParseSource,Warnings,ReviewStatus,ReviewNote,SourceHash "
                                 "FROM MasterIngredient ORDER BY ProductCode, SeqNo"),
        "MasterEquivalent": rows("SELECT ProductCode,SeqNo,EqNo,NameRaw,NameKey,NameBaseKey,Amount,Unit,AmountBase,"
                                 "PerAmount,PerUnit,RatioBase,IsAlternative,RawText "
                                 "FROM MasterEquivalent ORDER BY ProductCode, SeqNo, EqNo"),
        "MasterParseStatus": rows("SELECT ProductCode,Tier,IngredientCount,Status,Reasons,SourceHash,PackAmount,"
                                  "PackUnit,PackRaw FROM MasterParseStatus ORDER BY ProductCode"),
        "MasterSpecialRule": rows("SELECT ProductCode,RuleId,RuleType,Members,SkipStrength,StrengthNote,StrengthRaw,"
                                  "PackAmount,PackUnit,Note FROM MasterSpecialRule ORDER BY ProductCode"),
        "products_hash": master_store.products_hash(conn),
    })


def write_set(dest: Path, conn, cases, k_strings):
    strings = {c["ingredient"] for c in cases} | {c["strength"] for c in cases}
    dump(dest / "cases.json", cases)
    dump(dest / "units.json", units_for(strings, k_strings))
    _idx, results, parsed, matched = run_cases(conn, cases)
    dump(dest / "parse.json", parsed)
    dump(dest / "match.json", matched)
    dump(dest / "alias.json", alias_flow(conn, cases, results))


def excel_golden(paths):
    out = {}
    for p in paths:
        p = Path(p).expanduser()
        e = {"sheets": excel_reader.list_sheets(p), "per_sheet": {}}
        for s in e["sheets"]:
            hdr, rows = excel_reader.peek(p, s, 12)
            e["per_sheet"][s] = {"peek": {"headers": hdr, "rows": rows},
                                 "guess_columns": excel_reader.guess_columns(p, s)}
        out[p.name] = e
    return jsonable(out)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--local", nargs=3, metavar=("HSMT", "PHAMVI", "PRODUCTS"),
                    help="3 file thật: HSMT.xlsx, 'Phạm vi cung cấp (2).xlsx', products.xlsx")
    a = ap.parse_args()

    calls_path = OUT / "test_calls.json"
    if not calls_path.exists():
        sys.exit("Thiếu web/golden/test_calls.json — chạy trước:\n"
                 "  PYTHONPATH=web/tools .venv/bin/python -m pytest -q -p record_plugin")
    calls = json.loads(calls_path.read_text(encoding="utf-8"))

    conn = fresh_db()
    print("master_norm")
    dump(OUT / "master_norm.json", master_norm(conn))

    prods = [dict(r) for r in conn.execute(
        "SELECT ProductCode, ProductName, ActiveIngredient, Strength, SourceRow FROM ProductMaster ORDER BY rowid")]
    k_strings = {p["ActiveIngredient"] for p in prods if p["ActiveIngredient"]}
    cases = [{"id": f"test:{i}", "src": "test", "source_row": i + 1, "ingredient": ing, "strength": st}
             for i, (ing, st) in enumerate(calls)]
    cases += [{"id": f"master:{p['ProductCode']}", "src": "master", "source_row": p["SourceRow"],
               "ingredient": p["ActiveIngredient"] or "", "strength": p["Strength"] or ""} for p in prods]
    print("public set")
    write_set(OUT, conn, cases, k_strings)

    if a.local:
        hsmt, phamvi, products = (Path(x).expanduser() for x in a.local)
        conn = fresh_db()
        specs = [("hsmt", hsmt, "BẢNG PHẠM VI CUNG CẤP, TIẾN ĐỘ ", {"ActiveIngredient": "D", "Strength": "E"}, 6),
                 ("phamvi", phamvi, "BẢNG PHẠM VI CUNG CẤP, TIẾN ĐỘ ", {"ActiveIngredient": "D", "Strength": "F"}, 6)]
        lcases, reads = [], {}
        for tag, path, sheet, cmap, start in specs:
            rows = excel_reader.read_rows(path, sheet, cmap, start)
            reads[tag] = {"file": path.name, "sheet": sheet, "column_map": cmap, "start_row": start, "rows": rows}
            lcases += [{"id": f"{tag}:{r['SourceRow']}", "src": tag, "source_row": r["SourceRow"],
                        "ingredient": r.get("ActiveIngredient") or "", "strength": r.get("Strength") or ""}
                       for r in rows]
        print("local set")
        dest = OUT / "local"
        write_set(dest, conn, lcases, k_strings)
        mrows, mrej, mstats = read_master(products)
        dump(dest / "excel.json", {"inspect": excel_golden([hsmt, phamvi, products]), "read_rows": reads,
                                   "read_master": jsonable({"file": products.name, "rows": mrows,
                                                            "rejects": mrej, "stats": mstats})})


if __name__ == "__main__":
    main()
