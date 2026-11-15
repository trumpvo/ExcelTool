"""Đợt xử lý 90 sản phẩm chưa bóc tách: họ A/B/C bóc được, D-H rule đặc thù, I hồ sơ đại diện.

Ca B và C lấy NGUYÊN VĂN từ master (products.xlsx).
"""
import sqlite3
from decimal import Decimal

from src.core.master_normalizer import normalize_master
from src.core.matcher import MasterEntry, MasterIndex, SpecialEntry, match_row
from src.core.normalize import find_quantities, norm_key
from src.core.parser import W_FREEFORM_ACCEPTED, parse_row
from src.core.special_rules import (
    Representative, SpecialRule, load_representatives, load_rules, members_of,
    parse_representative, rule_for,
)
from src.db import init_schema


def P(d, e=""):
    return parse_row(0, 1, d, e)


def idx_of(*pairs):
    es = []
    for code, d, e in pairs:
        p = P(d, e)
        es.append(MasterEntry(code, code, d, e, p, [norm_key(i.name) for i in p.ingredients]))
    return MasterIndex(es)


def match(idx, d, e):
    return match_row(P(d, e), idx, 0.97, 0.80)


def amounts(r):
    return [(i.name, i.amount, i.unit) for i in r.ingredients]


class TestHoB:
    def test_coveram_ngoac_dung_rieng_gan_vao_hoat_chat_truoc(self):
        r = P("Perindopril arginine 5mg; (tương đương 3,395mg perindopril); Amlodipine(dưới dạng amlodipin besilate) 5mg", "5mg; 5mg")
        assert [(i.name, i.amount) for i in r.ingredients] == [("Perindopril arginine", Decimal("5")), ("Amlodipine", Decimal("5"))]
        assert [e.amount for e in r.ingredients[0].equivalents] == [Decimal("3.395")]
        assert r.ingredients[1].equivalents == []

    def test_eylea_cung_nong_do_viet_hai_cach(self):
        r = P("Aflibercept", "Aflibercept 40mg/ml tương đương với mỗi lọ chứa Aflibercept 11,120mg/0,278ml")
        i = r.ingredients[0]
        assert (i.amount, i.per_unit) == (Decimal("40"), "ml")
        assert i.equivalents[0].alternative is True            # 11,12mg/0,278ml == 40mg/ml
        assert W_FREEFORM_ACCEPTED in r.warnings

    def test_primovist_mmol_va_mg_ngang_hang(self):
        r = P("Gadoxetate disodium (tên gọi khác: Gadoxetic acid, disodium)", "Mỗi ml chứa 0,25mmol tương đương 181,43mg")
        i = r.ingredients[0]
        assert i.name == "Gadoxetate disodium"                  # '(tên gọi khác: ...)' là ghi chú
        assert (i.amount, i.unit, i.per_unit) == (Decimal("0.25"), "mmol", "ml")
        assert (i.equivalents[0].amount, i.equivalents[0].unit, i.equivalents[0].alternative) == (Decimal("181.43"), "mg", True)
        idx = idx_of(("PR", "Gadoxetate disodium (tên gọi khác: Gadoxetic acid, disodium)", "Mỗi ml chứa 0,25mmol tương đương 181,43mg"))
        for e in ("0,25mmol/ml", "181,43mg/ml"):
            assert match(idx, "Gadoxetate disodium", e).status == "MATCH", e

    def test_estraceptin_hai_loai_vien_3_hoat_chat(self):
        r = P("Viên màu trắng có hoạt tính: Desogestrel + Ethinyl estradiol; Viên màu vàng có hoạt tính: Ethinyl estradiol",
              "Viên màu trắng: 0,15mg + 0,02mg; Viên màu vàng: 0,01mg")
        assert amounts(r) == [("Desogestrel", Decimal("0.15"), "mg"), ("Ethinyl estradiol", Decimal("0.02"), "mg"),
                              ("Ethinyl estradiol", Decimal("0.01"), "mg")]

    def test_cyclo_progynova_tien_to_lap_lai(self):
        r = P("Mỗi viên màu trắng chứa: Estradiol valerate 2mg; Mỗi viên màu nâu nhạt chứa: Estradiol valerate 2mg, Norgestrel 0,5mg", "2mg; 2mg+0,5mg")
        assert [(i.name, i.amount) for i in r.ingredients] == [
            ("Estradiol valerate", Decimal("2")), ("Estradiol valerate", Decimal("2")), ("Norgestrel", Decimal("0.5"))]

    def test_trelegy_chi_lay_cau_dau_va_chua_phong_thich_la_tu_that(self):
        t = ("Mỗi liều chưa phóng thích chứa 100mcg fluticasone furoate; 62,5mcg umeclidinium (tương đương với 74,2mcg umeclidinium bromide) "
             "và 25mcg vilanterol (dạng trifenatate). Liều này tương ứng với liều phóng thích chứa 92mcg fluticasone furoate; 55mcg umeclidinium")
        r = P(t, t)
        assert [(i.name, i.amount) for i in r.ingredients] == [
            ("fluticasone furoate", Decimal("100")), ("umeclidinium", Decimal("62.5")), ("vilanterol", Decimal("25"))]
        assert r.ingredients[1].equivalents[0].amount == Decimal("74.2")

    def test_glotadol_flu_4_hoat_chat_dinh_lien(self):
        r = P("Paracetamol 500 mg Dextromethorphan HBr 15 mg Phenylephrin HCl 10 mg Guaifenesin 200 mg", "500mg + 15mg + 10mg + 200mg")
        assert [i.name for i in r.ingredients] == ["Paracetamol", "Dextromethorphan HBr", "Phenylephrin HCl", "Guaifenesin"]

    def test_otipax_g_tren_100g_la_nong_do_va_bang_phan_tram(self):
        r = P("Phenazone 4g/100g (4%); Lidocaine hydrochloride 1g/100g (1%)")
        a, b = r.ingredients
        assert (a.amount, a.per_amount, a.per_unit) == (Decimal("4"), Decimal("100"), "g")
        assert a.equivalents[0].alternative and b.equivalents[0].alternative
        idx = idx_of(("O", "Phenazone 4g/100g (4%); Lidocaine hydrochloride 1g/100g (1%)", ""))
        assert match(idx, "Phenazone + Lidocaine hydrochloride", "4%; 1%").status == "MATCH"

    def test_augmentin_es_mau_so_tu_tien_to_va_bo_ty_le(self):
        t = ("Sau khi hoàn nguyên, mỗi 5 mL hỗn dịch thuốc chứa 600mg amoxicillin (dưới dạng amoxicillin trihydrate) "
             "và 42,9mg acid clavulanic (dưới dạng kali clavulanate), tỷ lệ 14:1")
        r = P(t, "")
        assert [(i.name, i.amount, i.per_amount, i.per_unit) for i in r.ingredients] == [
            ("amoxicillin", Decimal("600"), Decimal("5"), "ml"), ("acid clavulanic", Decimal("42.9"), Decimal("5"), "ml")]

    def test_feiba_don_vi_U(self):
        r = P("1 lọ feiba 500U sau khi pha (thể tích hoàn nguyên: 20ml): Factor VIII Inhibitor Bypassing Activity 500U", "500 U")
        assert amounts(r) == [("Factor VIII Inhibitor Bypassing Activity", Decimal("500"), "u")]


class TestHoC:
    DAFLON = ("Phân đoạn flavonoid vi hạt tinh chế ứng với: Diosmin 90% 450mg; Các flavonoid biểu thị bằng hesperidin 10% 50mg", "450mg; 50mg")
    HENEX = ("Phân đoạn flavonoid tinh khiết dạng vi hạt chứa diosmin và hesperidin (9:1) (tương ứng Diosmin 450mg; Hesperidin 50 mg) 500mg", "450mg + 50mg")

    def test_daflon_va_henex_ra_diosmin_hesperidin(self):
        for k, l in (self.DAFLON, self.HENEX):
            assert [(i.name, i.amount) for i in P(k, l).ingredients] == [("Diosmin", Decimal("450")), ("Hesperidin", Decimal("50"))]

    def test_nhu_cau_that_hsmt_r58(self):
        idx = idx_of(("DAF", *self.DAFLON))
        assert match(idx, "Diosmin + hesperidin", "450mg; 50mg").status == "MATCH"
        assert match(idx, "Diosmin + hesperidin", "900mg; 100mg").status == "FOUND_NAME"


class TestKhongHoiQuy:
    def test_phan_tram_khong_bi_coi_la_dau_tach_hoat_chat(self):
        r = P("Hỗn dịch Flora GLO Lutein 20% Dầu Safflower salad + Sáp ong phụ gia thực phẩm; Lutein 20mg", "20mg")
        assert [i.name for i in r.ingredients][0].startswith("Hỗn dịch Flora GLO Lutein")
        assert len(r.ingredients) == 3

    def test_khoi_luong_trong_ngoac_khong_bi_cat(self):
        r = P("Ceftriaxon (dưới dạng 2386mg Ceftriaxon natri)", "2000mg")
        assert [i.name for i in r.ingredients] == ["Ceftriaxon"]


class TestMembersV2:
    def test_vac_xin_bo_tien_to_va_hieu_luc(self):
        m = members_of("Mỗi liều 0,5ml chứa: Giải độc tố bạch hầu ≥ 2 IU; Giải độc tố uốn ván ≥ 20 IU")
        assert m == ["Giải độc tố bạch hầu", "Giải độc tố uốn ván"]

    def test_dinh_duong_lay_nhan_bo_tinh_tren(self):
        m = members_of("Tiêu chí kỹ thuật cơ bản: Tính trên 100ml - Năng lượng: 130kcal - Protein: 5g - Chất béo: 3g")
        assert m == ["Năng lượng", "Protein", "Chất béo"]

    def test_ghi_chu_trong_ngoac_khong_thanh_hoat_chat(self):
        assert members_of("Zinc Oxide (nano), Niacinamide (dưới dạng amid)") == ["Zinc Oxide (nano)", "Niacinamide"]


class TestRuleDacThuHoDeH:
    def test_file_rule_that_co_du_ho(self):
        rules = load_rules()
        assert len(rules[0].equals) >= 40 and len(rules[0].products) == 6

    def test_san_pham_khong_co_hoat_chat_nhan_theo_ma_va_khong_the_khop(self):
        rule = load_rules()[0]
        code = rule.products[0]
        assert rule.applies_to(None, code) and not rule.applies_to(None, "00000000")
        sp = SpecialEntry(code, "Neoretin", "Neoretin", "30ml", rule, members_of(None))
        assert sp.members == []
        assert match_row(P("Glycerin", "5%"), MasterIndex([], {}, [sp]), 0.97, 0.8).status == "NO_MATCH"

    def test_vitamin_dung_chung_khop_nhieu_san_pham_kem_canh_bao(self):
        # HỆ QUẢ ĐÃ ĐO (người dùng chốt đưa họ D vào rule): 'Vitamin C 1g' khớp Elevit/Berocca
        rule = SpecialRule("SPECIAL_ANY_ONE", equals=("Vitamin C, Vitamin E, Acid folic",))
        sp = SpecialEntry("EL", "Elevit", "Vitamin C, Vitamin E, Acid folic", None, rule,
                          members_of("Vitamin C, Vitamin E, Acid folic"))
        r = match_row(P("Vitamin C", "1g"), MasterIndex([], {}, [sp]), 0.97, 0.8)
        assert r.status == "REVIEW" and any("user cần XÁC NHẬN" in w for w in r.warnings)


class TestHoSoDaiDien:
    SMOF250 = Representative("21249683", "Nhũ dịch lipid", "20%", "250ml")
    SMOF100 = Representative("21242683", "Nhũ dịch lipid", "20%", "100ml")

    def test_hso_bóc_bang_dung_parser_thuong(self):
        p = parse_representative(self.SMOF250)
        assert (p.ingredients[0].name, p.ingredients[0].amount, p.ingredients[0].unit) == ("Nhũ dịch lipid", Decimal("20"), "%")
        assert (p.pack_amount, p.pack_unit) == (Decimal("250"), "ml") and p.parse_source == "representative"

    def test_hsmt_r117_khop_va_quy_cach_xep_hang(self):
        es = []
        for rep in (self.SMOF100, self.SMOF250):
            p = parse_representative(rep)
            es.append(MasterEntry(rep.product, rep.product, "…", "…", p, [norm_key(i.name) for i in p.ingredients]))
        r = match(MasterIndex(es), "Nhũ dịch lipid", "20%, 250ml")
        assert r.status == "MATCH" and r.candidates[0].product_code == "21249683"
        assert {c.product_code for c in r.candidates if c.score == 1.0} == {"21249683", "21242683"}   # 100ml chỉ bị hạ hạng
        assert match(MasterIndex(es), "Nhũ dịch lipid", "10%, 250ml").status == "FOUND_NAME"

    def test_file_that_co_3_ho_so_va_chi_dung_so_ghi_ro(self):
        reps = load_representatives()
        assert set(reps) >= {"21242683", "21249683", "21242680"}
        assert reps["21242680"].strength == "8%"          # ghi rõ trong tên; KHÔNG phải 9,05 do cộng

    def test_luu_db_dung_nguon_va_1_dong_cho_ma_dac_thu(self):
        rule = load_rules()[0]
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        init_schema(conn)
        conn.execute("INSERT INTO ImportLog VALUES (1,'t','p','h','s',4,'{}',3,3,0,NULL)")
        h = rule.products[0]
        conn.executemany("INSERT INTO ProductMaster VALUES (?,?,?,?,?,1)", [
            ("21249683", "Smoflipid 20% inf 250ml", "Dầu đậu nành tinh chế; triglycerid mạch trung bình", "(15g + 15g)/250ml", 4),
            (h, "Neoretin", None, "30ml", 5),
            ("NORMAL", "Norvasc", "Amlodipin", "5mg", 6)])
        normalize_master(conn)
        src = {r["ProductCode"]: r["ParseSource"] for r in conn.execute("SELECT ProductCode, ParseSource FROM MasterIngredient")}
        assert src["21249683"] == "representative" and src[h] == "special_rule" and src["NORMAL"] == "regex"
        assert conn.execute("SELECT COUNT(*) FROM MasterIngredient WHERE ProductCode=?", (h,)).fetchone()[0] == 1
        assert conn.execute("SELECT Members FROM MasterSpecialRule WHERE ProductCode=?", (h,)).fetchone()[0] == "[]"
