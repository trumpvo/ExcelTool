#!/usr/bin/env node
// So bản JS với "kết quả chuẩn" sinh từ Python (web/tools/make_golden.py).
//
//   .tools/node/bin/node web/tests/golden.cjs                 # mọi tầng, bộ công khai
//   .tools/node/bin/node web/tests/golden.cjs parse match     # chỉ vài tầng
//   .tools/node/bin/node web/tests/golden.cjs --local         # thêm bộ dữ liệu THẬT (web/golden/local)
//   .tools/node/bin/node web/tests/golden.cjs --max 50        # in tối đa 50 chỗ lệch mỗi tầng
//   .tools/node/bin/node web/tests/golden.cjs --id hsmt:17    # chỉ 1 case (in đầy đủ JSON hai bên)
//
// Tầng:
//   units       normalize.* + special_rules.members_of trên mọi chuỗi
//   tiering     tiering.classify
//   parse       parser.parse_row
//   master_norm master_normalizer.normalize_master trên master hạt giống
//   match_iso   matcher.match_row, đầu vào lấy TỪ GOLDEN (ParsedRow + bảng master của Python)
//               -> kiểm matcher độc lập với parser/normalizer của JS
//   match       đầu-cuối thuần JS: parse_row JS + normalize_master JS + match_row JS
//   alias       salt_alias_candidate, approve_aliases, rematch (đầu-cuối JS)
//   excel       (chỉ --local) excel_reader / master_importer đọc file thật
//
// So sánh: chỉ xét các khoá CÓ trong golden (JS có thêm khoá thì bỏ qua); số thực sai lệch <= 1e-9.
"use strict";
const fs = require("fs");
const path = require("path");
const load = require("./load.cjs");

const WEB = path.resolve(__dirname, "..");
const ROOT = path.resolve(WEB, "..");
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const MAX = Number(opt("--max", 15));
const ONLY_ID = opt("--id", null);
const ALL = ["units", "tiering", "parse", "master_norm", "match_iso", "match", "alias", "excel"];
const optVals = new Set([opt("--max"), opt("--id")].filter(Boolean));
const layers = argv.filter((a) => !a.startsWith("--") && !optVals.has(a));
const want = layers.length ? layers : ALL;
const TH_MATCH = 0.97, TH_REVIEW = 0.80;

const TX = load({ groups: want.includes("excel") ? ["core", "app"] : ["core"], verbose: false });
const P = (o) => TX.models.to_plain(o);
const read = (rel) => JSON.parse(fs.readFileSync(path.join(WEB, "golden", rel), "utf8"));
const has = (rel) => fs.existsSync(path.join(WEB, "golden", rel));

// ---------------------------------------------------------------- so sánh
function cmp(exp, act, p, diffs) {
  if (diffs.length > 400) return;
  if (exp === null) { if (act !== null && act !== undefined) diffs.push([p, exp, act]); return; }
  if (typeof exp === "number") {
    if (typeof act !== "number" || Math.abs(exp - act) > 1e-9) diffs.push([p, exp, act]);
    return;
  }
  if (typeof exp !== "object") { if (exp !== act) diffs.push([p, exp, act]); return; }
  if (Array.isArray(exp)) {
    if (!Array.isArray(act)) { diffs.push([p, exp, act]); return; }
    if (exp.length !== act.length) diffs.push([p + ".length", exp.length, act.length]);
    for (let i = 0; i < Math.min(exp.length, act.length); i++) cmp(exp[i], act[i], `${p}[${i}]`, diffs);
    return;
  }
  if (act === null || typeof act !== "object") { diffs.push([p, exp, act]); return; }
  for (const k of Object.keys(exp)) {
    if (!(k in act)) { diffs.push([`${p}.${k}`, exp[k], "<thiếu khoá>"]); continue; }
    cmp(exp[k], act[k], `${p}.${k}`, diffs);
  }
}

const short = (v) => { const s = JSON.stringify(v); return s && s.length > 160 ? s.slice(0, 157) + "..." : s; };
let failedLayers = 0, skippedLayers = 0, passedLayers = 0;
const skip = (msg) => { console.log(msg); skippedLayers++; };

function layer(name, items, fn, gate) {
  // items: [{id, label?, exp, ...}]; gate = tầng cha quyết định có chạy không (mặc định = name)
  if (!want.includes(gate || name)) return;
  let pass = 0, fail = 0, crash = 0;
  const shown = [];
  for (const it of items) {
    if (ONLY_ID && it.id !== ONLY_ID) continue;
    let act, diffs = [];
    try { act = fn(it); } catch (e) {
      crash++; fail++;
      if (shown.length < MAX) shown.push(`  ✗ ${it.id}  LỖI: ${e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : e}`);
      continue;
    }
    cmp(it.exp, act, "", diffs);
    if (!diffs.length) { pass++; continue; }
    fail++;
    if (ONLY_ID) {
      console.log(`--- ${it.id} expected:\n` + JSON.stringify(it.exp, null, 1) + `\n--- actual:\n` + JSON.stringify(act, null, 1));
    }
    if (shown.length < MAX) {
      shown.push(`  ✗ ${it.id}${it.label ? "  " + it.label : ""}`);
      for (const [p, e, a] of diffs.slice(0, 4)) shown.push(`      ${p || "(gốc)"}: python=${short(e)}  js=${short(a)}`);
      if (diffs.length > 4) shown.push(`      … ${diffs.length - 4} chỗ lệch nữa`);
    }
  }
  const total = pass + fail;
  console.log(`${fail ? "✗" : "✓"} ${name.padEnd(12)} ${pass}/${total} khớp${crash ? `  (${crash} lỗi chạy)` : ""}`);
  shown.forEach((l) => console.log(l));
  if (fail) failedLayers++; else if (total) passedLayers++; else skippedLayers++;
}

function need(...names) {
  for (const n of names) {
    const [mod, fn] = n.split(".");
    if (!TX[mod] || (fn && typeof (TX[mod][fn] || (TX[mod].MasterIndex && TX[mod].MasterIndex[fn])) === "undefined")) return n;
  }
  return null;
}

// ---------------------------------------------------------------- dữ liệu chung
function seedData() {
  // master 748 sp của Python (data/seed.js của bản web đã đổi sang 68 sp "Full thầu" từ 2026-12-28)
  const f = path.join(WEB, "tests", "fixtures", "seed_golden.js");
  const src = fs.readFileSync(f, "utf8");
  const g = {};
  new Function("globalThis", src)(g);
  return g.TX_SEED;
}

function runSet(dir, label) {
  const pre = dir ? dir + "/" : "";
  if (!has(pre + "cases.json")) { console.log(`(bỏ qua bộ ${label}: chưa có ${pre}cases.json)`); return; }
  console.log(`\n=== bộ ${label} (${pre || "web/golden/"}) ===`);
  const cases = read(pre + "cases.json");
  const byId = Object.fromEntries(cases.map((c) => [c.id, c]));
  const seed = seedData();

  // ---- units
  if (want.includes("units")) {
    const miss = need("normalize.clean_ws", "normalize.norm_key", "normalize.vn_latin_key", "normalize.base_key",
      "normalize.strip_salt", "normalize.find_quantities");
    if (miss) skip(`- units       (chưa có ${miss})`);
    else {
      const u = read(pre + "units.json");
      layer("units", Object.entries(u.strings).map(([s, exp]) => ({ id: JSON.stringify(s).slice(0, 60), exp, s })), (it) => ({
        clean_ws: TX.normalize.clean_ws(it.s), norm_key: TX.normalize.norm_key(it.s),
        vn_latin_key: TX.normalize.vn_latin_key(it.s), base_key: TX.normalize.base_key(it.s),
        strip_salt: TX.normalize.strip_salt(it.s), find_quantities: P(TX.normalize.find_quantities(it.s)),
      }));
      if (!need("special_rules.members_of")) {
        const items = Object.entries(u.members_of).map(([s, exp]) => ({ id: "members_of " + JSON.stringify(s).slice(0, 50), exp, s }));
        layer("units.members_of", items, (it) => TX.special_rules.members_of(it.s), "units");
      }
    }
  }

  // ---- tiering + parse
  const parse = has(pre + "parse.json") ? read(pre + "parse.json") : [];
  if (want.includes("tiering")) {
    if (need("tiering.classify")) skip("- tiering     (chưa có tiering.classify)");
    else layer("tiering", parse.map((x) => ({ id: x.id, exp: x.tier_classify, c: byId[x.id] })),
      (it) => TX.tiering.classify(it.c.ingredient, it.c.strength));
  }
  if (want.includes("parse")) {
    if (need("parser.parse_row", "models.to_plain")) skip("- parse       (chưa có parser.parse_row / models.to_plain)");
    else layer("parse", parse.map((x, i) => ({ id: x.id, exp: x.parsed, c: byId[x.id], i })),
      (it) => P(TX.parser.parse_row(it.i, it.c.source_row, it.c.ingredient, it.c.strength)));
  }

  // ---- master_norm (chỉ bộ công khai: master hạt giống)
  let jsTables = null;
  const mn = has("master_norm.json") ? read("master_norm.json") : null;
  const mnMissing = need("master_normalizer.normalize_master", "models.to_plain");
  if (!mnMissing) {
    try { jsTables = TX.master_normalizer.normalize_master(seed.products, seed.special_rules, {}); }
    catch (e) { jsTables = { error: e }; }
  }
  if (want.includes("master_norm") && !dir) {
    if (mnMissing) skip(`- master_norm (chưa có ${mnMissing})`);
    else if (jsTables.error) { console.log(`✗ master_norm LỖI: ${jsTables.error.stack}`); failedLayers++; }
    else {
      const items = [];
      for (const t of ["MasterIngredient", "MasterEquivalent", "MasterParseStatus", "MasterSpecialRule"]) {
        const key = (r) => [r.ProductCode, r.SeqNo, r.EqNo].filter((x) => x !== undefined).join("#");
        const act = new Map(P(jsTables.tables[t] || []).map((r) => [key(r), r]));
        const expKeys = new Set();
        for (const r of mn[t]) { expKeys.add(key(r)); items.push({ id: `${t}:${key(r)}`, exp: r, act: act.get(key(r)) || "<thiếu dòng>" }); }
        for (const [k, r] of act) if (!expKeys.has(k)) items.push({ id: `${t}:${k}`, exp: "<python không có dòng này>", act: r });
      }
      items.push({ id: "stats", exp: Object.fromEntries(Object.entries(mn.stats).filter(([k]) => k !== "reasons")), act: P(jsTables.stats) });
      layer("master_norm", items, (it) => it.act);
    }
  }

  // ---- match_iso: matcher trên đầu vào của Python
  const match = has(pre + "match.json") ? read(pre + "match.json") : [];
  const resJson = (r) => { const o = P(r); delete o.parsed; o.final_label = r.final_label(); o.to_row = P(r.to_row()); return o; };
  if (want.includes("match_iso") && mn) {
    const miss = need("matcher.match_row", "matcher.from_tables", "models.parsed_row_from_plain");
    if (miss) skip(`- match_iso   (chưa có ${miss})`);
    else {
      const idx = TX.matcher.MasterIndex.from_tables(seed.products, mn, [], seed.special_rules);
      const pById = Object.fromEntries(parse.map((x) => [x.id, x.parsed]));
      layer("match_iso", match.map((x) => ({ id: x.id, exp: x.result, c: byId[x.id] })),
        (it) => resJson(TX.matcher.match_row(TX.models.parsed_row_from_plain(pById[it.id]), idx, TH_MATCH, TH_REVIEW)));
    }
  }

  // ---- match + alias: đầu-cuối JS
  const e2eMissing = need("parser.parse_row", "matcher.match_row", "matcher.from_tables") || mnMissing;
  let jsResults = null, jsIdx = null;
  if ((want.includes("match") || want.includes("alias")) && !e2eMissing && jsTables && !jsTables.error) {
    jsIdx = TX.matcher.MasterIndex.from_tables(seed.products, jsTables.tables, [], seed.special_rules);
    jsResults = cases.map((c, i) => { try { return TX.matcher.match_row(TX.parser.parse_row(i, c.source_row, c.ingredient, c.strength), jsIdx, TH_MATCH, TH_REVIEW); } catch (e) { return e; } });
  }
  if (want.includes("match")) {
    if (!jsResults) skip(`- match       (chưa đủ: ${e2eMissing || "normalize_master lỗi"})`);
    else {
      const rById = Object.fromEntries(cases.map((c, i) => [c.id, jsResults[i]]));
      layer("match", match.map((x) => ({ id: x.id, exp: x.result, label: `[${byId[x.id].ingredient.slice(0, 40)} | ${byId[x.id].strength.slice(0, 30)}]` })),
        (it) => { const r = rById[it.id]; if (r instanceof Error) throw r; return resJson(r); });
    }
  }
  if (want.includes("alias") && has(pre + "alias.json")) {
    const miss = need("matcher.salt_alias_candidate", "alias_store.approve_aliases", "alias_store.rematch", "alias_store.alias_pairs_of");
    if (miss || !jsResults) skip(`- alias       (chưa đủ: ${miss || e2eMissing})`);
    else {
      const a = read(pre + "alias.json");
      const items = a.pairs.map((p) => ({ id: "salt_alias_candidate " + p.pair.join(" ~ "), exp: p.salt_alias_candidate, p }));
      layer("alias", items, (it) => TX.matcher.salt_alias_candidate(it.p.pair[0], it.p.pair[1]));
      const pairs = [];
      for (const r of jsResults) if (!(r instanceof Error)) for (const p of TX.alias_store.alias_pairs_of(r)) if (!pairs.some((q) => q[0] === p[0] && q[1] === p[1])) pairs.push(p);
      const rows = [];
      const nNew = TX.alias_store.approve_aliases(rows, pairs.filter((p) => TX.matcher.salt_alias_candidate(p[0], p[1])));
      layer("alias.store", [{ id: "approve_aliases", exp: { pairs: a.pairs.map((p) => p.pair), approved_new: a.approved_new, alias_rows: a.alias_rows } }],
        () => ({ pairs, approved_new: nNew, alias_rows: P(rows).sort((x, y) => (x.VariantNorm + "\x00" + x.MasterNorm < y.VariantNorm + "\x00" + y.MasterNorm ? -1 : 1)) }), "alias");
      const idx2 = TX.matcher.MasterIndex.from_tables(seed.products, jsTables.tables, rows, seed.special_rules);
      const after = TX.alias_store.rematch(idx2, jsResults.filter((r) => !(r instanceof Error)), TH_MATCH, TH_REVIEW);
      const aById = Object.fromEntries(cases.map((c, i) => [c.id, after[i]]));
      layer("alias.rematch", a.rematch.map((x) => ({ id: x.id, exp: x.result })), (it) => resJson(aById[it.id]), "alias");
    }
  }

  // ---- excel (dữ liệu thật)
  if (want.includes("excel") && dir === "local" && has("local/excel.json")) {
    const miss = need("excel_reader.list_sheets", "excel_reader.peek", "excel_reader.guess_columns", "excel_reader.read_rows", "master_importer.read_master");
    if (miss) { skip(`- excel       (chưa có ${miss})`); return; }
    const ex = read("local/excel.json");
    const files = { "HSMT.xlsx": "HSMT.xlsx", "Phạm vi cung cấp (2).xlsx": "Phạm vi cung cấp (2).xlsx", "products.xlsx": "products.xlsx" };
    const dl = process.env.TX_LOCAL_DIR || path.join(require("os").homedir(), "Downloads");
    const wbs = {};
    for (const name of Object.keys(files)) {
      const buf = fs.readFileSync(path.join(dl, name));
      wbs[name] = TX.excel_reader.open_workbook(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), name);
    }
    const items = [];
    for (const [name, e] of Object.entries(ex.inspect)) {
      items.push({ id: `${name} sheets`, exp: e.sheets, run: () => TX.excel_reader.list_sheets(wbs[name]) });
      for (const [s, v] of Object.entries(e.per_sheet)) {
        items.push({ id: `${name} [${s}] peek`, exp: v.peek, run: () => P(TX.excel_reader.peek(wbs[name], s, 12)) });
        items.push({ id: `${name} [${s}] guess_columns`, exp: v.guess_columns, run: () => P(TX.excel_reader.guess_columns(wbs[name], s)) });
      }
    }
    for (const [tag, r] of Object.entries(ex.read_rows)) {
      r.rows.forEach((row, i) => items.push({ id: `${tag} read_rows[${i}]`, exp: row, run: () => P(TX.excel_reader.read_rows(wbs[r.file], r.sheet, r.column_map, r.start_row))[i] }));
      items.push({ id: `${tag} read_rows.length`, exp: r.rows.length, run: () => TX.excel_reader.read_rows(wbs[r.file], r.sheet, r.column_map, r.start_row).length });
    }
    const m = ex.read_master;
    items.push({ id: "read_master", exp: { rows: m.rows, rejects: m.rejects.map(({ RawValues, ...x }) => x), stats: m.stats },
      run: () => { const [rows, rejects, stats] = TX.master_importer.read_master(wbs[m.file]); return P({ rows, rejects: rejects.map(({ RawValues, ...x }) => x), stats }); } });
    layer("excel", items, (it) => it.run());
  }
}

runSet("", "công khai (test Python + 748 dòng master)");
if (flag("--local")) runSet("local", "dữ liệu thật (HSMT + Phạm vi)");
console.log(`\nKẾT QUẢ: ${passedLayers} tầng khớp Python, ${failedLayers} tầng còn lệch, ${skippedLayers} tầng chưa chạy được`);
process.exit(failedLayers || skippedLayers ? 1 : 0);
