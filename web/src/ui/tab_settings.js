/* Tab Cấu hình — chỉ để XEM (người dùng chốt 2026-11-24):
 *   1) Các lần chạy gần đây
 *   2) Quy tắc đặc thù: tóm tắt bằng văn bản, chỉ đọc (không hiện/sửa special_rules.json)
 *   3) Điền mẫu (spec SPEC_DIEN_MAU.md §10.2, §20.3): thông tin cố định Bên B + bộ trường (xuất/nhập/sửa JSON) — sửa được.
 *   4) AI (spec §10.2, CONTRACT §1a): bật/tắt (mặc định tắt), key, model, kiểm kết nối, bảng giá, giới hạn/ngày — sửa được.
 *      Key không vào file sao lưu, không hiện lại đầy đủ (chỉ 4 ký tự cuối).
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
      if (TX.ai) {
        const a = card("AI", "Mặc định tắt. Chỉ dùng ở tab Điền mẫu; chỉ gửi khi bạn bấm Gửi. Key và chi tiêu không vào file sao lưu.");
        this.aiBox = a.body;
        a.card.classList.add("settings-ai");
        col.appendChild(a.card);
      }
    }

    refresh() {
      this._fillHistory();
      this._fillRules();
      if (this.fillBox) this._fillFill();
      if (this.aiBox) this._fillAI();
    }

    // ---------------------------------------------------------------- AI
    _fillAI() {
      const box = this.aiBox, A = TX.ai;
      D.clear(box);
      const s = A.settings();
      const changed = () => { UI.bus.emit("ai-changed"); };

      // bật/tắt
      const on = el("input", { type: "checkbox", props: { checked: !!s.enabled } });
      on.addEventListener("change", () => D.guard(null, "Không lưu được", async () => {
        if (on.checked && !s.notice_seen) {
          const ok = await D.confirm("Bật AI?", "Khi bạn bấm Gửi ở tab Điền mẫu, công cụ gửi tới nhà cung cấp AI đã chọn " +
            "(api.anthropic.com hoặc generativelanguage.googleapis.com):\n• ảnh vùng đầu trang 1 của PDF — KHÔNG che;\n" +
            "• văn bản mẫu Word đã che dữ liệu nhạy cảm.\nKhông gửi gì khi chưa bấm Gửi. Tắt AI bất cứ lúc nào ở đây.");
          if (!ok) { on.checked = false; return; }
        }
        await A.saveSettings({ enabled: on.checked, notice_seen: s.notice_seen || on.checked });
        changed(); this._fillAI();
      }));
      box.append(el("label", { class: "ai-toggle" }, on, el("b", { text: " Bật AI" }),
        el("span", { class: "muted small", text: s.enabled ? "  — đang bật, chỉ gửi khi bạn bấm Gửi" : "  — đang tắt, không gửi dữ liệu ra ngoài" })));

      // nhà chính / dự phòng
      const ids = Object.keys(A.adapters);
      const prov = el("select", null, ...ids.map((id) => el("option", { value: id, text: A.adapters[id].label, props: { selected: s.provider === id } })));
      const fb = el("select", null, el("option", { value: "", text: "Không" }),
        ...ids.map((id) => el("option", { value: id, text: A.adapters[id].label, props: { selected: s.fallback === id } })));
      const grid = el("div", { class: "ai-grid" },
        el("label", { text: "Nhà cung cấp chính" }), prov, el("label", { text: "Dự phòng (khi nhà chính lỗi)" }), fb);
      box.append(grid);

      // từng nhà: key + model + kiểm kết nối
      const models = {};
      for (const id of ids) {
        const ad = A.adapters[id], ki = A.keyInfo(id);
        const sec = el("div", { class: "ai-prov" });
        sec.append(el("div", { class: "subtitle", text: ad.label }));
        const key = el("input", { type: "password", placeholder: ki.has ? `đã có key ${ki.tail}` : "dán API key", autocomplete: "off", spellcheck: "false" });
        const show = D.button("Hiện", () => { key.type = key.type === "password" ? "text" : "password"; show.textContent = key.type === "password" ? "Hiện" : "Ẩn"; }, "soft");
        const rem = el("select", null, el("option", { value: "1", text: "Lưu trên máy này", props: { selected: ki.remembered } }),
          el("option", { value: "0", text: "Chỉ phiên này", props: { selected: ki.has && !ki.remembered } }));
        const saveKey = D.button("Lưu key", () => D.guard(saveKey, "Không lưu được key", async () => {
          if (!key.value.trim()) throw new Error("Chưa nhập key.");
          await A.setKey(id, key.value, { remember: rem.value === "1" });
          key.value = ""; D.toast("Đã lưu key."); changed(); this._fillAI();
        }), "primary");
        const delKey = ki.has ? D.button("Xoá key", () => D.guard(delKey, "Không xoá được", async () => {
          await A.setKey(id, ""); D.toast("Đã xoá key."); changed(); this._fillAI();
        }), "danger") : null;
        sec.append(el("div", { class: "row ai-key" }, key, show, rem, saveKey, delKey));
        if (id === "gemini") sec.append(el("div", { class: "fv-warn small", text: "Gói miễn phí của Gemini: Google có thể dùng dữ liệu gửi lên. Dùng key có bật thanh toán cho tài liệu thật." }));

        const dl = el("datalist", { id: `ai-models-${id}` });
        const model = el("input", { type: "text", value: s.models[id] || ad.defaultModel || "", list: `ai-models-${id}`, placeholder: "tên model (gõ hoặc tải danh sách)" });
        models[id] = model;
        // đổi model là lưu ngay (trước đây phải bấm "Lưu cấu hình AI" — dễ quên, đọc ảnh vẫn dùng model cũ)
        model.addEventListener("change", () => D.guard(null, "Không lưu được model", async () => {
          const v = model.value.trim();
          if (v === (A.settings().models[id] || "")) return;
          await A.saveSettings({ models: Object.assign({}, A.settings().models, { [id]: v }) });
          D.toast(`Đã lưu model ${ad.label}: ${v || "(trống)"}`); changed();
        }));
        const load = D.button("Tải danh sách model", () => D.guard(load, "Không tải được danh sách", async () => {
          const list = await A.listModels(id);
          D.clear(dl);
          for (const m of list.filter((x) => x.vision)) dl.append(el("option", { value: m.id, text: m.label }));
          D.toast(`${list.length} model.`);
        }), "soft");
        const res = el("span", { class: "muted small" });
        const tst = D.button("Kiểm kết nối", () => D.guard(tst, "Không kiểm được", async () => {
          res.textContent = "đang kiểm…";
          const r = await A.test(id, model.value.trim());
          res.textContent = r.ok ? `✓ kết nối được (${r.ms} ms${r.model ? ", " + r.model : ""})` : `✗ ${r.error}`;
          res.className = "small " + (r.ok ? "ok-text" : "fv-err");
        }), "soft");
        if (!ki.has) { load.disabled = true; tst.disabled = true; }
        sec.append(el("div", { class: "row ai-model" }, el("label", { text: "Model" }), model, dl, load, tst, res));
        box.append(sec);
      }

      // bảng giá + giới hạn
      const priceModels = [...new Set([...Object.keys(A.DEFAULT_PRICES), ...Object.keys(s.prices), ...Object.values(s.models).filter(Boolean)])];
      const pin = new Map();
      const rows = priceModels.map((m) => {
        const p = A.price(m) || {};
        const i = el("input", { type: "number", min: "0", step: "0.01", value: p.in != null ? String(p.in) : "" });
        const o = el("input", { type: "number", min: "0", step: "0.01", value: p.out != null ? String(p.out) : "" });
        pin.set(m, { i, o });
        return el("tr", null, el("td", { text: m }), el("td", null, i), el("td", null, o));
      });
      box.append(el("div", { class: "subtitle", text: "Bảng giá (USD / 1 triệu token) — dùng để ước chi phí và chặn theo giới hạn" }),
        el("table", { class: "hist-table ai-prices" }, el("thead", null, el("tr", null, el("th", { text: "Model" }), el("th", { text: "Vào" }), el("th", { text: "Ra" }))),
          el("tbody", null, ...rows)));
      const u = A.usage();
      const lim = el("input", { type: "number", min: "0", step: "0.1", value: String(s.daily_usd) });
      box.append(el("div", { class: "row ai-limit" }, el("label", { text: "Giới hạn chi tiêu/ngày (USD)" }), lim,
        el("span", { class: "muted small", text: `Hôm nay: ${u.calls} lần gọi, ≈ ${u.usd.toFixed(4)} USD` +
          (u.unpriced ? ` (+${u.unpriced} lần chưa có giá)` : "") + ". Nên đặt thêm giới hạn ở trang quản lý của nhà cung cấp." })));

      const save = D.button("Lưu cấu hình AI", () => D.guard(save, "Không lưu được", async () => {
        const prices = {};
        for (const [m, x] of pin) {
          const i = x.i.value.trim(), o = x.o.value.trim();
          if (!i && !o) continue;
          if (!(+i >= 0) || !(+o >= 0) || i === "" || o === "") throw new Error(`Giá của ${m}: cần đủ 2 số ≥ 0.`);
          const d = A.DEFAULT_PRICES[m];
          if (!d || d.in !== +i || d.out !== +o) prices[m] = { in: +i, out: +o };
        }
        const mm = {};
        for (const id of ids) mm[id] = models[id].value.trim();
        const fbv = fb.value && fb.value !== prov.value ? fb.value : null;
        await A.saveSettings({ provider: prov.value, fallback: fbv, models: mm, daily_usd: +lim.value, prices });
        D.toast("Đã lưu cấu hình AI."); changed(); this._fillAI();
      }), "primary");
      box.append(el("div", { class: "row" }, save));
    }

    // ---------------------------------------------------------------- Điền mẫu
    _fillFill() {
      const box = this.fillBox;
      D.clear(box);
      // --- thông tin cố định (nguồn saved), gộp theo tên trường của mọi bộ trường
      const byName = new Map();
      for (const fs of TX.fill.fieldsets()) for (const f of fs.fields || []) if (f.source === "saved" && !byName.has(f.name)) byName.set(f.name, f);
      const saved = TX.fill.savedValues();
      box.append(el("div", { class: "subtitle", text: "Thông tin nhà thầu (Bên B) và giấy ủy quyền" }));
      const form = el("div", { class: "fill-saved" });
      const inputs = new Map();
      for (const f of byName.values()) {
        const inp = D.valueInput(f.type, saved[f.name] || "", { placeholder: f.required ? "bắt buộc" : "không bắt buộc" });
        const msg = el("div", { class: "fv-err" });
        inputs.set(f.name, { inp, msg, f });
        form.append(el("label", { class: "fill-saved-lbl", text: f.label }), el("div", null, inp, msg));
      }
      const save = D.button("Lưu thông tin Bên B", () => D.guard(save, "Không lưu được", async () => {
        const vals = {};
        let bad = 0;
        for (const [name, x] of inputs) {
          x.msg.textContent = "";
          const v = D.inputValue(x.inp).trim();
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
        el("span", { class: "muted small", text: "Giá trị này tự điền ở bước 2, không cần xác nhận và không sửa ở đó — muốn đổi thì sửa tại đây." })));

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

      // --- thư mục lưu log: chọn 1 lần, log ghi thẳng vào đây khi xuất (không hỏi nơi lưu)
      box.append(el("div", { class: "subtitle", text: "Thư mục lưu log" }));
      const dir = TX.fill.logDir();
      const canPick = typeof window.showDirectoryPicker === "function";
      const pick = D.iconButton("folder", dir ? "Đổi thư mục…" : "Chọn thư mục…", () => D.guard(pick, "Không chọn được thư mục", async () => {
        let h;
        try { h = await window.showDirectoryPicker({ id: "toolexcel-fill-log", mode: "readwrite" }); }
        catch (e) { if (e && e.name === "AbortError") return; throw e; }
        await TX.fill.setLogDir(h);
        if (!TX.fill.logDir()) throw new Error("Trình duyệt không cho nhớ thư mục (nơi lưu dữ liệu không phải IndexedDB) — log sẽ tải về Tải xuống.");
        D.toast(`Log sẽ lưu vào thư mục ${h.name}.`);
        this._fillFill();
      }), "soft");
      pick.disabled = !canPick;
      const unset = dir ? D.button("Bỏ", () => D.guard(unset, "Không bỏ được", async () => { await TX.fill.setLogDir(null); this._fillFill(); }), "soft") : null;
      box.append(el("div", { class: "row fill-logdir" },
        el("span", { class: "grow fill-pdf-name" }, D.icon("folder"), " ", dir ? dir.name : "Chưa chọn"), pick, unset),
        el("div", { class: "muted small", text: !canPick ? "Trình duyệt này không chọn được thư mục — log tải về thư mục Tải xuống." :
          "Mỗi lần xuất .docx, log .json tự ghi vào thư mục này, không hỏi. Lần đầu mỗi phiên trình duyệt có thể hỏi cho phép ghi " +
          "(chọn \"Cho phép mỗi lần truy cập\" để không hỏi lại). Chưa chọn thư mục thì log tải về Tải xuống." }));

      // --- mẫu đã nhớ (§6.7)
      const mem = TX.fill.memory();
      box.append(el("div", { class: "subtitle", text: `Mẫu đã nhớ (${mem.length}/${TX.fill.MEMORY_MAX})` }),
        el("div", { class: "muted small", text: "Lưu sau mỗi lần xuất .docx: vị trí chỗ điền + tên trường (không lưu giá trị). " +
          "Gặp lại đúng mẫu đó với bộ trường chưa đổi thì tự điền lại ở bước Duyệt bản điền, không gọi AI. Quá 200 mẫu thì bỏ mẫu lâu không dùng nhất." }));
      const useMem = el("input", { type: "checkbox" });
      useMem.checked = !!TX.fill.settings().use_memory;
      useMem.addEventListener("change", () => D.guard(null, "Không lưu được", async () => {
        await TX.fill.saveSettings({ use_memory: useMem.checked });
        D.toast(useMem.checked ? "Đã bật dùng mẫu đã nhớ." : "Đã tắt mẫu đã nhớ — mỗi lần chạy như mẫu mới.");
      }));
      box.append(el("label", { class: "row fill-mem-toggle" }, useMem,
        el("span", null, el("b", { text: "Dùng mẫu đã nhớ" }), el("span", { class: "muted small", text: " — tắt: không nạp lại cách điền cũ và không ghi nhớ khi xuất (mỗi lần chạy như mẫu mới)." }))));
      const useRes = el("input", { type: "checkbox" });
      useRes.checked = !!TX.fill.settings().restore_session;
      useRes.addEventListener("change", () => D.guard(null, "Không lưu được", async () => {
        await TX.fill.saveSettings({ restore_session: useRes.checked });
        D.toast(useRes.checked ? "Mở lại tool sẽ khôi phục phiên đang làm." : "Mở lại tool sẽ bắt đầu phiên mới.");
      }));
      box.append(el("label", { class: "row fill-mem-toggle" }, useRes,
        el("span", null, el("b", { text: "Mở lại phiên đang làm" }), el("span", { class: "muted small", text: " — tắt: mỗi lần mở / tải lại tool là phiên mới, không tự chạy bước nào." }))));
      const mrows = el("div", { class: "fill-fs-list fill-mem-list" });
      const day = (x) => (x ? new Date(x).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "");
      const fsName = (id) => (TX.fill.fieldset(id) || { name: id }).name;
      for (const m of mem) {
        const del = D.button("Xoá", () => D.guard(del, "Không xoá được", async () => {
          await TX.fill.forget(m.fingerprint, m.fieldset_id);
          this._fillFill();
        }), "soft");
        mrows.append(el("div", { class: "fill-fs-row" },
          el("div", { class: "grow" }, el("b", { text: m.name }),
            el("div", { class: "muted small", text: `${fsName(m.fieldset_id)} · ${m.spots.length} chỗ` + (m.rows && m.rows.length ? ` + ${m.rows.length} bảng lặp` : "") +
              ` · lưu ${day(m.saved_at)} · dùng ${day(m.used_at)} · vân tay ${m.fingerprint.slice(0, 8)}` })),
          del));
      }
      if (!mem.length) mrows.append(el("div", { class: "muted small", text: "Chưa có mẫu nào." }));
      const clr = D.button("Xoá hết mẫu đã nhớ", () => D.guard(clr, "Không xoá được", async () => {
        if (!(await D.confirm("Xoá hết mẫu đã nhớ?", `${mem.length} mẫu sẽ phải tìm chỗ điền lại từ đầu.`))) return;
        await TX.fill.forget(null);
        this._fillFill();
      }), "danger");
      clr.disabled = !mem.length;
      box.append(mrows, el("div", { class: "row" }, clr));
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
