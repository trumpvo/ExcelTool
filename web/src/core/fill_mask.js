/* TX.fill_mask — che dữ liệu nhạy cảm trước khi gửi văn bản Word cho AI (spec web/SPEC_DIEN_MAU.md §5; task T052).
 *
 *   mask(text, { known:[{value, type, label}], layer3:false }) -> { text, map:{"<MST_1>": "gốc"}, hits:[…], leaks:[…] }
 *     Lớp 1: giá trị đã biết (+ biến thể: không dấu, hoa/thường, gộp khoảng trắng; số bỏ dấu phân cách).
 *     Lớp 2: regex MST, CCCD/CMND, điện thoại VN, email, số tài khoản sau nhãn, số tiền kèm "đồng/VNĐ".
 *     Lớp 3 (tắt mặc định): chữ sau "Ông/Bà", "Đại diện:", "Địa chỉ:", "Chức vụ:" tới hết câu/ô.
 *     Mã che theo LOẠI chung (<TEN_1>, <SDT_2>…), không theo tên trường. Cùng giá trị -> cùng mã.
 *     Chuỗi "<CHU_n>" có sẵn trong văn bản -> thoát thành "‹CHU_n›" trước khi che.
 *     leaks = chốt chặn §5.2: chạy lại lớp 1 + 2 trên bản đã che; còn kết quả -> UI chặn gửi.
 *   unmask(s, map) -> { text, unknown:[mã AI bịa] }   (chỉ áp cho quote/before AI trả)
 *   detect(text, known) -> [{ type, start, end, text, layer }]   (lớp 1 + 2, không thay)
 * Không che: chữ giữ chỗ (…, ___, (...)), nhãn ("Mã số thuế", "Điện thoại"), mã đoạn [¶n].
 */
(function (TX) {
  "use strict";

  const CODE_RE = /<([A-Z]+_\d+)>/g;
  const ESC_RE = /‹([A-Z]+_\d+)›/g;
  const isAlnum = (c) => !!c && /[\p{L}\p{N}]/u.test(c);

  // ---------- gấp chữ + bản đồ offset ----------
  /** fold(text) -> { s, map } : s = không dấu, chữ thường, khoảng trắng gộp 1; map[k] = offset gốc của s[k]. */
  function fold(text) {
    let s = "";
    const map = [];
    let prevSpace = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (/\s/u.test(ch)) {
        if (!prevSpace) { s += " "; map.push(i); }
        prevSpace = true;
        continue;
      }
      prevSpace = false;
      const f = ch === "đ" || ch === "Đ" ? "d" : ch.normalize("NFD").replace(/\p{Mn}/gu, "").toLowerCase();
      for (const c of f) { s += c; map.push(i); }
    }
    return { s, map };
  }
  const foldStr = (t) => fold(String(t)).s.trim();
  const digits = (t) => String(t).replace(/\D+/g, "");

  // ---------- loại mã ----------
  const NUMERIC = new Set(["mst", "cccd", "phone", "money", "number", "stk"]);
  function codeType(k) {
    const t = k.type, L = foldStr(k.label || "");
    if (t === "mst") return "MST";
    if (t === "cccd") return "CCCD";
    if (t === "phone") return "SDT";
    if (t === "email") return "EMAIL";
    if (t === "money") return "TIEN";
    if (t === "date") return "NGAY";
    if (t === "number") return "SO";
    if (/tai khoan/.test(L)) return "STK";
    if (/dia chi/.test(L)) return "DIACHI";
    if (/(^|\s)(ten|ong|ba|dai dien|nguoi)(\s|$)/.test(L)) return "TEN";
    if (/chuc vu/.test(L)) return "CHUCVU";
    return "CHU";
  }

  // ---------- tìm ----------
  /** Dải số trong văn bản: chữ số nối bằng 1 ký tự [ .,-] -> [{start, end, d}] */
  function numberRuns(text) {
    const out = [];
    const re = /\d(?:[ .,\- ]?\d)*/g;
    let m;
    while ((m = re.exec(text))) out.push({ start: m.index, end: m.index + m[0].length, d: digits(m[0]) });
    return out;
  }

  /** Lớp 1: chỗ khớp giá trị đã biết. -> [{start, end, key, type}] */
  function findKnown(text, known) {
    const hits = [];
    const F = fold(text);
    let runs = null;
    for (const k of known || []) {
      const v = String(k.value == null ? "" : k.value).trim();
      if (!v) continue;
      const type = codeType(k);
      const numeric = NUMERIC.has(k.type) || type === "STK" || /^[\d\s.,\-+()]+$/.test(v);
      if (numeric) {
        const d = digits(v);
        if (d.length < 3) continue;
        runs = runs || numberRuns(text);
        for (const r of runs) if (r.d === d || (k.type === "phone" && r.d.replace(/^84/, "0") === d.replace(/^84/, "0"))) hits.push({ start: r.start, end: r.end, key: "#" + d, type });
        // tiền có thể ghi kèm phần thập phân ",00" -> so cả phần nguyên
        continue;
      }
      const fv = foldStr(v);
      if (fv.length < 3) continue;
      let from = 0, at;
      while ((at = F.s.indexOf(fv, from)) >= 0) {
        from = at + 1;
        const a = F.map[at], bEnd = F.map[at + fv.length - 1] + 1;
        if (isAlnum(text[a - 1]) || isAlnum(text[bEnd])) continue;      // nguyên từ
        hits.push({ start: a, end: bEnd, key: "=" + fv, type });
      }
    }
    return hits;
  }

  /** Số 10 chữ số: MST hay điện thoại? Theo nhãn đứng trước (≤ 25 ký tự), không có nhãn thì theo đầu số di động. */
  function _mstOrPhone(text, start, s) {
    if (s.includes("-")) return "MST";
    const before = foldStr(text.slice(Math.max(0, start - 25), start));
    const iPhone = Math.max(before.lastIndexOf("dien thoai"), before.lastIndexOf("dt"), before.lastIndexOf("sdt"), before.lastIndexOf("fax"), before.lastIndexOf("tel"));
    const iTax = Math.max(before.lastIndexOf("mst"), before.lastIndexOf("thue"));
    if (iPhone !== iTax) return iPhone > iTax ? "SDT" : "MST";
    return /^0[35789]/.test(s) ? "SDT" : "MST";
  }

  const RX = [
    { type: "EMAIL", re: /[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g },
    { type: "MST", re: /(?<![\d])\d{10}(?:-\d{3})?(?![\d])/g, classify: _mstOrPhone },
    { type: "SDT", re: /(?<![\d+])(?:\+84|84|0)(?:[ .\-]?\d){9}(?![\d])/g, test: (s) => /^(\+?84|0)[1-9]/.test(s.replace(/[ .\-]/g, "")) },
    { type: "CCCD", re: /(?<![\d])(?:\d{12}|\d{9})(?![\d])/g },
    { type: "STK", re: /(?:số\s+tài\s+khoản|tài\s+khoản|STK|TK)\s*(?:số)?\s*[:：]?\s*(\d(?:[ .\-]?\d){8,15})(?![\d])/giu, group: 1 },
    { type: "TIEN", re: /(?<![\d.,])(\d{1,3}(?:[.,]\d{3})+|\d{4,})(?:,\d{1,2})?(?=\s*(?:đồng|VNĐ|VND|đ\b))/gu, group: 1 },
  ];
  /** Lớp 2. -> [{start, end, key, type}] */
  function findRegex(text) {
    const hits = [];
    for (const r of RX) {
      r.re.lastIndex = 0;
      let m;
      while ((m = r.re.exec(text))) {
        let s = m[0], start = m.index;
        if (r.group) { s = m[r.group]; start = m.index + m[0].lastIndexOf(s); }
        if (r.test && !r.test(s)) continue;
        const type = r.classify ? r.classify(text, start, s) : r.type;
        hits.push({ start, end: start + s.length, key: "#" + digits(s) + (type === "EMAIL" ? s.toLowerCase() : ""), type });
      }
    }
    return hits;
  }

  const L3 = [
    { type: "TEN", re: /(?:^|[\s(])(?:Ông\/Bà|Ông|Bà|[Đđ]ại diện(?:\s+là)?\s*:?)\s+/gu },
    { type: "DIACHI", re: /địa chỉ\s*:\s*/giu },
    { type: "CHUCVU", re: /chức vụ\s*:\s*/giu },
  ];
  const PLACEHOLDERISH = /^[\s.…_\-()[\]x]*$/iu;
  /** Lớp 3: chữ sau nhãn tới hết câu / ô / nhãn ⟦. -> [{start, end, key, type}] */
  function findLabel(text) {
    const hits = [];
    for (const r of L3) {
      r.re.lastIndex = 0;
      let m;
      while ((m = r.re.exec(text))) {
        let start = m.index + m[0].length;
        const lead = /^(?:Ông\/Bà|Ông|Bà)\s+/u.exec(text.slice(start));     // "Đại diện: Ông X" -> che X
        if (lead) start += lead[0].length;
        const rest = text.slice(start);
        const stop = rest.search(/[.;‖¦\n⟦[]|,\s*(?:chức vụ|điện thoại|mã số thuế|email)|\s{3,}| ⏎ /iu);
        let end = start + (stop < 0 ? rest.length : stop);
        while (end > start && /\s/u.test(text[end - 1])) end--;
        const val = text.slice(start, end);
        if (!val || PLACEHOLDERISH.test(val) || val.length < 2) continue;
        hits.push({ start, end, key: "=" + foldStr(val), type: r.type });
      }
    }
    return hits;
  }

  /** Bỏ chồng lấn: giữ đoạn dài hơn, rồi đoạn đến trước. */
  function _resolve(hits) {
    const sorted = hits.slice().sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
    const kept = [];
    for (const h of sorted) if (!kept.some((k) => h.start < k.end && k.start < h.end)) kept.push(h);
    return kept.sort((a, b) => a.start - b.start);
  }

  function detect(text, known) {
    return _resolve([...findKnown(text, known).map((h) => ({ ...h, layer: 1 })), ...findRegex(text).map((h) => ({ ...h, layer: 2 }))])
      .map((h) => ({ ...h, text: text.slice(h.start, h.end) }));
  }

  function mask(text, opts = {}) {
    let t = String(text).replace(CODE_RE, "‹$1›");
    const known = opts.known || [];
    const hits = _resolve([
      ...findKnown(t, known).map((h) => ({ ...h, layer: 1 })),
      ...findRegex(t).map((h) => ({ ...h, layer: 2 })),
      ...(opts.layer3 ? findLabel(t).map((h) => ({ ...h, layer: 3 })) : []),
    ]);
    const byKey = new Map(), count = {}, map = {};
    let out = "", pos = 0;
    for (const h of hits) {
      const orig = t.slice(h.start, h.end);
      const k = h.type + h.key;
      let code = byKey.get(k);
      if (!code) {
        count[h.type] = (count[h.type] || 0) + 1;
        code = `<${h.type}_${count[h.type]}>`;
        byKey.set(k, code);
        map[code] = orig;
      }
      h.code = code; h.orig = orig;
      out += t.slice(pos, h.start) + code;
      pos = h.end;
    }
    out += t.slice(pos);
    const leaks = detect(out, known).filter((x) => !/^<[A-Z]+_\d+>$/.test(x.text));
    return { text: out, map, hits: hits.map((h) => ({ code: h.code, type: h.type, layer: h.layer, start: h.start, end: h.end })), leaks };
  }

  /** Đổi mã về chữ gốc (quote/before AI trả). Mã không có trong map -> unknown (spot not_found). "‹X_n›" -> "<X_n>". */
  function unmask(s, map) {
    const unknown = [];
    const text = String(s == null ? "" : s).replace(CODE_RE, (m) => {
      if (map && Object.prototype.hasOwnProperty.call(map, m)) return map[m];
      unknown.push(m);
      return m;
    }).replace(ESC_RE, "<$1>");
    return { text, unknown };
  }

  TX.fill_mask = { mask, unmask, detect, fold, codeType, findKnown, findRegex, findLabel };
})(globalThis.TX = globalThis.TX || {});
