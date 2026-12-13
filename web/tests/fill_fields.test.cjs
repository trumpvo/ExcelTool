// TX.fill_fields — kiểu trường, parse/format theo part, tiền bằng chữ, trường suy ra (spec §3.1, §3.3, §20.5; task T007).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const TX = require("./load.cjs")({ groups: ["core"], verbose: false });
const F = TX.fill_fields;

test("tiền bằng chữ — các quy tắc đọc số tiếng Việt", () => {
  const w = (n) => F.money_words(n);
  assert.strictEqual(w(0), "Không đồng");
  assert.strictEqual(w(5), "Năm đồng");
  assert.strictEqual(w(10), "Mười đồng");
  assert.strictEqual(w(11), "Mười một đồng");
  assert.strictEqual(w(15), "Mười lăm đồng");
  assert.strictEqual(w(21), "Hai mươi mốt đồng");
  assert.strictEqual(w(24), "Hai mươi tư đồng");
  assert.strictEqual(w(25), "Hai mươi lăm đồng");
  assert.strictEqual(w(14), "Mười bốn đồng", "sau 'mười' đọc 'bốn', không đọc 'tư'");
  assert.strictEqual(w(105), "Một trăm linh năm đồng");
  assert.strictEqual(w(110), "Một trăm mười đồng");
  assert.strictEqual(w(1000), "Một nghìn đồng");
  assert.strictEqual(w(1000005), "Một triệu không trăm linh năm đồng");
  assert.strictEqual(w(1234567), "Một triệu hai trăm ba mươi tư nghìn năm trăm sáu mươi bảy đồng");
  assert.strictEqual(w(1000000000), "Một tỷ đồng");
  assert.strictEqual(w("15024037084"),
    "Mười lăm tỷ không trăm hai mươi tư triệu không trăm ba mươi bảy nghìn không trăm tám mươi tư đồng");
  assert.strictEqual(w("123456789457"),
    "Một trăm hai mươi ba tỷ bốn trăm năm mươi sáu triệu bảy trăm tám mươi chín nghìn bốn trăm năm mươi bảy đồng");
  assert.strictEqual(w("1000000000000"), "Một nghìn tỷ đồng");
  assert.strictEqual(w(2000001), "Hai triệu không trăm linh một đồng");
  assert.throws(() => w(-1));
  assert.throws(() => w("1,5"), /số nguyên/);
});

test("đọc ngược chữ -> số (để checklist so số tiền bằng số với bằng chữ)", () => {
  for (const n of [0, 5, 14, 21, 24, 105, 1000005, 1234567, 1000000000, 15024037084, 123456789457]) {
    assert.strictEqual(F.words_to_money(F.money_words(n)), String(n), String(n));
  }
  assert.strictEqual(F.words_to_money("một triệu không trăm lẻ năm đồng chẵn"), "1000005", "'lẻ' = 'linh', bỏ 'chẵn'");
  assert.strictEqual(F.words_to_money("Hai mươi nhăm nghìn đồng"), "25000", "'nhăm' = 'lăm'");
  assert.strictEqual(F.words_to_money("Ba ngàn đồng"), "3000", "'ngàn' = 'nghìn'");
  assert.strictEqual(F.words_to_money("không biết"), null);
});

test("ngày: parse nhiều dạng, format theo part (NĐ 30/2020: ngày < 10 và tháng 1, 2 thêm số 0)", () => {
  for (const s of ["29/10/2026", "29-10-2026", "29.10.2026", "2026-10-29", "ngày 29 tháng 10 năm 2026", " 29 / 10 / 2026 "]) {
    assert.deepStrictEqual(F.parse("date", s), { ok: true, value: "29/10/2026" }, s);
  }
  assert.deepStrictEqual(F.parse("date", "4/11/2026"), { ok: true, value: "04/11/2026" });
  assert.deepStrictEqual(F.parse("date", 46325), { ok: true, value: "30/10/2026" }, "số serial Excel");
  assert.strictEqual(F.parse("date", "31/02/2026").ok, false);
  assert.strictEqual(F.parse("date", "abc").ok, false);
  assert.strictEqual(F.format("date", "04/11/2026", "full"), "04/11/2026");
  assert.strictEqual(F.format("date", "04/11/2026", "d"), "04");
  assert.strictEqual(F.format("date", "04/11/2026", "m"), "11");
  assert.strictEqual(F.format("date", "04/03/2026", "m"), "3", "tháng 3–12 không thêm 0");
  assert.strictEqual(F.format("date", "15/02/2026", "m"), "02", "tháng 1, 2 thêm 0");
  assert.strictEqual(F.format("date", "04/11/2026", "y"), "2026");
  assert.strictEqual(F.format("date", "04/11/2026", "text"), "ngày 04 tháng 11 năm 2026");
  assert.strictEqual(F.format("date", "15/01/2026", "text"), "ngày 15 tháng 01 năm 2026");
});

test("tiền và số", () => {
  for (const s of ["123.456.789.457", "123,456,789,457", "123 456 789 457", "123456789457", "123.456.789.457 VNĐ", "123.456.789.457đ"]) {
    assert.deepStrictEqual(F.parse("money", s), { ok: true, value: "123456789457" }, s);
  }
  assert.deepStrictEqual(F.parse("money", 1234567), { ok: true, value: "1234567" });
  assert.strictEqual(F.parse("money", "12,5").ok, false, "tiền VNĐ phải là số nguyên");
  assert.strictEqual(F.format("money", "123456789457", "num"), "123.456.789.457");
  assert.strictEqual(F.format("money", "123456789457", "full"), "123.456.789.457");
  assert.strictEqual(F.format("money", "1234567", "words"),
    "Một triệu hai trăm ba mươi tư nghìn năm trăm sáu mươi bảy đồng");
  assert.deepStrictEqual(F.parse("number", "36"), { ok: true, value: "36" });
  assert.deepStrictEqual(F.parse("number", "1.234"), { ok: true, value: "1234" });
  assert.deepStrictEqual(F.parse("number", "1,5"), { ok: true, value: "1.5" });
  assert.strictEqual(F.format("number", "1234", "full"), "1.234");
  assert.strictEqual(F.format("number", "1.5", "full"), "1,5");
  assert.strictEqual(F.parse("number", "x").ok, false);
});

test("chữ, MST, CCCD, điện thoại, email, enum", () => {
  assert.deepStrictEqual(F.parse("text", "  Công ty   ABC \n"), { ok: true, value: "Công ty ABC" });
  assert.strictEqual(F.format("text", "Công ty dược", "upper"), "CÔNG TY DƯỢC");
  assert.strictEqual(F.format("text", "a\nb", "full"), "a\nb", "giữ xuống dòng (điền thành w:br, G7)");
  assert.deepStrictEqual(F.parse("mst", "0301234567-001"), { ok: true, value: "0301234567-001" });
  assert.deepStrictEqual(F.parse("mst", "0301 234 567"), { ok: true, value: "0301234567" });
  assert.strictEqual(F.parse("mst", "12345").ok, false);
  assert.strictEqual(F.parse("cccd", "079 123 456 789").value, "079123456789");
  assert.strictEqual(F.parse("cccd", "12345").ok, false);
  assert.strictEqual(F.parse("phone", "0903 123 456").value, "0903123456");
  assert.strictEqual(F.parse("phone", "+84 903 123 456").value, "0903123456");
  assert.strictEqual(F.parse("phone", "028 3823 4567").value, "02838234567");
  assert.strictEqual(F.parse("phone", "123").ok, false);
  assert.strictEqual(F.parse("email", " A@B.vn ").value, "A@B.vn");
  assert.strictEqual(F.parse("email", "a@b").ok, false);
  assert.strictEqual(F.parse("enum", "Gói 1", { enum: ["Gói 1", "Gói 2"] }).ok, true);
  assert.strictEqual(F.parse("enum", "Gói 3", { enum: ["Gói 1", "Gói 2"] }).ok, false);
  assert.ok(F.parse("nope", "x").error, "kiểu lạ báo lỗi");
});

test("MST checksum chỉ là Cảnh báo (chưa kiểm với MST thật, spec §9)", () => {
  const issues = F.validate({ name: "mst", type: "mst" }, "0301234560");
  assert.ok(issues.every((i) => i.level !== "error"));
  assert.ok(F.validate({ name: "x", type: "date" }, "31/02/2026").some((i) => i.level === "error"));
  assert.deepStrictEqual(F.validate({ name: "x", type: "date", required: false }, ""), []);
  assert.ok(F.validate({ name: "x", type: "text", required: true }, "").some((i) => i.id === "required"));
});

test("part hợp lệ theo kiểu", () => {
  assert.deepStrictEqual(F.parts("date"), ["full", "d", "m", "y", "text"]);
  assert.deepStrictEqual(F.parts("money"), ["full", "num", "words"]);
  assert.deepStrictEqual(F.parts("text"), ["full", "upper"]);
  assert.deepStrictEqual(F.parts("mst"), ["full"]);
  assert.throws(() => F.format("date", "04/11/2026", "words"), /part/);
});

test("trường suy ra (derived) — danh sách hàm cố định", () => {
  const vals = { hd_so: "05/ABC 2026", qd_so: "99", hd_ngay_ky: "17/11/2026", thoi_gian_thang: "36",
    gia_hd: "1234567", ten: "Công ty dược" };
  const get = (n) => vals[n];
  assert.strictEqual(F.derive('concat(hd_so, " – QĐ ", qd_so)', get), "05/ABC 2026 – QĐ 99");
  assert.strictEqual(F.derive("money_words(gia_hd)", get), "Một triệu hai trăm ba mươi tư nghìn năm trăm sáu mươi bảy đồng");
  assert.strictEqual(F.derive("date_text(hd_ngay_ky)", get), "ngày 17 tháng 11 năm 2026");
  assert.strictEqual(F.derive("upper(ten)", get), "CÔNG TY DƯỢC");
  assert.strictEqual(F.derive("end_date(hd_ngay_ky, thoi_gian_thang)", get), "16/11/2029");
  assert.strictEqual(F.derive("end_date(d, n)", (k) => ({ d: "31/01/2026", n: "1" })[k]), "27/02/2026",
    "31/01 + 1 tháng = 28/02 (cuối tháng) − 1 ngày");
  assert.strictEqual(F.derive("today()", get, { today: "13/12/2026" }), "13/12/2026");
  assert.strictEqual(F.derive("sum(ds.thanh_tien)", get, { lists: { ds: [{ thanh_tien: "100" }, { thanh_tien: "250" }] } }), "350");
  assert.strictEqual(F.derive("concat(hd_so, \" – QĐ \", thieu)", get), null, "thiếu nguồn -> null");
  assert.throws(() => F.derive("eval(x)", get), /không hỗ trợ/);
  assert.deepStrictEqual(F.derive_inputs('concat(hd_so, " – QĐ ", qd_so)'), ["hd_so", "qd_so"]);
});

test("join: bỏ phần trống (cột Phụ lục ghép quy cách, dạng bào chế, đường dùng)", () => {
  const v = { a: "", b: "Viên nén", c: "Uống" };
  assert.strictEqual(F.derive('join(", ", a, b, c)', (k) => v[k]), "Viên nén, Uống");
  assert.strictEqual(F.derive('join(", ", a, x)', (k) => v[k]), null, "toàn trống -> null");
});

test("validate_fieldset bắt lỗi bộ trường", () => {
  const ok = { fields: [{ name: "a", type: "text", source: "pdf" }, { name: "b", type: "text", source: "derived", derive: "upper(a)" }],
    profiles: [{ id: "p", keys: { a: "a" }, required: ["a"], region: { y0: 0, y1: 0.3 } }] };
  assert.deepStrictEqual(F.validate_fieldset(ok), []);
  const bad = { fields: [{ name: "A-1", type: "xx", source: "pdf" }, { name: "b", type: "text", source: "derived", derive: "upper(zz)" },
    { name: "c", type: "text", source: "pdf" }],
  profiles: [{ id: "p", keys: { b: "k", q: "k" }, required: ["n"], region: { y0: 0.5, y1: 0.2 } }] };
  const errs = F.validate_fieldset(bad).join("\n");
  for (const s of ["a-z", "kiểu lạ", "trường không có \"zz\"", "trùng khoá ngắn", "không phải trường nguồn pdf",
    "\"n\" không có trong keys", "vùng cắt", "\"c\" nguồn pdf nhưng không thuộc hồ sơ nào"]) assert.ok(errs.includes(s), s);
});
