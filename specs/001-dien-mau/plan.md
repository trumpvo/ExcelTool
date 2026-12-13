# Implementation Plan: Tab "Điền mẫu"

**Branch**: `001-dien-mau` · **Date**: 2026-12-13 · **Spec**: [spec.md](spec.md) · **Thiết kế chi tiết**: [web/SPEC_DIEN_MAU.md](../../web/SPEC_DIEN_MAU.md)

## Summary

Thêm tab thứ 5 vào `web/dist/ToolExcel.html`. Tab nạp Word mẫu + PDF + Excel, rồi đi qua 5 bước có cổng duyệt. Code điền
`.docx` trên XML thô: giữ byte, Track Changes, tô sáng. AI (Claude/Gemini, tắt mặc định) làm 2 việc: (1) đọc 1 ảnh trang 1
mỗi PDF, (2) tìm chỗ điền trên văn bản đã che, chỉ trả tên trường + vị trí. Làm luồng **không AI** chạy trọn trước (P0–P3),
AI cắm sau qua adapter (P4–P6).

## Technical Context

| | |
|---|---|
| Language | JavaScript ES2022, classic script gắn `globalThis.TX` (không ES module, chạy `file://`) |
| Dependencies | Có sẵn: JSZip 3.10.1, SheetJS 0.20.3, ExcelJS 4.4.0, PDF.js, decimal.js. **Mới (P4, xin phép)**: `@anthropic-ai/sdk`, `@google/genai` đóng gói IIFE bằng esbuild |
| Storage | `TX.store` (IndexedDB → localStorage → bộ nhớ); key `fill.*`, `ai.*` (§11) |
| Testing | `.tools/node/bin/node --test web/tests/`; fixture docx dựng bằng `web/tools/make_test_docx.mjs`; mẫu thật ở `web/golden/local/` (không commit) |
| Target | Edge/Chrome ≥ 120 trên Windows 11, mở bằng bấm đúp |
| Build | `.tools/node/bin/node web/build.mjs` → 1 file HTML |
| Constraints | Lõi đồng bộ, không DOM, chạy Node; không DOMParser cho docx (giữ byte); chỉ 2 host mạng khi bật AI |
| Scale | 1 mẫu/phiên; ≤ 20 PDF, Word/Excel ≤ 20 MB, ≤ 2.000 dòng/bảng (G5) |

## Constitution Check (theo `web/CONTRACT.md` + nguyên tắc §0)

| Quy định | Trạng thái | Xử lý |
|---|---|---|
| Không thêm thư viện, không mạng | ⚠ Vi phạm có kiểm soát | P0 sửa CONTRACT.md §1: cho 2 SDK + 2 host, **chỉ khi user bật AI**; lõi vẫn không mạng. SDK chỉ dùng trong `ai_claude.js`/`ai_gemini.js` |
| Lõi đồng bộ, không DOM | ✅ | `docx_xml`, `fill_*` là core thuần; JSZip/canvas/AI ở tầng app |
| Chủ sở hữu file (§2) | ⚠ | P0 thêm dòng sở hữu cho file mới (`fill_*`, `docx*`, `ai*`, `tab_fill.js`); `manifest.json`, `build.mjs` do người điều phối sửa |
| Không sửa Python `src/` | ✅ | Tính năng chỉ có ở bản HTML |
| Agent không commit | ✅ | Chỉ người điều phối commit, theo yêu cầu |
| Dữ liệu thật không commit / không gửi ra ngoài | ✅ | `golden/local/` trong `.gitignore`; gửi AI chỉ khi user bấm Gửi |
| AI không trả giá trị; văn bản đã che | ✅ | Test `fill_flow` kiểm payload gửi đi không chứa giá trị đã biết |

## Project Structure

```
specs/001-dien-mau/        spec.md, plan.md, tasks.md
web/
├── CONTRACT.md            (sửa §1, §2)
├── SPEC_DIEN_MAU.md       thiết kế chi tiết
├── src/core/              fill_fields.js, docx_xml.js, cfb_doc.js, fill_mask.js, fill_spots.js, fill_list.js, fill_check.js
├── src/app/               docx.js, fill_app.js, ai.js, ai_claude.js, ai_gemini.js, pdf.js (+capture_page1)
├── src/ui/                tab_fill.js, tab_settings.js (+mục AI, Điền mẫu), shell.html (+tab, pane-fill), styles.css
├── data/                  fill_presets.js (bộ trường + hồ sơ mẫu §20, không chứa dữ liệu thật)
├── vendor/                anthropic-sdk.min.js, genai.min.js (P4)
├── tools/                 make_test_docx.mjs, make_ai_sdk.mjs, ai_probe.mjs
└── tests/                 docx_gate, docx_xml, fill_fields, fill_mask, fill_spots, fill_list, fill_table, fill_apply, fill_check, fill_flow (.test.cjs)
```

`cfb_doc.js` là file mới so với §2. Nó đọc chữ của `.doc` (CFB + piece table) để cổng 4.0 so sánh với `.docx`, nằm ở core vì thuần byte.
`data/fill_presets.js` là bộ trường có sẵn cho mẫu HĐ thuốc (§20).

## Phases (= §16 spec chi tiết)

| Pha | User story | Kết thúc khi | Phụ thuộc |
|---|---|---|---|
| P0 Chuẩn bị | — | build chạy, tab trống hiện, test cũ qua | — |
| P1 Đọc Word | US1 | round-trip giống byte; xem trước + quét đúng trên mẫu thật | P0 |
| P2 Điền tay | US2 | Word Windows mở file xuất không lỗi; 33/33 chỗ mẫu thật | P1 |
| P3 Excel + bảng lặp | US3 | `fill_list`, `fill_table` qua; Phụ lục điền đúng | P2 |
| M0 Thử AI thật | US4 (đo) | bảng chính xác → chốt model mặc định | key + đồng ý của user; song song P1–P3 |
| P4 Hạ tầng AI | US4 | kiểm kết nối thật Edge/Chrome Win 11; AI tắt = 0 request | P2, user cho cài npm |
| P5 PDF → dữ liệu | US4 | 3 PDF mẫu cho kết quả khớp đáp án; viết tay không tick sẵn | P4, M0 |
| P6 AI tìm chỗ | US5 | M5 đạt trên 5 mẫu | P2, P4 |
| P7 Hoàn thiện | US6 | 15.1 + 15.2 qua; v0.7.0 | tất cả |

## Rủi ro chính (kiểm sớm)

1. Word báo lỗi file sau khi sửa XML. Đo ngay cuối P2 bằng Word Windows. Prototype Python đã điền 33 chỗ, XML hợp lệ.
2. Mạng công ty chặn `api.anthropic.com` / Google. Thử bằng trang nhỏ ngay đầu P4.
3. AI đọc sai chữ viết tay. Đo ở M0; có thêm `cross_pdf` (thư chấp thuận in số QĐ đánh máy).
4. CSP `connect-src` làm hỏng PDF.js worker Blob. Thử mọi tab cũ trước khi giữ.

## Complexity Tracking

| Vi phạm | Vì sao cần | Phương án đơn giản hơn bị loại vì |
|---|---|---|
| Thêm 2 SDK AI | Yêu cầu tính năng; skill yêu cầu dùng SDK chính thức | `fetch` thô: không theo chuẩn SDK, phải tự lo header/lỗi |
| Tokenizer XML tự viết | Giữ byte part không sửa; chạy Node | DOMParser: ghi lại đổi byte, không có trong Node |
