"""Ngoặc là ghi chú ÍT ưu tiên; '/ <thể tích>' sau ngoặc là thông tin bổ trợ; đơn vị đặc thù.

Mọi ca lấy nguyên văn từ master (products.xlsx) do người dùng nêu.
"""
from decimal import Decimal

from src.core.matcher import MasterEntry, MasterIndex, match_row
from src.core.normalize import amounts_equal, find_quantities, norm_key
from src.core.parser import parse_row, split_components


def P(d, e):
    return parse_row(0, 1, d, e)


def entry(code, d, e):
    p = P(d, e)
    return MasterEntry(code, f"SP {code}", d, e, p, [norm_key(i.name) for i in p.ingredients])


def match(idx, d, e):
    return match_row(P(d, e), idx, 0.97, 0.80)


class TestHaiHoatChatMotMocGhiChu:
    K = "Bisoprolol fumarate; Amlodipine (dưới dạng amlodipine besilate)"

    def test_dau_cham_phay_tach_hoat_chat_va_ham_luong_theo_thu_tu(self):
        r = P(self.K, "5mg; 10mg (13,9mg)")
        assert [i.name for i in r.ingredients] == ["Bisoprolol fumarate", "Amlodipine"]
        assert [i.amount for i in r.ingredients] == [Decimal("5"), Decimal("10")]

    def test_13_9mg_chi_bo_sung_cho_hoat_chat_THU_HAI(self):
        a, b = P(self.K, "5mg; 10mg (13,9mg)").ingredients
        assert a.equivalents == []
        assert [e.amount for e in b.equivalents] == [Decimal("13.9")]

    def test_input_khong_can_mon_phu_van_khop(self):
        idx = MasterIndex([entry("C10", self.K, "5mg; 10mg (13,9mg)"),
                           entry("C5", self.K, "5mg; 5mg (6,95mg)")])
        r = match(idx, "Bisoprolol fumarate + Amlodipin", "5mg; 10mg")
        assert r.status == "MATCH" and r.candidates[0].product_code == "C10"


class TestInclisiran:
    L = "Inclisiran 284mg (dưới dạng Inclisiran natri 300mg)/ 1,5ml"

    def test_284mg_la_ham_luong_trong_ngoac_va_1_5ml_khong_phai_nong_do(self):
        r = P("Inclisiran (dưới dạng Inclisiran natri)", self.L)
        i = r.ingredients[0]
        assert (i.amount, i.unit) == (Decimal("284"), "mg")
        assert i.per_amount is None                       # KHÔNG phải 284mg/1,5ml
        assert i.salt_amount == Decimal("300")             # trong ngoặc: chỉ là ghi chú muối
        assert (r.pack_amount, r.pack_unit) == (Decimal("1.5"), "ml")   # thông tin bổ trợ

    def test_input_284mg_khop(self):
        idx = MasterIndex([entry("S", "Inclisiran (dưới dạng Inclisiran natri)", self.L)])
        assert match(idx, "Inclisiran", "284mg").status == "MATCH"
        assert match(idx, "Inclisiran", "300mg").status == "FOUND_NAME"   # số trong ngoặc không phải hàm lượng


class TestDonViDacThuUSP:
    def test_giu_nguyen_ham_luong(self):
        i = P("Alphachymotrypsin", "4200 USP unit").ingredients[0]
        assert (i.amount, i.unit) == (Decimal("4200"), "usp")

    def test_chi_bang_nhau_cung_don_vi(self):
        a = find_quantities("4200 USP unit")[0]
        assert amounts_equal(a["amount"], a["unit"], Decimal("4200"), "usp")
        assert not amounts_equal(a["amount"], a["unit"], Decimal("4200"), "iu")   # không quy đổi sang IU
        assert not amounts_equal(a["amount"], a["unit"], Decimal("4000"), "usp")

    def test_input_khop(self):
        idx = MasterIndex([entry("A", "Alphachymotrypsin", "4200 USP unit")])
        assert match(idx, "Alphachymotrypsin", "4200 USP unit").status == "MATCH"
        assert match(idx, "Alphachymotrypsin", "4200 IU").status == "FOUND_NAME"


class TestHyaluronic:
    K, L = "Hyaluronic Acid", "4.5% - 45mg (H-HA) + 45mg (L-HA)/2ml Hyaluronic Acid Sodium Salt"

    def test_boc_4_5_phan_tram_va_45mg_loai_phan_con_lai(self):
        r = P(self.K, self.L)
        assert len(r.ingredients) == 1                    # (L-HA)/2ml... bị loại
        i = r.ingredients[0]
        assert (i.amount, i.unit) == (Decimal("4.5"), "%")
        assert [(e.amount, e.unit, e.alternative) for e in i.equivalents] == [(Decimal("45"), "mg", True)]

    def test_4_5_phan_tram_HOAC_45mg_deu_MATCH_khong_phai_CAN_DUYET(self):
        idx = MasterIndex([entry("PR", self.K, self.L)])
        for e in ("4.5%", "45mg", "45mg/ml"):
            r = match(idx, "Hyaluronic Acid", e)
            assert r.status == "MATCH", e                  # 45mg là cách viết ngang hàng
        assert match(idx, "Hyaluronic Acid", "5%").status == "FOUND_NAME"
        assert match(idx, "Hyaluronic Acid", "90mg").status == "FOUND_NAME"


class TestPancreatin:
    K = "Pancreatin (tương đương Amylase + Lipase + Protease)"
    L = "300mg ( 18000 đơn vị Ph.Eur + 25000 đơn vị Ph.Eur + 1000 đơn vị Ph.Eur)"

    def test_ngoac_khong_sinh_thanh_phan_moi(self):
        parts, _ = split_components(self.K)
        assert len(parts) == 1                            # không chẻ theo '+' trong ngoặc

    def test_hoat_chat_la_pancreatin_ham_luong_300mg(self):
        r = P(self.K, self.L)
        assert [i.name for i in r.ingredients] == ["Pancreatin"]
        assert r.ingredients[0].amount == Decimal("300") and r.ingredients[0].equivalents == []

    def test_input_khop(self):
        idx = MasterIndex([entry("CR", self.K, self.L)])
        assert match(idx, "Pancreatin", "300mg").status == "MATCH"


class TestNgoacKhongPhaHong:
    def test_nhom_trong_ngoac_kem_quy_cach_van_dung(self):
        # HSMT: '(0,3% + 0,1%); 7ml' — cả nhóm hàm lượng nằm trong ngoặc
        r = P("Tobramycin + Dexamethason", "(0,3% + 0,1%); 7ml")
        assert [i.amount for i in r.ingredients] == [Decimal("0.3"), Decimal("0.1")]
        assert (r.pack_amount, r.pack_unit) == (Decimal("7"), "ml")

    def test_slash_ben_trong_ngoac_khong_mat_mau_so(self):
        i = P("Gadobutrol", "604,72mg/ml (1mmol/ml)").ingredients[0]
        assert (i.amount, i.per_amount, i.per_unit) == (Decimal("604.72"), Decimal("1"), "ml")
