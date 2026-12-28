// TX.ai + adapter Claude/Gemini (spec §6.1, task T044–T045). KHÔNG gọi mạng: fetch giả, SDK thật (vendor).
const test = require("node:test");
const assert = require("node:assert");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const A = TX.ai;

function fakeFetch(handler) {
  const calls = [];
  const f = async (url, init) => {
    const u = String(url && url.url ? url.url : url);
    const headers = {};
    const h = init && init.headers;
    if (h && typeof h.forEach === "function") h.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    else if (h) for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v;
    const body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ url: u, method: (init && init.method) || "GET", headers, body });
    const [status, json] = handler(u, body, calls.length);
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  };
  f.calls = calls;
  return f;
}
const MSG = (text, extra = {}) => ({ id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5",
  content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 500, output_tokens: 40 }, ...extra });
const SCHEMA = { type: "object", additionalProperties: false, required: ["so", "ngay", "?"],
  properties: { so: { type: ["string", "null"] }, ngay: { type: ["string", "null"] }, "?": { type: "array", items: { type: "string" } } } };
const PAYLOAD = (extra = {}) => ({ system: "Chỉ trả JSON.", parts: [{ image: { mime: "image/jpeg", base64: "AAAA" } }, { text: "so, ngay" }],
  schema: SCHEMA, maxTokens: 200, validate: (r) => A.checkSchema(SCHEMA, r), estimate: { images: [{ w: 900, h: 420 }], outputTokens: 200 }, ...extra });

async function reset() {
  await TX.store.open({ prefer: "memory" });
  for (const k of ["ai.settings", "ai.keys", "ai.usage"]) await TX.store.del(k);
  await A.setKey("claude", ""); await A.setKey("gemini", "");
  A._sleep = async () => {}; A._fetch = undefined;
}

test("AI tắt mặc định: call() báo disabled, không gọi mạng", async () => {
  await reset();
  const f = fakeFetch(() => [200, MSG("{}")]);
  A._fetch = f; const g = globalThis.fetch; globalThis.fetch = f;
  try {
    assert.strictEqual(A.settings().enabled, false);
    await A.setKey("claude", "sk-test-123");
    await assert.rejects(A.call("readImage", PAYLOAD()), (e) => e.code === "disabled");
    assert.strictEqual(f.calls.length, 0);
  } finally { globalThis.fetch = g; }
});

test("Claude (SDK thật, fetch giả): đúng host, header trình duyệt, tắt thinking Haiku 5.5, structured output; key không lưu khi không nhớ", async () => {
  await reset();
  await A.saveSettings({ enabled: true });
  await A.setKey("claude", "sk-test-abcd");
  assert.deepStrictEqual(TX.store.get("ai.keys"), {}, "key phiên không ghi vào kho");
  const f = fakeFetch(() => [200, MSG('{"so":"99","ngay":"29/10/2026","?":[]}')]);
  A._fetch = f;
  const r = await A.call("readImage", PAYLOAD());
  assert.deepStrictEqual(r.result, { so: "99", ngay: "29/10/2026", "?": [] });
  assert.strictEqual(r.provider, "claude");
  const c = f.calls[0];
  assert.match(c.url, /^https:\/\/api\.anthropic\.com\/v1\/messages/);
  assert.ok(c.headers["x-api-key"] === "sk-test-abcd" || c.headers.authorization === "Bearer sk-test-abcd", "key ở header");
  assert.strictEqual(c.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.strictEqual(c.body.model, "claude-haiku-5-5");
  assert.strictEqual(c.body.max_tokens, 200);
  assert.deepStrictEqual(c.body.thinking, { type: "disabled" });
  assert.deepStrictEqual(c.body.output_config, { format: { type: "json_schema", schema: SCHEMA }, effort: "low" });
  assert.strictEqual(c.body.messages[0].content[0].type, "image");
  assert.deepStrictEqual(c.body.messages[0].content[0].source, { type: "base64", media_type: "image/jpeg", data: "AAAA" });
  const u = A.usage();
  assert.strictEqual(u.calls, 1);
  assert.ok(Math.abs(u.usd - (500 * 0.10 + 40 * 0.50) / 1e6) < 1e-12, String(u.usd));
});

test("Claude: cách tắt thinking theo model", () => {
  const th = A.adapters.claude.thinkingFor;
  assert.deepStrictEqual(th("claude-haiku-5-5").thinking, { type: "disabled" });
  assert.deepStrictEqual(th("claude-sonnet-5-5").thinking, { type: "between_tools" });
  assert.strictEqual(th("claude-opus-5-5").thinking, undefined);
  assert.strictEqual(th("claude-opus-5-5").off, false);
});

test("Claude: mã lỗi từ HTTP status (SDK thật)", async () => {
  await reset();
  await A.saveSettings({ enabled: true });
  await A.setKey("claude", "sk-x");
  const err = (status, message) => ({ type: "error", error: { type: "x", message } });
  for (const [st, code, msg] of [[401, "auth"], [403, "auth"], [402, "quota"], [400, "quota", "Your credit balance is too low"], [429, "rate"], [529, "overloaded"], [500, "overloaded"]]) {
    A._fetch = fakeFetch(() => [st, err(st, msg || "x")]);
    await assert.rejects(A.call("readImage", PAYLOAD()), (e) => { assert.strictEqual(e.code, code, `HTTP ${st}`); return true; });
  }
  A._fetch = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(A.call("readImage", PAYLOAD()), (e) => e.code === "network");
});

test("thử lại rate/overloaded/network 2 lần (2 s, 6 s) rồi sang nhà dự phòng; auth không thử lại", async () => {
  await reset();
  await A.saveSettings({ enabled: true, provider: "claude", fallback: "gemini", models: { gemini: "gemini-test" } });
  await A.setKey("claude", "k1"); await A.setKey("gemini", "k2");
  const waits = []; A._sleep = async (ms) => { waits.push(ms); };
  const real = { c: A.adapters.claude.json, g: A.adapters.gemini.json };
  const seen = [];
  try {
    A.adapters.claude.json = async () => { seen.push("c"); const e = new Error("x"); e.status = 529; throw e; };
    A.adapters.gemini.json = async (req) => { seen.push("g:" + req.key); return { result: { so: "1", ngay: null, "?": [] }, raw: "", usage: { input: 1, output: 1 } }; };
    const r = await A.call("readImage", PAYLOAD());
    assert.deepStrictEqual(seen, ["c", "c", "c", "g:k2"]);
    assert.deepStrictEqual(waits, [2000, 6000]);
    assert.strictEqual(r.provider, "gemini");
    assert.deepStrictEqual(r.tries.map((t) => [t.provider, t.code || "ok"]), [["claude", "overloaded"], ["claude", "overloaded"], ["claude", "overloaded"], ["gemini", "ok"]]);

    seen.length = 0; waits.length = 0;
    A.adapters.claude.json = async () => { seen.push("c"); const e = new Error("x"); e.status = 401; throw e; };
    A.adapters.gemini.json = async () => { seen.push("g"); const e = new Error("x"); e.status = 401; throw e; };
    await assert.rejects(A.call("readImage", PAYLOAD()), (e) => e.code === "auth" && e.tries.length === 2);
    assert.deepStrictEqual(seen, ["c", "g"]);
    assert.deepStrictEqual(waits, []);
  } finally { A.adapters.claude.json = real.c; A.adapters.gemini.json = real.g; }
});

test("sai schema -> bad_output, thử lại đúng 1 lần", async () => {
  await reset();
  await A.saveSettings({ enabled: true });
  await A.setKey("claude", "k");
  let n = 0;
  A._fetch = fakeFetch(() => { n++; return [200, MSG(n === 1 ? '{"so":5}' : '```json\n{"so":"5","ngay":null,"?":["ngay"]}\n```')]; });
  const r = await A.call("readImage", PAYLOAD());
  assert.strictEqual(n, 2);
  assert.deepStrictEqual(r.result, { so: "5", ngay: null, "?": ["ngay"] });
  n = 0;
  A._fetch = fakeFetch(() => { n++; return [200, MSG("không phải json")]; });
  await assert.rejects(A.call("readImage", PAYLOAD()), (e) => e.code === "bad_output");
  assert.strictEqual(n, 2);
  assert.deepStrictEqual(A.checkSchema(SCHEMA, { so: "1", ngay: null, "?": [], x: 1 }), ['thừa "x"']);
});

test("giới hạn chi tiêu/ngày: ước vượt -> limit, không gửi", async () => {
  await reset();
  await A.saveSettings({ enabled: true, daily_usd: 0.00001 });
  await A.setKey("claude", "k");
  const f = fakeFetch(() => [200, MSG("{}")]); A._fetch = f;
  await assert.rejects(A.call("readImage", PAYLOAD()), (e) => e.code === "limit");
  assert.strictEqual(f.calls.length, 0);
});

test("key nhớ trên máy: có trong kho nhưng không vào file sao lưu", async () => {
  await reset();
  await A.setKey("gemini", "AIza-secret-9876", { remember: true });
  assert.deepStrictEqual(A.keyInfo("gemini"), { has: true, remembered: true, tail: "…9876" });
  await A.saveSettings({ enabled: true });
  const b = JSON.stringify(TX.app._backupObject());
  assert.ok(!b.includes("AIza-secret-9876"));
  await A.setKey("gemini", "");
  assert.strictEqual(A.hasKey("gemini"), false);
});

test("Gemini (SDK thật, fetch giả): host, key ở header, JSON schema, tắt thinking 2.5 Flash", async () => {
  await reset();
  await A.saveSettings({ enabled: true, provider: "gemini", models: { gemini: "gemini-2.5-flash" } });
  await A.setKey("gemini", "AIza-test");
  const f = fakeFetch(() => [200, { candidates: [{ content: { role: "model", parts: [{ text: '{"so":"7","ngay":null,"?":[]}' }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 600, candidatesTokenCount: 20 }, modelVersion: "gemini-2.5-flash" }]);
  const g = globalThis.fetch; globalThis.fetch = f;
  try {
    const r = await A.call("readImage", PAYLOAD());
    assert.deepStrictEqual(r.result, { so: "7", ngay: null, "?": [] });
    const c = f.calls[0];
    assert.match(c.url, /^https:\/\/generativelanguage\.googleapis\.com\/.*gemini-2\.5-flash:generateContent/);
    assert.ok(!c.url.includes("AIza-test"), "key không nằm trên URL");
    assert.strictEqual(c.headers["x-goog-api-key"], "AIza-test");
    const gc = c.body.generationConfig;
    assert.strictEqual(gc.responseMimeType, "application/json");
    assert.deepStrictEqual(gc.responseJsonSchema, SCHEMA);
    assert.strictEqual(gc.maxOutputTokens, 200);
    assert.deepStrictEqual(gc.thinkingConfig, { thinkingBudget: 0 });
    assert.ok(c.body.contents[0].parts[0].inlineData);
    assert.strictEqual(A.usage().unpriced, 1, "Gemini chưa có giá -> đếm 'chưa có giá'");
  } finally { globalThis.fetch = g; }
});

test("Gemini 404: lỗi nêu đúng tên model + lời Google; model trống -> báo chọn model, không gọi mạng", async () => {
  await reset();
  await A.saveSettings({ enabled: true, provider: "gemini", fallback: null, models: { gemini: "gemini-khong-co" } });
  await A.setKey("gemini", "AIza-test");
  const f = fakeFetch(() => [404, { error: { code: 404, status: "NOT_FOUND",
    message: "models/gemini-khong-co is not found for API version v1beta, or is not supported for generateContent." } }]);
  const g = globalThis.fetch; globalThis.fetch = f;
  try {
    await assert.rejects(A.call("readImage", PAYLOAD()), (e) => /"gemini-khong-co"/.test(e.message) && /Tải danh sách model/.test(e.message) && /not found/.test(e.message));
    const t = await A.test("gemini");
    assert.ok(!t.ok && /"gemini-khong-co"/.test(t.error));
    await A.saveSettings({ models: { gemini: "" } });
    const n = f.calls.length;
    await assert.rejects(A.call("readImage", PAYLOAD()), /Chưa chọn model cho Gemini/);
    assert.match((await A.test("gemini")).error, /Chưa có tên model/);
    assert.strictEqual(f.calls.length, n);
  } finally { globalThis.fetch = g; }
});
