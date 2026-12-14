# ToolExcel — bản HTML chạy offline

Một file `ToolExcel.html` duy nhất. Mở bằng Microsoft Edge hoặc Google Chrome (bấm đúp). Không cần cài
đặt, không cần mạng, không có máy chủ, không có file .exe → Smart App Control không có gì để chặn.
Dữ liệu (master, alias, cấu hình) lưu trong trình duyệt của máy đó; dùng **Cấu hình → Sao lưu dữ liệu** để
mang sang máy/trình duyệt khác.

Lõi đối chiếu là bản chuyển 1-1 từ Python (`src/core`) và được kiểm bằng kết quả chuẩn sinh từ Python.

Tab **Điền mẫu** (từ 0.7.0, spec `SPEC_DIEN_MAU.md`): nạp mẫu Word + PDF + danh sách Excel → duyệt giá trị →
duyệt chỗ điền → duyệt bản điền → checklist → xuất `.docx` (Track Changes), log `.json`, báo cáo mapping `.xlsx`.
Chạy được trọn vẹn khi **không có AI**. AI (Claude / Gemini) **mặc định tắt**, bật ở Cấu hình › AI với key của bạn;
chỉ gửi khi bấm Gửi, sau khi xem trước đúng nội dung sẽ gửi (văn bản đã che dữ liệu nhạy cảm, hoặc ảnh trang 1 PDF).
Mẫu đã xuất được nhớ (vị trí chỗ điền + tên trường, không lưu giá trị) để lần sau nạp sẵn, không gọi AI.

## Build

```
.venv/bin/python web/tools/make_seed.py        # khi master hạt giống (packaging/seed/toolexcel.db) hoặc special_rules.json đổi
.tools/node/bin/node web/build.mjs             # -> web/dist/ToolExcel.html  (và web/index.html để chạy thử)
```

Node ở `.tools/node` (không commit). Tải lại: bản LTS darwin-arm64 từ nodejs.org, kiểm SHASUMS256.
SDK AI (`vendor/anthropic.min.js`, `vendor/genai.min.js`) dựng lại bằng `.tools/node/bin/node web/tools/make_ai_sdk.mjs`
khi đổi phiên bản `@anthropic-ai/sdk` / `@google/genai`.

## Kiểm chứng

```
PYTHONPATH=web/tools .venv/bin/python -m pytest -q -p record_plugin     # ghi chuỗi test -> web/golden/test_calls.json
PYTHONHASHSEED=0 .venv/bin/python web/tools/make_golden.py [--local HSMT.xlsx "Phạm vi.xlsx" products.xlsx]
.tools/node/bin/node web/tests/golden.cjs [--local]                     # so JS với Python, 8 tầng
.tools/node/bin/node --test web/tests/                                  # test tầng ứng dụng + giao diện
.tools/node/bin/node web/tests/core_match.cjs                           # keep_reviewed, alias, sha256…
.venv/bin/python web/tools/ui_shot.py --dist --input FILE --sheet S --ai D --st E --start 6   # ảnh chụp giao diện
.venv/bin/python web/tools/ui_shot.py --dist --synthetic 0 --out DIR      # kiểm giao diện + tab Điền mẫu (AI giả, không gọi mạng)
```

Test Điền mẫu (`web/tests/fill_*.test.cjs`) và ui_shot dùng AI **giả** (`TX.ai._fetch`) — không cần key, không gọi mạng.
Mẫu/PDF/Excel thật để thử tay đặt ở `web/golden/local/dien_mau/` (không commit).

**Mỗi khi sửa logic Python** (`src/core`): sinh lại golden rồi sửa bản JS tương ứng cho tới khi `golden.cjs`
khớp hết. `web/golden/local/` chứa dữ liệu thật của người dùng — không commit.

Tài liệu: `CONTRACT.md` (quy tắc chuyển Python → JS, API), `SPEC_DIEN_MAU.md` (tab Điền mẫu), `NOTES/*.md` (ghi chú và các điểm lạ của bản
Python mà bản JS cố ý giữ nguyên).
