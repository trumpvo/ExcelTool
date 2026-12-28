/* Tab Điền mẫu — chỗ điền (spot): quét lưới an toàn bằng code (spec §6.5); kiểm spot AI trả về (§6.4, thêm ở P6).
 *
 *   scan(parts) -> { spots:[Spot], rows:[RowHint] }
 *     parts = [{ name, kind, prefix, first, model }] (như TX.docx.open().parts). Chạy cả khi AI tắt.
 *     Spot (spec §3.5) từ quét: origin "scan", field null, color "red", status "pending",
 *       action "replace" | "insert_after" | "delete", reasons:[lý do], flags (in_textbox).
 *     RowHint: dòng bảng có ≥ 2 ô giữ chỗ (hoặc ô STT + ô giữ chỗ) -> gợi ý dòng mẫu bảng lặp (§6.6).
 * Lý do (reason), theo độ ưu tiên khi trùng chỗ:
 *   paren "(...)" · guide "[ghi …]" · dots "……" · blank_u gạch chân trống · spaces ≥ 3 khoảng trắng giữa chữ ·
 *   empty_label "Nhãn:" cuối đoạn · empty_cell ô trống cạnh nhãn · highlight chữ tô nền
 */
(function (TX) {
  "use strict";

  const PRIORITY = ["paren", "guide", "dots", "blank_u", "spaces", "empty_label", "empty_cell", "highlight"];
  const RE_PAREN = /\(\s*(?:\.{2,}|…+[.…]*|_{2,}|x{2,})\s*\)/gu;
  const RE_GUIDE = /\[[^\]]{0,60}\]/gu;
  const RE_GUIDE_WORD = /ghi|điền|nhập|tên/iu;
  const RE_DOTS = /[.…]{2,}|_{4,}/gu;
  const RE_SPACES = /(?<=\S)[ \u00a0]{3,}(?=\S)/gu;
  const RE_LABEL_END = /(?:^|[\s(])([^\s:;,.()][^:;]{0,38}):[\s\u00a0]*$/u;
  const BLANKISH = /^[\s\u00a0._…\-]*$/u;
  const RE_LEAD_IN = /(?:sau|gồm|gồm có|dưới đây|như sau|bao gồm|cụ thể)\s*:$/iu;

  const dotLen = (s) => [...s].reduce((n, c) => n + (c === "…" ? 3 : 1), 0);

  /** Các ứng viên trong 1 đoạn: [{start, end, reason, action}] (chưa gộp). */
  function _candidates(p) {
    const t = p.text, out = [];
    const add = (start, end, reason, action = "replace") => out.push({ start, end, reason, action });
    let m;
    for (m of t.matchAll(RE_PAREN)) add(m.index, m.index + m[0].length, "paren");
    for (m of t.matchAll(RE_GUIDE)) if (RE_GUIDE_WORD.test(m[0])) add(m.index, m.index + m[0].length, "guide", "delete");
    for (m of t.matchAll(RE_DOTS)) if (m[0][0] === "_" || dotLen(m[0]) >= 4) add(m.index, m.index + m[0].length, "dots");
    for (m of t.matchAll(RE_SPACES)) add(m.index, m.index + m[0].length, "spaces");
    // run gạch chân / tô nền: theo khối ký tự liền nhau cùng run-props
    const runText = p.runs.map(() => "");
    for (let k = 0; k < p.chars.length; k++) runText[p.chars[k].run] += t[k];
    let k = 0;
    while (k < t.length) {
      const r = p.runs[p.chars[k].run], pr = (r && r.props) || {};
      const hl = !!(pr.hl || pr.shd), bu = !!(pr.u && BLANKISH.test(runText[p.chars[k].run]));
      let j = k + 1;
      const same = (q) => { const rr = p.runs[p.chars[q].run], pp = (rr && rr.props) || {};
        return !!(pp.hl || pp.shd) === hl && !!(pp.u && BLANKISH.test(runText[p.chars[q].run])) === bu; };
      while (j < t.length && same(j)) j++;
      if (bu) add(k, j, "blank_u");
      if (hl && t.slice(k, j).trim()) {
        // bỏ khoảng trắng hai đầu khối tô nền
        let a = k, b = j;
        while (a < b && /\s/u.test(t[a])) a++;
        while (b > a && /\s/u.test(t[b - 1])) b--;
        add(a, b, "highlight");
      }
      k = j;
    }
    // nhãn trống cuối đoạn: đoạn ngắn (≤ 50 ký tự), không phải câu dẫn ("… như sau:", "… gồm có:")
    const tt = t.trim();
    if (!p.cell && RE_LABEL_END.test(t) && tt.length <= 50 && !RE_LEAD_IN.test(tt)) add(t.length, t.length, "empty_label", "insert_after");
    return out;
  }

  /** Gộp ứng viên chồng nhau: giữ cái ưu tiên cao, gom lý do. */
  function _merge(cands) {
    const sorted = cands.slice().sort((a, b) => PRIORITY.indexOf(a.reason) - PRIORITY.indexOf(b.reason) || a.start - b.start);
    const kept = [];
    for (const c of sorted) {
      const inside = (pt, y) => pt >= y.start && pt <= y.end;
      const hit = kept.find((x) => (c.start < x.end && x.start < c.end) ||
        (c.start === c.end && inside(c.start, x)) || (x.start === x.end && inside(x.start, c)));
      if (hit) { if (!hit.reasons.includes(c.reason)) hit.reasons.push(c.reason); continue; }
      kept.push({ ...c, reasons: [c.reason] });
    }
    return kept.sort((a, b) => a.start - b.start);
  }

  function _isLabel(text) {
    const s = text.trim();
    return !!s && s.length <= 40 && (/:$/.test(s) || !/\d/.test(s));
  }

  function scan(parts) {
    const spots = [], rows = [];
    let n = 0;
    for (const part of parts) {
      const m = part.model;
      const id = (i) => `¶${part.prefix}${part.first + i}`;
      const mk = (p, c) => {
        const spot = {
          id: `c${++n}`, part_file: part.name, para: id(p.i), start: c.start, end: c.end,
          quote: p.text.slice(c.start, c.end), before: p.text.slice(Math.max(0, c.start - 30), c.start),
          field: null, part: "full", rule: "scan", confidence: "low", origin: "scan",
          flags: p.inTextbox ? ["in_textbox"] : [], kind: "inline", action: c.action,
          color: "red", status: "pending", reasons: c.reasons,
        };
        return spot;
      };
      const byPara = new Map();
      for (const p of m.paragraphs) {
        if (!p.text && !p.cell) continue;
        const cands = _merge(_candidates(p)).filter((c) => {
          for (let k = c.start; k < c.end; k++) if (p.chars[k] && p.chars[k].nospot) return false;
          return true;
        });
        const list = cands.map((c) => mk(p, c));
        byPara.set(p.i, list);
        spots.push(...list);
      }
      // ô trống bên phải một nhãn + gợi ý dòng mẫu bảng lặp
      m.tables.forEach((tb, ti) => {
        tb.rows.forEach((row, ri) => {
          const texts = row.cells.map((c) => c.paras.map((i) => m.paragraphs[i].text).join("\n"));
          row.cells.forEach((c, ci) => {
            if (!c.paras.length || texts[ci].trim() || ci === 0 || c.vMerge === "continue") return;
            if (!_isLabel(texts[ci - 1])) return;
            const p = m.paragraphs[c.paras[0]];
            const s = mk(p, { start: 0, end: 0, action: "insert_after", reasons: ["empty_cell"] });
            spots.push(s);
            byPara.set(p.i, [...(byPara.get(p.i) || []), s]);
          });
          const holders = row.cells.map((c) => c.paras.some((i) => (byPara.get(i) || []).length > 0));
          const nHold = holders.filter(Boolean).length;
          // ô đầu là STT (số hoặc trống) + phần còn lại: có ô giữ chỗ, hoặc ≥ 2 ô trống (mẫu thật: "1" + 11 ô trống)
          const sttCell = /^\s*(\d{1,3}\.?)?\s*$/.test(texts[0] || "x") && row.cells.length > 2;
          const nEmpty = texts.slice(1).filter((x) => !x.trim()).length;
          if (nHold >= 2 || (sttCell && ((nHold >= 1 && !holders[0]) || nEmpty >= 2))) {
            rows.push({ part_file: part.name, table: `T${ti + 1}`, row: ri + 1, cells: holders.map((h, i) => ({ c: i + 1, holder: h })) });
          }
        });
      });
    }
    return { spots, rows };
  }

  // ------------------------------------------------------------------ kiểm spot AI trả về (spec §6.4; task T054)
  const SEVERE = new Set(["not_found", "ambiguous", "overlap", "unknown_field", "in_textbox"]);
  const ws = (x) => String(x || "").replace(/[\s\u00a0]+/gu, " ");
  /** Mẫu nới: dấu chấm/…/_ đếm khác nhau, khoảng trắng khác nhau. */
  function _looseRe(q) {
    const esc = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    let re = "";
    for (const tok of String(q).match(/[.…]+|_+|[\s\u00a0]+|[^.…_\s\u00a0]/gu) || []) {
      if (/^[.…]+$/.test(tok)) re += "[.…]{2,}";
      else if (/^_+$/.test(tok)) re += "_{2,}";
      else if (/^[\s\u00a0]+$/u.test(tok)) re += "[\\s\\u00a0]*";
      else re += esc(tok);
    }
    return new RegExp(re, "gu");
  }
  /** Tìm đoạn theo mã ¶n / ¶hn / ¶fn -> { part, p } | null */
  function findPara(parts, pid) {
    const m = /^¶([hf]?)(\d+)$/.exec(String(pid || "").trim());
    if (!m) return null;
    for (const part of parts) {
      if (part.prefix !== m[1]) continue;
      const i = +m[2] - part.first;
      if (i >= 0 && i < part.model.paragraphs.length) return { part, p: part.model.paragraphs[i] };
    }
    return null;
  }
  /** Nhãn sát ngay trước chỗ điền gợi ý kiểu (spec §6.4 bước 5). */
  function _typeMismatch(before, type) {
    const b = String(before || "").toLowerCase().replace(/[\s\u00a0]+/gu, " ");
    if (/(?:^|[^\p{L}])(?:ngày|tháng|năm) ?$/u.test(b) && type !== "date") return true;
    if (/(?:mã số thuế|mst) ?:? ?$/u.test(b) && type !== "mst") return true;
    if (/(?:điện thoại|đt|sđt) ?:? ?$/u.test(b) && type !== "phone") return true;
    if (/(?:số tiền|giá trị|giá)[^.;,:]{0,25}: ?$/u.test(b) && !["money", "number"].includes(type)) return true;
    return false;
  }
  function _color(sp) {
    if ((!sp.field && sp.action !== "delete") || sp.flags.some((f) => SEVERE.has(f))) return "red";
    if (sp.confidence !== "high" || sp.flags.length) return "yellow";
    return "green";
  }

  /**
   * validate(resp, { parts, fieldset, map, origin?, idPrefix?, raw? }) -> { spots, rows, unsure }
   *   origin/idPrefix/raw dùng cho nhớ mẫu (§6.7): "memory", "m", chữ thật; spot có start/end thì thử offset đó trước.
   *   resp = JSON AI trả (§6.3): { rows:[…], spots:[{para, quote, before, field, part, rule, confidence}], unsure:[…] }
   *   map = bảng mã che (TX.fill_mask) để đổi ngược quote/before. Mã AI bịa -> not_found.
   *   Spot ra (§3.5): origin "ai", status "pending", flags + color. Spot đỏ không định vị được vẫn trả về để user thấy.
   */
  function validate(resp, ctx) {
    const parts = ctx.parts, fields = new Map(((ctx.fieldset && ctx.fieldset.fields) || []).map((f) => [f.name, f]));
    const out = [];
    const untag = (x) => (TX.docx_xml ? TX.docx_xml.untag(x) : String(x || ""));
    let n = 0;
    for (const raw of (resp && resp.spots) || []) {
      // ctx.raw: chữ thật (nhớ mẫu) — không có mã che/thẻ để gỡ
      const plain = { text: "", unknown: [] };
      const uq = ctx.raw || !TX.fill_mask ? Object.assign({}, plain, { text: raw.quote || "" }) : TX.fill_mask.unmask(raw.quote, ctx.map);
      const ub = ctx.raw || !TX.fill_mask ? Object.assign({}, plain, { text: raw.before || "" }) : TX.fill_mask.unmask(raw.before, ctx.map);
      const quote = ctx.raw ? uq.text : untag(uq.text), before = ctx.raw ? ub.text : untag(ub.text);
      const sp = { id: `${ctx.idPrefix || "a"}${++n}`, part_file: null, para: String(raw.para || "").trim(), start: 0, end: 0, quote, before,
        field: raw.field || null, part: raw.part || "full", rule: raw.rule || null,
        confidence: ["high", "medium", "low"].includes(raw.confidence) ? raw.confidence : "low",
        origin: ctx.origin || "ai", flags: [], kind: "inline",
        action: raw.action === "delete" && quote ? "delete" : quote ? "replace" : "insert_after",
        color: "red", status: "pending" };
      if (sp.action === "delete") sp.field = null;
      out.push(sp);
      // 0. chỗ điền từ tag (TX.fill_tags): lỗi khớp chữ -> đỏ; khớp nới -> vàng
      if (Array.isArray(raw.flags)) sp.flags.push(...raw.flags.filter((x) => x === "loose"));
      if (raw.error) { sp.flags.push("not_found"); sp.note = raw.error; if (raw.text) sp.ai_text = raw.text; continue; }
      // 1. mã lạ
      if (uq.unknown.length || ub.unknown.length) { sp.flags.push("not_found"); sp.note = `AI trả mã che không có: ${[...uq.unknown, ...ub.unknown].join(", ")}`; continue; }
      // 2. đoạn
      const hit = findPara(parts, sp.para);
      if (!hit) { sp.flags.push("not_found"); sp.note = "Không có đoạn này."; continue; }
      sp.part_file = hit.part.name;
      const t = hit.p.text;
      // 3. vị trí (nhớ mẫu: thử đúng offset cũ trước — cùng vân tay thì thường không lệch)
      const at = Number.isInteger(raw.start) && Number.isInteger(raw.end) && raw.start <= raw.end && raw.end <= t.length &&
        t.slice(raw.start, raw.end) === quote && ws(t.slice(0, raw.start)).endsWith(ws(before));
      if (at) { sp.start = raw.start; sp.end = raw.end; }
      else if (!quote) {
        const bt = ws(before).trimEnd();
        if (!bt || !/:$/.test(bt)) { sp.flags.push("not_found"); sp.note = "Chèn sau nhãn: nhãn phải kết thúc bằng \":\"."; continue; }
        const pos = [...t.matchAll(_looseRe(bt))].map((m) => m.index + m[0].length);
        if (pos.length !== 1) { sp.flags.push(pos.length ? "ambiguous" : "not_found"); continue; }
        let k = pos[0];
        while (k < t.length && /[ \t\u00a0]/u.test(t[k])) k++;          // chèn sau khoảng trắng sau dấu ":"
        sp.start = sp.end = k;
      } else {
        const cands = [];
        for (let at = t.indexOf(quote); at >= 0; at = t.indexOf(quote, at + 1)) cands.push([at, at + quote.length]);
        let loose = false;
        let list = cands;
        if (!list.length) {
          loose = true;
          list = [...t.matchAll(_looseRe(quote))].filter((m) => m[0].length).map((m) => [m.index, m.index + m[0].length]);
        }
        const bt = ws(before);
        if (list.length > 1 && bt.trim()) list = list.filter(([a]) => ws(t.slice(0, a)).endsWith(bt) || ws(t.slice(0, a)).trimEnd().endsWith(bt.trimEnd()));
        if (list.length !== 1) { sp.flags.push(list.length ? "ambiguous" : "not_found"); continue; }
        [sp.start, sp.end] = list[0];
        sp.quote = t.slice(sp.start, sp.end);
        if (loose) sp.flags.push("loose");
      }
      if (hit.p.inTextbox) sp.flags.push("in_textbox");
      for (let k = sp.start; k < sp.end; k++) if (hit.p.chars[k] && hit.p.chars[k].nospot) { sp.flags.push("in_textbox"); break; }
      // 4. trường
      const f = sp.field && fields.get(sp.field);
      const okPart = f && (!TX.fill_fields || TX.fill_fields.parts(f.type).includes(sp.part));
      if (sp.field && !okPart) sp.flags.push("unknown_field");
      // 5. kiểu hợp ngữ cảnh
      if (f && okPart && _typeMismatch(t.slice(Math.max(0, sp.start - 30), sp.start), f.type)) sp.flags.push("type_mismatch");
    }
    // 6. chồng lấn (spot sau bị đánh dấu)
    const placed = [];
    for (const sp of out) {
      if (sp.flags.some((f) => f === "not_found" || f === "ambiguous")) continue;
      const clash = placed.find((x) => x.para === sp.para && ((sp.start < x.end && x.start < sp.end) || (sp.start === sp.end && sp.start === x.start && x.start === x.end)));
      if (clash) { sp.flags.push("overlap"); sp.note = `Chồng lên ${clash.id}.`; continue; }
      placed.push(sp);
    }
    for (const sp of out) sp.color = _color(sp);
    const rows = [];
    for (const r of (resp && resp.rows) || []) {
      const m = /^T(\d+)$/.exec(String(r.table || ""));
      const doc = parts.find((p) => p.kind === "document") || parts[0];
      const tb = m && doc && doc.model.tables[+m[1] - 1];
      const row = tb && tb.rows[(+r.row || 0) - 1];
      const lf = fields.get(r.list);
      rows.push({ part_file: doc && doc.name, table: r.table, row: +r.row || 0, list: r.list || null,
        cells: (r.cells || []).map((c) => ({ c: +c.c, col: c.col })), origin: ctx.origin || "ai",
        error: !row ? "Không có dòng bảng này." : !lf || lf.type !== "list" ? `Không có danh sách "${r.list}".` : null });
    }
    const unsure = ((resp && resp.unsure) || []).map((u) => ({ para: u.para, quote: TX.fill_mask ? TX.fill_mask.unmask(u.quote, ctx.map).text : u.quote, reason: u.reason || "" }));
    return { spots: out, rows, unsure };
  }

  /** Gộp spot AI với spot quét: quét trùng chỗ AI -> bỏ (AI nhận lý do quét); quét còn lại giữ (mục "Có thể bị bỏ sót"). */
  function merge(aiSpots, scanSpots) {
    const ok = aiSpots.filter((x) => !x.flags.some((f) => f === "not_found" || f === "ambiguous"));
    const rest = [];
    for (const s of scanSpots) {
      const hit = ok.find((a) => a.para === s.para && ((s.start < a.end && a.start < s.end) ||
        (s.start === s.end && s.start >= a.start && s.start <= a.end) || (a.start === a.end && a.start >= s.start && a.start <= s.end)));
      if (hit) { hit.reasons = [...new Set([...(hit.reasons || []), ...(s.reasons || [])])]; continue; }
      rest.push(s);
    }
    return [...aiSpots, ...rest];
  }

  TX.fill_spots = { scan, PRIORITY, validate, merge, findPara };
})(globalThis.TX);
