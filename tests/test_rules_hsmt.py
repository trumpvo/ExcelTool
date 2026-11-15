"""Test các luật rút ra từ file input thật (HSMT).

Mọi ca test dưới đây lấy nguyên văn từ /Users/trungvo/Downloads/HSMT.xlsx
sheet "BẢNG PHẠM VI CUNG CẤP, TIẾN ĐỘ " và từ products.xlsx.
"""
from decimal import Decimal

import pytest

from src.core.normalize import base_key, norm_key, strip_salt, vn_latin_key
from src.core.parser import parse_row, split_concentration


def P(d, e=""):
    return parse_row(0, 1, d, e)


class TestNongDo:
    """'/' trong cột Nồng độ-hàm lượng gần như luôn là NỒNG ĐỘ, không phải dấu tách."""

    @pytest.mark.parametrize("raw,num,den", [
        ("500mg/5ml", "500", "5"),
        ("6mg/2ml", "6", "2"),
        ("240mg/5ml", "240", "5"),
        ("30mg/ 10mL", "30", "10"),
        ("12,380g/gói 20g", "12.380", "20"),
        ("0,064% x 30g", "0.064", "30"),
    ])
    def test_tach_tu_mau(self, raw, num, den):
        n, d = split_concentration(raw)
        assert d is not None and d["amount"] == Decimal(den)
        assert parse_row(0, 1, "X", raw).ingredients[0].amount == Decimal(num)

    def test_cung_family_khoi_luong_la_DAU_TACH_khong_phai_nong_do(self):
        # '5mg/10mg' = 2 thành phần (gặp ở master), khác hẳn '500mg/5ml'
        _, d = split_concentration("5mg/10mg")
        assert d is None

    def test_don_vi_tran_la_tren_mot_don_vi(self):
        _, d = split_concentration("50mg/ml")
        assert d is not None and d["amount"] == Decimal(1) and d["unit"] == "ml"


class TestQuyCachDongGoi:
    """Quy cách đóng gói viết sau dấu phân cách KHÔNG phải thành phần thứ hai."""

    @pytest.mark.parametrize("d,e,n_ing,amount", [
        ("Glucose", "5%, 500ml", 1, "5"),
        ("Glucose", "10%; 500ml", 1, "10"),
        ("Hydrocortison", "2,5%, 15g", 1, "2.5"),
    ])
    def test_bo_quy_cach_cuoi(self, d, e, n_ing, amount):
        r = P(d, e)
        assert len(r.ingredients) == n_ing
        assert r.ingredients[0].amount == Decimal(amount)

    def test_dau_gach_truoc_quy_cach(self):
        r = P("Magnesi hydroxyd + Nhôm hydroxyd", "390mg; 336,6mg - 10ml")
        assert len(r.ingredients) == 2
        assert [i.amount for i in r.ingredients] == [Decimal("390"), Decimal("336.6")]

    def test_nhom_thanh_phan_trong_ngoac(self):
        r = P("Moxifloxacin + dexamethason", "( 5mg + 1mg)/1ml x 6ml")
        assert len(r.ingredients) == 2
        assert [i.amount for i in r.ingredients] == [Decimal("5"), Decimal("1")]


class TestBienTheTen:
    """Quy ước Latin hoá VN vs INN quốc tế — CHỈ khác cách viết, không phải khác chất."""

    @pytest.mark.parametrize("a,b", [
        ("Amlodipin", "Amlodipine"),
        ("Amoxicilin", "Amoxicillin"),
        ("Ceftriaxon", "Ceftriaxone"),
        ("Dutasterid", "Dutasteride"),
        ("Gliclazid", "Gliclazide"),
        ("Thiamazol", "Thiamazole"),
        ("Cefalexin", "Cephalexin"),
    ])
    def test_cung_ten_khac_cach_viet(self, a, b):
        assert vn_latin_key(a) == vn_latin_key(b)

    @pytest.mark.parametrize("a,b", [
        ("Paracetamol", "Acetaminophen"),      # đồng nghĩa dược lý -> VẪN KHÁC
        ("Vitamin C", "Acid ascorbic"),
        ("Cefixim", "Cefuroxim"),              # hai kháng sinh khác nhau
        ("Nifedipin", "Nimodipin"),
        ("Amlodipin", "Amlodipin besilat"),    # muối khác tên gốc ở mức vn_latin
    ])
    def test_KHONG_duoc_gop(self, a, b):
        assert vn_latin_key(a) != vn_latin_key(b)


class TestDangMuoi:
    @pytest.mark.parametrize("raw,base", [
        ("Salbutamol sulfat", "salbutamol"),
        ("Metformin hydrochloride", "metformin"),
        ("Cetirizin dihydrochlorid", "cetirizin"),
        ("Amiodaron hydroclorid", "amiodaron"),
    ])
    def test_bo_hau_to_muoi(self, raw, base):
        assert strip_salt(raw) == base

    def test_base_key_noi_duoc_hai_ben(self):
        # input ghi muối, master ghi tên gốc (và ngược lại)
        assert base_key("Salbutamol sulfat") == base_key("Salbutamol")
        assert base_key("Metformin") == base_key("Metformin hydrochloride")

    def test_khong_rut_gon_qua_da(self):
        # không được bỏ tới mức còn chuỗi vô nghĩa
        assert len(strip_salt("Natri clorid")) >= 4
