# Feature Specification: Tab "Điền mẫu" (bản HTML)

**Feature Branch**: `001-dien-mau` · **Created**: 2026-12-13 · **Status**: Chốt (v1.0)
**Spec chi tiết (nguồn sự thật cho thiết kế)**: [web/SPEC_DIEN_MAU.md](../../web/SPEC_DIEN_MAU.md). File này chỉ tóm tắt theo
định dạng Spec Kit; số mục `§n` trỏ về spec chi tiết.

## User Scenarios & Testing

### User Story 1 — Nạp mẫu Word và thấy các chỗ cần điền (Priority: P1)

User chọn file Word mẫu. Mẫu là `.doc` thì tool chặn lại, hướng dẫn Save As `.docx` bằng Word, rồi kiểm file `.docx` đó.
Kiểm xong, tool hiện bản xem trước, trong đó các chỗ có thể cần điền đã được đánh dấu. Tìm bằng code, không cần AI.

**Why this priority**: là nền của mọi bước sau; chạy được không cần AI, không cần key.

**Independent Test**: nạp `HD … mẫu-docx.docx` → xem trước đúng đoạn/bảng; quét bắt đủ chỗ ở §20.6 (trừ giá trị cũ không có dấu hiệu);
nạp `.doc` → bị chặn + hướng dẫn; nạp `.docx` do Pages lưu → Cảnh báo "không do Word lưu".

**Acceptance Scenarios**:
1. **Given** file `.doc`, **When** chọn, **Then** khoá bước 1, hiện hướng dẫn 3 bước, nút "Chọn file .docx đã lưu" (§4.0).
2. **Given** `.docx` Word lưu từ đúng `.doc` đó, **When** chọn, **Then** bảng kiểm 6 mục Đạt, user bấm "Xác nhận dùng file này".
3. **Given** `.docx` hợp lệ, **When** đọc xong, **Then** parse → serialize không sửa ra **giống từng byte** (§4.2).
4. **Given** mẫu có `(...)`, `……`, nhãn trống `Địa chỉ:`, ≥3 khoảng trắng, **When** quét, **Then** mỗi chỗ thành spot đỏ "Có thể bị bỏ sót" (§6.5).

### User Story 2 — Điền tay trọn luồng và xuất .docx (Priority: P1) 🎯 MVP cùng US1

User nhập hoặc duyệt giá trị (bước 2) và gán trường cho từng chỗ (bước 3). Sau đó code điền vào Word, giữ nguyên định dạng
và tô sáng chỗ đã điền. User duyệt lại bản đã điền (bước 4). Checklist chạy, rồi xuất `.docx` có Track Changes kèm log JSON
(bước 5). Bên B lấy từ config cố định.

**Why this priority**: tạo giá trị ngay cả khi AI tắt (nguyên tắc 4, §0). Rủi ro lớn nhất là Word báo lỗi file, và luồng này đo được rủi ro đó sớm.

**Independent Test**: AI tắt, điền đủ 33 chỗ của mẫu thật → mở bằng Word Windows không có hộp "sửa file"; Accept All ra văn bản đúng;
checklist `untouched` + `xml` qua.

**Acceptance Scenarios**:
1. **Given** còn mục chờ duyệt, **When** ở bất kỳ bước, **Then** nút "Tiếp" khoá (cổng S1→S2, S2→S3, S3→S4, §1).
2. **Given** spot `insert_after` sau "Mã số thuế:", **When** điền, **Then** chèn sau nhãn, giữ rPr run đầu, tô xanh (§8.1).
3. **Given** cùng `thoi_han_thanh_toan` ở Điều 5 và ĐKC 15.1, **When** checklist, **Then** `consistent` kiểm cả 2 nơi giống nhau.
4. **Given** PDF TTK khác gói, **When** duyệt, **Then** giá trị tô đỏ, không tick sẵn, checklist `same_package` Lỗi (§9).
5. **Given** F5 giữa chừng, **When** mở lại, **Then** phiên khôi phục từ `fill.session` (§1).

### User Story 3 — Bảng Phụ lục từ Excel (Priority: P2)

User nạp Excel danh sách thuốc, chọn sheet và dòng tiêu đề, ánh xạ cột, rồi lọc theo cơ sở y tế. Code nhân dòng mẫu của bảng
Phụ lục, đánh STT, tính tổng → `gia_hd` + bằng chữ.

**Independent Test**: Excel mẫu 2 tầng tiêu đề → lọc ra N dòng → bảng có N dòng, STT 1..N, tổng = `sum(thanh_tien)` = Điều 5 = ĐKC 13.1.

**Acceptance Scenarios**:
1. **Given** tiêu đề 2 tầng, **When** chọn dòng tiêu đề cuối, **Then** đoán đúng cột theo tên (không theo vị trí) (§20.8).
2. **Given** 4 cột không có trong Excel (TODO), **When** điền, **Then** ô trống tô đỏ, checklist Cảnh báo "Phụ lục còn N ô trống".
3. **Given** lọc ra 0 dòng, **Then** giữ dòng mẫu + Cảnh báo (§6.6).

### User Story 4 — AI đọc trang 1 PDF thành dữ liệu (Priority: P2)

Mỗi PDF được chụp đúng 1 ảnh: rộng 900 px, thang xám, cắt sát vùng của hồ sơ (§6.2, I1–I5). User xem trước rồi gửi. AI trả JSON
khoá ngắn, sau đó code kiểm chéo (số trong tên file, giữa các PDF, thứ tự ngày, cùng gói).

**Independent Test**: 3 PDF mẫu → ảnh ≈ 900×400–530; JSON đúng các trường §20.2; trường bắt buộc `null` → lỗi + dừng PDF đó;
AI tắt → 0 request mạng.

### User Story 5 — AI tìm chỗ điền trên văn bản đã che (Priority: P3)

Văn bản Word đã che 3 lớp → AI trả `{para, quote, before, field, part}` (không bao giờ trả giá trị) → code kiểm 7 bước (§6.4),
gộp với quét, tô màu → user duyệt.

**Independent Test (M5)**: 5 mẫu thật: 100% đúng sau duyệt, 0 chỗ xanh sai, 0 dữ liệu lọt khi che.

### User Story 6 — Nhớ mẫu, báo cáo, hoàn thiện (Priority: P3)

Mẫu đã xuất thành công thì được nhớ theo vân tay. Lần sau gặp lại mẫu đó, tool không gọi AI. Kèm báo cáo Excel, ước chi phí,
README và phiên bản 0.7.0.

### Edge Cases

- `.docm`, `.rtf`, đổi đuôi → nhận dạng theo byte (§4.0). docx có mật khẩu → lỗi §13.
- Track Changes có sẵn trong mẫu → cảnh báo, đọc theo bản đã chấp nhận. Text box → `in_textbox`, không điền.
- Header nhiều bản (G6), giá trị nhiều dòng → `w:br` (G7), văn bản dài > 40k token → chia theo H1 (§4.4).
- Mạng công ty chặn API → lỗi `blocked`, vẫn tiếp tục bằng tay.

## Requirements

### Functional Requirements

- **FR-001**: Nhận dạng file Word theo byte; `.doc` → cổng 4.0, có xác nhận của user. Xuất luôn là `.docx`.
- **FR-002**: Đọc/ghi `.docx` bằng tokenizer XML giữ byte; part không sửa giữ nguyên byte (§4, §8.1).
- **FR-003**: Bộ trường có kiểu, part, nguồn `pdf|user|derived|excel|saved`; có trình sửa, xuất/nhập JSON (§3, §10.2).
- **FR-004**: 5 bước với 3 cổng duyệt; không ghi gì vào file khi user chưa xác nhận (§0 nguyên tắc 5).
- **FR-005**: Quét lưới an toàn chạy cả khi AI tắt (§6.5).
- **FR-006**: Điền Track Changes (mặc định) hoặc Ghi thẳng; tô sáng chỗ đã điền (giữ trong file xuất: bật mặc định).
- **FR-007**: Checklist §9 (complete, leftover, format, consistent, untouched, xml, stale, cross_pdf, same_package, trace); Lỗi chặn xuất.
- **FR-008**: Xuất `.docx` + log JSON (§7) + báo cáo Excel; log không chứa key, không chứa bảng mã che.
- **FR-009**: Excel → danh sách: ánh xạ cột theo tên tiêu đề, lọc VÀ, bỏ dòng trống/tổng, chuyển kiểu; bảng lặp nhân `w:tr` (§6.6).
- **FR-010**: AI chỉ Claude + Gemini qua adapter, tắt mặc định; chỉ 2 host; giới hạn chi tiêu/ngày; key không vào sao lưu (§6.1, §12).
- **FR-011**: Ảnh PDF đúng 1 ảnh/PDF, 900 px, cắt sát 1 vùng; bắt buộc `null` → lỗi, dừng (I1–I5).
- **FR-012**: AI không bao giờ trả giá trị điền; văn bản gửi đã che; còn dữ liệu chưa che → chặn gửi (§5.2).
- **FR-013**: Bên B từ config cố định (§20.3); bộ trường mẫu "HĐ cung cấp thuốc TTMS" có sẵn (§20).

### Key Entities

Field, Profile, Value, Spot, ListSource (Excel config), Session, Log, TemplateMemory — schema ở §3, §6.6, §6.7, §7.

## Success Criteria

- **SC-001**: Round-trip `.docx` không sửa giống từng byte trên mọi fixture + 5 mẫu thật.
- **SC-002**: File xuất mở bằng Word Windows 11 không có hộp sửa lỗi; Accept All ra văn bản đúng (5 mẫu thật).
- **SC-003**: Luồng điền tay mẫu HĐ Gói 1: 33/33 chỗ đúng sau duyệt, không sửa tay trong Word.
- **SC-004 (M5)**: Có AI: 100% đúng sau duyệt, 0 chỗ xanh sai, 0 dữ liệu lọt khi che.
- **SC-005**: AI tắt = 0 request mạng. Chi phí AI ước < 0,01 USD/hợp đồng (Haiku 5.5, ~1.500 token ảnh + văn bản).
- **SC-006**: Test cũ (`node --test web/tests/`, golden) vẫn qua; HTML tăng ≤ 1 MB khi chưa có SDK.

## Out of scope / TODO

Xem §0 "Ngoài v1" và §19 TODO: `.doc` vào/ra trực tiếp, 4 cột Phụ lục thiếu nguồn, số lượng tùy chọn mua thêm, nguồn Mã KCB, chạy loạt.
