// TX.docx_xml.apply — điền giá trị vào .docx: Track Changes / sửa thẳng, giữ định dạng, giữ byte phần không đụng (spec §8.1; task T023).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const X = TX.docx_xml;

const FX = path.join(__dirname, "fixtures/docx");
const DATE = "2026-12-13T00:00:00Z";

async function model(fx) {
  const z = await globalThis.JSZip.loadAsync(fs.readFileSync(path.join(FX, fx)));
  return X.parse(await z.file("word/document.xml").async("string"));
}
/** Thẻ mở/đóng cân bằng (XML hợp lệ về cấu trúc). */
function balanced(xml) {
  const st = [];
  for (const t of X.tokenize(xml)) {
    if (t.k === "open") st.push(t.name);
    else if (t.k === "close") assert.strictEqual(st.pop(), t.name, `thẻ đóng lệch: ${t.name}`);
  }
  assert.strictEqual(st.length, 0);
}
const at = (p, s) => { const k = p.text.indexOf(s); assert.ok(k >= 0, `không thấy "${s}" trong "${p.text}"`); return k; };
const edit = (m, i, s, text, id = "c1", from = 0) => {
  const k = m.paragraphs[i].text.indexOf(s, from);
  assert.ok(k >= 0);
  return { id, i, start: k, end: k + s.length, text };
};
/** Chỉ các đoạn trong `changed` được đổi; mọi đoạn khác giữ nguyên XML từng byte. */
function othersSame(m, out, changed) {
  const m2 = X.parse(out);
  assert.strictEqual(m2.paragraphs.length, m.paragraphs.length);
  const raw = (mm, p) => mm.tokens.slice(p.open, p.close + 1).map((t) => t.raw).join("");
  for (const p of m.paragraphs) {
    if (changed.includes(p.i)) continue;
    assert.strictEqual(raw(m2, m2.paragraphs[p.i]), raw(m, p), `đoạn ${p.i} bị đổi`);
  }
  return m2;
}

test("track: '(...)' trải nhiều run -> '182', chữ cũ vào w:del, chữ mới w:ins", async () => {
  const m = await model("placeholders.docx");
  const r = X.apply(m, [edit(m, 1, "(...)", "182")], { mode: "track", date: DATE });
  balanced(r.xml);
  const m2 = othersSame(m, r.xml, [1]);
  assert.strictEqual(m2.paragraphs[1].text, "Số: 182/HĐ-TEST");     // bản đã chấp nhận
  assert.match(r.xml, /<w:del w:id="\d+" w:author="ToolExcel" w:date="2026-12-13T00:00:00Z">/);
  assert.match(r.xml, /<w:delText xml:space="preserve">\(<\/w:delText>/);
  assert.match(r.xml, /<w:ins w:id="\d+" w:author="ToolExcel" w:date="2026-12-13T00:00:00Z"><w:r>(<w:rPr>[\s\S]*?<\/w:rPr>)?<w:t xml:space="preserve">182<\/w:t><\/w:r><\/w:ins>/);
  assert.deepStrictEqual(r.placed, [{ id: "c1", i: 1, start: 4, end: 7 }]);
  assert.ok(m2.hasTrackChanges);
});

test("direct: bỏ hẳn chữ cũ, không có w:ins/w:del", async () => {
  const m = await model("placeholders.docx");
  const r = X.apply(m, [edit(m, 1, "(...)", "182")], { mode: "direct" });
  balanced(r.xml);
  const m2 = othersSame(m, r.xml, [1]);
  assert.strictEqual(m2.paragraphs[1].text, "Số: 182/HĐ-TEST");
  assert.doesNotMatch(r.xml, /<w:(ins|del)\b/);
});

test("chèn sau nhãn rỗng, xoá hướng dẫn + chèn, \\n -> w:br, \\t -> w:tab, escape", async () => {
  const m = await model("placeholders.docx");
  const p7 = m.paragraphs[7];
  const g = at(p7, "[ghi tên nhà thầu trúng thầu]");
  const edits = [
    { id: "a", i: 8, start: 8, end: 8, text: " Số 1 Đường A" },                         // insert_after "Địa chỉ:"
    { id: "b", i: 7, start: g, end: g + "[ghi tên nhà thầu trúng thầu]".length, text: "" }, // xoá hướng dẫn
    { id: "c", i: 7, start: p7.text.length, end: p7.text.length, text: " A & B <C>" },
    { id: "d", i: 9, start: m.paragraphs[9].text.length, end: m.paragraphs[9].text.length, text: "0901\n0902\tx" },
  ];
  const r = X.apply(m, edits, { mode: "track", date: DATE });
  balanced(r.xml);
  const m2 = othersSame(m, r.xml, [7, 8, 9]);
  assert.strictEqual(m2.paragraphs[8].text, "Địa chỉ: Số 1 Đường A");
  assert.strictEqual(m2.paragraphs[7].text, "Tên nhà thầu : A & B <C>");
  assert.strictEqual(m2.paragraphs[9].text, m.paragraphs[9].text + "0901\n0902\tx");
  assert.match(r.xml, /A &amp; B &lt;C&gt;/);
  assert.match(r.xml, /0901<\/w:t><w:br\/><w:t xml:space="preserve">0902<\/w:t><w:tab\/>/);
  assert.deepStrictEqual(r.placed.find((x) => x.id === "c"), { id: "c", i: 7, start: g + 1, end: g + 11 });
});

test("nhiều chỗ trong 1 đoạn: offset placed cộng dồn đúng", async () => {
  const m = await model("placeholders.docx");
  const p = m.paragraphs[12];                    // "Giá hợp đồng: …….. VNĐ (Bằng chữ: ……)"
  const e1 = edit(m, 12, "……..", "1.000.000", "x");
  const e2 = edit(m, 12, "……", "Một triệu đồng", "y", e1.end);
  const r = X.apply(m, [e2, e1], { mode: "track", date: DATE });   // thứ tự đầu vào không quan trọng
  const m2 = othersSame(m, r.xml, [12]);
  const t = m2.paragraphs[12].text;
  assert.strictEqual(t, "Giá hợp đồng: 1.000.000 VNĐ (Bằng chữ: Một triệu đồng)");
  for (const pl of r.placed) assert.strictEqual(t.slice(pl.start, pl.end), pl.id === "x" ? "1.000.000" : "Một triệu đồng");
  assert.ok(p.text);
});

test("ô bảng rỗng: chèn run mới trước </w:p>", async () => {
  const m = await model("tables.docx");
  assert.strictEqual(m.paragraphs[2].text, "");
  const r = X.apply(m, [{ id: "e", i: 2, start: 0, end: 0, text: "0101234567" }], { mode: "track", date: DATE });
  balanced(r.xml);
  const m2 = othersSame(m, r.xml, [2]);
  assert.strictEqual(m2.paragraphs[2].text, "0101234567");
  assert.strictEqual(m2.paragraphs[2].cell.r, m.paragraphs[2].cell.r);
});

test("w:id nối tiếp id có sẵn; từ chối chỗ nằm trong sửa đổi chưa chấp nhận", async () => {
  const m = await model("tracked.docx");
  const maxOld = Math.max(...[...m.xml.matchAll(/\sw:id="(\d+)"/g)].map((x) => +x[1]));
  const r = X.apply(m, [edit(m, 0, "(...)", "5")], { mode: "track", date: DATE });
  const ids = [...r.xml.matchAll(/<w:(?:ins|del) w:id="(\d+)" w:author="ToolExcel"/g)].map((x) => +x[1]);
  assert.deepStrictEqual(ids, [maxOld + 1, maxOld + 2]);
  assert.strictEqual(r.nextId, maxOld + 3);
  assert.strictEqual(X.parse(r.xml).paragraphs[0].text, "Giá trị: mới — chỗ điền: 5");
  const insRun = m.paragraphs[0].runs.findIndex((x) => x.parent === "w:ins");
  const k = m.paragraphs[0].chars.findIndex((c) => c.run === insRun);
  assert.throws(() => X.apply(m, [{ id: "z", i: 0, start: k, end: k + 1, text: "x" }], { mode: "track" }), /Track Changes/);
});

test("lỗi: chồng nhau, ngoài đoạn, chạm ký tự đặc biệt", async () => {
  const m = await model("placeholders.docx");
  assert.throws(() => X.apply(m, [{ id: "a", i: 1, start: 4, end: 8, text: "x" }, { id: "b", i: 1, start: 6, end: 9, text: "y" }]), /chồng/);
  assert.throws(() => X.apply(m, [{ id: "a", i: 1, start: 4, end: 99, text: "x" }]), /ngoài/);
  const k = m.paragraphs[16].chars.findIndex((c) => c.nospot);
  assert.throws(() => X.apply(m, [{ id: "a", i: 16, start: k, end: k + 1, text: "x" }]), /đặc biệt/);
});

test("rPr chữ mới: chép run nguồn, tô sáng đúng thứ tự schema, bỏ tô vàng", async () => {
  const m = await model("placeholders.docx");
  const r = X.apply(m, [edit(m, 1, "(...)", "182")], { mode: "direct", highlight: "green" });
  const ins = r.xml.match(/<w:r><w:rPr>((?:(?!<w:r>)[\s\S])*?)<\/w:rPr><w:t xml:space="preserve">182</);
  assert.ok(ins, "run mới phải có rPr");
  const names = X.tokenize(ins[1]).filter((t) => t.k !== "text" && t.k !== "close").map((t) => t.name.replace(/^w:/, ""));
  assert.strictEqual(names.filter((n) => n === "highlight").length, 1);
  assert.match(ins[1], /<w:highlight w:val="green"\/>/);
  const rank = names.map((n) => X.RPR_ORDER.indexOf(n)).filter((k) => k >= 0);
  assert.deepStrictEqual(rank, [...rank].sort((a, b) => a - b), `sai thứ tự rPr: ${names.join(",")}`);
});

test("ghi ra .docx qua TX.docx.save rồi mở lại được", async () => {
  const doc = await TX.docx.open(fs.readFileSync(path.join(FX, "placeholders.docx")), "placeholders.docx");
  const part = doc.parts.find((p) => p.name === "word/document.xml");
  const r = X.apply(part.model, [edit(part.model, 1, "(...)", "182")], { mode: "track", date: DATE });
  const out = await TX.docx.save(doc, { "word/document.xml": r.xml });
  const doc2 = await TX.docx.open(out, "out.docx");
  assert.strictEqual(doc2.parts[0].model.paragraphs[1].text, "Số: 182/HĐ-TEST");
});
