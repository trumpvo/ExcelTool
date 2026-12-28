// Bộ trường có sẵn "Hợp đồng cung cấp thuốc (TTMS)" (spec §20, task T013).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });

test("bộ trường có sẵn hợp lệ và đủ các trường của spec §20", () => {
  const fs = TX.fill_presets.fieldsets[0];
  assert.deepStrictEqual(TX.fill_fields.validate_fieldset(fs), []);
  const names = new Set(fs.fields.map((f) => f.name));
  for (const n of ["qd_so", "qd_ngay", "ma_hieu", "goi_thau_so", "tct_so", "tct_ngay", "ttk_so", "ttk_ngay",
    "ben_b_ten", "ben_b_mst", "hd_so", "hd_ngay_ky", "hd_hieu_luc", "thoi_han_thanh_toan", "thoi_gian_thang",
    "hd_den_ngay", "gia_hd", "ds_thuoc"]) assert.ok(names.has(n), n);
  assert.ok(!names.has("hd_so_day_du"), "số HĐ nhập đầy đủ ở hd_so (2026-12-14)");
  for (const n of ["ttk_so", "ttk_ngay"]) assert.strictEqual(fs.fields.find((f) => f.name === n).required, false, `${n} không bắt buộc`);
  assert.deepStrictEqual(fs.profiles.find((p) => p.id === "thoa_thuan_khung").required, [], "file TTK không bắt buộc");
  assert.deepStrictEqual(fs.profiles.map((p) => p.id), ["qd_phe_duyet", "thu_chap_thuan", "thoa_thuan_khung"]);
  assert.deepStrictEqual(fs.rules.map((r) => r.id), ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R10", "R11"]);
  const ds = fs.fields.find((f) => f.name === "ds_thuoc");
  assert.deepStrictEqual(ds.columns.filter((c) => c.todo).map((c) => c.name), ["quy_cach", "han_dung", "gdklh", "co_so_sx"],
    "4 cột chưa có nguồn = TODO");
});

test("hồ sơ PDF: vùng cắt đúng §20.2, tên file gợi ý số văn bản", () => {
  const P = Object.fromEntries(TX.fill_presets.fieldsets[0].profiles.map((p) => [p.id, p]));
  assert.deepStrictEqual([P.qd_phe_duyet.region.y1, P.thu_chap_thuan.region.y1, P.thoa_thuan_khung.region.y1], [0.31, 0.405, 0.32]);
  const hint = (p, s) => (new RegExp(P[p].filename_hint, "u").exec(s) || {}).groups;
  assert.deepStrictEqual({ ...hint("qd_phe_duyet", "QĐ_99_100_ABC Goi 1.pdf") }, { qd_so: "99" });
  assert.deepStrictEqual({ ...hint("thu_chap_thuan", "CV 1234.ABC.NVD- Thu chap thuan G1.pdf") }, { tct_so: "1234" });
});

test("trường suy ra của bộ có sẵn tính đúng", () => {
  const fs = TX.fill_presets.fieldsets[0];
  const by = Object.fromEntries(fs.fields.map((f) => [f.name, f]));
  const v = { hd_so: "05/ABC 2026", qd_so: "99", hd_ngay_ky: "17/11/2026", thoi_gian_thang: "36" };
  const get = (k) => v[k];
  assert.strictEqual(TX.fill_fields.derive(by.hd_tu_ngay.derive, get), "17/11/2026");
  assert.strictEqual(TX.fill_fields.derive(by.hd_den_ngay.derive, get), "16/11/2029");
  assert.strictEqual(TX.fill_fields.derive(by.gia_hd.derive, get,
    { lists: { ds_thuoc: [{ thanh_tien: "300000" }, { thanh_tien: "1.500.000" }] } }), "1800000");
});
