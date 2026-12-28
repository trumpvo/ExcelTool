// Nạp vendor + lõi vào global của Node (giống thẻ <script> trong trình duyệt), trả về globalThis.TX.
//   const TX = require("./load.cjs")({ groups: ["core"] })            // chỉ lõi
//   const TX = require("./load.cjs")({ groups: ["core", "app"] })     // lõi + tầng ứng dụng
//   const TX = require("./load.cjs")({ groups: ["core", "app"], seed: "golden" })  // master 748 sp của Python
// File chưa tồn tại thì BỎ QUA (các agent viết song song) — test của tầng nào tự kiểm tra hàm mình cần.
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const WEB = path.resolve(__dirname, "..");

module.exports = function load(opts = {}) {
  const groups = opts.groups || ["core"];
  const manifest = JSON.parse(fs.readFileSync(path.join(WEB, "src/manifest.json"), "utf8"));
  let files = [...manifest.vendor, ...groups.flatMap((g) => manifest[g] || [])];
  // seed: "golden" -> master 748 sp của Python (tests/fixtures/seed_golden.js) thay cho data/seed.js (68 sp "Full thầu")
  if (opts.seed === "golden") files = files.map((f) => (f === "data/seed.js" ? "tests/fixtures/seed_golden.js" : f));
  const missing = [];
  for (const rel of files) {
    const f = path.join(WEB, rel);
    if (!fs.existsSync(f)) { missing.push(rel); continue; }
    // Che module/exports/define/require: thư viện UMD (decimal.js, xlsx, exceljs) phải tự gắn vào global
    // như trong trình duyệt, không được nhận ra Node rồi export kiểu CommonJS.
    // xlsx.mini.min.js khai báo `var XLSX` ở cấp cao nhất -> trong hàm bọc nó thành biến cục bộ, nên đẩy ra global.
    const wrapped = "(function (module, exports, define, require) {" + fs.readFileSync(f, "utf8") +
      '\n;if (typeof XLSX !== "undefined" && !globalThis.XLSX) globalThis.XLSX = XLSX;\n})';
    vm.runInThisContext(wrapped, { filename: f }).call(globalThis);
  }
  if (missing.length && opts.verbose !== false) {
    console.warn("[load] chưa có (bỏ qua): " + missing.join(", "));
  }
  return globalThis.TX;
};
