"""Cùng dữ liệu -> cùng kết quả, bất kể thứ tự master hay PYTHONHASHSEED.

Lỗi cũ: nhiều sản phẩm hoà tuyệt đối (cùng tên, cùng hàm lượng, cùng điểm) thì thứ tự ứng viên đi theo
thứ tự duyệt set trong MasterIndex.candidates_for -> mỗi lần chạy có thể ra MÃ SẢN PHẨM KHỚP khác nhau.
Nay hoà tuyệt đối thì xếp theo mã sản phẩm tăng dần.
"""
import itertools

from src.core.matcher import MasterEntry, MasterIndex, match_row
from src.core.models import ST_MATCH
from src.core.normalize import norm_key
from src.core.parser import parse_row


def entry(code, ing, st):
    p = parse_row(0, 1, ing, st)
    return MasterEntry(code, f"SP {code}", ing, st, p, [norm_key(i.name) for i in p.ingredients])


def test_hoa_tuyet_doi_xep_theo_ma_san_pham():
    # cùng hoạt chất + hàm lượng, viết theo 3 cách được coi là cùng tên -> 3 khoá blocking khác nhau
    masters = [entry("P300", "Amlodipine", "5mg"), entry("P100", "Amlodipin", "5mg"),
               entry("P200", "amlodipin", "5mg")]
    seen = set()
    for order in itertools.permutations(masters):
        res = match_row(parse_row(0, 1, "Amlodipin", "5mg"), MasterIndex(list(order)), 0.97, 0.80)
        assert res.status == ST_MATCH
        seen.add((res.matched_code, tuple(c.product_code for c in res.candidates)))
    assert seen == {("P100", ("P100", "P200", "P300"))}
