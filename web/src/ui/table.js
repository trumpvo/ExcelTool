/* Bảng kết quả — bản JS của src/ui/table_model.py, cộng một bảng "ảo" dùng chung (VTable).
 *
 * VTable: chỉ dựng DOM cho các dòng đang nhìn thấy (cuộn mượt với vài nghìn dòng), tiêu đề dính,
 *         kéo đổi độ rộng cột, chọn dòng (Ctrl/⌘ + bấm, Shift + bấm), phím mũi tên / PageUp / PageDown /
 *         Home / End. Lựa chọn gắn với KHOÁ dòng (không phải vị trí) nên sắp xếp/lọc lại vẫn giữ.
 * ResultTable: 12 cột như COLUMNS; mặc định gom nhóm theo trạng thái rồi số dòng; bấm tiêu đề để sắp;
 *         lọc theo chip trạng thái + chuỗi tìm; tô màu dòng/ô; cột 'Duyệt' sửa được.
 */
(function (TX) {
  "use strict";
  const UI = TX.ui;
  const S = UI.style;
  const { el, clear } = UI.dom;

  // =====================================================================
  //  VTable — bảng ảo dùng chung
  // =====================================================================
  class VTable {
    /**
     * opts: { columns:[{title, width, stretch?, align?, minWidth?}], rowHeight?, multi?,
     *         rowCount(): n, rowKey(i), renderRow(i, rowEl, cells[]), emptyText?,
     *         onHeaderClick(col), onCurrent(key|null), onActivate(i, col, ev), onCellMouseDown(i, col, wasCurrent, ev),
     *         onKey(ev) -> true nếu đã xử lý }
     */
    constructor(opts) {
      this.o = opts;
      this.H = opts.rowHeight || 26;
      this.cols = opts.columns.map((c) => ({ ...c }));
      this.keys = [];          // vị trí hiển thị -> khoá
      this.pos = new Map();    // khoá -> vị trí
      this.sel = new Set();    // khoá đang chọn
      this.cur = null;         // khoá dòng hiện hành
      this.anchor = null;
      this.rows = new Map();   // vị trí -> phần tử dòng đang dựng
      this.sortCol = -1;
      this.sortAsc = true;
      this._raf = 0;

      this.root = el("div", { class: "vt" });
      this.headRow = el("div", { class: "vt-hrow" });
      this.head = el("div", { class: "vt-head" }, this.headRow);
      this.canvas = el("div", { class: "vt-canvas" });
      this.body = el("div", { class: "vt-body", tabindex: "0" }, this.canvas);
      this.empty = el("div", { class: "vt-empty", text: opts.emptyText || "" });
      this.root.append(this.head, this.body, this.empty);

      this.body.addEventListener("scroll", () => {
        this.head.scrollLeft = this.body.scrollLeft;
        this._schedule();
      });
      this.canvas.addEventListener("mousedown", (ev) => this._onMouseDown(ev));
      this.canvas.addEventListener("dblclick", (ev) => {
        const hit = this._hit(ev);
        if (hit && this.o.onActivate) this.o.onActivate(hit.i, hit.col, ev);
      });
      this.body.addEventListener("keydown", (ev) => this._onKey(ev));
      if (typeof ResizeObserver !== "undefined") {
        // Tính lại bố cục ở khung hình KẾ TIẾP: gọi thẳng trong callback làm Safari báo
        // "ResizeObserver loop completed with undelivered notifications" (thanh lỗi đỏ "Script error." trên file://).
        let pending = false;
        new ResizeObserver(() => {
          if (pending) return;
          pending = true;
          requestAnimationFrame(() => { pending = false; this.layout(); });
        }).observe(this.body);
      } else {
        window.addEventListener("resize", () => this.layout());
      }
      this._buildHeader();
    }

    // ----------------------------------------------------------- tiêu đề + cột
    _buildHeader() {
      clear(this.headRow);
      this.cols.forEach((c, i) => {
        const label = el("span", { class: "vt-hlabel", text: c.title });
        const arrow = el("span", { class: "vt-sort" });
        const grip = el("span", { class: "vt-grip", title: "Kéo để đổi độ rộng cột" });
        const cell = el("div", { class: "vt-hcell" + (c.align === "right" ? " right" : ""), title: c.tip || c.title },
          label, arrow, grip);
        cell.addEventListener("click", (ev) => {
          if (ev.target === grip) return;
          if (this.o.onHeaderClick) this.o.onHeaderClick(i);
        });
        grip.addEventListener("mousedown", (ev) => this._startResize(ev, i));
        grip.addEventListener("click", (ev) => ev.stopPropagation());
        this.headRow.appendChild(cell);
      });
      this._paintSort();
    }
    setSortIndicator(col, asc) { this.sortCol = col; this.sortAsc = asc; this._paintSort(); }
    _paintSort() {
      Array.from(this.headRow.children).forEach((h, i) => {
        h.querySelector(".vt-sort").textContent = i === this.sortCol ? (this.sortAsc ? "▲" : "▼") : "";
        h.classList.toggle("sorted", i === this.sortCol);
      });
    }
    _startResize(ev, i) {
      ev.preventDefault();
      ev.stopPropagation();
      const x0 = ev.clientX, w0 = this.widths[i];
      const c = this.cols[i];
      const move = (e) => {
        c.width = Math.max(c.minWidth || 40, w0 + e.clientX - x0);
        if (!this.userResized) {         // lần kéo đầu: chốt độ rộng đang hiển thị của mọi cột
          this.cols.forEach((cc, j) => { if (!cc.stretch) cc.width = this.widths[j]; });
          this.userResized = true;
        }
        c.stretch = false;               // kéo tay rồi thì thôi tự giãn
        this.layout();
      };
      const up = () => { document.removeEventListener("mousemove", move); document.removeEventListener("mouseup", up); };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    }
    layout() {
      const avail = this.body.clientWidth || 0;
      let fixed = this.cols.reduce((s, c) => s + (c.stretch ? 0 : c.width), 0);
      // Có thể có NHIỀU cột giãn: phần dư chia theo tỉ lệ độ rộng gốc của chúng.
      const minEach = this.o.stretchMin || 140;
      const stretchCols = this.cols.filter((c) => c.stretch);
      const stretchSum = stretchCols.reduce((s, c) => s + c.width, 0) || 1;
      const stretchMin = stretchCols.reduce((s, c) => s + Math.min(minEach, c.width), 0);
      let scale = 1;
      // màn hình hẹp (1366): co đều các cột cố định (tối đa còn 72%) để khỏi phải cuộn ngang,
      // trừ khi người dùng đã kéo đổi độ rộng cột.
      if (this.o.fit && !this.userResized && avail > 0 && fixed + stretchMin > avail) {
        scale = Math.max(0.72, (avail - stretchMin) / fixed);
      }
      const base = this.cols.map((c) => (c.stretch ? 0 : Math.floor(c.width * scale)));
      fixed = base.reduce((a, b) => a + b, 0);
      // mỗi cột giãn = tối thiểu + phần chia của chỗ còn dư (tỉ lệ theo độ rộng gốc) -> tổng vừa khít bề ngang
      const extra = Math.max(0, avail - fixed - stretchMin);
      this.widths = this.cols.map((c, i) => (c.stretch
        ? Math.min(minEach, c.width) + Math.floor(extra * c.width / stretchSum) : base[i]));
      this.total = this.widths.reduce((a, b) => a + b, 0);
      this.tpl = this.widths.map((w) => w + "px").join(" ");
      this.headRow.style.gridTemplateColumns = this.tpl;
      this.headRow.style.width = this.total + "px";
      this.canvas.style.width = this.total + "px";
      for (const r of this.rows.values()) { r.style.gridTemplateColumns = this.tpl; r.style.width = this.total + "px"; }
      this._schedule();
    }

    // ----------------------------------------------------------- dữ liệu
    /** Đặt thứ tự hiển thị mới (mảng khoá). Lựa chọn còn khoá nào thì giữ khoá đó. */
    setKeys(keys) {
      this.keys = keys;
      this.pos = new Map();
      keys.forEach((k, i) => this.pos.set(k, i));
      for (const k of Array.from(this.sel)) if (!this.pos.has(k)) this.sel.delete(k);
      const curGone = this.cur !== null && !this.pos.has(this.cur);
      if (curGone) this.cur = null;
      this.canvas.style.height = keys.length * this.H + "px";
      this.empty.style.display = keys.length ? "none" : "";
      this.refresh();
      if (curGone && this.o.onCurrent) this.o.onCurrent(null);
    }
    get count() { return this.keys.length; }
    keyAt(i) { return this.keys[i]; }
    indexOf(key) { const i = this.pos.get(key); return i === undefined ? -1 : i; }
    /** Vẽ lại mọi dòng đang thấy (dữ liệu đổi). */
    refresh() {
      for (const r of this.rows.values()) r.remove();
      this.rows.clear();
      this._render();
    }
    _schedule() {
      if (this._raf) return;
      this._raf = requestAnimationFrame(() => { this._raf = 0; this._render(); });
    }
    _render() {
      if (!this.tpl) this.layout();
      const n = this.keys.length, H = this.H;
      const top = this.body.scrollTop, h = this.body.clientHeight || 600;
      const a = Math.max(0, Math.floor(top / H) - 6), b = Math.min(n, Math.ceil((top + h) / H) + 6);
      for (const [i, r] of this.rows) if (i < a || i >= b) { r.remove(); this.rows.delete(i); }
      for (let i = a; i < b; i++) {
        let r = this.rows.get(i);
        if (!r) {
          r = el("div", { class: "vt-row" });
          r.style.top = i * H + "px";
          r.style.height = H + "px";
          r.style.gridTemplateColumns = this.tpl;
          r.style.width = this.total + "px";
          const cells = [];
          for (let c = 0; c < this.cols.length; c++) {
            const ce = el("div", { class: "vt-cell" + (this.cols[c].align === "right" ? " right" : "") });
            ce.dataset.col = String(c);
            cells.push(ce);
            r.appendChild(ce);
          }
          r._cells = cells;
          r.dataset.i = String(i);
          this.o.renderRow(i, r, cells);
          this.canvas.appendChild(r);
          this.rows.set(i, r);
        }
        const k = this.keys[i];
        r.classList.toggle("sel", this.sel.has(k));
        r.classList.toggle("cur", k === this.cur);
      }
    }
    _paintSel() {
      for (const [i, r] of this.rows) {
        const k = this.keys[i];
        r.classList.toggle("sel", this.sel.has(k));
        r.classList.toggle("cur", k === this.cur);
      }
    }
    rowEl(i) { return this.rows.get(i) || null; }

    // ----------------------------------------------------------- chọn dòng
    _hit(ev) {
      const cell = ev.target.closest ? ev.target.closest(".vt-cell") : null;
      const row = ev.target.closest ? ev.target.closest(".vt-row") : null;
      if (!row || !this.canvas.contains(row)) return null;
      return { i: Number(row.dataset.i), col: cell ? Number(cell.dataset.col) : -1, cell };
    }
    _onMouseDown(ev) {
      if (ev.button !== 0) return;
      const hit = this._hit(ev);
      if (!hit) return;
      if (ev.target.closest && ev.target.closest("select")) return;    // ô đang sửa
      const key = this.keys[hit.i];
      const wasCurrent = key === this.cur && this.sel.size === 1 && this.sel.has(key);
      if (ev.shiftKey && this.o.multi && this.anchor !== null && this.pos.has(this.anchor)) {
        this._range(this.indexOf(this.anchor), hit.i, ev.ctrlKey || ev.metaKey);
        this._setCur(key);
      } else if ((ev.ctrlKey || ev.metaKey) && this.o.multi) {
        if (this.sel.has(key)) this.sel.delete(key); else this.sel.add(key);
        this.anchor = key;
        this._setCur(key);
      } else {
        this.select(hit.i);
      }
      this.body.focus({ preventScroll: true });
      if (this.o.onCellMouseDown) this.o.onCellMouseDown(hit.i, hit.col, wasCurrent, ev);
    }
    _range(a, b, add) {
      if (!add) this.sel.clear();
      const [lo, hi] = a < b ? [a, b] : [b, a];
      for (let i = lo; i <= hi; i++) this.sel.add(this.keys[i]);
    }
    _setCur(key) {
      const changed = key !== this.cur;
      this.cur = key;
      this._paintSel();
      if (changed && this.o.onCurrent) this.o.onCurrent(key);
      else if (this.o.onSelection) this.o.onSelection();
    }
    /** Chọn đúng 1 dòng ở vị trí i (và cuộn tới). */
    select(i, opts) {
      if (i < 0 || i >= this.keys.length) return;
      const key = this.keys[i];
      this.sel.clear();
      this.sel.add(key);
      this.anchor = key;
      this.scrollTo(i);
      if (opts && opts.force && key === this.cur) { this._paintSel(); if (this.o.onCurrent) this.o.onCurrent(key); return; }
      this._setCur(key);
    }
    selectKey(key, opts) { const i = this.indexOf(key); if (i >= 0) this.select(i, opts); }
    clearSelection() {
      this.sel.clear();
      this.anchor = null;
      const had = this.cur !== null;
      this.cur = null;
      this._paintSel();
      if (had && this.o.onCurrent) this.o.onCurrent(null);
    }
    currentIndex() { return this.cur === null ? -1 : this.indexOf(this.cur); }
    selectedKeys() { return this.keys.filter((k) => this.sel.has(k)); }
    scrollTo(i) {
      const H = this.H, t = i * H, b = t + H, st = this.body.scrollTop, ch = this.body.clientHeight;
      if (t < st) this.body.scrollTop = t;
      else if (b > st + ch) this.body.scrollTop = b - ch;
      this._render();
    }
    _onKey(ev) {
      if (ev.target !== this.body) return;
      if (this.o.onKey && this.o.onKey(ev)) return;
      const n = this.keys.length;
      if (!n) return;
      const page = Math.max(1, Math.floor(this.body.clientHeight / this.H) - 1);
      let i = this.currentIndex();
      const steps = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page };
      let to = null;
      if (ev.key in steps) to = i < 0 ? 0 : i + steps[ev.key];
      else if (ev.key === "Home") to = 0;
      else if (ev.key === "End") to = n - 1;
      else if ((ev.key === "a" || ev.key === "A") && (ev.ctrlKey || ev.metaKey) && this.o.multi) {
        ev.preventDefault();
        this.keys.forEach((k) => this.sel.add(k));
        this._paintSel();
        if (this.o.onSelection) this.o.onSelection();
        return;
      }
      if (to === null) return;
      ev.preventDefault();
      to = Math.max(0, Math.min(n - 1, to));
      if (ev.shiftKey && this.o.multi && this.anchor !== null && this.pos.has(this.anchor)) {
        this._range(this.indexOf(this.anchor), to, false);
        this.scrollTo(to);
        this._setCur(this.keys[to]);
      } else {
        this.select(to);
      }
    }
    focus() { this.body.focus({ preventScroll: true }); }
  }

  // =====================================================================
  //  ResultTable — table_model.py
  // =====================================================================
  // (khoá, tiêu đề, độ rộng). Tier / Điểm / Quyết bởi / ActiveIngredient(master) / Ứng viên
  // không còn ở bảng: chi tiết nằm ở khung bên dưới (Điểm, Tier vẫn có trong file Export).
  const COLUMNS = [
    ["source_row", "STT", 54],          // hiện STT của file input (cột STT đã chọn); không có thì số dòng Excel
    ["raw_ingredient", "Hoạt chất (file)", 190],
    ["raw_strength", "Hàm lượng (file)", 130],
    ["parsed", "Sau bóc tách", 170],
    ["status", "Kết quả", 132],
    ["matched_ingredient", "Hoạt chất (master)", 190],
    ["matched_strength", "Hàm lượng (master)", 140],
    ["matched_code", "Mã SP", 92],
    ["matched_name", "Tên SP (master)", 170],
    ["warnings", "Cảnh báo", 170],
    ["review", "Duyệt", 92],
    ["final", "Kết quả cuối", 120],
  ];
  const KEYS = COLUMNS.map((c) => c[0]);
  /** STT lấy từ cột STT của file input (TX.app.runCompare -> result.input_stt); "" nếu không có. */
  const sttOf = (res) => (res && res.input_stt !== undefined && res.input_stt !== null ? String(res.input_stt).trim() : "");
  const COL = {};
  KEYS.forEach((k, i) => { COL[k] = i; });
  const REVIEW_COL = COL.review;
  const STATUS_COL = COL.status;
  const REVIEW_CHOICES = ["", "ACCEPT", "REJECT", "DEFER"];
  const REVIEW_LABEL = { "": "", ACCEPT: "Xác nhận", REJECT: "Loại", DEFER: "Để sau" };
  const EDITABLE_STATUSES = new Set([S.ST_REVIEW, S.ST_NO_MATCH, S.ST_FOUND]);

  /** str() của Python cho giá trị trong to_row() (để ô tìm khớp y bản Qt). */
  function pyStr(key, v) {
    if (v === null || v === undefined) return "None";
    if (typeof v === "number") return key === "score" && Number.isInteger(v) ? v.toFixed(1) : String(v);
    if (typeof v === "boolean") return v ? "True" : "False";
    return String(v);
  }
  /** so sánh khoá sắp kiểu tuple Python (chuỗi theo code unit, số theo giá trị). */
  function cmpTuple(a, b) {
    for (let i = 0; i < a.length; i++) {
      const x = a[i], y = b[i];
      if (x < y) return -1;
      if (x > y) return 1;
    }
    return 0;
  }
  /** Quyết định mặc định = table_model.decide (dùng khi chưa có TX.app). */
  function decideLocal(res, decision, chosenCode) {
    res.review_decision = decision || null;
    const codes = decision === "ACCEPT" ? (Array.isArray(chosenCode) ? chosenCode : (chosenCode ? [chosenCode] : [])) : [];
    res.chosen_code = codes.length ? codes[0] : null;
    res.chosen_codes = codes.length > 1 ? codes.slice() : [];
  }

  class ResultTable {
    /** opts: { onCurrent(srcIdx|null), onChanged(), onSelection() } */
    constructor(opts) {
      this.o = opts || {};
      this.results = [];
      this.rows = [];         // to_row() đã tính
      this.hay = [];          // chuỗi tìm (lazy)
      this.allowed = new Set(S.STATUS_ORDER);
      this.text = "";
      this.sortCol = STATUS_COL;
      this.sortAsc = true;
      this.editor = null;
      this.vt = new VTable({
        // Hoạt chất + hàm lượng (file & master) được chia phần dư; Cảnh báo giữ hẹp (người dùng chốt 2026-11-28)
        columns: COLUMNS.map(([k, t, w]) => ({ title: t, width: w,
          stretch: ["raw_ingredient", "raw_strength", "matched_ingredient", "matched_strength"].includes(k),
          align: k === "source_row" ? "right" : undefined, minWidth: 50 })),
        rowHeight: 26,
        multi: true,
        fit: true,
        emptyText: "Chưa có kết quả. Chọn file input rồi bấm ▶ Xử lý.",
        rowCount: () => this.vt.count,
        renderRow: (i, r, cells) => this._renderRow(i, r, cells),
        onHeaderClick: (c) => this.sortBy(c, c === this.sortCol ? !this.sortAsc : true),
        onCurrent: (k) => { this._closeEditor(); if (this.o.onCurrent) this.o.onCurrent(k === null ? null : k); },
        onSelection: () => { if (this.o.onSelection) this.o.onSelection(); },
        onActivate: (i, col) => { if (col === REVIEW_COL) this.openEditor(i); },
        onCellMouseDown: (i, col, wasCurrent) => { if (col === REVIEW_COL && wasCurrent) this.openEditor(i); },
        onKey: (ev) => {
          if (ev.key === "F2" || ev.key === "Enter") {
            const i = this.vt.currentIndex();
            if (i >= 0 && this.isEditable(this.vt.keyAt(i))) { ev.preventDefault(); this.openEditor(i); return true; }
          }
          return false;
        },
      });
      this.vt.setSortIndicator(this.sortCol, this.sortAsc);
      this.element = this.vt.root;
    }

    // ----------------------------------------------------------- dữ liệu
    setResults(results) {
      this._closeEditor();
      this.results = Array.from(results || []);
      this.rows = this.results.map((r) => r.to_row());
      this.hay = new Array(this.results.length).fill(null);
      this.vt.sel.clear();
      this.vt.cur = null;
      this.vt.anchor = null;
      this.vt.body.scrollTop = 0;
      // gom nhóm theo trạng thái (sortByColumn(STATUS_COL, Ascending))
      this.sortCol = STATUS_COL;
      this.sortAsc = true;
      this.vt.setSortIndicator(this.sortCol, this.sortAsc);
      this._rebuild();
      if (this.o.onChanged) this.o.onChanged();
      if (this.o.onCurrent) this.o.onCurrent(null);
    }
    resultAt(src) { return src !== null && src >= 0 && src < this.results.length ? this.results[src] : null; }
    rowAt(src) { return this.rows[src] || null; }

    /** Ghi quyết định cho một dòng (chỉ số trong results). Bảng tự sắp/lọc lại như dynamicSortFilter của Qt. */
    decide(src, decision, chosenCode) {
      const res = this.results[src];
      const d = decision || null;
      if (TX.app && typeof TX.app.decide === "function") TX.app.decide(res, d, chosenCode === undefined ? null : chosenCode);
      else decideLocal(res, d, chosenCode);
      this.rows[src] = res.to_row();
      this.hay[src] = null;
      this._rebuild();
      if (this.o.onChanged) this.o.onChanged();
    }

    // ----------------------------------------------------------- lọc + sắp
    setAllowed(set) { this.allowed = new Set(set); this._rebuild(); }
    setText(t) {
      const v = TX.py.strip(t || "").toLowerCase();
      if (v === this.text) return;
      this.text = v;
      this._rebuild();
    }
    sortBy(col, asc) {
      this.sortCol = col;
      this.sortAsc = asc;
      this.vt.setSortIndicator(col, asc);
      this._rebuild();
    }
    _sortKey(r, key) {
      const res = this.results[r];
      if (key === "status" || key === "final") {
        const vs = S.view_status(res);
        const rank = Object.prototype.hasOwnProperty.call(S.STATUS_RANK, vs) ? S.STATUS_RANK[vs] : 99;
        return [rank, res.source_row];
      }
      if (key === "source_row") {        // STT: sắp theo SỐ (1, 2, 10); dòng không có STT xếp sau, theo số dòng Excel
        const n = Number(sttOf(res));
        return Number.isFinite(n) && sttOf(res) !== "" ? [0, n, res.source_row] : [1, 0, res.source_row];
      }
      const v = this.rows[r][key];
      return [(v === null || v === undefined ? "None" : String(v)).toLowerCase(), res.source_row];
    }
    _hay(r) {
      if (this.hay[r] === null) {
        const row = this.rows[r];
        const parts = Object.keys(row).map((k) => pyStr(k, row[k]));
        this.hay[r] = (parts.join(" ") + " " + sttOf(this.results[r]) + " " + S.vn_status(S.view_status(this.results[r])) + " " +
          S.vn_final(row.final || "")).toLowerCase();
      }
      return this.hay[r];
    }
    _rebuild() {
      // trùng sản phẩm giữa các dòng Khớp — tính lại mỗi lần (quyết định của người dùng làm đổi)
      this.dup = S.duplicate_matches(this.results);
      const keys = [];
      for (let r = 0; r < this.results.length; r++) {
        if (!this.allowed.has(S.view_status(this.results[r]))) continue;
        if (this.text && !this._hay(r).includes(this.text)) continue;
        keys.push(r);
      }
      const key = KEYS[this.sortCol];
      const sk = new Map(keys.map((r) => [r, this._sortKey(r, key)]));
      keys.sort((a, b) => cmpTuple(sk.get(a), sk.get(b)));
      if (!this.sortAsc) keys.reverse();
      this._closeEditor();
      this.vt.setKeys(keys);
    }
    visibleCount() { return this.vt.count; }

    // ----------------------------------------------------------- vẽ
    _display(r, key) {
      const row = this.rows[r];
      let v = row[key];
      v = v === null || v === undefined ? "" : String(v);
      if (key === "status") return S.vn_status(S.view_status(this.results[r]));
      if (key === "source_row") { const s = sttOf(this.results[r]); return s !== "" ? s : v; }
      if (key === "final") return S.vn_final(v);
      if (key === "review") return Object.prototype.hasOwnProperty.call(REVIEW_LABEL, v) ? REVIEW_LABEL[v] : v;
      if (key === "warnings") return this.warningsOf(this.results[r]).map(S.vn_warning).join("; ");
      return v;
    }
    /** Cột Cảnh báo = cảnh báo trùng sản phẩm (nếu có) + display_warnings(). */
    warningsOf(res) {
      let d = S.dup_note(res, this.dup);
      // bản web: các lô cùng thuốc khớp cùng 1 sản phẩm là bình thường -> chỉ ghi chú, không bảo "kiểm tra lại"
      if (d && !(TX.app && TX.app.getSettings && TX.app.getSettings().reviewDuplicateRows)) {
        d = d.replace(/^TRÙNG SẢN PHẨM (\S+): cũng khớp ở dòng (.*) — kiểm tra lại$/u, "Cùng sản phẩm $1 với dòng $2");
      }
      return d ? [d, ...res.display_warnings()] : res.display_warnings();
    }
    _renderRow(i, rowEl, cells) {
      const r = this.vt.keyAt(i);
      const res = this.results[r];
      const row = this.rows[r];
      const status = S.view_status(res);
      const info = Object.prototype.hasOwnProperty.call(S.STATUS_INFO, status) ? S.STATUS_INFO[status] : null;
      const final = row.final;
      let bg = "";
      if (final === "ĐÃ XÁC NHẬN") bg = S.CONFIRMED_BG;
      else if (final === "ĐÃ LOẠI") bg = S.REJECTED_BG;
      else if (info) bg = info.row;
      rowEl.style.background = bg;
      rowEl.classList.toggle("rejected", final === "ĐÃ LOẠI");
      const tip = [`Dòng ${res.source_row} — ${S.vn_status(S.view_status(res))}`];
      if (this.warningsOf(res).length) {
        tip.push("Cảnh báo:");
        for (const w of this.warningsOf(res)) tip.push(`  • ${S.vn_warning(w)}`);
      }
      rowEl.title = tip.join("\n");
      for (let c = 0; c < KEYS.length; c++) {
        const key = KEYS[c], ce = cells[c];
        ce.textContent = this._display(r, key);
        ce.style.background = "";
        ce.style.color = "";
        ce.classList.remove("bold", "warn", "editable");
        if (key === "status" && info) {
          ce.style.background = info.cell;
          ce.style.color = info.fg;
        } else if (final === "ĐÃ LOẠI") {
          ce.style.color = "#71717a";
        } else if (key === "warnings" && (S.dup_note(res, this.dup) || (res.review_decision !== "ACCEPT" && (res.warnings.length || S.view_status(res) !== "MATCH")))) {   // dòng Khớp sạch: chỉ có tóm tắt -> chữ thường
          ce.classList.add("warn");
        }
        if ((key === "status" || key === "final") && info) ce.classList.add("bold");
        if (key === "review" && EDITABLE_STATUSES.has(res.status)) ce.classList.add("editable");
      }
    }
    /** Vẽ lại các dòng đang thấy (sau khi quyết, đổi dữ liệu). */
    repaint() { this.vt.refresh(); }

    // ----------------------------------------------------------- sửa cột Duyệt
    isEditable(src) { const res = this.resultAt(src); return !!res && EDITABLE_STATUSES.has(res.status); }
    openEditor(i) {
      const src = this.vt.keyAt(i);
      if (!this.isEditable(src)) return;
      this._closeEditor();
      this.vt.scrollTo(i);
      const rowEl = this.vt.rowEl(i);
      if (!rowEl) return;
      const cell = rowEl._cells[REVIEW_COL];
      const sel = el("select", { class: "vt-editor" });
      for (const c of REVIEW_CHOICES) sel.appendChild(el("option", { props: { value: c, textContent: REVIEW_LABEL[c] || "—" } }));
      sel.value = this.rows[src].review || "";
      const res = this.results[src];
      let done = false;
      const commit = (apply) => {
        if (done) return;
        done = true;
        this.editor = null;
        sel.remove();
        if (!apply) return;
        const v = String(sel.value || "").trim().toUpperCase();
        if (!REVIEW_CHOICES.includes(v)) return;
        // chọn từ ô bảng: giữ sản phẩm người dùng đã chọn ở khung chi tiết (nếu có)
        this.decide(src, v, res.chosen_codes && res.chosen_codes.length ? res.chosen_codes : res.chosen_code);
        this.vt.focus();
      };
      sel.addEventListener("change", () => commit(true));
      sel.addEventListener("blur", () => commit(false));
      sel.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); commit(false); this.vt.focus(); }
        else if (ev.key === "Enter") { ev.preventDefault(); ev.stopPropagation(); commit(true); }
      });
      sel.addEventListener("mousedown", (ev) => ev.stopPropagation());
      cell.appendChild(sel);
      this.editor = { commit };
      sel.focus();
    }
    _closeEditor() { if (this.editor) this.editor.commit(false); }
  }

  UI.table = {
    VTable, ResultTable, COLUMNS, KEYS, COL, REVIEW_COL, STATUS_COL, REVIEW_CHOICES, REVIEW_LABEL, cmpTuple, sttOf,
  };
})(globalThis.TX);
