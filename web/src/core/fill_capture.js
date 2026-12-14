/* TX.fill_capture — tính vùng cắt ảnh trang 1 PDF (spec web/SPEC_DIEN_MAU.md §6.2; task T048). Thuần code, không DOM.
 *
 * Đầu vào: ảnh xám (Uint8Array w×h, 0 = đen) của trang 1 đã render, vùng hồ sơ {y0, y1, x0, x1} theo tỉ lệ trang.
 * Các bước:
 *   1. Vùng hồ sơ -> điểm ảnh.
 *   2. Dời mép trên/dưới trong ±1,5% chiều cao trang tới hàng ít điểm đen nhất (khe giữa 2 dòng chữ) — không cắt ngang dòng.
 *   3. Cắt sát: bỏ hàng/cột trắng ở 4 mép (hàng/cột có < 3 điểm đen), bỏ vết bẩn lẻ ở mép (dải nội dung < 6 px).
 *   4. Chừa lề 2,5% bề rộng trang mỗi bên = viền TRẮNG thêm vào (không lấy thêm chữ ngoài vùng: dòng kế bên không lọt vào).
 *   5. Kích thước ra: rộng 900 px, cao theo tỉ lệ.
 */
(function (TX) {
  "use strict";

  const DEFAULTS = { dark: 160, snap: 0.015, minDark: 3, minRun: 6, margin: 0.025, width: 900 };

  /** RGBA (ImageData.data) -> xám (luma BT.601, làm tròn). */
  function toGray(rgba, w, h) {
    const g = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (rgba[j] * 299 + rgba[j + 1] * 587 + rgba[j + 2] * 114 + 500) / 1000 | 0;
    return g;
  }

  /** Số điểm đen mỗi hàng (y0..y1-1) trong cột x0..x1-1. */
  function rowDark(gray, w, x0, x1, y0, y1, dark) {
    const out = new Int32Array(Math.max(0, y1 - y0));
    for (let y = y0; y < y1; y++) {
      let n = 0;
      for (let x = x0, i = y * w + x0; x < x1; x++, i++) if (gray[i] < dark) n++;
      out[y - y0] = n;
    }
    return out;
  }
  function colDark(gray, w, x0, x1, y0, y1, dark) {
    const out = new Int32Array(Math.max(0, x1 - x0));
    for (let y = y0; y < y1; y++) for (let x = x0, i = y * w + x0; x < x1; x++, i++) if (gray[i] < dark) out[x - x0]++;
    return out;
  }

  /** Dời mép y tới hàng ít điểm đen nhất trong [y-r, y+r]; hoà thì chọn hàng gần y nhất. */
  function snapEdge(gray, w, h, x0, x1, y, r, dark) {
    const a = Math.max(0, y - r), b = Math.min(h, y + r + 1);
    const rows = rowDark(gray, w, x0, x1, a, b, dark);
    let best = y, bn = Infinity;
    for (let k = 0; k < rows.length; k++) {
      const yy = a + k;
      if (rows[k] < bn || (rows[k] === bn && Math.abs(yy - y) < Math.abs(best - y))) { bn = rows[k]; best = yy; }
    }
    return best;
  }

  /** Khoảng [lo, hi) có nội dung theo mảng đếm: bỏ phần tử < minDark, bỏ dải lẻ ở 2 đầu ngắn hơn minRun. */
  function contentSpan(counts, minDark, minRun) {
    const bands = [];
    let s = -1;
    for (let i = 0; i <= counts.length; i++) {
      const on = i < counts.length && counts[i] >= minDark;
      if (on && s < 0) s = i;
      if (!on && s >= 0) { bands.push([s, i]); s = -1; }
    }
    while (bands.length > 1 && bands[0][1] - bands[0][0] < minRun) bands.shift();
    while (bands.length > 1 && bands[bands.length - 1][1] - bands[bands.length - 1][0] < minRun) bands.pop();
    if (!bands.length || (bands.length === 1 && bands[0][1] - bands[0][0] < minRun)) return null;
    return [bands[0][0], bands[bands.length - 1][1]];
  }

  /**
   * plan(gray, w, h, region, opts) -> { x, y, w, h (điểm ảnh trên trang), outW, outH, region (tỉ lệ sau chỉnh), empty }
   * empty = true: vùng không có nội dung (giữ nguyên vùng hồ sơ, để user thấy và kéo khung).
   */
  function plan(gray, w, h, region, opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    const R = { x0: 0.08, x1: 0.93, y0: 0, y1: 1, ...region };
    const clampX = (v) => Math.max(0, Math.min(w, Math.round(v))), clampY = (v) => Math.max(0, Math.min(h, Math.round(v)));
    let x0 = clampX(R.x0 * w), x1 = clampX(R.x1 * w), y0 = clampY(R.y0 * h), y1 = clampY(R.y1 * h);
    if (x1 - x0 < 2 || y1 - y0 < 2) throw new Error("Vùng cắt quá nhỏ.");
    const r = Math.round(o.snap * h);
    y0 = snapEdge(gray, w, h, x0, x1, y0, r, o.dark);
    y1 = snapEdge(gray, w, h, x0, x1, y1, r, o.dark);
    if (y1 - y0 < 2) y1 = Math.min(h, y0 + 2);
    const ys = contentSpan(rowDark(gray, w, x0, x1, y0, y1, o.dark), o.minDark, o.minRun);
    let cx0 = x0, cx1 = x1, cy0 = y0, cy1 = y1, empty = !ys;
    if (ys) {
      cy0 = y0 + ys[0]; cy1 = y0 + ys[1];
      const xs = contentSpan(colDark(gray, w, x0, x1, cy0, cy1, o.dark), o.minDark, o.minRun);
      if (xs) { cx0 = x0 + xs[0]; cx1 = x0 + xs[1]; } else empty = true;
    }
    const pad = empty ? 0 : Math.round(o.margin * w);
    const cw = cx1 - cx0, ch = cy1 - cy0;
    const outW = o.width, outH = Math.max(1, Math.round((ch + 2 * pad) * outW / (cw + 2 * pad)));
    return { x: cx0, y: cy0, w: cw, h: ch, pad, outW, outH, empty,
      region: { x0: cx0 / w, x1: cx1 / w, y0: cy0 / h, y1: cy1 / h } };
  }

  /** Thu nhỏ ảnh xám (vùng x,y,w,h + viền trắng pad) về outW×outH bằng trung bình ô (area average) -> Uint8Array.
   *  Điểm ngoài vùng (x,y,w,h) tính là trắng. */
  function resample(gray, w, rect, outW, outH) {
    const out = new Uint8Array(outW * outH);
    const pad = rect.pad || 0;
    const X0 = rect.x - pad, Y0 = rect.y - pad;
    const sx = (rect.w + 2 * pad) / outW, sy = (rect.h + 2 * pad) / outH;
    const inX = (x) => x >= rect.x && x < rect.x + rect.w, inY = (y) => y >= rect.y && y < rect.y + rect.h;
    for (let oy = 0; oy < outH; oy++) {
      const ya = Y0 + oy * sy, yb = ya + sy;
      for (let ox = 0; ox < outW; ox++) {
        const xa = X0 + ox * sx, xb = xa + sx;
        let sum = 0, area = 0;
        for (let y = Math.floor(ya); y < Math.ceil(yb); y++) {
          const fy = Math.min(yb, y + 1) - Math.max(ya, y);
          if (fy <= 0) continue;
          for (let x = Math.floor(xa); x < Math.ceil(xb); x++) {
            const fx = Math.min(xb, x + 1) - Math.max(xa, x);
            if (fx <= 0) continue;
            sum += (inY(y) && inX(x) ? gray[y * w + x] : 255) * fx * fy; area += fx * fy;
          }
        }
        out[oy * outW + ox] = area ? Math.round(sum / area) : 255;
      }
    }
    return out;
  }

  /** Ước token ảnh Claude ≈ rộng × cao / 750 (spec §6.2 đo ≈ /784). */
  const tokens = (w, h) => Math.ceil((w * h) / 750);

  TX.fill_capture = { DEFAULTS, toGray, rowDark, colDark, snapEdge, contentSpan, plan, resample, tokens };
})(globalThis.TX = globalThis.TX || {});
