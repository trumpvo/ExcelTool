// Bước 3 kiểu tag + lược mục Bên A (spec §5.3, §6.3; chốt 2026-12-14).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const T = TX.fill_tags;
const al = (text, tagged, map) => T._align({ text }, tagged, map);
const one = (text, tagged, map) => { const r = al(text, tagged, map); assert.ok(!r.error, r.error); return r.spots; };

test("parse: tag trường, part, xoá", () => {
  const r = T.parse("ngày {hd_ngay_ky:d} tháng {hd_ngay_ky:m} {-}.");
  assert.deepStrictEqual(r.lits, ["ngày ", " tháng ", " ", "."]);
  assert.deepStrictEqual(r.tags.map((t) => [t.field, t.part, t.del]), [["hd_ngay_ky", "d", false], ["hd_ngay_ky", "m", false], [null, "full", true]]);
});

test("align: thay chỗ chấm, giá trị cũ, chèn sau nhãn, dãy khoảng trắng", () => {
  let s = one("thực hiện gói thầu số …… theo Quyết định số 153/QĐ-ABC ngày 30/9/2026.",
    "thực hiện gói thầu số {goi_thau_so} theo Quyết định số {qd_so}/{qd_ky_hieu} ngày {qd_ngay}.");
  assert.deepStrictEqual(s.map((x) => [x.field, x.quote, x.action]),
    [["goi_thau_so", "……", "replace"], ["qd_so", "153", "replace"], ["qd_ky_hieu", "QĐ-ABC", "replace"], ["qd_ngay", "30/9/2026", "replace"]]);
  assert.ok(s.every((x) => !x.flags.length));
  s = one("Địa chỉ:", "Địa chỉ: {ben_b_dia_chi}");
  assert.deepStrictEqual([s[0].action, s[0].start, s[0].end], ["insert_after", 8, 8]);
  const t = "(Kèm theo hợp đồng số          , ngày        tháng          năm 2026)";
  s = one(t, "(Kèm theo hợp đồng số {hd_so}, ngày {hd_ngay_ky:d} tháng {hd_ngay_ky:m} năm 2026)");
  assert.deepStrictEqual(s.map((x) => [x.action, t.slice(0, x.start).slice(-4), JSON.stringify(t.slice(x.end, x.end + 2))]),
    [["replace", " số ", "\", \""], ["replace", "gày ", "\" t\""], ["replace", "áng ", "\" n\""]], "giữ 1 khoảng trắng hai bên");
  s = one("Tên nhà thầu [ghi tên nhà thầu trúng thầu]:", "Tên nhà thầu {-}:");
  assert.deepStrictEqual([s[0].action, s[0].quote, s[0].field], ["delete", "[ghi tên nhà thầu trúng thầu]", ""]);
});

test("align: khớp nới (ngoặc kép, số dấu chấm, khoảng trắng) -> loose; sai chữ / tag liền / mã bịa -> lỗi", () => {
  let s = one("Giá hợp đồng: …….. VNĐ (Bằng chữ: “……”)", "Giá hợp đồng: {gia_hd} VNĐ (Bằng chữ: \"{gia_hd:words}\")");
  assert.deepStrictEqual(s.map((x) => [x.field, x.quote]), [["gia_hd", "…….."], ["gia_hd", "……"]]);
  assert.ok(s[1].flags.includes("loose"));
  assert.match(al("Số hợp đồng: ……", "Số hợp đồg: {hd_so}").error, /không khớp/);
  assert.match(al("Số: ……", "Số: {qd_so}{qd_ky_hieu}").error, /liền nhau/);
  assert.match(al("MST: <MST_1>", "MST: <MST_9> {x}", {}).error, /mã che/);
  assert.deepStrictEqual(al("Không có gì", "Không có gì").spots, []);
  const m = TX.fill_mask.mask("Mã số thuế: 0312345678 — …", { known: [] });
  s = one("Mã số thuế: 0312345678 — …", m.text.replace("…", "{x}"), m.map);
  assert.deepStrictEqual([s[0].quote, s[0].before.endsWith("0312345678 — ")], ["…", true], "mã che đổi ngược trước khi khớp");
});

test("partyA: lược khối BÊN A tới trước BÊN B và cột chữ ký Bên A", async () => {
  const doc = await TX.docx.open(fs.readFileSync(path.join(__dirname, "fixtures/docx/placeholders.docx")), "placeholders.docx");
  const tg = TX.docx_xml.tagged(doc.parts, { name: doc.name });
  const r = T.partyA(tg.lines);
  assert.deepStrictEqual([r.found, r.range, [...r.paras]], [true, "¶4–¶6", ["¶4", "¶5", "¶6"]]);
  assert.strictEqual(r.lines.length, tg.lines.length - 2);
  assert.ok(r.lines.some((l) => l.text === "[¶4–¶6] ⟦BÊN A — đã lược, giữ nguyên⟧"));
  assert.ok(r.lines.some((l) => l.text.startsWith("[¶7 H2] BÊN B")), "giữ mục Bên B");

  const L = (id, text) => ({ id, level: 0, text });
  const lines = [
    L("¶1", "[¶1] Bên A thanh toán cho Bên B trong 90 ngày."),                    // câu thường -> không phải đầu mục
    L("¶2", "[T1.r1] [¶2] 1. Bên A: ‖ [¶3] BỆNH VIỆN X"),
    L("¶4", "[T1.r2] [¶4] Địa chỉ ‖ [¶5] 12 Đường Y"),
    L("¶6", "[T1.r3] [¶6] 2. Bên B: ‖ [¶7] ⟦empty⟧"),
    L("¶8", "[T2.r1] [¶8] ĐẠI DIỆN BÊN A ‖ [¶9] ĐẠI DIỆN BÊN B"),
    L("¶10", "[T2.r2] [¶10] Nguyễn Văn Z ‖ [¶11] ⟦empty⟧"),
  ];
  const q = T.partyA(lines);
  assert.deepStrictEqual([q.found, q.range, q.sig], [true, "¶2–¶5", 2]);
  assert.deepStrictEqual([...q.paras].sort(), ["¶10", "¶2", "¶3", "¶4", "¶5", "¶8"]);
  assert.strictEqual(q.lines[0].text, lines[0].text);
  assert.strictEqual(q.lines.at(-1).text, "[T2.r2] ⟦BÊN A — đã lược⟧ ‖ [¶11] ⟦empty⟧");
  assert.ok(!q.lines.some((l) => /BỆNH VIỆN X|Nguyễn Văn Z/.test(l.text)));

  // kiểu mẫu thật: "(sau đây gọi là Bên A)", chữ ký "ĐẠI DIỆN HỢP PHÁP CỦA BÊN A" ở cột phải
  const real = T.partyA([
    L("¶16", "[¶16] Chúng tôi, đại diện cho các bên ký hợp đồng,"),
    L("¶17", "[¶17] Đơn vị có nhu cầu mua sắm (sau đây gọi là Bên A):"),
    L("¶18", "[¶18] Tên đơn vị có nhu cầu mua sắm: BỆNH VIỆN X"),
    L("¶28", "[¶28] Nhà thầu (sau đây gọi là Bên B)"),
    L("¶51", "[¶51] Bên A cam kết thanh toán cho Bên B"),
    L("¶67", "[T1.r1] [¶67] ĐẠI DIỆN HỢP PHÁP CỦA BÊN B ‖ [¶68] ĐẠI DIỆN HỢP PHÁP CỦA BÊN A ⏎ Giám đốc"),
  ]);
  assert.deepStrictEqual([real.found, real.range, real.sig, [...real.paras]], [true, "¶17–¶18", 1, ["¶17", "¶18", "¶68"]]);
  assert.strictEqual(real.lines.at(-1).text, "[T1.r1] [¶67] ĐẠI DIỆN HỢP PHÁP CỦA BÊN B ‖ ⟦BÊN A — đã lược⟧");
  assert.ok(real.lines.some((l) => l.id === "¶51"), "câu điều khoản nhắc Bên A giữ nguyên");

  const none = T.partyA([L("¶1", "[¶1] Hợp đồng"), L("¶2", "[¶2] BÊN A: Bệnh viện")]);       // không có BÊN B -> không nhận
  assert.deepStrictEqual([none.found, none.paras.size], [false, 0]);
});

test("điền: chèn giữa chữ có khoảng trắng hai bên", () => {
  const parts = [{ name: "word/document.xml", prefix: "", first: 1, model: { paragraphs: [{ i: 0, text: "Hợp đồng số quyết định" }] } }];
  const fsx = { fields: [{ name: "a", type: "text", source: "user" }] };
  const sp = { id: "a1", status: "accepted", kind: "inline", part_file: "word/document.xml", para: "¶1", start: 12, end: 12, action: "insert_after", field: "a", part: "full" };
  const e = TX.fill_check.edits(parts, [sp], fsx, { a: "05" });
  assert.strictEqual(e.byPart["word/document.xml"][0].text, "05 ");
});
