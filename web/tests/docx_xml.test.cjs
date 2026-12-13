// TX.docx_xml — tokenizer giữ nguyên byte + mô hình đoạn/run/offset (spec §4.1, §4.2; task T009).
// Fixture: web/tests/fixtures/docx/*.docx (web/tools/make_test_docx.mjs). Mẫu thật (nếu có): web/golden/local/dien_mau/.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const TX = require("./load.cjs")({ groups: ["core"], verbose: false });
const X = TX.docx_xml;

const FX = path.join(__dirname, "fixtures/docx");
const REAL = path.join(__dirname, "../golden/local/dien_mau/mau.docx");

async function parts(file) {
  const zip = await globalThis.JSZip.loadAsync(fs.readFileSync(file));
  const out = {};
  for (const name of Object.keys(zip.files)) {
    if (/\.(xml|rels)$/.test(name)) out[name] = await zip.file(name).async("string");
  }
  return out;
}
async function model(fx, part = "word/document.xml") {
  const p = await parts(path.join(FX, fx));
  return X.parse(p[part], { outline: X.outline_levels(p["word/styles.xml"] || "") });
}
const para = (m, starts) => {
  const p = m.paragraphs.find((q) => q.text.startsWith(starts));
  assert.ok(p, `không thấy đoạn bắt đầu bằng "${starts}"`);
  return p;
};

test("round-trip: parse -> serialize giống hệt, mọi part của mọi fixture", async () => {
  const files = fs.readdirSync(FX).filter((f) => f.endsWith(".docx"));
  assert.ok(files.length >= 6);
  for (const f of files) {
    for (const [name, xml] of Object.entries(await parts(path.join(FX, f)))) {
      assert.strictEqual(X.serialize(X.parse(xml)), xml, `${f}:${name}`);
    }
  }
});

test("tokenizer: dấu > trong giá trị thuộc tính, comment, CDATA, PI", () => {
  const xml = `<?xml version="1.0"?><!-- a > b --><a x="1>2" y='q'><![CDATA[<z>]]>t&amp;u<b/></a>`;
  const toks = X.tokenize(xml);
  assert.strictEqual(toks.map((t) => t.raw).join(""), xml);
  assert.deepStrictEqual(toks.map((t) => t.k), ["pi", "comment", "open", "cdata", "text", "empty", "close"]);
  assert.deepStrictEqual(X.attrs(toks[2]), { x: "1>2", y: "q" });
  assert.strictEqual(X.decode("A &amp; B &lt;x&gt; &quot;q&quot; &#39; &#x1EA0;"), "A & B <x> \"q\" ' Ạ");
  assert.strictEqual(X.encode("A & B <x>"), "A &amp; B &lt;x&gt;");
  assert.throws(() => X.tokenize("<a><b></a>"), /không cân/);
});

test("văn bản đoạn: run bị cắt, offset -> đúng run", async () => {
  const m = await model("placeholders.docx");
  const p = para(m, "Số: ");
  assert.strictEqual(p.text, "Số: (...)/HĐ-TEST");
  const i = p.text.indexOf("(...)");
  const runsOf = [...Array(5).keys()].map((k) => p.chars[i + k].run);
  assert.deepStrictEqual(runsOf, [1, 2, 2, 2, 3], "'(' run 1, '...' run 2, ')' run 3");
  assert.strictEqual(p.chars[i + 2].off, 1, "ký tự thứ 2 trong w:t của run '...'");
  assert.ok(runsOf.every((r) => p.runs[r].props.hl === "yellow"));
  assert.strictEqual(p.runs[0].props.hl, null);
});

test("tab, xuống dòng, sym, gạch ngang không ngắt, ký tự escape, hyperlink/sdt/fldSimple", async () => {
  const m = await model("placeholders.docx");
  assert.strictEqual(para(m, "Cột 1").text, "Cột 1\tCột 2\nDòng 2");
  const sym = para(m, "Ký tự ");
  assert.strictEqual(sym.text, "Ký tự � và - hết.");
  assert.ok(sym.chars[sym.text.indexOf("�")].nospot, "ký tự sym không cho spot chạm vào");
  assert.strictEqual(para(m, "Liên hệ:").text, "Liên hệ: trang mẫu · (...)");
  assert.strictEqual(para(m, "Trang ").text, "Trang 1 — A & B <x> \"q\"");
  assert.strictEqual(para(m, "Mã số thuế").runs[1].props.u, "single");
  assert.strictEqual(para(m, "Tên nhà thầu").runs[1].props.color, "FF0000");
  assert.ok(m.paragraphs.some((q) => q.text === ""), "đoạn rỗng vẫn có trong danh sách");
});

test("tiêu đề theo style outlineLvl", async () => {
  const m = await model("placeholders.docx");
  assert.strictEqual(para(m, "HỢP ĐỒNG MẪU THỬ").level, 1);
  assert.strictEqual(para(m, "BÊN A").level, 2);
  assert.strictEqual(para(m, "Tên đơn vị").level, 0);
});

test("Track Changes có sẵn + field phức: đọc theo bản đã chấp nhận", async () => {
  const m = await model("tracked.docx");
  assert.strictEqual(m.paragraphs[0].text, "Giá trị: mới — chỗ điền: (...)");
  assert.strictEqual(m.paragraphs[1].text, "Trang 3 hết.");
  assert.strictEqual(m.hasTrackChanges, true);
  assert.strictEqual((await model("placeholders.docx")).hasTrackChanges, false);
});

test("text box: chỉ đọc mc:Choice, đoạn trong khung đánh dấu inTextbox", async () => {
  const m = await model("textbox.docx");
  assert.deepStrictEqual(m.paragraphs.map((q) => [q.text, q.inTextbox]), [
    ["Đoạn trước khung.", false],
    ["Neo khung: ", false],
    ["Trong khung: (...)", true],
    ["Đoạn sau khung: (...)", false],
  ]);
});

test("bảng: toạ độ ô, ô nhiều đoạn, gridSpan, vMerge", async () => {
  const m = await model("tables.docx");
  assert.strictEqual(m.tables.length, 3);
  assert.deepStrictEqual(para(m, "Mã số thuế").cell, { t: 1, r: 1, c: 1 });
  const t1 = m.tables[0];
  assert.deepStrictEqual(t1.rows[0].cells[1].paras.map((i) => m.paragraphs[i].text), [""], "ô trống bên phải nhãn");
  assert.deepStrictEqual(t1.rows[2].cells[1].paras.map((i) => m.paragraphs[i].text), ["Dòng 1", "Dòng 2"]);
  const t2 = m.tables[1];
  assert.strictEqual(t2.rows.length, 3);
  assert.deepStrictEqual(t2.rows[1].cells.map((c) => m.paragraphs[c.paras[0]].text), ["1", "(...)", "(...)", "(...)", "(...)"]);
  assert.strictEqual(t2.rows[2].cells[0].span, 4);
  assert.deepStrictEqual(m.tables[2].rows.map((r) => r.cells[0].vMerge), ["restart", "continue"]);
  const row = t2.rows[1];
  assert.ok(m.tokens[row.open].raw.startsWith("<w:tr") && m.tokens[row.close].raw === "</w:tr>", "giữ chỉ số token của dòng");
});

test("header/footer cùng mô hình", async () => {
  const p = await parts(path.join(FX, "headers.docx"));
  assert.strictEqual(X.parse(p["word/header2.xml"]).paragraphs[0].text, "Trang đầu — Số: (...)/HĐ");
  assert.strictEqual(X.parse(p["word/footer1.xml"]).paragraphs[0].text, "Ngày ký: ……");
});

test("mẫu thật (golden/local, nếu có): round-trip mọi part + đọc được nội dung chính", { skip: !fs.existsSync(REAL) }, async () => {
  const p = await parts(REAL);
  for (const [name, xml] of Object.entries(p)) assert.strictEqual(X.serialize(X.parse(xml)), xml, name);
  const m = X.parse(p["word/document.xml"], { outline: X.outline_levels(p["word/styles.xml"]) });
  assert.ok(m.paragraphs.length > 100, `số đoạn: ${m.paragraphs.length}`);
  assert.ok(m.tables.length >= 1);
  const all = m.paragraphs.map((q) => q.text).join("\n");
  for (const s of ["Thời hạn thanh toán", "Mã số thuế", "Tổng cộng"]) assert.ok(all.includes(s), s);
});

const asParts = (m) => [{ kind: "document", prefix: "", first: 1, model: m }];

test("văn bản gắn nhãn: tiêu đề, tô nền, chữ màu, gạch chân trống, tab/xuống dòng, ký tự nhãn có sẵn", async () => {
  const m = await model("placeholders.docx");
  const tg = X.tagged(asParts(m), { name: "placeholders.docx" });
  const L = Object.fromEntries(tg.lines.map((l) => [l.id, l.text]));
  assert.ok(tg.text.startsWith("DOC placeholders.docx\n[¶1 H1] HỢP ĐỒNG MẪU THỬ\n"));
  assert.strictEqual(L["¶2"], "[¶2] Số: ⟦hl⟧(...)⟦/hl⟧/HĐ-TEST", "3 run tô vàng liền nhau gộp 1 nhãn");
  assert.ok(tg.lines.some((l) => l.text === "[¶8] Tên nhà thầu ⟦red⟧[ghi tên nhà thầu trúng thầu]⟦/red⟧:"));
  assert.ok(tg.lines.some((l) => l.text === "[¶11] Mã số thuế: ⟦u⟧          ⟦/u⟧"));
  assert.ok(tg.lines.some((l) => l.text.endsWith("Cột 1 → Cột 2 ⏎ Dòng 2")));
  assert.ok(!tg.lines.some((l) => l.text === "[¶19] "), "đoạn rỗng không có dòng");
  const fake = { paragraphs: [{ i: 0, text: "a⟦b‖c", chars: [0, 1, 2, 3, 4].map(() => ({ run: 0 })), runs: [{ props: {} }], level: 0, cell: null }], tables: [] };
  const line = X.tagged(asParts(fake)).lines[0].text;
  assert.strictEqual(line, "[¶1] a〚b∥c");
  assert.strictEqual(X.untag("a〚b∥c ⟦hl⟧x⟦/hl⟧ → y ⏎ z"), "a⟦b‖c x\ty\nz");
});

test("văn bản gắn nhãn: bảng 1 hàng 1 dòng, ô trống, ô nhiều đoạn; text box; header", async () => {
  const m = await model("tables.docx");
  const t = X.tagged(asParts(m)).lines.map((l) => l.text);
  assert.ok(t.includes("[T1.r1] [¶2] Mã số thuế ‖ [¶3] ⟦empty⟧"));
  assert.ok(t.includes("[T1.r3] [¶6] Ghi chú ‖ [¶7] Dòng 1 ¦ [¶8] Dòng 2"));
  assert.ok(t.some((l) => l.startsWith("[T2.r2] [¶15] 1 ‖ [¶16] ⟦hl⟧(...)⟦/hl⟧ ‖ [¶17] (...)")));
  const tb = X.tagged(asParts(await model("textbox.docx"))).lines.map((l) => l.text);
  assert.ok(tb.includes("[¶3 TXBX] Trong khung: ⟦hl⟧(...)⟦/hl⟧"));
  const p = await parts(path.join(FX, "headers.docx"));
  const hp = [{ kind: "header", prefix: "h", first: 2, model: X.parse(p["word/header2.xml"]) }];
  assert.strictEqual(X.tagged(hp).lines[0].text, "[HDR ¶h2] Trang đầu — Số: ⟦hl⟧(...)⟦/hl⟧/HĐ");
});

test("chia phần khi văn bản dài: cắt ở tiêu đề, kèm CONTEXT", () => {
  const mk = (n, lvl, len) => ({ id: `¶${n}`, level: lvl, text: `[¶${n}${lvl ? " H" + lvl : ""}] ${"x".repeat(len)}` });
  const tg = { lines: [mk(1, 1, 10), mk(2, 0, 300), mk(3, 0, 300), mk(4, 1, 10), mk(5, 0, 300)] };
  assert.strictEqual(X.chunk(tg, 10000).length, 1);
  const parts2 = X.chunk(tg, 250, "a.docx");
  assert.strictEqual(parts2.length, 2);
  assert.ok(parts2[0].startsWith("DOC a.docx\n[¶1 H1]"));
  assert.ok(parts2[1].startsWith("DOC a.docx\n[¶4 H1]"), "phần bắt đầu bằng tiêu đề thì không cần CONTEXT");
  const flat = { lines: Array.from({ length: 450 }, (_, i) => mk(i + 1, 0, 30)) };
  const c = X.chunk(flat, 1000);
  assert.strictEqual(c.length, 3, "không có tiêu đề: cắt cứng 200 dòng");
});
