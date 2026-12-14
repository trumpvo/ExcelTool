/* Tab PDF — phần xử lý (không có DOM): mở PDF bằng PDF.js, lấy lớp chữ từng trang, chuyển mã font
 * tiếng Việt cũ TCVN3 (.VnTime…) sang Unicode, tìm kiếm (có/không dấu) và ánh xạ chỗ khớp về vị trí trên trang.
 *
 *   const doc = await TX.pdf.open(fileOrArrayBuffer, name, (done, total) => …)
 *     -> { name, numPages, pdf, pages: [{ index, text, items, lines }], tcvn3Fonts, scanned, emptyPages }
 *   TX.pdf.search(doc, query, { noAccent }) -> [{ page, start, end, line, snippet: {before, hit, after} }]
 *   TX.pdf.matchRects(page, start, end) -> [{ item, a, b }]   (đoạn trong từng item, để tô trên trang)
 *
 * Chạy offline: PDF.js đóng gói lại ở vendor/pdfjs.min.js; worker nhúng dạng chuỗi (vendor/pdfjs.worker.min.js).
 */
(function (TX) {
  "use strict";

  // ---------------------------------------------------------------- TCVN3 (ABC) -> Unicode
  // Bảng mã TCVN 5712:1993 (VN3): mỗi ký tự 8-bit hiện thành 1 chữ tiếng Việt có dấu.
  // Font chữ hoa (.VnTimeH) dùng CÙNG mã cho chữ hoa -> sau chuyển mã là chữ thường (tìm kiếm không phân biệt hoa/thường).
  const TCVN3 = {
    "µ": "à", "¸": "á", "¶": "ả", "·": "ã", "¹": "ạ",
    "¨": "ă", "»": "ằ", "¾": "ắ", "¼": "ẳ", "½": "ẵ", "Æ": "ặ",
    "©": "â", "Ç": "ầ", "Ê": "ấ", "È": "ẩ", "É": "ẫ", "Ë": "ậ",
    "®": "đ",
    "Ì": "è", "Ð": "é", "Î": "ẻ", "Ï": "ẽ", "Ñ": "ẹ",
    "ª": "ê", "Ò": "ề", "Õ": "ế", "Ó": "ể", "Ô": "ễ", "Ö": "ệ",
    "×": "ì", "Ý": "í", "Ø": "ỉ", "Ü": "ĩ", "Þ": "ị",
    "ß": "ò", "ã": "ó", "á": "ỏ", "â": "õ", "ä": "ọ",
    "«": "ô", "å": "ồ", "è": "ố", "æ": "ổ", "ç": "ỗ", "é": "ộ",
    "¬": "ơ", "ê": "ờ", "í": "ớ", "ë": "ở", "ì": "ỡ", "î": "ợ",
    "ï": "ù", "ó": "ú", "ñ": "ủ", "ò": "ũ", "ô": "ụ",
    "­": "ư", "õ": "ừ", "ø": "ứ", "ö": "ử", "÷": "ữ", "ù": "ự",
    "ú": "ỳ", "ý": "ý", "û": "ỷ", "ü": "ỹ", "þ": "ỵ",
    "¡": "Ă", "¢": "Â", "§": "Đ", "£": "Ê", "¤": "Ô", "¥": "Ơ", "¦": "Ư",
    // PDF.js đổi 2 mã khi đọc chữ (đã thử đủ 0xA1–0xFE với font WinAnsi): 0xB5 -> "μ" (U+03BC), 0xAD -> "-"
    "μ": "à",
  };
  // Ký tự chỉ gặp trong TCVN3 (KHÔNG phải chữ tiếng Việt Unicode hợp lệ) — dùng để nhận ra font TCVN3
  const TCVN3_SIGN = new Set(Array.from("µμ¸¶·¹¨»¾¼½Æ©ÇË®ÐÎÏÑªÖ×ØÜÞßä«åæç¬ëîïñö÷øûüþ­¡¢£¤¥¦§"));
  // Ít nhất một trong các ký tự rất đặc trưng của TCVN3 (để không nhầm văn bản Đức/Pháp có ä ö ü ß…)
  const TCVN3_CORE = new Set(Array.from("µμ¸¶¹­ª«¬®"));
  const VIET_UNI = /[ĂăĐđƠơƯưẠ-ỹ]/u;

  function tcvn3_to_unicode(s) {
    // mã 0xAD (ư) bị PDF.js đọc thành "-": trong font TCVN3, "-" LIỀN chữ cái (trái hoặc phải) là "ư"
    // ("l-îng" -> "lượng", "-u tiªn" -> "ưu tiên", "nh- danh" -> "như danh");
    // gạch nối thật thường kèm dấu cách hoặc nằm giữa số ("2020-2021", " - ") -> giữ nguyên
    s = s.replace(/(?<=[\p{L}­])-|-(?=[\p{L}­])/gu, "­");
    let out = "";
    for (const ch of s) out += Object.prototype.hasOwnProperty.call(TCVN3, ch) ? TCVN3[ch] : ch;
    return out;
  }
  /** Chuỗi (gộp chữ của một font) có phải mã TCVN3 không. */
  function looks_tcvn3(text) {
    let sign = 0, core = 0, viet = 0;
    for (const ch of text) {
      if (TCVN3_SIGN.has(ch)) sign++;
      if (TCVN3_CORE.has(ch)) core++;
      if (VIET_UNI.test(ch)) viet++;
    }
    return sign >= 3 && core >= 1 && viet * 10 <= sign;
  }

  // ---------------------------------------------------------------- chuẩn hoá để tìm
  const SPACE = /\s/u;
  /** Một ký tự -> dạng so khớp: chữ thường NFC; không dấu thì bỏ dấu, đ -> d. */
  function fold(ch, noAccent) {
    let c = ch.normalize("NFC").toLowerCase();
    if (noAccent) c = c.normalize("NFD").replace(/\p{Mn}/gu, "").replace(/đ/g, "d");
    return c;
  }
  function fold_query(q, noAccent) {
    let out = "";
    for (const ch of q.normalize("NFC")) {
      if (SPACE.test(ch)) { if (out && !out.endsWith(" ")) out += " "; continue; }
      out += fold(ch, noAccent);
    }
    return out.trim();
  }
  /** Chữ của trang -> chuỗi so khớp + vị trí gốc của từng ký tự (gộp khoảng trắng / xuống dòng thành 1 dấu cách). */
  function build_index(page, noAccent) {
    const key = noAccent ? "_idxNA" : "_idx";
    if (page[key]) return page[key];
    let norm = "";
    const orig = [];
    const t = page.text;
    for (let i = 0; i < t.length;) {
      const cp = t.codePointAt(i);
      const ch = String.fromCodePoint(cp);
      const n = cp > 0xffff ? 2 : 1;
      if (SPACE.test(ch)) {
        if (norm && !norm.endsWith(" ")) { norm += " "; orig.push(i); }
      } else {
        const f = fold(ch, noAccent);
        for (let k = 0; k < f.length; k++) { norm += f[k]; orig.push(i); }
      }
      i += n;
    }
    return (page[key] = { norm, orig });
  }

  // ---------------------------------------------------------------- mở PDF
  let workerReady = false;
  function ensure_worker() {
    if (workerReady) return;
    const lib = globalThis.pdfjsLib;
    if (!lib) throw new Error("Thiếu thư viện PDF.js trong bản dựng.");
    const src = globalThis.TX_PDF_WORKER_SRC;
    let ok = false;
    if (src && typeof Worker !== "undefined" && typeof Blob !== "undefined" && typeof URL !== "undefined") {
      try {
        // file:// không cho nạp worker từ file riêng -> tạo worker từ Blob của mã nhúng sẵn
        const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
        lib.GlobalWorkerOptions.workerPort = new Worker(url);
        ok = true;
      } catch (_e) { ok = false; }
    }
    if (!ok && src && !globalThis.pdfjsWorker) {
      (0, eval)(src);            // dự phòng: chạy worker ngay trên luồng chính (chậm hơn nhưng vẫn đúng)
    }
    workerReady = true;
  }

  async function _bytes(file) {
    if (file instanceof ArrayBuffer) return new Uint8Array(file.slice(0));
    if (ArrayBuffer.isView(file)) return new Uint8Array(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
    if (file && typeof file.arrayBuffer === "function") return new Uint8Array(await file.arrayBuffer());
    throw new Error("Không đọc được file PDF.");
  }

  const SAME_LINE = (a, b) => Math.abs(a.transform[5] - b.transform[5]) <= Math.max(2, 0.5 * Math.abs(a.transform[3] || a.height || 0));

  /** Mở PDF, đọc chữ mọi trang. onProgress(done, total) trả false để dừng. */
  async function open(file, name, onProgress) {
    ensure_worker();
    const data = await _bytes(file);
    let pdf;
    try {
      pdf = await globalThis.pdfjsLib.getDocument({ data, isEvalSupported: false, disableFontFace: false }).promise;
    } catch (e) {
      const msg = String(e && e.message || e);
      if (/password/i.test(msg)) throw new Error("PDF có mật khẩu — hãy mở khoá trước rồi chọn lại.");
      throw new Error("Không mở được file PDF: " + msg);
    }
    const n = pdf.numPages;
    const raw = [];
    const fontStyles = {};        // kiểu font theo fontName (lớp chữ chọn/copy được cần — TextLayer của PDF.js)
    for (let i = 1; i <= n; i++) {
      const page = await pdf.getPage(i);
      const tc = await page.getTextContent();
      const styles = tc.styles || {};
      Object.assign(fontStyles, styles);
      raw.push(tc.items.filter((it) => typeof it.str === "string")
        .map((it) => Object.assign(it, { fontFamily: (styles[it.fontName] || {}).fontFamily || "sans-serif" })));
      if (onProgress && onProgress(i, n) === false) break;
    }
    // font nào là TCVN3: gộp chữ theo font trên cả tài liệu rồi mới quyết (1 dòng ngắn dễ nhận nhầm)
    const byFont = new Map();
    for (const items of raw) for (const it of items) byFont.set(it.fontName, (byFont.get(it.fontName) || "") + it.str);
    const tcvn3Fonts = new Set([...byFont].filter(([, t]) => looks_tcvn3(t)).map(([f]) => f));

    const pages = raw.map((items, pi) => {
      const its = items.map((it) => ({
        str: tcvn3Fonts.has(it.fontName) ? tcvn3_to_unicode(it.str) : it.str,
        transform: it.transform, width: it.width, height: it.height, hasEOL: !!it.hasEOL, fontName: it.fontName,
        fontFamily: it.fontFamily, dir: it.dir || "ltr",
        start: 0, end: 0,
      }));
      // ghép thành chữ của trang: xuống dòng khi PDF.js báo hết dòng hoặc toạ độ y đổi
      let text = "";
      const lines = [];
      let cur = null;
      its.forEach((it, k) => {
        const prev = k ? its[k - 1] : null;
        const newLine = !prev || prev.hasEOL || !SAME_LINE(prev, it);
        if (newLine) {
          if (text) text += "\n";
          cur = { start: text.length, end: text.length };
          lines.push(cur);
        } else if (prev && it.str && !/\s$/u.test(prev.str) && !/^\s/u.test(it.str)) {
          // 2 mảnh cùng dòng cách nhau xa -> chèn dấu cách
          const gap = it.transform[4] - (prev.transform[4] + prev.width);
          if (gap > 0.15 * Math.abs(it.transform[3] || it.height || 10)) text += " ";
        }
        it.start = text.length;
        text += it.str;
        it.end = text.length;
        cur.end = text.length;
      });
      return { index: pi + 1, text, items: its, lines };
    });
    const chars = pages.reduce((a, p) => a + p.text.replace(/\s/gu, "").length, 0);
    const emptyPages = pages.filter((p) => !p.text.trim()).map((p) => p.index);
    return {
      name: name || "", numPages: n, pdf, pages, fontStyles, tcvn3Fonts: tcvn3Fonts.size,
      scanned: chars < 10 * n, emptyPages,
    };
  }

  // ---------------------------------------------------------------- tìm
  function search(doc, query, opts = {}) {
    const noAccent = !!opts.noAccent;
    const q = fold_query(query || "", noAccent);
    const out = [];
    if (!q || !doc) return out;
    for (const page of doc.pages) {
      const { norm, orig } = build_index(page, noAccent);
      let from = 0;
      for (;;) {
        const k = norm.indexOf(q, from);
        if (k < 0) break;
        const start = orig[k], end = orig[k + q.length - 1] + 1;
        const li = page.lines.findIndex((l) => start >= l.start && start <= l.end);
        const line = li >= 0 ? page.lines[li] : { start, end };
        const lineText = page.text.slice(line.start, line.end);
        const a = start - line.start, b = Math.min(end, line.end) - line.start;
        out.push({ page: page.index, start, end, line: li,
          snippet: { before: lineText.slice(Math.max(0, a - 50), a), hit: lineText.slice(a, b), after: lineText.slice(b, b + 60) } });
        from = k + Math.max(1, q.length);
      }
    }
    return out;
  }

  /** Chỗ khớp [start, end) của trang -> các đoạn trong từng item (để tô trên trang). */
  function match_rects(page, start, end) {
    const out = [];
    for (const it of page.items) {
      const a = Math.max(start, it.start), b = Math.min(end, it.end);
      if (a < b) out.push({ item: it, a: a - it.start, b: b - it.start });
    }
    return out;
  }

  // ---------------------------------------------------------------- chụp trang 1 (tab Điền mẫu, spec §6.2, T048)
  /** Mở PDF chỉ để render (không đọc chữ) -> { name, numPages, pdf }. */
  async function open_light(file, name) {
    ensure_worker();
    const data = await _bytes(file);
    try {
      const pdf = await globalThis.pdfjsLib.getDocument({ data, isEvalSupported: false }).promise;
      return { name: name || "", numPages: pdf.numPages, pdf };
    } catch (e) {
      const msg = String(e && e.message || e);
      throw new Error(/password/i.test(msg) ? "PDF có mật khẩu — hãy mở khoá trước rồi chọn lại." : "Không mở được file PDF: " + msg);
    }
  }
  function _canvas(w, h) {
    if (typeof document !== "undefined") { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; }
    if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
    throw new Error("Không có canvas để chụp trang PDF.");
  }
  async function _jpegBase64(canvas, quality) {
    let blob;
    if (canvas.convertToBlob) blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
    else blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("Không tạo được ảnh JPEG."))), "image/jpeg", quality));
    const u8 = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return { base64: btoa(bin), bytes: u8.length };
  }
  /** Ảnh trang (xám) đã render, giữ trong doc để kéo khung cắt nhiều lần không render lại. */
  async function _page1Gray(doc, dpi) {
    const k = "_p1gray_" + dpi;
    if (doc[k]) return doc[k];
    const page = await doc.pdf.getPage(1);
    const vp = page.getViewport({ scale: dpi / 72 });
    const w = Math.ceil(vp.width), h = Math.ceil(vp.height);
    const cv = _canvas(w, h);
    const ctx = cv.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const gray = TX.fill_capture.toGray(ctx.getImageData(0, 0, w, h).data, w, h);
    doc[k] = { gray, w, h };
    return doc[k];
  }
  /**
   * capture_page1(doc, { region, dpi=200, width=900, quality=0.8, raw=false })
   *   -> { mime, base64, bytes, w, h, region (tỉ lệ sau chỉnh), page:{w,h}, empty, tokens }
   * region = profile.region {y0, y1, x0, x1}; raw=true: không chỉnh mép / cắt sát (khi user tự kéo khung).
   */
  async function capture_page1(doc, opts = {}) {
    const C = TX.fill_capture;
    const dpi = opts.dpi || 200, quality = opts.quality || 0.8;
    const { gray, w, h } = await _page1Gray(doc, dpi);
    const p = opts.raw
      ? (() => { const R = opts.region, x = Math.round(R.x0 * w), y = Math.round(R.y0 * h), cw = Math.round(R.x1 * w) - x, ch = Math.round(R.y1 * h) - y;
        const outW = opts.width || 900; return { x, y, w: cw, h: ch, outW, outH: Math.max(1, Math.round(ch * outW / cw)), empty: false, region: { ...R } }; })()
      : C.plan(gray, w, h, opts.region || {}, { width: opts.width || 900 });
    const small = C.resample(gray, w, p, p.outW, p.outH);
    const cv = _canvas(p.outW, p.outH);
    const ctx = cv.getContext("2d");
    const img = ctx.createImageData(p.outW, p.outH);
    for (let i = 0, j = 0; i < small.length; i++, j += 4) { img.data[j] = img.data[j + 1] = img.data[j + 2] = small[i]; img.data[j + 3] = 255; }
    ctx.putImageData(img, 0, 0);
    const jp = await _jpegBase64(cv, quality);
    return { mime: "image/jpeg", base64: jp.base64, bytes: jp.bytes, w: p.outW, h: p.outH, region: p.region,
      page: { w, h }, empty: p.empty, tokens: C.tokens(p.outW, p.outH) };
  }

  TX.pdf = { open, search, match_rects, tcvn3_to_unicode, looks_tcvn3, fold_query, ensure_worker, capture_page1, open_light };
})(globalThis.TX);
