// Export Excel theo mẫu cố định (data/export_template.xlsx): CHỈ dòng Khớp, cột A..E =
// Hoạt chất | Nồng độ hàm lượng | STT trong HSMT | Mã SP | Tên SP. Giữ tiêu đề + định dạng của mẫu.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false, seed: "golden" });

function tplBuf() {
  const b = Buffer.from(globalThis.TX_EXPORT_TEMPLATE.b64, "base64");
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

test("export theo mẫu: chỉ dòng Khớp (tự khớp + người dùng xác nhận), đúng cột A..E, giữ định dạng mẫu", async () => {
  await TX.app.init({ storage: "memory", force: true });
  // input tự sinh: tiêu đề nhóm (chỉ có STT, không có hoạt chất) + 3 dòng thuốc
  const aoa = [["STT", "Tên hoạt chất", "Nồng độ/hàm lượng"], ["I", "", ""],
    [1, "Atorvastatin", "20mg"], [2, "Amlodipin", "10mg"], [3, "Acetyl leucin", "500mg"]];
  const x = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(x, XLSX.utils.aoa_to_sheet(aoa), "Data");
  const wb = await TX.app.openWorkbook(XLSX.write(x, { type: "array", bookType: "xlsx" }), "in.xlsx");
  const g = TX.app.guessColumns(wb, "Data");
  assert.strictEqual(g.STT, "A");
  const run = await TX.app.runCompare({ wb, sheet: "Data", columnMap: { ActiveIngredient: "B", Strength: "C" }, startRow: 2, sttColumn: "A" });
  assert.strictEqual(run.results.length, 3, "dòng chỉ có STT không thành dòng đối chiếu");
  const [ator, amlo, acet] = run.results;
  assert.strictEqual(ator.status, "MATCH");
  // bản web: tên khớp, hàm lượng khác -> tự loại (Không khớp); người dùng vẫn Xác nhận tay được
  assert.strictEqual(amlo.status, "NO_MATCH");
  assert.strictEqual(amlo.decided_by, "strength_diff");
  assert.strictEqual(acet.status, "NO_MATCH");
  let rows = TX.app.matchExportRows(run.results);
  assert.strictEqual(rows.length, 1, "chưa xác nhận thì chỉ có dòng tự khớp");
  TX.app.decide(amlo, "ACCEPT", amlo.candidates[0].product_code);
  rows = TX.app.matchExportRows(run.results);
  assert.deepStrictEqual(rows.map((r) => r.slice(0, 3)), [["Atorvastatin", "20mg", 1], ["Amlodipin", "10mg", 2]]);
  assert.strictEqual(rows[1][3], amlo.candidates[0].product_code);
  assert.strictEqual(rows[1][4], amlo.candidates[0].product_name);

  const out = await TX.exporter.export_match_template(rows, tplBuf());
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(out);
  const ws = back.worksheets[0];
  const tpl = new ExcelJS.Workbook();
  await tpl.xlsx.load(tplBuf());
  const t = tpl.worksheets[0];
  for (let c = 1; c <= 5; c++) assert.strictEqual(ws.getRow(1).getCell(c).value, t.getRow(1).getCell(c).value, `tiêu đề cột ${c}`);
  assert.strictEqual(ws.rowCount, 3, "tiêu đề + 2 dòng, không thừa dòng trống của mẫu");
  assert.deepStrictEqual([1, 2, 3, 4, 5].map((c) => ws.getRow(2).getCell(c).value), rows[0]);
  assert.strictEqual(typeof ws.getRow(3).getCell(3).value, "number", "STT ghi dạng số");
  for (let c = 1; c <= 5; c++) {
    assert.deepStrictEqual(ws.getRow(3).getCell(c).border, t.getRow(2).getCell(c).border, `kẻ khung cột ${c} như dòng mẫu`);
  }
  assert.deepStrictEqual([1, 2, 3, 4, 5].map((c) => ws.getColumn(c).width), [1, 2, 3, 4, 5].map((c) => t.getColumn(c).width));
});

test("export theo mẫu: không có dòng Khớp thì báo, không tạo file", async () => {
  await TX.app.init({ storage: "memory", force: true });
  await assert.rejects(TX.app.exportMatchTemplate([]), /Chưa có dòng nào Khớp/);
});

test("export theo mẫu: dòng có nhiều sản phẩm trùng -> cùng 1 ô, mỗi sản phẩm 1 dòng, bật xuống dòng", async () => {
  await TX.app.init({ storage: "memory", force: true });
  const aoa = [["STT", "Tên hoạt chất", "Nồng độ/hàm lượng"], [7, "Rivaroxaban", "15 mg"], [8, "Atorvastatin", "20mg"]];
  const x = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(x, XLSX.utils.aoa_to_sheet(aoa), "Data");
  const wb = await TX.app.openWorkbook(XLSX.write(x, { type: "array", bookType: "xlsx" }), "in.xlsx");
  const run = await TX.app.runCompare({ wb, sheet: "Data", columnMap: { ActiveIngredient: "B", Strength: "C" }, startRow: 2, sttColumn: "A" });
  const riva = run.results[0];
  assert.strictEqual(riva.status, "MATCH");
  assert.deepStrictEqual(riva.tied_best().map((c) => c.product_code), ["21204908", "21269542"]);
  const rows = TX.app.matchExportRows(run.results);
  assert.strictEqual(rows[0][3], "21204908\n21269542");
  assert.strictEqual(rows[0][4], "Xarelto Tab 15mg 14's\nRIVACRYST 15MG TABLETS 1X14'S");
  assert.ok(!rows[1][3].includes("\n"), "dòng không trùng giữ 1 sản phẩm");
  const out = await TX.exporter.export_match_template(rows, tplBuf());
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(out);
  const c = back.worksheets[0].getRow(2).getCell(5);
  assert.strictEqual(c.value, "Xarelto Tab 15mg 14's\nRIVACRYST 15MG TABLETS 1X14'S");
  assert.strictEqual(c.alignment && c.alignment.wrapText, true);
  assert.ok(c.border && c.border.left, "vẫn giữ kẻ khung của mẫu");
});

test("xác nhận nhiều sản phẩm điểm 1.00 -> ghi chú + export cùng 1 ô", async () => {
  await TX.app.init({ storage: "memory", force: true });
  await TX.app.saveSettings({ reviewDuplicateRows: true });   // như Python: 2 dòng trùng sản phẩm -> Cần duyệt
  const aoa = [["STT", "Tên hoạt chất", "Nồng độ/hàm lượng"], [1, "Rivaroxaban", "15 mg"], [2, "Rivaroxaban", "15mg"]];
  const x = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(x, XLSX.utils.aoa_to_sheet(aoa), "Data");
  const wb = await TX.app.openWorkbook(XLSX.write(x, { type: "array", bookType: "xlsx" }), "in.xlsx");
  const run = await TX.app.runCompare({ wb, sheet: "Data", columnMap: { ActiveIngredient: "B", Strength: "C" }, startRow: 2, sttColumn: "A" });
  const [a, b] = run.results;
  assert.deepStrictEqual([a.status, b.status], ["REVIEW", "REVIEW"], "2 dòng trùng sản phẩm -> Cần duyệt");
  TX.app.decide(a, "ACCEPT", ["21204908", "21269542"]);
  assert.deepStrictEqual(a.chosen_codes, ["21204908", "21269542"]);
  assert.strictEqual(a.display_warnings()[0], "User đã xác nhận: 21204908-Xarelto Tab 15mg 14's; 21269542-RIVACRYST 15MG TABLETS 1X14'S");
  const rows = TX.app.matchExportRows(run.results);
  assert.strictEqual(rows.length, 1, "chỉ dòng đã xác nhận");
  assert.strictEqual(rows[0][3], "21204908\n21269542");
  TX.app.decide(a, "ACCEPT", "21269542");                   // đổi lại chọn 1 sản phẩm
  assert.deepStrictEqual([a.chosen_code, a.chosen_codes], ["21269542", []]);
  assert.strictEqual(TX.app.matchExportRows(run.results)[0][3], "21269542");
});
