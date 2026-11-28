"""Cột Cảnh báo mở đầu bằng tóm tắt theo thứ tự ưu tiên (người dùng chốt 2026-11-22):
1) HOẠT CHẤT khớp tới đâu  2) HÀM LƯỢNG — chỉ xét khi hoạt chất khớp (hoặc chỉ khác dạng muối)."""
from src.core.matcher import MasterEntry, MasterIndex, match_row
from src.core.models import ST_FOUND, ST_MATCH, ST_NO_MATCH, ST_REVIEW
from src.core.normalize import norm_key
from src.core.parser import parse_row


def entry(code, ing, st):
    p = parse_row(0, 1, ing, st)
    return MasterEntry(code, f"SP {code}", ing, st, p, [norm_key(i.name) for i in p.ingredients])


def run(masters, ing, st):
    return match_row(parse_row(0, 1, ing, st), MasterIndex(masters), 0.97, 0.80)


def test_khop_hoan_toan():
    r = run([entry("A", "Atorvastatin", "20mg")], "Atorvastatin", "20mg")
    assert r.status == ST_MATCH
    assert r.match_summary() == ["Hoạt chất: khớp hoàn toàn", "Hàm lượng: khớp (20mg)"]
    assert r.to_row()["warnings"] == ""                       # Khớp: cột Cảnh báo để trống
    assert r.detail_warnings()[:2] == r.match_summary()      # khung chi tiết vẫn đủ


def test_khac_cach_viet_va_thu_tu_theo_input():
    r = run([entry("A", "Amoxicillin + Acid clavulanic", "875mg + 125mg")],
            "Amoxicilin + acid clavulanic", "875mg + 125mg")
    assert r.match_summary() == ["Hoạt chất: khớp (khác cách viết: Amoxicilin ~ Amoxicillin)",
                                 "Hàm lượng: khớp (875mg + 125mg)"]


def test_sai_hoat_chat_thi_khong_xet_ham_luong():
    r = run([entry("A", "Amlodipin", "5mg")], "Amlodipin + lisinopril", "5mg + 10mg")
    assert r.status == ST_NO_MATCH
    assert r.match_summary() == ["Hoạt chất: chỉ khớp 1/2 hoạt chất của input (Amlodipin); master có 1 hoạt chất",
                                 "Hàm lượng: không xét (hoạt chất chưa khớp)"]


def test_khong_co_trong_master():
    r = run([entry("A", "Amlodipin", "5mg")], "Acetyl leucin", "500mg")
    assert r.status == ST_NO_MATCH and not r.candidates
    assert r.match_summary() == ["Hoạt chất: không có trong master"]


def test_ten_dung_ham_luong_khac():
    r = run([entry("A", "Amlodipin", "5mg")], "Amlodipin", "10mg")
    assert r.status == ST_FOUND
    assert r.match_summary() == ["Hoạt chất: khớp hoàn toàn", "Hàm lượng: KHÁC (input 10mg vs master 5mg)"]


def test_chi_khac_dang_muoi_van_xet_ham_luong():
    r = run([entry("A", "Metoprolol succinat", "47,5mg")], "Metoprolol", "47,5mg")
    assert r.status == ST_FOUND
    assert r.match_summary() == ["Hoạt chất: chỉ khác dạng muối (Metoprolol ~ Metoprolol succinat)",
                                 "Hàm lượng: khớp (47.5mg)"]


def test_tong_vs_nong_do_can_kiem_tay():
    r = run([entry("A", "Rifamycin", "600mg")], "Rifamycin", "600mg/15ml")
    assert r.match_summary()[1].startswith("Hàm lượng: khớp nhưng CẦN KIỂM TAY quy cách")


def test_tom_tat_theo_ung_vien_nguoi_dung_chon():
    r = run([entry("A", "Amlodipin", "5mg"), entry("B", "Amlodipin", "10mg")], "Amlodipin", "5mg")
    assert r.match_summary()[1] == "Hàm lượng: khớp (5mg)"
    r.chosen_code = "B"
    assert r.match_summary()[1] == "Hàm lượng: KHÁC (input 5mg vs master 10mg)"


def test_da_xac_nhan_thi_canh_bao_chi_con_dong_nguoi_dung_xac_nhan():
    r = run([entry("A", "Amlodipin", "5mg"), entry("B", "Amlodipin", "10mg")], "Amlodipin", "20mg")
    assert r.status == ST_FOUND
    r.review_decision, r.chosen_code = "ACCEPT", "B"
    assert r.display_warnings() == ["User đã xác nhận: B-SP B"]
    assert r.to_row()["warnings"] == "User đã xác nhận: B-SP B"
    assert r.to_row()["final"] == "ĐÃ XÁC NHẬN"
    assert r.detail_warnings()[0] == "Hoạt chất: khớp hoàn toàn"     # khung chi tiết vẫn đủ thông tin
    r.review_decision, r.chosen_code = "DEFER", None
    assert r.display_warnings()[0] == "Hoạt chất: khớp hoàn toàn"


def test_can_kiem_tay_vao_can_duyet_va_van_hien_canh_bao():
    r = run([entry("A", "Rifamycin", "600mg")], "Rifamycin", "600mg/15ml")
    assert r.status == ST_REVIEW
    assert r.match_summary()[1].startswith("Hàm lượng: khớp nhưng CẦN KIỂM TAY")
    assert any("CẦN KIỂM TAY" in w for w in r.display_warnings())


def test_khop_bo_canh_bao_phu():
    # 'Đã tách quy cách' là cảnh báo của parser — dòng Khớp không hiện
    r = run([entry("A", "Levofloxacin", "500mg/100ml")], "Levofloxacin", "500mg/100ml, 100ml")
    assert r.status == ST_MATCH and r.warnings == ["PACK_SIZE_EXTRACTED"]
    assert r.display_warnings() == []
    assert "PACK_SIZE_EXTRACTED" in r.detail_warnings()        # khung chi tiết vẫn có


def test_canh_bao_trung_san_pham_giua_cac_dong_khop():
    from src.ui.style import dup_note, duplicate_matches
    m = [entry("OFLO", "Ofloxacin", "15mg/5ml"), entry("X", "Amlodipin", "5mg"), entry("Y", "Amlodipin", "10mg")]
    a = run(m, "Ofloxacin", "15mg/5ml"); a.source_row = 12
    b = run(m, "Ofloxacin", "3mg/ml"); b.source_row = 30
    c = run(m, "Amlodipin", "20mg"); c.source_row = 40          # Tìm thấy tên, chưa quyết -> không tính
    assert (a.status, b.status) == (ST_MATCH, ST_MATCH)
    dup = duplicate_matches([a, b, c])
    assert dup == {"OFLO": [12, 30]}
    assert dup_note(a, dup) == "TRÙNG SẢN PHẨM OFLO: cũng khớp ở dòng 30 — kiểm tra lại"
    assert dup_note(c, dup) is None
    # người dùng xác nhận c vào sản phẩm X -> chưa trùng; xác nhận thêm 1 dòng nữa vào X -> trùng
    c.review_decision, c.chosen_code = "ACCEPT", "X"
    d = run(m, "Amlodipin", "20mg"); d.source_row = 41
    d.review_decision, d.chosen_code = "ACCEPT", "X"
    assert duplicate_matches([a, b, c, d]) == {"OFLO": [12, 30], "X": [40, 41]}


def test_nhieu_dong_tu_khop_cung_san_pham_vao_can_duyet():
    from src.core.matcher import mark_duplicate_matches
    m = [entry("SYM60", "Budesonid, Formoterol", "160mcg; 4,5mcg")]
    a = run(m, "Budesonid, Formoterol", "160mcg; 4,5mcg"); a.source_row = 76
    b = run(m, "Budesonid, Formoterol", "160mcg; 4,5mcg"); b.source_row = 77
    c = run([entry("X", "Atorvastatin", "20mg")], "Atorvastatin", "20mg"); c.source_row = 80
    assert (a.status, b.status, c.status) == (ST_MATCH, ST_MATCH, ST_MATCH)
    assert mark_duplicate_matches([a, b, c]) == 2
    assert (a.status, b.status, c.status) == (ST_REVIEW, ST_REVIEW, ST_MATCH)
    assert a.matched_code is None and a.chosen_candidate().product_code == "SYM60"
    assert a.warnings[0] == "TRÙNG SẢN PHẨM SYM60: cũng khớp ở dòng 77 — kiểm tra lại"
    assert a.display_warnings()[0].startswith("Hoạt chất:") and a.warnings[0] in a.display_warnings()


def test_san_pham_trung_cung_hoat_chat_cung_ham_luong():
    m = [entry("21204908", "Rivaroxaban", "15mg"), entry("21269542", "Rivaroxaban", "15mg"),
         entry("21199213", "Rivaroxaban", "20mg")]
    r = run(m, "Rivaroxaban", "15 mg")
    assert r.status == ST_MATCH and r.matched_code == "21204908"
    assert [c.product_code for c in r.tied_best()] == ["21204908", "21269542"]
    r.review_decision, r.chosen_code = "ACCEPT", "21269542"      # người dùng đã chọn -> không còn "trùng"
    assert r.tied_best() == []
    one = run([entry("A", "Atorvastatin", "20mg")], "Atorvastatin", "20mg")
    assert one.tied_best() == []


def test_xac_nhan_nhieu_san_pham_trung():
    m = [entry("21204908", "Rivaroxaban", "15mg"), entry("21269542", "Rivaroxaban", "15mg")]
    r = run(m, "Rivaroxaban", "15mg")
    r.review_decision, r.chosen_code, r.chosen_codes = "ACCEPT", "21204908", ["21204908", "21269542"]
    assert [c.product_code for c in r.chosen_candidates()] == ["21204908", "21269542"]
    assert r.display_warnings() == ["User đã xác nhận: 21204908-SP 21204908; 21269542-SP 21269542"]
