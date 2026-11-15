/* Bản JS của src/core/excel_reader.py — đọc file Excel input (.xlsx/.xlsm).
 *
 * Python đọc bằng openpyxl(read_only=True, data_only=True). Để giá trị GIỐNG HỆT, file này KHÔNG dùng bộ
 * phân tích ô của SheetJS (SheetJS đổi _x000D_ thành "\r", tự đoán ngày khác openpyxl, bỏ ô trống có style,
 * tính !ref khác <dimension>…). Thay vào đó:
 *   - giải nén ZIP bằng XLSX.CFB (đồng bộ, có sẵn trong SheetJS),
 *   - tự đọc XML của workbook / sharedStrings / styles / sheet theo đúng luật của openpyxl 3.1.5
 *     (openpyxl/reader/excel.py, worksheet/_reader.py, worksheet/_read_only.py, utils/datetime.py).
 *
 * Giá trị ô (kiểu Python) biểu diễn trong JS:
 *   null                 None
 *   "chuỗi"              str  (gồm cả ô lỗi '#N/A' — openpyxl trả nguyên văn)
 *   {k:"i", s:"123"}     int  (giữ dạng chuỗi: số nguyên Python không giới hạn độ lớn)
 *   {k:"f", n:1.5}       float
 *   {k:"b", b:true}      bool
 *   {k:"d", s:"..."}     datetime/date/time/timedelta — chỉ cần str() của Python
 * pystr(v) = str(v) của Python.
 */
(function (TX) {
  "use strict";

  const ERROR_CELLS = new Set(["#N/A", "#REF!", "#VALUE!", "#DIV/0!", "#NAME?", "#NULL!", "#NUM!"]);

  const NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const CT_SHARED_STRINGS = "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml";
  const CT_WORKBOOK = [   // openpyxl reader/excel.py: _find_workbook_part — thứ tự XLTM, XLTX, XLSM, XLSX
    "application/vnd.ms-excel.template.macroEnabled.main+xml",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml",
    "application/vnd.ms-excel.sheet.macroEnabled.main+xml",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
  ];

  // ===================================================================== tiện ích kiểu Python
  /** repr(float) của Python (ngưỡng chuyển dạng mũ khác String(n) của JS). */
  function py_float_repr(n) {
    if (Number.isNaN(n)) return "nan";
    if (!Number.isFinite(n)) return n > 0 ? "inf" : "-inf";
    if (n === 0) return Object.is(n, -0) ? "-0.0" : "0.0";
    const neg = n < 0;
    const m = /^(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(Math.abs(n).toExponential());
    const digits = m[1] + (m[2] || "");
    const exp = Number(m[3]);
    const decpt = exp + 1;                       // giá trị = 0.digits × 10^decpt
    let out;
    if (decpt > -4 && decpt <= 16) {
      if (decpt <= 0) out = "0." + "0".repeat(-decpt) + digits;
      else if (decpt >= digits.length) out = digits + "0".repeat(decpt - digits.length) + ".0";
      else out = digits.slice(0, decpt) + "." + digits.slice(decpt);
    } else {
      out = digits[0] + (digits.length > 1 ? "." + digits.slice(1) : "") +
        "e" + (exp < 0 ? "-" : "+") + String(Math.abs(exp)).padStart(2, "0");
    }
    return (neg ? "-" : "") + out;
  }

  /** str(v) của Python cho giá trị ô. */
  function pystr(v) {
    if (v === null || v === undefined) return "None";
    if (typeof v === "string") return v;
    switch (v.k) {
      case "i": return v.s;
      case "f": return py_float_repr(v.n);
      case "b": return v.b ? "True" : "False";
      case "d": return v.s;
      default: return String(v);
    }
  }

  /** `if isinstance(v, float) and v.is_integer(): v = int(v)` */
  function int_if_integral(v) {
    if (v && typeof v === "object" && v.k === "f" && Number.isInteger(v.n)) return { k: "i", s: BigInt(v.n).toString() };
    return v;
  }

  /** repr() của chuỗi Python (đủ cho thông báo lỗi). */
  function py_repr_str(s) {
    const q = s.includes("'") && !s.includes('"') ? '"' : "'";
    let out = "";
    for (const ch of s) {
      if (ch === "\\") out += "\\\\";
      else if (ch === q) out += "\\" + q;
      else if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (ch === "\t") out += "\\t";
      else out += ch;
    }
    return q + out + q;
  }
  const py_repr_list = (arr) => "[" + arr.map(py_repr_str).join(", ") + "]";

  // openpyxl/utils/cell.py
  function get_column_letter(idx) {
    if (!(idx >= 1 && idx <= 18278)) throw new Error(`Số cột không hợp lệ: ${idx}`);
    let s = "";
    while (idx > 0) { const r = (idx - 1) % 26; s = String.fromCharCode(65 + r) + s; idx = Math.floor((idx - 1) / 26); }
    return s;
  }
  function column_index_from_string(col) {
    const c = String(col == null ? "" : col).toUpperCase();
    if (!/^[A-Z]{1,3}$/.test(c)) throw new Error(`Tên cột không hợp lệ: ${py_repr_str(String(col))}`);
    let n = 0;
    for (const ch of c) n = n * 26 + (ch.charCodeAt(0) - 64);
    if (n > 18278) throw new Error(`Tên cột không hợp lệ: ${py_repr_str(String(col))}`);
    return n;
  }
  // openpyxl utils/cell.py: range_boundaries (ABSOLUTE_RE)
  const RE_RANGE = /^\$?([A-Za-z]{1,3})?\$?(\d+)?(?::\$?([A-Za-z]{1,3})?\$?(\d+)?)?$/;
  function range_boundaries(ref) {
    const m = RE_RANGE.exec(ref || "");
    if (!m || (!m[1] && !m[2] && !m[3] && !m[4])) throw new Error(`${ref} is not a valid coordinate or range`);
    let [, c1, r1, c2, r2] = m;
    if (/:/.test(ref)) {
      const all4 = c1 && r1 && c2 && r2, colsOnly = c1 && c2 && !r1 && !r2, rowsOnly = r1 && r2 && !c1 && !c2;
      if (!(all4 || colsOnly || rowsOnly)) throw new Error(`${ref} is not a valid coordinate or range`);
    }
    const min_col = c1 ? column_index_from_string(c1) : null;
    const min_row = r1 ? parseInt(r1, 10) : null;
    const max_col = c2 ? column_index_from_string(c2) : min_col;
    const max_row = r2 ? parseInt(r2, 10) : min_row;
    return { min_col, min_row, max_col, max_row };
  }

  // ===================================================================== XML tối giản (giống ElementTree)
  const RE_TOKEN = /<([A-Za-z_][\w.\-]*(?::[A-Za-z_][\w.\-]*)?)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<\/([A-Za-z_][\w.\-]*(?::[A-Za-z_][\w.\-]*)?)\s*>|<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|([^<]+)|(<)/g;
  const RE_ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  const ENT = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

  function _unent(s) {
    if (s.indexOf("&") < 0) return s;
    return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (m, e) => {
      if (e[0] === "#") {
        const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return String.fromCodePoint(cp);
      }
      return ENT[e] !== undefined ? ENT[e] : m;
    });
  }
  // XML: xuống dòng \r\n / \r -> \n (trước khi giải thực thể); thuộc tính: \t \n \r -> dấu cách
  const _text = (raw) => _unent(raw.indexOf("\r") < 0 ? raw : raw.replace(/\r\n?/g, "\n"));
  const _attrv = (raw) => _unent(raw.replace(/\r\n|[\t\n\r]/g, " "));

  /** Phân tích XML thành cây {tag (tên cục bộ), ns, attrs:{tên gốc: giá trị}, kids, text}.
   *  text = phần chữ TRƯỚC con đầu tiên (như Element.text). */
  function parse_xml(src) {
    const root = { tag: "#root", ns: null, attrs: {}, kids: [], text: null };
    const stack = [root];
    const nsStack = [{ xml: "http://www.w3.org/XML/1998/namespace" }];
    RE_TOKEN.lastIndex = 0;
    let m;
    while ((m = RE_TOKEN.exec(src)) !== null) {
      const top = stack[stack.length - 1];
      if (m[1] !== undefined) {
        const attrs = {};
        let nsMap = nsStack[nsStack.length - 1];
        if (m[2]) {
          RE_ATTR.lastIndex = 0;
          let a, own = null;
          while ((a = RE_ATTR.exec(m[2])) !== null) {
            const v = _attrv(a[2] !== undefined ? a[2] : a[3]);
            attrs[a[1]] = v;
            if (a[1] === "xmlns" || a[1].startsWith("xmlns:")) {
              if (!own) own = Object.assign({}, nsMap);
              own[a[1] === "xmlns" ? "" : a[1].slice(6)] = v;
            }
          }
          if (own) nsMap = own;
        }
        const qn = m[1], ci = qn.indexOf(":");
        const node = { tag: ci < 0 ? qn : qn.slice(ci + 1), ns: nsMap[ci < 0 ? "" : qn.slice(0, ci)] || null,
          attrs, kids: [], text: null, _ns: nsMap };
        top.kids.push(node);
        if (!m[3]) { stack.push(node); nsStack.push(nsMap); }
      } else if (m[4] !== undefined) {
        if (stack.length > 1) { stack.pop(); nsStack.pop(); }
      } else if (m[5] !== undefined) {
        if (!top.kids.length) top.text = (top.text || "") + m[5];
      } else if (m[6] !== undefined) {
        if (!top.kids.length) top.text = (top.text || "") + _text(m[6]);
      } else if (m[7] !== undefined) {
        throw new Error("XML hỏng (dấu '<' lạc chỗ)");
      }
    }
    return root;
  }
  const kidsOf = (n, tag, ns) => n.kids.filter((k) => k.tag === tag && (ns === undefined || k.ns === ns));
  const kidOf = (n, tag, ns) => n.kids.find((k) => k.tag === tag && (ns === undefined || k.ns === ns)) || null;
  /** Thuộc tính theo tên cục bộ + namespace (vd r:id). */
  function attrNS(node, local, ns) {
    for (const k of Object.keys(node.attrs)) {
      const ci = k.indexOf(":");
      if (ci < 0) continue;
      if (k.slice(ci + 1) === local && node._ns[k.slice(0, ci)] === ns) return node.attrs[k];
    }
    return null;
  }
  function* walk(n) { for (const k of n.kids) { yield k; yield* walk(k); } }

  // ===================================================================== ZIP
  function _u8(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    throw new Error("Dữ liệu file không hợp lệ (cần ArrayBuffer).");
  }
  function _decode(u8) {
    if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder("utf-16le").decode(u8.subarray(2));
    if (u8.length >= 2 && u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder("utf-16be").decode(u8.subarray(2));
    return new TextDecoder("utf-8").decode(u8);   // bỏ BOM UTF-8 tự động
  }
  function read_zip(data) {
    const u8 = _u8(data);
    if (!(u8.length > 4 && u8[0] === 0x50 && u8[1] === 0x4b)) {
      throw new Error("File không phải Excel .xlsx/.xlsm (định dạng .xls cũ hoặc file hỏng). " +
        "Mở bằng Excel rồi lưu lại dạng .xlsx.");
    }
    let cfb;
    try { cfb = XLSX.CFB.read(u8, { type: "array" }); }
    catch (e) { throw new Error("Không giải nén được file Excel (file hỏng?): " + (e && e.message || e)); }
    const files = new Map();
    cfb.FullPaths.forEach((p, i) => {
      const e = cfb.FileIndex[i];
      if (e && e.type === 2 && e.content) files.set(p.replace(/^Root Entry\//, ""), _u8(e.content));
    });
    return files;
  }

  // posixpath.normpath tối giản
  function _normpath(p) {
    const out = [];
    for (const s of p.split("/")) {
      if (s === "" || s === ".") continue;
      if (s === "..") { if (out.length) out.pop(); continue; }
      out.push(s);
    }
    return out.join("/");
  }
  function _rels(files, relsPath, partDir) {
    const out = new Map();
    const raw = files.get(relsPath);
    if (!raw) return out;
    const x = parse_xml(_decode(raw));
    for (const r of walk(x)) {
      if (r.tag !== "Relationship") continue;
      if (r.attrs.TargetMode === "External") continue;
      let t = r.attrs.Target || "";
      t = t.startsWith("/") ? t.slice(1) : _normpath(partDir + "/" + t);
      out.set(r.attrs.Id, { type: r.attrs.Type || "", target: t });
    }
    return out;
  }

  // ===================================================================== định dạng số / ngày
  // openpyxl/styles/numbers.py: BUILTIN_FORMATS là ngày: 14-22, 45-47; timedelta: 46
  const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
  const BUILTIN_TIMEDELTA = new Set([46]);
  const BUILTIN_IDS = new Set([...Array(23).keys(), ...Array.from({ length: 13 }, (_, i) => 37 + i)]);
  const STRIP_RE = /".*?"|\[(?!hh?\]|mm?\]|ss?\])[^\]]*\]/g;
  const TIMEDELTA_RE = /\[hh?\](:mm(:ss(\.0*)?)?)?|\[mm?\](:ss(\.0*)?)?|\[ss?\](\.0*)?/i;
  function is_date_format(fmt) {
    if (fmt === null || fmt === undefined) return false;
    fmt = fmt.split(";")[0].replace(STRIP_RE, "");
    return /(?<![_\\])[dmhysDMHYS]/.test(fmt);
  }
  function is_timedelta_format(fmt) {
    if (fmt === null || fmt === undefined) return false;
    return TIMEDELTA_RE.test(fmt.split(";")[0]);
  }

  function _read_styles(files) {
    // openpyxl/styles/stylesheet.py: _normalise_numbers — luôn đọc xl/styles.xml (đường cố định)
    const date = new Set(), td = new Set();
    const raw = files.get("xl/styles.xml");
    if (!raw) return { date, td };
    const x = parse_xml(_decode(raw));
    const ss = kidOf(x, "styleSheet");
    if (!ss) return { date, td };
    const custom = new Map();
    const nf = kidOf(ss, "numFmts");
    if (nf) for (const n of kidsOf(nf, "numFmt")) custom.set(parseInt(n.attrs.numFmtId, 10), n.attrs.formatCode);
    const xfs = kidOf(ss, "cellXfs");
    (xfs ? kidsOf(xfs, "xf") : []).forEach((xf, idx) => {
      const id = xf.attrs.numFmtId !== undefined ? parseInt(xf.attrs.numFmtId, 10) : 0;
      let isDate, isTd;
      if (custom.has(id)) { const f = custom.get(id); isDate = is_date_format(f); isTd = is_timedelta_format(f); }
      else { isDate = BUILTIN_IDS.has(id) && BUILTIN_DATE.has(id); isTd = BUILTIN_TIMEDELTA.has(id); }
      if (isDate) date.add(idx);
      if (isTd) td.add(idx);
    });
    return { date, td };
  }

  const pad = (n, w) => String(n).padStart(w, "0");
  function _round_half_even(x) {
    const f = Math.floor(x), d = x - f;
    if (d < 0.5) return f;
    if (d > 0.5) return f + 1;
    return f % 2 === 0 ? f : f + 1;
  }
  const MS_DAY = 86400000;
  const EPOCH_WIN = Date.UTC(1899, 11, 30);     // openpyxl WINDOWS_EPOCH
  const EPOCH_MAC = Date.UTC(1904, 0, 1);       // CALENDAR_MAC_1904

  function _fmt_datetime(ms, us) {
    const d = new Date(ms);
    const y = d.getUTCFullYear();
    if (!(y >= 1 && y <= 9999)) return null;               // OverflowError
    let s = `${pad(y, 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)} ` +
      `${pad(d.getUTCHours(), 2)}:${pad(d.getUTCMinutes(), 2)}:${pad(d.getUTCSeconds(), 2)}`;
    if (us) s += "." + pad(us, 6);
    return s;
  }
  function _fmt_timedelta(totalUs) {
    // str(datetime.timedelta)
    const DAY = 86400000000n;
    let t = BigInt(totalUs);
    let days = t / DAY; let rem = t % DAY;
    if (rem < 0n) { rem += DAY; days -= 1n; }
    const us = Number(rem % 1000000n), secs = Number(rem / 1000000n);
    let s = `${Math.floor(secs / 3600)}:${pad(Math.floor(secs / 60) % 60, 2)}:${pad(secs % 60, 2)}`;
    if (us) s += "." + pad(us, 6);
    if (days !== 0n) s = `${days} day${days === 1n || days === -1n ? "" : "s"}, ` + s;
    return s;
  }
  /** openpyxl utils/datetime.py: from_excel -> str() của kết quả, hoặc null nếu tràn (=> "#VALUE!"). */
  function from_excel_str(value, mac1904, timedelta) {
    if (timedelta) {
      let us = _round_half_even(value * 86400e6);
      if (us % 1e6 !== 0) {
        const secs = Math.floor(us / 1e6);
        const micro = us - secs * 1e6;
        us = secs * 1e6 + _round_half_even(micro / 1000) * 1000;
      }
      return _fmt_timedelta(us);
    }
    const day = Math.floor(value), fraction = value - day;
    const ms = _round_half_even(fraction * 86400 * 1000);
    const diffDays = Math.floor(ms / MS_DAY);
    if (value >= 0 && value < 1 && diffDays === 0) {
      const secs = Math.floor(ms / 1000), us = (ms % 1000) * 1000;
      let s = `${pad(Math.floor(secs / 3600), 2)}:${pad(Math.floor(secs / 60) % 60, 2)}:${pad(secs % 60, 2)}`;
      if (us) s += "." + pad(us, 6);
      return s;
    }
    let d = day;
    if (value > 0 && value < 60 && !mac1904) d += 1;
    if (Math.abs(d) > 999999999) return null;
    const t = (mac1904 ? EPOCH_MAC : EPOCH_WIN) + d * MS_DAY + ms;
    if (!Number.isFinite(t) || Math.abs(t) > 8.64e15) return null;
    return _fmt_datetime(t, (((ms % 1000) + 1000) % 1000) * 1000);
  }
  // openpyxl utils/datetime.py: from_ISO8601 (ô t="d")
  const ISO_RE = /^(?:(\d{4})-(\d{2})-(\d{2}))?T?(?:(\d{2}):(\d{2})(?::(\d{2})(\.\d{1,3})?)?)?Z?/;
  function from_iso_str(s) {
    if (!s) return null;
    const m = ISO_RE.exec(s);
    if (m && m.slice(1).some((x) => x !== undefined)) {
      const us = m[7] ? Math.trunc(parseFloat(m[7]) * 1e6) : 0;
      const tm = `${pad(+(m[4] || 0), 2)}:${pad(+(m[5] || 0), 2)}:${pad(+(m[6] || 0), 2)}` + (us ? "." + pad(us, 6) : "");
      if (m[1] === undefined) return tm;
      const dt = `${m[1]}-${m[2]}-${m[3]}`;
      if (m[4] === undefined) return dt;
      return dt + " " + tm;
    }
    return s;
  }

  // ===================================================================== số
  // worksheet/_reader.py: _cast_number
  function _cast_number(value) {
    if (/[.Ee]/.test(value)) {
      const t = value.trim().replace(/(?<=\d)_(?=\d)/g, "");
      const n = /^[+-]?(\d+\.?\d*|\.\d+)([Ee][+-]?\d+)?$/.test(t) ? Number(t)
        : /^[+-]?(inf|infinity)$/i.test(t) ? (t[0] === "-" ? -Infinity : Infinity)
          : /^[+-]?nan$/i.test(t) ? NaN : undefined;
      if (n === undefined) throw new Error(`could not convert string to float: ${py_repr_str(value)}`);
      return { k: "f", n };
    }
    const t = value.trim().replace(/(?<=\d)_(?=\d)/g, "");
    if (!/^[+-]?\d+$/.test(t)) throw new Error(`invalid literal for int() with base 10: ${py_repr_str(value)}`);
    return { k: "i", s: BigInt(t).toString() };
  }
  const _num = (v) => (v.k === "i" ? Number(v.s) : v.n);

  // cell/text.py: Text.content — t + các r/t (bỏ rPh); con nhận theo TÊN CỤC BỘ
  function _text_content(node) {
    let plain = null; const rich = [];
    for (const k of node.kids) {
      if (k.tag === "t") plain = k.text;
      else if (k.tag === "r") {
        let t = null;
        for (const kk of k.kids) if (kk.tag === "t") t = kk.text;
        rich.push(t);
      }
    }
    let s = plain !== null ? plain : "";
    for (const t of rich) if (t !== null) s += t;
    return s;
  }

  function _read_shared_strings(files, ctypes) {
    const ct = ctypes.overrides.find((o) => o.ct === CT_SHARED_STRINGS);
    if (!ct) return [];
    const raw = files.get(ct.part.replace(/^\//, ""));
    if (!raw) throw new Error("File Excel thiếu phần sharedStrings.");
    const x = parse_xml(_decode(raw));
    const out = [];
    for (const n of walk(x)) {
      if (n.tag === "si" && n.ns === NS_MAIN) out.push(_text_content(n).split("x005F_").join(""));
    }
    return out;
  }

  function _content_types(files) {
    const raw = files.get("[Content_Types].xml");
    if (!raw) throw new Error("File Excel không hợp lệ (thiếu [Content_Types].xml).");
    const x = parse_xml(_decode(raw));
    const overrides = [], defaults = [];
    for (const n of walk(x)) {
      if (n.tag === "Override") overrides.push({ part: n.attrs.PartName || "", ct: n.attrs.ContentType || "" });
      else if (n.tag === "Default") defaults.push({ ext: n.attrs.Extension || "", ct: n.attrs.ContentType || "" });
    }
    return { overrides, defaults };
  }

  // ===================================================================== workbook
  /** Mở workbook (đồng bộ). Trả Wb = { name, sheets: [tên sheet], ... }. */
  function open_workbook(data, name) {
    const files = read_zip(data);
    const ctypes = _content_types(files);
    let wbPart = null;
    for (const ct of CT_WORKBOOK) {
      const o = ctypes.overrides.find((x) => x.ct === ct);
      if (o) { wbPart = o.part.replace(/^\//, ""); break; }
    }
    if (!wbPart && ctypes.defaults.some((d) => CT_WORKBOOK.includes(d.ct))) wbPart = "xl/workbook.xml";
    if (!wbPart) throw new Error("File không chứa workbook Excel hợp lệ.");
    const wbRaw = files.get(wbPart);
    if (!wbRaw) throw new Error("File Excel thiếu phần workbook.");
    const wbx = parse_xml(_decode(wbRaw));
    const book = kidOf(wbx, "workbook");
    const dir = wbPart.includes("/") ? wbPart.slice(0, wbPart.lastIndexOf("/")) : "";
    const relsPath = (dir ? dir + "/" : "") + "_rels/" + wbPart.slice(wbPart.lastIndexOf("/") + 1) + ".rels";
    const rels = _rels(files, relsPath, dir);

    let mac1904 = false;
    const pr = book && kidOf(book, "workbookPr");
    if (pr && pr.attrs.date1904 !== undefined) mac1904 = ["true", "1"].includes(String(pr.attrs.date1904).toLowerCase());

    const sheetsNode = book && kidOf(book, "sheets");
    const sheets = [];
    for (const s of sheetsNode ? kidsOf(sheetsNode, "sheet") : []) {
      const rid = attrNS(s, "id", NS_REL);
      const rel = rels.get(rid);
      if (!rel || !files.has(rel.target)) continue;            // openpyxl: target không có trong zip -> bỏ
      sheets.push({ name: s.attrs.name, path: rel.target, chart: rel.type.includes("chartsheet") });
    }
    const shared = _read_shared_strings(files, ctypes);
    const styles = _read_styles(files);
    return {
      name: name || "",
      sheets: sheets.map((s) => s.name),
      _x: { files, sheets, shared, styles, mac1904, cache: new Map() },
    };
  }

  function list_sheets(wb) { return wb.sheets.slice(); }

  function _sheet_entry(wb, sheet) {
    const e = wb._x.sheets.find((s) => s.name === sheet);
    if (!e) {
      throw new Error(`Không có sheet ${py_repr_str(String(sheet))}. Có: ${py_repr_list(wb.sheets)}`);
    }
    if (e.chart) throw new Error(`Sheet ${py_repr_str(sheet)} là biểu đồ (chartsheet), không có dữ liệu ô.`);
    return e;
  }

  /** Phân tích XML 1 sheet (có cache). -> { dim, rows:[{idx, cells:[{row, column, v, f}]}] }
   *  v = giá trị kiểu data_only=True; f = ô có phần tử <f> (data_type 'f' khi data_only=False). */
  function _parse_sheet(wb, entry) {
    const cache = wb._x.cache;
    if (cache.has(entry.path)) return cache.get(entry.path);
    const x = parse_xml(_decode(wb._x.files.get(entry.path)));
    const ws = x.kids.find((k) => k.tag === "worksheet") || x;
    const { shared, styles, mac1904 } = wb._x;

    // parse_dimensions: <dimension> trong main ns, trước khi </sheetData> kết thúc
    let dim = null;
    for (const n of ws.kids) {
      if (n.tag === "sheetData" && n.ns === NS_MAIN) break;
      if (n.tag === "dimension" && n.ns === NS_MAIN) { dim = range_boundaries(n.attrs.ref); break; }
    }

    const rows = [];
    let row_counter = 0;
    const visitRows = (node) => {
      for (const r of node.kids) {
        if (r.tag === "row" && r.ns === NS_MAIN) rows.push(_parse_row(r));
        else if (r.kids.length) visitRows(r);
      }
    };
    function _parse_row(r) {
      const ra = r.attrs.r;
      if (ra !== undefined) {
        if (/^\s*[+-]?\d+\s*$/.test(ra)) row_counter = parseInt(ra, 10);
        else {
          const v = Number(ra);
          if (Number.isInteger(v)) row_counter = v;
          else throw new Error(`${ra} is not a valid row number`);
        }
      } else row_counter += 1;
      let col_counter = 0;
      const cells = [];
      for (const c of r.kids) {
        // worksheet/_reader.py: parse_cell
        let data_type = c.attrs.t !== undefined ? c.attrs.t : "n";
        const coord = c.attrs.r;
        let style_id = c.attrs.s !== undefined ? c.attrs.s : 0;
        if (style_id) style_id = parseInt(style_id, 10);
        let value = null;
        if (data_type !== "inlineStr") {
          const vn = c.kids.find((k) => k.tag === "v" && k.ns === NS_MAIN);
          value = vn ? (vn.text || null) : null;
        }
        let row, column;
        if (coord) {
          const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(coord);
          if (!m) throw new Error(`Invalid cell coordinates (${coord})`);
          row = parseInt(m[2], 10); column = column_index_from_string(m[1]);
          col_counter = column;
        } else { col_counter += 1; row = row_counter; column = col_counter; }
        const hasF = c.kids.some((k) => k.tag === "f" && k.ns === NS_MAIN);
        let v = null;
        if (value !== null) {
          if (data_type === "n") {
            v = _cast_number(value);
            if (styles.date.has(style_id)) {
              const s = from_excel_str(_num(v), mac1904, styles.td.has(style_id));
              v = s === null ? "#VALUE!" : { k: "d", s };
            }
          } else if (data_type === "s") {
            const i = Number(value.trim());
            if (!Number.isInteger(i)) throw new Error(`invalid literal for int() with base 10: ${py_repr_str(value)}`);
            v = shared[i];
            if (v === undefined) throw new Error("list index out of range (sharedStrings)");
          } else if (data_type === "b") {
            v = { k: "b", b: BigInt(_cast_number(value).s || "0") !== 0n };
          } else if (data_type === "d") {
            const s = from_iso_str(value);
            v = s === null ? null : { k: "d", s };
          } else v = value;                    // "str", "e", kiểu lạ: giữ nguyên chuỗi
        } else if (data_type === "inlineStr") {
          const is = c.kids.find((k) => k.tag === "is" && k.ns === NS_MAIN);
          if (is) v = _text_content(is);
        }
        cells.push({ row, column, v, f: hasF });
      }
      return { idx: row_counter, cells };
    }
    visitRows(ws);
    const out = { dim, rows };
    cache.set(entry.path, out);
    return out;
  }

  const EMPTY = Object.freeze({ row: null, column: null, v: null, f: false, empty: true });

  /** Worksheet.iter_rows của openpyxl ở chế độ read_only (ReadOnlyWorksheet._cells_by_row). */
  function iter_rows(sh, opts = {}) {
    const min_col = opts.min_col || 1;
    const min_row = opts.min_row || 1;
    const max_col = opts.max_col || (sh.dim ? sh.dim.max_col : null);
    const max_row = opts.max_row || (sh.dim ? sh.dim.max_row : null);
    const empty_row = max_col ? new Array(max_col + 1 - min_col).fill(EMPTY) : [];
    const out = [];
    let counter = min_row, idx = 1;
    for (const r of sh.rows) {
      idx = r.idx;
      if (max_row !== null && max_row !== undefined && idx > max_row) break;
      for (; counter < idx; counter++) out.push(empty_row);
      if (counter <= idx) { out.push(_get_row(r.cells, min_col, max_col)); counter++; }
    }
    if (max_row !== null && max_row !== undefined && max_row < idx) {
      for (; counter <= max_row; counter++) out.push(empty_row);
    }
    return out;
  }
  function _get_row(cells, min_col, max_col) {
    if (!cells.length && !max_col) return [];
    const mc = max_col || cells[cells.length - 1].column;
    const width = mc + 1 - min_col;
    const row = new Array(Math.max(width, 0)).fill(EMPTY);
    for (const c of cells) if (min_col <= c.column && c.column <= mc) row[c.column - min_col] = c;
    return row;
  }

  const _clean_ws = (v) => TX.normalize.clean_ws(v === null || v === undefined ? null : pystr(v));

  // ===================================================================== API (excel_reader.py)
  // excel_reader.py: peek
  function peek(wb, sheet, n_rows = 12, max_cols = 30) {
    const sh = _parse_sheet(wb, _sheet_entry(wb, sheet));
    const ncol = Math.min((sh.dim && sh.dim.max_col) || max_cols, max_cols);
    const headers = [];
    for (let c = 1; c <= ncol; c++) headers.push(get_column_letter(c));
    const rows = [];
    const it = iter_rows(sh, { min_row: 1, max_row: n_rows, max_col: ncol });
    for (let i = 0; i < it.length; i++) {
      rows.push(it[i].map((c) => _clean_ws(c.v)));
      if (i + 1 >= n_rows) break;
    }
    return { headers, rows };
  }

  // excel_reader.py: guess_columns
  const HINTS = [
    ["ActiveIngredient", ["hoạt chất", "hoat chat", "active ingredient", "ingredient", "duoc chat", "dược chất"]],
    ["Strength", ["nồng độ", "nong do", "hàm lượng", "ham luong", "strength", "concentration"]],
    ["ProductName", ["tên thuốc", "ten thuoc", "product name", "tên sp"]],
    ["ProductCode", ["mã sản phẩm", "ma san pham", "product code", "mã sp"]],
  ];
  function guess_columns(wb, sheet, header_row = 1) {
    const sh = _parse_sheet(wb, _sheet_entry(wb, sheet));
    const found = {};
    for (const [f] of HINTS) found[f] = null;
    for (const row of iter_rows(sh, { min_row: 1, max_row: Math.max(header_row, 5) })) {
      for (const cell of row) {
        const txt = _clean_ws(cell.v).toLowerCase();
        if (!txt) continue;
        for (const [field, keys] of HINTS) {
          if (found[field] === null && keys.some((k) => txt.includes(k))) found[field] = get_column_letter(cell.column);
        }
      }
    }
    return found;
  }

  // excel_reader.py: read_rows
  function read_rows(wb, sheet, column_map, start_row) {
    const col_idx = [];
    for (const [f, c] of Object.entries(column_map || {})) if (c) col_idx.push([f, column_index_from_string(c)]);
    if (!wb.sheets.includes(sheet)) {
      throw new Error(`Không có sheet ${py_repr_str(String(sheet))}. Có: ${py_repr_list(wb.sheets)}`);
    }
    const sh = _parse_sheet(wb, _sheet_entry(wb, sheet));
    const out = [];
    let r_i = start_row;
    for (const row of iter_rows(sh, { min_row: start_row })) {
      const rec = {};
      for (const [f, ci] of col_idx) {
        const v = ci - 1 < row.length ? row[ci - 1].v : null;
        const s = _clean_ws(int_if_integral(v));
        rec[f] = (!s || ERROR_CELLS.has(s)) ? null : s;
      }
      if (!Object.values(rec).every((v) => v === null)) {
        rec.SourceRow = r_i;
        out.push(rec);
      }
      r_i++;
    }
    return out;
  }

  /** Workbook đã mở (để module khác như master_importer dùng chung). */
  function sheet_rows(wb, sheet, opts) {
    return iter_rows(_parse_sheet(wb, _sheet_entry(wb, sheet)), opts);
  }

  TX.excel_reader = {
    ERROR_CELLS, open_workbook, list_sheets, peek, guess_columns, read_rows,
    // nội bộ, dùng chung với master_importer / test
    sheet_rows, iter_rows, pystr, py_float_repr, int_if_integral, py_repr_str, py_repr_list,
    get_column_letter, column_index_from_string, range_boundaries, parse_xml, read_zip,
    is_date_format, is_timedelta_format, from_excel_str,
  };
})(globalThis.TX);
