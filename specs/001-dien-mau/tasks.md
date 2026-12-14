# Tasks: Tab "Điền mẫu"

**Input**: [plan.md](plan.md), [spec.md](spec.md), [web/SPEC_DIEN_MAU.md](../../web/SPEC_DIEN_MAU.md)
**Quy ước**: `[P]` = làm song song được (khác file, không phụ thuộc). `[USn]` = user story. Mọi lệnh chạy từ gốc dự án.
Test: `.tools/node/bin/node --test web/tests/` · Build: `.tools/node/bin/node web/build.mjs`.
Test viết **trước** code của module đó và phải đỏ trước khi viết code.

---

## Phase 1: Setup (P0)

- [x] T001 Sửa `web/CONTRACT.md`:
  - §1: cho phép 2 SDK + 2 host khi user bật AI; lõi vẫn không mạng.
  - §2: thêm chủ sở hữu cho các file mới.
- [x] T002 Thêm tab "Điền mẫu" (sau SearchPDF) + `<section id="pane-fill">` trong `web/src/ui/shell.html`. Đăng ký tab trong `web/src/ui/main.js`.
- [x] T003 Tạo `web/src/ui/tab_fill.js` (`UI.FillTab`): khung trống, thanh 5 bước (mờ, chưa có logic).
- [x] T004 Khai báo file mới trong `web/src/manifest.json` (core/app/ui). Build chạy, test cũ vẫn qua.
- [x] T005 [P] Viết `web/tools/make_test_docx.mjs`: dựng docx bằng XML tay + JSZip, ghi vào `web/tests/fixtures/docx/`. Fixture gồm:
  - run bị cắt `(`,`...`,`)`;
  - bảng có dòng mẫu + dòng tổng;
  - header 3 bản;
  - text box;
  - Track Changes sẵn;
  - highlight;
  - hyperlink/sdt/fldSimple;
  - nhãn trống `Địa chỉ:`;
  - ≥ 3 khoảng trắng.
- [x] T006 [P] Chép mẫu thật (docx + 3 PDF) vào `web/golden/local/dien_mau/` (không commit). Ghi đáp án mong đợi:
  - 33 chỗ;
  - các trường của §20.

**Checkpoint**: build ra HTML có tab trống; `node --test` xanh.

---

## Phase 2: Foundational (chặn mọi user story)

- [x] T007 [P] Test `web/tests/fill_fields.test.cjs`:
  - parse/format mọi kiểu;
  - part date `d/m/y/text`, money `num/words`, text `upper`;
  - tiền bằng chữ: 0, 1.000.005, 1 tỷ, "mốt/tư/lăm/linh";
  - MST checksum chỉ ở mức Cảnh báo.
- [x] T008 Viết `web/src/core/fill_fields.js` (`TX.fill_fields`): kiểu, part, `money_words`, `date_text`, validate (§3.1, §3.3).
- [x] T009 [P] Test `web/tests/docx_xml.test.cjs`:
  - round-trip **giống từng byte** trên mọi fixture;
  - văn bản thuần + bản đồ offset qua run bị cắt;
  - bỏ `w:del`/`instrText`;
  - `mc:Choice` only;
  - `in_textbox`.
- [x] T010 Viết `web/src/core/docx_xml.js` (`TX.docx_xml`):
  - tokenizer giữ byte;
  - mô hình đoạn/run/offset, bảng (`Tt.rr`), header/footer (`¶h`, `¶f`) (§4.2).
- [x] T011 Viết `web/src/app/docx.js` (`TX.docx`):
  - mở zip (JSZip);
  - chọn part theo `document.xml.rels`;
  - giữ thứ tự entry khi ghi; sha256.
- [x] T012 Viết `web/src/app/fill_app.js` (`TX.fill`), phần khung:
  - máy trạng thái S0–S6 + cổng duyệt;
  - lưu/khôi phục `fill.session` (§1, §11);
  - kiểm giới hạn G5.
- [x] T013 [P] Viết `web/data/fill_presets.js`:
  - bộ trường "HĐ cung cấp thuốc TTMS" (§20.2–20.5): `pdf`/`user`/`derived`/`saved`/`list`;
  - 3 hồ sơ PDF có `region`, `keys`, `required`;
  - không chứa giá trị thật.

**Checkpoint**: lõi docx đọc/ghi đúng byte; có bộ trường mẫu.

---

## Phase 3: US1 — Nạp Word, cổng định dạng, xem trước, quét (P1) 🎯

- [x] T014 [P] [US1] Test `web/tests/docx_gate.test.cjs`:
  - nhận dạng theo byte: doc/docx/docm/rtf/đổi đuôi/không phải Word;
  - đọc chữ `.doc`;
  - 6 mục kiểm 4.0 (app.xml Word vs Pages, giống ≥ 99% / < 90%, bảng, font, compat).
- [x] T015 [US1] Viết `web/src/core/cfb_doc.js`: đọc CFB + luồng `WordDocument` + piece table → chữ (chỉ chữ, ký tự ô 0x07).
- [x] T016 [US1] Viết cổng kiểm 4.0 trong `web/src/app/docx.js` (`gate(fileDoc?, fileDocx)`). Kết quả là bảng Đạt/Cảnh báo/Lỗi.
- [x] T017 [US1] Viết văn bản gắn nhãn trong `docx_xml.tagged()`:
  - nhãn ⟦hl⟧/⟦red⟧/⟦u⟧/⟦empty⟧, thoát ký tự đặc biệt;
  - chia theo H1 khi > 40k token (§4.3, §4.4).
- [x] T018 [P] [US1] Test `web/tests/fill_spots.test.cjs`, phần quét: mọi mẫu ở §6.5 trên fixture; gợi ý dòng mẫu bảng lặp.
- [x] T019 [US1] Viết `web/src/core/fill_spots.js` → `scan()` (§6.5).
- [x] T020 [US1] Bước 1 UI trong `web/src/ui/tab_fill.js`:
  - ô Word, hướng dẫn `.doc`, bảng kiểm 4.0, nút xác nhận;
  - ô PDF (danh sách + chọn hồ sơ), ô Excel, chọn bộ trường.
- [x] T021 [US1] Bản xem trước HTML từ mô hình đoạn (đoạn, tiêu đề, bảng, đậm/nghiêng/gạch, tô nền); spot tô theo màu.
- [x] T022 [US1] Thử trên mẫu thật `golden/local`:
  - xem trước đúng;
  - quét bắt đủ chỗ có dấu hiệu ở §20.6;
  - `.doc` bị chặn;
  - Pages-docx bị cảnh báo.

**Checkpoint**: US1 chạy độc lập, AI tắt.

---

## Phase 4: US2 — Điền tay trọn luồng, xuất (P2) 🎯 MVP

- [x] T023 [P] [US2] Test `web/tests/fill_apply.test.cjs`, với cả Track và Thẳng. Điền xong đọc lại và kiểm:
  - văn bản đúng;
  - XML cân;
  - rPr giữ;
  - `w:id` mới tăng dần;
  - `insert_after`/`delete`/`replace`;
  - `\n` → `w:br` (G7);
  - escape XML;
  - tô sáng.
- [x] T024 [US2] Viết `docx_xml.apply(part, spots, opts)` (§8.1):
  - tách run;
  - `w:del`/`w:ins` tác giả "ToolExcel" (G4);
  - `w:highlight` đúng thứ tự schema rPr;
  - áp từ cuối đoạn lên đầu.
- [x] T025 [P] [US2] Test `web/tests/fill_check.test.cjs`: mỗi mục §9 (trừ `semantic`) có case đạt và case sai.
- [x] T026 [US2] Viết `web/src/core/fill_check.js`, gồm các mục:
  - complete, leftover, format, consistent, untouched, xml, stale, cross_pdf, same_package, trace;
  - thứ tự ngày C4.
- [x] T027 [US2] Bước 2 UI: bảng trường (Giá trị/Nguồn/Tin cậy/Trạng thái).
  - Ô nhập cho `user`, chỉ đọc cho `derived`, lấy từ config cho `saved`.
  - Có nút "Xác nhận các giá trị chắc chắn".
  - Cổng S1→S2.
- [x] T028 [US2] Bước 3 UI: danh sách spot theo màu; đổi trường/part; Nhận/Bỏ.
  - Bôi chọn chữ → "Thêm chỗ điền" (`origin: user`, chọn `action`).
  - Cổng S2→S3.
- [x] T029 [US2] Bước 4 UI: bản đã điền, tô sáng (xanh/cam), tick "Đúng", sửa tại chỗ → `decisions`.
  - "Xác nhận tất cả" chỉ bật sau khi user đã xem hết.
  - Cổng S3→S4.
- [x] T030 [US2] Bước 5 UI: checklist 3 mức (bấm → cuộn tới chỗ), chế độ Track/Thẳng, giữ tô sáng (bật), Bỏ tô vàng.
  - Xuất `.docx` + log JSON (§7) qua cơ chế lưu của `TX.app`.
- [x] T031 [US2] Cấu hình › Điền mẫu, trong `web/src/ui/tab_settings.js`:
  - "Thông tin nhà thầu (Bên B)" (§20.3);
  - trình sửa bộ trường/hồ sơ + xuất/nhập JSON;
  - key `fill.*` vào sao lưu, có `schema` (G8).
  - Đã làm: Bên B (form), bộ trường: xuất/nhập JSON, sửa bằng JSON (có kiểm `validate_fieldset`). Trình sửa dạng form: chưa làm.
- [x] T032 [P] [US2] Test `web/tests/fill_flow.test.cjs` (AI tắt): luồng S0→S6 trên fixture.
  - Log ghi → nạp lại → cùng trạng thái.
  - Không có request mạng.
- [ ] T033 [US2] Thử tay trên mẫu thật: điền 33 chỗ.
  - **Mở file xuất bằng Word Windows 11**: không hộp sửa lỗi, Accept All đúng.
  - Cần user mở thử. Đây là cổng rủi ro số 1.

**Checkpoint**: MVP: điền tay trọn luồng, không AI.

---

## Phase 5: US3 — Excel → bảng Phụ lục (P3)

- [x] T034 [P] [US3] Test `web/tests/fill_list.test.cjs`:
  - tiêu đề 2 tầng;
  - đoán cột theo tên;
  - từng toán tử lọc;
  - `{{trường}}`;
  - ngày serial;
  - số thật vs chữ hiển thị;
  - bỏ dòng trống/tổng;
  - Excel lỗi (§13).
- [x] T035 [US3] Viết `web/src/core/fill_list.js` (`TX.fill_list`): map, filter, sort, convert (§6.6 bước 1–7, §20.8).
- [x] T036 [P] [US3] Test `web/tests/fill_table.test.cjs` cho bảng lặp:
  - N = 0/1/50;
  - ô bị cắt run;
  - STT;
  - dòng tổng;
  - Track Changes dòng (`w:trPr/w:ins`, `w:del`);
  - vMerge.
- [x] T037 [US3] Thêm `docx_xml.fill_rows()`: clone `w:tr`, `#stt`, xoá/đánh del dòng mẫu, tổng = `derived sum`.
- [x] T038 [US3] Khung "Danh sách từ Excel" ở bước 2:
  - sheet, dòng tiêu đề, ánh xạ dropdown, bộ lọc;
  - xem trước sau lọc + lý do loại;
  - lưu cấu hình theo trường.
- [x] T039 [US3] Mục "Bảng lặp" ở bước 3: dòng mẫu, ánh xạ ô → cột.
  - 4 cột TODO → ô trống tô đỏ + Cảnh báo `complete`.
  - `gia_hd` (num/words) từ tổng.
  - Đã làm: cột TODO → cảnh báo ở mục `table` (mẫu thật có 3 cột TODO). Ô tổng ngay dưới dòng mẫu tự gợi ý trường `sum(danh sách.…)` (chờ duyệt).
- [ ] T040 [US3] Thử với Excel thật (khi user gửi): Phụ lục điền đúng; Điều 5 = ĐKC 13.1 = dòng Tổng cộng.

---

## Phase 6: US4 — AI đọc trang 1 PDF (M0, P4, P5)

- [x] T041 [US4] **Xin phép user** cài `@anthropic-ai/sdk`, `@google/genai` vào `.tools/npm`. Chưa được phép thì dừng phase này.
  - User cho phép 2026-12-13. Đã cài `@anthropic-ai/sdk` 1.20.0, `@google/genai` 3.9.0.
- [ ] T042 [P] [US4] Viết `web/tools/ai_probe.mjs` (M0):
  - đọc key từ biến môi trường, không in key;
  - chạy trang 1 thật × {Haiku 5.5, Sonnet 5.5, Gemini Flash} → bảng đúng/sai, token, ms.
  - **Cần user đồng ý gửi ảnh.**
- [x] T043 [US4] Viết `web/tools/make_ai_sdk.mjs`: esbuild IIFE → `web/vendor/*.min.js` + license. Thêm vendor vào manifest; đo kích thước HTML.
  - anthropic.min.js 437 KB, genai.min.js 459 KB. HTML 3,88 → 4,79 MB (+0,9 MB, dưới ngưỡng báo 1 MB).
- [x] T044 [US4] Viết `web/src/app/ai.js`: registry, timeout 60 s, retry 2 lần (2 s, 6 s), dự phòng, giới hạn chi tiêu/ngày, `ai.usage`.
- [x] T045 [US4] Viết `web/src/app/ai_claude.js`, `ai_gemini.js`:
  - `listModels`/`test`/`readImage`/`locate`/`estimate`/`error`;
  - Claude: `dangerouslyAllowBrowser`, thinking disabled, structured output;
  - kiểm tên tham số theo tài liệu SDK lúc code.
  - Kiểm schema kết quả bằng code.
  - Đã làm: adapter có `json()` chung (system + parts ảnh/chữ + schema); `readImage`/`locate` dựng trên đó ở T049 / Phase 7.
  - Tắt thinking theo model: Haiku 5.5 `disabled`, Sonnet 5.5 `between_tools`, Opus 5.5 không tắt được → effort `low` + nới max_tokens. Gemini 2.5 Flash `thinkingBudget: 0`.
  - Test `web/tests/ai.test.cjs` (SDK thật + fetch giả, không gọi mạng).
- [x] T046 [US4] Cấu hình › AI: bật/tắt (mặc định tắt) + thông báo lần đầu; key (máy/phiên, không vào sao lưu); model; kiểm kết nối; bảng giá; giới hạn/ngày.
  - CSP `connect-src` trong `shell.html`; **thử lại mọi tab cũ + PDF.js worker**.
  - Đã làm: ui_shot qua mọi tab, 0 lỗi console, 0 request http(s) khi AI tắt. Chưa làm: model riêng cho đọc ảnh / tìm chỗ, bật/tắt xem trước, chi phí tháng.
- [ ] T047 [US4] Thử kết nối thật trên Edge + Chrome Windows 11, mạng công ty (cần user).
- [x] T048 [US4] Thêm `TX.pdf.capture_page1(doc, {region})` trong `web/src/app/pdf.js`. Các bước:
  - render;
  - cắt vùng;
  - dời mép tới khe trắng ±1,5%;
  - cắt sát (lề 2,5%, bỏ vết < 6 px);
  - 900 px, xám, JPEG 0,8.
  - Đối chiếu kết quả với `capture_final/` (900×418/532/404).
  - Đã làm: lõi `web/src/core/fill_capture.js` (test Node) + `TX.pdf.capture_page1`. Lề 2,5% là viền TRẮNG thêm vào (không lấy chữ dòng kế bên). Mẫu thật: 900×420 / 566 / 433 — cùng các dòng như tham chiếu, cao hơn ≤ 7% vì lề đều 4 phía.
- [x] T049 [US4] Viết `readImage` trong `fill_app.js`:
  - prompt cố định, JSON khoá ngắn + `"?"`, `max_tokens` 200;
  - bắt buộc `null` → lỗi + dừng PDF đó (I4);
  - kiểm C1–C6;
  - viết tay không tick sẵn.
  - Đã làm: `readRequest` / `applyRead` / `readImage` / `confirmTicked`; C2 qua `reads` (checklist cross_pdf/same_package), C3 tên file, C6 tên Bên B; C4/C5 ở checklist. Test `web/tests/fill_read.test.cjs`.
- [x] T050 [US4] Bước 2: ảnh trang 1 cạnh giá trị; hộp xem trước ảnh + kéo khung cắt + "Lưu vùng này cho hồ sơ"; ghi `ai_calls` vào log.
  - ui_shot kiểm bằng AI giả (không gọi mạng). Nút xác nhận hàng loạt bỏ qua giá trị AI viết tay / không chắc. Log không chứa ảnh.

---

## Phase 7: US5 — AI tìm chỗ điền (P6)

- [x] T051 [P] [US5] Test `web/tests/fill_mask.test.cjs`:
  - 3 lớp;
  - biến thể (không dấu, số bỏ phân cách);
  - mã trùng giá trị;
  - thoát `<X_n>` có sẵn;
  - chốt chặn sót;
  - unmask.
- [x] T052 [US5] Viết `web/src/core/fill_mask.js` (§5).
  - Số 10 chữ số: MST hay điện thoại theo nhãn đứng trước, không có nhãn thì theo đầu số di động. Mẫu thật: ~10.000 token, 0 lọt.
- [x] T053 [P] [US5] Test `fill_spots.test.cjs`, phần validate: 7 bước §6.4 với phản hồi AI giả (gồm `insert_after`, mã bịa → `not_found`).
- [x] T054 [US5] Viết `fill_spots.validate()` + gộp với `scan()` + tô màu (§3.5).
- [x] T055 [US5] Viết `locate` trong `fill_app.js`:
  - rule R1–R11 (mặc định, sửa ở Cấu hình);
  - schema `rows`/`spots`/`unsure`;
  - màn xem trước văn bản đã che (đếm ký tự, ước chi phí).
  - Đã làm: nút "Tìm bằng AI…" ở bước 3 (xem trước + ô tìm, chặn gửi khi còn lọt), "Nhận N chỗ xanh của AI", mục "AI không chắc".
    Chỗ AI không định vị được (not_found/ambiguous) không vẽ trên bản xem trước và không Nhận được. Chạy lại giữ chỗ đã duyệt.
  - Chưa làm: sửa rule ở Cấu hình (đang dùng `rules` của bộ trường), tuỳ chọn "không hỏi lại với mẫu đã nhớ".
- [x] T056 [US5] Test `fill_flow` với adapter giả: payload gửi đi **không chứa giá trị đã biết**; AI không cấp giá trị.
- [ ] T057 [US5] Đo M5 trên mẫu thật (cần user duyệt): 100% đúng sau duyệt, 0 xanh sai, 0 dữ liệu lọt.

---

## Phase 8: US6 + Polish (P7)

- [x] T058 [US6] Nhớ mẫu (§6.7):
  - vân tay;
  - lưu sau khi xuất;
  - nạp `origin: memory`, không gọi AI;
  - LRU 200;
  - xem/xoá ở Cấu hình.
  - Đã làm: `TX.fill.fingerprint/remember/recall/forget/memory`; `fill.memory` vào sao lưu. Test `fill_memory.test.cjs` (3),
    ui_shot: xuất → nhớ 6 chỗ → phiên mới cùng mẫu nạp 6 chỗ xanh, 0 lần gọi AI.
- [x] T059 [P] [US6] Xuất báo cáo mapping Excel (ExcelJS, §8.2).
  - Đã làm: `TX.fill.report/reportRows`, nút ở bước 5. Test trong `fill_flow.test.cjs`, ui_shot đọc lại file (1 sheet, 7 cột, 1 dòng/spot).
- [x] T060 [P] [US6] `semantic` (tuỳ chọn, AI, chạy đầu bước 4); disclaimer chân trang theo trạng thái AI.
  - Đã làm: `semanticRequest/semantic/semanticCheck`, nút + cảnh báo ở bước 4, mục checklist mức Cảnh báo.
    Test `fill_semantic.test.cjs` (2), ui_shot AI giả (không lọt giá trị, 1 cảnh báo hiện đúng chỗ).
- [ ] T061 Thử tay §15.2 đầy đủ. Lên 0.7.0 (`web/package.json`), cập nhật `web/README.md`, `web/NOTES`.
  - Đã làm: lên 0.7.0 (package.json, `TX.VERSION`, workflow, build_windows.bat); README; `web/NOTES/fill.md`.
    §15.2 mục 3 (AI tắt: 0 request mạng) qua ui_shot. **Còn cần user:** mục 1 (Word Windows 11, 5 mẫu thật), mục 2 (Edge/Chrome,
    mạng công ty, Claude & Gemini thật).
- [x] T062 Cập nhật `web/SPEC_DIEN_MAU.md` theo thay đổi phát sinh khi code.
  - Đã làm: §6.7, §7 (log `semantic`), §8.2, §9 `semantic`, §11 (bỏ `fill.rules`; `ai.settings/usage` không vào sao lưu).

---

## Dependencies

```
T001–T006 → T007–T013 → US1 (T014–T022) → US2 (T023–T033) → US3 (T034–T040)
                                              │
T041 (xin phép) → T042 (M0) ─┐                ├→ US5 (T051–T057) → US6/Polish (T058–T062)
                T043–T047 ───┴→ T048–T050 ────┘
```

- MVP = Phase 1–4 (không cần key, không cần cài gói).
- Song song được: T005/T006; các task test `[P]` trong mỗi phase; M0 (T042) chạy song song US1–US3 khi user cấp key.

## Cần user ở các điểm

T006 (mẫu thật) · T033 (mở bằng Word Windows) · T040 (Excel thật) · T041 (cho cài npm) · T042 (key + đồng ý gửi ảnh) · T047 (mạng công ty) · T057 (duyệt M5).
