/* Cửa sổ chính — bản JS của src/ui/main_window.py: 3 tab, thanh trạng thái, khởi động, báo lỗi chung. */
(function (TX) {
  "use strict";
  const UI = TX.ui;
  const D = UI.dom;

  const STORAGE_SHORT = { indexeddb: "IndexedDB", localstorage: "localStorage", memory: "chỉ bộ nhớ — đóng trang là mất" };

  // ---------------------------------------------------------------- lỗi chung
  const errbar = () => document.getElementById("errbar");
  function showError(msg) {
    const bar = errbar();
    if (!bar) return;
    D.clear(bar);
    bar.append(D.el("span", { class: "err-icon", text: "‼" }),
      D.el("span", { class: "err-msg", text: msg }),
      D.button("Đóng", () => { bar.hidden = true; }));
    bar.hidden = false;
  }
  // Thông báo vô hại của trình duyệt, không phải lỗi của tool (Safari phát khi bảng đổi kích thước).
  const BENIGN = /ResizeObserver loop/i;
  window.addEventListener("error", (ev) => {
    const m = ev.error ? D.errText(ev.error) : (ev.message || "Lỗi không rõ");
    if (BENIGN.test(m)) { ev.preventDefault(); return; }
    if (!ev.error && /^Script error\.?$/i.test(m)) {
      // trình duyệt che chi tiết lỗi của script nạp từ file:// (Safari, web/index.html)
      showError("Lỗi: trình duyệt không cho xem chi tiết lỗi (Script error). Hãy mở bản dist/ToolExcel.html để thấy lỗi cụ thể.");
      return;
    }
    showError("Lỗi: " + m);
  });
  window.addEventListener("unhandledrejection", (ev) => {
    showError("Lỗi: " + D.errText(ev.reason));
  });

  // ---------------------------------------------------------------- khung
  const state = { tabs: {}, current: "compare", ready: false };

  function statusBar() {
    const sb = document.getElementById("statusbar");
    if (!sb || !state.ready) return;
    const i = TX.app.info() || {};
    D.clear(sb);
    // nhãn nhỏ có biểu tượng màu; "chạy hoàn toàn trên máy này…" nằm ở Disclaimer bên phải (shell.html)
    const pill = (cls, ico, label, value) => D.el("span", { class: "sb-pill " + cls }, ico,
      D.el("span", { class: "sb-lbl", text: label }), D.el("b", { text: value }));
    const dot = D.el("span", { class: "sb-dot" });
    // tab SearchPDF: thông tin CỐ ĐỊNH của file đang mở (tên, số trang, loại ký tự) — người dùng chốt 2026-12-03
    if (state.current === "pdf" && state.tabs.pdf) {
      const f = state.tabs.pdf.fileInfo();
      if (!f) { sb.append(pill("sb-pdf sb-muted", D.icon("file"), "Chưa mở file PDF", "")); return; }
      sb.append(
        pill("sb-pdf sb-name", D.icon("pdf"), "File PDF:", f.name),
        pill("sb-pdf", D.icon("file"), "Số trang:", `${f.pages} trang`),
        pill("sb-pdf" + (f.kind === "scan" ? " sb-caution" : ""), D.icon(f.kind === "scan" ? "info" : "check"), "Loại ký tự:",
          f.kind === "scan" ? "Ảnh scan (không có chữ)" : f.kind === "tcvn3" ? "TCVN3 → Unicode" : "Unicode"));
      return;
    }
    if (state.current === "fill" && state.tabs.fill) {
      const f = state.tabs.fill.fileInfo();
      if (!f) {
        sb.append(pill("sb-pdf sb-muted", D.icon("file"), "Chưa chọn file Word mẫu", ""),
          pill("sb-pdf" + (aiState().on ? "" : " sb-muted"), D.icon("shield"), "AI:", aiState().text));
        return;
      }
      sb.append(
        pill("sb-pdf sb-name", D.icon("file"), "Mẫu:", f.name),
        pill("sb-pdf", D.icon("pdf"), "PDF:", String(f.pdfs)),
        pill("sb-pdf", D.icon("search"), "Chỗ có thể cần điền:", String(f.spots)),
        pill("sb-pdf" + (aiState().on ? "" : " sb-muted"), D.icon("shield"), "AI:", aiState().text));
      return;
    }
    sb.append(
      pill("sb-master", D.icon("database"), "Master:", `${i.productCount || 0} sản phẩm`),
      pill("sb-alias", D.icon("check"), "Cặp tên đã duyệt:", String(i.aliasCount || 0)),
      pill("sb-store" + (i.storage === "memory" ? " sb-warn" : ""), dot, "Dữ liệu lưu:",
        STORAGE_SHORT[i.storage] || i.storage || "—"));
  }

  /** Trạng thái AI cho thanh dưới + Disclaimer (spec §10.2). */
  function aiState() {
    const s = TX.ai ? TX.ai.settings() : { enabled: false };
    if (!s.enabled) return { on: false, text: "tắt" };
    const a = TX.ai.adapters[s.provider];
    return { on: true, text: `${a ? a.label.split(" ")[0] : s.provider} ${s.models[s.provider] || ""}`.trim() };
  }
  function disclaimer() {
    const t = document.querySelector("#disclaimer .disc-text");
    if (!t) return;
    const a = aiState();
    D.clear(t);
    t.append(D.el("b", { text: "Disclaimer: " }), a.on
      ? `Tool do Trump viết, chạy trên máy này. AI: bật (${a.text}) — chỉ gửi khi bạn bấm Gửi ở tab Điền mẫu.`
      : "Tool do Trump viết, chạy hoàn toàn trên máy này, không gởi dữ liệu đi đâu.");
  }

  function switchTab(name) {
    state.current = name;
    document.querySelectorAll(".tabs .tab").forEach((b) => {
      const on = b.dataset.tab === name;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", String(on));
    });
    document.querySelectorAll(".pane").forEach((p) => p.classList.toggle("active", p.id === "pane-" + name));
    if (!state.ready) return;
    if (name === "master") state.tabs.master.refresh();
    if (name === "settings") state.tabs.settings.refresh();
    if (name === "pdf") state.tabs.pdf.onShow();
    if (name === "fill") state.tabs.fill.onShow();
    if (name === "compare") state.tabs.compare.table.vt.layout();
    if (name === "master") state.tabs.master.vt.layout();
    statusBar();
  }

  /** Ô bị cắt "…" trên 3 bảng (kết quả, ứng viên, master; cả bảng lịch sử chạy): rê chuột hiện TOÀN BỘ nội dung ô.
   *  Tooltip sẵn có của ô (vd lý do đối chiếu) giữ lại, hiện bên dưới. Ô không bị cắt giữ nguyên như cũ.
   *  Bảng ảo dùng lại phần tử ô khi cuộn -> tính lại mỗi lần rê chuột. */
  const TIP_CELLS = ".vt-cell, table.cands td, table.hist-table td";
  function autoTip(ev) {
    const c = ev.target && ev.target.closest ? ev.target.closest(TIP_CELLS) : null;
    if (!c || c.querySelector("input, select, textarea")) return;
    const full = (c.textContent || "").trim();
    const cut = c.scrollWidth > c.clientWidth + 1;
    if (c.title !== (c.dataset.autotip || "")) c.dataset.orig = c.title || "";    // tooltip do bảng tự đặt
    const orig = c.dataset.orig || "";
    const want = cut && full ? (orig && orig !== full ? `${full}\n\n${orig}` : full) : orig;
    if (want) c.title = want; else c.removeAttribute("title");
    c.dataset.autotip = want;
  }
  UI.autoTip = autoTip;

  async function boot() {
    document.addEventListener("mouseover", autoTip, true);
    document.querySelectorAll(".tabs .tab").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
    // biểu tượng cho logo + tab (chỉ trang trí)
    const disc = document.querySelector(".disc-ico");
    if (disc && !disc.firstChild) disc.appendChild(D.icon("shield"));
    const logo = document.querySelector(".brand-logo");
    if (logo && !logo.firstChild) logo.appendChild(D.icon("excel"));
    const TAB_ICON = { compare: "scale", master: "database", pdf: "file", fill: "pen", settings: "gear" };
    document.querySelectorAll(".tabs .tab").forEach((b) => {
      if (TAB_ICON[b.dataset.tab] && !b.querySelector("svg")) b.prepend(D.icon(TAB_ICON[b.dataset.tab]));
    });
    const loading = document.getElementById("loading");
    const setLoading = (t) => { const e = document.getElementById("loading-text"); if (e) e.textContent = t; };
    if (!TX.app || typeof TX.app.init !== "function") {
      setLoading("Thiếu phần ứng dụng (TX.app) — bản dựng bị lỗi.");
      showError("Không khởi động được: thiếu TX.app.");
      return;
    }
    try {
      await TX.app.init();
    } catch (e) {
      console.error(e);
      setLoading("Không khởi động được.");
      showError("Không khởi động được: " + D.errText(e));
      return;
    }
    try {
      state.tabs.compare = new UI.CompareTab(document.getElementById("pane-compare"));
      state.tabs.master = new UI.MasterTab(document.getElementById("pane-master"));
      state.tabs.settings = new UI.SettingsTab(document.getElementById("pane-settings"));
      state.tabs.pdf = new UI.PdfTab(document.getElementById("pane-pdf"));
      state.tabs.fill = new UI.FillTab(document.getElementById("pane-fill"));
    } catch (e) {
      console.error(e);
      setLoading("Lỗi dựng giao diện.");
      showError("Lỗi dựng giao diện: " + D.errText(e));
      return;
    }
    state.ready = true;
    loading.remove();
    UI.bus.on("data-changed", () => {
      if (state.current === "master") state.tabs.master.refresh();
      state.tabs.settings.refresh();
      statusBar();
    });
    UI.bus.on("run-done", statusBar);
    UI.bus.on("pdf-changed", statusBar);
    UI.bus.on("fill-changed", statusBar);
    UI.bus.on("ai-changed", () => { statusBar(); disclaimer(); });
    disclaimer();
    Object.assign(UI.debug, state.tabs.compare.debugApi(), state.tabs.master.debugApi(), state.tabs.pdf.debugApi(),
      state.tabs.fill.debugApi(), {
      tab: switchTab,
      settings: state.tabs.settings,
      ready: true,
    });
    switchTab("compare");
    statusBar();
  }

  UI.main = { boot, switchTab, showError, state };
  UI.debug = UI.debug || {};
  UI.ready = boot();
})(globalThis.TX);
