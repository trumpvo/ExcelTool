"""Test hàm thuần. Ca test lấy từ data THẬT trong products.xlsx."""
from decimal import Decimal

import pytest

from src.core.normalize import (
    W_NOT_A_NUMBER, W_THREE_DIGIT, amounts_equal, clean_ws, find_quantities,
    norm_key, normalize_unit, parse_number, to_base, unit_family,
)


class TestParseNumber:
    @pytest.mark.parametrize("raw,expect", [
        ("4,5", "4.5"), ("2,5", "2.5"), ("0,02", "0.02"),
        ("604,72", "604.72"), ("0.5", "0.5"), ("1155", "1155"),
    ])
    def test_ok(self, raw, expect):
        v, w = parse_number(raw)
        assert v == Decimal(expect)

    def test_ba_chu_so_sau_phay_van_la_thap_phan_nhung_co_canh_bao(self):
        # 5,390mg trong file thật = 5.39mg, KHÔNG phải 5390mg
        v, w = parse_number("5,390")
        assert v == Decimal("5.390")
        assert W_THREE_DIGIT in w

    def test_danh_sach_khong_phai_so(self):
        # "6,11,16,18" là danh sách typ HPV, không được parse thành số
        v, w = parse_number("6,11,16,18")
        assert v is None and W_NOT_A_NUMBER in w


class TestUnits:
    @pytest.mark.parametrize("raw,expect", [
        ("µg", "mcg"), ("ug", "mcg"), ("mcg", "mcg"),
        ("MG", "mg"), ("UI", "iu"), ("IU", "iu"), ("mL", "ml"),
    ])
    def test_alias(self, raw, expect):
        assert normalize_unit(raw) == expect

    def test_khong_nhan_ra(self):
        assert normalize_unit("quả") is None

    def test_quy_doi(self):
        assert to_base(Decimal("1"), "mg") == (Decimal("1000"), "mcg")
        assert to_base(Decimal("1"), "g") == (Decimal("1000000"), "mcg")


class TestAmountsEqual:
    def test_khac_don_vi_cung_gia_tri(self):
        assert amounts_equal(Decimal("0.5"), "mg", Decimal("500"), "mcg")
        assert amounts_equal(Decimal("1"), "g", Decimal("1000"), "mg")

    def test_lam_tron_hien_thi(self):
        assert amounts_equal(Decimal("0.5"), "mg", Decimal("0.50"), "mg")

    @pytest.mark.parametrize("a,ua,b,ub", [
        ("20", "mg", "200", "mg"),      # sai 10 lần liều
        ("5", "mg", "5", "mcg"),        # sai 1000 lần
        ("0.02", "mg", "0.2", "mg"),
    ])
    def test_lech_la_lech_khong_co_tolerance(self, a, ua, b, ub):
        assert not amounts_equal(Decimal(a), ua, Decimal(b), ub)

    def test_khac_family_khong_bang(self):
        assert not amounts_equal(Decimal("5"), "mg", Decimal("5"), "iu")


class TestFindQuantities:
    def test_nhieu_cum(self):
        qs = find_quantities("Budesonid 160mcg; Formoterol 4,5mcg")
        assert [(q["amount"], q["unit"]) for q in qs] == [
            (Decimal("160"), "mcg"), (Decimal("4.5"), "mcg")]

    def test_he_so_tieng_viet(self):
        qs = find_quantities(">=2,2 triệu IU")
        assert qs[0]["amount"] == Decimal("2200000.0")

    def test_bo_qua_tu_dong_goi(self):
        # "120 liều" không phải hàm lượng
        qs = find_quantities("Budesonid 160mcg; 120 liều")
        assert len(qs) == 1


class TestNormKey:
    def test_bo_dau_va_thuong_hoa(self):
        assert norm_key("Esomeprazol  natri") == "esomeprazol natri"
        assert norm_key("ESOMEPRAZOLE") == norm_key("esomeprazole")

    def test_khong_gop_hai_ten_khac_nhau(self):
        # chốt chặn: không được coi là giống
        assert norm_key("Paracetamol") != norm_key("Acetaminophen")
        assert norm_key("Cefixim") != norm_key("Cefuroxim")


def test_clean_ws():
    assert clean_ws("a\xa0 b\n c") == "a b c"
    assert clean_ws(None) == ""
