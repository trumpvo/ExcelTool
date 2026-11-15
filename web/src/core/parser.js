/* Bản JS của src/core/parser.py — bóc cột hoạt chất + hàm lượng thành cấu trúc.
 *
 * Chuyển từng hàm theo đúng thứ tự file Python (web/CONTRACT.md §3).
 *
 * Quy ước regex:
 *   - Mỗi RE_* xuất ra là RegExp KHÔNG có cờ g (dùng như pattern đã compile của Python: .exec/.test).
 *     Cần re.sub / finditer thì dùng bản có cờ g: TX.parser._g(RE_X) (cache sẵn, an toàn với replace/matchAll).
 *   - Python \s -> S, \d -> \p{Nd}, \w -> [W], \b -> B, '.' -> [^\n], '$' -> (?=\n?$) (Python '$' khớp cả
 *     trước '\n' cuối chuỗi), re.IGNORECASE -> cờ "iu".
 *   - Chỉ số (span, m.index) là UTF-16 của JS; mọi phép cắt chuỗi dùng cùng hệ chỉ số đó nên kết quả
 *     giống Python. len() của Python (code point) dùng _plen.
 */
(function (TX) {
  "use strict";
  const { Decimal, py } = TX;
  const M = TX.models;
  const { BASIS_AS_STATED, BASIS_BASE, BASIS_SALT, Equivalent, Ingredient, ParsedRow,
    TIER_EMPTY, TIER_FREEFORM, TIER_MULTI } = M;
  const N = TX.normalize;
  const { _UNIT_PATTERN, clean_ws, find_quantities, norm_key, normalize_unit, parse_number,
    unit_family, amounts_equal, to_base, _plen, _py_decimal, _re } = N;
  const { classify } = TX.tiering;

  // ---- mảnh regex tương đương Python
  const S = `[${py.WS}]`;          // \s
  const Wc = `[${py.W}]`;          // \w
  const B = py.B;                  // \b
  const Dg = "\\p{Nd}";            // \d
  const NUM = `${Dg}[${Dg}.,]*`;   // \d[\d.,]*
  const DOT = "[^\\n]";            // .
  const END = "(?=\\n?$)";         // $  (không MULTILINE)
  const R = (src, flags = "") => _re(src, flags);   // cờ "i" -> khớp chữ i như Python (xem normalize._py_icase)

  const _gcache = new WeakMap();
  /** Bản có cờ g của một RegExp (cho replace/matchAll/split — các hàm này không phụ thuộc lastIndex cũ). */
  function _g(re) {
    let g = _gcache.get(re);
    if (!g) { g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"); _gcache.set(re, g); }
    return g;
  }
  /** re.sub(pattern, repl, s) của Python (thay hết). repl là chuỗi literal hoặc hàm(m) với m là mảng match JS. */
  function _sub(re, repl, s) {
    if (typeof repl === "function") {
      return s.replace(_g(re), (...args) => {
        const hasGroups = typeof args[args.length - 1] === "object" && args[args.length - 1] !== null;
        const m = args.slice(0, hasGroups ? -3 : -2);
        m.index = args[args.length - (hasGroups ? 3 : 2)];
        m.groups = hasGroups ? args[args.length - 1] : undefined;
        return repl(m);
      });
    }
    return s.replace(_g(re), () => repl);
  }
  /** str.replace(old, new) của Python (thay mọi chỗ, không hiểu '$'). */
  const _replace_all = (s, a, b) => s.split(a).join(b);
  /** Cắt bỏ các cụm số lượng theo span, từ phải sang trái (sorted(key=-span[0])). */
  function _cut_spans(s, qs) {
    for (const q of [...qs].sort((x, y) => y.span[0] - x.span[0])) {
      const [a, b] = q.span;
      s = s.slice(0, a) + " " + s.slice(b);
    }
    return s;
  }
  const _ns = (v) => (v === undefined ? null : v);
  /** f"{x}" của Python cho chuỗi/None. */
  const _pystr = (v) => (v === null || v === undefined ? "None" : String(v));

  // parser.py: DEC
  const DEC = "\x00DEC\x00";

  // parser.py: RE_CONC  "500mg/5ml", "200mcg/liều", "12,380g/gói 20g", "0,064% x 30g"
  const RE_CONC = R(
    `^(?<num>${DOT}*?${NUM}${S}*(?:${_UNIT_PATTERN}))` +
    `${S}*[/x×]${S}*` +
    `(?<den>${DOT}+)${END}`, "i");

  // parser.py: RE_SALT_PAREN
  const RE_SALT_PAREN = R(`\\(${S}*(?:dưới${S}+)?dạng${S}+(?<salt>[^)]+?)${S}*\\)`, "i");
  // parser.py: RE_EQUIV_PAREN
  const RE_EQUIV_PAREN = R(`\\(${S}*tương${S}*[đd]?[ưu]?[ơo]?ng|\\(${S}*tương${S}*ứng`, "i");
  // parser.py: RE_PAREN
  const RE_PAREN = R(`\\(([^()]*)\\)`);
  // parser.py: RE_EQUIV_BARE  "647mg/ml tương đương Iod 300mg/ml"
  const RE_EQUIV_BARE = R(
    `${S}*(?:tương${S}*[đd][uư]?[ơo]?ng|tương${S}*ứng(?:${S}+với)?|t[uư][ơo]ng${S}*đ[uư][ơo]ng)${S}+` +
    `(?<rest>${DOT}+)${END}`, "i");

  // parser.py: UNIT_WORDS
  const UNIT_WORDS = new Set(["mg", "mcg", "g", "kg", "ml", "l", "iu", "ui", "mmol", "µg", "ug"]);

  // parser.py: PACKAGING_WORDS
  const PACKAGING_WORDS = new Set([
    "gói", "viên", "ống", "lọ", "chai", "tuýp", "hộp", "vỉ", "túi", "bơm",
    "liều", "nhát", "xịt", "nang", "nén", "bao", "phim",
  ]);

  // cảnh báo
  const W_COUNT_MISMATCH = "COUNT_MISMATCH";
  const W_NO_QUANTITY = "NO_QUANTITY";
  const W_NO_NAME = "NO_NAME";
  const W_COLUMN_CONFLICT = "COLUMN_CONFLICT";
  const W_AMOUNT_FROM_STRENGTH = "AMOUNT_FROM_STRENGTH_COLUMN";
  const W_SLASH_AMBIGUOUS = "SLASH_AMBIGUOUS";
  const W_TIER_D = "TIER_D_NEEDS_REVIEW";
  const W_PACK_EXTRACTED = "PACK_SIZE_EXTRACTED";

  // parser.py: RE_PACK_TAIL
  const RE_PACK_TAIL = R(`${S}*[;,\\-–]${S}*${END}`);

  // ---------------------------------------------------------------
  // tách chuỗi
  // ---------------------------------------------------------------
  const _RE_PROTECT = R(`(?<=${Dg}),(?=${Dg})`);

  // parser.py: _protect
  function _protect(text) {
    return _sub(_RE_PROTECT, DEC, text);
  }

  // parser.py: _unprotect
  function _unprotect(text) {
    return _replace_all(text, DEC, ",");
  }

  const _RE_100_G_ML = R(`^${S}*100${S}*(?:g|ml)${B}`, "i");
  const _RE_PACK_WORD_DEN = R(`${B}(gói|viên|ống|lọ|chai|tuýp|hộp|vỉ|túi)${B}`, "i");

  // parser.py: split_concentration  -> [tử số, mẫu số | null]
  function split_concentration(text) {
    const m = RE_CONC.exec(clean_ws(text));
    if (!m) return [text, null];
    const num = py.strip(m.groups.num), den = py.strip(m.groups.den);
    const den_q = find_quantities(den);
    if (den_q.length) {
      const du = den_q[0].unit;
      const nq = find_quantities(num);
      if (nq.length && unit_family(nq[0].unit) === unit_family(du)
          && unit_family(du) === "mass"
          && !_RE_100_G_ML.test(den)
          && !_RE_PACK_WORD_DEN.test(den)) {
        return [text, null];
      }
      return [num, den_q[0]];
    }
    const bare = normalize_unit(den);
    if (bare && ["mass", "volume"].includes(unit_family(bare))) {
      return [num, { amount: new Decimal(1), unit: bare, raw: den, warnings: [] }];
    }
    return [num, null];
  }

  // parser.py: _DOSE_WORDS
  const _DOSE_WORDS = `(?:liều${S}+xịt|nhát${S}+xịt|lần${S}+xịt|liều|nhát|xịt|miếng${S}+dán|miếng|` +
    `viên|gói|ống|lọ|chai|tuýp|hộp|vỉ|túi|bơm)`;
  // parser.py: RE_DOSE_DEN
  const RE_DOSE_DEN = R(`${S}*/${S}*` + _DOSE_WORDS + `${B}(?!${S}*${Dg})`, "i");

  // parser.py: _strip_dose_den
  function _strip_dose_den(text) {
    return clean_ws(_sub(RE_DOSE_DEN, " ", text || ""));
  }

  const _RE_ANY_PAREN = R(`\\([^()]*\\)`);
  const _RE_PLACEHOLDER = R(`\\x01(${Dg}+)\\x01`);

  // parser.py: _hide_parens  -> [text, store]
  function _hide_parens(text) {
    const store = [];
    const out = _sub(_RE_ANY_PAREN, (m) => {
      store.push(m[0]);
      return `\x01${store.length - 1}\x01`;
    }, text);
    return [out, store];
  }

  // parser.py: _show_parens
  function _show_parens(text, store) {
    return _sub(_RE_PLACEHOLDER, (m) => {
      const k = _py_decimal(m[1]).toNumber();
      if (!(k < store.length)) throw new Error(`IndexError: list index out of range (${k})`);
      return store[k];
    }, text);
  }

  const _RE_LEAD_UNIT_TOK = R(`^${S}*([A-Za-zµ]+)`);

  // parser.py: _slash_is_clear
  function _slash_is_clear(parts, fams) {
    if (fams.length && fams[0] === null && fams.slice(1).some((f) => !!f)) return true;
    const pack = new Set([...PACKAGING_WORDS].map(norm_key));
    for (const p of parts.slice(1)) {
      const m = _RE_LEAD_UNIT_TOK.exec(p);
      if (!m) return false;
      const tok = m[1];
      const u = normalize_unit(tok);
      if (u && ["mass", "volume"].includes(unit_family(u))) continue;
      if (pack.has(norm_key(tok))) continue;
      return false;
    }
    return true;
  }

  // parser.py: _split_slash  -> [parts, ambiguous]
  function _split_slash(text) {
    const [hidden, store] = _hide_parens(text);
    const mb = RE_EQUIV_BARE.exec(hidden);
    const [head, tail] = mb ? [hidden.slice(0, mb.index), hidden.slice(mb.index)] : [hidden, ""];
    if (!head.includes("/")) return [[text], false];
    const parts = head.split("/").filter((p) => py.strip(p));
    const fams = [];
    for (const p of parts) {
      const q = find_quantities(p);
      fams.push(q.length ? unit_family(q[0].unit) : null);
    }
    const known = fams.filter((f) => f);
    if (known.length >= 2 && new Set(known).size === 1) {
      if (parts.slice(1).every((p2) => _RE_100_G_ML.test(p2))) return [[text], false];
      parts[parts.length - 1] += tail;
      return [parts.map((p) => _show_parens(p, store)), false];
    }
    if (known.length >= 2) return [[text], false];
    return [[text], !_slash_is_clear(parts, fams)];
  }

  // parser.py: _RE_QTY_THEN_CAP — phần (?i:...) của Python được mở thành lớp ký tự hoa/thường
  // (đúng tập ký tự mà re.IGNORECASE của Python chấp nhận cho từng chữ).
  const _CI_UNITS = "(?:[mM][cC][gG]|[µμΜ][gG]|[uU][gG]|[mM][gG]|[kKK][gG]|[gG]|[mM][lL]|[lL]|" +
    "[iIİı][uU]|[uU][iIİı]|[uU][sSſ][pP]|[mM][mM][oO][lL])";
  const _RE_QTY_THEN_CAP = R(
    `[A-Za-zÀ-ỹ\\)]${S}+(?:${NUM}${S}*${_CI_UNITS})(?=${S}+[A-ZĐÀ-Ỹ])`);

  // parser.py: _split_qty_runs
  function _split_qty_runs(part) {
    const [hidden, store] = _hide_parens(part);
    const cuts = [...hidden.matchAll(_g(_RE_QTY_THEN_CAP))].map((m) => m.index + m[0].length);
    if (!cuts.length) return [part];
    const pieces = [];
    let prev = 0;
    for (const c of cuts) {
      pieces.push(py.strip(_show_parens(hidden.slice(prev, c), store)));
      prev = c;
    }
    pieces.push(py.strip(_show_parens(hidden.slice(prev), store)));
    return pieces.filter((x) => x);
  }

  const _RE_SPLIT_TOP = R(`${S}*;${S}*|${S}*\\+${S}*|${S}+và${S}+`);
  const _RE_FULL_PAREN = R(`^(?:\\(${DOT}*\\))$`);

  // parser.py: split_components  -> [parts, warnings]
  function split_components(text, top_comma = false) {
    const warns = [];
    const s = _protect(clean_ws(text));
    if (!s) return [[], warns];

    const [hidden_all, store_all] = _hide_parens(s);
    const parts = hidden_all.split(_g(_RE_SPLIT_TOP)).map((x) => _show_parens(x, store_all));
    const out = [];
    for (const p of parts) {
      const [sub, amb] = _split_slash(p);
      if (amb) warns.push(W_SLASH_AMBIGUOUS);
      out.push(...sub);
    }

    const final = [];
    for (const p of out) {
      if (p.includes(",") && !RE_PAREN.test(p)) {
        final.push(...p.split(",").filter((x) => py.strip(x)));
      } else if (p.includes(",") && top_comma) {
        const [hidden, store] = _hide_parens(p);
        if (hidden.includes(",")) {
          final.push(...hidden.split(",").filter((x) => py.strip(x)).map((x) => _show_parens(x, store)));
        } else {
          final.push(p);
        }
      } else {
        final.push(p);
      }
    }

    const res = final.filter((x) => py.strip(x, " ,;+")).map((x) => py.strip(_unprotect(x), " ,;+"));
    const merged = [];
    for (const part of res) {
      if (merged.length && _RE_FULL_PAREN.test(py.strip(part))) {
        merged[merged.length - 1] = merged[merged.length - 1] + " " + part;
      } else {
        merged.push(part);
      }
    }
    const out2 = [];
    for (const part of merged) out2.push(..._split_qty_runs(part));
    return [out2, warns];
  }

  // ---------------------------------------------------------------
  // bóc một thành phần
  // ---------------------------------------------------------------
  const _RE_PER_NEXT = R(`^${S}*(?:[A-Za-zÀ-ỹ]{1,12}${S}*)?/${S}*${END}`);
  const _RE_PER_DEN = R(`^${S}*(?:[A-Za-zÀ-ỹ]{1,12}${S}*)?/${S}*(?<den>[^;,()]+)`);

  // parser.py: _qtys_with_per  -> [[q, per_amount, per_unit], ...]
  function _qtys_with_per(text) {
    const qs = find_quantities(text);
    const out = [];
    const consumed = new Set();
    for (let k = 0; k < qs.length; k++) {
      const q = qs[k];
      if (consumed.has(k)) continue;
      const end = k + 1 < qs.length ? qs[k + 1].span[0] : text.length;
      const after = text.slice(q.span[1], end);
      let per_amount = null, per_unit = null;
      if (k + 1 < qs.length && _RE_PER_NEXT.test(after)) {
        const den = qs[k + 1];
        per_amount = den.amount; per_unit = den.unit;
        consumed.add(k + 1);
      } else {
        const m = _RE_PER_DEN.exec(after);
        if (m) {
          const den = clean_ws(m.groups.den);
          const dq = find_quantities(den);
          if (dq.length && dq[0].span[0] === 0) {
            per_amount = dq[0].amount; per_unit = dq[0].unit;
          } else {
            const bare = den ? normalize_unit(py.split_ws(den)[0]) : null;
            if (bare && ["mass", "volume"].includes(unit_family(bare))) {
              per_amount = new Decimal(1); per_unit = bare;
            }
          }
        }
      }
      out.push([q, per_amount, per_unit]);
    }
    return out;
  }

  // parser.py: _qty_with_per
  function _qty_with_per(text) {
    const r = _qtys_with_per(text);
    return r.length ? r[0] : null;
  }

  // parser.py: RE_SALT_INNER
  const RE_SALT_INNER = R(`^(?:dưới${S}+)?dạng${B}`, "i");

  const _RE_EQ_WORD = R(`tương${S}*[đd]?[ưu]?[ơo]?ng|tương${S}*ứng`, "i");
  const _RE_EQ_NAME_JUNK = R(`tương${S}*[đd]?[ưu]?[ơo]?ng|tương${S}*ứng|với|${NUM}${S}*${Wc}+`, "i");
  const _RE_X_PACK_END = R(`${S}*[x×]${S}*${NUM}${S}*${Wc}+${S}*${END}`, "i");

  // parser.py: _extract_equivalents  -> [eqs, rest]
  function _extract_equivalents(text) {
    const eqs = [];
    let rest = text;
    for (const m of [...text.matchAll(_g(RE_PAREN))]) {
      const inner = m[1];
      if (!_RE_EQ_WORD.test(inner)) continue;
      const got = _qtys_with_per(inner);
      let name = _sub(_RE_EQ_NAME_JUNK, " ", inner);
      name = _clean_equiv_name(name);
      if (got.length) {
        for (const [q, pa, pu] of got) {
          eqs.push(new Equivalent({ name: name || null, amount: q.amount, unit: q.unit, raw: m[0],
            per_amount: pa, per_unit: pu }));
        }
      }
      rest = _replace_all(rest, m[0], " ");
    }

    for (const m of [...rest.matchAll(_g(RE_PAREN))]) {
      const inner = m[1];
      if (RE_SALT_INNER.test(py.strip(inner))) continue;
      if (!find_quantities(rest.slice(0, m.index)).length) continue;
      const got = _qtys_with_per(inner);
      if (!got.length) continue;
      let name = _cut_spans(inner, find_quantities(inner));
      name = _clean_equiv_name(name) || null;
      for (const [q, pa, pu] of got) {
        eqs.push(new Equivalent({ name, amount: q.amount, unit: q.unit, raw: m[0],
          per_amount: pa, per_unit: pu }));
      }
      rest = _replace_all(rest, m[0], " ");
    }

    const mb = RE_EQUIV_BARE.exec(rest);
    if (mb) {
      let inner = mb.groups.rest;
      inner = inner.replace(_RE_X_PACK_END, "");
      const qs = find_quantities(inner);
      let name = _cut_spans(inner, qs);
      name = _clean_equiv_name(name);
      const got = _qty_with_per(inner);
      if (got) {
        const [q, pa, pu] = got;
        eqs.push(new Equivalent({ name: name || null, amount: q.amount, unit: q.unit,
          raw: py.strip(mb[0]), per_amount: pa, per_unit: pu }));
      }
      rest = rest.slice(0, mb.index);
    }

    return [eqs, clean_ws(rest)];
  }

  const _RE_EQN_SEP = R(`[/,;×]`);
  let _EQN_DROP = null;

  // parser.py: _clean_equiv_name
  function _clean_equiv_name(text) {
    const s = _sub(_RE_EQN_SEP, " ", text);
    if (_EQN_DROP === null) {
      _EQN_DROP = new Set([...[...UNIT_WORDS].map(norm_key), ...[...PACKAGING_WORDS].map(norm_key),
        "x", "voi", "va", "w", "v", "kl", "tt"]);
    }
    const words = py.split_ws(clean_ws(s)).filter((w) => !_EQN_DROP.has(norm_key(w)));
    return py.strip(clean_ws(words.join(" ")), " ,;:-");
  }

  const _RE_SALT_NAME = R(`${B}(natri|kali|calci|magnesi|hydroclorid|hydrochlorid|` +
    `besilat|besylate|maleat|mesilat|tartrate|tartrat|succinat|` +
    `sulfat|sulfate|phosphat|phosphate|fumarate|fumarat|` +
    `acetat|acetate|citrat|citrate|arginine|arginin)${B}`, "i");

  // parser.py: _decide_basis
  function _decide_basis(name, salt) {
    if (salt) return BASIS_BASE;
    if (_RE_SALT_NAME.test(name)) return BASIS_SALT;
    return BASIS_AS_STATED;
  }

  const _RE_OTHER_NAME = R(`\\(${S}*tên${S}+(?:gọi${S}+)?khác[^)]*\\)`, "i");
  const _RE_SLASH_UNIT = R(`${S}*/${S}*(?:${_UNIT_PATTERN})(?![A-Za-z])`, "i");
  const _RE_EMPTY_PAREN = R(`\\(${S}*\\)`);
  const _RE_JOIN_PREFIX = R(`^${S}*(?:cộng${S}+với|cùng${S}+với)${S}+`, "i");
  const _RE_SEROTYPE = R(`^${Dg}+[A-Za-z]?${END}`);
  let _PACK_KEYS = null;
  const _pack_keys = () => _PACK_KEYS || (_PACK_KEYS = new Set([...PACKAGING_WORDS].map(norm_key)));

  // parser.py: _clean_name
  function _clean_name(text) {
    let s = text;
    s = _cut_spans(s, find_quantities(s));
    s = _sub(RE_SALT_PAREN, " ", s);
    s = _sub(_RE_OTHER_NAME, " ", s);
    s = _sub(_RE_SLASH_UNIT, " ", s);
    s = _sub(_RE_EMPTY_PAREN, " ", s);
    s = _sub(_RE_JOIN_PREFIX, "", clean_ws(s));
    const pack = _pack_keys();
    const toks = py.split_ws(clean_ws(s));
    const words = [];
    for (let k = 0; k < toks.length; k++) {
      const w = toks[k];
      if (pack.has(norm_key(w))) {
        const nxt = k + 1 < toks.length ? toks[k + 1] : "";
        if (norm_key(w) === "tuyp" && _RE_SEROTYPE.test(nxt)) words.push(w);
        continue;
      }
      words.push(w);
    }
    return py.strip(clean_ws(words.join(" ")), " ,;:-/");
  }

  // parser.py: _strip_salt_parens  -> [chuỗi còn lại, salts]
  function _strip_salt_parens(text) {
    const salts = [];
    const out = _sub(RE_SALT_PAREN, (m) => {
      const inner = m.groups.salt;
      const qs = find_quantities(inner);
      const name = _cut_spans(inner, qs);
      salts.push({
        text: clean_ws(name),
        amount: qs.length ? qs[0].amount : null,
        unit: qs.length ? qs[0].unit : null,
      });
      return " ";
    }, text);
    return [clean_ws(out), salts];
  }

  // parser.py: _share_group_salt
  function _share_group_salt(ings) {
    const with_salt = ings.filter((i) => i.salt_form);
    if (ings.length < 2 || with_salt.length !== 1) return;
    const src = with_salt[0];
    const sk = norm_key(src.salt_form);
    if (ings.every((i) => norm_key(i.name) && sk.includes(norm_key(i.name)))) {
      for (const i of ings) {
        if (!i.salt_form) {
          i.salt_form = src.salt_form; i.salt_amount = src.salt_amount; i.salt_unit = src.salt_unit;
        }
      }
    }
  }

  // parser.py: parse_component
  function parse_component(text) {
    const raw = clean_ws(text);
    const [eqs, rest] = _extract_equivalents(raw);

    const [rest_ns, salts] = _strip_salt_parens(rest);
    const salt = salts.length ? (salts[0].text || null) : null;

    const [num_text, den] = split_concentration(rest_ns);
    const qs = find_quantities(num_text);
    const amount = qs.length ? qs[0].amount : null;
    const unit = qs.length ? qs[0].unit : null;
    const warns = qs.length ? [...qs[0].warnings] : [];

    const name = _clean_name(rest);
    if (!name) warns.push(W_NO_NAME);

    return new Ingredient({
      name, amount, unit, salt_form: salt,
      per_amount: den ? den.amount : null,
      per_unit: den ? den.unit : null,
      basis: _decide_basis(name, salt), equivalents: eqs,
      raw_span: raw, warnings: warns,
      salt_amount: salts.length ? salts[0].amount : null,
      salt_unit: salts.length ? salts[0].unit : null,
    });
  }

  // ---------------------------------------------------------------
  // hợp nhất 2 cột
  // ---------------------------------------------------------------
  // parser.py: RE_GROUP_CONC
  const RE_GROUP_CONC = R(
    `^${S}*\\((?<inner>[^()]+)\\)${S}*(?:[/x×]${S}*(?<den>${DOT}+))?${END}`);

  // parser.py: RE_PACK_X_TAIL
  const RE_PACK_X_TAIL = R(
    `${S}*(?<![A-Za-z])[x×]${S}*${NUM}${S}*` +
    `(?:ml|l|g|kg|gói|viên|ống|lọ|chai|tuýp|hộp|vỉ|túi|bơm)${S}*${END}`, "i");

  // parser.py: _pop_pack_tail  -> [text, q|null, raw]
  function _pop_pack_tail(text) {
    const t = clean_ws(text);
    const m = RE_PACK_X_TAIL.exec(t);
    if (!m) return [t, null, ""];
    const qs = find_quantities(m[0]);
    return [py.strip(t.slice(0, m.index)), qs.length ? qs[0] : null, py.strip(m[0])];
  }

  // parser.py: RE_PCT_PACK  '10% 250ml'
  const RE_PCT_PACK = R(
    `^(?<main>${DOT}*?${NUM}${S}*%)${S}+(?<pack>${NUM}${S}*(?:ml|l|g))${S}*${END}`, "i");

  // parser.py: RE_PAREN_DEN
  const RE_PAREN_DEN = R(
    `^(?<main>${DOT}*\\))${S}*/${S}*(?<den>${NUM}${S}*(?:ml|l|g|kg))${S}*${END}`, "i");

  // parser.py: _pop_paren_den  -> [text, q|null, raw]
  function _pop_paren_den(text) {
    const m = RE_PAREN_DEN.exec(text);
    if (!m) return [text, null, ""];
    const [hidden] = _hide_parens(m.groups.main);
    if (!find_quantities(hidden).length) return [text, null, ""];
    const qs = find_quantities(m.groups.den);
    return [py.strip(m.groups.main), qs.length ? qs[0] : null, py.strip(m.groups.den)];
  }

  // parser.py: RE_CONC_THEN_PCT  '2,5g/100g gel 2,5% (w/w), 30g'
  const RE_CONC_THEN_PCT = R(
    `^${S}*(?<conc>${NUM}${S}*(?:mg|mcg|µg|g)${S}*/${S}*${NUM}${S}*(?:ml|g))${S}+` +
    `(?:[^${Dg}()%;,]{0,24}?)${S}*(?<pct>${NUM}${S}*%)${S}*(?:\\([^()]*\\))?${S}*` +
    `(?:,${S}*(?<pk>${NUM}${S}*(?:ml|l|g|kg)))?${S}*${END}`, "i");

  // parser.py: RE_PCT_DASH_MASS  '4.5% - 45mg (H-HA) + ...'
  const RE_PCT_DASH_MASS = R(
    `^${S}*(?<a>${NUM}${S}*%)${S}*[-–]${S}*(?<b>${NUM}${S}*(?:mg|mcg|µg|g))(?![A-Za-z])${DOT}*${END}`, "i");

  // parser.py: RE_GROUP_PACK  '(0,3% + 0,1%); 7ml'
  const RE_GROUP_PACK = R(
    `^${S}*\\((?<inner>[^()]+)\\)${S}*[;,]${S}*(?<den>${NUM}${S}*(?:ml|l|g|kg))${S}*${END}`, "i");

  // parser.py: _set_pack
  function _set_pack(row, q, raw) {
    if (row.pack_amount !== null || row.pack_raw) return;
    if (q) { row.pack_amount = q.amount; row.pack_unit = q.unit; }
    row.pack_raw = raw;
  }

  // parser.py: _unwrap_group
  function _unwrap_group(text) {
    const m = RE_GROUP_CONC.exec(clean_ws(text));
    return m ? py.strip(m.groups.inner) : text;
  }

  const _RE_PACK_DASH = R(`${S}+[-–]${S}+(?=${Dg})`);

  // parser.py: _protect_pack_dash
  function _protect_pack_dash(text) {
    return _sub(_RE_PACK_DASH, "; ", clean_ws(text));
  }

  // parser.py: PACK_UNITS
  const PACK_UNITS = ["ml", "l", "g", "kg"];

  // parser.py: _is_pack_only
  function _is_pack_only(part) {
    const qs = find_quantities(part);
    if (qs.length !== 1 || !PACK_UNITS.includes(qs[0].unit)) return false;
    let rest = clean_ws(_replace_all(part, qs[0].raw, " "));
    const pack = _pack_keys();
    rest = py.split_ws(rest).filter((w) => !pack.has(norm_key(w))).join(" ");
    return !py.strip(rest, " ,;:-");
  }

  const _eq_key = (e) => JSON.stringify([
    e.amount === null ? null : M.dec_str(e.amount), e.unit,
    e.per_amount === null ? null : M.dec_str(e.per_amount), e.per_unit, e.alternative]);

  // parser.py: _parse_row
  function _parse_row(row_id, source_row, ingredient, strength, gate = true) {
    const ing_raw = clean_ws(ingredient), st_raw = clean_ws(strength);
    let tier = classify(ing_raw, st_raw);
    if (tier === TIER_FREEFORM && !gate) tier = TIER_MULTI;
    const row = new ParsedRow({ row_id, source_row, raw_ingredient: ing_raw, raw_strength: st_raw, tier });

    if (tier === TIER_EMPTY) {
      row.warnings.push(W_NO_NAME);
      return row;
    }
    if (tier === TIER_FREEFORM) {
      row.warnings.push(W_TIER_D);
      row.parse_source = "pending_ai";
      return row;
    }

    const [name_parts, w1] = split_components(_strip_dose_den(ing_raw), true);
    let [st_parse, pack_q, pack_raw] = _pop_pack_tail(_strip_dose_den(st_raw));
    if (!pack_raw) {
      const mp = RE_PCT_PACK.exec(st_parse);
      if (mp) {
        st_parse = py.strip(mp.groups.main);
        const pk = find_quantities(mp.groups.pack);
        pack_q = pk.length ? pk[0] : null; pack_raw = py.strip(mp.groups.pack);
      }
    }
    if (!pack_raw) {
      [st_parse, pack_q, pack_raw] = _pop_paren_den(st_parse);
    }
    if (!pack_raw) {
      const mg = RE_GROUP_PACK.exec(st_parse);
      if (mg) {
        st_parse = py.strip(mg.groups.inner);
        const gq = find_quantities(mg.groups.den);
        pack_q = gq.length ? gq[0] : null; pack_raw = py.strip(mg.groups.den);
      }
    }
    let alt = null;
    const ma = RE_PCT_DASH_MASS.exec(st_parse);
    if (ma) {
      const bq = find_quantities(ma.groups.b);
      alt = bq.length ? [bq[0], null, null] : null;
      st_parse = py.strip(ma.groups.a);
    } else {
      const mc = RE_CONC_THEN_PCT.exec(st_parse);
      if (mc) {
        const cq = _qtys_with_per(mc.groups.conc);
        alt = cq.length ? cq[0] : null;
        st_parse = py.strip(mc.groups.pct);
        if (mc.groups.pk && !pack_raw) {
          const pkq = find_quantities(mc.groups.pk);
          pack_q = pkq.length ? pkq[0] : null; pack_raw = py.strip(mc.groups.pk);
        }
      }
    }
    if (pack_raw) {
      _set_pack(row, pack_q, pack_raw);
      row.warnings.push(W_PACK_EXTRACTED);
    }
    const [st_parts, w2] = split_components(_protect_pack_dash(_unwrap_group(st_parse)), true);
    row.warnings.push(...new Set([...w1, ...w2]));

    const ings = name_parts.map((p) => parse_component(p));

    while (ings.length && st_parts.length > ings.length && _is_pack_only(st_parts[st_parts.length - 1])) {
      const pack = st_parts.pop();
      const pq = find_quantities(pack);
      _set_pack(row, pq.length ? pq[0] : null, pack);
      row.warnings.push(W_PACK_EXTRACTED);
    }

    while (ings.length && st_parts.length > ings.length && _is_pack_only(st_parts[0])) {
      const pack = st_parts.shift();
      const pq = find_quantities(pack);
      _set_pack(row, pq.length ? pq[0] : null, pack);
      row.warnings.push(W_PACK_EXTRACTED);
    }

    const st_qty = [];
    const st_eqs = [];
    const st_dens = [];
    const salt_amounts = [];
    for (const p of st_parts) {
      let [eqs, rest] = _extract_equivalents(p);
      let st_salts;
      [rest, st_salts] = _strip_salt_parens(rest);
      salt_amounts.push(...st_salts);
      rest = clean_ws(_sub(RE_PAREN, " ", rest));
      const [num_text, den] = split_concentration(rest);
      const qs = find_quantities(num_text);
      st_eqs.push(eqs);
      st_dens.push(den);
      st_qty.push(...qs);
    }

    if (ings.length) {
      if (st_eqs.length === ings.length) {
        ings.forEach((ing, k) => ing.equivalents.push(...st_eqs[k]));
      } else if (ings.length === 1) {
        for (const eqs of st_eqs) ings[0].equivalents.push(...eqs);
      }

      if (st_dens.length === ings.length) {
        ings.forEach((ing, k) => {
          const den = st_dens[k];
          if (den && ing.per_amount === null) { ing.per_amount = den.amount; ing.per_unit = den.unit; }
        });
      } else if (ings.length === 1) {
        for (const den of st_dens) {
          if (den && ings[0].per_amount === null) { ings[0].per_amount = den.amount; ings[0].per_unit = den.unit; }
        }
      }

      const missing = ings.filter((i) => i.amount === null);
      if (missing.length && st_qty.length === ings.length) {
        ings.forEach((ing, k) => {
          const q = st_qty[k];
          if (ing.amount === null) {
            ing.amount = q.amount; ing.unit = q.unit;
            ing.warnings.push(...q.warnings);
          }
        });
      } else if (missing.length && st_qty.length === missing.length) {
        missing.forEach((ing, k) => {
          const q = st_qty[k];
          ing.amount = q.amount; ing.unit = q.unit;
          ing.warnings.push(...q.warnings);
        });
      } else if (missing.length) {
        row.warnings.push(W_COUNT_MISMATCH);
      }
    }

    if (ings.length && st_qty.length && st_qty.length === ings.length) {
      ings.forEach((ing, idx) => {
        const q = st_qty[idx];
        if (ing.amount === null || q.amount === null) return;
        const same = (ing.unit === q.unit && ing.amount.eq(q.amount));
        if (same || amounts_equal(ing.amount, ing.unit, q.amount, q.unit)) return;
        ing.amount = q.amount; ing.unit = q.unit;
        if (st_dens.length === ings.length) {
          const den = st_dens[idx];
          if (den) { ing.per_amount = den.amount; ing.per_unit = den.unit; }
          else { ing.per_amount = null; ing.per_unit = null; }
        }
        ing.warnings.push(...q.warnings);
        row.warnings.push(W_AMOUNT_FROM_STRENGTH);
      });
    }

    if (!ings.some((i) => i.amount !== null)) row.warnings.push(W_NO_QUANTITY);

    if (alt !== null && ings.length === 1) {
      const [aq, apa, apu] = alt;
      ings[0].equivalents.push(new Equivalent({
        name: null, amount: aq.amount, unit: aq.unit, raw: aq.raw,
        per_amount: apa, per_unit: apu, alternative: true }));
    }

    _share_group_salt(ings);
    const sa = salt_amounts.filter((x) => x.amount !== null);
    if (sa.length === 1) {
      for (const i of ings) {
        if (i.salt_form && i.salt_amount === null) { i.salt_amount = sa[0].amount; i.salt_unit = sa[0].unit; }
      }
    }

    for (const i of ings) {
      const seen_eq = new Set(), uniq = [];
      for (const e of i.equivalents) {
        const key = _eq_key(e);
        if (!seen_eq.has(key)) { seen_eq.add(key); uniq.push(e); }
      }
      i.equivalents = uniq;
      if (i.unit === "%" && i.per_amount !== null) {
        _set_pack(row, { amount: i.per_amount, unit: i.per_unit },
          `${M.dec_str(i.per_amount)}${_pystr(i.per_unit)}`);
        i.per_amount = null; i.per_unit = null;
      }
      for (const e of i.equivalents) {
        if (e.amount !== null) {
          const fs = new Set([unit_family(e.unit), unit_family(i.unit)]);
          if (fs.size === 2 && fs.has("mass") && fs.has("mole")) e.alternative = true;
        }
        if (e.amount !== null && i.amount !== null && i.per_amount !== null) {
          const [a1] = to_base(i.amount, i.unit);
          const [p1] = to_base(i.per_amount, i.per_unit);
          if (e.per_amount !== null) {
            const [a2] = to_base(e.amount, e.unit);
            const [p2] = to_base(e.per_amount, e.per_unit);
            if (a1 !== null && p1 !== null && a2 !== null && p2 !== null && !p1.isZero() && !p2.isZero()
                && unit_family(i.unit) === unit_family(e.unit) && a1.div(p1).eq(a2.div(p2))) {
              e.alternative = true;
            }
          } else if (e.unit === "%" && i.per_amount.eq(100) && e.amount.eq(i.amount)
                     && unit_family(i.unit) === "mass") {
            e.alternative = true;
          }
        }
      }
      if (i.per_amount !== null) {
        for (const e of i.equivalents) {
          if (e.amount !== null && e.per_amount === null && unit_family(e.unit) === "mass") {
            e.per_amount = i.per_amount; e.per_unit = i.per_unit;
          }
        }
      }
    }

    row.ingredients = ings;
    row.parse_source = ings.length ? "regex" : "failed";
    return row;
  }

  // ---------------------------------------------------------------
  // Cổng tier D
  // ---------------------------------------------------------------
  const W_FREEFORM_ACCEPTED = "FREEFORM_ACCEPTED_BY_VALIDATION";

  // parser.py: RE_L_HEADER
  const RE_L_HEADER = R(`^${S}*Mỗi${S}+${DOT}{0,60}?${S}*chứa${S}*:${S}*`, "i");

  // parser.py: _BAD_NAME
  const _BAD_NAME = R(
    `${B}(chứa|mỗi|một|sau khi|hoàn nguyên|có chứa|tiêu chí|dung dịch)${B}|[:≥]`, "i");

  // ---------------------------------------------------------------
  // Chuẩn hoá MÔ TẢ DÀI trước khi bóc
  // ---------------------------------------------------------------
  // parser.py: RE_HDR_MOI
  const RE_HDR_MOI = R(
    `(?:Sau khi hoàn nguyên[^,:;]{0,40}[,:]?${S}*)?(?:Mỗi|Một)${B}(?<h>[^:;]{0,100}?)${B}` +
    `(?:có${S}+)?chứa${B}${S}*:?${S}*`, "i");
  // parser.py: RE_HDR_VIEN
  const RE_HDR_VIEN = R(`(?:^|(?<=;))${S}*Viên${S}[^:;]{0,50}:${S}*`, "i");
  // parser.py: RE_HDR_LO
  const RE_HDR_LO = R(`^${S}*${Dg}+${S}+(?:lọ|chai|ống|túi|viên)${B}[^:]{0,100}:${S}*`, "i");
  // parser.py: RE_TY_LE
  const RE_TY_LE = R(`${S}*,?${S}*tỷ lệ${S}*${Dg}+${S}*:${S}*${Dg}+${S}*${END}`, "i");
  // parser.py: RE_SENTENCE_CUT
  const RE_SENTENCE_CUT = R(`\\.${S}+(?=[A-ZĐÀ-Ỹ])`);
  // parser.py: _RE_HDR_DEN
  const _RE_HDR_DEN = R(`^${S}*(?:(${NUM})${S}*)?(ml|l|g)${B}`, "i");

  const _RE_FLAVO = R(`phân đoạn flavonoid`, "i");
  const _RE_DIOSMIN = R(`diosmin${S}*(?:${Dg}+${S}*%${S}*)?(${NUM}${S}*mg)`, "i");
  const _RE_HESPERIDIN = R(`hesperidin${S}*(?:${Dg}+${S}*%${S}*)?(${NUM}${S}*mg)`, "i");

  // parser.py: _flavonoid
  function _flavonoid(t) {
    if (!_RE_FLAVO.test(t)) return t;
    const d = _RE_DIOSMIN.exec(t);
    const h = _RE_HESPERIDIN.exec(t);
    return d && h ? `Diosmin ${d[1]}; Hesperidin ${h[1]}` : t;
  }

  // parser.py: _prepare_descriptive  -> [chuỗi sạch, [amount, unit] | null]
  function _prepare_descriptive(text) {
    let t = clean_ws(text);
    const den = [];

    t = _sub(RE_HDR_MOI, (m) => {
      if (!den.length) {
        const dm = _RE_HDR_DEN.exec(m.groups.h);
        if (dm) {
          const num = dm[1];
          const [amount] = num ? parse_number(num) : [new Decimal(1), []];
          if (amount !== null) den.push([amount, normalize_unit(dm[2])]);
        }
      }
      return " ";
    }, t);
    t = _sub(RE_HDR_VIEN, " ", t);
    const [hidden, store] = _hide_parens(t);
    t = _show_parens(_sub(RE_HDR_LO, "", hidden), store);
    t = t.split(_g(RE_SENTENCE_CUT))[0];
    t = _sub(RE_TY_LE, "", t);
    t = _flavonoid(t);
    return [clean_ws(t), den.length ? den[0] : null];
  }

  // parser.py: _apply_den
  function _apply_den(row, den) {
    for (const i of row.ingredients) {
      if (i.per_amount === null && i.amount !== null && ["mass", "mole"].includes(unit_family(i.unit))) {
        [i.per_amount, i.per_unit] = den;
      }
      if (i.per_amount !== null) {
        for (const e of i.equivalents) {
          if (e.amount !== null && e.per_amount === null && ["mass", "mole"].includes(unit_family(e.unit))) {
            e.per_amount = i.per_amount; e.per_unit = i.per_unit;
          }
        }
      }
    }
  }

  const _RE_PLACEHOLDER_ANY = R(`\\x01${Dg}+\\x01`);

  // parser.py: _count_options  -> Set<number>
  function _count_options(text) {
    const t = clean_ws(text);
    if (!t) return new Set();
    const [hidden] = _hide_parens(t);
    const no_paren = _sub(_RE_PLACEHOLDER_ANY, " ", hidden);
    const no_eq = _sub(RE_EQUIV_BARE, "", no_paren);
    const out = new Set([find_quantities(t).length, _qtys_with_per(t).length,
      find_quantities(no_eq).length, _qtys_with_per(no_eq).length]);
    out.delete(0);
    return out;
  }

  // parser.py: is_plausible
  function is_plausible(row, strength_text, ingredient_text = "") {
    if (!row.ingredients.length || !row.ingredients.every((i) => i.amount !== null)) return false;
    if (row.warnings.includes(W_COUNT_MISMATCH) || row.warnings.includes(W_NO_QUANTITY)) return false;
    for (const i of row.ingredients) {
      const n = _plen(i.name);
      if (n < 3 || n > 50 || _BAD_NAME.test(i.name)) return false;
    }
    let opts = _count_options(strength_text);
    if (!opts.size) opts = _count_options(ingredient_text);
    const n = row.ingredients.length;
    return opts.has(n) || (row.pack_amount !== null && opts.has(n + 1));
  }

  // parser.py: parse_row
  function parse_row(row_id, source_row, ingredient, strength) {
    const row = _parse_row(row_id, source_row, ingredient, strength, true);
    if (row.parse_source !== "pending_ai") return row;
    const st = clean_ws(strength), ing = clean_ws(ingredient);
    const [k_prep, k_den] = _prepare_descriptive(ing);
    const [l_prep, l_den] = _prepare_descriptive(st);
    const variants = [
      [ing, st, null],
      [ing, _sub(RE_L_HEADER, "", st), null],
      [k_prep, l_prep, k_den || l_den],
      [k_prep, st, k_den],
      [ing, l_prep, l_den],
    ];
    const den_all = k_den || l_den;
    const seen = new Set();
    for (const [k2, l2, den] of variants) {
      const key = JSON.stringify([k2, l2]);
      if (seen.has(key)) continue;
      seen.add(key);
      const alt = _parse_row(row_id, source_row, k2, l2, false);
      if (den || den_all) _apply_den(alt, den || den_all);
      if (is_plausible(alt, l2, k2)) {
        alt.raw_strength = st; alt.raw_ingredient = ing;
        alt.warnings.push(W_FREEFORM_ACCEPTED);
        return alt;
      }
    }
    return row;
  }

  TX.parser = {
    DEC, RE_CONC, RE_SALT_PAREN, RE_EQUIV_PAREN, RE_PAREN, RE_EQUIV_BARE,
    UNIT_WORDS, PACKAGING_WORDS,
    W_COUNT_MISMATCH, W_NO_QUANTITY, W_NO_NAME, W_COLUMN_CONFLICT, W_AMOUNT_FROM_STRENGTH,
    W_SLASH_AMBIGUOUS, W_TIER_D, W_PACK_EXTRACTED,
    RE_PACK_TAIL, _protect, _unprotect, split_concentration,
    _DOSE_WORDS, RE_DOSE_DEN, _strip_dose_den, _hide_parens, _show_parens,
    _slash_is_clear, _split_slash, _RE_QTY_THEN_CAP, _split_qty_runs, split_components,
    _qtys_with_per, _qty_with_per, RE_SALT_INNER, _extract_equivalents, _clean_equiv_name,
    _decide_basis, _clean_name, _strip_salt_parens, _share_group_salt, parse_component,
    RE_GROUP_CONC, RE_PACK_X_TAIL, _pop_pack_tail, RE_PCT_PACK, RE_PAREN_DEN, _pop_paren_den,
    RE_CONC_THEN_PCT, RE_PCT_DASH_MASS, RE_GROUP_PACK, _set_pack, _unwrap_group,
    _protect_pack_dash, PACK_UNITS, _is_pack_only, _parse_row,
    W_FREEFORM_ACCEPTED, RE_L_HEADER, _BAD_NAME,
    RE_HDR_MOI, RE_HDR_VIEN, RE_HDR_LO, RE_TY_LE, RE_SENTENCE_CUT, _RE_HDR_DEN,
    _flavonoid, _prepare_descriptive, _apply_den, _count_options, is_plausible, parse_row,
    // tiện ích JS (không có trong Python): bản cờ g của regex, và re.sub kiểu Python
    _g, _sub,
  };
})(globalThis.TX);
