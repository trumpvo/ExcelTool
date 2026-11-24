"""Sinh web/data/export_template.js từ web/data/export_template.xlsx (mẫu file xuất, đóng kèm bản HTML).

Chạy:  .venv/bin/python web/tools/make_template.py
Mẫu: dòng 1 = tiêu đề A..E (HOẠT CHẤT | NỒNG ĐỘ HÀM LƯỢNG | STT TRONG HỒ SƠ MỜI THẦU | PRODUCT CODE | PRODUCT NAME),
dòng 2 = dòng mẫu định dạng (kẻ khung). Dữ liệu ghi từ dòng 2.
"""
import base64
from pathlib import Path

from openpyxl import load_workbook

WEB = Path(__file__).resolve().parents[1]
SRC = WEB / "data" / "export_template.xlsx"
OUT = WEB / "data" / "export_template.js"

ws = load_workbook(SRC).worksheets[0]
headers = [ws.cell(1, c).value for c in range(1, 6)]
assert all(headers), f"mẫu phải có 5 tiêu đề ở A1:E1, đang có {headers}"
b64 = base64.b64encode(SRC.read_bytes()).decode("ascii")
OUT.write_text("/* Sinh tự động bởi web/tools/make_template.py từ export_template.xlsx — không sửa tay. */\n"
               f'globalThis.TX_EXPORT_TEMPLATE = {{"name": "export_template.xlsx", "b64": "{b64}"}};\n',
               encoding="utf-8")
print(f"{OUT.relative_to(WEB.parent)}: {len(b64) // 1024} KB · tiêu đề {headers}")
