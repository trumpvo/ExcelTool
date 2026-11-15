# ToolExcel

Tool đối chiếu dữ liệu Excel với master data danh mục thuốc, chạy local,
có giao diện. Python + PySide6 + SQLite + Claude API.

## Chạy

```bash
# Windows: double-click run.bat  (tự tạo venv + cài deps lần đầu)
# macOS/Linux (dev):
./run.sh
```

CLI dùng **chung core** với GUI — dùng để verify lại hoặc chạy hàng loạt:

```bash
python3 scripts/import_master.py products.xlsx        # nạp master
python3 scripts/verify_master.py products.xlsx        # đối chứng độc lập
python3 cli.py input.xlsx --sheet Sheet1 --ingredient C --strength D --start-row 2
```

## Màn hình

| Tab | Việc |
|---|---|
| **Đối chiếu** | chọn file → chọn sheet → xác nhận mapping cột → Xử lý → bảng kết quả → duyệt vùng xám → Export |
| **Master data** | nạp / xem ProductMaster, lịch sử nạp |
| **Cấu hình** | API key, model, ngưỡng, template |

## Kiến trúc

```
app.py                 điểm vào GUI
cli.py                 điểm vào CLI — cùng core
src/
  config.py            mapping cột master, sheet, start row
  schema.sql           ProductMaster, ImportLog, ImportReject,
                       AliasMap, AiCache, RunLog, RunResult
  db.py                kết nối + init schema
  master_importer.py   Excel master -> DB
  core/                KHÔNG import Qt — chạy được không cần UI
    models.py          Ingredient / ParsedRow / Candidate / MatchResult
    normalize.py       hàm THUẦN: khoảng trắng, số, đơn vị   <- test kỹ nhất
    tiering.py         phân tier A/B/C/D/E
    parser.py          bóc hoạt chất + hàm lượng -> cấu trúc
    excel_reader.py    đọc file input, liệt kê sheet, đoán cột
    matcher.py         blocking + chấm điểm + các cổng chặn
    ai_resolver.py     gọi Claude + cache + 5 cổng kiểm output
    pipeline.py        điều phối, có progress + hủy
    exporter.py        xuất Excel (có/không template)
    settings.py        config.json + keyring
  ui/
    main_window.py  tab_compare.py  tab_master.py  tab_settings.py
    worker.py          QThread — UI không đơ, hủy được thật
    table_model.py     bảng kết quả, tô màu, cột Duyệt sửa được
tests/                 45 test cho hàm thuần + các cổng chặn
```

**Vì sao core tách khỏi UI:** test được không cần bật app, chạy được bằng CLI
làm đường verify độc lập, và đổi UI sau không phải viết lại gì.

## Rule đặc thù (mỹ phẩm / vitamin)
Khai ở `special_rules.json` — thêm rule không cần sửa code. Xem `docs/RULES.md` mục 10.

## Luồng xử lý

```
đọc Excel → parse regex (tier A/B/C)
          → AI parse phần còn lại (dedup + cache + batch)
          → 5 cổng kiểm output AI
          → match bằng SQL/RAM        (0 token)
          → AI phán tên ở vùng xám    (chỉ vài chục cặp)
          → bảng kết quả + người duyệt
```

## Các cổng chặn (cố ý, không được gỡ)

| Cổng | Chặn gì |
|---|---|
| Số thành phần lệch | thuốc phối hợp ≠ thuốc đơn → NO_MATCH ngay, 0 token |
| **Hàm lượng lệch** | `20mg` vs `200mg` → NO_MATCH, **AI không được ghi đè** |
| Số AI trả về phải có trong chuỗi gốc | chặn AI bịa số |
| Đơn vị thuộc tập đóng | chặn đơn vị lạ |
| Tên phải là chuỗi con của nguồn | **chặn AI đổi Paracetamol → Acetaminophen** |
| `row_id` trả về đủ bộ | chặn lạc index khi batch |
| Lý do AI thuộc tập đóng | chặn phán mơ hồ |

AI **không bao giờ thấy master data** → không thể tự map rồi bỏ sót trong im lặng.

## Nguyên tắc dữ liệu

- Chỉ chuẩn hoá **khoảng trắng**. Không sửa nội dung, không chuẩn hoá tên hoạt chất.
- **Không im lặng bỏ dòng.** Dòng bị loại ghi vào `ImportReject` kèm giá trị gốc.
- Ô công thức chưa có giá trị cache → **dừng nạp**, không coi là ô rỗng.
- Hàm lượng **không có tolerance nghiệp vụ**. Decimal, không float.
- Dấu thập phân `,` và `.` lẫn lộn trong file thật → quyết theo từng token,
  trường hợp mơ hồ **gắn cảnh báo** chứ không đoán im lặng.
- Mỗi lần chạy lưu `RunLog` + `RunResult` kèm SHA-256 file nguồn, rule version,
  prompt version.

## ⚠️ Chưa hoàn thiện — cần đầu vào từ bạn

1. **Ngưỡng `threshold_match` / `threshold_review` CHƯA HIỆU CHUẨN.**
   Phải gán nhãn tay ~200 dòng rồi đo precision/recall mới chọn được ngưỡng thật.
2. **Luật base/muối trong `parser._decide_basis()` đang là GIẢ THUYẾT**
   rút từ data, chờ trình dược viên xác nhận (câu C1/C2).
3. **Template export** chưa có file mẫu — hiện `export_plain` chạy được ngay,
   `export_with_template` cần bạn cung cấp template.
4. **Tier D (11%)** hiện đẩy thẳng sang AI + bắt buộc người xem.

## Coverage hiện tại (đo trên 748 dòng master thật)

```
Tier A đơn giản   30.9%  |  regex
Tier B có muối     9.9%  |  regex
Tier C đa chất    35.8%  |  regex, fallback AI
Tier D tự do      14.7%  |  AI + người xem
Tier E rỗng        8.7%  |  không đối chiếu được

regex parse đủ tên + hàm lượng: 55.6%
tự đối chiếu (không AI): 418/683 khớp = 61%
```

## macOS: lưu ý khi chạy từ `~/Documents`

macOS TCC chặn Qt quét thư mục trong `~/Documents` → app abort với
*"Could not find the Qt platform plugin"*. Không phải lỗi code. Cách xử lý:

- cấp quyền Documents cho Terminal/IDE trong **System Settings → Privacy &
  Security → Files and Folders**, hoặc
- chuyển project ra ngoài, ví dụ `~/ToolExcel`

Windows không gặp vấn đề này.

## Đóng gói bản release (macOS)

```
scripts/build_macos.sh 0.1.0     # -> dist/ToolExcel-0.1.0-macos-<arch>.zip
.venv/bin/pip install -r requirements-build.txt   # lần đầu
```

- Bản đóng gói lưu dữ liệu ở `~/Library/Application Support/ToolExcel/` (data/toolexcel.db, config.json, special_rules.json, reports/); đặt `TOOLEXCEL_HOME` để đổi.
- Tự kiểm: `ToolExcel.app/Contents/MacOS/ToolExcel --selftest`.
- Ký ad-hoc, CHƯA notarize: máy khác lần đầu mở phải bấm chuột phải > Open, hoặc `xattr -dr com.apple.quarantine ToolExcel.app`.

## Bản Windows

- Build trên **máy Windows**: `scripts\build_windows.bat 0.3.0` -> `dist\ToolExcel-0.3.0-windows-x64.zip`.
- Không có máy Windows: đẩy dự án lên GitHub rồi chạy workflow **Build Windows** (`.github/workflows/build-windows.yml`).
- Bản release kèm DB master đóng sẵn (`packaging/seed/toolexcel.db`, tạo bằng `python scripts/make_seed_db.py`). Chạy lần đầu, DB được chép vào `%APPDATA%\ToolExcel\data\`; lần sau không bao giờ ghi đè. **Đổi parser hoặc special_rules.json thì tạo lại DB này** (test `test_khong_cu_so_voi_parser_va_rule_hien_tai` sẽ nhắc).
- Không có API key vẫn chạy bình thường (AI tắt, 0 token). Nhập key ở tab Cấu hình, hoặc đặt biến môi trường `ANTHROPIC_API_KEY`.
- exe chưa ký số: Windows SmartScreen sẽ cảnh báo lần đầu ("Windows protected your PC" -> More info -> Run anyway).
