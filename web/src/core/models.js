/* Cấu trúc dữ liệu dùng chung — bản JS của src/core/models.py.
 *
 * QUY ƯỚC: tên trường GIỐNG HỆT dataclass Python (snake_case) để to_plain(obj) so thẳng được với golden
 * (asdict của Python). Số thập phân là TX.Decimal; "không có" là null (không bao giờ undefined).
 */
(function (TX) {
  "use strict";
  const { Decimal, py } = TX;

  const TIER_SIMPLE = "A", TIER_SALT = "B", TIER_MULTI = "C", TIER_FREEFORM = "D", TIER_EMPTY = "E";
  const ST_MATCH = "MATCH", ST_REVIEW = "REVIEW", ST_NO_MATCH = "NO_MATCH", ST_ERROR = "ERROR",
    ST_FOUND = "FOUND_NAME", ST_INCOMPLETE = "INCOMPLETE";
  const BASIS_AS_STATED = "as_stated", BASIS_BASE = "base", BASIS_SALT = "salt";

  const nz = (v) => (v === undefined ? null : v);
  const FORM_NEUTRAL = 2;   // = 2 trường × 1 (chưa biết)

  /** format(d.normalize(), "f") của Python */
  function dec_str(d) {
    if (d === null || d === undefined) return null;
    return (d instanceof Decimal ? d : new Decimal(d)).toFixed();
  }
  function dec(v) {
    if (v === null || v === undefined || v === "") return null;
    return v instanceof Decimal ? v : new Decimal(v);
  }

  class Equivalent {
    constructor(o = {}) {
      this.name = nz(o.name);
      this.amount = nz(o.amount);
      this.unit = nz(o.unit);
      this.raw = o.raw ?? "";
      this.per_amount = nz(o.per_amount);
      this.per_unit = nz(o.per_unit);
      this.alternative = o.alternative ?? false;
    }
  }

  class Ingredient {
    constructor(o = {}) {
      this.name = o.name;
      this.amount = nz(o.amount);
      this.unit = nz(o.unit);
      this.salt_form = nz(o.salt_form);
      this.per_amount = nz(o.per_amount);
      this.per_unit = nz(o.per_unit);
      this.basis = o.basis ?? BASIS_AS_STATED;
      this.equivalents = o.equivalents ?? [];
      this.raw_span = o.raw_span ?? "";
      this.warnings = o.warnings ?? [];
      this.salt_amount = nz(o.salt_amount);
      this.salt_unit = nz(o.salt_unit);
    }

    amount_display() {
      if (this.amount === null) return "";
      let out = `${dec_str(this.amount)}${this.unit || ""}`;
      if (this.per_amount !== null) {
        const per = this.per_amount.eq(1) ? "" : dec_str(this.per_amount);
        out += `/${per}${this.per_unit || ""}`;
      }
      return out;
    }
  }

  class ParsedRow {
    constructor(o = {}) {
      this.row_id = o.row_id;
      this.source_row = o.source_row;
      this.raw_ingredient = o.raw_ingredient ?? "";
      this.raw_strength = o.raw_strength ?? "";
      this.tier = o.tier ?? TIER_EMPTY;
      this.ingredients = o.ingredients ?? [];
      this.parse_source = o.parse_source ?? "regex";
      this.warnings = o.warnings ?? [];
      this.extra = o.extra ?? {};
      this.pack_amount = nz(o.pack_amount);
      this.pack_unit = nz(o.pack_unit);
      this.pack_raw = o.pack_raw ?? "";
    }
    get ok() { return this.ingredients.length > 0 && this.parse_source !== "failed"; }
  }

  class Candidate {
    constructor(o = {}) {
      this.product_code = o.product_code;
      this.product_name = o.product_name;
      this.active_ingredient = nz(o.active_ingredient);
      this.strength = nz(o.strength);
      this.score = o.score ?? 0.0;
      this.score_detail = o.score_detail ?? {};
      this.reasons = o.reasons ?? [];
      this.eq_rank = o.eq_rank ?? 1;
      this.pack_rank = o.pack_rank ?? 1;
      this.needs_review = o.needs_review ?? false;
      this.special_rule = nz(o.special_rule);
      this.found_kind = o.found_kind ?? "";
      this.alias_pairs = o.alias_pairs ?? [];
      this.check_notes = o.check_notes ?? [];
      // models.py: tóm tắt ưu tiên (hoạt chất trước, hàm lượng sau)
      this.name_note = o.name_note ?? "";
      this.amount_note = o.amount_note ?? "";
      // CHỈ BẢN WEB (2026-12-28): đường dùng / dạng bào chế của master + hạng so với input.
      // Chỉ dùng phân thứ hạng khi trùng hoạt chất + hàm lượng (cùng điểm). 2 = trung tính (input không có).
      this.dosage_form = nz(o.dosage_form);
      this.route = nz(o.route);
      this.form_rank = o.form_rank ?? FORM_NEUTRAL;
    }
  }

  const FINAL_USER = { ACCEPT: "ĐÃ XÁC NHẬN", REJECT: "ĐÃ LOẠI", DEFER: "ĐỂ SAU" };

  class MatchResult {
    constructor(o = {}) {
      this.row_id = o.row_id;
      this.source_row = o.source_row;
      this.parsed = nz(o.parsed);
      this.status = o.status ?? ST_NO_MATCH;
      this.score = o.score ?? 0.0;
      this.decided_by = o.decided_by ?? "";
      this.matched_code = nz(o.matched_code);
      this.candidates = o.candidates ?? [];
      this.warnings = o.warnings ?? [];
      this.review_decision = nz(o.review_decision);
      this.chosen_code = nz(o.chosen_code);
      this.chosen_codes = o.chosen_codes ?? [];      // models.py: xác nhận NHIỀU sản phẩm trùng cùng lúc
    }

    chosen_candidate() {
      if (this.chosen_code) {
        for (const c of this.candidates) if (c.product_code === this.chosen_code) return c;
      }
      return this.candidates.length ? this.candidates[0] : null;
    }

    // models.py: chosen_candidates
    chosen_candidates() {
      if (this.chosen_codes.length) {
        const by = new Map(this.candidates.map((c) => [c.product_code, c]));
        const got = this.chosen_codes.filter((k) => by.has(k)).map((k) => by.get(k));
        if (got.length) return got;
      }
      const best = this.chosen_candidate();
      return best !== null ? [best] : [];
    }

    // models.py: tie_group — ứng viên hoà tuyệt đối với ứng viên đầu (cùng xếp hạng + cùng nhận xét HC/HL)
    tie_group() {
      if (!this.candidates.length) return [];
      const key = (c) => JSON.stringify([c.score, c.needs_review, c.check_notes.length > 0, c.form_rank ?? FORM_NEUTRAL,
        c.eq_rank, c.pack_rank, c.name_note, c.amount_note]);
      const k0 = key(this.candidates[0]);
      const tied = this.candidates.filter((c) => key(c) === k0);
      return tied.length > 1 ? tied : [];
    }

    // models.py: tied_best — dòng TỰ KHỚP có nhiều sản phẩm trùng; người dùng đã quyết thì không tính
    tied_best() {
      if (this.status !== ST_MATCH || this.review_decision) return [];
      return this.tie_group();
    }

    // models.py: match_summary
    match_summary() {
      const best = this.chosen_candidate();
      if (best !== null && best.name_note) {
        const out = [`Hoạt chất: ${best.name_note}`];
        if (best.amount_note) out.push(`Hàm lượng: ${best.amount_note}`);
        return out;
      }
      if (this.status === ST_NO_MATCH) return ["Hoạt chất: không có trong master"];
      return [];
    }

    // models.py: confirmed_note
    confirmed_note() {
      const chosen = this.chosen_candidates();
      if (this.review_decision === "ACCEPT" && chosen.length) {
        return "User đã xác nhận: " + chosen.map((c) => `${c.product_code}-${c.product_name}`).join("; ");
      }
      return null;
    }

    // models.py: detail_warnings — luôn đầy đủ (khung chi tiết)
    detail_warnings() { return [...this.match_summary(), ...this.warnings]; }

    // models.py: display_warnings — cột Cảnh báo; đã xác nhận thì chỉ còn dòng người dùng xác nhận
    display_warnings() {
      const note = this.confirmed_note();
      if (note) return [note];
      if (this.status === ST_MATCH) {
        // models.py: Khớp thì không cần cảnh báo — TRỪ ghi chú "CẦN KIỂM TAY" (tổng vs nồng độ)
        const best = this.chosen_candidate();
        const notes = new Set(best ? best.check_notes : []);
        return this.warnings.filter((w) => notes.has(w));
      }
      return this.detail_warnings();
    }

    final_label() {
      if (this.status === ST_REVIEW) return FINAL_USER[this.review_decision || ""] || "CHỜ XÁC NHẬN";
      if (this.status === ST_FOUND) return FINAL_USER[this.review_decision || ""] || "TÌM THẤY TÊN – CẦN ĐÁNH GIÁ";
      if (this.status === ST_INCOMPLETE) return "INPUT THIẾU THÔNG TIN";
      return this.status;
    }

    to_row() {
      const best = this.chosen_candidate();
      const p = this.parsed;
      return {
        source_row: this.source_row,
        raw_ingredient: p ? p.raw_ingredient : "",
        raw_strength: p ? p.raw_strength : "",
        tier: p ? p.tier : "",
        parsed: (p ? p.ingredients : []).map((i) => py.strip(`${i.name} ${i.amount_display()}`)).join(" + "),
        status: this.status,
        score: py.round(this.score, 3),
        decided_by: this.decided_by,
        matched_code: this.matched_code
          || (best && (this.status === ST_REVIEW || this.status === ST_FOUND) ? best.product_code : ""),
        candidates: this.candidates.filter((c) => c.score >= 0.5)
          .map((c) => `[${c.product_code}] ${c.product_name} (${py.fixed(c.score, 2)})`).join(" | "),
        final: this.final_label(),
        matched_name: best ? best.product_name : "",
        matched_ingredient: best ? (best.active_ingredient || "") : "",
        matched_strength: best ? (best.strength || "") : "",
        warnings: this.display_warnings().join("; "),
        review: this.review_decision || "",
      };
    }
  }

  /** asdict + json của Python: Decimal -> chuỗi chuẩn hoá, Set -> mảng đã sắp, Map -> object. */
  function to_plain(o) {
    if (o === null || o === undefined) return null;
    if (o instanceof Decimal) return dec_str(o);
    if (Array.isArray(o)) return o.map(to_plain);
    if (o instanceof Set) return Array.from(o).sort().map(to_plain);
    if (o instanceof Map) { const r = {}; for (const [k, v] of o) r[k] = to_plain(v); return r; }
    if (typeof o === "object") {
      const r = {};
      for (const k of Object.keys(o)) { if (typeof o[k] !== "function") r[k] = to_plain(o[k]); }
      return r;
    }
    return o;
  }

  function equivalent_from_plain(e) {
    return new Equivalent({ ...e, amount: dec(e.amount), per_amount: dec(e.per_amount) });
  }
  function ingredient_from_plain(i) {
    return new Ingredient({
      ...i, amount: dec(i.amount), per_amount: dec(i.per_amount), salt_amount: dec(i.salt_amount),
      equivalents: (i.equivalents || []).map(equivalent_from_plain),
      warnings: [...(i.warnings || [])],
    });
  }
  /** Dựng lại ParsedRow từ JSON (golden của Python hoặc dữ liệu đã lưu). */
  function parsed_row_from_plain(o) {
    return new ParsedRow({
      ...o, pack_amount: dec(o.pack_amount),
      ingredients: (o.ingredients || []).map(ingredient_from_plain),
      warnings: [...(o.warnings || [])], extra: { ...(o.extra || {}) },
    });
  }

  TX.models = {
    FORM_NEUTRAL,
    TIER_SIMPLE, TIER_SALT, TIER_MULTI, TIER_FREEFORM, TIER_EMPTY,
    ST_MATCH, ST_REVIEW, ST_NO_MATCH, ST_ERROR, ST_FOUND, ST_INCOMPLETE,
    BASIS_AS_STATED, BASIS_BASE, BASIS_SALT,
    Equivalent, Ingredient, ParsedRow, Candidate, MatchResult,
    to_plain, dec_str, dec, parsed_row_from_plain, ingredient_from_plain, equivalent_from_plain,
  };
})(globalThis.TX);
