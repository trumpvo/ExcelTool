/* Bản JS của src/core/xlsx_safe.py — mở file Excel "bẩn" mà vẫn lấy được dữ liệu.
 *
 * Python: openpyxl ném ValueError/TypeError khi gặp phần TRANG TRÍ hỏng (dataValidations,
 * conditionalFormatting, extLst — vd errorStyle="ifnormation"). Cách xử lý: gỡ 3 loại phần đó khỏi XML của
 * từng sheet trong một BẢN SAO rồi đọc lại; không gỡ được gì thì giữ lỗi gốc.
 *
 * Bản JS:
 *   - ĐỌC (excel_reader.js) tự phân tích XML và bỏ qua hẳn các phần trang trí -> không cần bước này.
 *   - GHI theo template (ExcelJS.load) có thể vấp đúng loại lỗi đó -> load_exceljs_tolerant().
 * Không bao giờ sửa file gốc (chỉ làm trên bản sao trong bộ nhớ).
 */
(function (TX) {
  "use strict";

  // Thứ tự quan trọng: extLst chứa cả x14:dataValidations / x14:conditionalFormatting
  const _STRIP_TAGS = ["extLst", "dataValidations", "conditionalFormatting"];

  // xlsx_safe.py: _strip_xml  (regex trên bytes: \w, \b chỉ ASCII — JS không cờ u cũng vậy)
  function _strip_xml(data) {
    for (const tag of _STRIP_TAGS) {
      data = data.replace(new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*?/>`, "g"), "");
      data = data.replace(new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>[\\s\\S]*?</(?:\\w+:)?${tag}>`, "g"), "");
    }
    return data;
  }

  // xlsx_safe.py: sanitized_copy
  /** Bản sao (ArrayBuffer) đã gỡ phần trang trí; null nếu không có gì để gỡ hoặc không phải zip. */
  async function sanitized_copy(buf) {
    let zip;
    try { zip = await JSZip.loadAsync(buf); } catch (e) { return null; }
    let changed = false;
    for (const name of Object.keys(zip.files)) {
      const f = zip.files[name];
      if (f.dir || !(name.startsWith("xl/worksheets/") && name.endsWith(".xml"))) continue;
      // latin1 giữ nguyên từng byte (như regex trên bytes của Python) — không lo sai mã hoá
      const bin = await f.async("binarystring");
      const out = _strip_xml(bin);
      if (out !== bin) { changed = true; zip.file(name, out, { binary: true }); }
    }
    if (!changed) return null;
    return await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
  }

  // xlsx_safe.py: tolerant (dạng hàm, cho ExcelJS)
  /** Mở workbook ExcelJS; lỗi thì thử bản đã gỡ phần trang trí; vẫn lỗi thì ném LỖI GỐC. */
  async function load_exceljs_tolerant(buf) {
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(buf);
      return { wb, sanitized: false };
    } catch (first) {
      const clean = await sanitized_copy(buf);
      if (clean === null) throw first;
      try {
        const wb2 = new ExcelJS.Workbook();
        await wb2.xlsx.load(clean);
        return { wb: wb2, sanitized: true };
      } catch (e) {
        throw first;                              // lỗi gốc mới là chẩn đoán đúng
      }
    }
  }

  TX.xlsx_safe = { _STRIP_TAGS, _strip_xml, sanitized_copy, load_exceljs_tolerant };
})(globalThis.TX);
