// Bước 3: AI tìm chỗ điền (spec §6.3, §5; task T055–T056). Adapter giả qua fetch — không gọi mạng.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const F = TX.fill;

const FSL = { id: "loc", name: "Thử locate", schema: 1, profiles: [],
  rules: [{ id: "R1", text: "Chữ trong ngoặc là chỗ cần điền." }],
  fields: [
    { name: "ten_a", label: "Tên đơn vị (Bên A)", type: "text", source: "user", required: true },
    { name: "so_hd", label: "Số hợp đồng", type: "text", source: "user", required: true },
    { name: "mst_b", label: "Mã số thuế Bên B", type: "mst", source: "user", required: false },
  ] };

function fakeClaude(reply) {
  const bodies = [];
  TX.ai._fetch = async (url, init) => {
    const b = JSON.parse(init.body);
    bodies.push(b);
    return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(reply(b)) }], usage: { input_tokens: 4000, output_tokens: 300 } }),
      { status: 200, headers: { "content-type": "application/json" } });
  };
  return bodies;
}

test("locate: văn bản gửi đi đã che giá trị đã biết; AI không cấp giá trị; kiểm + gộp với quét", async () => {
  await TX.store.open({ prefer: "memory" });
  await TX.ai.saveSettings({ enabled: true, provider: "claude", fallback: null, daily_usd: 5 });
  await TX.ai.setKey("claude", "sk-test");
  const doc = await TX.docx.open(fs.readFileSync(path.join(__dirname, "fixtures/docx/placeholders.docx")), "placeholders.docx");
  const s = F.newSession("loc");
  s.template = { name: doc.name, sha256: doc.sha256, confirmed: true };
  F.setValue(s, FSL, "ten_a", "Công ty Mẫu Thử A");          // có trong mẫu (¶5, chữ hoa) -> phải che
  F.setValue(s, FSL, "so_hd", "05/ABC 2026");
  F.setValue(s, FSL, "mst_b", "0312345678");
  F.startSpots(s, TX.fill_spots.scan(doc.parts), FSL, doc);
  const before = JSON.stringify(s.values);

  const req = F.locateRequest(s, FSL, doc);
  assert.deepStrictEqual(req.leaks, []);
  assert.strictEqual(req.chunks.length, 1);
  assert.ok(req.chunks[0].text.includes("[¶5] Tên đơn vị: <TEN_1>"), req.chunks[0].text.slice(0, 400));

  const bodies = fakeClaude((b) => ({
    rows: [],
    spots: [
      { para: "¶2", quote: "(...)", before: "Số: ", field: "so_hd", part: "full", action: "replace", rule: "R1", confidence: "high" },
      { para: "¶5", quote: "<TEN_1>", before: "Tên đơn vị: ", field: "ten_a", part: "full", action: "replace", rule: "R6", confidence: "high" },
      { para: "¶11", quote: "<MST_7>", before: "Mã số thuế: ", field: "mst_b", part: "full", action: "replace", rule: "R2", confidence: "high" },
      { para: "¶8", quote: "[ghi tên nhà thầu trúng thầu]", before: "Tên nhà thầu ", field: "", part: "full", action: "delete", rule: "R7", confidence: "high" },
    ],
    unsure: [{ para: "¶15", quote: "<x>", reason: "không rõ" }],
  }));
  try {
    await assert.rejects(F.locate(s, FSL, doc), /xem trước/);
    F.markLocatePreviewed(s);
    const r = await F.locate(s, FSL, doc);
    assert.strictEqual(bodies.length, 1);
    const sent = JSON.stringify(bodies[0]);
    for (const v of ["Công ty Mẫu Thử A", "CÔNG TY MẪU THỬ A", "0312345678", "05/ABC 2026"]) assert.ok(!sent.includes(v), "lọt: " + v);
    assert.strictEqual(bodies[0].max_tokens, 8000);
    assert.ok(bodies[0].output_config.format.schema.properties.spots);
    assert.deepStrictEqual([r.added, r.red, r.unsure], [4, 1, 1]);
    const ai = s.spots.filter((x) => x.origin === "ai");
    const by = (p) => ai.find((x) => x.para === p);
    assert.deepStrictEqual([by("¶5").quote, by("¶5").color], ["CÔNG TY MẪU THỬ A", "green"], "mã che đổi ngược về chữ trong mẫu");
    assert.deepStrictEqual(by("¶11").flags, ["not_found"], "mã bịa");
    assert.deepStrictEqual([by("¶8").action, by("¶8").field, by("¶8").color], ["delete", null, "green"]);
    assert.ok(!s.spots.some((x) => x.origin === "scan" && x.para === "¶2" && x.status === "pending"), "quét trùng chỗ AI bị gộp");
    assert.ok(s.spots.some((x) => x.origin === "scan" && x.para === "¶3"), "quét AI không thấy vẫn giữ");
    assert.strictEqual(JSON.stringify(s.values), before, "AI không cấp/sửa giá trị");
    assert.strictEqual(s.ai_calls.at(-1).kind, "locate");
    assert.strictEqual(s.ai_calls.at(-1).ok, true);

    // chạy lại: chỗ đã nhận giữ nguyên, chỗ AI chờ duyệt thay mới (không nhân đôi)
    F.setSpot(s, FSL, by("¶5").id, { status: "accepted" });
    await F.locate(s, FSL, doc);
    assert.strictEqual(s.spots.filter((x) => x.para === "¶5").length, 1);
    assert.strictEqual(s.spots.find((x) => x.para === "¶5").status, "accepted");
    assert.strictEqual(s.spots.filter((x) => x.para === "¶2" && x.origin === "ai").length, 1);
  } finally { TX.ai._fetch = undefined; await TX.ai.setKey("claude", ""); await TX.ai.saveSettings({ enabled: false }); }
});

test("chỗ AI không định vị được: không nhận được", () => {
  const s = F.newSession("loc");
  s.spots = [{ id: "a1", kind: "inline", origin: "ai", para: "¶3", start: 0, end: 0, quote: "……", flags: ["ambiguous"], status: "pending", action: "replace" }];
  assert.throws(() => F.setSpot(s, FSL, "a1", { status: "accepted" }), /không định vị được/);
  F.setSpot(s, FSL, "a1", { status: "rejected" });
  assert.strictEqual(s.spots[0].status, "rejected");
});
