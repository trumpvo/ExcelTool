# ToolExcel bản HTML — hợp đồng chung cho các agent

Mục tiêu: chuyển ToolExcel (Python + PySide6, thư mục `src/`) sang **một file HTML chạy offline**
(`web/dist/ToolExcel.html`). Người dùng bấm đúp để mở bằng **Edge/Chrome trên Windows 11**. Không máy chủ,
không cài đặt, không WebAssembly, không mạng. **Kết quả đối chiếu phải GIỐNG HỆT bản Python**: cùng
trạng thái, cùng ứng viên và thứ tự, cùng điểm, cùng cảnh báo (từng ký tự).

Bản Python là **chuẩn**. Không sửa gì trong `src/`, `tests/` (Python), `special_rules.json`, `packaging/`.
Thấy Python có lỗi thì **ghi vào `web/NOTES/<tên-agent>.md`**, KHÔNG tự "sửa" hành vi trong bản JS.

Không agent nào được commit git. Chỉ người điều phối commit.

## 1. Ràng buộc kỹ thuật

- Mở bằng `file://`: **không ES module**, không `fetch()` file cục bộ, không Web Worker từ file. Mọi file
  `.js` là classic script, gắn vào `globalThis.TX` theo mẫu ở `web/src/core/ns.js`.
- Trình duyệt đích: Edge/Chrome hiện hành (Chromium ≥ 120). Dùng được: regex lookbehind, `\p{…}` với cờ `u`,
  `structuredClone`, `BigInt`, `Array.prototype.at`, `showSaveFilePicker` (có thể vắng → tải về).
- Thư viện (đã có trong `web/vendor/`, KHÔNG thêm thư viện khác, KHÔNG tải gì từ mạng):
  `decimal.js` 10.4.3 (→ `TX.Decimal`, đã cấu hình prec 28, ROUND_HALF_EVEN như Python),
  `xlsx` (SheetJS CE 0.20.3, global `XLSX`) để **đọc** Excel,
  `exceljs` 4.4.0 (global `ExcelJS`) để **ghi** Excel có định dạng, `jszip` 3.10.1 (global `JSZip`),
  PDF.js (global `pdfjsLib`, tab SearchPDF, đóng gói bằng `web/tools/make_pdfjs.mjs`).
- Lõi (`src/core`) phải **đồng bộ** (không async) và chạy được trong Node (để test) lẫn trình duyệt.
  Không dùng `window`, `document`, `crypto.subtle` trong lõi.

### 1a. Ngoại lệ cho tab "Điền mẫu" (chốt 2026-12-13, spec `web/SPEC_DIEN_MAU.md`, `specs/001-dien-mau/`)

- **AI tắt mặc định.** Tắt AI thì tool vẫn **không gọi mạng** (có test kiểm). Chỉ khi user bật AI ở Cấu hình và
  bấm Gửi mới gọi đúng 2 host: `api.anthropic.com`, `generativelanguage.googleapis.com`.
- Thêm 2 thư viện (cài vào `.tools/npm` **sau khi user cho phép**, đóng gói IIFE bằng `web/tools/make_ai_sdk.mjs`):
  `@anthropic-ai/sdk` (global `AnthropicSDK`), `@google/genai` (global `GoogleGenAI`). Chỉ được dùng trong
  `web/src/app/ai_claude.js`, `ai_gemini.js`; module khác gọi qua `TX.ai`.
- AI **không bao giờ** trả giá trị để điền; văn bản Word gửi đi đã che (`TX.fill_mask`). API key không vào log,
  không vào file sao lưu, không in ra console.
- Lõi điền mẫu (`fill_*.js`, `docx_xml.js`, `cfb_doc.js`) vẫn đồng bộ, không DOM, không DOMParser (để ghi lại
  `.docx` giữ nguyên byte và chạy được trong Node).

## 2. Bố cục và chủ sở hữu file

| Agent | Sở hữu (chỉ sửa file của mình) | Chuyển từ Python |
|---|---|---|
| **core-parse** | `web/src/core/normalize.js`, `tiering.js`, `parser.js` | `src/core/normalize.py`, `tiering.py`, `parser.py` |
| **core-match** | `web/src/core/special_rules.js`, `matcher.js`, `master_store.js`, `master_normalizer.js`, `alias_store.js` | `special_rules.py`, `matcher.py`, `master_store.py`, `master_normalizer.py`, `alias_store.py` |
| **app** | `web/src/app/*.js`, `web/tests/app*.cjs`, `web/tools/app_*` | `excel_reader.py`, `xlsx_safe.py`, `master_importer.py`, `exporter.py`, `pipeline.py`, `settings.py`, phần truy vấn của `ui/tab_master.py` |
| **ui** | `web/src/ui/*` (gồm `shell.html`, `styles.css`), `web/tests/ui*`, `web/tools/ui_*` | `src/ui/*.py` |
| **fill** (tab Điền mẫu, không có bản Python) | `web/src/core/fill_*.js`, `docx_xml.js`, `cfb_doc.js`; `web/src/app/docx.js`, `fill_app.js`, `ai*.js`, hàm `capture_page1` trong `pdf.js`; `web/src/ui/tab_fill.js` + mục AI/Điền mẫu trong `tab_settings.js`; `web/data/fill_presets.js`; `web/tests/docx_*`, `fill_*`; `web/tools/make_test_docx.mjs`, `make_ai_sdk.mjs`, `ai_probe.mjs` | — (nguồn sự thật: `web/SPEC_DIEN_MAU.md`) |

Người điều phối đã viết sẵn (chỉ đọc, cần đổi thì ghi `web/NOTES/`): `web/src/core/ns.js` (TX.Decimal, TX.py),
`web/src/core/models.js`, `web/src/manifest.json`, `web/build.mjs`, `web/tests/load.cjs`,
`web/tests/golden.cjs`, `web/tools/make_golden.py`, `web/tools/make_seed.py`, `web/data/seed.js`.

Node: `.tools/node/bin/node` (v26, không có trong PATH hệ thống). Python: `.venv/bin/python`.
Chạy mọi lệnh từ thư mục gốc dự án.

## 3. Quy tắc chuyển Python → JS (lõi)

1. **Cùng tên**: module Python `src/core/x.py` → `TX.x`; hàm giữ **nguyên tên snake_case**
   (`TX.normalize.norm_key`, `TX.parser.parse_row`, `TX.matcher.match_row`…), kể cả hàm "riêng" có `_`
   mà module khác gọi (`TX.parser._hide_parens`…). Hằng số/regex cũng giữ tên (`TX.parser.RE_HDR_MOI`).
   Mỗi hàm JS đặt cùng thứ tự như file Python, có comment `// parser.py: _clean_name` để đối chiếu.
2. **Cùng dữ liệu**: đối tượng dùng các class trong `TX.models` (trường snake_case như dataclass).
   Hàng "bảng DB" dùng **tên cột PascalCase y như `src/schema.sql`**. "Không có" = `null`, không để `undefined`.
3. **Decimal**: luôn `TX.Decimal`; so sánh bằng `.eq/.lt/.gt/.isZero()`, KHÔNG dùng `==`/`<` trên object.
   `format(d.normalize(), "f")` = `TX.models.dec_str(d)`. Cẩn thận chỗ Python in `str(Decimal)` KHÔNG
   normalize (giữ số 0 đuôi, dạng mũ) — decimal.js không giữ số mũ; golden sẽ lộ ra nếu có.
4. **Truthiness** (nguồn lỗi số 1): Python coi `""`, `[]`, `{}`, `0`, `Decimal("0")`, `None` là sai.
   JS coi `[]`, `{}`, mọi object Decimal là ĐÚNG. Dịch `if x:` theo kiểu thật của `x`.
5. **Regex** — Python `re` trên `str` hiểu Unicode, JS thì không. Luôn dùng cờ `u` và:
   - `\s` → `[${py.WS}]`, `\w` → `[${py.W}]`, `\W` → `[^${py.W}]`, `\d` → `\p{Nd}` hoặc `[0-9]` (giữ đúng nghĩa),
     **`\b` → `${py.B}`** (JS `\b` coi chữ có dấu tiếng Việt là ngăn cách từ!), `\B` → `${py.NB}`.
   - `re.IGNORECASE` → cờ `iu`. `(?P<n>…)` → `(?<n>…)`, `(?P=n)` → `\k<n>`.
   - `re.match` = neo đầu (`^` hoặc cờ `y`), `re.fullmatch` = `^(?:…)$`, `re.search` = `exec`.
     Python `$` khớp cả trước `\n` cuối chuỗi; JS thì không. `\Z` → `$` (không cờ `m`).
   - `re.sub(pat, r"\1", s)` → `"$1"`; ký tự `$` trong chuỗi thay thế JS phải viết `$$`.
     Hàm thay thế: tham số JS là `(match, g1, g2, …, offset, string, groups)`; nhóm không tham gia là
     `undefined` (Python là `None`).
   - `re.split` có nhóm bắt: cả hai đều trả nhóm, nhưng nhóm không tham gia JS là `undefined`.
   - `re.sub(..., count=1)` = regex KHÔNG có cờ `g`. Mặc định Python thay hết → cần cờ `g`.
   - Regex có cờ `g`/`y` giữ `lastIndex` — đừng dùng chung một object cho `test()` lặp lại.
6. **Chuỗi**: `str.strip()/lstrip/rstrip` → `py.strip/…` (khoảng trắng Python ≠ JS `trim`);
   `str.split()` không đối số → `py.split_ws`; `str.lower()` → `toLowerCase()`; `unicodedata.normalize` →
   `String.prototype.normalize`; `unicodedata.category(c) == "Mn"` → `/\p{Mn}/u`. So sánh chuỗi bằng
   `<`/`>` (theo code unit, giống Python với chữ trong BMP) — **không bao giờ `localeCompare`**.
7. **Số thực**: `f"{x:.2f}"` → `py.fixed(x, 2)`, `round(x, 3)` → `py.round(x, 3)` (đã kiểm khớp Python;
   `toFixed` thì KHÔNG khớp khi hoà).
8. **Thứ tự**: `dict` Python giữ thứ tự chèn; object JS đưa khoá dạng số nguyên ("123") lên đầu → dùng
   `Map` khi khoá có thể là mã sản phẩm/số. `set` → `Set`. `sorted(key=tuple)` → comparator so từng phần tử
   như tuple (False < True; số; chuỗi theo code unit); `Array.prototype.sort` ổn định như Python.
9. **Băm**: `hashlib.sha256(...).hexdigest()` cần bản JS ĐỒNG BỘ thuần (viết trong `master_normalizer.js`,
   xuất ra `TX.master_normalizer.sha256_hex(str)`), so `SourceHash` với golden.
10. **Đường dẫn file / DB / config**: lõi JS không đọc file. Thay tham số "đường dẫn"/`conn` bằng dữ liệu:
    `load_rules(data)` nhận object của special_rules.json; `MasterIndex.from_tables(products, tables, aliasRows, rulesData)`
    thay `from_db(conn)`; `normalize_master(products, rulesData, {previous})` trả bảng thay vì ghi DB.

## 4. API lõi (core-parse và core-match cung cấp, app và golden dùng)

```
TX.normalize.{clean_ws, strip_accents, norm_key, normalize_unit, unit_family, to_base, parse_number,
              find_quantities, amounts_equal, vn_latin_key, strip_salt, base_key, ...}   // như normalize.py
TX.tiering.classify(ingredient, strength) -> "A".."E"
TX.parser.parse_row(row_id, source_row, ingredient, strength) -> ParsedRow           // + mọi hàm parser.py
TX.special_rules.{load_rules(data), load_representatives(data), rule_for, members_of, parse_representative}
TX.master_normalizer.normalize_master(products, rulesData, opts={previous:null, keep_reviewed:true})
    -> { stats: {...như Python normalize_master trả về...},
         tables: { MasterIngredient:[], MasterEquivalent:[], MasterParseStatus:[], MasterSpecialRule:[] } }
    products = [{ProductCode, ProductName, ActiveIngredient, Strength, SourceRow}]   // thứ tự = thứ tự file
TX.master_normalizer.sha256_hex(str) -> hex
TX.master_store.{load_parsed(tables), load_special(tables, products, rulesData), PARSER_VERSION}
TX.matcher.MasterIndex.from_tables(products, tables, aliasRows, rulesData) -> MasterIndex
TX.matcher.{match_row(row, index, th_match, th_review, top_n=5), score_pair, salt_alias_candidate, ...}
TX.alias_store.{alias_pairs_of(result), approve_alias(aliasRows, a, b, approved_by="user") -> bool,
                approve_aliases(aliasRows, pairs, approved_by="user") -> số cặp mới,
                rematch(index, results, th_match, th_review) -> MatchResult[]}
    aliasRows = [{VariantNorm, MasterNorm, VariantRaw, MasterRaw, ReasonCode, Source, ApprovedBy, ApprovedAt}]
    (approve_* THÊM vào mảng aliasRows; người gọi tự lưu và dựng lại index)
TX.models.*  (đã có) — MatchResult.final_label(), to_row(), chosen_candidate(); to_plain(); parsed_row_from_plain()
```

Ngưỡng mặc định (Settings Python): `th_match = 0.97`, `th_review = 0.80`.
Thứ tự ứng viên: Python đã được sửa để hoà tuyệt đối thì xếp theo **mã sản phẩm tăng dần**
(`matcher.py`, khoá sort cuối là `c.product_code`) — JS làm y hệt.

## 5. API ứng dụng `TX.app` (agent app cung cấp, agent ui dùng)

Mọi hàm I/O là `async`. Lỗi ném `Error` với **thông điệp tiếng Việt dễ hiểu** (UI hiện nguyên văn).

```
await TX.app.init() -> { productCount, importInfo, health, storage: "indexeddb"|"localstorage"|"memory" }
      // nạp trạng thái đã lưu, không có thì dùng hạt giống TX_SEED; chuẩn hoá master; dựng index.
TX.app.info() -> { version, productCount, importInfo:{ImportedAt, SourceName, SheetName, RowsInserted, RowsSkipped}|null,
                   aliasCount, rulesInfo:{id, activeIngredients, productCodes, representatives}, storage }

// --- file input
await TX.app.openWorkbook(file: File|ArrayBuffer, name?) -> Wb    // Wb = { name, sheets: string[] , ... }
TX.app.peek(wb, sheet, nRows=12, maxCols=30) -> { headers: ["A","B",…], rows: string[][] }
TX.app.guessColumns(wb, sheet, headerRow=1) -> { ActiveIngredient, Strength, ProductName, ProductCode } (chữ cột hoặc null)

// --- chạy đối chiếu (giống pipeline.run_compare, KHÔNG có AI)
await TX.app.runCompare({ wb, sheet, columnMap:{ActiveIngredient:"D", Strength:"E"}, startRow },
                        onProgress?: (phase, done, total) => boolean)   // trả false = huỷ
   -> { results: MatchResult[], cancelled: boolean, counts: {MATCH, REVIEW, FOUND_NAME, INCOMPLETE, NO_MATCH, ERROR},
        runId, source: {name, sheet, columnMap, startRow} }
   phase ∈ "Đọc file" | "Phân tích" | "Đối chiếu"  (tên y như Python). Nhường UI (await) mỗi ~50 dòng.

// --- quyết định của người dùng (thay đổi trực tiếp object MatchResult)
TX.app.decide(result, decision: "ACCEPT"|"REJECT"|"DEFER"|null, chosenCode?: string|null)
      // y như table_model.decide: chỉ ACCEPT mới giữ chosen_code
TX.app.aliasPairsOf(result) -> [[tênInput, tênMaster], …]
await TX.app.approveAliases(pairs) -> { added }        // lưu AliasMap + dựng lại index
TX.app.rematch(results) -> MatchResult[]               // giữ review_decision, chosen_code nếu còn ứng viên

// --- xuất Excel
TX.app.defaultOutName(srcName, suffix="ketqua") -> "<tên>_ketqua_YYYYMMDD_HHMMSS.xlsx"
await TX.app.exportPlain(results, fileName?) -> { fileName, how: "picker"|"download" }
await TX.app.exportWithTemplate(results, templateFile: File|ArrayBuffer, fileName?) -> { fileName, how }

// --- master
await TX.app.openMasterWorkbook(file) -> Wb
TX.app.masterDefaults() -> { sheet:"Products", startRow:4, columnMap:{ProductCode:"C", ProductName:"D", ActiveIngredient:"K", Strength:"L"} }
await TX.app.importMaster(wb, { sheet, startRow, columnMap }, onProgress?) ->
      { import_id, inserted, rejected, stats, rejects:[{SourceRow, Reason, RawValues}], normalize:{products, ingredients, products_review, kept_reviewed, ...} }
TX.app.masterHealth() -> { OK, NEEDS_REVIEW, NO_DATA, special }      // như tab_master.refresh
TX.app.searchMaster(ingredientText, strengthText, limit=3000) ->
      [{ ProductCode, ProductName, ActiveIngredient, Strength, Parsed, Status, IsSpecial }]
      // y như _SQL + like_pattern trong src/ui/tab_master.py: "chứa chuỗi", % _ \ là ký tự thường,
      // không phân biệt hoa/thường CHỈ với chữ ASCII (như SQLite LIKE), sắp theo SourceRow.

// --- cấu hình & dữ liệu
TX.app.getSettings() -> { saveMode:"ask"|"download", lastInput:{sheet, columnMap, startRow}, ... }
await TX.app.saveSettings(partial)
TX.app.getSpecialRules() -> object (nội dung special_rules.json)
await TX.app.setSpecialRules(obj)           // kiểm hợp lệ như load_rules; chuẩn hoá lại master
await TX.app.exportBackup() -> { fileName } // 1 file JSON: master, alias, rules, settings, lịch sử chạy
await TX.app.importBackup(file)
await TX.app.resetToSeed()
TX.app.runHistory() -> [{ runId, at, source, counts }]   // tóm tắt (thay RunLog), tối đa 50 lần
```

## 6. Kiểm chứng (định nghĩa "xong")

```
.venv/bin/python web/tools/make_golden.py --local ~/Downloads/HSMT.xlsx "$HOME/Downloads/Phạm vi cung cấp (2).xlsx" ~/Downloads/products.xlsx   # (đã chạy sẵn)
.tools/node/bin/node web/tests/golden.cjs [tầng…] [--local] [--max N] [--id ID]
```
Tầng: `units tiering parse master_norm match_iso match alias excel`. Dữ liệu chuẩn ở `web/golden/`
(bộ công khai: 202 chuỗi từ test Python + 748 dòng master) và `web/golden/local/` (2 file thật của người dùng,
**không commit, không chép nội dung ra ngoài**).

- **core-parse xong** khi `units tiering parse` khớp 100% ở cả bộ công khai và `--local`.
- **core-match xong** khi `match_iso` khớp 100% (cả `--local`); sau khi core-parse xong thì cả
  `master_norm match alias` khớp 100%.
- **app xong** khi `excel` (`--local`) khớp 100% và test riêng của app (xuất Excel đọc lại đúng giá trị/định dạng,
  template, lưu trữ, sao lưu/khôi phục, nạp master) đều qua.
- **ui xong** khi mọi chức năng ở mục 7 dùng được trên trang build, có ảnh chụp kiểm tra.

Không được "chữa" golden, không nới tiêu chí so sánh, không đặc cách từng case. Lệch không giải thích được
thì báo rõ trong báo cáo cuối.

## 7. Chức năng giao diện phải giữ (đọc `src/ui/*.py` để biết chi tiết)

Chỉ giao diện sáng; màu và nhãn trạng thái lấy từ `src/ui/style.py`. Ba tab:

1. **Đối chiếu** (`tab_compare.py`, `table_model.py`): chọn file → sheet → cột hoạt chất / hàm lượng (A..AZ,
   có đoán cột) → dòng bắt đầu → xem trước; nút Xử lý + thanh tiến độ tổng (trọng số pha như `_PHASES`) + Huỷ;
   tóm tắt; chip lọc theo trạng thái có số đếm; ô tìm; bảng 11 cột (`COLUMNS`), mặc định gom nhóm theo trạng thái
   rồi số dòng, bấm tiêu đề để sắp; tô màu dòng/ô trạng thái; cột Duyệt chọn được; khung chi tiết (ứng viên,
   ghi chú, chọn sản phẩm khác, Xác nhận / Loại / Để sau / Bỏ, tự nhảy dòng kế); Duyệt cùng tên (alias);
   Export Excel và Export theo template.
2. **Master data** (`tab_master.py`): chọn file + sheet + 4 cột + dòng bắt đầu → Nạp/cập nhật (hỏi xác nhận,
   log kết quả, dòng bị loại); số sản phẩm + lần nạp; sức khoẻ bóc tách; tìm kiếm theo hoạt chất & hàm lượng.
3. **Cấu hình** (`tab_settings.py`): KHÔNG còn AI của tab Đối chiếu (mục AI mới chỉ phục vụ tab Điền mẫu, §1a). Thay bằng: cách lưu file xuất (hỏi nơi lưu / tải về),
   sao lưu & khôi phục dữ liệu, khôi phục master gốc, xem/nạp special_rules.json, phiên bản & nơi lưu dữ liệu.

Tab chỉ có ở bản HTML (không theo Python): **SearchPDF** (`tab_pdf.js`) và **Điền mẫu** (`tab_fill.js`,
spec `web/SPEC_DIEN_MAU.md`, plan + task `specs/001-dien-mau/`).
