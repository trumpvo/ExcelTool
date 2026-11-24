// So nhãn / màu / cảnh báo của web/src/ui/style.js với src/ui/style.py (Python là chuẩn).
//   .tools/node/bin/node --test web/tests/ui_style.test.cjs
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "../..");
const TX = require("./load.cjs")({ groups: ["core"], verbose: false });
vm.runInThisContext(fs.readFileSync(path.join(ROOT, "web/src/ui/style.js"), "utf8"), { filename: "style.js" });
const S = TX.ui.style;

const WARNS = ["COUNT_MISMATCH", "NO_QUANTITY", "NO_NAME", "NOT_A_NUMBER", "COLUMN_CONFLICT",
  "AMOUNT_FROM_STRENGTH_COLUMN", "SLASH_AMBIGUOUS", "AMBIGUOUS_MIXED_SEPARATOR", "AMBIGUOUS_3DIGIT_AFTER_COMMA",
  "TIER_D_NEEDS_REVIEW", "PACK_SIZE_EXTRACTED", "FREEFORM_ACCEPTED_BY_VALIDATION",
  "[SPECIAL_ANY_ONE] Chỉ cần 1 thành phần", "  NO_NAME  ", "", "Cảnh báo lạ"];
const FINALS = ["MATCH", "NO_MATCH", "ERROR", "TÌM THẤY TÊN – CẦN ĐÁNH GIÁ", "CHỜ XÁC NHẬN", "INPUT THIẾU THÔNG TIN",
  "ĐÃ XÁC NHẬN", "ĐÃ LOẠI", "ĐỂ SAU", "REVIEW", "lạ"];

function pythonExpected() {
  const py = path.join(ROOT, ".venv/bin/python");
  if (!fs.existsSync(py)) return null;
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(ROOT)})
from src.ui import style as s
d = json.loads(sys.stdin.read())
print(json.dumps({
  "order": s.STATUS_ORDER, "info": s.STATUS_INFO, "confirmed": s.CONFIRMED_BG, "rejected": s.REJECTED_BG,
  "status": {c: s.vn_status(c) for c in list(s.STATUS_INFO) + ["XYZ"]},
  "final": {f: s.vn_final(f) for f in d["finals"]},
  "warn": [s.vn_warning(w) for w in d["warns"]],
}, ensure_ascii=False))`;
  try {
    return JSON.parse(execFileSync(py, ["-c", code], { input: JSON.stringify({ finals: FINALS, warns: WARNS }),
      env: { ...process.env, QT_QPA_PLATFORM: "offscreen" } }).toString());
  } catch (e) {
    return null;
  }
}

test("style.js khớp style.py", (t) => {
  const exp = pythonExpected();
  if (!exp) { t.skip("không chạy được .venv/bin/python"); return; }
  assert.deepStrictEqual(S.STATUS_ORDER, exp.order);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(S.STATUS_INFO)), exp.info);
  assert.strictEqual(S.CONFIRMED_BG, exp.confirmed);
  assert.strictEqual(S.REJECTED_BG, exp.rejected);
  for (const [c, v] of Object.entries(exp.status)) assert.strictEqual(S.vn_status(c), v, c);
  for (const [f, v] of Object.entries(exp.final)) assert.strictEqual(S.vn_final(f), v, f);
  assert.deepStrictEqual(WARNS.map(S.vn_warning), exp.warn);
});

test("mã trạng thái trùng TX.models", () => {
  const M = TX.models;
  assert.deepStrictEqual(S.STATUS_ORDER, [M.ST_MATCH, M.ST_REVIEW, M.ST_NO_MATCH, M.ST_ERROR]);
  // 6 trạng thái lõi đều có nhãn/màu; 2 trạng thái gộp hiển thị theo nhóm đích
  for (const st of [M.ST_MATCH, M.ST_REVIEW, M.ST_FOUND, M.ST_INCOMPLETE, M.ST_NO_MATCH, M.ST_ERROR]) assert.ok(S.STATUS_INFO[st], st);
  const r = (status, review_decision = null) => ({ status, review_decision });
  assert.strictEqual(S.view_status(r(M.ST_FOUND)), M.ST_REVIEW);
  assert.strictEqual(S.view_status(r(M.ST_INCOMPLETE)), M.ST_NO_MATCH);
  assert.strictEqual(S.view_status(r(M.ST_FOUND, "ACCEPT")), M.ST_MATCH);
  assert.strictEqual(S.view_status(r(M.ST_REVIEW, "REJECT")), M.ST_NO_MATCH);
});
