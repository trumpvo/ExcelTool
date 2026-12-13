// TX.docx_xml.fill_rows — bảng lặp: N = 0/1/50, ô cắt run, STT, dòng tổng giữ nguyên, Track Changes dòng, vMerge (task T036).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const X = TX.docx_xml;

const FX = path.join(__dirname, "fixtures/docx/tables.docx");
const DATE = "2026-12-13T00:00:00Z";
async function model() {
  const z = await globalThis.JSZip.loadAsync(fs.readFileSync(FX));
  return X.parse(await z.file("word/document.xml").async("string"));
}
const CELLS = [{ c: 1, col: "#stt" }, { c: 2, col: "ten" }, { c: 3, col: "sl" }, { c: 4, col: "dg" }, { c: 5, col: "tt" }];
const recs = (n) => Array.from({ length: n }, (_, k) => ({ ten: `Hàng ${k + 1} & <x>`, sl: String(k + 1), dg: "1.000", tt: `${k + 1}.000` }));
const texts = (m, t) => m.tables[t - 1].rows.map((r) => r.cells.map((c) => c.paras.map((i) => m.paragraphs[i].text).join("/")));
function balanced(xml) {
  const st = [];
  for (const t of X.tokenize(xml)) {
    if (t.k === "open") st.push(t.name);
    else if (t.k === "close") assert.strictEqual(st.pop(), t.name);
  }
  assert.strictEqual(st.length, 0);
}

test("Thẳng: N = 1 và 50 — STT 1..N, ô cắt run, escape, dòng tổng + bảng khác giữ nguyên", async () => {
  const m = await model();
  for (const n of [1, 50]) {
    const r = X.fill_rows(m, { table: 2, row: 2, cells: CELLS, records: recs(n) }, { mode: "direct" });
    balanced(r.xml);
    const m2 = X.parse(r.xml);
    const t = texts(m2, 2);
    assert.strictEqual(t.length, 2 + n);
    assert.deepStrictEqual(t[1], ["1", "Hàng 1 & <x>", "1", "1.000", "1.000"]);
    assert.deepStrictEqual(t[n].slice(0, 2), [String(n), `Hàng ${n} & <x>`]);
    assert.deepStrictEqual(t[n + 1], ["Tổng cộng", "……"]);
    assert.deepStrictEqual(texts(m2, 1), texts(m, 1));
    assert.deepStrictEqual(texts(m2, 3), texts(m, 3));
    assert.match(r.xml, /Hàng 1 &amp; &lt;x&gt;/);
    assert.strictEqual(m2.paragraphs.length, m.paragraphs.length + (n - 1) * r.rowParas);
    assert.strictEqual(m2.paragraphs.at(-1).text, m.paragraphs.at(-1).text);
    assert.doesNotMatch(r.xml, /<w:(ins|del)\b/);
  }
});

test("N = 0: giữ dòng mẫu, không đổi file", async () => {
  const m = await model();
  const r = X.fill_rows(m, { table: 2, row: 2, cells: CELLS, records: [] }, { mode: "track" });
  assert.strictEqual(r.xml, m.xml);
  assert.strictEqual(r.n, 0);
});

test("Track: dòng mẫu đánh xoá (trPr + dấu đoạn + chữ), dòng mới đánh chèn; w:id không trùng, sau id có sẵn", async () => {
  const m = await model();
  const r = X.fill_rows(m, { table: 2, row: 2, cells: CELLS, records: recs(2) }, { mode: "track", date: DATE });
  balanced(r.xml);
  const m2 = X.parse(r.xml);
  const t = texts(m2, 2);
  assert.deepStrictEqual(t.map((x) => x[0]), ["STT", "", "1", "2", "Tổng cộng"], "bản đã chấp nhận: dòng mẫu rỗng (chờ Accept xoá)");
  const rows = m2.tables[1].rows;
  const rowXml = (k) => m2.tokens.slice(rows[k].open, rows[k].close + 1).map((x) => x.raw).join("");
  assert.match(rowXml(1), /^<w:tr><w:trPr><w:del w:id="\d+" w:author="ToolExcel"/);
  assert.match(rowXml(1), /<w:delText xml:space="preserve">\(<\/w:delText>/);
  for (const k of [2, 3]) {
    const x = rowXml(k);
    assert.match(x, /^<w:tr><w:trPr><w:ins w:id/);
    const runs = (x.match(/<w:r>/g) || []).length;
    const wrapped = (x.match(/<w:ins w:id="\d+" w:author="ToolExcel" w:date="[^"]+"><w:r>/g) || []).length;
    assert.strictEqual(wrapped, runs, "mọi run của dòng mới nằm trong w:ins");
    const paras = (x.match(/<w:p>/g) || []).length;
    assert.strictEqual((x.match(/<w:pPr><w:rPr><w:ins /g) || []).length, paras, "dấu đoạn đánh chèn");
  }
  const ids = [...r.xml.matchAll(/<w:(?:ins|del) w:id="(\d+)"/g)].map((x) => +x[1]);
  const old = [...m.xml.matchAll(/\sw:id="(\d+)"/g)].map((x) => +x[1]);
  assert.ok(Math.min(...ids) > Math.max(0, ...old));
  assert.strictEqual(new Set(ids).size, ids.length);
  assert.strictEqual(r.nextId, Math.max(...ids) + 1);
});

test("dòng có ô gộp dọc (vMerge) nhân được, XML hợp lệ", async () => {
  const m = await model();
  const r = X.fill_rows(m, { table: 3, row: 1, cells: [{ c: 2, col: "v" }], records: [{ v: "x" }, { v: "y" }] }, { mode: "track", date: DATE });
  balanced(r.xml);
  const t = texts(X.parse(r.xml), 3);
  assert.deepStrictEqual(t.map((x) => x[1]), ["", "x", "y", "b"]);
});

test("ô trống trong dòng mẫu: chèn run mới (rPr của dấu đoạn)", async () => {
  const m = await model();
  const r = X.fill_rows(m, { table: 1, row: 1, cells: [{ c: 2, col: "v" }], records: [{ v: "0101" }] }, { mode: "direct" });
  assert.deepStrictEqual(texts(X.parse(r.xml), 1)[0], ["Mã số thuế", "0101"]);
});
