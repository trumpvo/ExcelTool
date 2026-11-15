"""Test các cổng chặn của matcher."""
from src.core.matcher import MasterEntry, MasterIndex, score_pair
from src.core.models import ST_FOUND, ST_MATCH, ST_NO_MATCH
from src.core.normalize import norm_key
from src.core.parser import parse_row


def entry(code, ing, st):
    p = parse_row(0, 1, ing, st)
    return MasterEntry(code, f"SP {code}", ing, st, p,
                       [norm_key(i.name) for i in p.ingredients])


def test_gate_so_thanh_phan():
    row = parse_row(0, 1, "Amlodipin + Lisinopril", "5mg; 10mg")
    c = score_pair(row, entry("X", "Amlodipin", "5mg"), {})
    assert c.score == 0.0 and "số thành phần lệch" in c.reasons[0]


def test_gate_ham_luong_lech_luon_duoi_nguong():
    row = parse_row(0, 1, "Amlodipin", "10mg")
    c = score_pair(row, entry("X", "Amlodipin", "5mg"), {})
    assert c.score < 0.5          # không bao giờ lên tới vùng REVIEW


def test_ten_va_ham_luong_khop_het():
    row = parse_row(0, 1, "Amlodipin", "5mg")
    c = score_pair(row, entry("X", "Amlodipin", "5mg"), {})
    assert c.score == 1.0


def test_khac_don_vi_cung_gia_tri_van_khop():
    row = parse_row(0, 1, "Levothyroxine", "0,05mg")
    c = score_pair(row, entry("X", "Levothyroxine", "50mcg"), {})
    assert c.score == 1.0


def test_bien_the_latin_viet_tu_khop():
    """Ngoại lệ DUY NHẤT được tự động chấp nhận: Latin hoá VN <-> INN."""
    row = parse_row(0, 1, "Amlodipin", "5mg")
    assert score_pair(row, entry("X", "Amlodipine", "5mg"), {}).score == 1.0


def test_lech_dang_muoi_la_KHAC_TEN():
    """Người dùng chốt: sai tên hoạt chất là reject, trừ Latin/Việt.

    'Metformin' và 'Metformin hydrochloride' là HAI tên khác nhau.
    """
    row = parse_row(0, 1, "Metformin", "500mg")
    c = score_pair(row, entry("X", "Metformin hydrochloride", "500mg"), {})
    assert c.score < 0.5
    assert any("tên khác" in r for r in c.reasons)


def test_lech_dang_muoi_duoc_cuu_boi_AliasMap():
    """Nhưng nếu đã có người duyệt và ghi vào AliasMap thì khớp tuyệt đối."""
    row = parse_row(0, 1, "Metformin", "500mg")
    e = entry("X", "Metformin hydrochloride", "500mg")
    alias = {"metformin": {"metformin hydrochloride"},
             "metformin hydrochloride": {"metformin"}}
    assert score_pair(row, e, alias).score == 1.0


def test_hai_thuoc_khac_nhau_khong_bao_gio_khop():
    row = parse_row(0, 1, "Cefixim", "200mg")
    assert score_pair(row, entry("X", "Cefuroxim", "200mg"), {}).score < 0.5


class TestInputIncomplete:
    """Input thiếu thông tin phải báo rõ, KHÔNG được gộp vào NO_MATCH."""

    def _run(self, conn, d, e):
        from src.core.matcher import MasterIndex, match_row
        from src.core.parser import parse_row
        idx = MasterIndex.from_db(conn)
        return match_row(parse_row(0, 1, d, e), idx, 0.9, 0.6)

    def test_thieu_ham_luong_ten_co_trong_master(self, master_conn):
        from src.core.models import ST_INCOMPLETE
        r = self._run(master_conn, "Amlodipin", "")
        assert r.status == ST_INCOMPLETE
        assert r.warnings[0].startswith("INPUT THIẾU HÀM LƯỢNG")
        assert "có trong master" in r.warnings[0]
        assert r.final_label() == "INPUT THIẾU THÔNG TIN"

    def test_thieu_ham_luong_ten_khong_co_trong_master(self, master_conn):
        from src.core.models import ST_INCOMPLETE
        r = self._run(master_conn, "Bacillus clausii", "2 tỷ bào tử/g")
        assert r.status == ST_INCOMPLETE

    def test_du_thong_tin_van_no_match_binh_thuong(self, master_conn):
        from src.core.models import ST_NO_MATCH
        assert self._run(master_conn, "Amlodipin", "10mg").status == ST_FOUND
