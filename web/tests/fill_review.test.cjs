// Bước "Duyệt bản điền" gộp chọn chỗ (S2) + duyệt (S3) — chốt 2026-12-14.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false });
const F = TX.fill;

const FS = { id: "rv", name: "rv", schema: 1, profiles: [], rules: [],
  fields: [{ name: "a", label: "A", type: "text", source: "user", required: true },
    { name: "ds", label: "DS", type: "list", source: "excel", required: false, columns: [{ name: "x", label: "X", type: "text" }] }] };
const sp = (id, o) => Object.assign({ id, kind: "inline", para: "¶1", start: 0, end: 1, quote: "x", before: "", field: "a", part: "full",
  action: "replace", origin: "ai", color: "green", flags: [], status: "pending" }, o);

test("autoAccept: nhận chỗ AI/nhớ/quét-có-trường không đỏ + dòng bảng đã ghép; để lại đỏ, quét không trường, mất vị trí, trường lạ", () => {
  const s = F.newSession("rv");
  s.state = "S2";
  s.spots = [sp("a1"), sp("a2", { color: "yellow", flags: ["loose"] }), sp("a3", { color: "red", flags: ["unknown_field"] }),
    sp("a4", { color: "red", flags: ["not_found"] }), sp("c1", { origin: "scan", color: "green", field: null }), sp("c2", { origin: "scan", color: "yellow" }), sp("m1", { origin: "memory" }),
    sp("a5", { field: null, action: "delete" }), sp("a6", { field: "khong_co" }), sp("u1", { origin: "user", status: "accepted" }),
    { id: "r1", kind: "row", status: "pending", list: "ds", cells: [{ c: 1, col: "x" }] },
    { id: "r2", kind: "row", status: "pending", list: null, cells: [{ c: 1, col: null }] }];
  assert.strictEqual(F.autoAccept(s, FS), 6);
  assert.deepStrictEqual(s.spots.filter((x) => x.status === "accepted").map((x) => x.id).sort(), ["a1", "a2", "a5", "c2", "m1", "r1", "u1"]);
  assert.strictEqual(s.decisions.at(-1).what, "spot.auto_accept");
});

test("reviewGate / finishReview: cần hết chỗ chờ + mọi chỗ đã nhận đánh dấu Đúng; xong thì S2 -> S4", () => {
  const s = F.newSession("rv");
  s.state = "S2";
  s.spots = [sp("a1", { status: "accepted" }), sp("c1", { origin: "scan" })];
  assert.match(F.reviewGate(s, FS).why, /chưa duyệt/);
  F.rejectPending(s);
  assert.match(F.reviewGate(s, FS).why, /Đúng/);
  assert.throws(() => F.finishReview(s, FS), /Đúng/);
  s.spots[0].reviewed = true;
  assert.deepStrictEqual(F.reviewGate(s, FS), { ok: true });
  assert.strictEqual(F.finishReview(s, FS), "S4");
  assert.deepStrictEqual(s.decisions.filter((d) => d.what === "state").map((d) => d.to), ["S3", "S4"]);
  // phiên cũ đang ở S3 vẫn qua được
  const o = F.newSession("rv"); o.state = "S3"; o.spots = [sp("a1", { status: "accepted", reviewed: true })];
  assert.strictEqual(F.finishReview(o, FS), "S4");
});
