// Cổng kiểm định dạng (spec §4.0; task T014): nhận dạng theo byte, đọc chữ .doc, các mục kiểm .docx.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });

const FX = path.join(__dirname, "fixtures/docx");
const fx = (n) => fs.readFileSync(path.join(FX, n));
const REAL = path.join(__dirname, "../golden/local/dien_mau");
const level = (g, id) => (g.items.find((i) => i.id === id) || {}).level;

test("nhận dạng: .doc (CFB) / .docx (zip) / rtf / khác — kể cả đổi đuôi", () => {
  assert.strictEqual(TX.docx.sniff(fx("gate.doc")), "cfb");
  assert.strictEqual(TX.docx.sniff(fx("gate.docx")), "zip");
  assert.strictEqual(TX.docx.sniff(Buffer.from("{\\rtf1")), "rtf");
});

test("đọc chữ .doc: đoạn, ô bảng, bỏ mã field; chữ nén 8 bit; file hỏng", async () => {
  const d = TX.cfb_doc.doc_text(fx("gate.doc"));
  assert.deepStrictEqual(d.paragraphs.filter(Boolean),
    ["HỢP ĐỒNG MẪU THỬ", "Số: (...)/HĐ-TEST", "Mã số thuế", "Địa chỉ:", "(...)", "Trang 1 hết.", "Giá hợp đồng: ……  VNĐ"]);
  assert.strictEqual(d.cells, 6);
  assert.strictEqual(d.encrypted, false);
  const { makeDoc } = await import(pathToFileURL(path.join(__dirname, "../tools/make_test_docx.mjs")).href);
  assert.deepStrictEqual(TX.cfb_doc.doc_text(makeDoc("Café \u0080 ok\r", { compressed: true })).paragraphs, ["Café € ok"],
    "byte 0x80 Windows-1252 = €");
  assert.throws(() => TX.cfb_doc.doc_text(fx("gate.docx")), /không phải Compound File/);
  assert.throws(() => TX.cfb_doc.doc_text(fx("gate.doc").subarray(0, 600)), /hỏng/);
});

test("so chữ: tỉ lệ giống + đoạn chỉ có ở một bên", () => {
  const c = TX.docx.compare_texts(["a b c", "d  e", ""], ["a b c", "d e", "x"]);
  assert.ok(c.ratio > 0.9 && c.ratio < 1);
  assert.deepStrictEqual([c.onlyA, c.onlyB], [[], ["x"]]);
  assert.strictEqual(TX.docx.compare_texts(["a"], ["a"]).ratio, 1);
});

test("gate: .docx Word lưu đúng từ .doc gốc -> mọi mục đạt", async () => {
  const g = await TX.docx.gate(await TX.docx.open(fx("gate.docx")), TX.cfb_doc.doc_text(fx("gate.doc")));
  assert.strictEqual(g.ok, true);
  assert.strictEqual(g.similarity, 1);
  assert.deepStrictEqual(g.items.map((i) => [i.id, i.level]), [
    ["readable", "ok"], ["word_app", "ok"], ["same_text", "ok"], ["tables", "ok"], ["fonts", "ok"], ["compat", "info"]]);
  assert.match(g.items.find((i) => i.id === "compat").msg, /11 \(giữ bố cục Word 2003\)/);
  assert.deepStrictEqual(g.items.find((i) => i.id === "fonts").detail.fonts, ["Times New Roman"]);
});

test("gate: file khác mẫu -> Lỗi; file do app khác lưu -> Cảnh báo; mất bảng -> Cảnh báo", async () => {
  const other = await TX.docx.gate(await TX.docx.open(fx("gate.docx")), TX.cfb_doc.doc_text(fx("gate_other.doc")));
  assert.strictEqual(other.ok, false);
  assert.strictEqual(level(other, "same_text"), "error");
  assert.ok(other.items.find((i) => i.id === "same_text").detail.only_doc.includes("BIÊN BẢN GIAO NHẬN"));
  const pages = await TX.docx.gate(await TX.docx.open(fx("not_word.docx")), TX.cfb_doc.doc_text(fx("gate.doc")));
  assert.strictEqual(level(pages, "word_app"), "warn");
  assert.match(pages.items.find((i) => i.id === "word_app").msg, /do Pages tạo/);
  assert.strictEqual(level(pages, "fonts"), "warn");
  assert.strictEqual(level(pages, "tables"), "warn");
  const noDoc = await TX.docx.gate(await TX.docx.open(fx("tracked.docx")));
  assert.strictEqual(level(noDoc, "same_text"), undefined, "không có .doc gốc thì không so");
  assert.strictEqual(level(noDoc, "tracked"), "warn");
});

test("mẫu thật (golden/local, nếu có): .docx Word lưu từ .doc -> đạt; bản Pages -> cảnh báo", { skip: !fs.existsSync(path.join(REAL, "mau.doc")) }, async () => {
  const docText = TX.cfb_doc.doc_text(fs.readFileSync(path.join(REAL, "mau.doc")));
  const g = await TX.docx.gate(await TX.docx.open(fs.readFileSync(path.join(REAL, "mau.docx"))), docText);
  assert.strictEqual(g.ok, true);
  assert.ok(g.similarity >= 0.99, String(g.similarity));
  assert.strictEqual(level(g, "word_app"), "ok");
  const p = await TX.docx.gate(await TX.docx.open(fs.readFileSync(path.join(REAL, "mau_pages.docx"))), docText);
  assert.strictEqual(level(p, "word_app"), "warn");
});
