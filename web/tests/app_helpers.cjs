// Tiện ích dùng chung cho test tầng app (web/tests/app_*.test.cjs). Không phải file test.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const WEB = path.resolve(__dirname, "..");
const ROOT = path.resolve(WEB, "..");
const PY = path.join(ROOT, ".venv", "bin", "python");

let _TX = null;
function loadTX() {
  if (!_TX) _TX = require("./load.cjs")({ groups: ["core", "app"], verbose: false, seed: "golden" });
  return _TX;
}

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), "txapp-")); }

/** Chạy web/tools/app_pyref.py; null nếu không có Python (.venv). */
function pyref(cmd) {
  if (!fs.existsSync(PY)) return null;
  const d = tmpdir();
  const f = path.join(d, "cmd.json");
  fs.writeFileSync(f, JSON.stringify(cmd));
  const r = spawnSync(PY, [path.join(WEB, "tools", "app_pyref.py"), f], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error("app_pyref.py lỗi:\n" + r.stderr);
  return JSON.parse(r.stdout);
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Dựng file .xlsx từ XML viết tay (để thử đúng các ca khó của openpyxl).
 *  spec = { sheets: [{name, xml}], shared: [xml của <si> bên trong], numFmts: [[id, code]], xfs: [numFmtId...],
 *           date1904 } -> Promise<Buffer> */
async function makeXlsx(spec) {
  const JSZip = globalThis.JSZip;
  const z = new JSZip();
  const sheets = spec.sheets;
  z.file("[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    (spec.shared ? `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` : "") +
    `</Types>`);
  z.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  z.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    (spec.date1904 ? `<workbookPr date1904="1"/>` : `<workbookPr/>`) +
    `<sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`);
  z.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") +
    `<Relationship Id="rId900" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    (spec.shared ? `<Relationship Id="rId901" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` : "") +
    `</Relationships>`);
  const nf = spec.numFmts || [];
  const xfs = spec.xfs || [0];
  z.file("xl/styles.xml", `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    (nf.length ? `<numFmts count="${nf.length}">${nf.map(([id, c]) => `<numFmt numFmtId="${id}" formatCode="${esc(c)}"/>`).join("")}</numFmts>` : "") +
    `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="${xfs.length}">${xfs.map((id) => `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0"${id ? ' applyNumberFormat="1"' : ""}/>`).join("")}</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  if (spec.shared) {
    z.file("xl/sharedStrings.xml", `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${spec.shared.length}" uniqueCount="${spec.shared.length}">` +
      spec.shared.map((x) => `<si>${x}</si>`).join("") + `</sst>`);
  }
  sheets.forEach((s, i) => {
    z.file(`xl/worksheets/sheet${i + 1}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
      `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main">${s.xml}</worksheet>`);
  });
  return await z.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

const ab = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

module.exports = { WEB, ROOT, PY, loadTX, tmpdir, pyref, makeXlsx, esc, ab };
