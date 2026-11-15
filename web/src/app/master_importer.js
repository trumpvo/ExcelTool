/* Bản JS của src/master_importer.py (phần đọc file: read_master).
 * Phần ghi DB (import_master) nằm ở tầng app/store: TX.app.importMaster.
 *
 * Nguyên tắc (giữ nguyên Python):
 *   - Chỉ chuẩn hoá KHOẢNG TRẮNG. Không sửa nội dung, không đoán kiểu.
 *   - Không im lặng bỏ dòng: dòng bị loại đều có trong rejects.
 *   - Ô công thức chưa có giá trị cache -> DỪNG (ném lỗi), không coi là ô rỗng.
 */
(function (TX) {
  "use strict";
  const { py } = TX;

  // src/config.py
  const MASTER_SHEET = "Products";
  const MASTER_START_ROW = 4;
  const MASTER_COLUMN_MAP = { ProductCode: "C", ProductName: "D", ActiveIngredient: "K", Strength: "L" };
  const MASTER_REQUIRED = ["ProductCode", "ProductName"];

  // master_importer.py: _INVISIBLE — CHỈ 3 ký tự (khác normalize._INVISIBLE: không có U+200D)
  const _RE_INVISIBLE = /[​‌﻿]/g;
  const _RE_WS = new RegExp(`[${py.WS}]+`, "gu");
  const _ERROR_CELLS = new Set(["#N/A", "#REF!", "#VALUE!", "#DIV/0!", "#NAME?", "#NULL!", "#NUM!"]);

  // master_importer.py: clean
  /** Chuẩn hoá khoảng trắng. Trả null nếu rỗng. v = giá trị ô (kiểu excel_reader). */
  function clean(value) {
    const R = TX.excel_reader;
    if (value === null || value === undefined) return null;
    let s = R.pystr(R.int_if_integral(value));
    s = s.replace(/\xa0/g, " ").replace(_RE_INVISIBLE, "");
    s = py.strip(s.replace(_RE_WS, " "));
    return s || null;
  }

  /** json.dumps(dict, ensure_ascii=False) của Python cho dict phẳng {str: str|None}. */
  function _json_dumps_flat(obj) {
    return "{" + Object.entries(obj).map(([k, v]) =>
      JSON.stringify(k) + ": " + (v === null ? "null" : JSON.stringify(v))).join(", ") + "}";
  }

  // master_importer.py: _assert_no_uncached_formula
  function _assert_no_uncached_formula(wb, sheet, col_idx, start_row) {
    const R = TX.excel_reader;
    const bad = [];
    for (const row of R.sheet_rows(wb, sheet, { min_row: start_row })) {
      for (const [field, ci] of col_idx) {
        if (ci - 1 >= row.length) continue;
        const c = row[ci - 1];
        if (c.f && c.v === null) {
          bad.push(`${R.get_column_letter(c.column)}${c.row} (${field})`);
          if (bad.length >= 10) {
            throw new Error("File có ô công thức CHƯA CÓ giá trị cache: " + bad.join(", ") +
              " ... — mở file bằng Excel và Save lại, hoặc export ra values, rồi nạp lại.");
          }
        }
      }
    }
    if (bad.length) throw new Error("File có ô công thức CHƯA CÓ giá trị cache: " + bad.join(", "));
  }

  // master_importer.py: read_master
  /** Đọc file -> [rows hợp lệ, rows bị loại, thống kê]. Không đụng dữ liệu đã lưu. */
  function read_master(wb, sheet = MASTER_SHEET, start_row = MASTER_START_ROW, column_map = null) {
    const R = TX.excel_reader;
    column_map = column_map || MASTER_COLUMN_MAP;
    const col_idx = Object.entries(column_map).map(([f, c]) => [f, R.column_index_from_string(c)]);
    if (!wb.sheets.includes(sheet)) {
      // Python: openpyxl ném KeyError ở _assert_no_uncached_formula trước câu báo này; JS báo thẳng tiếng Việt.
      throw new Error(`Không có sheet ${R.py_repr_str(String(sheet))}. Sheet hiện có: ${R.py_repr_list(wb.sheets)}`);
    }
    _assert_no_uncached_formula(wb, sheet, col_idx, start_row);

    const rows = [], rejects = [];
    const seen = new Map();
    const stats = { cells_whitespace_fixed: 0, error_cells: 0, rows_scanned: 0 };
    let r_i = start_row;
    for (const row of R.sheet_rows(wb, sheet, { min_row: start_row })) {
      stats.rows_scanned += 1;
      const raw = {};
      for (const [f, ci] of col_idx) raw[f] = ci - 1 < row.length ? row[ci - 1].v : null;
      const rec = {};
      for (const [f, v] of Object.entries(raw)) {
        let c = clean(v);
        if (c !== null && _ERROR_CELLS.has(c)) { stats.error_cells += 1; c = null; }
        if (typeof v === "string" && c !== null && c !== v) stats.cells_whitespace_fixed += 1;
        rec[f] = c;
      }
      const rawJson = _json_dumps_flat(Object.fromEntries(Object.entries(raw).map(
        ([k, v]) => [k, v !== null ? R.pystr(v) : null])));

      if (Object.values(rec).every((v) => v === null)) { r_i++; continue; }

      const missing = MASTER_REQUIRED.filter((f) => !rec[f]);
      if (missing.length) {
        rejects.push({ SourceRow: r_i, Reason: "MISSING_" + missing.join("_").toUpperCase(), RawValues: rawJson });
        r_i++; continue;
      }
      const code = rec.ProductCode;
      if (seen.has(code)) {
        rejects.push({ SourceRow: r_i, Reason: `DUPLICATE_CODE (trùng row ${seen.get(code)})`, RawValues: rawJson });
        r_i++; continue;
      }
      seen.set(code, r_i);
      rec.SourceRow = r_i;
      rows.push(rec);
      r_i++;
    }
    return [rows, rejects, stats];
  }

  TX.master_importer = {
    MASTER_SHEET, MASTER_START_ROW, MASTER_COLUMN_MAP, MASTER_REQUIRED,
    clean, read_master, _assert_no_uncached_formula, _json_dumps_flat,
  };
})(globalThis.TX);
