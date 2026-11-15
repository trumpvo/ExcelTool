#!/usr/bin/env python
"""Chụp ảnh giao diện bản HTML bằng QtWebEngine (Chromium) không cần cửa sổ — để kiểm tra bố cục.

    .venv/bin/python web/tools/ui_shot.py [--dist] [--mock] [--input FILE --sheet S --ai D --st F --start 6]
                                          [--master FILE] [--template FILE] [--size 1366x650] [--out DIR]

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
    ap.add_argument("--template")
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
            # chọn dòng cần duyệt đầu tiên
            idx = js("const s = TX.ui.debug.state(); return s.viewStatuses.findIndex(x => x === 'REVIEW' || x === 'FOUND_NAME');")
            if idx is not None and idx >= 0:
                js(f"TX.ui.debug.select({idx}); return true;")
                shot("04_compare_detail")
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
            # alias
            fidx = js("return TX.ui.debug.state().viewStatuses.findIndex(x => x === 'FOUND_NAME');")
            if fidx is not None and fidx >= 0:
                js(f"TX.ui.debug.select({fidx}); TX.ui.debug.approveAlias(); return true;")
                wait(200)
                shot("07_alias_dialog")
                js("const m = document.querySelector('.modal-back'); if (m) { const b = [...m.querySelectorAll('button')]; b[b.length-1].click(); } return true;")
                wait(600)
                js("const m = document.querySelector('.modal-back'); if (m) { const b = [...m.querySelectorAll('button')]; b[b.length-1].click(); } return true;")
                print("sau alias:", js("return TX.ui.debug.state().summary;"))
            # lọc chip + tìm
            js("document.querySelector('.chip').click(); const f = document.querySelector('.find'); f.value = 'a'; f.dispatchEvent(new Event('input')); return true;")
            shot("08_filter")
            js("document.querySelector('.chip').click(); const f = document.querySelector('.find'); f.value = ''; f.dispatchEvent(new Event('input')); return true;")
            # export
            res = js("TX.ui.debug.exportPlain(); await __until(() => document.querySelector('.modal-back')); "
                     "const t = document.querySelector('.modal').textContent; document.querySelector('.modal button').click(); return t;", 60)
            print("export:", res.replace("\n", " "), "| file:", js("return await __lastXlsx();"))
            if a.template:
                if a.template == "synth":
                    tn = "template.xlsx"
                    tpl_js = ("(() => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet("
                              "[['Dòng', 'Hoạt chất (file)', 'Kết quả', 'ProductCode', 'Kết quả cuối'], ['', '', '', '', '']]), 'Mau');"
                              " return XLSX.write(wb, {type: 'array', bookType: 'xlsx'}); })()")
                else:
                    tn = Path(a.template).name
                    tpl_js = f"__ab({json.dumps(b64(a.template))})"
                res = js(f"TX.ui.debug.setTemplate({json.dumps(tn)}, {tpl_js});"
                         "TX.ui.debug.exportTemplate(); await __until(() => document.querySelector('.modal-back'));"
                         "__click('.modal button', 'Xuất'); await __until(() => document.querySelector('.modal-title') && /Đã xuất|Không xuất|Lỗi/.test(document.querySelector('.modal-title').textContent), 60000);"
                         "const t = document.querySelector('.modal').textContent; __click('.modal button'); return t;", 90)
                print("export template:", res.replace("\n", " "), "| file:", js("return await __lastXlsx();"))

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

        # ---------------- cấu hình ----------------
        js("TX.ui.debug.tab('settings'); return true;")
        shot("14_settings")
        # áp dụng lại quy tắc đặc thù (không đổi nội dung) -> chuẩn hoá lại master
        print("quy tắc:", js("const s = TX.ui.debug.settings; s._applyRules(); await __until(() => document.querySelector('.modal-back'));"
                             "__click('.modal button', 'Có'); await __until(() => document.querySelector('.toast') || document.querySelector('.modal-error'), 60000);"
                             "return (document.querySelector('.toast') || document.querySelector('.modal')).textContent;", 90))
        # sao lưu -> khôi phục từ chính file đó
        print("sao lưu:", js("const n0 = __blobs.length; TX.ui.debug.settings._backup(); await __until(() => __blobs.length > n0);"
                             "window.__bk = __blobs[__blobs.length - 1]; const t = await __bk.text(); return t.length + ' ký tự';", 60))
        print("khôi phục:", js("const f = new File([__bk], 'saoluu.json'); TX.ui.debug.settings._restore(f);"
                               "await __until(() => document.querySelector('.modal-back .modal-btn')); __click('.modal button', 'Khôi phục');"
                               "await __until(() => document.querySelector('.modal-title') && /Đã khôi phục|thất bại/.test(document.querySelector('.modal-title').textContent), 60000);"
                               "const t = document.querySelector('.modal').textContent; __click('.modal button'); return t;", 90))
        print("master gốc:", js("TX.ui.debug.settings._reset(); await __until(() => document.querySelector('.modal-back .modal-btn'));"
                                "__click('.modal button', 'Khôi phục'); await __until(() => [...document.querySelectorAll('.toast')].some(t => /master gốc/.test(t.textContent)) || document.querySelector('.modal-error'), 60000);"
                                "return TX.app.info().productCount + ' sản phẩm';", 90))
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
