/* Adapter Gemini cho TX.ai (spec §6.1, CONTRACT §1a; task T045). Chỉ file này dùng globalThis.GoogleGenAI.
 *
 * Tham số kiểm theo @google/genai 3.9.0 (dist/genai.d.ts):
 * - new GoogleGenAI({ apiKey }); models.generateContent({ model, contents, config: { systemInstruction,
 *   responseMimeType: "application/json", responseJsonSchema, maxOutputTokens, thinkingConfig, abortSignal } }).
 *   responseJsonSchema = JSON Schema thường (cùng schema với Claude); khi có nó thì không gửi responseSchema.
 * - Kết quả: response.text, response.usageMetadata.{promptTokenCount, candidatesTokenCount, thoughtsTokenCount}.
 * - models.list({ config: { pageSize } }) -> Pager (async iterable) Model{ name:"models/…", displayName, supportedActions }.
 * - Lỗi: ApiError { status }. Lỗi mạng: TypeError của fetch.
 * - Tắt thinking: gemini-2.5-flash* nhận thinkingBudget 0; model khác không chắc -> không gửi, nới maxOutputTokens.
 */
(function (TX) {
  "use strict";

  const SDK = () => {
    const G = globalThis.GoogleGenAI;
    if (!G || !G.GoogleGenAI) throw new TX.ai.AIError("other", "Thiếu thư viện Gemini (vendor/genai.min.js).");
    return G;
  };
  const client = (key) => new (SDK().GoogleGenAI)({ apiKey: key });

  function thinkingFor(model) {
    if (/^gemini-2\.5-flash/.test(model)) return { cfg: { thinkingBudget: 0 }, off: true };
    return { off: false };
  }

  async function json({ key, model, system, parts, schema, maxTokens, signal }) {
    const th = thinkingFor(model);
    const config = {
      systemInstruction: system, responseMimeType: "application/json",
      maxOutputTokens: th.off ? maxTokens : Math.max(maxTokens * 4, 2000), abortSignal: signal,
    };
    if (schema) config.responseJsonSchema = schema;
    if (th.cfg) config.thinkingConfig = th.cfg;
    const contents = [{ role: "user", parts: parts.map((p) => p.image ? { inlineData: { mimeType: p.image.mime, data: p.image.base64 } } : { text: p.text }) }];
    const r = await client(key).models.generateContent({ model, contents, config });
    const c = (r.candidates || [])[0];
    if (c && c.finishReason === "MAX_TOKENS") throw new TX.ai.AIError("bad_output", "AI trả lời bị cắt (hết maxOutputTokens).");
    if (c && /SAFETY|BLOCKLIST|PROHIBITED/.test(c.finishReason || "")) throw new TX.ai.AIError("other", "AI từ chối trả lời yêu cầu này.");
    const raw = r.text || "";
    const u = r.usageMetadata || {};
    return { result: TX.ai.parseJson(raw), raw, model: r.modelVersion || model,
      usage: { input: u.promptTokenCount || 0, output: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) } };
  }

  async function listModels(key) {
    const out = [];
    const pager = await client(key).models.list({ config: { pageSize: 100 } });
    for await (const m of pager) {
      if (m.supportedActions && !m.supportedActions.includes("generateContent")) continue;
      const id = String(m.name || "").replace(/^models\//, "");
      if (!/^gemini/.test(id)) continue;
      out.push({ id, label: m.displayName || id, vision: true });
    }
    return out;
  }

  async function test(key, model) {
    const th = thinkingFor(model);
    const config = { maxOutputTokens: th.off ? 16 : 1000 };
    if (th.cfg) config.thinkingConfig = th.cfg;
    const r = await client(key).models.generateContent({ model, contents: "Trả lời đúng một chữ: OK", config });
    return { model: r.modelVersion || model };
  }

  function error(e, model) {
    const st = e && e.status, msg = String((e && e.message) || "");
    if (e instanceof TypeError || /failed to fetch|network|load failed/i.test(msg) && !st)
      return { code: "network", message_vi: "Không kết nối được generativelanguage.googleapis.com (mạng tắt hoặc bị chặn)." };
    if (st === 401 || st === 403 || (st === 400 && /api key/i.test(msg))) return { code: "auth" };
    if (st === 429) return /quota|billing/i.test(msg) && !/rate/i.test(msg) ? { code: "quota" } : { code: "rate" };
    if (st >= 500 && st < 600) return { code: "overloaded" };
    if (st === 404) return { code: "other", message_vi: `Google không có model "${model || "?"}" cho key này. ` +
      `Vào Cấu hình › AI, bấm "Tải danh sách model", chọn một model trong danh sách, Kiểm kết nối. (${msg.slice(0, 160)})` };
    if (st === 400) return { code: "other", message_vi: `Yêu cầu bị từ chối (400): ${msg.slice(0, 200)}` };
    return { code: "other" };
  }

  TX.ai.register({ id: "gemini", label: "Gemini (Google)", hosts: ["generativelanguage.googleapis.com"], defaultModel: "",
    json, listModels, test, error, thinkingFor });
})(globalThis.TX = globalThis.TX || {});
