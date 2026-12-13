// TX.fill_check — checklist trước khi xuất: mỗi mục §9 (trừ semantic) có case đạt và case sai (task T025).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const C = TX.fill_check;

const FX = path.join(__dirname, "fixtures/docx/placeholders.docx");
const f = (name, label, type, source, extra = {}) => Object.assign({ name, label, type, source, required: true }, extra);
const FIELDSET = {
  id: "t", name: "Thử", schema: 1, profiles: [], rules: [],
  fields: [
    f("so_qd", "Số QĐ", "text", "pdf"),
    f("ma_hieu", "Mã hiệu", "text", "pdf", { pattern: "^[A-Z]{3}\\.\\d{2}\\.\\d{2}$" }),
    f("goi", "Số gói", "number", "pdf", { required: false }),
    f("ten", "Tên nhà thầu", "text", "user"),
    f("mst", "MST", "mst", "saved"),
    f("gia", "Giá HĐ", "money", "user"),
    f("ngay_ky", "Ngày ký", "date", "user", { required: false }),
    f("hieu_luc", "Ngày hiệu lực", "date", "user", { required: false }),
  ],
  checks: { date_order: ["ngay_ky", "hieu_luc"], package: { no: "goi", code: "ma_hieu" } },
};
const MST = (() => { for (let d = 0; d < 10; d++) { const v = `010123456${d}`; if (TX.fill_fields.mst_checksum_ok(v)) return v; } return null; })();
const v = (value, origin = "user", extra = {}) => Object.assign({ value, origin, status: "confirmed" }, extra);

/** Phiên mẫu đạt mọi mục: spot quét được bỏ hết, chỉ nhận các chỗ đã gán trường. */
async function setup(mod = () => {}, opts = {}) {
  const doc = await TX.docx.open(fs.readFileSync(FX), "placeholders.docx");
  const S = TX.fill.newSession("t");
  S.values = {
    so_qd: v("183", "ai_pdf", { pdf: "qd.pdf" }), ma_hieu: v("ABC.25.01", "ai_pdf", { pdf: "qd.pdf" }),
    ten: v("CÔNG TY B"), mst: v(MST, "saved"), gia: v("1500000"),
  };
  const sc = TX.fill_spots.scan(doc.parts).spots.map((s) => Object.assign(s, { status: "rejected" }));
  const take = (id, field, part = "full") => Object.assign(sc.find((s) => s.id === id), { status: "accepted", field, part });
  take("c1", "so_qd"); take("c5", null); take("c6", "ten"); take("c9", "mst"); take("c13", "gia"); take("c14", "gia", "words");
  const p6 = doc.parts[0].model.paragraphs[5].text;
  const user = (id, quote, field) => ({ id, part_file: "word/document.xml", para: "¶6", start: p6.indexOf(quote), end: p6.indexOf(quote) + quote.length,
    quote, field, part: "full", action: "replace", kind: "inline", origin: "user", status: "accepted", reasons: [] });
  S.spots = [...sc, user("u1", "153", "so_qd"), user("u2", "XYZ.23.05", "ma_hieu")];
  mod(S, doc);
  const vals = TX.fill_fields.resolve(FIELDSET, S.values, {});
  const ed = C.edits(doc.parts, S.spots, FIELDSET, vals);
  const after = {}, placed = [];
  for (const [name, list] of Object.entries(ed.byPart)) {
    const part = doc.parts.find((p) => p.name === name);
    const r = TX.docx_xml.apply(part.model, list, { mode: opts.mode || "track", date: "2026-12-13T00:00:00Z", highlight: "green" });
    after[name] = r.xml;
    for (const x of r.placed) placed.push(Object.assign({ part_file: name }, x));
  }
  const ctx = { fieldset: FIELDSET, session: S, parts: doc.parts, after, placed, changed_entries: Object.keys(after), today: "13/12/2026" };
  if (opts.ctx) opts.ctx(ctx, doc);
  const list = C.run(ctx);
  const get = (id) => list.find((c) => c.id === id);
  return { list, get, ctx, after, doc };
}
const lvl = (r) => Object.fromEntries(r.list.map((c) => [c.id, c.level]));

test("phiên chuẩn: mọi mục đạt, cả Track và Thẳng; chữ ghi đúng chỗ", async () => {
  for (const mode of ["track", "direct"]) {
    const r = await setup(() => {}, { mode });
    assert.deepStrictEqual(r.list.filter((c) => c.level !== "ok").map((c) => [c.id, c.items.map((x) => x.msg)]), [], mode);
    assert.deepStrictEqual(r.list.map((c) => c.id), C.ORDER);
    const t = TX.docx_xml.parse(r.after["word/document.xml"]).paragraphs.map((p) => p.text);
    assert.strictEqual(t[1], "Số: 183/HĐ-TEST");
    assert.strictEqual(t[7], "Tên nhà thầu : CÔNG TY B");
    assert.strictEqual(t[12], "Giá hợp đồng: 1.500.000 VNĐ (Bằng chữ: Một triệu năm trăm nghìn đồng)");
    assert.strictEqual(t[5], "Căn cứ Quyết định số 183/QĐ-ABC ngày 30/9/2026 (Mã hiệu: ABC.25.01);");
    assert.deepStrictEqual(C.summary(r.list), { errors: 0, warns: 0, blocked: false });
  }
});

test("complete: spot chưa gán trường / thiếu giá trị / trường bắt buộc trống -> Lỗi", async () => {
  const r = await setup((S) => {
    S.spots.find((s) => s.id === "c8").status = "accepted";       // chưa gán trường
    delete S.values.ten;                                           // c6 thiếu giá trị + required
  });
  assert.strictEqual(r.get("complete").level, "error");
  const msgs = r.get("complete").items.map((x) => x.msg).join("\n");
  assert.match(msgs, /c8 chưa gán trường/);
  assert.match(msgs, /c6: trường "Tên nhà thầu" chưa có giá trị/);
  assert.match(msgs, /Thiếu giá trị bắt buộc: Tên nhà thầu/);
  assert.strictEqual(r.get("complete").block, false);
});

test("leftover: chữ giữ chỗ / tô vàng còn sót -> Cảnh báo; spot đã bỏ không tính", async () => {
  const r = await setup((S) => { S.spots.find((s) => s.id === "c2").status = "pending"; S.spots.find((s) => s.id === "c4").status = "pending"; });
  assert.strictEqual(r.get("leftover").level, "warn");
  const msgs = r.get("leftover").items.map((x) => x.msg).join("\n");
  assert.match(msgs, /Còn "……" ở ¶3/);
  assert.match(msgs, /tô vàng "\(địa điểm ký\)" ở ¶3/);
  assert.strictEqual(r.get("leftover").items.length, 2);
});

test("format: MST sai -> Lỗi; MST sai số kiểm -> Cảnh báo", async () => {
  let r = await setup((S) => { S.values.mst.value = "12345"; });
  assert.strictEqual(r.get("format").level, "error");
  const bad = MST.slice(0, 9) + ((+MST[9] + 1) % 10);
  r = await setup((S) => { S.values.mst.value = bad; });
  assert.strictEqual(r.get("format").level, "warn");
});

test("consistent: thứ tự ngày, chữ ghi ra khác giá trị -> Lỗi", async () => {
  let r = await setup((S) => { S.values.ngay_ky = v("20/12/2026"); S.values.hieu_luc = v("15/12/2026"); });
  assert.strictEqual(r.get("consistent").level, "error");
  assert.match(r.get("consistent").items[0].msg, /Ngày ký \(20\/12\/2026\) sau Ngày hiệu lực/);
  r = await setup((S) => { S.values.ngay_ky = v("10/12/2026"); S.values.hieu_luc = v("15/12/2026"); });
  assert.strictEqual(r.get("consistent").level, "ok");
  r = await setup(() => {}, { ctx: (ctx) => { ctx.placed.find((x) => x.id === "c1").start += 1; } });
  assert.strictEqual(r.get("consistent").level, "error");
  assert.match(r.get("consistent").items.map((x) => x.msg).join("\n"), /Chỗ c1: trong file là/);
});

test("untouched: đổi đoạn khác / entry zip khác -> Lỗi chặn xuất", async () => {
  const r = await setup(() => {}, { ctx: (ctx) => {
    ctx.after["word/document.xml"] = ctx.after["word/document.xml"].replace("BÊN A (Bên mua)", "BÊN X (Bên mua)");
    ctx.changed_entries.push("word/styles.xml");
  } });
  const u = r.get("untouched");
  assert.strictEqual(u.level, "error");
  assert.strictEqual(u.block, true);
  assert.match(u.items.map((x) => x.msg).join("\n"), /word\/styles\.xml[\s\S]*¶4 bị đổi ngoài chỗ điền/);
  assert.strictEqual(C.summary(r.list).blocked, true);
});

test("xml: part đã sửa không đọc lại được -> Lỗi chặn xuất", async () => {
  const r = await setup(() => {}, { ctx: (ctx) => { ctx.after["word/document.xml"] = ctx.after["word/document.xml"].replace("</w:body>", ""); } });
  assert.strictEqual(r.get("xml").level, "error");
  assert.strictEqual(r.get("xml").block, true);
});

test("stale: giá trị cũ còn chỗ khác; mã hiệu cũ cùng mẫu -> Cảnh báo", async () => {
  let r = await setup((S) => { S.spots = S.spots.filter((s) => s.id !== "u2"); });   // không thay XYZ.23.05
  assert.strictEqual(r.get("stale").level, "warn");
  assert.match(r.get("stale").items[0].msg, /thấy "XYZ\.23\.05" ở ¶6/);
  r = await setup((S, doc) => {                    // thay "2026" ở ¶3 -> "2026" ở ¶6, ¶12 thành nghi giá trị cũ
    const t = doc.parts[0].model.paragraphs[2].text, k = t.indexOf("2026");
    S.values.ngay_ky = v("10/12/2027");
    S.spots.push({ id: "u3", part_file: "word/document.xml", para: "¶3", start: k, end: k + 4, quote: "2026", field: "ngay_ky", part: "y",
      action: "replace", kind: "inline", origin: "user", status: "accepted", reasons: [] });
  });
  const msgs = r.get("stale").items.map((x) => x.msg).join("\n");
  assert.match(msgs, /"2026" \(giá trị cũ ở u3\) vẫn còn ở ¶6/);
  assert.match(msgs, /¶12/);
});

test("cross_pdf / same_package: cùng trường đọc từ 2 PDF lệch -> Lỗi", async () => {
  let r = await setup((S) => { S.values.so_qd.reads = [{ pdf: "qd.pdf", value: "183" }, { pdf: "tct.pdf", value: "183" }]; });
  assert.strictEqual(r.get("cross_pdf").level, "ok");
  r = await setup((S) => { S.values.so_qd.reads = [{ pdf: "qd.pdf", value: "183" }, { pdf: "tct.pdf", value: "138" }]; });
  assert.strictEqual(r.get("cross_pdf").level, "error");
  assert.match(r.get("cross_pdf").items[0].msg, /qd\.pdf: 183; tct\.pdf: 138/);
  r = await setup((S) => { S.values.goi = v("1", "ai_pdf", { pdf: "qd.pdf", reads: [{ pdf: "qd.pdf", value: "1" }, { pdf: "ttk.pdf", value: "2" }] }); });
  assert.strictEqual(r.get("same_package").level, "error");
  assert.strictEqual(r.get("cross_pdf").level, "ok");
});

test("same_package: mẫu Word ghi gói khác PDF -> Lỗi", async () => {
  const r = await setup((S) => { S.values.goi = v("2", "ai_pdf", { pdf: "qd.pdf" }); }, { ctx: (ctx) => {
    ctx.after["word/document.xml"] = ctx.after["word/document.xml"].replace("BÊN B (Bên bán)", "BÊN B (Gói thầu số 1)");
  } });
  assert.strictEqual(r.get("same_package").level, "error");
  assert.match(r.get("same_package").items.map((x) => x.msg).join("\n"), /Gói thầu số 1/);
});

test("trace: giá trị không rõ nguồn / PDF không ghi tên -> Cảnh báo", async () => {
  const r = await setup((S) => { delete S.values.ten.origin; delete S.values.so_qd.pdf; });
  assert.strictEqual(r.get("trace").level, "warn");
  assert.strictEqual(r.get("trace").items.length, 2);
});

test("resolve: derived tính theo phụ thuộc; user ghi đè derived", () => {
  const fsx = { fields: [f("a", "A", "text", "user"), f("c", "C", "text", "derived", { derive: 'concat(b, "!")' }),
    f("b", "B", "text", "derived", { derive: 'concat(a, "-", a)' })] };
  assert.deepStrictEqual(TX.fill_fields.resolve(fsx, { a: v("x") }), { a: "x", b: "x-x", c: "x-x!" });
  assert.deepStrictEqual(TX.fill_fields.resolve(fsx, { a: v("x"), b: v("y") }), { a: "x", b: "y", c: "y!" });
  assert.deepStrictEqual(TX.fill_fields.resolve(fsx, {}), {});
});
