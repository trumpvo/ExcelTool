/* TX.app — mặt tiền ứng dụng cho giao diện (web/CONTRACT.md §5).
 *
 * Gom: đọc file input, chạy đối chiếu (pipeline), quyết định của người dùng, alias, xuất Excel, master
 * (nạp / sức khoẻ / tìm kiếm — phần truy vấn của src/ui/tab_master.py), cấu hình, sao lưu / khôi phục.
 *
 * Trạng thái master: lưu sản phẩm + AliasMap + special_rules; bảng chuẩn hoá KHÔNG lưu mà dựng lại bằng lõi JS
 * mỗi lần mở trang và sau mỗi lần đổi master/rules (cùng logic Python; master_store.ensure_fresh luôn coi là "cũ").
 */
(function (TX) {
  "use strict";
  const { py } = TX;

  const isBrowser = () => typeof window !== "undefined" && typeof document !== "undefined";
  const seed = () => (typeof globalThis.TX_SEED !== "undefined" ? globalThis.TX_SEED : null);
  const clone = (v) => (v === undefined || v === null ? v : JSON.parse(JSON.stringify(v)));
  const MAX_RUNS = 50;
  const BACKUP_KIND = "ToolExcel-web-backup";

  const DEFAULT_SETTINGS = {
    saveMode: "ask",                 // "ask" = hỏi nơi lưu (showSaveFilePicker) | "download" = tải về
    lastInput: { sheet: "", columnMap: { ActiveIngredient: "", Strength: "" }, startRow: 2, sttColumn: "" },
    thMatch: 0.97,                   // Settings.threshold_match
    thReview: 0.80,                  // Settings.threshold_review
    // CHỈ BẢN WEB (người dùng chốt 2026-12-28): tên khớp nhưng hàm lượng khác -> tự loại (Không khớp). false = như Python
    rejectStrengthDiff: true,
    // CHỈ BẢN WEB (người dùng chốt 2026-12-28): nhiều dòng (các lô cùng thuốc) tự khớp CÙNG 1 sản phẩm -> vẫn Khớp,
    // chỉ ghi chú. true = như Python (cả nhóm Cần duyệt)
    reviewDuplicateRows: false,
  };

  // ---------------------------------------------------------------- trạng thái
  const S = {
    ready: null,                     // Promise của init()
    products: [], aliases: [], rules: null,
    importLog: [], rejects: [], runs: [], masterEdits: [], counters: { import_id: 0, run_id: 0 }, settings: null,
    tables: null, normStats: null, index: null, lookup: null,
    lastSourceName: null, timings: {},
  };

  const now_utc_iso = () => new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");   // isoformat(timespec="seconds")
  const perf = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

  function _merge_settings(base, partial) {
    const out = Object.assign({}, base, partial || {});
    if (partial && partial.lastInput) {
      out.lastInput = Object.assign({}, base.lastInput || {}, partial.lastInput);
      if (partial.lastInput.columnMap) out.lastInput.columnMap = Object.assign({}, partial.lastInput.columnMap);
    }
    return out;
  }

  function _validate_rules(obj) {
    if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
      throw new Error("special_rules.json phải là một đối tượng JSON ({ ... }).");
    }
    TX.special_rules.load_rules(obj);              // ném lỗi tiếng Việt như Python
    TX.special_rules.load_representatives(obj);
  }

  // ---------------------------------------------------------------- master: chuẩn hoá + index
  function _rebuild_index() {
    const t0 = perf();
    S.index = TX.matcher.MasterIndex.from_tables(S.products, S.tables, S.aliases, S.rules);
    S.timings.index_ms = Math.round(perf() - t0);
  }
  function _renormalize() {
    const t0 = perf();
    const res = TX.master_normalizer.normalize_master(S.products, S.rules, { previous: S.tables, keep_reviewed: true });
    S.timings.normalize_ms = Math.round(perf() - t0);
    S.tables = res.tables;
    S.normStats = res.stats;
    S.lookup = null;
    _rebuild_index();
    return res.stats;
  }

  /** Bảng tra cho tìm kiếm / sức khoẻ (dựng lười). */
  function _lookup() {
    if (S.lookup) return S.lookup;
    const status = new Map(), special = new Set(), parsed = new Map();
    for (const r of S.tables.MasterParseStatus) if (!status.has(r.ProductCode)) status.set(r.ProductCode, r.Status);
    for (const r of S.tables.MasterSpecialRule) special.add(r.ProductCode);
    const ings = S.tables.MasterIngredient.slice().sort((a, b) =>
      (a.ProductCode < b.ProductCode ? -1 : a.ProductCode > b.ProductCode ? 1 : a.SeqNo - b.SeqNo));
    const s = (v) => (v === null || v === undefined ? "" : String(v));
    for (const i of ings) {
      if (i.NameRaw === null || i.NameRaw === undefined) continue;      // NULL || ... = NULL -> group_concat bỏ qua
      const piece = i.NameRaw + " " + s(i.Amount) + s(i.Unit) +
        (i.PerAmount !== null && i.PerAmount !== undefined ? "/" + String(i.PerAmount) + s(i.PerUnit) : "");
      if (parsed.has(i.ProductCode)) parsed.set(i.ProductCode, parsed.get(i.ProductCode) + " + " + piece);
      else parsed.set(i.ProductCode, piece);
    }
    S.lookup = { status, special, parsed };
    return S.lookup;
  }

  // ---------------------------------------------------------------- lưu file
  /** Lưu dữ liệu ra file. produce() -> Promise<ArrayBuffer|string>. Hỏi nơi lưu TRƯỚC khi tạo dữ liệu
   *  (showSaveFilePicker cần cử chỉ người dùng còn hiệu lực). */
  async function _save(fileName, mime, ext, desc, produce) {
    const mode = (S.settings && S.settings.saveMode) || "ask";
    if (isBrowser() && mode === "ask" && typeof window.showSaveFilePicker === "function") {
      let handle = null;
      try {
        handle = await window.showSaveFilePicker({ suggestedName: fileName, types: [{ description: desc, accept: { [mime]: [ext] } }] });
      } catch (e) {
        if (e && e.name === "AbortError") return { fileName: null, how: "cancelled" };
        handle = null;                             // bị chặn (SecurityError…) -> tải về
      }
      if (handle) {
        const data = await produce();
        try {
          const w = await handle.createWritable();
          await w.write(data);
          await w.close();
        } catch (e) {
          throw new Error(`Không ghi được ${handle.name} — file đang mở trong Excel? Đóng file rồi thử lại.`);
        }
        return { fileName: handle.name, how: "picker" };
      }
    }
    const data = await produce();
    if (!isBrowser()) {                            // Node (test): không có trình duyệt để tải về
      TX.app._lastSaved = { fileName, data };
      return { fileName, how: "none" };
    }
    const blob = new Blob([data], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = fileName; a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 60000);
    return { fileName, how: "download" };
  }
  const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

  async function _buffer_of(file) {
    if (file === null || file === undefined) throw new Error("Chưa chọn file.");
    if (file instanceof ArrayBuffer) return file;
    if (ArrayBuffer.isView(file)) return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
    if (typeof file.arrayBuffer === "function") return await file.arrayBuffer();
    throw new Error("Không đọc được file đã chọn.");
  }
  async function _text_of(file) {
    if (typeof file === "string") return file;
    if (file && typeof file.text === "function") return await file.text();
    return new TextDecoder("utf-8").decode(await _buffer_of(file));
  }

  // ---------------------------------------------------------------- nạp trạng thái
  function _load_from_store() {
    const st = TX.store;
    S.products = st.get("products", []);
    S.aliases = st.get("aliases", []);
    S.rules = st.get("special_rules", null);
    S.importLog = st.get("import_log", []);
    S.rejects = st.get("import_rejects", []);
    S.runs = st.get("runs", []);
    S.masterEdits = st.get("master_edits", []);
    S.counters = Object.assign({ import_id: 0, run_id: 0 }, st.get("counters", {}));
    S.settings = _merge_settings(DEFAULT_SETTINGS, st.get("settings", {}));
  }

  function _seed_data() {
    const sd = seed();
    if (!sd) throw new Error("Thiếu dữ liệu master gốc (data/seed.js).");
    const log = sd.import_log && Object.keys(sd.import_log).length
      ? [Object.assign({ ImportId: 1, ColumnMap: sd.master_defaults ? sd.master_defaults.column_map : null, Notes: null },
        sd.import_log)] : [];
    return {
      products: clone(sd.products), aliases: clone(sd.aliases || []), special_rules: clone(sd.special_rules),
      import_log: log, import_rejects: [],
    };
  }

  /** Bản dựng có master gốc MỚI hơn bản đã áp trên máy (seed.version tăng) -> thay danh sách sản phẩm bằng master gốc mới.
   *  Giữ alias, rule đặc thù, cấu hình, lịch sử chạy. Ghi 1 dòng lịch sử nạp. (2026-12-28: master 68 sản phẩm "Full thầu") */
  async function _upgrade_seed() {
    const sd = seed();
    if (!sd || !(sd.version > 1)) return;
    const have = TX.store.get("seed_version", 1);
    if (have >= sd.version) return;
    const d = _seed_data();
    const log = TX.store.get("import_log", []);
    const counters = Object.assign({ import_id: 0, run_id: 0 }, TX.store.get("counters", {}));
    counters.import_id = (counters.import_id || 0) + 1;
    if (d.import_log.length) log.push(Object.assign({}, d.import_log[0], { ImportId: counters.import_id, Notes: { seed_upgrade: [have, sd.version] } }));
    while (log.length > 50) log.shift();
    await TX.store.setMany({ products: d.products, import_log: log, import_rejects: [], counters, seed_version: sd.version });
  }

  async function _apply_seed() {
    const d = _seed_data();
    await TX.store.setMany(Object.assign({}, d, { seed_version: (seed() && seed().version) || 1 }));
    if ((S.counters.import_id || 0) < d.import_log.length) {
      S.counters.import_id = d.import_log.length;
      await TX.store.set("counters", S.counters);
    }
  }

  async function init(opts = {}) {
    if (S.ready && !opts.force) return S.ready;
    S.ready = (async () => {
      const t0 = perf();
      const storage = await TX.store.open({ prefer: opts.storage });
      if (!TX.store.has("products")) await _apply_seed();
      else await _upgrade_seed();
      _load_from_store();
      try { _validate_rules(S.rules); }
      catch (e) {                                    // rules đã lưu hỏng -> dùng bản gốc, không để app chết
        S.rules = clone(seed() && seed().special_rules);
        await TX.store.set("special_rules", S.rules);
      }
      S.tables = null;
      _renormalize();
      S.timings.init_ms = Math.round(perf() - t0);
      return { productCount: S.products.length, importInfo: _import_info(), health: masterHealth(), storage };
    })();
    try { return await S.ready; } catch (e) { S.ready = null; throw e; }
  }

  function _need() {
    if (!S.index) throw new Error("Ứng dụng chưa khởi động xong (TX.app.init).");
  }

  function _import_info() {
    const l = S.importLog.length ? S.importLog[S.importLog.length - 1] : null;
    if (!l) return null;
    return { ImportedAt: l.ImportedAt ?? null, SourceName: l.SourceName ?? null, SheetName: l.SheetName ?? null,
      RowsInserted: l.RowsInserted ?? null, RowsSkipped: l.RowsSkipped ?? null };
  }

  function info() {
    const r = S.rules || {};
    return {
      version: TX.VERSION,
      productCount: S.products.length,
      importInfo: _import_info(),
      aliasCount: S.aliases.length,
      rulesInfo: {
        id: r.rule && r.rule.id !== undefined ? r.rule.id : null,
        activeIngredients: Array.isArray(r.active_ingredients) ? r.active_ingredients.length : 0,
        productCodes: Array.isArray(r.product_codes) ? r.product_codes.length : 0,
        representatives: Array.isArray(r.representatives) ? r.representatives.length : 0,
      },
      storage: TX.store.backend,
      storageError: TX.store.lastError && TX.store.backend === "memory" ? String(TX.store.lastError.message || TX.store.lastError) : null,
      timings: Object.assign({}, S.timings),
      parserVersion: TX.master_store && TX.master_store.PARSER_VERSION,
      normalize: S.normStats ? Object.assign({}, S.normStats) : null,
    };
  }

  // ---------------------------------------------------------------- file input
  async function openWorkbook(file, name) {
    const buf = await _buffer_of(file);
    const wb = TX.excel_reader.open_workbook(buf, name || (file && file.name) || "");
    return wb;
  }
  const peek = (wb, sheet, nRows = 12, maxCols = 30) => TX.excel_reader.peek(wb, sheet, nRows, maxCols);
  /** Đoán cột như excel_reader.guess_columns + cột STT (ô tiêu đề đúng là "STT", trong 5 dòng đầu). */
  const guessColumns = (wb, sheet, headerRow = 1) => {
    const g = Object.assign({}, TX.excel_reader.guess_columns(wb, sheet, headerRow));
    g.STT = null;
    // CHỈ BẢN WEB: đoán thêm cột Dạng bào chế / Đường dùng (không đụng excel_reader.guess_columns — giữ khớp Python)
    g.DosageForm = null; g.Route = null;
    try {
      const pk = TX.excel_reader.peek(wb, sheet, Math.max(headerRow, 5), 52);
      const fk = (v) => TX.normalize.strip_accents(py.strip(String(v || ""))).toLowerCase();
      for (const row of pk.rows) {
        row.forEach((v, i) => {
          const t = fk(v);
          if (!g.DosageForm && /dang bao che|dosage form/.test(t)) g.DosageForm = pk.headers[i];
          if (!g.Route && /duong dung|route of admin/.test(t)) g.Route = pk.headers[i];
        });
      }
    } catch (_e) { /* để người dùng chọn */ }
    // CHỈ BẢN WEB: dòng dữ liệu đầu tiên = ngay dưới dòng tiêu đề
    g.DataRow = null;
    try { if (g.ActiveIngredient) { const hr = _headerRow(wb, sheet, g.ActiveIngredient); if (hr) g.DataRow = hr + 1; } }
    catch (_e) { /* để người dùng nhập */ }
    try {
      const pk = TX.excel_reader.peek(wb, sheet, Math.max(headerRow, 5), 52);
      for (const row of pk.rows) {
        const i = row.findIndex((v) => py.strip(String(v || "")).toLowerCase().replace(/\.$/, "") === "stt");
        if (i >= 0) { g.STT = pk.headers[i]; break; }
      }
    } catch (_e) { /* không đoán được thì để người dùng chọn */ }
    return g;
  };

  /** CHỈ BẢN WEB: dòng tiêu đề chứa ô "hoạt chất" ở cột đã đoán (lấy dòng tiêu đề CUỐI nếu có 2 dòng liền, vd VN + EN). */
  function _headerRow(wb, sheet, aiCol) {
    const R = TX.excel_reader;
    const ci = R.column_index_from_string(aiCol);
    const HINT = /hoat chat|active ingredient|ingredient|duoc chat|thanh phan/;
    let hr = null;
    for (const row of R.sheet_rows(wb, sheet, { min_row: 1, max_row: 12 })) {
      const c = row[ci - 1];
      if (!c) continue;
      const t = TX.normalize.strip_accents(String(c.v ?? "")).toLowerCase();
      if (HINT.test(t)) { if (hr === null || c.row === hr + 1) hr = c.row; }
      else if (hr !== null) break;
    }
    return hr;
  }
  /** CHỈ BẢN WEB: sheet nên mở mặc định = sheet ĐẦU TIÊN có cả cột hoạt chất lẫn hàm lượng
   *  (file thầu thường có sheet "bảo đảm dự thầu" chỉ có tên hoạt chất đứng trước). */
  function bestSheet(wb) {
    const sheets = (wb && wb.sheets) || [];
    let aiOnly = null;
    for (const sh of sheets) {
      let g;
      try { g = TX.excel_reader.guess_columns(wb, sh); } catch (_e) { continue; }
      if (g.ActiveIngredient && g.Strength) return sh;
      if (g.ActiveIngredient && aiOnly === null) aiOnly = sh;
    }
    return aiOnly || sheets[0] || null;
  }

  // ---------------------------------------------------------------- đối chiếu
  async function runCompare(params, onProgress) {
    await init();
    _need();
    const { wb, sheet } = params || {};
    if (!wb) throw new Error("Chọn file Excel input trước.");
    const columnMap = {};
    for (const [k, v] of Object.entries((params && params.columnMap) || {})) if (v) columnMap[k] = v;
    if (!columnMap.ActiveIngredient) throw new Error("Chọn cột Hoạt chất.");
    if (!S.products.length) throw new Error("ProductMaster đang rỗng. Sang tab 'Master data' nạp trước.");
    const startRow = Number(params.startRow) || 1;

    const out = await TX.pipeline.run_compare({
      wb, sheet, column_map: columnMap, start_row: startRow, index: S.index,
      th_match: S.settings.thMatch, th_review: S.settings.thReview, progress: onProgress,
      mark_duplicates: S.settings.reviewDuplicateRows === true,
    });
    if (S.settings.rejectStrengthDiff !== false) TX.matcher.reject_strength_diff(out.results);   // CHỈ BẢN WEB
    // Cột STT đọc RIÊNG (không đưa vào column_map của pipeline): dòng chỉ có STT mà không có hoạt chất/hàm lượng
    // (tiêu đề nhóm…) không được thành dòng đối chiếu.
    const sttColumn = (params && params.sttColumn) || "";
    if (sttColumn) {
      const stt = new Map(TX.excel_reader.read_rows(wb, sheet, { STT: sttColumn }, startRow).map((r) => [r.SourceRow, r.STT]));
      for (const r of out.results) r.input_stt = stt.has(r.source_row) ? stt.get(r.source_row) : null;
    }
    const counts = TX.pipeline.counts_of(out.results);
    const source = { name: wb.name || "", sheet, columnMap, startRow, sttColumn };
    S.lastSourceName = wb.name || null;
    let runId = null;
    if (!out.cancelled) {
      S.counters.run_id = (S.counters.run_id || 0) + 1;
      runId = S.counters.run_id;
      const last = S.importLog.length ? S.importLog[S.importLog.length - 1] : null;
      S.runs.push({ runId, at: now_utc_iso(), source, counts, rowsTotal: out.results.length,
        masterImportId: last ? last.ImportId ?? null : null, parserVersion: TX.master_store && TX.master_store.PARSER_VERSION });
      while (S.runs.length > MAX_RUNS) S.runs.shift();
      S.settings.lastInput = { sheet, columnMap: Object.assign({}, columnMap), startRow, sttColumn };
      await TX.store.setMany({ runs: S.runs, counters: S.counters, settings: S.settings });
    }
    return { results: out.results, cancelled: out.cancelled, counts, runId, source };
  }

  // table_model.py: decide
  function decide(result, decision, chosenCode = null) {
    result.review_decision = decision || null;
    // chỉ ACCEPT mới gắn với sản phẩm cụ thể; chosenCode là MẢNG khi xác nhận nhiều sản phẩm trùng
    const codes = decision === "ACCEPT" ? (Array.isArray(chosenCode) ? chosenCode : (chosenCode ? [chosenCode] : [])) : [];
    result.chosen_code = codes.length ? codes[0] : null;
    result.chosen_codes = codes.length > 1 ? codes.slice() : [];
    return result;
  }
  const aliasPairsOf = (result) => TX.alias_store.alias_pairs_of(result);

  // tab_compare.py: _approve_alias (phần dữ liệu)
  async function approveAliases(pairs) {
    _need();
    const uniq = [];
    const seen = new Set();
    for (const [a, b] of pairs || []) { const k = a + "\u0000" + b; if (!seen.has(k)) { seen.add(k); uniq.push([a, b]); } }
    uniq.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0));
    let added = 0, err = null;
    const before = S.aliases.length;
    try { added = TX.alias_store.approve_aliases(S.aliases, uniq, "user"); }
    catch (e) { err = e; added = S.aliases.length - before; }
    if (S.aliases.length !== before) {
      await TX.store.set("aliases", S.aliases);
      _rebuild_index();
    }
    if (err) throw err;
    return { added };
  }
  function rematch(results) {
    _need();
    const out = TX.alias_store.rematch(S.index, results, S.settings.thMatch, S.settings.thReview,
      { mark_duplicates: S.settings.reviewDuplicateRows === true });
    if (S.settings.rejectStrengthDiff !== false) TX.matcher.reject_strength_diff(out);   // CHỈ BẢN WEB: như runCompare
    out.forEach((n, i) => { if (results[i] && results[i].input_stt !== undefined) n.input_stt = results[i].input_stt; });
    return out;
  }

  // ---------------------------------------------------------------- xuất Excel
  const defaultOutName = (srcName, suffix = "ketqua") => TX.exporter.default_out_name(srcName || "ketqua.xlsx", suffix);

  async function exportPlain(results, fileName) {
    const name = fileName || defaultOutName(S.lastSourceName);
    return _save(name, XLSX_MIME, ".xlsx", "Excel", () => TX.exporter.export_plain(results));
  }
  /** Dòng "Khớp" như trên bảng: tool tự khớp, hoặc người dùng đã Xác nhận (style.js: view_status). */
  const _is_khop = (r) => r.status === "MATCH"
    || (r.review_decision === "ACCEPT" && ["REVIEW", "FOUND_NAME", "NO_MATCH"].includes(r.status));
  /** STT "12" -> số 12 (Excel hiểu là số); giá trị khác giữ nguyên chuỗi. */
  const _stt_value = (v) => (v !== null && v !== undefined && /^\d{1,9}$/.test(String(v)) ? Number(v) : (v ?? null));

  /** Các dòng sẽ ghi vào mẫu xuất: [[Hoạt chất, Hàm lượng, STT, Mã SP, Tên SP], ...] theo thứ tự dòng input. */
  function matchExportRows(results) {
    return results.filter(_is_khop).slice().sort((a, b) => a.source_row - b.source_row).map((r) => {
      const c = r.chosen_candidate();
      const p = r.parsed;
      // nhiều sản phẩm trùng (tied_best): ghi tất cả vào CÙNG 1 ô, mỗi sản phẩm 1 dòng (người dùng chốt 2026-11-28)
      const tied = r.tied_best();
      const prods = tied.length ? tied : r.chosen_candidates();     // gồm cả khi người dùng xác nhận NHIỀU sản phẩm
      return [p ? p.raw_ingredient : "", p ? p.raw_strength : "", _stt_value(r.input_stt),
        prods.length ? prods.map((x) => x.product_code).join("\n") : (r.matched_code || ""),
        prods.map((x) => x.product_name).join("\n")];
    });
  }
  /** Xuất theo mẫu cố định (data/export_template.js), CHỈ các dòng Khớp. -> {fileName, how, rows} */
  async function exportMatchTemplate(results, fileName) {
    const rows = matchExportRows(results);
    if (!rows.length) throw new Error("Chưa có dòng nào Khớp để xuất. Xác nhận các dòng Cần duyệt trước, hoặc kiểm tra lại file input.");
    const t = globalThis.TX_EXPORT_TEMPLATE;
    if (!t || !t.b64) throw new Error("Thiếu file mẫu xuất trong bản dựng (data/export_template.js).");
    const bin = typeof atob === "function" ? atob(t.b64) : Buffer.from(t.b64, "base64").toString("binary");
    const tpl = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) tpl[i] = bin.charCodeAt(i);
    const name = fileName || defaultOutName(S.lastSourceName);
    const out = await _save(name, XLSX_MIME, ".xlsx", "Excel", () => TX.exporter.export_match_template(rows, tpl.buffer));
    return Object.assign({ rows: rows.length }, out);
  }

  async function exportWithTemplate(results, templateFile, fileName) {
    const tpl = await _buffer_of(templateFile);
    const name = fileName || defaultOutName(S.lastSourceName);
    // kiểm template trước khi hỏi nơi lưu: template sai thì báo ngay, không bắt chọn chỗ lưu vô ích
    await TX.exporter.check_template(tpl);
    return _save(name, XLSX_MIME, ".xlsx", "Excel", () => TX.exporter.export_with_template(results, tpl));
  }

  // ---------------------------------------------------------------- master
  const openMasterWorkbook = (file, name) => openWorkbook(file, name);
  function masterDefaults() {
    const d = (seed() && seed().master_defaults) || {};
    const M = TX.master_importer;
    return {
      sheet: d.sheet || M.MASTER_SHEET,
      startRow: d.start_row || M.MASTER_START_ROW,
      columnMap: Object.assign({}, d.column_map || M.MASTER_COLUMN_MAP),
    };
  }

  // master_importer.py: import_master  +  master_store.import_and_normalize
  async function importMaster(wb, opts = {}, onProgress) {
    await init();
    const def = masterDefaults();
    const sheet = opts.sheet || def.sheet;
    const startRow = Number(opts.startRow) || def.startRow;
    // cột để trống (Dạng bào chế / Đường dùng là tuỳ chọn) -> không đọc
    const columnMap = Object.fromEntries(Object.entries(opts.columnMap || def.columnMap).filter(([, v]) => v));
    const cb = (p, d, t) => { if (typeof onProgress === "function") onProgress(p, d, t); };
    const tick = () => new Promise((r) => setTimeout(r, 0));

    cb("Đọc file", 0, 1); await tick();
    const [rows, rejects, stats] = TX.master_importer.read_master(wb, sheet, startRow, columnMap);
    cb("Đọc file", 1, 1);

    const import_id = (S.counters.import_id || 0) + 1;
    const log = {
      ImportId: import_id, ImportedAt: now_utc_iso(), SourceName: wb.name || "", SheetName: sheet,
      StartRow: startRow, ColumnMap: Object.assign({}, columnMap),
      RowsRead: rows.length + rejects.length, RowsInserted: rows.length, RowsSkipped: rejects.length,
      Notes: Object.assign({}, stats),
    };

    // ĐỒNG BỘ TẠI CHỖ như SQLite (thứ tự = rowid): mã còn trong file giữ vị trí cũ và được cập nhật,
    // mã mới thêm cuối theo thứ tự file, mã không còn bị xoá.
    const fresh = new Map(rows.map((r) => [r.ProductCode, r]));
    const mk = (r) => Object.assign({ ProductCode: r.ProductCode, ProductName: r.ProductName ?? null,
      ActiveIngredient: r.ActiveIngredient ?? null, Strength: r.Strength ?? null },
      // CHỈ BẢN WEB: Dạng bào chế / Đường dùng (chỉ khi có chọn cột)
      columnMap.DosageForm ? { DosageForm: r.DosageForm ?? null } : {}, columnMap.Route ? { Route: r.Route ?? null } : {},
      { SourceRow: r.SourceRow });
    const next = [];
    const kept = new Set();
    for (const p of S.products) {
      const r = fresh.get(p.ProductCode);
      if (r) { next.push(mk(r)); kept.add(p.ProductCode); }
    }
    for (const r of rows) if (!kept.has(r.ProductCode)) next.push(mk(r));

    cb("Chuẩn hoá", 0, 1); await tick();
    const prevProducts = S.products, prevTables = S.tables;
    S.products = next;
    let normalize;
    try { normalize = _renormalize(); }
    catch (e) { S.products = prevProducts; S.tables = prevTables; _renormalize(); throw e; }
    cb("Chuẩn hoá", 1, 1);

    S.importLog.push(log);
    while (S.importLog.length > 50) S.importLog.shift();
    S.rejects = rejects;
    S.counters.import_id = import_id;
    await TX.store.setMany({ products: S.products, import_log: S.importLog, import_rejects: S.rejects, counters: S.counters });
    return { import_id, inserted: rows.length, rejected: rejects.length, stats, rejects, normalize };
  }

  function lastImportRejects() { return clone(S.rejects); }

  /** Sửa tay master trên tab Master data (người dùng chốt 2026-11-24).
   *  changes = [{ProductCode, ProductName?, ActiveIngredient?, Strength?}] — chỉ 3 trường này sửa được.
   *  Làm sạch khoảng trắng như khi nạp file (master_importer.clean); ProductName bắt buộc (MASTER_REQUIRED).
   *  Sau đó chuẩn hoá lại master (bóc tách lại) + dựng lại index; lỗi thì trả master về như cũ.
   *  -> { updated, edits:[{ProductCode, field, before, after}], normalize } */
  const EDITABLE_FIELDS = ["ProductName", "ActiveIngredient", "Strength", "DosageForm", "Route"];
  async function updateProducts(changes) {
    await init();
    const byCode = new Map(S.products.map((p, i) => [p.ProductCode, i]));
    const next = S.products.slice();
    const edits = [];
    for (const ch of changes || []) {
      const i = byCode.get(ch && ch.ProductCode);
      if (i === undefined) throw new Error(`Không có sản phẩm mã ${ch && ch.ProductCode} trong master.`);
      const p = Object.assign({}, next[i]);
      for (const f of EDITABLE_FIELDS) {
        if (!Object.prototype.hasOwnProperty.call(ch, f)) continue;
        const v = TX.master_importer.clean(ch[f]);
        if (f === "ProductName" && !v) throw new Error(`Mã ${p.ProductCode}: Tên Sản Phẩm không được để trống.`);
        if ((p[f] ?? null) !== v) { edits.push({ ProductCode: p.ProductCode, field: f, before: p[f] ?? null, after: v }); p[f] = v; }
      }
      next[i] = p;
    }
    if (!edits.length) return { updated: 0, edits: [], normalize: S.normStats || null };
    const prevProducts = S.products, prevTables = S.tables;
    S.products = next;
    let normalize;
    try { normalize = _renormalize(); }
    catch (e) { S.products = prevProducts; S.tables = prevTables; _renormalize(); throw e; }
    const at = now_utc_iso();
    for (const e of edits) S.masterEdits.push(Object.assign({ at }, e));
    while (S.masterEdits.length > 1000) S.masterEdits.shift();
    await TX.store.setMany({ products: S.products, master_edits: S.masterEdits });
    return { updated: new Set(edits.map((e) => e.ProductCode)).size, edits, normalize };
  }

  // tab_master.py: refresh
  function masterHealth() {
    if (!S.tables) return { OK: 0, NEEDS_REVIEW: 0, NO_DATA: 0, special: 0 };
    const st = { OK: 0, NEEDS_REVIEW: 0, NO_DATA: 0 };
    for (const r of S.tables.MasterParseStatus) st[r.Status] = (st[r.Status] || 0) + 1;
    st.special = new Set(S.tables.MasterSpecialRule.map((r) => r.ProductCode)).size;
    return st;
  }

  // tab_master.py: like_pattern + _SQL
  const _ascii_lower = (s) => s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
  /** LIKE '%t%' ESCAPE '\' với t đã thoát % _ \ -> "chứa chuỗi", hoa/thường chỉ với chữ ASCII (như SQLite). */
  function _like_contains(text) {
    const t = _ascii_lower(py.strip(text || ""));
    return (v) => _ascii_lower(v === null || v === undefined ? "" : String(v)).includes(t);
  }
  // codeText: tìm thêm theo Mã sản phẩm (chứa chuỗi, cùng cách như 2 ô kia) — người dùng yêu cầu 2026-11-28
  function searchMaster(ingredientText, strengthText, limit = 3000, codeText = "") {
    if (!S.tables) return [];
    const okAi = _like_contains(ingredientText), okSt = _like_contains(strengthText), okCode = _like_contains(codeText);
    const L = _lookup();
    const hits = [];
    S.products.forEach((p, i) => {
      if (okCode(p.ProductCode) && okAi(p.ActiveIngredient) && okSt(p.Strength)) hits.push([p, i]);
    });
    hits.sort((a, b) => (a[0].SourceRow - b[0].SourceRow) || (a[1] - b[1]));
    return hits.slice(0, limit).map(([p]) => ({
      ProductCode: p.ProductCode, ProductName: p.ProductName, ActiveIngredient: p.ActiveIngredient ?? null,
      Strength: p.Strength ?? null, DosageForm: p.DosageForm ?? null, Route: p.Route ?? null,
      Parsed: L.parsed.has(p.ProductCode) ? L.parsed.get(p.ProductCode) : null,
      Status: L.status.has(p.ProductCode) ? L.status.get(p.ProductCode) : null,
      IsSpecial: L.special.has(p.ProductCode),
    }));
  }

  // ---------------------------------------------------------------- cấu hình & dữ liệu
  const getSettings = () => clone(S.settings || DEFAULT_SETTINGS);
  async function saveSettings(partial) {
    if (partial && partial.saveMode !== undefined && !["ask", "download"].includes(partial.saveMode)) {
      throw new Error("Cách lưu file không hợp lệ (chỉ 'ask' hoặc 'download').");
    }
    S.settings = _merge_settings(S.settings || DEFAULT_SETTINGS, partial);
    await TX.store.set("settings", S.settings);
    return getSettings();
  }

  const getSpecialRules = () => clone(S.rules);
  async function setSpecialRules(obj) {
    await init();
    if (typeof obj === "string") {
      try { obj = JSON.parse(obj); } catch (e) { throw new Error("special_rules.json không phải JSON hợp lệ: " + e.message); }
    }
    _validate_rules(obj);
    const prev = S.rules;
    S.rules = clone(obj);
    try { _renormalize(); }
    catch (e) { S.rules = prev; _renormalize(); throw e; }
    await TX.store.set("special_rules", S.rules);
    return { health: masterHealth(), normalize: Object.assign({}, S.normStats) };
  }

  function _stamp(d = new Date()) {
    const p = (x) => String(x).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  function backupObject() {
    return {
      kind: BACKUP_KIND, format: 1, version: TX.VERSION, exportedAt: now_utc_iso(),
      data: {
        products: S.products, import_log: S.importLog, import_rejects: S.rejects, aliases: S.aliases,
        special_rules: S.rules, settings: S.settings, runs: S.runs, counters: S.counters,
        master_edits: S.masterEdits,
        // tab Điền mẫu (spec §11): bộ trường, Bên B, tuỳ chọn, mẫu đã nhớ. Không có phiên, không có API key.
        fill: { fieldsets: TX.store.get("fill.fieldsets", null), saved: TX.store.get("fill.saved", null),
          settings: TX.store.get("fill.settings", null), lists: TX.store.get("fill.lists", null),
          memory: TX.store.get("fill.memory", null) },
      },
    };
  }
  async function exportBackup() {
    const text = JSON.stringify(backupObject(), null, 1);
    const r = await _save(`ToolExcel_saoluu_${_stamp()}.json`, "application/json", ".json", "Sao lưu ToolExcel",
      async () => text);
    return r;
  }

  async function importBackup(file) {
    await init();
    let obj;
    try { obj = typeof file === "object" && file && file.kind === BACKUP_KIND ? file : JSON.parse(await _text_of(file)); }
    catch (e) { throw new Error("File sao lưu không phải JSON hợp lệ."); }
    if (!obj || obj.kind !== BACKUP_KIND || !obj.data) throw new Error("Đây không phải file sao lưu của ToolExcel.");
    const d = obj.data;
    if (!Array.isArray(d.products) || !d.products.every((p) => p && typeof p.ProductCode === "string" && p.ProductCode)) {
      throw new Error("File sao lưu hỏng: danh sách sản phẩm không hợp lệ.");
    }
    _validate_rules(d.special_rules);
    if (d.aliases !== undefined && !Array.isArray(d.aliases)) throw new Error("File sao lưu hỏng: AliasMap không hợp lệ.");

    const prev = { products: S.products, aliases: S.aliases, rules: S.rules, tables: S.tables };
    S.products = clone(d.products); S.aliases = clone(d.aliases || []); S.rules = clone(d.special_rules);
    try { S.tables = null; _renormalize(); }
    catch (e) { Object.assign(S, { products: prev.products, aliases: prev.aliases, rules: prev.rules, tables: null }); _renormalize(); throw e; }
    S.importLog = clone(d.import_log || []);
    S.rejects = clone(d.import_rejects || []);
    S.runs = clone(d.runs || []).slice(-MAX_RUNS);
    S.masterEdits = clone(d.master_edits || []);
    S.counters = Object.assign({ import_id: 0, run_id: 0 }, clone(d.counters || {}));
    S.settings = _merge_settings(DEFAULT_SETTINGS, d.settings || {});
    await TX.store.setMany({
      products: S.products, aliases: S.aliases, special_rules: S.rules, import_log: S.importLog,
      import_rejects: S.rejects, runs: S.runs, counters: S.counters, settings: S.settings,
      master_edits: S.masterEdits,
    });
    if (d.fill && typeof d.fill === "object") {
      const f = {};
      for (const k of ["fieldsets", "saved", "settings", "lists", "memory"]) if (d.fill[k]) f["fill." + k] = clone(d.fill[k]);
      if (Object.keys(f).length) await TX.store.setMany(f);
    }
    return { productCount: S.products.length, health: masterHealth() };
  }

  async function resetToSeed() {
    await init();
    const d = _seed_data();
    S.products = d.products; S.aliases = d.aliases; S.rules = d.special_rules;
    S.importLog = d.import_log; S.rejects = [];
    S.tables = null;
    _renormalize();
    await TX.store.setMany(Object.assign({}, d, { seed_version: (seed() && seed().version) || 1 }));
    return { productCount: S.products.length, importInfo: _import_info(), health: masterHealth() };
  }

  function runHistory() {
    return clone(S.runs).reverse().map((r) => ({ runId: r.runId, at: r.at, source: r.source, counts: r.counts,
      rowsTotal: r.rowsTotal }));
  }

  TX.app = {
    init, info,
    openWorkbook, peek, guessColumns, bestSheet,
    runCompare, decide, aliasPairsOf, approveAliases, rematch,
    defaultOutName, exportPlain, exportWithTemplate, exportMatchTemplate, matchExportRows,
    openMasterWorkbook, masterDefaults, importMaster, masterHealth, searchMaster, lastImportRejects, updateProducts,
    getSettings, saveSettings, getSpecialRules, setSpecialRules,
    exportBackup, importBackup, resetToSeed, runHistory,
    saveFile: _save,
    // cho test / chẩn đoán
    _state: S, _backupObject: backupObject, _lastSaved: null,
  };
})(globalThis.TX);
