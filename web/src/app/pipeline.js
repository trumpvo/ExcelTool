/* Bản JS của src/core/pipeline.py — điều phối luồng đối chiếu, KHÔNG có AI (bước 3 và 5 của Python bỏ).
 *
 *     đọc Excel -> parse (regex) -> match (RAM)
 *
 * Nhận callback tiến độ progress(phase, done, total); callback trả false thì dừng (nút Huỷ).
 * Khác Python: chạy async, nhường vòng lặp sự kiện (để giao diện vẽ lại / bấm Huỷ được) mỗi YIELD_EVERY dòng,
 * đúng chỗ Python gọi callback (i % 50 == 0). Chỉ `false` mới là huỷ (undefined = chạy tiếp).
 */
(function (TX) {
  "use strict";

  const YIELD_EVERY = 50;
  const PHASE_READ = "Đọc file", PHASE_PARSE = "Phân tích", PHASE_MATCH = "Đối chiếu";

  const _noop = () => true;
  const _tick = () => new Promise((res) => {
    if (typeof MessageChannel !== "undefined" && typeof window !== "undefined") {
      const ch = new MessageChannel(); ch.port1.onmessage = () => res(); ch.port2.postMessage(0);
    } else setTimeout(res, 0);
  });

  // pipeline.py: RunOutcome.counts
  function counts_of(results) {
    const M = TX.models;
    const c = { [M.ST_MATCH]: 0, [M.ST_REVIEW]: 0, [M.ST_NO_MATCH]: 0, [M.ST_ERROR]: 0, [M.ST_INCOMPLETE]: 0, [M.ST_FOUND]: 0 };
    for (const r of results) c[r.status] = (c[r.status] || 0) + 1;
    return c;
  }

  // pipeline.py: run_compare
  /** opts = { wb, sheet, column_map, start_row, index, th_match=0.97, th_review=0.80, progress }
   *  -> Promise<{ results: MatchResult[], cancelled: boolean }> */
  async function run_compare(opts) {
    const { wb, sheet, column_map, start_row, index } = opts;
    const th_match = opts.th_match ?? 0.97, th_review = opts.th_review ?? 0.80;
    const user = opts.progress || _noop;
    const cb = (phase, done, total) => user(phase, done, total) !== false;
    const out = { results: [], cancelled: false };

    // ---- 1. đọc file -------------------------------------------
    cb(PHASE_READ, 0, 1);
    await _tick();
    const rows = TX.excel_reader.read_rows(wb, sheet, column_map, start_row);
    if (!cb(PHASE_READ, 1, 1)) { out.cancelled = true; return out; }

    // ---- 2. parse bằng regex -----------------------------------
    const parsed = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const pr = TX.parser.parse_row(i, r.SourceRow, r.ActiveIngredient || "", r.Strength || "");
      // CHỈ BẢN WEB: cột Đường dùng / Dạng bào chế của input (nếu chọn) — dùng phân hạng khi trùng HC + HL
      if (r.Route) pr.extra.route = r.Route;
      if (r.DosageForm) pr.extra.dosage_form = r.DosageForm;
      parsed.push(pr);
      if (i % YIELD_EVERY === 0) {
        if (!cb(PHASE_PARSE, i, rows.length)) { out.cancelled = true; return out; }
        await _tick();
      }
    }
    cb(PHASE_PARSE, rows.length, rows.length);

    // ---- 4. đối chiếu (RAM, 0 token) -----------------------------
    cb(PHASE_MATCH, 0, parsed.length);
    const results = [];
    for (let i = 0; i < parsed.length; i++) {
      results.push(TX.matcher.match_row(parsed[i], index, th_match, th_review));
      if (i % YIELD_EVERY === 0) {
        if (!cb(PHASE_MATCH, i, parsed.length)) { out.cancelled = true; out.results = results; return out; }
        await _tick();
      }
    }
    cb(PHASE_MATCH, parsed.length, parsed.length);
    // pipeline.py: nhiều dòng tự khớp cùng 1 sản phẩm -> Cần duyệt. Bản web mặc định TẮT (opts.mark_duplicates=false, xem app.js)
    if (opts.mark_duplicates !== false) TX.matcher.mark_duplicate_matches(results);
    out.results = results;
    return out;
  }

  TX.pipeline = { YIELD_EVERY, PHASE_READ, PHASE_PARSE, PHASE_MATCH, counts_of, run_compare };
})(globalThis.TX);
