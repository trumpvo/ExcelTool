/* Tab Đối chiếu — bản JS của src/ui/tab_compare.py.
 *
 * Luồng: chọn file -> xác nhận cột -> Xử lý -> xem kết quả (gom theo nhóm) -> chọn dòng, xem ứng viên,
 *        chọn đúng sản phẩm rồi xác nhận -> Export.
 */
(function (TX) {
  "use strict";
  const UI = TX.ui;
  const S = UI.style;
  const D = UI.dom;
  const { el, button } = D;
  const T = UI.table;
  const py = TX.py;

  const COL_LETTERS = [""].concat(D.LETTERS);
  const DECIDABLE = new Set([S.ST_REVIEW, S.ST_FOUND]);   // dòng có ứng viên để người dùng chọn + xác nhận
  const FOUND_KIND_VN = { SALT_ONLY: "chỉ khác dạng muối", STRENGTH_DIFF: "khác hàm lượng",
    SALT_AND_STRENGTH: "khác cả muối và hàm lượng" };

  // trọng số của từng bước trong thanh TỔNG (tab_compare.py: _PHASES). Bản web không còn 2 bước
  // "Hỏi AI" -> giữ trọng số 3 bước còn lại (5 / 25 / 45) và quy về 100%.
  const _PHASES = [["Đọc file", 5], ["Phân tích", 25], ["Đối chiếu", 45]];
  const _PH_TOTAL = _PHASES.reduce((s, p) => s + p[1], 0);

  const now = () => performance.now() / 1000;
  const f1 = (x) => py.fixed(x, 1);
  const f2 = (x) => py.fixed(Number(x) || 0, 2);

  class CompareTab {
    constructor(root) {
      this.root = root;
      this.wb = null;
      this.fileName = "";
      this.running = false;
      this.cancelReq = false;
      this.runInfo = "";
      this.template = null;     // File template đã chọn trong phiên này
      this.table = new T.ResultTable({
        onCurrent: (src) => this._showDetail(src),
        onChanged: () => this._onChanged(),
        onSelection: () => this._syncButtons(),
      });
      this._build();
      this._showDetail(null);
      this._onChanged();
    }

    // ===========================================================
    //  Dựng giao diện
    // ===========================================================
    _build() {
      const r = this.root;
      r.classList.add("tab-compare");
      r.append(this._buildSetup(), this._buildFilterBar());
      this.split = el("div", { class: "split" });
      this.handle = el("div", { class: "split-handle", title: "Kéo để đổi chiều cao" });
      this.split.append(el("div", { class: "split-top" }, this.table.element), this.handle, this._buildDetail());
      r.append(this.split, this._buildBottom());
      this._initSplitter();
    }

    _buildSetup() {
      const st = TX.app.getSettings ? (TX.app.getSettings() || {}) : {};
      const last = st.lastInput || {};
      const cm = last.columnMap || {};

      this.edPath = el("input", { type: "text", class: "grow file-name", readonly: "readonly",
        placeholder: "Chưa chọn file Excel input…" });
      const btnFile = D.iconButton("folder", "Chọn file…", () => this._pickFile(), "soft");
      this.btnClearFile = el("button", { type: "button", class: "file-clear", title: "Bỏ chọn file" }, D.icon("x"));
      this.btnClearFile.addEventListener("click", () => this._clearFile());
      this.btnClearFile.hidden = true;

      this.cbSheet = el("select", { class: "sheet" });
      this.cbSheet.addEventListener("change", () => { this.cbSheet.title = this.cbSheet.value; this._onSheet(this.cbSheet.value); });
      this.spStart = el("input", { type: "number", min: "1", max: "100000", class: "spin",
        title: "Dòng đầu tiên chứa DATA (không phải tiêu đề)" });
      this.spStart.value = String(last.startRow || 2);
      this.spStart.addEventListener("input", () => this._preview());
      this.cbAi = D.select(COL_LETTERS, cm.ActiveIngredient || "");
      this.cbSt = D.select(COL_LETTERS, cm.Strength || "");
      this.cbAi.title = "Cột chứa tên hoạt chất — bắt buộc xác nhận, header mỗi file một khác";
      this.cbSt.title = "Cột chứa nồng độ / hàm lượng";
      // CHỈ BẢN WEB (2026-12-28): tuỳ chọn — dùng khi nhiều sản phẩm trùng hoạt chất + hàm lượng
      this.cbForm = D.select(COL_LETTERS, cm.DosageForm || "");
      this.cbRoute = D.select(COL_LETTERS, cm.Route || "");
      this.cbForm.title = "Cột Dạng bào chế (tuỳ chọn) — khi trùng hoạt chất + hàm lượng thì so tiếp cột này";
      this.cbRoute.title = "Cột Đường dùng (tuỳ chọn) — khi trùng hoạt chất + hàm lượng thì so tiếp cột này";
      this.cbStt = D.select(COL_LETTERS, last.sttColumn || "");
      this.cbStt.title = "Cột STT trong hồ sơ mời thầu — ghi vào cột C của file xuất (để trống nếu không cần)";
      for (const c of [this.cbAi, this.cbSt, this.cbForm, this.cbRoute, this.cbStt]) { c.classList.add("col"); c.addEventListener("change", () => this._preview()); }

      this.btnPv = D.iconButton("chevron", "Xem thử", () => this._togglePreview(), "soft");
      this.btnPv.classList.add("toggle", "ico-after");
      this.btnRun = D.iconButton("play", "Xử lý", () => this._run(), "primary");
      this.btnCancel = D.iconButton("stop", "Hủy", () => this._cancel(), "soft");
      this.btnCancel.disabled = true;

      // ---- thẻ trái: File input
      const lab = (t) => el("span", { class: "fld-lbl", text: t });
      const fileField = el("div", { class: "file-field grow" }, D.icon("excel", "file-ico"), this.edPath, this.btnClearFile);
      // 1 dòng: [📁 File input] [ô đường dẫn] [Chọn file…] — cùng chiều cao nên thẳng hàng
      const headL = el("div", { class: "card-head" }, D.icon("folder", "head-ico"), el("span", { text: "File input" }));
      const left = el("div", { class: "setup-file" },
        el("div", { class: "setup-file-top" }, headL, fileField, btnFile),
        el("div", { class: "row setup-fields" },
          lab("Sheet"), this.cbSheet, lab("Từ dòng"), this.spStart,
          lab("Hoạt chất"), this.cbAi, lab("Hàm lượng"), this.cbSt, lab("STT"), this.cbStt, this.btnPv),
        // tuỳ chọn (2026-12-28): trùng hoạt chất + hàm lượng thì so tiếp 2 cột này
        el("div", { class: "row setup-fields setup-opt" }, el("span", { class: "fld-lbl muted", text: "Khi trùng hoạt chất + hàm lượng, so tiếp:" }),
          lab("Dạng bào chế"), this.cbForm, lab("Đường dùng"), this.cbRoute));

      // ---- thẻ phải: Xử lý (tiến độ tổng + nút)
      this.runIcon = D.icon("refresh", "head-ico");
      this.runTitle = el("span", { text: "Sẵn sàng xử lý" });
      this.barFill = el("div", { class: "bar-fill" });
      this.barText = el("div", { class: "bar-text", text: "0%" });
      this.bar = el("div", { class: "bar", attrs: { role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100" } },
        this.barFill, this.barText);
      this.lbPhase = el("div", { class: "phase", text: "Chọn file, sheet và cột rồi bấm Xử lý" });
      // 2 dòng: [⟳ tiêu đề | thanh tiến độ] rồi [kết quả | Hủy | Xử lý] — cao bằng thẻ File input
      this.prog = el("div", { class: "setup-run" },
        el("div", { class: "run-top" }, el("div", { class: "card-head" }, this.runIcon, this.runTitle), this.bar),
        el("div", { class: "run-foot" }, this.lbPhase, el("span", { class: "grow" }), this.btnCancel, this.btnRun));

      this.lbPreview = el("div", { class: "preview mono muted" });
      this.extra = el("div", { class: "extra" }, this.lbPreview);
      this.lbPreview.hidden = true;
      this.extra.hidden = true;
      return el("div", { class: "setup" },
        el("div", { class: "setup-cards" }, el("div", { class: "card setup-left" }, left, this.extra),
          el("div", { class: "card setup-right" }, this.prog)));
    }

    _buildFilterBar() {
      this.chips = {};
      const bar = el("div", { class: "row filter" });
      for (const st of S.STATUS_ORDER) {
        const i = S.STATUS_INFO[st];
        const c = el("button", { type: "button", class: "chip on", title: "Bấm để ẩn / hiện nhóm này",
          attrs: { "aria-pressed": "true" } });
        c.style.setProperty("--chip-bg", i.cell);
        c.style.setProperty("--chip-fg", i.fg);
        c.addEventListener("click", () => {
          const on = !c.classList.contains("on");
          c.classList.toggle("on", on);
          c.setAttribute("aria-pressed", String(on));
          this._applyFilter();
        });
        this.chips[st] = c;
        bar.appendChild(c);
      }
      this.edFind = el("input", { type: "search", class: "grow find", placeholder: "🔍  Tìm trong kết quả…" });
      this.edFind.addEventListener("input", () => this.table.setText(this.edFind.value));
      this.lbShown = el("span", { class: "muted shown" });
      bar.append(el("span", { class: "gap" }), this.edFind, this.lbShown);
      this._refreshChips();
      return bar;
    }

    _buildDetail() {
      this.info = el("div", { class: "detail-info" });
      this.lbCand = el("span", { text: "Ứng viên trong master" });
      this.candBody = el("tbody");
      const head = el("tr", null, ...["Mã Sản Phẩm", "Tên Sản Phẩm", "Tên Hoạt Chất", "Nồng độ - Hàm lượng", "Dạng bào chế", "Đường dùng", "Ghi chú"]
        .map((t) => el("th", { text: t })));
      // Mã 105 · Tên SP 200 · Nồng độ 160 (vừa tiêu đề) cố định; Ghi chú + Tên Hoạt Chất tính theo bề ngang
      // bảng (_sizeCandCols): Ghi chú ~200px ở màn 1366, ~300px ở 1536; Tên Hoạt Chất nhận phần còn lại.
      this.candCols = [105, 160, 200, 160, 120, 100, 160].map((w) => el("col", { style: { width: w + "px" } }));
      this.candTable = el("table", { class: "cands" }, el("colgroup", null, ...this.candCols),
      el("thead", null, head), this.candBody);
      this.candWrap = el("div", { class: "cands-wrap", tabindex: "0" }, this.candTable);
      this.candWrap.addEventListener("keydown", (ev) => {
        const n = this.cands.length;
        if (!n || this.candLocked) return;
        if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
          ev.preventDefault();
          const to = Math.max(0, Math.min(n - 1, (this.candSel < 0 ? -1 : this.candSel) + (ev.key === "ArrowDown" ? 1 : -1)));
          this._selectCand(to, false, true);
        } else if (ev.key === " " && this.candMulti && this.candSel >= 0) {
          ev.preventDefault();
          this._selectCand(this.candSel);
        } else if (ev.key === "Enter") {
          ev.preventDefault();
          this._decide("ACCEPT");
        }
      });
      this.cands = [];
      this.candSel = -1;
      if (typeof ResizeObserver !== "undefined") {
        let pending = false;                       // dời sang khung hình kế tiếp (tránh lỗi ResizeObserver trên Safari)
        new ResizeObserver(() => {
          if (pending) return;
          pending = true;
          requestAnimationFrame(() => { pending = false; this._sizeCandCols(); });
        }).observe(this.candWrap);
      }

      this.btnOk = D.iconButton("check", "Xác nhận sản phẩm đã chọn", () => this._decide("ACCEPT"), "ok");
      this.btnNo = D.iconButton("x", "Loại", () => this._decide("REJECT"), "soft");
      this.btnNo.classList.add("soft-danger");
      this.btnLater = D.iconButton("clock", "Để sau", () => this._decide("DEFER"), "soft");
      this.btnClear = D.iconButton("undo", "Bỏ quyết định", () => this._decide(null), "soft");
      const acts = el("div", { class: "row acts" }, this.btnOk, this.btnNo, this.btnLater,
        el("span", { class: "grow" }), this.btnClear);
      // 2 thẻ: "Thông báo / Ghi chú" (trái) + "Ứng viên trong master" (phải, bảng ~4 dòng)
      const left = this.detailLeft = el("div", { class: "card detail-card detail-left" },
        el("div", { class: "card-head" }, D.icon("info", "head-ico"), el("span", { text: "Thông báo / Ghi chú" })), this.info);
      const right = this.detailRight = el("div", { class: "card detail-card detail-right" },
        el("div", { class: "card-head" }, D.icon("users", "head-ico"), this.lbCand), this.candWrap, acts);
      this.detail = el("div", { class: "detail" }, left, right);
      if (typeof ResizeObserver !== "undefined") {
        let pending = false;                       // khung hình kế tiếp (tránh lỗi ResizeObserver trên Safari)
        new ResizeObserver(() => {
          if (pending) return;
          pending = true;
          requestAnimationFrame(() => { pending = false; this._sizeDetail(); });
        }).observe(this.detail);
      }
      return this.detail;
    }

    _buildBottom() {
      this.lbSum = el("div", { class: "summary muted", text: "Chưa chạy." });
      // Người dùng chốt 2026-11-24: bỏ nút "Duyệt cùng tên" và "Export theo template" khỏi giao diện.
      // Hàm _approveAlias / _export(true) vẫn giữ — xuất theo template sẽ dùng lại khi có template + cấu hình chuẩn.
      this.btnExp = D.iconButton("download", "Export Excel", () => this._export(false), "primary");
      this.btnExp.disabled = true;
      return el("div", { class: "row bottom" }, this.lbSum, this.btnExp);
    }

    _initSplitter() {
      let startY = 0, h0 = 0;
      const move = (e) => {
        const total = this.split.clientHeight;
        const h = Math.max(120, Math.min(total - 110, h0 - (e.clientY - startY)));
        this.detail.style.height = h + "px";
      };
      const up = () => {
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        document.body.classList.remove("resizing");
      };
      this.handle.addEventListener("mousedown", (e) => {
        e.preventDefault();
        startY = e.clientY;
        h0 = this.detail.getBoundingClientRect().height;
        document.body.classList.add("resizing");
        document.addEventListener("mousemove", move);
        document.addEventListener("mouseup", up);
      });
    }

    // ===========================================================
    //  Chọn file / xem thử
    // ===========================================================
    async _pickFile() {
      const f = await D.pickFile(".xlsx,.xlsm");
      if (!f) return;
      await this._loadFile(f, f.name);
    }

    async _loadFile(file, name) {
      let wb;
      const b = D.busy("Đang đọc file…");
      try {
        wb = await TX.app.openWorkbook(file, name);
      } catch (e) {
        b.close();
        await D.error("Lỗi đọc file", D.errText(e));
        return;
      }
      b.close();
      this.wb = wb;
      this.fileName = name || wb.name || "";
      this.edPath.value = this.fileName;
      this.edPath.title = this.fileName;
      this.btnClearFile.hidden = false;
      const sheets = wb.sheets || [];
      D.setOptions(this.cbSheet, sheets);
      if (sheets.length) {
        // sheet đầu tiên có cả cột hoạt chất + hàm lượng (không phải lúc nào cũng là sheet 1)
        const best = (TX.app.bestSheet && TX.app.bestSheet(wb)) || sheets[0];
        this.cbSheet.value = best;
        this.cbSheet.title = best;
        this._onSheet(best);
        if (best !== sheets[0]) D.toast(`Đã chọn sheet "${best}" — sheet có cột hoạt chất + hàm lượng.`);
      }
    }

    /** Nút × trên ô tên file: bỏ file đang chọn (không đụng kết quả đã chạy). */
    _clearFile() {
      if (this.running) return;
      this.wb = null;
      this.fileName = "";
      this.edPath.value = "";
      this.edPath.title = "";
      this.btnClearFile.hidden = true;
      D.setOptions(this.cbSheet, []);
      this._preview();
    }

    _onSheet(sheet) {
      if (!this.wb || !sheet) return;
      let guess = {};
      try { guess = TX.app.guessColumns(this.wb, sheet) || {}; } catch (_e) { guess = {}; }
      if (guess.ActiveIngredient) this.cbAi.value = guess.ActiveIngredient;
      if (guess.Strength) this.cbSt.value = guess.Strength;
      this.cbForm.value = guess.DosageForm || "";
      this.cbRoute.value = guess.Route || "";
      if (guess.STT) this.cbStt.value = guess.STT;
      if (guess.DataRow) this.spStart.value = String(guess.DataRow);      // ngay dưới dòng tiêu đề
      this._preview();
    }

    _columnMap() {
      return { ActiveIngredient: this.cbAi.value, Strength: this.cbSt.value, DosageForm: this.cbForm.value, Route: this.cbRoute.value };
    }
    _startRow() {
      const v = parseInt(this.spStart.value, 10);
      return Number.isFinite(v) ? Math.max(1, Math.min(100000, v)) : 1;
    }

    _togglePreview() {
      const on = !this.btnPv.classList.contains("on");
      this.btnPv.classList.toggle("on", on);          // mũi tên xoay bằng CSS (.toggle.on)
      this.lbPreview.hidden = !on;
      this._syncExtra();
      if (on) this._preview();
    }
    _syncExtra() { this.extra.hidden = !this.btnPv.classList.contains("on"); }

    _preview() {
      if (!this.btnPv.classList.contains("on")) return;
      const out = (t) => { this.lbPreview.textContent = t; };
      if (!this.wb || !this.cbSheet.value) return out("— chọn file trước —");
      const cm = Object.entries(this._columnMap()).filter(([, v]) => v);
      if (!cm.length) return out("— chọn ít nhất cột Hoạt chất —");
      const start = this._startRow();
      const ER = TX.excel_reader;
      const repr = ER && ER.py_repr_str ? ER.py_repr_str : D.pyRepr;
      let rows = null;
      if (ER && typeof ER.read_rows === "function" && this.wb && Array.isArray(this.wb.sheets) && this.wb._x) {
        // như Python: excel_reader.read_rows(...)[:3]
        try { rows = ER.read_rows(this.wb, this.cbSheet.value, Object.fromEntries(cm), start).slice(0, 3); } catch (e) {
          return out(`Lỗi: ${D.errText(e)}`);
        }
      }
      if (rows === null) rows = this._previewRowsFromPeek(cm, start);
      if (typeof rows === "string") return out(rows);
      if (!rows.length) return out("— không có dòng data nào từ vị trí này —");
      const s = (v) => (v === undefined || v === null ? "None" : String(v));
      out(rows.map((r) => `dòng ${r.SourceRow}:  ${repr(Array.from(s(r.ActiveIngredient)).slice(0, 70).join(""))}` +
        `   |   ${repr(Array.from(s(r.Strength)).slice(0, 34).join(""))}`).join("\n"));
    }

    /** Dự phòng khi không gọi được excel_reader.read_rows: dựng từ TX.app.peek (gần đúng). */
    _previewRowsFromPeek(cm, start) {
      let pk;
      try {
        const idx = cm.map(([, l]) => D.LETTERS.indexOf(l));
        pk = TX.app.peek(this.wb, this.cbSheet.value, start + 60, Math.max(...idx) + 1);
      } catch (e) {
        return `Lỗi: ${D.errText(e)}`;
      }
      const rows = [];
      const rr = pk.rows || [];
      for (let i = start - 1; i < rr.length && rows.length < 3; i++) {
        const rec = {};
        for (const [f, l] of cm) {
          const v = rr[i][D.LETTERS.indexOf(l)];
          rec[f] = v === undefined || v === null || v === "" ? null : String(v);
        }
        if (Object.values(rec).every((v) => v === null)) continue;
        rec.SourceRow = i + 1;
        rows.push(rec);
      }
      return rows;
    }

    // ===========================================================
    //  Chạy
    // ===========================================================
    async _run() {
      if (this.running) return;
      if (!this.wb) return D.warn("Thiếu file", "Chọn file Excel input trước.");
      if (!this.cbAi.value) return D.warn("Thiếu mapping", "Chọn cột Hoạt chất.");
      const n = (TX.app.info() || {}).productCount || 0;
      if (n === 0) {
        return D.warn("Chưa có master", "Danh sách sản phẩm master đang rỗng. Sang tab 'Master data' nạp trước.");
      }
      const columnMap = {};
      for (const [k, v] of Object.entries(this._columnMap())) if (v) columnMap[k] = v;
      const start = this._startRow();
      const sheet = this.cbSheet.value;
      try {
        await TX.app.saveSettings({ lastInput: { sheet, columnMap: this._columnMap(), startRow: start, sttColumn: this.cbStt.value } });
      } catch (e) { console.warn("saveSettings", e); }

      this.running = true;
      this.cancelReq = false;
      this.btnRun.disabled = true;
      this.btnCancel.disabled = false;
      this._t0 = now();
      this._setBar(0);
      this.lbPhase.textContent = "Đang khởi động…";
      this._runState("run");
      this._showProgress(true);
      let out;
      try {
        out = await TX.app.runCompare({ wb: this.wb, sheet, columnMap, startRow: start, sttColumn: this.cbStt.value },
          (phase, done, total) => { this._onProgress(phase, done, total); return !this.cancelReq; });
      } catch (e) {
        this._onFail(D.errText(e));
        return;
      } finally {
        this.running = false;
        this.btnRun.disabled = false;
        this.btnCancel.disabled = true;
      }
      this._onDone(out);
    }

    // Thẻ "Xử lý" luôn hiện; tiêu đề + biểu tượng đổi theo trạng thái.
    _showProgress(_on) { this._syncExtra(); }
    _runState(kind) {
      const T = { run: "Đang xử lý…", ok: "Đã xử lý xong", cancel: "Đã hủy", fail: "Xử lý thất bại" };
      this.runTitle.textContent = T[kind] || "Sẵn sàng xử lý";
      this.runIcon.classList.toggle("spin", kind === "run");
      this.prog.dataset.state = kind || "";
    }
    _setBar(permille) {
      const p = Math.max(0, Math.min(1000, Math.trunc(permille)));
      this.barFill.style.width = p / 10 + "%";
      const pct = Math.trunc(p / 10);
      this.barText.textContent = pct + "%";
      this.bar.setAttribute("aria-valuenow", String(pct));
    }
    _overall(phase, done, total) {
      let start = 0;
      for (const [name, w] of _PHASES) {
        if (name === phase) return start + w * (total ? done / total : 1.0);
        start += w;
      }
      return start;
    }
    _finishProgress(text, ok) {
      if (ok) this._setBar(1000);
      this.lbPhase.textContent = text;
      this._showProgress(true);
    }
    _cancel() {
      if (!this.running) return;
      this.cancelReq = true;
      this.lbPhase.textContent = "Đang hủy…";
    }
    _onProgress(phase, done, total) {
      const pct = this._overall(phase, done, total) / _PH_TOTAL * 100;
      this._setBar(pct * 10);
      const names = _PHASES.map((p) => p[0]);
      const step = names.includes(phase) ? `${names.indexOf(phase) + 1}/${names.length}` : "";
      const count = total > 1 ? ` ${done}/${total}` : "";
      if (!this.cancelReq) this.lbPhase.textContent = `Bước ${step} · ${phase}${count} · ${f1(now() - this._t0)}s`;
    }
    _onDone(out) {
      const el_ = now() - this._t0;
      const results = (out && out.results) || [];
      const n = results.length;
      if (out && out.cancelled) { this._finishProgress(`Đã hủy sau ${f1(el_)}s (đã xử lý ${n} dòng)`, false); this._runState("cancel"); }
      else { this._finishProgress(`✔ Xong · ${n} dòng · ${f1(el_)}s`, true); this._runState("ok"); }
      const info = [];
      if (out && out.runId !== undefined && out.runId !== null && out.runId !== "") info.push(`RunId ${out.runId}`);
      if (out && out.cancelled) info.unshift("ĐÃ HỦY");
      this.runInfo = info.join("   |   ");
      this.source = out ? out.source : null;
      this._setResults(results);
      const ok = n > 0;
      this.btnExp.disabled = !ok;
      UI.bus.emit("run-done");
    }
    _onFail(msg) {
      this._finishProgress("✖ Lỗi — xem thông báo", false);
      this._runState("fail");
      D.error("Xử lý thất bại", msg);
    }
    _setResults(results) {
      this.table.setResults(results);    // tự gom nhóm theo trạng thái
      this._showDetail(null);
    }

    // ===========================================================
    //  Lọc, đếm, tổng kết
    // ===========================================================
    _applyFilter() {
      this.table.setAllowed(S.STATUS_ORDER.filter((s) => this.chips[s].classList.contains("on")));
      this._refreshShown();
    }
    _onChanged() { this._refreshChips(); this._refreshSummary(); this._refreshShown(); }
    _refreshShown() {
      const all = this.table.results.length, v = this.table.visibleCount();
      this.lbShown.textContent = all && v !== all ? `hiện ${v}/${all}` : "";
    }
    _refreshChips() {
      const counts = {};
      for (const s of S.STATUS_ORDER) counts[s] = 0;
      for (const r of this.table.results) { const vs = S.view_status(r); counts[vs] = (counts[vs] || 0) + 1; }
      for (const st of S.STATUS_ORDER) {
        const i = S.STATUS_INFO[st];
        this.chips[st].textContent = `${i.icon} ${i.label}  ${counts[st] || 0}`;
      }
    }
    _refreshSummary() {
      const rs = this.table.results;
      if (!rs.length) { this.lbSum.textContent = "Chưa chạy."; this.lbSum.title = ""; return; }
      const dec = rs.filter((r) => DECIDABLE.has(r.status));
      const acc = dec.filter((r) => r.review_decision === "ACCEPT").length;
      const rej = dec.filter((r) => r.review_decision === "REJECT").length;
      const dfr = dec.filter((r) => r.review_decision === "DEFER").length;
      const pend = dec.length - acc - rej - dfr;
      let txt = `Tổng ${rs.length}   |   Cần quyết ${dec.length}: chưa quyết ${pend} · ` +
        `đã xác nhận ${acc} · đã loại ${rej} · để sau ${dfr}`;
      const dup = this.table.dup || new Map();
      if (dup.size) {
        const rows = [...dup.values()].reduce((a, v) => a + v.length, 0);
        txt += `   |   ⚠ ${dup.size} sản phẩm bị khớp trùng (${rows} dòng)`;
      }
      if (this.runInfo) txt += "   |   " + this.runInfo;
      this.lbSum.textContent = txt;
      this.lbSum.title = txt;
    }

    // ===========================================================
    //  Khung chi tiết + chọn ứng viên
    // ===========================================================
    _currentSourceRow() {
      const i = this.table.vt.currentIndex();
      return i < 0 ? null : this.table.vt.keyAt(i);
    }

    _candNote(res, c) {
      if (res.status === S.ST_FOUND && c.found_kind) {
        return Object.prototype.hasOwnProperty.call(FOUND_KIND_VN, c.found_kind) ? FOUND_KIND_VN[c.found_kind] : c.found_kind;
      }
      if (c.special_rule) return "rule đặc thù (không kiểm hàm lượng)";
      if (c.needs_review) return "khớp qua mốc quy đổi";
      if (res.status === S.ST_MATCH) return `khớp (điểm ${f2(c.score)})`;
      return `điểm ${f2(c.score)}`;
    }

    _showDetail(row) {
      const res = row !== null && row !== undefined ? this.table.resultAt(row) : null;
      D.clear(this.info);
      D.clear(this.candBody);
      this.cands = [];
      this.candSel = -1;
      if (!res) {
        this.info.appendChild(el("p", { class: "muted",
          text: "Chọn một dòng trong bảng để xem chi tiết: dữ liệu đã bóc tách, cảnh báo và các sản phẩm ứng viên." }));
        this.lbCand.textContent = "Ứng viên trong master";
        this._syncButtons();
        return;
      }
      const info = S.STATUS_INFO[S.view_status(res)] || {};
      const p = res.parsed;
      const trow = this.table.rowAt(row);
      const decided = trow.final || "";
      // cùng cách đánh số với cột STT của bảng kết quả; không có STT thì số dòng Excel
      const stt = UI.table.sttOf(res);
      const head = el("p", { class: "d-head" }, el("b", { text: stt ? `STT ${stt}` : `Dòng ${res.source_row}`,
        title: `Dòng ${res.source_row} trong file Excel` }), " ",
        el("span", { class: "badge", text: S.vn_status(S.view_status(res)),
          style: { background: info.cell || "#eee", color: info.fg || "#000" } }));
      if (res.review_decision) head.append(" → ", el("b", { text: decided }));
      const kv = [["Hoạt chất (file)", p ? p.raw_ingredient : ""], ["Hàm lượng (file)", p ? p.raw_strength : ""],
        ["Sau bóc tách", trow.parsed || ""]];
      // CHỈ BẢN WEB: Dạng bào chế / Đường dùng của input (nếu có chọn cột)
      const ex = (p && p.extra) || {};
      if (ex.dosage_form) kv.push(["Dạng bào chế (file)", ex.dosage_form]);
      if (ex.route) kv.push(["Đường dùng (file)", ex.route]);
      const tbl = el("table", { class: "kv" }, el("tbody", null, ...kv.map(([k, v]) =>
        el("tr", null, el("td", { class: "k", text: k }), el("td", { text: v || "—" })))));
      // nhiều sản phẩm trùng (cùng hoạt chất + hàm lượng, chỉ khác tên): dòng Note nền vàng dưới "Sau bóc tách"
      const tied = res.tied_best();
      // Note: có N sản phẩm trùng — rồi mỗi sản phẩm 1 dòng "Mã - Tên"
      const tiedNote = tied.length ? el("div", { class: "tie-note" },
        el("div", { text: `Note: có ${tied.length} sản phẩm trùng` }),
        ...tied.map((c) => el("div", { class: "tie-item", text: `${c.product_code} - ${c.product_name}` }))) : null;
      const warns = el("ul", { class: "warns" });
      // khung chi tiết: dòng "User đã xác nhận" (nếu có) rồi vẫn giữ đủ tóm tắt + cảnh báo để tham khảo
      const note = res.confirmed_note();
      // Dòng Khớp (tự khớp / đã xác nhận): giống cột Cảnh báo trên bảng — không hiện tóm tắt, chỉ điều cần chú ý
      // (TRÙNG SẢN PHẨM, User đã xác nhận, CẦN KIỂM TAY); không còn gì thì ẩn cả mục "Cảnh báo".
      const dw = S.view_status(res) === S.ST_MATCH ? this.table.warningsOf(res)
        : [...(note ? [note] : []), ...res.detail_warnings()];
      for (const w of dw) warns.appendChild(el("li", { text: S.vn_warning(w) }));
      this.info.append(head, tbl);
      if (tiedNote) this.info.append(tiedNote);
      if (dw.length) this.info.append(el("p", { class: "d-sub" }, el("b", { text: "Cảnh báo" })), warns);
      // (bỏ dòng "tier · điểm · quyết bởi" — người dùng yêu cầu 2026-11-28)

      const cs = [S.ST_MATCH, S.ST_REVIEW, S.ST_FOUND].includes(res.status)
        ? res.candidates : res.candidates.filter((c) => c.score >= 0.3);
      this.lbCand.textContent = cs.length ? `Ứng viên trong master (${cs.length})` : "Không có ứng viên trong master";
      const pick = res.chosen_candidate();
      let sel = 0;
      // Chỉ dòng được quyết định (Cần duyệt — gồm dòng đã xác nhận) mới cho chọn ứng viên.
      // Dòng tool tự Khớp: khoá bảng ứng viên, tô xanh sản phẩm đã khớp (người dùng chốt 2026-11-28).
      const locked = !DECIDABLE.has(res.status);
      this.candLocked = locked;
      this.candTable.classList.toggle("locked", locked);
      // Chọn NHIỀU khi có >= 2 ứng viên đạt điểm 1.00 (người dùng chốt 2026-11-28); còn lại chọn 1.
      const isFull = (c) => c.score >= 1.0;
      this.candMulti = !locked && cs.filter(isFull).length >= 2;
      this.candTable.classList.toggle("multi", this.candMulti);
      this.candSelSet = new Set();
      const chosenSet = new Set(res.review_decision === "ACCEPT" ? res.chosen_candidates().map((c) => c.product_code) : []);
      cs.forEach((c, i) => {
        const note = this._candNote(res, c);
        const vals = [c.product_code, c.product_name, c.active_ingredient || "", c.strength || "", c.dosage_form || "", c.route || "", note];
        const tr = el("tr", null, ...vals.map((v) => el("td", {
          text: v === null || v === undefined ? "" : String(v),
          title: c.reasons && c.reasons.length ? c.reasons.join("\n") : (v === null || v === undefined ? "" : String(v)) })));
        // sản phẩm người dùng ĐÃ xác nhận: tô xanh như "Khớp" để phân biệt với ứng viên khác
        if (this.candMulti && isFull(c)) tr.classList.add("full");
        if (chosenSet.has(c.product_code)) {
          tr.classList.add("chosen");
          tr.title = "Sản phẩm đã được xác nhận";
        } else if (res.status === S.ST_MATCH && (c.product_code === res.matched_code
            || tied.some((t) => t.product_code === c.product_code))) {
          tr.classList.add("chosen");          // sản phẩm đã khớp + các sản phẩm trùng đều tô xanh
          tr.title = tied.length ? "Sản phẩm khớp (trùng hoạt chất + hàm lượng)" : "Sản phẩm đã khớp";
        }
        if (!locked) {
          tr.addEventListener("mousedown", () => this._selectCand(i));
          tr.addEventListener("dblclick", () => this._decide("ACCEPT"));
        }
        this.candBody.appendChild(tr);
        if (pick !== null && c.product_code === pick.product_code) sel = i;
      });
      this.cands = cs;
      if (cs.length && !locked) {
        // chọn sẵn: các sản phẩm đã xác nhận (có thể nhiều), không thì ứng viên đầu
        const pre = cs.map((c, i) => (chosenSet.has(c.product_code) ? i : -1)).filter((i) => i >= 0);
        this._selectCand(pre.length ? pre[0] : sel, true, true);
        if (this.candMulti) for (const i of pre.slice(1)) this._selectCand(i, true);
      } else this.candSel = -1;
      this._syncButtons();
    }

    /** Chia khung dưới (người dùng chốt 2026-11-28): bảng ứng viên giữ các cột như cũ nhưng Ghi chú cố định
     *  200px; phần bề ngang Ghi chú bớt đi chuyển sang thẻ "Thông báo / Ghi chú".
     *  Cũ: thẻ ứng viên = 2.85/3.85 bề ngang; bảng rộng W thì Ghi chú = 200 + 0.9·(W − 954). */
    _sizeDetail() {
      const T = this.detail.clientWidth - 10;                 // trừ khoảng cách giữa 2 thẻ
      if (T <= 0) return;
      const PAD = this.detailRight.offsetWidth - this.candWrap.clientWidth || 30;   // lề + viền trong thẻ
      const rightOld = T * 2.85 / 3.85;
      const wOld = rightOld - PAD;
      const noteOld = Math.max(140, Math.min(480, 200 + 0.9 * (wOld - 954)));   // Ghi chú theo cách tính cũ
      const right = Math.round(rightOld - Math.max(0, noteOld - 200));          // chỉ bớt đúng phần Ghi chú giảm
      const left = Math.max(300, T - right);
      this.detailLeft.style.flex = `0 0 ${left}px`;
      this.detailRight.style.flex = `1 1 ${T - left}px`;
    }

    /** Cột bảng ứng viên: Mã 105 · Tên SP 200 · Nồng độ 160 · Ghi chú 200 cố định; Tên Hoạt Chất nhận phần còn lại. */
    _sizeCandCols() {
      // clientWidth đã trừ thanh cuộn dọc; chừa thêm 4px cho viền ô (border-collapse) để không sinh thanh cuộn ngang
      const W = this.candWrap.clientWidth - 4;
      if (W <= 0) return;
      const FIXED = 105 + 160 + 160 + 120 + 100 + 160;
      this.candCols[2].style.width = Math.max(140, W - FIXED) + "px";
      this.candCols[6].style.width = "160px";
    }

    _selectCand(i, noFocus, single) {
      if (this.candLocked) return;
      const c = this.cands[i];
      if (!c) return;
      const full = this.candMulti && c.score >= 1.0;
      if (!full || single) {
        this.candSelSet = new Set([i]);                     // chọn 1
      } else {
        // chế độ nhiều: bật/tắt dòng 1.00; bỏ các dòng không phải 1.00 đang chọn; luôn còn ít nhất 1 dòng
        for (const j of Array.from(this.candSelSet)) if (!(this.cands[j] && this.cands[j].score >= 1.0)) this.candSelSet.delete(j);
        if (this.candSelSet.has(i) && this.candSelSet.size > 1) this.candSelSet.delete(i);
        else this.candSelSet.add(i);
      }
      this.candSel = i;
      Array.from(this.candBody.children).forEach((tr, j) => tr.classList.toggle("sel", this.candSelSet.has(j)));
      const tr = this.candBody.children[i];
      if (tr) {
        const wrap = this.candWrap, top = tr.offsetTop, h = tr.offsetHeight, headH = this.candTable.tHead.offsetHeight;
        if (top - headH < wrap.scrollTop) wrap.scrollTop = top - headH;
        else if (top + h > wrap.scrollTop + wrap.clientHeight) wrap.scrollTop = top + h - wrap.clientHeight;
      }
      if (!noFocus) this.candWrap.focus({ preventScroll: true });
      this._syncButtons();
    }
    _selectedCode() {
      const codes = this._selectedCodes();
      return codes.length ? codes[0] : null;
    }
    /** Các mã đang chọn, theo thứ tự trong bảng ứng viên. */
    _selectedCodes() {
      const set = this.candSelSet || new Set();
      return this.cands.map((c, i) => (set.has(i) ? c.product_code : null)).filter((x) => x !== null);
    }

    _syncButtons() {
      const row = this._currentSourceRow();
      const res = row !== null ? this.table.resultAt(row) : null;
      const can = !!res && DECIDABLE.has(res.status) && res.candidates.length > 0;
      const codes = this._selectedCodes();
      this.btnOk.disabled = !(can && codes.length > 0);
      const lbl = this.btnOk.querySelector(".lbl-t");
      if (lbl) lbl.textContent = codes.length > 1 ? `Xác nhận ${codes.length} sản phẩm đã chọn` : "Xác nhận sản phẩm đã chọn";
      // đang chọn đúng (các) sản phẩm đã xác nhận -> ẩn nút; chọn khác -> hiện để đổi
      const chosen = res && res.review_decision === "ACCEPT" ? res.chosen_candidates().map((c) => c.product_code) : null;
      this.btnOk.hidden = !!chosen && chosen.length === codes.length && chosen.every((k) => codes.includes(k));
      this.btnNo.disabled = !can;
      this.btnLater.disabled = !can;
      this.btnClear.disabled = !(can && !!res.review_decision);
    }

    _decide(decision) {
      const row = this._currentSourceRow();
      const res = row !== null ? this.table.resultAt(row) : null;
      if (!res || !DECIDABLE.has(res.status)) return;
      const codes = decision === "ACCEPT" ? this._selectedCodes() : [];
      const code = codes.length > 1 ? codes : (codes[0] || null);     // nhiều sản phẩm 1.00 -> mảng mã
      if (decision === "ACCEPT" && !codes.length) return;
      if (decision === "ACCEPT" && !res.candidates.length) return;
      // Tìm dòng chờ kế tiếp TRƯỚC khi quyết: sau khi quyết, dòng vừa duyệt đổi nhóm (Xác nhận -> Khớp)
      // nên bảng sắp/lọc lại và vị trí các dòng dịch đi.
      const next = this._nextPendingKey(this.table.vt.currentIndex());
      this.table.decide(row, decision, code);
      this._advanceTo(next);
    }

    /** Khoá (chỉ số trong results) của dòng KẾ TIẾP còn chờ quyết, theo thứ tự đang hiển thị. */
    _nextPendingKey(fromProw) {
      const vt = this.table.vt;
      for (let r = fromProw + 1; r < vt.count; r++) {
        const res = this.table.resultAt(vt.keyAt(r));
        if (res && DECIDABLE.has(res.status) && !res.review_decision) return vt.keyAt(r);
      }
      return null;
    }

    /** Sau khi quyết: chọn lại dòng chờ đã nhớ ở vị trí mới. Không còn thì giữ dòng hiện tại. */
    _advanceTo(key) {
      const vt = this.table.vt;
      const i = key === null ? -1 : vt.indexOf(key);
      if (i >= 0) {
        vt.select(i);
        vt.focus();
        return;
      }
      this._showDetail(this._currentSourceRow());
    }

    // ===========================================================
    //  Duyệt cùng tên (AliasMap)
    // ===========================================================
    async _approveAlias() {
      const results = this.table.results;
      const rows = this.table.vt.selectedKeys();
      const pairs = [];
      for (const r of rows) for (const pr of TX.app.aliasPairsOf(results[r]) || []) pairs.push(pr);
      if (!pairs.length) {
        return D.info("Không có gì để duyệt", "Chọn dòng 'Tìm thấy tên' có tên chỉ khác dạng muối.");
      }
      const seen = new Set(), uniq = [];
      for (const [a, b] of pairs) {
        const k = JSON.stringify([a, b]);
        if (!seen.has(k)) { seen.add(k); uniq.push([a, b]); }
      }
      uniq.sort((x, y) => T.cmpTuple(x, y));
      const text = uniq.slice(0, 20).map(([a, b]) => `  ${a}  =  ${b}`).join("\n");
      const ok = await D.confirm("Duyệt cùng tên",
        `Coi các cặp sau là CÙNG hoạt chất (áp cho mọi lần chạy sau)?\n\n${text}` +
        (uniq.length > 20 ? `\n  … và ${uniq.length - 20} cặp nữa` : ""));
      if (!ok) return;
      const b = D.busy("Đang lưu và đối chiếu lại…");
      let fresh;
      try {
        await TX.app.approveAliases(uniq);
        await D.sleep0();
        fresh = TX.app.rematch(results);
      } catch (e) {
        b.close();
        return D.error("Duyệt cùng tên thất bại", D.errText(e));
      }
      b.close();
      this.runInfo = (this.runInfo ? this.runInfo + "   |   " : "") + "đã đối chiếu lại sau khi duyệt alias";
      this._setResults(fresh);
      UI.bus.emit("data-changed");
    }

    // ===========================================================
    //  Export
    // ===========================================================
    async _export(useTemplate) {
      const results = this.table.results;
      if (!results.length) return;
      const name = TX.app.defaultOutName(this.fileName || "ketqua.xlsx");
      const settings = (TX.app.getSettings && TX.app.getSettings()) || {};
      const asks = settings.saveMode !== "download" && typeof window.showSaveFilePicker === "function";
      let res;
      try {
        if (useTemplate) {
          let tpl = this.template;
          if (tpl) {
            const v = await D.dialog({
              title: "Export theo template", kind: "question",
              message: `Dùng file template:\n${tpl.name}`,
              buttons: [{ label: "Huỷ", value: null, cancel: true }, { label: "Chọn template khác…", value: "pick" },
                { label: "Xuất", value: "go", default: true, kind: "primary" }],
            });
            if (v === null) return;
            if (v === "pick") tpl = null;
          }
          if (!tpl) {
            tpl = await D.pickFile(".xlsx");
            if (!tpl) return;
            this.template = tpl;
            if (asks) {
              // chọn file xong thì trình duyệt không còn "cử chỉ người dùng" -> cần 1 cú bấm nữa để mở hộp Lưu
              const go = await D.dialog({
                title: "Export theo template", kind: "question", message: `Template: ${tpl.name}\n\nBấm "Lưu…" để chọn nơi lưu kết quả.`,
                buttons: [{ label: "Huỷ", value: false, cancel: true }, { label: "Lưu…", value: true, default: true, kind: "primary" }],
              });
              if (!go) return;
            }
          }
          res = await this._withBusy(asks, () => TX.app.exportWithTemplate(results, tpl, name));
        } else {
          // Export Excel = mẫu cố định (data/export_template.xlsx), CHỈ các dòng Khớp (người dùng chốt 2026-11-24)
          res = await this._withBusy(asks, () => TX.app.exportMatchTemplate(results, name));
        }
      } catch (e) {
        if (e && e.name === "AbortError") return;           // người dùng đóng hộp Lưu
        console.warn(e);
        return D.warn("Không xuất được", D.errText(e));
      }
      if (!res || !res.fileName || res.how === "cancelled") return;     // đóng hộp Lưu
      const n = res.rows !== undefined ? `${res.rows} dòng Khớp\n\n` : "";
      const where = n + (res.how === "download"
        ? `Đã tải về:\n${res.fileName}\n\n(trong thư mục Tải xuống của trình duyệt)`
        : `Đã lưu:\n${res.fileName}`);
      D.info("Đã xuất", where);
    }
    async _withBusy(asks, fn) {
      // Hộp Lưu của hệ điều hành mở ra ngay; chỉ hiện "đang xuất" khi tải về thẳng.
      if (asks) return fn();
      const b = D.busy("Đang tạo file Excel…");
      try { return await fn(); } finally { b.close(); }
    }

    // ===========================================================
    //  Debug (dùng cho web/tools/ui_shot.py — không có nút bấm nào gọi)
    // ===========================================================
    debugApi() {
      return {
        loadInput: (name, ab) => this._loadFile(ab, name),
        setInput: (o) => {
          if (o.sheet !== undefined) { this.cbSheet.value = o.sheet; this._onSheet(o.sheet); }
          if (o.ai !== undefined) this.cbAi.value = o.ai;
          if (o.st !== undefined) this.cbSt.value = o.st;
          if (o.stt !== undefined) this.cbStt.value = o.stt;
          if (o.startRow !== undefined) this.spStart.value = String(o.startRow);
          if (o.preview && !this.btnPv.classList.contains("on")) this._togglePreview();
          this._preview();
        },
        run: () => this._run(),
        cancel: () => this._cancel(),
        select: (i) => this.table.vt.select(i),
        selectMany: (idxs) => {
          const vt = this.table.vt;
          vt.select(idxs[0]);
          for (const i of idxs.slice(1)) vt.sel.add(vt.keyAt(i));
          vt._paintSel();
          this._syncButtons();
        },
        decide: (d) => this._decide(d),
        setAllowed: (list) => this.table.setAllowed(list),
        chipTexts: () => Object.fromEntries(S.STATUS_ORDER.map((s) => [s, this.chips[s].textContent])),
        displayStatus: (src) => S.vn_status(S.view_status(this.table.results[src])),
        selectKey: (k) => this.table.vt.select(this.table.vt.indexOf(k)),
        viewKeys: () => this.table.vt.keys.slice(),
        rawStatuses: () => this.table.vt.keys.map((k) => this.table.results[k].status),
        cellText: (src, key) => this.table._display(src, key),
        okHidden: () => this.btnOk.hidden,
        candCols: () => ({ table: this.candTable.clientWidth,
          cols: Array.from(this.candTable.querySelectorAll("thead th")).map((th) => Math.round(th.getBoundingClientRect().width)) }),
        detailText: () => this.info.textContent,
        candState: () => ({ locked: !!this.candLocked, sel: this.candSel, n: this.candBody.children.length,
          chosen: Array.from(this.candBody.children).findIndex((tr) => tr.classList.contains("chosen")) }),
        chosenCandIdx: () => Array.from(this.candBody.children).findIndex((tr) => tr.classList.contains("chosen")),
        candCount: () => this.candBody.children.length,
        selectCand: (i) => this._selectCand(i),
        approveAlias: () => this._approveAlias(),
        exportPlain: () => this._export(false),
        setTemplate: (name, ab) => { this.template = new File([ab], name); },
        exportTemplate: () => this._export(true),
        state: () => ({
          results: this.table.results.length, visible: this.table.visibleCount(),
          current: this._currentSourceRow(), summary: this.lbSum.textContent, phase: this.lbPhase.textContent,
          viewStatuses: this.table.vt.keys.map((k) => S.view_status(this.table.results[k])),
          sel: this.table.vt.selectedKeys(),
        }),
        table: this.table,
      };
    }
  }

  UI.CompareTab = CompareTab;
})(globalThis.TX);
