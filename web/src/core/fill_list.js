/* Tab Điền mẫu — danh sách từ Excel: tiêu đề (2 tầng), đoán cột, lọc, chuyển giá trị (spec §6.6 bước 1–7, §20.8; task T035).
 * Lớp core: đồng bộ, không DOM, không gọi mạng. Ô Excel theo biểu diễn của TX.excel_reader:
 *   null | "chuỗi" | {k:"i", s} số nguyên | {k:"f", n} số thực | {k:"b", b} | {k:"d", s:"YYYY-MM-DD HH:MM:SS"} ngày.
 *
 *   headers(grid, headerRow, merges) -> [{ col:"A", idx, name, top, sub }]
 *   guess(columns, headers) -> { cột danh sách: "C" }
 *   apply(grid, cfg, columns, ctx) -> { rows:[{ excel_row, values, errors:{cột: lỗi}, warns:[…] }], dropped:[{ excel_row, reason }], error? }
 *     cfg = { header_row, start_row, map:{cột: "C"}, filters:[{ col, op, value, fold }], sort:{ col, dir } }
 *     ctx = { get(name) -> giá trị đã duyệt (cho {{tên}} trong bộ lọc) }
 */
(function (TX) {
  "use strict";

  const OPS = ["=", "≠", "chứa", "không chứa", "trống", "không trống", "≥", "≤", "trong khoảng"];
  const RE_TOTAL = /^\s*(tổng|cộng)\b/iu;

  const letter = (i) => {                    // 0 -> A
    let s = "", n = i + 1;
    while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
    return s;
  };
  const colIndex = (L) => { let n = 0; for (const ch of String(L).toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  const fold = (s) => String(s).normalize("NFD").replace(/\p{Mn}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D");
  const norm = (s, f) => { const t = String(s === null || s === undefined ? "" : s).replace(/\s+/g, " ").trim().toLowerCase(); return f ? fold(t) : t; };
  const key = (s) => fold(String(s)).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  /** Ô -> chuỗi hiển thị thô (để so chữ / tiêu đề). */
  function text(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "string") return v.trim();
    if (typeof v === "number") return String(v);
    if (v.k === "i") return v.s;
    if (v.k === "f") return String(v.n);
    if (v.k === "b") return v.b ? "TRUE" : "FALSE";
    if (v.k === "d") return v.s;
    return String(v);
  }
  const isEmpty = (v) => text(v) === "";
  /** Ô số -> chuỗi số chuẩn ("1234", "1.5") hoặc null. */
  function num(v) {
    if (v && typeof v === "object" && v.k === "i") return v.s;
    if (v && typeof v === "object" && v.k === "f") return Number.isFinite(v.n) ? String(v.n) : null;
    if (typeof v === "number") return String(v);
    return null;
  }
  function serialToDate(n) {
    const ms = Date.UTC(1899, 11, 30) + Math.round(Number(n)) * 86400000;
    const d = new Date(ms), p = (x) => String(x).padStart(2, "0");
    return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  }

  /** Chuyển 1 ô theo kiểu cột -> { ok, value } | { ok:false, error }. Ô trống -> { ok, value:"" }. */
  function convert(type, v, column = {}) {
    if (isEmpty(v)) return { ok: true, value: "" };
    const F = TX.fill_fields;
    const t = text(v);
    if (typeof v === "string" && /^#(N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NULL!|NUM!)$/.test(t)) return { ok: false, error: `Ô lỗi Excel ${t}` };
    const n = num(v);
    switch (type) {
      case "money":
      case "number": {
        if (n !== null) {
          if (type === "money" && !/^-?\d+$/.test(n)) return { ok: false, error: `Tiền có phần lẻ: ${n}` };
          return { ok: true, value: n };
        }
        return F.parse(type, t, column);
      }
      case "date": {
        if (v && v.k === "d") { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.s); if (m) return { ok: true, value: `${m[3]}/${m[2]}/${m[1]}` }; }
        if (n !== null && +n > 0 && +n < 2958466) return { ok: true, value: serialToDate(n) };
        return F.parse("date", t, column);
      }
      default:
        if (type && type !== "text" && F.TYPES.includes(type)) return F.parse(type, t, column);
        return { ok: true, value: t };
    }
  }

  // ------------------------------------------------------------------ tiêu đề
  /**
   * headers(grid, headerRow, merges) — headerRow là dòng tiêu đề CUỐI (1-based). Tầng trên = dòng ngay trên nếu là tiêu đề nhóm:
   * ô gộp ngang (merges) hoặc ô trống được lấp từ ô trái khi dòng dưới có chữ. Tên = "trên › dưới" khi khác nhau.
   * merges = [{ r1, c1, r2, c2 }] 1-based.
   */
  function headers(grid, headerRow, merges = []) {
    const at = (r, c) => {                     // r,c 1-based; ô nằm trong vùng gộp -> giá trị ô đầu vùng
      for (const m of merges) if (r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2) return text((grid[m.r1 - 1] || [])[m.c1 - 1]);
      return text((grid[r - 1] || [])[c - 1]);
    };
    const width = Math.max(0, ...grid.slice(Math.max(0, headerRow - 2), headerRow).map((r) => (r || []).length));
    const out = [];
    let carry = "";
    for (let c = 1; c <= width; c++) {
      const sub = headerRow >= 1 ? at(headerRow, c) : "";
      let top = headerRow >= 2 ? at(headerRow - 1, c) : "";
      if (top) carry = top;
      else if (sub && !merges.length && carry && headerRow >= 2 && at(headerRow, c - 1)) top = carry;   // không có thông tin gộp: lấp từ trái
      else carry = "";
      const name = top && sub && top !== sub ? `${top} › ${sub}` : (sub || top);
      out.push({ col: letter(c - 1), idx: c - 1, name, top, sub });
    }
    return out;
  }

  /**
   * match(columns, names) -> { tên cột: chỉ số trong names } — ghép theo điểm (khớp hẳn > khớp tầng dưới > bắt đầu bằng / chứa),
   * chọn toàn cục theo điểm cao trước, mỗi tiêu đề một cột. names = [{ name, sub? }]. Gợi ý có "›" so với tên đầy đủ.
   */
  function match(columns, names) {
    const pairs = [];
    for (const c of columns) {
      const cands = [...(c.hints || []), c.label].filter(Boolean).map(key);
      names.forEach((h, hi) => {
        if (!h || !h.name) return;
        const full = key(h.name), sub = key(h.sub || h.name);
        let s = 0;
        cands.forEach((k, i) => {
          const w = cands.length - i;              // gợi ý đầu ưu tiên hơn
          if (k === full) s = Math.max(s, 100 + w);
          else if (k === sub) s = Math.max(s, 60 + w);
          else if (k.length >= 4 && (sub.startsWith(k) || full.includes(k))) s = Math.max(s, 20 + w);
        });
        if (s) pairs.push({ c: c.name, hi, s });
      });
    }
    pairs.sort((a, b) => b.s - a.s || a.hi - b.hi);
    const out = {}, used = new Set();
    for (const p of pairs) if (!(p.c in out) && !used.has(p.hi)) { out[p.c] = p.hi; used.add(p.hi); }
    return out;
  }
  /** Đoán cột Excel cho từng cột danh sách (bỏ qua cột derived). */
  function guess(columns, hdrs) {
    const m = match(columns.filter((c) => c.source !== "derived"), hdrs);
    const map = {};
    for (const c of columns) if (c.name in m) map[c.name] = hdrs[m[c.name]].col;
    return map;
  }

  // ------------------------------------------------------------------ lọc
  function _subst(value, ctx) {
    let missing = null;
    const out = String(value === null || value === undefined ? "" : value).replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (m, n) => {
      const v = ctx && ctx.get ? ctx.get(n) : undefined;
      if (v === null || v === undefined || v === "") { missing = n; return ""; }
      return String(v);
    });
    return { value: out, missing };
  }
  const _num = (s) => { const r = TX.fill_fields.parse("number", String(s)); return r.ok && r.value !== "" ? Number(r.value) : NaN; };

  /** test(op, cellValue, value, fold) -> bool */
  function test(op, cell, value, f) {
    const a = norm(text(cell), f), b = norm(value, f);
    switch (op) {
      case "=": { const x = num(cell); return x !== null && !Number.isNaN(_num(value)) && /^[\d\s.,-]+$/.test(String(value)) ? Number(x) === _num(value) : a === b; }
      case "≠": return !test("=", cell, value, f);
      case "chứa": return a.includes(b);
      case "không chứa": return !a.includes(b);
      case "trống": return a === "";
      case "không trống": return a !== "";
      case "≥": case "≤": {
        const x = num(cell) !== null ? Number(num(cell)) : _num(text(cell)), y = _num(value);
        if (Number.isNaN(x) || Number.isNaN(y)) return false;
        return op === "≥" ? x >= y : x <= y;
      }
      case "trong khoảng": {
        const [lo, hi] = String(value).split(/\s*(?:\.\.|–|—|;)\s*/);
        return test("≥", cell, lo, f) && test("≤", cell, hi, f);
      }
    }
    throw new Error(`Toán tử lọc không hỗ trợ: ${op}`);
  }

  // ------------------------------------------------------------------ áp cấu hình
  function apply(grid, cfg, columns, ctx = {}) {
    const map = cfg.map || {};
    const cols = columns.filter((c) => c.source !== "derived");
    const idxOf = (ref) => {                    // tên cột danh sách (đã ánh xạ) hoặc chữ cột Excel
      if (map[ref]) return colIndex(map[ref]);
      if (/^[A-Z]{1,3}$/.test(ref)) return colIndex(ref);
      return -1;
    };
    const filters = [];
    for (const fl of cfg.filters || []) {
      if (!OPS.includes(fl.op)) return { rows: [], dropped: [], error: `Toán tử lọc không hỗ trợ: ${fl.op}` };
      const i = idxOf(fl.col);
      if (i < 0) return { rows: [], dropped: [], error: `Bộ lọc dùng cột "${fl.col}" chưa ánh xạ.` };
      const s = _subst(fl.value, ctx);
      if (s.missing) return { rows: [], dropped: [], error: `Bộ lọc cần giá trị "${s.missing}" (nhập ở bảng trường trước).` };
      filters.push(Object.assign({}, fl, { i, value: s.value }));
    }
    const numCols = cols.filter((c) => c.required !== false && (c.type === "money" || c.type === "number") && map[c.name]);
    const rows = [], dropped = [];
    const start = Math.max(1, cfg.start_row || (cfg.header_row || 0) + 1);
    for (let r = start; r <= grid.length; r++) {
      const row = grid[r - 1] || [];
      if (row.every(isEmpty)) { dropped.push({ excel_row: r, reason: "dòng trống" }); continue; }
      if (row.slice(0, 3).some((v) => RE_TOTAL.test(text(v)))) { dropped.push({ excel_row: r, reason: "dòng tổng cộng" }); continue; }
      if (numCols.length && numCols.every((c) => isEmpty(row[colIndex(map[c.name])]))) {
        dropped.push({ excel_row: r, reason: "không có số liệu (dòng nhóm / ghi chú)" });
        continue;
      }
      const fail = filters.find((fl) => !test(fl.op, row[fl.i], fl.value, fl.fold !== false));
      if (fail) {
        dropped.push({ excel_row: r, reason: `lọc: ${fail.col} ${fail.op}${["trống", "không trống"].includes(fail.op) ? "" : ` "${fail.value}"`} — ô là "${text(row[fail.i])}"` });
        continue;
      }
      const values = {}, errors = {}, warns = [];
      for (const c of cols) {
        if (!map[c.name]) { values[c.name] = ""; continue; }
        const cv = convert(c.type, row[colIndex(map[c.name])], c);
        if (cv.ok) values[c.name] = cv.value;
        else { values[c.name] = text(row[colIndex(map[c.name])]); errors[c.name] = cv.error; }
        if (cv.ok && cv.value === "" && c.required !== false && !c.todo) errors[c.name] = "trống";
      }
      // cột suy ra theo dòng (vd join quy cách, dạng bào chế, đường dùng)
      for (const c of columns) {
        if (c.source !== "derived" || !c.derive) continue;
        try { values[c.name] = TX.fill_fields.derive(c.derive, (n) => values[n]) || ""; } catch (e) { values[c.name] = ""; }
      }
      for (const c of columns) {
        if (!c.product_of || errors[c.name]) continue;
        const [a, b] = c.product_of;
        if (values[a] && values[b] && values[c.name] && !errors[a] && !errors[b]) {
          const p = new TX.Decimal(values[a]).times(values[b]);
          if (!p.equals(new TX.Decimal(values[c.name]))) warns.push(`${c.label} ${values[c.name]} ≠ ${values[a]} × ${values[b]} = ${p.toString()}`);
        }
      }
      rows.push({ excel_row: r, values, errors, warns });
    }
    if (cfg.sort && cfg.sort.col) {
      const k = cfg.sort.col, dir = cfg.sort.dir === "desc" ? -1 : 1;
      const isNum = rows.every((x) => x.values[k] === "" || !Number.isNaN(Number(x.values[k])));
      rows.sort((a, b) => dir * (isNum ? Number(a.values[k] || 0) - Number(b.values[k] || 0)
        : String(a.values[k]).localeCompare(String(b.values[k]), "vi")) || a.excel_row - b.excel_row);
    }
    return { rows, dropped };
  }

  /** Đoán dòng tiêu đề cuối: dòng (trong 30 dòng đầu) khớp nhiều gợi ý cột nhất; hoà -> dòng dưới. -> 1-based | 0 */
  function guessHeaderRow(grid, columns) {
    const cands = columns.flatMap((c) => [...(c.hints || []), c.label]).filter(Boolean).map((s) => key(String(s).split("›").pop()));
    const hits = (r) => { const cells = new Set((grid[r - 1] || []).map((v) => key(text(v))).filter(Boolean)); return cands.filter((k) => cells.has(k)).length; };
    let best = 0, bestN = 0;
    for (let r = 1; r <= Math.min(30, grid.length); r++) {
      const n = hits(r);
      if (n > bestN) { best = r; bestN = n; }
    }
    if (best && best < grid.length && hits(best + 1) > 0) best++;     // tiêu đề 2 tầng: lấy tầng dưới
    return best;
  }

  TX.fill_list = { OPS, letter, colIndex, text, convert, headers, match, guess, guessHeaderRow, test, apply };
})(globalThis.TX);
