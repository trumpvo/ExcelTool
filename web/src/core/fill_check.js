/* Tab Điền mẫu — dựng danh sách chỉnh sửa từ spot + checklist trước khi xuất (spec web/SPEC_DIEN_MAU.md §8.1, §9; task T026).
 * Lớp core: đồng bộ, không DOM. Đầu vào là mô hình đã parse (TX.docx_xml) + phiên (TX.fill).
 *
 *   edits(parts, spots, fieldset, vals) -> { byPart: { part: [edit] }, missing: [spot id] }
 *   run(ctx) -> [{ id, label, level:"ok"|"warn"|"error", block, items:[{ level, msg, spot?, para?, field? }] }]
 *     ctx = { fieldset, session, parts (part gốc: {name, prefix, first, model}), after: { part: xml sau khi điền chỗ (giai đoạn 1) },
 *             placed: [{ id, part_file, i, start, end }] (từ docx_xml.apply), changed_entries: [entry zip khác byte],
 *             final: { part: xml cuối, sau khi nhân dòng bảng lặp }, rows: [thông tin bảng lặp từ TX.fill.build], today, lists }
 *   Giai đoạn 1 giữ nguyên số đoạn -> các mục so theo đoạn chạy trên `after`; bảng lặp kiểm riêng (mục `table`) trên `final`.
 *   Mục `semantic` (AI) không nằm ở đây.
 */
(function (TX) {
  "use strict";

  const ORDER = ["complete", "leftover", "format", "consistent", "table", "untouched", "xml", "stale", "cross_pdf", "same_package", "trace"];
  const LABEL = {
    complete: "Đủ giá trị", leftover: "Còn chỗ trống / chữ giữ chỗ", format: "Định dạng giá trị",
    consistent: "Nhất quán", table: "Bảng lặp", untouched: "Phần không điền giữ nguyên", xml: "File Word hợp lệ",
    stale: "Nghi còn giá trị cũ", cross_pdf: "Kiểm chéo giữa các PDF", same_package: "Cùng gói thầu",
    trace: "Nguồn của giá trị",
  };
  const BLOCK = new Set(["untouched", "xml"]);           // lỗi chặn xuất, không bỏ qua được
  const DEFAULT_LEVEL = { leftover: "warn", stale: "warn", trace: "warn" };
  const LEFTOVER_REASONS = new Set(["paren", "guide", "dots", "blank_u"]);

  const F = () => TX.fill_fields;
  const empty = (v) => v === null || v === undefined || String(v).trim() === "";

  /** "¶41" / "¶h2" của part -> chỉ số đoạn trong part (hoặc -1). */
  function paraIndex(part, id) {
    const m = /^¶([hf]?)(\d+)$/.exec(id || "");
    if (!m || m[1] !== (part.prefix || "")) return -1;
    const i = +m[2] - (part.first || 0);
    return i >= 0 && i < part.model.paragraphs.length ? i : -1;
  }
  const paraId = (part, i) => `¶${part.prefix || ""}${(part.first || 0) + i}`;

  /** Chữ ghi vào cho 1 spot (chưa thêm khoảng trắng đầu) hoặc null nếu thiếu giá trị. */
  function spotText(sp, fieldset, vals) {
    if (sp.action === "delete") return "";
    const fd = (fieldset.fields || []).find((f) => f.name === sp.field);
    if (!fd || empty(vals[sp.field])) return null;
    return F().format(fd.type === "list" ? "text" : fd.type, vals[sp.field], sp.part || "full");
  }

  /** Các đoạn (chỉ số trong part) của dòng mẫu 1 spot bảng lặp. */
  function rowParas(part, sp) {
    const tb = part.model.tables[sp.table - 1];
    const row = tb && tb.rows[sp.row - 1];
    return row ? row.cells.flatMap((c) => c.paras) : [];
  }
  /** Spot thường nằm trong dòng mẫu của bảng lặp đã nhận -> không điền riêng. */
  function coveredByRow(parts, spots) {
    const out = new Set();
    for (const r of spots || []) {
      if (r.kind !== "row" || r.status !== "accepted") continue;
      const part = parts.find((p) => p.name === r.part_file);
      if (part) for (const i of rowParas(part, r)) out.add(`${part.name}|${i}`);
    }
    return out;
  }

  function edits(parts, spots, fieldset, vals) {
    const byPart = {}, missing = [];
    const covered = coveredByRow(parts, spots);
    for (const sp of spots || []) {
      if (sp.status !== "accepted" || sp.kind === "row") continue;
      const part = parts.find((p) => p.name === sp.part_file);
      const i = part ? paraIndex(part, sp.para) : -1;
      if (i < 0) { missing.push(sp.id); continue; }
      if (covered.has(`${part.name}|${i}`)) continue;
      let text = spotText(sp, fieldset, vals);
      if (text === null) { missing.push(sp.id); continue; }
      const ptext = part.model.paragraphs[i].text;
      if (sp.action === "insert_after" && text && sp.end > 0 && !/\s/.test(ptext[sp.end - 1])) text = " " + text;
      if (sp.action === "insert_after" && text && /[\p{L}\p{N}]/u.test(ptext[sp.end] || "")) text += " ";   // chèn giữa chữ: cách chữ sau
      const start = sp.action === "insert_after" ? sp.end : sp.start;
      (byPart[part.name] = byPart[part.name] || []).push({ id: sp.id, i, start, end: sp.end, text });
    }
    return { byPart, missing };
  }

  // ------------------------------------------------------------------ tiện ích vị trí
  /** Bỏ các khoảng [start,end) khỏi chuỗi. */
  function cut(s, ranges) {
    const rs = ranges.slice().sort((a, b) => a.start - b.start);
    let out = "", k = 0;
    for (const r of rs) { out += s.slice(k, r.start); k = Math.max(k, r.end); }
    return out + s.slice(k);
  }
  /** Đổi offset trong đoạn gốc -> offset trong đoạn đã điền (pos không nằm giữa 1 chỗ sửa). */
  function shift(pairs, pos) {
    let d = 0;
    for (const x of pairs) if (x.before.end <= pos && !(x.before.start === x.before.end && x.before.start === pos)) d += (x.after.end - x.after.start) - (x.before.end - x.before.start);
    return pos + d;
  }
  const overlaps = (a, b) => a.start < b.end && b.start < a.end;
  const dmy = (v) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v || ""); return m ? +m[3] * 10000 + +m[2] * 100 + +m[1] : null; };
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  // ------------------------------------------------------------------ checklist
  function run(ctx) {
    const fs = ctx.fieldset, S = ctx.session;
    const fields = fs.fields || [];
    const byName = new Map(fields.map((f) => [f.name, f]));
    const vals = F().resolve(fs, S.values || {}, { today: ctx.today, lists: ctx.lists });
    const parts = ctx.parts;
    const R = {};
    for (const id of ORDER) R[id] = [];
    const add = (id, msg, extra = {}) => R[id].push(Object.assign({ level: DEFAULT_LEVEL[id] || "error", msg }, extra));

    // ---- mô hình sau khi điền + xml
    const after = {};
    for (const p of parts) {
      const xml = ctx.after && ctx.after[p.name];
      if (xml === undefined) { after[p.name] = p.model; continue; }
      try { after[p.name] = TX.docx_xml.parse(xml); }
      catch (e) { add("xml", `${p.name}: đọc lại không được — ${e.message}`); after[p.name] = null; }
    }
    for (const n of ctx.changed_entries || []) {
      if (!(ctx.after && n in ctx.after) && !(ctx.final && n in ctx.final)) add("untouched", `Phần "${n}" trong file bị đổi dù không có chỗ điền.`);
    }

    // ---- ghép chỗ sửa gốc <-> vị trí sau khi điền, theo đoạn
    const ed = edits(parts, S.spots, fs, vals);
    const placed = new Map((ctx.placed || []).map((x) => [x.id, x]));
    const pairsOf = {};                                   // "part|i" -> [{id, before, after, text}]
    for (const [pn, list] of Object.entries(ed.byPart)) {
      for (const e of list) {
        const pl = placed.get(e.id);
        const key = `${pn}|${e.i}`;
        (pairsOf[key] = pairsOf[key] || []).push({ id: e.id, text: e.text, before: { start: e.start, end: e.end },
          after: pl ? { start: pl.start, end: pl.end } : null });
      }
    }
    const spotById = new Map((S.spots || []).map((s) => [s.id, s]));

    // ---- complete
    for (const sp of S.spots || []) {
      if (sp.status !== "accepted" || sp.kind === "row" || sp.action === "delete") continue;
      if (!sp.field) add("complete", `Chỗ ${sp.id} chưa gán trường.`, { spot: sp.id, para: sp.para });
      else if (!byName.has(sp.field)) add("complete", `Chỗ ${sp.id}: không có trường "${sp.field}" trong bộ trường.`, { spot: sp.id, para: sp.para });
      else if (empty(vals[sp.field])) add("complete", `Chỗ ${sp.id}: trường "${byName.get(sp.field).label}" chưa có giá trị.`, { spot: sp.id, para: sp.para, field: sp.field });
    }
    for (const f of fields) {
      if (!f.required || f.fill === false) continue;
      if (f.type === "list") {
        const l = (S.lists || []).find((x) => x.field === f.name);
        if (l && l.skipped) add("complete", `Danh sách "${f.label}" bỏ qua — bảng này cần điền tay trong Word.`, { field: f.name, level: "warn" });
        else if (!l || !l.approved) add("complete", `Danh sách "${f.label}" chưa duyệt.`, { field: f.name });
        continue;
      }
      if (empty(vals[f.name])) add("complete", `Thiếu giá trị bắt buộc: ${f.label}.`, { field: f.name });
    }
    for (const r of S.spots || []) {
      if (r.kind !== "row" || r.status !== "accepted") continue;
      if (!r.list) add("complete", `Bảng lặp ${r.id} chưa chọn danh sách.`, { spot: r.id, para: r.para });
      else if (!(r.cells || []).some((c) => c.col)) add("complete", `Bảng lặp ${r.id} chưa ghép ô nào với cột.`, { spot: r.id, para: r.para });
    }

    // ---- format
    for (const f of fields) {
      if (f.type === "list" || empty(vals[f.name])) continue;
      for (const v of F().validate(f, vals[f.name])) {
        if (v.id !== "required") add("format", `${f.label}: ${v.msg}`, { field: f.name, level: v.level });
      }
    }

    // ---- consistent: chữ ghi ra đúng giá trị; số = chữ; thứ tự ngày
    for (const p of parts) {
      const m = after[p.name];
      if (!m) continue;
      for (const [key, pairs] of Object.entries(pairsOf)) {
        const [pn, si] = key.split("|");
        if (pn !== p.name) continue;
        const t = m.paragraphs[+si] ? m.paragraphs[+si].text : "";
        for (const x of pairs) {
          const sp = spotById.get(x.id);
          if (!x.after) { add("consistent", `Chỗ ${x.id} chưa được ghi vào file.`, { spot: x.id, para: sp && sp.para }); continue; }
          const got = t.slice(x.after.start, x.after.end);
          if (got.trim() !== x.text.trim()) add("consistent", `Chỗ ${x.id}: trong file là "${got}", cần "${x.text.trim()}".`, { spot: x.id, para: sp && sp.para });
          else if (sp && sp.part === "words" && sp.field && F().words_to_money(got) !== String(vals[sp.field])) {
            add("consistent", `Chỗ ${x.id}: số tiền bằng chữ đọc lại không ra ${vals[sp.field]}.`, { spot: x.id, para: sp.para });
          }
        }
      }
    }
    for (const f of fields) {
      if (f.type !== "money" || empty(vals[f.name])) continue;
      if (F().words_to_money(F().money_words(vals[f.name])) !== String(vals[f.name])) {
        add("consistent", `${f.label}: số tiền bằng chữ đọc lại không khớp số.`, { field: f.name });
      }
    }
    const order = ((fs.checks || {}).date_order || []).filter((n) => !empty(vals[n]) && dmy(vals[n]) !== null);
    for (let a = 0; a < order.length; a++) {
      for (let b = a + 1; b < order.length; b++) {
        if (dmy(vals[order[a]]) > dmy(vals[order[b]])) {
          add("consistent", `${byName.get(order[a]).label} (${vals[order[a]]}) sau ${byName.get(order[b]).label} (${vals[order[b]]}).`,
            { field: order[b] });
        }
      }
    }

    // ---- untouched: bỏ phần đã điền, văn bản còn lại phải y nguyên
    for (const p of parts) {
      const m = after[p.name];
      if (!m) continue;
      if (m.paragraphs.length !== p.model.paragraphs.length) add("untouched", `${p.name}: số đoạn đổi ${p.model.paragraphs.length} → ${m.paragraphs.length}.`);
      if (m.tables.length !== p.model.tables.length) add("untouched", `${p.name}: số bảng đổi ${p.model.tables.length} → ${m.tables.length}.`);
      const n = Math.min(m.paragraphs.length, p.model.paragraphs.length);
      for (let i = 0; i < n; i++) {
        const pairs = (pairsOf[`${p.name}|${i}`] || []).filter((x) => x.after);
        const a = cut(p.model.paragraphs[i].text, pairs.map((x) => x.before));
        const b = cut(m.paragraphs[i].text, pairs.map((x) => x.after));
        if (a !== b) add("untouched", `Đoạn ${paraId(p, i)} bị đổi ngoài chỗ điền.`, { para: paraId(p, i) });
      }
    }

    // ---- leftover: chữ giữ chỗ / tô vàng còn sót (trừ spot đã bỏ, text box)
    const rejectedAfter = {};                            // "part|i" -> [{start,end}] vị trí sau khi điền
    for (const sp of S.spots || []) {
      if (sp.status !== "rejected") continue;
      const part = parts.find((p) => p.name === sp.part_file);
      const i = part ? paraIndex(part, sp.para) : -1;
      if (i < 0) continue;
      const pairs = (pairsOf[`${part.name}|${i}`] || []).filter((x) => x.after);
      (rejectedAfter[`${part.name}|${i}`] = rejectedAfter[`${part.name}|${i}`] || [])
        .push({ start: shift(pairs, sp.start), end: shift(pairs, sp.end) });
    }
    const filledRow = new Set();
    for (const info of ctx.rows || []) {
      if (!info.n) continue;
      for (let k = 0; k < info.rowParas; k++) filledRow.add(`${info.part_file}|${info.firstPara + k}`);
    }
    for (const p of parts) {
      const m = after[p.name];
      if (!m) continue;
      const skip = (i, r) => filledRow.has(`${p.name}|${i}`) || (rejectedAfter[`${p.name}|${i}`] || []).some((x) => overlaps(x, r) || (x.start === r.start && x.end === r.end))
        || (pairsOf[`${p.name}|${i}`] || []).some((x) => x.after && overlaps(x.after, r));
      const sc = TX.fill_spots.scan([{ name: p.name, prefix: p.prefix, first: p.first, model: m }]);
      for (const c of sc.spots) {
        const i = paraIndex(p, c.para);
        if (i < 0 || m.paragraphs[i].inTextbox || !c.reasons.some((r) => LEFTOVER_REASONS.has(r))) continue;
        if (skip(i, c)) continue;
        add("leftover", `Còn "${c.quote}" ở ${c.para}.`, { para: c.para });
      }
      m.paragraphs.forEach((q, i) => {
        if (q.inTextbox) return;
        let k = 0;
        while (k < q.chars.length) {
          if (q.runs[q.chars[k].run].props.hl !== "yellow") { k++; continue; }
          let j = k;
          while (j < q.chars.length && q.runs[q.chars[j].run].props.hl === "yellow") j++;
          const r = { start: k, end: j };
          if (q.text.slice(k, j).trim() && !skip(i, r)) add("leftover", `Còn chữ tô vàng "${q.text.slice(k, j)}" ở ${paraId(p, i)}.`, { para: paraId(p, i) });
          k = j;
        }
      });
    }

    // ---- stale: giá trị cũ (chữ bị thay) còn ở chỗ khác; chuỗi cùng mẫu (pattern) khác giá trị
    const texts = [];                                     // [{para, text đã bỏ phần vừa điền}]
    for (const p of parts) {
      const m = after[p.name];
      if (!m) continue;
      m.paragraphs.forEach((q, i) => {
        const pairs = (pairsOf[`${p.name}|${i}`] || []).filter((x) => x.after);
        texts.push({ para: paraId(p, i), text: cut(q.text, pairs.map((x) => x.after)).replace(/\s+/g, " ") });
      });
    }
    const PLACEHOLDER = /^[\s(\[.…_x)\]]*$|^\[.*\]$|^\(.*\)$/u;
    const seen = new Set();
    for (const sp of S.spots || []) {
      if (sp.status !== "accepted" || sp.action !== "replace") continue;
      const q = (sp.quote || "").trim();
      if (q.length < 2 || PLACEHOLDER.test(q) || !/[\p{L}\d]/u.test(q) || seen.has(q)) continue;
      const v = spotText(sp, fs, vals);
      if (v !== null && v.trim() === q) continue;
      seen.add(q);
      const re = new RegExp(`(?<![\\p{L}\\d])${reEsc(q)}(?![\\p{L}\\d])`, "u");
      for (const t of texts) if (re.test(t.text)) add("stale", `"${q}" (giá trị cũ ở ${sp.id}) vẫn còn ở ${t.para}.`, { para: t.para, spot: sp.id });
    }
    for (const f of fields) {
      if (!f.pattern || empty(vals[f.name])) continue;
      let re;
      try { re = new RegExp(f.pattern.replace(/^\^/, "").replace(/\$$/, ""), "gu"); } catch (e) { continue; }
      for (const t of texts) {
        for (const mm of t.text.matchAll(re)) {
          if (mm[0] !== String(vals[f.name])) add("stale", `${f.label}: thấy "${mm[0]}" ở ${t.para}, giá trị điền là "${vals[f.name]}".`, { para: t.para, field: f.name });
        }
      }
    }

    // ---- cross_pdf / same_package: cùng trường đọc từ nhiều PDF phải khớp
    const readsDiffer = (name) => {
      const v = (S.values || {})[name];
      const f = byName.get(name);
      if (!v || !Array.isArray(v.reads) || v.reads.length < 2 || !f) return null;
      const norm = (x) => { const r = F().parse(f.type, x.value, f); return r.ok ? String(r.value) : String(x.value).trim(); };
      const set = new Set(v.reads.map(norm));
      return set.size > 1 ? v.reads.map((x) => `${x.pdf}: ${x.value}`).join("; ") : null;
    };
    const pkg = (fs.checks || {}).package || {};
    const pkgFields = new Set(Object.values(pkg));
    for (const f of fields) {
      const d = readsDiffer(f.name);
      if (!d) continue;
      if (pkgFields.has(f.name)) add("same_package", `${f.label} khác nhau giữa các PDF — ${d}.`, { field: f.name });
      else add("cross_pdf", `${f.label} khác nhau giữa các PDF — ${d}.`, { field: f.name });
    }
    if (pkg.no && !empty(vals[pkg.no])) {
      const want = String(vals[pkg.no]).replace(/^0+(?=\d)/, "");
      for (const t of texts) {
        for (const mm of t.text.matchAll(/gói\s+(?:thầu\s+)?(?:số\s*)?(\d+)(?!\d)/giu)) {
          if (mm[1].replace(/^0+(?=\d)/, "") !== want) {
            add("same_package", `Mẫu Word ghi "${mm[0]}" ở ${t.para}, PDF là gói ${vals[pkg.no]}.`, { para: t.para, field: pkg.no });
          }
        }
      }
    }

    // ---- bảng lặp + file cuối (sau khi nhân dòng)
    for (const [pn, xml] of Object.entries(ctx.final || {})) {
      if (ctx.after && ctx.after[pn] === xml) continue;
      let fm;
      try { fm = TX.docx_xml.parse(xml); } catch (e) { add("xml", `${pn} (sau khi nhân dòng): đọc lại không được — ${e.message}`); continue; }
      const p = parts.find((x) => x.name === pn), m1 = after[pn];
      if (!p || !m1) continue;
      const infos = (ctx.rows || []).filter((x) => x.part_file === pn);
      // đoạn ngoài các dòng mới phải giữ nguyên (so với giai đoạn 1)
      const added = (x) => (x.n ? (x.mode === "direct" ? (x.n - 1) : x.n) * x.rowParas : 0);
      const total = infos.reduce((a, x) => a + added(x), 0);
      if (fm.paragraphs.length !== m1.paragraphs.length + total) {
        add("untouched", `${pn}: số đoạn sau khi nhân dòng là ${fm.paragraphs.length}, cần ${m1.paragraphs.length + total}.`);
      } else {
        const map = (i) => i + infos.filter((x) => x.firstPara + x.rowParas - 1 < i).reduce((a, x) => a + added(x), 0);
        const inRow = (i) => infos.some((x) => x.n && i >= x.firstPara && i < x.firstPara + x.rowParas);
        for (let i = 0; i < m1.paragraphs.length; i++) {
          if (inRow(i)) continue;
          if (fm.paragraphs[map(i)].text !== m1.paragraphs[i].text) { add("untouched", `Đoạn ${paraId(p, i)} bị đổi khi nhân dòng bảng.`, { para: paraId(p, i) }); break; }
        }
      }
      for (const x of infos) {
        const sp = spotById.get(x.id);
        if (x.skipped) { add("table", `Bảng T${x.table}: danh sách bỏ qua — giữ dòng mẫu, điền tay.`, { spot: x.id, para: sp && sp.para, level: "warn" }); continue; }
        if (!x.n) { add("table", `Bảng T${x.table}: danh sách không có dòng nào — giữ dòng mẫu.`, { spot: x.id, para: sp && sp.para, level: "warn" }); continue; }
        const tb = fm.tables[x.table - 1];
        const want = p.model.tables[x.table - 1].rows.length + (x.mode === "direct" ? x.n - 1 : x.n);
        if (!tb || tb.rows.length !== want) { add("table", `Bảng T${x.table}: có ${tb ? tb.rows.length : 0} dòng, cần ${want}.`, { spot: x.id }); continue; }
        const first = x.mode === "direct" ? x.row - 1 : x.row;
        const emptyBy = {};
        let bad = 0;
        for (let k = 0; k < x.n; k++) {
          const row = tb.rows[first + k];
          for (const cm of x.cells) {
            if (!cm.col) continue;
            const cell = row.cells[cm.c - 1];
            const got = cell ? cell.paras.map((i) => fm.paragraphs[i].text).join("").trim() : "";
            const exp = cm.col === "#stt" ? String(k + 1) : String(x.records[k][cm.col] || "").trim();
            if (got !== exp && bad++ < 5) add("table", `Bảng T${x.table} dòng ${k + 1}, ô ${cm.c}: "${got}", cần "${exp}".`, { spot: x.id, para: sp && sp.para });
            if (!exp) emptyBy[cm.col] = (emptyBy[cm.col] || 0) + 1;
          }
        }
        const list = byName.get(x.list);
        for (const [col, n] of Object.entries(emptyBy)) {
          const c = list && (list.columns || []).find((q) => q.name === col);
          add("table", `Bảng T${x.table}: cột "${c ? c.label : col}" còn ${n} ô trống${c && c.todo ? " (chưa có nguồn — điền tay)" : ""}.`, { spot: x.id, level: "warn" });
        }
      }
    }

    // ---- trace
    const used = new Set();
    for (const sp of S.spots || []) if (sp.status === "accepted" && sp.field) used.add(sp.field);
    const addInputs = (n) => {
      const f = byName.get(n);
      if (f && f.source === "derived" && f.derive) for (const x of F().derive_inputs(f.derive)) if (!used.has(x)) { used.add(x); addInputs(x); }
    };
    for (const n of [...used]) addInputs(n);
    for (const n of used) {
      const f = byName.get(n);
      if (!f || f.type === "list" || empty(vals[n])) continue;
      const v = (S.values || {})[n];
      if (f.source === "derived" && !(v && v.origin === "user")) continue;
      if (!v || !v.origin) add("trace", `${f.label}: không rõ nguồn giá trị.`, { field: n });
      else if (v.origin === "ai_pdf" && !v.pdf) add("trace", `${f.label}: đọc từ PDF nhưng không ghi PDF nào.`, { field: n });
    }

    return ORDER.map((id) => {
      const items = R[id];
      const level = items.some((x) => x.level === "error") ? "error" : items.length ? "warn" : "ok";
      return { id, label: LABEL[id], level, block: BLOCK.has(id) && level === "error", items };
    });
  }

  /** Tóm tắt: { errors, warns, blocked } */
  function summary(list) {
    const out = { errors: 0, warns: 0, blocked: false };
    for (const c of list || []) {
      if (c.level === "error") out.errors++; else if (c.level === "warn") out.warns++;
      if (c.block) out.blocked = true;
    }
    return out;
  }

  TX.fill_check = { ORDER, LABEL, edits, run, summary, paraIndex, rowParas, coveredByRow };
})(globalThis.TX);
