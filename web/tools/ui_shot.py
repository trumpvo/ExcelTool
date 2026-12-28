#!/usr/bin/env python
"""Chụp ảnh giao diện bản HTML bằng QtWebEngine (Chromium) không cần cửa sổ — để kiểm tra bố cục.

    .venv/bin/python web/tools/ui_shot.py [--dist] [--mock] [--input FILE --sheet S --ai D --st F --start 6]
                                          [--master FILE] [--size 1366x650] [--out DIR]

- Mặc định nạp web/index.html (bản dev, build bằng `node web/build.mjs --dev`); --dist nạp web/dist/ToolExcel.html.
- --mock: chèn web/tests/ui/mock_app.js (TX.app giả) — dùng khi web/src/app/app.js chưa có.
- File input/master/template được đưa vào trang qua TX.ui.debug.* (không tự động hoá được hộp chọn file).
- Ghi ảnh PNG vào --out; in mọi thông báo console. Thoát mã 1 nếu có lỗi console / lỗi JS.

macOS: plugin nền tảng Qt có thể không nạp được từ ~/Documents -> tự chép plugins/platforms ra thư mục tạm.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

WEB = Path(__file__).resolve().parents[1]
ROOT = WEB.parent


def check_decide_flow(js, shot=lambda _n: None) -> list:
    """Lọc 'Tìm thấy tên', xác nhận dòng đầu, kiểm: thành Khớp, rời danh sách lọc, chip đổi số,
    nhảy tới đúng dòng chờ kế tiếp; bỏ quyết định thì về nhóm cũ. Trả danh sách lỗi (rỗng = qua)."""
    import re
    fails = []
    num = lambda t: int(re.findall(r"\d+", t)[-1])
    # khung chi tiết của dòng Khớp sạch: không có mục "Cảnh báo"
    k_ok = js("return TX.ui.debug.viewKeys().find(k => { const r = TX.ui.debug.table.results[k];"
              " return r.status === 'MATCH' && !TX.ui.debug.table.warningsOf(r).length; });")
    if k_ok is not None:
        js(f"TX.ui.debug.selectKey({k_ok}); return true;")
        if "Cảnh báo" in js("return TX.ui.debug.detailText();"):
            fails.append("dòng Khớp vẫn hiện mục Cảnh báo ở khung chi tiết")
        # bảng ứng viên của dòng tự Khớp: tô xanh sản phẩm đã khớp, khoá — bấm không đổi được
        cs0 = js("return TX.ui.debug.candState();")
        if not cs0["locked"] or cs0["chosen"] < 0:
            fails.append(f"dòng tự Khớp: bảng ứng viên phải khoá + tô xanh sản phẩm đã khớp ({cs0})")
        js("TX.ui.debug.selectCand(0); return true;")
        if js("return TX.ui.debug.candState().sel;") != -1:
            fails.append("dòng tự Khớp: vẫn chọn được ứng viên")
    js("TX.ui.debug.setAllowed(['REVIEW']); return true;")
    keys = js("return TX.ui.debug.viewKeys();")
    pend = js("return TX.ui.debug.viewKeys().filter(k => !TX.ui.debug.table.results[k].review_decision);")
    if len(pend) < 2:
        return ["cần ít nhất 2 dòng 'Tìm thấy tên' chưa quyết để kiểm"]
    first, second = pend[0], pend[1]
    chips0 = js("return TX.ui.debug.chipTexts();")
    js(f"TX.ui.debug.selectKey({first}); return true;")
    if js("return TX.ui.debug.candState().locked;"):
        fails.append("dòng Cần duyệt: bảng ứng viên bị khoá")
    js("TX.ui.debug.decide('ACCEPT'); return true;")
    chips1 = js("return TX.ui.debug.chipTexts();")
    st = js("return TX.ui.debug.state();")
    shown = js(f"return TX.ui.debug.displayStatus({first});")
    if "Khớp" not in shown or "Không" in shown:
        fails.append(f"cột Kết quả sau xác nhận = {shown!r}, cần 'Khớp'")
    if first in js("return TX.ui.debug.viewKeys();"):
        fails.append("dòng đã xác nhận vẫn còn trong danh sách 'Tìm thấy tên'")
    if num(chips1["REVIEW"]) != num(chips0["REVIEW"]) - 1 or num(chips1["MATCH"]) != num(chips0["MATCH"]) + 1:
        fails.append(f"chip không đổi đúng: {chips0['REVIEW']}->{chips1['REVIEW']}, {chips0['MATCH']}->{chips1['MATCH']}")
    if st["current"] != second:
        fails.append(f"không nhảy tới dòng chờ kế tiếp (cần {second}, đang {st['current']})")
    # bấm lại dòng đã xác nhận: Cảnh báo = 'User đã xác nhận: mã-tên', ứng viên đã chọn tô xanh, ẩn nút Xác nhận
    js("TX.ui.debug.setAllowed(['MATCH','REVIEW','NO_MATCH','ERROR']); return true;")
    js(f"TX.ui.debug.selectKey({first}); return true;")
    res = js(f"const r = TX.ui.debug.table.results[{first}]; const c = r.chosen_candidate();"
             "return {code: r.chosen_code, pc: c.product_code, pn: c.product_name, final: r.to_row().final};")
    warn = js(f"return TX.ui.debug.cellText({first}, 'warnings');")
    if warn != f"User đã xác nhận: {res['pc']}-{res['pn']}":
        fails.append(f"Cảnh báo = {warn!r}")
    if res["final"] != "ĐÃ XÁC NHẬN":
        fails.append(f"Kết quả cuối = {res['final']!r}")
    ci = js("return TX.ui.debug.chosenCandIdx();")
    if ci is None or ci < 0:
        fails.append("ứng viên đã xác nhận không được tô xanh")
    if not js("return TX.ui.debug.okHidden();"):
        fails.append("nút Xác nhận vẫn hiện khi đang chọn sản phẩm đã xác nhận")
    shot("05b_confirmed_row")
    if js("return TX.ui.debug.candCount();") > 1:
        other = 1 if ci == 0 else 0
        js(f"TX.ui.debug.selectCand({other}); return true;")
        if js("return TX.ui.debug.okHidden();"):
            fails.append("chọn ứng viên khác nhưng nút Xác nhận không hiện")
        js(f"TX.ui.debug.selectCand({ci}); return true;")
    # bỏ quyết định: hiện tất cả, chọn lại dòng đó, bỏ -> về 'Tìm thấy tên'
    js("TX.ui.debug.setAllowed(['MATCH','REVIEW','NO_MATCH','ERROR']); return true;")
    js(f"TX.ui.debug.selectKey({first}); TX.ui.debug.decide(null); return true;")
    back = js(f"return TX.ui.debug.displayStatus({first});")
    chips2 = js("return TX.ui.debug.chipTexts();")
    if "Cần duyệt" not in back:
        fails.append(f"bỏ quyết định nhưng cột Kết quả = {back!r}")
    if chips2 != chips0:
        fails.append(f"bỏ quyết định nhưng chip chưa về như cũ: {chips2}")
    return fails


def check_master_edit(js, shot=lambda _n: None) -> list:
    """Tab Master: tiêu đề tiếng Việt; chỉ 5 cột sửa được (+ Dạng bào chế, Đường dùng 2026-12-28); sửa -> hiện Update; Huỷ không đổi gì;
    Update -> bóc tách lại (cột Sau bóc tách đổi) và đối chiếu dùng dữ liệu mới."""
    fails = []
    hd = js("return TX.ui.debug.headers();")
    if hd[:6] != ["Mã Sản Phẩm", "Tên Sản Phẩm", "Tên Hoạt Chất", "Nồng độ - Hàm lượng", "Dạng bào chế", "Đường dùng"]:
        fails.append(f"tiêu đề cột: {hd[:6]}")
    opens = js("return [0,1,2,3,4,5,6,7].map(c => TX.ui.debug.editorOpenAt(0, c));")
    if opens != [False, True, True, True, True, True, False, False]:
        fails.append(f"cột mở ô sửa khi bấm đúp: {opens} (chỉ được cột 2-6)")
    js("TX.ui.debug.setSearch('Fluticason', ''); return true;")      # sản phẩm 1 hoạt chất (master 68 sp)
    k = js("for (let i = 0; ; i++) { const r = TX.ui.debug.rowAt(i); if (!r) return -1;"
           " if (r.Parsed && !r.Parsed.includes('+') && !r.IsSpecial) return i; }")
    if k is None or k < 0:
        return fails + ["không tìm được sản phẩm 1 hoạt chất để thử sửa"]
    r0 = js(f"return TX.ui.debug.rowAt({k});")
    # Huỷ: không đổi gì
    js(f"TX.ui.debug.editCell({k}, 3, '999mg'); return true;")
    if not js("return TX.ui.debug.editBarShown();"):
        fails.append("sửa ô nhưng không hiện nút Update")
    shot("13b_master_editing")
    js("document.querySelector('.edit-bar button:not(.primary)').click(); return true;")
    if js("return TX.ui.debug.editBarShown();") or js(f"return TX.ui.debug.rowAt({k}).Strength;") != r0["Strength"]:
        fails.append("Huỷ không bỏ được chỗ sửa")
    # Update: sửa hàm lượng -> bóc tách lại -> đối chiếu ra đúng sản phẩm này
    js(f"TX.ui.debug.editCell({k}, 3, '  777mg ');  return true;")
    js("await TX.ui.debug.update(); return true;", 60)
    r1 = js(f"return TX.app.searchMaster('', '', 100000).find(r => r.ProductCode === {r0['ProductCode']!r});")
    if not r1 or r1["Strength"] != "777mg" or "777mg" not in (r1["Parsed"] or ""):
        fails.append(f"sau Update: {r1 and (r1['Strength'], r1['Parsed'])}")
    m = js(f"const r = TX.matcher.match_row(TX.parser.parse_row(0, 1, {r0['ActiveIngredient']!r}, '777mg'),"
           " TX.app._state.index, 0.97, 0.8); return [r.status, r.matched_code];")
    if m != ["MATCH", r0["ProductCode"]]:
        fails.append(f"đối chiếu sau Update chưa dùng dữ liệu mới: {m}")
    shot("13c_master_updated")
    if js("return TX.ui.debug.editBarShown();"):
        fails.append("Update xong vẫn còn thanh Update")
    return fails


TIP_JS = """
const ov = (c) => c.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}));
const cut = (c) => c.scrollWidth > c.clientWidth + 1;
const out = {};
for (const [name, sel] of Object.entries(SELS)) {
  const cells = [...document.querySelectorAll(sel)].filter(c => c.offsetParent !== null && (c.textContent || '').trim());
  let longC = cells.find(cut), forced = null;
  const shortC = cells.find(c => !cut(c));
  if (!longC && cells.length > 1) {          // không có ô nào dài: tạm làm dài 1 ô để kiểm, rồi trả lại
    longC = cells[1]; forced = longC.textContent;
    longC.textContent = forced + ' ' + 'NỘI DUNG RẤT DÀI '.repeat(30);
  }
  const r = {cells: cells.length, forced: forced !== null};
  if (longC && cut(longC)) { ov(longC); r.long_ok = (longC.title || '').startsWith(longC.textContent.trim()); }
  else if (longC) r.long_ok = false;
  if (forced !== null) { longC.textContent = forced; longC.removeAttribute('title'); delete longC.dataset.autotip; }
  if (shortC) { ov(shortC); r.short_title = shortC.title || ''; r.short_text = shortC.textContent.trim(); }
  out[name] = r;
}
return out;
"""


def check_tooltips(js, sels: dict) -> list:
    """Ô bị cắt '…' -> tooltip = toàn bộ nội dung ô; ô không cắt -> không thêm tooltip mới."""
    res = js("const SELS = " + json.dumps(sels) + ";" + TIP_JS)
    fails = []
    for name, r in res.items():
        if "long_ok" in r and not r["long_ok"]:
            fails.append(f"{name}: ô bị cắt không hiện đủ nội dung khi rê chuột")
        if r.get("short_title") and r["short_title"] == r.get("short_text") and name == "kết quả":
            fails.append(f"{name}: ô không bị cắt vẫn có tooltip thừa")
    return fails, res



SEL_JS = ("const pg = document.querySelector('.pdf-page[data-page=\"%d\"] .textLayer');"
          "await new Promise(r => setTimeout(r, 400));"
          "if (!pg || !pg.children.length) return {text: '', spans: 0};"
          "const r = document.createRange(); r.selectNodeContents(pg);"
          "const s = getSelection(); s.removeAllRanges(); s.addRange(r);"
          "const text = s.toString(); s.removeAllRanges();"
          # lệch vị trí: ô tô vàng (chỗ khớp) so với span chứa chữ đó
          "const hl = document.querySelector('.pdf-page[data-page=\"%d\"] .pdf-hl');"
          "let off = null; if (hl) { const hb = hl.getBoundingClientRect();"
          " const sp = [...pg.querySelectorAll('span')].map(x => x.getBoundingClientRect())"
          ".filter(b => Math.abs(b.top - hb.top) < 20).sort((a, b) => Math.abs(a.top - hb.top) - Math.abs(b.top - hb.top))[0];"
          " if (sp) off = Math.round(Math.abs(sp.top - hb.top) + Math.abs(sp.bottom - hb.bottom)); }"
          "return {text, spans: pg.querySelectorAll('span').length, off};")

def check_pdf_tab(js, shot=lambda _n: None) -> list:
    """Tab PDF: mở PDF thử (web/tests/fixtures), tìm như Ctrl+F — Enter nhảy đúng trang/dòng, không dấu,
    font TCVN3 tự chuyển mã, PDF ảnh scan có cảnh báo."""
    fails = []
    fx = WEB / "tests" / "fixtures"
    js("TX.ui.debug.tab('pdf'); return true;")
    shot("16a_pdf_empty")
    foot = lambda: js("return document.getElementById('statusbar').textContent;")
    if foot() != "Chưa mở file PDF":
        fails.append(f"chân trang khi chưa mở PDF: {foot()}")
    def open_(name):
        b64s = base64.b64encode((fx / name).read_bytes()).decode()
        return js(f"await TX.ui.debug.pdfOpen({json.dumps(name)}, __ab({json.dumps(b64s)})); return TX.ui.debug.pdfState();", 90)
    st = open_("unicode.pdf")
    if st["numPages"] != 6:
        fails.append(f"unicode.pdf: {st}")
    if not foot().endswith("File PDF:unicode.pdfSố trang:6 trangLoại ký tự:Unicode"):
        fails.append(f"chân trang unicode.pdf: {foot()}")
    js("TX.ui.debug.pdfFind('hàm lượng'); return 1;")
    seq = [js("TX.ui.debug.pdfEnter(false); await new Promise(r => setTimeout(r, 300)); const s = TX.ui.debug.pdfState();"
              " return [s.count, s.page, s.curVisible];") for _ in range(4)]
    if [x[:2] for x in seq] != [["1 / 4", 2], ["2 / 4", 3], ["3 / 4", 4], ["4 / 4", 6]] or not all(x[2] for x in seq):
        fails.append(f"Enter không nhảy đúng trang/dòng: {seq}")
    shot("16_pdf_search")
    back = js("TX.ui.debug.pdfEnter(true); await new Promise(r => setTimeout(r, 300)); const s = TX.ui.debug.pdfState(); return [s.count, s.page];")
    if back != ["3 / 4", 4]:
        fails.append(f"Shift+Enter: {back}")
    sel = js(SEL_JS % (4, 4), 30)
    print("chọn chữ trang 4 (unicode):", sel)
    if "Không chấp nhận hàm lượng khác danh mục" not in sel["text"] or (sel["off"] is not None and sel["off"] > 8):
        fails.append(f"lớp chữ chọn/copy (unicode): {sel}")
    js("const sp = document.querySelectorAll('.pdf-page[data-page=\"4\"] .textLayer span');"
       "const r = document.createRange(); r.setStart(sp[1].firstChild, 0); r.setEnd(sp[2].firstChild, 25);"
       "getSelection().removeAllRanges(); getSelection().addRange(r); return 1;")
    shot("16d_pdf_select")
    js("getSelection().removeAllRanges(); return 1;")
    if js("TX.ui.debug.pdfFind('ham luong', true); return TX.ui.debug.pdfState().count;") != "4 kết quả":
        fails.append("tìm không dấu không ra")
    st = open_("tcvn3.pdf")
    js("TX.ui.debug.pdfFind('như danh mục'); return 1;")
    if "TCVN3" not in st["info"] or js("return TX.ui.debug.pdfState().count;") != "1 kết quả":
        fails.append(f"TCVN3: {st['info']}")
    js("TX.ui.debug.pdfEnter(false); return 1;")
    sel = js(SEL_JS % (3, 3), 30)
    print("chọn chữ trang 3 (TCVN3):", sel)
    if "nồng độ, hàm lượng phải đúng như danh mục" not in sel["text"]:
        fails.append(f"lớp chữ chọn/copy (TCVN3 phải ra Unicode): {sel}")
    shot("16b_pdf_tcvn3")
    if "Loại ký tự:TCVN3 → Unicode" not in foot():
        fails.append(f"chân trang tcvn3.pdf: {foot()}")
    st = open_("scan.pdf")
    shot("16c_pdf_scan")
    if "Loại ký tự:Ảnh scan (không có chữ)" not in foot():
        fails.append(f"chân trang scan.pdf: {foot()}")
    if "scan" not in st["info"]:
        fails.append(f"scan: {st['info']}")
    js("TX.ui.debug.tab('compare'); return true;")
    if "Master:" not in foot():
        fails.append(f"chân trang tab Đối chiếu phải giữ như cũ: {foot()}")
    return fails


def check_fill_tab(js, shot, b64) -> list:
    """Bước 1 tab Điền mẫu: .doc -> hướng dẫn Save As; .docx -> bảng kiểm; xác nhận -> Tiếp mở; PDF đoán hồ sơ.
    Fixture: web/tests/fixtures/docx (tự tạo). Mẫu thật web/golden/local/dien_mau nếu có (chỉ chụp ảnh, không in nội dung)."""
    fails = []
    fx = WEB / "tests" / "fixtures" / "docx"
    load = lambda kind, path: js(f"await TX.ui.debug.fillLoad{kind}({json.dumps(path.name)}, __ab({json.dumps(b64(str(path)))})); return true;", 60)
    st = lambda: js("return TX.ui.debug.fillState();")
    load("Word", fx / "gate.doc")
    s = st()
    if not s["waitDocx"] or not js("return !!document.querySelector('#pane-fill .fill-guide');"):
        fails.append(f"chọn .doc phải hiện hướng dẫn Save As: {s}")
    shot("17a_fill_doc_guide")
    load("Word", fx / "gate.docx")
    s = st()
    print("điền mẫu sau .docx:", s)
    if s["gate"] != [["readable", "ok"], ["word_app", "ok"], ["same_text", "ok"], ["tables", "ok"], ["fonts", "ok"], ["compat", "info"]]:
        fails.append("bảng kiểm gate.docx vs gate.doc phải đạt hết")
    if s["next"]:
        fails.append("chưa xác nhận mà nút Tiếp đã mở")
    js("await TX.ui.debug.fillConfirm(); return true;")
    load("Pdf", WEB / "tests" / "fixtures" / "unicode.pdf")
    s = st()
    if not s["next"] or s["pdfs"] != [["unicode.pdf", 6, None]]:
        fails.append(f"sau xác nhận: Tiếp phải mở, PDF có 6 trang: {s}")
    if not js("return document.querySelectorAll('#pane-fill .docv .spot-red').length > 0;"):
        fails.append("bản xem trước phải tô các chỗ quét được")
    shot("17b_fill_gate_ok")
    hd = js("const r = document.querySelector('#pane-fill'); const h = r.querySelector('.fill-head'), hr = r.querySelector('.fill-head-r');"
            "const t = r.querySelector('.fill-word').textContent;"
            "return {next: !!(hr && hr.querySelector('.btn-primary')), ratio: h && hr ? Math.round(100 * hr.getBoundingClientRect().width / h.getBoundingClientRect().width) : 0,"
            " quiet: !/Đọc được:|Do Microsoft|Font:/.test(t), noFs: !/Bộ trường|Danh sách Excel/.test(r.querySelector('.fill-cards').textContent)};")
    if not hd["next"] or not 28 <= hd["ratio"] <= 38 or not hd["quiet"] or not hd["noFs"]:
        fails.append(f"đầu bước: Tiếp ở bên phải (1/3), ẩn dòng Đạt đọc được/Word/font: {hd}")
    real = WEB / "golden" / "local" / "dien_mau"
    if (real / "mau.docx").exists():
        js("TX.ui.debug.fillTab.session.template.confirmed = false; return true;")
        js("window.__cf = TX.ui.dom.confirm; TX.ui.dom.confirm = async () => true; return true;")
        load("Word", real / "mau.doc")
        load("Word", real / "mau.docx")
        for n in ["qd_phe_duyet.pdf", "thu_chap_thuan.pdf"]:
            load("Pdf", real / n)
        js("TX.ui.dom.confirm = window.__cf; return true;")
        s = st()
        print("mẫu thật:", {k: s[k] for k in ("gate", "spots", "rows")}, [p[2] for p in s["pdfs"]])
        if any(l == "error" for _, l in s["gate"]):
            fails.append("mẫu thật .docx (Word lưu) không được có Lỗi ở bảng kiểm")
        shot("17c_fill_real")
        js("document.querySelector('#pane-fill .fill-preview').scrollIntoView(); return true;")
        shot("17d_fill_real_preview")
    return fails


def check_capture(js, b64, out) -> list:
    """T048: chụp vùng trang 1 của 3 PDF thật (golden/local) theo vùng hồ sơ có sẵn, so kích thước với ảnh tham chiếu
    golden/local/dien_mau/capture/*.jpg (900×418 / 532 / 404). Ảnh ra chỉ ghi vào thư mục --out (không vào repo)."""
    fails = []
    real = WEB / "golden" / "local" / "dien_mau"
    cases = [("qd_phe_duyet.pdf", "qd_phe_duyet", "qd.jpg"), ("thu_chap_thuan.pdf", "thu_chap_thuan", "cv.jpg"),
             ("thoa_thuan_khung.pdf", "thoa_thuan_khung", "ttk.jpg")]
    if not all((real / f).exists() for f, _, _ in cases):
        print("chụp trang 1: bỏ qua (không có PDF thật)")
        return fails
    import base64 as _b64
    import struct
    def jpg_size(p):
        b = p.read_bytes(); i = 2
        while i < len(b):
            if b[i] != 0xFF: i += 1; continue
            m = b[i + 1]
            if m in (0xC0, 0xC1, 0xC2):
                h, w = struct.unpack(">HH", b[i + 5:i + 9]); return w, h
            i += 2 + struct.unpack(">H", b[i + 2:i + 4])[0]
        return None
    for f, prof, ref in cases:
        r = js(f"const d = await TX.pdf.open(__ab({json.dumps(b64(str(real / f)))}), {json.dumps(f)});"
               f"const p = TX.fill_presets.fieldsets[0].profiles.find(x => x.id === {json.dumps(prof)});"
               "const t0 = performance.now(); const c = await TX.pdf.capture_page1(d, {region: p.region});"
               "return {w: c.w, h: c.h, bytes: c.bytes, tokens: c.tokens, empty: c.empty, region: c.region, page: c.page,"
               " ms: Math.round(performance.now() - t0), b64: c.base64};", 120)
        (out / f"cap_{prof}.jpg").write_bytes(_b64.b64decode(r.pop("b64")))
        rw, rh = jpg_size(real / "capture" / ref)
        print(f"chụp {prof}: {r['w']}×{r['h']} ({r['bytes'] // 1024} KB, ~{r['tokens']} token, {r['ms']} ms) — tham chiếu {rw}×{rh};"
              f" vùng y {r['region']['y0']:.3f}–{r['region']['y1']:.3f} x {r['region']['x0']:.3f}–{r['region']['x1']:.3f}")
        if r["empty"] or r["w"] != 900 or abs(r["h"] - rh) > rh * 0.08:     # viền trắng đều 4 phía -> cao hơn tham chiếu ≤ 7%
            fails.append(f"chụp {prof}: {r['w']}×{r['h']} lệch tham chiếu {rw}×{rh}")
    return fails


def check_fill_ai(js, shot, b64, wait) -> list:
    """T050: bước 2 với 3 PDF thật — tự chụp ảnh trang 1, đọc bằng AI GIẢ (TX.ai._fetch trả JSON mẫu, không gọi mạng),
    giá trị viết tay không nằm trong nút xác nhận hàng loạt. Dọn lại: tắt AI, xoá key."""
    fails = []
    real = WEB / "golden" / "local" / "dien_mau"
    pdfs = ["qd_phe_duyet.pdf", "thu_chap_thuan.pdf", "thoa_thuan_khung.pdf"]
    if not all((real / f).exists() for f in pdfs):
        return fails
    fx = WEB / "tests" / "fixtures" / "docx"
    js("await TX.fill.clearSession(); TX.ui.debug.fillTab.session = TX.fill.newSession('hd_thuoc_ttms'); TX.ui.debug.fillGo(0); return true;")
    js(f"await TX.ui.debug.fillLoadWord('placeholders.docx', __ab({json.dumps(b64(str(fx / 'placeholders.docx')))})); return true;", 60)
    for f in pdfs:
        js(f"await TX.ui.debug.fillLoadPdf({json.dumps(f)}, __ab({json.dumps(b64(str(real / f)))})); return true;", 60)
    js("await TX.ui.debug.fillConfirm(); await TX.ui.debug.fillNext(); return true;")
    caps = []
    for _ in range(40):
        caps = js("return TX.ui.debug.fillCaptures();")
        if all(c.get("px") or c.get("error") for c in caps):
            break
        wait(500)
    print("bước 2 ảnh trang 1:", [(c.get("profile"), c.get("px"), c.get("error")) for c in caps])
    if not all(c.get("px") and c["px"][0] == 900 for c in caps):
        fails.append(f"chưa chụp đủ ảnh trang 1: {caps}")
    js("document.querySelector('#pane-fill .fill-reads').scrollIntoView(); return true;")
    shot("18i_fill_pdf_captures")
    fake = ("const V = {so:'99', kh:'QĐ-ABC', ngay:'29/10/2026', goi:'1', mh:'ABC.26.01', nt:'Công ty X', qd:'99', qdn:'29/10/2026',"
            " dc:null, dcn:null, tct:'1234'};"
            "window.__aiBodies = []; TX.ai._fetch = async (url, init) => { const b = JSON.parse(init.body); window.__aiBodies.push(b);"
            " const props = b.output_config.format.schema.properties; let out = {};"
            " if (props.paras) out = {rows: [], unsure: [], paras: [{para: '¶2', text: 'Số: {hd_so}/HĐ-TEST', rule: 'R1', confidence: 'high'},"
            "   {para: '¶3', text: 'Hôm nay, ngày {hd_ngay_ky:d} tháng …… năm 2026, tại (địa điểm ký), chúng tôi gồm:', rule: 'R3', confidence: 'high'},"
            "   {para: '¶5', text: 'Tên đơn vị: {ben_b_ten}', rule: 'R6', confidence: 'high'}]};"
            " else if (props.a1) { const c = b.messages[0].content; Object.keys(props).forEach((a, i) => { const o = {};"
            "   for (const k of Object.keys(props[a].properties)) o[k] = k === '?' ? [] : (k in V ? V[k] : 'X');"
            "   if (/thỏa thuận|Thỏa thuận/i.test(c[2 * i].text)) o.so = '05/2026-01';"
            "   if (/Thư chấp thuận/i.test(c[2 * i].text) && 'qd' in o) o.qd = '98'; out[a] = o; }); }"
            " return new Response(JSON.stringify({id:'m', type:'message', role:'assistant', model:'claude-haiku-5-5', stop_reason:'end_turn',"
            " content:[{type:'text', text: JSON.stringify(out)}], usage:{input_tokens: 600, output_tokens: 40}}), {status: 200, headers: {'content-type':'application/json'}}); };")
    try:
        js("await TX.ai.saveSettings({enabled: true, notice_seen: true, provider: 'claude', fallback: null}); await TX.ai.setKey('claude', 'sk-fake-ui');"
           + fake + "window.__dlg = TX.ui.dom.dialog; TX.ui.dom.dialog = async () => true; TX.ui.bus.emit('ai-changed');"
           "TX.ui.debug.fillGo(1); return true;")
        js("await TX.ui.debug.fillReadAll(); return true;", 60)
        r = js("const S = TX.ui.debug.fillTab.session, v = S.values;"
               "const btn = document.querySelector('#pane-fill .fv-group-h .btn');"
               "const b0 = window.__aiBodies[0], ct = b0 ? b0.messages[0].content : [];"
               "return {calls: S.ai_calls.length, ok: S.ai_calls.filter(c => c.ok).length, bodies: window.__aiBodies.length,"
               " img: ct.filter(p => p.type === 'image').length === 3 && b0.max_tokens === 600,"
               " perImgBtn: [...document.querySelectorAll('#pane-fill .fill-read button')].some(x => /bằng AI/.test(x.textContent)),"
               " folded: !!document.querySelector('#pane-fill .fill-reads.folded') && !document.querySelector('#pane-fill .fill-reads .fill-read'),"
               " qd_so: v.qd_so && {tick: v.qd_so.tick, hw: v.qd_so.handwritten, st: v.qd_so.status, reads: (v.qd_so.reads||[]).length},"
               " ma_hieu: v.ma_hieu && v.ma_hieu.reads.length, btn: btn && btn.textContent,"
               " chips: document.querySelectorAll('#pane-fill .fv-ai').length};")
        print("đọc bằng AI giả:", r)
        if r["calls"] != 1 or r["ok"] != 1 or r["bodies"] != 1 or not r["img"] or r["perImgBtn"] or not r["folded"] or not r["qd_so"] or r["qd_so"]["tick"] or not r["qd_so"]["hw"] or r["qd_so"]["reads"] != 2 or r["ma_hieu"] != 3 or not r["chips"]:
            fails.append(f"đọc PDF bằng AI (giả) sai: {r}")
        shot("18j0_fill_reads_folded")
        op = js("document.querySelector('#pane-fill .fill-reads-tog').click();"
                "return document.querySelectorAll('#pane-fill .fill-reads .fill-read').length;")
        if op != 3:
            fails.append(f"bấm mở thẻ ảnh phải hiện lại 3 ảnh: {op}")
        js("document.querySelector('#pane-fill .fill-reads-tog').click(); return true;")
        js("document.querySelector('#pane-fill .fill-vtbl').scrollIntoView(); return true;")
        shot("18j_fill_ai_values")
        # giá trị AI: ô khoá; lệch giữa PDF -> ô đỏ + "Có cảnh báo"; modal có ảnh + khối lệch; Lưu & xác nhận -> hết đỏ
        mv = js("const tr = () => document.querySelector('#pane-fill tr[data-field=\"qd_so\"]');"
                "const i0 = tr().querySelector('input'), before = {dis: i0.disabled, red: i0.classList.contains('fv-warnbox'), warnChip: /Có cảnh báo/.test(tr().textContent),"
                " inlineMis: /Lệch giữa các PDF/.test(tr().textContent)};"
                "const d0 = TX.ui.dom.dialog; let dlg = null; TX.ui.dom.dialog = async (o) => { dlg = {title: o.title, img: !!o.content.querySelector('img'),"
                " mis: o.content.querySelectorAll('.fv-mis-row').length, btns: o.buttons.map(b => b.label)}; return true; };"
                "tr().querySelector('.fv-aibtn').click(); await new Promise(r => setTimeout(r, 300)); TX.ui.dom.dialog = d0;"
                "const i1 = tr().querySelector('input');"
                "return {before, dlg, after: {red: i1.classList.contains('fv-warnbox'), st: TX.ui.debug.fillTab.session.values.qd_so.status}};")
        print("giá trị AI (modal):", mv)
        b0, dg = mv["before"], mv["dlg"] or {}
        if not b0["dis"] or not b0["red"] or not b0["warnChip"] or b0["inlineMis"] or not dg.get("img") or dg.get("mis") != 2 \
                or "Lưu & xác nhận" not in dg.get("btns", []) or mv["after"]["red"] or mv["after"]["st"] != "confirmed":
            fails.append(f"giá trị AI đọc PDF: ô khoá/đỏ khi lệch, modal có ảnh + khối lệch, xác nhận xong hết đỏ: {mv}")
        # một nút "Xác nhận tất cả Từ PDF" ở dòng nhóm (không còn nút từng dòng); có cảnh báo -> hỏi lại 1 lần
        cp = js("const S = TX.ui.debug.fillTab.session; const pdfF = TX.ui.debug.fillTab.fs.fields.filter(f => f.source === 'pdf').map(f => f.name);"
                "const rowBtns = [...document.querySelectorAll('#pane-fill tr[data-field] .fv-stc button')].filter(b => b.textContent === 'Xác nhận').length;"
                "const b = document.querySelector('#pane-fill .fv-group-h .btn'); const label = b.textContent;"
                "const c0 = TX.ui.dom.confirm; let asked = null; TX.ui.dom.confirm = async (t, m) => { asked = m; return true; };"
                "b.click(); await new Promise(r => setTimeout(r, 300)); TX.ui.dom.confirm = c0;"
                "const left = pdfF.filter(n => S.values[n] && S.values[n].status === 'pending' && S.values[n].value);"
                "return {label, rowBtns, asked: !!asked, left, after: document.querySelector('#pane-fill .fv-group-h .btn').textContent};")
        print("xác nhận Từ PDF (1 nút):", cp)
        if not cp["label"].startswith("Xác nhận tất cả Từ PDF") or cp["rowBtns"] or cp["left"] or cp["after"] != "Đã xác nhận Từ PDF":
            fails.append(f"bước 2: 1 nút xác nhận cho nhóm Từ PDF, không còn nút từng dòng: {cp}")
        shot("18j2_fill_pdf_confirmed")
        # bước 3: Tìm bằng AI (văn bản đã che, AI giả). Đẩy trạng thái sang S2 để mở bước 3 (giá trị không quan trọng ở đây).
        loc = js("const T = TX.ui.debug.fillTab, S = T.session; S.state = 'S2'; S.spots = [];"
                 "TX.fill.startSpots(S, TX.fill_spots.scan(T.doc.parts), T.fs, T.doc); T.go(2);"
                 "const n0 = window.__aiBodies.length; await TX.ui.debug.fillLocate();"
                 "const b = window.__aiBodies[n0]; const sent = b ? JSON.stringify(b) : '';"
                 "const known = TX.fill.values(S, T.fs); const leaked = Object.entries(known).filter(([k, v]) => typeof v === 'string' && v.length >= 6 && sent.includes(v)).map(([k]) => k);"
                 "const ai = S.spots.filter(x => x.origin === 'ai');"
                 "const msg = b ? JSON.stringify(b.messages) : '';"
                 "return {sent: !!b, max: b && b.max_tokens, leaked, ai: ai.map(x => [x.para, x.color, x.flags.join('+')]),"
                 " partyOmitted: msg.includes('đã lược') && !msg.includes('CÔNG TY MẪU THỬ A') && !msg.includes('[¶5]'),"
                 " green: ai.length > 0 && ai.every(x => x.status === 'accepted'), st: ai.map(x => x.status).join(','),"
                 " calls: S.ai_calls.filter(c => c.kind === 'locate').length};")
        print("bước 3 Tìm bằng AI (giả):", loc)
        if not loc["sent"] or loc["max"] != 8000 or loc["leaked"] or len(loc["ai"]) != 2 or not loc["green"] or not loc["partyOmitted"] \
                or any(p == "¶5" for p, _, _ in loc["ai"]) or any(c != "green" for _, c, _ in loc["ai"]):
            fails.append(f"bước 3 Tìm bằng AI sai: {loc}")
        shot("18k_fill_ai_locate")
    finally:
        js("TX.ui.dom.dialog = window.__dlg || TX.ui.dom.dialog; TX.ai._fetch = undefined; await TX.ai.setKey('claude', '');"
           "await TX.ai.saveSettings({enabled: false}); TX.ui.bus.emit('ai-changed'); return true;")
    return fails


def check_fill_flow(js, shot, b64, wait) -> list:
    """Bước 2–5 trên fixture placeholders.docx (AI tắt): nhập giá trị -> gán chỗ -> duyệt -> checklist -> file xuất đọc lại được.
    Mẫu thật (nếu có): chụp bước 3 với 42 chỗ quét (ảnh chỉ lưu ở máy, không in nội dung)."""
    fails = []
    fx = WEB / "tests" / "fixtures" / "docx"
    load = lambda kind, path: js(f"await TX.ui.debug.fillLoad{kind}({json.dumps(path.name)}, __ab({json.dumps(b64(str(path)))})); return true;", 60)
    st = lambda: js("return TX.ui.debug.fillState();")
    if js("return /Mở lại từ file log/.test(document.querySelector('#pane-fill').textContent);"):
        fails.append("bước 1 vẫn còn mục 'Mở lại từ file log'")
    js("window.__cf = TX.ui.dom.confirm; TX.ui.dom.confirm = async () => true; await TX.fill.forget(null);"
       "window.__sf = TX.app.saveFile; TX.app.saveFile = async (name, mime, ext, desc, produce) => {"
       " const d = await produce(); window.__saved = {name, n: d.byteLength || d.length}; window.__savedData = d; return {fileName: name, how: 'download'}; };"
       "window.__saved0 = TX.fill.savedValues(); await TX.fill.setSavedValues({ben_b_ten: 'CÔNG TY THỬ CẤU HÌNH'});"
       "return true;")
    load("Word", fx / "placeholders.docx")
    js("await TX.ui.debug.fillConfirm(); await TX.ui.debug.fillNext(); return true;")
    grp = js("const T = TX.ui.debug.fillTab; const by = (n) => (T.fs.fields.find(f => f.name === n) || {}).source || null;"
             "return {kcb: by('ma_kcb'), uq_so: by('uq_so'), uq_ngay: by('uq_ngay'), row: !!document.querySelector('#pane-fill tr[data-field=\"ma_kcb\"]')};")
    if grp["kcb"] or grp["row"] or grp["uq_so"] != "saved" or grp["uq_ngay"] != "saved":
        fails.append(f"bỏ Mã KCB nhập tay; giấy ủy quyền thuộc Cấu hình: {grp}")
    fx_ = js("const tr = document.querySelector('#pane-fill tr[data-field=\"ben_b_ten\"]'); const i = tr && tr.querySelector('input');"
             "return {disabled: !!(i && i.disabled), val: i && i.value, chip: tr && /Từ Cấu hình/.test(tr.textContent), btn: tr && /Xác nhận/.test(tr.textContent),"
             " st: TX.ui.debug.fillTab.session.values.ben_b_ten && TX.ui.debug.fillTab.session.values.ben_b_ten.status};")
    print("bước 2 giá trị từ Cấu hình:", fx_)
    if not fx_["disabled"] or not fx_["chip"] or fx_["btn"] or fx_["st"] != "confirmed":
        fails.append(f"giá trị từ Cấu hình phải tự xác nhận và khoá ô: {fx_}")
    sample = {"date": "01/12/2026", "money": "1000000", "number": "1", "mst": "0100109106", "phone": "0901234567",
              "email": "a@b.vn"}
    fields = js("return TX.ui.debug.fillTab.fs.fields.map(f => [f.name, f.type, f.source, !!f.required, f.fill !== false]);")
    for name, typ, src, req, fill in fields:
        if typ == "list":
            js(f"TX.ui.debug.fillSkipList({json.dumps(name)}); return true;")
        elif src != "derived" and req and fill and name != "ben_b_ten":
            js(f"TX.ui.debug.fillSetValue({json.dumps(name)}, {json.dumps(sample.get(typ, 'Mẫu ' + name))}); return true;")
    js("TX.ui.debug.fillConfirmValues(); await TX.fill.setSavedValues(window.__saved0 || {}); return true;")
    s = st()
    n_rows = js("return document.querySelectorAll('#pane-fill .fill-vtbl tbody tr[data-field]').length;")
    dt = js("const q = () => document.querySelector('#pane-fill tr[data-field=\"hd_ngay_ky\"] input');"
            "const i = q(), before = {type: i.type, value: i.value};"
            "i.value = '5.12.2026'; i.dispatchEvent(new Event('change', {bubbles: true}));"
            "await new Promise(r => setTimeout(r, 200));"
            "const v = TX.ui.debug.fillTab.session.values.hd_ngay_ky; const after = {type: q().type, value: q().value, saved: v && v.value};"
            "TX.ui.debug.fillSetValue('hd_ngay_ky', '01/12/2026'); return {before, after};")
    print("ô ngày:", dt)
    if dt["before"] != {"type": "text", "value": "01/12/2026"} or dt["after"]["saved"] != "05/12/2026" or dt["after"]["value"] != "05/12/2026":
        fails.append(f"ô ngày (Ngày ký HĐ) phải là ô chữ dd/mm/yyyy (không dùng type=date — trùng lịch trình duyệt), gõ 5.12.2026 lưu 05/12/2026: {dt}")
    dp = js("const q = () => document.querySelector('#pane-fill tr[data-field=\"hd_ngay_ky\"] input'); q().click();"
            "await new Promise(r => setTimeout(r, 100)); const pop = document.querySelector('.dp-pop');"
            "if (!pop) return {open: false}; const w = pop.getBoundingClientRect().width;"
            "const b = pop.querySelector('.dp-day[data-iso=\"2026-12-15\"]'); b.click();"
            "await new Promise(r => setTimeout(r, 200)); const v = TX.ui.debug.fillTab.session.values.hd_ngay_ky;"
            "const r = {open: true, w, closed: !document.querySelector('.dp-pop'), saved: v && v.value};"
            "q().scrollIntoView({block: 'center'}); await new Promise(r => setTimeout(r, 150)); q().click();"
            "await new Promise(r => setTimeout(r, 100)); const p2 = document.querySelector('.dp-pop'); r.reopen = !!p2;"
            "r.inView = !!p2 && p2.getBoundingClientRect().bottom <= innerHeight && p2.getBoundingClientRect().top >= 0;"
            "r.nativeDate = document.querySelectorAll('input[type=date]').length;"
            "const t = document.createElement('div'); t.append(TX.ui.dom.valueInput('date', '')); const ti = t.firstChild;"
            "ti.value = '05'; ti.dispatchEvent(new InputEvent('input', {inputType: 'insertText'}));"
            "ti.value += '1'; ti.dispatchEvent(new InputEvent('input', {inputType: 'insertText'}));"
            "ti.value += '2'; ti.dispatchEvent(new InputEvent('input', {inputType: 'insertText'})); r.typed = ti.value; return r;")
    print("lịch chọn ngày:", dp)
    if not dp.get("open") or not dp.get("reopen") or not dp.get("inView") or dp.get("nativeDate") or dp.get("typed") != "05/12/" or dp["w"] < 340 or not dp["closed"] or dp["saved"] != "15/12/2026":
        fails.append(f"lịch chọn ngày của tool phải mở khi bấm ô, rộng ≥340px, chọn ngày thì lưu dd/mm/yyyy: {dp}")
    shot("18a_fill_data")
    js("document.dispatchEvent(new MouseEvent('mousedown', {bubbles: true})); TX.ui.debug.fillSetValue('hd_ngay_ky', '01/12/2026'); return true;")
    if not s["next"] or n_rows < 10:
        fails.append(f"bước 2: nhập đủ trường bắt buộc thì Tiếp phải mở (dòng={n_rows}): {s}")
    js("await TX.ui.debug.fillNext(); return true;")
    for sid, patch in [("c1", {"field": "qd_so"}), ("c5", {"status": "accepted"}), ("c6", {"field": "ben_b_ten"}),
                       ("c7", {"field": "ben_b_dia_chi"}), ("c8", {"field": "ben_b_dien_thoai"}), ("c9", {"field": "ben_b_mst"})]:
        js(f"TX.ui.debug.fillSpot({json.dumps(sid)}, {json.dumps(patch)}); return true;")
    shot("18b_fill_review_todo")
    nsp = js("return {step: TX.ui.debug.fillStep(), items: document.querySelectorAll('#pane-fill .fsi').length,"
             " red: document.querySelectorAll('#pane-fill .docv .spot-red').length, green: document.querySelectorAll('#pane-fill .docv .spot-green').length,"
             " todo: !!document.querySelector('#pane-fill .fill-grp-todo')};")
    ol = js("const T = TX.ui.debug.fillTab, S = T.session;"
            "const built = TX.fill.build(S, T.fs, T.doc, {mode: 'direct', keep_highlight: false, strip_yellow: false});"
            "const t = built.models[T.doc.parts[0].name].paragraphs[1].text, k = t.indexOf('HĐ-TEST');"
            "const o = T._origLoc({para: '¶2', start: k, end: k + 7}, built); const p = TX.docx.findPara(T.doc, o.para).para.text;"
            "let inside = null; try { T._origLoc({para: '¶2', start: 5, end: 7}, built); } catch (e) { inside = e.message; }"
            "return {final: t, orig: p.slice(o.start, o.end), inside: !!inside};")
    print("bôi chọn trên bản đã điền -> mẫu gốc:", ol)
    if ol["orig"] != "HĐ-TEST" or not ol["inside"]:
        fails.append(f"thêm chỗ điền từ bản đã điền: phải đổi đúng về vị trí gốc, chặn chọn trong giá trị đã điền: {ol}")
    js("TX.ui.debug.fillRejectPending(); return true;")
    s1 = st()
    js("TX.ui.debug.fillReviewAll(); return true;")
    s = st()
    print("bước Duyệt bản điền:", nsp, s1["next"], s["next"])
    if nsp["step"]["id"] != "review" or nsp["step"]["state"] != "S2" or nsp["items"] < 10 or nsp["red"] < 1 or nsp["green"] < 4 or not nsp["todo"] \
            or s1["next"] or not s["next"]:
        fails.append(f"bước Duyệt bản điền: phải vào thẳng từ Dữ liệu, có mục Cần xử lý + bản đã điền tô xanh/đỏ; Tiếp chỉ mở khi hết chỗ chờ và đã đánh dấu Đúng: {nsp} {s1} {s}")
    rv = js("return {green: document.querySelectorAll('#pane-fill .docv .spot-green').length,"
            " txt: document.querySelector('#pane-fill .docv [data-para=\"¶2\"]').textContent};")
    shot("18c_fill_review")
    # T060: kiểm ngữ nghĩa bằng AI GIẢ ở đầu bước 4 (văn bản đã che; chỉ cảnh báo)
    try:
        sem = js("await TX.ai.saveSettings({enabled: true, notice_seen: true, provider: 'claude', fallback: null}); await TX.ai.setKey('claude', 'sk-fake-ui');"
                 "window.__semBody = null; TX.ai._fetch = async (url, init) => { const b = JSON.parse(init.body); window.__semBody = b;"
                 " return new Response(JSON.stringify({id:'m', type:'message', role:'assistant', model:'claude-haiku-5-5', stop_reason:'end_turn',"
                 " content:[{type:'text', text: JSON.stringify({warnings: [{spot: 'c6', kind: 'role', msg: 'Tên Bên B trong phần Bên A?'}]})}],"
                 " usage:{input_tokens: 500, output_tokens: 30}}), {status: 200, headers: {'content-type':'application/json'}}); };"
                 "window.__dlg = TX.ui.dom.dialog; TX.ui.dom.dialog = async () => true; TX.ui.bus.emit('ai-changed'); TX.ui.debug.fillGo(2);"
                 "await TX.ui.debug.fillSemantic();"
                 "const S = TX.ui.debug.fillTab.session, sent = JSON.stringify(window.__semBody || '');"
                 "const vals = TX.fill.values(S, TX.ui.debug.fillTab.fs);"
                 "return {sent: !!window.__semBody, leaked: Object.entries(vals).filter(([k, v]) => typeof v === 'string' && v.length >= 6 && sent.includes(v)).map(([k]) => k),"
                 " warn: [...document.querySelectorAll('#pane-fill .fsi .fv-warn')].filter(x => /AI nghi/.test(x.textContent)).length,"
                 " chip: [...document.querySelectorAll('#pane-fill .fill-toolbar .chip-st')].some(x => /AI: 1 cảnh báo/.test(x.textContent)),"
                 " btn: [...document.querySelectorAll('#pane-fill .fill-toolbar button')].some(x => /ngữ nghĩa/.test(x.textContent))};", 30)
        print("bước 4 kiểm ngữ nghĩa (AI giả):", sem)
        shot("18c2_fill_semantic")
        if not sem["sent"] or sem["leaked"] or sem["warn"] != 1 or not sem["chip"] or not sem["btn"]:
            fails.append(f"bước 4 kiểm ngữ nghĩa sai: {sem}")
    finally:
        js("TX.ui.dom.dialog = window.__dlg || TX.ui.dom.dialog; TX.ai._fetch = undefined; await TX.ai.setKey('claude', '');"
           "await TX.ai.saveSettings({enabled: false}); TX.ui.bus.emit('ai-changed'); return true;")
    if rv["green"] < 5 or "Số: 1/HĐ-TEST" not in rv["txt"].replace("Mẫu qd_so", "1") and "Mẫu qd_so" not in rv["txt"]:
        fails.append(f"bước 4: bản xem trước phải hiện giá trị đã điền, tô xanh: {rv}")
    js("TX.ui.debug.fillReviewAll(); await TX.ui.debug.fillNext(); return true;")
    for _ in range(40):
        if js("return TX.ui.debug.fillCheck();"):
            break
        wait(150)
    ck = js("return TX.ui.debug.fillCheck();")
    print("checklist fixture:", ck)
    shot("18d_fill_export")
    if not ck or any(l == "error" and i in ("untouched", "xml", "consistent") for i, l, _ in ck):
        fails.append(f"bước 5: checklist không được lỗi untouched/xml/consistent: {ck}")
    ok_out = js("const a = TX.ui.debug.fillExportBytes(); if (!a) return null;"
                "const d = await TX.docx.open(new Uint8Array(a), 'o.docx'); return d.parts[0].model.paragraphs[1].text;", 30)
    if not ok_out or "Mẫu qd_so" not in ok_out:
        fails.append(f"file xuất đọc lại phải có giá trị đã điền: {ok_out!r}")
    if not any(i == "semantic" and l == "warn" and n == 1 for i, l, n in ck):
        fails.append(f"checklist phải có mục semantic (cảnh báo) sau khi kiểm ngữ nghĩa: {ck}")
    # T058/T059: xuất .docx -> nhớ mẫu; báo cáo mapping .xlsx
    ex = js("window.__memDef = TX.fill.settings().use_memory; await TX.fill.saveSettings({use_memory: true});"
            "window.__logFiles = {}; window.__ld = TX.fill.logDir; TX.fill.logDir = () => ({name: 'LogThu',"
            " async queryPermission() { return 'granted'; }, async requestPermission() { return 'granted'; },"
            " async getFileHandle(n) { return {async createWritable() { let b = ''; return {async write(t) { b += t; }, async close() { window.__logFiles[n] = b; }}; }}; }});"
            "TX.ui.debug.fillTab.session.force_export = true; await TX.ui.debug.fillExport(); TX.fill.logDir = window.__ld;"
            "const lf = Object.entries(window.__logFiles); window.__logOk = lf.length === 1 && /_dienmau_.*\\.json$/.test(lf[0][0]) && JSON.parse(lf[0][1]).schema === 'toolexcel.fill-log/1';"
            "const m = TX.fill.memory(); const S = TX.ui.debug.fillTab.session;"
            "const n = S.spots.filter(s => s.status === 'accepted').length;"
            "await TX.ui.debug.fillReport(); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(window.__savedData);"
            "const ws = wb.worksheets[0];"
            "return {memDef: window.__memDef, log: window.__logOk, state: S.state, mem: m.length, memSpots: m[0] && m[0].spots.length, acc: n, report: window.__saved.name,"
            " sheets: wb.worksheets.length, head: ws.getRow(1).values.slice(1), rows: ws.rowCount - 1, spots: S.spots.length};", 60)
    print("xuất + nhớ mẫu + báo cáo:", {k: v for k, v in ex.items() if k != "head"})
    if ex["memDef"] is not False:
        fails.append(f"mẫu đã nhớ phải TẮT mặc định (môi trường phát triển): {ex['memDef']}")
    if not ex["log"] or ex["state"] != "S6" or ex["mem"] != 1 or ex["memSpots"] != ex["acc"] or not ex["report"].endswith("_mapping.xlsx") \
            or ex["sheets"] != 1 or len(ex["head"]) != 7 or ex["rows"] != ex["spots"]:
        fails.append(f"xuất/nhớ mẫu/báo cáo sai: {ex}")
    # gặp lại đúng mẫu: bước 3 nạp sẵn chỗ từ bộ nhớ, không gọi AI
    js("await TX.fill.clearSession(); TX.ui.debug.fillTab.session = TX.fill.newSession(TX.ui.debug.fillTab.fs.id); TX.ui.debug.fillGo(0); return true;")
    load("Word", fx / "placeholders.docx")
    js("await TX.ui.debug.fillConfirm(); await TX.ui.debug.fillNext(); return true;")
    for name, typ, src, req, fill in fields:
        if typ == "list":
            js(f"TX.ui.debug.fillSkipList({json.dumps(name)}); return true;")
        elif src != "derived" and req and fill:
            js(f"TX.ui.debug.fillSetValue({json.dumps(name)}, {json.dumps(sample.get(typ, 'Mẫu ' + name))}); return true;")
    js("TX.ui.debug.fillConfirmValues(); await TX.ui.debug.fillNext(); await TX.ui.debug.fillRecall(); return true;")
    mem = js("const S = TX.ui.debug.fillTab.session; const m = S.spots.filter(s => s.origin === 'memory');"
             "return {n: m.length, green: m.filter(s => s.color === 'green').length, ai: S.ai_calls.length,"
             " btn: m.length > 0 && m.every(s => s.status === 'accepted'),"
             " why: document.querySelectorAll('#pane-fill .fsi-why').length && [...document.querySelectorAll('#pane-fill .fsi-why')].some(x => /nhớ từ lần trước/.test(x.textContent))};")
    print("gặp lại mẫu (nhớ):", mem)
    shot("18d2_fill_memory")
    if mem["n"] != ex["memSpots"] or mem["ai"] or not mem["btn"] or not mem["why"]:
        fails.append(f"nhớ mẫu: lần 2 phải nạp đủ chỗ từ bộ nhớ, không gọi AI: {mem}")
    real = WEB / "golden" / "local" / "dien_mau"
    if (real / "mau.docx").exists() and (real / "ds_thuoc.xlsx").exists():
        # mẫu thật + Excel thật: bảng Phụ lục (chỉ in số đếm, không in nội dung)
        js("await TX.fill.clearSession(); TX.ui.debug.fillTab.session = TX.fill.newSession('hd_thuoc_ttms'); TX.ui.debug.fillGo(0); return true;")
        load("Word", real / "mau.docx")
        js("await TX.ui.debug.fillConfirm(); await TX.ui.debug.fillNext(); return true;")
        for name, typ, src, req, fill in fields:
            if typ != "list" and src != "derived" and req and fill:
                js(f"TX.ui.debug.fillSetValue({json.dumps(name)}, {json.dumps(sample.get(typ, 'Mẫu ' + name))}); return true;")
        js("TX.ui.debug.fillConfirmValues(); return true;")
        js(f"await TX.ui.debug.fillLoadExcel('ds_thuoc.xlsx', __ab({json.dumps(b64(str(real / 'ds_thuoc.xlsx')))})); return true;", 60)
        js("TX.ui.debug.fillList('ds_thuoc', {filters: []}); return true;", 60)
        kcb = js("return TX.ui.debug.fillTab.session.lists[0].rows[0].values.ma_kcb;")
        # không còn trường nhập tay ma_kcb: lọc theo Mã KCB thêm thẳng ở khung Excel
        js(f"TX.ui.debug.fillList('ds_thuoc', {{filters: [{{col: 'ma_kcb', op: '=', value: {json.dumps(kcb)}}}]}}); return true;", 60)
        ls = js("return TX.ui.debug.fillLists();")
        print("Excel thật:", [{k: v for k, v in x.items() if k != "map"} for x in ls], "cột đoán:", sorted((ls[0]["map"] or {}).keys()))
        js("document.querySelector('#pane-fill .fill-list').scrollIntoView(); return true;")
        shot("18e_fill_real_excel")
        js("TX.ui.debug.fillApproveList('ds_thuoc'); await TX.ui.debug.fillNext(); return true;")
        row = js("const s = TX.ui.debug.fillTab.session.spots.find(x => x.kind === 'row'); return s && {id: s.id, cells: s.cells.map(c => c.col)};")
        print("mẫu thật bước 3, bảng lặp:", row)
        if not row or row["cells"][:4] != ["#stt", "ten_thuoc", "hoat_chat", "nong_do"] or "qc_bc_dd" not in row["cells"]:
            fails.append(f"bảng Phụ lục: ghép ô -> cột sai: {row}")
        if row:
            js(f"TX.ui.debug.fillSpot({json.dumps(row['id'])}, {{status: 'accepted'}}); TX.ui.debug.fillRejectPending(); return true;")
            shot("18f_fill_real_rows")
            js("document.querySelector('#pane-fill .fill-preview').scrollTop = 1e9; return true;")
            shot("18g_fill_real_review")
            js("TX.ui.debug.fillReviewAll(); await TX.ui.debug.fillNext(); return true;")
            for _ in range(80):
                if js("return TX.ui.debug.fillCheck();"):
                    break
                wait(200)
            ck = js("return TX.ui.debug.fillCheck();")
            print("checklist mẫu thật + Excel:", ck)
            shot("18h_fill_real_export")
            nrows = js("const a = TX.ui.debug.fillExportBytes(); if (!a) return null; const d = await TX.docx.open(new Uint8Array(a), 'o.docx');"
                       "return d.parts[0].model.tables[1].rows.length;", 60)
            print("bảng T2 trong file xuất:", nrows, "dòng; danh sách:", ls[0]["n"])
            if not ck or any(i in ("untouched", "xml", "table") and l == "error" for i, l, _ in ck) or nrows != ls[0]["n"] + 3:
                fails.append(f"mẫu thật: bảng Phụ lục điền sai (dòng={nrows}, cần {ls[0]['n'] + 3} ở chế độ Track): {ck}")
    # nút "Phiên mới" (mọi bước): xoá phiên đang làm, về bước 1
    rs = js("const vis = !document.querySelector('#pane-fill .fill-reset').hidden; await TX.ui.debug.fillNewSession();"
            "const T = TX.ui.debug.fillTab; return {vis, state: T.session.state, step: T.step, tpl: !!T.session.template, doc: !!T.doc,"
            " hidden: document.querySelector('#pane-fill .fill-reset').hidden};")
    print("phiên mới:", rs)
    if not rs["vis"] or rs["state"] != "S0" or rs["step"] != 0 or rs["tpl"] or rs["doc"] or not rs["hidden"]:
        fails.append(f"nút Phiên mới phải hiện khi đang có phiên và đưa về bước 1 trống: {rs}")
    js("TX.ui.dom.confirm = window.__cf; TX.app.saveFile = window.__sf; await TX.fill.forget(null); await TX.fill.saveSettings({use_memory: false}); return true;")
    return fails


def _prep_qt_env(scratch: Path) -> None:
    import PySide6
    src = Path(PySide6.__file__).parent / "Qt" / "plugins" / "platforms"
    dst = scratch / "qt_platforms"
    if not dst.exists():
        shutil.copytree(src, dst)
    # macOS: file trong ~/Documents có cờ "hidden" (chflags) -> QDir của Qt bỏ qua -> "không tìm thấy plugin".
    for f in dst.iterdir():
        if hasattr(os, "chflags"):
            try:
                os.chflags(f, 0)
            except OSError:
                pass
    os.environ.setdefault("QT_QPA_PLATFORM_PLUGIN_PATH", str(dst))
    os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
    os.environ.setdefault("QTWEBENGINE_CHROMIUM_FLAGS", "--disable-gpu --disable-logging")
    os.environ.setdefault("QT_QUICK_BACKEND", "software")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dist", action="store_true")
    ap.add_argument("--mock", action="store_true")
    ap.add_argument("--input")
    ap.add_argument("--sheet")
    ap.add_argument("--ai", default="")
    ap.add_argument("--st", default="")
    ap.add_argument("--start", type=int, default=0)
    ap.add_argument("--master")
    ap.add_argument("--master-sheet", default="")
    ap.add_argument("--synthetic", type=int, default=1000, help="số dòng cho phép thử hiệu năng (0 = bỏ)")
    ap.add_argument("--size", default="1366x650")
    ap.add_argument("--out", default=str(Path(tempfile.gettempdir()) / "toolexcel_ui"))
    ap.add_argument("--prefix", default="")
    a = ap.parse_args()

    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    _prep_qt_env(out)

    from PySide6.QtCore import QEventLoop, QTimer, QUrl
    from PySide6.QtWebEngineCore import QWebEnginePage, QWebEngineSettings
    from PySide6.QtWebEngineWidgets import QWebEngineView
    from PySide6.QtWidgets import QApplication

    app = QApplication(sys.argv[:1])
    console: list = []

    class Page(QWebEnginePage):
        def javaScriptConsoleMessage(self, level, msg, line, src):  # noqa: N802
            lv = {0: "info", 1: "warn", 2: "ERROR"}.get(int(level.value) if hasattr(level, "value") else int(level), str(level))
            console.append((lv, msg, f"{Path(src).name if src else ''}:{line}"))

    view = QWebEngineView()
    page = Page(view)
    view.setPage(page)
    s = page.settings()
    s.setAttribute(QWebEngineSettings.LocalContentCanAccessFileUrls, True)
    w, h = (int(x) for x in a.size.split("x"))
    view.resize(w, h)
    view.show()

    def wait(ms: int) -> None:
        loop = QEventLoop()
        QTimer.singleShot(ms, loop.quit)
        loop.exec()

    def js(code: str, timeout: float = 30.0):
        """Chạy một thân hàm async; trả giá trị (JSON) hoặc ném lỗi."""
        page.runJavaScript("window.__r = undefined;")
        wrapped = ("(async () => {" + code + "})().then(v => { window.__r = JSON.stringify({ok: v === undefined ? null : v}); },"
                   " e => { window.__r = JSON.stringify({err: String(e && e.stack || e)}); });")
        page.runJavaScript(wrapped)
        t0 = time.time()
        while time.time() - t0 < timeout:
            box = {}
            loop = QEventLoop()

            def got(v, box=box, loop=loop):
                box["v"] = v
                loop.quit()
            page.runJavaScript("window.__r", 0, got)
            QTimer.singleShot(2000, loop.quit)
            loop.exec()
            v = box.get("v")
            if v:
                r = json.loads(v)
                if "err" in r:
                    raise RuntimeError(r["err"])
                return r["ok"]
            wait(40)
        raise TimeoutError(code[:120])

    shots = []

    def shot(name: str) -> None:
        wait(250)
        p = out / f"{a.prefix}{name}.png"
        view.grab().save(str(p))
        shots.append(str(p))
        print("ảnh:", p)

    def b64(path: str) -> str:
        return base64.b64encode(Path(path).read_bytes()).decode()

    # ---------------- nạp trang ----------------
    if a.dist:
        page.load(QUrl.fromLocalFile(str(WEB / "dist" / "ToolExcel.html")))
    else:
        html = (WEB / "index.html").read_text(encoding="utf-8")
        if a.mock:
            html = html.replace('<script src="src/ui/style.js"></script>',
                                '<script>globalThis.TX_FORCE_MOCK = true;</script>\n'
                                '<script src="tests/ui/mock_app.js"></script>\n<script src="src/ui/style.js"></script>')
        # trang tạm nằm trong web/tests/ui/ -> <base> trỏ về web/ để đường dẫn src/... vẫn đúng
        html = html.replace("<head>", f'<head>\n<base href="{QUrl.fromLocalFile(str(WEB) + "/").toString()}">', 1)
        tmp = WEB / "tests" / "ui" / "_page.html"
        tmp.write_text(html, encoding="utf-8")
        page.load(QUrl.fromLocalFile(str(tmp)))
    loop = QEventLoop()
    page.loadFinished.connect(lambda ok: loop.quit())
    QTimer.singleShot(20000, loop.quit)
    loop.exec()

    helpers = """
      window.__ab = (b) => { const s = atob(b); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; };
      window.__click = (sel, text) => { const els = [...document.querySelectorAll(sel)].filter(e => !text || e.textContent.includes(text));
        if (!els.length) throw new Error('không thấy ' + sel + ' ' + (text||'')); els[els.length-1].click(); return true; };
      // giữ lại Blob được "tải về" để kiểm tra nội dung file xuất
      window.__blobs = []; const _cou = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { window.__blobs.push(b); return _cou(b); };
      window.__lastXlsx = async () => { const b = window.__blobs[window.__blobs.length - 1]; if (!b) return null;
        const wb = XLSX.read(new Uint8Array(await b.arrayBuffer()), {type: 'array'}); const ws = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(ws, {header: 1, defval: ''}); return {sheets: wb.SheetNames, nrows: rows.length, header: rows[0]}; };
      window.__until = async (f, ms=20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (f()) return true; await new Promise(r => setTimeout(r, 30)); } throw new Error('hết giờ chờ: ' + f); };
    """
    page.runJavaScript(helpers)
    ok = True
    try:
        t_boot = time.time()
        js("await TX.ui.ready; if (!TX.ui.debug.ready) throw new Error('UI chưa sẵn sàng (xem console)'); return true;", 120)
        print(f"khởi động: {time.time() - t_boot:.1f}s; app thật: {js('return !(TX.app && TX.app.__mock);')}")
        shot("01_compare_empty")

        if a.input:
            name = Path(a.input).name
            js(f"await TX.ui.debug.loadInput({json.dumps(name)}, __ab({json.dumps(b64(a.input))})); return true;")
            opt = {"preview": True}
            if a.sheet:
                opt["sheet"] = a.sheet
            if a.ai:
                opt["ai"] = a.ai
            if a.st:
                opt["st"] = a.st
            if a.start:
                opt["startRow"] = a.start
            js(f"TX.ui.debug.setInput({json.dumps(opt)}); return true;")
            shot("02_compare_file_preview")
            js("document.querySelector('.tab-compare .btn.toggle').click(); return true;")   # tắt xem thử
            t0 = time.time()
            js("await TX.ui.debug.run(); return TX.ui.debug.state();", 300)
            st = js("return TX.ui.debug.state();")
            print(f"chạy: {time.time() - t0:.1f}s · {st['results']} dòng · {st['summary']} · {st['phase']}")
            shot("03_compare_results")
            stt_chk = js("const t = TX.ui.debug.table; const k = t.vt.keys.slice(0, 5);"
                         " return {head: t.vt.headRow.children[0].textContent, rows: k.map(i => [t._display(i, 'source_row'), t.results[i].source_row, t.results[i].input_stt])};")
            print("cột STT:", stt_chk)
            # chọn 1 dòng có ứng viên để bảng ứng viên có nội dung, rồi kiểm tooltip ô bị cắt "…"
            js("const s = TX.ui.debug.state(); const i = s.viewStatuses.findIndex(x => x === 'REVIEW');"
               " if (i >= 0) TX.ui.debug.select(i); return true;")
            tf, tr = check_tooltips(js, {"kết quả": ".tab-compare .vt-cell", "ứng viên": "table.cands td"})
            print("tooltip ô bị cắt:", tr)
            if tf:
                ok = False
                for f in tf:
                    print("  ✗", f)
            # chọn dòng cần duyệt đầu tiên
            idx = js("const s = TX.ui.debug.state(); return s.viewStatuses.findIndex(x => x === 'REVIEW' || x === 'FOUND_NAME');")
            if idx is not None and idx >= 0:
                js(f"TX.ui.debug.select({idx}); return true;")
                shot("04_compare_detail")
                print("cột ứng viên:", js("return TX.ui.debug.candCols();"))
                cur_before = js("return TX.ui.debug.state().current;")
                js("TX.ui.debug.decide('ACCEPT'); return true;")
                st2 = js("return TX.ui.debug.state();")
                print(f"xác nhận dòng {cur_before} -> nhảy tới {st2['current']} · {st2['summary']}")
                shot("05_compare_after_accept")
                # phím mũi tên
                js("const b = document.querySelector('.tab-compare .vt-body'); b.focus();"
                   "b.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowDown', bubbles: true}));"
                   "b.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowDown', bubbles: true})); return true;")
                print("sau 2 lần ↓:", js("return TX.ui.debug.state().current;"))
                # sửa cột Duyệt
                js("const t = TX.ui.debug.table; const i = t.vt.currentIndex(); t.openEditor(i);"
                   "const s = document.querySelector('.vt-editor'); return !!s;")
                shot("06_review_editor")
                js("const s = document.querySelector('.vt-editor'); if (s) { s.value = 'DEFER'; s.dispatchEvent(new Event('change')); } return true;")
            # Xác nhận trong nhóm 'Tìm thấy tên' -> dòng thành Khớp, rời nhóm, chip đổi số, nhảy đúng dòng kế
            fails = check_decide_flow(js, shot)
            if fails:
                for f in fails:
                    print("  ✗", f)
                ok = False
            else:
                print("kịch bản xác nhận -> Khớp: ✓")
            # nút "Duyệt cùng tên" và "Export theo template" đã bỏ khỏi giao diện (2026-11-24)
            btns = js("return [...document.querySelectorAll('.tab-compare .row.bottom button')].map(b => b.textContent.trim());")
            print("nút cuối tab Đối chiếu:", btns)
            if any("Duyệt cùng tên" in b or "template" in b for b in btns) or not any("Export Excel" in b for b in btns):
                ok = False
                print("  ✗ hàng nút cuối tab Đối chiếu không đúng (chỉ còn Export Excel)")
            # lọc chip + tìm
            js("document.querySelector('.chip').click(); const f = document.querySelector('.find'); f.value = 'a'; f.dispatchEvent(new Event('input')); return true;")
            shot("08_filter")
            js("document.querySelector('.chip').click(); const f = document.querySelector('.find'); f.value = ''; f.dispatchEvent(new Event('input')); return true;")
            # export
            res = js("TX.ui.debug.exportPlain(); await __until(() => document.querySelector('.modal-back')); "
                     "const t = document.querySelector('.modal').textContent; document.querySelector('.modal button').click(); return t;", 60)
            print("export:", res.replace("\n", " "), "| file:", js("return await __lastXlsx();"))
            # file xuất = mẫu cố định: tiêu đề của mẫu, CHỈ các dòng Khớp (người dùng chốt 2026-11-24)
            fx = js("return await __lastXlsx();")
            n_khop = js("return TX.app.matchExportRows(TX.ui.debug.table.results).length;")
            hdr = [str(h).split(" (")[0].strip() for h in fx["header"]]
            if hdr[:5] != ["HOẠT CHẤT", "NỒNG ĐỘ HÀM LƯỢNG", "STT TRONG HỒ SƠ MỜI THẦU", "PRODUCT CODE", "PRODUCT NAME"] \
                    or fx["nrows"] != 1 + n_khop:
                ok = False
                print(f"  ✗ file xuất không đúng mẫu: {fx['header']} · {fx['nrows']} dòng (cần 1 + {n_khop} dòng Khớp)")
            else:
                print(f"export theo mẫu: ✓ ({n_khop} dòng Khớp)")
            # Export theo template: bỏ khỏi giao diện (2026-11-24) — sẽ làm lại theo template + cấu hình người dùng cung cấp

        if a.synthetic:
            n = a.synthetic
            code = f"""
              const P = (globalThis.TX_SEED || {{products: []}}).products;
              const aoa = [['STT', 'Tên hoạt chất', 'Nồng độ, hàm lượng']];
              for (let i = 0; i < {n}; i++) {{ const p = P[(i * 7) % P.length]; aoa.push([i + 1, p.ActiveIngredient, p.Strength]); }}
              const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Data');
              const ab = XLSX.write(wb, {{type: 'array', bookType: 'xlsx'}});
              await TX.ui.debug.loadInput('synthetic.xlsx', ab);
              TX.ui.debug.setInput({{sheet: 'Data', ai: 'B', st: 'C', startRow: 2}});
              // huỷ giữa chừng
              const pr = TX.ui.debug.run(); await new Promise(r => setTimeout(r, 400)); TX.ui.debug.cancel(); await pr;
              window.__cancelPhase = TX.ui.debug.state().phase + ' / ' + TX.ui.debug.state().summary;
              const t0 = performance.now(); window.__runP = TX.ui.debug.run(); await new Promise(r => setTimeout(r, 900));
              window.__midPhase = TX.ui.debug.state().phase + ' · ' + document.querySelector('.bar-text').textContent;
              await window.__runP; const t1 = performance.now();
              const body = document.querySelector('.tab-compare .vt-body');
              let worst = 0;
              for (let k = 0; k < 40; k++) {{ const a = performance.now(); body.scrollTop = k * 700; body.dispatchEvent(new Event('scroll'));
                TX.ui.debug.table.vt._render(); worst = Math.max(worst, performance.now() - a); }}
              const a2 = performance.now(); const f = document.querySelector('.find'); f.value = 'acid'; f.dispatchEvent(new Event('input'));
              const tFind = performance.now() - a2; f.value = ''; f.dispatchEvent(new Event('input'));
              const a3 = performance.now(); document.querySelectorAll('.tab-compare .vt-hcell')[1].click(); const tSort = performance.now() - a3;
              const rowsInDom = document.querySelectorAll('.tab-compare .vt-row').length;
              return {{run_ms: Math.round(t1 - t0), worst_scroll_ms: Math.round(worst), find_ms: Math.round(tFind), sort_ms: Math.round(tSort),
                       rows_in_dom: rowsInDom, state: TX.ui.debug.state().summary, cancel: window.__cancelPhase, mid: window.__midPhase}};
            """
            print("hiệu năng:", js(code, 600))
            js("document.querySelectorAll('.tab-compare .vt-hcell')[4].click(); return true;")
            shot("09_synthetic_1000")

        # ---------------- master ----------------
        js("TX.ui.debug.tab('master'); return true;")
        shot("10_master")
        if a.master:
            nm = Path(a.master).name
            js(f"await TX.ui.debug.loadMaster({json.dumps(nm)}, __ab({json.dumps(b64(a.master))})); return true;", 60)
            if a.master_sheet:
                js(f"document.querySelector('.tab-master select.sheet').value = {json.dumps(a.master_sheet)}; return true;")
            t0 = time.time()
            js("TX.ui.debug.importMaster(); await __until(() => document.querySelector('.modal-back')); "
               "return document.querySelector('.modal').textContent;")
            shot("11_master_confirm")
            js("__click('.modal button', 'Có'); await __until(() => /ImportId|THẤT BẠI/.test(TX.ui.debug.masterState().log), 300000); return true;", 320)
            print(f"nạp master: {time.time() - t0:.1f}s ·", js("return TX.ui.debug.masterState();"))
            shot("12_master_imported")
            js("const b = document.querySelector('.modal-back .modal-btn'); if (b) b.click(); return true;")
        js("TX.ui.debug.setSearch('amox', '500'); return true;")
        print("tìm master:", js("return TX.ui.debug.masterState().count;"))
        shot("13_master_search")
        # tìm theo mã sản phẩm (ô mới) — "chứa chuỗi"
        mc = js("TX.ui.debug.setSearch('', '', '212212'); const n = TX.ui.debug.masterState().rows;"
                " const ok = [...document.querySelectorAll('.tab-master .vt-row')].every(r => r.textContent.includes('212212'));"
                " return {n, ok};")
        print("tìm master theo mã '212212':", mc)
        if not mc["n"] or not mc["ok"]:
            ok = False
            print("  ✗ tìm theo mã sản phẩm không đúng")
        shot("13a_master_search_code")
        js("TX.ui.debug.setSearch('amox', '500', ''); return true;")
        tf, tr = check_tooltips(js, {"master": ".tab-master .vt-cell"})
        print("tooltip master:", tr)
        if tf:
            ok = False
            for f in tf:
                print("  ✗", f)
        fails_m = check_master_edit(js, shot)
        if fails_m:
            ok = False
            for f in fails_m:
                print("  ✗", f)
        else:
            print("sửa master trên bảng: ✓")

        # ---------------- PDF ----------------
        fails_p = check_pdf_tab(js, shot)
        if fails_p:
            ok = False
            for f in fails_p:
                print("  ✗", f)
        else:
            print("tab PDF: ✓")

        # ---------------- Điền mẫu (khung P0) ----------------
        js("TX.ui.debug.tab('fill'); return true;")
        shot("17_fill")
        fl = js("const r = document.getElementById('pane-fill');"
                "const b = [...r.querySelectorAll('.fill-step')];"
                "return {steps: b.map(x => x.textContent), locked: b.map(x => x.disabled),"
                " next: r.querySelector('.fill-head-r .btn-primary').disabled, st: TX.ui.debug.fillStep()};")
        print("điền mẫu:", fl)
        if len(fl["steps"]) != 4 or fl["locked"] != [False, True, True, True] or not fl["next"] or any("Đề xuất" in x for x in fl["steps"]):
            ok = False
            print("  ✗ tab Điền mẫu: cần 4 bước (không còn Đề xuất điền), chỉ bước 1 mở, nút Tiếp khoá")
        fails_f = check_fill_tab(js, shot, b64)
        if fails_f:
            ok = False
            for f in fails_f:
                print("  ✗", f)
        else:
            print("tab Điền mẫu bước 1: ✓")
        fails_c = check_capture(js, b64, out)
        for f in fails_c:
            ok = False
            print("  ✗", f)
        if not fails_c:
            print("chụp trang 1 PDF: ✓")
        fails_a = check_fill_ai(js, shot, b64, wait)
        for f in fails_a:
            ok = False
            print("  ✗", f)
        if not fails_a:
            print("bước 2 đọc PDF bằng AI (giả): ✓")
        fails_f = check_fill_flow(js, shot, b64, wait)
        if fails_f:
            ok = False
            for f in fails_f:
                print("  ✗", f)
        else:
            print("tab Điền mẫu bước 2–5: ✓")

        # ---------------- cấu hình ----------------
        js("TX.ui.debug.tab('settings'); return true;")
        shot("14_settings")
        st_cfg = js("const r = document.getElementById('pane-settings');"
                    "return {titles: [...r.querySelectorAll('.settings-card > .title')].map(x => x.textContent),"
                    " inputs: r.querySelectorAll('.settings-card:not(.settings-fill):not(.settings-ai) :is(textarea, input, select, button)').length,"
                    " fill: r.querySelectorAll('.settings-fill .fill-saved input').length,"
                    " fs: r.querySelectorAll('.settings-fill .fill-fs-row').length,"
                    " special: r.querySelectorAll('.rules-table')[0] ? r.querySelectorAll('.rules-table')[0].querySelectorAll('tbody tr').length : 0,"
                    " hist: r.querySelectorAll('.hist-table:not(.rules-table) tbody tr').length};")
        print("cấu hình:", st_cfg)
        if st_cfg["titles"] != ["Các lần chạy gần đây", "Quy tắc đặc thù", "Điền mẫu", "AI"] or st_cfg["inputs"] or not st_cfg["special"] or not st_cfg["hist"]:
            ok = False
            print("  ✗ tab Cấu hình không đúng thiết kế (2 mục chỉ đọc + mục Điền mẫu, có bảng lịch sử + danh sách sản phẩm đặc thù)")
        if st_cfg["fill"] < 9 or st_cfg["fs"] < 1:
            ok = False
            print("  ✗ Cấu hình › Điền mẫu: cần 9 ô Bên B và danh sách bộ trường")
        js("document.querySelector('#pane-settings .settings-fill').scrollIntoView(); return true;")
        shot("14b_settings_fill")
        # ---- Cấu hình › AI: mặc định tắt; bật -> thanh dưới + Disclaimer đổi; tắt lại. Không có request http(s) nào.
        ai0 = js("const r = document.querySelector('#pane-settings .settings-ai');"
                 "r.scrollIntoView(); return {on: r.querySelector('.ai-toggle input').checked,"
                 " keys: r.querySelectorAll('.ai-key input[type=password]').length,"
                 " prices: r.querySelectorAll('.ai-prices tbody tr').length,"
                 " disc: document.querySelector('#disclaimer .disc-text').textContent,"
                 " csp: (document.querySelector('meta[http-equiv=Content-Security-Policy]') || {}).content || ''};")
        shot("14c_settings_ai")
        ai1 = js("await TX.ai.saveSettings({enabled: true}); TX.ui.bus.emit('ai-changed'); TX.ui.debug.tab('fill');"
                 "const d = document.querySelector('#disclaimer .disc-text').textContent;"
                 "const sb = document.getElementById('statusbar').textContent;"
                 "await TX.ai.saveSettings({enabled: false}); TX.ui.bus.emit('ai-changed'); TX.ui.debug.tab('settings');"
                 "return {disc: d, sb, back: document.querySelector('#disclaimer .disc-text').textContent};")
        net = js("return performance.getEntriesByType('resource').map(e => e.name).filter(n => /^https?:/.test(n));")
        print("cấu hình AI:", {k: (v if k != "csp" else v[:60]) for k, v in ai0.items()}, "| bật:", ai1["sb"][-40:], "| request mạng:", net)
        if ai0["on"] or ai0["keys"] != 2 or ai0["prices"] < 3 or "không gởi dữ liệu" not in ai0["disc"] or "api.anthropic.com" not in ai0["csp"]:
            ok = False
            print("  ✗ Cấu hình › AI: phải tắt mặc định, có 2 ô key, bảng giá, Disclaimer 'không gởi', CSP connect-src")
        if "AI: bật" not in ai1["disc"] or "Claude" not in ai1["sb"] or "không gởi dữ liệu" not in ai1["back"]:
            ok = False
            print("  ✗ Bật/tắt AI không đổi Disclaimer / thanh trạng thái")
        if net:
            ok = False
            print("  ✗ Có request mạng khi AI tắt:", net)
        # các nút sao lưu/khôi phục/sửa quy tắc đã bỏ khỏi giao diện (2026-11-24) — TX.app vẫn có, test ở web/tests/app_store.test.cjs
        shot("15_settings_after")
    except Exception as e:  # noqa: BLE001
        ok = False
        print("LỖI:", e)
        shot("99_error")

    print("\n--- console ---")
    errs = 0
    for lv, msg, where in console:
        print(f"[{lv}] {msg}  ({where})")
        if lv == "ERROR":
            errs += 1
    print(f"--- {len(console)} dòng, {errs} lỗi ---")
    err_ui = js("const e = document.getElementById('errbar'); return e && !e.hidden ? e.textContent : '';")
    if err_ui:
        print("THANH LỖI:", err_ui)
        ok = False
    app.quit()
    tmp_page = WEB / "tests" / "ui" / "_page.html"
    if tmp_page.exists():
        tmp_page.unlink()
    return 0 if ok and errs == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
