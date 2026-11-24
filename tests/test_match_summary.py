"""Cột Cảnh báo mở đầu bằng tóm tắt theo thứ tự ưu tiên (người dùng chốt 2026-11-22):
1) HOẠT CHẤT khớp tới đâu  2) HÀM LƯỢNG — chỉ xét khi hoạt chất khớp (hoặc chỉ khác dạng muối)."""
from src.core.matcher import MasterEntry, MasterIndex, match_row
from src.core.models import ST_FOUND, ST_MATCH, ST_NO_MATCH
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


def test_khop_chi_giu_canh_bao_can_kiem_tay():
    r = run([entry("A", "Rifamycin", "600mg")], "Rifamycin", "600mg/15ml")
    assert r.status == ST_MATCH
    shown = r.display_warnings()
    assert len(shown) == 1 and "CẦN KIỂM TAY" in shown[0]


def test_khop_bo_canh_bao_phu():
    # 'Đã tách quy cách' là cảnh báo của parser — dòng Khớp không hiện
    r = run([entry("A", "Levofloxacin", "500mg/100ml")], "Levofloxacin", "500mg/100ml, 100ml")
    assert r.status == ST_MATCH and r.warnings == ["PACK_SIZE_EXTRACTED"]
    assert r.display_warnings() == []
    assert "PACK_SIZE_EXTRACTED" in r.detail_warnings()        # khung chi tiết vẫn có
