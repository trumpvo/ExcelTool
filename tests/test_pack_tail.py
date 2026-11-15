"""Quy cách đóng gói 'x <số><đv>' ở cuối cột hàm lượng bị bỏ; phần còn lại bê nguyên.

Mọi ca lấy nguyên văn từ master (products.xlsx, sheet Products, cột K/L).
"""
from decimal import Decimal

import pytest

from src.core.matcher import _amount_relation
from src.core.models import Equivalent, Ingredient
from src.core.parser import W_COUNT_MISMATCH, W_NO_QUANTITY, W_PACK_EXTRACTED, parse_row


def P(d, e):
    return parse_row(0, 1, d, e)


def _amount_matches(a, b):
    """Khớp ở hàm lượng chính HOẶC ở mốc quy đổi (R10 vẫn áp dụng cho cả hai)."""
    return _amount_relation(a, b) is not None


class TestBoQuyCach:
    def test_iodixanol_ca_cua_nguoi_dung(self):
        # '652mg/ml (320mg I/ml) x 100ml': bỏ 'x 100ml', bê nguyên phần còn lại
        r = P("Iodixanol", "652mg/ml (320mg I/ml) x 100ml")
        assert len(r.ingredients) == 1                       # KHÔNG bị chẻ thành 2
        i = r.ingredients[0]
        assert i.name == "Iodixanol"
        assert (i.amount, i.unit) == (Decimal("652"), "mg")
        assert (i.per_amount, i.per_unit) == (Decimal("1"), "ml")
        assert W_PACK_EXTRACTED in r.warnings
        assert W_COUNT_MISMATCH not in r.warnings and W_NO_QUANTITY not in r.warnings

    def test_mon_quy_doi_trong_ngoac_khong_tu_khoa_duoc_giu(self):
        i = P("Iodixanol", "652mg/ml (320mg I/ml) x 50ml").ingredients[0]
        assert len(i.equivalents) == 1
        e = i.equivalents[0]
        assert (e.amount, e.unit) == (Decimal("320"), "mg")
        assert (e.per_amount, e.per_unit) == (Decimal("1"), "ml")   # mang theo cả '/ml'

    @pytest.mark.parametrize("d,e,amount,per", [
        ("Cetirizin", "1mg/ml x 60ml", "1", "1"),
        ("Linezolid", "(2mg/ml) x 300ml", "2", "1"),
        ("Rocuronium bromide", "(10mg/ml) x 5ml", "10", "1"),
    ])
    def test_cac_ca_cung_dang(self, d, e, amount, per):
        i = P(d, e).ingredients[0]
        assert (i.amount, i.per_amount) == (Decimal(amount), Decimal(per))

    def test_duoi_quy_cach_khong_con_la_mau_so_cua_ham_luong(self):
        # trước đây '0,064% x 30g' bị đọc thành 0.064%/30g
        i = P("Betamethason", "0,064% x 30g").ingredients[0]
        assert i.amount == Decimal("0.064") and i.per_amount is None


class TestMocQuyDoi:
    def test_iohexol_khong_mat_mau_so(self):
        # không được tách theo '/' vì vế sau 'tương đương' là mốc quy đổi
        i = P("Iohexol", "647mg/ml tương đương Iod 300mg/ml x 50ml").ingredients[0]
        assert (i.amount, i.per_amount) == (Decimal("647"), Decimal("1"))
        assert (i.equivalents[0].amount, i.equivalents[0].per_amount) == \
            (Decimal("300"), Decimal("1"))

    def test_hai_mon_quy_doi_hoac(self):
        i = P("Metoprolol succinat",
              "47,5mg (tương đương với 50mg metoprolol tartrate hoặc 39mg metoprolol)"
              ).ingredients[0]
        assert sorted(e.amount for e in i.equivalents) == [Decimal("39"), Decimal("50")]

    def test_ten_khong_dinh_dau_gach_cheo(self):
        i = P("Perindopril arginine (tương ứng với 6,790 mg perindopril)/10 mg",
              "10mg").ingredients[0]
        assert i.name == "Perindopril arginine"


class TestMocQuyDoiTuanR10:
    """Mốc quy đổi cũng không được vi phạm R10 (nồng độ chỉ so với nồng độ)."""

    @staticmethod
    def master():
        return Ingredient(name="Iodixanol", amount=Decimal("652"), unit="mg",
                          per_amount=Decimal("1"), per_unit="ml",
                          equivalents=[Equivalent("I", Decimal("320"), "mg",
                                                  per_amount=Decimal("1"), per_unit="ml")])

    def test_khop_o_moc_quy_doi_khi_cung_nong_do(self):
        inp = Ingredient(name="Iodixanol", amount=Decimal("320"), unit="mg",
                         per_amount=Decimal("1"), per_unit="ml")
        assert _amount_matches(inp, self.master())

    def test_khop_khi_cung_nong_do_khac_cach_viet(self):
        inp = Ingredient(name="Iodixanol", amount=Decimal("640"), unit="mg",
                         per_amount=Decimal("2"), per_unit="ml")      # 640mg/2ml == 320mg/ml
        assert _amount_matches(inp, self.master())

    def test_TONG_320mg_khong_duoc_khop_voi_NONG_DO_320mg_ml(self):
        inp = Ingredient(name="Iodixanol", amount=Decimal("320"), unit="mg")
        assert not _amount_matches(inp, self.master())
