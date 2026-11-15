# ToolExcel — Workflow tổng quan

Tool so khớp từng dòng trong file Excel đầu vào (HSMT) với danh mục sản phẩm master, rồi xuất kết quả ra Excel.
**Quyết định MATCH / NO_MATCH do code (rule cố định) đưa ra. AI chỉ là phụ trợ, tuỳ chọn.**

---

## 1. Luồng chính

```
 ┌─────────────────────────── CHUẨN BỊ (làm 1 lần / khi master đổi) ───────────────────────────┐
 │ [A] Import master (products.xlsx)  →  SQLite ProductMaster                                    │
 │ [B] Chuẩn hoá master: bóc từng sản phẩm thành (hoạt chất, hàm lượng, quy cách)                │
 │       → MasterIngredient / MasterEquivalent / MasterParseStatus                               │
 │       + áp special rule (mỹ phẩm, vitamin, vaccine…) và representative (dịch truyền phức tạp) │
 │ [C] Người duyệt xử lý số ít dòng master bóc chưa chắc (ReviewStatus)                          │
 └───────────────────────────────────────────────────────────────────────────────────────────────┘

 ┌─────────────────────────── MỖI LẦN CHẠY ─────────────────────────────────────────────────────┐
 │ 1. Đọc file input     chọn file + sheet + cột (Tên hoạt chất, Nồng độ/hàm lượng) + dòng đầu  │
 │ 2. Bóc tách (regex)   cùng parser với master → danh sách hoạt chất + hàm lượng + quy cách      │
 │ 3. Cổng kiểm         dòng nào bóc xong mà không hợp lý → đánh dấu "chưa bóc được"             │
 │ 4. Đối chiếu          so với master bằng SQL/RAM theo rule (0 token)                          │
 │ 5. Phân loại          MATCH / CẦN XÁC NHẬN / NO_MATCH                                         │
 │ 6. Người xác nhận     xem bảng preview, chốt các dòng "CẦN XÁC NHẬN"                          │
 │ 7. Xuất Excel         theo template (cố định cột, số dòng theo dữ liệu)                       │
 └───────────────────────────────────────────────────────────────────────────────────────────────┘
```

## 2. Bước 4 — Đối chiếu (lõi của tool), tóm tắt rule

1. **Tên hoạt chất phải đúng**, sai là loại — không phán đoán. Chỉ chấp nhận khác cách viết Latin ↔ Việt (Amlodipin/Amlodipine) hoặc alias do người duyệt cho phép (bảng AliasMap).
2. **Hàm lượng chính phải khớp** (tiên quyết). Hàm lượng quy đổi `(tương ứng …)` và quy cách đóng gói chỉ dùng để **xếp hạng** ứng viên.
3. Khớp chỉ nhờ hàm lượng quy đổi → không tự MATCH, chuyển sang **CẦN XÁC NHẬN**.
4. **Special rule** (mỹ phẩm, vitamin, vaccine, dinh dưỡng…): trùng 1 trong các thành phần → không kiểm hàm lượng → luôn **CẦN XÁC NHẬN**.
5. Đơn vị: `%` ≡ mg/ml (1% = 10mg/ml), IU, mmol, USP… được quy về cùng hệ trước khi so.

## 3. Trạng thái kết quả

| Trạng thái | Ý nghĩa | Ai quyết |
|---|---|---|
| MATCH | Tên đúng + hàm lượng chính khớp | Code, tự động |
| CHỜ XÁC NHẬN (REVIEW) | Khớp qua mốc quy đổi hoặc rule đặc thù | Người dùng |
| TÌM THẤY TÊN – CẦN ĐÁNH GIÁ (FOUND_NAME) | Có hoạt chất trong master nhưng lệch dạng muối / hàm lượng | Người dùng (duyệt alias một lần) |
| INPUT THIẾU THÔNG TIN (INCOMPLETE) | Input thiếu/không đọc được hàm lượng → chưa thể kết luận | Người dùng sửa input |
| NO_MATCH | Không có hoạt chất đó (hoặc khác số thành phần) trong master | Code |

## 4. AI nằm ở đâu?

| Công đoạn | AI làm gì | Trạng thái |
|---|---|---|
| Bóc tách input/master | Không dùng. Chỉ dòng cổng kiểm đánh dấu `pending_ai` mới có thể gửi AI | Tuỳ chọn, cần API key |
| Đối chiếu, phân loại, xuất | Không dùng (SQL/RAM, 0 token) | — |
| Gợi ý "cùng tên" cho dòng CẦN XÁC NHẬN | **Chỉ ghi gợi ý vào cột Cảnh báo, KHÔNG đổi trạng thái** | Tuỳ chọn, cần API key |

Hiện tại AI chưa chạy lần nào (chưa có API key). Mọi kết quả do rule. Bước "AI verify" chưa xây — xem đánh giá vai trò AI trong hội thoại thiết kế.

## 5. Các file chính

| Việc | Nơi |
|------|-----|
| Đọc Excel | `src/core/excel_reader.py` |
| Bóc tách | `src/core/parser.py`, `src/core/normalize.py` |
| Chuẩn hoá master | `src/core/master_normalizer.py`, `special_rules.json` |
| Đối chiếu | `src/core/matcher.py` |
| Master chuẩn hoá + tự cập nhật | `src/core/master_store.py`, `src/core/master_normalizer.py` |
| AliasMap (duyệt cùng tên) | `src/core/alias_store.py` |
| AI (tuỳ chọn) | `src/core/ai_resolver.py` |
| Điều phối | `src/core/pipeline.py` |
| Xuất | `src/core/exporter.py` |
| Rule chi tiết | `docs/RULES.md` |
