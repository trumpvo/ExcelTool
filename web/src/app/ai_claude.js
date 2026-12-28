/* Adapter Claude cho TX.ai (spec §6.1, CONTRACT §1a; task T045). Chỉ file này dùng globalThis.AnthropicSDK.
 *
 * Tham số kiểm theo @anthropic-ai/sdk 1.20.0 (d.ts) + tài liệu Claude API (2026-12):
 * - new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 0 }) — TX.ai tự thử lại / timeout.
 * - messages.create({ model, max_tokens, system, messages, output_config: { format: { type: "json_schema", schema },
 *   effort }, thinking }, { signal }).
 * - Tắt thinking tuỳ model: Haiku 5.5 {type:"disabled"} (effort ≤ high); Sonnet 5.5 {type:"between_tools"}
 *   (không có tool -> không nghĩ); Opus 5.5 / model khác: không tắt được -> effort "low" và nới max_tokens.
 * - Lỗi: class AuthenticationError(401) / PermissionDeniedError(403) / PaymentRequiredError(402) / RateLimitError(429)
 *   / OverloadedError(529) / InternalServerError(5xx) / APIConnectionError / APIConnectionTimeoutError.
 */
(function (TX) {
  "use strict";

  const SDK = () => {
    const A = globalThis.AnthropicSDK;
    if (!A) throw new TX.ai.AIError("other", "Thiếu thư viện Claude (vendor/anthropic.min.js).");
    return A;
  };
  const client = (key) => { const A = SDK(); return new A({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 0, fetch: TX.ai._fetch }); };

  /** Cách tắt thinking theo model. off=false -> không tắt được: cần max_tokens rộng hơn. */
  function thinkingFor(model) {
    if (/^claude-haiku-5-5/.test(model)) return { thinking: { type: "disabled" }, effort: "low", off: true };
    if (/^claude-sonnet-5-5/.test(model)) return { thinking: { type: "between_tools" }, effort: "low", off: true };
    if (/^claude-(opus-5|fable-5|sonnet-5|haiku-5)/.test(model)) return { effort: "low", off: false };
    return { off: false };                         // model lạ/cũ: để mặc định
  }

  function _content(parts) {
    return parts.map((p) => p.image
      ? { type: "image", source: { type: "base64", media_type: p.image.mime, data: p.image.base64 } }
      : { type: "text", text: p.text });
  }

  async function json({ key, model, system, parts, schema, maxTokens, signal }) {
    const th = thinkingFor(model);
    const body = {
      model, max_tokens: th.off ? maxTokens : Math.max(maxTokens * 4, 2000), system,
      messages: [{ role: "user", content: _content(parts) }],
    };
    const oc = {};
    if (schema) oc.format = { type: "json_schema", schema };
    if (th.effort) oc.effort = th.effort;
    if (Object.keys(oc).length) body.output_config = oc;
    if (th.thinking) body.thinking = th.thinking;
    const r = await client(key).messages.create(body, { signal });
    if (r.stop_reason === "refusal") throw new TX.ai.AIError("other", "AI từ chối trả lời yêu cầu này.");
    if (r.stop_reason === "max_tokens") throw new TX.ai.AIError("bad_output", "AI trả lời bị cắt (hết max_tokens).");
    const raw = (r.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    return { result: TX.ai.parseJson(raw), raw, model: r.model,
      usage: { input: (r.usage && r.usage.input_tokens) || 0, output: (r.usage && r.usage.output_tokens) || 0 } };
  }

  async function listModels(key) {
    const out = [];
    for await (const m of client(key).models.list({ limit: 100 })) {
      const img = m.capabilities && m.capabilities.image_input;
      out.push({ id: m.id, label: m.display_name || m.id, vision: img ? !!img.supported : true });
    }
    return out;
  }

  async function test(key, model) {
    const th = thinkingFor(model);
    const body = { model, max_tokens: th.off ? 16 : 1000, messages: [{ role: "user", content: "Trả lời đúng một chữ: OK" }] };
    if (th.thinking) body.thinking = th.thinking;
    if (th.effort) body.output_config = { effort: th.effort };
    const r = await client(key).messages.create(body);
    return { model: r.model };
  }

  function error(e, model) {
    const A = globalThis.AnthropicSDK;
    const is = (n) => A && A[n] && e instanceof A[n];
    const st = e && e.status;
    if (is("APIConnectionTimeoutError")) return { code: "network" };
    if (is("APIConnectionError")) return { code: "network", message_vi: "Không kết nối được api.anthropic.com (mạng tắt hoặc bị chặn)." };
    if (is("AuthenticationError") || is("PermissionDeniedError") || st === 401 || st === 403) return { code: "auth" };
    if (is("PaymentRequiredError") || st === 402) return { code: "quota" };
    if (st === 400 && /credit balance/i.test((e && e.message) || "")) return { code: "quota" };
    if (is("RateLimitError") || st === 429) return { code: "rate" };
    if (is("InternalServerError") || (st >= 500 && st < 600)) return { code: "overloaded" };
    if (st === 404) return { code: "other", message_vi: `Anthropic không có model "${model || "?"}" cho key này. ` +
      `Vào Cấu hình › AI, bấm "Tải danh sách model", chọn một model trong danh sách, Kiểm kết nối. (${msg.slice(0, 160)})` };
    if (st === 400) return { code: "other", message_vi: `Yêu cầu bị từ chối (400): ${String((e && e.message) || "").slice(0, 200)}` };
    return { code: "other" };
  }

  TX.ai.register({ id: "claude", label: "Claude (Anthropic)", hosts: ["api.anthropic.com"], defaultModel: "claude-haiku-5-5",
    json, listModels, test, error, thinkingFor });
})(globalThis.TX = globalThis.TX || {});
