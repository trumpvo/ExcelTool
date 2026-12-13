// TX.fill_list — danh sách từ Excel: tiêu đề 2 tầng, đoán cột, lọc, {{trường}}, ngày serial, số thật, dòng trống/tổng (task T034).
// Lưới thử dựng tay theo hình dạng file thật (spec §20.8), không chứa dữ liệu thật.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const L = TX.fill_list;

const I = (n) => ({ k: "i", s: String(n) });
const COLS = TX.fill_presets.fieldsets[0].fields.find((f) => f.name === "ds_thuoc").columns;
// A    B      C                    D          E           F       G          H     I        J        K                   L                  M                 N
const GRID = [
  [null, "PHỤ LỤC 2", null, null, null, null, null, null, null, null, null, null, null, null],
  [null, "STT", "Tên thuốc, sinh phẩm", "Tên hoạt chất, thành phần", "Nồng độ/Hàm lượng", "Dạng bào chế", "Đường dùng", "Đơn vị tính",
    "Tổng số lượng", "Đơn giá (VNĐ)", "Thành tiền (VND)", "Đơn vị dự trù (cũ)", null, "Đơn vị dự trù sau rà soát", null, "Ngày giao"],
  [null, null, null, null, null, null, null, null, null, null, null, "Tên cơ sở y tế", "Mã KCB", "Tên cơ sở y tế", "Mã KCB", null],
  ["G1", "I", "Thuốc A", null, null, null, null, null, null, null, null, null, null, null, null, null],                            // dòng nhóm
  ["G1", I(1), "Thuốc A", "Hoạt chất A", "145mg", "Viên nén", "Uống", "Viên", I(100), I(9293), I(929300), "BV Cũ", I(1), "Bệnh viện Số Một", I(48065), I(46000)],
  ["G1", I(2), "Thuốc B", "Hoạt chất B", "5mg", "Viên", "Uống", "Viên", I(10), { k: "f", n: 1500.5 }, I(15005), "BV Cũ", I(1), "Bệnh viện số một", "48065", { k: "d", s: "2026-11-03 00:00:00" }],
  [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null],                                 // trống
  ["G2", I(3), "Thuốc C", "Hoạt chất C", "1g", "Bột", "Tiêm", "Lọ", I(7), I(1000), I(7001), "BV Cũ", I(2), "Bệnh viện Hai", I(48006), "#N/A"],
  ["G2", "Tổng", null, "3 khoản", null, null, null, null, I(117), null, I(951306), null, null, null, null, null],
];
const MERGES = [{ r1: 2, c1: 12, r2: 2, c2: 13 }, { r1: 2, c1: 14, r2: 2, c2: 15 }];

test("tiêu đề 2 tầng: theo ô gộp và (không có ô gộp) lấp từ trái; đoán dòng tiêu đề", () => {
  assert.strictEqual(L.guessHeaderRow(GRID, COLS), 3);
  for (const merges of [MERGES, []]) {
    const h = L.headers(GRID, 3, merges);
    const by = Object.fromEntries(h.map((x) => [x.col, x.name]));
    assert.strictEqual(by.C, "Tên thuốc, sinh phẩm");
    assert.strictEqual(by.L, "Đơn vị dự trù (cũ) › Tên cơ sở y tế");
    assert.strictEqual(by.M, "Đơn vị dự trù (cũ) › Mã KCB");
    assert.strictEqual(by.N, "Đơn vị dự trù sau rà soát › Tên cơ sở y tế");
    assert.strictEqual(by.O, "Đơn vị dự trù sau rà soát › Mã KCB");
    assert.strictEqual(by.P, "Ngày giao");
  }
});

test("đoán cột theo tên (không dấu, gợi ý đầy đủ ưu tiên nhóm 'sau rà soát'); cột TODO không đoán", () => {
  const m = L.guess(COLS, L.headers(GRID, 3, MERGES));
  assert.deepStrictEqual(m, { ten_thuoc: "C", hoat_chat: "D", nong_do: "E", dang_bao_che: "F", duong_dung: "G", dvt: "H",
    so_luong: "I", don_gia: "J", thanh_tien: "K", co_so_y_te: "N", ma_kcb: "O" });
});

const CFG = (filters = [], extra = {}) => Object.assign({ header_row: 3, start_row: 4, map: L.guess(COLS, L.headers(GRID, 3, MERGES)), filters }, extra);

test("bỏ dòng trống, dòng nhóm, dòng tổng — có lý do; số thật, không lấy chữ hiển thị", () => {
  const r = L.apply(GRID, CFG(), COLS);
  assert.deepStrictEqual(r.rows.map((x) => x.excel_row), [5, 6, 8]);
  assert.deepStrictEqual(r.dropped, [
    { excel_row: 4, reason: "không có số liệu (dòng nhóm / ghi chú)" },
    { excel_row: 7, reason: "dòng trống" },
    { excel_row: 9, reason: "dòng tổng cộng" },
  ]);
  const a = r.rows[0].values;
  assert.strictEqual(a.so_luong, "100");
  assert.strictEqual(a.don_gia, "9293");
  assert.strictEqual(a.ma_kcb, "48065");
  assert.strictEqual(a.qc_bc_dd, "Viên nén, Uống", "cột suy ra theo dòng, bỏ phần trống (quy cách TODO)");
  assert.deepStrictEqual(r.rows[0].errors, {});
  assert.match(r.rows[1].errors.don_gia, /phần lẻ/);
  assert.deepStrictEqual(r.rows[2].warns, ["Thành tiền (có VAT) 7001 ≠ 7 × 1000 = 7000"]);
});

test("từng toán tử lọc; so chữ không dấu / không hoa thường; {{trường}}", () => {
  const rows = (filters) => { const r = L.apply(GRID, CFG(filters), COLS); assert.ok(!r.error, r.error); return r.rows.map((x) => x.excel_row); };
  assert.deepStrictEqual(rows([{ col: "co_so_y_te", op: "=", value: "benh vien so mot" }]), [5, 6]);
  assert.deepStrictEqual(rows([{ col: "co_so_y_te", op: "=", value: "benh vien so mot", fold: false }]), []);
  assert.deepStrictEqual(rows([{ col: "ma_kcb", op: "=", value: "48065" }]), [5, 6], "số và chữ số so như nhau");
  assert.deepStrictEqual(rows([{ col: "ma_kcb", op: "≠", value: "48065" }]), [8]);
  assert.deepStrictEqual(rows([{ col: "A", op: "=", value: "g2" }]), [8], "cột theo chữ Excel");
  assert.deepStrictEqual(rows([{ col: "ten_thuoc", op: "chứa", value: "thuoc" }]), [5, 6, 8]);
  assert.deepStrictEqual(rows([{ col: "ten_thuoc", op: "không chứa", value: "B" }]), [5, 8]);
  assert.deepStrictEqual(rows([{ col: "P", op: "trống" }]), []);
  assert.deepStrictEqual(rows([{ col: "P", op: "không trống" }]), [5, 6, 8]);
  assert.deepStrictEqual(rows([{ col: "so_luong", op: "≥", value: "10" }]), [5, 6]);
  assert.deepStrictEqual(rows([{ col: "so_luong", op: "≤", value: "10" }]), [6, 8]);
  assert.deepStrictEqual(rows([{ col: "don_gia", op: "trong khoảng", value: "1000..2000" }]), [6, 8]);
  const ctx = { get: (n) => ({ ma_kcb: "48006" })[n] };
  assert.deepStrictEqual(L.apply(GRID, CFG([{ col: "ma_kcb", op: "=", value: "{{ma_kcb}}" }]), COLS, ctx).rows.map((x) => x.excel_row), [8]);
  const miss = L.apply(GRID, CFG([{ col: "ma_kcb", op: "=", value: "{{ma_kcb}}" }]), COLS, { get: () => null });
  assert.match(miss.error, /cần giá trị "ma_kcb"/);
  assert.match(L.apply(GRID, CFG([{ col: "x", op: "=", value: "1" }]), COLS).error, /chưa ánh xạ/);
  const r = L.apply(GRID, CFG([{ col: "ma_kcb", op: "=", value: "48065" }]), COLS);
  assert.match(r.dropped.find((d) => d.excel_row === 8).reason, /lọc: ma_kcb = "48065" — ô là "48006"/);
});

test("ngày: ô ngày, số serial; ô lỗi Excel; sắp xếp", () => {
  const cols = [{ name: "ngay", label: "Ngày giao", type: "date", source: "excel", required: false },
    { name: "sl", label: "SL", type: "number", source: "excel" }];
  const cfg = { header_row: 3, start_row: 4, map: { ngay: "P", sl: "I" }, sort: { col: "sl", dir: "desc" } };
  const r = L.apply(GRID, cfg, cols);
  assert.deepStrictEqual(r.rows.map((x) => [x.excel_row, x.values.ngay, x.errors.ngay || null]), [
    [5, "09/12/2025", null], [6, "03/11/2026", null], [8, "#N/A", "Ô lỗi Excel #N/A"]]);
  assert.deepStrictEqual(L.convert("date", I(45658)), { ok: true, value: "01/01/2025" });
  assert.deepStrictEqual(L.convert("money", "1.234.000"), { ok: true, value: "1234000" });
  assert.strictEqual(L.convert("number", "abc").ok, false);
});

test("chữ cột A..AZ", () => {
  assert.deepStrictEqual([0, 25, 26, 51, 52].map(L.letter), ["A", "Z", "AA", "AZ", "BA"]);
  assert.deepStrictEqual(["A", "Z", "AA", "AZ"].map(L.colIndex), [0, 25, 26, 51]);
});

const REAL = path.join(__dirname, "../golden/local/dien_mau/ds_thuoc.xlsx");
test("Excel thật (nếu có, không commit): tiêu đề, đoán cột, lọc theo Mã KCB", { skip: !fs.existsSync(REAL) }, () => {
  const R = TX.excel_reader;
  const wb = R.open_workbook(fs.readFileSync(REAL), "ds.xlsx");
  const grid = R.sheet_rows(wb, wb.sheets[0], {}).map((r) => r.map((c) => c.v));
  const hr = L.guessHeaderRow(grid, COLS);
  const map = L.guess(COLS, L.headers(grid, hr, []));
  for (const c of ["ten_thuoc", "so_luong", "don_gia", "thanh_tien", "co_so_y_te", "ma_kcb"]) assert.ok(map[c], `phải đoán được ${c}`);
  const all = L.apply(grid, { header_row: hr, map }, COLS);
  assert.ok(all.rows.length > 100);
  assert.ok(all.dropped.some((d) => d.reason === "dòng tổng cộng"));
  const kcb = all.rows[0].values.ma_kcb;
  const one = L.apply(grid, { header_row: hr, map, filters: [{ col: "ma_kcb", op: "=", value: kcb }] }, COLS);
  assert.ok(one.rows.length >= 1 && one.rows.length < all.rows.length);
  assert.ok(one.rows.every((x) => x.values.ma_kcb === kcb));
  const bad = one.rows.filter((x) => Object.keys(x.errors).length || x.warns.length);
  assert.deepStrictEqual(bad.map((x) => [x.excel_row, x.errors, x.warns]), [], "dòng thật phải sạch lỗi");
});
