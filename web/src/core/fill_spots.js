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

  TX.fill_spots = { scan, PRIORITY };
})(globalThis.TX);
