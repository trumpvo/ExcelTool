"""Master chuẩn hoá là nguồn sự thật: tự cập nhật, sửa tay có hiệu lực, FOUND_NAME, AliasMap, RunCandidate."""
import json
import sqlite3

import pytest

from src.core import alias_store, master_store
from src.core.matcher import MasterIndex, match_row
from src.core.models import MatchResult, ST_FOUND, ST_MATCH, ST_NO_MATCH
from src.core.parser import parse_row
from src.db import init_schema

ROWS = [
    ("M1", "Glucophage 1000", "Metformin hydrochloride", "1000mg"),
    ("M2", "Glucophage 500", "Metformin hydrochloride", "500mg"),
    ("A1", "Amlodipin 5", "Amlodipine", "5mg"),
    ("C1", "Combo", "Sitagliptin + Metformin hydrochloride", "50mg + 1000mg"),
]


def make_db(rows=ROWS):
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    init_schema(conn)
    conn.execute("INSERT INTO ImportLog VALUES (1,'t','p','h','s',4,'{}',9,9,0,NULL)")
    conn.executemany("INSERT INTO ProductMaster VALUES (?,?,?,?,?,1)",
                     [(c, n, k, l, 4 + i) for i, (c, n, k, l) in enumerate(rows)])
    return conn


def run(conn, d, e):
    return match_row(parse_row(0, 1, d, e), MasterIndex.from_db(conn), 0.9, 0.6)


class TestTuCapNhat:
    def test_lan_dau_tu_chuan_hoa(self):
        conn = make_db()
        assert master_store.stale_reasons(conn) == ["chưa từng chuẩn hoá"]
        st = master_store.ensure_fresh(conn)
        assert st and st["reasons"] == ["chưa từng chuẩn hoá"]
        assert master_store.stale_reasons(conn) == []
        assert master_store.ensure_fresh(conn) is None          # không làm lại khi chưa có gì đổi

    def test_them_dong_vao_master_tu_cap_nhat(self):
        conn = make_db()
        assert run(conn, "Amlodipin", "10mg").status == ST_FOUND   # chưa có bản 10mg
        conn.execute("INSERT INTO ProductMaster VALUES ('A2','Amlodipin 10','Amlodipine','10mg',99,1)")
        conn.commit()
        assert "ProductMaster thay đổi" in master_store.stale_reasons(conn)
        r = run(conn, "Amlodipin", "10mg")                         # from_db tự chuẩn hoá lại
        assert r.status == ST_MATCH and r.matched_code == "A2"

    def test_sua_xoa_dong_cung_tu_cap_nhat(self):
        conn = make_db()
        run(conn, "Amlodipin", "5mg")
        for table in ("MasterSpecialRule", "MasterEquivalent", "MasterIngredient", "MasterParseStatus"):
            conn.execute(f"DELETE FROM {table} WHERE ProductCode='A1'")      # như import_master khi dòng biến mất
        conn.execute("DELETE FROM ProductMaster WHERE ProductCode='A1'")
        conn.commit()
        assert run(conn, "Amlodipin", "5mg").status == ST_NO_MATCH

    def test_doi_phien_ban_parser_bat_chuan_hoa_lai(self, monkeypatch):
        conn = make_db()
        master_store.ensure_fresh(conn)
        monkeypatch.setattr(master_store, "PARSER_VERSION", "doi")
        assert master_store.stale_reasons(conn) == ["đổi phiên bản parser"]

    def test_doi_special_rules_json_bat_chuan_hoa_lai(self, monkeypatch):
        conn = make_db()
        master_store.ensure_fresh(conn)
        monkeypatch.setattr(master_store, "rules_hash", lambda: "khac")
        assert master_store.stale_reasons(conn) == ["special_rules.json thay đổi"]


class TestSuaTayCoHieuLuc:
    def test_dong_da_duyet_duoc_matcher_dung_va_khong_bi_ghi_de(self):
        conn = make_db()
        assert run(conn, "Amlodipin", "20mg").status == ST_FOUND
        # người duyệt sửa hàm lượng master A1 từ 5mg -> 20mg
        with conn:
            conn.execute("UPDATE MasterIngredient SET Amount='20', ReviewStatus='FIXED', "
                         "ReviewedAt='2026-11-14T00:00:00' WHERE ProductCode='A1'")
        assert run(conn, "Amlodipin", "20mg").status == ST_MATCH       # bản sửa được dùng
        master_store.refresh_master(conn)                              # chuẩn hoá lại: bản sửa vẫn còn
        assert run(conn, "Amlodipin", "20mg").status == ST_MATCH


class TestTuongDuongDuongThamChieu:
    def test_from_db_giong_from_products(self):
        conn = make_db()
        new, old = MasterIndex.from_db(conn), MasterIndex.from_products(conn)
        for d, e in [("Metformin", "1000mg"), ("Amlodipin", "5mg"), ("Sitagliptin + Metformin", "50mg + 1000mg"),
                     ("Amlodipin", "10mg")]:
            p = parse_row(0, 1, d, e)
            a, b = match_row(p, new, 0.9, 0.6), match_row(p, old, 0.9, 0.6)
            assert (a.status, a.matched_code) == (b.status, b.matched_code)
            assert [(c.product_code, round(c.score, 3)) for c in a.candidates] == \
                   [(c.product_code, round(c.score, 3)) for c in b.candidates]


class TestTimThayTen:
    def test_chi_lech_muoi_ham_luong_khop(self):
        r = run(make_db(), "Metformin", "1000mg")
        assert r.status == ST_FOUND
        assert r.candidates[0].found_kind == "SALT_ONLY" and r.candidates[0].product_code == "M1"
        assert "chỉ khác dạng muối" in r.warnings[0] and "×1" in r.warnings[0]

    def test_ten_khop_ham_luong_khac(self):
        r = run(make_db(), "Amlodipin", "10mg")
        assert r.status == ST_FOUND and r.candidates[0].found_kind == "STRENGTH_DIFF"
        assert r.final_label() == "TÌM THẤY TÊN – CẦN ĐÁNH GIÁ"

    def test_khac_so_thanh_phan_hoac_khong_co_ten_van_no_match(self):
        conn = make_db()
        assert run(conn, "Paracetamol", "500mg").status == ST_NO_MATCH      # không có tên trong master
        # Sitagliptin đơn chất: master chỉ có tổ hợp -> khác số thành phần, KHÔNG phải 'tìm thấy tên'
        assert run(conn, "Sitagliptin", "50mg").status == ST_NO_MATCH

    def test_ten_sai_hoan_toan_khong_bi_gom_vao_found(self):
        assert run(make_db(), "Acetaminophen", "500mg").status == ST_NO_MATCH


class TestDuyetAlias:
    def test_duyet_mot_lan_ap_cho_lan_sau(self):
        conn = make_db()
        r = run(conn, "Metformin", "1000mg")
        pairs = alias_store.alias_pairs_of(r)
        assert pairs == [("Metformin", "Metformin hydrochloride")]
        assert alias_store.approve_aliases(conn, pairs) == 1
        assert alias_store.approve_aliases(conn, pairs) == 0                 # duyệt lại không nhân đôi
        again = run(conn, "Metformin", "1000mg")
        assert again.status == ST_MATCH and again.matched_code == "M1"
        # hàm lượng khác vẫn không được cho qua chỉ vì đã duyệt alias tên
        assert run(conn, "Metformin", "850mg").status == ST_FOUND

    def test_rematch_giu_quyet_dinh_nguoi_duyet(self):
        conn = make_db()
        r = run(conn, "Metformin", "1000mg")
        r.review_decision = "DEFER"
        alias_store.approve_aliases(conn, alias_store.alias_pairs_of(r))
        out = alias_store.rematch(conn, [r], 0.9, 0.6)
        assert out[0].status == ST_MATCH and out[0].review_decision == "DEFER"

    def test_khong_nhan_cap_khong_phai_dang_muoi(self):
        conn = make_db()
        with pytest.raises(ValueError):
            alias_store.approve_alias(conn, "Paracetamol", "Acetaminophen")
        assert conn.execute("SELECT COUNT(*) FROM AliasMap").fetchone()[0] == 0


class TestLuuUngVien:
    def test_run_candidate_duoc_ghi(self):
        from pathlib import Path
        from src.core.pipeline import _persist
        from src.core.settings import Settings
        conn = make_db()
        res = run(conn, "Metformin", "1000mg")
        res.source_row = 7
        # _persist đọc sha của file nguồn -> dùng chính file test
        run_id = _persist(conn, Settings(), Path(__file__), "S", {"ActiveIngredient": "D"}, 6, [res])
        rows = conn.execute("SELECT * FROM RunCandidate WHERE RunId=?", (run_id,)).fetchall()
        assert [(r["SourceRow"], r["Rank"], r["ProductCode"], r["FoundKind"]) for r in rows][0] == (7, 1, "M1", "SALT_ONLY")
        notes = json.loads(conn.execute("SELECT Notes FROM RunLog WHERE RunId=?", (run_id,)).fetchone()[0])
        assert notes["status_counts"]["FOUND_NAME"] == 1


class TestNapLaiFile:
    """Đường import THẬT: nạp file -> chuẩn hoá -> nạp lại file đã sửa. Trước đây nạp lại sẽ vỡ khoá ngoại."""

    def _xlsx(self, tmp_path, rows):
        import openpyxl
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Products"
        for _ in range(3):
            ws.append([None] * 12)
        for code, name, k, l in rows:
            ws.append([None, None, code, name] + [None] * 6 + [k, l])
        p = tmp_path / "master.xlsx"
        wb.save(p)
        return p

    def test_nap_lai_them_sua_xoa_giu_cong_duyet(self, tmp_path):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        init_schema(conn)
        base = [("M1", "G1000", "Metformin hydrochloride", "1000mg"), ("A1", "Aml", "Amlodipine", "5mg"),
                ("X1", "Se xoa", "Cefaclor", "500mg")]
        r1 = master_store.import_and_normalize(conn, self._xlsx(tmp_path, base), "Products", 4)
        assert r1["inserted"] == 3 and r1["normalize"]["products"] == 3
        with conn:   # người duyệt chốt A1
            conn.execute("UPDATE MasterIngredient SET ReviewStatus='FIXED', ReviewedAt='x', Amount='7' "
                         "WHERE ProductCode='A1'")
        # file mới: sửa M1 (đổi hàm lượng), xoá X1, thêm N1; A1 giữ nguyên chuỗi gốc
        new = [("M1", "G1000", "Metformin hydrochloride", "850mg"), ("A1", "Aml", "Amlodipine", "5mg"),
               ("N1", "Moi", "Ticagrelor", "90mg")]
        r2 = master_store.import_and_normalize(conn, self._xlsx(tmp_path, new), "Products", 4)
        assert r2["inserted"] == 3
        codes = {r[0] for r in conn.execute("SELECT ProductCode FROM ProductMaster")}
        assert codes == {"M1", "A1", "N1"}
        assert conn.execute("SELECT COUNT(*) FROM MasterIngredient WHERE ProductCode='X1'").fetchone()[0] == 0
        assert conn.execute("SELECT Amount FROM MasterIngredient WHERE ProductCode='M1'").fetchone()[0] == "850"
        assert conn.execute("SELECT Amount FROM MasterIngredient WHERE ProductCode='A1'").fetchone()[0] == "7"  # bản duyệt còn
        assert master_store.stale_reasons(conn) == []
        assert run(conn, "Ticagrelor", "90mg").status == ST_MATCH
