/* Khởi tạo không gian tên TX, cấu hình Decimal giống Python, và các hàm "giống Python" dùng chung.
 *
 * Mọi file lõi là "classic script" (KHÔNG dùng ES module: trình duyệt chặn module khi mở bằng file://).
 * Mỗi file theo mẫu:
 *
 *   (function (TX) {
 *     "use strict";
 *     const { Decimal, py } = TX;
 *     function norm_key(s) { ... }
 *     TX.normalize = { norm_key, ... };
 *   })(globalThis.TX);
 *
 * Cùng một file chạy được trong trình duyệt (thẻ <script>) và trong Node (tests/load.cjs nạp bằng vm).
 */
(function (root) {
  "use strict";
  const TX = root.TX || (root.TX = {});
  const D = root.Decimal;
  if (!D) throw new Error("Thiếu decimal.js — phải nạp vendor/decimal.min.js trước src/core/ns.js");
  // Python: decimal.getcontext() mặc định prec=28, ROUND_HALF_EVEN.
  // toExpNeg/toExpPos rộng để toString() không chuyển sang dạng mũ.
  TX.Decimal = D.clone({ precision: 28, rounding: D.ROUND_HALF_EVEN, toExpNeg: -40, toExpPos: 40 });
  TX.VERSION = "0.7.0-web";

  // ---------------------------------------------------------------------------
  // Lớp ký tự tương đương Python (re với str là Unicode-aware; JS thì KHÔNG, kể cả cờ u).
  // Dùng trong RegExp có cờ "u":  new RegExp(`[${py.WS}]+`, "u")
  //   Python \s  -> [${py.WS}]         (JS \s khác: có ﻿, thiếu \x1c-\x1f \x85)
  //   Python \w  -> [${py.W}]          (JS \w chỉ ASCII)
  //   Python \W  -> [^${py.W}]
  //   Python \d  -> \p{Nd}             (JS \d chỉ ASCII; dữ liệu thực tế chỉ có 0-9 nhưng giữ đúng nghĩa)
  //   Python \b  -> py.B               (JS \b chỉ ASCII: 'ố' bị coi là ngăn cách từ!)
  // ---------------------------------------------------------------------------
  const WS = "\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
  const W = "\\p{L}\\p{N}_";
  const B = `(?:(?<=[${W}])(?![${W}])|(?<![${W}])(?=[${W}]))`;
  const NB = `(?:(?<=[${W}])(?=[${W}])|(?<![${W}])(?![${W}]))`;   // Python \B
  const reWsAll = new RegExp(`^[${WS}]*$`, "u");

  function isspace(s) { return s.length > 0 && reWsAll.test(s); }

  function _stripSet(chars) {
    // chars === undefined/null -> khoảng trắng kiểu Python
    if (chars === undefined || chars === null) return (c) => isspace(c);
    const set = new Set(Array.from(chars));
    return (c) => set.has(c);
  }
  // Nhánh nhanh cho trường hợp phổ biến (không truyền chars): regex thay vì tách mảng ký tự.
  const reLWs = new RegExp(`^[${WS}]+`, "u"), reRWs = new RegExp(`[${WS}]+$`, "u");
  function lstrip(s, chars) {
    if (chars === undefined || chars === null) return s.replace(reLWs, "");
    const f = _stripSet(chars), a = Array.from(s);
    let i = 0; while (i < a.length && f(a[i])) i++;
    return a.slice(i).join("");
  }
  function rstrip(s, chars) {
    if (chars === undefined || chars === null) return s.replace(reRWs, "");
    const f = _stripSet(chars), a = Array.from(s);
    let j = a.length; while (j > 0 && f(a[j - 1])) j--;
    return a.slice(0, j).join("");
  }
  function strip(s, chars) { return rstrip(lstrip(s, chars), chars); }

  // str.split() không đối số: tách theo chuỗi khoảng trắng, bỏ phần rỗng
  const reWsRun = new RegExp(`[${WS}]+`, "u");
  function split_ws(s) { return s.split(reWsRun).filter((x) => x !== ""); }

  // ---------------------------------------------------------------------------
  // Định dạng số thực ĐÚNG như Python: f"{x:.2f}" và round(x, n) làm tròn GIÁ TRỊ NHỊ PHÂN CHÍNH XÁC,
  // hoà thì về số chẵn. Number.prototype.toFixed hoà thì lấy số LỚN hơn (0.625.toFixed(2) = "0.63",
  // Python ra "0.62").
  // ---------------------------------------------------------------------------
  function _exact(x) {           // x = m * 2^e  (m: BigInt, e: số nguyên)
    const dv = new DataView(new ArrayBuffer(8));
    dv.setFloat64(0, x);
    const hi = dv.getUint32(0), lo = dv.getUint32(4);
    const sign = hi >>> 31 ? -1n : 1n;
    const expBits = (hi >>> 20) & 0x7ff;
    let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
    let e;
    if (expBits === 0) e = -1074;
    else { mant |= 1n << 52n; e = expBits - 1075; }
    return { m: sign * mant, e };
  }
  function fixed(x, n) {
    if (!Number.isFinite(x)) return String(x);
    const { m, e } = _exact(x);
    const neg = m < 0n || Object.is(x, -0);
    let a = m < 0n ? -m : m;
    const p10 = 10n ** BigInt(n);
    let q;                                    // round(|x| * 10^n) half-even
    if (e >= 0) q = (a << BigInt(e)) * p10;
    else {
      const num = a * p10, sh = BigInt(-e);
      q = num >> sh;
      const rem = num - (q << sh), half = 1n << (sh - 1n);
      if (rem > half || (rem === half && (q & 1n) === 1n)) q += 1n;
    }
    let s = q.toString();
    if (n > 0) {
      s = s.padStart(n + 1, "0");
      s = s.slice(0, s.length - n) + "." + s.slice(s.length - n);
    }
    return (neg ? "-" : "") + s;
  }
  function round(x, n) { return Number(fixed(x, n)); }

  TX.py = { WS, W, B, NB, isspace, strip, lstrip, rstrip, split_ws, fixed, round };
})(globalThis);
