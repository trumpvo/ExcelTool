// TX.docx — mở/ghi .docx: nhận dạng theo byte, part header/footer, mã đoạn ¶/¶h/¶f, ghi lại giữ entry (task T011).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });

const FX = path.join(__dirname, "fixtures/docx");
const fx = (n) => fs.readFileSync(path.join(FX, n));
const REAL = path.join(__dirname, "../golden/local/dien_mau");

async function entries(u8) {
  const z = await globalThis.JSZip.loadAsync(u8);
  const out = {};
  for (const n of Object.keys(z.files)) out[n] = await z.file(n).async("uint8array");
  return { names: Object.keys(z.files), data: out };
}

test("nhận dạng theo byte, không theo đuôi", () => {
  assert.strictEqual(TX.docx.sniff(fx("placeholders.docx")), "zip");
  assert.strictEqual(TX.docx.sniff(Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0])), "cfb");
  assert.strictEqual(TX.docx.sniff(Buffer.from("{\\rtf1\\ansi")), "rtf");
  assert.strictEqual(TX.docx.sniff(Buffer.from("hello")), "unknown");
});

test("mở: part document + header/footer, mã đoạn liên tục, Application, sha256", async () => {
  const doc = await TX.docx.open(fx("headers.docx"), "headers.docx");
  assert.deepStrictEqual(doc.parts.map((p) => [p.name, p.kind]), [
    ["word/document.xml", "document"],
    ["word/header1.xml", "header"], ["word/header2.xml", "header"], ["word/header3.xml", "header"],
    ["word/footer1.xml", "footer"],
  ]);
  assert.strictEqual(TX.docx.paraId(doc, "word/header2.xml", 0), "¶h2");
  assert.strictEqual(TX.docx.paraId(doc, doc.parts[4], 0), "¶f1");
  const f = TX.docx.findPara(doc, "¶h3");
  assert.strictEqual(f.part.name, "word/header3.xml");
  assert.strictEqual(f.para.text, "Trang chẵn — Số: (...)/HĐ");
  assert.strictEqual(TX.docx.findPara(doc, "¶h9"), null);
  assert.strictEqual(TX.docx.findPara(doc, "¶1").para.text, "Thân văn bản có header và footer.");
  assert.strictEqual(doc.application, "Microsoft Office Word");
  assert.strictEqual(doc.macro, false);
  assert.match(doc.sha256, /^[0-9a-f]{64}$/);
  assert.strictEqual((await TX.docx.open(fx("not_word.docx"))).application, "Pages");
});

test("file hỏng / .doc / không phải Word -> lỗi tiếng Việt", async () => {
  await assert.rejects(TX.docx.open(Buffer.from("PK\u0003\u0004garbage")), /Không đọc được file Word/);
  await assert.rejects(TX.docx.open(Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0, 0])), /97-2003/);
  await assert.rejects(TX.docx.open(Buffer.from("hello")), /Không đọc được file Word/);
});

test("ghi lại: không sửa -> mọi entry giống hệt, cùng thứ tự; sửa 1 part -> part khác giữ nguyên", async () => {
  for (const name of fs.readdirSync(FX).filter((f) => f.endsWith(".docx"))) {
    const src = fx(name);
    const doc = await TX.docx.open(src, name);
    const a = await entries(src), b = await entries(await TX.docx.save(doc));
    assert.deepStrictEqual(b.names, a.names, name);
    for (const n of a.names) assert.ok(Buffer.compare(a.data[n], b.data[n]) === 0, `${name}:${n}`);
  }
  const doc = await TX.docx.open(fx("placeholders.docx"));
  const xml = doc.parts[0].xml.replace("HĐ-TEST", "HĐ-ĐÃ-SỬA");
  const out = await TX.docx.save(doc, { "word/document.xml": xml });
  const a = await entries(fx("placeholders.docx")), b = await entries(out);
  assert.deepStrictEqual(b.names, a.names);
  for (const n of a.names) {
    if (n === "word/document.xml") assert.strictEqual(Buffer.from(b.data[n]).toString("utf8"), xml);
    else assert.ok(Buffer.compare(a.data[n], b.data[n]) === 0, n);
  }
  const again = await TX.docx.save(doc);
  assert.ok(Buffer.compare((await entries(again)).data["word/document.xml"], a.data["word/document.xml"]) === 0,
    "lần xuất sau không mang thay đổi của lần trước");
  await assert.rejects(TX.docx.save(doc, { "word/khong-co.xml": "<a/>" }), /Không có part/);
});

test("mẫu thật (golden/local, nếu có): mở được, ghi lại giữ nguyên mọi entry", { skip: !fs.existsSync(path.join(REAL, "mau.docx")) }, async () => {
  const src = fs.readFileSync(path.join(REAL, "mau.docx"));
  const doc = await TX.docx.open(src, "mau.docx");
  assert.ok(doc.paraCount > 100);
  assert.match(doc.application, /Microsoft/);
  const a = await entries(src), b = await entries(await TX.docx.save(doc));
  assert.deepStrictEqual(b.names, a.names);
  for (const n of a.names) assert.ok(Buffer.compare(a.data[n], b.data[n]) === 0, n);
  await assert.rejects(TX.docx.open(fs.readFileSync(path.join(REAL, "mau.doc"))), /97-2003/);
});
