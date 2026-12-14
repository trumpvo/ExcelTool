// Kiểm ngữ nghĩa bằng AI (§9 semantic; task T060): gửi câu đã điền ĐÃ CHE + tên trường; chỉ cảnh báo; AI giả qua fetch.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const F = TX.fill;

const f = (name, label, type, source, extra = {}) => Object.assign({ name, label, type, source, required: true }, extra);
const FS = { id: "sem", name: "Thử ngữ nghĩa", schema: 1, rules: [], profiles: [],
  fields: [f("so_qd", "Số QĐ", "text", "user"), f("ten", "Tên nhà thầu (Bên B)", "text", "user"), f("gia", "Giá HĐ", "money", "user")] };

async function ready() {
  await TX.store.open({ prefer: "memory" });
  await TX.ai.saveSettings({ enabled: true, provider: "claude", fallback: null, daily_usd: 5 });
  await TX.ai.setKey("claude", "sk-test");
  const doc = await TX.docx.open(fs.readFileSync(path.join(__dirname, "fixtures/docx/placeholders.docx")), "placeholders.docx");
  const s = F.newSession("sem");
  s.template = { name: doc.name, sha256: doc.sha256, confirmed: true };
  F.setValue(s, FS, "so_qd", "183");
  F.setValue(s, FS, "ten", "CÔNG TY TNHH SAO MAI");
  F.setValue(s, FS, "gia", "1500000");
  F.confirmValues(s);
  F.startSpots(s, TX.fill_spots.scan(doc.parts));
  F.setSpot(s, FS, "c1", { field: "so_qd" });
  F.setSpot(s, FS, "c6", { field: "ten" });
  F.setSpot(s, FS, "c13", { field: "gia" });
  F.rejectPending(s);
  return { doc, s };
}

test("semantic: văn bản gửi đi đã che, có mã chỗ + tên trường; cảnh báo vào checklist; không đổi giá trị", async () => {
  const { doc, s } = await ready();
  const bodies = [];
  TX.ai._fetch = async (url, init) => {
    const b = JSON.parse(init.body);
    bodies.push(b);
    const reply = { warnings: [{ spot: "c6", kind: "role", msg: "Tên Bên B nằm trong phần Bên A." }, { spot: "zz", kind: "other", msg: "mã bịa" }] };
    return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(reply) }], usage: { input_tokens: 900, output_tokens: 60 } }),
      { status: 200, headers: { "content-type": "application/json" } });
  };
  const req = F.semanticRequest(s, FS, doc);
  assert.deepStrictEqual(req.spots.sort(), ["c1", "c13", "c6"]);
  assert.deepStrictEqual(req.leaks, []);
  assert.ok(!req.text.includes("SAO MAI"), "tên đã che");
  assert.ok(!req.text.includes("1.500.000"), "số tiền đã che");
  assert.match(req.text, /⟪c6 · ten⟫ ?<[A-Z]+_\d+>⟪\/⟫/);
  assert.match(req.text, /- ten: Tên nhà thầu \(Bên B\)/);
  await assert.rejects(F.semantic(s, FS, doc), /xem trước/);
  F.markSemanticPreviewed(s, req);
  const before = JSON.stringify([s.values, s.spots]);
  const r = await F.semantic(s, FS, doc);
  assert.strictEqual(bodies.length, 1);
  assert.ok(!JSON.stringify(bodies[0]).includes("SAO MAI"));
  assert.deepStrictEqual(r.warnings, [{ spot: "c6", kind: "role", msg: "Tên Bên B nằm trong phần Bên A." }]);    // mã bịa bị bỏ
  assert.strictEqual(JSON.stringify([s.values, s.spots]), before, "chỉ cảnh báo");
  const call = s.ai_calls.at(-1);
  assert.deepStrictEqual([call.kind, call.ok, call.n.dropped], ["semantic", true, 1]);
  // checklist có mục semantic mức cảnh báo, không chặn
  const sem = F.semanticCheck(s);
  assert.deepStrictEqual([sem.id, sem.level, sem.block, sem.items[0].spot], ["semantic", "warn", false, "c6"]);
  // log giữ kết quả; quay về bước 3 thì xoá
  const log = JSON.parse(JSON.stringify(await F.makeLog(s, FS, doc, null)));
  assert.strictEqual(log.semantic.warnings.length, 1);
  assert.strictEqual(F.loadLog(log, doc).session.semantic.warnings[0].spot, "c6");
  s.state = "S3";
  F.back(s, "S2");
  assert.strictEqual(s.semantic, undefined);
});

test("semantic: AI tắt -> không gửi", async () => {
  const { doc, s } = await ready();
  let calls = 0;
  TX.ai._fetch = async () => { calls++; throw new Error("x"); };
  const req = F.semanticRequest(s, FS, doc);
  F.markSemanticPreviewed(s, req);
  await TX.ai.saveSettings({ enabled: false });
  await assert.rejects(F.semantic(s, FS, doc));
  assert.strictEqual(calls, 0);
});
