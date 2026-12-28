// TX.fill — máy trạng thái phiên S0..S6 + cổng duyệt + lưu/khôi phục phiên + giới hạn G5 (spec §1, §11; task T012).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const F = TX.fill;

const FS = { fields: [
  { name: "a", type: "text", source: "pdf", required: true },
  { name: "b", type: "text", source: "user", required: false },
  { name: "c", type: "text", source: "derived", derive: "upper(a)", required: true },
  { name: "ds", type: "list", source: "excel", required: true, columns: [] },
] };

test("cổng duyệt từng bước, không bước nào tự chuyển", () => {
  const s = F.newSession("x");
  assert.strictEqual(s.state, "S0");
  assert.match(F.can_advance(s, FS).why, /Chưa chọn file Word/);
  s.template = { name: "m.docx", sha256: "h", confirmed: false };
  assert.match(F.can_advance(s, FS).why, /Chưa xác nhận/);
  s.template.confirmed = true;
  assert.strictEqual(F.advance(s, FS), "S1");

  // S1: trường required phải có giá trị không pending; derived không cần duyệt; list phải approved
  let g = F.can_advance(s, FS);
  assert.deepStrictEqual(g.pending, ["a", "ds"]);
  s.values.a = { field: "a", value: "1", status: "pending" };
  s.values.b = { field: "b", value: "x", status: "pending" };
  assert.deepStrictEqual(F.can_advance(s, FS).pending, ["a", "b", "ds"], "trường không bắt buộc mà có giá trị vẫn phải duyệt");
  s.values.a.status = "confirmed"; s.values.b.status = "edited";
  s.lists.push({ field: "ds", approved: true });
  assert.throws(() => F.advance(F.newSession(), FS), /Chưa chọn/);
  assert.strictEqual(F.advance(s, FS), "S2");

  // S2: không còn spot pending, spot accepted phải có trường, ít nhất 1 spot accepted
  assert.match(F.can_advance(s, FS).why, /Chưa có chỗ điền/);
  s.spots = [{ id: "s1", status: "pending", field: "a" }, { id: "s2", status: "accepted", field: null }, { id: "s3", status: "rejected" }];
  assert.deepStrictEqual(F.can_advance(s, FS).pending, ["s1"]);
  s.spots[0].status = "accepted";
  assert.deepStrictEqual(F.can_advance(s, FS).pending, ["s2"]);
  s.spots[1].field = "b";
  assert.strictEqual(F.advance(s, FS), "S3");

  // S3: mọi spot accepted đã đánh dấu Đúng
  assert.deepStrictEqual(F.can_advance(s, FS).pending, ["s1", "s2"]);
  s.spots[0].reviewed = true; s.spots[1].reviewed = true;
  assert.strictEqual(F.advance(s, FS), "S4");

  // S4: checklist không còn lỗi (hoặc user chọn "Vẫn xuất")
  assert.match(F.can_advance(s, FS).why, /Chưa chạy checklist/);
  s.checklist = [{ id: "complete", level: "error" }, { id: "stale", level: "warn" }];
  assert.deepStrictEqual(F.can_advance(s, FS).pending, ["complete"]);
  s.force_export = true;
  assert.strictEqual(F.advance(s, FS), "S5");
  assert.match(F.can_advance(s, FS).why, /Chưa xuất/);
  s.output = { name: "o.docx" };
  assert.strictEqual(F.advance(s, FS), "S6");
  assert.deepStrictEqual(s.decisions.filter((d) => d.what === "state").map((d) => d.to), ["S1", "S2", "S3", "S4", "S5", "S6"]);
});

test("quay lui xoá kết quả các bước sau", () => {
  const s = F.newSession();
  Object.assign(s, { state: "S4", values: { a: { value: "1", status: "confirmed" } }, lists: [{ field: "ds", approved: true }],
    spots: [{ id: "s1", status: "accepted", reviewed: true }], checklist: [] });
  assert.deepStrictEqual(F.back_loss(s, "S2"), ["đánh dấu duyệt bản điền", "kết quả checklist"]);
  F.back(s, "S2");
  assert.strictEqual(s.state, "S2");
  assert.strictEqual(s.spots[0].reviewed, undefined);
  assert.strictEqual(s.checklist, null);
  assert.strictEqual(s.spots.length, 1, "chỗ điền đã duyệt (bước 3) vẫn giữ");
  F.back(s, "S0");
  assert.deepStrictEqual([s.values, s.spots, s.lists[0].approved], [{}, [], false]);
  assert.throws(() => F.back(s, "S1"), /Không quay về/);
});

test("giới hạn G5", () => {
  assert.deepStrictEqual(F.check_limits({ pdfs: 3, wordBytes: 1e6, excelBytes: 0, rows: 100 }), []);
  const e = F.check_limits({ pdfs: 21, wordBytes: 25 * 1048576, excelBytes: 21 * 1048576, rows: 2001 });
  assert.strictEqual(e.length, 4);
  assert.match(e[0], /Tối đa 20 file PDF/);
});

test("lưu / khôi phục phiên; nơi lưu không phải IndexedDB thì không giữ bytes", async () => {
  await TX.store.open({ prefer: "memory" });
  const s = F.newSession("hd_thuoc_ttms");
  s.state = "S1";
  const r = await F.saveSession(s, { word: new Uint8Array([1, 2, 3]) });
  assert.deepStrictEqual(r, { savedBytes: false, backend: "memory" });
  const back = F.loadSession();
  assert.strictEqual(back.session.state, "S1");
  assert.strictEqual(back.blobs.word, null);
  assert.ok(!("fill.session" in TX.store.snapshot()), "phiên không vào file sao lưu");
  await TX.store.set("fill.session", { session: { schema: "khac/9" } });
  assert.strictEqual(F.loadSession(), null, "schema lạ -> bỏ");
  await F.clearSession();
  assert.strictEqual(F.loadSession(), null);
  const u8 = new Uint8Array(70000).map((_, i) => i % 251);
  assert.deepStrictEqual(F._unb64(F._b64(u8)), u8);
});

test("bộ trường: bộ có sẵn + bộ user lưu (cùng id thì bộ user thắng)", async () => {
  await TX.store.open({ prefer: "memory" });
  assert.strictEqual(F.fieldset("hd_thuoc_ttms").name, "Hợp đồng cung cấp thuốc (TTMS, đàm phán giá)");
  await TX.store.set("fill.fieldsets", { fieldsets: [{ id: "hd_thuoc_ttms", name: "Bản của tôi", fields: [] }] });
  assert.strictEqual(F.fieldset("hd_thuoc_ttms").name, "Bản của tôi");
  assert.strictEqual(F.fieldsets().length, 1);
});

test("đoán hồ sơ PDF theo tên file (mẫu thật)", () => {
  const fs = TX.fill_presets.fieldsets[0];
  assert.strictEqual(F.guess_profile("QĐ_99_100_ABC Goi 1.pdf", fs), "qd_phe_duyet");
  assert.strictEqual(F.guess_profile("CV 1234.ABC.NVD- Thu chap thuan G1.pdf", fs), "thu_chap_thuan");
  assert.strictEqual(F.guess_profile("012026-01TTK-ĐPG-NCC_20261101_77_Thoa thuan khung.pdf", fs), "thoa_thuan_khung");
  assert.strictEqual(F.guess_profile("Thỏa thuận khung số 5.pdf", fs), "thoa_thuan_khung");
  assert.strictEqual(F.guess_profile("bang_ke.pdf", fs), null);
});

test("pdf_info: số trang, sha256 (không đọc chữ cả file)", async () => {
  const path = require("path"), fsys = require("fs");
  const info = await F.pdf_info(fsys.readFileSync(path.join(__dirname, "fixtures/unicode.pdf")), "unicode.pdf");
  assert.strictEqual(info.pages, 6);
  assert.match(info.sha256, /^[0-9a-f]{64}$/);
  await assert.rejects(F.pdf_info(Buffer.from("not a pdf"), "x.pdf"), /Không mở được file PDF/);
});

test("log ghi thẳng vào thư mục đã chọn, không hỏi; chưa chọn / không cho quyền -> báo để tải về", async () => {
  const real = TX.fill.logDir;
  const files = {};
  const mk = (perm, ask) => ({ name: "LogDienMau", async queryPermission() { return perm; }, async requestPermission() { return ask; },
    async getFileHandle(n, o) { assert.ok(o && o.create); return { async createWritable() { let b = ""; return { async write(t) { b += t; }, async close() { files[n] = b; } }; } }; } });
  try {
    TX.fill.logDir = () => null;
    assert.deepStrictEqual(await TX.fill.writeToLogDir("a.json", "{}"), { ok: false, why: "none" });
    TX.fill.logDir = () => mk("granted");
    assert.deepStrictEqual(await TX.fill.writeToLogDir("a.json", '{"x":1}'), { ok: true, folder: "LogDienMau" });
    assert.strictEqual(files["a.json"], '{"x":1}');
    TX.fill.logDir = () => mk("prompt", "granted");
    assert.ok((await TX.fill.writeToLogDir("b.json", "{}")).ok);
    TX.fill.logDir = () => mk("prompt", "denied");
    assert.deepStrictEqual(await TX.fill.writeToLogDir("c.json", "{}"), { ok: false, why: "denied", folder: "LogDienMau" });
    assert.ok(!("c.json" in files));
  } finally { TX.fill.logDir = real; }
});
