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
  window.addEventListener("error", (ev) => {
    const m = ev.error ? D.errText(ev.error) : (ev.message || "Lỗi không rõ");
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
    sb.append(
      D.el("span", { text: `Master: ${i.productCount || 0} sản phẩm` }),
      D.el("span", { class: "sep", text: "|" }),
      D.el("span", { text: `Cặp tên đã duyệt: ${i.aliasCount || 0}` }),
      D.el("span", { class: "sep", text: "|" }),
      D.el("span", { class: i.storage === "memory" ? "danger-text" : "",
        text: `Dữ liệu lưu: ${STORAGE_SHORT[i.storage] || i.storage || "—"}` }),
      D.el("span", { class: "sep", text: "|" }),
      D.el("span", { text: "Chạy hoàn toàn trên máy này, không gửi dữ liệu đi đâu" }));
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
    if (name === "compare") state.tabs.compare.table.vt.layout();
    if (name === "master") state.tabs.master.vt.layout();
    statusBar();
  }

  async function boot() {
    document.querySelectorAll(".tabs .tab").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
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
    Object.assign(UI.debug, state.tabs.compare.debugApi(), state.tabs.master.debugApi(), {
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
