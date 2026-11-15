"""4 sản phẩm cuối của nhóm 'không xác định được hàm lượng' (nguyên văn từ master)."""
from decimal import Decimal

from src.core.matcher import MasterEntry, MasterIndex, SpecialEntry, _amount_relation, match_row
from src.core.models import Ingredient
from src.core.normalize import norm_key
from src.core.parser import _qtys_with_per, parse_row
from src.core.special_rules import SpecialRule, load_rules, members_of, rule_for


def P(d, e):
    return parse_row(0, 1, d, e)


def entry(code, d, e):
    p = P(d, e)
    return MasterEntry(code, f"SP {code}", d, e, p, [norm_key(i.name) for i in p.ingredients])


def match(idx, d, e):
    return match_row(P(d, e), idx, 0.97, 0.80)


class TestFastum:
    K, L = "Ketoprofen", "2,5g/100g gel 2,5% (w/w), 30g"

    def test_ham_luong_la_2_5_phan_tram_quy_cach_30g(self):
        r = P(self.K, self.L)
        i = r.ingredients[0]
        assert (i.amount, i.unit) == (Decimal("2.5"), "%")
        assert (r.pack_amount, r.pack_unit) == (Decimal("30"), "g")

    def test_nong_do_tong_la_cach_viet_ngang_hang_co_mau_so(self):
        e = P(self.K, self.L).ingredients[0].equivalents[0]
        assert (e.amount, e.unit, e.per_amount, e.per_unit, e.alternative) == \
            (Decimal("2.5"), "g", Decimal("100"), "g", True)

    def test_input_2_5_phan_tram_khop(self):
        idx = MasterIndex([entry("F", self.K, self.L)])
        assert match(idx, "Ketoprofen", "2,5%").status == "MATCH"
        assert match(idx, "Ketoprofen", "5%").status == "FOUND_NAME"

    def test_cach_viet_nong_do_tong_khop_o_tang_so_sanh(self):
        # Input '2,5g/100g' (hai vế cùng loại khối lượng) bị R1 đọc là 2 hàm lượng tách nhau,
        # nên kiểm ở tầng so sánh: nồng độ 2,5g/100g khớp cách viết ngang hàng của master.
        master = P(self.K, self.L).ingredients[0]
        inp = Ingredient(name="Ketoprofen", amount=Decimal("2.5"), unit="g",
                         per_amount=Decimal("100"), per_unit="g")
        assert _amount_relation(inp, master) == "primary"          # ngang hàng, không phải CẦN DUYỆT
        inp.amount = Decimal("5")
        assert _amount_relation(inp, master) is None


class TestEumovate:
    K, L = "Clobetasone Butyrate (dưới dạng micronised)", "5g ; 0,05% (kl/kl)"

    def test_quy_cach_dung_dau_thu_tu_nguoc(self):
        r = P(self.K, self.L)
        assert r.ingredients[0].amount == Decimal("0.05") and r.ingredients[0].unit == "%"
        assert (r.pack_amount, r.pack_unit) == (Decimal("5"), "g")

    def test_input_khop(self):
        idx = MasterIndex([entry("E", self.K, self.L)])
        assert match(idx, "Clobetasone Butyrate", "0,05%").status == "MATCH"
        assert match(idx, "Clobetasone Butyrate", "0,5%").status == "FOUND_NAME"


VARI = "Virus thủy đậu sống giảm độc lực (chủng OKA) ≥ 10^3,3 PFU"
NOUR = "Marilex®-P, 90µg D-Biotin"


class TestSoTenNourkrinVarilrix:
    def test_dau_phay_thap_phan_khong_la_dau_tach(self):
        assert members_of("Alpha 1,5mg, Beta, Gamma 2,5 PFU") == ["Alpha", "Beta", "Gamma 2,5 PFU"]

    def test_varilrix_ten_khong_kem_hieu_luc(self):
        assert members_of(VARI) == ["Virus thủy đậu sống giảm độc lực (chủng OKA)"]

    def test_nourkrin_hai_hoat_chat_bo_so_luong(self):
        assert members_of(NOUR) == ["Marilex®-P", "D-Biotin"]

    def test_file_rule_that_co_ca_hai(self):
        rules = load_rules()
        assert rule_for(VARI, rules) is not None and rule_for(NOUR, rules) is not None

    def test_khop_theo_ten_bo_qua_ham_luong(self):
        rule = SpecialRule("SPECIAL_ANY_ONE", equals=(VARI, NOUR))
        idx = MasterIndex([], {}, [
            SpecialEntry("VARI", "Varilrix", VARI, VARI, rule, members_of(VARI)),
            SpecialEntry("NOUR", "Nourkrin", NOUR, None, rule, members_of(NOUR))])
        assert match(idx, "Virus thủy đậu sống giảm độc lực (chủng OKA)", "999mg").status == "REVIEW"
        assert match(idx, "D-Biotin", "").status == "REVIEW"
        assert match(idx, "Marilex®-P", "").status == "REVIEW"


class TestMauSoDangSoCuaMocQuyDoi:
    """Lỗi vừa sửa: mẫu số dạng số ('/100g', '/2ml') bị cắt mất khỏi mốc quy đổi."""

    def test_mau_so_dang_so(self):
        (q, pa, pu), = _qtys_with_per("40mg/2ml")
        assert (q["amount"], pa, pu) == (Decimal("40"), Decimal("2"), "ml")

    def test_hai_moc_khong_bi_gop_nham(self):
        r = _qtys_with_per("50mg metoprolol tartrate hoặc 39mg metoprolol")
        assert [x[0]["amount"] for x in r] == [Decimal("50"), Decimal("39")]
