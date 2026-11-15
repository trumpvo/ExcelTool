#!/usr/bin/env node
// Build bản HTML.
//   .tools/node/bin/node web/build.mjs          -> web/index.html (dev: nạp từng file) + web/dist/ToolExcel.html (1 file)
//   .tools/node/bin/node web/build.mjs --dev    -> chỉ web/index.html
//
// Khung trang: web/src/ui/shell.html, có 3 chỗ đánh dấu:  <!--@CSS-->  <!--@SCRIPTS-->  @VERSION@
// Thứ tự file: web/src/manifest.json (vendor -> core -> app -> ui).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const WEB = path.dirname(fileURLToPath(import.meta.url));
const devOnly = process.argv.includes("--dev");
const manifest = JSON.parse(fs.readFileSync(path.join(WEB, "src/manifest.json"), "utf8"));
const shell = fs.readFileSync(path.join(WEB, "src/ui/shell.html"), "utf8");
const scripts = [...manifest.vendor, ...manifest.core, ...manifest.app, ...manifest.ui];
const css = manifest.css;

const missing = [...scripts, ...css].filter((f) => !fs.existsSync(path.join(WEB, f)));
if (missing.length) {
  console.error("THIẾU file (manifest.json liệt kê nhưng chưa có):\n  " + missing.join("\n  "));
  if (!devOnly) process.exit(1);
}
const present = (list) => list.filter((f) => fs.existsSync(path.join(WEB, f)));

// ---------- dev ----------
const version = JSON.parse(fs.readFileSync(path.join(WEB, "package.json"), "utf8")).version;
const devHtml = shell
  .replace("<!--@CSS-->", present(css).map((f) => `<link rel="stylesheet" href="${f}">`).join("\n"))
  .replace("<!--@SCRIPTS-->", present(scripts).map((f) => `<script src="${f}"></script>`).join("\n"))
  .replaceAll("@VERSION@", version + "-dev");
fs.writeFileSync(path.join(WEB, "index.html"), devHtml);
console.log("web/index.html (dev)");
if (devOnly) process.exit(0);

// ---------- dist: 1 file ----------
const h = crypto.createHash("sha256");
const inlineJs = (f) => {
  const src = fs.readFileSync(path.join(WEB, f), "utf8");
  h.update(f).update(src);
  // '</script' trong mã sẽ đóng thẻ sớm -> '<\/script' (hợp lệ cả trong chuỗi lẫn regex)
  const safe = src.replace(/<\/(script)/gi, "<\\/$1");
  if (/<!--/.test(safe) && /<script/i.test(safe)) console.warn(`  cảnh báo: ${f} có '<!--' và '<script' — kiểm tra trang có chạy đúng`);
  return `<script>/* ${f} */\n${safe}\n</script>`;
};
const inlineCss = (f) => {
  const src = fs.readFileSync(path.join(WEB, f), "utf8");
  h.update(f).update(src);
  return `<style>/* ${f} */\n${src.replace(/<\/(style)/gi, "<\\/$1")}\n</style>`;
};
const cssBlock = css.map(inlineCss).join("\n");
const jsBlock = scripts.map(inlineJs).join("\n");
const build = `${version} · ${new Date().toISOString().slice(0, 10)} · ${h.digest("hex").slice(0, 12)}`;
const html = shell
  .replace("<!--@CSS-->", () => cssBlock)
  .replace("<!--@SCRIPTS-->", () => jsBlock)
  .replaceAll("@VERSION@", build);
fs.mkdirSync(path.join(WEB, "dist"), { recursive: true });
const out = path.join(WEB, "dist", "ToolExcel.html");
fs.writeFileSync(out, html);
console.log(`web/dist/ToolExcel.html  ${(fs.statSync(out).size / 1048576).toFixed(2)} MB  (${build})`);
