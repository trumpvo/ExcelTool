/* Bản JS của src/core/matcher.py — đối chiếu dòng input với ProductMaster.
 *
 * THỨ TỰ ƯU TIÊN của hàm lượng:
 *   TIÊN QUYẾT   hàm lượng chính    phải khớp, lệch là loại
 *   ƯU TIÊN 1    mốc quy đổi        xếp hạng cao hơn nếu khớp
 *   ƯU TIÊN 2    quy cách đóng gói  xếp hạng cao hơn nếu khớp
 *
 * Khác Python: MasterIndex.from_tables(products, tables, aliasRows, rulesData) thay from_db(conn);
 * from_products(products, aliasRows, rulesData) thay from_products(conn).
 */
(function (TX) {
  "use strict";
  const { Decimal, py } = TX;
  const M = TX.models;
  const N = () => TX.normalize;

  // ---------------------------------------------------------------- tiện ích "giống Python"
  // repr(str) của Python ({x!r} trong f-string). None -> 'None'.
  const _NONPRINT = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;
  function _py_repr(s) {
    if (s === null || s === undefined) return "None";
    if (typeof s !== "string") return String(s);
    const q = s.includes("'") && !s.includes('"') ? '"' : "'";
    let out = q;
    for (const c of s) {
      if (c === q || c === "\\") out += "\\" + c;
      else if (c === "\t") out += "\\t";
      else if (c === "\n") out += "\\n";
      else if (c === "\r") out += "\\r";
      else if (c !== " " && _NONPRINT.test(c)) {
        const cp = c.codePointAt(0);
        if (cp < 0x100) out += "\\x" + cp.toString(16).padStart(2, "0");
        else if (cp < 0x10000) out += "\\u" + cp.toString(16).padStart(4, "0");
        else out += "\\U" + cp.toString(16).padStart(8, "0");
      } else out += c;
    }
    return out + q;
  }
  // str(x) trong f-string
  const _pystr = (v) => (v === null || v === undefined ? "None" : String(v));
  // so sánh kiểu tuple của Python (bool < số; chuỗi theo code unit)
  function _cmp_tuple(a, b) {
    for (let i = 0; i < a.length; i++) {
      let x = a[i], y = b[i];
      if (typeof x === "boolean") x = x ? 1 : 0;
      if (typeof y === "boolean") y = y ? 1 : 0;
      if (x < y) return -1;
      if (x > y) return 1;
    }
    return 0;
  }
  const _getset = (map, k) => map.get(k) || new Set();

  // lý do
  const R_COUNT = "số thành phần lệch";
  const R_AMOUNT = "hàm lượng lệch";
  const R_NAME_EXACT = "tên khớp nguyên văn";
  const R_NAME_NORM = "tên khớp sau chuẩn hoá";
  const R_NAME_ALIAS = "tên khớp qua AliasMap";
  const R_NAME_LATIN = "tên khớp sau Latin-hoá VN";
  const R_NAME_SALT = "tên khớp sau bỏ dạng muối";      // ĐÃ TẮT — xem _name_relation
  const R_CONC_DIFF = "quy cách/nồng độ khác";
  const R_CONC_MISSING = "input là nồng độ, master không khai nồng độ";
  const R_NAME_DIFF = "tên khác";
  const R_NO_PARSE = "không parse được";

  // matcher.py: MasterEntry
  /** Một dòng master đã parse sẵn. */
  class MasterEntry {
    constructor({ product_code, product_name, active_ingredient = null, strength = null, parsed, name_keys,
      dosage_form = null, route = null }) {
      this.product_code = product_code;
      this.product_name = product_name;
      this.active_ingredient = active_ingredient;
      this.strength = strength;
      this.dosage_form = dosage_form;      // CHỈ BẢN WEB: cột Dạng bào chế / Đường dùng của master
      this.route = route;
      this.parsed = parsed;
      this.name_keys = name_keys;          // norm_key của từng tên thành phần
    }
  }

  // matcher.py: SpecialEntry
  /** Sản phẩm thuộc rule đặc thù — KHÔNG đi qua parse thông thường. */
  class SpecialEntry {
    constructor({ product_code, product_name, active_ingredient, strength = null, rule, members,
      pack_amount = null, pack_unit = null }) {
      this.product_code = product_code;
      this.product_name = product_name;
      this.active_ingredient = active_ingredient;
      this.strength = strength;
      this.rule = rule;
      this.members = members;
      this.pack_amount = pack_amount;
      this.pack_unit = pack_unit;
    }
  }

  // matcher.py: MasterIndex
  /** Index master trong RAM. alias: Map<string, Set<string>>. */
  class MasterIndex {
    constructor(entries, alias = null, special = null) {
      const { norm_key, vn_latin_key, base_key } = N();
      this.entries = entries;
      this.alias = alias || new Map();
      this.special = special || [];
      // Index theo CẢ khoá chặt lẫn khoá lỏng. Blocking chỉ để THU HẸP ứng viên.
      this._by_key = new Map();
      for (const e of entries) {
        for (const i of e.parsed.ingredients) {
          if (!i.name) continue;
          for (const k of new Set([norm_key(i.name), vn_latin_key(i.name), base_key(i.name)])) {
            if (k) {
              if (!this._by_key.has(k)) this._by_key.set(k, []);
              this._by_key.get(k).push(e);
            }
          }
        }
      }
    }

    // matcher.py: MasterIndex.from_db  ->  from_tables
    /** Dựng index từ master ĐÃ CHUẨN HOÁ (bảng MasterIngredient/Equivalent/ParseStatus/SpecialRule),
     *  không bóc tách lại. products = ProductMaster (thứ tự file). Người gọi tự lo việc "còn mới". */
    static from_tables(products, tables, aliasRows = [], rulesData = null) {
      const { norm_key } = N();
      const ms = TX.master_store;
      const parsed = ms.load_parsed(tables);
      const entries = [];
      for (const r of products) {
        const p = parsed.get(r.ProductCode);
        if (p === undefined) continue;  // không bóc được thành phần nào / rule đặc thù -> không vào entries
        entries.push(new MasterEntry({
          product_code: r.ProductCode, product_name: r.ProductName,
          active_ingredient: r.ActiveIngredient ?? null, strength: r.Strength ?? null,
          dosage_form: r.DosageForm ?? null, route: r.Route ?? null,
          parsed: p, name_keys: p.ingredients.map((i_) => norm_key(i_.name)),
        }));
      }
      return new MasterIndex(entries, MasterIndex._load_alias(aliasRows),
        ms.load_special(tables, products, rulesData));
    }

    // matcher.py: MasterIndex._load_alias
    static _load_alias(aliasRows) {
      const alias = new Map();
      const add = (k, v) => { if (!alias.has(k)) alias.set(k, new Set()); alias.get(k).add(v); };
      for (const a of aliasRows || []) {
        add(a.VariantNorm, a.MasterNorm);
        add(a.MasterNorm, a.VariantNorm);
      }
      return alias;
    }

    // matcher.py: MasterIndex.from_products
    /** ĐƯỜNG THAM CHIẾU: bóc tách thẳng ProductMaster, bỏ qua bảng chuẩn hoá. */
    static from_products(products, aliasRows = [], rulesData = null) {
      const { norm_key, find_quantities } = N();
      const SR = TX.special_rules;
      const entries = [], special = [];
      const rules = SR.load_rules(rulesData);
      const reps = SR.load_representatives(rulesData);
      products.forEach((r, i) => {
        const ai = r.ActiveIngredient ?? null, st = r.Strength ?? null;
        const rule = SR.rule_for(ai, rules, r.ProductCode);
        if (rule) {
          const q = find_quantities(st || "");
          special.push(new SpecialEntry({
            product_code: r.ProductCode, product_name: r.ProductName,
            active_ingredient: ai || r.ProductName, strength: st,
            rule, members: SR.members_of(ai),
            pack_amount: q.length ? q[0].amount : null,
            pack_unit: q.length ? q[0].unit : null,
          }));
          return;
        }
        const rep = reps.get(String(r.ProductCode));
        const p = rep ? SR.parse_representative(rep, i, r.SourceRow)
          : TX.parser.parse_row(i, r.SourceRow, ai || "", st || "");
        entries.push(new MasterEntry({
          product_code: r.ProductCode, product_name: r.ProductName,
          active_ingredient: ai, strength: st,
          dosage_form: r.DosageForm ?? null, route: r.Route ?? null,
          parsed: p, name_keys: p.ingredients.map((i_) => norm_key(i_.name)),
        }));
      });
      return new MasterIndex(entries, MasterIndex._load_alias(aliasRows), special);
    }

    // matcher.py: MasterIndex.candidates_for
    /** Blocking: master có ít nhất 1 tên trùng ở BẤT KỲ mức khoá nào. */
    candidates_for(names) {
      const { norm_key, vn_latin_key, base_key } = N();
      const seen = new Set(), out = [];
      const expanded = new Set();
      for (const n of names) {
        for (const k of [norm_key(n), vn_latin_key(n), base_key(n)]) {
          if (k) {
            expanded.add(k);
            for (const v of _getset(this.alias, k)) expanded.add(v);
          }
        }
      }
      for (const k of expanded) {
        for (const e of this._by_key.get(k) || []) {
          if (!seen.has(e.product_code)) {
            seen.add(e.product_code);
            out.push(e);
          }
        }
      }
      return out;
    }
  }

  // ---------------------------------------------------------------
  // QUY TẮC TÊN: tên hoạt chất khác nhau là REJECT. Ngoại lệ DUY NHẤT: Latin hoá VN vs INN.
  const NAME_SCORE = {
    [R_NAME_EXACT]: 1.0,
    [R_NAME_NORM]: 1.0,
    [R_NAME_ALIAS]: 1.0,     // đã có người duyệt -> tin tuyệt đối
    [R_NAME_LATIN]: 1.0,     // ngoại lệ được cho phép
  };

  // matcher.py: _name_relation
  /** Quan hệ giữa 2 tên. null = KHÁC TÊN -> reject, không chấm điểm. */
  function _name_relation(a, b, alias) {
    const { norm_key, vn_latin_key } = N();
    if (a === b) return R_NAME_EXACT;
    const ka = norm_key(a), kb = norm_key(b);
    if (ka && ka === kb) return R_NAME_NORM;
    if (_getset(alias, ka).has(kb)) return R_NAME_ALIAS;
    const la = vn_latin_key(a), lb = vn_latin_key(b);
    if (la && la === lb) return R_NAME_LATIN;
    return null;
  }

  // matcher.py: salt_alias_candidate
  /** Hai tên chỉ khác ở dạng muối -> ỨNG VIÊN cho AliasMap, chưa phải khớp. */
  function salt_alias_candidate(a, b) {
    if (_name_relation(a, b, new Map()) !== null) return false;
    const { base_key } = N();
    const sa = base_key(a), sb = base_key(b);
    return Boolean(sa) && sa === sb;
  }

  // matcher.py: TÓM TẮT cho cột Cảnh báo (Candidate.name_note / amount_note).
  // Hoạt chất trước — sai hoạt chất thì hàm lượng khớp cũng vô nghĩa.
  const AMOUNT_SKIP = "không xét (hoạt chất chưa khớp)";
  const _REL_LABEL = new Map([[R_NAME_LATIN, "khác cách viết"], [R_NAME_ALIAS, "cặp tên đã duyệt"]]);

  // matcher.py: _partial_name_note
  function _partial_name_note(hits, n_in, n_master) {
    if (!hits.length) return "KHÁC hoạt chất";
    const names = hits.join(", ");
    if (hits.length < n_in) {
      const tail = n_master !== n_in ? `; master có ${n_master} hoạt chất` : "";
      return `chỉ khớp ${hits.length}/${n_in} hoạt chất của input (${names})${tail}`;
    }
    if (n_master !== n_in) return `khớp ${names} nhưng master có ${n_master} hoạt chất, input có ${n_in}`;
    return "khớp hoàn toàn";
  }

  // matcher.py: _in_input_order
  function _in_input_order(items, mine) {
    return items.map((t) => [mine.indexOf(t[0]), t]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  }

  // matcher.py: _amount_note — pairs = [input, master, kind, nới_tổng_vs_nồng_độ]
  function _amount_note(pairs) {
    const show = (x, y) => `${pairs.length > 1 ? `${x.name}: ` : ""}input ${x.amount_display() || "?"} vs master ${y.amount_display() || "?"}`;
    const fail = pairs.filter((t) => t[2] === null).map((t) => show(t[0], t[1]));
    if (fail.length) return "KHÁC (" + fail.join("; ") + ")";
    const equiv = pairs.filter((t) => t[2] === "equivalent").map((t) => show(t[0], t[1]));
    if (equiv.length) return "chỉ khớp ở mốc quy đổi, hàm lượng chính khác (" + equiv.join("; ") + ")";
    const mixed = pairs.filter((t) => t[3]).map((t) => show(t[0], t[1]));
    if (mixed.length) return "khớp nhưng CẦN KIỂM TAY quy cách (" + mixed.join("; ") + ")";
    return "khớp (" + pairs.map((t) => t[0].amount_display() || "?").join(" + ") + ")";
  }

  const PERCENT_TO_MCG_PER_ML = new Decimal(10000);   // 1% (w/v) = 10mg/ml = 10000 mcg/ml
  const PERCENT_W_W = new Decimal(100);               // matcher.py: 1% (w/w) = tỉ lệ 0,01 (cùng thang mg/g)
  const NO_WW = [false, false];

  // matcher.py: pack_is_mass — quy cách tính bằng KHỐI LƯỢNG -> '%' của dòng là w/w
  function pack_is_mass(row) {
    return row.pack_amount !== null && N().unit_family(row.pack_unit) === "mass";
  }

  // matcher.py: _conc
  /** Nồng độ chuẩn hoá [loại, giá trị] hoặc null nếu đây là hàm lượng TỔNG. */
  function _conc(i, ww = false) {
    const { to_base, unit_family } = N();
    if (i.amount === null) return null;
    if (i.unit === "%") return ww ? ["mass/mass", i.amount.div(PERCENT_W_W)] : ["mass/volume", i.amount.mul(PERCENT_TO_MCG_PER_ML)];
    if (i.per_amount !== null) {
      const ab = to_base(i.amount, i.unit)[0];
      const pb = to_base(i.per_amount, i.per_unit)[0];
      if (ab === null || pb === null || pb.isZero()) return null;
      return [`${_pystr(unit_family(i.unit))}/${_pystr(unit_family(i.per_unit))}`, ab.div(pb)];
    }
    return null;
  }
  const _conc_eq = (x, y) => x[0] === y[0] && x[1].eq(y[1]);

  // matcher.py: _quantity_matches
  /** So hàm lượng. Hai trục: TỔNG và NỒNG ĐỘ — không trộn lẫn. */
  function _quantity_matches(a, b, ww = NO_WW) {
    if (a.unit === "%" && b.unit === "%") ww = NO_WW;      // '1%' vs '1%': so con số như cũ
    const ca = _conc(a, ww[0]), cb = _conc(b, ww[1]);
    if (ca !== null && cb !== null) return _conc_eq(ca, cb);
    if (ca === null && cb === null) return N().amounts_equal(a.amount, a.unit, b.amount, b.unit);
    return false;
  }

  // matcher.py: _mixed_total_equal
  /** '<tổng>/<thể tích đóng gói>' (600mg/15ml) vs tổng (600mg), tử số bằng nhau -> khớp KÈM cảnh báo. */
  function _mixed_total_equal(a, b, ww = NO_WW) {
    const { unit_family, amounts_equal } = N();
    const has_pack_den = (i) => (i.per_amount !== null && !i.per_amount.eq(1) && i.unit !== "%"
      && unit_family(i.per_unit) === "volume");
    const ca = _conc(a, ww[0]), cb = _conc(b, ww[1]);
    if ((ca === null) === (cb === null)) return false;
    const [conc, total] = ca !== null ? [a, b] : [b, a];
    if (!has_pack_den(conc)) return false;
    return amounts_equal(conc.amount, conc.unit, total.amount, total.unit);
  }

  // matcher.py: _eq_as_ingredient
  function _eq_as_ingredient(eq, name = "") {
    return new M.Ingredient({
      name: eq.name || name, amount: eq.amount, unit: eq.unit,
      per_amount: eq.per_amount, per_unit: eq.per_unit,
    });
  }

  // matcher.py: _amount_relation
  /** 'primary' · 'equivalent' · null = lệch. */
  function _amount_relation(a, b, ww = NO_WW) {
    if (_quantity_matches(a, b, ww)) return "primary";
    let found = null;
    for (const eq of a.equivalents) {
      if (eq.amount !== null && _quantity_matches(_eq_as_ingredient(eq, a.name), b, ww)) {
        if (eq.alternative) return "primary";      // cách viết ngang hàng, không phải mốc phụ
        found = "equivalent";
      }
    }
    for (const eq of b.equivalents) {
      if (eq.amount !== null && _quantity_matches(a, _eq_as_ingredient(eq, b.name), ww)) {
        if (eq.alternative) return "primary";
        found = "equivalent";
      }
    }
    return found;
  }

  // matcher.py: _eq_rank
  /** ƯU TIÊN 1 — mốc quy đổi: 2 khớp · 1 trung tính · 0 xung đột. */
  function _eq_rank(a, b, ww = NO_WW) {
    if (!a.equivalents.length || !b.equivalents.length) return 1;
    for (const ea of a.equivalents) {
      for (const eb of b.equivalents) {
        if (ea.amount === null || eb.amount === null) continue;
        if (_quantity_matches(_eq_as_ingredient(ea, a.name), _eq_as_ingredient(eb, b.name), ww)) return 2;
      }
    }
    return 0;
  }

  // matcher.py: _pack_rank
  /** ƯU TIÊN 2 — quy cách đóng gói: 2 khớp · 1 trung tính · 0 khác. */
  function _pack_rank(pa, ua, pb, ub) {
    if (pa === null || pb === null) return 1;
    return N().amounts_equal(pa, ua, pb, ub) ? 2 : 0;
  }

  // CHỈ BẢN WEB (người dùng chốt 2026-12-28): trùng hoạt chất + hàm lượng -> so tiếp Đường dùng, Dạng bào chế.
  // Mỗi trường: 3 giống hệt · 2 cái này chứa cái kia (vd "Tiêm" ~ "Tiêm bắp") · 1 chưa biết (một bên trống) · 0 khác.
  const _form_key = (s) => N().strip_accents(String(s || "")).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  function _form_field_rank(a, b) {
    const x = _form_key(a), y = _form_key(b);
    if (!x || !y) return 1;
    if (x === y) return 3;
    return (` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `)) ? 2 : 0;
  }
  /** Hạng đường dùng + dạng bào chế (0..6; 2 = trung tính khi input không có 2 cột này). */
  function form_rank(row, entry) {
    const ex = (row && row.extra) || {};
    return _form_field_rank(ex.route, entry.route) + _form_field_rank(ex.dosage_form, entry.dosage_form);
  }
  const FORM_TIE_NOTE = "trùng hoạt chất + hàm lượng — đã chọn theo đường dùng / dạng bào chế";

  // matcher.py: score_pair
  /** Chấm điểm 1 cặp. score_detail tách theo trường để soi được. */
  function score_pair(row, entry, alias) {
    const { norm_key } = N();
    const cand = new M.Candidate({
      product_code: entry.product_code, product_name: entry.product_name,
      active_ingredient: entry.active_ingredient, strength: entry.strength,
      dosage_form: entry.dosage_form ?? null, route: entry.route ?? null, form_rank: form_rank(row, entry),
    });
    const mine = row.ingredients, theirs = entry.parsed.ingredients;

    // --- GATE 1: số thành phần
    if (mine.length !== theirs.length) {
      cand.score = 0.0;
      cand.score_detail = { count: 0.0 };
      cand.reasons.push(`${R_COUNT} (${mine.length} vs ${theirs.length})`);
      const hits = mine.filter((x) => theirs.some((y) => _name_relation(x.name, y.name, alias))).map((x) => x.name);
      cand.name_note = _partial_name_note(hits, mine.length, theirs.length);
      cand.amount_note = AMOUNT_SKIP;
      return cand;
    }

    // sắp theo khoá tên để thứ tự không ảnh hưởng (sort ổn định như Python)
    const byKey = (arr) => arr.map((i) => [norm_key(i.name), i])
      .sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)).map((x) => x[1]);
    const a_sorted = byKey(mine), b_sorted = byKey(theirs);

    const n = a_sorted.length || 1;
    const ww = [pack_is_mass(row), pack_is_mass(entry.parsed)];   // '%' của bên nào là w/w
    let name_hits = 0.0, n_salt_only = 0, n_primary = 0, n_equiv = 0, n_fail = 0;
    const eq_ranks = [], rels = [], amounts = [];
    for (let k = 0; k < Math.min(a_sorted.length, b_sorted.length); k++) {
      const x = a_sorted[k], y = b_sorted[k];
      const rel = _name_relation(x.name, y.name, alias);
      rels.push([x, y, rel]);
      if (rel) {
        name_hits += rel in NAME_SCORE ? NAME_SCORE[rel] : 1.0;
        cand.reasons.push(`${x.name} ~ ${y.name}: ${rel}`);
      } else {
        if (salt_alias_candidate(x.name, y.name)) {
          n_salt_only += 1;
          cand.alias_pairs.push([x.name, y.name]);
        }
        cand.reasons.push(
          `${R_NAME_DIFF}: ${_py_repr(x.name)} vs ${_py_repr(y.name)}`
          + (salt_alias_candidate(x.name, y.name) ? "  [chỉ khác dạng muối — cân nhắc thêm vào AliasMap]" : ""));
      }
      let kind = _amount_relation(x, y, ww);
      let mixed = false;
      if (kind === null && _mixed_total_equal(x, y, ww)) {
        kind = "primary";
        mixed = true;
        cand.check_notes.push(
          `${x.name}: input ${x.amount_display()} vs master ${y.amount_display()} — `
          + "một bên là nồng độ theo thể tích, bên kia là tổng; tử số bằng nhau nên coi là khớp, "
          + "CẦN KIỂM TAY lại quy cách");
      }
      if (kind === "primary") n_primary += 1;
      else if (kind === "equivalent") {
        n_equiv += 1;
        cand.reasons.push(
          `${x.name}: chỉ khớp ở MỐC QUY ĐỔI, hàm lượng chính (tiên quyết) `
          + `khác (${x.amount_display() || "?"} vs ${y.amount_display() || "?"})`);
      } else {
        n_fail += 1;
        const ca = _conc(x, ww[0]), cb = _conc(y, ww[1]);
        const why = ((ca === null) !== (cb === null) ? R_CONC_MISSING
          : (ca !== null && cb !== null) ? R_CONC_DIFF
            : "hàm lượng khác");
        cand.reasons.push(`${x.name}: ${why} (${x.amount_display() || "?"} vs ${y.amount_display() || "?"})`);
      }
      eq_ranks.push(_eq_rank(x, y, ww));
      amounts.push([x, y, kind, mixed]);
    }

    const name_score = name_hits / n;
    const amount_score = (n_primary + n_equiv) / n;
    cand.score_detail = { count: 1.0, name: name_score, amount: amount_score };

    // "TÌM THẤY TÊN": mọi cặp tên hoặc khớp, hoặc CHỈ khác dạng muối.
    if (name_hits + n_salt_only === n) {
      if (name_score === 1.0 && n_fail) cand.found_kind = "STRENGTH_DIFF";
      else if (name_score < 1.0 && !n_fail) cand.found_kind = "SALT_ONLY";
      else if (name_score < 1.0) cand.found_kind = "SALT_AND_STRENGTH";
    }

    // --- tóm tắt: hoạt chất trước, hàm lượng sau (matcher.py)
    if (name_score === 1.0) {
      const odd = new Map();
      for (const [x, y, r] of _in_input_order(rels, mine)) {
        if (_REL_LABEL.has(r)) {
          const k = _REL_LABEL.get(r);
          if (!odd.has(k)) odd.set(k, []);
          odd.get(k).push(`${x.name} ~ ${y.name}`);
        }
      }
      cand.name_note = !odd.size ? "khớp hoàn toàn"
        : "khớp (" + [...odd].map(([k, v]) => `${k}: ${v.join(", ")}`).join("; ") + ")";
      cand.amount_note = _amount_note(_in_input_order(amounts, mine));
    } else if (name_hits + n_salt_only === n) {
      cand.name_note = "chỉ khác dạng muối (" + cand.alias_pairs.map(([a, b]) => `${a} ~ ${b}`).join(", ") + ")";
      cand.amount_note = _amount_note(_in_input_order(amounts, mine));
    } else {
      const hits = mine.filter((x) => theirs.some((y) => _name_relation(x.name, y.name, alias))).map((x) => x.name);
      cand.name_note = _partial_name_note(hits, mine.length, theirs.length);
      cand.amount_note = AMOUNT_SKIP;
    }

    // GATE TÊN: chỉ cần MỘT thành phần khác tên là loại cả sản phẩm.
    if (name_score < 1.0) {
      cand.score = 0.0;
      return cand;
    }

    // --- GATE TIÊN QUYẾT: hàm lượng chính
    if (n_fail) {
      cand.score = Math.min(0.49, 0.3 * name_score);   // luôn dưới ngưỡng review
      cand.reasons.unshift(R_AMOUNT);
      return cand;
    }

    // --- xếp hạng: ưu tiên 1 (mốc quy đổi), ưu tiên 2 (quy cách)
    cand.eq_rank = eq_ranks.length ? Math.min(...eq_ranks) : 1;
    cand.pack_rank = _pack_rank(row.pack_amount, row.pack_unit,
      entry.parsed.pack_amount, entry.parsed.pack_unit);
    if (cand.pack_rank === 0) cand.reasons.push("quy cách đóng gói khác nhau (ưu tiên 2 — chỉ hạ thứ hạng)");
    if (cand.eq_rank === 0) cand.reasons.push("mốc quy đổi khác nhau (ưu tiên 1 — chỉ hạ thứ hạng)");

    if (n_equiv) {
      // khớp CHỈ qua mốc quy đổi: không bao giờ tự MATCH
      cand.score = Math.min(0.9, 0.5 + 0.5 * name_score);
      cand.needs_review = true;
      return cand;
    }

    cand.score = 0.5 + 0.5 * name_score;            // hàm lượng chính khớp hết
    return cand;
  }

  // matcher.py: _special_candidates
  /** Ứng viên theo rule ĐẶC THÙ: trùng MỘT hoạt chất là khớp, bỏ qua hàm lượng. -> [[Candidate, msg]] */
  function _special_candidates(row, index) {
    const { norm_key, vn_latin_key, find_quantities } = N();
    const out = [];
    const in_names = row.ingredients.filter((i) => i.name).map((i) => [norm_key(i.name), vn_latin_key(i.name)]);
    for (const sp of index.special) {
      let hit = null;
      for (const mem of sp.members) {
        const mk = norm_key(mem), ml = vn_latin_key(mem);
        if (in_names.some(([nk, nl]) => nk === mk || nl === ml)) {
          hit = mem;
          break;
        }
      }
      if (hit === null) continue;
      const c = new M.Candidate({
        product_code: sp.product_code, product_name: sp.product_name,
        active_ingredient: sp.active_ingredient, strength: sp.strength,
        score: 1.0, special_rule: sp.rule.id,
      });
      c.score_detail = { count: 1.0, name: 1.0, amount: 1.0 };
      // số lượng ở cột hàm lượng (7g, 200ml) của hàng mỹ phẩm chính là QUY CÁCH -> chỉ xếp hạng
      let in_pa = row.pack_amount, in_pu = row.pack_unit;
      if (in_pa === null && sp.rule.skip_strength) {
        const q = find_quantities(row.raw_strength || "");
        if (q.length) { in_pa = q[0].amount; in_pu = q[0].unit; }
      }
      c.pack_rank = _pack_rank(in_pa, in_pu, sp.pack_amount, sp.pack_unit);
      c.reasons.push(`khớp 1 trong ${sp.members.length} hoạt chất: ${hit} · ${sp.rule.id}`);
      const keys = sp.members.map((m) => [norm_key(m), vn_latin_key(m)]);
      const hits = row.ingredients.filter((i) => i.name
        && keys.some(([mk, ml]) => norm_key(i.name) === mk || vn_latin_key(i.name) === ml)).map((i) => i.name);
      c.name_note = _partial_name_note(hits, in_names.length, sp.members.length) + " · rule đặc thù";
      c.amount_note = "bỏ qua theo rule đặc thù — cần xác nhận";
      // Khớp theo rule đặc thù KHÔNG tự quyết: luôn đưa vào CẦN DUYỆT.
      c.needs_review = true;
      out.push([c, `[${sp.rule.id}] chỉ khớp 1/${sp.members.length} hoạt chất (${hit}), `
        + "BỎ QUA hàm lượng — user cần XÁC NHẬN"]);
    }
    return out;
  }

  const FOUND_TOP_N = 10;
  const _FOUND_TEXT = {
    SALT_ONLY: "tên chỉ khác dạng muối, hàm lượng KHỚP",
    STRENGTH_DIFF: "tên khớp, hàm lượng khác",
    SALT_AND_STRENGTH: "tên khác dạng muối và hàm lượng khác",
  };

  // matcher.py: _found_summary
  function _found_summary(near) {
    const n = new Map();
    for (const c of near) n.set(c.found_kind, (n.get(c.found_kind) || 0) + 1);
    const parts = ["SALT_ONLY", "STRENGTH_DIFF", "SALT_AND_STRENGTH"].filter((k) => n.has(k))
      .map((k) => `${_FOUND_TEXT[k]} ×${n.get(k)}`);
    return `TÌM THẤY TÊN trong master (${near.length} sản phẩm) nhưng chưa khớp: ` + parts.join("; ")
      + " — cần đánh giá thêm";
  }

  // matcher.py: match_row
  // matcher.py: mark_duplicate_matches — nhiều dòng TỰ KHỚP cùng 1 sản phẩm -> cả nhóm CẦN DUYỆT
  function mark_duplicate_matches(results) {
    const groups = new Map();
    for (const r of results) {
      if (r.status === M.ST_MATCH && r.matched_code) {
        if (!groups.has(r.matched_code)) groups.set(r.matched_code, []);
        groups.get(r.matched_code).push(r);
      }
    }
    let n = 0;
    for (const [code, rs] of groups) {
      if (rs.length < 2) continue;
      const rows = rs.map((r) => r.source_row).sort((a, b) => a - b);
      for (const r of rs) {
        const others = rows.filter((x) => x !== r.source_row).join(", ");
        r.status = M.ST_REVIEW;
        r.matched_code = null;
        r.decided_by = "";
        r.warnings.unshift(`TRÙNG SẢN PHẨM ${code}: cũng khớp ở dòng ${others} — kiểm tra lại`);
        n += 1;
      }
    }
    return n;
  }

  // CHỈ BẢN WEB (người dùng chốt 2026-12-28): "Tìm thấy tên" mà MỌI sản phẩm tìm thấy đều KHÁC HÀM LƯỢNG
  // (tên khớp / chỉ khác muối, nhưng hàm lượng khác) -> tự LOẠI (Không khớp), không bắt duyệt tay.
  // Còn sản phẩm "chỉ khác dạng muối, hàm lượng KHỚP" thì giữ Cần duyệt như cũ. Chạy SAU match_row (golden không đổi).
  const R_STRENGTH_REJECT = "HÀM LƯỢNG KHÁC — tự loại";
  function reject_strength_diff(results) {
    let n = 0;
    for (const r of results) {
      if (r.status !== M.ST_FOUND || r.review_decision) continue;
      const near = r.candidates.filter((c) => c.found_kind);
      if (!near.length || near.some((c) => c.found_kind === "SALT_ONLY")) continue;
      r.status = M.ST_NO_MATCH;
      r.decided_by = "strength_diff";
      const list = near.slice(0, 3).map((c) => `${c.product_code} (${c.strength || "—"})`).join(", ");
      r.warnings = r.warnings.filter((w) => !w.startsWith("TÌM THẤY TÊN"));
      r.warnings.unshift(`${R_STRENGTH_REJECT}: tên có trong master (${near.length} sản phẩm) nhưng hàm lượng khác input — ${list}` +
        (near.length > 3 ? ", …" : ""));
      n++;
    }
    return n;
  }

  function match_row(row, index, th_match, th_review, top_n = 5) {
    const res = new M.MatchResult({ row_id: row.row_id, source_row: row.source_row, parsed: row });
    res.warnings = [...row.warnings];

    const specials = _special_candidates(row, index);

    if ((row.tier === M.TIER_EMPTY || !row.ingredients.length) && !specials.length) {
      res.status = row.parse_source === "failed" ? M.ST_ERROR : M.ST_INCOMPLETE;
      res.warnings.unshift("INPUT THIẾU THÔNG TIN: dòng không có tên hoạt chất hoặc hàm lượng — không thể đối chiếu");
      res.warnings.push(R_NO_PARSE);
      return res;
    }

    const names = row.ingredients.filter((i) => i.name).map((i) => i.name);
    const cands = row.ingredients.length
      ? index.candidates_for(names).map((e) => score_pair(row, e, index.alias)) : [];
    const spec_msg = new Map(specials.map(([c, m]) => [c.product_code, m]));
    for (const [c] of specials) cands.push(c);
    // tiên quyết -> điểm; ưu tiên 1 -> mốc quy đổi; ưu tiên 2 -> quy cách; hoà tuyệt đối -> mã SP tăng dần
    // CHỈ BẢN WEB: cùng điểm (trùng hoạt chất + hàm lượng) -> đường dùng / dạng bào chế trước mốc quy đổi, quy cách
    const key = (c) => [-c.score, c.needs_review, c.check_notes.length > 0, -c.form_rank, -c.eq_rank, -c.pack_rank, c.product_code];
    const keyed = cands.map((c) => [key(c), c]);
    keyed.sort((x, y) => _cmp_tuple(x[0], y[0]));
    for (let i = 0; i < keyed.length; i++) cands[i] = keyed[i][1];
    res.candidates = cands.slice(0, top_n);

    if (!cands.length || cands[0].score < th_review) {
      const missing = row.ingredients.filter((i) => i.amount === null).map((i) => i.name);
      if (missing.length) {
        // Input không có hàm lượng cho hoạt chất -> không thể kết luận "không có trong master"
        const n_name = index.candidates_for(names).length;
        res.status = M.ST_INCOMPLETE;
        const raw = py.strip(row.raw_strength || "");
        const head = (raw ? `INPUT KHÔNG ĐỌC ĐƯỢC HÀM LƯỢNG '${raw}' của: ` : "INPUT THIẾU HÀM LƯỢNG cho: ")
          + missing.join(", ");
        const tail = n_name
          ? `tên có trong master (${n_name} sản phẩm) nhưng không thể đối chiếu hàm lượng`
          : "không thể đối chiếu hàm lượng";
        res.warnings.unshift(`${head} — ${tail}; bổ sung/sửa hàm lượng rồi chạy lại`);
        return res;
      }
      const near = cands.filter((c) => c.found_kind);
      if (near.length) {
        const order = { SALT_ONLY: 0, STRENGTH_DIFF: 1, SALT_AND_STRENGTH: 2 };
        near.sort((x, y) => _cmp_tuple([order[x.found_kind], x.product_code], [order[y.found_kind], y.product_code]));
        res.status = M.ST_FOUND;
        res.candidates = near.slice(0, FOUND_TOP_N);
        res.warnings.unshift(_found_summary(near));
        return res;
      }
      res.status = M.ST_NO_MATCH;
      return res;
    }

    const best = cands[0];
    res.score = best.score;
    // CHỈ BẢN WEB: có sản phẩm trùng hoạt chất + hàm lượng bị xếp sau NHỜ đường dùng / dạng bào chế -> ghi rõ
    const outranked = cands.slice(1).filter((c) => c.score === best.score && c.needs_review === best.needs_review
      && (c.check_notes.length > 0) === (best.check_notes.length > 0) && c.form_rank < best.form_rank);
    if (outranked.length) {
      best.reasons.push(FORM_TIE_NOTE);
      res.warnings.push(`Có ${outranked.length + 1} sản phẩm ${FORM_TIE_NOTE}: ${best.product_code}` +
        ` (${[best.route, best.dosage_form].filter(Boolean).join(" · ") || "—"})`);
    }
    if (best.special_rule) {
      res.warnings.push(spec_msg.get(best.product_code));
      const n_sp = cands.filter((c) => c.special_rule && c.score >= th_match).length;
      if (n_sp > 1) res.warnings.push(`${n_sp} sản phẩm cùng khớp theo rule đặc thù — chọn đúng sản phẩm khi xác nhận`);
    }
    // Ưu tiên 1/2 chỉ xếp hạng, không loại — nhưng ứng viên TỐT NHẤT vẫn khác input thì phải nói ra.
    res.warnings.push(...best.check_notes);
    if (best.eq_rank === 0) res.warnings.push("Mốc quy đổi khác input (ưu tiên 1 — chỉ hạ thứ hạng, không loại)");
    if (best.pack_rank === 0) res.warnings.push("Quy cách đóng gói khác input (ưu tiên 2 — chỉ hạ thứ hạng, không loại)");
    // matcher.py: Khớp nhưng có cảnh báo LỆCH -> CẦN DUYỆT (người dùng chốt 2026-11-28)
    const flagged = best.check_notes.length > 0 || best.eq_rank === 0 || best.pack_rank === 0;
    if (best.score >= th_match && !best.needs_review && !flagged) {
      res.status = M.ST_MATCH;
      res.matched_code = best.product_code;
      const joined = best.reasons.join(" ");
      res.decided_by = (best.special_rule ? "special_rule"
        : joined.includes(R_NAME_EXACT) ? "exact"
          : joined.includes(R_NAME_ALIAS) ? "alias"
            : "normalized");
    } else {
      res.status = M.ST_REVIEW;
      if (best.special_rule) res.decided_by = "special_rule";   // chờ người dùng xác nhận
    }
    return res;
  }

  TX.matcher = {
    R_COUNT, R_AMOUNT, R_NAME_EXACT, R_NAME_NORM, R_NAME_ALIAS, R_NAME_LATIN, R_NAME_SALT,
    R_CONC_DIFF, R_CONC_MISSING, R_NAME_DIFF, R_NO_PARSE,
    MasterEntry, SpecialEntry, MasterIndex, NAME_SCORE,
    _name_relation, salt_alias_candidate, PERCENT_TO_MCG_PER_ML, PERCENT_W_W, pack_is_mass, _conc, _quantity_matches,
    _mixed_total_equal, _eq_as_ingredient, _amount_relation, _eq_rank, _pack_rank, score_pair,
    _special_candidates, FOUND_TOP_N, _found_summary, match_row, mark_duplicate_matches,
    form_rank, _form_field_rank, FORM_TIE_NOTE, reject_strength_diff, R_STRENGTH_REJECT,
    // tiện ích dùng chung với master_normalizer / alias_store
    _py_repr,
    // golden.cjs tìm TX.matcher.from_tables
    from_tables: (...a) => MasterIndex.from_tables(...a),
    from_products: (...a) => MasterIndex.from_products(...a),
  };
})(globalThis.TX);
