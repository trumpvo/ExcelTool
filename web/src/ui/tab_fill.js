/* Tab "Điền mẫu" — nạp Word mẫu + PDF + Excel, 5 bước có cổng duyệt, xuất .docx.
 * Spec: web/SPEC_DIEN_MAU.md (§1 luồng, §4.0 cổng định dạng, §6.5 quét, §10.1 giao diện). Task: specs/001-dien-mau/.
 * Bước 1 nạp file + cổng định dạng; 2 dữ liệu (nhập tay, AI tắt); 3 duyệt chỗ điền; 4 duyệt bản đã điền; 5 checklist + xuất.
 * Logic nằm ở TX.fill (app) / TX.fill_check, TX.docx_xml (core); file này chỉ dựng giao diện.
 */
(function (TX) {
  "use strict";
  const UI = TX.ui;
  const D = UI.dom;
  const { el } = D;

  const STEPS = [
    { id: "load", label: "Nạp file", hint: "Chọn file Word mẫu (.docx) và các file PDF nguồn. File Excel danh sách (nếu có) chọn ở bước 2." },
    { id: "data", label: "Dữ liệu", hint: "Duyệt giá trị đọc từ PDF, nhập các trường còn thiếu, duyệt danh sách từ Excel." },
    { id: "review", label: "Duyệt bản điền", hint: "Code đã điền theo chỗ AI / mẫu đã nhớ đánh dấu. Xem bản đã điền, đánh dấu Đúng từng chỗ; xử lý các chỗ đỏ (chọn trường hoặc Bỏ)." },
    { id: "export", label: "Kiểm & xuất", hint: "Chạy checklist, chọn chế độ ghi, xuất .docx + log." },
  ];
  // bước giao diện <-> trạng thái phiên (TX.fill.STATES). "Duyệt bản điền" gộp S2 (chốt chỗ điền) + S3 (duyệt) — chốt 2026-12-14
  const STEP_OF = { S0: 0, S1: 1, S2: 2, S3: 2, S4: 3, S5: 3, S6: 3 };
  const STEP_BASE = ["S0", "S1", "S2", "S4"];
  const LEVEL = {
    ok: { icon: "check", text: "Đạt", cls: "lv-ok" },
    warn: { icon: "info", text: "Cảnh báo", cls: "lv-warn" },
    error: { icon: "x", text: "Lỗi", cls: "lv-err" },
    info: { icon: "info", text: "Thông tin", cls: "lv-info" },
  };
  const CONF_VI = { high: "chắc", medium: "vừa", low: "không chắc" };
  /** Spot do máy đề xuất có màu riêng (AI hoặc nhớ mẫu); spot quét luôn đỏ khi chờ. */
  const _auto = (s) => s.origin === "ai" || s.origin === "memory";
  const FLAG_VI = { not_found: "không định vị được", ambiguous: "nhiều chỗ khớp", overlap: "chồng chỗ khác", unknown_field: "trường lạ",
    in_textbox: "text box", type_mismatch: "kiểu lạ so với nhãn", loose: "khớp nới" };
  const REASON_VI = {
    total_cell: "ô tổng cộng dưới bảng lặp",
    paren: "(...)", guide: "chữ hướng dẫn [ … ]", dots: "dấu chấm / gạch dưới", blank_u: "gạch chân trống",
    spaces: "khoảng trắng dài", empty_label: "nhãn trống", empty_cell: "ô trống cạnh nhãn", highlight: "chữ tô nền",
  };
  const HL = { yellow: "#fff176", green: "#b9f6ca", cyan: "#b2ebf2", magenta: "#f8bbd0", blue: "#bbdefb", red: "#ffcdd2",
    lightGray: "#e0e0e0", darkYellow: "#e6d36a", darkGreen: "#a5d6a7", darkCyan: "#80deea", darkMagenta: "#ce93d8",
    darkBlue: "#90caf9", darkRed: "#ef9a9a", darkGray: "#bdbdbd", black: "#9e9e9e" };
  const ACCEPT_WORD = ".doc,.docx,.docm,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const SRC_GROUPS = [["pdf", "Từ PDF"], ["saved", "Cố định (Cấu hình › Điền mẫu)"], ["user", "Nhập tay"],
    ["excel", "Danh sách (Excel)"]];
  const PART_VI = { full: "đầy đủ", d: "ngày", m: "tháng", y: "năm", text: "ngày … tháng … năm …", num: "số", words: "bằng chữ",
    upper: "CHỮ HOA" };
  const ACTION_VI = { replace: "Thay chữ này", insert_after: "Chèn vào đây", delete: "Xoá chữ này" };
  const HOLDER = { date: "dd/mm/yyyy", money: "vd 1.500.000", mst: "10 hoặc 13 số", number: "số", phone: "số điện thoại",
    email: "email", cccd: "12 số" };
  const _empty = (v) => v === null || v === undefined || String(v).trim() === "";
  function _fmt(f, v, part = "full") {
    if (_empty(v)) return "";
    try { return TX.fill_fields.format(f.type === "list" ? "text" : f.type, v, part); } catch (e) { return String(v); }
  }
  const CHECK_VI = { filename_match: "Khác số trong tên file", date_future: "Ngày lạ", format: "Định dạng", ben_b_match: "Khác tên Bên B" };
  function _chip(text, cls, icon) { return el("span", { class: "chip-st " + cls }, icon ? D.icon(icon) : null, text); }
  /** Khoá sắp xếp theo thứ tự trong văn bản: header, thân, footer; số đoạn; offset. */
  function _docKey(s) {
    const m = /^¶([hf]?)(\d+)$/.exec(s.para || "") || [0, "", 0];
    return [{ h: 0, "": 1, f: 2 }[m[1]], +m[2], s.start];
  }
  const _byDoc = (a, b) => { const x = _docKey(a), y = _docKey(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
  /** Vùng chữ đang bôi trong bản xem trước -> { para, start, end } (cùng 1 đoạn) hoặc null. */
  function _selection(root) {
    const sel = window.getSelection && window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const pos = (node, off) => {
      if (!node) return null;
      const elx = node.nodeType === 3 ? node.parentElement : node;
      const span = elx && elx.closest("[data-off]"), p = elx && elx.closest("[data-para]");
      if (!span || !p || !root.contains(p)) return null;
      return { para: p.dataset.para, off: Math.min(+p.dataset.len || 0, +span.dataset.off + (node.nodeType === 3 ? off : 0)) };
    };
    const a = pos(sel.anchorNode, sel.anchorOffset), b = pos(sel.focusNode, sel.focusOffset);
    if (!a || !b || a.para !== b.para) return null;
    return { para: a.para, start: Math.min(a.off, b.off), end: Math.max(a.off, b.off) };
  }

  async function _bytesOf(src) {
    if (src && typeof src.arrayBuffer === "function") return new Uint8Array(await src.arrayBuffer());
    if (src instanceof ArrayBuffer) return new Uint8Array(src);
    return src;
  }
  const _mb = (n) => `${(n / 1048576).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} MB`;

  // ------------------------------------------------------------------ bản xem trước Word (dùng lại ở bước 3, 4)
  function _spotTitle(s) {
    const why = (s.reasons || []).map((r) => REASON_VI[r] || r).join(", ");
    return s.origin === "scan" ? `Có thể cần điền (${why})` : `${s.field || "?"} — ${why}`;
  }
  function renderPara(p, pid, spots) {
    const cls = ["docv-p"];
    if (p.level) cls.push("docv-h" + Math.min(p.level, 3));
    if (p.inTextbox) cls.push("docv-txbx");
    const e = el("p", { class: cls.join(" "), dataset: { para: pid, len: String(p.text.length) } });
    const ranged = spots.filter((s) => s.end > s.start);
    const inserts = spots.filter((s) => s.end === s.start);
    const spotAt = (k) => ranged.find((s) => k >= s.start && k < s.end) || null;
    const insertAt = (pos) => {
      for (const s of inserts) if (s.start === pos) {
        e.append(el("span", { class: `docv-ins spot spot-${s.color}`, title: _spotTitle(s), dataset: { spot: s.id }, text: "▮" }));
      }
    };
    const t = p.text;
    let mark = null, markSpot = null;      // 1 spot = 1 khung <mark> bao các run bên trong
    for (let k = 0; k < t.length;) {
      insertAt(k);
      const run = p.chars[k].run, sp = spotAt(k);
      let j = k + 1;
      while (j < t.length && p.chars[j].run === run && spotAt(j) === sp && !inserts.some((s) => s.start === j)) j++;
      const pr = (p.runs[run] && p.runs[run].props) || {};
      const c = [pr.b && "b", pr.i && "i", pr.u && "u", pr.strike && "s"].filter(Boolean).join(" ");
      const style = {};
      if (pr.hl && pr.hl !== "none") style.background = HL[pr.hl] || "#fff176";
      else if (pr.shd) style.background = "#" + pr.shd;
      if (pr.color) style.color = "#" + pr.color;
      if (sp !== markSpot) {
        mark = sp ? el("mark", { class: `spot spot-${sp.color}`, title: _spotTitle(sp), dataset: { spot: sp.id } }) : null;
        markSpot = sp;
        if (mark) e.append(mark);
      }
      (mark || e).append(el("span", { class: c || null, style, dataset: { off: String(k) } }, t.slice(k, j)));
      k = j;
    }
    insertAt(t.length);
    if (!e.firstChild) e.append(el("span", { dataset: { off: "0" } }, " "));    // đoạn rỗng: vẫn bấm chọn được
    return e;
  }
  function renderTable(m, t, id, bySpot) {
    const tb = m.tables[t - 1];
    const table = el("table", { class: "docv-tbl", dataset: { table: `T${t}` } });
    tb.rows.forEach((row) => {
      const tr = el("tr");
      for (const c of row.cells) {
        const td = el("td", { class: c.vMerge === "continue" ? "docv-vm" : null });
        if (c.span > 1) td.colSpan = c.span;
        for (const i of c.paras) td.append(renderPara(m.paragraphs[i], id(i), bySpot.get(id(i)) || []));
        tr.append(td);
      }
      table.append(tr);
    });
    return table;
  }
  /** renderDoc(doc, spots) -> phần tử xem trước: header, thân, footer; spot tô theo màu. */
  function renderDoc(doc, spots) {
    const bySpot = new Map();
    for (const s of spots || []) { if (!bySpot.has(s.para)) bySpot.set(s.para, []); bySpot.get(s.para).push(s); }
    const root = el("div", { class: "docv" });
    const order = [...doc.parts.filter((p) => p.kind === "header"), ...doc.parts.filter((p) => p.kind === "document"),
      ...doc.parts.filter((p) => p.kind === "footer")];
    for (const part of order) {
      const m = part.model;
      const id = (i) => `¶${part.prefix}${part.first + i}`;
      const box = part.kind === "document" ? el("div", { class: "docv-body" })
        : el("div", { class: "docv-hf" }, el("div", { class: "docv-hf-lbl", text: `${part.kind === "header" ? "Header" : "Footer"} (${part.name.replace("word/", "")})` }));
      const done = new Set();
      for (const p of m.paragraphs) {
        if (p.cell) {
          if (!done.has(p.cell.t)) { done.add(p.cell.t); box.append(renderTable(m, p.cell.t, id, bySpot)); }
          continue;
        }
        box.append(renderPara(p, id(p.i), bySpot.get(id(p.i)) || []));
      }
      root.append(box);
    }
    return root;
  }

  // ------------------------------------------------------------------ tab
  class FillTab {
    constructor(root) {
      this.root = root;
      this.step = 0;
      this.fs = TX.fill.fieldsets()[0] || null;
      this.session = TX.fill.newSession(this.fs && this.fs.id);
      this.readsOpen = null;
      this.doc = null;            // TX.docx.open(...)
      this.docSrc = null;         // { name, sha256 } của .doc gốc (nếu mẫu ban đầu là .doc)
      this.docText = null;        // TX.cfb_doc.doc_text(...)
      this.waitDocx = false;      // đã chọn .doc, đang chờ user chọn .docx đã lưu
      this.gateRes = null;
      this.scan = null;           // TX.fill_spots.scan(...)
      this.pdfFiles = new Map();  // sha256 -> File/bytes (không lưu vào phiên)
      this.excel = null;          // { name, size, file?, bytes?, sha256? }
      this.wb = null;             // { sha256, wb, grids: { sheet: {grid, merges} } }
      this.prev = null;           // phiên trước chưa khôi phục được (thiếu bytes)
      this._build();
      this._render();
      this._restore();
    }

    _build() {
      const r = this.root;
      r.classList.add("tab-fill");
      this.stepBar = el("ol", { class: "fill-steps" });
      this.stepBtns = STEPS.map((s, i) => {
        const b = el("button", { type: "button", class: "fill-step", dataset: { step: String(i) } },
          el("span", { class: "fill-step-no", text: String(i + 1) }), el("span", { class: "fill-step-lbl", text: s.label }));
        b.addEventListener("click", () => this.go(i));
        this.stepBar.appendChild(el("li", null, b));
        return b;
      });
      this.title = el("div", { class: "card-head" }, D.icon("pen", "head-ico"), el("span"));
      this.hint = el("div", { class: "muted fill-hint" });
      this.body = el("div", { class: "fill-body" });
      this.btnBack = D.button("Quay lại", () => this.go(this.step - 1));
      this.btnNext = D.button("Tiếp", () => this.next(), "primary");
      this.btnRedo = D.button("Làm lại bước này", () => this._redo(), "danger");
      this.lbGate = el("span", { class: "muted fill-gate" });
      this.btnReset = D.iconButton("refresh", "Phiên mới", () => this._newSession(), "soft fill-reset");
      this.btnReset.title = "Bỏ phiên đang làm, bắt đầu lại từ bước 1";
      r.append(
        el("div", { class: "card fill-top" }, this.stepBar),
        el("div", { class: "card fill-main" },
          // đầu khung: tiêu đề + gợi ý (2/3) | trạng thái bước + Tiếp (1/3)
          el("div", { class: "fill-head" }, el("div", { class: "fill-head-l" }, this.title, this.hint),
            el("div", { class: "fill-head-r" }, this.lbGate, this.btnNext)),
          this.body,
          el("div", { class: "fill-foot" }, this.btnBack, this.btnRedo, this.btnReset)));
    }

    /** Bước giao diện ứng với trạng thái phiên hiện tại. */
    _stateIdx() { return STEP_OF[this.session.state] != null ? STEP_OF[this.session.state] : 0; }

    _gate() {
      const si = this._stateIdx();
      if (this.step < si) return { ok: true };
      if (this.step > si) return { ok: false, why: "Chưa xong bước trước." };
      if (STEPS[this.step].id === "review") return TX.fill.reviewGate(this.session, this.fs);
      return TX.fill.can_advance(this.session, this.fs);
    }

    /** Bước đang xem đã qua (chỉ xem; sửa thì "Làm lại bước này"). Bước 5 luôn sửa được (xuất lại). */
    _ro() { return this.step < this._stateIdx() && this.step < STEPS.length - 1; }

    /** Chạy 1 thay đổi đồng bộ lên phiên rồi lưu + vẽ lại; lỗi -> hộp thoại. */
    _act(fn) {
      try { fn(); } catch (e) { D.error("Không thực hiện được", D.errText(e)); }
      this._save();
      this._render();
    }

    async _redo() {
      if (!this._ro()) return;
      if (this.step === 0) {
        if (!(await this._confirmReset())) return;
        this.session.template = Object.assign({}, this.session.template || {}, { confirmed: false });
        await this._save();
        this._render();
        return;
      }
      const to = STEP_BASE[this.step];
      const loss = TX.fill.back_loss(this.session, to);
      const ok = await D.confirm("Làm lại bước này?", `Quay về bước ${this.step + 1}` + (loss.length ? ` sẽ xoá: ${loss.join(", ")}.` : "."));
      if (!ok) return;
      TX.fill.back(this.session, to);
      this.lastCheck = null;
      this._enter();
      await this._save();
      this._render();
    }

    /** Chuẩn bị khi vào trạng thái mới (đổ giá trị cố định, lấy chỗ quét). */
    _enter() {
      const s = this.session;
      if (s.state === "S1") TX.fill.prefill(s, this.fs);
      if (s.state === "S2" && this.scan && TX.fill.startSpots(s, this.scan, this.fs, this.doc)) this._recalling = this._autoSpots();
    }

    /** Vào bước Duyệt bản điền lần đầu: mẫu đã nhớ -> điền theo lần trước; không thì mở xem trước gửi AI (nếu AI bật). */
    async _autoSpots() {
      const r = await this._recall();
      if (r && r.hit) return;
      if (this._aiReady().ok && STEPS[this.step] && STEPS[this.step].id === "review") await this._locateDialog();
    }

    /** Mẫu đã nhớ (cùng vân tay + bộ trường) -> nạp chỗ điền, tự nhận chỗ chắc, không gọi AI (§6.7). */
    async _recall() {
      try {
        const r = await TX.fill.recall(this.session, this.fs, this.doc);
        if (r.hit) {
          const n = TX.fill.autoAccept(this.session, this.fs);
          D.toast(`Mẫu đã gặp (${r.name}): đã điền ${n}/${r.added} chỗ theo lần trước — duyệt bản điền.`);
          await this._save();
          this._render();
        } else if (r.stale) D.toast("Mẫu đã gặp nhưng bộ trường đã đổi — không dùng lại cách điền cũ.");
        return r;
      } catch (e) { console.warn("Không nạp được mẫu đã nhớ", e); return null; }
    }

    _render() {
      const s = STEPS[this.step];
      const reached = Math.min(this._stateIdx(), STEPS.length - 1);
      this.stepBtns.forEach((b, i) => {
        b.classList.toggle("active", i === this.step);
        b.classList.toggle("done", i < this._stateIdx());
        b.disabled = i > reached;
        b.setAttribute("aria-current", i === this.step ? "step" : "false");
      });
      this.title.lastChild.textContent = `Bước ${this.step + 1} — ${s.label}`;
      this.hint.textContent = s.hint;
      const keep = {};                                    // giữ vị trí cuộn khi vẽ lại cùng bước
      if (this._lastStep === this.step) {
        keep.body = this.body.scrollTop;
        for (const n of this.body.querySelectorAll("[data-keep]")) keep[n.dataset.keep] = n.scrollTop;
      }
      this._lastStep = this.step;
      D.clear(this.body);
      this.body.classList.toggle("split", s.id === "review");
      if (s.id === "load") this._renderLoad();
      else if (!this.doc) this.body.appendChild(el("div", { class: "fill-empty muted", text: "Chọn lại file Word mẫu ở bước 1 để tiếp tục." }));
      else if (s.id === "data") this._renderData();
      else if (s.id === "review") this._renderReview();
      else if (s.id === "export") this._renderExport();
      this.body.scrollTop = keep.body || 0;
      for (const n of this.body.querySelectorAll("[data-keep]")) if (keep[n.dataset.keep]) n.scrollTop = keep[n.dataset.keep];
      const g = this._gate();
      this.btnBack.disabled = this.step === 0;
      this.btnNext.disabled = !g.ok || this.step === STEPS.length - 1;
      this.btnNext.hidden = this.step === STEPS.length - 1;
      this.btnRedo.hidden = !this._ro();
      const S0 = this.session;
      this.btnReset.hidden = !(S0.template || S0.pdfs.length || Object.keys(S0.values).length || S0.spots.length);
      this.lbGate.textContent = this._ro() ? "Bước đã xong — chỉ xem." : g.ok ? "" : g.why;
      UI.bus.emit("fill-changed");
    }

    go(i) {
      if (i < 0 || i >= STEPS.length || i > Math.min(this._stateIdx(), STEPS.length - 1)) return;
      this.step = i;
      this._render();
    }

    async next() {
      if (!this._gate().ok || this.step >= STEPS.length - 1) return;
      if (this.step === this._stateIdx()) {
        if (STEPS[this.step].id === "review") TX.fill.finishReview(this.session, this.fs);
        else TX.fill.advance(this.session, this.fs);
        this._enter();
        await this._save();
      }
      this.go(this.step + 1);
    }

    async _save() {
      const excel = this.excel && this.excel.bytes ? { [this.excel.sha256]: this.excel.bytes } : {};
      try { await TX.fill.saveSession(this.session, { word: this.doc ? this.doc.bytes : null, excel }); }
      catch (e) { console.warn("Không lưu được phiên điền mẫu", e); }
    }

    async _restore() {
      if (!TX.fill.settings().restore_session) { await TX.fill.clearSession(); return; }   // mỗi lần mở như mới
      const r = TX.fill.loadSession();
      if (!r || !r.session.template) return;
      if (!r.blobs.word) { this.prev = r.session; this._render(); return; }
      try {
        const doc = await TX.docx.open(r.blobs.word, r.session.template.name);
        if (doc.sha256 !== r.session.template.sha256) throw new Error("sha256 khác");
        this.session = r.session;
        const [sha, bytes] = Object.entries(r.blobs.excel || {})[0] || [];
        const l = this.session.lists.find((x) => x.excel && x.excel.sha256 === sha);
        if (bytes) this.excel = { name: l ? l.excel.name : "danh_sach.xlsx", size: bytes.length, bytes, sha256: sha };
        this.fs = TX.fill.fieldset(this.session.fieldset_id) || this.fs;
        this._setDoc(doc);
        this._enter();
        this.gateRes = { ok: true, items: this.session.template.gate_items || [] };
        this.step = Math.min(this._stateIdx(), STEPS.length - 1);
        this._render();
        D.toast(`Đã mở lại phiên đang làm: ${this.session.template.name}`);
      } catch (e) { this.prev = r.session; this._render(); }
    }

    _setDoc(doc) {
      this.doc = doc;
      this.scan = TX.fill_spots.scan(doc.parts);
      this.lastCheck = null;
    }

    /** Đổi file khi đã qua bước 1 -> hỏi, quay về S0 (xoá kết quả sau). */
    async _confirmReset() {
      if (this._stateIdx() === 0 && !(this.session.template && this.session.template.confirmed)) return true;
      const loss = TX.fill.back_loss(this.session, "S0");
      const ok = await D.confirm("Đổi file Word mẫu?",
        "Đổi file sẽ làm lại từ bước 1" + (loss.length ? ` và xoá: ${loss.join(", ")}.` : "."));
      if (!ok) return false;
      if (this._stateIdx() > 0) TX.fill.back(this.session, "S0");
      this.session.template = null;
      this.step = 0;
      return true;
    }

    // ---------------------------------------------------------------- bước 1: nạp file
    async _pickWord() {
      const f = await D.pickFile(ACCEPT_WORD);
      if (f) await D.guard(null, "Không mở được file Word", () => this._loadWord(f, f.name));
    }

    async _loadWord(src, name) {
      const bytes = await _bytesOf(src);
      const kind = TX.docx.sniff(bytes);
      if (kind === "rtf") throw new Error("File RTF không được hỗ trợ. Mở bằng Word → Save As → Word Document (.docx).");
      if (kind === "unknown") throw new Error("Đây không phải file Word.");
      if (!(await this._confirmReset())) return;
      const lim = TX.fill.check_limits({ pdfs: 0, wordBytes: bytes.length, excelBytes: 0, rows: 0 });
      if (lim.length) throw new Error(lim.join(" "));
      if (kind === "cfb") {
        const t = TX.cfb_doc.doc_text(bytes);
        if (t.encrypted) throw new Error("File .doc có mật khẩu. Mở khoá trong Word rồi lưu lại dạng .docx.");
        this.docText = t;
        this.docSrc = { name, sha256: await TX.docx.sha256(bytes) };
        this.waitDocx = true;
        this.doc = null; this.scan = null; this.gateRes = null;
        this._render();
        return;
      }
      const doc = await TX.docx.open(bytes, name);
      if (!this.waitDocx) { this.docText = null; this.docSrc = null; }   // chọn thẳng .docx: không so với .doc cũ
      this.gateRes = await TX.docx.gate(doc, this.docText);
      this._setDoc(doc);
      this.waitDocx = false;
      if (this.prev && this.prev.template && this.prev.template.sha256 === doc.sha256) {
        this.session = this.prev;                     // phiên trước thiếu bytes: chọn lại đúng file -> tiếp tục
        this.fs = TX.fill.fieldset(this.session.fieldset_id) || this.fs;
        this._enter();
        this.step = Math.min(this._stateIdx(), STEPS.length - 1);
        D.toast("Đã nối lại phiên trước với file này.");
      } else {
        this.session.template = { name, sha256: doc.sha256, size: doc.size, application: doc.application, confirmed: false,
          gate_items: this.gateRes.items.map((i) => ({ id: i.id, level: i.level, msg: i.msg })), doc: this.docSrc };
      }
      this.prev = null;
      this._render();
    }

    async _confirmWord() {
      const t = this.session.template;
      if (!t || !this.gateRes || !this.gateRes.ok) return;
      t.confirmed = true;
      t.confirmed_at = new Date().toISOString();
      this.session.decisions.push({ at: t.confirmed_at, what: "template.confirm", ref: t.sha256, from: null, to: t.name });
      await this._save();
      this._render();
    }

    async _addPdf() {
      const f = await D.pickFile(".pdf,application/pdf");
      if (!f) return;
      await D.guard(null, "Không mở được file PDF", () => this._loadPdf(f, f.name));
    }

    async _loadPdf(src, name) {
      const lim = TX.fill.check_limits({ pdfs: this.session.pdfs.length + 1, wordBytes: 0, excelBytes: 0, rows: 0 });
      if (lim.length) throw new Error(lim.join(" "));
      const bytes = await _bytesOf(src);
      const b = D.busy(`Đang mở ${name}…`);
      let info;
      try { info = await TX.fill.pdf_info(bytes, name); } finally { b.close(); }
      if (this.session.pdfs.some((p) => p.sha256 === info.sha256)) { D.toast("File PDF này đã có trong danh sách."); return; }
      const profile = TX.fill.guess_profile(name, this.fs);
      const rec = { name: info.name, size: info.size, sha256: info.sha256, pages: info.pages, profile: null };
      this.session.pdfs.push(rec);
      this.pdfFiles.set(info.sha256, src);
      if (profile) await this._setProfile(rec, profile, true);
      await this._save();
      this._render();
    }

    async _setProfile(rec, profile, auto) {
      const other = profile && this.session.pdfs.find((p) => p !== rec && p.profile === profile);
      if (other) {
        const label = (this.fs.profiles.find((p) => p.id === profile) || {}).label || profile;
        const ok = await D.confirm("Thay file cho hồ sơ này?",
          `"${label}" đang dùng file ${other.name}. Mỗi hồ sơ chỉ một PDF — bỏ file cũ và dùng ${rec.name}?`);
        if (!ok) { if (auto) rec.profile = null; this._render(); return; }
        this.session.pdfs = this.session.pdfs.filter((p) => p !== other);
        this.pdfFiles.delete(other.sha256);
      }
      rec.profile = profile || null;
    }

    _removePdf(rec) {
      this.session.pdfs = this.session.pdfs.filter((p) => p !== rec);
      this.pdfFiles.delete(rec.sha256);
      this._save();
      this._render();
    }

    async _pickExcel() {
      const f = await D.pickFile(".xlsx,.xlsm,.xls");
      if (!f) return;
      const lim = TX.fill.check_limits({ pdfs: 0, wordBytes: 0, excelBytes: f.size, rows: 0 });
      if (lim.length) { await D.error("File Excel", lim.join(" ")); return; }
      await this._setExcel({ name: f.name, size: f.size, bytes: new Uint8Array(await f.arrayBuffer()) });
    }

    async _setExcel(x) {
      x.sha256 = await TX.docx.sha256(x.bytes);
      this.excel = x;
      this.wb = null;
      await this._save();
      this._render();
    }

    /** Mở workbook (1 lần) + lưới của sheet. -> { wb, gm } | null */
    _grid(sheet) {
      if (!this.excel || !this.excel.bytes) return null;
      if (!this.wb || this.wb.sha256 !== this.excel.sha256) {
        this.wb = { sha256: this.excel.sha256, wb: TX.excel_reader.open_workbook(this.excel.bytes, this.excel.name), grids: {} };
      }
      const wb = this.wb.wb;
      const sh = wb.sheets.includes(sheet) ? sheet : wb.sheets[0];
      if (!this.wb.grids[sh]) this.wb.grids[sh] = TX.fill.sheetGrid(wb, sh);
      return { wb, sheet: sh, gm: this.wb.grids[sh] };
    }

    _renderWordCard() {
      const t = this.session.template;
      const name = el("input", { type: "text", class: "grow file-name", readonly: "readonly",
        placeholder: "Chưa chọn file Word mẫu…", value: (this.doc && this.doc.name) || (this.waitDocx && this.docSrc.name) || "" });
      const card = el("div", { class: "card fill-card fill-word" },
        el("div", { class: "setup-file-top" }, el("div", { class: "card-head" }, D.icon("file", "head-ico"), el("span", { text: "File Word mẫu" })),
          el("div", { class: "file-field grow" }, D.icon("file", "file-ico"), name),
          D.iconButton("folder", "Chọn file Word…", () => this._pickWord(), "soft")));
      if (this.prev && !this.doc) {
        card.append(el("div", { class: "fill-note" }, D.icon("info"),
          `Phiên trước đang làm với "${this.prev.template.name}" (bước ${Math.min(TX.fill.STATES.indexOf(this.prev.state), 4) + 1}). ` +
          "Chọn lại đúng file đó để làm tiếp, hoặc chọn file khác để bắt đầu mới."));
      }
      if (this.waitDocx) {
        card.append(el("div", { class: "fill-guide" },
          el("b", { text: "Đây là file Word 97-2003 (.doc) — tool không mở trực tiếp được." }),
          el("ol", null,
            el("li", { text: `Mở "${this.docSrc.name}" bằng Microsoft Word.` }),
            el("li", { text: "File › Save As › chọn kiểu Word Document (.docx) › Save." }),
            el("li", { text: "Bấm nút dưới đây, chọn file .docx vừa lưu. Tool sẽ so với file .doc để kiểm đúng file." })),
          D.iconButton("folder", "Chọn file .docx đã lưu…", () => this._pickWord(), "primary")));
      }
      if (this.gateRes && this.doc) {
        const tbl = el("table", { class: "fill-gate-tbl" });
        // "Đạt" của đọc được / do Word lưu / font: không cần hiện (chỉ hiện khi có vấn đề)
        const QUIET = new Set(["readable", "word_app", "fonts"]);
        for (const it of this.gateRes.items) {
          if (it.level === "ok" && QUIET.has(it.id)) continue;
          const lv = LEVEL[it.level] || LEVEL.info;
          const msg = el("td", null, it.msg);
          const det = it.detail || {};
          if ((det.only_doc && det.only_doc.length) || (det.only_docx && det.only_docx.length)) {
            msg.append(el("details", null, el("summary", { text: "Xem các đoạn khác nhau" }),
              ...(det.only_doc || []).map((x) => el("div", { class: "diff-doc", text: "Chỉ có ở .doc: " + x })),
              ...(det.only_docx || []).map((x) => el("div", { class: "diff-docx", text: "Chỉ có ở .docx: " + x }))));
          }
          tbl.append(el("tr", { class: lv.cls }, el("td", { class: "lv" }, D.icon(lv.icon), lv.text), msg));
        }
        if (tbl.rows.length) card.append(tbl);
        if (t && t.confirmed) {
          card.append(el("div", { class: "fill-ok" }, D.icon("check"), "Đã xác nhận dùng file này."));
        } else {
          const b = D.button("Xác nhận dùng file này", () => this._confirmWord(), "primary");
          b.disabled = !this.gateRes.ok;
          card.append(el("div", { class: "fill-confirm" }, b,
            el("span", { class: "muted", text: !this.gateRes.ok ? "Có lỗi — chọn lại file đúng." : tbl.rows.length ? "Kiểm bảng trên rồi xác nhận." : "File đọc tốt — xác nhận để dùng." })));
        }
      }
      return card;
    }

    _renderPdfCard() {
      const card = el("div", { class: "card fill-card fill-pdfs" },
        el("div", { class: "setup-file-top" }, el("div", { class: "card-head" }, D.icon("pdf", "head-ico"), el("span", { text: "File PDF nguồn" })),
          el("span", { class: "grow" }), D.iconButton("folder", "Thêm PDF…", () => this._addPdf(), "soft")));
      if (!this.session.pdfs.length) card.append(el("div", { class: "muted fill-empty-sm", text: "Chưa có PDF. Mỗi loại giấy tờ (hồ sơ) một file." }));
      const profiles = (this.fs && this.fs.profiles) || [];
      for (const rec of this.session.pdfs) {
        const sel = D.select([["", "— chọn loại giấy tờ —"], ...profiles.map((p) => [p.id, p.label])], rec.profile || "");
        sel.addEventListener("change", async () => { await this._setProfile(rec, sel.value, false); await this._save(); this._render(); });
        const x = el("button", { type: "button", class: "file-clear", title: "Bỏ file này" }, D.icon("x"));
        x.addEventListener("click", () => this._removePdf(rec));
        card.append(el("div", { class: "fill-pdf-row" + (rec.profile ? "" : " no-profile") },
          D.icon("pdf", "file-ico"), el("span", { class: "grow fill-pdf-name", text: rec.name, title: rec.name }),
          el("span", { class: "muted", text: `${rec.pages} trang` }), sel, x));
      }
      return card;
    }

    _renderLoad() {
      // file Excel danh sách chọn ở bước 2
      this.body.append(el("div", { class: "fill-cards two" }, this._renderWordCard(), this._renderPdfCard()));
      if (!this.doc) return;
      const m = this.doc.parts[0].model;
      const hf = this.doc.parts.length - 1;
      const sp = this.scan.spots;
      const chip = (txt, cls) => el("span", { class: "pdf-chip " + (cls || ""), text: txt });
      this.body.append(el("div", { class: "fill-preview-head" },
        el("div", { class: "card-head" }, D.icon("search", "head-ico"), el("span", { text: "Xem trước file Word" })),
        chip(`${this.doc.paraCount} đoạn`), chip(`${m.tables.length} bảng`), hf ? chip(`${hf} header/footer`) : null,
        chip(`${sp.length} chỗ có thể cần điền`, "chip-red"),
        this.scan.rows.length ? chip(`${this.scan.rows.length} dòng mẫu bảng lặp`, "chip-red") : null,
        sp.some((s) => s.flags.includes("in_textbox")) ? chip("có chỗ trong text box (chưa hỗ trợ điền)", "chip-warn") : null,
        el("span", { class: "grow" }),
        el("span", { class: "muted fill-legend" }, el("span", { class: "spot spot-red", text: "đỏ" }), " = code tự quét thấy, xử lý ở bước Duyệt bản điền")),
      el("div", { class: "fill-preview" }, renderDoc(this.doc, sp)));
    }

    // ---------------------------------------------------------------- bước 2: dữ liệu
    _pdfFor(f) {
      if (f.source !== "pdf") return null;
      const pr = ((this.fs && this.fs.profiles) || []).filter((p) => p.keys && f.name in p.keys).map((p) => p.id);
      const rec = this.session.pdfs.find((p) => pr.includes(p.profile));
      return rec ? rec.name : null;
    }

    _openPdf(name) {
      const rec = this.session.pdfs.find((p) => p.name === name);
      const src = rec && this.pdfFiles.get(rec.sha256);
      if (!src) { D.toast("File PDF chưa nạp lại trong lần mở này — chọn lại ở bước 1 để xem."); return; }
      const url = URL.createObjectURL(src instanceof Blob ? src : new Blob([src], { type: "application/pdf" }));
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 120000);
    }

    // ---------------------------------------------------------------- bước 2: ảnh trang 1 + đọc bằng AI (spec §6.2, T050)
    _aiReady() {
      if (!TX.ai) return { ok: false, why: "Bản dựng không có AI." };
      const s = TX.ai.settings();
      if (!s.enabled) return { ok: false, why: "AI đang tắt (Cấu hình › AI)." };
      if (!TX.ai.order().length) return { ok: false, why: "Chưa có API key (Cấu hình › AI)." };
      return { ok: true };
    }
    _profileOf(rec) { return ((this.fs && this.fs.profiles) || []).find((p) => p.id === rec.profile) || null; }

    async _pdfDoc(rec) {
      this.pdfDocs = this.pdfDocs || new Map();
      if (this.pdfDocs.has(rec.sha256)) return this.pdfDocs.get(rec.sha256);
      const src = this.pdfFiles.get(rec.sha256);
      if (!src) return null;
      const d = await TX.pdf.open_light(await _bytesOf(src), rec.name);
      this.pdfDocs.set(rec.sha256, d);
      return d;
    }

    /** Chụp vùng trang 1 theo hồ sơ (hoặc region user kéo, raw) -> ghi rec.capture {region, px, image, raw}. */
    async _capture(rec, region, raw) {
      const prof = this._profileOf(rec);
      const d = await this._pdfDoc(rec);
      if (!d || !prof) return null;
      const c = await TX.pdf.capture_page1(d, { region: region || prof.region, raw: !!raw });
      rec.capture = { region: c.region, px: [c.w, c.h], image: c.base64, bytes: c.bytes, tokens: c.tokens, empty: c.empty, raw: !!raw,
        src_region: region || prof.region };
      return rec.capture;
    }

    /** Vào bước 2: tự chụp các PDF có hồ sơ mà chưa có ảnh (hoặc hồ sơ đổi). Chạy nền, xong vẽ lại. */
    _autoCapture() {
      if (this._capturing) return;
      const todo = this.session.pdfs.filter((r) => r.profile && this.pdfFiles.has(r.sha256) &&
        (!r.capture || (r.capture.profile && r.capture.profile !== r.profile) || (!r.capture.image && !r.capture.error)));
      if (!todo.length) return;
      this._capturing = true;
      (async () => {
        for (const r of todo) {
          try { const c = await this._capture(r); if (c) c.profile = r.profile; } catch (e) { r.capture = { error: D.errText(e), profile: r.profile }; }
        }
      })().finally(async () => { this._capturing = false; await this._save(); if (this._stateIdx() === 1) this._render(); });
    }

    _imgOf(cap) { return cap && cap.image ? el("img", { class: "fill-cap-img", attrs: { src: "data:image/jpeg;base64," + cap.image, alt: "Ảnh vùng đầu trang 1" } }) : null; }

    _renderPdfReads(ro) {
      const S = this.session, ai = this._aiReady();
      const recs = S.pdfs.filter((r) => r.profile);
      if (!recs.length) return null;
      // đọc xong hết -> mặc định thu gọn (chiếm chỗ); user bấm mở/thu thì giữ theo lựa chọn đó
      const nRead = recs.filter((r) => r.read && r.read.ok).length;
      const open = this.readsOpen != null ? this.readsOpen : nRead < recs.length;
      const tog = D.iconButton(open ? "chevronUp" : "chevron", open ? "Thu gọn" : "Mở ảnh", () => { this.readsOpen = !open; this._render(); }, "soft fv-mini");
      tog.classList.add("fill-reads-tog");
      const card = el("div", { class: "card fill-card fill-reads" + (open ? "" : " folded") },
        el("div", { class: "card-head" }, D.icon("pdf", "head-ico"), el("span", { text: "Ảnh trang 1 gửi AI" }),
          nRead ? _chip(`Đã đọc ${nRead}/${recs.length}`, nRead === recs.length ? "st-ok" : "st-warn", "check") : null,
          el("span", { class: "grow" }),
          ai.ok ? _chip(`AI: ${TX.ai.adapters[TX.ai.settings().provider].label}`, "st-ok", "shield") : _chip(ai.why, "st-muted", "shield"), tog));
      if (!open) return card;
      if (!ai.ok) card.append(el("div", { class: "muted small", text: "Giá trị trong PDF nhập tay ở bảng dưới (bấm tên PDF để mở xem). Bật AI ở Cấu hình › AI để đọc tự động." }));
      const grid = el("div", { class: "fill-reads-grid" });
      for (const rec of recs) {
        const prof = this._profileOf(rec), cap = rec.capture || {};
        const box = el("div", { class: "fill-read", dataset: { pdf: rec.name } });
        box.append(el("div", { class: "fill-read-h" }, el("b", { text: prof ? prof.label : rec.profile }),
          el("div", { class: "muted small fill-pdf-name", text: rec.name, title: rec.name })));
        if (cap.image) {
          const img = this._imgOf(cap);
          img.addEventListener("click", () => this._previewCapture(rec));
          box.append(img, el("div", { class: "muted small", text: `${cap.px[0]}×${cap.px[1]} px · ${Math.round((cap.bytes || 0) / 1024)} KB · ~${cap.tokens} token${cap.raw ? " · vùng tự kéo" : ""}` }));
        } else if (cap.error) box.append(el("div", { class: "fv-err", text: cap.error }));
        else if (!this.pdfFiles.has(rec.sha256)) box.append(el("div", { class: "muted small", text: "Chọn lại file PDF ở bước 1 để chụp ảnh." }));
        else box.append(el("div", { class: "muted small", text: "Đang chụp ảnh…" }));
        if (rec.read) {
          box.append(rec.read.ok ? el("div", { class: "ok-text small", text: `✓ Đã đọc bằng AI (${(rec.read.unsure || []).length ? "có chỗ AI không chắc" : "đủ"})` })
            : el("div", { class: "fv-err", text: rec.read.error || "Lỗi đọc." }));
        }
        if (!ro && this.pdfFiles.has(rec.sha256)) box.append(el("div", { class: "row" }, D.button("Sửa vùng cắt…", () => this._cropDialog(rec), "soft fv-mini")));
        grid.append(box);
      }
      card.append(grid);
      if (!ro && ai.ok) {
        // 1 lần gửi cho mọi ảnh (gom ảnh, AI trả kết quả theo từng ảnh)
        const done = recs.some((r) => r.read && r.read.ok);
        const all = D.button(`${done ? "Đọc lại" : "Đọc"} bằng AI${recs.length > 1 ? ` (${recs.length} ảnh, gửi 1 lần)` : ""}`, () => this._readAll(recs), "primary");
        const missing = recs.filter((r) => !r.capture || !r.capture.image);
        all.disabled = !!missing.length;
        all.title = missing.length ? `Chưa có ảnh: ${missing.map((r) => r.name).join(", ")}` : "";
        card.append(el("div", { class: "row" }, all));
      }
      return card;
    }

    /** Cảnh báo của 1 giá trị AI đọc: kiểm không đạt + lệch giữa các PDF. -> [{ kind, text }] */
    _aiWarns(v) {
      const out = (v.checks || []).filter((x) => !x.ok).map((c) => ({ kind: "check", text: `${CHECK_VI[c.id] || c.id}: ${c.msg || ""}` }));
      if ((v.reads || []).length > 1 && new Set(v.reads.map((x) => x.value)).size > 1) out.push({ kind: "mismatch", text: "Lệch giữa các PDF" });
      return out;
    }

    /** Modal nhỏ cho 1 giá trị AI đọc từ PDF: ảnh, độ chắc, viết tay, cảnh báo, lệch giữa PDF (chọn nhanh), sửa, xác nhận. */
    async _aiValueDialog(f) {
      const S = this.session, v = S.values[f.name];
      if (!v) return;
      const ro = this._ro();
      const conf = v.confidence === "high" ? "chắc" : v.confidence === "medium" ? "vừa" : "không chắc";
      const content = el("div", { class: "fill-dlg fv-dlg" });
      content.append(el("div", { class: "fv-ai" }, _chip(`AI · ${conf}`, v.confidence === "high" ? "st-ok" : v.confidence === "medium" ? "st-warn" : "st-err"),
        v.handwritten ? _chip("viết tay — đối chiếu ảnh", "st-warn") : null,
        _chip(v.status === "pending" ? "Chờ xác nhận" : v.status === "edited" ? "Đã sửa" : "Đã xác nhận", v.status === "pending" ? "st-warn" : "st-ok")));
      const rec = S.pdfs.find((p) => p.name === v.pdf);
      if (rec && rec.capture && rec.capture.image) {
        const img = this._imgOf(rec.capture);
        img.classList.add("fv-dlg-img");
        img.title = "Bấm để phóng to";
        img.addEventListener("click", () => this._previewCapture(rec));
        content.append(el("div", { class: "muted small", text: `Ảnh trang 1 — ${rec.name}` }), img);
      }
      const inp = D.valueInput(f.type, v.error ? v.raw : _fmt(f, v.value) || "", { class: "fv-input", placeholder: HOLDER[f.type] || "" });
      inp.disabled = ro;
      for (const c of (v.checks || []).filter((x) => !x.ok)) content.append(el("div", { class: "fv-warn", text: `${CHECK_VI[c.id] || c.id}: ${c.msg || ""}` }));
      if ((v.reads || []).length > 1 && new Set(v.reads.map((x) => x.value)).size > 1) {
        const box = el("div", { class: "fv-mis" }, el("div", { class: "fv-err", text: "Lệch giữa các PDF — chọn giá trị đúng:" }));
        for (const r of v.reads) {
          const pick = D.button("Dùng", () => { D.setInputValue(inp, _fmt(f, r.value) || r.value); inp.focus(); }, "soft fv-mini");
          pick.disabled = ro;
          box.append(el("div", { class: "fv-mis-row" }, el("span", { class: "grow" }, el("b", { text: _fmt(f, r.value) || r.value }), el("span", { class: "muted small", text: ` — ${r.pdf}` })), pick));
        }
        content.append(box);
      }
      content.append(el("label", { class: "small fv-dlg-lbl", text: `${f.label}${f.type === "date" ? " (dd/mm/yyyy)" : ""}` }), inp);
      const buttons = [{ label: "Đóng", value: false, cancel: true }];
      if (!ro) buttons.push({ label: "Lưu & xác nhận", value: true, default: true, kind: "primary" });
      if (!(await D.dialog({ title: f.label, content, buttons }))) return;
      this._act(() => {
        const cur = v.error ? v.raw : _fmt(f, v.value) || "";
        const nv = D.inputValue(inp);
        if (nv.trim() !== String(cur).trim()) {
          const r = TX.fill.setValue(S, this.fs, f.name, nv, { pdf: v.pdf });
          if (!r.ok) throw new Error(r.error);
        } else TX.fill.confirmValues(S, [f.name]);
      });
    }

    async _previewCapture(rec) {
      const cap = rec.capture || {};
      await D.dialog({ title: rec.name, content: el("div", { class: "fill-dlg fill-cap-dlg" }, this._imgOf(cap)) });
    }

    /** Hộp xem trước trước khi gửi (spec: luôn xem ảnh sẽ gửi): ảnh + ước chi phí. -> true = gửi */
    async _confirmSend(recs) {
      const st = TX.ai.settings(), model = st.models[st.provider] || TX.ai.adapters[st.provider].defaultModel;
      const e = TX.ai.estimate({ model, inputChars: 800 + 400 * recs.length, images: recs.map((r) => ({ w: r.capture.px[0], h: r.capture.px[1] })),
        outputTokens: 200 * recs.length });
      const usd = e.usd || 0, unknown = e.usd == null;
      const content = el("div", { class: "fill-dlg fill-cap-dlg" },
        el("div", { class: "muted small", text: `Gửi tới ${TX.ai.adapters[st.provider].label} (${model}): ${recs.length} ảnh trong 1 lần gửi, ảnh KHÔNG che, không gửi tên file. ` +
          (unknown ? "Chưa có giá model này — không ước được chi phí." : `Ước ≤ ${usd.toFixed(4)} USD.`) }),
        ...recs.map((r) => el("div", null, el("div", { class: "small", text: r.name }), this._imgOf(r.capture))));
      return D.dialog({ title: "Gửi ảnh cho AI đọc?", content, buttons: [{ label: "Huỷ", value: false, cancel: true }, { label: "Gửi", value: true, default: true, kind: "primary" }] });
    }

    async _readAll(recs) {
      if (!(await this._confirmSend(recs))) return;
      const msgs = [];
      const b = D.busy(`AI đang đọc ${recs.length} ảnh…`);
      try {
        const items = recs.map((rec) => ({ rec, image: { mime: "image/jpeg", base64: rec.capture.image, w: rec.capture.px[0], h: rec.capture.px[1], bytes: rec.capture.bytes } }));
        const rs = await TX.fill.readImages(this.session, this.fs, items);
        rs.forEach((r, k) => { if (!r.ok) msgs.push(`${recs[k].name}: ${r.error}`); });
      } catch (e) {
        msgs.push(D.errText(e));
      } finally { b.close(); }
      this.readsOpen = null;                           // đọc xong -> về mặc định (đủ thì thu gọn)
      await this._save();
      this._render();
      UI.bus.emit("fill-changed");
      if (msgs.length) await D.error("AI chưa đọc được", msgs.join("\n") + "\n\nCó thể sửa vùng cắt rồi đọc lại, hoặc nhập tay ở bảng.");
      else D.toast("AI đã đọc xong — xem các dòng có cảnh báo, rồi bấm “Xác nhận tất cả Từ PDF”.");
    }

    /** Kéo khung cắt trên ảnh trang 1. Nút: Huỷ / Dùng vùng này / Lưu vùng này cho hồ sơ. */
    async _cropDialog(rec) {
      const prof = this._profileOf(rec), d = await this._pdfDoc(rec);
      if (!prof || !d) { D.toast("Chọn lại file PDF ở bước 1."); return; }
      const page = await TX.pdf.capture_page1(d, { region: { x0: 0, x1: 1, y0: 0, y1: 1 }, raw: true, width: 560 });
      const R = Object.assign({}, (rec.capture && rec.capture.raw && rec.capture.src_region) || prof.region);
      const wrap = el("div", { class: "fill-crop", style: { width: page.w + "px", height: page.h + "px" } },
        el("img", { attrs: { src: "data:image/jpeg;base64," + page.base64, draggable: "false" } }));
      const box = el("div", { class: "fill-crop-box" }, ...["n", "s", "e", "w"].map((h) => el("div", { class: "fill-crop-h h-" + h, dataset: { h } })));
      wrap.append(box);
      const info = el("div", { class: "muted small" });
      const draw = () => {
        Object.assign(box.style, { left: R.x0 * page.w + "px", top: R.y0 * page.h + "px", width: (R.x1 - R.x0) * page.w + "px", height: (R.y1 - R.y0) * page.h + "px" });
        info.textContent = `Vùng: trên ${(R.y0 * 100).toFixed(1)}% – dưới ${(R.y1 * 100).toFixed(1)}% chiều cao trang. Kéo khung để di chuyển, kéo cạnh để đổi kích thước.`;
      };
      let drag = null;
      box.addEventListener("pointerdown", (ev) => {
        ev.preventDefault();
        drag = { h: ev.target.dataset.h || "move", x: ev.clientX, y: ev.clientY, r: Object.assign({}, R) };
        box.setPointerCapture(ev.pointerId);
      });
      box.addEventListener("pointermove", (ev) => {
        if (!drag) return;
        const dx = (ev.clientX - drag.x) / page.w, dy = (ev.clientY - drag.y) / page.h, r = drag.r, c = (v) => Math.min(1, Math.max(0, v));
        if (drag.h === "move") {
          const w = r.x1 - r.x0, h = r.y1 - r.y0;
          R.x0 = Math.min(1 - w, c(r.x0 + dx)); R.x1 = R.x0 + w; R.y0 = Math.min(1 - h, c(r.y0 + dy)); R.y1 = R.y0 + h;
        } else if (drag.h === "n") R.y0 = Math.min(R.y1 - 0.02, c(r.y0 + dy));
        else if (drag.h === "s") R.y1 = Math.max(R.y0 + 0.02, c(r.y1 + dy));
        else if (drag.h === "w") R.x0 = Math.min(R.x1 - 0.05, c(r.x0 + dx));
        else if (drag.h === "e") R.x1 = Math.max(R.x0 + 0.05, c(r.x1 + dx));
        draw();
      });
      box.addEventListener("pointerup", () => { drag = null; });
      draw();
      const v = await D.dialog({ title: `Vùng cắt — ${prof.label}`, content: el("div", { class: "fill-dlg fill-crop-dlg" }, info, wrap),
        buttons: [{ label: "Huỷ", value: null, cancel: true }, { label: "Lưu vùng này cho hồ sơ", value: "save" }, { label: "Dùng vùng này", value: "use", default: true, kind: "primary" }] });
      if (!v) return;
      await D.guard(null, "Không chụp được", async () => {
        if (v === "save") {
          this.fs = await TX.fill.saveProfileRegion(this.fs.id, prof.id, R);
          await this._capture(rec);                    // vùng hồ sơ mới -> chỉnh mép + cắt sát như mặc định
          D.toast("Đã lưu vùng cắt cho hồ sơ — lần sau tự dùng.");
        } else await this._capture(rec, R, true);
        rec.capture.profile = rec.profile;
        rec.read = null;
        await this._save();
        this._render();
      });
    }

    _valueRow(f, vals, ro) {
      const S = this.session, v = S.values[f.name];
      const sub = [f.name, f.description, f.fill === false ? "chỉ để kiểm chéo, không điền" : null].filter(Boolean).join(" · ");
      const name = el("td", { class: "fv-name" },
        el("div", { class: "fv-label" }, f.label, f.required && f.fill !== false ? el("span", { class: "req", text: " *" }) : null),
        el("div", { class: "muted fv-sub", text: sub }));
      const tr = el("tr", { dataset: { field: f.name } }, name);
      // --- giá trị
      const td = el("td", { class: "fv-val" });
      let status;
      if (f.type === "list") {
        const l = S.lists.find((x) => x.field === f.name);
        const cb = el("input", { type: "checkbox" });
        cb.checked = !!(l && l.skipped);
        cb.disabled = ro;
        cb.addEventListener("change", () => this._act(() => TX.fill.skipList(S, f.name, cb.checked)));
        td.append(el("div", { class: "muted fv-sub", text: l && !l.skipped ? `${l.rows.length} dòng từ ${l.excel.name} — xem khung bên dưới` : "Đọc từ Excel ở khung bên dưới" }),
          el("label", { class: "fv-skip" }, cb, " Bỏ qua — bảng này điền tay trong Word"));
        status = l && l.skipped ? _chip("Bỏ qua", "st-muted") : l && l.approved ? _chip(`Đã duyệt (${l.rows.length})`, "st-ok", "check") : _chip("Chưa duyệt", "st-err");
      } else {
        const derived = f.source === "derived";
        const over = derived && v && v.origin === "user";
        const editing = !derived || over || (this.overrideOpen && this.overrideOpen.has(f.name));
        // giá trị lấy từ Cấu hình (đúng định dạng): khoá, sửa ở Cấu hình › Điền mẫu
        const fixed = !!(v && v.origin === "saved" && !v.error);
        // giá trị AI đọc từ PDF: khoá ô; xem ảnh / cảnh báo / sửa / xác nhận trong modal nhỏ
        const aiv = !!(v && v.origin === "ai_pdf");
        const warns = aiv ? this._aiWarns(v) : [];
        const redFlag = aiv && warns.length && v.status === "pending";
        const shown = v ? (v.error ? v.raw : _fmt(f, v.value)) : (derived ? _fmt(f, vals[f.name]) : "");
        // kiểu ngày: ô chọn ngày (giá trị sai định dạng không hiện được trong ô ngày -> để ô chữ cho user thấy và sửa)
        const inp = D.valueInput(v && v.error ? "text" : f.type, shown || "", { class: "fv-input" + (v && v.error ? " bad" : ""),
          placeholder: derived && !editing ? "(thiếu dữ liệu nguồn)" : HOLDER[f.type] || "" });
        inp.readOnly = ro || !editing || fixed;
        if (fixed) { inp.disabled = true; inp.classList.add("fv-fixed"); inp.title = "Lấy từ Cấu hình › Điền mẫu — sửa ở đó"; }
        if (aiv) {
          inp.disabled = true; inp.classList.add("fv-fixed");
          if (redFlag) inp.classList.add("fv-warnbox");
          inp.title = "AI đọc từ PDF — bấm nút bên cạnh để xem ảnh, cảnh báo, sửa hoặc xác nhận";
        }
        inp.addEventListener("change", () => this._act(() => {
          TX.fill.setValue(S, this.fs, f.name, D.inputValue(inp), { pdf: this._pdfFor(f) });
          if (this.overrideOpen) this.overrideOpen.delete(f.name);
        }));
        if (aiv) {
          const conf = v.confidence === "high" ? "chắc" : v.confidence === "medium" ? "vừa" : "không chắc";
          const mb = D.button(`AI · ${conf}${v.handwritten ? " · viết tay" : ""}${warns.length ? ` · ⚠ ${warns.length}` : ""}`,
            () => this._aiValueDialog(f), "soft fv-mini fv-aibtn " + (redFlag ? "bad" : v.confidence === "high" && !v.handwritten ? "ok" : "mid"));
          mb.title = "Xem ảnh, cảnh báo, sửa / xác nhận giá trị";
          td.append(el("div", { class: "fv-inrow fv-ai" }, inp, mb));
        } else if (this._aiSlot) td.append(el("div", { class: "fv-inrow" }, inp, el("span", { class: "fv-slot" })));
        else td.append(inp);
        if (v && v.error) td.append(el("div", { class: "fv-err", text: v.error }));
        else if (!_empty(vals[f.name])) {
          for (const w of TX.fill_fields.validate(f, vals[f.name])) {
            if (w.id !== "required") td.append(el("div", { class: w.level === "error" ? "fv-err" : "fv-warn", text: w.msg }));
          }
          if (f.type === "money") td.append(el("div", { class: "muted fv-sub", text: _fmt(f, vals[f.name], "words") }));
          if (f.type === "date") td.append(el("div", { class: "muted fv-sub", text: _fmt(f, vals[f.name], "text") }));
        }
        if (!ro && derived) {
          td.append(D.button(over ? "Bỏ sửa tay (dùng giá trị tự tính)" : editing ? "Huỷ" : "Sửa tay", () => this._act(() => {
            this.overrideOpen = this.overrideOpen || new Set();
            if (over) TX.fill.setValue(S, this.fs, f.name, "");
            else if (editing) this.overrideOpen.delete(f.name);
            else this.overrideOpen.add(f.name);
          }), "soft fv-mini"));
        }
        const sug = f.suggest && (this.fs.fields || []).find((x) => x.name === f.suggest);
        if (!ro && sug && !v && !_empty(vals[sug.name])) {
          td.append(D.button(`= ${sug.label} (${_fmt(sug, vals[sug.name])})`,
            () => this._act(() => TX.fill.setValue(S, this.fs, f.name, _fmt(sug, vals[sug.name]))), "soft fv-mini"));
        }
        // --- trạng thái
        if (derived && !over) status = _empty(vals[f.name]) ? _chip("Thiếu nguồn", "st-muted") : _chip("Tự tính", "st-ok", "check");
        else if (fixed) status = _chip("Từ Cấu hình", "st-ok", "check");
        else if (redFlag) {
          status = el("span", { class: "fv-st" }, _chip("Có cảnh báo", "st-err"),
            ro ? null : D.button("Kiểm tra", () => this._aiValueDialog(f), "soft fv-mini"));
        }
        else if (v && v.error) status = _chip("Sai định dạng", "st-err");
        else if (v && v.status === "pending") {
          status = el("span", { class: "fv-st" }, _chip("Chờ xác nhận", "st-warn"),
            ro || f.source === "pdf" ? null : D.button("Xác nhận", () => this._act(() => TX.fill.confirmValues(S, [f.name])), "soft fv-mini"));
        } else if (v && v.status === "edited") status = _chip("Đã sửa", "st-ok", "check");
        else if (v) status = _chip("Đã xác nhận", "st-ok", "check");
        else if (f.required && f.fill !== false) status = _chip("Thiếu", "st-err");
        else status = _chip("Không bắt buộc", "st-muted");
      }
      tr.append(td);
      // --- nguồn
      const src = el("td", { class: "fv-src" });
      if (f.source === "pdf") {
        const pdf = (v && v.pdf) || this._pdfFor(f);
        src.append(el("div", { text: pdf ? "PDF" : "PDF (chưa nạp)" }));
        if (pdf) {
          const a = el("a", { class: "fv-pdf", text: pdf, title: "Mở PDF để xem" });
          a.addEventListener("click", () => this._openPdf(pdf));
          src.append(a);
        }
      } else if (f.source === "derived") {
        src.append(el("div", { text: v && v.origin === "user" ? "Nhập tay (ghi đè)" : "Tự tính" }), el("div", { class: "muted fv-sub", text: f.derive || "" }));
      } else src.append(el("div", { text: f.source === "saved" ? "Cấu hình" : f.source === "excel" ? "Excel" : "Nhập tay" }));
      tr.append(src, el("td", { class: "fv-stc" }, status));
      return tr;
    }

    /** Một nút xác nhận mọi giá trị "Từ PDF" đang chờ (thay cho nút từng dòng). Có cảnh báo / viết tay -> hỏi lại 1 lần. */
    _confirmPdfBtn(fields) {
      const S = this.session;
      const pend = fields.map((f) => S.values[f.name]).filter((v) => v && v.status === "pending" && !v.error && !_empty(v.value));
      const b = D.button(pend.length ? `Xác nhận tất cả Từ PDF (${pend.length})` : "Đã xác nhận Từ PDF", async () => {
        const label = (v) => (fields.find((f) => f.name === v.field) || { label: v.field }).label;
        const risky = pend.filter((v) => v.origin === "ai_pdf" && (this._aiWarns(v).length || !v.tick));
        if (risky.length) {
          const lines = risky.map((v) => `• ${label(v)}: ${this._aiWarns(v).map((w) => w.kind === "mismatch" ? "lệch giữa các PDF" : "cảnh báo kiểm tra").join(", ") || (v.handwritten ? "viết tay" : "AI không chắc")}`);
          if (!(await D.confirm("Xác nhận tất cả giá trị Từ PDF?", `${risky.length} trường nên xem lại (bấm nút AI ở dòng đó để xem ảnh):\n${lines.join("\n")}\n\nVẫn xác nhận cả ${pend.length} trường?`))) return;
        }
        this._act(() => TX.fill.confirmValues(S, pend.map((v) => v.field)));
      }, pend.length ? "primary fv-mini" : "soft fv-mini");
      b.disabled = !pend.length;
      b.title = "Xác nhận mọi giá trị đọc từ PDF đang chờ. Muốn sửa 1 giá trị thì sửa ở dòng đó trước (hoặc bấm nút AI).";
      return b;
    }

    _renderData() {
      const S = this.session, fs = this.fs, ro = this._ro();
      const vals = TX.fill.values(S, fs);
      const bar = el("div", { class: "fill-toolbar" });
      if (!this._aiReady().ok) bar.append(el("span", { class: "muted", text: "AI đang tắt — giá trị trong PDF nhập tay (bấm tên PDF để mở xem)." }));
      this._autoCapture();
      const saved = TX.fill.savedValues();
      if (fs.fields.some((f) => f.source === "saved" && f.required) && !Object.keys(saved).length) {
        bar.append(el("div", { class: "fill-note" }, D.icon("info"),
          "Chưa có thông tin cố định (Bên B) trong Cấu hình › Điền mẫu — nhập ở đó để lần sau tự điền. Lần này nhập trực tiếp dưới đây."));
      }
      // có giá trị AI -> chừa ô nút AI cố định ở mọi dòng để các ô nhập thẳng hàng
      this._aiSlot = Object.values(S.values).some((v) => v.origin === "ai_pdf");
      const tbl = el("table", { class: "fill-vtbl" + (this._aiSlot ? " has-ai" : "") },
        el("colgroup", null, el("col", { class: "c-name" }), el("col", { class: "c-val" }), el("col", { class: "c-src" }), el("col", { class: "c-st" })),
        el("thead", null, el("tr", null, ...["Trường", "Giá trị", "Nguồn", "Trạng thái"].map((h) => el("th", { text: h })))));
      const tb = el("tbody");
      for (const [src, label] of SRC_GROUPS) {
        const fields = fs.fields.filter((f) => f.source === src);
        if (!fields.length) continue;
        const head = el("div", { class: "fv-group-h" }, el("span", { class: "grow", text: label }));
        if (src === "pdf" && !ro) head.append(this._confirmPdfBtn(fields));
        tb.append(el("tr", { class: "fv-group" }, el("td", { attrs: { colspan: "4" } }, head)));
        for (const f of fields) {
          // trường saved trống -> cho nhập trực tiếp (vẫn tính là "Nhập tay")
          tb.append(this._valueRow(f, vals, ro));
        }
      }
      tbl.append(tb);
      this.body.append(bar);
      const reads = this._renderPdfReads(ro);
      if (reads) this.body.append(reads);
      // bảng giá trị: thẻ riêng có tiêu đề (tách hẳn khỏi thẻ ảnh phía trên)
      const g = TX.fill.can_advance(S, fs);
      const nLeft = g.pending ? g.pending.length : 0;
      this.body.append(el("div", { class: "card fill-card fill-values" },
        el("div", { class: "card-head" }, D.icon("database", "head-ico"), el("span", { text: "Giá trị các trường" }),
          _chip(nLeft ? `Còn ${nLeft} trường chưa duyệt / chưa có giá trị` : "Đã duyệt đủ", nLeft ? "st-warn" : "st-ok", nLeft ? null : "check")),
        tbl));
      for (const f of fs.fields.filter((x) => x.type === "list")) this.body.append(this._renderListPanel(f, ro));
    }

    // ---------------------------------------------------------------- bước 2: danh sách từ Excel (spec §6.6)
    _listLoad(f, cfg) {
      const g = this._grid(cfg && cfg.sheet);
      if (!g) return;
      const c = Object.assign({}, cfg || {}, { sheet: g.sheet });
      const r = TX.fill.loadList(this.session, this.fs, f.name, { name: this.excel.name, sha256: this.excel.sha256 }, g.gm, c);
      TX.fill.saveListConfig(this.fs.id, f.name, r.cfg);
      return r;
    }

    _renderListPanel(f, ro) {
      const S = this.session;
      const l = S.lists.find((x) => x.field === f.name);
      const card = el("div", { class: "card fill-card fill-list", dataset: { list: f.name } },
        el("div", { class: "card-head" }, D.icon("excel", "head-ico"), el("span", { text: `Danh sách: ${f.label}` }), el("span", { class: "grow" }),
          l && l.approved && !l.skipped ? _chip(`Đã duyệt · ${l.rows.length} dòng`, "st-ok", "check") : l && l.skipped ? _chip("Bỏ qua", "st-muted") : _chip("Chưa duyệt", "st-err")));
      if (l && l.skipped) {
        card.append(el("div", { class: "muted", text: "Đang bỏ qua — bảng này điền tay trong Word. Bỏ dấu \"Bỏ qua\" ở bảng trường để đọc từ Excel." }));
        return card;
      }
      const fileRow = el("div", { class: "row" }, D.icon("excel", "file-ico"),
        el("span", { class: "grow fill-pdf-name", text: this.excel ? this.excel.name : l ? `${l.excel.name} (chọn lại file để sửa cấu hình)` : "Chưa chọn file Excel" }));
      if (!ro) fileRow.append(D.iconButton("folder", "Chọn file Excel…", () => this._pickExcel(), "soft"));
      card.append(fileRow);
      const g = this.excel && this.excel.bytes ? this._grid(l && l.excel && l.excel.sheet) : null;
      if (g && !ro && (!l || l.excel.sha256 !== this.excel.sha256)) {
        // lần đầu với file này: dùng cấu hình đã lưu (nếu có), còn lại tự đoán
        try { this._listLoad(f, Object.assign({}, TX.fill.listConfig(this.fs.id, f.name) || {})); this._save(); }
        catch (e) { card.append(el("div", { class: "fv-err", text: D.errText(e) })); }
        return this._renderListPanel(f, ro);
      }
      if (!l) return card;
      const cfg = l.excel;
      const cols = f.columns || [];
      const re = (patch) => this._act(() => this._listLoad(f, Object.assign({}, cfg, patch)));
      if (g && !ro) {
        const hdrs = TX.fill_list.headers(g.gm.grid, cfg.header_row, g.gm.merges);
        const sheetSel = D.select(g.wb.sheets, g.sheet);
        sheetSel.addEventListener("change", () => this._act(() => this._listLoad(f, { sheet: sheetSel.value })));
        const num = (v, on) => { const i = el("input", { type: "number", class: "fl-num", value: String(v), min: "1" }); i.addEventListener("change", () => on(+i.value || 1)); return i; };
        card.append(el("div", { class: "fl-row" }, el("label", null, "Sheet ", sheetSel),
          el("label", null, "Dòng tiêu đề (dòng cuối) ", num(cfg.header_row, (v) => re({ header_row: v, map: undefined, start_row: v + 1 }))),
          el("label", null, "Dữ liệu từ dòng ", num(cfg.start_row, (v) => re({ start_row: v })))));
        // ánh xạ cột
        const opts = [["", "—"], ...hdrs.filter((h) => h.name).map((h) => [h.col, `${h.col} — ${h.name}`])];
        const grid = el("div", { class: "fl-map" });
        for (const c of cols) {
          if (c.source === "derived") continue;
          const sel = D.select(opts, cfg.map[c.name] || "");
          sel.addEventListener("change", () => re({ map: Object.assign({}, cfg.map, { [c.name]: sel.value || undefined }) }));
          grid.append(el("label", { class: "fl-map-lbl" + (c.todo ? " todo" : "") }, c.label, c.todo ? el("span", { class: "muted", text: " (chưa có nguồn)" }) : null,
            c.fill === false ? el("span", { class: "muted", text: " (để lọc)" }) : null), sel);
        }
        card.append(el("div", { class: "fill-grp-h", text: "Cột Excel cho từng cột của danh sách" }), grid);
        // bộ lọc
        const fl = el("div", { class: "fl-filters" });
        const colOpts = [...cols.filter((c) => c.source !== "derived" && cfg.map[c.name]).map((c) => [c.name, c.label]),
          ...hdrs.filter((h) => h.name).map((h) => [h.col, `Cột ${h.col} — ${h.name}`])];
        (cfg.filters || []).forEach((x, k) => {
          const set = (patch) => re({ filters: cfg.filters.map((y, j) => (j === k ? Object.assign({}, y, patch) : y)) });
          const cs = D.select(colOpts, x.col); cs.addEventListener("change", () => set({ col: cs.value }));
          const os = D.select(TX.fill_list.OPS, x.op); os.addEventListener("change", () => set({ op: os.value }));
          const vi = el("input", { type: "text", value: x.value || "", placeholder: "chữ, số, hoặc {{tên_trường}}" });
          vi.addEventListener("change", () => set({ value: vi.value }));
          const fd = el("input", { type: "checkbox" }); fd.checked = x.fold !== false; fd.addEventListener("change", () => set({ fold: fd.checked }));
          const del = el("button", { type: "button", class: "file-clear", title: "Bỏ điều kiện" }, D.icon("x"));
          del.addEventListener("click", () => re({ filters: cfg.filters.filter((_, j) => j !== k) }));
          fl.append(el("div", { class: "fl-row" }, cs, os, ["trống", "không trống"].includes(x.op) ? null : vi, el("label", null, fd, " bỏ dấu"), del));
        });
        const add = D.button("+ Thêm điều kiện lọc", () => re({ filters: [...(cfg.filters || []), { col: colOpts[0] ? colOpts[0][0] : "A", op: "=", value: "" }] }), "soft fv-mini");
        card.append(el("div", { class: "fill-grp-h", text: "Lọc (nối bằng VÀ; tự bỏ dòng trống, dòng tổng, dòng nhóm)" }), fl, el("div", null, add));
      } else {
        card.append(el("div", { class: "muted", text: `Sheet ${cfg.sheet} · tiêu đề dòng ${cfg.header_row} · ${(cfg.filters || []).length} điều kiện lọc` }));
      }
      // kết quả
      if (l.error) card.append(el("div", { class: "fv-err", text: l.error }));
      const nErr = l.rows.filter((r) => Object.keys(r.errors).length).length, nWarn = l.rows.filter((r) => r.warns.length).length;
      card.append(el("div", { class: "fill-toolbar" }, _chip(`${l.rows.length} dòng dùng`, "st-ok"), _chip(`${l.dropped_count} dòng loại`, "st-muted"),
        nErr ? _chip(`${nErr} dòng có ô lỗi`, "st-err") : null, nWarn ? _chip(`${nWarn} dòng lệch thành tiền`, "st-warn") : null));
      const show = cols.filter((c) => c.fill !== false);
      const tbl = el("table", { class: "fill-vtbl fl-prev" },
        el("thead", null, el("tr", null, el("th", { text: "Dòng Excel" }), ...show.map((c) => el("th", { text: c.label })))));
      const tb = el("tbody");
      for (const r of l.rows.slice(0, 100)) {
        const tr = el("tr", { title: r.warns.join("\n") || null, class: r.warns.length ? "fl-warn" : null }, el("td", { text: String(r.excel_row) }));
        for (const c of show) {
          const err = r.errors[c.name];
          tr.append(el("td", { class: err ? "fl-bad" : c.todo ? "fl-todo" : null, title: err || null,
            text: err ? (r.values[c.name] || "(trống)") : _fmt(c, r.values[c.name]) }));
        }
        tb.append(tr);
      }
      tbl.append(tb);
      card.append(el("div", { class: "fl-prev-wrap" }, tbl));
      if (l.rows.length > 100) card.append(el("div", { class: "muted", text: `… và ${l.rows.length - 100} dòng nữa` }));
      if (l.dropped.length) {
        const dt = el("table", { class: "fill-vtbl" }, el("thead", null, el("tr", null, el("th", { text: "Dòng Excel" }), el("th", { text: "Lý do loại" }))));
        const db = el("tbody");
        for (const d of l.dropped) db.append(el("tr", null, el("td", { text: String(d.excel_row) }), el("td", { text: d.reason })));
        dt.append(db);
        card.append(el("details", null, el("summary", { text: `Xem ${l.dropped_count} dòng bị loại` }), el("div", { class: "fl-prev-wrap" }, dt)));
      }
      if (!ro) {
        const b = l.approved ? D.button("Bỏ duyệt", () => this._act(() => TX.fill.approveList(S, f.name, false)), "soft")
          : D.button(`Duyệt danh sách này (${l.rows.length} dòng)`, () => this._act(() => TX.fill.approveList(S, f.name, true)), "primary");
        if (!l.approved) b.disabled = !!l.error || !l.rows.length;
        card.append(el("div", { class: "row" }, b));
      }
      return card;
    }

    // ---------------------------------------------------------------- bước 3: chỗ điền
    _spotValue(sp, vals) {
      if (sp.action === "delete") return { text: "(xoá chữ này)", ok: true };
      const f = sp.field && this.fs.fields.find((x) => x.name === sp.field);
      if (!f) return { text: "chưa gán trường", ok: false };
      const t = _fmt(f, vals[f.name], sp.part || "full");
      return t ? { text: t, ok: true } : { text: "chưa có giá trị", ok: false };
    }

    _spotItem(sp, vals, ro) {
      const fields = this.fs.fields.filter((f) => f.fill !== false && f.type !== "list");
      const item = el("div", { class: "fsi", dataset: { spot: sp.id } });
      const col = sp.status === "accepted" ? (sp.field || sp.action === "delete" ? "green" : "yellow") : _auto(sp) ? sp.color : "red";
      const why = sp.origin === "user" ? "user thêm" : sp.origin === "memory"
        ? ["nhớ từ lần trước", ...(sp.flags || []).map((f) => FLAG_VI[f] || f)].join(", ")
        : sp.origin === "ai" ? [`AI ${sp.rule || ""} · ${CONF_VI[sp.confidence] || ""}`, ...(sp.flags || []).map((f) => FLAG_VI[f] || f)].join(", ")
        : (sp.reasons || []).map((r) => REASON_VI[r] || r).join(", ");
      item.append(el("div", { class: "fsi-head" }, el("span", { class: `spot spot-${col} fsi-id`, text: sp.id }),
        el("span", { class: "muted", text: sp.para }),
        el("span", { class: "muted grow fsi-why", text: why })));
      const before = (sp.before || "").slice(-24);
      item.append(el("div", { class: "fsi-quote" }, before.length === 24 ? "…" + before : before,
        el("mark", { text: sp.quote || "▮" })));
      if (!ro && sp.status !== "rejected") {
        const fsel = D.select([["", "— chọn trường —"], ...fields.map((f) => [f.name, f.label])], sp.field || "");
        fsel.addEventListener("change", () => this._act(() => TX.fill.setSpot(this.session, this.fs, sp.id, { field: fsel.value || null })));
        const asel = D.select(Object.entries(ACTION_VI), sp.action);
        asel.addEventListener("change", () => this._act(() => TX.fill.setSpot(this.session, this.fs, sp.id, { action: asel.value })));
        const ctl = el("div", { class: "fsi-ctl" }, asel);
        if (sp.action !== "delete") ctl.append(fsel);
        const f = sp.field && fields.find((x) => x.name === sp.field);
        const parts = f ? TX.fill_fields.parts(f.type) : [];
        if (sp.action !== "delete" && parts.length > 1) {
          const psel = D.select(parts.map((p) => [p, PART_VI[p] || p]), sp.part || "full");
          psel.addEventListener("change", () => this._act(() => TX.fill.setSpot(this.session, this.fs, sp.id, { part: psel.value })));
          ctl.append(psel);
        }
        item.append(ctl);
      } else if (sp.field) item.append(el("div", { class: "muted", text: (fields.find((x) => x.name === sp.field) || {}).label || sp.field }));
      if (sp.status !== "rejected") {
        const v = this._spotValue(sp, vals);
        item.append(el("div", { class: "fsi-val" + (v.ok ? "" : " none"), text: "→ " + v.text }));
      }
      if (sp.note) item.append(el("div", { class: "muted", text: sp.note }));
      if (!ro) {
        const btns = el("div", { class: "fsi-btns" });
        const lost = (sp.flags || []).some((f) => f === "not_found" || f === "ambiguous");
        if (sp.status !== "accepted" && !lost) btns.append(D.button("Nhận", () => this._act(() => TX.fill.setSpot(this.session, this.fs, sp.id, { status: "accepted" })), "soft fv-mini"));
        if (sp.status !== "rejected") btns.append(D.button("Bỏ", () => this._act(() => TX.fill.setSpot(this.session, this.fs, sp.id, { status: "rejected" })), "soft fv-mini"));
        item.append(btns);
      }
      item.addEventListener("click", (ev) => { if (!ev.target.closest("select,button")) this._selSpot(sp.id, "list"); });
      return item;
    }

    _selSpot(id, from) {
      this.selSpot = id;
      for (const n of this.body.querySelectorAll(".spot-sel, .fsi.sel")) n.classList.remove("spot-sel", "sel");
      const mark = this.body.querySelector(`.docv [data-spot="${id}"]`);
      const item = this.body.querySelector(`.fsi[data-spot="${id}"]`);
      if (mark) { mark.classList.add("spot-sel"); if (from !== "doc") mark.scrollIntoView({ block: "center", behavior: "smooth" }); }
      if (item) { item.classList.add("sel"); if (from !== "list") item.scrollIntoView({ block: "nearest", behavior: "smooth" }); }
    }

    async _addSpotFromSelection(preview, built) {
      let loc = _selection(preview);
      if (!loc) { await D.info("Thêm chỗ điền", "Bôi chọn chữ cần thay (hoặc bấm vào chỗ cần chèn) trong bản xem trước bên trái, trong cùng một đoạn, rồi bấm lại nút này."); return; }
      if (built) {
        try { loc = this._origLoc(loc, built); } catch (e) { await D.info("Thêm chỗ điền", D.errText(e)); return; }
      }
      const fields = this.fs.fields.filter((f) => f.fill !== false && f.type !== "list");
      const p = TX.docx.findPara(this.doc, loc.para);
      const quote = p ? p.para.text.slice(loc.start, loc.end) : "";
      const asel = D.select(loc.end > loc.start ? [["replace", ACTION_VI.replace], ["insert_after", "Chèn sau chữ này"], ["delete", ACTION_VI.delete]]
        : [["insert_after", "Chèn vào đây"]], loc.end > loc.start ? "replace" : "insert_after");
      const fsel = D.select([["", "— chọn trường —"], ...fields.map((f) => [f.name, f.label])], "");
      const content = el("div", { class: "fill-dlg" },
        el("div", null, `${loc.para}: `, el("mark", { text: quote || "▮ (điểm chèn)" })),
        el("label", null, "Cách điền ", asel), el("label", null, "Trường ", fsel));
      const ok = await D.dialog({ title: "Thêm chỗ điền", content,
        buttons: [{ label: "Huỷ", value: false, cancel: true }, { label: "Thêm", value: true, default: true, kind: "primary" }] });
      if (!ok) return;
      this._act(() => {
        const sp = TX.fill.addSpot(this.session, this.doc, Object.assign({}, loc, { action: asel.value, field: fsel.value || null }));
        this.selSpot = sp.id;
      });
    }

    // ---------------------------------------------------------------- bước 3: AI tìm chỗ điền (spec §5.2, §6.3; T055)
    async _locateDialog() {
      const S = this.session;
      let req;
      try { req = TX.fill.locateRequest(S, this.fs, this.doc); } catch (e) { await D.error("Không chuẩn bị được", D.errText(e)); return; }
      TX.fill.markLocatePreviewed(S);
      const text = req.chunks.map((c, k) => (req.chunks.length > 1 ? `===== PHẦN ${k + 1}/${req.chunks.length} =====\n` : "") + c.text).join("\n\n");
      const pre = el("pre", { class: "fill-send-pre", text });
      const find = el("input", { type: "search", placeholder: "Tìm trong văn bản sẽ gửi…" });
      const cnt = el("span", { class: "muted small" });
      find.addEventListener("input", () => {
        const q = find.value.trim();
        if (!q) { pre.textContent = text; cnt.textContent = ""; return; }
        D.clear(pre);
        const lo = text.toLowerCase(), ql = q.toLowerCase();
        let pos = 0, n = 0, first = null;
        for (let at = lo.indexOf(ql); at >= 0; at = lo.indexOf(ql, at + ql.length)) {
          pre.append(text.slice(pos, at));
          const m = el("mark", { text: text.slice(at, at + q.length) });
          pre.append(m); first = first || m; n++; pos = at + q.length;
        }
        pre.append(text.slice(pos));
        cnt.textContent = `${n} chỗ`;
        if (first) first.scrollIntoView({ block: "center" });
      });
      const nCodes = Object.keys(req.map).length;
      const chars = req.chunks.reduce((a, c) => a + c.chars, 0);
      const st = TX.ai.settings();
      const info = el("div", { class: "small" }, `Gửi tới ${TX.ai.adapters[st.provider].label} (${req.model}): ${chars.toLocaleString("vi-VN")} ký tự, ` +
        `${req.chunks.length} phần, ${nCodes} chỗ đã che. ` + (req.est && req.est.usd != null ? `Ước ≤ ${req.est.usd.toFixed(4)} USD.` : "Chưa có giá model — không ước được chi phí."));
      const content = el("div", { class: "fill-dlg fill-dlg-wide fill-send" }, info);
      const pa = req.party || {};
      content.append(pa.found
        ? el("div", { class: "fill-party ok small" }, D.icon("check"), el("span", { text: `Mục Bên A (${pa.range})${pa.sig ? ` và ${pa.sig} ô chữ ký Bên A` : ""} đã lược — không gửi, không điền.` }))
        : el("div", { class: "fill-party warn small" }, D.icon("info"), el("span", { text: "Không nhận ra mục BÊN A trong mẫu — đã che thêm tên/địa chỉ/đại diện sau nhãn cho lần gửi này. Xem kỹ văn bản bên dưới." })));
      if (req.leaks.length) {
        content.append(el("div", { class: "fv-err", text: `Còn ${req.leaks.length} chỗ có thể là dữ liệu nhạy cảm chưa được che — KHÔNG gửi:` }),
          el("ul", null, ...req.leaks.slice(0, 20).map((l) => el("li", { text: `${l.type}: ${l.text}` }))));
      } else content.append(el("div", { class: "muted small", text: "AI chỉ nhận văn bản đã che dưới đây và tên các trường — không nhận giá trị nào. AI trả lại các đoạn có tag {tên_trường}, code tự đặt giá trị vào." }));
      content.append(el("div", { class: "row" }, find, cnt), pre);
      const buttons = [{ label: "Đóng", value: false, cancel: true }];
      if (!req.leaks.length) buttons.push({ label: "Gửi", value: true, default: true, kind: "primary" });
      if (!(await D.dialog({ title: "Văn bản sẽ gửi cho AI", content, buttons }))) { await this._save(); return; }
      const b = D.busy("AI đang tìm chỗ điền…");
      let r;
      try { r = await TX.fill.locate(S, this.fs, this.doc); }
      catch (e) { b.close(); await this._save(); this._render(); await D.error("AI chưa tìm được", D.errText(e) + "\n\nVẫn duyệt tiếp được bằng tay."); return; }
      b.close();
      const n = TX.fill.autoAccept(S, this.fs);
      await this._save();
      this._render();
      const left = S.spots.filter((x) => x.status === "pending").length;
      D.toast(`AI gắn ${r.added} chỗ: đã điền ${n}${left ? `, ${left} chỗ cần xử lý (đỏ)` : ""}${r.unsure ? `, ${r.unsure} chỗ AI không chắc` : ""}` +
        `${r.skipped_scan ? `; ${r.skipped_scan} chỗ AI không gắn -> Đã bỏ` : ""}. Duyệt bản điền.`);
    }

    // ---------------------------------------------------------------- bảng lặp (bước 3–4)
    _reviewBox(sp, ro, disabled) {
      const S = this.session;
      const cb = el("input", { type: "checkbox" });
      cb.checked = !!sp.reviewed;
      cb.disabled = ro || !!disabled;
      cb.addEventListener("change", () => this._act(() => {
        sp.reviewed = cb.checked;
        S.decisions.push({ at: new Date().toISOString(), what: "spot.review", ref: sp.id, from: !cb.checked, to: cb.checked });
      }));
      return el("label", { class: "fsi-ok" }, cb, " Đúng");
    }

    /** Dòng mẫu bảng lặp: danh sách + ghép ô -> cột; đã nhận thì có ô "Đúng" và số dòng đã điền. */
    _rowItem(sp, ro, built) {
      const S = this.session;
      const lists = this.fs.fields.filter((f) => f.type === "list");
      const acc = sp.status === "accepted";
      const col = acc ? (sp.list && sp.cells.some((c) => c.col) ? "green" : "yellow") : "red";
      const info = acc && built ? (built.rows || []).find((x) => x.id === sp.id) : null;
      const item = el("div", { class: "fsi fsi-row" + (sp.reviewed ? " done" : ""), dataset: { spot: sp.id } },
        el("div", { class: "fsi-head" }, acc ? this._reviewBox(sp, ro) : null, el("span", { class: `spot spot-${col} fsi-id`, text: sp.id }),
          el("span", { class: "muted", text: sp.para }), el("span", { class: "grow", text: `Bảng lặp — dòng mẫu bảng T${sp.table}` })));
      const l = sp.list && S.lists.find((x) => x.field === sp.list);
      const lf = sp.list && lists.find((f) => f.name === sp.list);
      if (!ro && sp.status !== "rejected") {
        const ls = D.select([["", "— chọn danh sách —"], ...lists.map((f) => [f.name, f.label])], sp.list || "");
        ls.addEventListener("change", () => this._act(() => TX.fill.setSpot(S, this.fs, sp.id, { list: ls.value || null })));
        item.append(el("div", { class: "fsi-ctl" }, "Danh sách ", ls));
      }
      if (sp.list) {
        const cols = TX.fill.rowColumns(this.fs, sp.list);
        const tbl = el("table", { class: "fsi-cells" });
        for (const c of sp.cells) {
          let ctl;
          if (!ro && sp.status !== "rejected") {
            ctl = D.select([["", "(không điền)"], ...cols.map((x) => [x.name, x.label + (x.todo ? " — chưa có nguồn" : "")])], c.col || "");
            ctl.addEventListener("change", () => this._act(() => TX.fill.setSpot(S, this.fs, sp.id, { cells: [{ c: c.c, col: ctl.value || null }] })));
          } else ctl = el("span", { text: c.col ? (cols.find((x) => x.name === c.col) || {}).label || c.col : "(không điền)" });
          const todo = c.col && (cols.find((x) => x.name === c.col) || {}).todo;
          tbl.append(el("tr", { class: todo ? "fl-todo" : null }, el("td", { class: "muted", text: `Ô ${c.c}` }), el("td", { text: c.head || "" }), el("td", null, ctl)));
        }
        item.append(tbl);
        if (info) {
          const empties = info.n ? sp.cells.filter((c) => c.col && c.col !== "#stt" && info.records.some((r) => !String(r[c.col] || "").trim()))
            .map((c) => (cols.find((x) => x.name === c.col) || {}).label || c.col) : [];
          item.append(el("div", { class: "fsi-val" + (info.n ? "" : " none"), text: info.n ? `→ đã điền ${info.n} dòng từ "${lf ? lf.label : sp.list}"` : "→ không có dòng nào — giữ dòng mẫu" }));
          if (empties.length) item.append(el("div", { class: "fv-warn", text: `Còn ô trống ở cột: ${empties.join(", ")} — điền tay trong Word.` }));
        } else {
          const n = l && l.approved && !l.skipped ? l.rows.length : null;
          item.append(el("div", { class: "fsi-val" + (n ? "" : " none"),
            text: n ? `→ ${n} dòng từ "${lf ? lf.label : sp.list}"` : l && l.skipped ? "→ danh sách bỏ qua: giữ dòng mẫu, điền tay" : "→ danh sách chưa duyệt (bước 2)" }));
        }
      }
      if (!ro) {
        const btns = el("div", { class: "fsi-btns" });
        if (sp.status !== "accepted") btns.append(D.button(sp.status === "rejected" ? "Khôi phục" : "Nhận", () => this._act(() => TX.fill.setSpot(S, this.fs, sp.id, { status: "accepted" })), "soft fv-mini"));
        if (sp.status !== "rejected") btns.append(D.button("Bỏ", () => this._act(() => TX.fill.setSpot(S, this.fs, sp.id, { status: "rejected" })), "soft fv-mini"));
        item.append(btns);
      }
      item.addEventListener("click", (ev) => { if (!ev.target.closest("select,button,input,label")) this._selSpot(sp.id, "list"); });
      return item;
    }

    /** Tô dòng mẫu bảng lặp trong bản xem trước (bước 3). */
    _markRows(root) {
      for (const sp of this.session.spots) {
        if (sp.kind !== "row" || sp.status === "rejected") continue;
        const p = root.querySelector(`[data-para="${sp.para}"]`);
        const tr = p && p.closest("tr");
        if (tr) { tr.classList.add("docv-rowspot", sp.status === "accepted" ? "ok" : "pending"); tr.dataset.spot = sp.id; }
      }
    }

    /** Mã đoạn ở giai đoạn 1 (checklist, spot) -> mã đoạn trong file cuối (sau khi nhân dòng). */
    _finalPid(pid, built) {
      const fp = TX.docx.findPara(this.doc, pid);
      if (!fp || !built || !built.mapPara) return pid;
      return `¶${fp.part.prefix}${fp.part.first + built.mapPara(fp.part.name, fp.i)}`;
    }

    /** Ô của các dòng mới (bảng lặp) trong file cuối -> dấu tô cho bản xem trước. */
    _rowMarks(built) {
      const out = [];
      for (const x of built.rows || []) {
        if (!x.n) continue;
        const part = this.doc.parts.find((p) => p.name === x.part_file);
        const m = built.models[x.part_file];
        const tb = m && m.tables[x.table - 1];
        if (!tb) continue;
        const first = x.mode === "direct" ? x.row - 1 : x.row;
        for (let k = 0; k < x.n; k++) {
          const row = tb.rows[first + k];
          for (const cm of x.cells) {
            if (!cm.col || !row || !row.cells[cm.c - 1]) continue;
            for (const i of row.cells[cm.c - 1].paras) {
              const t = m.paragraphs[i].text;
              if (t) out.push({ id: x.id, para: `¶${part.prefix}${part.first + i}`, start: 0, end: t.length, reasons: [], origin: "fill", field: x.list, color: "green" });
            }
          }
        }
      }
      return out;
    }

    // ---------------------------------------------------------------- bước 4: duyệt bản đã điền
    _previewDoc(built) {
      return { parts: this.doc.parts.map((p) => Object.assign({}, p, { model: built.models[p.name] || p.model })) };
    }
    _placedMarks(built) {
      const byId = new Map(this.session.spots.map((s) => [s.id, s]));
      return built.placed.filter((x) => x.end > x.start).map((x) => {
        const s = byId.get(x.id), part = this.doc.parts.find((p) => p.name === x.part_file);
        return { id: x.id, para: `¶${part.prefix}${part.first + x.i}`, start: x.start, end: x.end, field: s.field, reasons: [],
          origin: "fill", color: s.origin === "user" || s.edited ? "orange" : "green" };
      });
    }

    async _editSpotValue(sp) {
      const f = this.fs.fields.find((x) => x.name === sp.field);
      if (!f) return;
      const vals = TX.fill.values(this.session, this.fs);
      const inp = D.valueInput(f.type, _fmt(f, vals[f.name]), { class: "fv-input", placeholder: HOLDER[f.type] || "" });
      const n = this.session.spots.filter((s) => s.status === "accepted" && s.field === f.name).length;
      const content = el("div", { class: "fill-dlg" }, el("div", null, el("b", { text: f.label })),
        inp, n > 1 ? el("div", { class: "muted", text: `Trường này điền ở ${n} chỗ — sửa sẽ đổi cả ${n} chỗ (các chỗ khác cần xem lại).` }) : null);
      const ok = await D.dialog({ title: "Sửa giá trị", content, onOpen: () => inp.focus(),
        buttons: [{ label: "Huỷ", value: false, cancel: true }, { label: "Lưu", value: true, default: true, kind: "primary" }] });
      if (!ok) return;
      this._act(() => {
        const r = TX.fill.setValue(this.session, this.fs, f.name, D.inputValue(inp));
        if (!r.ok) throw new Error(r.error);
        for (const s of this.session.spots) if (s.field === f.name && s.id !== sp.id) delete s.reviewed;
        sp.reviewed = true;
        sp.edited = true;
      });
    }

    /** Mã đoạn ở bản đã điền -> đoạn gốc (null nếu là dòng bảng mới sinh). */
    _origPid(fpid, built) {
      for (const part of this.doc.parts) {
        for (let i = 0; i < part.model.paragraphs.length; i++) {
          const pid = `¶${part.prefix}${part.first + i}`;
          if (this._finalPid(pid, built) === fpid) return pid;
        }
      }
      return null;
    }
    /** Các chỗ đã điền trong 1 đoạn gốc: vị trí gốc [os, oe) và vị trí ở bản đã điền [fs, fe). */
    _editsIn(pid, built) {
      const placed = new Map(built.placed.map((x) => [x.id, x]));
      return this.session.spots.filter((a) => a.status === "accepted" && a.kind !== "row" && a.para === pid && placed.has(a.id)).map((a) => {
        const pl = placed.get(a.id);
        return { os: a.action === "insert_after" ? a.end : a.start, oe: a.end, fs: pl.start, fe: pl.end };
      });
    }
    /** Vùng chọn trên bản đã điền -> vị trí trong mẫu gốc (để thêm chỗ điền). */
    _origLoc(loc, built) {
      const pid = this._origPid(loc.para, built);
      if (!pid) throw new Error("Đoạn này là dòng bảng mới sinh từ danh sách — không thêm chỗ điền ở đây.");
      let shift = 0;
      for (const e of this._editsIn(pid, built)) {
        const inside = loc.start < e.fe && e.fs < loc.end || (loc.start === loc.end && loc.start > e.fs && loc.start < e.fe);
        if (inside) throw new Error("Vùng chọn nằm trong giá trị đã điền — dùng nút Sửa / Bỏ ở chỗ đó trong danh sách bên phải.");
        if (e.fe <= loc.start) shift += (e.fe - e.fs) - (e.oe - e.os);
      }
      return { para: pid, start: loc.start - shift, end: loc.end - shift };
    }
    /** Chỗ còn chờ (đỏ) -> dấu tô trên bản đã điền (dời theo các giá trị đã điền phía trước trong cùng đoạn). */
    _pendingMarks(built) {
      const out = [];
      for (const sp of this.session.spots) {
        if (sp.status !== "pending" || sp.kind === "row" || (sp.flags || []).some((f) => f === "not_found" || f === "ambiguous")) continue;
        let shift = 0;
        for (const e of this._editsIn(sp.para, built)) if (e.oe <= sp.start) shift += (e.fe - e.fs) - (e.oe - e.os);
        out.push({ id: sp.id, para: this._finalPid(sp.para, built), start: sp.start + shift, end: sp.end + shift, field: sp.field,
          reasons: sp.reasons || [], origin: sp.origin, color: "red" });
      }
      return out;
    }

    /** Một chỗ đã điền: Đúng · trường · giá trị đã ghi · nguồn · Sửa / Bỏ / đổi trường. */
    _doneItem(sp, built, placed, semW, ro) {
      const S = this.session;
      const fields = this.fs.fields.filter((f) => f.fill !== false && f.type !== "list");
      const f = sp.field && this.fs.fields.find((x) => x.name === sp.field);
      const pl = placed.get(sp.id);
      const m = pl && built.models[pl.part_file];
      const written = pl && m ? m.paragraphs[pl.i].text.slice(pl.start, pl.end) : null;
      const v = f && S.values[f.name];
      const srcTxt = !f ? "" : f.source === "derived" && !(v && v.origin === "user") ? `tự tính: ${f.derive}`
        : v ? (v.origin === "ai_pdf" ? `AI đọc ${v.pdf || "PDF"}` : v.origin === "saved" ? "Cấu hình" : v.pdf ? `user nhập (theo ${v.pdf})` : "user nhập") : "";
      const why = sp.origin === "user" ? "user thêm" : sp.origin === "memory" ? "nhớ từ lần trước" : sp.origin === "ai"
        ? [`AI ${sp.rule || ""}`.trim(), ...(sp.flags || []).map((x) => FLAG_VI[x] || x)].join(", ") : "code quét";
      const orange = sp.origin === "user" || sp.edited;
      const head = el("div", { class: "fsi-head" }, this._reviewBox(sp, ro, !pl),
        el("span", { class: `spot spot-${orange ? "orange" : (sp.flags || []).length ? "yellow" : "green"} fsi-id`, text: sp.id }),
        el("span", { class: "muted", text: sp.para }), el("span", { class: "muted grow fsi-why", text: why }));
      if (!ro) {
        if (f) head.append(D.button("Sửa", () => this._editSpotValue(sp), "soft fv-mini"));
        head.append(D.button("Bỏ", () => this._act(() => TX.fill.setSpot(S, this.fs, sp.id, { status: "rejected" })), "soft fv-mini"));
      }
      const item = el("div", { class: "fsi" + (sp.reviewed ? " done" : ""), dataset: { spot: sp.id } }, head);
      if (!ro && sp.action !== "delete") {
        const fsel = D.select([["", "— chọn trường —"], ...fields.map((x) => [x.name, x.label])], sp.field || "");
        fsel.addEventListener("change", () => this._act(() => TX.fill.setSpot(S, this.fs, sp.id, { field: fsel.value || null })));
        const ctl = el("div", { class: "fsi-ctl" }, fsel);
        const parts = f ? TX.fill_fields.parts(f.type) : [];
        if (parts.length > 1) {
          const psel = D.select(parts.map((x) => [x, PART_VI[x] || x]), sp.part || "full");
          psel.addEventListener("change", () => this._act(() => TX.fill.setSpot(S, this.fs, sp.id, { part: psel.value })));
          ctl.append(psel);
        }
        item.append(ctl);
      } else item.append(el("div", null, el("b", { text: f ? f.label + (sp.part && sp.part !== "full" ? ` (${PART_VI[sp.part]})` : "") : "Xoá chữ hướng dẫn" })));
      item.append(sp.action === "delete" ? el("div", { class: "fsi-quote" }, "Đã xoá: ", el("s", { text: sp.quote }))
        : el("div", { class: "fsi-val" + (written ? "" : " none"), text: written ? written.trim() : !f ? "chưa gán trường" : "chưa điền được — thiếu giá trị (quay lại bước 2)" }));
      if (srcTxt) item.append(el("div", { class: "muted fv-sub", text: "Nguồn: " + srcTxt }));
      for (const w of semW.filter((x) => x.spot === sp.id)) item.append(el("div", { class: "fv-warn", text: `AI nghi: ${w.msg}` }));
      item.addEventListener("click", (ev) => { if (!ev.target.closest("input,button,label,select")) this._selSpot(sp.id, "list"); });
      return item;
    }

    // ---------------------------------------------------------------- bước Duyệt bản điền (gộp chọn chỗ + duyệt, chốt 2026-12-14)
    _renderReview() {
      const S = this.session, ro = this._ro();
      const vals = TX.fill.values(S, this.fs);
      const built = TX.fill.build(S, this.fs, this.doc, { mode: "direct", keep_highlight: false, strip_yellow: false });
      const marks = [...this._placedMarks(built), ...this._rowMarks(built), ...this._pendingMarks(built)];
      const preview = el("div", { class: "fill-preview", dataset: { keep: "rev-prev" } }, renderDoc(this._previewDoc(built), marks));
      preview.addEventListener("click", (ev) => { const mk = ev.target.closest("[data-spot]"); if (mk) this._selSpot(mk.dataset.spot, "doc"); });
      const lost = (x) => (x.flags || []).some((f) => f === "not_found" || f === "ambiguous");
      const pending = S.spots.filter((x) => x.status === "pending" && x.kind !== "row").sort(_byDoc);
      const rows = S.spots.filter((x) => x.kind === "row" && x.status !== "rejected");
      const acc = S.spots.filter((x) => x.status === "accepted" && x.kind !== "row").sort(_byDoc);
      const accRows = rows.filter((x) => x.status === "accepted");
      const rejected = S.spots.filter((x) => x.status === "rejected");
      const placed = new Map(built.placed.map((x) => [x.id, x]));
      const semW = (S.semantic && S.semantic.warnings) || [];
      const list = el("div", { class: "fill-spot-list", dataset: { keep: "rev-list" } });
      const nPend = pending.length + rows.filter((x) => x.status === "pending").length;
      if (nPend) {
        const box = el("div", { class: "fill-grp fill-grp-todo" }, el("div", { class: "fill-grp-h", text: `Cần xử lý (${nPend})` }),
          el("div", { class: "muted small", text: (this.session.ai_calls || []).some((c) => c.kind === "locate" && c.ok) ? "Tag AI gắn mà code không đặt được vào văn bản. Chọn trường để điền, hoặc Bỏ." : "Chưa chạy AI — đây là các chỗ code quét thấy. Bấm Tìm bằng AI, hoặc chọn trường / Bỏ." }));
        for (const sp of pending) {
          const it = this._spotItem(sp, vals, ro);
          if (lost(sp) && sp.ai_text) it.append(el("div", { class: "muted fv-sub", text: "AI trả: " + sp.ai_text }));
          box.append(it);
        }
        for (const sp of rows.filter((x) => x.status === "pending")) box.append(this._rowItem(sp, ro, built));
        list.append(box);
      }
      if (accRows.length) {
        const box = el("div", { class: "fill-grp" }, el("div", { class: "fill-grp-h", text: `Bảng lặp (${accRows.length})` }));
        for (const sp of accRows) box.append(this._rowItem(sp, ro, built));
        list.append(box);
      }
      if (acc.length) {
        const box = el("div", { class: "fill-grp" }, el("div", { class: "fill-grp-h", text: `Đã điền (${acc.length})` }));
        for (const sp of acc) box.append(this._doneItem(sp, built, placed, semW, ro));
        list.append(box);
      }
      if (rejected.length) {
        const box = el("details", { class: "fill-grp" }, el("summary", { class: "fill-grp-h", text: `Đã bỏ (${rejected.length})` }));
        for (const sp of rejected) {
          if (sp.kind === "row") { box.append(this._rowItem(sp, ro, built)); continue; }
          const before = (sp.before || "").slice(-24);
          const it = el("div", { class: "fsi", dataset: { spot: sp.id } },
            el("div", { class: "fsi-head" }, el("span", { class: "spot spot-muted fsi-id", text: sp.id }), el("span", { class: "muted", text: sp.para }),
              el("span", { class: "grow" }),
              !ro && !lost(sp) ? D.button("Khôi phục", () => this._act(() => TX.fill.setSpot(S, this.fs, sp.id, { status: sp.field || sp.action === "delete" ? "accepted" : "pending" })), "soft fv-mini") : null),
            el("div", { class: "fsi-quote" }, before.length === 24 ? "…" + before : before, el("mark", { text: sp.quote || "▮" })));
          box.append(it);
        }
        list.append(box);
      }
      if ((S.locate_unsure || []).length) {
        const box = el("details", { class: "fill-grp" }, el("summary", { class: "fill-grp-h", text: `AI không chắc (${S.locate_unsure.length})` }));
        for (const u of S.locate_unsure) box.append(el("div", { class: "fsi" }, el("span", { class: "muted", text: u.para + " " }), el("mark", { text: u.quote || "▮" }),
          el("div", { class: "muted", text: u.reason || "" })));
        list.append(box);
      }
      if (!list.childNodes.length) list.append(el("div", { class: "fill-empty muted", text: "Chưa có chỗ điền nào. Bấm \"Tìm bằng AI…\", hoặc bôi chọn chữ trong bản xem trước rồi \"Thêm chỗ điền\"." }));

      const nAll = acc.length + accRows.length;
      const nDone = [...acc, ...accRows].filter((x) => x.reviewed).length;
      const bar = el("div", { class: "fill-toolbar" }, _chip(`${nDone}/${nAll} Đúng`, nAll && nDone === nAll ? "st-ok" : "st-warn"));
      if (nPend) bar.append(_chip(`${nPend} cần xử lý`, "st-err"));
      if (!ro) {
        const ai = this._aiReady();
        const located = (S.ai_calls || []).some((c) => c.kind === "locate" && c.ok);
        const fb = D.iconButton("search", located ? "Tìm lại bằng AI…" : "Tìm bằng AI…", () => this._locateDialog(), "soft");
        fb.disabled = !ai.ok;
        fb.title = ai.ok ? "Gửi văn bản mẫu ĐÃ CHE (lược mục Bên A) cho AI gắn tag chỗ điền — xem trước trước khi gửi" : ai.why;
        bar.append(fb);
        bar.append(D.iconButton("pen", "Thêm chỗ điền từ chữ đang bôi", () => this._addSpotFromSelection(preview, built), "soft"));
        const all = D.button("Xác nhận tất cả", () => this._act(() => {
          for (const x of acc) if (placed.has(x.id)) x.reviewed = true;
          for (const x of accRows) x.reviewed = true;
          S.decisions.push({ at: new Date().toISOString(), what: "spot.review_all", ref: null, from: null, to: acc.length });
        }), "primary");
        all.disabled = !this.reviewSeen || !nAll;
        all.title = "Bật sau khi đã cuộn xem hết danh sách bên phải";
        const seen = () => {
          if (list.scrollTop + list.clientHeight >= list.scrollHeight - 4) { this.reviewSeen = true; all.disabled = !nAll; }
        };
        list.addEventListener("scroll", seen);
        requestAnimationFrame(seen);
        bar.append(all);
        if (nPend) {
          bar.append(D.button(`Bỏ các chỗ còn chờ (${nPend})`, async () => {
            if (await D.confirm("Bỏ các chỗ còn chờ?", `${nPend} chỗ chưa điền sẽ được đánh dấu "Bỏ" (không điền).`)) this._act(() => TX.fill.rejectPending(S));
          }, "soft"));
        }
        if (ai.ok && nAll) {
          const sb = D.iconButton("search", S.semantic ? "Kiểm ngữ nghĩa lại…" : "Kiểm ngữ nghĩa bằng AI…", () => this._semanticDialog(), "soft");
          sb.title = "Gửi các câu đã điền ĐÃ CHE + tên trường; AI chỉ cảnh báo (vai trò Bên A/B, chức danh–người…), không sửa gì";
          bar.append(sb);
        }
      }
      if (S.semantic) bar.append(_chip(`AI: ${semW.length} cảnh báo / ${S.semantic.sent} chỗ`, semW.length ? "st-warn" : "st-ok"));
      bar.append(el("span", { class: "muted fill-legend" }, el("span", { class: "spot spot-green", text: "xanh" }), " đã điền · ",
        el("span", { class: "spot spot-orange", text: "cam" }), " user thêm / sửa · ", el("span", { class: "spot spot-red", text: "đỏ" }), " cần xử lý"));
      if (built.missing.length) bar.append(_chip(`${built.missing.length} chỗ thiếu giá trị`, "st-err"));
      this.body.append(bar, el("div", { class: "fill-split" }, preview, list));
      if (this.selSpot) requestAnimationFrame(() => this._selSpot(this.selSpot, "keep"));
    }

    /** Xem trước văn bản sẽ gửi kiểm ngữ nghĩa -> Gửi (§9 semantic; T060). */
    async _semanticDialog() {
      const S = this.session;
      let req;
      try { req = TX.fill.semanticRequest(S, this.fs, this.doc); } catch (e) { await D.error("Không chuẩn bị được", D.errText(e)); return; }
      if (!req.spots.length) { await D.error("Chưa có gì để kiểm", "Chưa có chỗ nào đã điền giá trị."); return; }
      TX.fill.markSemanticPreviewed(S, req);
      const st = TX.ai.settings();
      const content = el("div", { class: "fill-dlg fill-dlg-wide fill-send" },
        el("div", { class: "small", text: `Gửi tới ${TX.ai.adapters[st.provider].label} (${req.model}): ${req.chars.toLocaleString("vi-VN")} ký tự, ` +
          `${req.spots.length} chỗ đã điền, ${Object.keys(req.map).length} chỗ đã che. ` +
          (req.est && req.est.usd != null ? `Ước ≤ ${req.est.usd.toFixed(4)} USD.` : "Chưa có giá model — không ước được chi phí.") }));
      if (req.leaks.length) {
        content.append(el("div", { class: "fv-err", text: `Còn ${req.leaks.length} chỗ có thể là dữ liệu nhạy cảm chưa được che — KHÔNG gửi:` }),
          el("ul", null, ...req.leaks.slice(0, 20).map((l) => el("li", { text: `${l.type}: ${l.text}` }))));
      } else content.append(el("div", { class: "muted small", text: "AI chỉ nhận đúng văn bản dưới đây (giá trị đã che thành mã). Kết quả chỉ là cảnh báo, không sửa gì." }));
      content.append(el("pre", { class: "fill-send-pre", text: req.text }));
      const buttons = [{ label: "Đóng", value: false, cancel: true }];
      if (!req.leaks.length) buttons.push({ label: "Gửi", value: true, default: true, kind: "primary" });
      if (!(await D.dialog({ title: "Kiểm ngữ nghĩa — văn bản sẽ gửi cho AI", content, buttons }))) { await this._save(); return; }
      const b = D.busy("AI đang rà ngữ nghĩa…");
      let r;
      try { r = await TX.fill.semantic(S, this.fs, this.doc); }
      catch (e) { b.close(); await this._save(); this._render(); await D.error("AI chưa kiểm được", D.errText(e) + "\n\nVẫn duyệt tiếp được bằng tay."); return; }
      b.close();
      await this._save();
      this._render();
      D.toast(r.warnings.length ? `AI nghi ${r.warnings.length} chỗ — xem dòng "AI nghi" ở từng chỗ.` : "AI không thấy chỗ nào đáng ngờ.");
    }

    // ---------------------------------------------------------------- bước 5: checklist + xuất
    async _runCheck() {
      const b = D.busy("Đang dựng file và chạy checklist…");
      try {
        this.lastCheck = await TX.fill.check(this.session, this.fs, this.doc);
        await this._save();
      } catch (e) {
        this.lastCheck = { error: D.errText(e) };
      } finally { b.close(); }
      this._render();
    }

    async _exportDocx() {
      const r = this.lastCheck, S = this.session;
      if (!r || !r.bytes) return;
      const name = TX.fill.outName(S.template.name, "docx");
      const res = await TX.app.saveFile(name, DOCX_MIME, ".docx", "Word", async () => r.bytes);
      if (!res || res.how === "cancelled") return;
      TX.fill.markExported(S, this.fs, { name: res.fileName || name, sha256: await TX.docx.sha256(r.bytes), mode: r.built.mode });
      let mem = null;
      try { mem = await TX.fill.remember(S, this.fs, this.doc); } catch (e) { console.warn("Không nhớ được mẫu", e); }
      await this._save();
      let lg = "";
      try { lg = await this._writeLog(); } catch (e) { console.warn("Không ghi được log", e); lg = "không ghi được log: " + D.errText(e); }
      D.toast(`Đã xuất ${res.fileName || name}` + (mem ? ` — đã nhớ cách điền mẫu này (${mem.spots.length} chỗ)` : "") + `; ${lg}`);
      this._render();
    }

    /** Ghi log thẳng vào thư mục log (Cấu hình › Điền mẫu), không hỏi. Chưa chọn thư mục / không ghi được -> tải về. -> câu báo */
    async _writeLog() {
      const S = this.session;
      const log = await TX.fill.makeLog(S, this.fs, this.doc, this.lastCheck && this.lastCheck.built);
      const name = TX.fill.outName(S.template.name, "json");
      const text = JSON.stringify(log, null, 1);
      const r = await TX.fill.writeToLogDir(name, text);
      if (r.ok) return `log ${name} → thư mục ${r.folder}`;
      D.downloadBlob(name, new Blob([text], { type: "application/json" }));
      return r.why === "none" ? `log ${name} → Tải xuống (chưa chọn thư mục log ở Cấu hình)`
        : `log ${name} → Tải xuống (không ghi được vào thư mục ${r.folder}${r.why === "denied" ? ": chưa cấp quyền" : ""})`;
    }

    async _exportLog() { D.toast("Đã lưu " + await this._writeLog()); }

    async _exportReport() {
      const S = this.session, built = this.lastCheck && this.lastCheck.built;
      const name = TX.fill.outName(S.template.name, "xlsx").replace(/\.xlsx$/, "_mapping.xlsx");
      const res = await TX.app.saveFile(name, XLSX_MIME, ".xlsx", "Excel", () => TX.fill.report(S, this.fs, this.doc, built));
      if (res && res.how !== "cancelled") D.toast(`Đã xuất báo cáo ${res.fileName || name}`);
    }

    async _newSession() {
      const msg = this.session.output
        ? "Phiên hiện tại (đã xuất) sẽ được đóng. File đã xuất và log không bị ảnh hưởng."
        : "Phiên đang làm CHƯA XUẤT sẽ bị xoá hẳn: file đã nạp, giá trị đã duyệt, chỗ điền. Không hoàn tác được. " +
          "Cấu hình (Bên B, AI) và mẫu đã nhớ vẫn giữ.";
      if (!(await D.confirm("Bắt đầu phiên mới?", msg))) return;
      await TX.fill.clearSession();
      this.session = TX.fill.newSession(this.fs && this.fs.id);
      this.readsOpen = null;
      this.doc = null; this.scan = null; this.gateRes = null; this.lastCheck = null; this.docSrc = null; this.docText = null;
      this.pdfFiles.clear();
      this.excel = null; this.wb = null; this.prev = null; this.waitDocx = false; this.selSpot = null; this.reviewSeen = false;
      this.step = 0;
      await this._save();
      this._render();
      D.toast("Đã bắt đầu phiên mới.");
    }

    _scrollToPara(pid) {
      const p = this.body.querySelector(`.docv [data-para="${pid}"]`);
      if (!p) return;
      p.scrollIntoView({ block: "center", behavior: "smooth" });
      p.classList.add("docv-flash");
      setTimeout(() => p.classList.remove("docv-flash"), 1600);
    }

    _renderExport() {
      const S = this.session;
      const st = TX.fill.settings();
      if (!this.lastCheck) {
        this.body.append(el("div", { class: "fill-empty muted", text: "Đang chạy checklist…" }));
        setTimeout(() => this._runCheck(), 0);
        return;
      }
      if (this.lastCheck.error) {
        this.body.append(el("div", { class: "fill-guide" }, el("b", { text: "Không dựng được file: " + this.lastCheck.error }),
          D.button("Chạy lại", () => this._runCheck(), "soft")));
        return;
      }
      const setOpt = async (patch) => { await TX.fill.saveSettings(patch); this.lastCheck = null; this.session.checklist = null; this._render(); };
      const radio = (val, label) => {
        const r = el("input", { type: "radio", name: "fill-mode", value: val });
        r.checked = st.mode === val;
        r.addEventListener("change", () => setOpt({ mode: val }));
        return el("label", null, r, " " + label);
      };
      const check = (key, label) => {
        const c = el("input", { type: "checkbox" });
        c.checked = !!st[key];
        c.addEventListener("change", () => setOpt({ [key]: c.checked }));
        return el("label", null, c, " " + label);
      };
      const opts = el("div", { class: "card fill-card" },
        el("div", { class: "card-head" }, D.icon("gear", "head-ico"), el("span", { text: "Cách ghi vào file" })),
        el("div", { class: "fill-opts" }, radio("track", "Track Changes (người duyệt Accept/Reject được)"), radio("direct", "Ghi thẳng"),
          check("keep_highlight", "Giữ tô sáng chỗ đã điền"), check("strip_yellow", "Bỏ tô vàng ở chữ điền vào")));
      // checklist
      const list = this.lastCheck.list;
      const sum = TX.fill_check.summary(list);
      const tbl = el("table", { class: "fill-gate-tbl fill-ck-tbl" });
      for (const c of list) {
        const lv = LEVEL[c.level] || LEVEL.info;
        const td = el("td", null, el("b", { text: c.label }), c.block ? el("span", { class: "muted", text: " — chặn xuất" }) : null);
        if (c.items.length) {
          const ul = el("ul", { class: "fill-ck-items" });
          for (const it of c.items.slice(0, 50)) {
            const li = el("li", { class: it.level === "warn" && c.level === "error" ? "muted" : null }, it.msg);
            if (it.para) {
              const a = el("a", { text: ` → ${it.para}` });
              a.addEventListener("click", () => this._scrollToPara(this._finalPid(it.para, this.lastCheck.built)));
              li.append(a);
            }
            ul.append(li);
          }
          if (c.items.length > 50) ul.append(el("li", { class: "muted", text: `… và ${c.items.length - 50} mục khác` }));
          td.append(ul);
        }
        tbl.append(el("tr", { class: lv.cls }, el("td", { class: "lv" }, D.icon(lv.icon), lv.text), td));
      }
      const ckCard = el("div", { class: "card fill-card" },
        el("div", { class: "card-head" }, D.icon("shield", "head-ico"), el("span", { text: "Checklist" }),
          el("span", { class: "grow" }), D.button("Chạy lại", () => this._runCheck(), "soft fv-mini")), tbl);
      // xuất
      const g = TX.fill.can_advance(S, this.fs);
      const canExport = S.state === "S4" ? g.ok : !sum.blocked;
      const out = el("div", { class: "card fill-card" }, el("div", { class: "card-head" }, D.icon("download", "head-ico"), el("span", { text: "Xuất" })));
      if (sum.errors && !sum.blocked && S.state === "S4") {
        const f = el("input", { type: "checkbox" });
        f.checked = !!S.force_export;
        f.addEventListener("change", () => this._act(() => {
          S.force_export = f.checked;
          S.decisions.push({ at: new Date().toISOString(), what: "force_export", ref: null, from: !f.checked, to: f.checked });
        }));
        out.append(el("label", { class: "fill-force" }, f, ` Vẫn xuất dù checklist còn ${sum.errors} mục lỗi (tôi đã kiểm tay)`));
      }
      const bx = D.iconButton("download", "Xuất .docx", () => D.guard(bx, "Không xuất được", () => this._exportDocx()), "primary");
      bx.disabled = !canExport;
      const bl = D.iconButton("file", "Lưu lại log JSON", () => D.guard(bl, "Không xuất được log", () => this._exportLog()), "soft");
      bl.title = "Log tự lưu vào thư mục log (Cấu hình › Điền mẫu) mỗi lần xuất .docx; bấm để lưu thêm bản hiện tại";
      const br = D.iconButton("file", "Báo cáo mapping (.xlsx)", () => D.guard(br, "Không xuất được báo cáo", () => this._exportReport()), "soft");
      br.title = "Excel 1 trang: Chỗ · Đoạn (trích) · Trường · Giá trị · Nguồn · Tin cậy · Trạng thái";
      out.append(el("div", { class: "row fill-export-btns" }, bx, bl, br));
      if (!canExport) out.append(el("div", { class: "muted", text: sum.blocked ? "Có lỗi chặn xuất — file dựng ra không an toàn, cần sửa." : g.why || "" }));
      if (S.output) {
        out.append(el("div", { class: "fill-ok" }, D.icon("check"), `Đã xuất: ${S.output.name} (${S.output.mode === "track" ? "Track Changes" : "ghi thẳng"})`),
          el("div", { class: "row" }, D.button("Bắt đầu phiên mới", () => this._newSession(), "soft")));
      }
      const built = this.lastCheck.built;
      const flagged = new Set(list.flatMap((c) => c.items.map((x) => x.para)).filter(Boolean).map((p) => this._finalPid(p, built)));
      const docEl = renderDoc(this._previewDoc(built), [...this._placedMarks(built), ...this._rowMarks(built)]);
      for (const pid of flagged) { const p = docEl.querySelector(`[data-para="${pid}"]`); if (p) p.classList.add("docv-flag"); }
      this.body.append(el("div", { class: "fill-export" }, el("div", { class: "fill-export-side" }, opts, out, ckCard),
        el("div", { class: "fill-preview", dataset: { keep: "exp-prev" } }, docEl)));
    }

    // ---------------------------------------------------------------- khác
    onShow() { /* không cần làm gì */ }

    fileInfo() {
      if (!this.doc && !this.waitDocx) return null;
      return { name: this.doc ? this.doc.name : this.docSrc.name, pdfs: this.session.pdfs.length,
        spots: this.scan ? this.scan.spots.length : 0, state: this.session.state };
    }

    debugApi() {
      return {
        fillTab: this,
        fillStep: () => ({ step: this.step, id: STEPS[this.step].id, state: this.session.state }),
        fillLoadWord: (name, ab) => this._loadWord(new Uint8Array(ab), name),
        fillLoadPdf: (name, ab) => this._loadPdf(new Uint8Array(ab), name),
        fillReadAll: () => this._readAll(this.session.pdfs.filter((r) => r.profile)),
        fillLocate: () => this._locateDialog(),
        fillSemantic: () => this._semanticDialog(),
        fillExport: () => this._exportDocx(),
        fillReport: () => this._exportReport(),
        fillRecall: () => this._recalling,
        fillCaptures: () => this.session.pdfs.map((r) => ({ name: r.name, profile: r.profile, px: r.capture && r.capture.px, error: r.capture && r.capture.error,
          read: r.read && { ok: r.read.ok, error: r.read.error } })),
        fillConfirm: () => this._confirmWord(),
        fillNext: () => this.next(),
        fillLoadExcel: (name, ab) => this._setExcel({ name, size: ab.byteLength, bytes: new Uint8Array(ab) }),
        fillList: (field, patch) => this._act(() => {
          const f = this.fs.fields.find((x) => x.name === field);
          const l = this.session.lists.find((x) => x.field === field);
          this._listLoad(f, Object.assign({}, l ? l.excel : {}, patch || {}));
        }),
        fillApproveList: (field) => this._act(() => TX.fill.approveList(this.session, field, true)),
        fillLists: () => this.session.lists.map((l) => ({ field: l.field, n: l.rows ? l.rows.length : 0, dropped: l.dropped_count, error: l.error,
          approved: l.approved, skipped: !!l.skipped, map: l.excel && l.excel.map, header_row: l.excel && l.excel.header_row })),
        fillGo: (i) => this.go(i),
        fillNewSession: () => this._newSession(),
        fillSetValue: (name, raw) => this._act(() => TX.fill.setValue(this.session, this.fs, name, raw, { pdf: null })),
        fillConfirmValues: () => this._act(() => TX.fill.confirmValues(this.session)),
        fillSkipList: (name) => this._act(() => TX.fill.skipList(this.session, name, true)),
        fillSpot: (id, patch) => this._act(() => TX.fill.setSpot(this.session, this.fs, id, patch)),
        fillRejectPending: () => this._act(() => TX.fill.rejectPending(this.session)),
        fillReviewAll: () => this._act(() => { for (const s of this.session.spots) if (s.status === "accepted") s.reviewed = true; }),
        fillRunCheck: () => this._runCheck(),
        fillCheck: () => this.lastCheck && this.lastCheck.list ? this.lastCheck.list.map((c) => [c.id, c.level, c.items.length]) : null,
        fillExportBytes: () => this.lastCheck && this.lastCheck.bytes ? Array.from(this.lastCheck.bytes) : null,
        fillSpots: () => this.session.spots.map((s) => ({ id: s.id, para: s.para, quote: s.quote, status: s.status, field: s.field, action: s.action })),
        fillState: () => ({
          state: this.session.state, step: this.step, waitDocx: this.waitDocx,
          template: this.session.template && { name: this.session.template.name, confirmed: this.session.template.confirmed },
          gate: this.gateRes ? this.gateRes.items.map((i) => [i.id, i.level]) : null,
          spots: this.scan ? this.scan.spots.length : 0, rows: this.scan ? this.scan.rows.length : 0,
          pdfs: this.session.pdfs.map((p) => [p.name, p.pages, p.profile]),
          next: !this.btnNext.disabled,
        }),
      };
    }
  }

  FillTab.STEPS = STEPS;
  UI.FillTab = FillTab;
  UI.fillPreview = { renderDoc, renderPara };
})(globalThis.TX);
