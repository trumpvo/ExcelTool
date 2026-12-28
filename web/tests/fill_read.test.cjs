// Bước 2: đọc trang 1 PDF bằng AI (spec §6.2, I4, C1–C3, C6; task T049). Không gọi mạng (fetch giả).
const test = require("node:test");
const assert = require("node:assert");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const F = TX.fill;
const FS = () => F.fieldset("hd_thuoc_ttms");

const QD = { name: "QĐ_99_100_ABC Goi 1.pdf", sha256: "a", pages: 11, profile: "qd_phe_duyet" };
const CV = { name: "CV 1234.ABC.NVD- Thu chap thuan G1.pdf", sha256: "b", pages: 3, profile: "thu_chap_thuan" };

test("readRequest: khoá ngắn + schema đủ khoá và \"?\"; prompt cấm giải thích", () => {
  const r = F.readRequest(FS(), "qd_phe_duyet");
  assert.deepStrictEqual(r.keys.map((k) => k.key), ["so", "kh", "ngay", "goi", "mh"]);
  assert.deepStrictEqual(r.schema.required, ["so", "kh", "ngay", "goi", "mh", "?"]);
  assert.strictEqual(r.schema.additionalProperties, false);
  assert.deepStrictEqual(r.schema.properties["?"].items.enum, ["so", "kh", "ngay", "goi", "mh"]);
  assert.match(r.system, /Không giải thích/);
  assert.match(r.text, /ngay: .*\(dd\/mm\/yyyy\)/);
  assert.throws(() => F.readRequest(FS(), null), /hồ sơ/);
});

test("I4: trường bắt buộc null -> lỗi, không ghi giá trị nào", () => {
  const s = F.newSession("hd_thuoc_ttms");
  const rec = { ...QD };
  const r = F.applyRead(s, FS(), rec, { so: "99", kh: "QĐ-ABC", ngay: "29/10/2026", goi: null, mh: "ABC.26.01", "?": [] });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /Số gói thầu/);
  assert.deepStrictEqual(s.values, {});
  assert.strictEqual(rec.read.ok, false);
});

test("C1/C3: viết tay không tick sẵn; số khớp tên file; \"?\" -> tin cậy thấp; khoá lạ bị bỏ", () => {
  const s = F.newSession("hd_thuoc_ttms");
  const r = F.applyRead(s, FS(), { ...QD }, { so: "99", kh: "QĐ-ABC", ngay: "29/10/2026", goi: "1", mh: "ABC.26.01", "?": ["mh"], x: "lạ" },
    { today: "13/12/2026" });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.dropped, ["x"]);
  const v = s.values;
  assert.strictEqual(v.qd_so.handwritten, true);
  assert.strictEqual(v.qd_so.tick, false, "viết tay không tick sẵn");
  assert.deepStrictEqual(v.qd_so.checks.find((c) => c.id === "filename_match").ok, true);
  assert.strictEqual(v.qd_ky_hieu.tick, true);
  assert.strictEqual(v.qd_ky_hieu.status, "pending", "không tự xác nhận");
  assert.strictEqual(v.ma_hieu.confidence, "low");
  assert.strictEqual(v.ma_hieu.tick, false);
  assert.strictEqual(F.confirmTicked(s), 2, "chỉ xác nhận qd_ky_hieu + goi_thau_so");
  assert.strictEqual(v.qd_so.status, "pending");

  const s2 = F.newSession("hd_thuoc_ttms");
  F.applyRead(s2, FS(), { ...QD, name: "QĐ_98_x.pdf" }, { so: "99", kh: null, ngay: "29/10/2026", goi: "1", mh: "ABC.26.01", "?": [] });
  assert.strictEqual(s2.values.qd_so.checks.find((c) => c.id === "filename_match").ok, false);
});

test("C2: cùng trường đọc ở PDF thứ 2 -> thêm reads, lệch thì bỏ tick + checklist cross_pdf/same_package", () => {
  const s = F.newSession("hd_thuoc_ttms");
  F.applyRead(s, FS(), { ...QD }, { so: "99", kh: "QĐ-ABC", ngay: "29/10/2026", goi: "1", mh: "ABC.26.01", "?": [] });
  F.applyRead(s, FS(), { ...CV }, { so: "1234", kh: "ABC-NVD", ngay: "04/11/2026", nt: "Công ty X", qd: "99", qdn: "29/10/2026",
    dc: null, dcn: null, goi: "2", mh: "ABC.26.01", "?": [] });
  assert.strictEqual(s.values.qd_so.pdf, QD.name, "giữ giá trị đầu");
  assert.deepStrictEqual(s.values.qd_so.reads.map((x) => x.value), ["99", "99"]);
  assert.deepStrictEqual(s.values.goi_thau_so.reads.map((x) => x.value), ["1", "2"]);
  assert.strictEqual(s.values.goi_thau_so.tick, false);
  assert.strictEqual(s.values.tct_so.value, "1234");
});

test("readImage: gọi TX.ai (fetch giả), ghi ai_calls; log không chứa ảnh", async () => {
  await TX.store.open({ prefer: "memory" });
  await TX.ai.saveSettings({ enabled: true, provider: "claude", fallback: null });
  await TX.ai.setKey("claude", "sk-test");
  let body = null;
  TX.ai._fetch = async (url, init) => {
    body = JSON.parse(init.body);
    return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
      content: [{ type: "text", text: '{"a1":{"so":"99","kh":"QĐ-ABC","ngay":"29/10/2026","goi":"1","mh":"ABC.26.01","?":[]}}' }],
      usage: { input_tokens: 600, output_tokens: 45 } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const s = F.newSession("hd_thuoc_ttms");
    const rec = { ...QD, capture: { region: { y0: 0.05 }, image: "BASE64ANH" } };
    s.pdfs.push(rec);
    const r = await F.readImage(s, FS(), rec, { mime: "image/jpeg", base64: "QUJD", w: 900, h: 418, bytes: 3 });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(body.max_tokens, 200);
    assert.match(body.messages[0].content[0].text, /^Ảnh a1 — /);
    assert.strictEqual(body.messages[0].content[1].source.data, "QUJD");
    assert.deepStrictEqual(Object.keys(body.output_config.format.schema.properties.a1.properties), ["so", "kh", "ngay", "goi", "mh", "?"]);
    assert.strictEqual(s.ai_calls.length, 1);
    assert.strictEqual(s.ai_calls[0].ok, true);
    assert.strictEqual(s.values.qd_so.ai_call, "c1");
    assert.strictEqual(rec.sent, true);
    const doc = { paraCount: 0 };
    s.template = { name: "m.docx", sha256: "x" };
    const log = await F.makeLog(s, FS(), doc);
    assert.ok(!JSON.stringify(log).includes("BASE64ANH"), "log không có ảnh");
    assert.strictEqual(log.ai_calls.length, 1);

    // AI tắt -> lỗi disabled, vẫn ghi ai_calls
    await TX.ai.saveSettings({ enabled: false });
    await assert.rejects(F.readImage(s, FS(), rec, { mime: "image/jpeg", base64: "QUJD", w: 900, h: 418 }), (e) => e.code === "disabled");
    assert.strictEqual(s.ai_calls[1].ok, false);
  } finally { TX.ai._fetch = undefined; await TX.ai.setKey("claude", ""); }
});

test("readImages: nhiều PDF gom 1 lần gọi; kết quả tách đúng từng ảnh; không gửi tên file", async () => {
  await TX.store.open({ prefer: "memory" });
  await TX.ai.saveSettings({ enabled: true, provider: "claude", fallback: null, daily_usd: 5 });
  await TX.ai.setKey("claude", "sk-test");
  const bodies = [];
  TX.ai._fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    const out = { a1: { so: "99", kh: "QĐ-ABC", ngay: "29/10/2026", goi: "1", mh: "ABC.26.01", "?": [] },
      a2: { so: "1234", kh: "ABC-NVD", ngay: "04/11/2026", nt: "Công ty X", qd: "99", qdn: "29/10/2026", dc: null, dcn: null, goi: "1", mh: "ABC.26.01", "?": [] } };
    return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(out) }], usage: { input_tokens: 1200, output_tokens: 90 } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const s = F.newSession("hd_thuoc_ttms");
    const q = { ...QD }, c = { ...CV };
    s.pdfs.push(q, c);
    const img = (b) => ({ mime: "image/jpeg", base64: b, w: 900, h: 420 });
    const rs = await F.readImages(s, FS(), [{ rec: q, image: img("QQ") }, { rec: c, image: img("CC") }]);
    assert.deepStrictEqual(rs.map((r) => r.ok), [true, true]);
    assert.strictEqual(bodies.length, 1, "1 lần gọi");
    const b = bodies[0];
    assert.strictEqual(b.max_tokens, 400);
    const parts = b.messages[0].content;
    assert.deepStrictEqual(parts.map((p) => p.type), ["text", "image", "text", "image"]);
    assert.deepStrictEqual([parts[1].source.data, parts[3].source.data], ["QQ", "CC"]);
    assert.ok(!JSON.stringify(b).includes(QD.name) && !JSON.stringify(b).includes(CV.name), "không gửi tên file");
    assert.deepStrictEqual(Object.keys(b.output_config.format.schema.properties), ["a1", "a2"]);
    assert.strictEqual(s.ai_calls.length, 1);
    assert.deepStrictEqual(s.ai_calls[0].pdfs, [QD.name, CV.name]);
    assert.strictEqual(s.values.qd_so.value, "99");
    assert.strictEqual(s.values.tct_so.value, "1234");
    assert.ok(q.sent && c.sent && q.read.ok && c.read.ok);
    // lỗi AI -> mọi PDF ghi lỗi
    await TX.ai.saveSettings({ enabled: false });
    await assert.rejects(F.readImages(s, FS(), [{ rec: q, image: img("QQ") }, { rec: c, image: img("CC") }]));
    assert.ok(!q.read.ok && !c.read.ok);
  } finally { TX.ai._fetch = undefined; await TX.ai.setKey("claude", ""); }
});
