/* Bản JS của src/core/exporter.py — xuất kết quả ra Excel (ExcelJS).
 *
 * Trả về ArrayBuffer (.xlsx); việc LƯU (hộp thoại / tải về) do TX.app lo.
 *
 * Khác Python (có chủ đích, chỉ phần trình bày — dữ liệu ô giống hệt):
 *   - Chèn dòng: openpyxl insert_rows chỉ dời GIÁ TRỊ/STYLE ô; vùng gộp ô (merge), chiều cao dòng phía dưới
 *     KHÔNG dời theo (lỗi Python, xem web/NOTES/app.md). Bản JS dời cả merge + chiều cao như Excel làm.
 *   - Excel Table: Python chỉ đổi `ref`, để nguyên autoFilter ref cũ. Bản JS đổi cả hai cho khớp nhau.
 *     ExcelJS ghi lại bảng thiếu thuộc tính (sọc dòng, nút lọc…) -> sau khi ghi, thay XML bảng bằng XML GỐC
 *     của template, chỉ sửa ref.
 */
(function (TX) {
  "use strict";
  const { py } = TX;

  // exporter.py: DEFAULT_COLUMNS
  const DEFAULT_COLUMNS = [
    ["source_row", "Dòng"],
    ["raw_ingredient", "Hoạt chất (file)"],
    ["raw_strength", "Nồng độ-Hàm lượng (file)"],
    ["tier", "Tier"],
    ["parsed", "Sau bóc tách"],
    ["status", "Kết quả"],
    ["score", "Điểm"],
    ["decided_by", "Quyết bởi"],
    ["matched_code", "ProductCode"],
    ["matched_name", "ProductName"],
    ["matched_ingredient", "ActiveIngredient (master)"],
    ["matched_strength", "Strength (master)"],
    ["candidates", "Các ứng viên (chọn đúng sản phẩm khi xác nhận)"],
    ["warnings", "Cảnh báo"],
    ["review", "Người duyệt"],
    ["final", "Kết quả cuối"],
  ];

  class ExportError extends Error {
    constructor(msg) { super(msg); this.name = "ExportError"; }
  }

  const plen = (s) => Array.from(s).length;
  const _get = (row, k) => (Object.prototype.hasOwnProperty.call(row, k) ? row[k] : "");
  // openpyxl không ghi ô có giá trị "" (đọc lại là None) -> ExcelJS: để trống (null), không ghi chuỗi rỗng
  const _cellv = (v) => (v === null || v === undefined || v === "" ? null : v);

  async function _to_arraybuffer(out) {
    if (out instanceof ArrayBuffer) return out;
    const u8 = out instanceof Uint8Array ? out : new Uint8Array(out);
    return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
  }

  // exporter.py: export_plain
  /** Xuất không cần template — bảng phẳng, có tiêu đề. -> Promise<ArrayBuffer> */
  async function export_plain(results, columns = null) {
    const cols = columns || DEFAULT_COLUMNS;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("KetQua", {
      views: [{ state: "frozen", xSplit: 0, ySplit: 1, topLeftCell: "A2", activeCell: "A2" }],
    });
    ws.addRow(cols.map(([, label]) => label));
    const hdr = ws.getRow(1);
    for (let c = 1; c <= cols.length; c++) hdr.getCell(c).font = { name: "Calibri", size: 11, bold: true };
    for (const r of results) {
      const row = r.to_row();
      ws.addRow(cols.map(([k]) => _cellv(_get(row, k))));
    }
    cols.forEach(([, label], i) => { ws.getColumn(i + 1).width = Math.max(10, Math.min(46, plen(label) + 6)); });
    return _to_arraybuffer(await wb.xlsx.writeBuffer());
  }

  /** str(cell.value) cho giá trị ô ExcelJS (đủ cho dòng tiêu đề). */
  function _cell_str(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "string") return v;
    if (typeof v === "number") return Number.isInteger(v) ? String(v) : TX.excel_reader.py_float_repr(v);
    if (typeof v === "boolean") return v ? "True" : "False";
    if (v instanceof Date) return v.toISOString();
    if (v.richText) return v.richText.map((t) => t.text).join("");
    if (v.formula !== undefined || v.sharedFormula !== undefined) return "=" + (v.formula || "");
    if (v.text !== undefined) return String(v.text);
    if (v.error) return v.error;
    return String(v);
  }
  const _truthy = (v) => !(v === null || v === undefined || v === "" || v === 0 || v === false);

  function _addr_parts(a) {
    const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(a);
    return m ? { col: m[1].toUpperCase(), row: parseInt(m[2], 10) } : null;
  }

  /** Mở template + dò cột (phần đầu của export_with_template). -> { wb, ws, sanitized, field_by_column, col_map, maxCol } */
  async function _open_template(templateBuf, opts = {}) {
    const sheet = opts.sheet || null;
    const header_row = opts.header_row || 1;
    let field_by_column = opts.field_by_column || null;
    if (!templateBuf) throw new ExportError("Không thấy template.");
    const R = TX.excel_reader;

    const { wb, sanitized } = await TX.xlsx_safe.load_exceljs_tolerant(templateBuf).catch((e) => {
      throw new ExportError("Không mở được file template: " + (e && e.message ? e.message : e));
    });
    let ws;
    if (sheet) {
      ws = wb.getWorksheet(sheet);
      if (!ws) throw new ExportError(`Template không có sheet '${sheet}'.`);
    } else {
      const active = (wb.views && wb.views[0] && wb.views[0].activeTab) || 0;
      ws = wb.worksheets[active] || wb.worksheets[0];
      if (!ws) throw new ExportError("Template không có sheet nào.");
    }
    const maxCol = Math.max(ws.columnCount || 0, 1);

    // --- xác định cột nào ghi trường nào ------------------------
    if (!field_by_column) {
      const label_to_field = new Map(DEFAULT_COLUMNS.map(([key, label]) => [py.strip(label).toLowerCase(), key]));
      field_by_column = {};
      for (let c = 1; c <= maxCol; c++) {
        const v = ws.getRow(header_row).getCell(c).value;
        const k = py.strip(_cell_str(v)).toLowerCase();
        if (_truthy(v) && label_to_field.has(k)) field_by_column[R.get_column_letter(c)] = label_to_field.get(k);
      }
      if (!Object.keys(field_by_column).length) {
        // Python: "... Truyền field_by_column để chỉ định thủ công." (dành cho lập trình viên) -> câu cho người dùng
        throw new ExportError(
          `Không dò được cột nào ở dòng tiêu đề ${header_row} của template. ` +
          "Dòng đó phải có tiêu đề giống file xuất thường (vd: Dòng, Kết quả, ProductCode, Kết quả cuối…).");
      }
    }
    const col_map = Object.entries(field_by_column).map(([c, f]) => [R.column_index_from_string(c), f]);
    return { wb, ws, sanitized, field_by_column, col_map, maxCol, header_row };
  }

  /** Kiểm template trước (để báo lỗi trước khi hỏi nơi lưu). -> { sheet, columns: {"A": "source_row", …} } */
  async function check_template(templateBuf, opts = {}) {
    const t = await _open_template(templateBuf, opts);
    return { sheet: t.ws.name, columns: Object.assign({}, t.field_by_column) };
  }

  // exporter.py: export_with_template
  /** Ghi vào template: chèn dòng ngay dưới dòng mẫu, copy style từ dòng mẫu. -> Promise<ArrayBuffer>
   *  opts: { sheet=null, header_row=1, field_by_column=null ({"A": "source_row", ...}) } */
  async function export_with_template(results, templateBuf, opts = {}) {
    const { wb, ws, sanitized, col_map, maxCol, header_row } = await _open_template(templateBuf, opts);

    const model_row = header_row + 1;
    const n = results.length;
    if (n > 1) {
      const add = n - 1, at = model_row + 1;
      // vùng gộp ô: gỡ trước khi chèn, gộp lại ở vị trí mới (ExcelJS spliceRows không dời merge)
      const merges = (ws.model.merges || []).slice();
      for (const m of merges) { try { ws.unMergeCells(m); } catch (e) { /* bỏ qua */ } }
      for (let left = add; left > 0; left -= 5000) {          // từng khúc: tránh quá số đối số của hàm
        ws.spliceRows(at, 0, ...Array.from({ length: Math.min(left, 5000) }, () => []));
      }
      const src = ws.getRow(model_row);
      const srcMax = Math.max(maxCol, ws.columnCount || 0);
      for (let off = 1; off < n; off++) {
        const dst = ws.getRow(model_row + off);
        for (let c = 1; c <= srcMax; c++) {
          const s = src.getCell(c);
          if (s.style && Object.keys(s.style).length) dst.getCell(c).style = structuredClone(s.style);
        }
        if (src.height !== undefined) dst.height = src.height;
      }
      for (const m of merges) {
        const [a, b] = m.split(":");
        const pa = _addr_parts(a), pb = _addr_parts(b || a);
        if (!pa || !pb) continue;
        const r1 = pa.row >= at ? pa.row + add : pa.row;
        const r2 = pb.row >= at ? pb.row + add : pb.row;
        try { ws.mergeCells(`${pa.col}${r1}:${pb.col}${r2}`); } catch (e) { /* bỏ qua */ }
      }
    }

    results.forEach((r, i) => {
      const data = r.to_row();
      const row = ws.getRow(model_row + i);
      for (const [ci, field] of col_map) row.getCell(ci).value = _cellv(_get(data, field));
    });

    // --- cập nhật ref của Excel Table nếu có --------------------
    const newRefs = new Map();
    for (const t of Object.values(ws.tables || {})) {
      const model = t.table || t.model || {};
      const ref = model.tableRef || model.ref;
      if (!ref || !ref.includes(":")) continue;
      const [start, end] = ref.split(":");
      const end_col = Array.from(end).filter((ch) => /[A-Za-z]/.test(ch)).join("");
      const nref = `${start}:${end_col}${model_row + Math.max(n, 1) - 1}`;
      model.tableRef = nref;
      if (model.autoFilterRef) model.autoFilterRef = nref;
      newRefs.set(model.name, nref);
    }

    let out = await wb.xlsx.writeBuffer();
    if (newRefs.size) out = await _restore_tables(templateBuf, out, newRefs, sanitized);
    return _to_arraybuffer(out);
  }

  /** Thay XML bảng do ExcelJS ghi lại bằng XML gốc của template (chỉ sửa ref + autoFilter ref). */
  async function _restore_tables(templateBuf, outBuf, newRefs, _sanitized) {
    try {
      const zin = await JSZip.loadAsync(templateBuf);
      const orig = new Map();
      for (const name of Object.keys(zin.files)) {
        if (!/^xl\/tables\/[^/]+\.xml$/.test(name)) continue;
        const xml = await zin.file(name).async("string");
        const m = /<(?:\w+:)?table\b[^>]*?\sname="([^"]*)"/.exec(xml);
        if (m) orig.set(m[1], xml);
      }
      const zout = await JSZip.loadAsync(outBuf);
      let changed = false;
      for (const name of Object.keys(zout.files)) {
        if (!/^xl\/tables\/[^/]+\.xml$/.test(name)) continue;
        const xml = await zout.file(name).async("string");
        const m = /<(?:\w+:)?table\b[^>]*?\sname="([^"]*)"/.exec(xml);
        if (!m || !orig.has(m[1]) || !newRefs.has(m[1])) continue;
        const nref = newRefs.get(m[1]);
        let fixed = orig.get(m[1]).replace(/(<(?:\w+:)?table\b[^>]*?\sref=")[^"]*(")/, `$1${nref}$2`);
        fixed = fixed.replace(/(<(?:\w+:)?autoFilter\b[^>]*?\sref=")[^"]*(")/, `$1${nref}$2`);
        zout.file(name, fixed);
        changed = true;
      }
      if (!changed) return outBuf;
      return await zout.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
    } catch (e) {
      return outBuf;                     // không khôi phục được thì giữ bản ExcelJS (vẫn mở được)
    }
  }

  // exporter.py: default_out_name
  function default_out_name(src, suffix = "ketqua", now = new Date()) {
    let base = String(src || "").split(/[\\/]/).pop();
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const p = (x) => String(x).padStart(2, "0");
    const ts = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}_` +
      `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
    return `${stem}_${suffix}_${ts}.xlsx`;
  }

  // ---------------------------------------------------------------- xuất theo MẪU CỐ ĐỊNH
  // Người dùng chốt 2026-11-24: mẫu web/data/export_template.xlsx, CHỈ các dòng Khớp, cột A..E:
  //   HOẠT CHẤT | NỒNG ĐỘ HÀM LƯỢNG | STT TRONG HỒ SƠ MỜI THẦU | PRODUCT CODE | PRODUCT NAME
  // Dòng 1 = tiêu đề (giữ nguyên), dòng 2 = dòng mẫu định dạng; dữ liệu ghi từ dòng 2,
  // các dòng trống có sẵn của mẫu bên dưới được bỏ để file không thừa dòng kẻ khung.
  const MATCH_TEMPLATE_COLS = 5;
  const _clone = (o) => (o === undefined || o === null ? {} : JSON.parse(JSON.stringify(o)));
  /** rows = [[A, B, C, D, E], ...] -> ArrayBuffer .xlsx */
  async function export_match_template(rows, templateBuf) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(templateBuf);
    const ws = wb.worksheets[0];
    if (!ws) throw new ExportError("File mẫu xuất không có sheet nào.");
    const model = ws.getRow(2);
    const styles = [];
    for (let c = 1; c <= MATCH_TEMPLATE_COLS; c++) styles.push(_clone(model.getCell(c).style));
    const height = model.height;
    // Bỏ các dòng trống có sẵn của mẫu (chỉ có kẻ khung). ws.spliceRows KHÔNG xoá được dòng chỉ có định dạng
    // (ExcelJS 4.4 vẫn ghi đủ 25 dòng) -> cắt mảng dòng nội bộ; test app_export_template kiểm số dòng file ra.
    if (!Array.isArray(ws._rows)) throw new ExportError("Phiên bản ExcelJS không như mong đợi (thiếu _rows).");
    ws._rows.length = 1;
    rows.forEach((vals, i) => {
      const row = ws.getRow(2 + i);
      let multi = false;
      for (let c = 0; c < MATCH_TEMPLATE_COLS; c++) {
        const cell = row.getCell(c + 1);
        cell.value = _cellv(vals[c]);
        cell.style = _clone(styles[c]);
        if (typeof vals[c] === "string" && vals[c].includes("\n")) {
          // nhiều sản phẩm trong 1 ô: bật xuống dòng; Excel tự tăng chiều cao dòng
          cell.alignment = Object.assign({}, cell.alignment || {}, { wrapText: true, vertical: "top" });
          multi = true;
        }
      }
      if (height && !multi) row.height = height;
    });
    return _to_arraybuffer(await wb.xlsx.writeBuffer());
  }

  TX.exporter = { DEFAULT_COLUMNS, ExportError, export_plain, check_template, export_with_template, default_out_name, _cell_str,
    export_match_template };
})(globalThis.TX);
