/* Tab Điền mẫu — kiểu trường: parse / format theo part / kiểm / tiền bằng chữ / trường suy ra.
 * Spec: web/SPEC_DIEN_MAU.md §3.1 (kiểu, part), §3.3 + §20.5 (derived), §9 (format), G3 (định dạng mặc định).
 *
 * Giá trị CHUẨN lưu trong phiên/log (chuỗi):
 *   date  "dd/mm/yyyy" (đệm 0)      money  số nguyên không dấu phân cách "123456789000"
 *   number "1234" / "1.5" (chấm thập phân)   mst/cccd/phone  chỉ chữ số (mst giữ "-xxx")
 *   text/email/enum  chuỗi đã gọn khoảng trắng (text giữ "\n")
 * format(type, value, part) -> chuỗi để ghi vào Word.
 * Lõi: đồng bộ, không DOM. Ngày hôm nay lấy từ opts.today (không đọc đồng hồ) để test xác định được.
 */
(function (TX) {
  "use strict";

  const TYPES = ["text", "number", "money", "date", "mst", "cccd", "phone", "email", "enum", "list"];
  const PARTS = {
    date: ["full", "d", "m", "y", "text"],
    money: ["full", "num", "words"],
    text: ["full", "upper"],
  };
  const parts = (type) => (PARTS[type] || ["full"]).slice();

  const ok = (value) => ({ ok: true, value });
  const bad = (error) => ({ ok: false, error });
  const squeeze = (s) => String(s).replace(/[ \t\u00a0\u202f]+/g, " ").replace(/ *\n */g, "\n").trim();
  const digits = (s) => String(s).replace(/[^0-9]/g, "");

  // ------------------------------------------------------------------ ngày
  const pad2 = (n) => String(n).padStart(2, "0");
  function _validYmd(y, m, d) {
    if (!(y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1)) return false;
    return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
  }
  const _dmy = (y, m, d) => `${pad2(d)}/${pad2(m)}/${y}`;
  function _splitDate(v) {           // "dd/mm/yyyy" -> [d, m, y] số
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v || "");
    if (!m) throw new Error(`Ngày không đúng dạng chuẩn dd/mm/yyyy: ${v}`);
    return [+m[1], +m[2], +m[3]];
  }
  function parseDate(raw) {
    if (typeof raw === "number") {   // số serial Excel (hệ 1900): 1 = 01/01/1900, có lỗi năm nhuận 1900 -> mốc 30/12/1899
      if (!(raw > 60 && raw < 200000)) return bad("Số serial ngày Excel không hợp lệ.");
      const t = new Date(Date.UTC(1899, 11, 30) + Math.floor(raw) * 86400000);
      return ok(_dmy(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()));
    }
    const s = squeeze(raw).toLowerCase();
    let y, m, d, g;
    if ((g = /^(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*(\d{4})$/.exec(s))) [d, m, y] = [+g[1], +g[2], +g[3]];
    else if ((g = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) [y, m, d] = [+g[1], +g[2], +g[3]];
    else if ((g = /^ngày\s*(\d{1,2})\s*tháng\s*(\d{1,2})\s*năm\s*(\d{4})$/u.exec(s))) [d, m, y] = [+g[1], +g[2], +g[3]];
    else return bad("Không đọc được ngày (dạng dd/mm/yyyy).");
    if (!_validYmd(y, m, d)) return bad("Ngày không tồn tại.");
    return ok(_dmy(y, m, d));
  }
  /** Phần ngày/tháng khi viết rời "ngày … tháng … năm …": NĐ 30/2020/NĐ-CP — ngày < 10 và tháng 1, 2 thêm số 0. */
  const _dayWord = (d) => pad2(d);
  const _monthWord = (m) => (m <= 2 ? pad2(m) : String(m));
  function formatDate(v, part) {
    const [d, m, y] = _splitDate(v);
    switch (part) {
      case "full": return v;
      case "d": return _dayWord(d);
      case "m": return _monthWord(m);
      case "y": return String(y);
      case "text": return `ngày ${_dayWord(d)} tháng ${_monthWord(m)} năm ${y}`;
    }
    throw new Error(`part không hợp lệ cho ngày: ${part}`);
  }
  /** Ngày kết thúc thời hạn n tháng: (start + n tháng, kẹp cuối tháng) − 1 ngày.  17/11/2026 + 36 -> 16/11/2029. */
  function end_date(start, months) {
    const [d, m, y] = _splitDate(start);
    const n = parseInt(months, 10);
    if (!Number.isFinite(n)) throw new Error(`Số tháng không hợp lệ: ${months}`);
    const mi = (m - 1) + n, yy = y + Math.floor(mi / 12), mm = ((mi % 12) + 12) % 12 + 1;
    const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    const t = new Date(Date.UTC(yy, mm - 1, Math.min(d, last)) - 86400000);
    return _dmy(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }

  // ------------------------------------------------------------------ số / tiền
  const _group = (intStr) => intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  function _parseVnNumber(raw) {      // -> chuỗi số chuẩn ("1234", "1.5") hoặc null
    if (typeof raw === "number") return Number.isFinite(raw) ? String(raw) : null;
    let s = squeeze(raw).replace(/\s*(vnđ|vnd|đồng|đ)\.?$/iu, "").trim();
    if (/^\d+$/.test(s)) return String(BigInt(s));
    if (/^\d{1,3}(?:[., ]\d{3})+$/.test(s) && new Set(s.replace(/\d/g, "")).size === 1) return String(BigInt(s.replace(/[., ]/g, "")));
    if (/^\d{1,3}(?:\.\d{3})*,\d+$/.test(s)) return new TX.Decimal(s.replace(/\./g, "").replace(",", ".")).toString();
    if (/^\d+[.,]\d+$/.test(s)) return new TX.Decimal(s.replace(",", ".")).toString();
    return null;
  }
  function parseMoney(raw) {
    const v = _parseVnNumber(raw);
    if (v === null) return bad("Không đọc được số tiền.");
    if (!/^\d+$/.test(v)) return bad("Số tiền VNĐ phải là số nguyên.");
    return ok(v);
  }
  function parseNumber(raw) {
    const v = _parseVnNumber(raw);
    return v === null ? bad("Không đọc được số.") : ok(v);
  }
  function formatNumber(v) {
    const [i, f] = String(v).split(".");
    return _group(i) + (f ? "," + f : "");
  }

  // Tiền bằng chữ (tiếng Việt): nhóm 3 chữ số; nhóm 0 bỏ qua; nhóm sau nhóm đầu đọc đủ "không trăm", "linh".
  const DIG = ["không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín"];
  function _read3(n, full) {          // 0 < n < 1000
    const h = Math.floor(n / 100), t = Math.floor(n / 10) % 10, u = n % 10, w = [];
    if (h || full) w.push(DIG[h], "trăm");
    if (t === 0) { if (u && (h || full)) w.push("linh"); }
    else if (t === 1) w.push("mười");
    else w.push(DIG[t], "mươi");
    if (u) {
      if (u === 1 && t > 1) w.push("mốt");
      else if (u === 4 && t > 1) w.push("tư");
      else if (u === 5 && t > 0) w.push("lăm");
      else w.push(DIG[u]);
    }
    return w;
  }
  const GROUP = ["", "nghìn", "triệu"];
  function _readBelowBillion(n, full) {   // 0 < n < 1e9 (Number)
    const g = [Math.floor(n / 1e6), Math.floor(n / 1e3) % 1000, n % 1000], w = [];
    let started = full;
    for (let i = 0; i < 3; i++) {
      if (!g[i]) continue;
      w.push(..._read3(g[i], started));
      if (GROUP[2 - i]) w.push(GROUP[2 - i]);
      started = true;
    }
    return w;
  }
  function _readBig(n, full) {          // n: BigInt > 0
    const B = 1000000000n;
    if (n < B) return _readBelowBillion(Number(n), full);
    const hi = n / B, lo = n % B;
    const w = [..._readBig(hi, full), "tỷ"];
    if (lo) w.push(..._readBelowBillion(Number(lo), true));
    return w;
  }
  function money_words(x, opts = {}) {
    const s = typeof x === "number" ? (Number.isInteger(x) ? String(x) : "") : String(x).trim();
    if (!/^\d+$/.test(s)) throw new Error(`Tiền bằng chữ cần số nguyên không âm: ${x}`);
    const n = BigInt(s);
    const words = n === 0n ? ["không"] : _readBig(n, false);
    const text = words.join(" ") + " " + (opts.unit === undefined ? "đồng" : opts.unit);
    return (text.charAt(0).toUpperCase() + text.slice(1)).trim();
  }
  /** Đọc ngược chữ -> số (chuỗi), null nếu không hiểu. Chấp nhận biến thể: lẻ/linh, nhăm/lăm, ngàn/nghìn, "chẵn". */
  function words_to_money(text) {
    const VAL = { "không": 0, "một": 1, "mốt": 1, "hai": 2, "ba": 3, "bốn": 4, "tư": 4, "năm": 5, "lăm": 5, "nhăm": 5,
      "sáu": 6, "bảy": 7, "bẩy": 7, "tám": 8, "chín": 9 };
    const toks = squeeze(String(text).toLowerCase()).replace(/[.,;()]/g, " ").split(/\s+/).filter(Boolean)
      .filter((t) => !["đồng", "chẵn", "chẳn", "vnđ", "vnd", "linh", "lẻ"].includes(t));
    if (!toks.length) return null;
    let total = 0n, billions = 0n, block = 0n, small = 0n, cur = null, seen = false;
    for (const t of toks) {
      if (t in VAL) { if (cur !== null) small += BigInt(cur); cur = VAL[t]; seen = true; continue; }
      if (t === "mười") { if (cur !== null) small += BigInt(cur); small += 10n; cur = null; seen = true; continue; }
      if (t === "mươi") { if (cur === null) return null; small += BigInt(cur) * 10n; cur = null; continue; }
      if (t === "trăm") { if (cur === null) return null; small += BigInt(cur) * 100n; cur = null; continue; }
      if (cur !== null) { small += BigInt(cur); cur = null; }
      if (t === "nghìn" || t === "ngàn") { block += (small || 1n) * 1000n; small = 0n; continue; }
      if (t === "triệu") { block += (small || 1n) * 1000000n; small = 0n; continue; }
      if (t === "tỷ" || t === "tỉ") { billions = (billions + block + small) * 1000000000n; block = 0n; small = 0n; continue; }
      return null;
    }
    if (!seen) return null;
    if (cur !== null) small += BigInt(cur);
    total = billions + block + small;
    return String(total);
  }

  // ------------------------------------------------------------------ mã số
  function parseMst(raw) {
    const s = String(raw).replace(/[\s.]/g, "");
    const m = /^(\d{10})(?:-?(\d{3}))?$/.exec(s);
    return m ? ok(m[2] ? `${m[1]}-${m[2]}` : m[1]) : bad("Mã số thuế phải có 10 số (hoặc 10 số + '-' + 3 số).");
  }
  /** Checksum MST 10 số: trọng số 31,29,23,19,17,13,7,5,3 trên 9 số đầu; số thứ 10 = 10 − (tổng mod 11).
   *  CHƯA kiểm với ≥ 20 MST thật (spec §9) -> chỉ dùng ở mức Cảnh báo. */
  function mst_checksum_ok(v) {
    const d = digits(v).slice(0, 10);
    if (d.length !== 10) return false;
    const W = [31, 29, 23, 19, 17, 13, 7, 5, 3];
    const sum = W.reduce((a, w, i) => a + w * +d[i], 0);
    return (10 - (sum % 11)) === +d[9];
  }
  function parseCccd(raw) {
    const d = digits(raw);
    return d.length === 12 || d.length === 9 ? ok(d) : bad("CCCD phải có 12 số (CMND cũ 9 số).");
  }
  function parsePhone(raw) {
    let d = digits(raw);
    if (/^\s*\+?84/.test(String(raw))) d = "0" + d.slice(2);
    return /^0\d{9,10}$/.test(d) ? ok(d) : bad("Số điện thoại phải có 10–11 số, bắt đầu bằng 0.");
  }
  function parseEmail(raw) {
    const s = String(raw).trim();
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) ? ok(s) : bad("Email không hợp lệ.");
  }

  // ------------------------------------------------------------------ chung
  /** parse(type, raw, field?) -> {ok, value} | {ok:false, error}. raw rỗng -> {ok:true, value:""}. */
  function parse(type, raw, field = {}) {
    if (raw === null || raw === undefined || (typeof raw === "string" && !raw.trim())) return ok("");
    switch (type) {
      case "text": return ok(squeeze(raw));
      case "number": return parseNumber(raw);
      case "money": return parseMoney(raw);
      case "date": return parseDate(raw);
      case "mst": return parseMst(raw);
      case "cccd": return parseCccd(raw);
      case "phone": return parsePhone(raw);
      case "email": return parseEmail(raw);
      case "enum": {
        const v = squeeze(raw);
        return (field.enum || []).includes(v) ? ok(v) : bad(`Giá trị phải là một trong: ${(field.enum || []).join(", ")}.`);
      }
    }
    return bad(`Kiểu trường không hỗ trợ: ${type}`);
  }

  /** format(type, value chuẩn, part) -> chuỗi ghi vào Word. */
  function format(type, value, part = "full") {
    if (!parts(type).includes(part)) throw new Error(`part "${part}" không dùng được cho kiểu ${type}`);
    if (value === "" || value === null || value === undefined) return "";
    switch (type) {
      case "date": return formatDate(value, part);
      case "money": return part === "words" ? money_words(value) : _group(String(value));
      case "number": return formatNumber(value);
      case "text": return part === "upper" ? String(value).toUpperCase() : String(value);
    }
    return String(value);
  }

  /** validate(field, value chuẩn hoặc thô) -> [{id, level:"error"|"warn", msg}] */
  function validate(field, value) {
    const out = [];
    const empty = value === null || value === undefined || String(value).trim() === "";
    if (empty) {
      if (field.required) out.push({ id: "required", level: "error", msg: `Thiếu giá trị: ${field.label || field.name}` });
      return out;
    }
    if (field.type === "list") return out;
    const p = parse(field.type, value, field);
    if (!p.ok) { out.push({ id: "format", level: "error", msg: p.error }); return out; }
    if (field.type === "mst" && !mst_checksum_ok(p.value)) {
      out.push({ id: "mst_checksum", level: "warn", msg: "Mã số thuế có thể sai (số kiểm tra không khớp)." });
    }
    return out;
  }

  // ------------------------------------------------------------------ trường suy ra
  // Chỉ các hàm cố định (spec §3.3, §20.5) — không cho biểu thức tự do.
  const DERIVE = {
    money_words: (a) => money_words(a),
    date_text: (a) => formatDate(a, "text"),
    upper: (a) => String(a).toUpperCase(),
    concat: (...a) => a.join(""),
    join: (sep, ...a) => a.filter((x) => x !== "" && x !== null && x !== undefined).join(sep),
    end_date: (a, n) => end_date(a, n),
    today: () => null,         // xử lý riêng (cần opts.today)
    sum: () => null,           // xử lý riêng (cần opts.lists)
  };
  function _parseCall(expr) {
    const m = /^\s*([a-z_]+)\s*\((.*)\)\s*$/s.exec(expr || "");
    if (!m || !Object.prototype.hasOwnProperty.call(DERIVE, m[1])) throw new Error(`Công thức không hỗ trợ: ${expr}`);
    const args = [];
    const re = /\s*(?:"((?:[^"\\]|\\.)*)"|([A-Za-z0-9_.]+))\s*(?:,|$)/gy;
    const body = m[2];
    let g;
    while (re.lastIndex < body.length && (g = re.exec(body))) {
      args.push(g[1] !== undefined ? { lit: g[1].replace(/\\(.)/g, "$1") } : { ref: g[2] });
      if (re.lastIndex === body.length) break;
    }
    if (body.trim() && re.lastIndex !== body.length) throw new Error(`Công thức không hỗ trợ: ${expr}`);
    return { fn: m[1], args };
  }
  /** Tên trường mà công thức dùng (để tính lại khi nguồn đổi). "ds.thanh_tien" -> "ds". */
  function derive_inputs(expr) {
    return _parseCall(expr).args.filter((a) => a.ref && !/^\d/.test(a.ref)).map((a) => a.ref.split(".")[0]);
  }
  /** derive(expr, get(name)->value chuẩn, opts={today, lists:{name:[row…]}}) -> chuỗi | null (thiếu nguồn). */
  function derive(expr, get, opts = {}) {
    const { fn, args } = _parseCall(expr);
    if (fn === "today") return opts.today || null;
    if (fn === "sum") {
      const [list, col] = (args[0] && args[0].ref || "").split(".");
      const rows = (opts.lists || {})[list];
      if (!rows || !col) return null;
      let s = new TX.Decimal(0);
      for (const r of rows) {
        const v = parseNumber(r[col]);
        if (!v.ok || v.value === "") return null;
        s = s.plus(v.value);
      }
      return s.toString();
    }
    const vals = [];
    for (const a of args) {
      if (a.lit !== undefined) { vals.push(a.lit); continue; }
      if (/^\d+$/.test(a.ref)) { vals.push(a.ref); continue; }
      const v = get(a.ref);
      if (v === null || v === undefined || v === "") {
        if (fn === "join") { vals.push(""); continue; }     // join: bỏ phần trống, không coi là thiếu nguồn
        return null;
      }
      vals.push(v);
    }
    const out = DERIVE[fn](...vals);
    return out === "" ? null : out;
  }

  /**
   * resolve(fieldset, values, opts) -> { name: giá trị chuẩn } gồm cả trường derived (tính theo thứ tự phụ thuộc).
   *   values = session.values ({ field: Value }); opts = { today, lists: { name: [row…] } }.
   *   Trường derived tính không ra (thiếu nguồn) -> không có trong kết quả.
   */
  function resolve(fieldset, values, opts = {}) {
    const out = {};
    const fields = (fieldset && fieldset.fields) || [];
    for (const f of fields) {
      if (f.type === "list") continue;
      const v = values && values[f.name];
      if (f.source === "derived" && !(v && v.origin === "user")) continue;     // derived: user ghi đè được
      if (v && v.value !== null && v.value !== undefined && v.value !== "") out[f.name] = v.value;
    }
    const todo = fields.filter((f) => f.source === "derived" && f.derive && !(f.name in out));
    for (let pass = 0; pass <= todo.length && todo.length; pass++) {
      let progress = false;
      for (let k = todo.length - 1; k >= 0; k--) {
        let v;
        try { v = derive(todo[k].derive, (n) => out[n], opts); } catch (e) { v = null; }
        if (v !== null && v !== undefined) { out[todo[k].name] = v; todo.splice(k, 1); progress = true; }
      }
      if (!progress) break;
    }
    return out;
  }

  // ------------------------------------------------------------------ kiểm bộ trường
  const SOURCES = ["pdf", "user", "derived", "excel", "saved"];
  const NAME_RE = /^[a-z0-9_]+$/;
  /** validate_fieldset(fs) -> [lỗi tiếng Việt]; rỗng = hợp lệ. Dùng cho bộ có sẵn + trình sửa bộ trường + nhập JSON. */
  function validate_fieldset(fs) {
    const errs = [];
    const e = (m) => errs.push(m);
    if (!fs || !Array.isArray(fs.fields)) return ["Bộ trường không có danh sách trường."];
    const byName = new Map();
    const checkField = (fd, scope, where) => {
      if (!NAME_RE.test(fd.name || "")) e(`${where}: tên trường "${fd.name}" chỉ được dùng a-z, 0-9, _`);
      if (scope.has(fd.name)) e(`${where}: trùng tên trường "${fd.name}"`);
      scope.set(fd.name, fd);
      if (!TYPES.includes(fd.type)) e(`${where}: "${fd.name}" có kiểu lạ "${fd.type}"`);
      if (!SOURCES.includes(fd.source)) e(`${where}: "${fd.name}" có nguồn lạ "${fd.source}"`);
      if ((fd.type === "list") !== (fd.source === "excel" && Array.isArray(fd.columns)) && where === "bộ trường") {
        e(`"${fd.name}": kiểu list phải có nguồn excel và danh sách cột (và ngược lại)`);
      }
      if (fd.source === "derived" && !fd.derive) e(`${where}: "${fd.name}" nguồn derived nhưng thiếu công thức`);
    };
    for (const fd of fs.fields) checkField(fd, byName, "bộ trường");
    const checkDerive = (fd, scope, where) => {
      if (fd.source !== "derived" || !fd.derive) return;
      let call;
      try { call = _parseCall(fd.derive); } catch (x) { e(`${where}: "${fd.name}": ${x.message}`); return; }
      for (const a of call.args) {
        if (!a.ref || /^\d+$/.test(a.ref)) continue;
        const [n, col] = a.ref.split(".");
        const tgt = scope.get(n) || byName.get(n);
        if (!tgt) e(`${where}: "${fd.name}" dùng trường không có "${n}"`);
        else if (col && !(tgt.columns || []).some((c) => c.name === col)) e(`${where}: "${fd.name}" dùng cột không có "${a.ref}"`);
      }
    };
    for (const fd of fs.fields) {
      checkDerive(fd, byName, "bộ trường");
      if (fd.type === "list" && Array.isArray(fd.columns)) {
        const cols = new Map();
        for (const c of fd.columns) checkField(c, cols, `danh sách "${fd.name}"`);
        for (const c of fd.columns) checkDerive(c, cols, `danh sách "${fd.name}"`);
      }
    }
    const inProfile = new Set();
    const pids = new Set();
    for (const p of fs.profiles || []) {
      const where = `hồ sơ "${p.id}"`;
      if (pids.has(p.id)) e(`trùng hồ sơ "${p.id}"`);
      pids.add(p.id);
      const keys = p.keys || {};
      const shorts = Object.values(keys);
      if (new Set(shorts).size !== shorts.length) e(`${where}: trùng khoá ngắn`);
      for (const n of Object.keys(keys)) {
        const fd = byName.get(n);
        if (!fd) e(`${where}: trường không có "${n}"`);
        else if (fd.source !== "pdf") e(`${where}: "${n}" không phải trường nguồn pdf`);
        inProfile.add(n);
      }
      for (const n of [...(p.required || []), ...(p.hand || [])]) {
        if (!(n in keys)) e(`${where}: "${n}" không có trong keys`);
      }
      const r = p.region;
      if (!r || !(r.y0 >= 0 && r.y1 <= 1 && r.y0 < r.y1 && (r.x0 === undefined || (r.x0 >= 0 && r.x1 <= 1 && r.x0 < r.x1)))) {
        e(`${where}: vùng cắt không hợp lệ`);
      }
      if (p.filename_hint) { try { new RegExp(p.filename_hint, "u"); } catch (x) { e(`${where}: filename_hint sai regex`); } }
    }
    const ck = fs.checks || {};
    for (const n of ck.date_order || []) {
      const fd = byName.get(n);
      if (!fd) e(`checks.date_order: trường không có "${n}"`); else if (fd.type !== "date") e(`checks.date_order: "${n}" không phải kiểu ngày`);
    }
    for (const n of Object.values(ck.package || {})) if (!byName.has(n)) e(`checks.package: trường không có "${n}"`);
    for (const fd of fs.fields) if (fd.source === "pdf" && !inProfile.has(fd.name)) e(`"${fd.name}" nguồn pdf nhưng không thuộc hồ sơ nào`);
    return errs;
  }

  TX.fill_fields = {
    TYPES, SOURCES, parts, parse, format, validate, money_words, words_to_money, mst_checksum_ok, end_date,
    derive, derive_inputs, resolve, validate_fieldset,
  };
})(globalThis.TX);
