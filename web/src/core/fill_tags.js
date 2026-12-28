/* TX.fill_tags — bước 3 "tìm chỗ điền" kiểu tag (spec web/SPEC_DIEN_MAU.md §5.3, §6.3; chốt 2026-12-14).
 *
 *   partyA(lines) -> { lines, paras:Set<"¶n">, found, range, sig }
 *     Lược mục BÊN A khỏi văn bản gắn nhãn (TX.docx_xml.tagged().lines) trước khi gửi AI:
 *       - khối từ đoạn "BÊN A …"/"Bên mua …"/"… (sau đây gọi là Bên A)" tới trước đoạn Bên B tương ứng
 *         -> 1 dòng "[¶a–¶b] ⟦BÊN A — đã lược, giữ nguyên⟧";
 *       - bảng chữ ký: cột có ô "ĐẠI DIỆN (HỢP PHÁP CỦA) BÊN A" -> mọi ô của cột đó thành "⟦BÊN A — đã lược⟧".
 *     paras = mã đoạn đã lược (chốt chặn: không nhận chỗ điền nào trong đó). found=false -> không thấy khối Bên A.
 *   toSpots(paras, { parts, map, protect }) -> { spots, dropped }
 *     paras = AI trả [{ para, text, rule, confidence }], text = chữ của đoạn chép nguyên văn, chỗ cần điền thay bằng tag
 *       {truong} | {truong:part} | {-} (xoá chữ hướng dẫn).
 *     Code so phần chữ ngoài tag với đoạn gốc (đã đổi ngược mã che) -> phần nằm giữa = chỗ điền (start/end trong đoạn).
 *     spots ra đúng dạng TX.fill_spots.validate nhận với ctx.raw (chữ thật + start/end); lỗi -> spot có error (đỏ).
 *   parse(text) -> { lits:[chuỗi], tags:[{ field, part, del }] }   (lits.length = tags.length + 1)
 */
(function (TX) {
  "use strict";

  const OMIT = "⟦BÊN A — đã lược, giữ nguyên⟧";
  const OMIT_CELL = "⟦BÊN A — đã lược⟧";
  const NUM = String.raw`(?:(?:\d+|[IVX]+|[a-z])[.)]\s*)?`;
  const START = new RegExp(String.raw`^\s*${NUM}(?:BÊN\s+A\b|BÊN\s+MUA\b|Bên\s+(?:A|mua)\s*(?:[(:（]|$))`, "u");
  const END = new RegExp(String.raw`^\s*${NUM}(?:BÊN\s+B\b|BÊN\s+BÁN\b|Bên\s+(?:B|bán)\s*(?:[(:（]|$))`, "u");
  // mẫu thật: "Đơn vị có nhu cầu mua sắm (sau đây gọi là Bên A):" … "Nhà thầu (sau đây gọi là Bên B)"
  const CALLED_A = /\(\s*sau day goi (?:tat )?la ben (?:a|mua)\s*\)/;
  const CALLED_B = /\(\s*sau day goi (?:tat )?la ben (?:b|ban)\s*\)/;
  const SIG_A = /^dai dien (?:hop phap )?(?:cua )?ben (?:a|mua)\b/;
  const MAX_BLOCK = 40;                                   // khối Bên A dài hơn -> coi như không nhận ra
  const ID_RE = /\[(?:HDR |FTR )?(¶[hf]?\d+)/gu;
  const MARK_RE = /⟦\/?(?:hl|red|u|empty|fn)⟧/gu;

  const fold = (s) => (TX.fill_mask ? TX.fill_mask.fold(String(s)).s : String(s).toLowerCase()).trim();
  const idsOf = (s) => [...String(s).matchAll(ID_RE)].map((m) => m[1]);
  const isTable = (l) => /^\[(?:HDR |FTR )?T\d+\.r\d+\]/u.test(l.text);
  const tableKey = (l) => (/^\[((?:HDR |FTR )?T\d+)\.r\d+\]/u.exec(l.text) || [])[1] || null;
  /** Chữ của dòng (bỏ mã đầu dòng + nhãn); bảng: chữ ô đầu. */
  function _lead(l) {
    let s = l.text.replace(/^\[[^\]]*\]\s*/u, "");
    if (isTable(l)) s = s.split(" ‖ ")[0].replace(/^\[[^\]]*\]\s*/u, "");
    return s.replace(MARK_RE, "");
  }
  /** Tách dòng bảng -> { head:"[T1.r2]", cells:[chuỗi] }. Ký tự ‖ trong chữ đã được đổi sang ∥ nên tách an toàn. */
  function _cells(l) {
    const m = /^(\[[^\]]*\])\s(.*)$/su.exec(l.text);
    return m ? { head: m[1], cells: m[2].split(" ‖ ") } : { head: "", cells: [l.text] };
  }

  const isStart = (l) => { const t = _lead(l); return START.test(t) || CALLED_A.test(fold(t)); };
  const isEnd = (l) => { const t = _lead(l); return END.test(t) || CALLED_B.test(fold(t)); };

  function partyA(lines) {
    const out = lines.slice();
    const paras = new Set();
    let found = false, range = null;
    // 1. khối BÊN A … (tới trước BÊN B)
    const s = out.findIndex((l) => isStart(l) && !isEnd(l) && !/BÊN\s+B\b|Bên\s+B\b/u.test(l.text));
    if (s >= 0) {
      let e = -1;
      for (let k = s + 1; k < out.length && k <= s + MAX_BLOCK; k++) if (isEnd(out[k])) { e = k; break; }
      if (e > s) {
        const ids = out.slice(s, e).flatMap((l) => idsOf(l.text));
        ids.forEach((x) => paras.add(x));
        range = ids.length > 1 ? `${ids[0]}–${ids[ids.length - 1]}` : ids[0];
        out.splice(s, e - s, { id: out[s].id, level: 0, text: `[${range}] ${OMIT}` });
        found = true;
      }
    }
    // 2. bảng chữ ký: cột "ĐẠI DIỆN BÊN A"
    let sig = 0;
    const cols = new Map();                                // tableKey -> Set(chỉ số cột)
    for (const l of out) {
      if (!isTable(l)) continue;
      _cells(l).cells.forEach((c, i) => {
        if (SIG_A.test(fold(c.replace(/^\[[^\]]*\]\s*/u, "").replace(MARK_RE, "")))) {
          const k = tableKey(l);
          if (!cols.has(k)) cols.set(k, new Set());
          cols.get(k).add(i);
        }
      });
    }
    if (cols.size) {
      for (let k = 0; k < out.length; k++) {
        const l = out[k];
        const set = isTable(l) && cols.get(tableKey(l));
        if (!set) continue;
        const c = _cells(l);
        let changed = false;
        c.cells = c.cells.map((cell, i) => {
          if (!set.has(i)) return cell;
          idsOf(cell).forEach((x) => paras.add(x));
          changed = true; sig++;
          return OMIT_CELL;
        });
        if (changed) out[k] = Object.assign({}, l, { text: `${c.head} ${c.cells.join(" ‖ ")}` });
      }
    }
    return { lines: out, paras, found, range, sig };
  }

  // ------------------------------------------------------------------ tag -> spot
  const TAG_RE = /\{(-|[A-Za-z_][A-Za-z0-9_]*(?::[A-Za-z_]+)?)\}/gu;
  function parse(text) {
    const lits = [], tags = [];
    let k = 0;
    for (const m of String(text || "").matchAll(TAG_RE)) {
      lits.push(String(text).slice(k, m.index));
      const [field, part] = m[1].split(":");
      tags.push(field === "-" ? { field: null, part: "full", del: true } : { field, part: part || "full", del: false });
      k = m.index + m[0].length;
    }
    lits.push(String(text || "").slice(k));
    return { lits, tags };
  }

  /** Mẫu khớp nới của một đoạn chữ AI chép: khoảng trắng tuỳ ý, chuỗi chấm/…/gạch dưới đếm khác nhau, ngoặc kép/gạch nối kiểu nào cũng được. */
  function _re(lit) {
    const esc = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    let re = "";
    for (const tok of String(lit).match(/[.…]+|_+|[\s\u00a0]+|[^.…_\s\u00a0]/gu) || []) {
      if (/^[.…]+$/u.test(tok)) re += tok === "." ? "\\." : "[.…]+";
      else if (/^_+$/u.test(tok)) re += tok.length === 1 ? "_" : "_+";
      else if (/^[\s\u00a0]+$/u.test(tok)) re += "[\\s\\u00a0]*";
      else if (/["“”″]/u.test(tok)) re += "[\"“”″]";
      else if (/['‘’]/u.test(tok)) re += "['‘’]";
      else if (/[-–—]/u.test(tok)) re += "[-–—]";
      else re += esc(tok);
    }
    return new RegExp(re, "gu");
  }
  const isWs = (c) => /[\s ]/u.test(c);

  /**
   * Một đoạn AI trả -> [spot thô] hoặc { error }.
   *   p = đoạn (model.paragraphs[i]); text = chữ AI trả có tag; map = bảng mã che.
   */
  function _align(p, text, map) {
    const t = p.text;
    const src = String(text || "").replace(/^\s*\[(?:HDR |FTR )?¶[hf]?\d+[^\]]*\]\s*/u, "");   // AI lỡ chép mã đoạn
    const { lits, tags } = parse(src);
    if (!tags.length) return { spots: [] };
    const plain = [];
    for (const lit of lits) {
      const u = TX.fill_mask ? TX.fill_mask.unmask(lit, map || {}) : { text: lit, unknown: [] };
      if (u.unknown.length) return { error: `AI trả mã che không có: ${u.unknown.join(", ")}` };
      plain.push(TX.docx_xml ? TX.docx_xml.untag(u.text) : u.text);
    }
    for (let i = 1; i < plain.length - 1; i++) {
      if (!plain[i].trim()) return { error: "Hai tag liền nhau, không tách được chỗ điền." };
    }
    // khớp lần lượt từng đoạn chữ ngoài tag
    const hits = [];
    let pos = 0, loose = false;
    for (let i = 0; i < plain.length; i++) {
      const lit = plain[i];
      if (!lit.trim()) { hits.push(i === 0 ? [0, 0] : null); continue; }
      const re = _re(lit);
      re.lastIndex = pos;
      let m = re.exec(t);
      while (m && !m[0].length) { re.lastIndex = m.index + 1; m = re.exec(t); }
      if (!m) return { error: `Chữ AI chép không khớp đoạn gốc: "${lit.trim().slice(0, 40)}"` };
      if (m[0] !== lit) loose = true;
      if (i === 0 && t.slice(0, m.index).trim()) loose = true;       // AI bỏ phần đầu đoạn
      hits.push([m.index, m.index + m[0].length]);
      pos = m.index + m[0].length;
    }
    const last = hits[hits.length - 1];
    if (last && t.slice(last[1]).trim()) loose = true;                 // AI bỏ phần cuối đoạn
    const spots = [];
    for (let k = 0; k < tags.length; k++) {
      let a = hits[k] ? hits[k][1] : 0;
      let b = hits[k + 1] ? hits[k + 1][0] : t.length;
      if (b < a) return { error: "Thứ tự chữ AI chép không khớp đoạn gốc." };
      while (a < b && isWs(t[a])) a++;
      while (b > a && isWs(t[b - 1])) b--;
      if (a === b) {                                    // chỗ trống là một dãy khoảng trắng (≥2) -> thay dãy đó, chừa 1 khoảng hai bên
        let r0 = a, r1 = a;
        while (r0 > 0 && isWs(t[r0 - 1])) r0--;
        while (r1 < t.length && isWs(t[r1])) r1++;
        if (r1 - r0 >= 2) {
          const s0 = r0 > 0 ? r0 + 1 : r0, e0 = /[\p{L}\p{N}]/u.test(t[r1] || "") ? r1 - 1 : r1;
          if (e0 > s0) { a = s0; b = e0; }
        }
      }
      const tag = tags[k];
      if (tag.del && a === b) return { error: "Tag {-} (xoá) nhưng không có chữ nào để xoá." };
      spots.push({ start: a, end: b, quote: t.slice(a, b), before: t.slice(Math.max(0, a - 30), a),
        field: tag.del ? "" : tag.field, part: tag.part, action: tag.del ? "delete" : a === b ? "insert_after" : "replace",
        flags: loose ? ["loose"] : [] });
    }
    return { spots };
  }

  function toSpots(paras, ctx) {
    const out = [];
    let dropped = 0;
    const protect = ctx.protect || new Set();
    for (const r of paras || []) {
      const para = String(r.para || "").trim();
      if (protect.has(para)) { dropped++; continue; }
      const base = { para, rule: r.rule || null, confidence: r.confidence };
      const hit = TX.fill_spots.findPara(ctx.parts, para);
      if (!hit) { out.push(Object.assign({}, base, { quote: "", before: "", field: "", part: "full", error: "Không có đoạn này." })); continue; }
      const res = _align(hit.p, r.text, ctx.map);
      if (res.error) {
        const tags = parse(r.text).tags.filter((x) => !x.del);
        out.push(Object.assign({}, base, { quote: "", before: "", field: tags.length === 1 ? tags[0].field : "", part: "full",
          error: res.error, text: String(r.text || "") }));
        continue;
      }
      for (const sp of res.spots) out.push(Object.assign({}, base, sp));
    }
    return { spots: out, dropped };
  }

  TX.fill_tags = { partyA, toSpots, parse, OMIT, OMIT_CELL, _align };
})(globalThis.TX = globalThis.TX || {});
