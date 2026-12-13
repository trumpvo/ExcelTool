// Fixture .docx trong tests/fixtures/docx/ phải đúng như web/tools/make_test_docx.mjs sinh ra (task T005).
// Sửa tool mà quên chạy lại -> test này đỏ. Chạy lại: .tools/node/bin/node web/tools/make_test_docx.mjs
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const WEB = path.resolve(__dirname, "..");

test("fixture docx khớp từng byte với make_test_docx.mjs", async () => {
  const { buildAll } = await import(pathToFileURL(path.join(WEB, "tools/make_test_docx.mjs")).href);
  const all = await buildAll();
  assert.ok(Object.keys(all).length >= 9);
  for (const [name, buf] of Object.entries(all)) {
    const f = path.join(WEB, "tests/fixtures/docx", name);
    assert.ok(fs.existsSync(f), `thiếu ${name} — chạy make_test_docx.mjs`);
    assert.ok(Buffer.compare(fs.readFileSync(f), buf) === 0, `${name} lệch với tool — chạy lại make_test_docx.mjs`);
  }
});
