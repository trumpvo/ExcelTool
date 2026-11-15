#!/usr/bin/env node
// Test riêng của core-match (ngoài golden): keep_reviewed của normalize_master, from_tables ≡ from_products,
// luồng AliasMap. Port ý của tests/test_master_store.py.
//   .tools/node/bin/node web/tests/core_match.cjs
"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const TX = require("./load.cjs")({ groups: ["core"], verbose: false });

const WEB = path.resolve(__dirname, "..");
const g = {};
new Function("globalThis", fs.readFileSync(path.join(WEB, "data/seed.js"), "utf8"))(g);
const SEED = g.TX_SEED;
const NM = TX.master_normalizer, MI = TX.matcher.MasterIndex;

let n = 0, failed = 0;
function test(name, fn) {
  n++;
  try { fn(); console.log("  ✓ " + name); } catch (e) { failed++; console.log("  ✗ " + name + "\n    " + (e.stack || e).toString().split("\n").slice(0, 4).join("\n    ")); }
}
const clone = (x) => JSON.parse(JSON.stringify(x));
const prod = (rows) => rows.map(([c, nm, k, l], i) => ({ ProductCode: c, ProductName: nm, ActiveIngredient: k, Strength: l, SourceRow: 4 + i }));
const ROWS = prod([
  ["M1", "Glucophage 1000", "Metformin hydrochloride", "1000mg"],
  ["M2", "Glucophage 500", "Metformin hydrochloride", "500mg"],
  ["A1", "Amlodipin 5", "Amlodipine", "5mg"],
  ["C1", "Combo", "Sitagliptin + Metformin hydrochloride", "50mg + 1000mg"],
]);
const NO_RULES = null;
const run = (products, tables, d, e, aliasRows = [], rules = NO_RULES) =>
  TX.matcher.match_row(TX.parser.parse_row(0, 1, d, e), MI.from_tables(products, tables, aliasRows, rules), 0.9, 0.6);

console.log("core_match");

test("sha256_hex khớp vector chuẩn", () => {
  assert.strictEqual(NM.sha256_hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.strictEqual(NM.sha256_hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.strictEqual(NM.sha256_hex("a".repeat(1000)), "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3");
});

test("keep_reviewed: dòng người duyệt (FIXED + ReviewedAt) được giữ, matcher dùng bản sửa", () => {
  const t1 = NM.normalize_master(ROWS, NO_RULES, {}).tables;
  assert.strictEqual(run(ROWS, t1, "Amlodipin", "20mg").status, "FOUND_NAME");
  // người duyệt sửa A1 từ 5mg -> 20mg
  const prev = clone(t1);
  const a1 = prev.MasterIngredient.find((r) => r.ProductCode === "A1");
  Object.assign(a1, { Amount: "20", ReviewStatus: "FIXED", ReviewedAt: "2026-11-14T00:00:00", ReviewedBy: "u", NormalizedAt: "OLD" });
  assert.strictEqual(run(ROWS, prev, "Amlodipin", "20mg").status, "MATCH");
  const { stats, tables } = NM.normalize_master(ROWS, NO_RULES, { previous: prev });
  assert.strictEqual(stats.kept_reviewed, 1);
  assert.strictEqual(stats.ingredients, 5);
  const k = tables.MasterIngredient.find((r) => r.ProductCode === "A1");
  assert.deepStrictEqual(k, a1);                       // giữ NGUYÊN dòng cũ, kể cả NormalizedAt/ReviewedBy
  assert.deepStrictEqual(Object.keys(k), NM.ING_COLS);
  assert.strictEqual(run(ROWS, tables, "Amlodipin", "20mg").status, "MATCH");
  // keep_reviewed=false -> bóc lại từ đầu
  const t3 = NM.normalize_master(ROWS, NO_RULES, { previous: prev, keep_reviewed: false });
  assert.strictEqual(t3.stats.kept_reviewed, 0);
  assert.strictEqual(t3.tables.MasterIngredient.find((r) => r.ProductCode === "A1").Amount, "5");
});

test("keep_reviewed: OK không có ReviewedAt KHÔNG được giữ; chuỗi gốc đổi -> bỏ bản duyệt", () => {
  const t1 = NM.normalize_master(ROWS, NO_RULES, {}).tables;
  const prev = clone(t1);
  for (const r of prev.MasterIngredient) {
    if (r.ProductCode === "M1") Object.assign(r, { Amount: "1", ReviewStatus: "OK" });               // máy gán, chưa duyệt
    if (r.ProductCode === "M2") Object.assign(r, { Amount: "2", ReviewStatus: "FIXED", ReviewedAt: "x" });
    if (r.ProductCode === "A1") Object.assign(r, { Amount: "3", ReviewStatus: "PENDING", ReviewedAt: "x" }); // PENDING không giữ
  }
  const rows2 = clone(ROWS);
  rows2[1].Strength = "850mg";                                                                    // M2 đổi chuỗi gốc
  const { stats, tables } = NM.normalize_master(rows2, NO_RULES, { previous: prev });
  assert.strictEqual(stats.kept_reviewed, 0);
  const amt = (c) => tables.MasterIngredient.find((r) => r.ProductCode === c).Amount;
  assert.strictEqual(amt("M1"), "1000");
  assert.strictEqual(amt("M2"), "850");
  assert.strictEqual(amt("A1"), "5");
});

test("keep_reviewed: giữ cả mốc quy đổi (MasterEquivalent) của dòng đã duyệt, trên master hạt giống", () => {
  const t1 = NM.normalize_master(SEED.products, SEED.special_rules, {}).tables;
  const prev = clone(t1);
  const eq = prev.MasterEquivalent[0];
  const ing = prev.MasterIngredient.find((r) => r.ProductCode === eq.ProductCode && r.SeqNo === eq.SeqNo);
  Object.assign(ing, { ReviewStatus: "OK", ReviewedAt: "2026-01-01T00:00:00+00:00", ReviewNote: "đã xem" });
  for (const e of prev.MasterEquivalent) if (e.ProductCode === eq.ProductCode && e.SeqNo === eq.SeqNo) e.RawText = "SỬA TAY " + e.RawText;
  const out = NM.normalize_master(SEED.products, SEED.special_rules, { previous: prev });
  assert.strictEqual(out.stats.kept_reviewed, 1);
  const keptEq = out.tables.MasterEquivalent.filter((e) => e.ProductCode === eq.ProductCode && e.SeqNo === eq.SeqNo);
  assert.ok(keptEq.length > 0 && keptEq.every((e) => e.RawText.startsWith("SỬA TAY ")));
  assert.deepStrictEqual(keptEq.map((e) => Object.keys(e)), keptEq.map(() => NM.EQ_COLS));
  assert.deepStrictEqual(out.tables.MasterIngredient.find((r) => r.ProductCode === eq.ProductCode && r.SeqNo === eq.SeqNo), ing);
  // mọi dòng khác y như lần đầu (trừ NormalizedAt)
  const strip = (rows) => rows.map(({ NormalizedAt, AppliedAt, ...x }) => x);
  assert.deepStrictEqual(strip(out.tables.MasterParseStatus), strip(t1.MasterParseStatus));
  assert.strictEqual(out.tables.MasterIngredient.length, t1.MasterIngredient.length);
});

test("from_tables ≡ from_products (đường tham chiếu)", () => {
  const tables = NM.normalize_master(SEED.products, SEED.special_rules, {}).tables;
  const a = MI.from_tables(SEED.products, tables, [], SEED.special_rules);
  const b = MI.from_products(SEED.products, [], SEED.special_rules);
  const P = TX.models.to_plain;
  for (const p of SEED.products.slice(0, 300)) {
    const row = TX.parser.parse_row(0, 1, p.ActiveIngredient || "", p.Strength || "");
    const x = TX.matcher.match_row(row, a, 0.97, 0.8), y = TX.matcher.match_row(row, b, 0.97, 0.8);
    assert.deepStrictEqual([x.status, x.matched_code, x.candidates.map((c) => [c.product_code, c.score])],
      [y.status, y.matched_code, y.candidates.map((c) => [c.product_code, c.score])], p.ProductCode);
    assert.deepStrictEqual(P(x.warnings), P(y.warnings));
  }
});

test("AliasMap: duyệt một lần áp cho lần sau, không nhân đôi, rematch giữ quyết định", () => {
  const t = NM.normalize_master(ROWS, NO_RULES, {}).tables;
  const r = run(ROWS, t, "Metformin", "1000mg");
  assert.strictEqual(r.status, "FOUND_NAME");
  assert.strictEqual(r.candidates[0].found_kind, "SALT_ONLY");
  const pairs = TX.alias_store.alias_pairs_of(r);
  assert.deepStrictEqual(pairs, [["Metformin", "Metformin hydrochloride"]]);
  const rows = [];
  assert.strictEqual(TX.alias_store.approve_aliases(rows, pairs), 1);
  assert.strictEqual(TX.alias_store.approve_aliases(rows, pairs), 0);
  assert.strictEqual(rows.length, 1);
  assert.deepStrictEqual(Object.keys(rows[0]), ["VariantNorm", "MasterNorm", "VariantRaw", "MasterRaw", "ReasonCode", "Source", "ApprovedBy", "ApprovedAt"]);
  const again = run(ROWS, t, "Metformin", "1000mg", rows);
  assert.strictEqual(again.status, "MATCH");
  assert.strictEqual(again.matched_code, "M1");
  assert.strictEqual(run(ROWS, t, "Metformin", "850mg", rows).status, "FOUND_NAME");
  r.review_decision = "DEFER";
  const out = TX.alias_store.rematch(MI.from_tables(ROWS, t, rows, NO_RULES), [r], 0.9, 0.6);
  assert.strictEqual(out[0].status, "MATCH");
  assert.strictEqual(out[0].review_decision, "DEFER");
  assert.throws(() => TX.alias_store.approve_alias(rows, "Paracetamol", "Acetaminophen"), /không phải cặp chỉ khác dạng muối/);
  assert.strictEqual(rows.length, 1);
});

test("special_rules: load_rules kiểm hợp lệ như Python", () => {
  const SR = TX.special_rules;
  assert.deepStrictEqual(SR.load_rules(null), []);
  assert.deepStrictEqual(SR.load_rules({}), []);
  assert.throws(() => SR.load_rules({ rule: {} }), /thiếu khối 'rule'/);
  assert.throws(() => SR.load_rules({ rule: { id: "X" }, active_ingredients: ["a", " "] }), /danh sách chuỗi/);
  const [r] = SR.load_rules({ rule: { id: "X" }, active_ingredients: ["Vitamin C"], product_codes: [123] });
  assert.strictEqual(r.skip_strength, true);
  assert.ok(r.applies_to(null, "123") && r.applies_to("vitamin c") && !r.applies_to("Vitamin D"));
  assert.throws(() => SR.load_representatives({ representatives: [{ product: "1" }] }), /thiếu 'product' hoặc 'name'/);
});

test("products_hash = golden Python", () => {
  const mn = JSON.parse(fs.readFileSync(path.join(WEB, "golden/master_norm.json"), "utf8"));
  assert.strictEqual(TX.master_store.products_hash(SEED.products), mn.products_hash);
});

console.log(`${failed ? "✗" : "✓"} ${n - failed}/${n} test qua`);
process.exit(failed ? 1 : 0);
