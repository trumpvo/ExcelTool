"""'%' đi kèm quy cách tính bằng KHỐI LƯỢNG là w/w (người dùng duyệt 2026-11-28).

Ofloxacin 0.3%/3,5g (thuốc mỡ tra mắt, tuýp 3,5g) KHÔNG được khớp OFLOVID 15mg/5ml (dung dịch nhỏ mắt)
dù 0,3% w/v = 3mg/ml = 15mg/5ml. Hai bên cùng ghi '%' thì vẫn so con số như cũ.
"""
from src.core.matcher import MasterEntry, MasterIndex, match_row
from src.core.models import ST_FOUND, ST_MATCH
from src.core.normalize import norm_key
from src.core.parser import parse_row


def entry(code, ing, st):
    p = parse_row(0, 1, ing, st)
    return MasterEntry(code, f"SP {code}", ing, st, p, [norm_key(i.name) for i in p.ingredients])


def run(masters, ing, st):
    return match_row(parse_row(0, 1, ing, st), MasterIndex(masters), 0.97, 0.80)


def test_phan_tram_theo_khoi_luong_khong_bang_mg_ml():
    r = run([entry("OFLO", "Ofloxacin", "15mg/5ml")], "Ofloxacin", "0.3%/3,5g")
    assert r.status == ST_FOUND
    assert r.match_summary()[1] == "Hàm lượng: KHÁC (input 0.3% vs master 15mg/5ml)"


def test_phan_tram_khong_quy_cach_van_la_w_v():
    assert run([entry("OFLO", "Ofloxacin", "15mg/5ml")], "Ofloxacin", "0.3%").status == ST_MATCH
    assert run([entry("OFLO", "Ofloxacin", "15mg/5ml")], "Ofloxacin", "0.3%/5ml").status == ST_MATCH


def test_hai_ben_cung_ghi_phan_tram_van_khop():
    r = run([entry("KEM", "Aciclovir", "5%")], "Aciclovir", "5%/5g")
    assert r.status == ST_MATCH and r.matched_code == "KEM"


def test_phan_tram_w_w_bang_mg_tren_g():
    r = run([entry("MO", "Ofloxacin", "3mg/g")], "Ofloxacin", "0.3%/3,5g")
    assert r.status == ST_MATCH and r.matched_code == "MO"
