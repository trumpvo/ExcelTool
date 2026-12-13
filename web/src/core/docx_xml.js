/* Tab Điền mẫu — đọc XML của .docx giữ nguyên từng byte + mô hình đoạn/run/offset.
 * Spec: web/SPEC_DIEN_MAU.md §4.1, §4.2 (mô hình đoạn), §8.1 (áp chỉnh sửa — thêm ở P2/US2).
 *
 * KHÔNG dùng DOMParser: ghi lại phải y hệt file gốc ở mọi chỗ không sửa, và lõi phải chạy được trong Node.
 *   tokenize(xml) -> [{k, name, raw}]   k ∈ open | close | empty | text | pi | comment | cdata | doctype
 *   serialize(model) = nối raw của mọi token -> đúng chuỗi ban đầu khi chưa sửa.
 *   parse(xml, {outline}) -> { xml, tokens, paragraphs, tables, hasTrackChanges }
 *
 * Đoạn (paragraph):
 *   { i, open, close, text, chars:[{run, tok, off, nospot?}], runs:[{open, close, rPr:[a,b]|null, props}],
 *     style, level, cell:{t,r,c}|null, inTextbox, pPr:[a,b]|null }
 *   text = nối run (kể cả trong w:hyperlink, w:sdt, w:fldSimple, w:ins, w:smartTag); bỏ run trong w:del/w:moveFrom,
 *   w:delText, w:instrText. w:tab -> "\t", w:br/w:cr -> "\n", w:noBreakHyphen -> "-", w:sym -> ký tự hoặc U+FFFD (nospot).
 *   chars[k] = ký tự thứ k (đơn vị UTF-16) nằm ở run nào, token nào (w:t: token chữ; tab/br/sym: token phần tử),
 *   vị trí trong chữ ĐÃ giải mã của token đó.
 *   Đoạn trong w:txbxContent: inTextbox = true. Mọi thứ trong mc:Fallback bị bỏ qua (chỉ đọc mc:Choice).
 * Bảng: tables[t-1] = { open, close, rows:[{open, close, cells:[{open, close, paras:[i…], span, vMerge}]}] },
 *   đánh số theo thứ tự mở, kể cả bảng lồng. Đoạn trong ô có cell = {t, r, c} (1-based) của ô trong cùng.
 */
(function (TX) {
  "use strict";

  // ------------------------------------------------------------------ tokenizer
  function _err(msg) { return new Error(`XML ${msg}`); }

  function tokenize(xml) {
    const toks = [], stack = [], n = xml.length;
    let i = 0;
    const push = (k, raw, name) => toks.push(name === undefined ? { k, raw } : { k, name, raw });
    while (i < n) {
      if (xml.charCodeAt(i) !== 60) {            // không phải '<'
        let j = xml.indexOf("<", i);
        if (j < 0) j = n;
        push("text", xml.slice(i, j));
        i = j;
        continue;
      }
      let j, k;
      if (xml.startsWith("<?", i)) { j = xml.indexOf("?>", i + 2); k = "pi"; if (j >= 0) j += 2; }
      else if (xml.startsWith("<!--", i)) { j = xml.indexOf("-->", i + 4); k = "comment"; if (j >= 0) j += 3; }
      else if (xml.startsWith("<![CDATA[", i)) { j = xml.indexOf("]]>", i + 9); k = "cdata"; if (j >= 0) j += 3; }
      else if (xml.startsWith("<!", i)) { j = xml.indexOf(">", i + 2); k = "doctype"; if (j >= 0) j += 1; }
      else {
        // thẻ: tìm '>' ngoài dấu nháy
        let q = 0;
        j = -1;
        for (let p = i + 1; p < n; p++) {
          const c = xml.charCodeAt(p);
          if (q) { if (c === q) q = 0; }
          else if (c === 34 || c === 39) q = c;
          else if (c === 62) { j = p + 1; break; }
        }
        if (j < 0) throw _err(`hỏng: thẻ không đóng ở vị trí ${i}`);
        const raw = xml.slice(i, j);
        const m = /^<\/?([^\s/>]+)/.exec(raw);
        if (!m) throw _err(`hỏng: thẻ lạ ở vị trí ${i}`);
        if (raw.charCodeAt(1) === 47) {          // '</'
          const top = stack.pop();
          if (top !== m[1]) throw _err(`không cân: </${m[1]}> nhưng đang mở <${top}>`);
          push("close", raw, m[1]);
        } else if (raw.charCodeAt(raw.length - 2) === 47) {
          push("empty", raw, m[1]);
        } else {
          stack.push(m[1]);
          push("open", raw, m[1]);
        }
        i = j;
        continue;
      }
      if (j < 0) throw _err(`hỏng: ${k} không đóng ở vị trí ${i}`);
      push(k, xml.slice(i, j));
      i = j;
    }
    if (stack.length) throw _err(`không cân: còn mở <${stack[stack.length - 1]}>`);
    return toks;
  }

  const ENT = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
  function decode(s) {
    if (s.indexOf("&") < 0) return s;
    return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (all, e) => {
      if (e[0] === "#") return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
      return ENT[e] !== undefined ? ENT[e] : all;
    });
  }
  /** Mã hoá chữ để ghi vào nội dung phần tử (w:t). */
  const encode = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  /** Mã hoá giá trị thuộc tính (nháy kép). */
  const encodeAttr = (s) => encode(s).replace(/"/g, "&quot;");

  function attrs(tok) {
    const out = {};
    const re = /([^\s=/<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    const body = tok.raw.replace(/^<\/?[^\s/>]+/, "");
    let m;
    while ((m = re.exec(body))) out[m[1]] = decode(m[2] !== undefined ? m[2] : m[3]);
    return out;
  }
  const attr = (tok, name) => attrs(tok)[name];

  function serialize(model) {
    const toks = model.tokens || model;
    let s = "";
    for (const t of toks) s += t.raw;
    return s;
  }

  // ------------------------------------------------------------------ styles -> cấp tiêu đề
  /** outline_levels(stylesXml) -> { styleId: level 1..9 } cho style đoạn có outlineLvl hoặc tên "heading n"/"Tiêu đề n". */
  function outline_levels(stylesXml) {
    if (!stylesXml) return {};
    const toks = tokenize(stylesXml);
    const info = {};             // id -> {lvl, based}
    let cur = null, inPPr = false;
    for (const t of toks) {
      if (t.name === "w:style") {
        if (t.k === "open") {
          const a = attrs(t);
          cur = a["w:type"] === "paragraph" ? (info[a["w:styleId"]] = { lvl: null, based: null }) : null;
        } else if (t.k === "close") cur = null;
        continue;
      }
      if (!cur) continue;
      if (t.name === "w:pPr") { inPPr = t.k === "open"; continue; }
      if (t.name === "w:name" && t.k === "empty") {
        const m = /^(?:heading|tiêu đề)\s*(\d)$/iu.exec(attr(t, "w:val") || "");
        if (m && cur.lvl === null) cur.lvl = +m[1];
      } else if (t.name === "w:basedOn") cur.based = attr(t, "w:val");
      else if (inPPr && t.name === "w:outlineLvl") {
        const v = parseInt(attr(t, "w:val"), 10);
        cur.lvl = v >= 0 && v < 9 ? v + 1 : 0;
      }
    }
    const out = {};
    const resolve = (id, depth = 0) => {
      const s = info[id];
      if (!s || depth > 20) return 0;
      if (s.lvl !== null) return s.lvl;
      return s.based ? resolve(s.based, depth + 1) : 0;
    };
    for (const id of Object.keys(info)) { const l = resolve(id); if (l) out[id] = l; }
    return out;
  }

  // ------------------------------------------------------------------ mô hình đoạn
  const RUN_WRAP_SKIP = new Set(["w:del", "w:moveFrom"]);      // run bên trong = đã xoá
  const RPR_FLAGS = { "w:b": "b", "w:i": "i", "w:strike": "strike", "w:dstrike": "strike" };
  const TRACK = new Set(["w:ins", "w:del", "w:moveFrom", "w:moveTo"]);

  function _symChar(tok) {
    const a = attrs(tok);
    const code = parseInt(a["w:char"] || "", 16);
    // F000–F0FF = vùng ký tự của font Symbol/Wingdings, không có nghĩa trong Unicode
    if (!Number.isFinite(code) || (code >= 0xF000 && code <= 0xF0FF)) return null;
    return String.fromCharCode(code);
  }

  function parse(xml, opts = {}) {
    const outline = opts.outline || {};
    const tokens = tokenize(xml);
    const paragraphs = [], tables = [];
    const names = [];                 // ngăn xếp tên phần tử đang mở
    const frames = [];                // mỗi đoạn đang mở: { p, run, parts: [], inT: false }
    const tStack = [];                // bảng đang mở: { tb, row, cell }
    let skipDel = 0, skipFallback = 0, inTextbox = 0, hasTrack = false;

    const frame = () => frames[frames.length - 1];
    const parent = (k = 1) => names[names.length - k];

    for (let ti = 0; ti < tokens.length; ti++) {
      const t = tokens[ti];
      const { k, name } = t;

      if (k === "open" || k === "empty") {
        if (TRACK.has(name)) hasTrack = true;
      }
      // ---- vùng bỏ qua: mc:Fallback (mọi thứ), w:del (chỉ bỏ chữ)
      if (name === "mc:Fallback") {
        if (k === "open") { skipFallback++; names.push(name); }
        else if (k === "close") { skipFallback--; names.pop(); }
        continue;
      }
      if (skipFallback) {
        if (k === "open") names.push(name); else if (k === "close") names.pop();
        continue;
      }

      if (k === "open") {
        const f = frame();
        switch (name) {
          case "w:p": {
            const cellCtx = tStack.length ? tStack[tStack.length - 1] : null;
            const p = { i: paragraphs.length, open: ti, close: -1, text: "", chars: [], runs: [], style: null, level: 0,
              cell: cellCtx && cellCtx.cell ? { t: cellCtx.t, r: cellCtx.tb.rows.length, c: cellCtx.row.cells.length } : null,
              inTextbox: inTextbox > 0, pPr: null, _lvl: null };
            paragraphs.push(p);
            if (cellCtx && cellCtx.cell) cellCtx.cell.paras.push(p.i);
            frames.push({ p, run: null, parts: [] });
            break;
          }
          case "w:pPr": if (f && parent() === "w:p") f.p.pPr = [ti, -1]; break;
          case "w:r":
            if (f && !skipDel) {
              f.run = { open: ti, close: -1, rPr: null, parent: parent(),
                props: { hl: null, shd: null, color: null, u: null, b: false, i: false, strike: false } };
              f.p.runs.push(f.run);
            }
            break;
          case "w:rPr": if (f && f.run && parent() === "w:r") f.run.rPr = [ti, -1]; break;
          case "w:txbxContent": inTextbox++; break;
          case "w:tbl": {
            const tb = { open: ti, close: -1, rows: [] };
            tables.push(tb);
            tStack.push({ tb, t: tables.length, row: null, cell: null });
            break;
          }
          case "w:tr": if (tStack.length) { const c = tStack[tStack.length - 1]; c.row = { open: ti, close: -1, cells: [] }; c.tb.rows.push(c.row); c.cell = null; } break;
          case "w:tc": if (tStack.length) { const c = tStack[tStack.length - 1]; if (c.row) { c.cell = { open: ti, close: -1, paras: [], span: 1, vMerge: null }; c.row.cells.push(c.cell); } } break;
          default:
            if (RUN_WRAP_SKIP.has(name)) skipDel++;
        }
        names.push(name);
        continue;
      }

      if (k === "close") {
        names.pop();
        const f = frame();
        switch (name) {
          case "w:p": {
            const fr = frames.pop();
            const p = fr.p;
            p.close = ti;
            p.text = fr.parts.join("");
            p.level = p._lvl !== null ? p._lvl : (p.style && outline[p.style]) || 0;
            delete p._lvl;
            break;
          }
          case "w:pPr": if (f && f.p.pPr && f.p.pPr[1] < 0 && parent() === "w:p") f.p.pPr[1] = ti; break;
          case "w:r": if (f && f.run && !skipDel) { f.run.close = ti; f.run = null; } break;
          case "w:rPr": if (f && f.run && f.run.rPr && parent() === "w:r") f.run.rPr[1] = ti; break;
          case "w:txbxContent": inTextbox--; break;
          case "w:tbl": { const c = tStack.pop(); c.tb.close = ti; break; }
          case "w:tr": if (tStack.length) { const c = tStack[tStack.length - 1]; if (c.row) c.row.close = ti; } break;
          case "w:tc": if (tStack.length) { const c = tStack[tStack.length - 1]; if (c.cell) { c.cell.close = ti; c.cell = null; } } break;
          default:
            if (RUN_WRAP_SKIP.has(name)) skipDel--;
        }
        continue;
      }

      const f = frame();
      if (k === "empty") {
        const par = parent();
        if (name === "w:pStyle" && f && par === "w:pPr") f.p.style = attr(t, "w:val") || null;
        else if (name === "w:outlineLvl" && f && par === "w:pPr") {
          const v = parseInt(attr(t, "w:val"), 10);
          f.p._lvl = v >= 0 && v < 9 ? v + 1 : 0;
        } else if (par === "w:rPr" && parent(2) === "w:r" && f && f.run) {
          const pr = f.run.props;
          if (name === "w:highlight") pr.hl = attr(t, "w:val") || null;
          else if (name === "w:shd") { const fill = attr(t, "w:fill"); pr.shd = fill && fill !== "auto" ? fill : null; }
          else if (name === "w:color") { const v = attr(t, "w:val"); pr.color = v && v !== "auto" && v !== "000000" ? v : null; }
          else if (name === "w:u") { const v = attr(t, "w:val"); pr.u = v && v !== "none" ? v : null; }
          else if (RPR_FLAGS[name]) { const v = attr(t, "w:val"); pr[RPR_FLAGS[name]] = !(v === "0" || v === "false"); }
        } else if (par === "w:tcPr" && tStack.length) {
          const c = tStack[tStack.length - 1].cell;
          if (c && name === "w:gridSpan") c.span = parseInt(attr(t, "w:val"), 10) || 1;
          else if (c && name === "w:vMerge") c.vMerge = attr(t, "w:val") || "continue";
        } else if (par === "w:r" && f && f.run && !skipDel) {
          let ch = null, nospot = false;
          if (name === "w:tab") ch = "\t";
          else if (name === "w:br" || name === "w:cr") ch = "\n";
          else if (name === "w:noBreakHyphen") ch = "-";
          else if (name === "w:sym") { ch = _symChar(t); if (ch === null) { ch = "�"; nospot = true; } }
          if (ch !== null) {
            const c = { run: f.p.runs.length - 1, tok: ti, off: 0 };
            if (nospot) c.nospot = true;
            f.p.chars.push(c);
            f.parts.push(ch);
          }
        }
        continue;
      }

      if (k === "text" && f && f.run && !skipDel && parent() === "w:t" && parent(2) === "w:r") {
        const s = decode(t.raw);
        const run = f.p.runs.length - 1;
        for (let o = 0; o < s.length; o++) f.p.chars.push({ run, tok: ti, off: o });
        f.parts.push(s);
      }
    }

    return { xml, tokens, paragraphs, tables, hasTrackChanges: hasTrack };
  }

  // ------------------------------------------------------------------ văn bản gắn nhãn (spec §4.3, §4.4)
  // Ký tự dành cho nhãn có sẵn trong văn bản -> đổi sang ký tự gần giống (1 đổi 1, không lệch offset).
  const TAG_ESC = { "⟦": "〚", "⟧": "〛", "‖": "∥", "¦": "｜" };
  const TAG_UNESC = Object.fromEntries(Object.entries(TAG_ESC).map(([a, b]) => [b, a]));
  const BLANKISH = /^[\s\u00a0._…\-]*$/u;

  /** Chữ thuần của đoạn -> dòng gắn nhãn (không có tiền tố). */
  function _tagLine(p) {
    const runText = p.runs.map(() => "");
    for (let k = 0; k < p.chars.length; k++) runText[p.chars[k].run] += p.text[k];
    const marks = (k) => {
      const r = p.runs[p.chars[k].run];
      const pr = r ? r.props : {};
      return [(pr.hl || pr.shd) ? "hl" : null, pr.color ? "red" : null,
        pr.u && BLANKISH.test(runText[p.chars[k].run]) ? "u" : null].filter(Boolean);
    };
    let out = "", open = [];
    const close = () => { for (let i = open.length - 1; i >= 0; i--) out += `⟦/${open[i]}⟧`; open = []; };
    for (let k = 0; k < p.text.length; k++) {
      const m = marks(k);
      if (m.join() !== open.join()) { close(); for (const t of m) out += `⟦${t}⟧`; open = m; }
      const ch = p.text[k];
      out += ch === "\t" ? " → " : ch === "\n" ? " ⏎ " : (TAG_ESC[ch] || ch);
    }
    close();
    return out;
  }

  /**
   * tagged(parts, {name}) -> { lines:[{ id, level, text }], text }
   *   parts = [{ kind:"document"|"header"|"footer", prefix:""|"h"|"f", first, model }] (như TX.docx.open().parts)
   *   Một dòng = một đoạn (bỏ đoạn rỗng ngoài bảng); bảng: một dòng = một hàng "[T1.r2] [¶6] ô ‖ [¶7] ⟦empty⟧",
   *   ô nhiều đoạn nối " ¦ ". Header "[HDR ¶h1]", footer "[FTR ¶f1]", text box "[¶n TXBX]", tiêu đề "[¶n H1]".
   */
  function tagged(parts, opts = {}) {
    const lines = [];
    for (const part of parts) {
      const m = part.model;
      const id = (i) => `¶${part.prefix}${part.first + i}`;
      const pre = part.kind === "header" ? "HDR " : part.kind === "footer" ? "FTR " : "";
      const doneRows = new Set();
      for (const p of m.paragraphs) {
        if (p.cell) {
          const key = `${p.cell.t}.${p.cell.r}`;
          if (doneRows.has(key)) continue;
          doneRows.add(key);
          const row = m.tables[p.cell.t - 1].rows[p.cell.r - 1];
          const cells = row.cells.map((c) => {
            const ps = c.paras.map((i) => m.paragraphs[i]);
            if (!ps.length) return "⟦empty⟧";
            if (ps.every((q) => !q.text.trim())) return `[${id(ps[0].i)}] ⟦empty⟧`;
            return ps.filter((q) => q.text.trim()).map((q) => `[${id(q.i)}] ${_tagLine(q)}`).join(" ¦ ");
          });
          lines.push({ id: id(p.i), level: 0, text: `[${pre}T${p.cell.t}.r${p.cell.r}] ${cells.join(" ‖ ")}` });
          continue;
        }
        if (!p.text.trim()) continue;
        const flags = [p.level ? `H${p.level}` : null, p.inTextbox ? "TXBX" : null].filter(Boolean);
        lines.push({ id: id(p.i), level: p.level, text: `[${pre}${id(p.i)}${flags.length ? " " + flags.join(" ") : ""}] ${_tagLine(p)}` });
      }
    }
    const head = `DOC ${opts.name || ""}`.trim();
    return { lines, text: [head, ...lines.map((l) => l.text)].join("\n") };
  }

  /** Đổi quote/before AI trả về chữ thuần: bỏ nhãn ⟦…⟧, " → " -> \t, " ⏎ " -> \n, ký tự đã đổi -> ký tự gốc. */
  function untag(s) {
    return String(s).replace(/⟦\/?(?:hl|red|u|empty|fn)⟧/g, "").replace(/ → /g, "\t").replace(/ ⏎ /g, "\n")
      .replace(/[〚〛∥｜]/g, (c) => TAG_UNESC[c]);
  }

  /**
   * chunk(tg, maxTokens=40000) -> [chuỗi]  (spec §4.4) ước token = ký tự / 3.
   * Vừa thì 1 phần. Không thì cắt ở tiêu đề H1 (không có thì H2), phần vẫn quá dài cắt cứng 200 dòng;
   * mỗi phần sau phần đầu có dòng "CONTEXT: <tiêu đề gần nhất>".
   */
  function chunk(tg, maxTokens = 40000, name = "") {
    const est = (arr) => arr.reduce((n, l) => n + l.text.length + 1, 0) / 3;
    const head = `DOC ${name}`.trim();
    if (est(tg.lines) <= maxTokens) return [[head, ...tg.lines.map((l) => l.text)].join("\n")];
    const top = tg.lines.some((l) => l.level === 1) ? 1 : tg.lines.some((l) => l.level === 2) ? 2 : 0;
    const groups = [];
    let cur = [];
    for (const l of tg.lines) {
      if (top && l.level && l.level <= top && cur.length) { groups.push(cur); cur = []; }
      cur.push(l);
    }
    if (cur.length) groups.push(cur);
    const pieces = [];
    for (const g of groups) {
      if (est(g) <= maxTokens) { pieces.push(g); continue; }
      for (let i = 0; i < g.length; i += 200) pieces.push(g.slice(i, i + 200));
    }
    const out = [];
    let lastHead = "";
    for (const g of pieces) {
      const ctx = lastHead && !(g[0].level && g[0].level <= (top || 9)) ? [`CONTEXT: ${lastHead}`] : [];
      out.push([head, ...ctx, ...g.map((l) => l.text)].join("\n"));
      for (const l of g) if (l.level) lastHead = untag(l.text.replace(/^\[[^\]]*\]\s*/, ""));
    }
    return out;
  }

  // ------------------------------------------------------------------ áp chỉnh sửa (spec §8.1)
  // Thứ tự phần tử con của w:rPr theo schema CT_RPr — Word kiểm thứ tự, chèn sai chỗ = file "hỏng".
  const RPR_ORDER = ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow",
    "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz", "szCs",
    "highlight", "u", "effect", "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish",
    "oMath", "rPrChange"];
  const _rank = (name) => { const k = RPR_ORDER.indexOf(name.replace(/^w:/, "")); return k < 0 ? RPR_ORDER.length : k; };

  /** Phần con của w:rPr -> [{name, raw}] (mỗi phần tử con cấp 1, kể cả có con như rPrChange). */
  function _rprChildren(inner) {
    const toks = tokenize(`<x>${inner}</x>`).slice(1, -1);
    const out = [];
    let depth = 0, cur = null;
    for (const t of toks) {
      if (depth === 0) {
        if (t.k === "empty") { out.push({ name: t.name, raw: t.raw }); continue; }
        if (t.k === "open") { cur = { name: t.name, raw: t.raw }; depth = 1; continue; }
        continue;   // chữ/khoảng trắng giữa các phần tử
      }
      cur.raw += t.raw;
      if (t.k === "open") depth++;
      else if (t.k === "close" && --depth === 0) { out.push(cur); cur = null; }
    }
    return out;
  }
  /** rPr cho chữ chèn mới: chép rPr của run nguồn, bỏ rPrChange/ins/del, tuỳ chọn bỏ tô vàng / thêm tô sáng. */
  function _newRPr(inner, opts) {
    let kids = _rprChildren(inner || "").filter((c) => !/^w:(rPrChange|ins|del|moveFrom|moveTo)$/.test(c.name));
    if (opts.stripYellow || opts.highlight) kids = kids.filter((c) => c.name !== "w:highlight" || (!opts.highlight && !/w:val="yellow"/.test(c.raw)));
    if (opts.highlight) kids.push({ name: "w:highlight", raw: `<w:highlight w:val="${opts.highlight}"/>` });
    kids.sort((a, b) => _rank(a.name) - _rank(b.name));
    return kids.length ? `<w:rPr>${kids.map((c) => c.raw).join("")}</w:rPr>` : "";
  }
  /** Nội dung run cho chữ mới: \n -> w:br, \t -> w:tab. */
  function _textXml(text, tag = "w:t") {
    let out = "";
    for (const piece of String(text).split(/(\n|\t)/)) {
      if (piece === "\n") out += "<w:br/>";
      else if (piece === "\t") out += "<w:tab/>";
      else if (piece) out += `<${tag} xml:space="preserve">${encode(piece)}</${tag}>`;
    }
    return out;
  }
  const _maxId = (xml) => { let m = 0; for (const x of xml.matchAll(/\sw:id="(-?\d+)"/g)) m = Math.max(m, +x[1]); return m; };

  /**
   * apply(model, edits, opts) -> { xml, placed:[{id, i, start, end}], nextId }
   *   model = parse(xml) của 1 part.  edits = [{ id, i (chỉ số đoạn), start, end, text }]
   *     start..end (offset văn bản thuần) bị xoá; text chèn ngay sau chỗ đó (text "" = chỉ xoá; start = end = chỉ chèn).
   *   opts = { mode:"track"|"direct", author:"ToolExcel", date:ISO, highlight:"green"|null, stripYellow, nextId }
   *   Chữ chèn lấy rPr của run chứa ký tự đầu (chỉ chèn: ký tự ngay trước; đoạn rỗng: rPr dấu đoạn).
   *   Track: phần xoá bọc <w:del> (w:t -> w:delText), phần chèn bọc <w:ins>. Direct: bỏ hẳn phần xoá.
   *   Mọi token ngoài các run bị sửa giữ nguyên từng byte. placed = vị trí giá trị mới trong văn bản (bản đã chấp nhận).
   */
  function apply(model, edits, opts = {}) {
    const mode = opts.mode || "track";
    const author = encodeAttr(opts.author || "ToolExcel");
    const date = opts.date || new Date().toISOString().replace(/\.\d+Z$/, "Z");
    let nextId = opts.nextId || _maxId(model.xml) + 1;
    const T = model.tokens;
    const repl = new Map();                     // token đầu -> { end, xml }
    const placed = [];
    const byPara = new Map();
    for (const e of edits) { if (!byPara.has(e.i)) byPara.set(e.i, []); byPara.get(e.i).push(e); }
    const wrapIns = (inner) => (mode === "track" ? `<w:ins w:id="${nextId++}" w:author="${author}" w:date="${date}">${inner}</w:ins>` : inner);
    const rprOf = (run) => (run && run.rPr ? T.slice(run.rPr[0] + 1, run.rPr[1]).map((t) => t.raw).join("") : "");
    const insRun = (srcInner, text) => wrapIns(`<w:r>${_newRPr(srcInner, opts)}${_textXml(text)}</w:r>`);

    for (const [pi, list] of byPara) {
      const p = model.paragraphs[pi];
      if (!p) throw new Error(`Không có đoạn ${pi}`);
      list.sort((a, b) => a.start - b.start || a.end - b.end);
      let shift = 0, lastEnd = -1;
      for (const e of list) {
        if (!(e.start >= 0 && e.end >= e.start && e.end <= p.text.length)) throw new Error(`Vị trí ngoài đoạn: ${e.id}`);
        if (e.start < lastEnd) throw new Error(`Chỗ điền chồng nhau: ${e.id}`);
        for (let k = e.start; k < e.end; k++) if (p.chars[k].nospot) throw new Error(`Chỗ điền chạm ký tự đặc biệt: ${e.id}`);
        lastEnd = e.end;
        const len = String(e.text || "").length;
        placed.push({ id: e.id, i: pi, start: e.start + shift, end: e.start + shift + len });
        shift += len - (e.end - e.start);
      }
      // ký tự bị xoá, chữ chèn sau ký tự k (k = -1: trước ký tự đầu)
      const del = new Set(), after = new Map();
      const addAfter = (k, item) => { if (!after.has(k)) after.set(k, []); after.get(k).push(item); };
      for (const e of list) {
        for (let k = e.start; k < e.end; k++) del.add(k);
        if (!e.text) continue;
        if (!p.chars.length) { addAfter("empty", { text: e.text, src: null }); continue; }
        const src = p.runs[p.chars[e.start < e.end ? e.start : Math.max(0, e.start - 1)].run];
        addAfter(e.end > 0 ? e.end - 1 : -1, { text: e.text, src });
      }
      if (after.has("empty")) {
        const pPrR = p.pPr ? T.slice(p.pPr[0], p.pPr[1] + 1).map((t) => t.raw).join("").match(/<w:rPr>([\s\S]*?)<\/w:rPr>/) : null;
        const xml = after.get("empty").map((it) => insRun(pPrR ? pPrR[1] : "", it.text)).join("");
        repl.set(p.close, { end: p.close, xml: xml + T[p.close].raw });
        continue;
      }
      // dựng lại từng run có ký tự bị xoá hoặc là chỗ neo chèn
      const runsTouched = new Set();
      for (const k of del) runsTouched.add(p.chars[k].run);
      for (const k of after.keys()) runsTouched.add(p.chars[k < 0 ? 0 : k].run);
      for (const ri of runsTouched) {
        const run = p.runs[ri];
        if (mode === "track" && /^w:(ins|del|moveTo|moveFrom)$/.test(run.parent || "")) {
          throw new Error("Chỗ điền nằm trong sửa đổi chưa chấp nhận (Track Changes) của file mẫu — hãy chấp nhận sửa đổi trong Word trước.");
        }
        const open = T[run.open].raw, rpr = run.rPr ? T.slice(run.rPr[0], run.rPr[1] + 1).map((t) => t.raw).join("") : "";
        const charsByTok = new Map();          // token -> [chỉ số ký tự]
        for (let k = 0; k < p.chars.length; k++) if (p.chars[k].run === ri) {
          const c = p.chars[k];
          if (!charsByTok.has(c.tok)) charsByTok.set(c.tok, []);
          charsByTok.get(c.tok).push(k);
        }
        const segs = [];                       // [{kind:"keep"|"del"|"ins", parts:[{t:"text"|"raw", s}]}]
        const push = (kind, part) => {
          const last = segs[segs.length - 1];
          if (last && last.kind === kind && kind !== "ins") last.parts.push(part); else segs.push({ kind, parts: [part] });
        };
        const emitAfter = (k) => { for (const it of after.get(k) || []) segs.push({ kind: "ins", src: rprOf(it.src), text: it.text }); };
        const firstOfPara = p.chars.length && p.chars[0].run === ri;
        if (firstOfPara) emitAfter(-1);
        let ti = run.rPr ? run.rPr[1] + 1 : run.open + 1;
        while (ti < run.close) {
          const t = T[ti];
          if (t.k === "open" && t.name === "w:t") {
            const ks = charsByTok.get(ti + 1) || [];
            for (const k of ks) { push(del.has(k) ? "del" : "keep", { t: "text", s: p.text[k] }); emitAfter(k); }
            ti += T[ti + 1] && T[ti + 1].k === "text" ? 3 : 2;
            continue;
          }
          if (charsByTok.has(ti)) {                     // tab, br, sym, noBreakHyphen
            const k = charsByTok.get(ti)[0];
            push(del.has(k) ? "del" : "keep", { t: "raw", s: t.raw });
            emitAfter(k);
            ti++;
            continue;
          }
          // phần tử khác (w:t rỗng, fldChar, lastRenderedPageBreak, drawing…): chép nguyên cây con vào phần "giữ"
          let s = t.raw;
          if (t.k === "open") {
            let depth = 1;
            while (depth && ++ti < run.close) { s += T[ti].raw; if (T[ti].k === "open") depth++; else if (T[ti].k === "close") depth--; }
          }
          push("keep", { t: "raw", s });
          ti++;
        }
        const body = (parts, tag) => {
          let out = "", txt = "";
          const flush = () => { if (txt) { out += `<${tag} xml:space="preserve">${encode(txt)}</${tag}>`; txt = ""; } };
          for (const x of parts) { if (x.t === "text") txt += x.s; else { flush(); out += x.s; } }
          flush();
          return out;
        };
        let xml = "";
        for (const sg of segs) {
          if (sg.kind === "ins") { xml += insRun(sg.src, sg.text); continue; }   // id cấp theo thứ tự trong văn bản
          if (sg.kind === "keep") { xml += `${open}${rpr}${body(sg.parts, "w:t")}</w:r>`; continue; }
          if (mode === "track") xml += `<w:del w:id="${nextId++}" w:author="${author}" w:date="${date}">${open}${rpr}${body(sg.parts, "w:delText")}</w:r></w:del>`;
        }
        repl.set(run.open, { end: run.close, xml });
      }
    }
    let out = "";
    for (let i = 0; i < T.length; i++) {
      const r = repl.get(i);
      if (r) { out += r.xml; i = r.end; continue; }
      out += T[i].raw;
    }
    return { xml: out, placed, nextId };
  }

  // ------------------------------------------------------------------ bảng lặp (spec §6.6)
  /**
   * Đánh dấu cả 1 dòng bảng là chèn/xoá (Track Changes): w:ins/w:del trong w:trPr (trước trPrChange), trong rPr của dấu đoạn
   * (rPr đứng trước sectPr/pPrChange), và (chèn) bọc mọi run chưa nằm trong sửa đổi bằng w:ins.
   */
  function _markRow(xml, kind, ids) {
    const mark = () => `<w:${kind} w:id="${ids.next++}" w:author="${ids.author}" w:date="${ids.date}"/>`;
    const T = tokenize(xml);
    const names = [];
    const parent = () => names[names.length - 1];
    const inTrack = () => names.some((n) => /^w:(ins|del|moveTo|moveFrom)$/.test(n));
    let out = "", hasTrPr = false, trMarked = false, pmMarked = true;
    for (let k = 0; k < T.length; k++) {
      const t = T[k];
      if (t.k === "open" || t.k === "empty") {
        const par = parent();
        if (par === "w:tr" && t.name === "w:trPr") {
          hasTrPr = true;
          if (t.k === "empty") { out += `<w:trPr>${mark()}</w:trPr>`; continue; }
          trMarked = false;
        }
        if (par === "w:tr" && t.name === "w:tc" && !hasTrPr) { out += `<w:trPr>${mark()}</w:trPr>`; hasTrPr = true; }
        if (par === "w:trPr" && t.name === "w:trPrChange" && !trMarked) { out += mark(); trMarked = true; }
        if (par === "w:p" && t.name === "w:pPr") {
          if (t.k === "empty") { out += `<w:pPr><w:rPr>${mark()}</w:rPr></w:pPr>`; continue; }
          pmMarked = false;
        }
        if (par === "w:pPr" && (t.name === "w:sectPr" || t.name === "w:pPrChange") && !pmMarked) { out += `<w:rPr>${mark()}</w:rPr>`; pmMarked = true; }
        if (par === "w:pPr" && t.name === "w:rPr") {
          pmMarked = true;
          if (t.k === "empty") { out += `<w:rPr>${mark()}</w:rPr>`; continue; }
          out += t.raw + mark();
          names.push(t.name);
          continue;
        }
        if (kind === "ins" && t.name === "w:r" && !inTrack()) {
          const open = `<w:ins w:id="${ids.next++}" w:author="${ids.author}" w:date="${ids.date}">`;
          if (t.k === "empty") { out += open + t.raw + "</w:ins>"; continue; }
          out += open + t.raw;
          names.push("w:r#ins");
          continue;
        }
        out += t.raw;
        if (t.k === "open") names.push(t.name);
        if (t.k === "open" && t.name === "w:p") {
          const nx = T[k + 1];
          if (!(nx && nx.k !== "close" && nx.name === "w:pPr")) out += `<w:pPr><w:rPr>${mark()}</w:rPr></w:pPr>`;
        }
        continue;
      }
      if (t.k === "close") {
        const nm = names.pop();
        if (t.name === "w:trPr" && !trMarked) { out += mark(); trMarked = true; }
        if (t.name === "w:pPr" && !pmMarked) { out += `<w:rPr>${mark()}</w:rPr>`; pmMarked = true; }
        out += t.raw;
        if (nm === "w:r#ins") out += "</w:ins>";
        continue;
      }
      out += t.raw;
    }
    return out;
  }

  /**
   * fill_rows(model, spec, opts) — nhân dòng mẫu của bảng lặp.
   *   spec = { table: số thứ tự bảng (1-based), row: dòng mẫu (1-based), cells: [{ c (1-based), col: "#stt" | tên cột | null }],
   *            records: [{ cột: chữ đã định dạng }] }
   *   opts = { mode, author, date, highlight, stripYellow, nextId }
   *   -> { xml, n, rowParas (số đoạn mỗi dòng), firstPara (đoạn đầu dòng mẫu), nextId }
   *   N = 0: giữ nguyên dòng mẫu. Track: dòng mẫu đánh xoá, N dòng mới (đánh chèn) ngay sau. Thẳng: thay dòng mẫu.
   */
  function fill_rows(model, spec, opts = {}) {
    const mode = opts.mode || "track";
    const tb = model.tables[spec.table - 1];
    const row = tb && tb.rows[spec.row - 1];
    if (!row) throw new Error(`Không có dòng ${spec.row} trong bảng ${spec.table}.`);
    const T = model.tokens;
    const paras = row.cells.flatMap((c) => c.paras);
    const base = paras.length ? Math.min(...paras) : -1;
    const inRow = model.paragraphs.filter((p) => p.open > row.open && p.close < row.close);
    if (inRow.length !== paras.length) throw new Error("Dòng mẫu có bảng lồng trong ô — chưa hỗ trợ.");
    const rowXml = T.slice(row.open, row.close + 1).map((t) => t.raw).join("");
    const ids = { next: opts.nextId || _maxId(model.xml) + 1, author: encodeAttr(opts.author || "ToolExcel"),
      date: opts.date || new Date().toISOString().replace(/\.\d+Z$/, "Z") };
    const recs = spec.records || [];
    let tmpl = rowXml;
    if (recs.length && mode === "track") {
      const m = parse(rowXml);
      const edits = m.paragraphs.filter((p) => p.text.length).map((p) => ({ id: `d${p.i}`, i: p.i, start: 0, end: p.text.length, text: "" }));
      const r = apply(m, edits, { mode: "track", author: opts.author, date: ids.date, nextId: ids.next });
      ids.next = r.nextId;
      tmpl = _markRow(r.xml, "del", ids);
    } else if (recs.length) tmpl = "";
    const pieces = [];
    recs.forEach((rec, k) => {
      const m = parse(rowXml);
      const edits = [];
      for (const cm of spec.cells || []) {
        if (!cm.col) continue;
        const cell = row.cells[cm.c - 1];
        if (!cell) continue;
        const val = cm.col === "#stt" ? String(k + 1) : String(rec[cm.col] === null || rec[cm.col] === undefined ? "" : rec[cm.col]);
        cell.paras.forEach((gi, j) => {
          const li = gi - base, p = m.paragraphs[li];
          if (j === 0) edits.push({ id: `${k}.${cm.c}`, i: li, start: 0, end: p.text.length, text: val });
          else if (p.text.length) edits.push({ id: `${k}.${cm.c}.${j}`, i: li, start: 0, end: p.text.length, text: "" });
        });
      }
      let x = apply(m, edits, { mode: "direct", highlight: opts.highlight, stripYellow: opts.stripYellow }).xml;
      if (mode === "track") x = _markRow(x, "ins", ids);
      pieces.push(x);
    });
    const before = T.slice(0, row.open).map((t) => t.raw).join("");
    const after = T.slice(row.close + 1).map((t) => t.raw).join("");
    return { xml: before + tmpl + pieces.join("") + after, n: recs.length, rowParas: paras.length, firstPara: base, nextId: ids.next };
  }

  TX.docx_xml = { tokenize, serialize, parse, decode, encode, encodeAttr, attrs, attr, outline_levels, tagged, untag, chunk,
    apply, fill_rows, RPR_ORDER };
})(globalThis.TX);
