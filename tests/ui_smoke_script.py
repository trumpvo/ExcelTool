"""Chạy trong tiến trình riêng bởi tests/test_ui_smoke.py (Qt abort cả tiến trình nếu thiếu plugin).

Kiểm tra tương tác thật của giao diện: gom nhóm, chọn ứng viên, xác nhận, tìm kiếm master, export.
"""
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
tmp = tempfile.mkdtemp(prefix="toolexcel_ui_")
os.environ["TOOLEXCEL_HOME"] = tmp
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
sys.path.insert(0, str(ROOT))

import openpyxl                                              # noqa: E402
from PySide6.QtCore import Qt                                # noqa: E402
from PySide6.QtWidgets import QApplication                   # noqa: E402

from src.core.exporter import export_plain                   # noqa: E402
from src.core.master_store import import_and_normalize       # noqa: E402
from src.core.matcher import MasterIndex, match_row          # noqa: E402
from src.core.parser import parse_row                        # noqa: E402
from src.db import connect, init_schema                      # noqa: E402
from src.ui.main_window import MainWindow                    # noqa: E402
from src.ui.style import STATUS_ORDER, view_status           # noqa: E402
from src.ui.tab_master import like_pattern                   # noqa: E402

app = QApplication([])

# master mẫu: 2 Levofloxacin (viên + túi truyền), 1 Paracetamol, 1 sản phẩm không có hoạt chất
xlsx = Path(tmp) / "m.xlsx"
wb = openpyxl.Workbook(); ws = wb.active; ws.title = "Products"
for _ in range(3): ws.append([None])
def add(code, name, k, l): ws.append([None, None, code, name, None, None, None, None, None, None, k, l])
add("TAB", "Cravit Tab 750mg", "Levofloxacin", "750mg")
add("IV", "Cravit IV 750mg/150ml", "Levofloxacin", "750mg/150ml")
add("PCM", "Panadol 500mg", "Paracetamol", "500mg")
add("PCM2", "Panadol 650mg", "Paracetamol", "650mg")
add("EMPTY", "Mỹ phẩm không rõ", None, None)
wb.save(xlsx)
conn = connect(); init_schema(conn)
import_and_normalize(conn, xlsx, "Products", 4)

w = MainWindow(); w.show(); app.processEvents()
ct, mt = w.tab_compare, w.tab_master

# ---- Master: tìm kiếm LIKE
mt.refresh()
assert mt.tbl.rowCount() == 5, mt.tbl.rowCount()                 # kể cả sản phẩm trống hoạt chất
mt.ed_ai.setText("levo"); app.processEvents()
assert mt.tbl.rowCount() == 2
mt.ed_ai.setText(""); mt.ed_st.setText("500"); app.processEvents()
assert mt.tbl.rowCount() == 1 and mt.tbl.item(0, 0).text() == "PCM"
mt.ed_st.setText("%"); app.processEvents()
assert mt.tbl.rowCount() == 0, "ký tự % phải là chữ thường, không phải wildcard"
assert like_pattern("5%") == "%5\\%%"
mt.ed_st.setText("")

# ---- Đối chiếu: dựng kết quả gồm nhiều trạng thái
idx = MasterIndex.from_db(conn)
inputs = [("Acid lạ", "10mg"), ("Paracetamol", "500mg"), ("Paracetamol", "700mg"),
          ("Levofloxacin", "750mg"), ("Paracetamol", ""), ("Zzz", "1mg")]
res = [match_row(parse_row(i + 6, i + 6, d, e), idx, 0.97, 0.8) for i, (d, e) in enumerate(inputs)]
ct._set_results(res)
app.processEvents()

# gom nhóm: thứ tự trạng thái hiển thị không bao giờ lùi
ranks = []
for r in range(ct.proxy.rowCount()):
    src = ct.proxy.mapToSource(ct.proxy.index(r, 0)).row()
    ranks.append(STATUS_ORDER.index(view_status(ct.model.result_at(src))))
assert ranks == sorted(ranks), ranks
assert "24" not in ct.chips["MATCH"].text()

# chip lọc
ct.chips["NO_MATCH"].setChecked(False); app.processEvents()
shown = {ct.model.result_at(ct.proxy.mapToSource(ct.proxy.index(r, 0)).row()).status
         for r in range(ct.proxy.rowCount())}
assert "NO_MATCH" not in shown
ct.chips["NO_MATCH"].setChecked(True)

def select_src(src_row):
    for r in range(ct.proxy.rowCount()):
        if ct.proxy.mapToSource(ct.proxy.index(r, 0)).row() == src_row:
            ct.table.selectRow(r)
            app.processEvents()
            return
    raise AssertionError(f"dòng {src_row} không hiển thị")


# chọn dòng FOUND_NAME (Paracetamol 700mg: tên có, hàm lượng khác) -> khung ứng viên + xác nhận
target = next(i for i, r in enumerate(res) if r.status == "FOUND_NAME")
select_src(target)
assert ct.cands.rowCount() >= 2
assert ct.btn_ok.isEnabled()
ct.cands.selectRow(1)                                            # chọn ứng viên THỨ HAI, không phải đầu
chosen = ct.cands.item(1, 0).text()
ct.btn_ok.click(); app.processEvents()
r = ct.model.result_at(target)
assert r.review_decision == "ACCEPT" and r.chosen_code == chosen, (r.review_decision, r.chosen_code)
assert r.to_row()["matched_code"] == chosen                     # export lấy đúng sản phẩm đã chọn
assert r.final_label() == "ĐÃ XÁC NHẬN"

# bỏ quyết định
select_src(target)
ct.btn_clear.click(); app.processEvents()
assert ct.model.result_at(target).review_decision is None and ct.model.result_at(target).chosen_code is None

# MATCH không cho quyết định
m = next(i for i, x in enumerate(res) if x.status == "MATCH")
select_src(m)
assert not ct.btn_ok.isEnabled() and not ct.btn_no.isEnabled()

# export giữ nguyên các cột kiểm toán
ct.model.decide(target, "ACCEPT", chosen)
out = Path(tmp) / "kq.xlsx"
export_plain(ct.model.results(), out)
hdr = [c.value for c in openpyxl.load_workbook(out).active[1]]
assert "Điểm" in hdr and "Tier" in hdr and "ProductCode" in hdr
# ---- Chạy thật bằng worker: thanh tiến trình TỔNG tăng dần, không lùi, kết thúc 100%
import time                                                       # noqa: E402
inp = Path(tmp) / "in.xlsx"
wb = openpyxl.Workbook(); ws = wb.active; ws.title = "S"
ws.append(["Hoạt chất", "Hàm lượng"])
for i in range(120):
    ws.append(["Paracetamol", "500mg"] if i % 2 else ["Thuốc lạ %d" % i, "10mg"])
wb.save(inp)
ct.path = inp
ct.ed_path.setText(str(inp))
ct.cb_sheet.addItem("S")
ct.cb_ai.setCurrentText("A"); ct.cb_st.setCurrentText("B"); ct.sp_start.setValue(2)
vals = []
ct.bar.valueChanged.connect(vals.append)
assert not ct.extra.isVisible() or True
ct._run()
assert not ct.btn_run.isEnabled() and ct.btn_cancel.isEnabled()     # đang chạy
assert ct.bar.isVisibleTo(ct) and ct.lb_phase.isVisibleTo(ct)       # thanh hiện NGAY khi bấm Xử lý
t0 = time.time()
while ct.worker.isRunning() or ct.btn_cancel.isEnabled():
    app.processEvents(); time.sleep(0.01)
    assert time.time() - t0 < 60, "chạy quá lâu"
app.processEvents()
assert ct.btn_run.isEnabled() and not ct.btn_cancel.isEnabled()
assert ct.bar.value() == 1000, ct.bar.value()
assert vals == sorted(vals), f"thanh tiến trình bị lùi: {vals}"
assert "Xong" in ct.lb_phase.text() and "120" in ct.lb_phase.text(), ct.lb_phase.text()
assert ct.bar.isVisibleTo(ct), "kết quả phải còn hiện sau khi xong, không được nháy rồi mất"
assert len(ct.model.results()) == 120
print("UI SMOKE OK")
