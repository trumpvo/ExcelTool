// TX.fill_mask — che dữ liệu trước khi gửi AI (spec §5; task T051). Dữ liệu giả.
const test = require("node:test");
const assert = require("node:assert");
const TX = require("./load.cjs")({ groups: ["core"] });
const M = TX.fill_mask;

const KNOWN = [
  { value: "Công ty Cổ phần Dược phẩm Mẫu", type: "text", label: "Tên nhà thầu (Bên B)" },
  { value: "0312345678", type: "mst", label: "Mã số thuế Bên B" },
  { value: "0903 123 456", type: "phone", label: "Điện thoại Bên B" },
  { value: "123456789457", type: "money", label: "Giá hợp đồng" },
  { value: "12 Đường Số 1, Quận X", type: "text", label: "Địa chỉ Bên B" },
];

test("lớp 1: giá trị đã biết + biến thể (không dấu, hoa thường, khoảng trắng, số bỏ phân cách); cùng giá trị cùng mã", () => {
  const t = "[¶4] Bên B: CONG TY CO PHAN   DUOC PHAM MAU ‖ MST: 0312345678 ‖ ĐT: 0903.123.456\n" +
    "[¶9] Giá trị: 123.456.789.457 (bằng chữ …); công ty cổ phần dược phẩm mẫu cam kết. Địa chỉ: 12 đường số 1, quận X";
  const r = M.mask(t, { known: KNOWN });
  assert.ok(!/0312345678|0903|123\.456\.789|DUOC PHAM|dược phẩm mẫu|12 đường/i.test(r.text), r.text);
  assert.match(r.text, /Bên B: <TEN_1> ‖ MST: <MST_1> ‖ ĐT: <SDT_1>/);
  assert.match(r.text, /Giá trị: <TIEN_1> \(bằng chữ …\); <TEN_1> cam kết/);
  assert.match(r.text, /Địa chỉ: <DIACHI_1>/);
  assert.strictEqual(r.map["<MST_1>"], "0312345678");
  assert.strictEqual(r.map["<SDT_1>"], "0903.123.456");
  assert.deepStrictEqual(r.leaks, []);
  assert.match(r.text, /^\[¶4\]/, "mã đoạn giữ nguyên");
});

test("lớp 2: regex MST / CCCD / điện thoại / email / STK / tiền; không che chữ giữ chỗ và nhãn", () => {
  const t = "Mã số thuế: 0109876543-001; CCCD 001234567890; ĐT 0987654321; email a.b@vd.com.vn; " +
    "Số tài khoản: 1903 4567 8901; Tổng 5.000.000 đồng; Mã số thuế: (...); Điện thoại: ……; Gói 2; ngày 01/02/2026";
  const r = M.mask(t, {});
  assert.match(r.text, /Mã số thuế: <MST_1>;/);
  assert.match(r.text, /CCCD <CCCD_1>;/);
  assert.match(r.text, /ĐT <SDT_1>;/);
  assert.match(r.text, /email <EMAIL_1>;/);
  assert.match(r.text, /Số tài khoản: <STK_1>;/);
  assert.match(r.text, /Tổng <TIEN_1> đồng;/);
  assert.match(r.text, /Mã số thuế: \(\.\.\.\); Điện thoại: ……; Gói 2; ngày 01\/02\/2026$/);
});

test("lớp 3 (tắt mặc định): sau Ông/Bà, Đại diện, Địa chỉ, Chức vụ — bỏ qua chữ giữ chỗ", () => {
  const t = "[¶20] Đại diện: Ông Nguyễn Văn Mẫu ‖ Chức vụ: Giám đốc\n[¶21] Địa chỉ: ……\n[¶22] Bà Trần Thị B, chức vụ: Kế toán.";
  assert.strictEqual(M.mask(t, {}).text, t);
  const r = M.mask(t, { layer3: true });
  assert.match(r.text, /Đại diện: Ông <TEN_1> ‖ Chức vụ: <CHUCVU_1>/);
  assert.match(r.text, /Địa chỉ: ……/);
  assert.match(r.text, /Bà <TEN_2>, chức vụ: <CHUCVU_2>\./);
});

test("thoát <X_n> có sẵn; mã trùng giá trị; unmask + mã bịa", () => {
  const t = "Ghi chú <TEN_1> có sẵn; MST 0312345678 và 0312345678.";
  const r = M.mask(t, { known: KNOWN });
  assert.match(r.text, /Ghi chú ‹TEN_1› có sẵn; MST <MST_1> và <MST_1>\./);
  assert.deepStrictEqual(Object.keys(r.map), ["<MST_1>"]);
  const u = M.unmask("MST <MST_1> ‹TEN_1> <SO_9>", r.map);
  assert.strictEqual(u.text, "MST 0312345678 ‹TEN_1> <SO_9>");
  assert.deepStrictEqual(u.unknown, ["<SO_9>"]);
  assert.strictEqual(M.unmask("ghi ‹TEN_1›", r.map).text, "ghi <TEN_1>");
});

test("chốt chặn: detect trên bản đã che không còn gì; giá trị lọt -> leaks", () => {
  const r = M.mask("MST 0312345678", { known: KNOWN });
  assert.deepStrictEqual(M.detect(r.text, KNOWN), []);
  // văn bản đã che nhưng bị chèn lại giá trị (giả lập lỗi) -> detect thấy
  const leak = M.detect(r.text + " và 0903123456", KNOWN);
  assert.strictEqual(leak.length, 1);
  assert.strictEqual(leak[0].type, "SDT");
});

test("không che số ngắn / giá trị ngắn; nguyên từ", () => {
  const r = M.mask("Gói 1, mục 12, ABC.26.01, Công ty Mẫu Mới", { known: [{ value: "1", type: "number" }, { value: "ab", type: "text" },
    { value: "Mẫu", type: "text", label: "Tên" }] });
  assert.strictEqual(r.text, "Gói 1, mục 12, ABC.26.01, Công ty Mẫu Mới".replace("Mẫu", "<TEN_1>"));
});
