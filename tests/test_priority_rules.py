"""Thứ tự ưu tiên, % ≡ mg/ml, muối phức hợp, và rule đặc thù mỹ phẩm.

Ca test lấy nguyên văn từ master (products.xlsx) do người dùng nêu.
"""
import json
import sqlite3
from decimal import Decimal

from src.core.master_normalizer import normalize_master
from src.core.matcher import (
    MasterEntry, MasterIndex, SpecialEntry, _quantity_matches, match_row,
)
from src.core.models import Ingredient
from src.core.normalize import find_quantities, norm_key
from src.core.parser import W_COLUMN_CONFLICT, parse_row
from src.core.special_rules import SpecialRule, load_rules, members_of, rule_for
from src.db import init_schema


def entry(code, d, e):
    p = parse_row(0, 1, d, e)
    return MasterEntry(code, f"SP {code}", d, e, p, [norm_key(i.name) for i in p.ingredients])


def match(idx, d, e, th=0.97):
    return match_row(parse_row(0, 0, d, e), idx, th, 0.80)


IOPRO = [
    entry("50ml",  "Iopromide", "623,4mg/ml (tương ứng với 300mg Iod), 50ml"),
    entry("100ml", "Iopromide", "623,4mg/ml (tương ứng với 300mg Iod), 100ml"),
    entry("500ml", "Iopromide", "623,4mg/ml (tương ứng với 300mg Iod), 500ml"),
    entry("370",   "Iopromide", "768,86 mg/ml (tương ứng với 370mg Iod), 100ml"),
]


class TestThuTuUuTien:
    """tiên quyết: hàm lượng chính · ưu tiên 1: mốc quy đổi · ưu tiên 2: quy cách."""

    def test_parse_ca_cua_nguoi_dung(self):
        r = parse_row(0, 1, "Iopromide", "623,4mg/ml (tương ứng với 300mg Iod), 50ml")
        i = r.ingredients[0]
        assert (i.amount, i.per_amount, i.per_unit) == (Decimal("623.4"), Decimal("1"), "ml")
        assert (i.equivalents[0].amount, i.equivalents[0].per_amount) == (Decimal("300"), Decimal("1"))
        assert (r.pack_amount, r.pack_unit) == (Decimal("50"), "ml")     # KHÔNG còn là mẫu số

    def test_tien_quyet_ham_luong_chinh_lech_la_loai(self):
        idx = MasterIndex(IOPRO)
        r = match(idx, "Iopromide", "768,86mg/ml, 100ml")
        assert r.candidates[0].product_code == "370"
        assert all(c.score < 0.5 for c in r.candidates if c.product_code in ("50ml", "100ml", "500ml"))

    def test_uu_tien_2_quy_cach_xep_hang_nhung_khong_loai(self):
        r = match(MasterIndex(IOPRO), "Iopromide", "623,4mg/ml, 100ml")
        assert r.status == "MATCH" and r.candidates[0].product_code == "100ml"
        others = {c.product_code: c for c in r.candidates}
        for code in ("50ml", "500ml"):
            assert others[code].score == 1.0 and others[code].pack_rank == 0   # hạ hạng, KHÔNG loại

    def test_quy_cach_khong_co_trong_master_vao_can_duyet(self):
        # Luật 2026-11-28: có cảnh báo quy cách khác -> CẦN DUYỆT (trước đây MATCH kèm cảnh báo)
        r = match(MasterIndex(IOPRO), "Iopromide", "623,4mg/ml, 250ml")
        assert r.status == "REVIEW" and r.candidates[0].score == 1.0
        assert any("Quy cách" in w for w in r.warnings)

    def test_uu_tien_1_moc_quy_doi_xep_hang(self):
        idx = MasterIndex([entry("A", "Iohexol", "100mg/ml (tương ứng với 50mg Iod)"),
                           entry("B", "Iohexol", "100mg/ml (tương ứng với 70mg Iod)")])
        r = match(idx, "Iohexol", "100mg/ml (tương ứng với 70mg Iod)")
        assert [c.product_code for c in r.candidates[:2]] == ["B", "A"]
        assert (r.candidates[0].eq_rank, r.candidates[1].eq_rank) == (2, 0)
        assert r.candidates[1].score == 1.0                      # chỉ hạ hạng

    def test_chi_khop_qua_moc_quy_doi_KHONG_BAO_GIO_tu_MATCH(self):
        idx = MasterIndex(IOPRO)
        r = match(idx, "Iopromide", "300mg/ml")
        assert r.status == "REVIEW" and r.candidates[0].needs_review
        # kể cả khi người dùng hạ ngưỡng MATCH xuống thấp
        assert match(idx, "Iopromide", "300mg/ml", th=0.5).status == "REVIEW"


class TestPhanTramBangMgMl:
    def ing(self, a, u, pa=None, pu=None):
        return Ingredient(name="X", amount=Decimal(a), unit=u,
                          per_amount=None if pa is None else Decimal(pa), per_unit=pu)

    def test_quy_doi(self):
        assert _quantity_matches(self.ing("1", "%"), self.ing("10", "mg", "1", "ml"))
        assert _quantity_matches(self.ing("10", "%"), self.ing("100", "mg", "1", "ml"))
        assert _quantity_matches(self.ing("1", "%"), self.ing("1", "%"))

    def test_khac_gia_tri_khong_khop(self):
        assert not _quantity_matches(self.ing("1", "%"), self.ing("2", "%"))
        assert not _quantity_matches(self.ing("1", "%"), self.ing("20", "mg", "1", "ml"))

    def test_phan_tram_khong_khop_voi_ham_luong_TONG(self):
        assert not _quantity_matches(self.ing("1", "%"), self.ing("10", "mg"))   # R10

    def test_parse_10_phan_tram_250ml(self):
        r = parse_row(0, 1, "Nhũ tương dầu đậu nành", "10% 250ml")
        assert (r.ingredients[0].amount, r.ingredients[0].unit) == (Decimal("10"), "%")
        assert (r.pack_amount, r.pack_unit) == (Decimal("250"), "ml")

    def test_ve_sau_dau_gach_cheo_cua_phan_tram_la_quy_cach(self):
        for raw, pack in [("5%/5g", "5"), ("5%/250ml", "250")]:
            r = parse_row(0, 1, "Aciclovir", raw)
            assert r.ingredients[0].per_amount is None
            assert r.pack_amount == Decimal(pack)

    def test_hai_cach_viet_deu_dung(self):
        idx = MasterIndex([entry("P1", "Propofol", "1% (10mg/ml)"),
                           entry("P2", "Propofol", "10mg/ml (1% w/v)"),
                           entry("L10", "Nhũ tương dầu đậu nành", "10% 250ml")])
        for e in ("1%", "10mg/ml"):
            r = match(idx, "Propofol", e)
            assert r.status == "MATCH" and {c.product_code for c in r.candidates if c.score == 1.0} == {"P1", "P2"}
        assert match(idx, "Nhũ tương dầu đậu nành", "100mg/ml, 250ml").status == "MATCH"
        assert match(idx, "Propofol", "2%").status == "FOUND_NAME"


class TestMuoiPhucHop:
    K = "Sacubitril và Valsartan (dưới dạng muối phức hợp sacubitril valsartan natri)"
    L = "48,6mg và 51,4mg (dưới dạng muối phức hợp sacubitril valsartan natri 113,103mg)"

    def test_hai_hoat_chat_hai_ham_luong(self):
        r = parse_row(0, 1, self.K, self.L)
        assert [i.name for i in r.ingredients] == ["Sacubitril", "Valsartan"]
        assert [i.amount for i in r.ingredients] == [Decimal("48.6"), Decimal("51.4")]

    def test_muoi_phuc_hop_chung_va_khoi_luong_muoi_khong_phai_ham_luong(self):
        for i in parse_row(0, 1, self.K, self.L).ingredients:
            assert i.salt_form == "muối phức hợp sacubitril valsartan natri"
            assert i.salt_amount == Decimal("113.103")

    def test_khoi_luong_muoi_trong_cot_hoat_chat_khong_gay_mau_thuan(self):
        r = parse_row(0, 1, "Ceftriaxon (dưới dạng 2386mg Ceftriaxon natri)", "2000mg")
        assert r.ingredients[0].amount == Decimal("2000")
        assert r.ingredients[0].salt_amount == Decimal("2386")
        assert W_COLUMN_CONFLICT not in r.warnings

    def test_doi_thu_tu_van_khop(self):
        idx = MasterIndex([entry("U50", self.K, "24,3mg và 25,7mg (dưới dạng muối phức hợp sacubitril valsartan natri 56,551mg)")])
        assert match(idx, "Valsartan + Sacubitril", "25,7mg; 24,3mg").status == "MATCH"
        assert match(idx, "Sacubitril + Valsartan", "24,3mg; 51,4mg").status == "FOUND_NAME"


POLY = ("Polypodium leucotomos 240mg, Vit C, Vit B3, Vit E, N-acetyl cysteine, "
        "Gluco-oligosaccharides, Inuline")
CYC = "Cyclic, Polymeric siloxanes, vitamin C ester"
TOCO = ("Tocopherol, Sodium Ascorbyl Phosphate, Tocopheryl Acetate, Niacinamide, "
        "Panthenol, Biotin, Pyridoxin HCl, Citric Acid")
SALI = "Salicylic Acid, Coco Betain, Zinc Pirithione, Citric Acid"
NEO = ("Vit E, Retinol, Zea Mays Starch, Deschampsia Antartica Leaf Extract, "
       "Hydroxypinacolone Retinoate, Vit C, Glycerin")
CANES = ("Purified water, propylene glycol, lactic acid, methylhydroxypropyl cellulose, "
         "sodium lactate, glycogen, pH3.8")
PRODUCTS = {"HELIO": (POLY, "30 vien"), "G7": (CYC, "7g"), "G15": (CYC, "15g"),
            "TOCO": (TOCO, "200ml"), "SALI": (SALI, "125ml"),
            "NEO": (NEO, ""), "CANES": (CANES, "5ml")}
RULE = SpecialRule("SPECIAL_ANY_ONE", equals=(POLY, CYC, TOCO, SALI, NEO, CANES))


def special_index():
    out = []
    for code, (k, l) in PRODUCTS.items():
        q = find_quantities(l)
        out.append(SpecialEntry(code, f"SP {code}", k, l, RULE, members_of(k),
                                q[0]["amount"] if q else None, q[0]["unit"] if q else None))
    return MasterIndex([], {}, out)


class TestRuleDacThu:
    """MỘT loại rule duy nhất: trùng 1 hoạt chất là MATCH, không kiểm tra hàm lượng."""

    def test_danh_sach_hoat_chat_tu_tach_theo_dau_phay(self):
        assert members_of(POLY) == ["Polypodium leucotomos", "Vit C", "Vit B3", "Vit E",
                                    "N-acetyl cysteine", "Gluco-oligosaccharides", "Inuline"]
        assert members_of(CYC) == ["Cyclic", "Polymeric siloxanes", "vitamin C ester"]
        assert members_of(CANES)[-1] == "pH3.8" and len(members_of(CANES)) == 7

    def test_moi_chuoi_trong_danh_sach_deu_nhan_dien_duoc(self):
        for k in (POLY, CYC, TOCO, SALI, NEO, CANES):
            assert RULE.applies_to(k)
        assert not RULE.applies_to("Paracetamol")

    def test_chi_can_trung_1_hoat_chat_thi_vao_can_duyet_kem_canh_bao(self):
        for name, code in [("Vit C", "HELIO"), ("Inuline", "HELIO"),
                           ("Tocopheryl Acetate", "TOCO"), ("Pyridoxin HCl", "TOCO"),
                           ("Zinc Pirithione", "SALI"), ("Coco Betain", "SALI"),
                           ("Glycerin", "NEO"), ("Retinol", "NEO"),
                           ("glycogen", "CANES"), ("pH3.8", "CANES"),
                           ("Polymeric siloxanes", "G7")]:
            r = match(special_index(), name, "999mg")        # hàm lượng bất kỳ: BỎ QUA
            assert r.status == "REVIEW" and r.decided_by == "special_rule", name   # chờ người dùng xác nhận
            assert code in {c.product_code for c in r.candidates if c.score == 1.0}, name
            assert any("user cần XÁC NHẬN" in w for w in r.warnings), name

    def test_hoat_chat_dung_chung_giua_nhieu_san_pham(self):
        r = match(special_index(), "Citric Acid", "")
        assert {c.product_code for c in r.candidates if c.score == 1.0} == {"TOCO", "SALI"}
        r = match(special_index(), "Vit E", "")
        assert {c.product_code for c in r.candidates if c.score == 1.0} == {"HELIO", "NEO"}

    def test_khong_trung_hoat_chat_nao_thi_khong_match(self):
        assert match(special_index(), "Vit D3", "1000IU").status == "NO_MATCH"
        assert match(special_index(), "Paracetamol", "500mg").status == "NO_MATCH"

    def test_input_la_ca_danh_sach_cung_khop(self):
        assert match(special_index(), CYC, "7g").status == "REVIEW"

    def test_quy_cach_chi_xep_hang_khong_loai(self):
        idx = special_index()
        r = match(idx, CYC, "7g")
        assert r.candidates[0].product_code == "G7" and r.candidates[0].pack_rank == 2
        g15 = next(c for c in r.candidates if c.product_code == "G15")
        assert g15.score == 1.0 and g15.pack_rank == 0        # hạ hạng, KHÔNG loại

    def test_file_rule_that(self):
        rules = load_rules()
        assert [r.id for r in rules] == ["SPECIAL_ANY_ONE"]
        for k in (POLY, CYC, TOCO, SALI, NEO, CANES):
            assert rule_for(k, rules) is not None
        assert rule_for("Paracetamol", rules) is None

    def test_luu_db_dung_1_dong_cho_moi_product_code(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        init_schema(conn)
        conn.execute("INSERT INTO ImportLog VALUES (1,'t','p','h','s',4,'{}',2,2,0,NULL)")
        conn.executemany(
            "INSERT INTO ProductMaster VALUES (?,?,?,?,?,1)",
            [("HELIO", "Heliocare", POLY, "30 vien", 4), ("TOCO", "Novophane", TOCO, "200ml", 5),
             ("NORMAL", "Norvasc", "Amlodipin", "5mg", 6)])
        normalize_master(conn)
        for code, n_members in (("HELIO", 7), ("TOCO", 8)):
            n = conn.execute("SELECT COUNT(*) FROM MasterIngredient WHERE ProductCode=?",
                             (code,)).fetchone()[0]
            assert n == 1                                    # KHÔNG phải 7-8 dòng
            sr = conn.execute("SELECT * FROM MasterSpecialRule WHERE ProductCode=?",
                              (code,)).fetchone()
            assert sr["RuleType"] == "ANY_ONE" and sr["SkipStrength"] == 1
            assert len(json.loads(sr["Members"])) == n_members
        assert conn.execute("SELECT StrengthRaw FROM MasterSpecialRule WHERE ProductCode='HELIO'"
                            ).fetchone()[0] == "30 vien"
        assert conn.execute("SELECT COUNT(*) FROM MasterSpecialRule WHERE ProductCode='NORMAL'"
                            ).fetchone()[0] == 0
