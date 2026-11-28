"""Quyết định 2026-11-15: hàm lượng ngoài ngoặc là hàm lượng; vaccine giữ 'tuýp'; tổng vs nồng độ -> MATCH + cảnh báo."""
import sqlite3
from decimal import Decimal

from src.core.master_normalizer import normalize_master
from src.core.matcher import MasterEntry, MasterIndex, match_row
from src.core.normalize import norm_key
from src.core.parser import parse_row
from src.db import init_schema


def P(d, e=""):
    return parse_row(0, 1, d, e)


def idx_of(*pairs):
    es = []
    for code, d, e in pairs:
        p = P(d, e)
        es.append(MasterEntry(code, code, d, e, p, [norm_key(i.name) for i in p.ingredients]))
    return MasterIndex(es)


KIEM_TAY = "CẦN KIỂM TAY"


class TestLixianaLayHamLuongNgoaiNgoac:
    def test_lay_so_ngoai_ngoac(self):
        i = P("Edoxaban tosilate (dưới dạng edoxaban 15mg) 20,205mg",
              "Edoxaban tosilate (dưới dạng edoxaban 15mg) 20,205mg").ingredients[0]
        assert (i.name, i.amount, i.unit) == ("Edoxaban tosilate", Decimal("20.205"), "mg")


class TestPrevenarGiuTuyp:
    RAW = ("Huyết thanh tuýp 1 polysaccharid phế cầu khuẩn 2,2mcg; "
           "Huyết thanh tuýp 6B polysaccharid phế cầu khuẩn 4,4mcg; "
           "Huyết thanh tuýp 14 polysaccharid phế cầu khuẩn 2,2mcg ; "
           "Cộng với Protein vận chuyển CRM197 32mcg")

    def test_ten_giu_tuyp_va_bo_cong_voi(self):
        names = [i.name for i in P(self.RAW).ingredients]
        assert names == ["Huyết thanh tuýp 1 polysaccharid phế cầu khuẩn",
                         "Huyết thanh tuýp 6B polysaccharid phế cầu khuẩn",
                         "Huyết thanh tuýp 14 polysaccharid phế cầu khuẩn",
                         "Protein vận chuyển CRM197"]

    def test_tuyp_khong_con_bi_co_ten_lan_so(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        init_schema(conn)
        conn.execute("INSERT INTO ImportLog VALUES (1,'t','p','h','s',4,'{}',1,1,0,NULL)")
        conn.execute("INSERT INTO ProductMaster VALUES ('V','Prevenar',?,?,4,1)", (self.RAW, self.RAW))
        normalize_master(conn)
        assert conn.execute("SELECT COUNT(*) FROM MasterIngredient WHERE ReviewStatus='PENDING'").fetchone()[0] == 0

    def test_tuyp_dong_goi_van_bi_bo(self):
        # 'tuýp' không đi kèm số hiệu serotype vẫn là từ đóng gói
        assert P("Lidocain tuýp 125mg").ingredients[0].name == "Lidocain"


class TestTongVsNongDo:
    def master(self):
        return idx_of(("PH", "Trastuzumab", "600mg/15ml"))

    # Luật 2026-11-28 thay 2026-11-15: khớp nhưng CẦN KIỂM TAY -> CẦN DUYỆT (không tự MATCH), cảnh báo giữ nguyên
    def test_input_tong_master_nong_do_vao_can_duyet_kem_canh_bao(self):
        r = match_row(P("Trastuzumab", "600mg"), self.master(), 0.97, 0.8)
        assert r.status == "REVIEW" and r.candidates[0].score == 1.0
        assert any(KIEM_TAY in w for w in r.warnings)

    def test_input_nong_do_master_tong_vao_can_duyet_kem_canh_bao(self):
        r = match_row(P("Trastuzumab", "600mg/15ml"), idx_of(("X", "Trastuzumab", "600mg")), 0.97, 0.8)
        assert r.status == "REVIEW" and r.candidates[0].product_code == "X"
        assert any(KIEM_TAY in w for w in r.warnings)

    def test_tu_so_khac_thi_khong_khop(self):
        r = match_row(P("Trastuzumab", "300mg"), self.master(), 0.97, 0.8)
        assert r.status != "MATCH" and not any(KIEM_TAY in w for w in r.warnings)

    def test_mau_so_la_1ml_van_khong_khop(self):
        # '20mg/ml' là nồng độ thật, không suy ra thành tổng 20mg
        r = match_row(P("Lidocain", "20mg"), idx_of(("L", "Lidocain", "20mg/ml")), 0.97, 0.8)
        assert r.status != "MATCH"

    def test_khop_thuong_khong_co_canh_bao(self):
        r = match_row(P("Trastuzumab", "600mg/15ml"), self.master(), 0.97, 0.8)
        assert r.status == "MATCH" and not any(KIEM_TAY in w for w in r.warnings)


class TestKhopChinhXacLuonTruocKhopNoi:
    def test_vien_khong_bi_tui_truyen_lan_at(self):
        # cùng tên + cùng tử số 750mg; viên khớp CHÍNH XÁC, túi truyền chỉ khớp nới
        idx = idx_of(("IV", "Levofloxacin", "750mg/150ml"), ("TAB", "Levofloxacin", "750mg"))
        for order in (idx, idx_of(("TAB", "Levofloxacin", "750mg"), ("IV", "Levofloxacin", "750mg/150ml"))):
            r = match_row(P("Levofloxacin", "750mg"), order, 0.97, 0.8)
            assert r.status == "MATCH" and r.matched_code == "TAB"
            assert not any(KIEM_TAY in w for w in r.warnings)

    def test_input_truyen_khop_tui_truyen_truoc(self):
        r = match_row(P("Levofloxacin", "750mg/150ml"),
                      idx_of(("TAB", "Levofloxacin", "750mg"), ("IV", "Levofloxacin", "750mg/150ml")), 0.97, 0.8)
        assert r.matched_code == "IV" and not any(KIEM_TAY in w for w in r.warnings)
