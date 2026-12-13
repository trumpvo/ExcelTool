#!/usr/bin/env node
// Đóng gói 2 SDK AI (ES module) thành script thường để chạy trong file HTML mở bằng file:// (tab Điền mẫu, §1a CONTRACT).
//   .tools/node/bin/node web/tools/make_ai_sdk.mjs
// Cần: .tools/npm có @anthropic-ai/sdk, @google/genai, esbuild (cài khi user cho phép — task T041).
// Ra:
//   web/vendor/anthropic.min.js  -> globalThis.AnthropicSDK  (class Anthropic, có .APIError, .AuthenticationError…)
//   web/vendor/genai.min.js      -> globalThis.GoogleGenAI   (namespace @google/genai: .GoogleGenAI, .ApiError…)
//   Giấy phép: thêm khối vào web/vendor/THIRD_PARTY_LICENSES.txt (thay khối cũ nếu đã có).
// Chỉ ai_claude.js / ai_gemini.js được dùng 2 global này (CONTRACT §1a).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NPM = path.resolve(WEB, "..", ".tools", "npm");
const esbuild = path.join(NPM, "node_modules", ".bin", "esbuild");
const out = (n) => path.join(WEB, "vendor", n);
const pkg = (name) => {
  const dir = path.join(NPM, "node_modules", ...name.split("/"));
  const j = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const lic = ["LICENSE", "LICENSE.md", "LICENSE.txt"].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
  return { dir, version: j.version, license: j.license, homepage: j.homepage || (j.repository && (j.repository.url || j.repository)) || "",
    text: lic ? fs.readFileSync(lic, "utf8").trim() : "" };
};

// Nạp qua stdin: gán tường minh vào globalThis (không dùng --global-name=globalThis.x, xem make_pdfjs.mjs).
const bundle = (src) => execFileSync(esbuild, ["--bundle", "--format=iife", "--platform=browser", "--minify",
  "--target=es2020", "--legal-comments=none", "--log-level=warning", "--loader=js"],
  { input: src, cwd: NPM, maxBuffer: 64 << 20 }).toString();     // stdin: import được tìm từ cwd

const SDK = [
  { name: "@anthropic-ai/sdk", file: "anthropic.min.js", global: "AnthropicSDK",
    src: `import Anthropic from "@anthropic-ai/sdk"; globalThis.AnthropicSDK = Anthropic;` },
  { name: "@google/genai", file: "genai.min.js", global: "GoogleGenAI",
    src: `import * as G from "@google/genai"; globalThis.GoogleGenAI = G;` },
];

let licTxt = fs.readFileSync(out("THIRD_PARTY_LICENSES.txt"), "utf8");
for (const s of SDK) {
  const p = pkg(s.name);
  const head = `/*! ${s.name} ${p.version} — ${p.license} — ${p.homepage} — đóng gói lại bằng web/tools/make_ai_sdk.mjs; giấy phép: THIRD_PARTY_LICENSES.txt */\n`;
  fs.writeFileSync(out(s.file), head + bundle(s.src));
  const begin = `===== ${s.name} (web/vendor/${s.file}) =====`, end = `===== hết ${s.name} =====`;
  const block = `${begin}\n${s.name} ${p.version} — ${p.license}\n${p.homepage}\n\n${p.text || "(gói không kèm file LICENSE — xem package.json: " + p.license + ")"}\n${end}`;
  const i = licTxt.indexOf(begin), j = licTxt.indexOf(end);
  licTxt = i >= 0 && j > i ? licTxt.slice(0, i) + block + licTxt.slice(j + end.length) : licTxt.trimEnd() + "\n\n" + block + "\n";
  console.log(`web/vendor/${s.file}  ${(fs.statSync(out(s.file)).size / 1024).toFixed(0)} KB  (${s.name} ${p.version}, global ${s.global})`);
}
fs.writeFileSync(out("THIRD_PARTY_LICENSES.txt"), licTxt);
