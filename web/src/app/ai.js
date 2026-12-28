/* TX.ai — lớp gọi AI cho tab Điền mẫu (spec web/SPEC_DIEN_MAU.md §6.1, CONTRACT §1a; task T044).
 *
 * - AI TẮT mặc định. Tắt thì call() báo lỗi "disabled" ngay, không gọi mạng.
 * - Nhà cung cấp = adapter đăng ký qua register() (ai_claude.js, ai_gemini.js). Module khác chỉ gọi TX.ai.call().
 * - call(): nhà chính → timeout 60 s → lỗi rate/overloaded/network thử lại 2 lần (chờ 2 s, 6 s) → bad_output thử lại
 *   1 lần → hết thì sang nhà dự phòng (nếu có key) → hết thì ném AIError (phiên vẫn làm tay được).
 *   auth/quota/blocked/limit không thử lại trên cùng nhà.
 * - Giới hạn chi tiêu/ngày (USD, theo bảng giá trong cấu hình) kiểm TRƯỚC khi gửi (ước) và cộng SAU khi gửi (thật).
 * - Key: chỉ trong bộ nhớ (phiên) hoặc TX.store "ai.keys" (máy, khi user chọn nhớ). KHÔNG vào file sao lưu, không log,
 *   không in console. Cấu hình "ai.settings", chi tiêu "ai.usage" (cũng không vào sao lưu).
 *
 * Adapter: { id, label, hosts, defaultModel, listModels(key), test(key, model), json(req), error(e) -> {code, message_vi} }
 *   req = { key, model, system, parts:[{text}|{image:{mime, base64}}], schema, maxTokens, signal }
 *   json() -> { result (đã JSON.parse), usage:{input, output}, raw (chuỗi trả về), model }
 */
(function (TX) {
  "use strict";

  const SETTINGS_KEY = "ai.settings", KEYS_KEY = "ai.keys", USAGE_KEY = "ai.usage";
  const TIMEOUT_MS = 60000, RETRY_WAIT = [2000, 6000];
  const RETRY_CODES = new Set(["rate", "overloaded", "network"]);
  const CODES_VI = {
    disabled: "AI đang tắt (bật ở Cấu hình › AI).", no_key: "Chưa có key cho nhà cung cấp AI nào.",
    limit: "Đã chạm giới hạn chi tiêu AI trong ngày.", auth: "Key AI không hợp lệ hoặc không có quyền.",
    quota: "Tài khoản AI hết hạn mức / hết tiền.", rate: "AI báo gọi quá nhanh, thử lại sau.",
    overloaded: "Máy chủ AI đang quá tải.", network: "Không kết nối được tới AI (mạng hoặc quá 60 s).",
    blocked: "Mạng đang chặn địa chỉ AI.", bad_output: "AI trả kết quả sai định dạng.", other: "Lỗi AI khác.",
  };

  // Bảng giá mặc định USD / 1 triệu token (vào, ra). Theo tài liệu Anthropic (2026-12); Gemini để user nhập ở Cấu hình.
  const DEFAULT_PRICES = {
    "claude-haiku-5-5": { in: 0.10, out: 0.50 },
    "claude-sonnet-5-5": { in: 2, out: 10 },
    "claude-opus-5-5": { in: 4, out: 20 },
  };
  const DEFAULTS = {
    schema: 1, enabled: false, notice_seen: false, provider: "claude", fallback: null,
    models: { claude: "claude-haiku-5-5", gemini: "" }, daily_usd: 1, prices: {},
  };

  const adapters = {};
  const sessionKeys = {};                      // key chỉ trong phiên (không ghi đâu cả)

  class AIError extends Error {
    constructor(code, message, extra) {
      super(message || CODES_VI[code] || CODES_VI.other);
      this.name = "AIError"; this.code = code; Object.assign(this, extra || {});
    }
  }

  function register(a) { adapters[a.id] = a; return a; }

  // ---------- cấu hình ----------
  function settings() {
    const s = TX.store.get(SETTINGS_KEY, null) || {};
    return { ...DEFAULTS, ...s, models: { ...DEFAULTS.models, ...(s.models || {}) }, prices: { ...(s.prices || {}) } };
  }
  async function saveSettings(patch) {
    const cur = settings();
    const next = { ...cur, ...patch, models: { ...cur.models, ...((patch && patch.models) || {}) },
      prices: patch && patch.prices ? { ...patch.prices } : cur.prices, schema: 1 };
    if (!(next.daily_usd >= 0)) throw new AIError("other", "Giới hạn chi tiêu/ngày phải là số ≥ 0.");
    await TX.store.set(SETTINGS_KEY, next);
    return next;
  }
  function price(model) {
    const s = settings();
    return s.prices[model] || DEFAULT_PRICES[model] || null;
  }

  // ---------- key ----------
  function _storedKeys() { return TX.store.get(KEYS_KEY, null) || {}; }
  function hasKey(provider) { return !!(sessionKeys[provider] || _storedKeys()[provider]); }
  function _key(provider) { return sessionKeys[provider] || _storedKeys()[provider] || ""; }
  /** remember=true: lưu trên máy (TX.store); false: chỉ phiên này. Chuỗi rỗng = xoá. */
  async function setKey(provider, key, { remember = false } = {}) {
    key = String(key || "").trim();
    const stored = { ..._storedKeys() };
    delete sessionKeys[provider]; delete stored[provider];
    if (key) { if (remember) stored[provider] = key; else sessionKeys[provider] = key; }
    await TX.store.set(KEYS_KEY, stored);
  }
  function keyInfo(provider) {
    const k = _key(provider);
    return { has: !!k, remembered: !!_storedKeys()[provider], tail: k ? "…" + k.slice(-4) : "" };
  }

  // ---------- chi tiêu ----------
  const _today = () => TX.ai._now().toISOString().slice(0, 10);
  function usage() {
    const u = TX.store.get(USAGE_KEY, null);
    const day = _today();
    if (!u || u.date !== day) return { date: day, usd: 0, calls: 0, input: 0, output: 0, unpriced: 0 };
    return u;
  }
  async function _addUsage(model, tok) {
    const u = { ...usage() }, p = price(model);
    u.calls++; u.input += tok.input || 0; u.output += tok.output || 0;
    if (p) u.usd = +(u.usd + ((tok.input || 0) * p.in + (tok.output || 0) * p.out) / 1e6).toFixed(6);
    else u.unpriced++;
    await TX.store.set(USAGE_KEY, u);
    return u;
  }
  /** Ước chi phí 1 lần gọi: chữ ≈ 3 ký tự/token (tiếng Việt), ảnh ≈ rộng×cao/750, cộng token ra tối đa. */
  function estimate({ model, inputChars = 0, images = [], outputTokens = 0 }) {
    const p = price(model);
    const input = Math.ceil(inputChars / 3) + images.reduce((a, im) => a + Math.ceil(((im.w || 900) * (im.h || 600)) / 750), 0);
    return { input, output: outputTokens, usd: p ? (input * p.in + outputTokens * p.out) / 1e6 : null };
  }

  // ---------- gọi ----------
  function order() {
    const s = settings();
    return [s.provider, s.fallback].filter((p, i, a) => p && adapters[p] && a.indexOf(p) === i && hasKey(p));
  }
  function _errOf(adapter, e, timedOut, model) {
    if (e instanceof AIError) return e;
    if (timedOut) return new AIError("network", "AI không trả lời trong 60 s.");
    const m = (adapter && adapter.error(e, model)) || { code: "other" };
    return new AIError(m.code, m.message_vi || CODES_VI[m.code], { status: e && e.status });
  }
  async function _once(adapter, req, outerSignal) {
    const ctl = new AbortController();
    let timedOut = false;
    const t = TX.ai._setTimeout(() => { timedOut = true; ctl.abort(); }, TIMEOUT_MS);
    const onAbort = () => ctl.abort();
    if (outerSignal) { if (outerSignal.aborted) ctl.abort(); else outerSignal.addEventListener("abort", onAbort); }
    try {
      return await adapter.json({ ...req, signal: ctl.signal });
    } catch (e) {
      if (outerSignal && outerSignal.aborted) throw new AIError("other", "Đã huỷ.", { aborted: true });
      throw _errOf(adapter, e, timedOut, req.model);
    } finally {
      TX.ai._clearTimeout(t);
      if (outerSignal) outerSignal.removeEventListener("abort", onAbort);
    }
  }

  /**
   * kind: "readImage" | "locate" | "test" (để ghi log). payload: { system, parts, schema, maxTokens, validate?, signal?,
   * estimate?: {inputChars, images, outputTokens} }. validate(result) -> [] | [lỗi…] (rỗng = đúng schema).
   * Trả { result, usage, provider, model, ms, tries:[{provider, model, code?, ms}] }.
   */
  async function call(kind, payload) {
    const s = settings();
    if (!s.enabled) throw new AIError("disabled");
    const providers = order();
    if (!providers.length) throw new AIError("no_key");
    const tries = [];
    let last = null;
    for (const pid of providers) {
      const adapter = adapters[pid], model = s.models[pid] || adapter.defaultModel;
      if (!model) { last = new AIError("other", `Chưa chọn model cho ${adapter.label} (Cấu hình › AI: bấm "Tải danh sách model", chọn, Lưu).`); tries.push({ provider: pid, code: "other" }); continue; }
      let badLeft = 1, retry = 0;
      for (;;) {
        const est = estimate({ model, ...(payload.estimate || {}) });
        const u = usage();
        if (est.usd != null && u.usd + est.usd > s.daily_usd) { last = new AIError("limit", `${CODES_VI.limit} (đã dùng ${u.usd.toFixed(4)} / ${s.daily_usd} USD)`); tries.push({ provider: pid, model, code: "limit" }); break; }
        const t0 = TX.ai._now().getTime();
        try {
          const r = await _once(adapter, { key: _key(pid), model, system: payload.system, parts: payload.parts,
            schema: payload.schema, maxTokens: payload.maxTokens }, payload.signal);
          await _addUsage(model, r.usage || {});
          const bad = payload.validate ? payload.validate(r.result) : [];
          if (bad.length) throw new AIError("bad_output", `${CODES_VI.bad_output} ${bad.slice(0, 3).join("; ")}`, { raw: r.raw });
          const ms = TX.ai._now().getTime() - t0;
          tries.push({ provider: pid, model, ms });
          return { kind, result: r.result, raw: r.raw, usage: r.usage, provider: pid, model: r.model || model, ms, tries };
        } catch (e) {
          if (e.aborted) throw e;
          last = e instanceof AIError ? e : _errOf(adapter, e, false);
          tries.push({ provider: pid, model, code: last.code, ms: TX.ai._now().getTime() - t0 });
          if (last.code === "bad_output" && badLeft-- > 0) continue;
          if (RETRY_CODES.has(last.code) && retry < RETRY_WAIT.length) { await TX.ai._sleep(RETRY_WAIT[retry++]); continue; }
          break;                                    // auth/quota/blocked/limit/other hoặc hết lượt -> nhà kế tiếp
        }
      }
    }
    last.tries = tries;
    throw last;
  }

  /** Kiểm kết nối 1 nhà (nút "Kiểm kết nối" ở Cấu hình). Không tính vào giới hạn (vài token). */
  async function test(provider, model) {
    const a = adapters[provider];
    if (!a) throw new AIError("other", "Không có nhà cung cấp này.");
    if (!hasKey(provider)) throw new AIError("no_key");
    const t0 = TX.ai._now().getTime();
    const m = model || settings().models[provider] || a.defaultModel;
    if (!m) return { ok: false, ms: 0, code: "other", error: `Chưa có tên model cho ${a.label} — bấm "Tải danh sách model" rồi chọn.` };
    try {
      const r = await a.test(_key(provider), m);
      return { ok: true, ms: TX.ai._now().getTime() - t0, model: r && r.model };
    } catch (e) { const er = _errOf(a, e, false, m); return { ok: false, ms: TX.ai._now().getTime() - t0, code: er.code, error: er.message }; }
  }
  async function listModels(provider) {
    const a = adapters[provider];
    if (!hasKey(provider)) throw new AIError("no_key");
    try { return await a.listModels(_key(provider)); } catch (e) { throw _errOf(a, e, false); }
  }

  /** Kiểm schema tối giản (object phẳng: type string/integer/number/array/null, required, additionalProperties:false). */
  function checkSchema(schema, v, at = "") {
    const out = [];
    const types = [].concat(schema.type || []);
    const tOf = (x) => x === null ? "null" : Array.isArray(x) ? "array" : Number.isInteger(x) ? "integer" : typeof x;
    const ok = (t) => types.includes(t) || (t === "integer" && types.includes("number"));
    if (types.length && !ok(tOf(v))) return [`${at || "kết quả"}: cần ${types.join("|")}, nhận ${tOf(v)}`];
    if (tOf(v) === "object") {
      for (const k of schema.required || []) if (!(k in v)) out.push(`thiếu "${k}"`);
      for (const k of Object.keys(v)) {
        const sub = (schema.properties || {})[k];
        if (!sub) { if (schema.additionalProperties === false) out.push(`thừa "${k}"`); continue; }
        out.push(...checkSchema(sub, v[k], k));
      }
    } else if (tOf(v) === "array" && schema.items) v.forEach((x, i) => out.push(...checkSchema(schema.items, x, `${at}[${i}]`)));
    else if (schema.enum && !schema.enum.includes(v)) out.push(`${at}: giá trị không cho phép`);
    return out;
  }

  /** Đọc JSON từ chữ AI trả (bỏ ```json … ``` nếu có). Lỗi -> AIError bad_output. */
  function parseJson(text) {
    const s = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    try { return JSON.parse(s); } catch (e) { throw new AIError("bad_output", `${CODES_VI.bad_output} (không phải JSON)`, { raw: text }); }
  }

  TX.ai = {
    adapters, register, settings, saveSettings, price, DEFAULT_PRICES, hasKey, setKey, keyInfo, usage, estimate,
    order, call, test, listModels, checkSchema, parseJson, AIError, CODES_VI, TIMEOUT_MS, RETRY_WAIT,
    // chỗ thay trong test
    _sleep: (ms) => new Promise((r) => setTimeout(r, ms)), _now: () => new Date(),
    _setTimeout: (f, ms) => setTimeout(f, ms), _clearTimeout: (t) => clearTimeout(t),
  };
})(globalThis.TX = globalThis.TX || {});
