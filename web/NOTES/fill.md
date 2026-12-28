# Ghi chú tab Điền mẫu (0.7.0)

Spec: `web/SPEC_DIEN_MAU.md`; task: `specs/001-dien-mau/tasks.md`.

## Tầng

- core (đồng bộ, không DOM): `docx_xml` (đọc/ghi XML Word, gắn nhãn §4.3, chia phần §4.4), `fill_fields` (kiểu, định
  dạng, kiểm), `fill_spots` (quét §6.5, kiểm spot AI/nhớ mẫu §6.4, gộp), `fill_mask` (che 3 lớp §5), `fill_check`
  (checklist §9 trừ `semantic`), `fill_list`, `fill_capture` (chọn vùng ảnh trang 1).
- app: `fill_app.js` (`TX.fill`: phiên, cổng duyệt, AI đọc/tìm/kiểm ngữ nghĩa, nhớ mẫu, log, báo cáo), `ai*.js` (`TX.ai`),
  `docx.js`, `pdf.js`.
- ui: `tab_fill.js` (5 bước), mục Điền mẫu + AI ở `tab_settings.js`.

## Quy ước

- Mọi lần gửi AI: dựng request trước (`readRequest` / `locateRequest` / `semanticRequest`, không gọi mạng) → UI xem trước →
  đánh dấu đã xem → gửi. Còn `leaks` (chốt chặn che §5.2) thì không gửi. AI tắt / hết ngân sách ngày thì `TX.ai.call` ném lỗi.
- AI không bao giờ cấp giá trị cho chỗ điền: `locate` nhận tên trường, `semantic` chỉ cảnh báo (`session.semantic`).
- Spot `origin`: `scan` (đỏ khi chờ), `ai` / `memory` (màu theo `validate`), `user`. Spot không định vị được
  (`not_found` / `ambiguous`) không vẽ, không nhận được.
- Nhớ mẫu (`fill.memory`, LRU 200, có trong sao lưu): khoá = vân tay (sha256 văn bản gắn nhãn đã che lớp 2) + id bộ trường;
  bộ trường đổi `fields` thì không nạp (đổi vùng chụp PDF / quy tắc không ảnh hưởng). Lưu offset; lệch thì tìm lại theo
  quote/before, vẫn qua `validate`.
- Log: tự ghi vào thư mục chọn ở Cấu hình (`TX.fill.writeToLogDir`, handle `fill.log_dir`), không có hộp lưu; lỗi/không quyền
  → tải về. Đã bỏ nút "Mở lại từ file log" ở bước 1.
- `ai.settings` / `ai.usage` / `ai.keys` KHÔNG vào sao lưu (key không bao giờ; chi tiêu/thiết lập theo máy).

## Thử

- `web/tests/fill_*.test.cjs`, `ai.test.cjs`: adapter thật, mạng giả (`TX.ai._fetch` / `globalThis.fetch`).
- `ui_shot.py --dist --synthetic 0`: bước 1–5 trên fixture, AI giả (đọc PDF, tìm chỗ, ngữ nghĩa), xuất + nhớ mẫu + báo cáo.
- Chưa làm được trên máy dev: mở `.docx` xuất ra bằng Word trên Windows 11 (T033), mạng công ty (T047), AI thật (T042/T057).

## Tạm tắt khi phát triển (2026-12-20) — bật lại trước khi phát hành
- `use_memory: false` và `restore_session: false` trong `DEFAULT_SETTINGS` (`web/src/app/fill_app.js`): mỗi lần mở/tải lại tool là phiên mới, không nạp mẫu đã nhớ. Bật được ở Cấu hình › Điền mẫu.
