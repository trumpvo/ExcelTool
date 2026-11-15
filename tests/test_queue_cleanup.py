"""Dọn hàng đợi cuối: số có dấu phẩy theo đơn vị, tên hóa học có số, các ca tổ hợp.

Mọi ca lấy nguyên văn từ master/HSMT.
"""
import sqlite3
from decimal import Decimal

import pytest

from src.core.master_normalizer import normalize_master
from src.core.matcher import MasterEntry, MasterIndex, match_row
from src.core.normalize import W_THREE_DIGIT, find_quantities, norm_key
from src.core.parser import parse_row
from src.db import init_schema


def P(d, e):
    return parse_row(0, 1, d, e)


def idx_of(*pairs):
    es = []
    for code, d, e in pairs:
        p = P(d, e)
        es.append(MasterEntry(code, code, d, e, p, [norm_key(i.name) for i in p.ingredients]))
    return MasterIndex(es)


class TestDauPhayTheoDonVi:
    @pytest.mark.parametrize("raw,expect", [
        ("750,000 IU", "750000"), ("65,000IU", "65000"), ("100,000 UI", "100000"),
        ("1,000,000 IU", "1000000"),
    ])
    def test_iu_la_hang_nghin(self, raw, expect):
        q = find_quantities(raw)[0]
        assert q["amount"] == Decimal(expect) and q["unit"] == "iu"
        assert W_THREE_DIGIT not in q["warnings"]

    @pytest.mark.parametrize("raw,expect,unit", [
        ("5,390mg", "5.390", "mg"), ("11,120mg", "11.120", "mg"), ("113,103mg", "113.103", "mg"),
        ("1,075g", "1.075", "g"), ("0,125g", "0.125", "g"), ("20,205mg", "20.205", "mg"),
    ])
    def test_khoi_luong_la_so_thap_phan(self, raw, expect, unit):
        q = find_quantities(raw)[0]
        assert q["amount"] == Decimal(expect) and q["unit"] == unit
        assert W_THREE_DIGIT not in q["warnings"]            # đã kiểm trên dữ liệu thật

    def test_spiramycin_metronidazol(self):
        r = P("Spiramycin + Metronidazol", "750,000 iu + 125mg")
        assert [(i.name, i.amount, i.unit) for i in r.ingredients] == [
            ("Spiramycin", Decimal("750000"), "iu"), ("Metronidazol", Decimal("125"), "mg")]

    def test_hsmt_va_master_cung_750000_nen_khop(self):
        idx = idx_of(("G", "Spiramycin + Metronidazol", "750,000 iu + 125mg"))
        r = match_row(P("Spiramycin + Metronidazol", "750,000 IU + 125mg"), idx, 0.97, 0.8)
        assert r.status == "MATCH"
        r = match_row(P("Spiramycin + Metronidazol", "750 IU + 125mg"), idx, 0.97, 0.8)
        assert r.status == "FOUND_NAME"                        # 750 IU ≠ 750.000 IU

    def test_neomycin_nystatin(self):
        r = P("Metronidazol + neomycin + nystatin", "500mg; 65,000IU; 100,000IU")
        assert [i.amount for i in r.ingredients] == [Decimal("500"), Decimal("65000"), Decimal("100000")]


class TestCaToHop:
    def test_regelle_3_hoat_chat_3_ham_luong(self):
        r = P("Polycarbophil 2.00%, Carbomer 974p 4.2%, Mineral Oil 12.90%", "")
        assert [(i.name, i.amount, i.unit) for i in r.ingredients] == [
            ("Polycarbophil", Decimal("2.00"), "%"), ("Carbomer 974p", Decimal("4.2"), "%"),
            ("Mineral Oil", Decimal("12.90"), "%")]

    def test_femoston_1_10_dac_biet_3_hoat_chat_3_ham_luong(self):
        r = P("17β-Estradiol; 17β-Estradiol + dydrogesteron", "1mg; 1mg + 10mg")
        assert [(i.name, i.amount) for i in r.ingredients] == [
            ("17β-Estradiol", Decimal("1")), ("17β-Estradiol", Decimal("1")),
            ("dydrogesteron", Decimal("10"))]

    def test_diane_35_hai_hoat_chat_hai_ham_luong(self):
        r = P("Cyproterone acetate; Ethinylestradiol", "2mg; 0,035mg")
        assert [(i.name, i.amount) for i in r.ingredients] == [
            ("Cyproterone acetate", Decimal("2")), ("Ethinylestradiol", Decimal("0.035"))]

    def test_ivabradine_lay_theo_cot_ham_luong_goc(self):
        for k, l, a in [("Ivabradine (dưới dạng Ivabradine hydrochloride 5,390mg) 5mg", "5mg", "5"),
                        ("Ivabradine (dưới dạng Ivabradine hydrochloride 8,085mg) 7,5mg", "7,5mg", "7.5")]:
            i = P(k, l).ingredients[0]
            assert i.amount == Decimal(a) and i.salt_amount is not None   # muối là ghi chú


class TestHangDoiRong:
    ROWS = [
        ("A", "Femoston", "17β-Estradiol; 17β-Estradiol + dydrogesteron", "1mg; 1mg + 10mg"),
        ("B", "Regelle", "Polycarbophil 2.00%, Carbomer 974p 4.2%, Mineral Oil 12.90%", None),
        ("C", "Imdur", "Isosorbide-5-mononitrate", "60mg"),
        ("D", "Bioflora", "Saccharomyces boulardii CNCM I-745 100mg", "100mg"),
        ("E", "Glogyl", "Spiramycin + Metronidazol", "750,000 iu + 125mg"),
        ("F", "Lixiana", "Edoxaban tosilate (dưới dạng edoxaban 15mg) 20,205mg",
         "Edoxaban tosilate (dưới dạng edoxaban 15mg) 20,205mg"),
        ("G", "Revolade", "Eltrombopag olamine 31,9mg (tương đương 25mg Eltrombopag)", "25mg"),
    ]

    def test_khong_con_dong_nao_phai_duyet(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        init_schema(conn)
        conn.execute("INSERT INTO ImportLog VALUES (1,'t','p','h','s',4,'{}',7,7,0,NULL)")
        conn.executemany("INSERT INTO ProductMaster VALUES (?,?,?,?,?,1)",
                         [(c, n, k, l, 4 + i) for i, (c, n, k, l) in enumerate(self.ROWS)])
        normalize_master(conn)
        bad = conn.execute("SELECT ProductCode,ReviewNote FROM MasterIngredient "
                           "WHERE ReviewStatus='PENDING'").fetchall()
        assert bad == [], [(b["ProductCode"], b["ReviewNote"]) for b in bad]

    def test_so_dung_rieng_trong_ten_van_bi_co(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        init_schema(conn)
        conn.execute("INSERT INTO ImportLog VALUES (1,'t','p','h','s',4,'{}',1,1,0,NULL)")
        conn.execute("INSERT INTO ProductMaster VALUES ('X','x','Vitamin 500','10mg',4,1)")
        normalize_master(conn)
        assert conn.execute("SELECT ReviewStatus FROM MasterIngredient").fetchone()[0] == "PENDING"
