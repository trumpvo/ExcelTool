# Spec chi tiết — Tab "Điền mẫu" (bản HTML)

Trạng thái: **CHỐT v1.0 (2026-12-13). Sẵn sàng code.** Plan + task: `specs/001-dien-mau/` (định dạng Spec Kit).
Nguồn: solution đã chốt (artifact "Tab Điền mẫu — Solution", v2). Mục ghi **[MẶC ĐỊNH]** là đề xuất đã áp dụng,
đổi được bằng cấu hình; việc chưa chốt nằm ở mục 19 TODO (không chặn P0–P2).

---

## 0. Phạm vi

| Trong v1 | Ngoài v1 |
|---|---|
| Nạp 1 file Word mẫu `.docx` + nhiều PDF nguồn + file Excel danh sách + ô nhập tay | `.dotx`, `.odt`, `.rtf` → báo không hỗ trợ |
| **Cổng kiểm định dạng (4.0)**: mẫu `.doc` → hướng dẫn user lưu `.docx` bằng Word, tool kiểm bản `.docx` đó rồi mới cho đi tiếp (chốt 2026-12-13) | Tool tự chuyển `.doc` → `.docx` (chỉ làm nếu spike đạt, luôn cần user xác nhận) |
| Chụp trang 1 PDF → AI đọc trường → log | OCR trên máy (đã bỏ) |
| AI tìm chỗ cần điền trong Word (văn bản đã che) | Điền trong text box, chú thích chân trang, mục lục (chỉ báo) |
| Điền giữ định dạng, Track Changes, checklist, xuất `.docx` + log | |
| **Bảng lặp: code nhân dòng mẫu theo danh sách bản ghi và điền** (6.6, chốt 2026-12-13) | |
| Nhà cung cấp AI: Claude, Gemini | OpenAI, Batch API |
| Nhớ mẫu (dùng lại cách map, không gọi AI) | Nhớ mẫu "gần giống" (chỉ dùng lại khi trùng khớp) |

Nguyên tắc bất biến (code phải giữ, test phải kiểm):

1. AI **không bao giờ** trả giá trị để điền vào Word, chỉ trả tên trường + vị trí. Giá trị lấy từ dữ liệu trên máy.
2. Văn bản Word gửi AI **đã che**. Bảng mã che không rời máy, không vào log gửi đi.
3. Ảnh trang 1 PDF gửi **nguyên bản** → phải có xem trước/đồng ý (6.2, 10.2).
4. AI tắt mặc định. Tắt AI thì tab vẫn dùng được: nhập tay giá trị, gán chỗ điền bằng tay.
5. Không có gì được ghi vào file khi user chưa xác nhận.

---

## 1. Luồng và trạng thái phiên

```
S0 Trống ─► S1 Đã nạp file ─► S2 Dữ liệu đã duyệt ─► S3 Đề xuất đã duyệt ─► S4 Bản điền đã duyệt ─► S5 Checklist ─► S6 Đã xuất
             (docx đọc OK,      (user duyệt giá trị   (user duyệt từng chỗ   (user xem bản đã điền,
              PDF đã chụp)       AI đọc từ PDF)        AI đề xuất điền gì)    chỗ điền tô sáng)
```

- **Cổng duyệt (chốt 2026-12-13):** S1→S2, S2→S3, S3→S4 đều cần user bấm xác nhận. Nút "Tiếp" khoá cho đến khi
  không còn mục "chờ duyệt". Không có bước nào tự chuyển.
- Mỗi bước có nút "Làm lại bước này"; quay lui làm mất kết quả các bước sau (hỏi xác nhận).
- Phiên lưu tạm trong `TX.store` (key `fill.session`) để F5 không mất. Giữ bytes của Word + Excel (nếu tổng ≤ 30 MB)
  và **ảnh trang 1** của PDF, không giữ bytes PDF. Thiếu file thì yêu cầu nạp lại (kiểm sha256 khớp).
- ~~Mở lại phiên từ file log~~ — bỏ khỏi giao diện (chốt 2026-12-14). `TX.fill.loadLog` vẫn còn (test dùng); phiên dở dang
  khôi phục từ `fill.session`.

---

## 2. Module và file

Theo `CONTRACT.md`: classic script, gắn vào `TX`, khai trong `manifest.json`. Lõi (`src/core`) đồng bộ, không
DOM, chạy được trong Node để test.

| File | Namespace | Việc | Tầng |
|---|---|---|---|
| `src/core/fill_fields.js` | `TX.fill_fields` | Kiểu trường, parse/format/validate (ngày, MST, CCCD, tiền, tiền bằng chữ…) | core |
| `src/core/docx_xml.js` | `TX.docx_xml` | Tokenizer XML giữ nguyên byte; mô hình đoạn/run/offset; văn bản gắn nhãn; áp chỉnh sửa | core |
| `src/core/fill_mask.js` | `TX.fill_mask` | Che 3 lớp, quét sót, đổi mã ngược | core |
| `src/core/fill_spots.js` | `TX.fill_spots` | Kiểm spot từ AI, quét lưới an toàn, xử lý trùng/chồng | core |
| `src/core/fill_list.js` | `TX.fill_list` | Excel → danh sách: đoán cột, lọc, sắp, chuyển kiểu | core |
| `src/core/fill_check.js` | `TX.fill_check` | Checklist sau điền | core |
| `src/core/cfb_doc.js` | `TX.cfb_doc` | Đọc chữ `.doc` (CFB + piece table) cho cổng 4.0 | core |
| `data/fill_presets.js` | `TX.fill_presets` | Bộ trường có sẵn (§20) | data |
| `src/app/docx.js` | `TX.docx` | Mở/ghi zip (JSZip), chọn part, gọi `docx_xml` | app |
| `src/app/pdf.js` (thêm hàm) | `TX.pdf.capture_page1` | Render trang 1 → JPEG | app |
| `src/app/ai.js` | `TX.ai` | Registry adapter, gọi có timeout/retry/fallback, ghi usage | app |
| `src/app/ai_claude.js`, `ai_gemini.js` | `TX.ai.adapters.*` | Adapter từng nhà | app |
| `src/app/fill_app.js` | `TX.fill` | Điều phối phiên, log, nhớ mẫu, xuất | app |
| `src/ui/tab_fill.js` | `UI.FillTab` | Giao diện tab | ui |
| `src/ui/tab_settings.js` (thêm mục) | — | Mục "AI" + "Điền mẫu" | ui |
| `vendor/anthropic-sdk.min.js`, `vendor/genai.min.js` | `globalThis.AnthropicSDK`, `globalThis.GoogleGenAI` | SDK đóng gói IIFE | vendor |
| `tools/make_ai_sdk.mjs` | — | Đóng gói SDK bằng esbuild, giống `make_pdfjs.mjs` | tool |

SDK chỉ được dùng **trong** `ai_claude.js` / `ai_gemini.js`. Module khác không biết nhà cung cấp.

---

## 3. Mô hình dữ liệu

### 3.1 Trường (Field)

```js
{
  name: "so_qd",                 // [a-z0-9_], duy nhất trong bộ trường
  label: "Số quyết định",
  description: "Số văn bản ở góc trên trái, thường viết tay", // gửi AI
  type: "text" | "number" | "money" | "date" | "mst" | "cccd" | "phone" | "email" | "enum" | "list",
  columns: [Field],              // khi type = list (bảng lặp, 6.6)
  enum: ["..."],                 // khi type = enum
  source: "pdf" | "user" | "derived" | "excel" | "saved",   // excel = chỉ cho type list; saved = lấy từ "hồ sơ đơn vị" đã lưu (19)
  profile: "qd_ttms",            // source = pdf: thuộc hồ sơ PDF nào
  derive: "money_words(gia_tri)",// source = derived: công thức trong danh sách cố định (mục 3.3)
  required: true,
  sensitive: true,               // bật che lớp 1 cho giá trị này (mặc định true trừ enum/number)
  fill: false,                   // tuỳ chọn: chỉ để kiểm chéo, không điền vào Word (vd nha_thau_ten, ma_kcb)
  hints: ["Tên thuốc, sinh phẩm"], // cột danh sách: tên tiêu đề Excel gợi ý để đoán cột
  todo: true,                    // cột danh sách chưa có nguồn (§20.8) -> ô trống tô đỏ
  suggest: "hd_ngay_ky",         // gợi ý giá trị từ trường khác
  pattern: "^[A-Z]{3}\\.\\d{2}\\.\\d{2}$"  // kiểm dạng (vd mã hiệu)
}
```
Bộ có sẵn: `web/data/fill_presets.js` (`TX.fill_presets`), kiểm bằng `TX.fill_fields.validate_fieldset`.

**Phần của trường (part)** — một trường có thể điền vào nhiều kiểu chỗ:

| Kiểu | part | Ví dụ giá trị `29/10/2026`, `1234567` |
|---|---|---|
| date | `full` / `d` / `m` / `y` / `text` | `29/10/2026` / `29` / `10` / `2026` / `ngày 29 tháng 10 năm 2026` |
| money | `num` / `words` | `1.234.567` / `Một triệu hai trăm ba mươi tư nghìn năm trăm sáu mươi bảy đồng` |
| text | `full` / `upper` | nguyên giá trị / VIẾT HOA (dùng trong tiêu đề) |
| khác | `full` | nguyên giá trị |

Câu "ngày …… tháng …… năm ……" → 3 spot cùng trường, part `d`, `m`, `y`.

### 3.2 Hồ sơ PDF (Profile)

Một loại giấy tờ PDF = danh sách trường cần đọc ở trang 1.

```js
{ id: "qd_phe_duyet", label: "Quyết định phê duyệt", pages: [1],
  region: { y0: 0.02, y1: 0.31, x0: 0.08, x1: 0.93 },  // 1 vùng liền theo tỉ lệ trang (6.2, I2)
  keys: { qd_so: "so", qd_ngay: "ngay" },              // khoá ngắn gửi/nhận AI (I5)
  required: ["qd_so", "qd_ngay", "goi_thau_so", "ma_hieu"],  // null → lỗi, dừng (I4)
  filename_hint: "^(?<so_qd>\\d+)\\.",   // regex tuỳ chọn, nhóm tên = trường, dùng kiểm chéo
  fields: ["so_qd", "ngay_qd", "ky_hieu", "co_quan_ban_hanh", "ma_hieu", "goi_thau", "trich_yeu", "co_quan_chu_quan"] }
```

- Mỗi PDF nạp vào được gán 1 hồ sơ (user chọn; nhớ lựa chọn gần nhất).
- **Chốt:** một phiên, mỗi hồ sơ tối đa 1 PDF. Nạp PDF thứ 2 cùng hồ sơ → hỏi thay thế.
  (Dữ liệu cho bảng lặp lấy từ nguồn danh sách, xem 6.6.)
- Bộ trường + hồ sơ quản lý trong tab, xuất/nhập được bằng JSON, nằm trong file sao lưu chung.

### 3.3 Trường suy ra (derived) — danh sách cố định

`money_words(x)`, `date_text(x)`, `today()`, `upper(x)`, `concat(a," - ",b)`, `join(", ", a, b, c)` (bỏ phần trống),
`end_date(ngay, so_thang)` (= ngày + n tháng − 1 ngày), `sum(ds.cot)`. Không cho viết biểu thức tự do.
Thiếu nguồn → `null` (trừ `join`). Ngày khi viết rời "ngày … tháng …": ngày < 10 và tháng 1, 2 thêm số 0 (NĐ 30/2020).

### 3.4 Giá trị (Value)

```js
{ field: "so_qd", value: "183", raw: "183",
  origin: "ai_pdf" | "user" | "saved" | "derived" | "log",
  pdf: "183.QĐ.TTMS_0001.pdf", page: 1,
  confidence: "high" | "medium" | "low", handwritten: true,
  checks: [{ id: "filename_match", ok: true }],
  status: "pending" | "confirmed" | "edited",   // edited = user sửa giá trị AI
  ai_call: "c3",
  reads: [{ pdf: "183.QĐ…pdf", value: "183" }, { pdf: "thu_chap_thuan.pdf", value: "183" }] }  // cùng trường đọc ở nhiều PDF -> cross_pdf/same_package
```

Trường `derived` tính bằng `TX.fill_fields.resolve(fieldset, values)`; user nhập tay (origin `user`) thì ghi đè giá trị tính.
Bộ trường có thêm `checks: { date_order: [trường ngày theo thứ tự], package: { no, code } }` cho checklist (C4, C5).

**Không tự xác nhận** (theo cổng duyệt đã chốt). Giá trị `confidence = high` + không viết tay + mọi check qua được
**tick sẵn**, user vẫn phải bấm "Xác nhận". Còn lại phải xem từng cái. v1: chữ viết tay **không** được tick sẵn.

Trường không bắt buộc mà không có giá trị → chỗ điền giữ nguyên chữ giữ chỗ, checklist báo `leftover` (Cảnh báo).

### 3.5 Chỗ điền (Spot)

```js
{ id: "s12", part_file: "word/document.xml", para: "¶41",  // mã đoạn như trong văn bản gắn nhãn (¶41, ¶h1, ¶f2)
  start: 18, end: 23,              // offset trong văn bản thuần của đoạn (sau khi đổi mã ngược)
  quote: "(...)", before: "Tên đơn vị: ",
  field: "ten_cong_ty_a", part: "full",
  rule: "R1", confidence: "high",
  origin: "ai" | "memory" | "scan" | "user",
  flags: ["type_mismatch" | "ambiguous" | "not_found" | "overlap" | "unknown_field" | "in_textbox"],
  kind: "inline" | "row",          // row = dòng mẫu của bảng lặp (6.6)
  action: "replace" | "insert_after" | "delete",  // insert_after: nhãn trống "Địa chỉ:" → chèn sau `before`;
                                   // delete: xoá chữ hướng dẫn "[ghi tên nhà thầu trúng thầu]"; replace gồm cả giá trị CŨ còn sót trong mẫu (19)
  color: "green" | "yellow" | "red",
  status: "pending" | "accepted" | "rejected" }
```

Màu: **xanh** = AI/nhớ mẫu, confidence high, không flag. **Vàng** = medium/low hoặc flag nhẹ (`type_mismatch`).
**Đỏ** = không định vị được, chưa gán trường (từ quét), hoặc flag nặng. Đỏ không thể "Xác nhận tất cả".

---

## 4. Đọc file Word

### 4.0 Cổng kiểm định dạng (chốt 2026-12-13)

Chỉ Word chuyển `.doc` → `.docx` mới giữ font (đã thấy Pages làm mất font). Trình duyệt không gọi được Word, nên:

1. **Nhận dạng theo nội dung, không theo đuôi file**: `D0 CF 11 E0` (CFB) + có luồng `WordDocument` → `.doc`;
   `PK` + có `word/document.xml` → `.docx`; `.docm` (có macro) → nhận nhưng cảnh báo; `{\rtf` → RTF, không hỗ trợ;
   còn lại → "Không phải file Word".
2. **Gặp `.doc`** → khoá bước 1, hiện hướng dẫn 3 bước (Mở bằng Word → File › Save As → Word Document (.docx)),
   nút "Chọn file .docx đã lưu". Tool đọc nhanh chữ của `.doc` (CFB + piece table, chỉ chữ) để kiểm ở bước 3.
3. **Kiểm bản `.docx` user đưa** (bảng kết quả Đạt / Cảnh báo / Lỗi, user bấm "Xác nhận dùng file này" mới đi tiếp):

| Kiểm | Cách | Sai thì |
|---|---|---|
| Đọc được | zip hợp lệ, có `word/document.xml`, không mã hoá | Lỗi |
| Do Word lưu | `docProps/app.xml` → `Application` chứa "Microsoft Office Word" | Cảnh báo "File do <app> tạo — font/bố cục có thể đã đổi" |
| Đúng file gốc | so chữ `.doc` vs `.docx` (gộp khoảng trắng): tỉ lệ giống ≥ 99% | < 99%: Cảnh báo kèm các đoạn khác; < 90%: Lỗi "không phải cùng một mẫu" |
| Còn bảng | số bảng `.docx` > 0 nếu chữ `.doc` có ô bảng (ký tự 0x07) | Cảnh báo |
| Font | liệt kê font trong `fontTable.xml` + `styles.xml`; font khai báo trong run ≥ 1 | Cảnh báo nếu không có font nào được khai báo (dấu hiệu chuyển bởi app khác) |
| Chế độ tương thích | `settings.xml` `w:compatSetting compatibilityMode` (11 = giữ bố cục Word 2003) | Chỉ hiển thị |

4. Log ghi: tên + sha256 cả `.doc` và `.docx`, kết quả từng mục kiểm, thời điểm user xác nhận.
5. File xuất là `.docx`. Ghi rõ ở bước 5: "Cần `.doc` thì mở bằng Word → Save As → Word 97-2003 Document".

**Tự chuyển (để sau, cần spike):** tool tự dựng `.docx` từ `.doc` (đọc chữ + bảng + định dạng ký tự/đoạn) hoặc vá thẳng `.doc`.
Chỉ bật khi spike chứng minh Word trên Windows mở không lỗi và font giữ nguyên trên mẫu thật. Khi dùng: hiện cảnh báo
"bản do tool chuyển, không phải Word" + so sánh chữ như mục 3 + **user xác nhận** trước khi đi tiếp.

### 4.1 Part được đọc

`word/document.xml`, `word/header*.xml`, `word/footer*.xml` (theo `word/_rels/document.xml.rels`).
Không đọc: footnotes, endnotes, comments, glossary. File có mật khẩu/ mã hoá → báo lỗi.

### 4.2 Mô hình đoạn

`docx_xml.parse(xmlString)` → `{ tokens, paragraphs }`. Tokenizer giữ nguyên từng byte của mọi thẻ không sửa
(không dùng DOMParser để bảo đảm ghi lại y hệt và chạy được trong Node).

Văn bản thuần của đoạn = nối các phần tử trong các `w:r` (kể cả run nằm trong `w:hyperlink`, `w:smartTag`,
`w:sdt`, `w:fldSimple`, `w:ins`):

| Phần tử | Thành |
|---|---|
| `w:t` | nội dung (đã giải mã `&amp;` …) |
| `w:tab` | `\t` |
| `w:br`, `w:cr` | `\n` |
| `w:noBreakHyphen` | `-` |
| `w:sym` | ký tự tương ứng nếu đọc được, không thì `�` (và không cho spot chạm vào) |
| trong `w:del` / `w:delText` | **bỏ qua** (xem như đã xoá) |
| `w:instrText` (mã field) | bỏ qua |

Mỗi ký tự có bản đồ `offset → (run, node w:t, vị trí trong node)`. Thuộc tính run cần cho nhãn:
`w:highlight`/`w:shd` (tô nền), `w:color` ≠ auto/000000 (chữ màu), `w:u` (gạch chân).

Đoạn trong `w:txbxContent` (text box) và trong `mc:Fallback` → đánh dấu `in_textbox`, **không cho điền** ở v1.
Chỉ đọc nhánh `mc:Choice`.

File có Track Changes sẵn → cảnh báo "File mẫu đang có sửa đổi chưa chấp nhận", vẫn chạy (đọc theo bản đã chấp nhận).

### 4.3 Văn bản gắn nhãn (gửi AI)

```
DOC <tên file>
[¶1 H1] HỢP ĐỒNG MUA BÁN HÀNG HOÁ
[¶2] Hôm nay, ngày ……… tại ⟦hl⟧(địa điểm ký)⟦/hl⟧, chúng tôi gồm:
[¶3 H2] BÊN A (Bên mua)
[¶4] Tên đơn vị: ⟦hl⟧(...)⟦/hl⟧
[T1.r1] [¶6] Mã số thuế ‖ [¶7] ⟦empty⟧
[HDR ¶h1] Số: ⟦u⟧        ⟦/u⟧/HĐMB
```

- Một dòng = một đoạn. `¶n` đánh số toàn cục theo thứ tự đọc document.xml; header/footer đánh `¶h1…`, `¶f1…`.
- `H1/H2/H3`: style có `outlineLvl` hoặc tên style `Heading n`/`Tiêu đề n`.
- Bảng: tiền tố `[Tt.rr]` ở đầu dòng, các ô cách bằng ` ‖ `, mỗi ô vẫn mang `¶n` của đoạn trong ô.
  Ô nhiều đoạn: các đoạn nối bằng ` ¦ `.
- Nhãn trong dòng: `⟦hl⟧…⟦/hl⟧` tô nền, `⟦red⟧…⟦/red⟧` chữ màu, `⟦u⟧…⟦/u⟧` gạch chân (chỉ đánh dấu khi run gạch chân
  chứa toàn khoảng trắng/dấu chấm/gạch dưới), `⟦empty⟧` ô trống, `⟦fn⟧` số chú thích.
- Ký tự `⟦ ⟧ ‖ ¦` xuất hiện sẵn trong văn bản → thay bằng ký tự tương tự an toàn trước khi gắn nhãn, bảng đổi giữ trên máy.
- Đánh số tự động (numbering) không có trong XML → không xuất hiện; chấp nhận.
- `\t` → ` → `, `\n` → ` ⏎ ` (để AI thấy, khi định vị code đổi ngược).

### 4.4 Chia đoạn gửi

Ước lượng token = ký tự / 3. Nếu > 40.000 token: cắt theo ranh giới H1 (không có H1 thì H2, rồi cắt cứng theo
200 đoạn), mỗi phần kèm dòng `CONTEXT: <đường dẫn tiêu đề>`. Gọi tuần tự, gộp kết quả.

---

## 5. Che dữ liệu (`TX.fill_mask`)

### 5.1 Ba lớp

| Lớp | Nguồn | Mặc định |
|---|---|---|
| 1. Giá trị đã biết | mọi Value có `sensitive` (cả các ô của danh sách Excel), kèm biến thể: không dấu, hoa/thường, gộp khoảng trắng, số bỏ dấu phân cách (`0903 123 456` ≡ `0903123456`), tiền `1.234.567` ≡ `1234567` | Bật |
| 2. Regex | MST `\d{10}(-\d{3})?`, CCCD/CMND `\d{12}`/`\d{9}`, điện thoại VN, email, số tài khoản (9–16 số sau nhãn "TK/STK/tài khoản"), số tiền ≥ 4 chữ số kèm "đồng/VNĐ/VND" | Bật |
| 3. Theo nhãn | chữ sau "Ông/Bà", "Đại diện:", "Địa chỉ:", "Chức vụ:" đến hết câu/ô | Tắt |

- Mã che: `<LOAI_n>`, ví dụ `<MST_1>`, `<SDT_2>`, `<TEN_1>`, `<DIACHI_1>`, `<SO_1>`. Cùng giá trị → cùng mã.
  Lớp 1 dùng tên trường: `<ten_cong_ty_a>` **không** dùng (lộ ngữ nghĩa trường gắn với giá trị) → dùng loại chung.
- Chuỗi dạng `<CHU_n>` có sẵn trong văn bản → thoát thành `‹CHU_n›` trước khi che.
- **Không che**: chữ giữ chỗ `(...)`, `……`, `___`, `[ghi …]`, nhãn ("Mã số thuế", "Điện thoại").
- So khớp lớp 1 trên văn bản đã gấp dấu + bản đồ offset (giống `TX.pdf.fold_query`), thay trên văn bản gốc.

### 5.2 Chốt chặn

1. Sau khi che, chạy lại lớp 1 + 2 trên bản đã che. Còn kết quả → **chặn gửi**, hiện danh sách chỗ sót.
2. Màn xem trước: hiện đúng chuỗi sẽ gửi (có ô tìm). Nút **Gửi** chỉ bật sau khi user mở xem trước ít nhất 1 lần
   cho mẫu đó **[MẶC ĐỊNH]**; có tuỳ chọn "Không hỏi lại với mẫu đã nhớ".
3. Đổi mã ngược (`unmask`) chỉ áp vào phần chữ AI chép lại (ngoài tag, §6.3); mã lạ AI tự bịa → spot `not_found`.

### 5.3 Lược mục Bên A (`TX.fill_tags.partyA`, chốt 2026-12-14)

Thông tin Bên A (bệnh viện) luôn có sẵn trong mẫu, tool **không điền**. Trước khi che, code lược hẳn khỏi văn bản gửi AI:
- Khối từ đoạn mở mục Bên A ("BÊN A …", "Bên mua:", "… (sau đây gọi là Bên A)") tới trước đoạn mở mục Bên B
  ("BÊN B …", "Bên bán:", "… (sau đây gọi là Bên B)"), tối đa 40 dòng → một dòng `[¶17–¶27] ⟦BÊN A — đã lược, giữ nguyên⟧`.
- Bảng chữ ký: cột có ô "ĐẠI DIỆN (HỢP PHÁP CỦA) BÊN A" → mọi ô của cột đó thành `⟦BÊN A — đã lược⟧`.
- Chốt chặn: tag AI gắn trong các đoạn đã lược bị bỏ (log `ai.locate.party_a`); chỗ quét được trong đó không đưa vào danh sách.
- AI là bên quyết định: sau khi AI trả về, chỗ code quét thấy mà AI không gắn tag (và chưa có trường) chuyển sang **Đã bỏ** (lý do `ai_skip`, log `ai.locate.skip_scan`, khôi phục được) — không đưa vào "Cần xử lý". "Cần xử lý" chỉ còn tag AI không đặt được.
- Không nhận ra mục Bên A → bật che lớp 3 cho lần gửi đó và màn xem trước báo rõ.
- Câu điều khoản nhắc "Bên A …" (vd "Bên A cam kết thanh toán…") không bị lược.

---

## 6. AI

### 6.1 Adapter

```js
TX.ai.adapters.claude / .gemini = {
  id, label, hosts: ["api.anthropic.com"],
  async listModels(key) -> [{ id, label, vision: bool }],
  async test(key, model) -> { ok, ms, error? },
  async readImage({ key, model, image: {mime, base64}, profile, fields, signal }) -> { result, usage, raw },
  async locate({ key, model, text, fields, rules, signal }) -> { result, usage, raw },
  estimate({ model, inputChars, images, outputTokens }) -> { usd },     // theo bảng giá trong cấu hình
  error(e) -> { code: "auth"|"quota"|"rate"|"overloaded"|"network"|"blocked"|"bad_output"|"other", message_vi }
}
```

`TX.ai.call(kind, payload)`: chọn nhà theo cấu hình → timeout 60 s → lỗi `rate`/`overloaded`/`network` thử lại
2 lần (2 s, 6 s) → hết thì sang nhà dự phòng (nếu có key) → hết thì báo lỗi, phiên vẫn tiếp tục được bằng tay.
Lỗi `auth`/`quota`/`blocked` không thử lại.

- Claude: SDK `dangerouslyAllowBrowser: true` (sinh header `anthropic-dangerous-direct-browser-access`), `max_tokens` 200
  (readImage) / 8.000 (locate), structured output `output_config.format = {type: "json_schema", schema}`.
  Tắt thinking theo model (kiểm 2026-12-13): Haiku 5.5 `{type: "disabled"}`; Sonnet 5.5 `{type: "between_tools"}`;
  Opus 5.5 không tắt được → `effort: "low"` và nới `max_tokens` (≥ 2.000).
- Gemini: `responseMimeType: "application/json"` + `responseJsonSchema` (cùng JSON schema với Claude);
  `gemini-2.5-flash*` tắt thinking bằng `thinkingBudget: 0`, model khác nới `maxOutputTokens`.
- Đã làm (T044–T045): adapter có hàm chung `json({key, model, system, parts, schema, maxTokens, signal})`;
  `readImage`/`locate` là prompt + schema dựng trên hàm này (T049, Phase 7).
- Tên tham số SDK cụ thể kiểm lại theo tài liệu SDK lúc code, không viết theo trí nhớ.
- **Mọi kết quả AI kiểm lại schema bằng code** (không tin structured output tuyệt đối). Sai schema → `bad_output`,
  thử lại 1 lần.

### 6.2 readImage — đọc trang 1 PDF

Ảnh: `TX.pdf.capture_page1(doc, {region})` → render trang 1 ~200 DPI → cắt theo `profile.region` → chỉnh mép, cắt sát
(dưới đây) → thu về rộng 900 px → thang xám → JPEG 0,8. Đo trên mẫu thật: 54–111 KB.

Code **tự chụp** khi import, không cần user làm gì. Ở hộp xem trước, user **kéo khung cắt** (đổi kích thước/vị trí
trên ảnh trang 1) nếu vùng mặc định thiếu thông tin; bấm "Lưu vùng này cho hồ sơ" thì lần sau hồ sơ đó dùng vùng mới
(ghi đè `profile.region` theo tỉ lệ trang). **[MẶC ĐỊNH]** — làm ở P5.

**Gom ảnh (chốt 2026-12-14): mọi PDF của phiên gửi trong 1 lần gọi** (`TX.fill.readImages`). Thứ tự phần gửi:
"Ảnh a1 — loại giấy tờ + khoá cần đọc", ảnh 1, "Ảnh a2 — …", ảnh 2…; schema `{a1:{…khoá hồ sơ 1…}, a2:{…}}`,
`max_tokens` = 200 × số ảnh; không gửi tên file. Kết quả tách theo `aK` rồi `applyRead` từng PDF theo thứ tự (kiểm chéo
giữa PDF như cũ). Lỗi AI → mọi PDF trong lần gửi ghi lỗi. Giao diện: 1 nút "Đọc (lại) bằng AI (N ảnh, gửi 1 lần)" dưới các
ảnh; mỗi ảnh chỉ còn "Sửa vùng cắt…". `ai_calls` ghi 1 mục `{kind:"readImage", pdfs:[…], images:[{w,h,bytes}]}`.

**Giảm ảnh theo vùng cần đọc (chốt 2026-12-13): mỗi PDF gửi ĐÚNG 1 ảnh, rộng 900 px.**
- `profile.region = {y0, y1}` — **1 vùng liền** theo tỉ lệ chiều cao trang 1 (+ `x0, x1`, mặc định 0,08–0,93 để bỏ lề).
  Khai báo một lần cho mỗi loại giấy tờ; user kéo chỉnh được và lưu lại (xem trên).
- **Code tự chỉnh mép cắt**: mỗi mép dời trong khoảng ±1,5% chiều cao tới hàng ít điểm đen nhất (khe giữa 2 dòng chữ),
  để không cắt ngang dòng. Thuần code (đếm điểm ảnh trên canvas), không cần AI.
- Thang xám, rộng 900 px, JPEG 0,8. Không gửi dải phóng to riêng.
- Trường bắt buộc trả `null` → **báo lỗi, dừng** bước đọc PDF đó (I4).
- Cắt sát nội dung: bỏ hàng/cột trắng ở 4 mép (hàng/cột có < 3 điểm đen), bỏ qua vết bẩn lẻ (dải < 6 px), **chừa lề 2,5% bề rộng trang mỗi bên** (lề 10 px làm chữ sát mép, trông như bị cắt).
  Lề là viền trắng thêm vào, không lấy thêm phần trang (tránh lọt nửa dòng chữ kế bên) — đã làm T048.
- Đo trên mẫu thật sau khi cắt sát (token ≈ rộng × cao / 784): QĐ 900×418 ≈ 480; thư chấp thuận 900×532 ≈ 610; TTK 900×404 ≈ 460
  (cả trang ≈ 1.600).

Prompt (cố định trong code, tiếng Việt): đọc ảnh văn bản hành chính VN; chỉ trả trường trong danh sách; không đoán,
không đọc được → `null`; ghi `handwritten` nếu chữ viết tay; giữ nguyên chính tả.

**Đầu ra rút gọn (chốt 2026-12-13): chỉ nội dung, không giải thích.**
- JSON phẳng, khoá ngắn do hồ sơ khai báo (`so`, `ngay`, `goi`, `mh`…), giá trị là chuỗi đúng như in trên giấy, ngày dạng `dd/mm/yyyy`.
- `"?"`: danh sách khoá AI không chắc. Không trả độ tin cậy từng trường, không trả cờ viết tay (code biết từ hồ sơ trường nào hay viết tay).
- Không đọc được → `null`. `max_tokens` 200, tắt thinking, prompt ghi "Chỉ trả JSON. Không giải thích."
- **Chỉ đọc trường được dùng** (điền Word hoặc kiểm chéo): bỏ tên gói thầu dài, tên kế hoạch, số thuốc.

```json
{"so":"99","ngay":"29/10/2026","goi":1,"mh":"ABC.26.01","?":[]}
```
Ước ~35–85 token ra mỗi PDF (trước: ~250).

Code kiểm sau khi nhận: `name` có trong hồ sơ (thừa → bỏ, ghi log), parse theo `type` (không parse được → giữ
`raw`, `confidence = low`), kiểm chéo `filename_hint`, ngày không ở tương lai > 1 năm, MST checksum.

### 6.3 locate — tìm chỗ điền trong Word

Đầu vào: văn bản gắn nhãn đã che, danh sách trường `{name, label, description, type, parts}` **không có giá trị**,
rule của user (văn bản tự do, mặc định R1–R5 dưới), và hướng dẫn cố định.

Rule mặc định (sửa được ở Cấu hình):
- R1: chữ trong ngoặc tròn/vuông mang ý hướng dẫn điền là chỗ cần điền.
- R2: chữ tô vàng là chỗ cần thay.
- R3: chuỗi dấu chấm / gạch dưới sau một nhãn là chỗ cần điền.
- R4: mục BÊN A (bên mua) giữ nguyên, không điền; trường Bên B chỉ điền vào mục BÊN B (code còn lược hẳn mục Bên A, §5.3).
- R5: không đụng vào chú thích (1), (2) và mục lục.
- R6: giá trị CŨ đã điền sẵn trong mẫu (số/ngày quyết định, mã hiệu, số hợp đồng, ngày hiệu lực…) mà ứng với một trường cũng là chỗ cần thay.
- R7: nhãn kết thúc bằng `:` mà sau đó trống là chỗ cần điền (chèn sau nhãn); chữ hướng dẫn trong `[...]` thì xoá.

Danh sách trường gửi kèm có cả trường `list` với tên các cột, để AI nhận ra dòng mẫu bảng lặp.

Schema trả về (kiểu tag, chốt 2026-12-14 — thay cho `spots: [{para, quote, before, …}]`):
```json
{ "rows":   [ { "table": "T2", "row": 2, "list": "ds_thuoc", "cells": [ { "c": 1, "col": "#stt" }, { "c": 2, "col": "ten_thuoc" } ] } ],
  "paras":  [ { "para": "¶12", "text": "thực hiện gói thầu số {goi_thau_so} theo Quyết định số {qd_so}/{qd_ky_hieu} ngày {qd_ngay}",
                "rule": "R6", "confidence": "high" } ],
  "unsure": [ { "para": "¶9", "quote": "(…)", "reason": "không có trường phù hợp" } ] }
```
- `text` = chữ của **riêng đoạn đó** chép nguyên văn, mỗi chỗ cần điền thay bằng tag `{truong}` / `{truong:part}`;
  chữ hướng dẫn cần xoá → `{-}`. AI không viết giá trị.
- Code (`TX.fill_tags.toSpots`): tách chữ ngoài tag, đổi ngược mã che, bỏ nhãn ⟦⟧, khớp lần lượt vào đoạn gốc (nới khoảng trắng,
  số dấu chấm/…/_, kiểu ngoặc kép, gạch nối). Phần nằm giữa hai đoạn khớp = chỗ điền (`replace`); rỗng = `insert_after`;
  dãy ≥ 2 khoảng trắng = chỗ trống → thay, chừa 1 khoảng hai bên. Khớp nới hoặc AI bỏ phần đầu/cuối đoạn → `loose` (vàng).
  Chữ không khớp, hai tag liền nhau, mã bịa, `{-}` không có gì để xoá → spot đỏ kèm lý do.
- Ra đúng dạng spot (§3.5, có start/end) nên bước điền, kiểm, nhớ mẫu không đổi.
- Chèn giữa hai chữ: code tự thêm khoảng trắng trước/sau giá trị.

### 6.4 Kiểm spot (`TX.fill_spots.validate`)

Thứ tự, dừng ở lỗi nặng đầu tiên (spot từ tag đã có start/end → bước 3 chỉ kiểm lại đúng offset):

0. Spot từ tag có lỗi khớp → `not_found` (đỏ, kèm lý do); `loose` → vàng.
1. `unmask(quote)`, `unmask(before)`; bỏ nhãn ⟦⟧; đổi ` → `/` ⏎ ` ngược.
2. Đoạn `para` tồn tại → không thì `not_found` (đỏ).
3. Tìm mọi vị trí `quote` trong văn bản đoạn; lọc theo `before` (so sau khi gộp khoảng trắng).
   1 vị trí → OK. 0 → thử khớp nới (số lượng dấu chấm/`…`/`_` khác nhau, khoảng trắng) → 1 thì OK + vàng.
   Còn 0 → `not_found`. > 1 → `ambiguous` (đỏ).
   `insert_after` (quote rỗng): vị trí = ngay sau `before`; `before` phải khớp đúng 1 chỗ và kết thúc bằng `:` (bỏ khoảng trắng).
4. `field` có trong bộ trường, `part` hợp kiểu → không thì `unknown_field` (đỏ).
5. Kiểu hợp ngữ cảnh: `before` chứa "ngày/tháng/năm" mà kiểu ≠ date, "MST/mã số thuế" mà ≠ mst, "điện thoại" mà ≠ phone,
   "số tiền/giá" mà ≠ money/number → `type_mismatch` (vàng).
6. Chồng lấn spot khác → spot sau `overlap` (đỏ). Trong text box → `in_textbox` (đỏ, không điền).
7. Cùng trường + cùng part ở nhiều chỗ: OK (sẽ cùng giá trị — kiểm ở checklist).

### 6.5 Quét lưới an toàn (`TX.fill_spots.scan`)

Chạy trên văn bản thuần, kể cả khi AI tắt:
- `\(\s*(?:\.{2,}|…+|_{2,}|x{2,})\s*\)`, `\[[^\]]{0,60}\]` có chữ "ghi|điền|nhập|tên", chuỗi `[.…]{4,}` hoặc `_{4,}`,
  run tô nền, run gạch chân chỉ chứa khoảng trắng, chuỗi ≥ 3 khoảng trắng giữa hai chữ ("hợp đồng số          , ngày"),
  nhãn kết thúc bằng `:` ở cuối đoạn, ô bảng trống mà ô bên trái có chữ kết thúc bằng `:` hoặc là nhãn.
- Kết quả không trùng spot nào → spot `origin: "scan"`, chưa có trường, màu đỏ, nằm trong danh sách "Có thể bị bỏ sót".
- Dòng bảng có ≥ 2 ô giữ chỗ (hoặc ô STT trống + ô giữ chỗ) → gợi ý "dòng mẫu bảng lặp" (6.6), user xác nhận.

### 6.6 Bảng lặp (code nhân dòng và điền)

Ví dụ dòng mẫu `| (...) | (...) | (...) | (...) |` → N dòng theo N bản ghi.

**Dữ liệu:** trường kiểu danh sách `{ name: "ds_thuoc", type: "list", columns: [Field…] }`. Giá trị =
`rows: [{ten_thuoc, so_luong, don_gia, …}, …]`, mỗi dòng có nguồn (file, sheet, số dòng Excel).

**Nguồn danh sách = file Excel user cung cấp (chốt 2026-12-13). Thuần code, không gửi AI.**
1. Đọc bằng `TX.app.openWorkbook` (SheetJS, có sẵn): user chọn sheet, dòng tiêu đề, dòng bắt đầu; xem trước 12 dòng.
2. **Ánh xạ cột:** mỗi cột của danh sách (`ten_thuoc`, `so_luong`…) ← một cột Excel. Code đoán theo tên tiêu đề
   (so không dấu, không phân biệt hoa thường, dùng `label` + tên gợi ý của trường), user sửa bằng dropdown A..AZ.
3. **Lọc:** danh sách điều kiện, nối bằng VÀ:
   `{ col: "C", op: "=" | "≠" | "chứa" | "không chứa" | "trống" | "không trống" | "≥" | "≤" | "trong khoảng", value }`.
   `value` là chữ/số cố định hoặc tham chiếu giá trị đã duyệt ở bước 2, ví dụ `{{goi_thau}}` → chỉ lấy dòng của gói
   thầu đọc từ PDF. So chữ: gộp khoảng trắng, không phân biệt hoa thường; tuỳ chọn "bỏ dấu".
   Tự bỏ dòng trống toàn bộ và dòng tổng cộng (ô đầu chứa "Tổng/Cộng"), ghi lý do loại. **[MẶC ĐỊNH]**
4. **Sắp xếp** (tuỳ chọn): theo 1 cột tăng/giảm; mặc định giữ thứ tự file.
5. **Chuyển giá trị:** ô số giữ số thật (không lấy chữ hiển thị), ngày Excel (số serial) → ngày, tiền → `money`;
   ô không chuyển được theo kiểu → đánh dấu đỏ trong bảng xem trước.
6. Bảng xem trước các dòng sau lọc: số dòng, dòng bị loại vì sao; **user duyệt** mới dùng (cổng duyệt bước 2).
7. Cấu hình Excel (sheet, dòng, ánh xạ, bộ lọc) lưu theo trường danh sách để lần sau dùng lại.

**Nhận dạng dòng mẫu:** AI (trong `locate`) hoặc quét 6.5 đề xuất `kind: "row"`:
`{ table: "T2", row: 2, list: "ds_thuoc", cells: [{c:1, col:"#stt"}, {c:2, col:"ten_thuoc"}, …] }`.
`#stt` = số thứ tự tự sinh. User duyệt ánh xạ ô → cột ở bước 3 như spot thường.

**Code điền (thuần code, không AI):**
1. Lấy XML `w:tr` dòng mẫu. Với mỗi bản ghi i: sao chép dòng, trong từng ô thay chữ giữ chỗ bằng giá trị cột
   (cùng thuật toán 8.1, giữ rPr), `#stt` = i+1.
2. Chèn N dòng vào vị trí dòng mẫu, xoá dòng mẫu. N = 0 → giữ dòng mẫu, checklist báo Cảnh báo.
3. Track Changes: dòng mới có `<w:trPr><w:ins …/></w:trPr>` + run trong `w:ins`; dòng mẫu đánh `<w:del>` ở `w:trPr`.
4. Dòng tổng cộng ngay dưới (nếu có trường `derived: sum(col)`) do code tính, không lấy từ AI.
5. Nhiều bảng lặp trong cùng file: mỗi bảng một danh sách.

**Checklist thêm:** số dòng = số bản ghi; mọi ô dòng mới có giá trị; STT liên tục; tổng = tổng cột.

### 6.7 Nhớ mẫu

- Vân tay mẫu = sha256 của văn bản gắn nhãn **sau khi che lớp 2** và gộp khoảng trắng.
- Lưu `{fingerprint, name, spots:[{para, quote, before, field, part, rule}], fieldset_hash, saved_at}` sau khi user
  xuất file thành công (chỉ spot `accepted`).
- Gặp lại đúng vân tay + bộ trường chưa đổi → nạp spot `origin: "memory"`, không gọi AI, vẫn chạy kiểm 6.4 + quét 6.5.
- Tối đa 200 mẫu, LRU. Xoá/xem ở Cấu hình.

Đã làm (T058): khoá = vân tay + id bộ trường; `fieldset_hash` chỉ băm `fields` (đổi vùng chụp PDF / quy tắc không làm mất
bộ nhớ). Mỗi spot lưu thêm `start/end/action`; khi nạp thử đúng offset cũ trước (chữ + `before` phải khớp), lệch thì tìm lại
theo quote/before như spot AI. Nhớ cả dòng mẫu bảng lặp `{table, row, list, cells}`. Spot nhớ: id `m1…`, `confidence: high`,
chờ duyệt (nút "Nhận N chỗ xanh (mẫu đã nhớ)"). Nạp tự động lần đầu vào bước 3; bộ trường đã đổi thì báo, không nạp.
LRU theo lần dùng gần nhất. Log ghi `template.fingerprint`. Cấu hình › Điền mẫu: danh sách, Xoá, Xoá hết.

---

## 7. File log (JSON)

Tên: `<tên mẫu>_dienmau_YYYYMMDD_HHMMSS.json`. Không chứa API key, không chứa bảng mã che.

```json
{
  "schema": "toolexcel.fill-log/1",
  "app_version": "0.7.0",
  "created_at": "2026-12-13T09:30:00+07:00",
  "template": { "name": "hop_dong_mau.docx", "sha256": "…", "fingerprint": "…", "paragraphs": 212 },
  "semantic": { "at": "…", "sent": 42, "call": "c5", "warnings": [ { "spot": "s12", "kind": "role", "msg": "…" } ] },
  "lists": [ { "field": "ds_thuoc", "excel": { "name": "…xlsx", "sha256": "…", "sheet": "…", "header_row": 1,
               "start_row": 2, "map": { "ten_thuoc": "C" }, "filters": [ … ] }, "rows_in": 163, "rows_used": 12,
               "rows": [ { "excel_row": 7, "values": { … } } ] } ],
  "pdfs": [ { "name": "183.QĐ.TTMS_0001.pdf", "sha256": "…", "pages": 150, "profile": "qd_ttms",
              "capture": { "region": [0.02, 0.31], "px": [900, 418], "sent": true, "previewed": true } } ],
  "fieldset": { "hash": "…", "fields": [ /* Field[] */ ] },
  "values": [ /* Value[] */ ],
  "spots":  [ /* Spot[] + "value_written": "…" */ ],
  "ai_calls": [ { "id": "c3", "kind": "readImage|locate|semantic", "provider": "claude", "model": "claude-haiku-5-5",
                  "at": "…", "ms": 2310, "input_chars": 0, "images": 1, "usage": { "input_tokens": 1890, "output_tokens": 310 },
                  "usd_est": 0.0004, "result": "ok|error", "error": null, "masked_text_sha256": "…" } ],
  "checklist": [ { "id": "complete", "level": "ok|warn|error", "items": [ { "spot": "s12", "msg": "…" } ] } ],
  "output": { "name": "hop_dong_mau_dienmau_….docx", "sha256": "…", "mode": "track|direct" },
  "decisions": [ { "at": "…", "what": "spot.accept|value.edit|…", "ref": "s12", "from": "…", "to": "…" } ]
}
```

Tuỳ chọn "Log kèm văn bản đã che gửi AI" (mặc định tắt) — để kiểm tra lại đã gửi gì.

Log chứa giá trị thật (không che) → là file nhạy cảm, lưu ở máy user như file Word đã điền.

---

## 8. Điền và xuất

### 8.1 Áp chỉnh sửa (`TX.docx_xml.apply`)

Với mỗi spot `accepted`, giá trị = `format(value, field.type, part)`:

- **Track Changes (mặc định)**: tách run đầu tại `start`, run cuối tại `end`; các run ở giữa bọc trong
  `<w:del w:id w:author="ToolExcel" w:date>` (đổi `w:t` → `w:delText`); chèn ngay sau
  `<w:ins …><w:r><w:rPr>(rPr của run đầu, bỏ highlight nếu bật "Bỏ tô vàng")</w:rPr><w:t xml:space="preserve">giá trị</w:t></w:r></w:ins>`.
- Run chèn mới thêm `<w:highlight w:val="green"/>` khi bật "Giữ tô sáng chỗ đã điền" (bước 4 luôn tô trong bản xem trước).
- **Ghi thẳng**: giống trên nhưng không bọc del/ins, xoá các phần chữ cũ.
- `w:id` mới = max id trong part + 1… Ngày theo giờ máy, ISO.
- Áp từ spot cuối đoạn về đầu để offset không lệch. Ký tự XML trong giá trị được escape.
- Tuỳ chọn Comment (mặc định tắt): ghi "trường · nguồn" tại mỗi chỗ điền (thêm `word/comments.xml` + rels + content type).
- Part không sửa giữ nguyên byte; zip ghi lại bằng JSZip (DEFLATE), giữ thứ tự entry.

### 8.2 Xuất

- `.docx` → `TX.app` cơ chế lưu sẵn có (hỏi nơi lưu / tải về theo Cấu hình). Tên: `<tên mẫu>_dienmau_<thời gian>.docx`.
- Log `.json` cùng tên, **tự ghi khi xuất .docx, không hỏi nơi lưu** (chốt 2026-12-14): vào "Thư mục lưu log" chọn 1 lần ở
  Cấu hình › Điền mẫu (`showDirectoryPicker`, handle lưu ở `fill.log_dir` trong IndexedDB, không vào sao lưu). Chưa chọn
  thư mục / trình duyệt không hỗ trợ / không cấp quyền ghi → tải về thư mục Tải xuống. Nút "Lưu lại log JSON" ghi thêm bản hiện tại.
- Báo cáo mapping: sheet Excel 1 trang (ExcelJS đã có): Chỗ · Đoạn (trích) · Trường · Giá trị · Nguồn · Tin cậy · Trạng thái.

Đã làm (T059): nút "Báo cáo mapping (.xlsx)" ở bước 5, tên `<tên mẫu>_dienmau_<thời gian>_mapping.xlsx`. Mỗi spot 1 dòng theo
thứ tự trong văn bản (cả spot bỏ/chờ); trích đoạn ±40 ký tự, chỗ điền trong `[…]`; giá trị = chữ đã ghi vào file (sau định
dạng). Dòng mẫu bảng lặp: cột đã ghép, số dòng, file/sheet Excel. Tin cậy = nguồn chỗ (+ độ chắc của AI) + độ chắc giá trị AI
đọc PDF + flag. Khổ ngang, vừa 1 trang bề ngang, dòng tiêu đề cố định + lọc.

---

## 9. Checklist (`TX.fill_check.run(before, after, session)`)

| id | Kiểm | Mức khi sai |
|---|---|---|
| `complete` | mọi spot accepted đã có giá trị; trường `required` có giá trị | Lỗi |
| `leftover` | không còn `(...)`, `……`, `[ghi …]`, chữ tô vàng trong document (trừ spot rejected, text box) | Cảnh báo |
| `format` | ngày hợp lệ; MST 10/13 số + checksum; CCCD 12 số; email; điện thoại VN; tiền parse được | Lỗi |
| `consistent` | cùng trường cùng giá trị ở mọi chỗ; số tiền bằng số = bằng chữ (code tự đọc lại chữ); ngày ký ≤ ngày hiệu lực (nếu có cả hai trường được gắn vai trò) | Lỗi |
| `untouched` | văn bản mỗi đoạn sau khi bỏ phần spot = trước khi bỏ; số đoạn, số bảng không đổi; entry zip khác giữ nguyên byte | Lỗi (chặn xuất) |
| `xml` | mọi part đã sửa đọc lại được bằng tokenizer, thẻ cân | Lỗi (chặn xuất) |
| `stale` | sau khi điền, tìm trong toàn văn các chuỗi cùng dạng với giá trị đã điền (vd `\d+/QĐ-TTMS`, mã hiệu `[A-Z]{3}\.\d{2}\.\d{2}`, ngày) mà khác giá trị → nghi giá trị cũ sót | Cảnh báo |
| `cross_pdf` | cùng trường đọc được từ 2 PDF (vd số/ngày QĐ viết tay ở QĐ, đánh máy ở thư chấp thuận) phải khớp | Lỗi |
| `same_package` | mọi PDF cùng gói thầu với Word: số gói + mã hiệu khớp (vd TTK Gói 2 nạp cho HĐ Gói 1). Giá trị từ PDF lệch gói **tô đỏ**, chặn tick sẵn, nêu trong checklist review (chốt 2026-12-13) | Lỗi |
| `trace` | mọi giá trị có `origin` + nguồn | Cảnh báo |
| `semantic` (tuỳ chọn, AI) | gửi các câu đã điền **đã che lại** + tên trường; AI trả cảnh báo vai trò A/B, chức danh–người… **Chạy đầu bước 4** để cảnh báo hiện ngay trên chỗ user đang duyệt | Chỉ cảnh báo |

`semantic` — đã làm (T060): nút "Kiểm ngữ nghĩa bằng AI…" ở thanh bước 4 (chỉ hiện khi AI bật + có key), xem trước rồi Gửi.
Gửi: danh sách trường dùng + mỗi đoạn có chỗ điền (bản ghi thẳng), chỗ điền bọc `⟪id · trường⟫giá trị⟪/⟫`, kèm ≤ 2 đoạn
phía trên làm "(ngữ cảnh)"; che lớp 1–2 (+3 nếu bật) với cả chữ đã ghi của trường nhạy cảm; còn `leaks` thì không gửi.
Schema `{warnings:[{spot, kind: role|title_person|type|consistency|other, msg}]}`; spot không nằm trong danh sách đã gửi bị bỏ.
Kết quả ở `session.semantic` (vào log), hiện "AI nghi: …" dưới từng chỗ + chip đếm; checklist thêm mục `semantic` mức Cảnh
báo, không chặn. Quay về bước ≤ 3 thì xoá.

MST checksum: dùng trọng số 31,29,23,19,17,13,7,5,3 — **kiểm với ≥ 20 MST thật trước khi để mức Lỗi**; trước đó Cảnh báo.
Bấm vào mục checklist → cuộn tới chỗ trong bản xem trước.

---

## 10. Giao diện

### 10.1 Tab "Điền mẫu" (thêm sau tab SearchPDF, biểu tượng `file`)

Thanh bước trên cùng: **1 Nạp file · 2 Dữ liệu · 3 Duyệt bản điền · 4 Kiểm & xuất** (chốt 2026-12-14: bỏ bước "Đề xuất điền";
bước 3 gộp trạng thái S2 + S3, trạng thái phiên S0–S6 giữ nguyên).
Bước chưa tới bị mờ; nút "Tiếp" khoá khi bước hiện tại còn mục chờ duyệt.

**Bước 1 — Nạp file**
- Ô thả/chọn file Word (1 file). Đọc xong hiện: số đoạn, số bảng, header/footer, cảnh báo (track changes, text box).
- Ô thả/chọn PDF (nhiều file). Mỗi PDF một dòng: tên, số trang, hồ sơ (chọn), ảnh thu nhỏ trang 1 đã cắt.
- Ô chọn file Excel danh sách (khi bộ trường có trường kiểu danh sách).
- Ô "Bộ trường" (chọn bộ đã lưu / sửa).

**Bước 2 — Dữ liệu**
- Khung "Danh sách từ Excel": sheet, dòng tiêu đề/bắt đầu, ánh xạ cột, bộ lọc, bảng xem trước sau lọc (6.6). User duyệt.
- Bảng trường: Trường · Giá trị (sửa được) · Nguồn · Tin cậy · Trạng thái. Trường `user` là ô nhập; `derived` chỉ đọc.
- Bấm một trường từ PDF → khung phải hiện ảnh trang 1, có khung đánh dấu vùng nếu AI trả toạ độ (v1: không, chỉ ảnh).
- Nút "Đọc bằng AI" (mỗi PDF hoặc tất cả) → hộp xem trước ảnh (nếu bật) → gửi → điền vào bảng.
- Nút "Xác nhận các giá trị chắc chắn". Sang bước 3 khi trường required đều `confirmed`/`edited`.

**Bước 3 — Duyệt bản điền** (gộp "Chỗ điền" + "Duyệt bản đã điền", chốt 2026-12-14)
- Vào bước (lần đầu): code quét chỗ trống + dòng mẫu bảng lặp → mẫu đã nhớ (§6.7) thì nạp chỗ cũ;
  không thì (AI bật) tự mở màn xem trước văn bản gửi AI (§5.2) → Gửi → AI gắn tag (§6.3).
- `TX.fill.autoAccept`: tự nhận chỗ AI / mẫu đã nhớ không đỏ, có trường (hoặc xoá chữ hướng dẫn), và dòng mẫu đã ghép cột.
  Chỗ đỏ, chỗ AI không định vị được, chỗ code quét thấy → mục **Cần xử lý** (chọn trường để điền, hoặc Bỏ).
- Trái: bản **đã điền** (code điền vào bản sao), giá trị tô xanh (cam = user thêm/sửa), chỗ cần xử lý tô đỏ (dời vị trí theo giá trị đã điền).
- Phải: Cần xử lý · Bảng lặp (ghép ô → cột, số dòng đã điền, ô "Đúng") · Đã điền (ô "Đúng", Sửa giá trị, Bỏ, đổi trường/part,
  nguồn chỗ: AI / nhớ / user / quét) · Đã bỏ (Khôi phục) · AI không chắc.
- Thanh công cụ: Tìm (lại) bằng AI… · Thêm chỗ điền từ chữ đang bôi (bôi trên bản đã điền; code đổi về vị trí trong mẫu gốc,
  chặn chọn trong giá trị đã điền hoặc dòng bảng mới sinh) · Xác nhận tất cả (bật sau khi cuộn hết danh sách) · Bỏ các chỗ còn chờ ·
  Kiểm ngữ nghĩa bằng AI….
- Tiếp (`TX.fill.reviewGate` → `finishReview`, S2 → S3 → S4): hết chỗ chờ, mọi chỗ đã nhận có trường, mọi chỗ đã nhận đánh dấu "Đúng".

**Bước 4 — Kiểm & xuất**
- Chạy checklist tự động. Bảng checklist ba mức; Lỗi chặn nút xuất (trừ khi user tick "Vẫn xuất").
- Chế độ: Track Changes / Ghi thẳng; Bỏ tô vàng; Giữ tô sáng chỗ đã điền trong file xuất (mặc định bật, để người
  duyệt sau thấy ngay); Thêm comment.
- Nút: Xuất .docx · Xuất log · Xuất báo cáo · Lưu mẫu vào bộ nhớ (tự bật khi xuất).

Thanh trạng thái khi ở tab này: tên mẫu · số PDF · spot (xanh/vàng/đỏ) · AI: tắt/Claude Haiku…

### 10.2 Tab Cấu hình — mục mới

**AI**
- Bật AI (mặc định tắt). Lần đầu bật → hộp thông báo dữ liệu gửi đi đâu, ảnh PDF không che.
- Nhà cung cấp chính; dự phòng (không / nhà còn lại).
- Mỗi nhà: ô API key (ẩn, nút hiện), Lưu key: "trên máy này" / "chỉ phiên này"; nút Xoá key; Model (danh sách từ
  `listModels` + gõ tay), riêng model đọc ảnh và model tìm chỗ; nút "Kiểm kết nối".
- Xem trước trước khi gửi: ảnh PDF (bật), văn bản Word (bật).
- Bảng giá (USD / 1M token vào/ra) sửa được, dùng cho ước chi phí; tổng ước chi phí hôm nay / tháng này.
- Giới hạn chi tiêu/ngày (USD, mặc định 1): vượt thì chặn gọi AI, báo user. Đặt thêm giới hạn ở Console của nhà cung cấp.
- Gemini gói miễn phí: cảnh báo "Google có thể dùng dữ liệu gửi lên" cạnh ô key.

**Điền mẫu**
- Rule tìm chỗ điền (ô văn bản, mặc định R1–R5, nút khôi phục).
- Lớp che 3 (bật/tắt), danh sách nhãn lớp 3.
- Bộ trường & hồ sơ PDF: **trình sửa** (thêm/sửa/xoá trường: tên, nhãn, mô tả, kiểu, nguồn, bắt buộc; hồ sơ: chọn trường, vùng cắt, gợi ý tên file; cột của trường danh sách), xuất/nhập JSON.
- Mẫu đã nhớ: danh sách, xoá.

API key **không** vào file sao lưu (`exportBackup` bỏ `ai.keys`). Disclaimer chân trang đổi theo trạng thái:
"AI: tắt — không gửi dữ liệu ra ngoài" / "AI: bật (Claude) — chỉ gửi khi bạn bấm Gửi".

---

## 11. Lưu trữ (`TX.store` keys)

| Key | Nội dung | Vào sao lưu |
|---|---|---|
| `fill.fieldsets` | bộ trường + hồ sơ PDF + cấu hình Excel theo trường danh sách (có `schema` version) | Có |
| `fill.saved` | giá trị cố định nguồn `saved` (Bên B), `{ schema, values: { field: chuỗi } }` | Có |
| `fill.lists` | cấu hình Excel theo trường danh sách (`<bộ trường>.<trường>`: sheet, dòng tiêu đề, ánh xạ, bộ lọc) | Có |
| `fill.memory` | mẫu đã nhớ `{ schema, items: [{ fingerprint, name, fieldset_id, fieldset_hash, spots, rows, saved_at, used_at }] }` | Có |
| `fill.settings` | chế độ điền, lớp che, xem trước | Có |
| `fill.log_dir` | thư mục lưu log (FileSystemDirectoryHandle, chỉ IndexedDB) | Không |
| `fill.session` | phiên đang làm (bytes Word/Excel ≤ 30 MB, ảnh trang 1) | Không |
| `ai.settings` | nhà, model, dự phòng, bảng giá, giới hạn ngày | Không (theo máy, chốt khi code) |
| `ai.keys` | API key | **Không** |
| `ai.usage` | tổng token/chi phí theo ngày (90 ngày) | Không (theo máy) |

Quy tắc tìm chỗ điền nằm trong bộ trường (`fieldset.rules`), không có key `fill.rules` riêng.

Key lưu dạng chữ thường trong IndexedDB của trình duyệt — ghi rõ ở Cấu hình.

---

## 12. Mạng và bảo mật

- Chỉ hai host: `api.anthropic.com`, `generativelanguage.googleapis.com`. Adapter kiểm host trước khi gọi.
- Thêm CSP vào `shell.html`:
  `connect-src https://api.anthropic.com https://generativelanguage.googleapis.com; worker-src blob:` —
  **phải thử lại với PDF.js worker Blob và mọi tab hiện có** trước khi giữ.
- Không gọi mạng khi AI tắt (test: chạy cả luồng với AI tắt, theo dõi không có request).
- Sửa `CONTRACT.md` mục 1: cho phép 2 SDK + 2 host khi user bật AI; lõi vẫn không mạng.

---

## 13. Lỗi (thông điệp tiếng Việt, hiện nguyên văn)

| Tình huống | Thông điệp |
|---|---|
| File `.doc` | "Đây là file Word 97-2003 (.doc). Mở bằng Word → File › Save As → Word Document (.docx), rồi chọn file .docx đó." |
| `.docx` không do Word lưu | "File này do <app> tạo, không phải Microsoft Word — font và bố cục có thể đã đổi. Nên lưu lại bằng Word." |
| `.docx` khác `.doc` gốc | "Nội dung file .docx khác file .doc gốc (giống <x>%). Kiểm tra đã chọn đúng file chưa." |
| docx hỏng / có mật khẩu | "Không đọc được file Word (hỏng hoặc có mật khẩu)." |
| PDF có mật khẩu | "PDF có mật khẩu, không chụp được trang 1." |
| Excel không đọc được / sheet trống | "Không đọc được file Excel" / "Sheet <tên> không có dữ liệu từ dòng <n>." |
| Lọc ra 0 dòng | "Bộ lọc không giữ lại dòng nào. Kiểm tra điều kiện." (Cảnh báo, không chặn) |
| Vượt giới hạn chi tiêu | "Đã dùng hết giới hạn chi phí AI hôm nay (<x> USD). Đổi ở Cấu hình." |
| AI `auth` | "API key của <nhà> không đúng hoặc đã bị thu hồi." |
| AI `quota`/`rate` | "<nhà> báo hết hạn mức / gọi quá nhanh. Thử lại sau hoặc đổi nhà cung cấp." |
| AI `network`/`blocked` | "Không kết nối được <host>. Mạng công ty có thể đang chặn." |
| AI `bad_output` | "AI trả kết quả sai định dạng (đã thử lại). Có thể tiếp tục bằng tay." |
| Còn dữ liệu chưa che | "Còn N chỗ có thể là dữ liệu nhạy cảm chưa được che. Không gửi." |

---

## 14. Build

- `tools/make_ai_sdk.mjs`: esbuild IIFE (`--format=iife --global-name=… --target=es2022`, như `make_pdfjs.mjs`)
  cho `@anthropic-ai/sdk` và `@google/genai` (bản browser), ghi `vendor/*.min.js` + license vào
  `THIRD_PARTY_LICENSES.txt`. Cần cài 2 gói vào `.tools/npm` (**xin phép trước khi cài**).
- `manifest.json`: thêm vendor + các file mục 2. `shell.html`: nút tab + `pane-fill`. Phiên bản → 0.7.0.
- Theo dõi kích thước HTML: ghi kích thước trước/sau, báo nếu thêm > 1 MB.

---

## 15. Kiểm chứng

### 15.1 Test tự động (Node, `web/tests/`)

| File | Kiểm |
|---|---|
| `docx_gate.test.cjs` | nhận dạng theo byte (doc/docx/docm/rtf/đổi đuôi); đọc chữ `.doc`; 6 mục kiểm 4.0 với fixture do Word, Pages lưu |
| `fill_fields.test.cjs` | parse/format mọi kiểu; tiền bằng chữ (0, 1.000.005, 1 tỷ, "mốt/tư/lăm/linh"); ngày part d/m/y/text |
| `docx_xml.test.cjs` | parse → serialize không sửa = **giống từng byte** trên mọi fixture; offset map qua run bị cắt `(`,`...`,`)`; del/ins/hyperlink/sdt/fldSimple |
| `fill_mask.test.cjs` | 3 lớp, biến thể, mã trùng giá trị, thoát `<X_n>` có sẵn, chốt chặn sót, unmask |
| `fill_spots.test.cjs` | 7 bước kiểm 6.4 với phản hồi AI giả; quét 6.5 |
| `fill_list.test.cjs` | Excel → danh sách: đoán cột, từng toán tử lọc, `{{trường}}`, ngày serial, số thật vs chữ hiển thị, bỏ dòng tổng |
| `fill_table.test.cjs` | bảng lặp: N = 0/1/50, ô bị cắt run, STT, tổng, Track Changes dòng, ô gộp (vMerge) |
| `fill_apply.test.cjs` | điền Track/Thẳng → đọc lại: văn bản đúng, `untouched` qua, XML cân, rPr giữ |
| `fill_check.test.cjs` | từng mục checklist có case đạt và case sai |
| `fill_flow.test.cjs` | cả luồng với adapter AI giả (đọc phản hồi ghi sẵn), log ghi → nạp lại → cùng trạng thái |

Fixture: docx tự tạo bằng `tools/make_test_docx.mjs` (dựng XML tay + JSZip; `.venv` không có python-docx), gồm
run bị cắt, bảng, header, text box, track changes sẵn, highlight. Mẫu thật → `web/golden/local/` (không commit).

### 15.2 Thử tay (bắt buộc trước khi phát hành)

1. Mở `.docx` xuất ra bằng **Word trên Windows 11**: không có hộp "sửa file", Track Changes hiện đúng, Accept All
   ra văn bản đúng — 5 mẫu thật.
2. Edge + Chrome trên Windows 11, mở bằng file://, mạng công ty: gọi Claude & Gemini thật.
3. AI tắt: không có request mạng (DevTools Network).

### 15.3 Phép thử AI thật (M0, cần key, cần bạn đồng ý gửi ảnh)

Script `tools/ai_probe.mjs` (Node, đọc key từ biến môi trường, không in key): 5–10 trang 1 thật (có viết tay) ×
{Haiku 5.5, Sonnet 5.5, Gemini Flash} → bảng đúng/sai từng trường so với đáp án bạn nhập tay, token, thời gian.
Kết quả quyết định model mặc định và có giữ quy tắc "viết tay luôn chờ xác nhận" hay không.

---

## 16. Kế hoạch triển khai

Nguyên tắc: làm **luồng không AI chạy trọn trước** (P1–P3, không cần key), AI cắm vào sau qua adapter. Mỗi pha kết
thúc bằng test qua + bạn xem bản build; chỉ người điều phối commit. Cỡ việc: S ≈ 1 phiên, M ≈ 2–3, L ≈ 4+.

| Pha | Việc | File chính | Cần từ bạn | Xong khi | Cỡ |
|---|---|---|---|---|---|
| **P0 Chuẩn bị** | Sửa `CONTRACT.md` (mạng, SDK, chủ file mới); khung tab trống + `pane-fill`; `manifest.json`; công cụ dựng fixture docx; nạp mẫu thật vào `golden/local/` | `CONTRACT.md`, `shell.html`, `main.js`, `tools/make_test_docx.mjs` | 3–5 Word mẫu + danh sách trường; 1–2 Excel danh sách; 5–10 PDF | build chạy, tab hiện, test cũ vẫn qua | S |
| **P1 Đọc Word** | Cổng kiểm định dạng 4.0 (nhận dạng byte, đọc chữ `.doc`, 6 mục kiểm); `docx_xml` (tokenizer giữ byte, đoạn/run/offset, nhãn, bảng, header/footer, text box), `docx.js`, văn bản gắn nhãn, bản xem trước HTML, quét 6.5 | `core/docx_xml.js`, `app/docx.js`, `ui/tab_fill.js` | — | `docx_xml.test` qua (round-trip giống từng byte); xem trước 5 mẫu thật đúng; quét bắt đủ chỗ giữ chỗ trên mẫu thật | L |
| **P2 Điền tay trọn luồng** | `fill_fields` (kiểu, part, tiền bằng chữ); trình sửa bộ trường; bước 2 nhập tay; bước 3 gán chỗ bằng tay; `apply` (Track/Thẳng, tô sáng); bước 4 duyệt; `fill_check` phần code; xuất docx + log + báo cáo; phiên lưu tạm | `core/fill_fields.js`, `core/fill_check.js`, `app/fill_app.js` | Duyệt UI qua ảnh chụp | Luồng không AI xong trên 5 mẫu; **Word Windows mở không lỗi**, Accept All đúng | L |
| **P3 Excel + bảng lặp** | `fill_list` (ghép cột, lọc, `{{trường}}`, chuyển kiểu); khung Excel ở bước 2; nhân dòng + điền, STT, tổng, Track Changes dòng, ô gộp | `core/fill_list.js`, mở rộng `docx_xml` | Chốt bộ toán tử lọc | `fill_list.test`, `fill_table.test` qua; mẫu có bảng thật điền đúng | M |
| **M0 Thử AI thật** (song song P1–P3) | `tools/ai_probe.mjs`: trang 1 thật × Haiku / Sonnet / Gemini Flash, đo đúng/sai, token, thời gian | `tools/ai_probe.mjs` | Key qua biến môi trường; đồng ý gửi ảnh; đáp án đúng | Bảng độ chính xác → chốt model mặc định, quy tắc viết tay | S |
| **P4 Hạ tầng AI** | Cài + đóng gói 2 SDK; `ai.js` + 2 adapter; mục AI ở Cấu hình (key, model, kiểm kết nối, giới hạn chi tiêu); CSP; disclaimer | `tools/make_ai_sdk.mjs`, `app/ai*.js`, `ui/tab_settings.js` | Cho phép cài gói npm | Kiểm kết nối thật OK trên **Edge + Chrome, Windows 11, mạng công ty**; AI tắt = 0 request | M |
| **P5 PDF → dữ liệu** | `capture_page1` + khung cắt kéo được; `readImage` + kiểm (kiểu, tên file, MST); bước 2 hiện ảnh cạnh giá trị; log | `app/pdf.js`, `app/fill_app.js` | — | 10 PDF thật cho kết quả khớp M0; viết tay không bao giờ tick sẵn | M |
| **P6 AI tìm chỗ** | `fill_mask` + chốt chặn + màn xem trước; `locate` (spot + dòng mẫu bảng lặp); `validate` 6.4; gộp với quét; màu; chia đoạn dài | `core/fill_mask.js`, `core/fill_spots.js` | Viết rule R1–R5 theo mẫu thật | **M5:** 100% đúng sau duyệt, 0 chỗ xanh sai, 0 dữ liệu lọt khi che — trên 5 mẫu thật | L |
| **P7 Hoàn thiện** | Nhớ mẫu; checklist ngữ nghĩa; báo cáo Excel; ước/ghi chi phí; thử tay 15.2 đầy đủ; README, NOTES; lên 0.7.0 | `app/fill_app.js`, docs | Duyệt bản phát hành | Toàn bộ 15.1 + 15.2 qua | M |

Phụ thuộc: P1 → P2 → P3; P4 → P5, P6; M0 → P5 (chọn model); P2 → P6 (cần điền + duyệt để đo M5).
Rủi ro lớn nhất, kiểm sớm: (1) Word báo lỗi file sau khi sửa XML — đo ngay cuối P2; (2) mạng công ty chặn API — thử
kết nối ngay đầu P4, có thể làm trước bằng trang thử nhỏ; (3) AI đọc sai viết tay — M0.

## 17. Quyết định đã chốt và việc cần bạn cung cấp

| # | Việc | Chốt (2026-12-13) |
|---|---|---|
| 1 | Bảng lặp | Code nhân dòng + điền ở v1; dữ liệu từ Excel user nạp, code lọc + ánh xạ cột. Bộ toán tử lọc = danh sách ở 6.6 bước 3 |
| 2 | Nhiều PDF cùng hồ sơ trong 1 phiên | Mỗi hồ sơ 1 PDF |
| 3 | Xem trước trước khi gửi (ảnh PDF, văn bản Word) | Bật cả hai, tắt được ở Cấu hình |
| 3b | User kéo khung cắt ảnh trang 1, lưu theo hồ sơ | Có (6.2), làm ở P5 |
| 4 | Duyệt | AI đề xuất → user duyệt → điền → tô sáng → user duyệt lại → mới sang bước sau. Giữ tô sáng trong file xuất: bật mặc định |
| 5 | Ngưỡng "đạt" của M5 | 100% đúng sau duyệt, 0 chỗ xanh sai |
| 6 | Ảnh PDF | 1 ảnh/PDF, rộng 900 px, 1 vùng liền, cắt sát; trường bắt buộc `null` → lỗi, dừng (I2, I4) |
| 7 | Bên B | Config cố định (20.3), không đọc từ PDF |

**Cần bạn cung cấp (theo pha):**

| Pha | Cần |
|---|---|
| P0 | Đã có: 1 mẫu `.docx` + 3 PDF + ảnh Excel. Thêm nếu có: 2–4 mẫu Word khác, 1 file Excel thật |
| M0 | 5–10 PDF trang 1 có viết tay + đáp án đúng; API key Claude / Gemini qua biến môi trường; đồng ý gửi ảnh |
| P4 | Cho phép cài `@anthropic-ai/sdk`, `@google/genai` vào `.tools/npm` |

---

## 18. Rà gap (2026-12-13)

Đã sửa trong spec: tham chiếu mục sai; thiếu kiểu `list`/nguồn `excel`; mã đoạn header/footer (`¶h1`) không vừa kiểu số;
schema `locate` thiếu dòng mẫu bảng lặp; giá trị "tự xác nhận" trái với cổng duyệt → đổi thành "tick sẵn"; trường trống
không bắt buộc; part `upper`; phiên lưu bytes PDF 150 trang → chỉ lưu ảnh trang 1; checklist ngữ nghĩa chạy sau khi user
đã duyệt → dời lên đầu bước 4; thiếu trình sửa bộ trường; thiếu giới hạn chi tiêu; thiếu lỗi Excel; log chứa dữ liệu thật.

Đã áp dụng đề xuất (chốt v1.0, đổi được khi làm pha tương ứng):

| # | Gap | Chốt | Pha |
|---|---|---|---|
| G1 | **Khối lượng 50 file/ngày** — spec hiện làm 1 mẫu/phiên | v1 một mẫu/phiên; nhớ mẫu làm lần sau nhanh. Chạy loạt (nhiều Word cùng lúc) để v2 | P2 |
| G2 | **Bộ trường gắn với mẫu nào** — mỗi mẫu một bộ hay dùng chung | Bộ trường độc lập, mẫu đã nhớ ghi bộ trường đi kèm; chọn lại tự động khi gặp mẫu cũ | P2 |
| G3 | Định dạng mặc định khi điền: ngày `dd/mm/yyyy`, số `1.234.567`, tên viết như nguồn | Như đề xuất; đổi theo từng chỗ bằng part | P2 |
| G4 | Tác giả Track Changes | "ToolExcel", đổi được ở Cấu hình (vd tên người dùng) | P2 |
| G5 | Giới hạn: số PDF/phiên, cỡ file, số dòng bảng lặp | ≤ 20 PDF, Word ≤ 20 MB, Excel ≤ 20 MB, ≤ 2.000 dòng/bảng | P1 |
| G6 | Header có nhiều bản (trang đầu/chẵn/lẻ) chứa cùng chỗ giữ chỗ | Mỗi bản là một chỗ riêng, AI/nhớ mẫu gán cùng trường | P1 |
| G7 | Giá trị nhiều dòng (địa chỉ có xuống dòng) | Đổi `\n` thành `w:br` khi điền | P2 |
| G8 | Đổi phiên bản dữ liệu lưu (bộ trường, nhớ mẫu) về sau | Mọi key `fill.*` có `schema`; nạp sao lưu cũ thì chuyển đổi | P2 |

---

## 19. Phát hiện từ mẫu thật (2026-12-13)

Mẫu: `HD - Goi1_BV X - NCC. mẫu.doc` (17 trang), `QĐ_99_100_ABC Goi 1.pdf` (11 trang, scan),
`CV 1234.ABC.NVD- Thu chap thuan G1.pdf` (3 trang, scan). Đọc thử bằng bản chuyển tạm (mất bảng,
mất tô màu) — **chưa xem được tô vàng và cấu trúc bảng thật**.

| # | Phát hiện | Ảnh hưởng spec | Trạng thái |
|---|---|---|---|
| F1 | **Mẫu là `.doc` (Word 97-2003)**, không phải `.docx` | Spec chỉ đọc `.docx`. Đọc/ghi `.doc` trong trình duyệt không khả thi (không thư viện, ghi lại gần như không làm được) | **Chốt (cập nhật 2026-12-13): user tự lưu `.docx` bằng Word, tool kiểm bước này (4.0).** Tự chuyển để sau, cần user xác nhận |
| F2 | Mẫu chứa **giá trị cũ** không có dấu giữ chỗ: "Quyết định số **88**/QĐ-ABC ngày **30/9/2026**", "Mã hiệu: **ABC.23.05**" (đoạn khác ghi ABC.26.01), "hết ngày 31 tháng 10 năm 2029" | Spot không chỉ là chỗ trống → thêm R6, `action: replace` cho giá trị cũ, checklist `stale` | Đã thêm |
| F3 | Nhãn trống: "Địa chỉ:", "Điện thoại:", "Mã số thuế:" (Bên B) — không có gì sau dấu `:` | `action: insert_after`, R7, quét nhãn cuối đoạn | Đã thêm |
| F4 | Chữ hướng dẫn: "Tên nhà thầu **[ghi tên nhà thầu trúng thầu]**:" | `action: delete` cho phần `[...]` + `insert_after` | Đã thêm |
| F5 | Chỗ trống chỉ là khoảng trắng: "(Kèm theo hợp đồng số          , ngày        tháng          năm 2026)" | Quét chuỗi ≥ 3 khoảng trắng | Đã thêm |
| F6 | Bên B (tên, địa chỉ, ĐT, fax, email, TK, MST, đại diện, chức vụ) **không có trong PDF nào** | Nguồn `saved`: config cố định Bên B (20.3) | **Chốt 2026-12-13** |
| F7 | Số + ngày QĐ **viết tay** ở QĐ (99, 29/10) nhưng **đánh máy** ở thư chấp thuận trang 1 ("Quyết định số 99/QĐ-ABC ngày 29/10/2026", cả QĐ 100 ngày 03/11/2026) | Kiểm chéo giữa 2 PDF (`cross_pdf`) → giảm rủi ro viết tay | Đã thêm |
| F8 | Thư chấp thuận trang 1 có: số 1234 + ngày 04/11 (viết tay), tên nhà thầu, giá trị TTK 123.456.789.000, bảo đảm 3.703.703.670 (cả bằng chữ), hạn 20/11/2029, mã hiệu ABC.26.01 | Đủ dữ liệu ở trang 1 → giữ "chỉ đọc trang 1" | OK |
| F9 | "Giá hợp đồng: …….. VNĐ (Bằng chữ: ……)" xuất hiện 2 lần (Điều 5, ĐKC 13.1) và phải = dòng "Tổng cộng giá hợp đồng" của Phụ lục, **không phải** giá trị TTK | Trường `derived: sum(ds_thuoc.thanh_tien)` + `money_words`; checklist `consistent` | Đã có |
| F10 | Phụ lục bảng giá: 12 cột (STT, Tên thuốc, Hoạt chất, Nồng độ, Quy cách, Hạn dùng, GĐKLH/GPNK, Cơ sở SX - Nước, ĐVT, Số lượng, Đơn giá, Thành tiền), 1 dòng mẫu + dòng tổng | Khớp thiết kế bảng lặp 6.6 | Cần file Excel mẫu |
| F11 | Giá trị ghép: "Hợp đồng số: 05/ABC 2026 – QĐ 99" | `derived: concat` | Đã có |
| F12 | Thỏa thuận khung số/ngày ký, ngày hiệu lực hợp đồng, giấy ủy quyền: không có trong 2 PDF | Trường `user` | Đã có |
| F13 | Mẫu đã điền sẵn Bên A (bệnh viện): mỗi bệnh viện một mẫu | Mẫu chứa dữ liệu thật → che lớp 2 bắt SĐT/TK/MST; tên/địa chỉ Bên A cần lớp 3 nếu muốn che | Ghi nhận |

### TODO

- [ ] **Vào `.doc` → ra `.doc` không đổi font** (yêu cầu 2026-12-13). Chỉ Word chuyển `.doc`↔`.docx` mới giữ font; trình duyệt
      không gọi được Word. Hướng: (1) spike "vá thẳng file .doc" — thay chữ trong luồng WordDocument + sửa piece table + thêm
      định dạng cho chữ mới, không chuyển đổi; (2) dự phòng: script Word (VBA/PowerShell COM) chuyển hàng loạt trước/sau tool.
      Chốt sau spike.
- [ ] Hỗ trợ nạp `.doc` (F1): thử đọc chữ + bảng + tô màu từ `.doc`, dựng mô hình đoạn như `.docx`, xuất `.docx`. Sau v1 — cổng 4.0 (user Save As) thay thế, không chặn P1.
- [ ] **4 cột Phụ lục thiếu trong Excel** (quy cách, hạn dùng, GĐKLH/GPNK, cơ sở SX - nước SX) — chọn nguồn (20.8). v1 để trống + tô đỏ.
- [ ] Số lượng Phụ lục: có cộng "Số lượng tùy chọn mua thêm" không (v1: không cộng).
- [x] Nguồn Mã KCB của Bên A để lọc Excel — bỏ nhập tay; lọc đặt ở khung Excel bước 2, được nhớ (2026-12-14).
- [ ] File Excel thật (thay ảnh chụp) để viết test `fill_list` với dữ liệu thật (không commit).

---

## 20. Bộ trường và quy tắc — mẫu "Hợp đồng cung cấp thuốc (TTMS, đàm phán giá)" (2026-12-13)

Rút từ lần chạy thử với mẫu HĐ Gói 1 + QĐ phê duyệt + Thư chấp thuận + Thỏa thuận khung, đã được user review.
Không ghi giá trị thật ở đây (dữ liệu thật để ở `golden/local/`).

### 20.1 Nguồn dữ liệu

| Nguồn | Ai cung cấp | Ghi chú |
|---|---|---|
| `pdf` | AI đọc ảnh trang của PDF (theo hồ sơ 20.2) | Viết tay luôn chờ user xác nhận; kiểm chéo giữa các PDF |
| `saved` | Config cố định Bên B (20.3) | Nhập 1 lần ở Cấu hình, dùng cho mọi hợp đồng |
| `user` | User nhập ở bước 2 (20.4) | Bắt buộc trừ khi ghi "tuỳ chọn" |
| `derived` | Code tính (20.5) | Không ai sửa tay; sửa nguồn thì tự tính lại |
| `excel` | File Excel danh sách thuốc | **TODO** — bảng Phụ lục + giá HĐ |

### 20.2 Trường bóc từ PDF (hồ sơ PDF)

Mỗi hồ sơ khai báo **trang cần đọc** (`pages`) — mặc định `[1]`. Tên trường giống nhau giữa các hồ sơ = cùng một giá trị → kiểm chéo.

**Hồ sơ `qd_phe_duyet` — Quyết định phê duyệt kết quả LCNT** (`pages: [1]`, vùng: y 0,02–0,31 — đầu trang + trích yếu)

| Trường | Nhãn | Kiểu | Viết tay? | Kiểm |
|---|---|---|---|---|
| `qd_so` | Số quyết định | text (số) | thường có | = số trong tên file; = `qd_so` ở thư chấp thuận |
| `qd_ky_hieu` | Ký hiệu (vd QĐ-TTMS) | text | không | |
| `qd_ngay` | Ngày quyết định | date | thường có | = `qd_ngay` ở thư chấp thuận |
| `goi_thau_so` | Số gói thầu | number | không | `same_package` |
| `goi_thau_ten` | Tên gói thầu (đầy đủ) | text | không | |
| `ma_hieu` | Mã hiệu gói thầu | text `[A-Z]{3}\.\d{2}\.\d{2}` | không | `same_package` |
| `so_thuoc_qd` | Số thuốc được phê duyệt | number | không | |
| `ke_hoach_lcnt` | Tên kế hoạch LCNT (kèm "đợt n" nếu có) | text | không | |

**Hồ sơ `thu_chap_thuan` — Thư chấp thuận HSĐX và trao TTK** (`pages: [1]`, vùng: y 0,02–0,405 — đầu trang + đoạn căn cứ, chốt 2026-12-13)

| Trường | Nhãn | Kiểu | Viết tay? | Kiểm |
|---|---|---|---|---|
| `tct_so` | Số thư chấp thuận | text (số) | thường có | = số trong tên file |
| `tct_ky_hieu` | Ký hiệu (vd TTMS-NVD) | text | không | |
| `tct_ngay` | Ngày thư chấp thuận | date | thường có | ≥ `qd_ngay` |
| `nha_thau_ten` | Tên nhà thầu ("Kính gửi") — **chỉ để kiểm chéo**, không điền (Bên B lấy từ config) | text | không | = tên Bên B trong config |
| `qd_so`, `qd_ngay` | QĐ được căn cứ (đánh máy) | | không | kiểm chéo với QĐ |
| `qd_dc_so`, `qd_dc_ngay` | QĐ điều chỉnh (nếu có) | text, date | không | chỉ ghi log, đề xuất bổ sung căn cứ |
| `goi_thau_so`, `ma_hieu` | | | không | `same_package` |

**Hồ sơ `thoa_thuan_khung` — Thỏa thuận khung** (`pages: [1]`, vùng: y 0,02–0,32 — ngày, số, gói, mã hiệu; trang 2 không cần vì Bên B lấy từ config)

File TTK **không bắt buộc**; nạp thì đọc được gì dùng nấy (`required: []`, không dừng khi thiếu số/ngày — chốt 2026-12-14).

| Trường | Nhãn | Kiểu | Viết tay? | Kiểm |
|---|---|---|---|---|
| `ttk_so` | Số thỏa thuận khung | text | không | **không bắt buộc** (file TTK không phải lúc nào cũng có, chốt 2026-12-14) |
| `ttk_ngay` | Ngày ký TTK | date | thường có (ngày) | **không bắt buộc**; nếu có: ≥ `tct_ngay`; ≤ ngày ký HĐ |
| `goi_thau_so`, `ma_hieu` | | | không | `same_package` |
| `tct_so` (trang 2) | Thư chấp thuận được căn cứ | text | không | = `tct_so` của thư chấp thuận (lần thử: lệch 1235 ≠ 1234 → khác gói) |

### 20.3 Config cố định Bên B (`saved`)

Lưu ở Cấu hình › Điền mẫu › "Thông tin nhà thầu (Bên B)". Có thể nhiều bộ (nếu sau này có nhiều công ty), mặc định 1.

`ben_b_ten`, `ben_b_dia_chi`, `ben_b_dien_thoai`, `ben_b_fax`, `ben_b_email`, `ben_b_tai_khoan` (số TK + ngân hàng + chi nhánh),
`ben_b_mst`, `ben_b_dai_dien` (họ tên, không kèm "Ông/Bà"), `ben_b_chuc_vu`, `uq_so`, `uq_ngay` (giấy ủy quyền ký HĐ, tuỳ chọn —
chuyển từ "user nhập" sang Cấu hình 2026-12-14). Trống → chỗ điền tô vàng, checklist `complete` báo.
Kiểm: `ben_b_ten` ≈ `nha_thau_ten` (thư chấp thuận) — khác → Cảnh báo.
Bước 2 (chốt 2026-12-14): giá trị lấy từ Cấu hình **tự xác nhận** (`status: confirmed`, log `value.prefill_saved`), ô **khoá**,
chip "Từ Cấu hình" — sửa ở Cấu hình. Trường Cấu hình chưa có giá trị, hoặc giá trị sai định dạng → ô mở để nhập tay như thường.

### 20.4 Trường user nhập (`user`)

| Trường | Nhãn | Kiểu | Ghi chú |
|---|---|---|---|
| `hd_so` | Số hợp đồng đầy đủ (vd "05/ABC 2026 – QĐ 99") | text | user nhập cả số; bỏ `hd_so_day_du` (chốt 2026-12-14) |
| `hd_ngay_ky` | Ngày ký hợp đồng | date | ≥ `ttk_ngay` |
| `hd_hieu_luc` | Ngày hợp đồng có hiệu lực | date | gợi ý = `hd_ngay_ky` |
| `thoi_han_thanh_toan` | Thời hạn thanh toán (vd "90 ngày") | text | điền ở Điều 5 mục 3 **và** ĐKC 15.1 (chốt 2026-12-13) |
| `thoi_gian_thang` | Thời gian thực hiện (tháng) | number | gợi ý từ thư chấp thuận ("tối đa 36 tháng") |

### 20.5 Trường suy ra (`derived`)

Không hiện ở bước 2 (bỏ nhóm "Tự tính", chốt 2026-12-14); vẫn tự tính và điền, xem/ghi đè ở bước 4.

| Trường | Công thức |
|---|---|
| `hd_tu_ngay` / `hd_den_ngay` | `hd_ngay_ky` / `hd_ngay_ky + thoi_gian_thang tháng − 1 ngày` |
| `gia_hd` | `sum(ds_thuoc.thanh_tien)`; bằng chữ = part `words` của `gia_hd` (không cần trường riêng) |

### 20.6 Chỗ điền trong Word (bản đồ của mẫu này)

| Chỗ (trích) | Loại | Trường | Màu khi điền thử |
|---|---|---|---|
| "TP X, ngày 17 tháng 11 năm 2026" | giá trị cũ | `hd_ngay_ky` (part `text`) | vàng |
| "Hợp đồng số: 05/ABC 2026 – QĐ 99" | giá trị cũ | `hd_so` | vàng |
| "(Mã hiệu: ABC.23.05)" ở dòng Gói thầu | giá trị cũ sai | `ma_hieu` | xanh |
| "Căn cứ Quyết định số 88/QĐ-ABC ngày 30/9/2026" | giá trị cũ | `qd_so`, `qd_ngay` | xanh |
| (cùng đoạn) "…trao thỏa thuận khung số …… ngày ….. tháng ….. năm 2026" | chỗ trống | `tct_so`/`tct_ky_hieu`, `tct_ngay` (d, m) | xanh |
| "Thư chấp thuận … số ....../TTMS-NVD" | chỗ trống | `tct_so` | xanh |
| "Thỏa thuận khung số …. ký ngày …." | chỗ trống | `ttk_so`, `ttk_ngay` | đỏ (lệch gói) |
| "…và Công ty ….;" | chỗ trống | `ben_b_ten` (bỏ chữ "Công ty" trùng) | xanh |
| "Tên nhà thầu [ghi tên nhà thầu trúng thầu]:" | xoá hướng dẫn + chèn sau nhãn | `ben_b_ten` | xanh |
| Bên B: "Địa chỉ:", "Điện thoại:", "Fax:", "E-mail:", "Tài khoản:", "Mã số thuế:", "Đại diện là ông/bà:", "Chức vụ:" | nhãn trống, chèn sau nhãn | `ben_b_*` | xanh (config) |
| "Giấy ủy quyền … số ____ ngày ____ tháng ____ năm ____" | chỗ trống, tuỳ chọn | `uq_so`, `uq_ngay` | vàng |
| Điều 5: "1. Giá hợp đồng: …….. VNĐ (Bằng chữ: ……)" | chỗ trống | `gia_hd` (part `num`, `words`) | vàng (TODO Excel) |
| Điều 5: "3. Thời hạn thanh toán: … trong vòng 90 ngày" | giá trị cũ (mẫu tô sẵn) | `thoi_han_thanh_toan` | vàng |
| Điều 7: "Từ ngày 17/11/2026 đến ngày 16/11/2029" | giá trị cũ | `hd_tu_ngay`, `hd_den_ngay` | vàng |
| Điều 8: "Hợp đồng có hiệu lực kể từ ngày …" | chỗ trống | `hd_hieu_luc` | vàng |
| Phụ lục: "(Kèm theo hợp đồng số     , ngày   tháng   năm 2026)" | khoảng trắng | `hd_so`, `hd_ngay_ky` (d, m) | vàng |
| Phụ lục: bảng 12 cột, dòng mẫu "1", dòng "Tổng cộng" | bảng lặp | `ds_thuoc`, `gia_hd` | vàng (TODO Excel) |
| ĐKC 1.3: "Nhà thầu: Công ty …." | chỗ trống | `ben_b_ten` | xanh |
| ĐKC 13.1: "Giá hợp đồng: ……. VNĐ (Bằng chữ:…….)" | chỗ trống | `gia_hd` (part `num`, `words`) | vàng (TODO Excel) |
| ĐKC 15.1: "Thời hạn thanh toán trong vòng 90 ngày" | giá trị cũ | `thoi_han_thanh_toan` | vàng |

Không điền: thông tin Bên A (mẫu đã có sẵn theo bệnh viện), Điều kiện chung, các chữ "Bên A" mẫu tô sẵn trong ĐKCT.
Đề xuất (user quyết, không tự điền): thêm "được điều chỉnh bởi QĐ `qd_dc_so` ngày `qd_dc_ngay`" vào căn cứ QĐ; thêm "(đợt n)" sau tên kế hoạch.

### 20.7 Quy tắc

**Tìm chỗ điền (gửi AI, bổ sung R1–R7):**
- R8: không dựa hoàn toàn vào tô màu — mẫu thật chỉ tô một phần (giá trị cũ, nhãn trống Bên B không được tô); tô màu chỉ tăng độ tin cậy.
- R9: số/ngày/mã của văn bản căn cứ (QĐ, thư chấp thuận, TTK) trong đoạn "Căn cứ …" là giá trị cũ cần thay theo hồ sơ tương ứng.
- R10: cùng một thông tin xuất hiện nhiều nơi (tên nhà thầu ×3, giá HĐ ×2 + dòng tổng, thời hạn thanh toán ×2, số/ngày HĐ ×2) → mọi nơi cùng một trường.
- R11: khi chữ "Công ty" đã có sẵn trước chỗ trống, chỉ điền phần còn lại của tên.

**Chụp ảnh PDF gửi AI (chốt 2026-12-13):**
- I1: mỗi PDF gửi **đúng 1 ảnh**, rộng **900 px**, thang xám, JPEG 0,8. Không gửi cả trang, không gửi ảnh phụ.
- I2: mỗi loại giấy tờ khai báo **1 vùng liền** (`profile.region`) chứa các trường cần lấy; cắt đúng vùng đó, rồi **cắt sát nội dung** (bỏ hàng/cột trắng ở 4 mép, chừa lề 2,5% bề rộng trang mỗi bên, bỏ qua vết bẩn lẻ < 6 px). Không ghép nhiều vùng. Ảnh ra cao khoảng 350–500 px.
- I3: mép cắt tự dời tới khe trắng giữa 2 dòng (±1,5% chiều cao) để không cắt ngang chữ.
- I4: trường bắt buộc trả `null` → **báo lỗi và dừng** bước đọc PDF đó (không gửi lại, không tự thử cả trang). Ghi log; user chỉnh vùng cắt hoặc nhập tay rồi chạy lại.
- I5: AI chỉ trả JSON khoá ngắn + `"?"`, không giải thích; chỉ đọc trường dùng để điền hoặc kiểm chéo.

**Kiểm dữ liệu trước khi điền:**
- C1 viết tay luôn chờ user; C2 kiểm chéo cùng trường giữa các PDF (lệch → Lỗi); C3 số văn bản = số trong tên file;
- C4 thứ tự ngày: `qd_ngay` ≤ `tct_ngay` ≤ `ttk_ngay` ≤ `hd_ngay_ky` ≤ `hd_hieu_luc`; C5 `same_package` (lệch → đỏ);
- C6 `ben_b_ten` ≈ `nha_thau_ten`.

**Checklist review sau điền (bổ sung mục 9):** `same_package` (giá trị lệch gói hiện đỏ, ghi rõ PDF nào, gói nào — chốt 2026-12-13);
`stale` (còn số QĐ/mã hiệu/ngày cũ); giá HĐ Điều 5 = ĐKC 13.1 = dòng Tổng cộng; chữ = số; thời hạn thanh toán 2 nơi giống nhau.

**Màu khi duyệt:** xanh lá = từ PDF/config đã kiểm; xanh ngọc = đề xuất cần xác nhận; đỏ = mâu thuẫn (lệch gói, kiểm chéo sai); vàng = user nhập.

### 20.8 Excel danh sách thuốc → bảng Phụ lục (2026-12-13, nháp)

Excel mẫu (1 dòng = 1 thuốc × 1 cơ sở y tế), tiêu đề 2 tầng (nhóm "Đơn vị dự trù sau rà soát"):
STT · Số hiệu các phần thuộc gói thầu · STT trong HSYC · Tên thuốc, sinh phẩm · Tên hoạt chất, thành phần · Nồng độ/Hàm lượng ·
Dạng bào chế · Đường dùng · Đơn vị tính · Đợt 1…12 · Tổng số lượng · Số lượng tùy chọn mua thêm · Đơn giá (VND) ·
Thành tiền (VND) · Thành tiền tùy chọn mua thêm (VND) · Đơn vị quản lý · Tên cơ sở y tế · Mã KCB.

| Cột Phụ lục (Word) | Lấy từ | Ghi chú |
|---|---|---|
| STT | code đánh lại 1..N | không lấy STT của Excel (đã lọc) |
| Tên thuốc/sinh phẩm | Tên thuốc, sinh phẩm | |
| Tên hoạt chất/thành phần | Tên hoạt chất, thành phần | |
| Nồng độ - hàm lượng | Nồng độ/Hàm lượng | |
| Quy cách đóng gói, Dạng bào chế, Đường dùng | **Quy cách: thiếu trong Excel** + Dạng bào chế + Đường dùng | ghép bằng ", " |
| Hạn dùng (Tuổi thọ) | **thiếu trong Excel** | |
| GĐKLH hoặc GPNK | **thiếu trong Excel** | |
| Cơ sở sản xuất - Nước sản xuất | **thiếu trong Excel** | |
| Đơn vị tính | Đơn vị tính | |
| Số lượng | Tổng số lượng | **[MẶC ĐỊNH]** không cộng "Số lượng tùy chọn mua thêm" — TODO xác nhận |
| Đơn giá (có VAT) | Đơn giá (VND) | số thật, định dạng 1.234 |
| Thành tiền (có VAT) | Thành tiền (VND) | kiểm = Số lượng × Đơn giá (mẫu: khớp cả 2 dòng) |
| Tổng cộng giá hợp đồng | `sum(Thành tiền)` của các dòng đã lọc | = `gia_hd` (Điều 5, ĐKC 13.1) + bằng chữ |

**Lọc dòng cho hợp đồng:** Tên cơ sở y tế = Bên A của mẫu (so không dấu, không phân biệt hoa thường), hoặc Mã KCB của Bên A
(chắc hơn). **[MẶC ĐỊNH]** v1 lọc theo tên; Mã KCB là trường `user` tuỳ chọn, có thì lọc theo mã — TODO nguồn cố định. Tuỳ chọn thêm: Số hiệu phần thuộc gói thầu.
**Chốt 2026-12-14:** bỏ trường nhập tay `ma_kcb` và bộ lọc mặc định `{{ma_kcb}}`. Không lọc mặc định; user thêm điều kiện
(vd Mã KCB = …) ở khung Excel bước 2 — cấu hình được nhớ theo bộ trường (`fill.lists`). Cấu hình cũ có `{{tên}}` trỏ tới trường
không còn → tự bỏ điều kiện đó khi nạp.

**Đọc tiêu đề 2 tầng:** user chọn dòng tiêu đề cuối (dòng có "Tên cơ sở y tế"); tên cột = tầng trên + tầng dưới nếu ô tầng
trên gộp. Ghép cột theo tên tiêu đề (không theo vị trí) để chịu được Excel thêm/bớt cột Đợt.

**4 cột thiếu** (quy cách, hạn dùng, GĐKLH/GPNK, cơ sở SX - nước SX) — **TODO (2026-12-13)**. v1: để trống ô, tô đỏ,
checklist `complete` báo Cảnh báo "Phụ lục còn N ô trống"; user tự điền trong Word. Hướng nguồn khi làm:
(a) danh mục sản phẩm trong Master data (tra theo tên thuốc + hàm lượng, dùng lại bộ đối chiếu sẵn có) — cần master có các cột này;
(b) một sheet/file "danh mục thuốc" riêng; (c) user nhập tay mỗi lần.
