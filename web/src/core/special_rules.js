/* Bản JS của src/core/special_rules.py — rule ĐẶC THÙ và HỒ SƠ ĐẠI DIỆN (special_rules.json).
 *
 * Khác Python: không đọc file. load_rules(data) / load_representatives(data) nhận OBJECT đã parse của
 * special_rules.json (null/{} = không có file). Không có bước "seed" file.
 */
(function (TX) {
  "use strict";
  const { py } = TX;
  const W = py.W;

  // Python truthiness (bool(x)) cho giá trị JSON / Decimal
  function _truthy(v) {
    if (v === null || v === undefined || v === false) return false;
    if (typeof v === "number") return v !== 0 && !Number.isNaN(v);
    if (typeof v === "string") return v.length > 0;
    if (Array.isArray(v)) return v.length > 0;
    if (v instanceof TX.Decimal) return !v.isZero();
    if (v instanceof Map || v instanceof Set) return v.size > 0;
    if (typeof v === "object") return Object.keys(v).length > 0;
    return true;
  }
  // str(x) của Python cho giá trị JSON
  function _pystr(v) {
    if (v === null || v === undefined) return "None";
    if (v === true) return "True";
    if (v === false) return "False";
    return String(v);
  }

  const RULE_TYPE = "ANY_ONE";            // giá trị ghi vào MasterSpecialRule.RuleType

  // special_rules.py: SpecialRule
  class SpecialRule {
    constructor({ id, equals = [], products = [], skip_strength = true, note = "" }) {
      this.id = id;
      this.equals = Object.freeze([...equals]);     // ActiveIngredient (cột K) trùng nguyên chuỗi
      this.products = Object.freeze([...products]); // ProductCode (cho sản phẩm KHÔNG có cột hoạt chất)
      this.skip_strength = skip_strength;
      this.note = note;
      Object.freeze(this);
    }

    // special_rules.py: SpecialRule.applies_to
    applies_to(active_ingredient, product_code = null) {
      const { norm_key } = TX.normalize;
      if (_truthy(product_code) && this.products.includes(_pystr(product_code))) return true;
      const k = norm_key(active_ingredient);
      return _truthy(k) && this.equals.some((e) => k === norm_key(e));
    }
  }

  // special_rules.py: Representative
  class Representative {
    constructor({ product, name, strength = null, pack = null, note = "" }) {
      this.product = product;
      this.name = name;
      this.strength = strength;
      this.pack = pack;
      this.note = note;
      Object.freeze(this);
    }
  }

  // special_rules.py: _read  (ở đây: dữ liệu đã có sẵn; null -> {})
  function _read(data) {
    return data === null || data === undefined ? {} : data;
  }

  // special_rules.py: load_rules
  /** Đọc rule. Không có dữ liệu -> danh sách rỗng (không phải lỗi). */
  function load_rules(data = null) {
    data = _read(data);
    if (!_truthy(data)) return [];
    const r = data.rule === undefined ? null : data.rule;
    const items = data.active_ingredients === undefined ? [] : data.active_ingredients;
    const codes = data.product_codes === undefined ? [] : data.product_codes;
    if (!_truthy(r) || !_truthy(r.id === undefined ? null : r.id)) {
      throw new Error("special_rules.json: thiếu khối 'rule' có 'id'");
    }
    if (!Array.from(items).every((x) => typeof x === "string" && py.strip(x) !== "")) {
      throw new Error("special_rules.json: 'active_ingredients' phải là danh sách chuỗi");
    }
    return [new SpecialRule({
      id: r.id, equals: Array.from(items), products: Array.from(codes).map(_pystr),
      skip_strength: _truthy(r.skip_strength === undefined ? true : r.skip_strength),
      note: r.note === undefined ? "" : r.note,
    })];
  }

  // special_rules.py: load_representatives
  /** ProductCode -> hồ sơ đại diện (Map, giữ thứ tự chèn như dict). */
  function load_representatives(data = null) {
    const out = new Map();
    const reps = _read(data).representatives;
    for (const r of (reps === undefined ? [] : reps)) {
      if (!_truthy(r.product) || !_truthy(r.name)) {
        throw new Error(`special_rules.json: hồ sơ đại diện thiếu 'product' hoặc 'name': ${JSON.stringify(r)}`);
      }
      out.set(_pystr(r.product), new Representative({
        product: _pystr(r.product), name: r.name,
        strength: r.strength === undefined ? null : r.strength,
        pack: r.pack === undefined ? null : r.pack,
        note: r.note === undefined ? "" : r.note,
      }));
    }
    return out;
  }

  // special_rules.py: rule_for
  function rule_for(active_ingredient, rules, product_code = null) {
    for (const r of rules) {
      if (r.applies_to(active_ingredient, product_code)) return r;
    }
    return null;
  }

  // special_rules.py: parse_representative
  /** Bóc hồ sơ đại diện bằng ĐÚNG parser thông thường (giống cách HSMT viết). */
  function parse_representative(rep, row_id = 0, source_row = 0) {
    const p = TX.parser.parse_row(row_id, source_row, rep.name, rep.strength || "");
    if (_truthy(rep.pack)) {
      const q = TX.normalize.find_quantities(rep.pack);
      if (q.length) {
        p.pack_amount = q[0].amount;
        p.pack_unit = q[0].unit;
        p.pack_raw = rep.pack;
      }
    }
    p.parse_source = "representative";
    return p;
  }

  const _DEC = "\x00DEC\x00";
  // hiệu lực/độ mạnh ghi ở đuôi tên: '≥ 10^3,3 PFU' — không thuộc TÊN hoạt chất
  const WS = `[${py.WS}]`;
  const _RE_POTENCY_TAIL = new RegExp(`${WS}*[≥≤><]=?${WS}*[\\p{Nd}^.,\\x00A-Za-z]+${WS}*[A-Za-z]+${WS}*$`, "u");
  // ngoặc là GHI CHÚ (dạng muối, mốc quy đổi, tên khác) — không thuộc tên; '(nano)' thì giữ
  const _RE_NOTE_PAREN = new RegExp(
    `\\(${WS}*(?:dưới${WS}+dạng|dạng|tương${WS}+đương|tương${WS}+ứng|tên${WS}+(?:gọi${WS}+)?khác)[^()]*\\)`, "giu");
  const _RE_TIEU_CHI = /Tiêu chí kỹ thuật[^:]{0,80}:/giu;
  const _RE_DEC_COMMA = /(?<=\p{Nd}),(?=\p{Nd})/gu;
  const _RE_SPLIT = new RegExp(`${WS}*[;,]${WS}*|${WS}+-${WS}+`, "u");
  const _RE_DIGIT = /\p{Nd}/u;
  const _RE_CMP_TAIL = new RegExp(`${WS}*[≥≤><=]+${WS}*$`, "u");
  const _RE_NUTRI_LABEL = new RegExp(`^(?:tính${WS}+trên|trong${WS}+\\p{Nd})`, "iu");
  const _RE_HAS_LETTER = /[A-Za-zÀ-ỹ]/u;
  void W;

  let _hdrMoiG = null;
  function _hdr_moi_global() {
    // RE_HDR_MOI.sub(...) của Python thay HẾT -> cần cờ g
    const re = TX.parser.RE_HDR_MOI;
    if (!_hdrMoiG || _hdrMoiG.src !== re) {
      const flags = re.flags.includes("g") ? re.flags : re.flags + "g";
      _hdrMoiG = { src: re, re: new RegExp(re.source, flags) };
    }
    _hdrMoiG.re.lastIndex = 0;
    return _hdrMoiG.re;
  }

  // special_rules.py: members_of
  /** Danh sách hoạt chất dùng để đối chiếu, tách từ chuỗi K.
   *  'Polypodium leucotomos 240mg, Vit C' -> ['Polypodium leucotomos', 'Vit C'] */
  function members_of(active_ingredient) {
    const { clean_ws, find_quantities } = TX.normalize;
    let t = clean_ws(active_ingredient);
    if (!t) return [];
    t = t.replace(_hdr_moi_global(), " ");
    t = t.replace(_RE_TIEU_CHI, " ");
    t = t.replace(_RE_DEC_COMMA, _DEC);
    const [hidden, store] = TX.parser._hide_parens(t);
    const out = [];
    for (let part of hidden.split(_RE_SPLIT)) {
      part = TX.parser._show_parens(part, store).split(_DEC).join(",");
      part = part.replace(_RE_NOTE_PAREN, " ");
      if (part.includes(":")) {                     // 'Vitamin B1: 15 mg' -> 'Vitamin B1'
        const i = part.indexOf(":");
        const left = part.slice(0, i), right = part.slice(i + 1);
        part = _RE_DIGIT.test(right) ? left : right;
      }
      let name = part;
      const qs = find_quantities(part).slice().sort((x, y) => y.span[0] - x.span[0]);
      for (const q of qs) {
        const [a, b] = q.span;
        name = name.slice(0, a) + " " + name.slice(b);
      }
      name = clean_ws(name).replace(_RE_POTENCY_TAIL, "");
      name = py.strip(name.replace(_RE_CMP_TAIL, ""), " -.:");   // '≥' còn sót sau khi bỏ số lượng
      if (_RE_NUTRI_LABEL.test(name)) continue;  // nhãn của bảng dinh dưỡng, không phải hoạt chất
      const n = Array.from(name).length;
      if (n >= 3 && n <= 70 && _RE_HAS_LETTER.test(name) && !out.includes(name)) out.push(name);
    }
    return out;
  }

  TX.special_rules = {
    RULE_TYPE, SpecialRule, Representative,
    load_rules, load_representatives, rule_for, parse_representative, members_of,
    _RE_POTENCY_TAIL, _RE_NOTE_PAREN, _truthy, _pystr,
  };
})(globalThis.TX);
