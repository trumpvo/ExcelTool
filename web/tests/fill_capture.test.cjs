// TX.fill_capture — tính vùng cắt ảnh trang 1 (spec §6.2, task T048) trên ảnh xám tự dựng.
const test = require("node:test");
const assert = require("node:assert");
const TX = require("./load.cjs")({ groups: ["core"] });
const C = TX.fill_capture;

/** Trang trắng w×h; lines = [[y0, y1, x0, x1]] tô đen (dòng chữ giả, mỗi hàng đen đủ dày). */
function page(w, h, lines, specks = []) {
  const g = new Uint8Array(w * h).fill(255);
  for (const [y0, y1, x0, x1] of lines) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if ((x + y) % 3) g[y * w + x] = 0;
  for (const [y, x] of specks) g[y * w + x] = 0;
  return g;
}

test("dời mép tới khe trắng giữa 2 dòng, không cắt ngang dòng", () => {
  const w = 400, h = 1000;
  const g = page(w, h, [[100, 130, 60, 340], [150, 180, 60, 340], [200, 230, 60, 340]]);
  // mép dưới vùng hồ sơ rơi giữa dòng 2 (y=160); ±1,5% = 15 px -> khe 180..199 không với tới, khe 130..149 với tới
  const y = C.snapEdge(g, w, h, 40, 360, 160, 15, 160);
  assert.ok(y >= 145 && y < 150, String(y));
  const p = C.plan(g, w, h, { y0: 0.05, y1: 0.16, x0: 0.1, x1: 0.9 }, { width: 200, margin: 0.025 });
  assert.strictEqual(p.y, 100);
  assert.strictEqual(p.y + p.h, 130, "dòng 2 bị cắt ngang -> bỏ hẳn");
  assert.deepStrictEqual([p.x, p.x + p.w], [60, 340]);
  assert.strictEqual(p.pad, 10);
  assert.strictEqual(p.outW, 200);
  assert.strictEqual(p.outH, Math.round((30 + 20) * 200 / (280 + 20)));
});

test("cắt sát: bỏ vết bẩn lẻ ở mép (dải < 6 px), hàng < 3 điểm đen", () => {
  const w = 400, h = 1000;
  const g = page(w, h, [[300, 340, 80, 300]], [[260, 200], [261, 200]]);
  for (let y = 270; y < 274; y++) for (let x = 100; x < 140; x++) g[y * w + x] = 0;    // vết 4 px cao
  const p = C.plan(g, w, h, { y0: 0.25, y1: 0.36 }, { width: 300 });
  assert.deepStrictEqual([p.y, p.y + p.h, p.x, p.x + p.w], [300, 340, 80, 300]);
  assert.deepStrictEqual(C.contentSpan(Int32Array.from([0, 5, 5, 0, 0, 9, 9, 9, 9, 9, 9, 9, 0, 2]), 3, 6), [5, 12]);
  assert.strictEqual(C.contentSpan(Int32Array.from([0, 0, 1, 2]), 3, 6), null);
});

test("vùng trắng -> empty, giữ vùng hồ sơ (user kéo khung)", () => {
  const w = 300, h = 600;
  const p = C.plan(page(w, h, []), w, h, { y0: 0.1, y1: 0.3, x0: 0.1, x1: 0.9 }, { width: 900 });
  assert.strictEqual(p.empty, true);
  assert.strictEqual(p.pad, 0);
  assert.deepStrictEqual([p.x, p.w], [30, 240]);
});

test("thu nhỏ: viền là trắng, nội dung đen giữ đen; xám từ RGBA", () => {
  const w = 100, h = 100;
  const g = new Uint8Array(w * h).fill(0);                         // cả trang đen
  const rect = { x: 20, y: 20, w: 40, h: 40, pad: 10 };
  const out = C.resample(g, w, rect, 30, 30);                       // 60 px -> 30 px
  assert.strictEqual(out[0], 255, "góc = viền trắng (không lấy trang ngoài vùng)");
  assert.strictEqual(out[15 * 30 + 15], 0);
  assert.strictEqual(out[2 * 30 + 15], 255, "viền trên trắng");
  assert.deepStrictEqual(Array.from(C.toGray(Uint8ClampedArray.from([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]), 3, 1)), [255, 0, 76]);
  assert.strictEqual(C.tokens(900, 418), 502);
});
