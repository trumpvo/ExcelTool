/* Bản JS của src/core/master_store.py — đọc master ĐÃ CHUẨN HOÁ -> ParsedRow / SpecialEntry.
 *
 * Khác Python: không có DB. "Bảng" là mảng object có tên cột y như src/schema.sql:
 *   tables = { MasterIngredient: [], MasterEquivalent: [], MasterParseStatus: [], MasterSpecialRule: [] }
 * Phần dấu vân tay (stale_reasons / ensure_fresh / refresh_master) thuộc tầng ứng dụng; ở đây chỉ còn
 * PARSER_VERSION và products_hash(products) để tầng app so "còn mới" nếu cần.
 */
(function (TX) {
  "use strict";
  const M = TX.models;

  // Tăng số này MỖI KHI đổi hành vi parser / normalize / master_normalizer (giữ y như Python).
  const PARSER_VERSION = "2026-11-15.1";

  // master_store.py: _dec
  function _dec(v) {
    return v === null || v === undefined || v === "" ? null : new TX.Decimal(v);
  }
  // so chuỗi kiểu SQLite BINARY (UTF-8 bytes == thứ tự code point)
  function _cmp_cp(a, b) {
    a = String(a); b = String(b);
    if (a === b) return 0;
    const A = Array.from(a), B = Array.from(b);
    for (let i = 0; i < Math.min(A.length, B.length); i++) {
      if (A[i] !== B[i]) return A[i].codePointAt(0) < B[i].codePointAt(0) ? -1 : 1;
    }
    return A.length - B.length;
  }
  const _num = (x, y) => (x < y ? -1 : x > y ? 1 : 0);

  // master_store.py: products_hash
  /** Vân tay nội dung ProductMaster: thêm/sửa/xoá dòng đều đổi. (= Python, dùng sha256_hex) */
  function products_hash(products) {
    const rows = products.slice().sort((x, y) => _cmp_cp(x.ProductCode, y.ProductCode));
    let s = "";
    for (const r of rows) {
      s += [r.ProductCode, r.ProductName, r.ActiveIngredient, r.Strength]
        .map((v) => (v === null || v === undefined ? "" : String(v))).join("\x1f");
      s += "\x1e";
    }
    return TX.master_normalizer.sha256_hex(s);
  }

  // ---------------------------------------------------------------------------
  // Đọc bảng chuẩn hoá -> ParsedRow / SpecialEntry
  // ---------------------------------------------------------------------------

  // master_store.py: load_parsed
  /** ProductCode -> ParsedRow (Map) dựng từ MasterIngredient/Equivalent/ParseStatus (không bóc lại). */
  function load_parsed(tables) {
    const status = new Map();
    for (const r of tables.MasterParseStatus || []) status.set(r.ProductCode, r);
    const eqs = new Map();
    const eqRows = (tables.MasterEquivalent || []).slice().sort((x, y) =>
      _cmp_cp(x.ProductCode, y.ProductCode) || _num(x.SeqNo, y.SeqNo) || _num(x.EqNo, y.EqNo));
    for (const e of eqRows) {
      const k = `${e.ProductCode}\x00${e.SeqNo}`;
      if (!eqs.has(k)) eqs.set(k, []);
      eqs.get(k).push(new M.Equivalent({
        name: e.NameRaw ?? null, amount: _dec(e.Amount), unit: e.Unit ?? null, raw: e.RawText || "",
        per_amount: _dec(e.PerAmount), per_unit: e.PerUnit ?? null, alternative: Boolean(e.IsAlternative),
      }));
    }

    const out = new Map();
    const ingRows = (tables.MasterIngredient || []).filter((r) => r.Basis !== null && r.Basis !== "special")
      .sort((x, y) => _cmp_cp(x.ProductCode, y.ProductCode) || _num(x.SeqNo, y.SeqNo));
    for (const r of ingRows) {
      const code = r.ProductCode;
      let row = out.get(code);
      if (row === undefined) {
        const st = status.get(code);
        row = new M.ParsedRow({
          row_id: out.size, source_row: 0, tier: st ? st.Tier : "",
          parse_source: r.ParseSource,
          pack_amount: st ? _dec(st.PackAmount) : null,
          pack_unit: st ? (st.PackUnit ?? null) : null,
          pack_raw: st ? (st.PackRaw || "") : "",
        });
        out.set(code, row);
      }
      row.ingredients.push(new M.Ingredient({
        name: r.NameRaw, amount: _dec(r.Amount), unit: r.Unit ?? null, salt_form: r.SaltForm ?? null,
        per_amount: _dec(r.PerAmount), per_unit: r.PerUnit ?? null, basis: r.Basis,
        equivalents: eqs.get(`${code}\x00${r.SeqNo}`) || [],
      }));
    }
    return out;
  }

  // master_store.py: load_special
  /** Danh sách SpecialEntry dựng từ MasterSpecialRule JOIN ProductMaster. */
  function load_special(tables, products, rulesData = null) {
    const rules = new Map(TX.special_rules.load_rules(rulesData).map((r) => [r.id, r]));
    const prod = new Map();
    for (const p of products) prod.set(p.ProductCode, p);
    const out = [];
    for (const s of tables.MasterSpecialRule || []) {
      const p = prod.get(s.ProductCode);
      if (p === undefined) continue;                  // JOIN: không có trong ProductMaster
      const rule = rules.get(s.RuleId);
      if (rule === undefined) continue;  // rule bị xoá khỏi json -> phải chuẩn hoá lại; bỏ qua ở đây
      out.push(new TX.matcher.SpecialEntry({
        product_code: s.ProductCode, product_name: p.ProductName,
        active_ingredient: p.ActiveIngredient || p.ProductName, strength: s.StrengthRaw ?? null,
        rule, members: JSON.parse(s.Members),
        pack_amount: _dec(s.PackAmount), pack_unit: s.PackUnit ?? null,
      }));
    }
    return out;
  }

  TX.master_store = { PARSER_VERSION, products_hash, load_parsed, load_special, _dec };
})(globalThis.TX);
