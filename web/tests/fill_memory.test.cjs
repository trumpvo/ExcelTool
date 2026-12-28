// Nhớ mẫu (spec §6.7; task T058): vân tay, lưu sau khi xuất, nạp origin "memory" không gọi AI, LRU 200, xoá.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const F = TX.fill;

const FSM = { id: "mem", name: "Thử nhớ", schema: 1, profiles: [], rules: [],
  fields: [
    { name: "ten_a", label: "Tên đơn vị (Bên A)", type: "text", source: "user", required: true },
    { name: "so_hd", label: "Số hợp đồng", type: "text", source: "user", required: true },
    { name: "ngay_ky", label: "Ngày ký", type: "date", source: "user", required: true },
  ] };

const open = () => TX.docx.open(fs.readFileSync(path.join(__dirname, "fixtures/docx/placeholders.docx")), "placeholders.docx");
function session(doc) {
  const s = F.newSession("mem");
  s.template = { name: doc.name, sha256: doc.sha256, confirmed: true };
  F.startSpots(s, TX.fill_spots.scan(doc.parts), FSM, doc);
  return s;
}

test("nhớ mẫu: mặc định TẮT (môi trường phát triển) — không nhớ, không nạp lại", async () => {
  await TX.store.open({ prefer: "memory" });
  await F.forget(null);
  assert.strictEqual(F.settings().use_memory, false);
  const doc = await open();
  const s = session(doc);
  const inl = s.spots.find((x) => x.kind !== "row" && x.status === "pending");
  F.setSpot(s, FSM, inl.id, { field: "so_hd" });
  assert.strictEqual(await F.remember(s, FSM, doc), null);
  assert.deepStrictEqual(F.memory(), []);
  assert.deepStrictEqual(await F.recall(session(doc), FSM, doc), { hit: false, off: true });
});

test("nhớ mẫu: lưu chỗ đã nhận sau khi xuất; lần sau nạp đúng chỗ, origin memory, không gọi AI", async () => {
  await TX.store.open({ prefer: "memory" });
  await F.saveSettings({ use_memory: true });
  await F.forget(null);
  let calls = 0;
  TX.ai._fetch = async () => { calls++; throw new Error("không được gọi mạng"); };
  const doc = await open();
  const s = session(doc);
  const inl = s.spots.filter((x) => x.kind !== "row" && x.status === "pending");
  assert.ok(inl.length >= 2, "mẫu thử phải có ≥ 2 chỗ quét");
  F.setSpot(s, FSM, inl[0].id, { field: "so_hd" });                 // "Số: (...)"
  F.setSpot(s, FSM, inl[1].id, { field: "ngay_ky", part: "day" });  // "ngày ……"
  F.setSpot(s, FSM, inl[2] ? inl[2].id : inl[1].id, { status: "rejected" });
  const rec = await F.remember(s, FSM, doc);
  assert.ok(rec && rec.spots.length === 2);
  assert.ok(!JSON.stringify(rec).includes("value"), "không lưu giá trị");
  assert.match(s.template.fingerprint, /^[0-9a-f]{64}$/);

  const doc2 = await open();
  assert.strictEqual(await F.fingerprint(doc2), s.template.fingerprint, "vân tay ổn định");
  const other = await TX.docx.open(fs.readFileSync(path.join(__dirname, "fixtures/docx/gate.docx")), "placeholders.docx");
  assert.notStrictEqual(await F.fingerprint(other), s.template.fingerprint, "mẫu khác -> vân tay khác (dù trùng tên file)");
  const bad = { fingerprint: "b28c94b2195c8ed259f0b415aaee3f39b0b2920a4537611499fa044956917a21", name: "cu.docx", fieldset_id: "mem", fieldset_hash: "h", spots: [], rows: [] };
  await TX.store.set("fill.memory", { schema: 1, items: [...F.memory(), bad] });
  assert.ok(!F.memory().some((x) => x.name === "cu.docx"), "bỏ mục nhớ có vân tay lỗi");
  const s2 = session(doc2);
  const r = await F.recall(s2, FSM, doc2);
  assert.strictEqual(r.hit, true);
  assert.strictEqual(r.added, 2);
  assert.strictEqual(r.green, 2);
  const mem = s2.spots.filter((x) => x.origin === "memory");
  assert.deepStrictEqual(mem.map((x) => [x.para, x.start, x.end, x.field, x.status]),
    [[inl[0].para, inl[0].start, inl[0].end, "so_hd", "pending"], [inl[1].para, inl[1].start, inl[1].end, "ngay_ky", "pending"]]);
  assert.ok(mem.every((x) => /^m\d+$/.test(x.id)));
  // chỗ quét trùng chỗ nhớ -> bỏ, không nhân đôi
  for (const m of mem) assert.ok(!s2.spots.some((x) => x.origin === "scan" && x.para === m.para && x.start < m.end && m.start < x.end));
  assert.strictEqual(calls, 0);
  assert.ok(s2.decisions.some((d) => d.what === "memory.load"));
  const log = await F.makeLog(s2, FSM, doc2, null);
  assert.strictEqual(log.template.fingerprint, s.template.fingerprint);
});

test("nhớ mẫu: bộ trường đổi -> không nạp; quote lệch -> spot đỏ không định vị", async () => {
  const doc = await open();
  const FS2 = Object.assign({}, FSM, { fields: [...FSM.fields, { name: "x", label: "X", type: "text", source: "user" }] });
  const r = await F.recall(session(doc), FS2, doc);
  assert.deepStrictEqual([r.hit, r.stale], [false, true]);
  // vị trí nhớ không còn khớp chữ -> kiểm §6.4 đánh dấu
  const items = F.memory();
  items[0].spots[0].quote = "chữ không có trong mẫu";
  await TX.store.set("fill.memory", { schema: 1, items });
  const s = session(doc);
  const r2 = await F.recall(s, FSM, doc);
  assert.strictEqual(r2.hit, true);
  assert.strictEqual(r2.red, 1);
  assert.ok(s.spots.some((x) => x.origin === "memory" && x.flags.includes("not_found")));
});

test("nhớ mẫu: LRU 200, xoá một / xoá hết", async () => {
  await F.forget(null);
  const doc = await open();
  const s = session(doc);
  const sp = s.spots.find((x) => x.kind !== "row");
  F.setSpot(s, FSM, sp.id, { field: "ten_a" });
  const items = [];
  for (let i = 0; i < 205; i++) items.push({ fingerprint: "f" + i, name: `m${i}.docx`, fieldset_id: "mem", fieldset_hash: "h", spots: [], rows: [], saved_at: "", used_at: "" });
  await TX.store.set("fill.memory", { schema: 1, items });
  const rec = await F.remember(s, FSM, doc);
  const m = F.memory();
  assert.strictEqual(m.length, F.MEMORY_MAX);
  assert.strictEqual(m[0].fingerprint, rec.fingerprint);
  assert.strictEqual(m[199].fingerprint, "f198");
  await F.forget(rec.fingerprint, "mem");
  assert.strictEqual(F.memory().length, 199);
  assert.ok(!F.memory().some((x) => x.fingerprint === rec.fingerprint));
  await F.forget(null);
  assert.strictEqual(F.memory().length, 0);
  // sao lưu có fill.memory
  await F.remember(s, FSM, doc);
  assert.strictEqual(TX.app._backupObject().data.fill.memory.items.length, 1);
});
