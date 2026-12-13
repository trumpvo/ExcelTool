/* Tab Cấu hình — chỉ để XEM (người dùng chốt 2026-11-24):
 *   1) Các lần chạy gần đây
 *   2) Quy tắc đặc thù: tóm tắt bằng văn bản, chỉ đọc (không hiện/sửa special_rules.json)
 *   3) Điền mẫu (spec SPEC_DIEN_MAU.md §10.2, §20.3): thông tin cố định Bên B + bộ trường (xuất/nhập/sửa JSON) — sửa được.
 * Các mục khác (cách lưu file, sao lưu/khôi phục, master gốc, phiên bản…) không hiện trên giao diện.
 * TX.app vẫn giữ các hàm đó.
 */
(function (TX) {
  "use strict";
  const UI = TX.ui;
  const D = UI.dom;
  const { el } = D;

  function card(title, hint) {
    const body = el("div", { class: "card-body" });
    const c = el("div", { class: "card settings-card" }, el("div", { class: "title", text: title }),
      hint ? el("div", { class: "muted small", text: hint }) : null, body);
    return { card: c, body };
  }

  function table(headers, rows, cls) {
    const t = el("table", { class: "hist-table" + (cls ? " " + cls : "") });
    t.appendChild(el("thead", null, el("tr", null, ...headers.map((x) => el("th", { text: x })))));
    const b = el("tbody");
    for (const r of rows) {
      b.appendChild(el("tr", null, ...r.map((x) => {
        const s = x === undefined || x === null ? "" : String(x);
        return el("td", { text: s, title: s });
      })));
    }
    t.appendChild(b);
    return el("div", { class: "hist-wrap" }, t);
  }

  class SettingsTab {
    constructor(root) {
      this.root = root;
      this._build();
    }

    _build() {
      const r = this.root;
      r.classList.add("tab-settings");
      const col = el("div", { class: "settings-col settings-single" });
      r.appendChild(col);

      const h = card("Các lần chạy gần đây", "10 lần đối chiếu gần nhất trên máy này, mới nhất ở trên.");
      this.histBox = h.body;
      col.appendChild(h.card);

      const s = card("Quy tắc đặc thù", "Chỉ để đọc. Quy tắc đi kèm công cụ; muốn thay đổi hãy liên hệ người quản lý công cụ.");
      this.rulesBox = s.body;
      col.appendChild(s.card);

      if (TX.fill) {
        const f = card("Điền mẫu", "Thông tin cố định tự điền vào mọi hợp đồng, và bộ trường dùng ở tab Điền mẫu. Có trong file sao lưu.");
        this.fillBox = f.body;
        f.card.classList.add("settings-fill");
        col.appendChild(f.card);
      }
    }

    refresh() {
      this._fillHistory();
      this._fillRules();
      if (this.fillBox) this._fillFill();
    }

    // ---------------------------------------------------------------- Điền mẫu
    _fillFill() {
      const box = this.fillBox;
      D.clear(box);
      // --- thông tin cố định (nguồn saved), gộp theo tên trường của mọi bộ trường
      const byName = new Map();
      for (const fs of TX.fill.fieldsets()) for (const f of fs.fields || []) if (f.source === "saved" && !byName.has(f.name)) byName.set(f.name, f);
      const saved = TX.fill.savedValues();
      box.append(el("div", { class: "subtitle", text: "Thông tin nhà thầu (Bên B)" }));
      const form = el("div", { class: "fill-saved" });
      const inputs = new Map();
      for (const f of byName.values()) {
        const inp = el("input", { type: "text", value: saved[f.name] || "", placeholder: f.required ? "bắt buộc" : "không bắt buộc" });
        const msg = el("div", { class: "fv-err" });
        inputs.set(f.name, { inp, msg, f });
        form.append(el("label", { class: "fill-saved-lbl", text: f.label }), el("div", null, inp, msg));
      }
      const save = D.button("Lưu thông tin Bên B", () => D.guard(save, "Không lưu được", async () => {
        const vals = {};
        let bad = 0;
        for (const [name, x] of inputs) {
          x.msg.textContent = "";
          const v = x.inp.value.trim();
          if (!v) continue;
          const errs = TX.fill_fields.validate(Object.assign({}, x.f, { required: false }), v).filter((e) => e.level === "error");
          if (errs.length) { x.msg.textContent = errs[0].msg; bad++; continue; }
          vals[name] = v;
        }
        if (bad) throw new Error(`${bad} ô sai định dạng — sửa rồi lưu lại.`);
        await TX.fill.setSavedValues(vals);
        D.toast("Đã lưu thông tin Bên B.");
      }), "primary");
      box.append(form, el("div", { class: "row" }, save,
        el("span", { class: "muted small", text: "Giá trị này được đổ sẵn ở bước 2 (vẫn cần bấm xác nhận mỗi lần)." })));

      // --- bộ trường
      box.append(el("div", { class: "subtitle", text: "Bộ trường" }));
      const rows = el("div", { class: "fill-fs-list" });
      for (const fs of TX.fill.fieldsets()) {
        const custom = TX.fill.isCustom(fs.id), preset = TX.fill.isPreset(fs.id);
        const kind = custom ? (preset ? "đã sửa từ bộ có sẵn" : "của bạn") : "có sẵn";
        const exp = D.button("Xuất JSON", () => D.downloadBlob(`bo_truong_${fs.id}.json`,
          new Blob([JSON.stringify(fs, null, 2)], { type: "application/json" })), "soft");
        const edit = D.button("Sửa JSON…", () => this._editFieldset(fs), "soft");
        const del = custom ? D.button(preset ? "Về bản có sẵn" : "Xoá", () => D.guard(del, "Không xoá được", async () => {
          if (!(await D.confirm("Xoá bộ trường?", preset ? `Bỏ bản đã sửa của "${fs.name}", dùng lại bản có sẵn?` : `Xoá bộ trường "${fs.name}"?`))) return;
          await TX.fill.deleteFieldset(fs.id);
          this._fillFill();
        }), "danger") : null;
        rows.append(el("div", { class: "fill-fs-row" },
          el("div", { class: "grow" }, el("b", { text: fs.name }),
            el("div", { class: "muted small", text: `${fs.id} · ${(fs.fields || []).length} trường · ${(fs.profiles || []).length} loại giấy tờ PDF · ${kind}` })),
          exp, edit, del));
      }
      const imp = D.iconButton("folder", "Nhập bộ trường từ JSON…", () => D.guard(imp, "Không nhập được", async () => {
        const file = await D.pickFile(".json,application/json");
        if (!file) return;
        let obj;
        try { obj = JSON.parse(await file.text()); } catch (e) { throw new Error("File không phải JSON hợp lệ."); }
        const list = Array.isArray(obj && obj.fieldsets) ? obj.fieldsets : [obj];
        for (const fs of list) await TX.fill.saveFieldset(fs);
        D.toast(`Đã nhập ${list.length} bộ trường.`);
        this._fillFill();
      }), "soft");
      box.append(rows, el("div", { class: "row" }, imp));
    }

    async _editFieldset(fs) {
      const ta = el("textarea", { class: "fill-json", spellcheck: "false" });
      ta.value = JSON.stringify(fs, null, 2);
      const msg = el("div", { class: "fv-err" });
      const content = el("div", { class: "fill-dlg fill-dlg-wide" },
        el("div", { class: "muted small", text: "Sửa trường (name, label, type, source, required, description, derive…), hồ sơ PDF (profiles) và quy tắc. Lưu = bản của bạn, thay bản có sẵn cùng id." }),
        ta, msg);
      for (;;) {
        const ok = await D.dialog({ title: `Sửa bộ trường — ${fs.name}`, content,
          buttons: [{ label: "Huỷ", value: false, cancel: true }, { label: "Lưu", value: true, kind: "primary" }] });
        if (!ok) return;
        try {
          const obj = JSON.parse(ta.value);
          await TX.fill.saveFieldset(obj);
          D.toast("Đã lưu bộ trường.");
          this._fillFill();
          return;
        } catch (e) { msg.textContent = e instanceof SyntaxError ? "JSON sai cú pháp: " + e.message : D.errText(e); }
      }
    }

    _fillHistory() {
      D.clear(this.histBox);
      let hist = [];
      try { hist = TX.app.runHistory() || []; } catch (_e) { hist = []; }
      if (!hist.length) {
        this.histBox.appendChild(el("div", { class: "muted", text: "Chưa có lần chạy nào." }));
        return;
      }
      hist = hist.slice().sort((x, y) => (Number(y.runId) || 0) - (Number(x.runId) || 0));   // mới nhất trước
      const sum = (a, b) => (a === undefined && b === undefined ? undefined : (a || 0) + (b || 0));
      const rows = hist.slice(0, 10).map((x) => {
        const c = x.counts || {}, src = x.source || {};
        // 4 nhóm như bảng kết quả: Tìm thấy tên -> Cần duyệt, Thiếu thông tin -> Không khớp
        return [x.runId, D.fmtTime(x.at), `${src.name || ""}${src.sheet ? " / " + src.sheet : ""}`,
          c.MATCH, sum(c.REVIEW, c.FOUND_NAME), sum(c.NO_MATCH, c.INCOMPLETE), c.ERROR];
      });
      this.histBox.appendChild(table(["Lần", "Lúc", "File", "Khớp", "Cần duyệt", "Không khớp", "Lỗi"], rows));
    }

    /** Tóm tắt quy tắc đặc thù cho người đọc — dựng từ quy tắc đang dùng + master (không hiện JSON). */
    _fillRules() {
      const box = this.rulesBox;
      D.clear(box);
      let rules = null, master = [];
      try { rules = TX.app.getSpecialRules(); } catch (_e) { rules = null; }
      try { master = TX.app.searchMaster("", "", 100000) || []; } catch (_e) { master = []; }
      if (!rules || !rules.rule) {
        box.appendChild(el("div", { class: "muted", text: "Không có quy tắc đặc thù nào." }));
        return;
      }
      const byCode = new Map(master.map((m) => [String(m.ProductCode), m]));
      const special = master.filter((m) => m.IsSpecial);
      const reps = Array.isArray(rules.representatives) ? rules.representatives : [];

      const p = (t) => el("p", { class: "rules-text", text: t });
      box.append(
        el("div", { class: "subtitle", text: "1. Sản phẩm đối chiếu theo quy tắc riêng" }),
        p(`Có ${special.length} sản phẩm trong master (chủ yếu mỹ phẩm, thực phẩm chức năng, vitamin tổng hợp) ` +
          "không đối chiếu theo cách thông thường. Với các sản phẩm này:"),
        el("ul", { class: "rules-list" },
          el("li", { text: "Dòng input chỉ cần trùng MỘT hoạt chất của sản phẩm là sản phẩm được đưa ra làm ứng viên." }),
          el("li", { text: "Hàm lượng KHÔNG được kiểm tra (số ở cột hàm lượng của các sản phẩm này thường là quy cách: 30 viên, 7g, 200ml…)." }),
          el("li", { text: "Kết quả luôn là “Cần duyệt” — công cụ không tự kết luận Khớp; người dùng phải xem và xác nhận." })),
        p("Danh sách sản phẩm áp dụng:"),
        special.length
          ? table(["Mã SP", "Tên sản phẩm", "Hoạt chất (master)"],
            special.map((m) => [m.ProductCode, m.ProductName, m.ActiveIngredient || "(không có hoạt chất)"]), "rules-table")
          : el("div", { class: "muted", text: "Không có sản phẩm nào trong master hiện tại thuộc quy tắc này." }));

      if (reps.length) {
        box.append(
          el("div", { class: "subtitle", text: "2. Sản phẩm so theo tên chung" }),
          p("Một số sản phẩm có thành phần phức tạp nhưng hồ sơ mời thầu thường ghi bằng tên chung. " +
            "Các sản phẩm dưới đây được so như thể master ghi theo tên chung đó (vẫn kiểm tra tên và hàm lượng bình thường):"),
          table(["Mã SP", "Tên sản phẩm", "Được so như"], reps.map((r) => {
            const m = byCode.get(String(r.product));
            const as = [r.name, r.strength, r.pack ? `quy cách ${r.pack}` : ""].filter(Boolean).join(" · ");
            return [r.product, m ? m.ProductName : "(không có trong master)", as];
          }), "rules-table"));
      }
    }
  }

  UI.SettingsTab = SettingsTab;
})(globalThis.TX);
