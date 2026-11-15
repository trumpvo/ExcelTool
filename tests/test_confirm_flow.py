"""Khớp theo rule đặc thù KHÔNG tự quyết: vào CẦN DUYỆT để người dùng xác nhận."""
from decimal import Decimal

from PySide6.QtCore import Qt

from src.core.matcher import MasterEntry, MasterIndex, SpecialEntry, match_row
from src.core.models import ST_MATCH, ST_REVIEW
from src.core.normalize import norm_key
from src.core.parser import parse_row
from src.core.special_rules import SpecialRule, members_of
from src.ui.table_model import COLUMNS, REVIEW_COL, ResultTableModel

RULE = SpecialRule("SPECIAL_ANY_ONE")


def P(d, e=""):
    return parse_row(0, 1, d, e)


def sp(code, name, k, l=None):
    return SpecialEntry(code, name, k, l, RULE, members_of(k))


def special_idx(*entries):
    return MasterIndex([], {}, list(entries))


ELEVIT = sp("EL1", "Elevit DHA", "Vitamin C, Vitamin E, Acid folic, Sắt fumarat")
BEROCCA = sp("BE1", "Berocca", "Vitamin C, Vitamin B6, Kẽm")


class TestVaoCanDuyet:
    def test_khop_rule_dac_thu_la_REVIEW_khong_phai_MATCH(self):
        r = match_row(P("Vitamin C", "1g"), special_idx(ELEVIT), 0.97, 0.80)
        assert r.status == ST_REVIEW and r.decided_by == "special_rule"
        assert r.matched_code is None                         # chưa có kết luận chính thức
        assert any("user cần XÁC NHẬN" in w for w in r.warnings)

    def test_nhieu_san_pham_cung_khop_thi_nhac_chon_dung_san_pham(self):
        r = match_row(P("Vitamin C", "1g"), special_idx(ELEVIT, BEROCCA), 0.97, 0.80)
        assert any("2 sản phẩm cùng khớp" in w for w in r.warnings)
        assert {c.product_code for c in r.candidates if c.score == 1.0} == {"EL1", "BE1"}

    def test_khop_chac_chan_van_la_MATCH_va_khong_bi_rule_dac_thu_lan_at(self):
        p = P("Spiramycin + Metronidazol", "750,000 IU + 125mg")
        real = MasterEntry("REAL", "Glogyl", "Spiramycin + Metronidazol", "…", p,
                           [norm_key(i.name) for i in p.ingredients])
        glonacin = sp("GLO", "Glonacin", "Spiramycin")
        r = match_row(P("Spiramycin + Metronidazol", "750,000 IU + 125mg"),
                      MasterIndex([real], {}, [glonacin]), 0.97, 0.80)
        assert r.status == ST_MATCH and r.matched_code == "REAL" and r.decided_by == "exact"
        assert r.candidates[0].product_code == "REAL"           # đứng trước dù cùng điểm 1.0
        assert any(c.product_code == "GLO" for c in r.candidates)   # vẫn còn trong danh sách ứng viên


class TestKetQuaSauXacNhan:
    def row(self):
        return match_row(P("Vitamin C", "1g"), special_idx(ELEVIT), 0.97, 0.80)

    def test_nhan_ket_qua_cuoi(self):
        r = self.row()
        assert r.final_label() == "CHỜ XÁC NHẬN"
        r.review_decision = "ACCEPT"
        assert r.final_label() == "ĐÃ XÁC NHẬN"
        r.review_decision = "REJECT"
        assert r.final_label() == "ĐÃ LOẠI"
        r.review_decision = "DEFER"
        assert r.final_label() == "ĐỂ SAU"

    def test_dong_MATCH_giu_nguyen_ket_qua_cuoi(self):
        p = P("Ticagrelor", "90mg")
        e = MasterEntry("T", "Brilinta", "Ticagrelor", "90mg", p, [norm_key(i.name) for i in p.ingredients])
        r = match_row(P("Ticagrelor", "90mg"), MasterIndex([e]), 0.97, 0.80)
        assert r.status == ST_MATCH and r.final_label() == "MATCH"

    def test_dong_hien_ma_ung_vien_tot_nhat_va_danh_sach_ung_vien(self):
        row = self.row().to_row()
        assert row["matched_code"] == "EL1"                     # để người dùng biết đang xác nhận cái nào
        assert "[EL1] Elevit DHA" in row["candidates"]
        assert row["final"] == "CHỜ XÁC NHẬN"


class TestBangKetQua:
    """Mô hình bảng giao diện (không cần QApplication)."""

    def test_chon_ACCEPT_cap_nhat_ket_qua_cuoi_va_mau(self):
        m = ResultTableModel([match_row(P("Vitamin C", "1g"), special_idx(ELEVIT), 0.97, 0.80)])
        keys = [k for k, _l, _w in COLUMNS]
        fcol = keys.index("final")
        assert m.data(m.index(0, fcol)) == "Chờ xác nhận"        # nhãn hiển thị tiếng Việt gọn
        assert m.flags(m.index(0, REVIEW_COL)) & Qt.ItemIsEditable      # dòng CẦN DUYỆT sửa được
        assert m.setData(m.index(0, REVIEW_COL), "ACCEPT", Qt.EditRole)
        assert m.data(m.index(0, fcol)) == "Đã xác nhận"
        assert m.data(m.index(0, 0), Qt.BackgroundRole).color().green() > 220    # tô xanh khi đã xác nhận
        m.setData(m.index(0, REVIEW_COL), "REJECT", Qt.EditRole)
        assert m.data(m.index(0, fcol)) == "Đã loại"

    def test_ket_qua_cuoi_goc_cho_export_giu_nguyen(self):
        m = ResultTableModel([match_row(P("Vitamin C", "1g"), special_idx(ELEVIT), 0.97, 0.80)])
        assert m.result_at(0).to_row()["final"] == "CHỜ XÁC NHẬN"

    def test_cot_duyet_la_cot_sua_duoc(self):
        assert COLUMNS[REVIEW_COL][0] == "review"
