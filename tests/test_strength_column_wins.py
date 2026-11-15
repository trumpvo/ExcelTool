"""Hai cột cùng ghi hàm lượng mà khác nhau: CỘT HÀM LƯỢNG thắng (người dùng chốt)."""
from decimal import Decimal

from src.core.matcher import MasterEntry, MasterIndex, match_row
from src.core.normalize import norm_key
from src.core.parser import W_AMOUNT_FROM_STRENGTH, W_COLUMN_CONFLICT, parse_row


def P(d, e):
    return parse_row(0, 1, d, e)


def idx_of(*pairs):
    es = []
    for code, d, e in pairs:
        p = P(d, e)
        es.append(MasterEntry(code, code, d, e, p, [norm_key(i.name) for i in p.ingredients]))
    return MasterIndex(es)


ELTRO = ("Eltrombopag olamine 31,9mg (tương đương 25mg Eltrombopag)", "25mg")
PANTO = ("Pantoprazole sodium sesquihydrate (tương đương pantoprazole 20mg) 22,57mg", "20mg")


class TestCotHamLuongThang:
    def test_eltrombopag_lay_25mg_khong_phai_31_9mg(self):
        r = P(*ELTRO)
        assert r.ingredients[0].amount == Decimal("25")
        assert W_AMOUNT_FROM_STRENGTH in r.warnings        # ghi vết, không bắt duyệt
        assert W_COLUMN_CONFLICT not in r.warnings          # hết mâu thuẫn

    def test_pantoprazole_lay_20mg_khong_phai_22_57mg(self):
        r = P(*PANTO)
        assert r.ingredients[0].amount == Decimal("20")
        assert W_COLUMN_CONFLICT not in r.warnings

    def test_mon_quy_doi_trong_cot_hoat_chat_van_duoc_giu(self):
        assert P(*ELTRO).ingredients[0].equivalents[0].amount == Decimal("25")

    def test_input_theo_cot_ham_luong_khop_con_khoi_luong_muoi_thi_khong(self):
        idx = idx_of(("R", *ELTRO))
        assert match_row(P("Eltrombopag olamine", "25mg"), idx, 0.97, 0.8).status == "MATCH"
        assert match_row(P("Eltrombopag olamine", "31,9mg"), idx, 0.97, 0.8).status == "FOUND_NAME"


class TestKhongDeLungTungKhiKhongMauThuan:
    def test_hai_cot_trung_nhau_khong_ghi_vet(self):
        r = P("Indapamide 1,5mg, Amlodipine (dưới dạng Amlodipin besilate) 10mg", "1,5mg; 10mg")
        assert [i.amount for i in r.ingredients] == [Decimal("1.5"), Decimal("10")]
        assert W_AMOUNT_FROM_STRENGTH not in r.warnings

    def test_cung_gia_tri_khac_don_vi_khong_coi_la_khac(self):
        r = P("Ceftriaxon 1g", "1000mg")
        assert W_AMOUNT_FROM_STRENGTH not in r.warnings

    def test_cot_ham_luong_trong_thi_giu_so_cua_cot_hoat_chat(self):
        i = P("Isosorbide 30mg", "").ingredients[0]
        assert i.amount == Decimal("30")

    def test_lech_so_luong_thi_khong_the_ghep_theo_vi_tri_nen_khong_de(self):
        # 2 hoạt chất có số ở cột K nhưng cột L chỉ có 1 số lượng -> không ánh xạ được
        r = P("A 5mg, B 10mg", "7mg")
        assert W_AMOUNT_FROM_STRENGTH not in r.warnings
        assert [i.amount for i in r.ingredients] == [Decimal("5"), Decimal("10")]

    def test_mau_so_cung_theo_cot_ham_luong(self):
        i = P("Foo 5mg", "10mg/ml").ingredients[0]
        assert (i.amount, i.per_amount, i.per_unit) == (Decimal("10"), Decimal("1"), "ml")
