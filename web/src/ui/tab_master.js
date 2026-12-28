/* Tab Master data — bản JS của src/ui/tab_master.py:
 * nạp / cập nhật, xem chất lượng bóc tách, tìm kiếm "chứa chuỗi" theo hoạt chất & hàm lượng.
 */
(function (TX) {
  "use strict";
  const UI = TX.ui;
  const D = UI.dom;
  const { el, button } = D;

  const MAX_ROWS = 3000;
  const PARSE_VN = { OK: "Tốt", NEEDS_REVIEW: "Cần duyệt", NO_DATA: "Không có dữ liệu" };
  const PARSE_BG = { NEEDS_REVIEW: "#ffe49a", NO_DATA: "#e4e4e7" };
  const COLS = [["Mã Sản Phẩm", 112], ["Tên Sản Phẩm", 240], ["Tên Hoạt Chất", 240], ["Nồng độ - Hàm lượng", 150],
    ["Dạng bào chế", 160], ["Đường dùng", 130], ["Sau bóc tách", 280, true], ["Bóc tách", 120]];
  // Bấm đúp để sửa — CHỈ 3 cột này (người dùng chốt 2026-11-24); cột khác không sửa được.
  // + Dạng bào chế / Đường dùng (2026-12-28)
  const EDIT_FIELD = { 1: "ProductName", 2: "ActiveIngredient", 3: "Strength", 4: "DosageForm", 5: "Route" };
  const FIELD_LABEL = { ProductName: "Tên Sản Phẩm", ActiveIngredient: "Tên Hoạt Chất", Strength: "Nồng độ - Hàm lượng",
    DosageForm: "Dạng bào chế", Route: "Đường dùng" };
  const OPTIONAL_COLS = new Set(["DosageForm", "Route"]);
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const str = (v) => (v === null || v === undefined ? "" : String(v));

  class MasterTab {
    constructor(root) {
      this.root = root;
      this.wb = null;
      this.fileName = "";
      this.rows = [];
      this._timer = 0;
      this.pending = new Map();      // ProductCode -> {field: giá trị mới} — đã sửa, chưa Update
      this.editor = null;
      this._build();
    }

    _build() {
      const r = this.root;
      r.classList.add("tab-master");
      r.appendChild(this._buildImport());
      this.lbStat = el("div", { class: "title", text: "—" });
      this.lbHealth = el("div", { class: "muted" });
      this.log = el("pre", { class: "log mono" });
      this.log.hidden = true;
      r.append(this.lbStat, this.lbHealth, this.log);

      // --- tìm kiếm ------------------------------------------
      this.edCode = el("input", { type: "search", class: "s-code", placeholder: "🔍  Mã sản phẩm chứa…" });
      this.edAi = el("input", { type: "search", class: "s-ai", placeholder: "🔍  Hoạt chất chứa…" });
      this.edSt = el("input", { type: "search", class: "s-st", placeholder: "🔍  Hàm lượng chứa…  (vd: 500mg, 5%)" });
      for (const e of [this.edCode, this.edAi, this.edSt]) e.addEventListener("input", () => this._searchSoon());
      this.lbCount = el("span", { class: "muted" });
      r.appendChild(el("div", { class: "row search" }, this.edCode, this.edAi, this.edSt, this.lbCount));

      // --- thanh sửa: chỉ hiện khi có ô đã sửa chưa lưu ------------
      this.lbEdit = el("span", { class: "edit-msg" });
      this.btnUpdate = button("Update", () => this._update(), "primary");
      this.btnCancelEdit = button("Huỷ", () => this._cancelEdits());
      this.editBar = el("div", { class: "row edit-bar" }, this.lbEdit, el("span", { class: "grow" }),
        this.btnCancelEdit, this.btnUpdate);
      this.editBar.hidden = true;
      r.appendChild(this.editBar);

      this.vt = new UI.table.VTable({
        columns: COLS.map(([t, w, s]) => ({ title: t, width: w, stretch: !!s })),
        rowHeight: 26,
        emptyText: "Không có sản phẩm nào.",
        renderRow: (i, rowEl, cells) => this._renderRow(i, rowEl, cells),
        onActivate: (i, col) => { if (EDIT_FIELD[col]) this._openEditor(i, col); },
        onCurrent: () => this._closeEditor(true),
      });
      r.appendChild(el("div", { class: "grow-box" }, this.vt.root));
    }

    _buildImport() {
      const d = TX.app.masterDefaults();
      this.edPath = el("input", { type: "text", class: "grow", readonly: "readonly",
        placeholder: "Chọn file master (products.xlsx)…" });
      const r1 = el("div", { class: "row" }, el("label", { class: "lbl", text: "File master" }), this.edPath,
        button("Chọn file…", () => this._pick()));

      this.cbSheet = el("select", { class: "sheet" });
      this.spStart = el("input", { type: "number", min: "1", max: "100000", class: "spin" });
      this.spStart.value = String(d.startRow);
      this.cols = {};
      const lab = (t) => el("span", { class: "muted", text: t });
      const r2 = el("div", { class: "row" }, lab("Sheet"), this.cbSheet, lab("Từ dòng"), this.spStart);
      for (const [key, label] of [["ProductCode", "Mã SP"], ["ProductName", "Tên SP"],
        ["ActiveIngredient", "Hoạt chất"], ["Strength", "Hàm lượng"], ["DosageForm", "Dạng BC"], ["Route", "Đường dùng"]]) {
        const cb = D.select(OPTIONAL_COLS.has(key) ? [""].concat(D.LETTERS) : D.LETTERS, d.columnMap[key] || "");
        cb.classList.add("col");
        this.cols[key] = cb;
        r2.append(lab(label), cb);
      }
      this.btnImp = button("Nạp / cập nhật", () => this._import(), "primary");
      r2.append(el("span", { class: "grow" }), this.btnImp);
      const hint = el("div", { class: "muted small",
        text: "Cập nhật tại chỗ theo ProductCode: sản phẩm mới được thêm, sản phẩm đổi dữ liệu được sửa, " +
          "sản phẩm không còn trong file bị xoá. Nạp lại từ file sẽ GHI ĐÈ các chỗ đã sửa tay trên bảng bên dưới. " +
          "Bấm đúp vào ô Tên Sản Phẩm / Tên Hoạt Chất / Nồng độ - Hàm lượng / Dạng bào chế / Đường dùng để sửa." });
      return el("div", { class: "card" }, r1, r2, hint);
    }

    // ===========================================================
    async _pick() {
      const f = await D.pickFile(".xlsx,.xlsm");
      if (!f) return;
      await this._load(f, f.name);
    }
    async _load(file, name) {
      let wb;
      const b = D.busy("Đang đọc file…");
      try { wb = await TX.app.openMasterWorkbook(file, name); } catch (e) {
        b.close();
        return D.error("Lỗi đọc file", D.errText(e));
      }
      b.close();
      this.wb = wb;
      this.fileName = name || wb.name || "";
      this.edPath.value = this.fileName;
      const sheets = wb.sheets || [];
      D.setOptions(this.cbSheet, sheets);
      const def = TX.app.masterDefaults().sheet;
      if (sheets.includes(def)) this.cbSheet.value = def;
    }

    async _import(skipConfirm) {
      if (!this.wb) return D.warn("Thiếu file", "Chọn file master trước.");
      if (!skipConfirm) {
        const ok = await D.confirm("Xác nhận",
          "Cập nhật master từ file này?\n\nSản phẩm không còn trong file sẽ bị XOÁ khỏi dữ liệu.");
        if (!ok) return;
      }
      this.btnImp.disabled = true;
      this.log.hidden = false;
      this.log.textContent = "Đang nạp…";
      const cmap = {};
      for (const [k, cb] of Object.entries(this.cols)) cmap[k] = cb.value;
      const start = Math.max(1, parseInt(this.spStart.value, 10) || 1);
      const b = D.busy("Đang nạp master…");
      let res;
      try {
        res = await TX.app.importMaster(this.wb, { sheet: this.cbSheet.value, startRow: start, columnMap: cmap },
          (phase, done, total) => {
            const t = `Đang nạp… ${phase || ""}${total > 1 ? ` ${done}/${total}` : ""}`;
            b.set(t);
            this.log.textContent = t;
            return true;
          });
      } catch (e) {
        b.close();
        this.btnImp.disabled = false;
        const msg = D.errText(e);
        this.log.hidden = false;
        this.log.textContent = "THẤT BẠI: " + msg;
        return D.error("Nạp thất bại", msg);
      }
      b.close();
      this.btnImp.disabled = false;
      this._done(res);
      UI.bus.emit("data-changed");
    }

    _done(res) {
      const lines = [`ImportId ${res.import_id}: nạp ${res.inserted}, loại ${res.rejected}`];
      for (const [k, v] of Object.entries(res.stats || {})) lines.push(`  ${k}: ${v}`);
      const n = res.normalize || {};
      if (Object.keys(n).length) {
        lines.push(`Chuẩn hoá: ${n.products} sản phẩm -> ${n.ingredients} thành phần ` +
          `(cần duyệt ${n.products_review}, giữ ${n.kept_reviewed} dòng đã duyệt)`);
      }
      const rej = res.rejects || [];
      for (const x of rej.slice(0, 15)) lines.push(`  LOẠI row ${x.SourceRow}: ${x.Reason}`);
      if (rej.length > 15) lines.push(`  … và ${rej.length - 15} dòng bị loại nữa`);
      this.log.textContent = lines.join("\n");
      this.refresh();
    }

    // ===========================================================
    refresh() {
      const info = TX.app.info();
      const n = info.productCount || 0;
      const log = info.importInfo;
      if (log) {
        this.lbStat.textContent = `${n} sản phẩm   ·   nạp lúc ${D.fmtTime(log.ImportedAt)}   ·   ${str(log.SourceName)}`;
      } else {
        this.lbStat.textContent = `${n} sản phẩm   ·   chưa có lần nạp nào`;
      }
      const st = TX.app.masterHealth() || {};
      const total = (st.OK || 0) + (st.NEEDS_REVIEW || 0) + (st.NO_DATA || 0);
      if (total) {
        this.lbHealth.textContent = `Chất lượng bóc tách:  ${st.OK || 0} tốt  ·  ${st.NEEDS_REVIEW || 0} cần duyệt  ·  ` +
          `${st.NO_DATA || 0} không có dữ liệu  ·  ${st.special || 0} theo rule đặc thù`;
      } else {
        this.lbHealth.textContent = "Chưa chuẩn hoá — nạp master để bắt đầu.";
      }
      this.search();
    }

    _searchSoon() {
      clearTimeout(this._timer);
      this._timer = setTimeout(() => this.search(), 120);
    }
    search() {
      let rows;
      try { rows = TX.app.searchMaster(this.edAi.value, this.edSt.value, MAX_ROWS, this.edCode.value) || []; } catch (e) {
        this.lbCount.textContent = "Lỗi: " + D.errText(e);
        return;
      }
      this.rows = rows;
      const filtered = !!(TX.py.strip(this.edCode.value) || TX.py.strip(this.edAi.value) || TX.py.strip(this.edSt.value));
      this.lbCount.textContent = (filtered ? `${rows.length} kết quả` : `${rows.length} sản phẩm`) +
        (rows.length >= MAX_ROWS ? `  (hiển thị tối đa ${MAX_ROWS})` : "");
      this.vt.body.scrollTop = 0;
      this.vt.setKeys(rows.map((_r, i) => i));
    }
    _value(r, field) {
      const p = this.pending.get(r.ProductCode);
      return p && has(p, field) ? p[field] : r[field];
    }
    _renderRow(i, rowEl, cells) {
      const r = this.rows[this.vt.keyAt(i)];
      const p = this.pending.get(r.ProductCode);
      const vals = [r.ProductCode, this._value(r, "ProductName"), this._value(r, "ActiveIngredient"),
        this._value(r, "Strength"), this._value(r, "DosageForm"), this._value(r, "Route"), str(r.Parsed).slice(0, 220)];
      vals.forEach((v, j) => {
        cells[j].textContent = str(v);
        const edited = !!p && has(EDIT_FIELD, j) && has(p, EDIT_FIELD[j]);
        cells[j].classList.toggle("edited", edited);
        cells[j].classList.toggle("editable", has(EDIT_FIELD, j));
        cells[j].title = edited ? `Đã sửa, chưa Update. Giá trị cũ: ${str(r[EDIT_FIELD[j]]) || "(trống)"}` : str(v);
      });
      let status = has(PARSE_VN, r.Status) ? PARSE_VN[r.Status] : "—";
      if (r.IsSpecial) status = "Rule đặc thù";
      const c = cells[7];
      c.textContent = status;
      c.title = status;
      c.style.background = !r.IsSpecial && has(PARSE_BG, r.Status) ? PARSE_BG[r.Status] : "";
    }

    // ---------------------------------------------------------- sửa tay
    _openEditor(i, col) {
      const field = EDIT_FIELD[col];
      const r = this.rows[this.vt.keyAt(i)];
      if (!field || !r) return;
      this._closeEditor(true);
      this.vt.scrollTo(i);
      const rowEl = this.vt.rowEl(i);
      if (!rowEl) return;
      const cell = rowEl._cells[col];
      const inp = el("input", { type: "text", class: "vt-editor" });
      inp.value = str(this._value(r, field));
      let done = false;
      const commit = (apply) => {
        if (done) return;
        done = true;
        this.editor = null;
        inp.remove();
        if (apply) this._setPending(r, field, inp.value);
        this.vt.refresh();
      };
      inp.addEventListener("keydown", (ev) => {
        ev.stopPropagation();
        if (ev.key === "Escape") { ev.preventDefault(); commit(false); this.vt.focus(); }
        else if (ev.key === "Enter") { ev.preventDefault(); commit(true); this.vt.focus(); }
      });
      inp.addEventListener("blur", () => commit(true));
      inp.addEventListener("mousedown", (ev) => ev.stopPropagation());
      inp.addEventListener("dblclick", (ev) => ev.stopPropagation());
      cell.appendChild(inp);
      this.editor = { commit };
      inp.focus();
      inp.select();
    }
    _closeEditor(apply) { if (this.editor) this.editor.commit(apply); }

    _setPending(r, field, raw) {
      const code = r.ProductCode;
      const p = Object.assign({}, this.pending.get(code) || {});
      // so với giá trị gốc sau khi làm sạch khoảng trắng: sửa về như cũ = không sửa
      const v = TX.master_importer.clean(raw);
      if ((r[field] ?? null) === v) delete p[field]; else p[field] = v === null ? "" : v;
      if (Object.keys(p).length) this.pending.set(code, p); else this.pending.delete(code);
      this._syncEditBar();
    }
    _syncEditBar() {
      const n = [...this.pending.values()].reduce((a, p) => a + Object.keys(p).length, 0);
      this.editBar.hidden = n === 0;
      this.lbEdit.textContent = n ? `Đã sửa ${n} ô ở ${this.pending.size} sản phẩm — chưa lưu. ` +
        "Bấm Update để lưu và bóc tách lại." : "";
    }
    _cancelEdits() {
      this._closeEditor(false);
      this.pending.clear();
      this._syncEditBar();
      this.vt.refresh();
    }
    async _update() {
      this._closeEditor(true);
      if (!this.pending.size) return;
      const changes = [...this.pending].map(([code, p]) => Object.assign({ ProductCode: code }, p));
      const b = D.busy("Đang cập nhật và bóc tách lại master…");
      let res;
      try {
        await new Promise((ok) => setTimeout(ok, 0));
        res = await TX.app.updateProducts(changes);
      } catch (e) {
        b.close();
        return D.error("Cập nhật thất bại", D.errText(e) + "\n\nCác ô đã sửa vẫn được giữ để bạn chỉnh lại.");
      }
      b.close();
      this.pending.clear();
      this._syncEditBar();
      this.refresh();
      const lines = res.edits.map((e) => `${e.ProductCode} · ${FIELD_LABEL[e.field]}: ${str(e.before) || "(trống)"} → ${str(e.after) || "(trống)"}`);
      if (this.log) { this.log.hidden = false; this.log.textContent = `Đã cập nhật ${res.updated} sản phẩm:\n` + lines.join("\n"); }
      D.toast(`Đã cập nhật ${res.updated} sản phẩm. Chạy lại "Xử lý" ở tab Đối chiếu để áp dụng cho kết quả.`, "ok");
    }

    debugApi() {
      return {
        loadMaster: (name, ab) => this._load(ab, name),
        importMaster: (skipConfirm) => this._import(skipConfirm),
        setSearch: (ai, st, code) => { this.edAi.value = ai || ""; this.edSt.value = st || ""; this.edCode.value = code || ""; this.search(); },
        editCell: (i, col, value) => {           // giả lập: bấm đúp ô -> gõ -> Enter
          this.vt.select(i);
          this._openEditor(i, col);
          if (!this.editor) return false;
          const inp = this.vt.rowEl(i)._cells[col].querySelector("input");
          inp.value = value;
          inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
          return true;
        },
        editorOpenAt: (i, col) => { this._openEditor(i, col); const ok = !!this.editor; this._closeEditor(false); return ok; },
        editBarShown: () => !this.editBar.hidden,
        update: () => this._update(),
        rowAt: (i) => this.rows[this.vt.keyAt(i)],
        headers: () => COLS.map((c) => c[0]),
        masterState: () => ({ stat: this.lbStat.textContent, health: this.lbHealth.textContent,
          count: this.lbCount.textContent, log: this.log.textContent, rows: this.rows.length }),
      };
    }
  }

  UI.MasterTab = MasterTab;
})(globalThis.TX);
