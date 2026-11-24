/* Giao diện chung — bản JS của src/ui/style.py (màu theo trạng thái, nhãn tiếng Việt)
 * + bộ công cụ DOM nhỏ dùng cho mọi tab (tạo phần tử, hộp thoại, chọn file, tải file).
 *
 * KHÔNG dùng innerHTML với dữ liệu từ file người dùng: mọi chữ đi qua textContent.
 */
(function (TX) {
  "use strict";
  const M = TX.models;
  const UI = TX.ui || (TX.ui = {});

  // ---------------------------------------------------------------- style.py
  const ST_MATCH = "MATCH", ST_REVIEW = "REVIEW", ST_FOUND = "FOUND_NAME", ST_INCOMPLETE = "INCOMPLETE",
    ST_NO_MATCH = "NO_MATCH", ST_ERROR = "ERROR";

  // Thứ tự NHÓM khi sắp xếp mặc định: chắc chắn nhất lên trước, lỗi xuống cuối
  // Giao diện chỉ còn 4 nhóm (style.py). Lõi vẫn giữ 6 trạng thái — xem view_status.
  const STATUS_ORDER = [ST_MATCH, ST_REVIEW, ST_NO_MATCH, ST_ERROR];
  const MERGED_INTO = { [ST_FOUND]: ST_REVIEW, [ST_INCOMPLETE]: ST_NO_MATCH };
  const STATUS_RANK = {};
  STATUS_ORDER.forEach((s, i) => { STATUS_RANK[s] = i; });

  // label · icon · nền cả dòng (rất nhạt) · nền ô trạng thái · chữ ô trạng thái
  const STATUS_INFO = {
    [ST_MATCH]: { label: "Khớp", icon: "✔", row: "#f1faf4", cell: "#c9eed6", fg: "#14532d" },
    [ST_REVIEW]: { label: "Cần duyệt", icon: "❓", row: "#fffbea", cell: "#ffe49a", fg: "#713f12" },
    [ST_FOUND]: { label: "Tìm thấy tên", icon: "🔎", row: "#fff6ec", cell: "#ffd3a8", fg: "#7c2d12" },
    [ST_INCOMPLETE]: { label: "Thiếu thông tin", icon: "⚠", row: "#f3f6ff", cell: "#c7d4f7", fg: "#1e3a8a" },
    [ST_NO_MATCH]: { label: "Không khớp", icon: "✖", row: "#ffffff", cell: "#f6cccc", fg: "#7f1d1d" },
    [ST_ERROR]: { label: "Lỗi", icon: "‼", row: "#f4f4f5", cell: "#d4d4d8", fg: "#27272a" },
  };

  const CONFIRMED_BG = "#d4f0dc";     // người dùng đã xác nhận
  const REJECTED_BG = "#e4e4e7";      // người dùng đã loại

  const _FINAL_VN = {
    [ST_MATCH]: "Khớp", [ST_NO_MATCH]: "Không khớp", [ST_ERROR]: "Lỗi",
    "TÌM THẤY TÊN – CẦN ĐÁNH GIÁ": "Chờ xác nhận", "CHỜ XÁC NHẬN": "Chờ xác nhận",
    "INPUT THIẾU THÔNG TIN": "Không khớp", "ĐÃ XÁC NHẬN": "Đã xác nhận",
    "ĐÃ LOẠI": "Đã loại", "ĐỂ SAU": "Để sau",
  };

  /** Mã trạng thái -> nhãn có biểu tượng. Mã lạ giữ nguyên. */
  /** Trạng thái để HIỂN THỊ / gom nhóm / lọc / đếm (style.py: view_status).
   *  Người dùng Xác nhận -> Khớp; Loại -> Không khớp. Trạng thái gốc (res.status) giữ nguyên cho file xuất
   *  và để "Bỏ quyết định" đưa dòng về nhóm cũ. */
  function view_status(res) {
    if (res.status === ST_REVIEW || res.status === ST_FOUND || res.status === ST_NO_MATCH) {
      if (res.review_decision === "ACCEPT") return ST_MATCH;
      if (res.review_decision === "REJECT") return ST_NO_MATCH;
    }
    return Object.prototype.hasOwnProperty.call(MERGED_INTO, res.status) ? MERGED_INTO[res.status] : res.status;
  }

  function vn_status(code) {
    const i = Object.prototype.hasOwnProperty.call(STATUS_INFO, code) ? STATUS_INFO[code] : null;
    return i ? `${i.icon} ${i.label}` : (code == null ? "" : String(code));
  }

  /** 'Kết quả cuối' -> nhãn gọn. */
  function vn_final(label) {
    return Object.prototype.hasOwnProperty.call(_FINAL_VN, label) ? _FINAL_VN[label] : label;
  }

  const _WARN_VN = {
    COUNT_MISMATCH: "Số tên hoạt chất và số hàm lượng không khớp nhau",
    NO_QUANTITY: "Không đọc được hàm lượng",
    NO_NAME: "Không tách được tên hoạt chất",
    NOT_A_NUMBER: "Có số không đọc được",
    COLUMN_CONFLICT: "Cột hoạt chất và cột hàm lượng mâu thuẫn nhau",
    AMOUNT_FROM_STRENGTH_COLUMN: "Hai cột ghi khác nhau — đã lấy theo cột hàm lượng",
    SLASH_AMBIGUOUS: "Dấu '/' chưa rõ là nồng độ hay dấu tách",
    AMBIGUOUS_MIXED_SEPARATOR: "Lẫn ',' và '.' làm dấu thập phân",
    AMBIGUOUS_3DIGIT_AFTER_COMMA: "Số dạng '750,000' — 750 hay 750 nghìn?",
    TIER_D_NEEDS_REVIEW: "Chuỗi mô tả tự do — cần xem lại",
    PACK_SIZE_EXTRACTED: "Đã tách quy cách đóng gói ra khỏi hàm lượng",
    FREEFORM_ACCEPTED_BY_VALIDATION: "Chuỗi mô tả tự do — đã qua kiểm tra hợp lý",
  };

  /** Cảnh báo -> câu tiếng Việt dễ hiểu (chỉ để HIỂN THỊ; file Export giữ nguyên bản gốc). */
  function vn_warning(w) {
    w = TX.py.strip(w || "");
    if (Object.prototype.hasOwnProperty.call(_WARN_VN, w)) return _WARN_VN[w];
    for (const tag of ["[SPECIAL_ANY_ONE] "]) {
      if (w.startsWith(tag)) return w.slice(tag.length);
    }
    return w;
  }

  UI.style = {
    ST_MATCH, ST_REVIEW, ST_FOUND, ST_INCOMPLETE, ST_NO_MATCH, ST_ERROR,
    STATUS_ORDER, STATUS_RANK, STATUS_INFO, CONFIRMED_BG, REJECTED_BG,
    vn_status, vn_final, vn_warning, view_status,
  };
  if (M && M.ST_FOUND !== ST_FOUND) console.warn("TX.models và ui/style.js lệch mã trạng thái");

  // ---------------------------------------------------------------- DOM
  /**
   * el("div", {class:"x", text:"chữ", title, style:{...}, on:{click:fn}, attrs:{...}, props:{...}}, ...con)
   * Con là Node, chuỗi (thành text node), hoặc null/false (bỏ qua). Không bao giờ parse HTML.
   */
  function el(tag, opts, ...children) {
    const e = document.createElement(tag);
    if (opts) {
      for (const k of Object.keys(opts)) {
        const v = opts[k];
        if (v === undefined || v === null) continue;
        if (k === "class") e.className = v;
        else if (k === "text") e.textContent = v;
        else if (k === "title") e.title = v;
        else if (k === "style") Object.assign(e.style, v);
        else if (k === "on") for (const ev of Object.keys(v)) e.addEventListener(ev, v[ev]);
        else if (k === "attrs") for (const a of Object.keys(v)) e.setAttribute(a, v[a]);
        else if (k === "props") Object.assign(e, v);
        else if (k === "dataset") Object.assign(e.dataset, v);
        else e.setAttribute(k, v);
      }
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      e.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
    }
    return e;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
  function button(label, onClick, kind, title) {
    return el("button", { type: "button", class: "btn" + (kind ? " btn-" + kind : ""), text: label, title,
      on: onClick ? { click: onClick } : null });
  }
  function select(options, value) {
    const s = el("select");
    setOptions(s, options, value);
    return s;
  }
  /** options: mảng chuỗi hoặc [giá trị, nhãn] */
  function setOptions(s, options, value) {
    clear(s);
    for (const o of options) {
      const [v, l] = Array.isArray(o) ? o : [o, o];
      s.appendChild(el("option", { props: { value: v, textContent: l === "" ? "—" : l } }));
    }
    if (value !== undefined && value !== null) s.value = value;
  }

  // --- hộp thoại (không dùng alert/confirm: chặn luồng và trông lạc lõng) ---
  let _dlgDepth = 0;
  /**
   * dialog({title, message, content, buttons:[{label, value, kind, default, cancel}], kind:"info"|"warn"|"error"})
   * -> Promise<value>. Esc = nút cancel (hoặc null). Enter = nút default.
   */
  function dialog(o) {
    return new Promise((resolve) => {
      const buttons = o.buttons || [{ label: "Đóng", value: true, default: true, cancel: true }];
      const prevFocus = document.activeElement;
      const back = el("div", { class: "modal-back", style: { zIndex: String(1000 + _dlgDepth++) } });
      const box = el("div", { class: "modal" + (o.kind ? " modal-" + o.kind : ""), attrs: { role: "dialog", "aria-modal": "true" } });
      if (o.title) box.appendChild(el("div", { class: "modal-title", text: o.title }));
      if (o.message) box.appendChild(el("div", { class: "modal-msg", text: o.message }));
      if (o.content) box.appendChild(o.content);
      const bar = el("div", { class: "modal-btns" });
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        _dlgDepth--;
        document.removeEventListener("keydown", onKey, true);
        back.remove();
        if (prevFocus && prevFocus.focus) try { prevFocus.focus(); } catch (_e) { /* bỏ qua */ }
        resolve(v);
      };
      let defBtn = null;
      for (const b of buttons) {
        const be = button(b.label, () => finish(b.value), b.kind);
        be.classList.add("modal-btn");
        if (b.default) defBtn = be;
        bar.appendChild(be);
      }
      box.appendChild(bar);
      back.appendChild(box);
      const cancelVal = (buttons.find((b) => b.cancel) || { value: null }).value;
      const onKey = (ev) => {
        if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); finish(cancelVal); }
        else if (ev.key === "Enter" && defBtn && ev.target.tagName !== "TEXTAREA") {
          ev.preventDefault(); ev.stopPropagation(); defBtn.click();
        }
      };
      document.addEventListener("keydown", onKey, true);
      document.body.appendChild(back);
      (defBtn || bar.lastChild).focus();
      if (o.onOpen) o.onOpen(finish);
    });
  }
  const info = (title, message) => dialog({ title, message, kind: "info" });
  const warn = (title, message) => dialog({ title, message, kind: "warn" });
  const error = (title, message) => dialog({ title, message, kind: "error" });
  /** Hỏi Có/Không. Mặc định (Enter) là "Có" như QMessageBox.question. */
  const confirm = (title, message, yes, no) => dialog({
    title, message, kind: "question",
    buttons: [{ label: no || "Không", value: false, cancel: true },
      { label: yes || "Có", value: true, default: true, kind: "primary" }],
  });
  /** Hộp "đang xử lý" — trả hàm đóng và hàm đổi chữ. */
  function busy(text) {
    const msg = el("div", { class: "busy-text", text: text || "Đang xử lý…" });
    const back = el("div", { class: "modal-back busy-back" },
      el("div", { class: "modal busy" }, el("div", { class: "spinner" }), msg));
    document.body.appendChild(back);
    return { close: () => back.remove(), set: (t) => { msg.textContent = t; } };
  }
  /** Thông báo nhanh góc dưới. */
  function toast(text, kind) {
    let host = document.getElementById("toasts");
    if (!host) { host = el("div", { id: "toasts" }); document.body.appendChild(host); }
    const t = el("div", { class: "toast" + (kind ? " toast-" + kind : ""), text });
    host.appendChild(t);
    setTimeout(() => t.classList.add("toast-out"), 3800);
    setTimeout(() => t.remove(), 4300);
  }

  /** Mở hộp chọn file. Trả File hoặc null (người dùng bấm Huỷ). Phải gọi trong sự kiện click. */
  function pickFile(accept) {
    return new Promise((resolve) => {
      const inp = el("input", { type: "file", style: { display: "none" } });
      if (accept) inp.accept = accept;
      let settled = false;
      const fin = (v) => { if (!settled) { settled = true; inp.remove(); resolve(v); } };
      inp.addEventListener("change", () => fin(inp.files && inp.files[0] ? inp.files[0] : null));
      inp.addEventListener("cancel", () => fin(null));
      document.body.appendChild(inp);
      inp.click();
    });
  }
  /** Tải về một Blob (dùng cho file nhỏ do UI tự tạo, vd special_rules.json). */
  function downloadBlob(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: name, style: { display: "none" } });
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 2000);
  }
  /** Chữ lỗi dễ đọc từ Error (TX.app ném Error tiếng Việt). */
  function errText(e) {
    if (!e) return "Lỗi không rõ";
    if (typeof e === "string") return e;
    const m = e.message || String(e);
    return e.name && e.name !== "Error" && !/[À-ỹ]/.test(m) ? `${e.name}: ${m}` : m;
  }
  /** Chạy hàm async cho nút bấm: khoá nút trong lúc chạy, lỗi thì hiện hộp thoại. */
  async function guard(btn, title, fn) {
    if (btn) btn.disabled = true;
    try { return await fn(); } catch (e) {
      console.warn(e);
      await error(title || "Lỗi", errText(e));
      return undefined;
    } finally { if (btn) btn.disabled = false; }
  }
  const sleep0 = () => new Promise((r) => setTimeout(r, 0));

  /** Cột Excel A..AZ (có thể thêm "" ở đầu). */
  const LETTERS = [];
  for (let i = 0; i < 26; i++) LETTERS.push(String.fromCharCode(65 + i));
  for (let i = 0; i < 26; i++) LETTERS.push("A" + String.fromCharCode(65 + i));

  /** repr() của Python cho chuỗi đơn giản (để dòng xem thử giống bản Qt). */
  function pyRepr(s) {
    if (s === null || s === undefined) return "None";
    s = String(s);
    const q = s.includes("'") && !s.includes('"') ? '"' : "'";
    const body = s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\t/g, "\\t")
      .split(q).join("\\" + q);
    return q + body + q;
  }

  /** Thời điểm ISO (UTC, "…+00:00") -> giờ máy "YYYY-MM-DD HH:MM:SS". Chuỗi lạ giữ nguyên. */
  function fmtTime(s) {
    if (s === null || s === undefined || s === "") return "";
    const t = String(s);
    if (!/^\d{4}-\d{2}-\d{2}T/.test(t)) return t;
    const d = new Date(t);
    if (isNaN(d.getTime())) return t;
    const p = (x) => String(x).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  /** Bộ phát sự kiện đơn giản giữa các tab. */
  const _subs = {};
  const bus = {
    on(ev, fn) { (_subs[ev] || (_subs[ev] = [])).push(fn); },
    emit(ev, arg) { for (const fn of _subs[ev] || []) { try { fn(arg); } catch (e) { console.error(e); } } },
  };

  UI.dom = {
    el, clear, button, select, setOptions, dialog, info, warn, error, confirm, busy, toast,
    pickFile, downloadBlob, errText, guard, sleep0, LETTERS, pyRepr, fmtTime,
  };
  UI.bus = bus;
  UI.debug = UI.debug || {};
})(globalThis.TX);
