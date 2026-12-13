/* Tab Điền mẫu — mở / ghi file .docx (JSZip) và gọi TX.docx_xml cho các part chứa chữ.
 * Spec: web/SPEC_DIEN_MAU.md §4.0 (nhận dạng theo byte), §4.1 (part được đọc), §8.1 (ghi lại giữ thứ tự entry).
 *
 *   TX.docx.sniff(bytes) -> "zip" | "cfb" | "rtf" | "unknown"     (nhận dạng theo nội dung, không theo đuôi)
 *   await TX.docx.open(file|ArrayBuffer|Uint8Array, name?) -> Doc
 *     Doc = { name, size, bytes, sha256, zip, entries:[tên entry theo thứ tự], main:"word/document.xml",
 *             parts:[{ name, kind:"document"|"header"|"footer", xml, model, prefix:""|"h"|"f", first }],
 *             application, macro, paraCount }
 *     Mã đoạn (spec §4.3): "¶<n>" trong document, "¶h<n>" header, "¶f<n>" footer — n đếm liên tục qua các part
 *     cùng loại. TX.docx.paraId(doc, part, i) / TX.docx.findPara(doc, id) để đổi qua lại.
 *   await TX.docx.save(doc, { "word/document.xml": xmlMới, … }) -> Uint8Array
 *     Part không có trong changes giữ nguyên dữ liệu nén gốc (JSZip dùng lại); thứ tự entry giữ nguyên.
 */
(function (TX) {
  "use strict";
  const X = TX.docx_xml;

  const ERR_OPEN = "Không đọc được file Word (hỏng hoặc có mật khẩu).";
  const REL_HEADER = /\/relationships\/header$/;
  const REL_FOOTER = /\/relationships\/footer$/;
  const REL_OFFICE = /\/relationships\/officeDocument$/;

  function _u8(x) {
    if (x instanceof Uint8Array) return x;
    if (x instanceof ArrayBuffer) return new Uint8Array(x);
    if (ArrayBuffer.isView(x)) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
    throw new Error("Dữ liệu file không hợp lệ.");
  }
  async function _bytes(src) {
    if (src && typeof src.arrayBuffer === "function") return new Uint8Array(await src.arrayBuffer());
    return _u8(src);
  }

  async function sha256(bytes) {
    const c = globalThis.crypto;
    if (!c || !c.subtle) throw new Error("Trình duyệt không hỗ trợ tính SHA-256 (crypto.subtle).");
    const h = await c.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function sniff(bytes) {
    const b = _u8(bytes);
    if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4B && (b[2] === 3 || b[2] === 5 || b[2] === 7)) return "zip";
    if (b.length >= 8 && b[0] === 0xD0 && b[1] === 0xCF && b[2] === 0x11 && b[3] === 0xE0 &&
        b[4] === 0xA1 && b[5] === 0xB1 && b[6] === 0x1A && b[7] === 0xE1) return "cfb";
    if (b.length >= 5 && String.fromCharCode(...b.slice(0, 5)) === "{\\rtf") return "rtf";
    return "unknown";
  }

  /** Đọc file .rels -> [{id, type, target, mode}] theo thứ tự trong file. */
  function _rels(xml) {
    if (!xml) return [];
    return X.tokenize(xml).filter((t) => t.name === "Relationship" && t.k !== "close").map((t) => {
      const a = X.attrs(t);
      return { id: a.Id, type: a.Type || "", target: a.Target || "", mode: a.TargetMode || "" };
    });
  }
  /** Ghép đường dẫn tương đối của rels vào thư mục part nguồn: ("word/", "header1.xml") -> "word/header1.xml". */
  function _resolve(baseDir, target) {
    if (target.startsWith("/")) return target.slice(1);
    const out = baseDir.split("/").filter(Boolean);
    for (const seg of target.split("/")) {
      if (seg === "..") out.pop(); else if (seg && seg !== ".") out.push(seg);
    }
    return out.join("/");
  }
  const _natural = (a, b) => a.localeCompare(b, "en", { numeric: true });

  async function open(src, name) {
    const bytes = await _bytes(src);
    const kind = sniff(bytes);
    if (kind !== "zip") throw new Error(kind === "cfb"
      ? "Đây là file Word 97-2003 (.doc) hoặc file có mật khẩu — không mở trực tiếp được."
      : ERR_OPEN);
    let zip;
    try { zip = await globalThis.JSZip.loadAsync(bytes); } catch (e) { throw new Error(ERR_OPEN); }
    const read = async (n) => (zip.file(n) ? zip.file(n).async("string") : null);

    const rootRels = _rels(await read("_rels/.rels"));
    const office = rootRels.find((r) => REL_OFFICE.test(r.type));
    const main = office ? _resolve("", office.target) : "word/document.xml";
    const mainXml = await read(main);
    if (mainXml === null) throw new Error(ERR_OPEN);
    const dir = main.includes("/") ? main.slice(0, main.lastIndexOf("/") + 1) : "";
    const relsName = `${dir}_rels/${main.slice(dir.length)}.rels`;
    const rels = _rels(await read(relsName));
    const pick = (re) => [...new Set(rels.filter((r) => re.test(r.type)).map((r) => _resolve(dir, r.target)))].sort(_natural);

    const stylesRel = rels.find((r) => /\/relationships\/styles$/.test(r.type));
    const stylesXml = stylesRel ? await read(_resolve(dir, stylesRel.target)) : null;
    let outline = {};
    try { outline = X.outline_levels(stylesXml || ""); } catch (e) { outline = {}; }

    const parts = [];
    const add = async (n, partKind, prefix, xml) => {
      if (xml === null) return;
      let model;
      try { model = X.parse(xml, { outline }); } catch (e) { throw new Error(`${ERR_OPEN} (${n}: ${e.message})`); }
      parts.push({ name: n, kind: partKind, prefix, xml, model, first: 0 });
    };
    await add(main, "document", "", mainXml);
    for (const n of pick(REL_HEADER)) await add(n, "header", "h", await read(n));
    for (const n of pick(REL_FOOTER)) await add(n, "footer", "f", await read(n));
    const count = { "": 0, h: 0, f: 0 };
    for (const p of parts) { p.first = count[p.prefix] + 1; count[p.prefix] += p.model.paragraphs.length; }

    const appXml = await read("docProps/app.xml");
    let application = "";
    if (appXml) { const m = /<Application>([^<]*)<\/Application>/.exec(appXml); if (m) application = X.decode(m[1]); }
    const ct = (await read("[Content_Types].xml")) || "";

    return {
      name: name || (src && src.name) || "mau.docx",
      size: bytes.length,
      bytes,
      sha256: await sha256(bytes),
      zip,
      entries: Object.keys(zip.files),
      main,
      parts,
      application,
      macro: /macroEnabled/i.test(ct),
      paraCount: count[""],
    };
  }

  /** Mã đoạn của đoạn thứ i (0-based) trong part. */
  function paraId(doc, part, i) {
    const p = typeof part === "string" ? doc.parts.find((x) => x.name === part) : part;
    return `¶${p.prefix}${p.first + i}`;
  }
  /** "¶41" / "¶h2" -> { part, i, para } hoặc null. */
  function findPara(doc, id) {
    const m = /^¶([hf]?)(\d+)$/.exec(id || "");
    if (!m) return null;
    const n = +m[2];
    for (const part of doc.parts) {
      if (part.prefix !== m[1]) continue;
      const i = n - part.first;
      if (i >= 0 && i < part.model.paragraphs.length) return { part, i, para: part.model.paragraphs[i] };
    }
    return null;
  }

  /** Nạp lại từ bytes gốc mỗi lần -> xuất nhiều lần không cộng dồn thay đổi, doc không bị sửa. */
  async function save(doc, changes = {}) {
    const zip = await globalThis.JSZip.loadAsync(doc.bytes);
    for (const n of Object.keys(changes)) {
      const old = zip.file(n);
      if (!old) throw new Error(`Không có part ${n} trong file Word.`);
      // ghi đè cùng khoá -> giữ vị trí entry; createFolders:false để JSZip không tự thêm entry thư mục "word/"
      zip.file(n, changes[n], { createFolders: false, date: old.date, comment: old.comment,
        unixPermissions: old.unixPermissions, dosPermissions: old.dosPermissions });
    }
    return zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
  }

  // ------------------------------------------------------------------ cổng kiểm định dạng (spec §4.0)
  const _norm = (t) => String(t).replace(/[\s\u00a0\u200b]+/gu, " ").trim();
  /** So chữ 2 bản (mảng đoạn): tỉ lệ giống theo túi từ + các đoạn chỉ có ở một bên (tối đa 10 mỗi bên). */
  function compare_texts(parasA, parasB) {
    const A = parasA.map(_norm).filter(Boolean), B = parasB.map(_norm).filter(Boolean);
    const bag = (arr) => { const m = new Map(); for (const p of arr) for (const w of p.split(" ")) m.set(w, (m.get(w) || 0) + 1); return m; };
    const ba = bag(A), bb = bag(B);
    let na = 0, nb = 0, common = 0;
    for (const v of ba.values()) na += v;
    for (const v of bb.values()) nb += v;
    for (const [w, v] of ba) common += Math.min(v, bb.get(w) || 0);
    const ratio = na + nb === 0 ? 1 : (2 * common) / (na + nb);
    const multi = (arr) => { const m = new Map(); for (const p of arr) m.set(p, (m.get(p) || 0) + 1); return m; };
    const ma = multi(A), mb = multi(B);
    const only = (x, y) => { const out = []; const left = new Map(y); for (const p of x) { const c = left.get(p) || 0; if (c) left.set(p, c - 1); else out.push(p); } return out; };
    return { ratio, onlyA: only(A, mb).slice(0, 10), onlyB: only(B, ma).slice(0, 10) };
  }

  /**
   * gate(doc, docText?) -> { ok, similarity, items:[{id, level:"ok"|"warn"|"error"|"info", msg, detail?}] }
   *   doc     = kết quả open() của file .docx user đưa
   *   docText = TX.cfb_doc.doc_text(bytes .doc gốc) nếu mẫu ban đầu là .doc (để kiểm "Đúng file gốc", "Còn bảng")
   * ok = không có mục "error". User vẫn phải bấm "Xác nhận dùng file này" (UI).
   */
  async function gate(doc, docText) {
    const items = [];
    const add = (id, level, msg, detail) => items.push(detail === undefined ? { id, level, msg } : { id, level, msg, detail });
    const read = async (n) => (doc.zip.file(n) ? doc.zip.file(n).async("string") : "");
    add("readable", "ok", `Đọc được: ${doc.paraCount} đoạn, ${doc.parts[0].model.tables.length} bảng, ` +
      `${doc.parts.filter((p) => p.kind !== "document").length} header/footer.`);
    if (doc.macro) add("macro", "warn", "File có macro (.docm). Tool không chạy macro; file xuất sẽ không còn macro nếu lưu lại .docx.");
    if (/Microsoft Office Word/i.test(doc.application)) add("word_app", "ok", `Do ${doc.application} lưu.`);
    else add("word_app", "warn", `File này do ${doc.application || "ứng dụng không rõ"} tạo, không phải Microsoft Word — font và bố cục có thể đã đổi. Nên lưu lại bằng Word.`);
    if (doc.parts[0].model.hasTrackChanges) add("tracked", "warn", "File mẫu đang có sửa đổi chưa chấp nhận (Track Changes). Tool đọc theo bản đã chấp nhận.");
    let similarity = null;
    if (docText) {
      if (docText.encrypted) add("same_text", "warn", "File .doc gốc có mật khẩu — không so được nội dung.");
      else {
        const body = doc.parts[0].model.paragraphs.filter((p) => !p.inTextbox).map((p) => p.text);
        const c = compare_texts(docText.paragraphs, body);
        similarity = c.ratio;
        const pct = (Math.floor(c.ratio * 1000) / 10).toLocaleString("vi-VN");
        const detail = { only_doc: c.onlyA, only_docx: c.onlyB };
        if (c.ratio >= 0.99) add("same_text", "ok", `Nội dung giống file .doc gốc (${pct}%).`, detail);
        else if (c.ratio >= 0.9) add("same_text", "warn", `Nội dung file .docx khác file .doc gốc (giống ${pct}%). Kiểm tra đã chọn đúng file chưa.`, detail);
        else add("same_text", "error", `Không phải cùng một mẫu: nội dung chỉ giống ${pct}% file .doc gốc.`, detail);
        const nTables = doc.parts[0].model.tables.length;
        if (docText.cells > 0 && nTables === 0) add("tables", "warn", "File .doc gốc có bảng nhưng bản .docx không còn bảng nào.");
        else if (docText.cells > 0) add("tables", "ok", `Còn bảng (${nTables} bảng).`);
      }
    }
    const fontTable = await read("word/fontTable.xml");
    const fonts = [...new Set([...fontTable.matchAll(/<w:font\s[^>]*w:name="([^"]*)"/g)].map((m) => X.decode(m[1])))];
    const declared = doc.parts.reduce((n, p) => n + (p.xml.match(/<w:rFonts\b/g) || []).length, 0) +
      ((await read("word/styles.xml")).match(/<w:rFonts\b/g) || []).length;
    if (!declared) add("fonts", "warn", "Không có font nào được khai báo trong văn bản — dấu hiệu file được chuyển bằng ứng dụng khác Word.", { fonts });
    else add("fonts", "ok", `Font: ${fonts.join(", ") || "(theo mặc định)"}.`, { fonts });
    const settings = await read("word/settings.xml");
    const cm = /w:name="compatibilityMode"[^>]*w:val="(\d+)"|w:val="(\d+)"[^>]*w:name="compatibilityMode"/.exec(settings);
    const mode = cm ? +(cm[1] || cm[2]) : null;
    add("compat", "info", mode === null ? "Chế độ tương thích: không ghi (mặc định của Word)." :
      `Chế độ tương thích Word: ${mode}${mode === 11 ? " (giữ bố cục Word 2003)" : ""}.`);
    return { ok: !items.some((i) => i.level === "error"), similarity, items };
  }

  TX.docx = { sniff, open, save, sha256, paraId, findPara, gate, compare_texts, _rels, _resolve };
})(globalThis.TX);
