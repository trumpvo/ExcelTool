"""Tự kiểm bản cài: `ToolExcel --selftest`. Chạy trên thư mục dữ liệu TẠM, không đụng dữ liệu thật.

Kiểm: schema + special_rules.json nạp được · import + chuẩn hoá master · so khớp ra MATCH và
cảnh báo kiểm tay · các tab giao diện dựng được (Qt offscreen, không mở cửa sổ).
Thoát 0 = tốt, khác 0 = lỗi (in rõ bước hỏng).
"""
import os
import sys
import tempfile
from pathlib import Path


def run() -> int:
    tmp = tempfile.mkdtemp(prefix="toolexcel_selftest_")
    log_path = Path(tempfile.gettempdir()) / "toolexcel_selftest.log"     # bản Windows không có console
    log_path.write_text("", encoding="utf-8")

    def out(msg: str) -> None:
        try:
            print(msg, flush=True)
        except Exception:                                  # noqa: BLE001  (stdout = None khi windowed)
            pass
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(msg + "\n")

    os.environ["TOOLEXCEL_HOME"] = tmp                  # PHẢI đặt trước khi import src.config
    os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
    steps = []

    def ok(name):
        steps.append(name)
        out(f"  [OK] {name}")

    try:
        from src import config
        assert str(config.USER_DIR) == tmp, f"USER_DIR={config.USER_DIR}"
        assert config.SCHEMA_PATH.exists(), f"thiếu schema.sql: {config.SCHEMA_PATH}"
        ok(f"đường dẫn (frozen={config.FROZEN}), schema.sql có mặt")

        from src.core.special_rules import RULES_PATH, load_rules
        assert RULES_PATH.exists(), f"thiếu special_rules.json: {RULES_PATH}"
        load_rules()
        ok("special_rules.json nạp được")

        import openpyxl
        xlsx = Path(tmp) / "master.xlsx"
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Products"
        for _ in range(3):
            ws.append([None])
        ws.append([None, None, "P1", "Cravit Tab 750mg", None, None, None, None, None, None,
                   "Levofloxacin", "750mg"])
        ws.append([None, None, "P2", "Cravit IV 750mg/150ml", None, None, None, None, None, None,
                   "Levofloxacin", "750mg/150ml"])
        wb.save(xlsx)

        from src.db import connect, init_schema
        from src.core.master_store import import_and_normalize
        conn = connect()
        init_schema(conn)
        n0 = conn.execute("SELECT COUNT(*) FROM ProductMaster").fetchone()[0]
        if config.FROZEN:
            assert config.SEED_DB_PATH.exists(), f"bản cài thiếu DB đóng sẵn: {config.SEED_DB_PATH}"
            assert n0 >= 700, f"DB đóng sẵn không được chép sang thư mục dữ liệu (ProductMaster={n0})"
            ok(f"DB master đóng sẵn đã được chép ({n0} sản phẩm)")
        import_and_normalize(conn, xlsx, "Products", 4)
        n = conn.execute("SELECT COUNT(*) FROM MasterIngredient").fetchone()[0]
        assert n == 2, f"MasterIngredient={n}"
        ok("import + chuẩn hoá master")

        from src.core.matcher import MasterIndex, match_row
        from src.core.parser import parse_row
        idx = MasterIndex.from_db(conn)
        r = match_row(parse_row(1, 1, "Levofloxacin", "750mg"), idx, 0.97, 0.8)
        assert r.status == "MATCH" and r.matched_code == "P1", (r.status, r.matched_code)
        r = match_row(parse_row(2, 2, "Levofloxacin", "750mg/150ml"), idx, 0.97, 0.8)
        assert r.status == "MATCH" and r.matched_code == "P2", (r.status, r.matched_code)
        ok("so khớp MATCH đúng sản phẩm")

        import keyring
        be = keyring.get_keyring()
        assert "fail" not in type(be).__module__, f"keyring không có backend: {type(be)}"
        ok(f"keyring có backend: {type(be).__module__}")

        import anthropic
        anthropic.Anthropic(api_key="sk-selftest")        # chỉ dựng client, không gọi mạng
        ok("thư viện anthropic có trong bản cài")

        # CHƯA có API key: chạy trọn pipeline vẫn phải được (AI tự tắt, kết quả do rule)
        from src.core.pipeline import run_compare
        from src.core.settings import Settings
        os.environ.pop("ANTHROPIC_API_KEY", None)
        st = Settings()
        st.resolve_api_key = lambda: None                 # bỏ qua cả Keychain của máy đang chạy
        inp = Path(tmp) / "in.xlsx"
        wb2 = openpyxl.Workbook()
        w2 = wb2.active
        w2.title = "S"
        w2.append(["Hoạt chất", "Hàm lượng"])
        for a_, b_ in (("Levofloxacin", "750mg"), ("Chất lạ", "5mg"), ("Levofloxacin", "750mg/150ml")):
            w2.append([a_, b_])
        wb2.save(inp)
        oc = run_compare(conn, st, inp, "S", {"ActiveIngredient": "A", "Strength": "B"}, 2)
        assert len(oc.results) == 3 and (oc.ai_stats or {}).get("calls", 0) == 0, (len(oc.results), oc.ai_stats)
        ok("chạy trọn pipeline khi CHƯA có API key (AI tắt)")

        from PySide6.QtWidgets import QApplication
        from src.ui.main_window import MainWindow
        app = QApplication.instance() or QApplication([])
        w = MainWindow()
        assert w.centralWidget() is not None
        ok("giao diện dựng được (offscreen)")
    except Exception as e:                                # noqa: BLE001
        import traceback
        out(traceback.format_exc())
        out(f"SELFTEST THẤT BẠI sau {len(steps)} bước: {e}")
        return 1
    out(f"SELFTEST OK ({len(steps)} bước) — dữ liệu tạm: {tmp} — log: {log_path}")
    return 0
