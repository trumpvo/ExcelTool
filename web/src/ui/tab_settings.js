/* Tab Cấu hình — thay src/ui/tab_settings.py. Bản web KHÔNG còn AI; thay bằng:
 * cách lưu file xuất, sao lưu & khôi phục dữ liệu, khôi phục master gốc, xem/nạp special_rules.json,
 * phiên bản & nơi lưu dữ liệu, lịch sử chạy gần đây.
 */
(function (TX) {
  "use strict";
  const UI = TX.ui;
  const D = UI.dom;
  const { el, button } = D;

  const STORAGE_VN = {
    indexeddb: "IndexedDB của trình duyệt (lưu bền trên máy này, theo từng trình duyệt)",
    localstorage: "localStorage của trình duyệt (dung lượng hạn chế — nên sao lưu định kỳ)",
    memory: "CHỈ TRONG BỘ NHỚ — đóng trang là mất thay đổi. Hãy sao lưu trước khi đóng.",
  };

  function card(title, hint) {
    const body = el("div", { class: "card-body" });
    const c = el("div", { class: "card settings-card" }, el("div", { class: "title", text: title }),
      hint ? el("div", { class: "muted small", text: hint }) : null, body);
    return { card: c, body };
  }

  class SettingsTab {
    constructor(root) {
      this.root = root;
      this._build();
    }

    _build() {
      const r = this.root;
      r.classList.add("tab-settings");
      const cols = el("div", { class: "settings-cols" });
      const left = el("div", { class: "settings-col" });
      const right = el("div", { class: "settings-col" });
      cols.append(left, right);
      r.appendChild(cols);

      // --- xuất báo cáo -------------------------------------------------
      const ex = card("Xuất báo cáo", "Cách lưu file Excel kết quả khi bấm Export.");
      const canAsk = typeof window.showSaveFilePicker === "function";
      this.rbAsk = el("input", { type: "radio", name: "saveMode", value: "ask" });
      this.rbDl = el("input", { type: "radio", name: "saveMode", value: "download" });
      if (!canAsk) this.rbAsk.disabled = true;
      for (const rb of [this.rbAsk, this.rbDl]) rb.addEventListener("change", () => this._saveMode());
      ex.body.append(
        el("label", { class: "radio" }, this.rbAsk, " Hỏi nơi lưu mỗi lần (chọn thư mục và tên file)"),
        el("label", { class: "radio" }, this.rbDl, " Tải thẳng về thư mục Tải xuống của trình duyệt"));
      if (!canAsk) {
        ex.body.appendChild(el("div", { class: "muted small",
          text: "Trình duyệt này không hỗ trợ hộp chọn nơi lưu — file luôn được tải về." }));
      }
      this.lbMsg = el("div", { class: "muted small ok-msg" });
      ex.body.appendChild(this.lbMsg);
      left.appendChild(ex.card);

      // --- sao lưu --------------------------------------------------------
      const bk = card("Sao lưu & khôi phục dữ liệu",
        "Một file JSON chứa toàn bộ: master, các cặp tên đã duyệt (alias), quy tắc đặc thù, cấu hình và lịch sử chạy. " +
        "Dùng để chuyển sang máy/trình duyệt khác hoặc phòng khi xoá dữ liệu trình duyệt.");
      this.btnBackup = button("Sao lưu dữ liệu…", () => this._backup(), "primary");
      this.btnRestore = button("Khôi phục từ file sao lưu…", () => this._restore());
      bk.body.appendChild(el("div", { class: "row" }, this.btnBackup, this.btnRestore));
      left.appendChild(bk.card);

      // --- master gốc -------------------------------------------------------
      const rs = card("Master gốc",
        "Đưa danh sách sản phẩm, alias và quy tắc đặc thù về bản gốc đi kèm công cụ (bỏ mọi lần nạp master trước đó).");
      this.btnReset = button("Khôi phục master gốc…", () => this._reset(), "danger");
      rs.body.appendChild(el("div", { class: "row" }, this.btnReset));
      left.appendChild(rs.card);

      // --- thông tin --------------------------------------------------------
      const inf = card("Phiên bản & nơi lưu dữ liệu");
      this.infoBox = el("table", { class: "kv info-kv" });
      inf.body.appendChild(this.infoBox);
      this.histBox = el("div", { class: "hist" });
      inf.body.appendChild(this.histBox);
      left.appendChild(inf.card);

      // --- special rules ----------------------------------------------------
      const sr = card("Quy tắc đặc thù (special_rules.json)",
        "Danh sách hoạt chất / mã sản phẩm được đối chiếu theo quy tắc riêng. Có thể sửa trực tiếp rồi bấm Áp dụng, " +
        "hoặc nạp một file special_rules.json. Áp dụng xong master được chuẩn hoá lại.");
      this.lbRules = el("div", { class: "muted small" });
      this.taRules = el("textarea", { class: "rules mono", spellcheck: "false", wrap: "off" });
      this.btnApply = button("Áp dụng nội dung đã sửa", () => this._applyRules(), "primary");
      this.btnLoadRules = button("Nạp file…", () => this._loadRules());
      this.btnSaveRules = button("Tải về", () => this._downloadRules());
      this.btnRevert = button("Hoàn tác sửa", () => this._fillRules());
      sr.body.append(this.lbRules, this.taRules,
        el("div", { class: "row" }, this.btnApply, this.btnRevert, el("span", { class: "grow" }), this.btnLoadRules, this.btnSaveRules));
      sr.card.classList.add("rules-card");
      right.appendChild(sr.card);
    }

    refresh() {
      const s = TX.app.getSettings() || {};
      const canAsk = typeof window.showSaveFilePicker === "function";
      const mode = s.saveMode === "download" || !canAsk ? "download" : "ask";
      this.rbAsk.checked = mode === "ask";
      this.rbDl.checked = mode === "download";
      this._fillInfo();
      this._fillRules();
    }

    _fillInfo() {
      const i = TX.app.info() || {};
      const ri = i.rulesInfo || {};
      const ii = i.importInfo;
      const verEl = document.querySelector("meta[name='tx-build']");
      const rows = [
        ["Phiên bản", `${i.version || TX.VERSION || ""}` + (verEl ? `  ·  bản dựng ${verEl.content}` : "")],
        ["Nơi lưu dữ liệu", (STORAGE_VN[i.storage] || String(i.storage || "—")) +
          (i.storageError ? `\nLý do: ${i.storageError}` : "")],
        ["Master", `${i.productCount || 0} sản phẩm` + (ii ? ` · nạp lúc ${D.fmtTime(ii.ImportedAt)} · ${ii.SourceName || ""}` : "")],
        ["Cặp tên đã duyệt", String(i.aliasCount || 0)],
        ["Quy tắc đặc thù", ri.id !== undefined
          ? `${ri.id || "—"} · ${ri.activeIngredients || 0} hoạt chất · ${ri.productCodes || 0} mã SP · ${ri.representatives || 0} đại diện`
          : "—"],
        ["Ngưỡng đối chiếu", "khớp ≥ 0.97 · cần duyệt ≥ 0.80"],
      ];
      D.clear(this.infoBox);
      const tb = el("tbody");
      for (const [k, v] of rows) {
        const td = el("td", { text: v });
        if (k === "Nơi lưu dữ liệu" && i.storage === "memory") td.classList.add("danger-text");
        tb.appendChild(el("tr", null, el("td", { class: "k", text: k }), td));
      }
      this.infoBox.appendChild(tb);

      D.clear(this.histBox);
      let hist = [];
      try { hist = TX.app.runHistory() || []; } catch (_e) { hist = []; }
      if (!hist.length) return;
      this.histBox.appendChild(el("div", { class: "subtitle", text: `Các lần chạy gần đây (${hist.length})` }));
      const t = el("table", { class: "hist-table" });
      t.appendChild(el("thead", null, el("tr", null, ...["RunId", "Lúc", "File", "Khớp", "Cần duyệt", "Tìm thấy tên", "Thiếu TT", "Không khớp", "Lỗi"]
        .map((x) => el("th", { text: x })))));
      const b = el("tbody");
      hist = hist.slice().sort((x, y) => (Number(y.runId) || 0) - (Number(x.runId) || 0));   // mới nhất trước
      for (const h of hist.slice(0, 10)) {
        const c = h.counts || {}, src = h.source || {};
        b.appendChild(el("tr", null, ...[h.runId, D.fmtTime(h.at), `${src.name || ""}${src.sheet ? " / " + src.sheet : ""}`,
          c.MATCH, c.REVIEW, c.FOUND_NAME, c.INCOMPLETE, c.NO_MATCH, c.ERROR]
          .map((x) => { const t = x === undefined || x === null ? "" : String(x); return el("td", { text: t, title: t }); })));
      }
      t.appendChild(b);
      this.histBox.appendChild(el("div", { class: "hist-wrap" }, t));
    }

    _fillRules() {
      let rules = null;
      try { rules = TX.app.getSpecialRules(); } catch (e) { rules = null; }
      this.taRules.value = rules ? JSON.stringify(rules, null, 2) : "";
      const ri = (TX.app.info() || {}).rulesInfo || {};
      this.lbRules.textContent = ri.id !== undefined
        ? `Đang dùng: ${ri.id || "—"} · ${ri.activeIngredients || 0} hoạt chất · ${ri.productCodes || 0} mã SP · ${ri.representatives || 0} đại diện`
        : "";
    }

    async _saveMode() {
      const mode = this.rbAsk.checked ? "ask" : "download";
      try {
        await TX.app.saveSettings({ saveMode: mode });
        this.lbMsg.textContent = "Đã lưu.";
        setTimeout(() => { this.lbMsg.textContent = ""; }, 2500);
      } catch (e) {
        D.error("Không lưu được cấu hình", D.errText(e));
      }
    }

    async _backup() {
      await D.guard(this.btnBackup, "Sao lưu thất bại", async () => {
        const r = await TX.app.exportBackup();
        if (r && r.fileName && r.how !== "cancelled") {
          D.toast(r.how === "download" ? `Đã tải về: ${r.fileName}` : `Đã sao lưu: ${r.fileName}`, "ok");
        }
      });
    }

    async _restore(given) {
      const f = given || await D.pickFile(".json,application/json");
      if (!f) return;
      const ok = await D.confirm("Khôi phục dữ liệu",
        `Thay TOÀN BỘ dữ liệu hiện tại (master, alias, quy tắc, cấu hình) bằng nội dung file:\n${f.name}?`,
        "Khôi phục", "Huỷ");
      if (!ok) return;
      const b = D.busy("Đang khôi phục…");
      try { await TX.app.importBackup(f); } catch (e) {
        b.close();
        return D.error("Khôi phục thất bại", D.errText(e));
      }
      b.close();
      UI.bus.emit("data-changed");
      D.info("Đã khôi phục", "Dữ liệu đã được khôi phục từ file sao lưu.");
    }

    async _reset() {
      const ok = await D.confirm("Khôi phục master gốc",
        "Đưa master về bản gốc đi kèm công cụ?\n\nDanh sách sản phẩm, các cặp tên đã duyệt (alias) và quy tắc đặc thù " +
        "trở về bản gốc. Cấu hình và lịch sử chạy được giữ nguyên.\n\nNên sao lưu dữ liệu trước.", "Khôi phục", "Huỷ");
      if (!ok) return;
      const b = D.busy("Đang khôi phục master gốc…");
      try { await TX.app.resetToSeed(); } catch (e) {
        b.close();
        return D.error("Không khôi phục được", D.errText(e));
      }
      b.close();
      UI.bus.emit("data-changed");
      D.toast("Đã khôi phục master gốc.", "ok");
    }

    async _setRules(obj, label) {
      const b = D.busy("Đang áp dụng quy tắc và chuẩn hoá lại master…");
      try { await TX.app.setSpecialRules(obj); } catch (e) {
        b.close();
        return D.error("Quy tắc không hợp lệ", D.errText(e));
      }
      b.close();
      UI.bus.emit("data-changed");
      D.toast(`Đã áp dụng quy tắc đặc thù${label ? " từ " + label : ""}.`, "ok");
    }
    async _applyRules() {
      let obj;
      try { obj = JSON.parse(this.taRules.value); } catch (e) {
        return D.error("JSON không hợp lệ", `Nội dung không phải JSON hợp lệ:\n${e.message}`);
      }
      const ok = await D.confirm("Áp dụng quy tắc", "Áp dụng nội dung đã sửa và chuẩn hoá lại master?");
      if (ok) await this._setRules(obj, "");
    }
    async _loadRules(given) {
      const f = given || await D.pickFile(".json,application/json");
      if (!f) return;
      let obj;
      try { obj = JSON.parse(await f.text()); } catch (e) {
        return D.error("JSON không hợp lệ", `${f.name}:\n${e.message}`);
      }
      const ok = await D.confirm("Nạp quy tắc", `Thay quy tắc đặc thù bằng nội dung file:\n${f.name}?`);
      if (ok) await this._setRules(obj, f.name);
    }
    _downloadRules() {
      let rules;
      try { rules = TX.app.getSpecialRules(); } catch (e) { return D.error("Lỗi", D.errText(e)); }
      D.downloadBlob("special_rules.json", new Blob([JSON.stringify(rules, null, 2) + "\n"], { type: "application/json" }));
    }
  }

  UI.SettingsTab = SettingsTab;
})(globalThis.TX);
