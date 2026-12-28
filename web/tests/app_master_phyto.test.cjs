// Master gốc 68 sp (sheet "Full thầu", 2026-12-28) + Dạng bào chế / Đường dùng + rule so tiếp khi trùng HC + HL.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const SEED = globalThis.TX_SEED;

test("master gốc: 68 sp 'Full thầu', cột C D F G P Q, đủ dạng bào chế + đường dùng", async () => {
  assert.equal(SEED.version, 2);
  assert.equal(SEED.products.length, 68);
  assert.ok(SEED.products.every((p) => p.DosageForm && p.Route));
  const r = await TX.app.init({ storage: "memory", force: true });
  assert.equal(r.productCount, 68);
  assert.deepEqual(TX.app.masterDefaults(), { sheet: "Full thầu", startRow: 3,
    columnMap: { ProductCode: "C", ProductName: "D", ActiveIngredient: "F", Strength: "G", DosageForm: "P", Route: "Q" } });
  assert.equal(TX.app.masterHealth().OK, 68);
  const hit = TX.app.searchMaster("", "", 1)[0];
  assert.ok(hit.DosageForm && hit.Route);
});

test("máy đang dùng master cũ (seed v1) -> mở app tự thay bằng master 68 sp, giữ alias", async () => {
  await TX.store.open({ prefer: "memory" });
  await TX.store.setMany({ products: [{ ProductCode: "OLD1", ProductName: "Cũ", ActiveIngredient: "Paracetamol", Strength: "500mg", SourceRow: 4 }],
    aliases: [], import_log: [{ ImportId: 1, SourceName: "products.xlsx" }], counters: { import_id: 1, run_id: 0 } });
  const realOpen = TX.store.open;
  TX.store.open = async () => "memory";             // giữ dữ liệu vừa ghi (memory backend mở lại là rỗng)
  try {
    const r = await TX.app.init({ force: true });
    assert.equal(r.productCount, 68);
    assert.equal(TX.store.get("seed_version"), 2);
    assert.equal(r.importInfo.SheetName, "Full thầu");
    assert.equal(TX.store.get("import_log").length, 2, "thêm 1 dòng lịch sử nạp");
    // mở lại lần nữa: không thay lại
    await TX.app.updateProducts([{ ProductCode: SEED.products[0].ProductCode, Route: "Uống" }]);
    await TX.app.init({ force: true });
    assert.equal(TX.app.searchMaster("", "", 1, SEED.products[0].ProductCode)[0].Route, "Uống");
  } finally { TX.store.open = realOpen; }
});

test("trùng hoạt chất + hàm lượng -> so tiếp đường dùng / dạng bào chế; input không có 2 cột thì như cũ", () => {
  const M = TX.models;
  const prods = [
    { ProductCode: "P1", ProductName: "A uống", ActiveIngredient: "Paracetamol", Strength: "500mg", DosageForm: "Viên nén", Route: "Uống", SourceRow: 1 },
    { ProductCode: "P2", ProductName: "A tiêm", ActiveIngredient: "Paracetamol", Strength: "500mg", DosageForm: "Dung dịch tiêm", Route: "Tiêm truyền tĩnh mạch", SourceRow: 2 },
  ];
  const idx = TX.matcher.from_products(prods, [], SEED.special_rules);
  const row = (extra) => { const p = TX.parser.parse_row(0, 2, "Paracetamol", "500mg"); Object.assign(p.extra, extra); return p; };

  const plain = TX.matcher.match_row(row({}), idx, 0.97, 0.8);
  assert.equal(plain.status, M.ST_MATCH);
  assert.deepEqual(plain.tied_best().map((c) => c.product_code), ["P1", "P2"], "không có cột -> 2 sp trùng như cũ");

  const inj = TX.matcher.match_row(row({ route: "Tiêm truyền tĩnh mạch", dosage_form: "Dung dịch tiêm" }), idx, 0.97, 0.8);
  assert.equal(inj.status, M.ST_MATCH);
  assert.equal(inj.matched_code, "P2");
  assert.deepEqual(inj.tied_best(), [], "đã tách được -> không còn trùng");
  assert.ok(inj.warnings.some((w) => /đường dùng \/ dạng bào chế/.test(w)));
  assert.equal(inj.candidates[0].route, "Tiêm truyền tĩnh mạch");

  // chỉ có đường dùng, viết gọn hơn master ("Tiêm" nằm trong "Tiêm truyền tĩnh mạch") vẫn tách được
  assert.equal(TX.matcher.match_row(row({ route: "tiêm" }), idx, 0.97, 0.8).matched_code, "P2");
  assert.equal(TX.matcher.match_row(row({ route: "Đường uống" }), idx, 0.97, 0.8).matched_code, "P1");
  assert.equal(TX.matcher._form_field_rank("Viên nén", "Viên nén"), 3);
  assert.equal(TX.matcher._form_field_rank("Uống", ""), 1);
  assert.equal(TX.matcher._form_field_rank("Uống", "Tiêm"), 0);
});

test("file thầu nhiều sheet: tự chọn sheet có cả hoạt chất + hàm lượng, dòng dữ liệu ngay dưới tiêu đề", async () => {
  const { makeXlsx } = require("./app_helpers.cjs");
  const inl = (r, s) => `<c r="${r}" t="inlineStr"><is><t>${s}</t></is></c>`;
  const s1 = `<sheetData><row r="1">${inl("A1", "NỘI DUNG CỦA BẢO ĐẢM DỰ THẦU")}</row>` +
    `<row r="5">${inl("A5", "STT")}${inl("D5", "Tên hoạt chất/ Tên thành phần")}</row><row r="6">${inl("A6", "1")}${inl("D6", "Abacavir")}</row></sheetData>`;
  const s2 = `<sheetData><row r="1">${inl("A1", "BẢNG PHẠM VI CUNG CẤP")}</row>` +
    `<row r="5">${inl("A5", "STT")}${inl("D5", "Tên hoạt chất")}${inl("E5", "Nồng độ/hàm lượng")}${inl("F5", "Đường dùng")}${inl("G5", "Dạng bào chế")}</row>` +
    `<row r="6">${inl("A6", "1")}${inl("D6", "Abacavir")}${inl("E6", "300mg")}${inl("F6", "Uống")}${inl("G6", "Viên")}</row></sheetData>`;
  const buf = await makeXlsx({ sheets: [{ name: "Bảo đảm", xml: s1 }, { name: "Phạm vi", xml: s2 }] });
  const wb = await TX.app.openWorkbook(Buffer.from(buf), "thau.xlsx");
  assert.equal(TX.app.bestSheet(wb), "Phạm vi");
  const g = TX.app.guessColumns(wb, "Phạm vi");
  assert.deepEqual([g.ActiveIngredient, g.Strength, g.Route, g.DosageForm, g.DataRow, g.STT], ["D", "E", "F", "G", 6, "A"]);
  assert.equal(TX.app.guessColumns(wb, "Bảo đảm").Strength, null);
});

test("tên khớp nhưng hàm lượng khác hoàn toàn -> tự loại (Không khớp); khác muối mà hàm lượng khớp -> vẫn Cần duyệt", () => {
  const M = TX.models;
  const prods = [
    { ProductCode: "AMX250", ProductName: "Amox 250", ActiveIngredient: "Amoxicillin (dưới dạng amoxicillin trihydrat)", Strength: "250mg", SourceRow: 1 },
    { ProductCode: "AUG625", ProductName: "Aug 625", ActiveIngredient: "Amoxicillin; Acid clavulanic", Strength: "500mg; 125mg", SourceRow: 2 },
  ];
  const idx = TX.matcher.from_products(prods, [], SEED.special_rules);
  const run = (ai, st) => { const r = TX.matcher.match_row(TX.parser.parse_row(0, 2, ai, st), idx, 0.97, 0.8); TX.matcher.reject_strength_diff([r]); return r; };

  const a = run("Amoxicilin", "500mg");                       // tên viết thiếu chữ vẫn nhận ra tên; hàm lượng khác
  assert.equal(a.status, M.ST_NO_MATCH);
  assert.equal(a.decided_by, "strength_diff");
  assert.match(a.warnings[0], /HÀM LƯỢNG KHÁC — tự loại.*AMX250 \(250mg\)/);
  assert.ok(!a.warnings.some((w) => w.startsWith("TÌM THẤY TÊN")));
  assert.equal(run("Amoxicilin; Acid clavulanic", "1g; 200mg").status, M.ST_NO_MATCH);
  assert.equal(run("Amoxicilin", "250mg").status, M.ST_MATCH, "hàm lượng khớp -> vẫn khớp như cũ");
  // người dùng đã quyết -> không đụng
  const d = TX.matcher.match_row(TX.parser.parse_row(0, 2, "Amoxicilin", "500mg"), idx, 0.97, 0.8);
  d.review_decision = "ACCEPT"; TX.matcher.reject_strength_diff([d]);
  assert.equal(d.status, M.ST_FOUND);
});

test("nhiều lô cùng thuốc khớp CÙNG 1 sản phẩm -> vẫn Khớp (bản web), bật reviewDuplicateRows thì Cần duyệt như Python", async () => {
  await TX.app.init({ storage: "memory", force: true });
  const aoa = [["STT", "Tên hoạt chất", "Nồng độ/hàm lượng"], [1, "Amoxicilin; Acid clavulanic", "250mg; 31,25mg"],
    [2, "Amoxicilin; Acid clavulanic", "250mg; 31,25mg"], [3, "Amoxicilin", "500mg"]];
  const x = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(x, XLSX.utils.aoa_to_sheet(aoa), "Data");
  const wb = await TX.app.openWorkbook(XLSX.write(x, { type: "array", bookType: "xlsx" }), "in.xlsx");
  const go = () => TX.app.runCompare({ wb, sheet: "Data", columnMap: { ActiveIngredient: "B", Strength: "C" }, startRow: 2, sttColumn: "A" });
  let run = await go();
  assert.deepEqual(run.results.map((r) => r.status), ["MATCH", "MATCH", "NO_MATCH"]);
  assert.equal(run.results[0].matched_code, run.results[1].matched_code);
  assert.equal(TX.app.matchExportRows(run.results).length, 2, "cả 2 lô vào file xuất");
  assert.deepEqual(TX.app.rematch(run.results).map((r) => r.status), ["MATCH", "MATCH", "NO_MATCH"], "chạy lại sau duyệt cặp tên vẫn vậy");
  await TX.app.saveSettings({ reviewDuplicateRows: true });
  run = await go();
  assert.deepEqual(run.results.map((r) => r.status).slice(0, 2), ["REVIEW", "REVIEW"]);
});
