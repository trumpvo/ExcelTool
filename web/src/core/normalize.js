/* Bản JS của src/core/normalize.py — hàm chuẩn hoá THUẦN (không I/O).
 *
 * Chuyển từng dòng theo web/CONTRACT.md §3. Lưu ý chung:
 *   - regex: \s \w \d \b của Python (Unicode) dịch bằng TX.py.WS / W / \p{Nd} / B, luôn có cờ "u".
 *   - "span" trả về là chỉ số UTF-16 của JS (để cắt chuỗi JS đúng chỗ). Python dùng chỉ số code point;
 *     hai bên chỉ khác nhau khi chuỗi có ký tự ngoài BMP (emoji…) — xem web/NOTES/core-parse.md.
 */
(function (TX) {
  "use strict";
  const { Decimal, py } = TX;
  const WS = py.WS, W = py.W, B = py.B;

  /** len() của Python: số code point. */
  function plen(s) { let n = 0; for (const _ of s) n++; return n; }

  /** Nguồn regex JS (sẽ dùng với cờ "iu") -> bản khớp chữ 'i' giống re.IGNORECASE của Python.
   *
   * Python so khớp không phân biệt hoa/thường bằng lower() từng ký tự + bảng "fixes":
   * 'i'/'I' của pattern khớp cả 'İ' (U+0130, lower()='i') và 'ı' (U+0131). Cờ i của JS dùng case folding
   * nên KHÔNG khớp hai ký tự này. Mọi chữ cái khác dùng trong pattern của dự án (Latin, tiếng Việt, µ, K, ſ)
   * thì hai bên giống nhau. Hàm này: ngoài lớp ký tự, 'i'/'I' -> [iIİı]; trong lớp ký tự có chứa i/I
   * (chữ hoặc khoảng a-z/A-Z) -> thêm İı. Bỏ qua tên nhóm (?<name>…) và các escape.
   */
  function _py_icase(src) {
    const EXTRA = "\\u0130\\u0131";
    let out = "", i = 0;
    const n = src.length;
    // đọc một escape bắt đầu ở src[j] === "\\": trả [text, codepoint|null]
    function esc(j) {
      const c = src[j + 1];
      if ((c === "p" || c === "P" || c === "k") && (src[j + 2] === "{" || src[j + 2] === "<")) {
        const close = src.indexOf(src[j + 2] === "{" ? "}" : ">", j);
        return [src.slice(j, close + 1), null];
      }
      if (c === "u" && src[j + 2] === "{") {
        const close = src.indexOf("}", j);
        return [src.slice(j, close + 1), parseInt(src.slice(j + 3, close), 16)];
      }
      if (c === "u") return [src.slice(j, j + 6), parseInt(src.slice(j + 2, j + 6), 16)];
      if (c === "x") return [src.slice(j, j + 4), parseInt(src.slice(j + 2, j + 4), 16)];
      if (/[dDsSwWbB]/.test(c)) return [src.slice(j, j + 2), null];
      return [src.slice(j, j + 2), c.codePointAt(0)];
    }
    const hasI = (lo, hi) => (lo <= 0x69 && 0x69 <= hi) || (lo <= 0x49 && 0x49 <= hi);
    while (i < n) {
      const c = src[i];
      if (c === "\\") { const [t] = esc(i); out += t; i += t.length; continue; }
      if (c === "(" && src.startsWith("(?<", i) && src[i + 3] !== "=" && src[i + 3] !== "!") {
        const close = src.indexOf(">", i);
        out += src.slice(i, close + 1); i = close + 1; continue;
      }
      if (c === "[") {
        let j = i + 1, body = "", touch = false;
        if (src[j] === "^") { body += "^"; j++; }
        while (j < n && src[j] !== "]") {
          let t, cp;
          if (src[j] === "\\") [t, cp] = esc(j);
          else { cp = src.codePointAt(j); t = String.fromCodePoint(cp); }
          j += t.length; body += t;
          if (src[j] === "-" && src[j + 1] !== "]" && cp !== null) {
            let t2, cp2;
            if (src[j + 1] === "\\") [t2, cp2] = esc(j + 1);
            else { cp2 = src.codePointAt(j + 1); t2 = String.fromCodePoint(cp2); }
            body += "-" + t2; j += 1 + t2.length;
            if (cp2 !== null && hasI(cp, cp2)) touch = true;
          } else if (cp !== null && hasI(cp, cp)) touch = true;
        }
        out += "[" + body + (touch ? EXTRA : "") + "]";
        i = j + 1;
        continue;
      }
      if (c === "i" || c === "I") { out += "[iI" + EXTRA + "]"; i++; continue; }
      out += c; i++;
    }
    return out;
  }
  /** new RegExp với cờ kiểu Python: có "i" thì áp _py_icase; luôn thêm "u". */
  function _re(src, flags = "") {
    return new RegExp(flags.includes("i") ? _py_icase(src) : src, flags + "u");
  }

  // ---------------------------------------------------------------
  // Khoảng trắng & ký tự ẩn
  // ---------------------------------------------------------------
  // normalize.py: _INVISIBLE  (zero-width space/non-joiner/joiner, BOM)
  const _INVISIBLE = "​‌‍﻿";
  const _RE_INVISIBLE = /[​‌‍﻿]/gu;
  const _RE_WS_RUN = new RegExp(`[${WS}]+`, "gu");

  // normalize.py: clean_ws
  function clean_ws(s) {
    if (s === null || s === undefined) return "";
    s = String(s).replace(/\xa0/g, " ").replace(_RE_INVISIBLE, "");
    return py.strip(s.replace(_RE_WS_RUN, " "));
  }

  // unicodedata.combining(c) != 0  (bảng sinh từ Python 3.9 / Unicode 13.0)
  const _COMBINING = "\\u{300}-\\u{34E}\\u{350}-\\u{36F}\\u{483}-\\u{487}\\u{591}-\\u{5BD}\\u{5BF}\\u{5C1}-\\u{5C2}" +
    "\\u{5C4}-\\u{5C5}\\u{5C7}\\u{610}-\\u{61A}\\u{64B}-\\u{65F}\\u{670}\\u{6D6}-\\u{6DC}\\u{6DF}-\\u{6E4}" +
    "\\u{6E7}-\\u{6E8}\\u{6EA}-\\u{6ED}\\u{711}\\u{730}-\\u{74A}\\u{7EB}-\\u{7F3}\\u{7FD}\\u{816}-\\u{819}" +
    "\\u{81B}-\\u{823}\\u{825}-\\u{827}\\u{829}-\\u{82D}\\u{859}-\\u{85B}\\u{8D3}-\\u{8E1}\\u{8E3}-\\u{8FF}" +
    "\\u{93C}\\u{94D}\\u{951}-\\u{954}\\u{9BC}\\u{9CD}\\u{9FE}\\u{A3C}\\u{A4D}\\u{ABC}\\u{ACD}\\u{B3C}\\u{B4D}" +
    "\\u{BCD}\\u{C4D}\\u{C55}-\\u{C56}\\u{CBC}\\u{CCD}\\u{D3B}-\\u{D3C}\\u{D4D}\\u{DCA}\\u{E38}-\\u{E3A}" +
    "\\u{E48}-\\u{E4B}\\u{EB8}-\\u{EBA}\\u{EC8}-\\u{ECB}\\u{F18}-\\u{F19}\\u{F35}\\u{F37}\\u{F39}\\u{F71}-\\u{F72}" +
    "\\u{F74}\\u{F7A}-\\u{F7D}\\u{F80}\\u{F82}-\\u{F84}\\u{F86}-\\u{F87}\\u{FC6}\\u{1037}\\u{1039}-\\u{103A}" +
    "\\u{108D}\\u{135D}-\\u{135F}\\u{1714}\\u{1734}\\u{17D2}\\u{17DD}\\u{18A9}\\u{1939}-\\u{193B}" +
    "\\u{1A17}-\\u{1A18}\\u{1A60}\\u{1A75}-\\u{1A7C}\\u{1A7F}\\u{1AB0}-\\u{1ABD}\\u{1ABF}-\\u{1AC0}\\u{1B34}" +
    "\\u{1B44}\\u{1B6B}-\\u{1B73}\\u{1BAA}-\\u{1BAB}\\u{1BE6}\\u{1BF2}-\\u{1BF3}\\u{1C37}\\u{1CD0}-\\u{1CD2}" +
    "\\u{1CD4}-\\u{1CE0}\\u{1CE2}-\\u{1CE8}\\u{1CED}\\u{1CF4}\\u{1CF8}-\\u{1CF9}\\u{1DC0}-\\u{1DF9}" +
    "\\u{1DFB}-\\u{1DFF}\\u{20D0}-\\u{20DC}\\u{20E1}\\u{20E5}-\\u{20F0}\\u{2CEF}-\\u{2CF1}\\u{2D7F}" +
    "\\u{2DE0}-\\u{2DFF}\\u{302A}-\\u{302F}\\u{3099}-\\u{309A}\\u{A66F}\\u{A674}-\\u{A67D}\\u{A69E}-\\u{A69F}" +
    "\\u{A6F0}-\\u{A6F1}\\u{A806}\\u{A82C}\\u{A8C4}\\u{A8E0}-\\u{A8F1}\\u{A92B}-\\u{A92D}\\u{A953}\\u{A9B3}" +
    "\\u{A9C0}\\u{AAB0}\\u{AAB2}-\\u{AAB4}\\u{AAB7}-\\u{AAB8}\\u{AABE}-\\u{AABF}\\u{AAC1}\\u{AAF6}\\u{ABED}" +
    "\\u{FB1E}\\u{FE20}-\\u{FE2F}\\u{101FD}\\u{102E0}\\u{10376}-\\u{1037A}\\u{10A0D}\\u{10A0F}" +
    "\\u{10A38}-\\u{10A3A}\\u{10A3F}\\u{10AE5}-\\u{10AE6}\\u{10D24}-\\u{10D27}\\u{10EAB}-\\u{10EAC}" +
    "\\u{10F46}-\\u{10F50}\\u{11046}\\u{1107F}\\u{110B9}-\\u{110BA}\\u{11100}-\\u{11102}\\u{11133}-\\u{11134}" +
    "\\u{11173}\\u{111C0}\\u{111CA}\\u{11235}-\\u{11236}\\u{112E9}-\\u{112EA}\\u{1133B}-\\u{1133C}\\u{1134D}" +
    "\\u{11366}-\\u{1136C}\\u{11370}-\\u{11374}\\u{11442}\\u{11446}\\u{1145E}\\u{114C2}-\\u{114C3}" +
    "\\u{115BF}-\\u{115C0}\\u{1163F}\\u{116B6}-\\u{116B7}\\u{1172B}\\u{11839}-\\u{1183A}\\u{1193D}-\\u{1193E}" +
    "\\u{11943}\\u{119E0}\\u{11A34}\\u{11A47}\\u{11A99}\\u{11C3F}\\u{11D42}\\u{11D44}-\\u{11D45}\\u{11D97}" +
    "\\u{16AF0}-\\u{16AF4}\\u{16B30}-\\u{16B36}\\u{16FF0}-\\u{16FF1}\\u{1BC9E}\\u{1D165}-\\u{1D169}" +
    "\\u{1D16D}-\\u{1D172}\\u{1D17B}-\\u{1D182}\\u{1D185}-\\u{1D18B}\\u{1D1AA}-\\u{1D1AD}\\u{1D242}-\\u{1D244}" +
    "\\u{1E000}-\\u{1E006}\\u{1E008}-\\u{1E018}\\u{1E01B}-\\u{1E021}\\u{1E023}-\\u{1E024}\\u{1E026}-\\u{1E02A}" +
    "\\u{1E130}-\\u{1E136}\\u{1E2EC}-\\u{1E2EF}\\u{1E8D0}-\\u{1E8D6}\\u{1E944}-\\u{1E94A}";
  const _RE_COMBINING = new RegExp(`[${_COMBINING}]`, "gu");

  // normalize.py: strip_accents
  function strip_accents(s) {
    s = s.replace(/đ/g, "d").replace(/Đ/g, "D");
    return s.normalize("NFD").replace(_RE_COMBINING, "");
  }

  const _RE_NK_PUNCT = new RegExp(`[^${W}${WS}%/.+\\-]`, "gu");

  // normalize.py: norm_key
  function norm_key(s) {
    s = clean_ws(s);
    if (!s) return "";
    s = s.normalize("NFKC");
    s = strip_accents(s).toLowerCase();
    s = s.replace(_RE_NK_PUNCT, " ");
    return py.strip(s.replace(_RE_WS_RUN, " "));
  }

  // ---------------------------------------------------------------
  // Đơn vị
  // ---------------------------------------------------------------
  const D = (v) => new Decimal(v);
  // normalize.py: UNIT_FAMILIES  (family -> {đơn vị chuẩn: hệ số quy về base}); thứ tự khoá = Python
  const UNIT_FAMILIES = {
    mass: { mcg: D(1), mg: D(1000), g: D(10).pow(6), kg: D(10).pow(9) },
    volume: { ml: D(1), l: D(1000) },
    iu: { iu: D(1) },
    percent: { "%": D(1) },
    dose: { "nhát xịt": D(1), "liều": D(1), "viên": D(1) },
  };

  // normalize.py: UNIT_ALIASES
  const UNIT_ALIASES = {
    "µg": "mcg", "ug": "mcg", "μg": "mcg", "microgram": "mcg", "mcg": "mcg",
    "mg": "mg", "miligram": "mg", "milligram": "mg",
    "g": "g", "gam": "g", "gr": "g", "gram": "g",
    "kg": "kg",
    "ml": "ml", "mL": "ml", "millilit": "ml", "mililit": "ml",
    "l": "l", "lit": "l", "litre": "l", "liter": "l",
    "iu": "iu", "ui": "iu", "đvqt": "iu",
    "%": "%",
  };

  UNIT_FAMILIES.usp = { usp: D(1) };
  Object.assign(UNIT_ALIASES, { "usp unit": "usp", "usp units": "usp", "usp": "usp" });
  UNIT_FAMILIES.unit = { u: D(1) };
  UNIT_ALIASES.u = "u";

  UNIT_FAMILIES.mole = { mmol: D(1), mol: D(1000), umol: D("0.001") };
  Object.assign(UNIT_ALIASES, { "mmol": "mmol", "mol": "mol", "umol": "umol", "µmol": "umol" });

  function _re_escape(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

  // normalize.py: _UNIT_PATTERN  (đơn vị dài đứng trước; sort ổn định như sorted(reverse=True))
  const _UNIT_PATTERN = Object.keys(UNIT_ALIASES).map(_re_escape)
    .sort((a, b) => plen(b) - plen(a)).join("|");

  // normalize.py: SCALE_WORDS
  const SCALE_WORDS = {
    "nghìn": D(10).pow(3), "ngàn": D(10).pow(3),
    "triệu": D(10).pow(6), "tỷ": D(10).pow(9),
    "tỉ": D(10).pow(9),
  };

  const _has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  // normalize.py: normalize_unit
  function normalize_unit(u) {
    if (!u) return null;
    const key = py.rstrip(clean_ws(u).toLowerCase(), ".");
    return _has(UNIT_ALIASES, key) ? UNIT_ALIASES[key] : null;
  }

  // normalize.py: unit_family
  function unit_family(unit) {
    if (!unit) return null;
    for (const fam of Object.keys(UNIT_FAMILIES)) {
      if (_has(UNIT_FAMILIES[fam], unit)) return fam;
    }
    return null;
  }

  // normalize.py: to_base  -> [amount, base_unit]
  function to_base(amount, unit) {
    if (amount === null || amount === undefined || !unit) return [null, null];
    const fam = unit_family(unit);
    if (fam === null) return [null, null];
    const base_unit = Object.keys(UNIT_FAMILIES[fam])[0];
    return [amount.times(UNIT_FAMILIES[fam][unit]), base_unit];
  }

  // ---------------------------------------------------------------
  // Số — phần nguy hiểm nhất
  // ---------------------------------------------------------------
  const W_MIXED_SEP = "AMBIGUOUS_MIXED_SEPARATOR";
  const W_THREE_DIGIT = "AMBIGUOUS_3DIGIT_AFTER_COMMA";
  const W_NOT_A_NUMBER = "NOT_A_NUMBER";

  // Chữ số Unicode (Nd) -> ASCII: Decimal()/int() của Python nhận mọi chữ số Nd.
  // Mã của chữ số 0 trong từng khối Nd (Unicode 13.0, sinh từ Python).
  const _ND_ZEROS = [0x30, 0x660, 0x6F0, 0x7C0, 0x966, 0x9E6, 0xA66, 0xAE6, 0xB66, 0xBE6, 0xC66, 0xCE6,
    0xD66, 0xDE6, 0xE50, 0xED0, 0xF20, 0x1040, 0x1090, 0x17E0, 0x1810, 0x1946, 0x19D0, 0x1A80, 0x1A90,
    0x1B50, 0x1BB0, 0x1C40, 0x1C50, 0xA620, 0xA8D0, 0xA900, 0xA9D0, 0xA9F0, 0xAA50, 0xABF0, 0xFF10,
    0x104A0, 0x10D30, 0x11066, 0x110F0, 0x11136, 0x111D0, 0x112F0, 0x11450, 0x114D0, 0x11650, 0x116C0,
    0x11730, 0x118E0, 0x11950, 0x11C50, 0x11D50, 0x11DA0, 0x16A60, 0x16B50, 0x1D7CE, 0x1D7D8, 0x1D7E2,
    0x1D7EC, 0x1D7F6, 0x1E140, 0x1E2F0, 0x1E950, 0x1FBF0];
  const _RE_NONASCII_ND = /[^\x00-\x7f]/u;
  function _ascii_digits(s) {
    if (!_RE_NONASCII_ND.test(s)) return s;
    let out = "";
    for (const c of s) {
      const cp = c.codePointAt(0);
      let rep = c;
      if (cp > 0x7f && /\p{Nd}/u.test(c)) {
        for (const z of _ND_ZEROS) if (cp >= z && cp < z + 10) { rep = String(cp - z); break; }
      }
      out += rep;
    }
    return out;
  }

  // Decimal(str) của Python: khoảng trắng hai đầu, dấu, '_' giữa chữ số, số mũ, Inf/NaN.
  // Trả null khi Python ném InvalidOperation.
  const _RE_PY_DEC = /^[+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?$/;
  const _RE_PY_INF = /^([+-]?)(?:inf|infinity)$/i;
  const _RE_PY_NAN = /^[+-]?s?nan\d*$/i;
  function _py_decimal(s) {
    s = py.strip(_ascii_digits(String(s)));
    if (_RE_PY_DEC.test(s)) return new Decimal(s.replace(/_/g, ""));
    const mi = _RE_PY_INF.exec(s);
    if (mi) return new Decimal(mi[1] === "-" ? -Infinity : Infinity);
    if (_RE_PY_NAN.test(s)) return new Decimal(NaN);
    return null;
  }

  const _count = (s, ch) => s.split(ch).length - 1;

  // normalize.py: parse_number  -> [Decimal|null, warnings[]]
  function parse_number(token) {
    const warns = [];
    let s = clean_ws(token).replace(/ /g, "");
    if (!s) return [null, [W_NOT_A_NUMBER]];

    const n_comma = _count(s, ","), n_dot = _count(s, ".");

    if (n_comma && n_dot) {
      warns.push(W_MIXED_SEP);
      if (s.lastIndexOf(",") > s.lastIndexOf(".")) s = s.replace(/\./g, "").replace(/,/g, ".");
      else s = s.replace(/,/g, "");
    } else if (n_comma > 1) {
      return [null, [W_NOT_A_NUMBER]];
    } else if (n_comma === 1) {
      const [int_part, frac] = s.split(",");
      if (plen(frac) === 3 && py.lstrip(int_part, "0") !== "") warns.push(W_THREE_DIGIT);
      s = s.replace(/,/g, ".");
    }

    if (n_dot > 1) return [null, [W_NOT_A_NUMBER]];

    const d = _py_decimal(s);
    if (d === null) return [null, [W_NOT_A_NUMBER]];
    return [d, warns];
  }

  // normalize.py: _QTY_RE
  const _QTY_SRC = `(?<num>\\p{Nd}[\\p{Nd}.,]*)[${WS}]*` +
    `(?<scale>nghìn|ngàn|triệu|tỷ|tỉ)?[${WS}]*` +
    `(?<unit>${_UNIT_PATTERN})(?![a-zA-Z])`;
  const _QTY_RE = _re(_QTY_SRC, "gi");
  const _RE_IU_THOUSANDS = /^(?:\p{Nd}{1,3}(?:,\p{Nd}{3})+)$/u;

  // normalize.py: find_quantities  -> [{amount, unit, raw, span:[a,b], warnings}]
  function find_quantities(text) {
    const out = [];
    const re = new RegExp(_QTY_RE.source, _QTY_RE.flags);
    for (const m of (text || "").matchAll(re)) {
      const unit = normalize_unit(m.groups.unit);
      const raw_num = m.groups.num;
      const fam = unit_family(unit);
      let amount, warns;
      if (fam === "iu" && _RE_IU_THOUSANDS.test(raw_num)) {
        amount = _py_decimal(raw_num.replace(/,/g, ""));
        warns = [];
      } else {
        [amount, warns] = parse_number(raw_num);
        if (warns.includes(W_THREE_DIGIT) && ["mass", "volume", "percent", "mole"].includes(fam)) {
          warns = warns.filter((w) => w !== W_THREE_DIGIT);
        }
      }
      if (amount === null || unit === null) continue;
      const scale = m.groups.scale;
      if (scale) amount = amount.times(SCALE_WORDS[scale.toLowerCase()]);
      out.push({ amount, unit, raw: py.strip(m[0]), span: [m.index, m.index + m[0].length], warnings: warns });
    }
    return out;
  }

  // normalize.py: amounts_equal
  function amounts_equal(a, ua, b, ub) {
    if (a === null || a === undefined || b === null || b === undefined || !ua || !ub) return false;
    const fa = unit_family(ua), fb = unit_family(ub);
    if (fa === null || fb === null || fa !== fb) return false;
    const [va] = to_base(a, ua);
    const [vb] = to_base(b, ub);
    return va !== null && vb !== null && va.eq(vb);
  }

  // ---------------------------------------------------------------
  // Biến thể CÁCH VIẾT của tên hoạt chất
  // ---------------------------------------------------------------
  // normalize.py: SALT_SUFFIXES
  const SALT_SUFFIXES = [
    "hydroclorid", "hydrochlorid", "hydrochloride", "clorid", "chloride",
    "dihydroclorid", "dihydrochlorid", "dihydrochloride",
    "natri", "kali", "calci", "magnesi", "sodium", "potassium",
    "sulfat", "sulfate", "phosphat", "phosphate", "besilat", "besylate",
    "maleat", "maleate", "mesilat", "mesylate", "tartrat", "tartrate",
    "succinat", "succinate", "fumarat", "fumarate", "acetat", "acetate",
    "citrat", "citrate", "nitrat", "nitrate", "oxalat", "stearat",
    "lactat", "lactate", "gluconat", "bromid", "bromide", "iodid",
    "monohydrat", "dihydrat", "trihydrat", "heptahydrat", "hydrat",
    "monohydrate", "dihydrate", "trihydrate", "arginine", "arginin",
    "propanediol", "trihydrate",
  ];
  // normalize.py: _SALT_RE
  const _SALT_RE = _re(`[${WS}]+(?:` +
    [...SALT_SUFFIXES].sort((a, b) => plen(b) - plen(a)).join("|") + `)${B}`, "gi");

  const _RE_Y_BETWEEN = /(?<=[a-z])y(?=[a-z])/gu;
  const _RE_REPEAT = /([^\n])\1+/gu;
  const _RE_E_END = new RegExp(`e${B}`, "gu");
  const _RE_NON_ALNUM = /[^a-z0-9 ]/gu;

  // normalize.py: vn_latin_key
  function vn_latin_key(s) {
    let k = norm_key(s);
    if (!k) return "";
    k = k.split("ph").join("f");
    k = k.replace(_RE_Y_BETWEEN, "i");
    k = k.replace(_RE_REPEAT, "$1");
    k = k.replace(_RE_E_END, "");
    k = k.replace(_RE_NON_ALNUM, " ");
    return py.strip(k.replace(_RE_WS_RUN, " "));
  }

  // normalize.py: strip_salt
  function strip_salt(s) {
    const k = norm_key(s);
    if (!k) return "";
    const out = py.strip(k.replace(_SALT_RE, ""));
    return plen(out) >= 4 ? out : k;
  }

  // normalize.py: base_key
  function base_key(s) {
    return vn_latin_key(strip_salt(s));
  }

  TX.normalize = {
    _INVISIBLE, clean_ws, strip_accents, norm_key,
    UNIT_FAMILIES, UNIT_ALIASES, _UNIT_PATTERN, SCALE_WORDS,
    normalize_unit, unit_family, to_base,
    W_MIXED_SEP, W_THREE_DIGIT, W_NOT_A_NUMBER,
    parse_number, _QTY_RE, find_quantities, amounts_equal,
    SALT_SUFFIXES, _SALT_RE, vn_latin_key, strip_salt, base_key,
    // tiện ích dùng chung cho các module JS khác (không có trong Python)
    _plen: plen, _py_decimal, _re_escape, _py_icase, _re,
  };
})(globalThis.TX);
