// Test đầu-cuối tầng app: runCompare + exportPlain + exportWithTemplate, so với pipeline/exporter Python thật.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { loadTX, pyref, tmpdir, ab, WEB, makeXlsx } = require("./app_helpers.cjs");

const TX = loadTX();
const N_CASES = 260;

async function makeInput(file) {
  const cases = JSON.parse(fs.readFileSync(path.join(WEB, "golden", "cases.json"), "utf8")).slice(0, N_CASES);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Phạm vi");
  ws.addRow(["STT", "Tên hoạt chất", "Nồng độ, hàm lượng"]);
  cases.forEach((c, i) => ws.addRow([i + 1, c.ingredient, c.strength]));
  ws.addRow([999, "Paracetamol", 500]);          // số trong cột hàm lượng
  ws.addRow([1000, "", ""]);                     // dòng trống ở 2 cột -> bỏ
  ws.addRow([1001, "Amoxicillin", "500 mg"]);
  const buf = await wb.xlsx.writeBuffer();
  fs.writeFileSync(file, Buffer.from(buf));
  return buf;
}

async function makeTemplate(file) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Mẫu");
  ws.addTable({
    name: "KetQuaDoiChieu", ref: "A1", headerRow: true, style: { theme: "TableStyleMedium9", showRowStripes: true },
    columns: [{ name: " Dòng " }, { name: "KẾT QUẢ" }, { name: "ProductCode" }, { name: "Ghi chú tay" }, { name: "Điểm" }],
    rows: [[null, null, null, "giữ", null]],
  });
  for (let c = 1; c <= 5; c++) {
    const cell = ws.getCell(2, c);
    cell.font = { italic: true, color: { argb: "FF1F4E79" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF2CC" } };
    cell.border = { bottom: { style: "thin" } };
  }
  ws.getCell(2, 5).numFmt = "0.000";
  ws.getRow(2).height = 28;
  ws.getCell("A4").value = "Tổng kết";
  ws.mergeCells("A4:B4");
  const buf = await wb.xlsx.writeBuffer();
  fs.writeFileSync(file, Buffer.from(buf));
  return buf;
}

/** Giá trị mọi ô (ExcelJS) -> mảng dòng; "" coi như rỗng. */
async function cells(buf, sheetIdx = 0) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[sheetIdx];
  const out = [];
  ws.eachRow({ includeEmpty: true }, (row, r) => {
    const vals = [];
    for (let c = 1; c <= ws.columnCount; c++) {
      let v = row.getCell(c).value;
      if (v && typeof v === "object" && v.richText) v = v.richText.map((t) => t.text).join("");
      vals.push(v === "" || v === undefined ? null : v);
    }
    while (vals.length && vals[vals.length - 1] === null) vals.pop();
    out[r - 1] = vals;
  });
  for (let i = 0; i < out.length; i++) if (!out[i]) out[i] = [];
  while (out.length && !out[out.length - 1].length) out.pop();
  return { rows: out, ws, wb };
}

/** Giá trị ô theo ngữ nghĩa openpyxl (excel_reader), dòng trống ở cuối bỏ. */
function readerCells(buf) {
  const R = TX.excel_reader;
  const wb = R.open_workbook(ab(Buffer.from(buf)), "x.xlsx");
  const rows = R.sheet_rows(wb, wb.sheets[0], { min_row: 1 }).map((r) => {
    const v = r.map((c) => (c.v === null ? null : R.pystr(c.v)));
    while (v.length && (v[v.length - 1] === null || v[v.length - 1] === "")) v.pop();
    return v;
  });
  while (rows.length && !rows[rows.length - 1].length) rows.pop();
  return rows;
}

test("runCompare + export: khớp pipeline/exporter Python", async (t) => {
  const dir = tmpdir();
  const inFile = path.join(dir, "dau_vao.xlsx"), tplFile = path.join(dir, "mau.xlsx");
  const inBuf = await makeInput(inFile);
  const tplBuf = await makeTemplate(tplFile);

  await TX.app.init({ storage: "memory" });
  const wb = await TX.app.openWorkbook(Buffer.from(inBuf), "dau_vao.xlsx");
  // 4 khoá đầu = guess_columns của Python; STT, DosageForm, Route là phần thêm của bản web
  const { STT, DosageForm, Route, DataRow, ...g } = TX.app.guessColumns(wb, "Phạm vi");
  assert.deepStrictEqual([DosageForm, Route], [null, null]);
  assert.ok(DataRow === null || DataRow >= 2);
  assert.deepEqual(g, { ActiveIngredient: "B", Strength: "C", ProductName: null, ProductCode: null });
  assert.strictEqual(STT, "A");
  const phases = [];
  await TX.app.saveSettings({ rejectStrengthDiff: false, reviewDuplicateRows: true });   // so với Python: như Python
  const run = await TX.app.runCompare({ wb, sheet: "Phạm vi", columnMap: { ActiveIngredient: "B", Strength: "C" }, startRow: 2 },
    (p, d, n) => { phases.push([p, d, n]); });
  assert.equal(run.cancelled, false);
  assert.ok(run.results.length > N_CASES - 20);
  assert.equal(run.runId, 1);
  assert.deepEqual(TX.app.runHistory()[0].counts, run.counts);

  const plain = await TX.app.exportPlain(run.results, "kq.xlsx");
  assert.equal(plain.fileName, "kq.xlsx");
  const jsPlain = TX.app._lastSaved.data;
  const tpl = await TX.app.exportWithTemplate(run.results, Buffer.from(tplBuf), "kq_mau.xlsx");
  const jsTpl = TX.app._lastSaved.data;
  assert.equal(tpl.fileName, "kq_mau.xlsx");

  // ---- tự kiểm (không cần Python)
  const p = await cells(jsPlain);
  assert.deepEqual(p.rows[0], TX.exporter.DEFAULT_COLUMNS.map(([, l]) => l));
  run.results.forEach((r, i) => {
    const row = r.to_row();
    const exp = TX.exporter.DEFAULT_COLUMNS.map(([k]) => (row[k] === "" ? null : row[k]));
    while (exp.length && exp[exp.length - 1] === null) exp.pop();
    assert.deepEqual(p.rows[i + 1], exp, `dòng ${i + 2}`);
  });
  assert.equal(p.ws.name, "KetQua");
  assert.equal(p.ws.getCell("A1").font.bold, true);
  assert.equal(p.ws.views[0].state, "frozen");
  assert.equal(p.ws.views[0].ySplit, 1);
  assert.equal(p.ws.getColumn(1).width, 10);
  assert.equal(p.ws.getColumn(13).width, 46);

  const n = run.results.length;
  const tt = await cells(jsTpl);
  const last = 1 + n;                                   // dòng dữ liệu cuối
  for (let r = 3; r <= last; r++) {
    const c = tt.ws.getCell(r, 2);
    assert.equal(c.fill.fgColor.argb, "FFFFF2CC", `fill dòng ${r}`);
    assert.equal(c.font.italic, true);
    assert.equal(tt.ws.getRow(r).height, 28);
  }
  assert.equal(tt.ws.getCell(last, 5).numFmt, "0.000");
  assert.equal(tt.ws.getCell(last + 2, 1).value, "Tổng kết");       // dòng chân bị đẩy xuống
  assert.ok((tt.ws.model.merges || []).includes(`A${last + 2}:B${last + 2}`), "merge dời theo");
  const z = await JSZip.loadAsync(jsTpl);
  const tname = Object.keys(z.files).find((f) => /^xl\/tables\/.+\.xml$/.test(f));
  const txml = await z.file(tname).async("string");
  assert.match(txml, new RegExp(`ref="A1:E${last}"`));
  assert.match(txml, new RegExp(`<autoFilter ref="A1:E${last}"`));
  assert.match(txml, /showRowStripes="1"/, "giữ nguyên định nghĩa bảng của template");
  assert.equal(tt.rows[1][3], "giữ");                  // cột không có trong DEFAULT_COLUMNS giữ nguyên

  // ---- so với Python
  const pyPlain = path.join(dir, "py_plain.xlsx"), pyTpl = path.join(dir, "py_tpl.xlsx");
  const py = pyref({ op: "compare", file: inFile, sheet: "Phạm vi", column_map: { ActiveIngredient: "B", Strength: "C" },
    start_row: 2, export_plain: pyPlain, export_template: { template: tplFile, out: pyTpl } });
  if (!py) { t.skip("không có .venv/bin/python để so với Python"); return; }
  assert.deepEqual(run.counts, py.counts);
  assert.deepEqual(phases, py.phases);
  py.rows.forEach((exp, i) => {
    const act = Object.assign(TX.models.to_plain(run.results[i].to_row()), { final_label: run.results[i].final_label() });
    assert.deepEqual(act, exp, `kết quả dòng ${exp.source_row}`);
  });
  const pp = await cells(fs.readFileSync(pyPlain));
  assert.deepEqual(p.rows, pp.rows, "exportPlain: giá trị ô khớp Python");
  // ExcelJS không mở được bảng do openpyxl ghi -> đọc cả hai bằng excel_reader (ngữ nghĩa openpyxl).
  // Python không dời merge -> chỉ so giá trị ô.
  assert.deepEqual(readerCells(jsTpl), readerCells(fs.readFileSync(pyTpl)), "exportWithTemplate: giá trị ô khớp Python");
});

test("runCompare: huỷ giữa chừng", async () => {
  await TX.app.init({ storage: "memory" });
  const dir = tmpdir();
  const buf = await makeInput(path.join(dir, "x.xlsx"));
  const wb = await TX.app.openWorkbook(Buffer.from(buf), "x.xlsx");
  const before = TX.app.runHistory().length;
  const run = await TX.app.runCompare({ wb, sheet: "Phạm vi", columnMap: { ActiveIngredient: "B", Strength: "C" }, startRow: 2 },
    (p, d) => !(p === "Đối chiếu" && d === 100));
  assert.equal(run.cancelled, true);
  assert.equal(run.results.length, 101);
  assert.equal(run.runId, null);
  assert.equal(TX.app.runHistory().length, before);
  const run2 = await TX.app.runCompare({ wb, sheet: "Phạm vi", columnMap: { ActiveIngredient: "B", Strength: "C" }, startRow: 2 },
    (p) => p !== "Phân tích");
  assert.equal(run2.cancelled, true);
  assert.equal(run2.results.length, 0);
});

test("exportWithTemplate: template không có tiêu đề nào khớp -> lỗi tiếng Việt", async () => {
  await TX.app.init({ storage: "memory" });
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("S").addRow(["foo", "bar"]);
  const buf = await wb.xlsx.writeBuffer();
  await assert.rejects(TX.exporter.export_with_template([], buf), /Không dò được cột nào ở dòng tiêu đề 1/);
});

test("decide / defaultOutName", () => {
  const r = new TX.models.MatchResult({ row_id: 0, source_row: 2, status: "REVIEW" });
  TX.app.decide(r, "ACCEPT", "X1");
  assert.equal(r.review_decision, "ACCEPT"); assert.equal(r.chosen_code, "X1");
  TX.app.decide(r, "REJECT", "X1");
  assert.equal(r.review_decision, "REJECT"); assert.equal(r.chosen_code, null);
  TX.app.decide(r, null);
  assert.equal(r.review_decision, null);
  assert.match(TX.app.defaultOutName("C:\\a\\Phạm vi (2).xlsx"), /^Phạm vi \(2\)_ketqua_\d{8}_\d{6}\.xlsx$/);
  assert.match(TX.app.defaultOutName(null), /^ketqua_ketqua_\d{8}_\d{6}\.xlsx$/);
});

test("xlsx_safe: template có phần trang trí hỏng (ExcelJS vấp) vẫn xuất được", async () => {
  const inl = (r, v) => `<c r="${r}" t="inlineStr"><is><t>${v}</t></is></c>`;
  const bad = `<conditionalFormatting sqref="A2:A9"><cfRule type="cellIs" dxfId="99" priority="1" operator="equal"><formula>1</formula></cfRule></conditionalFormatting>` +
    `<dataValidations count="1"><dataValidation type="list"><formula1>"a,b"</formula1></dataValidation></dataValidations>`;
  const buf = await makeXlsx({ sheets: [{ name: "S", xml: `<sheetData><row r="1">${inl("A1", "Dòng")}${inl("B1", "Kết quả")}</row></sheetData>${bad}` }] });
  await assert.rejects((async () => { const w = new ExcelJS.Workbook(); await w.xlsx.load(buf); })());
  const r = [new TX.models.MatchResult({ row_id: 0, source_row: 7, status: "NO_MATCH" }), new TX.models.MatchResult({ row_id: 1, source_row: 9, status: "NO_MATCH" })];
  const out = await TX.exporter.export_with_template(r, buf);
  const R = TX.excel_reader;
  assert.deepEqual(R.read_rows(R.open_workbook(out, "o.xlsx"), "S", { a: "A", b: "B" }, 2),
    [{ a: "7", b: "NO_MATCH", SourceRow: 2 }, { a: "9", b: "NO_MATCH", SourceRow: 3 }]);
  assert.equal(TX.xlsx_safe._strip_xml('<x/><dataValidations count="1"><a/></dataValidations><x14:extLst/>y'), "<x/>y");
});
