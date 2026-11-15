"""Nhóm 'dấu / không rõ': nồng độ rõ ràng giữ nguyên, bỏ '/ liều xịt', tên không dính '/mL', mmol.

Mọi ca lấy nguyên văn từ master (products.xlsx).
"""
from decimal import Decimal

import pytest

from src.core.matcher import MasterEntry, MasterIndex, match_row
from src.core.normalize import (
    W_THREE_DIGIT, amounts_equal, find_quantities, norm_key, parse_number,
)
from src.core.parser import W_SLASH_AMBIGUOUS, parse_row


def P(d, e):
    return parse_row(0, 1, d, e)


def entry(code, d, e):
    p = P(d, e)
    return MasterEntry(code, f"SP {code}", d, e, p, [norm_key(i.name) for i in p.ingredients])


def match(idx, d, e):
    return match_row(P(d, e), idx, 0.97, 0.80)


class TestNongDoGiuNguyen:
    @pytest.mark.parametrize("raw", ["2mg/ml", "100 mg/ml", "100mg/ml", "1mg/ml", "5mg/g"])
    def test_khong_con_la_mo_ho(self, raw):
        assert W_SLASH_AMBIGUOUS not in P("Linezolid", raw).warnings

    def test_hien_thi_giu_y_nguyen_khong_gan_1(self):
        assert P("Linezolid", "2mg/ml").ingredients[0].amount_display() == "2mg/ml"
        assert P("Cefaclor", "125mg/ 5ml").ingredients[0].amount_display() == "125mg/5ml"

    def test_nhung_van_so_sanh_duoc_theo_nong_do(self):
        # hiển thị '2mg/ml' nhưng bên trong vẫn là 2mg trên 1ml
        idx = MasterIndex([entry("L", "Linezolid", "2mg/ml")])
        assert match(idx, "Linezolid", "2mg/ml").status == "MATCH"
        assert match(idx, "Linezolid", "20mg/10ml").status == "MATCH"
        assert match(idx, "Linezolid", "2mg").status == "FOUND_NAME"          # R10: tổng ≠ nồng độ

    def test_mo_ho_that_su_van_con_co(self):
        assert W_SLASH_AMBIGUOUS in P("Foo", "5mg/xyz").warnings

    def test_ten_noi_voi_ham_luong_bang_dau_gach_cheo_khong_mo_ho(self):
        r = P("Perindopril arginine (tương ứng với 6,790 mg perindopril)/10 mg", "10mg")
        assert W_SLASH_AMBIGUOUS not in r.warnings


class TestBoLieuXit:
    @pytest.mark.parametrize("raw,amount,unit", [
        ("27,5 mcg/ liều xịt", "27.5", "mcg"),
        ("100mcg/liều xịt", "100", "mcg"),
        ("50mcg/nhát xịt", "50", "mcg"),
        ("200mcg/liều", "200", "mcg"),
        ("10mg/gói", "10", "mg"),
    ])
    def test_bo_phan_lieu_xit(self, raw, amount, unit):
        r = P("Fluticason furoat", raw)
        i = r.ingredients[0]
        assert (i.amount, i.unit, i.per_amount) == (Decimal(amount), unit, None)
        assert W_SLASH_AMBIGUOUS not in r.warnings

    def test_khong_bo_khi_theo_sau_co_so(self):
        # '/gói 20g': theo sau có số -> KHÔNG bị luật bỏ '/gói' cắt mất; 20g được giữ làm quy cách
        r = P("Aluminum phosphat", "12,380g/gói 20g")
        assert r.ingredients[0].amount == Decimal("12.380")
        assert (r.pack_amount, r.pack_unit) == (Decimal("20"), "g")

    def test_ten_khong_dinh_mieng_dan(self):
        i = P("Ketoprofen 30mg/ miếng dán", "30mg").ingredients[0]
        assert i.name == "Ketoprofen" and i.amount == Decimal("30")


class TestAcidGadoteric:
    K = "Acid gadoteric (dưới dạng Gadoterate meglumine) 279,3mg/mL tương đương 0,5mmol/ml"
    L = "279,3mg/mL tương đương 0,5mmol/ml"

    def test_ten_khong_dinh_slash_ml(self):
        assert P(self.K, self.L).ingredients[0].name == "Acid gadoteric"

    def test_279_3mg_ml_hoac_0_5mmol_ml_deu_duoc(self):
        i = P(self.K, self.L).ingredients[0]
        assert (i.amount, i.unit, i.per_unit) == (Decimal("279.3"), "mg", "ml")
        assert len(i.equivalents) == 1                      # K và L cùng ghi -> chỉ giữ một
        e = i.equivalents[0]
        assert (e.amount, e.unit, e.per_unit, e.alternative) == (Decimal("0.5"), "mmol", "ml", True)

    def test_input_viet_kieu_nao_cung_match(self):
        idx = MasterIndex([entry("G", self.K, self.L)])
        for e in ("279,3mg/ml", "0,5mmol/ml", "500mmol/L"):
            assert match(idx, "Acid gadoteric", e).status == "MATCH", e
        assert match(idx, "Acid gadoteric", "0,6mmol/ml").status == "FOUND_NAME"

    def test_mol_khong_quy_doi_sang_khoi_luong(self):
        a = find_quantities("0,5mmol")[0]
        assert not amounts_equal(a["amount"], a["unit"], Decimal("279.3"), "mg")
        assert amounts_equal(a["amount"], a["unit"], Decimal("0.0005"), "mol")


class TestTafluprostTimolol:
    K, L = "Tafluprost + Timolol (dưới dạng Timolol maleat)", "0,015mg/ml + 5mg/ml"

    def test_hai_hoat_chat_hai_nong_do(self):
        r = P(self.K, self.L)
        assert [i.name for i in r.ingredients] == ["Tafluprost", "Timolol"]
        assert [i.amount_display() for i in r.ingredients] == ["0.015mg/ml", "5mg/ml"]
        assert r.warnings == []

    def test_input_khop(self):
        idx = MasterIndex([entry("T", self.K, self.L)])
        assert match(idx, "Tafluprost + Timolol", "0,015mg/ml + 5mg/ml").status == "MATCH"
        assert match(idx, "Timolol + Tafluprost", "5mg/ml + 0,015mg/ml").status == "MATCH"


class TestSoThapPhan:
    def test_0_phay_khong_the_la_dau_nghin(self):
        for t in ("0,015", "0,035", "0,5"):
            _, w = parse_number(t)
            assert W_THREE_DIGIT not in w, t

    def test_van_canh_bao_so_co_the_la_dau_nghin(self):
        for t in ("750,000", "5,390", "20,205"):
            assert W_THREE_DIGIT in parse_number(t)[1], t
