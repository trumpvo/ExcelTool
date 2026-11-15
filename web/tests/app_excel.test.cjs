// Test excel_reader + master_importer trên file .xlsx viết tay (ca khó của openpyxl), so với Python thật.
//   .tools/node/bin/node --test web/tests/
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTX, pyref, makeXlsx, tmpdir, ab } = require("./app_helpers.cjs");
const fs = require("fs");
const path = require("path");

const TX = loadTX();

const inl = (r, s) => `<c r="${r}" t="inlineStr"><is><t xml:space="preserve">${s}</t></is></c>`;
const num = (r, v, s) => `<c r="${r}"${s ? ` s="${s}"` : ""}><v>${v}</v></c>`;
const ss = (r, i) => `<c r="${r}" t="s"><v>${i}</v></c>`;

const SHARED = [
  "<t>Hoạt chất</t>",
  "<t>Hàm lượng</t>",
  '<r><rPr><b/></rPr><t>Para</t></r><r><t xml:space="preserve">cetamol  </t></r><rPh sb="0" eb="1"><t>X</t></rPh>',
  "<t>500mg_x000D_ viên</t>",
  "<t>A_x005F_x000D_B</t>",
  '<t xml:space="preserve">  Amoxicillin  ‍ (dạng\ttrihydrat)\r\n&#13;x</t>',
  "<t>#N/A</t>",
  "<t>Tên thuốc</t>",
  "<t/>",
  "<t>Product Code</t>",
];

function dataSheet() {
  return `<dimension ref="A1:H20"/><sheetData>` +
    `<row r="1">${ss("A1", 0)}${ss("B1", 1)}${ss("C1", 7)}${inl("D1", "Mã SP")}<c r="E1" t="str"><f>"Ghi"&amp;" chú"</f><v>Ghi chú</v></c></row>` +
    `<row r="2">${ss("A2", 2)}${num("B2", "500")}${num("C2", "1.0")}${num("D2", "2.5")}<c r="E2" t="b"><v>1</v></c><c r="F2" t="e"><v>#N/A</v></c>${num("G2", "45292", 1)}<c r="H2" s="1"/></row>` +
    `<row r="3">${ss("A3", 3)}${num("B3", "1E+16")}${num("C3", "0.00001")}${num("D3", "123456789012345678901234")}${num("E3", "-0")}${num("F3", "45292.5104166667", 2)}${num("G3", "0.75", 1)}${num("H3", "1.25", 3)}</row>` +
    `<row r="5">${ss("A5", 4)}${ss("B5", 5)}${ss("C5", 6)}${ss("D5", 8)}<c r="E5" t="d"><v>2024-03-05T10:20:30</v></c>${num("F5", "59", 1)}${num("G5", "1", 1)}${num("H5", "-5", 1)}</row>` +
    `<row><c t="inlineStr"><is><t>no-r</t></is></c><c><v>7</v></c><c t="inlineStr"><is><r><t>rich </t></r><r><t>inline</t></r></is></c></row>` +
    `<row r="6">${inl("A6", "trùng dòng 6")}</row>` +
    `<row r="8"><c r="A8"><f>1+1</f></c><c r="B8"><f>1+1</f><v>2</v></c><c r="C8"><f t="shared" ref="C8:C9" si="0">B8*2</f></c>${num("D8", "0.1")}${num("E8", "1234567890123456.7")}${num("F8", "3.0E-5")}</row>` +
    `<row r="12">${inl("A12", "x")}${inl("B12", "  ")}</row>` +
    `<row r="25">${inl("A25", "ngoài dimension")}</row>` +
    `</sheetData><dataValidations count="1"><dataValidation type="list" errorStyle="ifnormation" sqref="A2:A9"><formula1>"a,b"</formula1></dataValidation></dataValidations>`;
}

function masterSheet() {
  const hdr = `<row r="1">${inl("C1", "Mã sản phẩm")}${inl("D1", "Tên thuốc")}${inl("K1", "Hoạt chất")}${inl("L1", "Hàm lượng")}</row>` +
    `<row r="3">${inl("C3", "Product Code")}${inl("D3", "Product Name")}</row>`;
  return `<sheetData>${hdr}` +
    `<row r="4">${inl("C4", "P001")}${inl("D4", "Thuốc A")}${inl("K4", "Paracetamol")}${inl("L4", "500mg")}</row>` +
    `<row r="5">${num("C5", "21083768")}${inl("D5", "Thuốc  B")}${inl("K5", "Ibuprofen‍")}<c r="L5" t="e"><v>#N/A</v></c></row>` +
    `<row r="6">${inl("C6", "P001")}${inl("D6", "Trùng")}${inl("K6", "X")}</row>` +
    `<row r="7">${inl("D7", "Không mã")}${inl("K7", "Y")}</row>` +
    `<row r="8">${inl("C8", "P009")}${inl("K8", "Z")}</row>` +
    `<row r="9">${inl("A9", "chỉ có cột A")}</row>` +
    `<row r="10">${num("C10", "1.5")}${inl("D10", "  Tên  ")}${ss("K10", 5)}<c r="L10" t="b"><v>0</v></c></row>` +
    `<row r="12">${inl("C12", "P012")}${inl("D12", "X​")}${num("K12", "45000", 1)}${num("L12", "45000.25", 2)}</row>` +
    `<row r="13">${inl("C13", "#REF!")}${inl("D13", "Mã lỗi")}</row>` +
    `</sheetData>`;
}

function formulaSheet(n) {
  let rows = `<row r="1">${inl("C1", "Code")}</row><row r="4">${inl("C4", "P1")}${inl("D4", "N1")}</row>`;
  for (let i = 0; i < n; i++) {
    const r = 5 + i;
    rows += `<row r="${r}"><c r="C${r}"><f>"P"&amp;ROW()</f></c>${inl("D" + r, "N")}<c r="L${r}"><f>1+1</f>${i % 2 ? "<v>2</v>" : ""}</c></row>`;
  }
  rows += `<row r="40"><c r="C40" t="str"><f>"P"&amp;ROW()</f><v>P40</v></c>${inl("D40", "có cache")}</row>`;
  return `<dimension ref="A1:L40"/><sheetData>${rows}</sheetData>`;
}

const SPEC = {
  shared: SHARED,
  numFmts: [[164, "yyyy-mm-dd hh:mm:ss"], [165, "[h]:mm:ss"]],
  xfs: [0, 14, 164, 165],
  sheets: [
    { name: "Data", xml: dataSheet() },
    { name: "NoDim", xml: `<sheetData><row r="2">${inl("A2", "a")}${inl("B2", "Nồng độ")}${inl("C2", "c")}</row><row r="3">${inl("E3", "chỉ E")}<c r="G3" s="1"/></row><row r="4">${num("A4", "3")}${inl("E4", "e4")}</row></sheetData>` },
    { name: "SmallDim", xml: `<dimension ref="A1:B2"/><sheetData><row r="1">${inl("A1", "a1")}${inl("D1", "d1")}</row><row r="2">${inl("A2", "a2")}${inl("D2", "d2")}</row><row r="5">${inl("A5", "a5")}</row></sheetData>` },
    { name: "Products", xml: masterSheet() },
    { name: "ProductsF", xml: formulaSheet(4) },
    { name: "ProductsF12", xml: formulaSheet(24) },
    { name: "Trống", xml: `<dimension ref="A1"/><sheetData/>` },
  ],
};

const READS = [
  { sheet: "Data", column_map: { ActiveIngredient: "A", Strength: "B" }, start_row: 2 },
  { sheet: "Data", column_map: { A: "A", B: "B", C: "C", D: "D", E: "E", F: "F", G: "G", H: "H" }, start_row: 1 },
  { sheet: "NoDim", column_map: { ActiveIngredient: "E", Strength: "A" }, start_row: 1 },
  { sheet: "SmallDim", column_map: { ActiveIngredient: "A", Strength: "D" }, start_row: 1 },
  { sheet: "Data", column_map: { ActiveIngredient: "A", Strength: "" }, start_row: 30 },
  { sheet: "Trống", column_map: { ActiveIngredient: "A" }, start_row: 1 },
  { sheet: "Không có", column_map: { ActiveIngredient: "A" }, start_row: 1 },
];
const MASTERS = [
  {},
  { sheet: "ProductsF" },
  { sheet: "ProductsF12" },
  { sheet: "Products", start_row: 1, column_map: { ProductCode: "C", ProductName: "D", ActiveIngredient: "K", Strength: "L" } },
  { sheet: "Products", start_row: 4, column_map: { ProductCode: "C", ProductName: "D" } },
  { sheet: "Không có" },
];

const msg = (e) => String(e).replace(/^\w+: /, "");

function jsExcel(wb) {
  const R = TX.excel_reader, M = TX.master_importer;
  const out = { sheets: R.list_sheets(wb), per_sheet: {}, reads: [], masters: [] };
  for (const s of out.sheets) {
    out.per_sheet[s] = { peek: TX.models.to_plain(R.peek(wb, s, 12)), guess_columns: R.guess_columns(wb, s) };
  }
  for (const r of READS) {
    try { out.reads.push(R.read_rows(wb, r.sheet, r.column_map, r.start_row)); } catch (e) { out.reads.push({ error: e.message }); }
  }
  for (const m of MASTERS) {
    try {
      const [rows, rejects, stats] = M.read_master(wb, m.sheet, m.start_row, m.column_map);
      out.masters.push({ rows, rejects, stats });
    } catch (e) { out.masters.push({ error: e.message }); }
  }
  return out;
}

test("excel_reader/master_importer: file viết tay khớp openpyxl", async (t) => {
  const buf = await makeXlsx(SPEC);
  const dir = tmpdir();
  const file = path.join(dir, "khó.xlsx");
  fs.writeFileSync(file, buf);
  const wb = TX.excel_reader.open_workbook(ab(buf), "khó.xlsx");
  const js = jsExcel(wb);

  // vài kỳ vọng cố định (không cần Python)
  const d2 = js.reads[1];
  assert.equal(d2[1].A, "Paracetamol");
  assert.equal(d2[1].C, "1");                 // float nguyên -> int
  assert.equal(d2[1].E, "True");
  assert.equal(d2[1].F, null);                // ô lỗi #N/A -> None
  assert.equal(d2[1].G, "2024-01-01 00:00:00");
  assert.equal(d2[2].B, "10000000000000000");
  assert.equal(d2[2].C, "1e-05");
  assert.equal(d2[2].D, "123456789012345678901234");
  assert.equal(d2[2].H, "1 day, 6:00:00");
  assert.equal(js.per_sheet.Data.peek.rows[1][2], "1.0");   // peek KHÔNG đổi float -> int
  assert.ok(!js.reads[0].some((r) => r.SourceRow === 25), "dòng ngoài <dimension> bị bỏ như openpyxl");
  assert.match(js.masters[1].error, /CHƯA CÓ giá trị cache: C5 \(ProductCode\)/);
  assert.match(js.masters[2].error, / \.\.\. — mở file bằng Excel và Save lại/);

  const py = pyref({ op: "excel", file, reads: READS, masters: MASTERS });
  if (!py) { t.skip("không có .venv/bin/python để so với Python"); return; }
  if (process.env.TX_DUMP) fs.writeFileSync(process.env.TX_DUMP, JSON.stringify({ js, py }, null, 1));
  assert.deepEqual(js.sheets, py.sheets);
  for (const s of py.sheets) assert.deepEqual(js.per_sheet[s], py.per_sheet[s], `per_sheet ${s}`);
  py.reads.forEach((exp, i) => {
    if (exp && exp.error) assert.ok(js.reads[i].error, `read ${i}: Python lỗi (${exp.error}) mà JS không`);
    else assert.deepEqual(js.reads[i], exp, `read ${i}`);
  });
  py.masters.forEach((exp, i) => {
    if (exp && exp.error) {
      assert.ok(js.masters[i].error, `master ${i}: Python lỗi (${exp.error}) mà JS không`);
      if (/RuntimeError/.test(exp.error)) assert.equal(js.masters[i].error, msg(exp.error), `master ${i} thông điệp`);
    } else assert.deepEqual(js.masters[i], exp, `master ${i}`);
  });
});

test("excel_reader: workbook date1904", async (t) => {
  const spec = { xfs: [0, 14], date1904: true, sheets: [{ name: "S", xml: `<sheetData><row r="1">${num("A1", "1", 1)}${num("B1", "0", 1)}${num("C1", "61.5", 1)}</row></sheetData>` }] };
  const buf = await makeXlsx(spec);
  const wb = TX.excel_reader.open_workbook(ab(buf), "d.xlsx");
  const js = TX.excel_reader.read_rows(wb, "S", { A: "A", B: "B", C: "C" }, 1);
  assert.deepEqual(js, [{ A: "1904-01-02 00:00:00", B: "00:00:00", C: "1904-03-02 12:00:00", SourceRow: 1 }]);
  const dir = tmpdir(), file = path.join(dir, "d.xlsx");
  fs.writeFileSync(file, buf);
  const py = pyref({ op: "excel", file, reads: [{ sheet: "S", column_map: { A: "A", B: "B", C: "C" }, start_row: 1 }] });
  if (!py) { t.skip("không có Python"); return; }
  assert.deepEqual(js, py.reads[0]);
});

test("excel_reader: repr(float) kiểu Python", () => {
  const f = TX.excel_reader.py_float_repr;
  const cases = { 1: "1.0", 0.1: "0.1", 1e16: "1e+16", 1e15: "1000000000000000.0", 0.0001: "0.0001", 0.00001: "1e-05",
    123.456: "123.456", [-2.5]: "-2.5", 1.5e300: "1.5e+300", 5e-324: "5e-324", 1234567890123456.7: "1234567890123456.8" };
  for (const [k, v] of Object.entries(cases)) assert.equal(f(Number(k)), v, k);
  assert.equal(f(-0), "-0.0");
});

test("excel_reader: file không phải xlsx báo lỗi tiếng Việt", () => {
  assert.throws(() => TX.excel_reader.open_workbook(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]).buffer, "cu.xls"), /không phải Excel \.xlsx/);
});
