/* Tab PDF — chọn file PDF, tìm từ khoá như Ctrl+F của trình duyệt (người dùng chốt 2026-12-02):
 *   Enter = chỗ khớp kế tiếp (chuyển đúng trang, cuộn tới đúng dòng), Shift+Enter = chỗ trước.
 *   Các trang cuộn liên tục; chỗ đang đứng tô cam, các chỗ khớp khác tô vàng.
 *   Danh sách kết quả theo trang (bấm để nhảy). Tìm không dấu tuỳ chọn. Font TCVN3 tự chuyển mã (TX.pdf).
 */
(function (TX) {
  "use strict";
  const UI = TX.ui;
  const D = UI.dom;
  const { el } = D;
  const MAX_LIST = 500;          // danh sách kết quả: tối đa 500 dòng cho nhẹ

  class PdfTab {
    constructor(root) {
      this.root = root;
      this.doc = null;
      this.matches = [];
      this.cur = -1;
      this.pageNo = 0;
      this.viewport = null;
      this.renderTask = null;
      this._timer = 0;
      this._build();
    }

    _build() {
      const r = this.root;
      r.classList.add("tab-pdf");

      // ---- 2 thẻ trên cùng (cùng kiểu tab Đối chiếu): File PDF | Tìm trong PDF
      this.edName = el("input", { type: "text", class: "grow file-name", readonly: "readonly",
        placeholder: "Chưa chọn file PDF…" });
      this.btnClearFile = el("button", { type: "button", class: "file-clear", title: "Đóng file PDF" }, D.icon("x"));
      this.btnClearFile.addEventListener("click", () => this._close());
      this.btnClearFile.hidden = true;
      const btnFile = D.iconButton("folder", "Chọn file PDF…", () => this._pick(), "soft");
      const headL = el("div", { class: "card-head" }, D.icon("file", "head-ico"), el("span", { text: "File PDF" }));
      this.lbInfo = el("div", { class: "pdf-chips" });
      const left = el("div", { class: "card pdf-file-card" },
        el("div", { class: "setup-file-top" }, headL,
          el("div", { class: "file-field grow" }, D.icon("pdf", "file-ico"), this.edName, this.btnClearFile), btnFile),
        this.lbInfo);

      // ô tìm (như Ctrl+F): kính lúp + chữ + bộ đếm nằm trong cùng 1 khung
      this.edFind = el("input", { type: "text", class: "grow pdf-find", spellcheck: "false",
        placeholder: "Nhập từ khoá rồi nhấn Enter…" });
      this.edFind.addEventListener("input", () => this._searchSoon());
      this.edFind.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") { ev.preventDefault(); this._step(ev.shiftKey ? -1 : 1); }
        else if (ev.key === "Escape" && this.edFind.value) { this.edFind.value = ""; this._search(); }
      });
      this.lbCount = el("span", { class: "pdf-count" });
      this.btnClearFind = el("button", { type: "button", class: "file-clear", title: "Xoá từ khoá (Esc)" }, D.icon("x"));
      this.btnClearFind.addEventListener("click", () => { this.edFind.value = ""; this._search(); this.edFind.focus(); });
      const findField = el("div", { class: "file-field grow pdf-find-field" },
        D.icon("search", "find-ico"), this.edFind, this.lbCount, this.btnClearFind);
      this.btnPrev = el("button", { type: "button", class: "btn pdf-nav", title: "Chỗ trước (Shift+Enter)" }, D.icon("chevronUp"));
      this.btnNext = el("button", { type: "button", class: "btn pdf-nav", title: "Chỗ kế tiếp (Enter)" }, D.icon("chevron"));
      this.btnPrev.addEventListener("click", () => this._step(-1));
      this.btnNext.addEventListener("click", () => this._step(1));
      this.cbNoAccent = el("input", { type: "checkbox" });
      this.cbNoAccent.addEventListener("change", () => { this._search(); this.edFind.focus(); });
      const optNoAccent = el("label", { class: "pdf-switch", title: "Gõ 'ham luong' vẫn ra 'hàm lượng'" },
        this.cbNoAccent, el("span", { class: "sw" }), el("span", { text: "Không dấu" }));
      const headR = el("div", { class: "card-head" }, D.icon("search", "head-ico"), el("span", { text: "Tìm trong PDF" }));
      const keys = (k) => el("kbd", { text: k });
      const right = el("div", { class: "card pdf-find-card" },
        el("div", { class: "setup-file-top" }, headR, findField,
          el("div", { class: "pdf-navgrp" }, this.btnPrev, this.btnNext)),
        el("div", { class: "pdf-hint" }, keys("Enter"), " kế tiếp", el("span", { class: "dot", text: "·" }),
          keys("Shift"), "+", keys("Enter"), " trước",
          el("span", { class: "h-ctrl" }, el("span", { class: "dot", text: "·" }), keys("Ctrl"), "+", keys("F"), " vào ô tìm"),
          el("span", { class: "grow" }), optNoAccent));
      r.appendChild(el("div", { class: "setup-cards pdf-top" }, left, right));

      // ---- thân: danh sách kết quả + khung xem 1 trang
      this.list = el("div", { class: "pdf-list" });
      // Cuộn LIÊN TỤC qua các trang (người dùng chốt 2026-12-02, thay cụm nút ◀ Trang ▶).
      // Mỗi trang là 1 khung đúng kích thước; chỉ VẼ các trang ở gần khung nhìn (file nhiều trang vẫn nhẹ).
      this.lbPage = el("div", { class: "pdf-pageno" });
      this.pagesBox = el("div", { class: "pdf-pages" });
      this.empty = el("div", { class: "pdf-empty muted", text: "Chọn file PDF để bắt đầu." });
      this.scroller = el("div", { class: "pdf-scroll" }, this.pagesBox, this.empty);
      this.scroller.addEventListener("scroll", () => this._onScroll(), { passive: true });
      this.pageEls = [];          // [{ el, canvas, hl, base, vp, rendered, task, hlDrawn }]
      const viewer = el("div", { class: "card pdf-viewer" }, this.scroller, this.lbPage);
      r.appendChild(el("div", { class: "pdf-body" }, el("div", { class: "card pdf-list-card" },
        el("div", { class: "card-head" }, D.icon("info", "head-ico"), el("span", { text: "Kết quả tìm" })), this.list), viewer));

      // Ctrl/Cmd+F khi đang ở tab PDF -> vào ô tìm (thay cho ô tìm của trình duyệt, vốn không đọc được PDF trong tool)
      document.addEventListener("keydown", (ev) => {
        if (!this.root.classList.contains("active")) return;
        if ((ev.ctrlKey || ev.metaKey) && (ev.key === "f" || ev.key === "F")) {
          ev.preventDefault();
          this.edFind.focus();
          this.edFind.select();
        }
      });
      // đổi cỡ khung -> vẽ lại trang cho vừa bề ngang (khung hình kế tiếp: tránh lỗi ResizeObserver trên Safari)
      if (typeof ResizeObserver !== "undefined") {
        let pending = false, lastW = 0;
        new ResizeObserver(() => {
          if (pending) return;
          pending = true;
          requestAnimationFrame(() => {
            pending = false;
            const w = this.scroller.clientWidth;
            if (this.doc && Math.abs(w - lastW) > 8) { lastW = w; this._layoutPages(); }
          });
        }).observe(this.scroller);
      }
      this._setInfo();
      this._fillList();
      this._sync();
    }

    onShow() { if (this.doc) this._layoutPages(); }

    // ---------------------------------------------------------------- mở file
    async _pick() {
      const f = await D.pickFile(".pdf,application/pdf");
      if (f) await this._open(f, f.name);
    }
    async _open(file, name) {
      const b = D.busy("Đang đọc PDF…");
      let doc;
      try {
        doc = await TX.pdf.open(file, name, (i, n) => { b.set(`Đang đọc chữ trang ${i}/${n}…`); return true; });
      } catch (e) {
        b.close();
        return D.error("Không mở được PDF", D.errText(e));
      }
      b.close();
      this.doc = doc;
      this.edName.value = name || "";
      this.edName.title = name || "";
      this.btnClearFile.hidden = false;
      this._setInfo();
      UI.bus.emit("pdf-changed");
      this.cur = -1;
      await this._setupPages();
      this._search();
      this.edFind.focus();
    }

    /** Dòng nhãn dưới ô file: số trang, TCVN3, cảnh báo scan (mỗi ý 1 nhãn màu). */
    _setInfo() {
      D.clear(this.lbInfo);
      const doc = this.doc;
      const chip = (cls, ico, text, title) => el("span", { class: "pdf-chip " + cls, title: title || "" },
        ico ? D.icon(ico) : null, el("span", { text }));
      if (!doc) {
        this.lbInfo.appendChild(el("span", { class: "muted", text: "Hỗ trợ PDF có lớp chữ, kể cả font tiếng Việt cũ TCVN3 (.VnTime)." }));
        return;
      }
      this.lbInfo.appendChild(chip("c-info", "file", `${doc.numPages} trang`));
      if (doc.tcvn3Fonts) {
        this.lbInfo.appendChild(chip("c-ok", "check", "TCVN3 → Unicode",
          "Font tiếng Việt cũ (TCVN3) — đã tự chuyển sang Unicode để tìm"));
      }
      if (doc.scanned) {
        this.lbInfo.appendChild(chip("c-warn", "info", "Ảnh scan — không có lớp chữ, không tìm được",
          "PDF này là ảnh chụp/scan nên không có chữ để tìm."));
      } else if (doc.emptyPages.length) {
        const ep = doc.emptyPages;
        const pages = `${ep.slice(0, 12).join(", ")}${ep.length > 12 ? "…" : ""}`;
        this.lbInfo.appendChild(chip("c-warn", "info", `${ep.length} trang không có chữ: ${pages}`,
          `Các trang ảnh scan, không tìm được: ${ep.join(", ")}`));
      }
    }
    /** Thông tin cố định của file đang mở cho chân trang: {name, pages, kind: "unicode"|"tcvn3"|"scan"} hoặc null. */
    fileInfo() {
      const d = this.doc;
      if (!d) return null;
      return { name: d.name || this.edName.value || "", pages: d.numPages,
        kind: d.scanned ? "scan" : d.tcvn3Fonts ? "tcvn3" : "unicode" };
    }
    /** Đóng file đang mở, về trạng thái ban đầu. */
    _close() {
      for (const pe of this.pageEls) this._unrender(pe);
      D.clear(this.pagesBox);
      this.pageEls = [];
      if (this.doc && this.doc.pdf && this.doc.pdf.destroy) { try { this.doc.pdf.destroy(); } catch (_e) { /* bỏ qua */ } }
      this.doc = null;
      this.pageNo = 0;
      this.edName.value = "";
      this.edName.title = "";
      this.btnClearFile.hidden = true;
      this.empty.hidden = false;
      this._setInfo();
      this._search();
      UI.bus.emit("pdf-changed");
    }

    // ---------------------------------------------------------------- tìm
    _searchSoon() {
      clearTimeout(this._timer);
      this._timer = setTimeout(() => this._search(), 180);
    }
    _search() {
      this.matches = this.doc ? TX.pdf.search(this.doc, this.edFind.value, { noAccent: this.cbNoAccent.checked }) : [];
      this.cur = -1;
      this._fillList();
      this._redrawHighlights();
      this._sync();
    }
    /** Enter / ↓ = +1, Shift+Enter / ↑ = -1. Lần đầu: chỗ khớp đầu tiên từ trang đang xem trở đi. */
    _step(dir) {
      if (this._timer) { clearTimeout(this._timer); this._timer = 0; this._search(); }
      const n = this.matches.length;
      if (!n) return this._sync();
      let i;
      if (this.cur < 0) {
        i = dir > 0 ? this.matches.findIndex((m) => m.page >= this.pageNo) : -1;
        if (dir < 0) { for (let k = n - 1; k >= 0; k--) if (this.matches[k].page <= this.pageNo) { i = k; break; } }
        if (i < 0) i = dir > 0 ? 0 : n - 1;
      } else {
        i = (this.cur + dir + n) % n;
      }
      this._showMatch(i);
    }
    async _showMatch(i) {
      const m = this.matches[i];
      if (!m) return;
      this.cur = i;
      this._redrawHighlights();
      const pe = this.pageEls[m.page - 1];
      const curEl = pe && pe.hl.querySelector(".pdf-hl.cur");
      if (curEl) {
        // cuộn để dòng khớp nằm khoảng 1/3 chiều cao khung, và vào giữa nếu trang rộng hơn khung
        const top = pe.el.offsetTop + curEl.offsetTop;
        this.scroller.scrollTop = Math.max(0, top - this.scroller.clientHeight / 3);
        if (pe.el.offsetWidth > this.scroller.clientWidth) {
          this.scroller.scrollLeft = Math.max(0, pe.el.offsetLeft + curEl.offsetLeft - this.scroller.clientWidth / 2);
        }
        this.pageNo = m.page;
        this._renderNear();
      }
      this._markList();
      this._sync();
    }

    // ---------------------------------------------------------------- vẽ trang (cuộn liên tục)
    /** Mở file: tạo 1 khung cho mỗi trang theo kích thước thật, rồi vẽ các trang ở gần khung nhìn. */
    async _setupPages() {
      for (const pe of this.pageEls) if (pe.task) { try { pe.task.cancel(); } catch (_e) { /* bỏ qua */ } }
      D.clear(this.pagesBox);
      this.pageEls = [];
      const n = this.doc.numPages;
      for (let i = 1; i <= n; i++) {
        const page = await this.doc.pdf.getPage(i);
        const canvas = el("canvas", { class: "pdf-canvas" });
        const hl = el("div", { class: "pdf-hl-layer" });
        // lớp chữ trong suốt nằm trên cùng: bôi đen + copy được (chữ đã chuyển mã TCVN3 -> Unicode)
        const tl = el("div", { class: "textLayer" });
        const box = el("div", { class: "pdf-page" }, canvas, hl, tl);
        box.dataset.page = String(i);
        this.pagesBox.appendChild(box);
        this.pageEls.push({ el: box, canvas, hl, tl, textLayer: null, page, base: page.getViewport({ scale: 1 }), vp: null,
          rendered: 0, task: null });
      }
      this.empty.hidden = n > 0;
      this.pageNo = n ? 1 : 0;
      this.scroller.scrollTop = 0;
      this._layoutPages();
    }
    /** Đặt kích thước mọi khung trang theo bề ngang khung xem (vừa chiều ngang), vẽ lại các trang đang thấy. */
    _layoutPages() {
      if (!this.pageEls.length) return;
      const avail = Math.max(200, this.scroller.clientWidth - 28);
      const keep = this.pageNo;
      for (const pe of this.pageEls) {
        const scale = Math.max(0.5, Math.min(2.5, avail / pe.base.width));
        if (pe.vp && Math.abs(pe.vp.scale - scale) < 0.001) continue;
        pe.vp = pe.page.getViewport({ scale });
        pe.el.style.width = Math.floor(pe.vp.width) + "px";
        pe.el.style.height = Math.floor(pe.vp.height) + "px";
        this._unrender(pe);                         // cỡ đổi -> vẽ lại khi tới gần
      }
      this._redrawHighlights();
      if (keep) { const pe = this.pageEls[keep - 1]; if (pe) this.scroller.scrollTop = pe.el.offsetTop; }
      this._renderNear();
      this._sync();
    }
    _onScroll() {
      if (this._scrollPending) return;
      this._scrollPending = true;
      requestAnimationFrame(() => {
        this._scrollPending = false;
        // trang hiện tại = trang chứa điểm 1/3 chiều cao khung xem
        const y = this.scroller.scrollTop + this.scroller.clientHeight / 3;
        let n = 1;
        for (const pe of this.pageEls) { if (pe.el.offsetTop <= y) n = Number(pe.el.dataset.page); else break; }
        if (n !== this.pageNo) { this.pageNo = n; this._sync(); }
        this._renderNear();
      });
    }
    /** Vẽ các trang trong/gần khung nhìn; xoá ảnh các trang ở xa để đỡ tốn bộ nhớ. */
    _renderNear() {
      const top = this.scroller.scrollTop - this.scroller.clientHeight;
      const bottom = this.scroller.scrollTop + 2 * this.scroller.clientHeight;
      this.pageEls.forEach((pe, i) => {
        const y0 = pe.el.offsetTop, y1 = y0 + pe.el.offsetHeight;
        const near = y1 >= top && y0 <= bottom;
        if (near && !pe.rendered) this._renderOne(pe);
        else if (!near && pe.rendered && Math.abs(i + 1 - this.pageNo) > 6) this._unrender(pe);
      });
    }
    async _renderOne(pe) {
      const vp = pe.vp;
      if (!vp) return;
      const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
      pe.rendered = vp.scale;
      pe.canvas.width = Math.floor(vp.width * dpr);
      pe.canvas.height = Math.floor(vp.height * dpr);
      pe.canvas.style.width = Math.floor(vp.width) + "px";
      pe.canvas.style.height = Math.floor(vp.height) + "px";
      pe.task = pe.page.render({ canvasContext: pe.canvas.getContext("2d"), viewport: vp,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null });
      this._renderText(pe, vp);
      try { await pe.task.promise; } catch (e) {
        if (!(e && e.name === "RenderingCancelledException")) console.warn("render", e);
      }
      pe.task = null;
    }
    /** Lớp chữ chọn/copy được: TextLayer của PDF.js, nhưng nạp CHỮ ĐÃ CHUYỂN MÃ của tool (TCVN3 -> Unicode)
     *  để copy ra đúng tiếng Việt. Vị trí theo % trang nên khớp khung trang ở mọi cỡ. */
    _renderText(pe, vp) {
      const L = globalThis.pdfjsLib;
      if (!L || !L.TextLayer || !this.doc) return;
      const page = this.doc.pages[Number(pe.el.dataset.page) - 1];
      if (!page || !page.items.length) return;
      D.clear(pe.tl);
      pe.tl.style.setProperty("--total-scale-factor", String(vp.scale));
      const items = page.items.map((it) => ({ str: it.str, dir: it.dir || "ltr", transform: it.transform,
        width: it.width, height: it.height, fontName: it.fontName, hasEOL: it.hasEOL }));
      const styles = {};
      for (const it of items) {
        styles[it.fontName] = this.doc.fontStyles[it.fontName] ||
          { fontFamily: "sans-serif", ascent: 0.8, descent: -0.2, vertical: false };
      }
      try {
        pe.textLayer = new L.TextLayer({ textContentSource: { items, styles, lang: null }, container: pe.tl, viewport: vp });
        pe.textLayer.render().catch(() => { /* bị huỷ khi cuộn xa — bỏ qua */ });
      } catch (e) {
        console.warn("textLayer", e);
      }
    }
    _unrender(pe) {
      if (pe.task) { try { pe.task.cancel(); } catch (_e) { /* bỏ qua */ } pe.task = null; }
      if (pe.rendered) { pe.canvas.width = 0; pe.canvas.height = 0; }
      if (pe.textLayer) { try { pe.textLayer.cancel(); } catch (_e) { /* bỏ qua */ } pe.textLayer = null; }
      if (pe.tl) D.clear(pe.tl);
      pe.rendered = 0;
    }
    /** Tô chỗ khớp trên các trang (lớp tô nằm trên khung trang, có cả khi trang chưa vẽ). */
    _redrawHighlights() {
      for (const pe of this.pageEls) D.clear(pe.hl);
      if (!this.doc || !this.matches.length) return;
      const U = globalThis.pdfjsLib.Util;
      this.matches.forEach((m, idx) => {
        const pe = this.pageEls[m.page - 1];
        if (!pe || !pe.vp) return;
        const page = this.doc.pages[m.page - 1], vp = pe.vp;
        for (const { item, a, b } of TX.pdf.match_rects(page, m.start, m.end)) {
          const tx = U.transform(vp.transform, item.transform);
          const fh = Math.hypot(tx[2], tx[3]) || 10;
          const w = item.width * vp.scale;
          // vị trí trong mảnh chữ: đo độ rộng chữ thật (cùng họ font) thay vì chia đều theo số ký tự
          const x0 = w * this._frac(item, a), x1 = w * this._frac(item, b);
          const box = el("div", { class: "pdf-hl" + (idx === this.cur ? " cur" : "") });
          Object.assign(box.style, { left: (tx[4] + x0) + "px", top: (tx[5] - fh) + "px",
            width: Math.max(2, x1 - x0) + "px", height: (fh * 1.2) + "px" });
          pe.hl.appendChild(box);
        }
      });
    }

    /** Tỉ lệ độ rộng của k ký tự đầu trong mảnh chữ (0..1), đo bằng canvas với họ font của PDF. */
    _frac(item, k) {
      const s = item.str;
      if (!s || k <= 0) return 0;
      if (k >= s.length) return 1;
      if (!this._mctx) this._mctx = document.createElement("canvas").getContext("2d");
      const c = this._mctx;
      c.font = `100px ${item.fontFamily || "sans-serif"}`;
      const all = c.measureText(s).width;
      return all > 0 ? c.measureText(s.slice(0, k)).width / all : k / s.length;
    }

    // ---------------------------------------------------------------- danh sách kết quả
    _fillList() {
      D.clear(this.list);
      if (!this.doc) { this.list.appendChild(el("div", { class: "muted", text: "Chưa có file PDF." })); return; }
      const q = this.edFind.value.trim();
      if (!q) { this.list.appendChild(el("div", { class: "muted", text: "Gõ từ khoá vào ô tìm." })); return; }
      if (!this.matches.length) { this.list.appendChild(el("div", { class: "muted", text: "Không tìm thấy." })); return; }
      let lastPage = 0;
      const perPage = new Map();
      for (const m of this.matches) perPage.set(m.page, (perPage.get(m.page) || 0) + 1);
      this.matches.slice(0, MAX_LIST).forEach((m, i) => {
        if (m.page !== lastPage) {
          lastPage = m.page;
          this.list.appendChild(el("div", { class: "pdf-list-page", text: `Trang ${m.page} · ${perPage.get(m.page)} kết quả` }));
        }
        const it = el("div", { class: "pdf-list-item" },
          el("span", { text: (m.snippet.before.length >= 50 ? "…" : "") + m.snippet.before }),
          el("mark", { text: m.snippet.hit }),
          el("span", { text: m.snippet.after + (m.snippet.after.length >= 60 ? "…" : "") }));
        it.dataset.idx = String(i);
        it.addEventListener("click", () => this._showMatch(i));
        this.list.appendChild(it);
      });
      if (this.matches.length > MAX_LIST) {
        this.list.appendChild(el("div", { class: "muted small", text: `… còn ${this.matches.length - MAX_LIST} kết quả nữa (dùng Enter để đi tiếp)` }));
      }
    }
    _markList() {
      for (const it of this.list.querySelectorAll(".pdf-list-item")) {
        const on = Number(it.dataset.idx) === this.cur;
        it.classList.toggle("cur", on);
        if (on) it.scrollIntoView({ block: "nearest" });
      }
    }

    _sync() {
      const n = this.matches.length;
      const q = this.edFind.value.trim();
      this.lbCount.textContent = !this.doc || !q ? "" : !n ? "Không thấy" : this.cur >= 0 ? `${this.cur + 1} / ${n}` : `${n} kết quả`;
      this.lbCount.hidden = !this.lbCount.textContent;
      this.lbCount.classList.toggle("none", !!q && !!this.doc && !n);
      this.btnClearFind.hidden = !q;
      this.btnPrev.disabled = this.btnNext.disabled = !n;
      const total = this.doc ? this.doc.numPages : 0;
      this.lbPage.textContent = total ? `Trang ${this.pageNo} / ${total}` : "";
      this.lbPage.hidden = !total;
    }

    debugApi() {
      return {
        pdfOpen: (name, ab) => this._open(ab, name),
        pdfFind: (q, noAccent) => { this.edFind.value = q; this.cbNoAccent.checked = !!noAccent; this._search(); },
        pdfEnter: (shift) => { this.edFind.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: !!shift })); },
        pdfState: () => {
          const c = this.pagesBox.querySelector(".pdf-hl.cur");
          const sc = this.scroller;
          const cTop = c ? c.parentElement.parentElement.offsetTop + c.offsetTop : 0;
          return { page: this.pageNo, numPages: this.doc ? this.doc.numPages : 0, matches: this.matches.length, cur: this.cur,
            count: this.lbCount.textContent, info: Array.from(this.lbInfo.children).map((c) => c.title || c.textContent).join(" · "),
            highlights: this.pagesBox.querySelectorAll(".pdf-hl").length,
            curVisible: !!c && cTop >= sc.scrollTop && cTop + c.offsetHeight <= sc.scrollTop + sc.clientHeight,
            rendered: this.pageEls.filter((p) => p.rendered).map((p) => Number(p.el.dataset.page)),
            pageIndicator: this.lbPage.textContent,
            listItems: this.list.querySelectorAll(".pdf-list-item").length };
        },
      };
    }
  }

  UI.PdfTab = PdfTab;
})(globalThis.TX);
