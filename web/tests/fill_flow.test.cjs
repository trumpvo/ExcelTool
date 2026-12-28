// Luồng Điền mẫu trọn vẹn, AI tắt: S0 -> S6 trên fixture; log ghi -> nạp lại -> cùng trạng thái; không có request mạng (task T032).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const F = TX.fill;

const FX = path.join(__dirname, "fixtures/docx/placeholders.docx");
const f = (name, label, type, source, extra = {}) => Object.assign({ name, label, type, source, required: true }, extra);
const FIELDSET = {
  id: "flow", name: "Luồng thử", schema: 1, rules: [],
  fields: [
    f("so_qd", "Số QĐ", "text", "pdf"),
    f("ten", "Tên nhà thầu", "text", "saved"),
    f("mst", "MST", "mst", "saved", { required: false }),
    f("gia", "Giá HĐ", "money", "derived", { derive: "sum(ds.thanh_tien)" }),
    f("ghi_chu", "Ghi chú", "text", "user", { required: false }),
    f("ds", "Danh sách", "list", "excel", { columns: [{ name: "thanh_tien", label: "Thành tiền", type: "money", source: "excel" }] }),
  ],
  profiles: [{ id: "qd", label: "QĐ", region: { y0: 0, y1: 0.5 }, keys: { so_qd: "s" }, required: ["so_qd"] }],
};

test("bộ trường thử hợp lệ", () => assert.deepStrictEqual(TX.fill_fields.validate_fieldset(FIELDSET), []));

test("S0 -> S6: nhập tay, duyệt, điền, checklist, xuất; log nạp lại đúng trạng thái; không gọi mạng", async (t) => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (...a) => { calls.push(a); throw new Error("không được gọi mạng"); };
  t.after(() => { globalThis.fetch = realFetch; });

  await TX.store.open({ prefer: "memory" });
  await F.setSavedValues({ ten: "CÔNG TY TNHH B", mst: "" });
  await F.saveSettings({ mode: "track", keep_highlight: true });
  const doc = await TX.docx.open(fs.readFileSync(FX), "placeholders.docx");
  const scan = TX.fill_spots.scan(doc.parts);

  // S0: xác nhận mẫu
  const s = F.newSession(FIELDSET.id);
  s.template = { name: doc.name, sha256: doc.sha256, size: doc.size, confirmed: true };
  F.advance(s, FIELDSET);

  // S1: dữ liệu
  assert.strictEqual(F.prefill(s, FIELDSET), 1);
  assert.strictEqual(s.values.ten.status, "confirmed", "giá trị từ Cấu hình không cần xác nhận");
  assert.deepStrictEqual(F.can_advance(s, FIELDSET).pending.sort(), ["ds", "so_qd"]);
  assert.deepStrictEqual(F.setValue(s, FIELDSET, "so_qd", "18x3", {}).ok, true);     // text: nhận mọi chữ
  assert.strictEqual(F.setValue(s, FIELDSET, "gia", "1.500.000đ").ok, true);          // derived: user ghi đè
  assert.strictEqual(F.setValue(s, FIELDSET, "so_qd", "183", { pdf: "qd.pdf" }).ok, true);
  assert.strictEqual(F.confirmValues(s), 0, "không còn giá trị chờ (Bên B đã tự xác nhận)");
  F.skipList(s, "ds");
  assert.ok(F.can_advance(s, FIELDSET).ok, F.can_advance(s, FIELDSET).why);
  assert.strictEqual(F.values(s, FIELDSET).gia, "1500000");
  F.advance(s, FIELDSET);

  // S2: chỗ điền
  assert.ok(F.startSpots(s, scan));
  assert.ok(!F.startSpots(s, scan), "vào lại bước 3 không quét đè");
  F.setSpot(s, FIELDSET, "c1", { field: "so_qd" });
  F.setSpot(s, FIELDSET, "c5", { status: "accepted" });                                // xoá chữ hướng dẫn
  F.setSpot(s, FIELDSET, "c6", { field: "ten" });
  F.setSpot(s, FIELDSET, "c13", { field: "gia" });
  F.setSpot(s, FIELDSET, "c14", { field: "gia", part: "words" });
  assert.throws(() => F.addSpot(s, doc, { para: "¶2", start: 4, end: 6, action: "replace" }), /trùng chỗ điền c1/);
  const p6 = doc.parts[0].model.paragraphs[5].text;
  const u = F.addSpot(s, doc, { para: "¶6", start: p6.indexOf("153"), end: p6.indexOf("153") + 3, action: "replace", field: "so_qd" });
  assert.strictEqual(u.id, "u1");
  assert.match(F.can_advance(s, FIELDSET).why, /chưa duyệt/);
  assert.ok(F.rejectPending(s) > 0);
  assert.ok(F.can_advance(s, FIELDSET).ok);
  F.advance(s, FIELDSET);

  // S3: duyệt bản điền
  const built = F.build(s, FIELDSET, doc);
  assert.deepStrictEqual(built.missing, []);
  const text = built.models["word/document.xml"].paragraphs.map((p) => p.text);
  assert.strictEqual(text[1], "Số: 183/HĐ-TEST");
  assert.strictEqual(text[7], "Tên nhà thầu : CÔNG TY TNHH B");
  assert.strictEqual(text[12], "Giá hợp đồng: 1.500.000 VNĐ (Bằng chữ: Một triệu năm trăm nghìn đồng)");
  assert.match(F.can_advance(s, FIELDSET).why, /chưa đánh dấu "Đúng"/);
  for (const sp of s.spots) if (sp.status === "accepted") sp.reviewed = true;
  F.advance(s, FIELDSET);

  // S4: checklist + xuất
  assert.match(F.can_advance(s, FIELDSET).why, /Chưa chạy checklist/);
  const r = await F.check(s, FIELDSET, doc, { date: "2026-12-13T00:00:00Z" });
  assert.deepStrictEqual(r.list.filter((c) => c.level === "error").map((c) => [c.id, c.items.map((x) => x.msg)]), []);
  assert.ok(F.can_advance(s, FIELDSET).ok);
  const out = await TX.docx.open(r.bytes, "out.docx");
  assert.ok(out.parts[0].model.hasTrackChanges);
  assert.strictEqual(out.parts[0].model.paragraphs[1].text, "Số: 183/HĐ-TEST");
  const name = F.outName(doc.name, "docx", new Date(2026, 11, 13, 9, 30, 5));
  assert.strictEqual(name, "placeholders_dienmau_20261213_093005.docx");
  F.markExported(s, FIELDSET, { name, sha256: out.sha256, mode: "track" });
  assert.strictEqual(s.state, "S6");

  // log -> nạp lại
  const log = JSON.parse(JSON.stringify(await F.makeLog(s, FIELDSET, doc, r.built)));
  assert.strictEqual(log.schema, "toolexcel.fill-log/1");
  assert.strictEqual(log.spots.find((x) => x.id === "c1").value_written, "183");
  assert.ok(!JSON.stringify(log).match(/api[_-]?key/i));
  const back = F.loadLog(log, doc);
  for (const k of ["state", "values", "spots", "lists", "checklist", "output", "pdfs"]) {
    assert.deepStrictEqual(back.session[k], JSON.parse(JSON.stringify(s[k])), k);
  }
  assert.strictEqual(back.fieldset.id, "flow");
  assert.throws(() => F.loadLog(log, Object.assign({}, doc, { sha256: "khac" })), /không khớp/);
  assert.throws(() => F.loadLog({ schema: "x" }, doc), /không phải file log/);

  // báo cáo mapping Excel (§8.2): 1 sheet, đủ cột, giá trị đã ghi, trích đoạn có [chỗ]
  const xb = await F.report(s, FIELDSET, doc, r.built);
  const wb = new globalThis.ExcelJS.Workbook();
  await wb.xlsx.load(xb);
  assert.strictEqual(wb.worksheets.length, 1);
  const ws = wb.worksheets[0];
  assert.deepStrictEqual(ws.getRow(1).values.slice(1), F.REPORT_COLS);
  const c1 = ws.getRows(2, ws.rowCount - 1).map((row) => row.values.slice(1)).find((v) => String(v[0]).startsWith("c1 "));
  assert.ok(c1, "có dòng c1");
  assert.strictEqual(c1[3], "183");
  assert.match(c1[1], /Số: \[/);
  assert.match(c1[6], /^nhận, đã duyệt bản điền/);
  assert.strictEqual(ws.rowCount - 1, s.spots.length);

  // dựng lại từ phiên đã nạp ra đúng file như trước
  const again = F.build(back.session, back.fieldset, doc, { date: "2026-12-13T00:00:00Z" });
  assert.strictEqual(again.after["word/document.xml"], r.built.after["word/document.xml"]);

  assert.strictEqual(calls.length, 0, "không có request mạng");
});

test("checklist lỗi chặn xuất (untouched/xml) không bỏ qua được bằng 'Vẫn xuất'", () => {
  const s = F.newSession("x");
  s.state = "S4";
  s.checklist = [{ id: "complete", level: "error", block: false }];
  assert.match(F.can_advance(s, FIELDSET).why, /còn 1 lỗi/);
  s.force_export = true;
  assert.ok(F.can_advance(s, FIELDSET).ok);
  s.checklist.push({ id: "xml", label: "File Word hợp lệ", level: "error", block: true });
  assert.match(F.can_advance(s, FIELDSET).why, /chặn xuất: File Word hợp lệ/);
});

test("Cấu hình: Bên B, tuỳ chọn, bộ trường user — vào file sao lưu", async () => {
  await TX.app.init({ storage: "memory", force: true });
  await F.setSavedValues({ ten: " A ", mst: "" });
  assert.deepStrictEqual(F.savedValues(), { ten: "A" });
  assert.strictEqual(F.settings().mode, "track");
  await assert.rejects(F.saveSettings({ mode: "x" }), /không hợp lệ/);
  await assert.rejects(F.saveFieldset({ id: "bad", fields: [{ name: "A B" }] }), /không hợp lệ/);
  await F.saveFieldset(FIELDSET);
  assert.ok(F.isCustom("flow") && !F.isPreset("flow"));
  assert.strictEqual(F.fieldset("flow").name, "Luồng thử");
  const bk = TX.app._backupObject();
  assert.deepStrictEqual(bk.data.fill.saved.values, { ten: "A" });
  assert.strictEqual(bk.data.fill.fieldsets.fieldsets[0].id, "flow");
  await F.deleteFieldset("flow");
  assert.strictEqual(F.fieldset("flow"), null);
});

test("bảng lặp: Excel -> duyệt danh sách -> ghép ô -> nhân dòng + tổng; checklist sạch (Track và Thẳng)", async () => {
  await TX.store.open({ prefer: "memory" });
  const I = (n) => ({ k: "i", s: String(n) });
  const FS2 = { id: "bang", name: "Bảng thử", schema: 1, rules: [], profiles: [],
    fields: [
      f("tong", "Tổng tiền", "money", "derived", { derive: "sum(ds.tt)" }),
      f("ds", "Danh sách hàng", "list", "excel", { columns: [
        { name: "ten", label: "Tên hàng", type: "text", source: "excel", required: true },
        { name: "sl", label: "Số lượng", type: "number", source: "excel", required: true },
        { name: "dg", label: "Đơn giá", type: "money", source: "excel", required: true },
        { name: "tt", label: "Thành tiền", type: "money", source: "excel", required: true, product_of: ["sl", "dg"] },
        { name: "kcb", label: "Mã KCB", type: "text", source: "excel", required: false, fill: false },
      ], excel: { filters: [{ col: "kcb", op: "=", value: "{{ma}}" }] } }),
      f("ma", "Mã KCB lọc", "text", "user", { fill: false }),
    ] };
  assert.deepStrictEqual(TX.fill_fields.validate_fieldset(FS2), []);
  const grid = [["Tên hàng", "Số lượng", "Đơn giá", "Thành tiền", "Mã KCB"],
    ["Hàng A", I(2), I(1000), I(2000), "1"], ["Hàng B", I(3), I(500), I(1500), "2"], ["Hàng C", I(1), I(7000), I(7000), "1"],
    ["Tổng", null, null, I(10500), null]];
  const doc = await TX.docx.open(fs.readFileSync(path.join(__dirname, "fixtures/docx/tables.docx")), "tables.docx");
  for (const mode of ["track", "direct"]) {
    const s = F.newSession("bang");
    s.template = { name: doc.name, sha256: doc.sha256, confirmed: true };
    F.advance(s, FS2);
    assert.match(F.loadList(s, FS2, "ds", { name: "x.xlsx", sha256: "h" }, { grid, merges: [] }, {}).error, /cần giá trị "Mã KCB lọc"/);
    F.setValue(s, FS2, "ma", "1");
    const r = F.loadList(s, FS2, "ds", { name: "x.xlsx", sha256: "h" }, { grid, merges: [] }, {});
    assert.deepStrictEqual(r.cfg.map, { ten: "A", sl: "B", dg: "C", tt: "D", kcb: "E" });
    assert.deepStrictEqual(r.rows.map((x) => x.values.ten), ["Hàng A", "Hàng C"]);
    assert.match(F.can_advance(s, FS2).why, /chưa duyệt/);
    F.approveList(s, "ds");
    assert.strictEqual(F.values(s, FS2).tong, "9000");
    F.advance(s, FS2);
    F.startSpots(s, TX.fill_spots.scan(doc.parts), FS2, doc);
    const row = s.spots.find((x) => x.kind === "row");
    assert.deepStrictEqual(row.cells.map((c) => c.col), ["#stt", "ten", "sl", "dg", "tt"]);
    F.setSpot(s, FS2, row.id, { status: "accepted" });
    assert.ok(s.spots.filter((x) => x.note && /dòng mẫu bảng lặp/.test(x.note)).length >= 4, "chỗ (...) trong dòng mẫu tự bỏ");
    const totalSpot = s.spots.find((x) => x.kind !== "row" && x.quote === "……");
    assert.strictEqual(totalSpot.field, "tong", "ô tổng cộng tự gợi ý trường sum(ds.…)");
    F.setSpot(s, FS2, totalSpot.id, { field: "tong" });
    F.rejectPending(s);
    assert.ok(F.can_advance(s, FS2).ok, F.can_advance(s, FS2).why);
    F.advance(s, FS2);
    for (const x of s.spots) if (x.status === "accepted") x.reviewed = true;
    F.advance(s, FS2);
    const c = await F.check(s, FS2, doc, { mode, date: "2026-12-13T00:00:00Z" });
    assert.deepStrictEqual(c.list.filter((x) => x.level !== "ok").map((x) => [x.id, x.items.map((i) => i.msg)]), [], mode);
    const out = await TX.docx.open(c.bytes, "o.docx");
    const m = out.parts[0].model;
    const t = m.tables[1].rows.map((rw) => rw.cells.map((cc) => cc.paras.map((i) => m.paragraphs[i].text).join("")));
    const body = mode === "track" ? t.slice(2) : t.slice(1);
    assert.deepStrictEqual(body, [["1", "Hàng A", "2", "1.000", "2.000"], ["2", "Hàng C", "1", "7.000", "7.000"], ["Tổng cộng", "9.000"]], mode);
    assert.strictEqual(m.paragraphs.at(-1).text, doc.parts[0].model.paragraphs.at(-1).text);
  }
});
