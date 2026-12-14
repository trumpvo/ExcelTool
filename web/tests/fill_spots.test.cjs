// TX.fill_spots — quét lưới an toàn (spec §6.5; task T018). Phần kiểm spot AI (§6.4) thêm ở P6.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });

const FX = path.join(__dirname, "fixtures/docx");
const REAL = path.join(__dirname, "../golden/local/dien_mau/mau.docx");
const open = async (f) => TX.docx.open(fs.readFileSync(f.includes("/") ? f : path.join(FX, f)));
const brief = (s) => [s.para, s.quote, s.action, s.reasons.join("+")];

test("quét: (...), …, [ghi …], khoảng trắng, nhãn trống, gạch chân trống, tô nền — gộp chỗ trùng", async () => {
  const d = await open("placeholders.docx");
  const { spots } = TX.fill_spots.scan(d.parts);
  const got = spots.map(brief);
  const has = (row) => assert.ok(got.some((g) => JSON.stringify(g) === JSON.stringify(row)), JSON.stringify(row) + "\n" + JSON.stringify(got));
  has(["¶2", "(...)", "replace", "paren+highlight"]);                 // run bị cắt + tô vàng = 1 chỗ
  has(["¶3", "……", "replace", "dots"]);
  has(["¶3", "(địa điểm ký)", "replace", "highlight"]);
  has(["¶8", "[ghi tên nhà thầu trúng thầu]", "delete", "guide"]);
  has(["¶8", "", "insert_after", "empty_label"]);
  has(["¶9", "", "insert_after", "empty_label"]);                    // "Địa chỉ:"
  has(["¶10", "", "insert_after", "empty_label"]);                   // "Điện thoại:" + nbsp
  has(["¶11", "          ", "replace", "blank_u+empty_label"]);       // "Mã số thuế: ____" (gạch chân trống)
  has(["¶12", "          ", "replace", "spaces"]);
  has(["¶13", "……..", "replace", "dots"]);
  assert.strictEqual(got.filter((g) => g[0] === "¶12").length, 3, "3 khoảng trắng dài trong '(Kèm theo hợp đồng số …, ngày … tháng … năm)'");
  assert.ok(!got.some((g) => g[0] === "¶5"), "đoạn đã có giá trị (Tên đơn vị: CÔNG TY…) không bị bắt");
  assert.ok(!got.some((g) => g[0] === "¶17"), "ký tự sym không cho spot chạm vào");
  for (const s of spots) {
    assert.strictEqual(s.origin, "scan"); assert.strictEqual(s.color, "red"); assert.strictEqual(s.status, "pending");
    const p = TX.docx.findPara(d, s.para).para;
    assert.strictEqual(p.text.slice(s.start, s.end), s.quote);
    assert.strictEqual(p.text.slice(Math.max(0, s.start - 30), s.start), s.before);
  }
});

test("quét bảng: ô trống cạnh nhãn, gợi ý dòng mẫu bảng lặp; text box gắn cờ", async () => {
  const { spots, rows } = TX.fill_spots.scan((await open("tables.docx")).parts);
  assert.ok(spots.some((s) => s.para === "¶3" && s.action === "insert_after" && s.reasons[0] === "empty_cell"));
  assert.ok(!spots.some((s) => s.para === "¶24"), "ô gộp dọc (continue) không phải chỗ trống");
  assert.deepStrictEqual(rows.map((r) => [r.table, r.row]), [["T2", 2]]);
  assert.deepStrictEqual(rows[0].cells.map((c) => c.holder), [false, true, true, true, true]);
  const tb = TX.fill_spots.scan((await open("textbox.docx")).parts).spots;
  assert.deepStrictEqual(tb.map((s) => [s.para, s.flags]), [["¶2", []], ["¶3", ["in_textbox"]], ["¶4", []]],
    "¶2 'Neo khung:' là nhãn trống cuối đoạn");
  const h = TX.fill_spots.scan((await open("headers.docx")).parts).spots;
  assert.deepStrictEqual(h.map((s) => s.para), ["¶h1", "¶h2", "¶h3", "¶f1"]);
});

test("mẫu thật (golden/local, nếu có): bắt các chỗ có dấu hiệu của bản đồ §20.6", { skip: !fs.existsSync(REAL) }, async () => {
  const d = await open(REAL);
  const { spots, rows } = TX.fill_spots.scan(d.parts);
  const textOf = (s) => TX.docx.findPara(d, s.para).para.text;
  const find = (needle, pred = () => true) => spots.some((s) => textOf(s).includes(needle) && pred(s));
  assert.ok(find("Kèm theo hợp đồng số", (s) => s.reasons.includes("spaces")), "Phụ lục: khoảng trắng");
  assert.ok(find("ghi tên nhà thầu trúng thầu", (s) => s.action === "delete"), "chữ hướng dẫn");
  assert.ok(find("Thời hạn thanh toán", (s) => s.reasons.includes("highlight")), "90 ngày tô sẵn");
  assert.ok(find("Giá hợp đồng", (s) => s.reasons.includes("dots")), "Giá hợp đồng: ……");
  assert.ok(rows.some((r) => r.cells.length === 12 && r.row === 2), "dòng mẫu bảng Phụ lục 12 cột");
  for (const s of ["Địa chỉ:", "Mã số thuế:", "Chức vụ:"]) assert.ok(spots.some((x) => textOf(x) === s && x.action === "insert_after"), s);
  assert.ok(!find("như sau:", (s) => s.reasons.includes("empty_label")), "câu dẫn không phải nhãn trống");
  console.log(`  mẫu thật: ${spots.length} chỗ quét được, ${rows.length} dòng mẫu gợi ý`);
});

// ---------------------------------------------------------------- kiểm spot AI trả (§6.4, task T053)
const FSV = { id: "v", name: "v", schema: 1, rules: [], profiles: [], fields: [
  { name: "so_hd", label: "Số HĐ", type: "text", source: "user", required: true },
  { name: "dia_diem", label: "Địa điểm", type: "text", source: "user", required: true },
  { name: "ngay", label: "Ngày ký", type: "date", source: "user", required: true },
  { name: "dia_chi", label: "Địa chỉ", type: "text", source: "user", required: true },
  { name: "mst", label: "MST", type: "mst", source: "user", required: true },
  { name: "gia", label: "Giá", type: "money", source: "user", required: true },
] };

test("validate: định vị, đổi mã ngược, insert_after, nới khớp, mã bịa, đoạn lạ, trường lạ, sai kiểu, chồng lấn, màu", async () => {
  const d = await open("placeholders.docx");
  const resp = { spots: [
    { para: "¶2", quote: "⟦hl⟧(...)⟦/hl⟧", before: "Số: ", field: "so_hd", part: "full", rule: "R1", confidence: "high" },
    { para: "¶3", quote: "⟦hl⟧(địa điểm ký)⟦/hl⟧", before: "năm 2026, tại ", field: "dia_diem", part: "full", rule: "R1", confidence: "high" },
    { para: "¶3", quote: "……", before: "Hôm nay, ngày ", field: "ngay", part: "d", rule: "R3", confidence: "medium" },
    { para: "¶9", quote: "", before: "Địa chỉ:", field: "dia_chi", part: "full", rule: "R7", confidence: "high" },
    { para: "¶11", quote: "<MST_1>", before: "Mã số thuế: ", field: "mst", part: "full", rule: "R2", confidence: "high" },
    { para: "¶10", quote: "", before: "Điện thoại:", field: "mst", part: "full", rule: "R7", confidence: "high" },
    { para: "¶99", quote: "(...)", before: "", field: "so_hd", part: "full", rule: "R1", confidence: "high" },
    { para: "¶14", quote: "(…)", before: "", field: "so_hd", part: "full", rule: "R1", confidence: "high" },
    { para: "¶13", quote: "……", before: "Giá hợp đồng: ", field: "gia", part: "num", rule: "R3", confidence: "high" },
    { para: "¶13", quote: "……", before: "Bằng chữ: ", field: "khong_co", part: "full", rule: "R3", confidence: "high" },
    { para: "¶2", quote: "(...)", before: "Số: ", field: "so_hd", part: "full", rule: "R1", confidence: "high" },
    { para: "¶3", quote: "……", before: "", field: "ngay", part: "m", rule: "R3", confidence: "high" },
  ], rows: [{ table: "T1", row: 1, list: "ds", cells: [{ c: 1, col: "#stt" }] }], unsure: [{ para: "¶12", quote: "  ", reason: "không rõ" }] };
  const { spots, rows, unsure } = TX.fill_spots.validate(resp, { parts: d.parts, fieldset: FSV, map: {} });
  const S = (k) => spots[k];
  const p = (k) => [S(k).start, S(k).end, S(k).flags.join("+"), S(k).color];
  assert.deepStrictEqual(p(0), [4, 9, "", "green"]);
  assert.strictEqual(S(0).quote, "(...)");
  assert.deepStrictEqual(p(1).slice(2), ["", "green"]);
  assert.strictEqual(S(1).quote, "(địa điểm ký)");
  assert.deepStrictEqual([S(2).quote, S(2).flags, S(2).color], ["……", [], "yellow"], "medium -> vàng");
  assert.deepStrictEqual([S(3).action, S(3).start, S(3).color], ["insert_after", "Địa chỉ:".length, "green"]);
  assert.deepStrictEqual([S(4).flags, S(4).color], [["not_found"], "red"], "mã che AI bịa");
  assert.match(S(4).note, /<MST_1>/);
  assert.deepStrictEqual([S(5).flags, S(5).color], [["type_mismatch"], "yellow"]);
  assert.deepStrictEqual(S(6).flags, ["not_found"]);
  assert.deepStrictEqual([S(7).flags, S(7).quote, S(7).color], [["loose"], "(...)", "yellow"]);
  assert.deepStrictEqual([S(8).flags, S(8).color], [[], "green"]);
  assert.deepStrictEqual([S(9).flags, S(9).color], [["unknown_field"], "red"]);
  assert.deepStrictEqual([S(10).flags, S(10).color], [["overlap"], "red"]);
  assert.deepStrictEqual(S(11).flags, ["ambiguous"], "…… 2 chỗ, không có before");
  assert.match(rows[0].error, /Không có dòng/);
  assert.strictEqual(unsure[0].reason, "không rõ");
  assert.ok(spots.every((x) => x.origin === "ai" && x.status === "pending"));
});

test("validate: đổi mã che ngược + merge với spot quét", async () => {
  const d = await open("placeholders.docx");
  const map = { "<TEN_1>": "CÔNG TY MẪU THỬ A" };
  const { spots } = TX.fill_spots.validate({ spots: [
    { para: "¶5", quote: "<TEN_1>", before: "Tên đơn vị: ", field: "so_hd", part: "full", rule: "R6", confidence: "high" },
    { para: "¶2", quote: "(...)", before: "Số: ", field: "so_hd", part: "full", rule: "R1", confidence: "high" },
  ] }, { parts: d.parts, fieldset: FSV, map });
  assert.deepStrictEqual([spots[0].start, spots[0].quote, spots[0].color], [12, "CÔNG TY MẪU THỬ A", "green"]);
  const scan = TX.fill_spots.scan(d.parts).spots;
  const all = TX.fill_spots.merge(spots, scan);
  assert.ok(!all.some((x) => x.origin === "scan" && x.para === "¶2"), "chỗ quét trùng AI bị bỏ");
  assert.deepStrictEqual(spots[1].reasons.sort(), ["highlight", "paren"]);
  assert.ok(all.some((x) => x.origin === "scan" && x.para === "¶3"), "chỗ quét AI không thấy vẫn giữ");
});
