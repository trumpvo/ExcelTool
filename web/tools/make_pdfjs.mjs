#!/usr/bin/env node
// Đóng gói PDF.js (pdfjs-dist, ES module) thành script thường để chạy trong file HTML mở bằng file://.
// Dùng bản LEGACY (có polyfill): bản thường dùng API rất mới (vd Math.sumPrecise) mà Safari 18 / Edge cũ chưa có.
//   .tools/node/bin/node web/tools/make_pdfjs.mjs
// Cần: .tools/npm có pdfjs-dist + esbuild (cd .tools/npm && npm install pdfjs-dist@<bản> esbuild@<bản>).
// Ra:
//   web/vendor/pdfjs.min.js         -> globalThis.pdfjsLib
//   web/vendor/pdfjs.worker.min.js  -> globalThis.TX_PDF_WORKER_SRC = "<mã worker>"
//     (file:// không cho nạp worker từ file riêng -> tạo Worker từ Blob của chuỗi này; không được thì chạy
//      worker ngay trên luồng chính qua globalThis.pdfjsWorker)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NPM = path.resolve(WEB, "..", ".tools", "npm");
const P = path.join(NPM, "node_modules", "pdfjs-dist");
const ver = JSON.parse(fs.readFileSync(path.join(P, "package.json"), "utf8")).version;
const esbuild = path.join(NPM, "node_modules", ".bin", "esbuild");
const out = (n) => path.join(WEB, "vendor", n);
// tên toàn cục thường + gán tường minh vào globalThis (đừng dùng --global-name=globalThis.x: esbuild sinh
// "var globalThis;" -> che mất globalThis thật khi script chạy trong hàm bọc / new Function)
const bundle = (entry, globalName) => execFileSync(esbuild, [path.join(P, "legacy", "build", entry), "--bundle", "--format=iife",
  `--global-name=${globalName}`, `--footer:js=globalThis.${globalName}=${globalName};`, "--minify", "--target=es2022",
  "--legal-comments=inline"], { maxBuffer: 64 << 20 }).toString();

const head = `/*! PDF.js ${ver} (pdfjs-dist) — Mozilla, Apache-2.0 — https://github.com/mozilla/pdf.js — đóng gói lại bằng web/tools/make_pdfjs.mjs */\n`;
fs.writeFileSync(out("pdfjs.min.js"), head + bundle("pdf.mjs", "pdfjsLib"));
const worker = bundle("pdf.worker.mjs", "pdfjsWorker");
fs.writeFileSync(out("pdfjs.worker.min.js"), head + "globalThis.TX_PDF_WORKER_SRC = " + JSON.stringify(worker) + ";\n");
for (const n of ["pdfjs.min.js", "pdfjs.worker.min.js"]) console.log(`web/vendor/${n}  ${(fs.statSync(out(n)).size / 1024).toFixed(0)} KB  (PDF.js ${ver})`);
