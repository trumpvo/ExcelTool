#!/usr/bin/env node
// Dựng file .docx giả cho test tab Điền mẫu (spec web/SPEC_DIEN_MAU.md §15.1, task T005).
//   .tools/node/bin/node web/tools/make_test_docx.mjs        -> ghi web/tests/fixtures/docx/*.docx
//
// XML viết tay + JSZip (vendor) vì .venv không có python-docx. Dữ liệu hoàn toàn bịa, KHÔNG dùng dữ liệu thật.
// Ngày giờ trong zip cố định -> chạy lại ra đúng từng byte (test round-trip so byte được).
// Mỗi fixture nhắm vào 1 nhóm tình huống của docx_xml / docx_gate / fill_spots / fill_apply.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const JSZip = require(path.join(WEB, "vendor/jszip.min.js"));
const OUT = path.join(WEB, "tests/fixtures/docx");
const DATE = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));

// ------------------------------------------------------------------ XML nhỏ
const NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const ROOT_NS = `xmlns:wpc="http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas" ` +
  `xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ` +
  `xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="${NS_R}" ` +
  `xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w10="urn:schemas-microsoft-com:office:word" ` +
  `xmlns:w="${NS_W}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" ` +
  `xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ` +
  `xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" mc:Ignorable="w14"`;
const XML_HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n`;

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const FONT = `<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>`;
// Thứ tự phần tử con của w:rPr theo schema (CT_RPr) — Word kiểm thứ tự này.
const RPR_ORDER = ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow",
  "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz", "szCs",
  "highlight", "u", "effect", "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath"];
const rprSorted = (xml) => (xml.match(/<w:[A-Za-z]+[^>]*\/>/g) || [])
  .sort((a, b) => RPR_ORDER.indexOf(/^<w:([A-Za-z]+)/.exec(a)[1]) - RPR_ORDER.indexOf(/^<w:([A-Za-z]+)/.exec(b)[1])).join("");
/** Run chữ. rpr = chuỗi XML con của w:rPr (không gồm thẻ bọc). Mọi run khai font (như file Word thật). */
const r = (text, rpr = "") =>
  `<w:r><w:rPr>${rprSorted(FONT + rpr + `<w:sz w:val="26"/>`)}</w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
const B = "<w:b/>";
const HL = `<w:highlight w:val="yellow"/>`;
const U = `<w:u w:val="single"/>`;
const RED = `<w:color w:val="FF0000"/>`;
const p = (body, ppr = "") => `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ""}${body}</w:p>`;
const H = (lvl, text) => p(r(text, B), `<w:pStyle w:val="Heading${lvl}"/>`);
const tc = (body, w = 1500, extra = "") =>
  `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${extra}</w:tcPr>${body}</w:tc>`;
const tr = (...cells) => `<w:tr>${cells.join("")}</w:tr>`;
const tbl = (cols, ...rows) =>
  `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr>` +
  `<w:tblGrid>${cols.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${rows.join("")}</w:tbl>`;
const SECT = (refs = "") =>
  `<w:sectPr>${refs}<w:pgSz w:w="11906" w:h="16838"/>` +
  `<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1701" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>`;
const documentXml = (body, sect = SECT()) =>
  `${XML_HEAD}<w:document ${ROOT_NS}><w:body>${body}${sect}</w:body></w:document>`;
const hdrXml = (tag, body) => `${XML_HEAD}<w:${tag} ${ROOT_NS}>${body}</w:${tag}>`;

// ------------------------------------------------------------------ part chung
const STYLES = `${XML_HEAD}<w:styles xmlns:w="${NS_W}">` +
  `<w:docDefaults><w:rPrDefault><w:rPr>${FONT}<w:sz w:val="26"/><w:lang w:val="vi-VN"/></w:rPr></w:rPrDefault></w:docDefaults>` +
  `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
  [1, 2, 3].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/>` +
    `<w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="${n - 1}"/></w:pPr></w:style>`).join("") +
  `<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style></w:styles>`;
const FONT_TABLE = `${XML_HEAD}<w:fonts xmlns:w="${NS_W}"><w:font w:name="Times New Roman">` +
  `<w:charset w:val="00"/><w:family w:val="roman"/><w:pitch w:val="variable"/></w:font></w:fonts>`;
const SETTINGS = `${XML_HEAD}<w:settings xmlns:w="${NS_W}"><w:defaultTabStop w:val="720"/>` +
  `<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="11"/></w:compat></w:settings>`;
const APP = (application) => `${XML_HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ` +
  `xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Template>Normal.dotm</Template>` +
  `<Application>${esc(application)}</Application><DocSecurity>0</DocSecurity></Properties>`;
const CORE = `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ` +
  `xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ` +
  `xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>Fixture</dc:title><dc:creator>ToolExcel test</dc:creator>` +
  `<dcterms:created xsi:type="dcterms:W3CDTF">2026-01-01T00:00:00Z</dcterms:created></cp:coreProperties>`;
const ROOT_RELS = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>` +
  `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
  `</Relationships>`;
const CT_MAIN = "application/vnd.openxmlformats-officedocument.wordprocessingml";

/**
 * Ghép gói docx. opts.parts = [{name:"word/header1.xml", xml, rel:"header"|"footer"}]; opts.app = Application;
 * opts.links = [{id, target}] cho hyperlink ngoài.
 */
async function pack(docXml, opts = {}) {
  const extra = opts.parts || [];
  const rels = [
    `<Relationship Id="rId1" Type="${NS_R}/styles" Target="styles.xml"/>`,
    `<Relationship Id="rId2" Type="${NS_R}/settings" Target="settings.xml"/>`,
    `<Relationship Id="rId3" Type="${NS_R}/fontTable" Target="fontTable.xml"/>`,
    ...extra.map((x, i) => `<Relationship Id="rId${10 + i}" Type="${NS_R}/${x.rel}" Target="${x.name.replace("word/", "")}"/>`),
    ...(opts.links || []).map((l) => `<Relationship Id="${l.id}" Type="${NS_R}/hyperlink" Target="${esc(l.target)}" TargetMode="External"/>`),
  ];
  const ct = `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="${CT_MAIN}.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="${CT_MAIN}.styles+xml"/>` +
    `<Override PartName="/word/settings.xml" ContentType="${CT_MAIN}.settings+xml"/>` +
    `<Override PartName="/word/fontTable.xml" ContentType="${CT_MAIN}.fontTable+xml"/>` +
    extra.map((x) => `<Override PartName="/${x.name}" ContentType="${CT_MAIN}.${x.rel}+xml"/>`).join("") +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>` +
    `</Types>`;
  const z = new JSZip();
  const add = (name, data) => z.file(name, data, { date: DATE, createFolders: false });
  add("[Content_Types].xml", ct);
  add("_rels/.rels", ROOT_RELS);
  add("word/document.xml", docXml);
  add("word/_rels/document.xml.rels",
    `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`);
  add("word/styles.xml", opts.styles || STYLES);
  add("word/settings.xml", SETTINGS);
  add("word/fontTable.xml", opts.fontTable || FONT_TABLE);
  for (const x of extra) add(x.name, x.xml);
  add("docProps/app.xml", APP(opts.app || "Microsoft Office Word"));
  add("docProps/core.xml", CORE);
  return z.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 }, platform: "DOS" });
}

// ------------------------------------------------------------------ các fixture
const FIXTURES = {};

// 1. Chỗ giữ chỗ trong đoạn: run bị cắt, tô vàng, nhãn trống, khoảng trắng, [hướng dẫn], hyperlink, sdt, fldSimple,
//    tab/xuống dòng, ký tự cần escape, giá trị cũ còn sót (để test `stale`).
FIXTURES["placeholders.docx"] = () => pack(documentXml([
  H(1, "HỢP ĐỒNG MẪU THỬ"),
  p(r("Số: ") + r("(", HL) + r("...", HL) + r(")", HL) + r("/HĐ-TEST")),                 // run bị cắt ( ... )
  p(r("Hôm nay, ngày ") + r("……") + r(" tháng ") + r("……") + r(" năm 2026, tại ") +
    r("(địa điểm ký)", HL) + r(", chúng tôi gồm:")),
  H(2, "BÊN A (Bên mua)"),
  p(r("Tên đơn vị: ") + r("CÔNG TY MẪU THỬ A", B)),
  p(r("Căn cứ Quyết định số 153/QĐ-ABC ngày 30/9/2026 (Mã hiệu: XYZ.23.05);")),          // giá trị cũ
  H(2, "BÊN B (Bên bán)"),
  p(r("Tên nhà thầu ") + r("[ghi tên nhà thầu trúng thầu]", RED) + r(":")),              // chữ hướng dẫn
  p(r("Địa chỉ:")),                                                                       // nhãn trống
  p(r("Điện thoại:") + r(" ")),                                                     // nhãn + nbsp
  p(r("Mã số thuế: ") + r("          ", U)),                                              // gạch chân toàn khoảng trắng
  p(r("(Kèm theo hợp đồng số          , ngày        tháng          năm 2026)")),           // ≥ 3 khoảng trắng
  p(r("Giá hợp đồng: ") + r("……..") + r(" VNĐ (Bằng chữ: ") + r("……") + r(")")),
  p(r("Liên hệ: ") +
    `<w:hyperlink r:id="rId20" w:history="1">${r("trang mẫu", `<w:rStyle w:val="Hyperlink"/>`)}</w:hyperlink>` +
    r(" · ") +
    `<w:sdt><w:sdtPr><w:alias w:val="Ô nhập"/><w:id w:val="101"/></w:sdtPr><w:sdtContent>${r("(...)", HL)}</w:sdtContent></w:sdt>`),
  p(r("Trang ") + `<w:fldSimple w:instr=" PAGE ">${r("1")}</w:fldSimple>` + r(" — A & B <x> \"q\"")),
  p(r("Cột 1") + `<w:r><w:tab/></w:r>` + r("Cột 2") + `<w:r><w:br/></w:r>` + r("Dòng 2")),
  p(r("Ký tự ") + `<w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>` + r(" và ") +
    `<w:r><w:noBreakHyphen/></w:r>` + r(" hết.")),
  p(""),                                                                                  // đoạn rỗng
].join("")), { links: [{ id: "rId20", target: "https://example.invalid/" }] });

// 2. Bảng: nhãn/giá trị 2 cột, bảng lặp (tiêu đề + dòng mẫu + dòng tổng), ô gộp dọc, ô nhiều đoạn.
FIXTURES["tables.docx"] = () => pack(documentXml([
  H(1, "BẢNG THỬ"),
  tbl([2500, 5000],
    tr(tc(p(r("Mã số thuế")), 2500), tc(p(""), 5000)),                                   // ô trống bên phải nhãn
    tr(tc(p(r("Địa chỉ:")), 2500), tc(p(r("(...)", HL)), 5000)),
    tr(tc(p(r("Ghi chú")), 2500), tc(p(r("Dòng 1")) + p(r("Dòng 2")), 5000))),            // ô 2 đoạn
  p(r("PHỤ LỤC: BẢNG GIÁ", B), `<w:jc w:val="center"/>`),
  tbl([700, 3000, 1200, 1200, 1600],
    tr(...["STT", "Tên hàng", "Số lượng", "Đơn giá", "Thành tiền"].map((t, i) => tc(p(r(t, B)), [700, 3000, 1200, 1200, 1600][i]))),
    tr(tc(p(r("1")), 700), tc(p(r("(", HL) + r("...", HL) + r(")", HL)), 3000), tc(p(r("(...)")), 1200),
      tc(p(r("(...)")), 1200), tc(p(r("(...)")), 1600)),                                  // dòng mẫu
    tr(tc(p(r("Tổng cộng", B)), 700, `<w:gridSpan w:val="4"/>`), tc(p(r("……")), 1600))),  // dòng tổng
  tbl([1500, 3000],
    tr(tc(p(r("Nhóm 1")), 1500, `<w:vMerge w:val="restart"/>`), tc(p(r("a")), 3000)),
    tr(tc(p(""), 1500, `<w:vMerge/>`), tc(p(r("b")), 3000))),                              // ô gộp dọc
  p(r("Hết bảng.")),
].join("")));

// 3. Header/footer 3 bản (trang đầu / chẵn / mặc định) cùng chứa chỗ giữ chỗ.
FIXTURES["headers.docx"] = () => {
  const hp = (txt) => p(r(txt) + r("(...)", HL) + r("/HĐ"));
  return pack(documentXml(
    p(r("Thân văn bản có header và footer.")),
    SECT(`<w:headerReference w:type="default" r:id="rId10"/><w:headerReference w:type="first" r:id="rId11"/>` +
      `<w:headerReference w:type="even" r:id="rId12"/><w:footerReference w:type="default" r:id="rId13"/><w:titlePg/>`)), {
    parts: [
      { name: "word/header1.xml", rel: "header", xml: hdrXml("hdr", hp("Số: ")) },
      { name: "word/header2.xml", rel: "header", xml: hdrXml("hdr", hp("Trang đầu — Số: ")) },
      { name: "word/header3.xml", rel: "header", xml: hdrXml("hdr", hp("Trang chẵn — Số: ")) },
      { name: "word/footer1.xml", rel: "footer", xml: hdrXml("ftr", p(r("Ngày ký: ") + r("……"))) },
    ],
  });
};

// 4. Text box: nhánh mc:Choice (wps:txbx) + mc:Fallback (VML) — chỉ đọc Choice, đánh dấu in_textbox.
FIXTURES["textbox.docx"] = () => {
  const inner = p(r("Trong khung: ") + r("(...)", HL));
  const drawing = `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing>` +
    `<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
    `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="2000000" cy="500000"/>` +
    `<wp:wrapNone/><wp:docPr id="1" name="Text Box 1"/>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">` +
    `<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2000000" cy="500000"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr><wps:txbx><w:txbxContent>${inner}</w:txbxContent></wps:txbx>` +
    `<wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice>` +
    `<mc:Fallback><w:pict><v:shape id="tb1" type="#_x0000_t202" style="width:157pt;height:39pt">` +
    `<v:textbox><w:txbxContent>${inner}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
  return pack(documentXml([
    p(r("Đoạn trước khung.")),
    p(r("Neo khung: ") + drawing),
    p(r("Đoạn sau khung: ") + r("(...)", HL)),
  ].join("")));
};

// 5. Track Changes có sẵn + field phức (instrText) — đọc theo bản đã chấp nhận.
FIXTURES["tracked.docx"] = () => pack(documentXml([
  p(r("Giá trị: ") +
    `<w:del w:id="1" w:author="Người A" w:date="2026-01-01T00:00:00Z"><w:r><w:rPr>${FONT}</w:rPr><w:delText>cũ</w:delText></w:r></w:del>` +
    `<w:ins w:id="2" w:author="Người A" w:date="2026-01-01T00:00:00Z">${r("mới")}</w:ins>` + r(" — chỗ điền: ") + r("(...)", HL)),
  p(r("Trang ") + `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>` +
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` + r("3") + `<w:r><w:fldChar w:fldCharType="end"/></w:r>` + r(" hết.")),
].join("")));

// 6. Giống placeholders nhưng như do app khác lưu: Application ≠ Word, run không khai font, fontTable trống.
FIXTURES["not_word.docx"] = () => pack(documentXml([
  `<w:p><w:r><w:t xml:space="preserve">HỢP ĐỒNG MẪU THỬ</w:t></w:r></w:p>`,
  `<w:p><w:r><w:t xml:space="preserve">Số: (...)/HĐ-TEST</w:t></w:r></w:p>`,
].join("")), {
  app: "Pages", styles: `${XML_HEAD}<w:styles xmlns:w="${NS_W}"/>`, fontTable: `${XML_HEAD}<w:fonts xmlns:w="${NS_W}"/>`,
});

// 7. Cặp cho cổng kiểm định dạng (§4.0): gate.docx và gate.doc cùng nội dung (có bảng, có field);
//    gate_other.doc nội dung khác hẳn. .doc dựng bằng makeDoc (CFB tối thiểu + FIB + bảng piece).
FIXTURES["gate.docx"] = () => pack(documentXml([
  H(1, "HỢP ĐỒNG MẪU THỬ"),
  p(r("Số: ") + r("(...)", HL) + r("/HĐ-TEST")),
  tbl([2500, 5000], tr(tc(p(r("Mã số thuế")), 2500), tc(p(""), 5000)), tr(tc(p(r("Địa chỉ:")), 2500), tc(p(r("(...)", HL)), 5000))),
  p(r("Trang ") + `<w:fldSimple w:instr=" PAGE ">${r("1")}</w:fldSimple>` + r(" hết.")),
  p(r("Giá hợp đồng: ……  VNĐ")),
].join("")));
const GATE_DOC_TEXT = "HỢP ĐỒNG MẪU THỬ\rSố: (...)/HĐ-TEST\r" +
  "Mã số thuế\x07\x07\x07Địa chỉ:\x07(...)\x07\x07" +
  "Trang \x13 PAGE \x141\x15 hết.\rGiá hợp đồng: ……  VNĐ\r";
FIXTURES["gate.doc"] = async () => makeDoc(GATE_DOC_TEXT);
FIXTURES["gate_other.doc"] = async () => makeDoc("BIÊN BẢN GIAO NHẬN\rBên giao: (...)\rBên nhận: (...)\r" +
  "Danh mục hàng hoá kèm theo biên bản này gồm các mặt hàng đã kiểm đếm đủ số lượng.\r");

// ------------------------------------------------------------------ .doc tối thiểu (MS-CFB v3 + MS-DOC FIB)
/**
 * makeDoc(text, {compressed}) -> Buffer .doc chỉ đủ để ĐỌC CHỮ (TX.cfb_doc): không định dạng, Word có thể không mở.
 * text: chữ phần thân theo quy ước .doc (\r hết đoạn, \x07 hết ô/dòng, \x13 \x14 \x15 field).
 * compressed = true: chữ 8 bit Windows-1252 (chỉ dùng cho chữ ASCII/Latin-1).
 */
export function makeDoc(text, opts = {}) {
  const SEC = 512, MIN = 4096, FC = 1024;
  const pad = (n) => Math.max(MIN, Math.ceil(n / SEC) * SEC);
  const body = opts.compressed ? Buffer.from(text, "latin1") : Buffer.from(text, "utf16le");
  const wd = Buffer.alloc(pad(FC + body.length));
  wd.writeUInt16LE(0xA5EC, 0); wd.writeUInt16LE(0x00C1, 2); wd.writeUInt16LE(0x0200, 0x0A);   // fWhichTblStm -> 1Table
  wd.writeUInt16LE(14, 32);                     // csw
  wd.writeUInt16LE(22, 62);                     // cslw
  wd.writeInt32LE(text.length, 64 + 12);        // ccpText
  wd.writeUInt16LE(93, 152);                    // cbRgFcLcb (Word 97)
  wd.writeUInt32LE(0, 154 + 33 * 8);            // fcClx
  wd.writeUInt32LE(1 + 4 + 16, 154 + 33 * 8 + 4); // lcbClx
  body.copy(wd, FC);
  const tb = Buffer.alloc(MIN);
  tb[0] = 0x02; tb.writeUInt32LE(16, 1);        // Pcdt, lcb = 2 CP + 1 Pcd
  tb.writeUInt32LE(0, 5); tb.writeUInt32LE(text.length, 9);
  tb.writeUInt32LE(opts.compressed ? ((FC * 2) | 0x40000000) >>> 0 : FC, 13 + 2);
  // bố cục sector: 0 = FAT, 1 = thư mục, rồi WordDocument, rồi 1Table
  const nWd = wd.length / SEC, nTb = tb.length / SEC, total = 2 + nWd + nTb;
  if (total > 128) throw new Error("makeDoc: chữ quá dài cho 1 sector FAT");
  const fat = Buffer.alloc(SEC, 0xFF);
  fat.writeUInt32LE(0xFFFFFFFD, 0); fat.writeUInt32LE(0xFFFFFFFE, 4);
  const chain = (start, n) => { for (let i = 0; i < n; i++) fat.writeUInt32LE(i === n - 1 ? 0xFFFFFFFE : start + i + 1, (start + i) * 4); };
  chain(2, nWd); chain(2 + nWd, nTb);
  const dir = Buffer.alloc(SEC);
  const entry = (i, name, type, { left = 0xFFFFFFFF, right = 0xFFFFFFFF, child = 0xFFFFFFFF, start = 0xFFFFFFFE, size = 0 } = {}) => {
    const o = i * 128;
    dir.write(name, o, "utf16le"); dir.writeUInt16LE((name.length + 1) * 2, o + 64);
    dir[o + 66] = type; dir[o + 67] = 1;
    dir.writeUInt32LE(left, o + 68); dir.writeUInt32LE(right, o + 72); dir.writeUInt32LE(child, o + 76);
    dir.writeUInt32LE(start, o + 116); dir.writeUInt32LE(size, o + 120);
  };
  entry(0, "Root Entry", 5, { child: 1 });
  entry(1, "WordDocument", 2, { left: 2, start: 2, size: wd.length });
  entry(2, "1Table", 2, { start: 2 + nWd, size: tb.length });
  for (let i = 3; i < 4; i++) { dir.writeUInt32LE(0xFFFFFFFF, i * 128 + 68); dir.writeUInt32LE(0xFFFFFFFF, i * 128 + 72); dir.writeUInt32LE(0xFFFFFFFF, i * 128 + 76); }
  const h = Buffer.alloc(SEC);
  Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]).copy(h, 0);
  h.writeUInt16LE(0x3E, 0x18); h.writeUInt16LE(3, 0x1A); h.writeUInt16LE(0xFFFE, 0x1C);
  h.writeUInt16LE(9, 0x1E); h.writeUInt16LE(6, 0x20);
  h.writeUInt32LE(1, 0x2C); h.writeUInt32LE(1, 0x30); h.writeUInt32LE(4096, 0x38);
  h.writeUInt32LE(0xFFFFFFFE, 0x3C); h.writeUInt32LE(0, 0x40); h.writeUInt32LE(0xFFFFFFFE, 0x44); h.writeUInt32LE(0, 0x48);
  for (let i = 0; i < 109; i++) h.writeUInt32LE(i === 0 ? 0 : 0xFFFFFFFF, 0x4C + i * 4);
  return Buffer.concat([h, fat, dir, wd, tb]);
}

// ------------------------------------------------------------------ ghi
export async function buildAll() {
  const out = {};
  for (const [name, make] of Object.entries(FIXTURES)) out[name] = await make();
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.mkdirSync(OUT, { recursive: true });
  const all = await buildAll();
  for (const [name, buf] of Object.entries(all)) {
    fs.writeFileSync(path.join(OUT, name), buf);
    console.log(`web/tests/fixtures/docx/${name}  ${buf.length} B`);
  }
}
