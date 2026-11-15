"""Test parser trên ca thật."""
from decimal import Decimal

from src.core.models import TIER_FREEFORM, TIER_SALT, TIER_SIMPLE
from src.core.parser import parse_row, split_components


def P(ing, st=""):
    return parse_row(0, 1, ing, st)


class TestTier:
    def test_don_gian(self):
        assert P("Ticagrelor", "90mg").tier == TIER_SIMPLE

    def test_co_muoi(self):
        assert P("Rosuvastatin (dưới dạng Rosuvastatin calci)", "10mg").tier == TIER_SALT

    def test_tu_do(self):
        # heuristic phân tier vẫn xếp đây là mô tả tự do...
        from src.core.tiering import classify
        assert classify("Mỗi 2ml dung dịch chứa: Rotavirus G1 >=2,2 triệu IU", "2ml") == TIER_FREEFORM

    def test_tu_do_nhieu_khang_nguyen_van_cho(self):
        # ...nhưng cổng giờ là KIỂM TRA SAU KHI BÓC: ca nhiều kháng nguyên, tên có '≥' không qua được
        t = "Mỗi liều chứa: Giải độc tố bạch hầu ≥ 2 IU; Giải độc tố uốn ván ≥ 20 IU; Kháng nguyên ho gà 8 mcg"
        r = P(t, t)
        assert r.tier == TIER_FREEFORM and r.parse_source == "pending_ai"


class TestSplit:
    def test_bao_ve_dau_thap_phan(self):
        # '4,5mcg' KHÔNG được tách thành '4' và '5mcg'
        parts, _ = split_components("Budesonid 160mcg; Formoterol 4,5mcg")
        assert len(parts) == 2
        assert "4,5mcg" in parts[1]

    def test_slash_cung_family_la_dau_tach(self):
        parts, _ = split_components("5mg/10mg")
        assert len(parts) == 2

    def test_slash_khac_family_la_nong_do(self):
        parts, _ = split_components("600mg/4ml")
        assert len(parts) == 1


class TestParse:
    def test_don_chat(self):
        r = P("Ticagrelor", "90mg")
        assert len(r.ingredients) == 1
        i = r.ingredients[0]
        assert i.name == "Ticagrelor"
        assert i.amount == Decimal("90") and i.unit == "mg"

    def test_boc_dang_muoi(self):
        r = P("Cefaclor (dưới dạng cefaclor monohydrate)", "375mg")
        i = r.ingredients[0]
        assert i.name == "Cefaclor"
        assert i.salt_form == "cefaclor monohydrate"
        assert i.amount == Decimal("375")

    def test_khong_doi_ten_hoat_chat(self):
        # parser KHÔNG được tự chuẩn hoá tên
        assert P("Paracetamol", "500mg").ingredients[0].name == "Paracetamol"

    def test_da_chat_ghep_theo_vi_tri(self):
        r = P("Drospirenon, Ethinylestradiol", "3mg; 0,03mg")
        assert len(r.ingredients) == 2
        assert r.ingredients[0].amount == Decimal("3")
        assert r.ingredients[1].amount == Decimal("0.03")

    def test_moc_quy_doi(self):
        r = P("Esomeprazol natri", "42,5mg (tương đương với esomeprazol 40mg)")
        i = r.ingredients[0]
        assert i.amount == Decimal("42.5")
        assert any(e.amount == Decimal("40") for e in i.equivalents)
