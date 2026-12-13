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
