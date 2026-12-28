#!/usr/bin/env node
// Sinh web/data/seed.js (master gốc của bản HTML) TỪ FILE EXCEL — dùng đúng bộ đọc master của app (TX.master_importer).
//
//   .tools/node/bin/node web/tools/make_seed_xlsx.cjs "<file.xlsx>" [--sheet "Full thầu"] [--start 3]
//
// Cột (bố cục sheet "Full thầu"): C Mã SP · D Tên SP · F Hoạt chất · G Nồng độ-Hàm lượng · P Dạng bào chế · Q Đường dùng.
// Giữ nguyên rule đặc thù + alias của seed hiện tại; tăng "version" để máy đã dùng bản cũ tự nâng master khi mở.
// Chỉ ghi TÊN file nguồn (không đường dẫn máy).
"use strict";
const fs = require("fs");
const path = require("path");
const WEB = path.resolve(__dirname, "..");
const TX = require(path.join(WEB, "tests", "load.cjs"))({ groups: ["core", "app"], verbose: false });

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const file = argv.find((a, i) => !a.startsWith("--") && !(i > 0 && argv[i - 1].startsWith("--")));
if (!file) { console.error("Thiếu file .xlsx"); process.exit(2); }
const SHEET = opt("--sheet", "Full thầu"), START = Number(opt("--start", 3));
const COLUMN_MAP = { ProductCode: "C", ProductName: "D", ActiveIngredient: "F", Strength: "G", DosageForm: "P", Route: "Q" };

const OUT = path.join(WEB, "data", "seed.js");
const old = (() => { const g = {}; new Function("globalThis", fs.readFileSync(OUT, "utf8"))(g); return g.TX_SEED; })();

const buf = fs.readFileSync(file);
const wb = TX.excel_reader.open_workbook(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length), path.basename(file));
const [rows, rejects] = TX.master_importer.read_master(wb, SHEET, START, COLUMN_MAP);
if (rejects.length) { console.error("Có dòng bị loại:", rejects.map((r) => `${r.SourceRow} ${r.Reason}`).join("; ")); process.exit(1); }
const products = rows.map((r) => ({ ProductCode: r.ProductCode, ProductName: r.ProductName, ActiveIngredient: r.ActiveIngredient ?? null,
  Strength: r.Strength ?? null, DosageForm: r.DosageForm ?? null, Route: r.Route ?? null, SourceRow: r.SourceRow }));

const seed = {
  version: Math.max(2, (old.version || 1) + 1),
  parser_version: TX.master_store.PARSER_VERSION,
  products,
  special_rules: old.special_rules,
  import_log: { ImportedAt: new Date().toISOString().replace(/\.\d+Z$/, "+00:00"), SheetName: SHEET, StartRow: START,
    RowsRead: rows.length, RowsInserted: rows.length, RowsSkipped: 0, SourceName: path.basename(file) },
  aliases: old.aliases || [],
  master_defaults: { sheet: SHEET, start_row: START, column_map: COLUMN_MAP, required: TX.master_importer.MASTER_REQUIRED.slice() },
};
fs.writeFileSync(OUT, "/* Sinh tự động bởi web/tools/make_seed_xlsx.cjs — không sửa tay. */\n" +
  `globalThis.TX_SEED = ${JSON.stringify(seed)};\n`, "utf8");
console.log(`${path.relative(path.dirname(WEB), OUT)}: ${products.length} sản phẩm (seed v${seed.version}), ${Math.round(fs.statSync(OUT).size / 1024)} KB`);
