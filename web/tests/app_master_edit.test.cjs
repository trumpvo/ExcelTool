// Sửa tay master (tab Master data): chỉ 3 trường, làm sạch như khi nạp, bóc tách lại, lỗi thì không đổi gì.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false, seed: "golden" });

test("updateProducts: sửa hoạt chất/hàm lượng -> bóc tách lại, đối chiếu theo dữ liệu mới", async () => {
  await TX.app.init({ storage: "memory", force: true });
  const p0 = TX.app.searchMaster("", "", 100000).find((r) => r.ActiveIngredient === "Atorvastatin (dưới dạng Atorvastatin calcium)" || /^Atorvastatin/.test(r.ActiveIngredient || ""));
  assert.ok(p0, "có sản phẩm Atorvastatin trong master hạt giống");
  const res = await TX.app.updateProducts([{ ProductCode: p0.ProductCode, ActiveIngredient: "  Rosuvastatin ", Strength: "7mg" }]);
  assert.strictEqual(res.updated, 1);
  assert.deepStrictEqual(res.edits.map((e) => [e.field, e.after]), [["ActiveIngredient", "Rosuvastatin"], ["Strength", "7mg"]]);
  const p1 = TX.app.searchMaster("", "", 100000).find((r) => r.ProductCode === p0.ProductCode);
  assert.strictEqual(p1.ActiveIngredient, "Rosuvastatin");
  assert.strictEqual(p1.Parsed, "Rosuvastatin 7mg");                 // cột "Sau bóc tách" đã tính lại
  const r = TX.matcher.match_row(TX.parser.parse_row(0, 1, "Rosuvastatin", "7mg"), TX.app._state.index, 0.97, 0.80);
  assert.strictEqual(r.status, "MATCH");
  assert.strictEqual(r.matched_code, p0.ProductCode);
  assert.strictEqual(TX.app._state.masterEdits.length, 2);
});

test("updateProducts: Tên Sản Phẩm trống bị từ chối, master giữ nguyên; trường khác không sửa được", async () => {
  await TX.app.init({ storage: "memory", force: true });
  const before = JSON.stringify(TX.app._state.products);
  const code = TX.app._state.products[0].ProductCode;
  await assert.rejects(TX.app.updateProducts([{ ProductCode: code, ProductName: "   " }]), /không được để trống/);
  await assert.rejects(TX.app.updateProducts([{ ProductCode: "KHONG_CO", Strength: "1mg" }]), /Không có sản phẩm/);
  const res = await TX.app.updateProducts([{ ProductCode: code, SourceRow: 999 }]);
  assert.strictEqual(res.updated, 0);
  assert.strictEqual(JSON.stringify(TX.app._state.products), before);
});

test("searchMaster: tìm theo mã sản phẩm (chứa chuỗi), kết hợp được với hoạt chất / hàm lượng", async () => {
  await TX.app.init({ storage: "memory", force: true });
  const all = TX.app.searchMaster("", "", 100000);
  const code = all.find((r) => /^Atorvastatin/.test(r.ActiveIngredient || "")).ProductCode;
  const one = TX.app.searchMaster("", "", 100000, code);
  assert.ok(one.length >= 1 && one.every((r) => r.ProductCode.includes(code)));
  assert.ok(one.some((r) => r.ProductCode === code));
  const part = code.slice(2, 6);
  const many = TX.app.searchMaster("", "", 100000, part);
  assert.deepStrictEqual(many.map((r) => r.ProductCode), all.filter((r) => r.ProductCode.includes(part)).map((r) => r.ProductCode));
  assert.strictEqual(TX.app.searchMaster("khong-co-hoat-chat-nay", "", 100000, part).length, 0);
  assert.strictEqual(TX.app.searchMaster("", "", 100000, "  ").length, all.length, "ô mã để trống/khoảng trắng = không lọc");
});
