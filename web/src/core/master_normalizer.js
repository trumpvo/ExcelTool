/* Bản JS của src/core/master_normalizer.py — chuẩn hoá ProductMaster -> MasterIngredient (+ Equivalent,
 * ParseStatus, SpecialRule).
 *
 * Khác Python: không ghi DB. normalize_master(products, rulesData, {previous, keep_reviewed, now})
 * trả { stats, tables } — tables có tên cột y như src/schema.sql. `previous` = bảng của lần chuẩn hoá
 * trước (để giữ công duyệt: dòng ReviewStatus OK/FIXED có ReviewedAt và SourceHash không đổi).
 */
(function (TX) {
  "use strict";
  const M = TX.models;
  const { py } = TX;

  // ---------------------------------------------------------------- SHA-256 thuần JS, đồng bộ
  function _utf8(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        const d = str.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }
  const _K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);

  /** hashlib.sha256(str.encode("utf-8")).hexdigest() — đồng bộ, thuần JS. */
  function sha256_hex(str) {
    const bytes = _utf8(String(str));
    const len = bytes.length;
    const nBlocks = ((len + 9 + 63) >> 6);
    const buf = new Uint8Array(nBlocks * 64);
    buf.set(bytes);
    buf[len] = 0x80;
    const bitLen = len * 8;
    const dv = new DataView(buf.buffer);
    dv.setUint32(buf.length - 8, Math.floor(bitLen / 0x100000000));
    dv.setUint32(buf.length - 4, bitLen >>> 0);
    const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const w = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let b = 0; b < nBlocks; b++) {
      for (let t = 0; t < 16; t++) w[t] = dv.getUint32(b * 64 + t * 4);
      for (let t = 16; t < 64; t++) {
        const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
      }
      let [a, bb, c, d, e, f, g, h] = H;
      for (let t = 0; t < 64; t++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + _K[t] + w[t]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & bb) ^ (a & c) ^ (bb & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = bb; bb = a; a = (t1 + t2) >>> 0;
      }
      H[0] += a; H[1] += bb; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
    return Array.from(H, (x) => x.toString(16).padStart(8, "0")).join("");
  }

  // json.dumps(obj, ensure_ascii=False) của Python (dấu phân cách ", " và ": ")
  function _json_dumps(v) {
    if (v === null || v === undefined) return "null";
    if (Array.isArray(v)) return "[" + v.map(_json_dumps).join(", ") + "]";
    if (typeof v === "string") {
      return '"' + v.replace(/[\\"\x00-\x1f]/g, (c) => {
        const m = { "\\": "\\\\", '"': '\\"', "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t" };
        return m[c] || "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0");
      }) + '"';
    }
    if (typeof v === "boolean") return v ? "true" : "false";
    if (typeof v === "number") return String(v);
    return "{" + Object.keys(v).map((k) => _json_dumps(k) + ": " + _json_dumps(v[k])).join(", ") + "}";
  }

  // --- trạng thái
  const ST_OK = "OK", ST_PENDING = "PENDING", ST_FIXED = "FIXED", ST_SKIP = "SKIP";
  const PS_OK = "OK", PS_REVIEW = "NEEDS_REVIEW", PS_NODATA = "NO_DATA";

  // Cảnh báo nào BẮT BUỘC phải có người xem (tính lúc gọi: parser/normalize nạp trước)
  function _must_review() {
    const P = TX.parser, Nz = TX.normalize;
    return new Set([P.W_COUNT_MISMATCH, P.W_COLUMN_CONFLICT, P.W_SLASH_AMBIGUOUS,
      Nz.W_MIXED_SEP, Nz.W_THREE_DIGIT, P.W_NO_NAME]);
  }

  // Đơn vị xuất hiện trong master nhưng hệ thống chưa quy đổi được
  const UNKNOWN_UNIT_HINTS = ["bào tử", "cfu", "đvqt", "ppm", "meq", "kcal"];   // mmol đã được hỗ trợ

  // Cột theo đúng thứ tự src/schema.sql
  const ING_COLS = ["ProductCode", "SeqNo", "NameRaw", "NameKey", "NameLatinKey", "NameBaseKey", "SaltForm",
    "Amount", "Unit", "AmountBase", "UnitFamily", "PerAmount", "PerUnit", "PerBase", "RatioBase",
    "Basis", "ParseSource", "Warnings", "ReviewStatus", "ReviewNote", "ReviewedBy", "ReviewedAt",
    "SourceHash", "NormalizedAt"];
  const EQ_COLS = ["ProductCode", "SeqNo", "EqNo", "NameRaw", "NameKey", "NameBaseKey", "Amount", "Unit",
    "AmountBase", "PerAmount", "PerUnit", "RatioBase", "IsAlternative", "RawText"];
  const ST_COLS = ["ProductCode", "Tier", "IngredientCount", "Status", "Reasons", "SourceHash", "NormalizedAt",
    "PackAmount", "PackUnit", "PackRaw"];
  const SP_COLS = ["ProductCode", "RuleId", "RuleType", "Members", "SkipStrength", "StrengthNote", "StrengthRaw",
    "PackAmount", "PackUnit", "Note", "AppliedAt"];
  const _rec = (cols, vals) => {
    const o = {};
    cols.forEach((c, i) => { o[c] = vals[i] === undefined ? null : vals[i]; });
    return o;
  };

  // master_normalizer.py: source_hash
  function source_hash(active_ingredient, strength) {
    const blob = `${active_ingredient || ""}\x1f${strength || ""}`;
    return sha256_hex(blob).slice(0, 32);
  }

  // master_normalizer.py: _dec
  function _dec(v) {
    return v === null || v === undefined ? null : M.dec_str(v);
  }

  // master_normalizer.py: Review
  /** Lý do một thành phần cần người xem. */
  class Review {
    constructor(reasons) { this.reasons = reasons; }
    get needed() { return this.reasons.length > 0; }
  }

  const _RE_SEROTYPE = new RegExp(
    `${py.B}(?:tuýp|type|serotype)[${py.WS}]+\\p{Nd}+[A-Za-z]?${py.B}`, "giu");
  const _RE_LONE_NUM = new RegExp(`(?<![${py.W}\\-])\\p{Nd}[\\p{Nd}.,]*(?![${py.W}\\-])`, "u");

  // master_normalizer.py: assess
  /** Quyết định thành phần này có cần người duyệt không, và vì sao. */
  function assess(ing, row, raw_text) {
    const { unit_family } = TX.normalize;
    const P = TX.parser, Nz = TX.normalize;
    const repr = TX.matcher._py_repr;
    const r = [];
    const warns = new Set([...ing.warnings, ...row.warnings]);

    if (row.tier === M.TIER_FREEFORM) r.push("Mô tả tự do (tier D) — regex không xử được");
    if (row.parse_source === "pending_ai") r.push("Chờ AI bóc tách");
    if (ing.amount === null) r.push("Không xác định được hàm lượng");
    else if (unit_family(ing.unit) === null) r.push(`Đơn vị không quy đổi được: ${repr(ing.unit)}`);

    const MUST = _must_review();
    const text = {
      [P.W_COUNT_MISMATCH]: "Số tên và số hàm lượng không khớp nhau",
      [P.W_COLUMN_CONFLICT]: "Cột hoạt chất và cột hàm lượng mâu thuẫn",
      [P.W_SLASH_AMBIGUOUS]: "Dấu '/' không rõ là nồng độ hay dấu tách",
      [Nz.W_MIXED_SEP]: "Lẫn ',' và '.' làm dấu thập phân",
      [Nz.W_THREE_DIGIT]: "Số dạng '750,000' — 750 hay 750 nghìn?",
      [P.W_NO_NAME]: "Không tách được tên hoạt chất",
    };
    for (const w of [...warns].filter((x) => MUST.has(x)).sort()) r.push(text[w]);

    const low = (raw_text || "").toLowerCase();
    for (const hint of UNKNOWN_UNIT_HINTS) {
      if (low.includes(hint)) {
        r.push(`Có đơn vị chưa hỗ trợ: ${repr(hint)}`);
        break;
      }
    }

    // tên còn lẫn số -> nhiều khả năng bóc chưa sạch (chỉ cờ khi có SỐ ĐỨNG RIÊNG)
    _RE_SEROTYPE.lastIndex = 0;
    const _nm = (ing.name || "").replace(_RE_SEROTYPE, " ");
    if (ing.name && _RE_LONE_NUM.test(_nm)) r.push(`Tên còn lẫn số: ${repr(ing.name)}`);

    // Mốc quy đổi đọc không ra giá trị -> xem từng dòng.
    if (ing.equivalents.some((e) => e.amount === null)) r.push("Có mốc quy đổi nhưng không đọc được giá trị");

    return new Review(r);
  }

  function _now_iso() {
    // datetime.now(timezone.utc).isoformat(timespec="seconds")
    return new Date().toISOString().slice(0, 19) + "+00:00";
  }

  // master_normalizer.py: normalize_master
  /** Bóc tách toàn bộ ProductMaster.
   *  products = [{ProductCode, ProductName, ActiveIngredient, Strength, SourceRow}] (thứ tự file)
   *  opts.previous = bảng lần trước ({MasterIngredient, MasterEquivalent, ...}) hoặc null
   *  opts.keep_reviewed (mặc định true): giữ kết quả người đã duyệt cho dòng có SourceHash không đổi.
   *  -> { stats, tables: {MasterIngredient, MasterEquivalent, MasterParseStatus, MasterSpecialRule} } */
  function normalize_master(products, rulesData = null, opts = {}) {
    const { norm_key, vn_latin_key, base_key, find_quantities, to_base, unit_family } = TX.normalize;
    const SR = TX.special_rules;
    const previous = opts.previous || null;
    const keep_reviewed = opts.keep_reviewed === undefined ? true : opts.keep_reviewed;
    const now = opts.now || _now_iso();

    // --- giữ công duyệt cũ: CHỈ dòng do NGƯỜI xác nhận (ReviewedAt có giá trị)
    const kept = new Map();
    const kept_eq = new Map();
    const kk = (code, seq) => `${code}\x00${seq}`;
    if (keep_reviewed && previous) {
      for (const r of previous.MasterIngredient || []) {
        if ((r.ReviewStatus === ST_OK || r.ReviewStatus === ST_FIXED)
            && r.ReviewedAt !== null && r.ReviewedAt !== undefined) {
          kept.set(kk(r.ProductCode, r.SeqNo), r);
        }
      }
      for (const e of previous.MasterEquivalent || []) {
        const k = kk(e.ProductCode, e.SeqNo);
        if (kept.has(k)) {
          if (!kept_eq.has(k)) kept_eq.set(k, []);
          kept_eq.get(k).push(_rec(EQ_COLS, EQ_COLS.map((c) => e[c])));
        }
      }
    }

    const rows = products;
    const rules = SR.load_rules(rulesData);
    const reps = SR.load_representatives(rulesData);
    const ing_recs = [], eq_recs = [], st_recs = [], sp_recs = [];
    const stats = {
      products: rows.length, special: 0, ingredients: 0, ok: 0, pending: 0,
      skip: 0, kept_reviewed: 0, equivalents: 0,
      products_ok: 0, products_review: 0, products_nodata: 0,
    };

    rows.forEach((r, i) => {
      const code = r.ProductCode;
      const ai = r.ActiveIngredient ?? null, strength = r.Strength ?? null;
      const sh = source_hash(ai, strength);

      // --- RULE ĐẶC THÙ: đúng 1 dòng cho ProductCode
      const rule = SR.rule_for(ai, rules, code);
      if (rule) {
        const k = ai || r.ProductName;          // sản phẩm không có hoạt chất: dùng tên SP
        const members = SR.members_of(ai);
        const q = find_quantities(strength || "");
        const pa = q.length ? _dec(q[0].amount) : null;
        const pu = q.length ? q[0].unit : null;
        ing_recs.push(_rec(ING_COLS, [
          code, 1, k, norm_key(k), vn_latin_key(k), base_key(k),
          null, null, null, null, null, null, null, null, null,
          "special", "special_rule",
          _json_dumps([`SPECIAL_RULE:${rule.id}`]),
          ST_OK,
          _json_dumps([`Rule đặc thù ${rule.id}: ${rule.note}`]),
          null, null, sh, now]));
        sp_recs.push(_rec(SP_COLS, [code, rule.id, SR.RULE_TYPE, _json_dumps(members),
          rule.skip_strength ? 1 : 0, null, strength, pa, pu, rule.note, now]));
        st_recs.push(_rec(ST_COLS, [code, "S", 1, PS_OK, null, sh, now, pa, pu, strength]));
        stats.special += 1;
        stats.ingredients += 1;
        stats.ok += 1;
        stats.products_ok += 1;
        return;
      }

      const rep = reps.get(String(code));
      const p = rep ? SR.parse_representative(rep, i, r.SourceRow)
        : TX.parser.parse_row(i, r.SourceRow, ai || "", strength || "");
      const pack_a = _dec(p.pack_amount);
      const raw_text = `${ai || ""} || ${strength || ""}`;

      if (!p.ingredients.length) {
        const status = p.tier === M.TIER_EMPTY ? PS_NODATA : PS_REVIEW;
        const reasons = p.tier === M.TIER_EMPTY
          ? ["Cả hai cột đều trống — không đối chiếu được"]
          : ["Không bóc tách được thành phần nào"];
        st_recs.push(_rec(ST_COLS, [code, p.tier, 0, status, _json_dumps(reasons), sh, now,
          pack_a, p.pack_unit, p.pack_raw || null]));
        stats[status === PS_NODATA ? "products_nodata" : "products_review"] += 1;
        return;
      }

      const prod_reasons = [];
      p.ingredients.forEach((ing, idx) => {
        const seq = idx + 1;
        if (!ing.name) return;
        const old = kept.get(kk(code, seq));
        if (old !== undefined && old.SourceHash === sh) {
          // chuỗi gốc không đổi -> giữ nguyên bản đã duyệt
          ing_recs.push(_rec(ING_COLS, ING_COLS.map((c) => old[c])));
          eq_recs.push(...(kept_eq.get(kk(code, seq)) || []));   // giữ cả mốc quy đổi
          stats.kept_reviewed += 1;
          stats.ingredients += 1;
          return;
        }

        const rev = assess(ing, p, raw_text);
        let status;
        if (p.tier === M.TIER_EMPTY) status = ST_SKIP;
        else if (rev.needed) status = ST_PENDING;
        else status = ST_OK;
        stats[{ OK: "ok", PENDING: "pending", SKIP: "skip" }[status]] += 1;
        if (rev.needed) prod_reasons.push(...rev.reasons);

        const ab = to_base(ing.amount, ing.unit)[0];
        const pb = to_base(ing.per_amount, ing.per_unit)[0];
        const ratio = (ab !== null && pb !== null && !pb.isZero()) ? _dec(ab.div(pb)) : null;

        ing_recs.push(_rec(ING_COLS, [
          code, seq, ing.name,
          norm_key(ing.name), vn_latin_key(ing.name), base_key(ing.name),
          ing.salt_form,
          _dec(ing.amount), ing.unit, _dec(ab), unit_family(ing.unit),
          _dec(ing.per_amount), ing.per_unit, _dec(pb), ratio,
          ing.basis, p.parse_source,
          _json_dumps([...new Set([...ing.warnings, ...p.warnings])].sort()),
          status,
          rev.reasons.length ? _json_dumps(rev.reasons) : null,
          null, null, sh, now,
        ]));
        stats.ingredients += 1;

        ing.equivalents.forEach((eq, j) => {
          const eab = to_base(eq.amount, eq.unit)[0];
          const epb = to_base(eq.per_amount, eq.per_unit)[0];
          const eratio = (eab !== null && epb !== null && !epb.isZero()) ? _dec(eab.div(epb)) : null;
          eq_recs.push(_rec(EQ_COLS, [code, seq, j + 1, eq.name,
            eq.name ? norm_key(eq.name) : null,
            eq.name ? base_key(eq.name) : null,
            _dec(eq.amount), eq.unit, _dec(eab),
            _dec(eq.per_amount), eq.per_unit, eratio,
            eq.alternative ? 1 : 0, eq.raw]));
          stats.equivalents += 1;
        });
      });

      const pstatus = prod_reasons.length ? PS_REVIEW : PS_OK;
      stats[pstatus === PS_OK ? "products_ok" : "products_review"] += 1;
      st_recs.push(_rec(ST_COLS, [code, p.tier, p.ingredients.length, pstatus,
        prod_reasons.length ? _json_dumps([...new Set(prod_reasons)].sort()) : null, sh, now,
        pack_a, p.pack_unit, p.pack_raw || null]));
    });

    return {
      stats,
      tables: {
        MasterIngredient: ing_recs, MasterEquivalent: eq_recs,
        MasterParseStatus: st_recs, MasterSpecialRule: sp_recs,
      },
    };
  }

  TX.master_normalizer = {
    ST_OK, ST_PENDING, ST_FIXED, ST_SKIP, PS_OK, PS_REVIEW, PS_NODATA,
    UNKNOWN_UNIT_HINTS, ING_COLS, EQ_COLS, ST_COLS, SP_COLS,
    sha256_hex, source_hash, _dec, _json_dumps, Review, assess, normalize_master,
    get MUST_REVIEW() { return _must_review(); },
  };
})(globalThis.TX);
