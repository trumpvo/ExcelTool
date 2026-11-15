# Ghi chú agent app

## Cách làm chính

- **Đọc Excel không dùng bộ phân tích ô của SheetJS.** `excel_reader.js` dùng `XLSX.CFB` (giải nén zip, đồng bộ)
  rồi tự đọc XML (workbook, sharedStrings, styles, sheet) theo đúng luật openpyxl 3.1.5 `read_only=True,
  data_only=True`: `<dimension>` quyết định max_column/max_row, dòng trống được chèn, ô lỗi giữ chữ `#N/A`,
  `_x000D_` KHÔNG giải mã (openpyxl cũng không; chỉ bỏ `x005F_` trong sharedStrings), ngày theo định dạng số
  (`is_date_format`, epoch 1900/1904, time/timedelta), `repr(float)` của Python, số nguyên lớn giữ đủ chữ số.
  Lý do: SheetJS đổi `_x000D_` thành `\r`, đoán ngày khác, tính `!ref` khác `<dimension>`.
  Kiểm bằng `web/tests/app_excel.test.cjs`: file viết tay nhiều ca khó, so với Python thật (`web/tools/app_pyref.py`).
- `xlsx_safe.js`: khi ĐỌC không cần (bỏ qua hẳn phần trang trí). Dùng khi mở template bằng ExcelJS:
  lỗi -> gỡ `extLst/dataValidations/conditionalFormatting` trong bản sao -> mở lại -> vẫn lỗi thì ném lỗi gốc.
- Master chuẩn hoá lại mỗi lần mở trang và sau mỗi lần đổi master/rules/khôi phục (không lưu bảng chuẩn hoá).
- Thứ tự sản phẩm sau khi nạp master = thứ tự rowid của SQLite (mã cũ giữ chỗ, mã mới thêm cuối, mã mất bị xoá) —
  đã so với `import_and_normalize` của Python (cả thứ tự lẫn số liệu `normalize`).

## Khác / thêm so với CONTRACT §5 (giao diện cần biết)

- `exportPlain / exportWithTemplate / exportBackup` -> `{ fileName, how }`, ngoài `"picker"|"download"` còn
  `how: "cancelled"` (fileName null) khi người dùng bấm Huỷ trong hộp thoại lưu; trong Node là `"none"`.
  **Gọi các hàm này NGAY trong handler click** (không await việc khác trước): `showSaveFilePicker` cần cử chỉ
  người dùng còn hiệu lực. Hàm tự hỏi nơi lưu TRƯỚC rồi mới tạo file. Template sai thì báo lỗi trước khi hỏi.
- `searchMaster` -> `IsSpecial` là boolean (SQL trả 0/1). `Status` null nếu sản phẩm chưa có dòng chuẩn hoá.
- `runCompare(…, onProgress)`: chỉ giá trị trả về `=== false` mới huỷ (undefined = chạy tiếp). Lần chạy hoàn tất
  tự ghi `settings.lastInput = {sheet, columnMap, startRow}` và lịch sử. Lần bị huỷ: `runId = null`, không ghi lịch sử.
- `importMaster(wb, opts, onProgress)`: onProgress nhận pha `"Đọc file"`, `"Chuẩn hoá"` (không huỷ được).
  Lỗi (vd công thức chưa cache, sheet không có) -> ném Error, master giữ nguyên.
- Thêm: `TX.app.lastImportRejects()`; `info()` có thêm `timings {normalize_ms, index_ms, init_ms}`, `normalize`
  (số liệu lần chuẩn hoá cuối), `storageError`, `parserVersion`; `init({storage:"memory"})` cho test.
- `setSpecialRules(obj | chuỗi JSON)` -> `{health, normalize}`; lỗi thì giữ rules cũ.
- `importBackup(File | chuỗi | object)`; `resetToSeed()` khôi phục master + alias + rules gốc, GIỮ cấu hình và lịch sử.
- `getSettings()` có thêm `thMatch: 0.97, thReview: 0.80`.
- Thông điệp lỗi khác Python (cố ý, cho người dùng): sheet không có ở peek/guessColumns/read_master ->
  "Không có sheet '…'. …" (Python ném KeyError tiếng Anh); template không dò được cột -> câu hướng dẫn thay cho
  "Truyền field_by_column…".

## Hiệu năng

- Chuẩn hoá 748 sản phẩm hạt giống lúc init: ~1.7 s (Node 26, Apple Silicon), dựng index ~12 ms.
  Profile: ~70 % thời gian nằm ở `TX.py.lstrip/rstrip` (`web/src/core/ns.js`, `Array.from` + kiểm từng ký tự).
  Đề xuất cho người điều phối: đường nhanh bằng regex khi `chars` không truyền
  (`s.replace(new RegExp(\`^[${WS}]+\`, "u"), "")`) — ước lượng còn ~0.5 s.
- Đọc file: products.xlsx (1.1 MB XML) mở 48 ms, read_master 12 ms. Đối chiếu 163 dòng HSMT ~0.7 s.

## Lỗi / điểm lạ của bản Python (KHÔNG sửa trong JS, trừ phần trình bày template)

1. `master_importer.read_master`: câu "Không có sheet … Sheet hiện có …" không bao giờ tới được —
   `_assert_no_uncached_formula` mở `wb_v[sheet]` trước và ném `KeyError: 'Worksheet X does not exist.'`.
2. `master_importer.clean` gỡ 3 ký tự ẩn (ZWSP, ZWNJ, BOM) còn `normalize.clean_ws` gỡ 4 (thêm ZWJ U+200D):
   tên/hoạt chất master có thể giữ ZWJ trong khi input thì không. JS giữ đúng hành vi Python.
3. `exporter.export_with_template`: openpyxl `insert_rows` chỉ dời ô; vùng gộp ô (merge), chiều cao dòng,
   data validation, conditional formatting ở dưới dòng mẫu KHÔNG dời theo; bảng Excel chỉ đổi `ref` mà không
   đổi `autoFilter ref` (Excel có thể báo "sửa file"). Bản JS dời merge + chiều cao và đổi cả hai ref; GIÁ TRỊ ô
   giống hệt Python (đã so trong test).
4. `excel_reader` (openpyxl read_only) tin tuyệt đối thẻ `<dimension>`: file do công cụ khác ghi `dimension` sai
   (nhỏ hơn dữ liệu thật) sẽ bị mất cột/dòng lặng lẽ. JS làm y hệt để kết quả trùng.
5. `pipeline.run_compare`: `not cb(...)` -> callback trả `None` cũng là huỷ (UI Python luôn trả True nên không lộ).

## Giới hạn đã biết

- ExcelJS không mở được bảng (Excel Table) do openpyxl ghi (lỗi `reading 'name'`): file xuất theo template từ bản
  Python không dùng lại làm template cho bản web được nếu có bảng. Template làm bằng Excel thì không sao.
- ExcelJS ghi lại template có thể làm mất phần nó không hiểu (biểu đồ, pivot…). Định nghĩa bảng được khôi phục
  từ XML gốc của template.
- Chỉ đọc .xlsx/.xlsm (như openpyxl); .xls cũ báo lỗi tiếng Việt.
