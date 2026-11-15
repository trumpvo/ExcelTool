"""Cổng tier D: kiểm tra SAU khi bóc thay vì đoán TRƯỚC."""
from decimal import Decimal

from src.core.matcher import MasterEntry, MasterIndex, match_row
from src.core.normalize import norm_key
from src.core.parser import W_FREEFORM_ACCEPTED, parse_row


def P(d, e):
    return parse_row(0, 1, d, e)


class TestNhanKhiBocDuocDungVaTinCay:
    def test_emla_tien_to_o_cot_ham_luong(self):
        r = P("Lidocain; Prilocain", "Mỗi tuýp 5g kem chứa: Lidocain 125mg; Prilocain 125mg")
        assert [(i.name, i.amount) for i in r.ingredients] == [
            ("Lidocain", Decimal("125")), ("Prilocain", Decimal("125"))]
        assert W_FREEFORM_ACCEPTED in r.warnings
        assert r.raw_strength.startswith("Mỗi tuýp")        # nguyên văn được giữ

    def test_symbicort(self):
        r = P("Budesonid, Formoterol fumarate dihydrate",
              "Mỗi liều phóng thích chứa: Budesonid 160mcg; Formoterol fumarate dihydrate 4,5mcg; 120 liều")
        assert [i.amount for i in r.ingredients] == [Decimal("160"), Decimal("4.5")]

    def test_to_hop_nhieu_mon_quy_doi_khong_con_bi_chan_nham(self):
        # trước đây >4 cụm số (kể cả mốc quy đổi) bị coi là 'mô tả tự do'
        r = P("Perindopril arginine 10mg (tương đương 6,79mg perindopril); Indapamide", "10mg; 2.5mg")
        assert [i.name for i in r.ingredients] == ["Perindopril arginine", "Indapamide"]
        assert W_FREEFORM_ACCEPTED in r.warnings or r.tier != "D"


class TestMoTaThatVanBiChan:
    def test_vac_xin_van_cho(self):
        t = "Một liều (0,5ml) chứa: Giải độc tố bạch hầu ≥ 2 IU; Giải độc tố uốn ván ≥ 20 IU; Kháng nguyên ho gà 8 mcg"
        r = P(t, t)
        assert r.ingredients == [] and r.parse_source == "pending_ai"

    def test_dinh_duong_van_cho(self):
        t = "Tiêu chí kỹ thuật cơ bản: Tính trên 100ml - Năng lượng: 200kcal - Chất đạm: 10g - Chất béo: 7g"
        r = P(t, "Chai 200ml")
        assert r.ingredients == [] and r.parse_source == "pending_ai"

    def test_ten_chua_tu_mo_ta_khong_duoc_nhan(self):
        r = P("Mỗi liều xịt chứa: Salmeterol", "Mỗi liều xịt chứa: Salmeterol 25mcg")
        assert not any("chứa" in i.name.lower() for i in r.ingredients)


class TestInputCungDuocHuong:
    def test_input_va_master_cung_di_qua_mot_cong(self):
        m = P("Lidocain; Prilocain", "Mỗi tuýp 5g kem chứa: Lidocain 125mg; Prilocain 125mg")
        idx = MasterIndex([MasterEntry("E", "Emla", "Lidocain; Prilocain", "…", m,
                                       [norm_key(i.name) for i in m.ingredients])])
        r = match_row(P("Lidocain + Prilocain", "125mg; 125mg"), idx, 0.97, 0.80)
        assert r.status == "MATCH"
