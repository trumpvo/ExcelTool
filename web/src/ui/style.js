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

  /** Mã sản phẩm của dòng Khớp (tự khớp hoặc người dùng xác nhận), null nếu không Khớp. */
  function khop_code(res) {
    if (view_status(res) !== ST_MATCH) return null;
    const c = res.chosen_candidate();
    return c ? c.product_code : (res.matched_code || null);
  }
  /** style.py: duplicate_matches — mã SP -> [số dòng input] chỉ với mã được >1 dòng Khớp cùng trỏ tới. */
  function duplicate_matches(results) {
    const m = new Map();
    for (const r of results) {
      const code = khop_code(r);
      if (code === null) continue;
      if (!m.has(code)) m.set(code, []);
      m.get(code).push(r.source_row);
    }
    for (const [k, v] of m) { if (v.length < 2) m.delete(k); else v.sort((a, b) => a - b); }
    return m;
  }
  /** style.py: dup_note — cảnh báo trùng sản phẩm cho một dòng (null nếu không trùng). */
  function dup_note(res, dup) {
    const code = khop_code(res);
    if (code === null || !dup || !dup.has(code)) return null;
    const others = dup.get(code).filter((x) => x !== res.source_row);
    return `TRÙNG SẢN PHẨM ${code}: cũng khớp ở dòng ${others.join(", ")} — kiểm tra lại`;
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
    vn_status, vn_final, vn_warning, view_status, khop_code, duplicate_matches, dup_note,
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

  // ---------------------------------------------------------------- biểu tượng (SVG nét, 24×24)
  const ICONS = {
    folder: ["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
    x: ["M18 6 6 18", "M6 6l12 12"],
    refresh: ["M21 12a9 9 0 1 1-2.64-6.36", "M21 4v5h-5"],
    play: [{ d: "M7 4.8v14.4L19 12z", fill: true }],
    stop: [{ d: "M7 7h10v10H7z", round: 2 }],
    chevron: ["M6 9l6 6 6-6"],
    chevronUp: ["M6 15l6-6 6 6"],
    search: ["M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z", "M20 20l-4-4"],
    info: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 16v-5", "M12 8h.01"],
    users: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
      "M22 21v-2a4 4 0 0 0-3-3.87", "M16 3.13a4 4 0 0 1 0 7.75"],
    download: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M7 10l5 5 5-5", "M12 15V3"],
    clock: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 6v6l4 2"],
    undo: ["M3 7v6h6", "M21 17a9 9 0 0 0-15-6.7L3 13"],
    file: ["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6", "M9 13h6", "M9 17h6"],
    shield: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z", "M9 12l2 2 4-4"],
    check: ["M5 13l4 4L19 7"],
    pen: ["M12 20h9", "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"],
    scale: ["M12 3v18", "M7 21h10", "M5 7h14", "M5 7l-3 7a3 3 0 0 0 6 0z", "M19 7l-3 7a3 3 0 0 0 6 0z"],
    database: ["M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z", "M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6",
      "M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"],
    gear: ["M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
      "M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"],
  };
  const SVGNS = "http://www.w3.org/2000/svg";
  /** icon("folder", "cls") -> <svg>. "excel" = ô vuông xanh lá có chữ X (logo file Excel). */
  function icon(name, cls) {
    const svg = document.createElementNS(SVGNS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "ico" + (cls ? " " + cls : ""));
    const add = (tag, attrs) => {
      const n = document.createElementNS(SVGNS, tag);
      for (const k of Object.keys(attrs)) n.setAttribute(k, attrs[k]);
      svg.appendChild(n);
      return n;
    };
    if (name === "excel") {
      add("rect", { x: "2.5", y: "2.5", width: "19", height: "19", rx: "4", fill: "#1d7a46" });
      add("path", { d: "M8.5 8l7 8M15.5 8l-7 8", stroke: "#fff", "stroke-width": "2.4", "stroke-linecap": "round", fill: "none" });
      return svg;
    }
    if (name === "pdf") {          // ô vuông đỏ có chữ PDF (logo file PDF)
      add("rect", { x: "2.5", y: "2.5", width: "19", height: "19", rx: "4", fill: "#d93a2b" });
      const t = add("text", { x: "12", y: "15.2", "text-anchor": "middle", fill: "#fff",
        "font-size": "7.6", "font-weight": "700", "font-family": "Arial, Helvetica, sans-serif" });
      t.textContent = "PDF";
      return svg;
    }
    for (const p of ICONS[name] || []) {
      const o = typeof p === "string" ? { d: p } : p;
      add("path", { d: o.d, fill: o.fill ? "currentColor" : "none", stroke: o.fill ? "none" : "currentColor",
        "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round" });
    }
    return svg;
  }
  /** Nút có biểu tượng ở trước chữ; nhãn nằm trong <span class="lbl-t"> để đổi chữ mà giữ biểu tượng. */
  function iconButton(name, label, onClick, kind, title) {
    const b = button("", onClick, kind, title);
    b.classList.add("btn-ico");
    b.append(icon(name), el("span", { class: "lbl-t", text: label }));
    return b;
  }

  UI.dom = {
    icon, iconButton,
    el, clear, button, select, setOptions, dialog, info, warn, error, confirm, busy, toast,
    pickFile, downloadBlob, errText, guard, sleep0, LETTERS, pyRepr, fmtTime,
  };
  UI.bus = bus;
  UI.debug = UI.debug || {};
})(globalThis.TX);
