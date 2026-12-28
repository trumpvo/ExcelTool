/* Tab Điền mẫu — điều phối phiên (spec web/SPEC_DIEN_MAU.md §1, §11, G5; task T012).
 *
 * Trạng thái phiên:  S0 Trống ─► S1 Đã nạp file ─► S2 Dữ liệu đã duyệt ─► S3 Đề xuất đã duyệt ─► S4 Bản điền đã duyệt
 *                    ─► S5 Checklist ─► S6 Đã xuất
 * Cổng duyệt: mọi bước chỉ sang trạng thái kế khi can_advance(...).ok — không có bước nào tự chuyển.
 * Quay lui về trạng thái X xoá kết quả của các bước sau X (UI hỏi xác nhận trước khi gọi back()).
 *
 * Phiên lưu tạm ở TX.store key "fill.session" (không vào file sao lưu). Bytes Word/Excel chỉ lưu khi nơi lưu là
 * IndexedDB và tổng ≤ 30 MB (localStorage nhỏ, ghi lỗi sẽ kéo cả kho dữ liệu về "chỉ bộ nhớ"). Không lưu bytes PDF,
 * chỉ lưu ảnh trang 1 đã chụp. Thiếu bytes khi khôi phục -> UI yêu cầu nạp lại file (so sha256).
 */
(function (TX) {
  "use strict";

  const SCHEMA = "toolexcel.fill-session/1";
  const KEY = "fill.session";
  const STATES = ["S0", "S1", "S2", "S3", "S4", "S5", "S6"];
  const MAX_SESSION_BYTES = 30 * 1048576;
  const LIMITS = { pdfs: 20, wordBytes: 20 * 1048576, excelBytes: 20 * 1048576, rows: 2000 };   // G5

  const now = () => new Date().toISOString();
  const idx = (s) => STATES.indexOf(s);

  function newSession(fieldsetId) {
    return {
      schema: SCHEMA, state: "S0", created_at: now(), updated_at: now(), fieldset_id: fieldsetId || null,
      template: null,          // { name, sha256, size, application, gate, confirmed, doc?: {name, sha256} }
      pdfs: [],                // [{ name, sha256, pages, profile, capture:{region, px, image?}, sent, previewed }]
      lists: [],               // [{ field, excel:{name, sha256, sheet, header_row, start_row, map, filters}, rows, approved }]
      values: {},              // { field: Value (spec §3.4) }
      spots: [],               // Spot[] (spec §3.5) + reviewed (bước 4)
      checklist: null,         // [{ id, level, items }]
      output: null,            // { name, sha256, mode }
      decisions: [],           // [{ at, what, ref, from, to }]
      ai_calls: [],            // [{ id, kind, pdf, at, ok, provider, model, ms, usage, code?, error?, result? }] (không có ảnh)
    };
  }

  function _fieldsOf(fieldset) { return (fieldset && fieldset.fields) || []; }

  /** Trường cần có giá trị được duyệt ở bước 2: required, và không phải derived (tự tính). */
  function _needsReview(f) { return f.source !== "derived" && f.type !== "list"; }

  /** can_advance(session, fieldset) -> { ok, why, pending } cho cổng ra khỏi trạng thái hiện tại. */
  function can_advance(session, fieldset) {
    const s = session;
    switch (s.state) {
      case "S0": {
        if (!s.template) return { ok: false, why: "Chưa chọn file Word mẫu." };
        if (!s.template.confirmed) return { ok: false, why: "Chưa xác nhận dùng file Word này (bảng kiểm định dạng)." };
        return { ok: true };
      }
      case "S1": {
        const pending = [];
        for (const f of _fieldsOf(fieldset)) {
          if (!_needsReview(f)) continue;
          const v = s.values[f.name];
          const has = v && v.value !== "" && v.value !== null && v.value !== undefined;
          if (has && v.status === "pending") pending.push(f.name);
          else if (!has && f.required && f.fill !== false) pending.push(f.name);   // fill:false chỉ để kiểm chéo
        }
        for (const f of _fieldsOf(fieldset)) {
          if (f.type !== "list") continue;
          const l = s.lists.find((x) => x.field === f.name);
          if (f.required && (!l || !l.approved)) pending.push(f.name);
        }
        return pending.length
          ? { ok: false, why: `Còn ${pending.length} trường chưa duyệt hoặc chưa có giá trị.`, pending }
          : { ok: true };
      }
      case "S2": {
        const pending = s.spots.filter((p) => p.status === "pending").map((p) => p.id);
        const noField = s.spots.filter((p) => p.status === "accepted" && (p.kind === "row"
          ? !(p.list && (p.cells || []).some((c) => c.col)) : !p.field && p.action !== "delete")).map((p) => p.id);
        if (pending.length) return { ok: false, why: `Còn ${pending.length} chỗ điền chưa duyệt.`, pending };
        if (noField.length) return { ok: false, why: `${noField.length} chỗ đã nhận nhưng chưa gán trường.`, pending: noField };
        if (!s.spots.some((p) => p.status === "accepted")) return { ok: false, why: "Chưa có chỗ điền nào được nhận." };
        return { ok: true };
      }
      case "S3": {
        const pending = s.spots.filter((p) => p.status === "accepted" && !p.reviewed).map((p) => p.id);
        return pending.length ? { ok: false, why: `Còn ${pending.length} chỗ đã điền chưa đánh dấu "Đúng".`, pending } : { ok: true };
      }
      case "S4": {
        if (!s.checklist) return { ok: false, why: "Chưa chạy checklist." };
        const errs = s.checklist.filter((c) => c.level === "error");
        const blocked = s.checklist.filter((c) => c.block);
        if (blocked.length) return { ok: false, why: `Checklist có lỗi chặn xuất: ${blocked.map((c) => c.label || c.id).join(", ")}.`, pending: blocked.map((c) => c.id) };
        if (errs.length && !s.force_export) return { ok: false, why: `Checklist còn ${errs.length} lỗi.`, pending: errs.map((c) => c.id) };
        return { ok: true };
      }
      case "S5": return s.output ? { ok: true } : { ok: false, why: "Chưa xuất file." };
      default: return { ok: false, why: "Phiên đã xong." };
    }
  }

  function _log(s, what, ref, from, to) { s.decisions.push({ at: now(), what, ref, from, to }); s.updated_at = now(); }

  /** Sang trạng thái kế nếu cổng cho phép. -> trạng thái mới. Ném lỗi nếu chưa được. */
  function advance(session, fieldset) {
    const g = can_advance(session, fieldset);
    if (!g.ok) throw new Error(g.why);
    const from = session.state, to = STATES[idx(from) + 1];
    session.state = to;
    _log(session, "state", null, from, to);
    return to;
  }

  // ---- bước "Duyệt bản điền" (gộp S2 chọn chỗ + S3 duyệt, chốt 2026-12-14): code tự nhận chỗ chắc, user duyệt trên bản đã điền
  const _lost = (sp) => (sp.flags || []).some((f) => f === "not_found" || f === "ambiguous");
  /**
   * Tự nhận chỗ điền đủ chắc (AI / mẫu đã nhớ, không đỏ, có trường hoặc là xoá chữ hướng dẫn) và dòng mẫu bảng lặp đã ghép cột.
   * Chỗ đỏ, chỗ code quét thấy, chỗ không định vị được -> để "chờ" (UI: mục Cần xử lý). -> số chỗ đã nhận
   */
  function autoAccept(session, fs) {
    let n = 0;
    for (const sp of session.spots) {
      if (sp.status !== "pending") continue;
      const ok = sp.kind === "row" ? !!(sp.list && (sp.cells || []).some((c) => c.col))
        : (sp.origin === "ai" || sp.origin === "memory" || (sp.origin === "scan" && !!sp.field)) && sp.color !== "red" && !_lost(sp) && (sp.field ? !!_field(fs, sp.field) : sp.action === "delete");
      if (!ok) continue;
      sp.status = "accepted";
      delete sp.reviewed;
      n++;
    }
    if (n) _log(session, "spot.auto_accept", null, null, n);
    return n;
  }
  /** Cổng ra khỏi bước Duyệt bản điền: chỗ điền đã chốt (S2) + mọi chỗ đã nhận được đánh dấu Đúng (S3). */
  function reviewGate(session, fs) {
    if (session.state === "S3") return can_advance(session, fs);
    if (session.state !== "S2") return can_advance(session, fs);
    const g = can_advance(session, fs);
    if (!g.ok) return g;
    const pending = session.spots.filter((p) => p.status === "accepted" && !p.reviewed).map((p) => p.id);
    return pending.length ? { ok: false, why: `Còn ${pending.length} chỗ đã điền chưa đánh dấu "Đúng".`, pending } : { ok: true };
  }
  /** Xong bước Duyệt bản điền: S2 -> S3 -> S4. -> trạng thái mới */
  function finishReview(session, fs) {
    const g = reviewGate(session, fs);
    if (!g.ok) throw new Error(g.why);
    if (session.state === "S2") advance(session, fs);
    return advance(session, fs);
  }

  /** Bao nhiêu kết quả sẽ mất nếu quay về trạng thái `to` (để UI hỏi xác nhận). */
  function back_loss(session, to) {
    const t = idx(to);
    const loss = [];
    if (t < 1 && Object.keys(session.values).length) loss.push("giá trị đã duyệt");
    if (t < 2 && session.spots.length) loss.push("chỗ điền đã duyệt");
    if (t < 3 && session.spots.some((p) => p.reviewed)) loss.push("đánh dấu duyệt bản điền");
    if (t < 4 && session.checklist) loss.push("kết quả checklist");
    if (t < 5 && session.output) loss.push("file đã xuất");
    return loss;
  }

  /** Quay về trạng thái `to` (trước trạng thái hiện tại), xoá kết quả các bước sau. */
  function back(session, to) {
    const t = idx(to), cur = idx(session.state);
    if (t < 0 || t >= cur) throw new Error(`Không quay về ${to} từ ${session.state}.`);
    if (t < 1) { session.values = {}; for (const l of session.lists) l.approved = false; }
    if (t < 2) session.spots = [];
    if (t < 3) { for (const p of session.spots) delete p.reviewed; delete session.semantic; delete session.semantic_previewed; }
    if (t < 4) { session.checklist = null; delete session.force_export; }
    if (t < 5) session.output = null;
    _log(session, "back", null, session.state, to);
    session.state = to;
    return to;
  }

  /** check_limits({pdfs, wordBytes, excelBytes, rows}) -> [lỗi tiếng Việt] (G5). */
  function check_limits(x) {
    const e = [];
    const mb = (n) => `${Math.round(n / 1048576)} MB`;
    if (x.pdfs > LIMITS.pdfs) e.push(`Tối đa ${LIMITS.pdfs} file PDF mỗi phiên (đang có ${x.pdfs}).`);
    if (x.wordBytes > LIMITS.wordBytes) e.push(`File Word quá lớn (${mb(x.wordBytes)}, tối đa ${mb(LIMITS.wordBytes)}).`);
    if (x.excelBytes > LIMITS.excelBytes) e.push(`File Excel quá lớn (${mb(x.excelBytes)}, tối đa ${mb(LIMITS.excelBytes)}).`);
    if (x.rows > LIMITS.rows) e.push(`Danh sách quá dài (${x.rows} dòng, tối đa ${LIMITS.rows} dòng mỗi bảng).`);
    return e;
  }

  // ------------------------------------------------------------------ lưu / khôi phục phiên
  function _b64(u8) {
    let s = "";
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function _unb64(s) {
    const bin = atob(s), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }

  /** Lưu phiên. blobs = { word?: Uint8Array, excel?: {[sha256]: Uint8Array} }. -> { savedBytes: bool, backend } */
  async function saveSession(session, blobs = {}) {
    session.updated_at = now();
    const rec = { session };
    const total = (blobs.word ? blobs.word.length : 0) +
      Object.values(blobs.excel || {}).reduce((a, b) => a + b.length, 0);
    const keepBytes = TX.store.backend === "indexeddb" && total > 0 && total <= MAX_SESSION_BYTES;
    if (keepBytes) {
      rec.blobs = { word: blobs.word ? _b64(blobs.word) : null, excel: {} };
      for (const [k, v] of Object.entries(blobs.excel || {})) rec.blobs.excel[k] = _b64(v);
    }
    await TX.store.set(KEY, rec);
    return { savedBytes: keepBytes, backend: TX.store.backend };
  }

  /** -> { session, blobs:{word, excel} } | null. Phiên khác schema -> bỏ (null). */
  function loadSession() {
    const rec = TX.store.get(KEY, null);
    if (!rec || !rec.session || rec.session.schema !== SCHEMA) return null;
    const blobs = { word: null, excel: {} };
    if (rec.blobs) {
      if (rec.blobs.word) blobs.word = _unb64(rec.blobs.word);
      for (const [k, v] of Object.entries(rec.blobs.excel || {})) blobs.excel[k] = _unb64(v);
    }
    return { session: rec.session, blobs };
  }

  async function clearSession() { await TX.store.del(KEY); }

  /** Bộ trường đang dùng: bộ user đã lưu (fill.fieldsets) hoặc bộ có sẵn. */
  function fieldsets() {
    const saved = TX.store.get("fill.fieldsets", null);
    const own = saved && Array.isArray(saved.fieldsets) ? saved.fieldsets : [];
    const ids = new Set(own.map((f) => f.id));
    return [...own, ...TX.fill_presets.fieldsets.filter((f) => !ids.has(f.id))];
  }
  function fieldset(id) { return fieldsets().find((f) => f.id === id) || null; }

  // ------------------------------------------------------------------ PDF nguồn
  const _fold = (s) => String(s).normalize("NFD").replace(/\p{Mn}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
  /** Đoán hồ sơ PDF theo tên file: filename_hint (regex) trước, rồi từ khoá name_hints (không dấu, nguyên từ). */
  function guess_profile(fileName, fs) {
    const profiles = (fs && fs.profiles) || [];
    const base = String(fileName).replace(/\.pdf$/i, "");
    for (const p of profiles) {
      if (!p.filename_hint) continue;
      try { if (new RegExp(p.filename_hint, "u").test(base)) return p.id; } catch (e) { /* regex hỏng: bỏ qua */ }
    }
    // tách chữ/số dính nhau ("01TTK" -> "01 ttk") rồi so nguyên từ
    const words = " " + _fold(base).replace(/[^a-z0-9]+/g, " ").replace(/(\d)([a-z])/g, "$1 $2").replace(/([a-z])(\d)/g, "$1 $2") + " ";
    for (const p of profiles) for (const h of p.name_hints || []) if (words.includes(" " + _fold(h) + " ")) return p.id;
    return null;
  }
  /** Thông tin nhẹ của 1 PDF (không đọc chữ cả file): { name, size, sha256, pages }. */
  async function pdf_info(src, name) {
    const bytes = src && typeof src.arrayBuffer === "function" ? new Uint8Array(await src.arrayBuffer()) : new Uint8Array(src);
    const sha = await TX.docx.sha256(bytes);
    TX.pdf.ensure_worker();
    let pdf;
    try { pdf = await globalThis.pdfjsLib.getDocument({ data: bytes.slice(0), isEvalSupported: false }).promise; }
    catch (e) {
      if (/password/i.test(String(e && e.message))) throw new Error("PDF có mật khẩu, không chụp được trang 1.");
      throw new Error("Không mở được file PDF: " + String(e && e.message || e));
    }
    const pages = pdf.numPages;
    try { await pdf.destroy(); } catch (e) { /* bỏ qua */ }
    return { name: name || (src && src.name) || "file.pdf", size: bytes.length, sha256: sha, pages };
  }

  // ------------------------------------------------------------------ Cấu hình: Bên B (saved), tuỳ chọn điền, bộ trường
  const SAVED_KEY = "fill.saved", SETTINGS_KEY = "fill.settings", FIELDSETS_KEY = "fill.fieldsets";
  // use_memory: nhớ / nạp lại cách điền mẫu (§6.7). Tạm TẮT mặc định khi đang phát triển (mỗi lần chạy như mới) — 2026-12-20
  // restore_session: mở lại tool thì khôi phục phiên đang làm. Tạm TẮT mặc định khi đang phát triển — 2026-12-20
  const DEFAULT_SETTINGS = { mode: "track", keep_highlight: true, strip_yellow: false, use_memory: false, restore_session: false };
  const _empty = (v) => v === null || v === undefined || String(v).trim() === "";
  const _clone = (x) => JSON.parse(JSON.stringify(x));

  /** Giá trị cố định (nguồn `saved`, vd Bên B): { field: chuỗi } */
  function savedValues() { const r = TX.store.get(SAVED_KEY, null); return (r && r.values) || {}; }
  async function setSavedValues(values) {
    const clean = {};
    for (const [k, v] of Object.entries(values || {})) if (!_empty(v)) clean[k] = String(v).trim();
    await TX.store.set(SAVED_KEY, { schema: 1, values: clean });
  }
  function settings() { return Object.assign({}, DEFAULT_SETTINGS, TX.store.get(SETTINGS_KEY, null) || {}); }
  async function saveSettings(partial) {
    const s = Object.assign(settings(), partial || {}, { schema: 1 });
    if (!["track", "direct"].includes(s.mode)) throw new Error("Chế độ ghi không hợp lệ.");
    await TX.store.set(SETTINGS_KEY, s);
    return s;
  }
  /** Bộ trường do user lưu (trình sửa / nhập JSON). Lỗi -> ném Error tiếng Việt. */
  async function saveFieldset(fs) {
    const errs = TX.fill_fields.validate_fieldset(fs);
    if (errs.length) throw new Error("Bộ trường không hợp lệ:\n• " + errs.join("\n• "));
    const saved = TX.store.get(FIELDSETS_KEY, null);
    const own = saved && Array.isArray(saved.fieldsets) ? saved.fieldsets.filter((f) => f.id !== fs.id) : [];
    own.push(_clone(fs));
    await TX.store.set(FIELDSETS_KEY, { schema: 1, fieldsets: own });
  }
  /** Lưu vùng cắt trang 1 mới cho 1 hồ sơ PDF (user kéo khung, "Lưu vùng này cho hồ sơ"). -> bộ trường mới */
  async function saveProfileRegion(fsId, profileId, region) {
    const fs = _clone(fieldset(fsId));
    const p = fs && (fs.profiles || []).find((x) => x.id === profileId);
    if (!p) throw new Error("Không có hồ sơ này trong bộ trường.");
    const r = {};
    for (const k of ["y0", "y1", "x0", "x1"]) r[k] = Math.round(Math.min(1, Math.max(0, +region[k])) * 1000) / 1000;
    if (!(r.y1 - r.y0 >= 0.02 && r.x1 - r.x0 >= 0.05)) throw new Error("Vùng cắt quá nhỏ.");
    p.region = r;
    await saveFieldset(fs);
    return fs;
  }
  /** Xoá bộ trường user đã lưu (bộ có sẵn cùng id hiện lại). */
  async function deleteFieldset(id) {
    const saved = TX.store.get(FIELDSETS_KEY, null);
    const own = saved && Array.isArray(saved.fieldsets) ? saved.fieldsets.filter((f) => f.id !== id) : [];
    await TX.store.set(FIELDSETS_KEY, { schema: 1, fieldsets: own });
  }
  const isPreset = (id) => TX.fill_presets.fieldsets.some((f) => f.id === id);
  const isCustom = (id) => { const s = TX.store.get(FIELDSETS_KEY, null); return !!(s && (s.fieldsets || []).some((f) => f.id === id)); };

  // ------------------------------------------------------------------ bước 2: giá trị
  const _field = (fs, name) => _fieldsOf(fs).find((f) => f.name === name) || null;

  /** Đổ giá trị `saved` từ Cấu hình vào phiên (trường chưa có). Trạng thái "pending": user vẫn phải xác nhận. -> số trường đổ */
  function prefill(session, fs) {
    const saved = savedValues();
    let n = 0;
    for (const f of _fieldsOf(fs)) {
      if (f.source !== "saved" || session.values[f.name] || _empty(saved[f.name])) continue;
      const p = TX.fill_fields.parse(f.type, saved[f.name], f);
      // giá trị cố định từ Cấu hình: coi như đã xác nhận (chốt 2026-12-14); sai định dạng thì vẫn chờ để user sửa
      session.values[f.name] = { field: f.name, value: p.ok ? p.value : null, raw: saved[f.name], origin: "saved",
        status: p.ok ? "confirmed" : "pending", error: p.ok ? undefined : p.error };
      n++;
    }
    if (n) _log(session, "value.prefill_saved", null, null, n);
    return n;
  }

  /** User nhập/sửa giá trị 1 trường. raw rỗng = xoá. -> { ok, error? } (lỗi vẫn giữ raw để hiện lại). */
  function setValue(session, fs, name, raw, opts = {}) {
    const f = _field(fs, name);
    if (!f) throw new Error(`Không có trường "${name}".`);
    const prev = session.values[name] || null;
    if (_empty(raw)) {
      if (prev) { delete session.values[name]; _log(session, "value.clear", name, prev.value, null); }
      return { ok: true };
    }
    const p = TX.fill_fields.parse(f.type, raw, f);
    if (!p.ok) {
      session.values[name] = Object.assign({}, prev || {}, { field: name, value: null, raw: String(raw), status: "pending", error: p.error,
        origin: "user" });
      return { ok: false, error: p.error };
    }
    const fromAi = prev && prev.origin === "ai_pdf" && prev.value !== p.value;
    const v = { field: name, value: p.value, raw: String(raw), origin: "user", status: fromAi ? "edited" : "confirmed" };
    if (opts.pdf || (prev && prev.pdf)) v.pdf = opts.pdf || prev.pdf;
    if (prev && prev.reads) v.reads = prev.reads;
    session.values[name] = v;
    if (!prev || prev.value !== p.value) _log(session, "value.edit", name, prev ? prev.value : null, p.value);
    return { ok: true };
  }

  /** Xác nhận các giá trị đang chờ (có giá trị, không lỗi). names bỏ trống = mọi trường. -> số đã xác nhận */
  function confirmValues(session, names) {
    let n = 0;
    for (const [k, v] of Object.entries(session.values)) {
      if (names && !names.includes(k)) continue;
      if (v.status !== "pending" || _empty(v.value) || v.error) continue;
      v.status = "confirmed";
      _log(session, "value.confirm", k, null, v.value);
      n++;
    }
    return n;
  }

  /** Trường danh sách: tạm bỏ qua (điền tay sau trong Word) — đến khi có bước Excel (pha 5). */
  function skipList(session, field, skip = true) {
    session.lists = session.lists.filter((l) => l.field !== field);
    if (skip) session.lists.push({ field, skipped: true, approved: true });
    _log(session, skip ? "list.skip" : "list.unskip", field, null, null);
  }

  /** Giá trị cuối của mọi trường (gồm derived). */
  function values(session, fs, opts = {}) {
    return TX.fill_fields.resolve(fs, session.values, { today: opts.today || _today(), lists: listRows(session) });
  }
  /** { tên danh sách: [values…] } của các danh sách đã duyệt (không tính danh sách bỏ qua). */
  function listRows(session) {
    const out = {};
    for (const l of session.lists || []) if (l.approved && !l.skipped && Array.isArray(l.rows)) out[l.field] = l.rows.map((r) => r.values);
    return out;
  }

  // ------------------------------------------------------------------ bước 2: danh sách từ Excel
  const LISTS_KEY = "fill.lists";
  /** Cấu hình Excel đã lưu cho 1 trường danh sách (sheet, dòng tiêu đề, ánh xạ, bộ lọc) — dùng lại lần sau. */
  function listConfig(fsId, field) {
    const all = TX.store.get(LISTS_KEY, null);
    const saved = all && all.configs && all.configs[`${fsId}.${field}`];
    return saved ? _clone(saved) : null;
  }
  async function saveListConfig(fsId, field, cfg) {
    const all = TX.store.get(LISTS_KEY, null) || { schema: 1, configs: {} };
    all.configs = all.configs || {};
    all.configs[`${fsId}.${field}`] = _clone({ sheet: cfg.sheet, header_row: cfg.header_row, start_row: cfg.start_row,
      map: cfg.map, filters: cfg.filters, sort: cfg.sort || null });
    await TX.store.set(LISTS_KEY, all);
  }
  /** Lưới ô của 1 sheet (biểu diễn TX.excel_reader) + vùng gộp ô (đọc từ XML sheet). */
  function sheetGrid(wb, sheet) {
    const grid = TX.excel_reader.sheet_rows(wb, sheet, {}).map((r) => r.map((c) => (c && c.v !== undefined ? c.v : null)));
    const merges = [];
    try {
      const ent = wb._x.sheets.find((s) => s.name === sheet);
      const raw = ent && wb._x.files.get(ent.path);
      const xml = raw ? new TextDecoder().decode(raw) : "";
      for (const m of xml.matchAll(/<mergeCell\s+ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)) {
        merges.push({ r1: +m[2], c1: TX.fill_list.colIndex(m[1]) + 1, r2: +m[4], c2: TX.fill_list.colIndex(m[3]) + 1 });
      }
    } catch (e) { /* không đọc được vùng gộp: dùng cách lấp từ trái */ }
    return { grid, merges };
  }
  /**
   * Đọc danh sách cho trường `field` theo cfg -> { cfg, headers, rows, dropped, error }. Ghi vào phiên (chưa duyệt).
   * src = { name, sha256 }; grid/merges từ sheetGrid.
   */
  function loadList(session, fs, field, src, gm, cfg) {
    const lf = _field(fs, field);
    if (!lf || lf.type !== "list") throw new Error(`"${field}" không phải trường danh sách.`);
    const cols = lf.columns || [];
    const c = Object.assign({}, cfg);
    if (!c.header_row) c.header_row = TX.fill_list.guessHeaderRow(gm.grid, cols) || 1;
    const headers = TX.fill_list.headers(gm.grid, c.header_row, gm.merges);
    if (!c.map) c.map = TX.fill_list.guess(cols, headers);
    if (!c.filters) c.filters = _clone((lf.excel && lf.excel.filters) || []);
    c.filters = c.filters.filter((x) => { const m = /^\{\{([a-z0-9_]+)\}\}$/.exec(String(x.value || "").trim()); return !m || _field(fs, m[1]); });
    if (!c.start_row) c.start_row = c.header_row + 1;
    const v = values(session, fs);
    const res = TX.fill_list.apply(gm.grid, c, cols, { get: (n) => v[n] });
    if (res.error) res.error = res.error.replace(/"([a-z0-9_]+)"/, (m, n) => { const fd = _field(fs, n); return fd ? `"${fd.label}"` : m; });
    if (res.rows.length > LIMITS.rows) throw new Error(check_limits({ rows: res.rows.length }).join(" "));
    const prev = session.lists.find((l) => l.field === field);
    const rec = { field, excel: Object.assign({ name: src.name, sha256: src.sha256 }, _clone(c)), rows: res.rows,
      dropped: res.dropped.slice(0, 300), dropped_count: res.dropped.length, error: res.error || null, approved: false };
    session.lists = session.lists.filter((l) => l.field !== field);
    session.lists.push(rec);
    if (!prev || prev.approved) _log(session, "list.load", field, prev ? prev.rows.length : null, res.rows.length);
    return { cfg: c, headers, rows: res.rows, dropped: res.dropped, error: res.error || null };
  }
  /** Duyệt danh sách (cổng bước 2). Danh sách có dòng lỗi vẫn duyệt được (lỗi hiện ở checklist/bảng). */
  function approveList(session, field, ok = true) {
    const l = session.lists.find((x) => x.field === field);
    if (!l || l.skipped) throw new Error("Chưa đọc danh sách từ Excel.");
    if (ok && l.error) throw new Error(l.error);
    if (ok && !l.rows.length) throw new Error("Danh sách không có dòng nào sau khi lọc.");
    l.approved = !!ok;
    _log(session, ok ? "list.approve" : "list.unapprove", field, null, l.rows.length);
  }
  function _today() {
    const d = new Date(), p = (x) => String(x).padStart(2, "0");
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
  }

  // ------------------------------------------------------------------ bước 2: đọc trang 1 PDF bằng AI (spec §6.2, I1–I5, C1–C6; T049)
  const READ_SYSTEM = [
    "Bạn đọc ảnh vùng đầu trang 1 của một văn bản hành chính Việt Nam (quyết định, công văn, thỏa thuận).",
    "Chỉ trả các khoá được hỏi. Giá trị là chuỗi đúng như in trên giấy, giữ nguyên chính tả; ngày ghi dạng dd/mm/yyyy.",
    "Không đoán: không đọc được hoặc không có trên ảnh thì trả null.",
    "Khoá nào bạn không chắc thì ghi tên khoá vào mảng \"?\".",
    "Chỉ trả JSON. Không giải thích.",
  ].join("\n");

  /** Yêu cầu gửi AI cho 1 hồ sơ: khoá ngắn, mô tả từng khoá, JSON schema. */
  function readRequest(fs, profileId) {
    const prof = ((fs && fs.profiles) || []).find((p) => p.id === profileId);
    if (!prof) throw new Error("PDF chưa chọn loại giấy tờ (hồ sơ).");
    const keys = Object.entries(prof.keys || {}).map(([field, key]) => {
      const f = _field(fs, field) || { label: field, type: "text" };
      return { key, field, label: f.label, type: f.type, description: f.description || "" };
    });
    const props = {};
    for (const k of keys) props[k.key] = { type: ["string", "null"] };
    props["?"] = { type: "array", items: { type: "string", enum: keys.map((k) => k.key) } };
    const schema = { type: "object", additionalProperties: false, properties: props, required: [...keys.map((k) => k.key), "?"] };
    const text = `Loại văn bản: ${prof.label}.\nCác khoá cần đọc:\n` +
      keys.map((k) => `- ${k.key}: ${k.label}${k.type === "date" ? " (dd/mm/yyyy)" : ""}${k.description ? " — " + k.description : ""}`).join("\n");
    return { profile: prof, keys, schema, system: READ_SYSTEM, text };
  }

  const _digits = (x) => String(x == null ? "" : x).replace(/\D+/g, "").replace(/^0+(?=\d)/, "");
  const _parseDate = (v) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v || ""); return m ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])) : null; };

  /**
   * Ghi kết quả AI vào phiên (thuần, không gọi mạng). result = JSON khoá ngắn đã kiểm schema.
   * -> { ok, error?, missing?:[nhãn], fields:[tên], dropped:[khoá lạ] }
   * I4: trường bắt buộc của hồ sơ trả null -> ok=false, KHÔNG ghi giá trị nào của PDF đó.
   * Giá trị mới: status "pending"; tick (tick sẵn) chỉ khi tin cậy cao + không viết tay + mọi check qua (C1).
   * Trường đã có giá trị từ PDF khác: giữ giá trị đầu, thêm vào reads (C2 -> checklist cross_pdf / same_package).
   * Trường user đã nhập/sửa: không ghi đè, chỉ thêm reads.
   */
  function applyRead(session, fs, rec, result, meta = {}) {
    const req = readRequest(fs, rec.profile);
    const prof = req.profile;
    const known = new Map(req.keys.map((k) => [k.key, k]));
    const dropped = Object.keys(result || {}).filter((k) => k !== "?" && !known.has(k));
    const unsure = new Set(Array.isArray(result && result["?"]) ? result["?"] : []);
    const callId = meta.call_id || null;
    const missing = (prof.required || []).filter((name) => {
      const k = req.keys.find((x) => x.field === name);
      return k && _empty(result[k.key]);
    });
    rec.read = { at: now(), ok: !missing.length, call: callId, unsure: [...unsure], dropped };
    if (missing.length) {
      const labels = missing.map((n) => (_field(fs, n) || { label: n }).label);
      rec.read.error = `AI không đọc được trường bắt buộc: ${labels.join(", ")}. Kéo lại khung cắt rồi đọc lại, hoặc nhập tay.`;
      _log(session, "ai.read.stop", rec.name, null, missing.join(","));
      return { ok: false, error: rec.read.error, missing: labels, fields: [], dropped };
    }
    const fields = [];
    let hintGroups = {};
    if (prof.filename_hint) {
      try { hintGroups = (new RegExp(prof.filename_hint, "u").exec(String(rec.name || "").replace(/\.pdf$/i, "")) || {}).groups || {}; } catch (e) { hintGroups = {}; }
    }
    const today = meta.today ? _parseDate(meta.today) : new Date();
    for (const k of req.keys) {
      const raw = result[k.key];
      if (_empty(raw)) continue;
      const f = _field(fs, k.field);
      if (!f) continue;
      const p = TX.fill_fields.parse(f.type, String(raw), f);
      const checks = [];
      if (hintGroups[k.field] != null) checks.push({ id: "filename_match", ok: _digits(hintGroups[k.field]) === _digits(raw),
        msg: `Tên file ghi ${hintGroups[k.field]}` });
      if (p.ok && f.type === "date") {
        const d = _parseDate(p.value);
        if (d && today && d.getTime() - today.getTime() > 366 * 864e5) checks.push({ id: "date_future", ok: false, msg: "Ngày ở tương lai quá 1 năm" });
      }
      if (p.ok) for (const e of TX.fill_fields.validate(f, p.value).filter((x) => x.level !== "ok")) checks.push({ id: "format", ok: false, msg: e.msg });
      if (k.field === "nha_thau_ten") {
        const ben = (session.values.ben_b_ten && session.values.ben_b_ten.value) || savedValues().ben_b_ten;
        if (ben) checks.push({ id: "ben_b_match", ok: _fold(ben).replace(/\s+/g, " ").trim() === _fold(raw).replace(/\s+/g, " ").trim(), msg: `Bên B: ${ben}` });
      }
      const handwritten = (prof.hand || []).includes(k.field);
      const confidence = !p.ok || unsure.has(k.key) ? "low" : handwritten ? "medium" : "high";
      const read = { pdf: rec.name, value: p.ok ? p.value : String(raw) };
      const prev = session.values[k.field];
      if (prev && (prev.origin === "user" || prev.origin === "saved" || (prev.origin === "ai_pdf" && prev.pdf !== rec.name))) {
        prev.reads = (prev.reads || (prev.value != null ? [{ pdf: prev.pdf || "(nhập tay)", value: prev.value }] : [])).filter((x) => x.pdf !== rec.name);
        prev.reads.push(read);
        if (prev.origin === "ai_pdf" && prev.reads.some((x) => x.value !== prev.value)) { prev.tick = false; prev.status = "pending"; }
        fields.push(k.field);
        continue;
      }
      const v = { field: k.field, value: p.ok ? p.value : null, raw: String(raw), origin: "ai_pdf", pdf: rec.name, page: 1,
        confidence, handwritten, checks, status: "pending", ai_call: callId, reads: [read] };
      if (!p.ok) v.error = p.error;
      v.tick = confidence === "high" && !handwritten && checks.every((c) => c.ok);
      session.values[k.field] = v;
      fields.push(k.field);
    }
    _log(session, "ai.read", rec.name, null, fields.join(","));
    return { ok: true, fields, dropped };
  }

  const READ_MANY_SYSTEM = [
    "Bạn nhận một hoặc nhiều ảnh, mỗi ảnh là vùng đầu trang 1 của một văn bản hành chính Việt Nam (quyết định, công văn, thỏa thuận).",
    "Mỗi ảnh có nhãn a1, a2, … ghi ngay trước ảnh, kèm loại văn bản và các khoá cần đọc cho ảnh đó.",
    "Trả MỘT object JSON: khoá a1, a2, … = kết quả đọc của đúng ảnh đó. Chỉ lấy giá trị từ chính ảnh đó, không lấy từ ảnh khác.",
    "Trong mỗi kết quả: chỉ trả các khoá được hỏi; giá trị là chuỗi đúng như in trên giấy, giữ nguyên chính tả; ngày ghi dạng dd/mm/yyyy.",
    "Không đoán: không đọc được hoặc không có trên ảnh thì trả null. Khoá nào không chắc thì ghi tên khoá vào mảng \"?\" của ảnh đó.",
    "Chỉ trả JSON. Không giải thích.",
  ].join("\n");

  /**
   * Đọc nhiều PDF bằng AI trong 1 lần gọi. items = [{ rec, image:{ mime, base64, w, h, bytes? } }] (TX.pdf.capture_page1).
   * Ghi 1 mục session.ai_calls (không có ảnh) + giá trị từng PDF (applyRead, theo thứ tự). Không gửi tên file.
   * Lỗi AI -> ghi rec.read lỗi cho mọi PDF rồi ném AIError. -> [kết quả applyRead] cùng thứ tự items.
   */
  async function readImages(session, fs, items, opts = {}) {
    if (!items.length) return [];
    const reqs = items.map((x) => readRequest(fs, x.rec.profile));
    const label = (k) => `a${k + 1}`;
    const props = {};
    reqs.forEach((r, k) => { props[label(k)] = r.schema; });
    const schema = { type: "object", additionalProperties: false, properties: props, required: Object.keys(props) };
    const parts = [];
    reqs.forEach((r, k) => {
      parts.push({ text: `Ảnh ${label(k)} — ${r.text}` });
      parts.push({ image: { mime: items[k].image.mime, base64: items[k].image.base64 } });
    });
    const chars = READ_MANY_SYSTEM.length + reqs.reduce((a, r) => a + r.text.length + 12, 0);
    const outTok = 200 * items.length;
    session.ai_calls = session.ai_calls || [];
    const id = "c" + (session.ai_calls.length + 1);
    const call = { id, kind: "readImage", pdfs: items.map((x) => x.rec.name), at: now(),
      images: items.map((x) => ({ w: x.image.w, h: x.image.h, bytes: x.image.bytes || null })) };
    session.ai_calls.push(call);
    let r;
    try {
      r = await TX.ai.call("readImage", { system: READ_MANY_SYSTEM, parts, schema, maxTokens: outTok, signal: opts.signal,
        validate: (x) => TX.ai.checkSchema(schema, x),
        estimate: { inputChars: chars, images: items.map((x) => ({ w: x.image.w, h: x.image.h })), outputTokens: outTok } });
    } catch (e) {
      Object.assign(call, { ok: false, code: e.code || "other", error: e.message, tries: e.tries || [] });
      for (const x of items) x.rec.read = { at: now(), ok: false, call: id, error: e.message };
      throw e;
    }
    Object.assign(call, { ok: true, provider: r.provider, model: r.model, ms: r.ms, usage: r.usage, tries: r.tries, result: r.result });
    return items.map((x, k) => {
      x.rec.sent = true;
      return applyRead(session, fs, x.rec, r.result[label(k)], { call_id: id, today: opts.today });
    });
  }
  /** Đọc 1 PDF (= readImages với 1 ảnh). */
  async function readImage(session, fs, rec, image, opts = {}) {
    return (await readImages(session, fs, [{ rec, image }], opts))[0];
  }

  // ------------------------------------------------------------------ bước 3: AI tìm chỗ điền (spec §6.3, §5; T055)
  // Kiểu tag (chốt 2026-12-14): AI chép lại đoạn có chỗ cần điền, thay chỗ đó bằng {ten_truong}; code so với đoạn gốc -> vị trí.
  const LOCATE_SYSTEM = [
    "Bạn đọc một mẫu hợp đồng / văn bản Word tiếng Việt đã gắn nhãn và đánh dấu CHỖ CẦN ĐIỀN bằng tag tên trường.",
    "Mỗi dòng văn bản bắt đầu bằng mã đoạn [¶n] (bảng: [Tt.rr] rồi các ô cách nhau ‖, mỗi ô có [¶n]).",
    "Nhãn ⟦hl⟧…⟦/hl⟧ = chữ tô nền, ⟦red⟧ = chữ màu, ⟦u⟧ = gạch chân trống, ⟦empty⟧ = ô trống. <LOAI_n> là dữ liệu đã che — chép nguyên mã.",
    "Dòng/ô ⟦BÊN A — đã lược…⟧ là thông tin bên mua đã lược bỏ: giữ nguyên, KHÔNG gắn tag, không đưa vào unsure. Trường của Bên B không bao giờ điền vào mục Bên A.",
    "Bạn KHÔNG biết giá trị các trường và KHÔNG được viết giá trị: chỉ gắn tag.",
    "paras: mỗi phần tử là MỘT đoạn có chỗ cần điền. para = mã đoạn (với bảng: mã ¶ của ô).",
    "text = chép lại NGUYÊN VĂN chữ của riêng đoạn đó (không gồm mã [¶n]; bỏ nhãn ⟦⟧), rồi thay mỗi chỗ cần điền bằng tag:",
    "  {ten_truong} hoặc {ten_truong:part} (part theo danh sách TRƯỜNG, vd {hd_ngay_ky:d}); chữ hướng dẫn cần xoá (không có trường) -> {-}.",
    "  Tag thay TRỌN chỗ trống (…, ___, ⟦u⟧), chữ hướng dẫn trong ngoặc, hoặc giá trị cũ. Sau nhãn ':' mà trống -> đặt tag ngay sau nhãn.",
    "  Ngoài tag, KHÔNG sửa / thêm / bớt chữ nào (kể cả chính tả, dấu câu).",
    "  Ví dụ: \"thực hiện gói thầu số …… theo Quyết định số 153/QĐ-SYT\" -> \"thực hiện gói thầu số {goi_thau_so} theo Quyết định số {qd_so}/{qd_ky_hieu}\".",
    "rule = mã quy tắc chính; confidence = high|medium|low (độ chắc của các tag trong đoạn).",
    "rows: dòng mẫu của bảng lặp (table \"T2\", row số, list = tên trường danh sách, cells = [{c: số ô, col: tên cột hoặc #stt}]).",
    "unsure: chỗ có vẻ cần điền nhưng không có trường phù hợp.",
    "Chỉ trả JSON. Không giải thích.",
  ].join("\n");

  const LOCATE_SCHEMA = {
    type: "object", additionalProperties: false, required: ["rows", "paras", "unsure"],
    properties: {
      rows: { type: "array", items: { type: "object", additionalProperties: false, required: ["table", "row", "list", "cells"],
        properties: { table: { type: "string" }, row: { type: "integer" }, list: { type: "string" },
          cells: { type: "array", items: { type: "object", additionalProperties: false, required: ["c", "col"], properties: { c: { type: "integer" }, col: { type: "string" } } } } } } },
      paras: { type: "array", items: { type: "object", additionalProperties: false, required: ["para", "text", "rule", "confidence"],
        properties: { para: { type: "string" }, text: { type: "string" }, rule: { type: "string" },
          confidence: { type: "string", enum: ["high", "medium", "low"] } } } },
      unsure: { type: "array", items: { type: "object", additionalProperties: false, required: ["para", "quote", "reason"],
        properties: { para: { type: "string" }, quote: { type: "string" }, reason: { type: "string" } } } },
    },
  };

  /** Mục Bên A của mẫu (TX.fill_tags.partyA): khối lược khi gửi AI + mã đoạn không được điền. */
  function partyA(doc) {
    return TX.fill_tags.partyA(TX.docx_xml.tagged(doc.parts, { name: doc.name }).lines);
  }

  /** Giá trị đã biết để che lớp 1: trường sensitive (mặc định: mọi kiểu trừ enum/number/list) + ô chữ/tiền của danh sách. */
  function _known(session, fs) {
    const vals = values(session, fs), out = [];
    for (const f of _fieldsOf(fs)) {
      if (f.type === "list") {
        const l = (session.lists || []).find((x) => x.field === f.name && x.approved && !x.skipped);
        for (const c of f.columns || []) {
          const sens = c.sensitive != null ? c.sensitive : !["enum", "number"].includes(c.type);
          if (!sens || !l) continue;
          for (const r of l.rows || []) if (!_empty(r.values[c.name])) out.push({ value: String(r.values[c.name]), type: c.type, label: c.label });
        }
        continue;
      }
      const sens = f.sensitive != null ? f.sensitive : !["enum", "number"].includes(f.type);
      if (sens && !_empty(vals[f.name])) out.push({ value: String(vals[f.name]), type: f.type, label: f.label });
    }
    return out;
  }

  /**
   * Chuẩn bị gửi AI tìm chỗ (không gọi mạng): văn bản gắn nhãn -> che -> chia phần.
   * -> { chunks:[{ text (đã che, gửi đi), chars }], map, leaks, hits, fieldsText, rulesText, est }
   *   leaks không rỗng = chốt chặn §5.2: KHÔNG được gửi.
   */
  function locateRequest(session, fs, doc, opts = {}) {
    const tg = TX.docx_xml.tagged(doc.parts, { name: doc.name });
    const party = TX.fill_tags.partyA(tg.lines);              // lược mục Bên A (không gửi, không điền)
    const raw = TX.docx_xml.chunk({ lines: party.lines }, opts.maxTokens || 40000, doc.name);
    const SEP = "\n\u2063\u2063\n";                       // ngăn cách phần (che chung 1 lượt để cùng mã)
    const known = _known(session, fs);
    // không nhận ra mục Bên A -> che thêm lớp 3 (tên/địa chỉ/đại diện sau nhãn) cho lần gửi này
    const layer3 = !!settings().mask_layer3 || !party.found;
    const m = TX.fill_mask.mask(raw.join(SEP), { known, layer3 });
    const parts = m.text.split(SEP);
    const fl = _fieldsOf(fs).filter((f) => f.fill !== false);
    const fieldsText = fl.filter((f) => f.type !== "list").map((f) =>
      `- ${f.name} (${f.type}; part: ${TX.fill_fields.parts(f.type).join("/")}): ${f.label}${f.description ? " — " + f.description : ""}`).join("\n");
    const listsText = fl.filter((f) => f.type === "list").map((f) =>
      `- ${f.name}: ${f.label}. Cột: #stt, ${(f.columns || []).filter((c) => c.fill !== false).map((c) => `${c.name} (${c.label})`).join(", ")}`).join("\n");
    const rulesText = (fs.rules || []).map((r) => `${r.id}: ${r.text}`).join("\n");
    const head = `QUY TẮC:\n${rulesText}\n\nTRƯỜNG:\n${fieldsText}` + (listsText ? `\n\nDANH SÁCH (bảng lặp):\n${listsText}` : "") + "\n\nVĂN BẢN:\n";
    const chunks = parts.map((t) => ({ text: head + t, chars: head.length + t.length }));
    const st = TX.ai ? TX.ai.settings() : null;
    const model = st ? st.models[st.provider] || (TX.ai.adapters[st.provider] || {}).defaultModel : null;
    const est = TX.ai && model ? chunks.reduce((a, c) => {
      const e = TX.ai.estimate({ model, inputChars: c.chars + LOCATE_SYSTEM.length, outputTokens: 8000 });
      return { usd: e.usd == null || a.usd == null ? null : a.usd + e.usd, input: a.input + e.input };
    }, { usd: 0, input: 0 }) : null;
    return { chunks, map: m.map, leaks: m.leaks, hits: m.hits, est, model,
      party: { found: party.found, range: party.range, sig: party.sig, paras: [...party.paras], layer3 } };
  }

  /** Đánh dấu user đã mở màn xem trước văn bản sẽ gửi (§5.2: Gửi chỉ bật sau khi xem ít nhất 1 lần cho mẫu đó). */
  function markLocatePreviewed(session) {
    session.locate_previewed = session.template && session.template.sha256;
  }

  /**
   * Gửi AI tìm chỗ điền, kiểm (§6.4), gộp vào session.spots. -> { added, rows, unsure, dropped_scan, calls }
   * Giữ: spot user thêm, spot đã nhận/bỏ. Spot quét còn chờ trùng chỗ AI -> bỏ (AI nhận lý do).
   */
  async function locate(session, fs, doc, opts = {}) {
    if (session.locate_previewed !== (session.template && session.template.sha256)) throw new Error("Mở xem trước văn bản sẽ gửi trước khi gửi.");
    const req = locateRequest(session, fs, doc, opts);
    if (req.leaks.length) throw new Error(`Còn ${req.leaks.length} chỗ có thể là dữ liệu nhạy cảm chưa được che. Không gửi.`);
    session.ai_calls = session.ai_calls || [];
    const all = { paras: [], rows: [], unsure: [] };
    for (const [k, c] of req.chunks.entries()) {
      const id = "c" + (session.ai_calls.length + 1);
      const call = { id, kind: "locate", part: k + 1, of: req.chunks.length, at: now(), chars: c.chars, masked: Object.keys(req.map).length };
      session.ai_calls.push(call);
      try {
        const r = await TX.ai.call("locate", { system: LOCATE_SYSTEM, parts: [{ text: c.text }], schema: LOCATE_SCHEMA, maxTokens: 8000,
          signal: opts.signal, validate: (x) => TX.ai.checkSchema(LOCATE_SCHEMA, x), estimate: { inputChars: c.chars + LOCATE_SYSTEM.length, outputTokens: 8000 } });
        Object.assign(call, { ok: true, provider: r.provider, model: r.model, ms: r.ms, usage: r.usage, tries: r.tries,
          n: { paras: r.result.paras.length, rows: r.result.rows.length, unsure: r.result.unsure.length } });
        all.paras.push(...r.result.paras); all.rows.push(...r.result.rows); all.unsure.push(...r.result.unsure);
      } catch (e) {
        Object.assign(call, { ok: false, code: e.code || "other", error: e.message, tries: e.tries || [] });
        throw e;
      }
    }
    const protect = new Set(req.party.paras);
    const conv = TX.fill_tags.toSpots(all.paras, { parts: doc.parts, map: req.map, protect });
    const unsure = all.unsure.filter((u) => !protect.has(String(u.para || "").trim()));
    const v = TX.fill_spots.validate({ spots: conv.spots, rows: all.rows, unsure }, { parts: doc.parts, fieldset: fs, map: req.map, raw: true, origin: "ai" });
    const g = _mergeSpots(session, fs, doc, v, "a", "ai");
    // AI là bên quyết định (§6.3): chỗ code quét thấy mà AI không gắn tag -> Đã bỏ (khôi phục được), không bắt user chọn tay
    let skipped = 0;
    for (const sp of session.spots) {
      if (sp.kind === "row" || sp.origin !== "scan" || sp.status !== "pending" || sp.field) continue;
      sp.status = "rejected";
      sp.note = "AI không gắn tag chỗ này — đã bỏ. Bấm Khôi phục nếu cần điền.";
      sp.reasons = [...(sp.reasons || []), "ai_skip"];
      skipped++;
    }
    if (skipped) _log(session, "ai.locate.skip_scan", doc.name, null, `${skipped} chỗ quét không được AI gắn tag -> bỏ`);
    if (conv.dropped) _log(session, "ai.locate.party_a", doc.name, null, `bỏ ${conv.dropped} đoạn AI gắn tag trong mục Bên A`);
    session.locate_unsure = v.unsure;
    _log(session, "ai.locate", doc.name, null, `${v.spots.length} chỗ, ${v.rows.length} dòng mẫu`);
    return { added: v.spots.length, red: v.spots.filter((s) => s.color === "red").length, rows: v.rows.length, rowsAdded: g.rowsAdded,
      unsure: v.unsure.length, dropped_scan: g.dropped, skipped_scan: skipped, dropped_party: conv.dropped, calls: req.chunks.length };
  }

  /**
   * Gộp spot đã kiểm (validate) vào phiên. Giữ: spot user thêm, spot đã nhận/bỏ. Spot quét còn chờ trùng chỗ -> bỏ.
   * Spot cùng nguồn (AI/nhớ) lần trước, chưa duyệt -> thay. Dòng mẫu bảng lặp: cập nhật dòng đã quét (chưa nhận) hoặc thêm.
   */
  function _mergeSpots(session, fs, doc, v, prefix, origin) {
    const used = new Set(session.spots.map((s) => s.id));
    let n = 0;
    for (const sp of v.spots) { do sp.id = `${prefix}${++n}`; while (used.has(sp.id)); }
    const keep = session.spots.filter((s) => s.kind === "row" || s.origin !== "scan" || s.status !== "pending");
    const pendScan = session.spots.filter((s) => s.kind !== "row" && s.origin === "scan" && s.status === "pending");
    const merged = TX.fill_spots.merge(v.spots, pendScan);
    const dropped = pendScan.length - merged.filter((s) => s.origin === "scan").length;
    const kept = keep.filter((s) => !(s.origin === origin && s.kind !== "row" && s.status === "pending"));
    const same = (a, b) => a.para === b.para && a.start === b.start && a.end === b.end;
    session.spots = [...kept, ...merged.filter((s) => !kept.some((k) => k.kind !== "row" && same(k, s)))];
    let rowsAdded = 0;
    for (const r of v.rows) {
      if (r.error) continue;
      const tnum = +String(r.table).replace(/\D/g, "");
      let rs = session.spots.find((s) => s.kind === "row" && s.table === tnum && s.row === r.row);
      if (!rs) {
        rs = rowSpot({ part_file: r.part_file, table: tnum, row: r.row }, session.spots.filter((s) => s.kind === "row").length + 1, fs, doc);
        if (!rs) continue;
        session.spots.push(rs); rowsAdded++;
      }
      if (rs.status !== "pending") continue;
      rs.list = r.list; rs.origin = origin; rs.rule = origin;
      const cols = new Set(["#stt", ...(_field(fs, r.list) || { columns: [] }).columns.map((c) => c.name)]);
      for (const c of r.cells) { const cell = rs.cells.find((x) => x.c === c.c); if (cell && cols.has(c.col)) cell.col = c.col; }
    }
    return { dropped, rowsAdded };
  }

  // ------------------------------------------------------------------ nhớ mẫu (§6.7)
  const MEMORY_KEY = "fill.memory", MEMORY_MAX = 200;
  const _sha = (str) => TX.docx.sha256(new TextEncoder().encode(str));
  /** Vân tay mẫu = sha256(văn bản gắn nhãn đã che lớp 2, gộp khoảng trắng). */
  async function fingerprint(doc) {
    const tg = TX.docx_xml.tagged(doc.parts, { name: doc.name });
    const m = TX.fill_mask.mask(tg.text, { known: [] });
    return _sha(m.text.replace(/\s+/gu, " ").trim());
  }
  /** Hash bộ trường (chỉ fields — đổi vùng chụp/quy tắc không làm mất bộ nhớ). */
  const fieldsetHash = (fs) => _sha(JSON.stringify(_fieldsOf(fs)));
  // vân tay lỗi của bản 0.7.0 đầu tiên (băm nhầm "[object Object]" -> mọi mẫu trùng nhau): bỏ khi đọc
  const BAD_FP = "b28c94b2195c8ed259f0b415aaee3f39b0b2920a4537611499fa044956917a21";
  function memory() { const r = TX.store.get(MEMORY_KEY, null); return ((r && r.items) || []).filter((x) => x.fingerprint !== BAD_FP); }
  async function _setMemory(items) { await TX.store.set(MEMORY_KEY, { schema: 1, items: items.slice(0, MEMORY_MAX) }); }
  async function forget(fp, fsId) {
    await _setMemory(fp == null ? [] : memory().filter((x) => !(x.fingerprint === fp && (fsId == null || x.fieldset_id === fsId))));
  }

  /** Sau khi xuất thành công: nhớ cách map (chỉ spot đã nhận). LRU 200. -> bản ghi | null (không có gì để nhớ) */
  async function remember(session, fs, doc) {
    if (!settings().use_memory) return null;
    const fp = await fingerprint(doc);
    session.template.fingerprint = fp;
    const spots = session.spots.filter((s) => s.kind !== "row" && s.status === "accepted" && (s.field || s.action === "delete"))
      .map((s) => ({ para: s.para, start: s.start, end: s.end, quote: s.quote, before: s.before || "", field: s.field, part: s.part,
        rule: s.rule, action: s.action || "replace", confidence: "high" }));
    const rows = session.spots.filter((s) => s.kind === "row" && s.status === "accepted" && s.list)
      .map((s) => ({ table: `T${s.table}`, row: s.row, list: s.list, cells: s.cells.filter((c) => c.col).map((c) => ({ c: c.c, col: c.col })) }));
    if (!spots.length && !rows.length) return null;
    const rec = { fingerprint: fp, name: session.template.name, fieldset_id: fs.id, fieldset_hash: await fieldsetHash(fs),
      spots, rows, saved_at: now(), used_at: now() };
    await _setMemory([rec, ...memory().filter((x) => !(x.fingerprint === fp && x.fieldset_id === fs.id))]);
    return rec;
  }

  /**
   * Gặp lại đúng vân tay + bộ trường chưa đổi -> nạp spot origin "memory" (không gọi AI), vẫn kiểm §6.4 và gộp với quét.
   * -> { hit:false, stale? } | { hit:true, name, saved_at, added, green, red, rows }
   */
  async function recall(session, fs, doc) {
    if (!settings().use_memory) return { hit: false, off: true };
    const fp = await fingerprint(doc);
    session.template.fingerprint = fp;
    const items = memory();
    const it = items.find((x) => x.fingerprint === fp && x.fieldset_id === fs.id);
    if (!it) return { hit: false };
    if (it.fieldset_hash !== await fieldsetHash(fs)) return { hit: false, stale: true, name: it.name };
    const v = TX.fill_spots.validate({ spots: it.spots, rows: it.rows, unsure: [] },
      { parts: doc.parts, fieldset: fs, map: {}, origin: "memory", idPrefix: "m", raw: true });
    for (const sp of v.spots) sp.rule = sp.rule || "memory";
    const g = _mergeSpots(session, fs, doc, v, "m", "memory");
    it.used_at = now();
    await _setMemory([it, ...items.filter((x) => x !== it)]);
    _log(session, "memory.load", it.saved_at, null, `${v.spots.length} chỗ, ${v.rows.length} dòng mẫu`);
    return { hit: true, name: it.name, saved_at: it.saved_at, added: v.spots.length, green: v.spots.filter((s) => s.color === "green").length,
      red: v.spots.filter((s) => s.color === "red").length, rows: v.rows.length, rowsAdded: g.rowsAdded, dropped_scan: g.dropped };
  }

  // ------------------------------------------------------------------ kiểm ngữ nghĩa (§9 semantic, tuỳ chọn, chạy đầu bước 4)
  const SEMANTIC_SYSTEM = [
    "Bạn rà một hợp đồng tiếng Việt vừa được điền tự động. Mỗi chỗ đã điền được bao bởi ⟪mã · tên trường⟫…⟪/⟫.",
    "Giá trị thật đã được che thành mã dạng <LOẠI_n> (cùng mã = cùng giá trị). Dòng bắt đầu bằng \"(ngữ cảnh)\" chỉ để hiểu, không phải chỗ điền.",
    "Chỉ cảnh báo khi RÕ RÀNG sai về nghĩa, ví dụ: trường của Bên B đặt trong phần của Bên A (hoặc ngược lại);",
    "chức danh không hợp với người/đơn vị; ngày ở chỗ cần số, số ở chỗ cần ngày; cùng một vai trò mà hai chỗ khác mã.",
    "Không đoán giá trị, không đề xuất giá trị, không lặp lại mã che. Không có gì đáng ngờ thì trả warnings rỗng.",
    "kind: role (vai trò Bên A/B), title_person (chức danh – người), type (kiểu/ngữ cảnh), consistency (không nhất quán), other.",
    "msg: tiếng Việt, ngắn (≤ 25 từ), nói vì sao nghi.",
  ].join("\n");
  const SEMANTIC_SCHEMA = {
    type: "object", additionalProperties: false, required: ["warnings"],
    properties: { warnings: { type: "array", items: { type: "object", additionalProperties: false, required: ["spot", "kind", "msg"],
      properties: { spot: { type: "string" }, kind: { type: "string", enum: ["role", "title_person", "type", "consistency", "other"] },
        msg: { type: "string" } } } } },
  };
  const _hash = (t) => { let h = 5381; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) >>> 0; return `${t.length}:${h.toString(16)}`; };

  /**
   * Chuẩn bị gửi kiểm ngữ nghĩa (không gọi mạng): các đoạn đã điền (+ 2 đoạn ngữ cảnh phía trên), đánh dấu chỗ điền, che.
   * -> { text, map, leaks, hits, spots:[id], chars, est, model, hash }. leaks không rỗng = KHÔNG được gửi.
   */
  function semanticRequest(session, fs, doc, opts = {}) {
    const built = build(session, fs, doc, { mode: "direct", keep_highlight: false, strip_yellow: false, date: opts.date });
    const byPara = new Map();
    const sp = new Map(session.spots.map((x) => [x.id, x]));
    for (const x of built.stage1.placed) {
      const s0 = sp.get(x.id);
      if (!s0 || !s0.field || x.end <= x.start) continue;
      const k = `${x.part_file}\u0000${x.i}`;
      if (!byPara.has(k)) byPara.set(k, { part_file: x.part_file, i: x.i, marks: [] });
      byPara.get(k).marks.push(Object.assign({ field: s0.field }, x));
    }
    const known = _known(session, fs);
    const lines = [], used = new Set(), ids = [];
    const groups = [...byPara.values()].sort((a, b) => {
      const pa = doc.parts.findIndex((p) => p.name === a.part_file), pb = doc.parts.findIndex((p) => p.name === b.part_file);
      return pa - pb || a.i - b.i;
    });
    for (const g of groups) {
      const m = built.stage1.models[g.part_file];
      const part = doc.parts.find((p) => p.name === g.part_file);
      const pid = (i) => `¶${part.prefix}${part.first + i}`;
      const ctx = [];
      for (let i = g.i - 1; i >= 0 && ctx.length < 2; i--) {
        const t = m.paragraphs[i].text.trim();
        if (t) ctx.unshift(i);
      }
      for (const i of ctx) {
        if (used.has(`${g.part_file}:${i}`)) continue;
        used.add(`${g.part_file}:${i}`);
        const t = m.paragraphs[i].text.replace(/\s+/gu, " ").trim();
        lines.push(`(ngữ cảnh) ${pid(i)} ${t.length > 200 ? "…" + t.slice(-200) : t}`);
      }
      used.add(`${g.part_file}:${g.i}`);
      let t = m.paragraphs[g.i].text;
      for (const x of g.marks.sort((a, b) => b.start - a.start)) {
        const f = _field(fs, x.field);
        const val = t.slice(x.start, x.end);
        const sens = f && (f.sensitive != null ? f.sensitive : !["enum", "number"].includes(f.type));
        if (sens && val.trim()) known.push({ value: val.trim(), type: f.type, label: f.label });
        t = `${t.slice(0, x.start)}⟪${x.id} · ${x.field}⟫${val}⟪/⟫${t.slice(x.end)}`;
        ids.push(x.id);
      }
      lines.push(`${pid(g.i)} ${t.replace(/\s+/gu, " ").trim()}`);
    }
    const names = [...new Set(ids.map((id) => sp.get(id).field))];
    const fieldsText = names.map((n) => { const f = _field(fs, n); return `- ${n}: ${f ? f.label : n}${f ? ` (${f.type})` : ""}`; }).join("\n");
    const body = `TRƯỜNG:\n${fieldsText}\n\nCÁC ĐOẠN ĐÃ ĐIỀN:\n${lines.join("\n")}`;
    const mk = TX.fill_mask.mask(body, { known, layer3: !!settings().mask_layer3 });
    const st = TX.ai ? TX.ai.settings() : null;
    const model = st ? st.models[st.provider] || (TX.ai.adapters[st.provider] || {}).defaultModel : null;
    const chars = mk.text.length + SEMANTIC_SYSTEM.length;
    const est = TX.ai && model ? TX.ai.estimate({ model, inputChars: chars, outputTokens: 2000 }) : null;
    return { text: mk.text, map: mk.map, leaks: mk.leaks, hits: mk.hits, spots: ids, chars, est, model, hash: _hash(mk.text) };
  }

  function markSemanticPreviewed(session, req) { session.semantic_previewed = req.hash; }

  /** Gửi kiểm ngữ nghĩa. Chỉ cảnh báo, không đổi chỗ/giá trị. -> session.semantic = { at, warnings:[{spot, kind, msg}], sent } */
  async function semantic(session, fs, doc, opts = {}) {
    const req = semanticRequest(session, fs, doc, opts);
    if (!req.spots.length) throw new Error("Chưa có chỗ nào đã điền để kiểm.");
    if (session.semantic_previewed !== req.hash) throw new Error("Mở xem trước văn bản sẽ gửi trước khi gửi.");
    if (req.leaks.length) throw new Error(`Còn ${req.leaks.length} chỗ có thể là dữ liệu nhạy cảm chưa được che. Không gửi.`);
    session.ai_calls = session.ai_calls || [];
    const call = { id: "c" + (session.ai_calls.length + 1), kind: "semantic", at: now(), chars: req.chars, masked: Object.keys(req.map).length, spots: req.spots.length };
    session.ai_calls.push(call);
    let r;
    try {
      r = await TX.ai.call("semantic", { system: SEMANTIC_SYSTEM, parts: [{ text: req.text }], schema: SEMANTIC_SCHEMA, maxTokens: 2000,
        signal: opts.signal, validate: (x) => TX.ai.checkSchema(SEMANTIC_SCHEMA, x), estimate: { inputChars: req.chars, outputTokens: 2000 } });
    } catch (e) {
      Object.assign(call, { ok: false, code: e.code || "other", error: e.message, tries: e.tries || [] });
      throw e;
    }
    const sent = new Set(req.spots);
    const warnings = r.result.warnings.filter((w) => sent.has(w.spot))
      .map((w) => ({ spot: w.spot, kind: w.kind, msg: TX.fill_mask.unmask(w.msg, req.map).text }));
    Object.assign(call, { ok: true, provider: r.provider, model: r.model, ms: r.ms, usage: r.usage, tries: r.tries,
      n: { warnings: warnings.length, dropped: r.result.warnings.length - warnings.length } });
    session.semantic = { at: now(), warnings, sent: req.spots.length, call: call.id };
    _log(session, "ai.semantic", null, null, `${warnings.length} cảnh báo / ${req.spots.length} chỗ`);
    return session.semantic;
  }

  /** Mục checklist `semantic` (chỉ cảnh báo) từ kết quả đã chạy; chưa chạy -> null. */
  function semanticCheck(session) {
    const sm = session.semantic;
    if (!sm) return null;
    const items = sm.warnings.map((w) => {
      const sp = session.spots.find((x) => x.id === w.spot);
      return { level: "warn", spot: w.spot, para: sp ? sp.para : undefined, msg: `AI: ${w.msg}` };
    });
    return { id: "semantic", label: "Ngữ nghĩa (AI, tuỳ chọn)", level: items.length ? "warn" : "ok", block: false, items };
  }

  /** Xác nhận các giá trị AI được tick sẵn (C1: viết tay không bao giờ tick sẵn). */
  function confirmTicked(session) {
    return confirmValues(session, Object.values(session.values).filter((v) => v.origin === "ai_pdf" && v.tick).map((v) => v.field));
  }

  // ------------------------------------------------------------------ bước 3: chỗ điền
  /** Lần đầu vào bước 3: lấy spot từ quét. Spot trong text box tự "Bỏ" (chưa hỗ trợ điền). */
  function startSpots(session, scan, fs, doc) {
    if (session.spots.length) return false;
    const pa = doc ? partyA(doc).paras : new Set();             // chỗ quét trong mục Bên A: không điền
    session.spots = scan.spots.filter((s) => !pa.has(s.para)).map((s) => {
      const c = _clone(s);
      if (c.flags.includes("in_textbox")) { c.status = "rejected"; c.note = "text box — chưa hỗ trợ điền"; }
      return c;
    });
    if (doc) {
      (scan.rows || []).forEach((r, k) => {
        const sp = rowSpot(r, k + 1, fs, doc);
        if (!sp) return;
        session.spots.push(sp);
        totalSpot(session, fs, doc, sp, k + 1);
      });
    }
    return true;
  }

  /** Dòng "Tổng cộng" ngay dưới dòng mẫu: gợi ý ô trống cuối = trường derived sum(danh sách.cột). */
  function totalSpot(session, fs, doc, rs, n) {
    const part = doc.parts.find((p) => p.name === rs.part_file);
    const tb = part.model.tables[rs.table - 1];
    const next = tb.rows[rs.row];                      // dòng ngay dưới (0-based = rs.row)
    if (!next || !rs.list) return;
    const txt = (c) => c.paras.map((i) => part.model.paragraphs[i].text).join("").trim();
    if (!/^(tổng|cộng)/iu.test(txt(next.cells[0]))) return;
    const re = new RegExp(`^\\s*sum\\(\\s*${rs.list}\\.`);
    const sumF = _fieldsOf(fs).find((f) => f.source === "derived" && re.test(f.derive || ""));
    if (!sumF) return;
    const cell = next.cells[next.cells.length - 1];
    if (!cell || !cell.paras.length || cell === next.cells[0]) return;
    const pids = cell.paras.map((i) => `¶${part.prefix}${part.first + i}`);
    const have = session.spots.find((s) => s.kind !== "row" && pids.includes(s.para));
    if (have) { if (!have.field) have.field = sumF.name; return; }
    if (txt(cell)) return;
    session.spots.push({ id: `t${n}`, part_file: part.name, para: pids[0], start: 0, end: 0, quote: "", before: txt(next.cells[0]).slice(-30),
      field: sumF.name, part: "full", rule: "scan", confidence: "medium", origin: "scan", flags: [], kind: "inline", action: "replace",
      color: "yellow", status: "pending", reasons: ["total_cell"] });
  }

  /** Cột có thể ghép với ô của bảng lặp: STT tự sinh + cột của danh sách (trừ cột chỉ để lọc). */
  function rowColumns(fs, listName) {
    const lf = _field(fs, listName);
    return [{ name: "#stt", label: "STT", hints: ["Số TT", "TT"] },
      ...((lf && lf.columns) || []).filter((c) => c.fill !== false)];
  }
  /** Đoán ghép ô dòng mẫu -> cột theo tiêu đề cột của bảng (dòng ngay trên). */
  function guessCells(fs, listName, part, table, rowNo) {
    const tb = part.model.tables[table - 1];
    const row = tb.rows[rowNo - 1], head = tb.rows[rowNo - 2];
    const names = (head ? head.cells : []).map((c) => ({ name: c.paras.map((i) => part.model.paragraphs[i].text).join(" ").trim() }));
    const m = listName ? TX.fill_list.match(rowColumns(fs, listName), names) : {};
    const byIdx = {};
    for (const [col, hi] of Object.entries(m)) byIdx[hi] = col;
    return row.cells.map((c, ci) => ({ c: ci + 1, col: byIdx[ci] || null, head: names[ci] ? names[ci].name : "" }));
  }
  /** Spot bảng lặp (kind "row") từ gợi ý của quét. */
  function rowSpot(r, n, fs, doc) {
    const part = doc.parts.find((p) => p.name === r.part_file);
    const table = +String(r.table).replace(/\D/g, "");
    const tb = part && part.model.tables[table - 1];
    const row = tb && tb.rows[r.row - 1];
    if (!row || !row.cells.length || !row.cells[0].paras.length) return null;
    const lists = _fieldsOf(fs).filter((f) => f.type === "list");
    const list = lists.length === 1 ? lists[0].name : null;
    return { id: `r${n}`, kind: "row", part_file: part.name, table, row: r.row, para: `¶${part.prefix}${part.first + row.cells[0].paras[0]}`,
      start: 0, end: 0, quote: `Dòng mẫu bảng T${table} (dòng ${r.row})`, before: "", list, cells: guessCells(fs, list, part, table, r.row),
      paras: row.cells.flatMap((c) => c.paras).map((i) => `¶${part.prefix}${part.first + i}`),
      field: null, part: "full", rule: "scan", confidence: "low", origin: "scan", flags: [], action: "rows", color: "red",
      status: "pending", reasons: ["row"] };
  }

  /** Đổi 1 spot: { field, part, status, action }. */
  function setSpot(session, fs, id, patch) {
    const sp = session.spots.find((s) => s.id === id);
    if (!sp) throw new Error(`Không có chỗ điền ${id}.`);
    if (sp.kind === "row") return _setRowSpot(session, fs, sp, patch);
    if (patch.status === "accepted" && (sp.flags || []).some((f) => f === "not_found" || f === "ambiguous")) {
      throw new Error("AI không định vị được chỗ này — bôi chọn đúng chữ trong bản xem trước rồi bấm \"Thêm chỗ điền\".");
    }
    for (const k of ["field", "part", "status", "action"]) {
      if (!(k in patch) || patch[k] === sp[k]) continue;
      if (k === "status" && !["pending", "accepted", "rejected"].includes(patch[k])) throw new Error("Trạng thái không hợp lệ.");
      if (k === "action" && !["replace", "insert_after", "delete"].includes(patch[k])) throw new Error("Cách điền không hợp lệ.");
      _log(session, "spot." + k, id, sp[k], patch[k]);
      sp[k] = patch[k];
    }
    if ("field" in patch) {
      const f = _field(fs, sp.field);
      if (f && !TX.fill_fields.parts(f.type === "list" ? "text" : f.type).includes(sp.part)) sp.part = "full";
      if (sp.field && sp.status === "pending") { sp.status = "accepted"; _log(session, "spot.status", id, "pending", "accepted"); }
    }
    delete sp.reviewed;
    return sp;
  }

  /** Spot bảng lặp: { status, list, cells:[{c, col}] }. Nhận bảng -> các chỗ thường trong dòng mẫu tự "Bỏ". */
  function _setRowSpot(session, fs, sp, patch, doc) {
    if ("list" in patch && patch.list !== sp.list) {
      _log(session, "spot.list", sp.id, sp.list, patch.list);
      sp.list = patch.list || null;
      sp.cells = sp.cells.map((c) => ({ c: c.c, col: null, head: c.head }));
    }
    if (Array.isArray(patch.cells)) {
      const allowed = new Set(rowColumns(fs, sp.list).map((c) => c.name));
      for (const pc of patch.cells) {
        const c = sp.cells.find((x) => x.c === pc.c);
        if (!c) continue;
        if (pc.col && !allowed.has(pc.col)) throw new Error(`Cột "${pc.col}" không có trong danh sách.`);
        if ((pc.col || null) !== c.col) { _log(session, "spot.cell", `${sp.id}.${pc.c}`, c.col, pc.col || null); c.col = pc.col || null; }
      }
    }
    if ("status" in patch && patch.status !== sp.status) {
      if (!["pending", "accepted", "rejected"].includes(patch.status)) throw new Error("Trạng thái không hợp lệ.");
      _log(session, "spot.status", sp.id, sp.status, patch.status);
      sp.status = patch.status;
      if (sp.status === "accepted") {
        for (const s of session.spots) {
          if (s.kind === "row" || s.status !== "pending" || s.part_file !== sp.part_file || !sp.paras) continue;
          if (sp.paras.includes(s.para)) { s.status = "rejected"; s.note = `thuộc dòng mẫu bảng lặp ${sp.id}`; }
        }
      }
    }
    delete sp.reviewed;
    return sp;
  }

  /** User bôi chọn chữ trong bản xem trước -> thêm chỗ điền. loc = { para, start, end, action, field?, part? } */
  function addSpot(session, doc, loc) {
    const fp = TX.docx.findPara(doc, loc.para);
    if (!fp) throw new Error("Không tìm thấy đoạn đã chọn.");
    const p = fp.para;
    const start = loc.action === "insert_after" ? loc.end : loc.start, end = loc.end;
    if (!(start >= 0 && end >= start && end <= p.text.length)) throw new Error("Vùng chọn không hợp lệ.");
    for (let k = start; k < end; k++) if (p.chars[k].nospot) throw new Error("Vùng chọn có ký tự đặc biệt (ký hiệu Symbol) — chọn lại.");
    const clash = session.spots.find((s) => s.status !== "rejected" && s.para === loc.para &&
      (start < s.end && s.start < end || (start === end && start === s.end && s.action === "insert_after")));
    if (clash) throw new Error(`Vùng chọn trùng chỗ điền ${clash.id}. Bỏ chỗ đó trước.`);
    const n = session.spots.filter((s) => /^u\d+$/.test(s.id)).length + 1;
    const sp = { id: `u${n}`, part_file: fp.part.name, para: loc.para, start, end, quote: p.text.slice(start, end),
      before: p.text.slice(Math.max(0, start - 30), start), field: loc.field || null, part: loc.part || "full",
      rule: "user", confidence: "high", origin: "user", flags: [], kind: "inline", action: loc.action || "replace",
      color: "yellow", status: "accepted", reasons: [] };
    session.spots.push(sp);
    _log(session, "spot.add", sp.id, null, `${sp.para}:${sp.start}-${sp.end}`);
    return sp;
  }

  /** Bỏ mọi chỗ còn chờ duyệt (chỗ quét thấy nhưng không cần điền). -> số chỗ */
  function rejectPending(session) {
    let n = 0;
    for (const s of session.spots) if (s.status === "pending") { s.status = "rejected"; n++; }
    if (n) _log(session, "spot.reject_pending", null, null, n);
    return n;
  }

  // ------------------------------------------------------------------ bước 4–5: dựng bản điền, checklist, xuất
  /** build(session, fs, doc, opts) -> { vals, missing, after:{part: xml}, placed:[{id, part_file, i, start, end}], models } */
  function build(session, fs, doc, opts = {}) {
    const st = Object.assign(settings(), opts);
    const vals = values(session, fs, opts);
    const ed = TX.fill_check.edits(doc.parts, session.spots, fs, vals);
    const after = {}, placed = [], models = {};
    const date = opts.date || new Date().toISOString().replace(/\.\d+Z$/, "Z");
    for (const part of doc.parts) {
      const list = ed.byPart[part.name];
      if (!list || !list.length) continue;
      const r = TX.docx_xml.apply(part.model, list, { mode: st.mode, date, highlight: st.keep_highlight ? "green" : null,
        stripYellow: st.strip_yellow });
      after[part.name] = r.xml;
      models[part.name] = TX.docx_xml.parse(r.xml);
      for (const x of r.placed) placed.push(Object.assign({ part_file: part.name }, x));
    }
    const stage1 = { after: Object.assign({}, after), models: Object.assign({}, models), placed: placed.slice() };
    // giai đoạn 2: nhân dòng bảng lặp (bảng sau trước để chỉ số bảng/dòng phía trên không đổi)
    const rows = [];
    const rowSpots = session.spots.filter((s) => s.kind === "row" && s.status === "accepted" && s.list)
      .sort((a, b) => (a.part_file === b.part_file ? b.table - a.table || b.row - a.row : 0));
    for (const sp of rowSpots) {
      const part = doc.parts.find((p) => p.name === sp.part_file);
      if (!part) continue;
      const lf = _field(fs, sp.list);
      const l = session.lists.find((x) => x.field === sp.list);
      const skipped = !l || l.skipped || !l.approved;
      const cols = new Map(((lf && lf.columns) || []).map((c) => [c.name, c]));
      const records = skipped ? [] : l.rows.map((r) => {
        const o = {};
        for (const cm of sp.cells) {
          if (!cm.col || cm.col === "#stt") continue;
          const c = cols.get(cm.col);
          o[cm.col] = c ? TX.fill_fields.format(c.type === "list" ? "text" : c.type, r.values[cm.col], "full") : String(r.values[cm.col] || "");
        }
        return o;
      });
      const m = models[part.name] || part.model;
      const r = TX.docx_xml.fill_rows(m, { table: sp.table, row: sp.row, cells: sp.cells, records },
        { mode: st.mode, date, highlight: st.keep_highlight ? "green" : null, stripYellow: st.strip_yellow });
      if (r.n) { after[part.name] = r.xml; models[part.name] = TX.docx_xml.parse(r.xml); }
      rows.push({ id: sp.id, part_file: part.name, table: sp.table, row: sp.row, list: sp.list, cells: _clone(sp.cells),
        records, n: r.n, rowParas: r.rowParas, firstPara: r.firstPara, mode: st.mode, skipped });
    }
    // chỉ số đoạn giai đoạn 1 -> file cuối
    const added = (x) => (x.n ? (x.mode === "direct" ? x.n - 1 : x.n) * x.rowParas : 0);
    const mapPara = (pn, i) => i + rows.filter((x) => x.part_file === pn && x.firstPara + x.rowParas - 1 < i).reduce((a, x) => a + added(x), 0);
    const placedFinal = placed.map((x) => Object.assign({}, x, { i: mapPara(x.part_file, x.i) }));
    return { vals, missing: ed.missing, after, placed: placedFinal, models, mode: st.mode, stage1, rows, mapPara };
  }

  /** Entry zip khác byte giữa 2 file (so nội dung đã giải nén). */
  async function changedEntries(a, b) {
    const [za, zb] = await Promise.all([globalThis.JSZip.loadAsync(a), globalThis.JSZip.loadAsync(b)]);
    const names = new Set([...Object.keys(za.files), ...Object.keys(zb.files)]);
    const out = [];
    for (const n of names) {
      const fa = za.file(n), fb = zb.file(n);
      if (!fa || !fb) { if (!(za.files[n] && za.files[n].dir && zb.files[n] && zb.files[n].dir)) out.push(n); continue; }
      const [x, y] = await Promise.all([fa.async("uint8array"), fb.async("uint8array")]);
      if (x.length !== y.length || x.some((v, i) => v !== y[i])) out.push(n);
    }
    return out;
  }

  /** Dựng file + chạy checklist. -> { list, bytes, built }. Ghi session.checklist. */
  async function check(session, fs, doc, opts = {}) {
    const built = build(session, fs, doc, opts);
    const bytes = await TX.docx.save(doc, built.after);
    const changed = await changedEntries(doc.bytes, bytes);
    const list = TX.fill_check.run({ fieldset: fs, session, parts: doc.parts, after: built.stage1.after, placed: built.stage1.placed,
      final: built.after, rows: built.rows, changed_entries: changed, today: opts.today || _today(), lists: listRows(session) });
    const sem = semanticCheck(session);
    if (sem) list.push(sem);
    session.checklist = list.map((c) => ({ id: c.id, label: c.label, level: c.level, block: c.block,
      items: c.items.map((x) => Object.assign({}, x)) }));
    session.updated_at = now();
    return { list, bytes, built };
  }

  const _stamp = (d = new Date()) => {
    const p = (x) => String(x).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  };
  /** Tên file xuất: <tên mẫu>_dienmau_YYYYMMDD_HHMMSS.<ext> */
  function outName(templateName, ext, d) {
    return `${String(templateName || "mau").replace(/\.(docx|docm|doc)$/i, "")}_dienmau_${_stamp(d)}.${ext}`;
  }

  /** Ghi nhận đã xuất: S4 -> S5 -> S6. */
  function markExported(session, fs, out) {
    if (session.state === "S4") advance(session, fs);
    session.output = { name: out.name, sha256: out.sha256, mode: out.mode, at: now() };
    _log(session, "export", out.sha256, null, out.name);
    if (session.state === "S5") advance(session, fs);
  }

  const LOG_SCHEMA = "toolexcel.fill-log/1";
  /** File log JSON (spec §7). Không chứa API key / bảng mã che. */
  async function makeLog(session, fs, doc, built) {
    const enc = new TextEncoder();
    const fsHash = await TX.docx.sha256(enc.encode(JSON.stringify(fs)));
    const written = {};
    if (built) {
      for (const x of built.stage1.placed) {
        const m = built.stage1.models[x.part_file];
        if (m && m.paragraphs[x.i]) written[x.id] = m.paragraphs[x.i].text.slice(x.start, x.end);
      }
    }
    return {
      schema: LOG_SCHEMA, app_version: TX.VERSION, created_at: now(), state: session.state,
      template: { name: session.template.name, sha256: session.template.sha256, fingerprint: session.template.fingerprint || null,
        paragraphs: doc ? doc.paraCount : null,
        doc: session.template.doc || null, gate_items: session.template.gate_items || [] },
      lists: _clone(session.lists),
      pdfs: session.pdfs.map((p) => { const c = _clone(p); if (c.capture) delete c.capture.image; return c; }),
      fieldset: Object.assign({ hash: fsHash }, _clone(fs)),
      values: _clone(session.values),
      spots: session.spots.map((s) => Object.assign(_clone(s), s.id in written ? { value_written: written[s.id] } : {})),
      ai_calls: _clone(session.ai_calls || []), semantic: _clone(session.semantic || null), checklist: _clone(session.checklist), output: _clone(session.output), decisions: _clone(session.decisions),
      force_export: !!session.force_export,
    };
  }

  // ------------------------------------------------------------------ thư mục lưu log (chọn 1 lần ở Cấu hình)
  const LOGDIR_KEY = "fill.log_dir";
  /** FileSystemDirectoryHandle đã chọn (chỉ còn khi nơi lưu là IndexedDB) | null. Không vào sao lưu. */
  function logDir() {
    const h = TX.store.get(LOGDIR_KEY, null);
    return h && typeof h.getFileHandle === "function" ? h : null;
  }
  async function setLogDir(h) { if (h) await TX.store.set(LOGDIR_KEY, h); else await TX.store.del(LOGDIR_KEY); }
  /**
   * Ghi file vào thư mục log, không hỏi nơi lưu. -> { ok:true, folder } | { ok:false, why }
   * Quyền ghi: đã cấp thì ghi luôn; chưa thì xin (cần đang trong thao tác bấm của user), bị từ chối -> ok:false.
   */
  async function writeToLogDir(name, text) {
    const h = TX.fill.logDir();
    if (!h) return { ok: false, why: "none" };
    try {
      let perm = await h.queryPermission({ mode: "readwrite" });
      if (perm !== "granted") perm = await h.requestPermission({ mode: "readwrite" });
      if (perm !== "granted") return { ok: false, why: "denied", folder: h.name };
      const fh = await h.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(text);
      await w.close();
      return { ok: true, folder: h.name };
    } catch (e) { return { ok: false, why: "error", folder: h.name, error: String((e && e.message) || e) }; }
  }

  // ------------------------------------------------------------------ báo cáo mapping (§8.2)
  const REPORT_COLS = ["Chỗ", "Đoạn (trích)", "Trường", "Giá trị", "Nguồn", "Tin cậy", "Trạng thái"];
  const SPOT_ORIGIN_VI = { ai: "AI tìm", memory: "mẫu đã nhớ", scan: "code quét", user: "user thêm" };
  const STATUS_VI = { pending: "chờ duyệt", accepted: "nhận", rejected: "bỏ" };
  const CONF_VI = { high: "chắc", medium: "vừa", low: "không chắc" };
  /** Nguồn giá trị 1 trường (giống cột nguồn ở bước 4). */
  function valueSource(f, v) {
    if (!f) return "";
    if (f.source === "derived" && !(v && v.origin === "user")) return `tự tính: ${f.derive || ""}`;
    if (!v) return "";
    if (v.origin === "ai_pdf") return `AI đọc ${v.pdf || "PDF"}`;
    if (v.origin === "saved") return "Cấu hình";
    return v.pdf ? `user nhập (theo ${v.pdf})` : "user nhập";
  }
  const _docOrder = (s) => {
    const m = /^¶([hf]?)(\d+)$/.exec(s.para || "") || [0, "", 0];
    return [{ h: 0, "": 1, f: 2 }[m[1]], +m[2], s.start || 0];
  };

  /** Dòng báo cáo: [Chỗ, Đoạn (trích), Trường, Giá trị, Nguồn, Tin cậy, Trạng thái] theo thứ tự trong văn bản. */
  function reportRows(session, fs, doc, built) {
    const written = new Map();
    if (built) {
      for (const x of built.stage1.placed) {
        const m = built.stage1.models[x.part_file];
        if (m && m.paragraphs[x.i]) written.set(x.id, m.paragraphs[x.i].text.slice(x.start, x.end));
      }
    }
    const vals = values(session, fs);
    const out = [];
    const spots = session.spots.slice().sort((a, b) => { const x = _docOrder(a), y = _docOrder(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
    for (const sp of spots) {
      const st = STATUS_VI[sp.status] + (sp.status === "accepted" && sp.reviewed ? ", đã duyệt bản điền" : "") + (sp.note ? ` (${sp.note})` : "");
      if (sp.kind === "row") {
        const lf = _field(fs, sp.list);
        const l = (session.lists || []).find((x) => x.field === sp.list);
        const r = built && (built.rows || []).find((x) => x.id === sp.id);
        const cols = sp.cells.filter((c) => c.col).map((c) => (c.col === "#stt" ? "STT" : ((lf && lf.columns.find((x) => x.name === c.col)) || {}).label || c.col));
        out.push([`${sp.id} · bảng T${sp.table} dòng ${sp.row}`, `Dòng mẫu bảng lặp — cột: ${cols.join(", ")}`, lf ? `${lf.label} (${lf.name})` : sp.list || "",
          r ? `${r.n} dòng` : l && l.rows ? `${l.rows.length} dòng` : "", l && l.excel ? `Excel ${l.excel.name}${l.excel.sheet ? " / " + l.excel.sheet : ""}` : "",
          SPOT_ORIGIN_VI[sp.origin] || sp.origin || "", st]);
        continue;
      }
      const hit = TX.docx.findPara(doc, sp.para);
      const t = hit ? hit.para.text : "";
      const ex = hit ? `${sp.start > 40 ? "…" : ""}${t.slice(Math.max(0, sp.start - 40), sp.start)}[${t.slice(sp.start, sp.end) || "▮"}]` +
        `${t.slice(sp.end, sp.end + 40)}${sp.end + 40 < t.length ? "…" : ""}` : sp.quote || "";
      const f = sp.field && _field(fs, sp.field);
      const v = f && session.values[f.name];
      const val = written.has(sp.id) ? written.get(sp.id) : sp.action === "delete" ? "(xoá)" : f && !_empty(vals[f.name]) ?
        TX.fill_fields.format(f.type, vals[f.name], sp.part || "full") : "";
      const conf = [`chỗ: ${SPOT_ORIGIN_VI[sp.origin] || sp.origin}${sp.origin === "ai" ? " " + (CONF_VI[sp.confidence] || "") : ""}`];
      if (v && v.origin === "ai_pdf") conf.push(`giá trị: AI ${CONF_VI[v.confidence] || ""}${v.handwritten ? ", viết tay" : ""}`);
      if ((sp.flags || []).length) conf.push(sp.flags.join(", "));
      out.push([`${sp.id} · ${sp.para}`, ex, f ? `${f.label}${sp.part && sp.part !== "full" ? " — " + sp.part : ""} (${f.name})` : sp.field || "",
        val, valueSource(f, v), conf.join("; "), st]);
    }
    return out;
  }

  /** File .xlsx 1 sheet (ExcelJS) -> ArrayBuffer. */
  async function report(session, fs, doc, built) {
    const rows = reportRows(session, fs, doc, built);
    const wb = new globalThis.ExcelJS.Workbook();
    wb.creator = "ToolExcel";
    const ws = wb.addWorksheet("Mapping", { views: [{ state: "frozen", ySplit: 1 }],
      pageSetup: { orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    ws.columns = [12, 60, 28, 30, 24, 22, 20].map((w, i) => ({ header: REPORT_COLS[i], width: w }));
    ws.headerFooter.oddHeader = `&L${String(session.template.name).replace(/&/g, "&&")}&RToolExcel ${TX.VERSION} — báo cáo điền mẫu`;
    ws.headerFooter.oddFooter = "&CTrang &P / &N";
    const head = ws.getRow(1);
    head.font = { bold: true };
    head.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EEF6" } }; });
    for (const r of rows) ws.addRow(r).alignment = { wrapText: true, vertical: "top" };
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: REPORT_COLS.length } };
    return wb.xlsx.writeBuffer();
  }

  /** Mở lại phiên từ log + đúng file Word (sha256 khớp). -> { session, fieldset } */
  function loadLog(log, doc) {
    if (!log || log.schema !== LOG_SCHEMA) throw new Error("Đây không phải file log Điền mẫu của ToolExcel.");
    if (!doc || log.template.sha256 !== doc.sha256) throw new Error("File Word không khớp với log (sha256 khác) — chọn đúng file mẫu đã dùng.");
    const fsLog = Object.assign({}, log.fieldset);
    delete fsLog.hash;
    const s = newSession(fsLog.id);
    s.state = STATES.includes(log.state) ? log.state : "S0";
    s.template = Object.assign({ confirmed: true, size: doc.size, application: doc.application }, _clone(log.template));
    delete s.template.paragraphs;
    s.pdfs = _clone(log.pdfs || []);
    s.lists = _clone(log.lists || []);
    s.ai_calls = _clone(log.ai_calls || []);
    if (log.semantic) s.semantic = _clone(log.semantic);
    s.values = _clone(log.values || {});
    s.spots = (log.spots || []).map((x) => { const c = _clone(x); delete c.value_written; return c; });
    s.checklist = _clone(log.checklist || null);
    s.output = _clone(log.output || null);
    s.decisions = _clone(log.decisions || []);
    if (log.force_export) s.force_export = true;
    _log(s, "log.load", log.created_at, null, null);
    return { session: s, fieldset: fieldset(fsLog.id) || fsLog };
  }

  TX.fill = {
    SCHEMA, LOG_SCHEMA, STATES, LIMITS, newSession, can_advance, advance, back, back_loss, check_limits, autoAccept, reviewGate, finishReview,
    saveSession, loadSession, clearSession, fieldsets, fieldset, guess_profile, pdf_info, _b64, _unb64,
    savedValues, setSavedValues, settings, saveSettings, saveFieldset, saveProfileRegion, deleteFieldset, isPreset, isCustom,
    prefill, setValue, confirmValues, skipList, readRequest, applyRead, readImage, readImages, confirmTicked, READ_SYSTEM,
    locateRequest, locate, partyA, markLocatePreviewed, semanticRequest, semantic, markSemanticPreviewed, semanticCheck, SEMANTIC_SYSTEM, SEMANTIC_SCHEMA, fingerprint, fieldsetHash, memory, remember, recall, forget, MEMORY_MAX, LOCATE_SYSTEM, LOCATE_SCHEMA, values, listRows, listConfig, saveListConfig, sheetGrid, loadList, approveList,
    startSpots, rowSpot, rowColumns, setSpot, addSpot, rejectPending,
    build, changedEntries, check, outName, markExported, makeLog, loadLog, logDir, setLogDir, writeToLogDir, report, reportRows, valueSource, REPORT_COLS,
  };
})(globalThis.TX);
