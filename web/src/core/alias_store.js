/* Bản JS của src/core/alias_store.py — AliasMap: nơi DUY NHẤT một cặp tên "khác dạng muối" trở thành
 * "cùng tên" (chỉ khi NGƯỜI duyệt).
 *
 * Khác Python: không có DB. aliasRows là MẢNG dòng AliasMap
 *   [{VariantNorm, MasterNorm, VariantRaw, MasterRaw, ReasonCode, Source, ApprovedBy, ApprovedAt}]
 * approve_* THÊM vào mảng (UNIQUE (VariantNorm, MasterNorm) như INSERT OR IGNORE). Người gọi tự lưu và
 * dựng lại index. rematch(index, ...) nhận index đã dựng (Python: rematch(conn, ...) tự dựng from_db).
 */
(function (TX) {
  "use strict";
  const M = TX.models;

  const REASON_SALT = "salt_form";

  // alias_store.py: alias_pairs_of
  /** Các cặp [tên input, tên master] chỉ khác dạng muối của ứng viên tốt nhất của dòng. */
  function alias_pairs_of(result) {
    if (result.status !== M.ST_FOUND || !result.candidates.length) return [];
    return [...result.candidates[0].alias_pairs];
  }

  // alias_store.py: approve_alias
  /** Ghi 1 cặp vào aliasRows. true = thêm mới, false = đã có.
   *  Chỉ nhận cặp THẬT SỰ chỉ khác dạng muối; kiểu khác bị từ chối (ném Error). */
  function approve_alias(aliasRows, input_name, master_name, approved_by = "user") {
    const repr = TX.matcher._py_repr;
    if (!TX.matcher.salt_alias_candidate(input_name, master_name)) {
      throw new Error(`${repr(input_name)} ~ ${repr(master_name)}: không phải cặp chỉ khác dạng muối`);
    }
    const { norm_key } = TX.normalize;
    const v = norm_key(input_name), m = norm_key(master_name);
    if (aliasRows.some((a) => a.VariantNorm === v && a.MasterNorm === m)) return false;   // INSERT OR IGNORE
    const now = new Date().toISOString().slice(0, 19) + "+00:00";
    aliasRows.push({
      VariantNorm: v, MasterNorm: m, VariantRaw: input_name, MasterRaw: master_name,
      ReasonCode: REASON_SALT, Source: "manual", ApprovedBy: approved_by, ApprovedAt: now,
    });
    return true;
  }

  // alias_store.py: approve_aliases
  /** Duyệt nhiều cặp (bỏ trùng). Trả số cặp mới. */
  function approve_aliases(aliasRows, pairs, approved_by = "user") {
    const { norm_key } = TX.normalize;
    const seen = new Set();
    let n = 0;
    for (const [a, b] of pairs) {
      const k = `${norm_key(a)}\x00${norm_key(b)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      n += approve_alias(aliasRows, a, b, approved_by) ? 1 : 0;
    }
    return n;
  }

  // alias_store.py: rematch
  /** Đối chiếu lại các dòng (sau khi AliasMap đổi). Giữ nguyên quyết định người duyệt cũ.
   *  index: MasterIndex đã dựng lại với aliasRows mới. */
  // opts.mark_duplicates=false: CHỈ BẢN WEB (cấu hình reviewDuplicateRows) — mặc định như Python
  function rematch(index, results, th_match, th_review, opts = {}) {
    const out = [];
    for (const r of results) {
      if (r.parsed === null || r.parsed === undefined) {
        out.push(r);
        continue;
      }
      const n = TX.matcher.match_row(r.parsed, index, th_match, th_review);
      n.review_decision = r.review_decision;
      if (r.chosen_code && n.candidates.some((c) => c.product_code === r.chosen_code)) n.chosen_code = r.chosen_code;
      const codes = new Set(n.candidates.map((c) => c.product_code));          // alias_store.py: giữ chọn nhiều
      if (r.chosen_codes && r.chosen_codes.length && r.chosen_codes.every((k) => codes.has(k))) n.chosen_codes = [...r.chosen_codes];
      out.push(n);
    }
    if (opts.mark_duplicates !== false) TX.matcher.mark_duplicate_matches(out);           // alias_store.py: rematch
    return out;
  }

  TX.alias_store = { REASON_SALT, alias_pairs_of, approve_alias, approve_aliases, rematch };
})(globalThis.TX);
