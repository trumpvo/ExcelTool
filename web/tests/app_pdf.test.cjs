// Tab PDF — phần xử lý: đọc chữ (PDF.js), chuyển mã TCVN3, nhận ra PDF ảnh scan, tìm có/không dấu.
// PDF thử: web/tests/fixtures/*.pdf (tạo bằng web/tools/make_test_pdfs.py — nội dung tự tạo).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const fx = (n) => fs.readFileSync(path.join(__dirname, "fixtures", n));

test("TCVN3 -> Unicode", () => {
  assert.strictEqual(TX.pdf.tcvn3_to_unicode("Hµm l­îng"), "Hàm lượng");
  assert.strictEqual(TX.pdf.tcvn3_to_unicode("viªn nÐn, hép 30 viªn"), "viên nén, hộp 30 viên");
  assert.strictEqual(TX.pdf.tcvn3_to_unicode("hμm l-îng nh- danh môc, -u tiªn 2020-2021 - x"),
    "hàm lượng như danh mục, ưu tiên 2020-2021 - x", "PDF.js đọc 0xB5 thành μ, 0xAD thành -");
  assert.ok(TX.pdf.looks_tcvn3("b¶ng ph¹m vi cung cÊp hµm l­îng"));
  assert.ok(!TX.pdf.looks_tcvn3("Bảng phạm vi cung cấp hàm lượng"), "Unicode tiếng Việt không bị nhận nhầm");
  assert.ok(!TX.pdf.looks_tcvn3("Größe Übung ändern Ölpreis"), "tiếng Đức (ä ö ü ß) không bị nhận nhầm");
});

test("PDF Unicode: đọc chữ, tìm có dấu / không dấu, chỗ khớp -> vị trí trên trang", async () => {
  const doc = await TX.pdf.open(fx("unicode.pdf"), "unicode.pdf");
  assert.strictEqual(doc.numPages, 6);
  assert.strictEqual(doc.scanned, false);
  assert.strictEqual(doc.tcvn3Fonts, 0);
  const m = TX.pdf.search(doc, "hàm lượng");
  assert.deepStrictEqual(m.map((x) => x.page), [2, 3, 4, 6]);
  assert.strictEqual(m[0].snippet.hit.toLowerCase(), "hàm lượng");
  assert.deepStrictEqual(TX.pdf.search(doc, "ham luong", { noAccent: true }).map((x) => x.page), [2, 3, 4, 6]);
  assert.strictEqual(TX.pdf.search(doc, "ham luong").length, 0, "có dấu thì 'ham luong' không khớp");
  assert.deepStrictEqual(TX.pdf.search(doc, "AMLODIPIN").map((x) => x.page), [2, 3], "không phân biệt hoa/thường");
  const page = doc.pages[m[0].page - 1];
  const rects = TX.pdf.match_rects(page, m[0].start, m[0].end);
  assert.ok(rects.length >= 1 && rects[0].b > rects[0].a, "có đoạn để tô");
  assert.strictEqual(page.text.slice(m[0].start, m[0].end).toLowerCase(), "hàm lượng");
});

test("PDF font TCVN3: tự chuyển mã, tìm bằng chữ Unicode bình thường", async () => {
  const doc = await TX.pdf.open(fx("tcvn3.pdf"), "tcvn3.pdf");
  assert.ok(doc.tcvn3Fonts >= 1, "nhận ra font TCVN3");
  assert.ok(doc.pages[1].text.includes("bảng phạm vi cung cấp"), doc.pages[1].text.slice(0, 80));
  assert.deepStrictEqual(TX.pdf.search(doc, "Hàm lượng").map((x) => x.page), [2, 3, 4, 6]);
  assert.deepStrictEqual(TX.pdf.search(doc, "viên nén").map((x) => x.page), [2, 2]);
  // mã 0xAD (ư) bị PDF.js đọc thành "-": đầu từ / giữa từ / cuối từ đều phải ra "ư"; gạch nối thật giữ nguyên
  assert.ok(doc.pages[2].text.includes("đúng như danh mục"), doc.pages[2].text);
  assert.ok(doc.pages[2].text.includes("lưu hành"));
  assert.ok(doc.pages[4].text.includes("ưu tiên thuốc sản xuất trong nước"), doc.pages[4].text);
  assert.ok(doc.pages[4].text.includes("2020-2021 - giai đoạn 1"), "gạch nối thật không bị đổi");
});

test("PDF ảnh scan: báo không có chữ", async () => {
  const doc = await TX.pdf.open(fx("scan.pdf"), "scan.pdf");
  assert.strictEqual(doc.scanned, true);
  assert.deepStrictEqual(doc.emptyPages, [1, 2, 3, 4, 5, 6]);
  assert.strictEqual(TX.pdf.search(doc, "hàm lượng").length, 0);
});
