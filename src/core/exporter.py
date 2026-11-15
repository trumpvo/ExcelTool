"""Xuất kết quả ra Excel theo template có sẵn.

Phương án (c): template cố định các cột, số dòng mọc theo data, ghi từ trên xuống.

Bẫy đã xử:
  - openpyxl `insert_rows()` KHÔNG kế thừa format -> phải copy style từ dòng mẫu
    xuống từng dòng mới. Copy bằng `copy()` chứ không gán tham chiếu, nếu không
    sửa 1 dòng sẽ đổi cả bảng.
  - Template dùng Excel Table (ListObject) -> phải cập nhật `ref`, không thì
    Excel báo file hỏng.
  - File đang mở trong Excel -> PermissionError, báo rõ cho người dùng.
"""
from __future__ import annotations

from copy import copy
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional, Sequence

from openpyxl import Workbook, load_workbook
from openpyxl.utils import get_column_letter

from src.core.models import MatchResult

# cột mặc định khi KHÔNG có template
DEFAULT_COLUMNS = [
    ("source_row", "Dòng"),
    ("raw_ingredient", "Hoạt chất (file)"),
    ("raw_strength", "Nồng độ-Hàm lượng (file)"),
    ("tier", "Tier"),
    ("parsed", "Sau bóc tách"),
    ("status", "Kết quả"),
    ("score", "Điểm"),
    ("decided_by", "Quyết bởi"),
    ("matched_code", "ProductCode"),
    ("matched_name", "ProductName"),
    ("matched_ingredient", "ActiveIngredient (master)"),
    ("matched_strength", "Strength (master)"),
    ("candidates", "Các ứng viên (chọn đúng sản phẩm khi xác nhận)"),
    ("warnings", "Cảnh báo"),
    ("review", "Người duyệt"),
    ("final", "Kết quả cuối"),
]


class ExportError(RuntimeError):
    pass


def _safe_save(wb: Workbook, out_path: Path) -> Path:
    try:
        wb.save(out_path)
    except PermissionError:
        raise ExportError(
            f"Không ghi được {out_path.name} — file đang mở trong Excel. "
            "Đóng file rồi thử lại.")
    return out_path


def export_plain(results: Sequence[MatchResult], out_path: Path,
                 columns: Optional[List] = None) -> Path:
    """Xuất không cần template — bảng phẳng, có tiêu đề."""
    cols = columns or DEFAULT_COLUMNS
    wb = Workbook()
    ws = wb.active
    ws.title = "KetQua"
    ws.append([label for _, label in cols])
    for c in range(1, len(cols) + 1):
        ws.cell(row=1, column=c).font = ws.cell(row=1, column=c).font.copy(bold=True)
    for r in results:
        row = r.to_row()
        ws.append([row.get(k, "") for k, _ in cols])
    ws.freeze_panes = "A2"
    for i, (k, label) in enumerate(cols, start=1):
        ws.column_dimensions[get_column_letter(i)].width = max(10, min(46, len(label) + 6))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    return _safe_save(wb, out_path)


def export_with_template(results: Sequence[MatchResult], template_path: Path,
                         out_path: Path, sheet: Optional[str] = None,
                         header_row: int = 1,
                         field_by_column: Optional[Dict[str, str]] = None) -> Path:
    """Ghi vào template: chèn dòng ngay dưới dòng mẫu, copy style từ dòng mẫu.

    field_by_column: {"A": "source_row", "B": "raw_ingredient", ...}
        Không truyền -> tự dò theo tiêu đề ở `header_row` khớp nhãn DEFAULT_COLUMNS.
    Dòng ngay dưới header là DÒNG MẪU — giữ định dạng, sẽ bị ghi đè bởi dòng đầu tiên.
    """
    template_path, out_path = Path(template_path), Path(out_path)
    if not template_path.exists():
        raise ExportError(f"Không thấy template: {template_path}")

    try:
        wb = load_workbook(template_path)
    except (ValueError, TypeError):
        # template có phần trang trí hỏng (vd danh sách thả xuống sai errorStyle): mở bản đã gỡ phần đó.
        # Kết quả xuất sẽ không còn danh sách thả xuống / định dạng có điều kiện của template.
        from src.core.xlsx_safe import sanitized_copy
        clean = sanitized_copy(template_path)
        if clean is None:
            raise
        wb = load_workbook(clean)
    ws = wb[sheet] if sheet else wb.active

    # --- xác định cột nào ghi trường nào ------------------------
    if field_by_column is None:
        label_to_field = {label.strip().lower(): key for key, label in DEFAULT_COLUMNS}
        field_by_column = {}
        for c in range(1, (ws.max_column or 1) + 1):
            v = ws.cell(row=header_row, column=c).value
            if v and str(v).strip().lower() in label_to_field:
                field_by_column[get_column_letter(c)] = label_to_field[str(v).strip().lower()]
        if not field_by_column:
            raise ExportError(
                f"Không dò được cột nào ở dòng tiêu đề {header_row} của template. "
                "Truyền field_by_column để chỉ định thủ công.")

    from openpyxl.utils import column_index_from_string
    col_map = {column_index_from_string(c): f for c, f in field_by_column.items()}

    model_row = header_row + 1
    n = len(results)
    if n > 1:
        ws.insert_rows(model_row + 1, n - 1)
        for off in range(1, n):            # copy style từ dòng mẫu
            for c in range(1, (ws.max_column or 1) + 1):
                src = ws.cell(row=model_row, column=c)
                dst = ws.cell(row=model_row + off, column=c)
                if src.has_style:
                    dst._style = copy(src._style)
            ws.row_dimensions[model_row + off].height = \
                ws.row_dimensions[model_row].height

    for i, r in enumerate(results):
        data = r.to_row()
        for ci, field in col_map.items():
            ws.cell(row=model_row + i, column=ci).value = data.get(field, "")

    # --- cập nhật ref của Excel Table nếu có --------------------
    for tbl in getattr(ws, "tables", {}).values():
        ref = tbl.ref
        start, end = ref.split(":")
        end_col = "".join(ch for ch in end if ch.isalpha())
        tbl.ref = f"{start}:{end_col}{model_row + max(n, 1) - 1}"

    out_path.parent.mkdir(parents=True, exist_ok=True)
    return _safe_save(wb, out_path)


def default_out_name(src: Path, suffix: str = "ketqua") -> str:
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    return f"{Path(src).stem}_{suffix}_{ts}.xlsx"
