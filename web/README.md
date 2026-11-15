# ToolExcel — bản HTML chạy offline

Một file `ToolExcel.html` duy nhất. Mở bằng Microsoft Edge hoặc Google Chrome (bấm đúp). Không cần cài
đặt, không cần mạng, không có máy chủ, không có file .exe → Smart App Control không có gì để chặn.
Dữ liệu (master, alias, cấu hình) lưu trong trình duyệt của máy đó; dùng **Cấu hình → Sao lưu dữ liệu** để
mang sang máy/trình duyệt khác.

Lõi đối chiếu là bản chuyển 1-1 từ Python (`src/core`) và được kiểm bằng kết quả chuẩn sinh từ Python.
Không có phần AI.

## Build

```
.venv/bin/python web/tools/make_seed.py        # khi master hạt giống (packaging/seed/toolexcel.db) hoặc special_rules.json đổi
.tools/node/bin/node web/build.mjs             # -> web/dist/ToolExcel.html  (và web/index.html để chạy thử)
```

Node ở `.tools/node` (không commit). Tải lại: bản LTS darwin-arm64 từ nodejs.org, kiểm SHASUMS256.

## Kiểm chứng

```
PYTHONPATH=web/tools .venv/bin/python -m pytest -q -p record_plugin     # ghi chuỗi test -> web/golden/test_calls.json
PYTHONHASHSEED=0 .venv/bin/python web/tools/make_golden.py [--local HSMT.xlsx "Phạm vi.xlsx" products.xlsx]
.tools/node/bin/node web/tests/golden.cjs [--local]                     # so JS với Python, 8 tầng
.tools/node/bin/node --test web/tests/                                  # test tầng ứng dụng + giao diện
.tools/node/bin/node web/tests/core_match.cjs                           # keep_reviewed, alias, sha256…
.venv/bin/python web/tools/ui_shot.py --dist --input FILE --sheet S --ai D --st E --start 6   # ảnh chụp giao diện
```

**Mỗi khi sửa logic Python** (`src/core`): sinh lại golden rồi sửa bản JS tương ứng cho tới khi `golden.cjs`
khớp hết. `web/golden/local/` chứa dữ liệu thật của người dùng — không commit.

Tài liệu: `CONTRACT.md` (quy tắc chuyển Python → JS, API), `NOTES/*.md` (ghi chú và các điểm lạ của bản
Python mà bản JS cố ý giữ nguyên).
