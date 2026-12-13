/* Tab Điền mẫu — đọc CHỮ của file Word 97-2003 (.doc) để cổng kiểm định dạng so với bản .docx (spec §4.0, task T015).
 * Chỉ đọc chữ của phần thân (không định dạng, không ghi). Thuần byte, đồng bộ, chạy được trong Node.
 *
 *   TX.cfb_doc.read_cfb(u8) -> { streams: Map<tên, Uint8Array> }        (Compound File Binary, MS-CFB; chỉ cấp gốc)
 *   TX.cfb_doc.doc_text(u8) -> { text, paragraphs:[chuỗi], cells, encrypted, nFib }
 *     text: chữ phần thân (ccpText ký tự đầu), đã bỏ mã field (giữa 0x13 và 0x14), ký tự đặc biệt -> chuẩn:
 *       0x0D đoạn, 0x07 hết ô/dòng bảng -> tách đoạn; 0x0B -> "\n"; 0x0C -> tách đoạn; 0x1E -> "-"; 0x1F, 0x01, 0x08 -> bỏ.
 *     cells: số ký tự 0x07 (có > 0 nghĩa là file có bảng).
 * Tham chiếu: [MS-CFB] header/FAT/DIFAT/miniFAT/directory; [MS-DOC] FibBase, FibRgLw97.ccpText, FibRgFcLcb97.fcClx, Clx/PlcPcd.
 */
(function (TX) {
  "use strict";

  const ENDOFCHAIN = 0xFFFFFFFE, FREESECT = 0xFFFFFFFF;
  const SIG = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
  const bad = (m) => new Error(`File .doc hỏng: ${m}`);

  function read_cfb(u8) {
    if (u8.length < 512 || SIG.some((b, i) => u8[i] !== b)) throw bad("không phải Compound File");
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const u16 = (o) => dv.getUint16(o, true), u32 = (o) => dv.getUint32(o, true);
    const secSize = 1 << u16(0x1E), miniSize = 1 << u16(0x20);
    const nFat = u32(0x2C), dirStart = u32(0x30), miniCutoff = u32(0x38);
    const miniFatStart = u32(0x3C), nMiniFat = u32(0x40), difatStart = u32(0x44), nDifat = u32(0x48);
    if (secSize !== 512 && secSize !== 4096) throw bad("cỡ sector lạ");
    const secOff = (s) => (s + 1) * secSize;
    const sector = (s) => {
      const o = secOff(s);
      if (o + secSize > u8.length + secSize) throw bad("sector ngoài file");
      return u8.subarray(o, Math.min(o + secSize, u8.length));
    };

    // DIFAT -> danh sách sector của FAT
    const fatSecs = [];
    for (let i = 0; i < 109 && fatSecs.length < nFat; i++) { const s = u32(0x4C + i * 4); if (s !== FREESECT) fatSecs.push(s); }
    let d = difatStart, guard = 0;
    while (d !== ENDOFCHAIN && d !== FREESECT && fatSecs.length < nFat) {
      if (++guard > 100000) throw bad("DIFAT lặp");
      const o = secOff(d), per = secSize / 4 - 1;
      for (let i = 0; i < per && fatSecs.length < nFat; i++) { const s = u32(o + i * 4); if (s !== FREESECT) fatSecs.push(s); }
      d = u32(o + per * 4);
    }
    if (nDifat && fatSecs.length < nFat) throw bad("thiếu FAT");
    const fat = new Uint32Array(fatSecs.length * secSize / 4);
    fatSecs.forEach((s, k) => { const o = secOff(s); for (let i = 0; i < secSize / 4; i++) fat[k * secSize / 4 + i] = o + i * 4 + 4 <= u8.length ? u32(o + i * 4) : FREESECT; });

    const chain = (start, table) => {
      const out = [];
      let s = start, n = 0;
      while (s !== ENDOFCHAIN && s !== FREESECT) {
        if (s >= table.length || ++n > table.length) throw bad("chuỗi sector hỏng");
        out.push(s);
        s = table[s];
      }
      return out;
    };
    const readChain = (start, size) => {
      const secs = chain(start, fat);
      const out = new Uint8Array(secs.length * secSize);
      secs.forEach((s, i) => out.set(sector(s), i * secSize));
      return size === undefined ? out : out.subarray(0, size);
    };

    // thư mục
    const dir = readChain(dirStart);
    const ddv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
    const entries = [];
    for (let o = 0; o + 128 <= dir.length; o += 128) {
      const nameLen = ddv.getUint16(o + 64, true);
      let name = "";
      for (let i = 0; i + 2 < nameLen && i < 64; i += 2) name += String.fromCharCode(ddv.getUint16(o + i, true));
      entries.push({ name, type: dir[o + 66], left: ddv.getUint32(o + 68, true), right: ddv.getUint32(o + 72, true),
        child: ddv.getUint32(o + 76, true), start: ddv.getUint32(o + 116, true),
        size: ddv.getUint32(o + 120, true) + ddv.getUint32(o + 124, true) * 0x100000000 });
    }
    const root = entries[0];
    if (!root || root.type !== 5) throw bad("thiếu Root Entry");

    // mini stream
    let miniFat = new Uint32Array(0), miniStream = new Uint8Array(0);
    if (nMiniFat && miniFatStart !== ENDOFCHAIN) {
      const mf = readChain(miniFatStart);
      miniFat = new Uint32Array(mf.length / 4);
      const mdv = new DataView(mf.buffer, mf.byteOffset, mf.byteLength);
      for (let i = 0; i < miniFat.length; i++) miniFat[i] = mdv.getUint32(i * 4, true);
      miniStream = readChain(root.start, root.size);
    }
    const readMini = (start, size) => {
      const secs = chain(start, miniFat);
      const out = new Uint8Array(secs.length * miniSize);
      secs.forEach((s, i) => out.set(miniStream.subarray(s * miniSize, (s + 1) * miniSize), i * miniSize));
      return out.subarray(0, size);
    };

    // con trực tiếp của Root (cây đỏ-đen: duyệt left/right từ child)
    const streams = new Map();
    const seen = new Set();
    const walk = (id) => {
      if (id === FREESECT || id >= entries.length || seen.has(id)) return;
      seen.add(id);
      const e = entries[id];
      walk(e.left); walk(e.right);
      if (e.type === 2) streams.set(e.name, e.size < miniCutoff ? readMini(e.start, e.size) : readChain(e.start, e.size));
      else if (e.type === 1) streams.set(e.name, null);       // storage con: chỉ ghi tên
    };
    walk(root.child);
    return { streams };
  }

  // Windows-1252 cho phần 0x80–0x9F (chữ "nén" 8 bit trong .doc)
  const CP1252 = [0x20AC, 0x81, 0x201A, 0x192, 0x201E, 0x2026, 0x2020, 0x2021, 0x2C6, 0x2030, 0x160, 0x2039, 0x152, 0x8D, 0x17D, 0x8F,
    0x90, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x2DC, 0x2122, 0x161, 0x203A, 0x153, 0x9D, 0x17E, 0x178];

  function doc_text(u8) {
    const { streams } = read_cfb(u8);
    const wd = streams.get("WordDocument");
    if (!wd) throw bad("không có luồng WordDocument (không phải file Word)");
    const dv = new DataView(wd.buffer, wd.byteOffset, wd.byteLength);
    if (dv.getUint16(0, true) !== 0xA5EC) throw bad("FIB sai");
    const nFib = dv.getUint16(2, true);
    const flags = dv.getUint16(0x0A, true);
    const encrypted = !!(flags & 0x0100);
    if (encrypted || streams.has("EncryptedPackage")) return { text: "", paragraphs: [], cells: 0, encrypted: true, nFib };
    const tableName = flags & 0x0200 ? "1Table" : "0Table";
    const tbl = streams.get(tableName);
    if (!tbl) throw bad(`thiếu luồng ${tableName}`);
    // FibBase 32 byte | csw | fibRgW | cslw | fibRgLw | cbRgFcLcb | fibRgFcLcb
    let o = 32;
    const csw = dv.getUint16(o, true); o += 2 + csw * 2;
    const cslw = dv.getUint16(o, true); const lw = o + 2; o = lw + cslw * 4;
    const ccpText = dv.getInt32(lw + 3 * 4, true);
    const cbRgFcLcb = dv.getUint16(o, true); const fc0 = o + 2;
    if (cbRgFcLcb < 34) throw bad("FIB thiếu fcClx");
    const fcClx = dv.getUint32(fc0 + 33 * 8, true), lcbClx = dv.getUint32(fc0 + 33 * 8 + 4, true);
    const tdv = new DataView(tbl.buffer, tbl.byteOffset, tbl.byteLength);
    let p = fcClx;
    const end = fcClx + lcbClx;
    while (p < end && tbl[p] === 0x01) p += 3 + tdv.getInt16(p + 1, true);     // bỏ Prc
    if (tbl[p] !== 0x02) throw bad("không thấy bảng piece (Pcdt)");
    const lcb = tdv.getUint32(p + 1, true), plc = p + 5;
    const n = (lcb - 4) / 12;
    if (!Number.isInteger(n) || n < 1) throw bad("bảng piece sai cỡ");
    let raw = "";
    for (let i = 0; i < n && raw.length < ccpText; i++) {
      const cp0 = tdv.getUint32(plc + i * 4, true), cp1 = tdv.getUint32(plc + (i + 1) * 4, true);
      const pcd = plc + (n + 1) * 4 + i * 8;
      const fcv = tdv.getUint32(pcd + 2, true);
      const compressed = !!(fcv & 0x40000000);
      const fc = fcv & 0x3FFFFFFF;
      const cch = Math.min(cp1 - cp0, ccpText - raw.length);
      if (compressed) {
        const s = fc / 2;
        for (let k = 0; k < cch; k++) { const b = wd[s + k]; raw += String.fromCharCode(b >= 0x80 && b <= 0x9F ? CP1252[b - 0x80] : b); }
      } else {
        for (let k = 0; k < cch; k++) raw += String.fromCharCode(dv.getUint16(fc + k * 2, true));
      }
    }
    raw = raw.slice(0, ccpText);
    // bỏ mã field: 0x13 mã 0x14 kết quả 0x15  -> giữ kết quả; 0x13 mã 0x15 (không có kết quả) -> bỏ hết
    let out = "", depth = 0, cells = 0;
    const codeStack = [];
    for (const ch of raw) {
      const c = ch.charCodeAt(0);
      if (c === 0x13) { codeStack.push(true); depth++; continue; }
      if (c === 0x14) { if (codeStack.length) codeStack[codeStack.length - 1] = false; continue; }
      if (c === 0x15) { if (codeStack.length) codeStack.pop(); depth = Math.max(0, depth - 1); continue; }
      if (codeStack.some((x) => x)) continue;
      if (c === 0x07) { cells++; out += "\r"; continue; }
      if (c === 0x0D || c === 0x0C) { out += "\r"; continue; }
      if (c === 0x0B) { out += "\n"; continue; }
      if (c === 0x1E) { out += "-"; continue; }
      if (c === 0x1F || c === 0x01 || c === 0x08 || c === 0x02 || c === 0x05) continue;
      out += ch;
    }
    const paragraphs = out.split("\r");
    if (paragraphs.length && paragraphs[paragraphs.length - 1] === "") paragraphs.pop();
    return { text: out, paragraphs, cells, encrypted: false, nFib };
  }

  TX.cfb_doc = { read_cfb, doc_text };
})(globalThis.TX);
