"""Đọc file Excel "bẩn" mà vẫn lấy được dữ liệu.

Vấn đề: openpyxl phân tích cả những phần KHÔNG chứa giá trị ô — danh sách thả xuống (dataValidations),
định dạng có điều kiện (conditionalFormatting), phần mở rộng (extLst). File do công cụ khác sinh ra hay
ghi sai (vd errorStyle="ifnormation") thì openpyxl ném
    ValueError: Value must be one of {'information', 'stop', 'warning'}
và ở chế độ read_only lỗi CHỈ nổ khi duyệt dòng (không phải lúc mở file).

Cách xử lý: hàm đọc chạy bình thường; nếu gặp ValueError/TypeError thì tạo BẢN SAO TẠM đã gỡ 3 loại phần
trên khỏi XML của từng sheet, rồi chạy lại. Giá trị ô, công thức, tên sheet không đổi. File gốc không bị sửa.
Bản sao chỉ tạo khi thật sự cần (có phần bị gỡ); không gỡ được gì thì ném lại lỗi gốc, không che lỗi thật.
"""
from __future__ import annotations

import atexit
import functools
import hashlib
import re
import shutil
import tempfile
import zipfile
from pathlib import Path
from typing import Callable, Dict, Optional, Tuple

# Thứ tự quan trọng: extLst chứa cả x14:dataValidations / x14:conditionalFormatting
_STRIP_TAGS = ("extLst", "dataValidations", "conditionalFormatting")

_tmp_dir: Optional[Path] = None
_cache: Dict[Tuple[str, int, int], Optional[Path]] = {}


def _strip_xml(data: bytes) -> bytes:
    for tag in _STRIP_TAGS:
        t = tag.encode()
        data = re.sub(rb"<(?:\w+:)?" + t + rb"\b[^>]*?/>", b"", data)                       # dạng tự đóng
        data = re.sub(rb"<(?:\w+:)?" + t + rb"\b[^>]*>.*?</(?:\w+:)?" + t + rb">", b"", data,
                      flags=re.DOTALL)
    return data


def _cleanup() -> None:
    if _tmp_dir is not None:
        shutil.rmtree(_tmp_dir, ignore_errors=True)


atexit.register(_cleanup)


def sanitized_copy(path) -> Optional[Path]:
    """Bản sao đã gỡ các phần trang trí; None nếu không có gì để gỡ (hoặc không phải file zip)."""
    global _tmp_dir
    path = Path(path)
    try:
        st = path.stat()
        key = (str(path.resolve()), st.st_mtime_ns, st.st_size)
    except OSError:
        return None
    if key in _cache:
        return _cache[key]

    out: Optional[Path] = None
    try:
        with zipfile.ZipFile(path) as zin:
            parts = {}
            changed = False
            for it in zin.infolist():
                data = zin.read(it.filename)
                if it.filename.startswith("xl/worksheets/") and it.filename.endswith(".xml"):
                    new = _strip_xml(data)
                    changed = changed or new != data
                    data = new
                parts[it.filename] = (it, data)
            if changed:
                if _tmp_dir is None:
                    _tmp_dir = Path(tempfile.mkdtemp(prefix="toolexcel_xlsx_"))
                name = hashlib.sha1(repr(key).encode()).hexdigest()[:16] + ".xlsx"
                out = _tmp_dir / name
                with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zout:
                    for it, data in parts.values():
                        zout.writestr(it, data)
    except (zipfile.BadZipFile, OSError):
        out = None
    _cache[key] = out
    return out


def tolerant(fn: Callable) -> Callable:
    """Decorator cho hàm đọc có tham số ĐẦU TIÊN là đường dẫn file Excel (hàm phải đọc xong bên trong)."""
    @functools.wraps(fn)
    def wrapper(path, *args, **kwargs):
        try:
            return fn(path, *args, **kwargs)
        except (ValueError, TypeError) as first:
            clean = sanitized_copy(path)
            if clean is None:
                raise                                   # không phải lỗi do phần trang trí -> giữ nguyên lỗi
            try:
                return fn(clean, *args, **kwargs)
            except Exception:                           # noqa: BLE001
                raise first                             # lỗi gốc mới là chẩn đoán đúng
    return wrapper
