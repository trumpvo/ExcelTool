# Ghi chú agent UI

## File
- `web/src/ui/shell.html` — khung trang (topbar 3 tab, thanh lỗi `#errbar`, thanh trạng thái). Giữ `<!--@CSS-->`, `<!--@SCRIPTS-->`, `@VERSION@` (dùng 2 lần: góc phải + `<meta name="tx-build">`).
- `style.js` — port `src/ui/style.py` (STATUS_ORDER/INFO, CONFIRMED_BG/REJECTED_BG, vn_status, vn_final, vn_warning) + bộ công cụ DOM (`TX.ui.dom`: el, dialog/confirm/busy/toast, pickFile, …) + `TX.ui.bus`.
- `table.js` — `VTable` (bảng ảo: chỉ dựng dòng đang thấy, kéo đổi độ rộng cột, chọn nhiều dòng Ctrl/⌘/Shift, phím ↑↓ PgUp PgDn Home End, Ctrl+A) và `ResultTable` (port `table_model.py`: 11 cột, khoá sắp như `_sort_key`, lọc chip + chuỗi tìm y như `filterAcceptsRow`, tô màu dòng/ô, cột Duyệt sửa bằng dropdown: double-click, bấm lại vào ô của dòng đang chọn, F2/Enter).
- `tab_compare.js`, `tab_master.js`, `tab_settings.js`, `main.js`.
- Kiểm tra: `web/tests/ui_style.test.cjs` (so style.js với style.py qua `.venv/bin/python`), `web/tests/ui/mock_app.js` (TX.app giả), `web/tools/ui_shot.py` (chụp ảnh bằng QtWebEngine).

## Chạy kiểm tra giao diện
```
.tools/node/bin/node web/build.mjs
.venv/bin/python web/tools/ui_shot.py --dist --input <xlsx> --sheet <tên> --ai D --st F --start 6 \
    --template synth --master <products.xlsx> --out <thư mục ảnh>
```
`--mock` (chỉ với bản dev) chèn TX.app giả. `--template synth` tự tạo template có tiêu đề hợp lệ.
Harness bắt Blob tải về (`URL.createObjectURL`) để đọc lại file Excel xuất / file sao lưu.
macOS: file plugin Qt trong `.venv` có cờ `hidden` (chflags) nên QDir bỏ qua → harness chép `plugins/platforms` ra thư mục ảnh và gỡ cờ.

## Khác bản Qt (có chủ ý)
- Thanh tiến độ: bản web chỉ còn 3 bước (Đọc file 5, Phân tích 25, Đối chiếu 45 — trọng số `_PHASES` của Python, bỏ 2 bước AI) quy về 100%; nhãn "Bước x/3".
  Thanh tiến độ nằm cùng dòng "File input" (đỡ tốn chiều cao ở 1366×768); "Xem thử" vẫn hiện bên dưới khi bật.
- Xem thử dùng `TX.excel_reader.read_rows` (giống Python) khi Wb là workbook của excel_reader; nếu không thì dựng gần đúng từ `TX.app.peek`.
- Export theo template: không có `template_path` trong cấu hình → hỏi file template (nhớ trong phiên; lần sau hỏi "Dùng template X / Chọn template khác"). Khi chế độ "hỏi nơi lưu" và vừa chọn file template, hiện thêm một hộp "Lưu…" để có cử chỉ người dùng mới cho `showSaveFilePicker`.
  Sau khi xuất: hộp "Đã xuất" (không có nút "Mở thư mục" — trình duyệt không mở được thư mục).
- Bảng: ở màn hẹp các cột cố định co đều (tối đa còn 72%) để khỏi cuộn ngang; kéo đổi độ rộng thì thôi co. Cảnh báo là cột giãn.
- Ô tìm kết quả hiển thị thêm "hiện x/y" khi đang lọc.
- Thanh trạng thái: "Master: N sản phẩm | Cặp tên đã duyệt | Dữ liệu lưu: …" (thay dòng AI).
- Tab Cấu hình: cách lưu file xuất (ask/download — tự lưu khi đổi), sao lưu/khôi phục, khôi phục master gốc, xem/sửa/nạp/tải special_rules.json, phiên bản + nơi lưu + lịch sử chạy (10 lần gần nhất). Ngưỡng 0.97/0.80 chỉ hiển thị.
- Thời điểm (ImportedAt, lịch sử chạy) được đổi từ ISO UTC sang giờ máy.

## Yêu cầu đổi manifest
Không cần.

## Ghi nhận về TX.app (không sửa)
- `exportPlain/exportWithTemplate/exportBackup` trả `{fileName: null, how: "cancelled"}` khi đóng hộp Lưu — UI đã xử lý (im lặng).
- `runHistory()` trả mới nhất trước; UI tự sắp theo runId giảm dần nên không phụ thuộc thứ tự.
- Template `~/Downloads/Mẫu export.xlsx` báo "Không dò được cột nào ở dòng tiêu đề 1 … Truyền field_by_column …" — giống Python (header_row mặc định 1); câu chữ hơi kỹ thuật với người dùng cuối.
- Đối chiếu 918 dòng tổng hợp mất ~4,6 s trong QtWebEngine (UI vẫn phản hồi, thanh tiến độ chạy đều).
