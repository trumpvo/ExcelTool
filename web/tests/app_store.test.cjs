// Test tầng app: master (nạp / sức khoẻ / tìm kiếm), lưu trữ, sao lưu / khôi phục, cấu hình, special_rules.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { loadTX, pyref, makeXlsx, tmpdir, ab, esc } = require("./app_helpers.cjs");

const TX = loadTX();
const SEED = globalThis.TX_SEED;

const inl = (r, s) => `<c r="${r}" t="inlineStr"><is><t xml:space="preserve">${esc(s)}</t></is></c>`;

/** Master mới: 30 sản phẩm hạt giống (đảo thứ tự, 1 cái đổi hàm lượng) + 3 mã mới + dòng trùng/thiếu. */
function masterSpec(extraSheets = []) {
  const picks = SEED.products.slice(0, 30).reverse();
  const rows = [];
  let r = 4;
  const row = (code, name, ai, st) => {
    let x = `<row r="${r}">`;
    if (code !== null) x += inl(`C${r}`, code);
    if (name !== null) x += inl(`D${r}`, name);
    if (ai !== null) x += inl(`K${r}`, ai);
    if (st !== null) x += inl(`L${r}`, st);
    rows.push(x + "</row>"); r++;
  };
  picks.forEach((p, i) => row(p.ProductCode, p.ProductName, p.ActiveIngredient, i === 3 ? "999mg" : p.Strength));
  row("NEW001", "Thuốc mới 1", "Paracetamol", "500mg");
  row("NEW002", "Thuốc mới 2", "Cefaclor", "250 mg");
  row(picks[0].ProductCode, "trùng", "x", "y");
  row(null, "thiếu mã", "x", "y");
  row("NEW003", "Thuốc  mới   3", "Vitamin C", null);
  return {
    sheets: [
      { name: "Products", xml: `<sheetData><row r="1">${inl("C1", "Product Code")}</row>${rows.join("")}</sheetData>` },
      ...extraSheets,
    ],
  };
}

const QUERIES = [["cefaclor", ""], ["CEFACLOR", ""], ["", "5%"], ["", "mg/ml"], ["dưới dạng", ""], ["DƯỚI DẠNG", ""],
  ["_", ""], ["%", ""], ["\\", ""], ["  vitamin  ", ""], ["", ""], ["acid", "100"], ["zzz", ""]];

// DosageForm / Route: phần thêm của bản web (Python không có) -> bỏ khi so
const plainSearch = (rows) => rows.map(({ DosageForm, Route, ...r }) => Object.assign({}, r, { IsSpecial: r.IsSpecial ? 1 : 0 }));

test("init hạt giống + masterHealth + searchMaster khớp SQL Python", async (t) => {
  const r = await TX.app.init({ storage: "memory" });
  assert.equal(r.storage, "memory");
  assert.equal(r.productCount, SEED.products.length);
  assert.equal(r.importInfo.SourceName, SEED.import_log.SourceName);
  const info = TX.app.info();
  assert.equal(info.aliasCount, (SEED.aliases || []).length);
  assert.equal(info.rulesInfo.id, SEED.special_rules.rule.id);
  assert.ok(info.timings.normalize_ms >= 0);
  const js = QUERIES.map(([a, b]) => plainSearch(TX.app.searchMaster(a, b)));
  assert.equal(js[10].length, SEED.products.length);
  assert.equal(TX.app.searchMaster("", "", 5).length, 5);
  assert.equal(js[0].length, js[1].length, "ASCII không phân biệt hoa/thường");

  const py = pyref({ op: "search", queries: QUERIES });
  if (!py) { t.skip("không có Python"); return; }
  const h = TX.app.masterHealth();
  assert.deepEqual(h, Object.assign({ OK: 0, NEEDS_REVIEW: 0, NO_DATA: 0 }, py.health));
  py.results.forEach((exp, i) => assert.deepEqual(js[i], exp, `tìm ${JSON.stringify(QUERIES[i])}`));
});

test("importMaster: đồng bộ tại chỗ như Python, loại dòng, công thức chưa cache", async (t) => {
  await TX.app.init({ storage: "memory" });
  const formula = { name: "ProductsF", xml: `<sheetData><row r="4"><c r="C4"><f>"A"&amp;"B"</f></c>${inl("D4", "n")}</row></sheetData>` };
  const buf = await makeXlsx(masterSpec([formula]));
  const dir = tmpdir(), file = path.join(dir, "products_moi.xlsx");
  fs.writeFileSync(file, buf);
  const wb = await TX.app.openMasterWorkbook(ab(buf), "products_moi.xlsx");
  assert.deepEqual(TX.app.masterDefaults(), { sheet: "Products", startRow: 4, columnMap: { ProductCode: "C", ProductName: "D", ActiveIngredient: "K", Strength: "L" } });

  const before = TX.app.info().productCount;
  await assert.rejects(TX.app.importMaster(wb, { sheet: "ProductsF" }), /CHƯA CÓ giá trị cache: C4 \(ProductCode\)/);
  assert.equal(TX.app.info().productCount, before, "lỗi thì không đổi master");

  const prog = [];
  const res = await TX.app.importMaster(wb, TX.app.masterDefaults(), (p, d, n) => prog.push(p));
  assert.equal(res.inserted, 33);
  assert.equal(res.rejected, 2);
  assert.deepEqual(res.rejects.map((x) => x.Reason), [`DUPLICATE_CODE (trùng row 4)`, "MISSING_PRODUCTCODE"]);
  assert.equal(res.stats.cells_whitespace_fixed, 1);
  assert.ok(prog.includes("Đọc file") && prog.includes("Chuẩn hoá"));
  const info = TX.app.info();
  assert.equal(info.productCount, 33);
  assert.equal(info.importInfo.SourceName, "products_moi.xlsx");
  assert.equal(info.importInfo.RowsInserted, 33);
  assert.equal(TX.app.lastImportRejects().length, 2);
  assert.equal(TX.app.searchMaster("", "999mg").length, 1);
  assert.equal(TX.app.searchMaster("Vitamin C", "")[0].ProductName, "Thuốc mới 3");

  const py = pyref({ op: "import", file });
  if (!py) { t.skip("không có Python"); return; }
  assert.ok(!py.error, py.error);
  assert.deepEqual(TX.app._state.products, py.products, "thứ tự + nội dung ProductMaster (rowid) khớp SQLite");
  const exp = py.result;
  assert.deepEqual({ inserted: res.inserted, rejected: res.rejected, stats: res.stats, rejects: res.rejects },
    { inserted: exp.inserted, rejected: exp.rejected, stats: exp.stats, rejects: exp.rejects });
  assert.deepEqual(TX.models.to_plain(res.normalize), exp.normalize);
});

test("sao lưu / khôi phục / về hạt giống / cấu hình / special_rules", async () => {
  await TX.app.init({ storage: "memory", force: true });
  await TX.app.resetToSeed();
  assert.equal(TX.app.info().productCount, SEED.products.length);

  // cấu hình
  assert.equal(TX.app.getSettings().saveMode, "ask");
  await TX.app.saveSettings({ saveMode: "download", lastInput: { sheet: "S1", startRow: 6 } });
  const st = TX.app.getSettings();
  assert.equal(st.saveMode, "download");
  assert.equal(st.lastInput.startRow, 6);
  assert.deepEqual(st.lastInput.columnMap, { ActiveIngredient: "", Strength: "" });
  await assert.rejects(TX.app.saveSettings({ saveMode: "abc" }), /không hợp lệ/);

  // alias
  const nAlias = TX.app.info().aliasCount;
  const added = await TX.app.approveAliases([["Metformin", "Metformin hydrochloride"], ["Metformin", "Metformin hydrochloride"]]);
  assert.deepEqual(added, { added: 1 });
  assert.equal(TX.app.info().aliasCount, nAlias + 1);

  // special_rules
  const rules = TX.app.getSpecialRules();
  await assert.rejects(TX.app.setSpecialRules({ rule: {} }), /thiếu khối 'rule' có 'id'/);
  await assert.rejects(TX.app.setSpecialRules("{hỏng"), /không phải JSON hợp lệ/);
  assert.deepEqual(TX.app.getSpecialRules(), rules);
  const sp0 = TX.app.masterHealth().special;
  const code = SEED.products.find((p) => !rules.product_codes.includes(p.ProductCode) && p.ActiveIngredient).ProductCode;
  const r2 = JSON.parse(JSON.stringify(rules));
  r2.product_codes.push(code);
  await TX.app.setSpecialRules(r2);
  assert.equal(TX.app.masterHealth().special, sp0 + 1);
  assert.equal(TX.app.searchMaster("", "").find((p) => p.ProductCode === code).IsSpecial, true);

  // sao lưu -> về hạt giống -> khôi phục
  const snap = JSON.parse(JSON.stringify(TX.app._backupObject().data));
  const b = await TX.app.exportBackup();
  assert.match(b.fileName, /^ToolExcel_saoluu_\d{8}_\d{6}\.json$/);
  const text = TX.app._lastSaved.data;
  await TX.app.resetToSeed();
  assert.equal(TX.app.info().aliasCount, nAlias);
  assert.equal(TX.app.masterHealth().special, sp0);
  assert.equal(TX.app.getSettings().saveMode, "download", "về hạt giống giữ cấu hình");
  await TX.app.importBackup(text);
  assert.deepEqual(JSON.parse(JSON.stringify(TX.app._backupObject().data)), snap);
  assert.equal(TX.app.masterHealth().special, sp0 + 1);
  assert.equal(TX.store.get("aliases").length, nAlias + 1, "đã ghi xuống store");
  await assert.rejects(TX.app.importBackup("{}"), /không phải file sao lưu/);
  await assert.rejects(TX.app.importBackup("không phải json"), /không phải JSON/);
});

test("store: backend bộ nhớ trong Node, get trả bản sao", async () => {
  const name = await TX.store.open({ prefer: "memory" });
  assert.equal(name, "memory");
  await TX.store.set("settings", { a: [1] });
  const v = TX.store.get("settings");
  v.a.push(2);
  assert.deepEqual(TX.store.get("settings"), { a: [1] });
  assert.equal(TX.store.get("không có", 5), 5);
  await TX.store.del("settings");
  assert.equal(TX.store.has("settings"), false);
});
