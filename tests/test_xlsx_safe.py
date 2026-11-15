"""File Excel có phần trang trí hỏng (vd errorStyle="ifnormation") vẫn phải đọc được dữ liệu."""
import hashlib
import zipfile
from pathlib import Path

import openpyxl
import pytest
from openpyxl.worksheet.datavalidation import DataValidation

from src.core import excel_reader
from src.core.xlsx_safe import sanitized_copy


def _sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def _corrupt(good: Path, bad: Path, old: bytes, new: bytes) -> Path:
    zin = zipfile.ZipFile(good)
    with zipfile.ZipFile(bad, "w", zipfile.ZIP_DEFLATED) as zout:
        for it in zin.infolist():
            data = zin.read(it.filename)
            if it.filename.startswith("xl/worksheets/sheet"):
                data = data.replace(old, new)
            zout.writestr(it, data)
    return bad


def _make(tmp_path, rows, header=("Tên hoạt chất", "Hàm lượng"), start=2):
    good = tmp_path / "good.xlsx"
    wb = openpyxl.Workbook(); ws = wb.active; ws.title = "S"
    ws.append(list(header))
    for r in rows:
        ws.append(list(r))
    dv = DataValidation(type="list", formula1='"a,b"', errorStyle="information")
    ws.add_data_validation(dv); dv.add("A2")
    wb.save(good)
    return good, _corrupt(good, tmp_path / "bad.xlsx", b'errorStyle="information"', b'errorStyle="ifnormation"')


ROWS = [("Paracetamol", "500mg"), ("Amlodipin", "5mg")]


class TestFileHong:
    def test_xac_nhan_openpyxl_tu_no_bi_loi_dung_thong_bao_cua_nguoi_dung(self, tmp_path):
        _good, bad = _make(tmp_path, ROWS)
        wb = openpyxl.load_workbook(bad, read_only=True, data_only=True)     # mở được...
        with pytest.raises(ValueError, match="must be one of"):              # ...nhưng nổ khi duyệt dòng
            list(wb.active.iter_rows(values_only=True))

    def test_read_rows_van_doc_duoc(self, tmp_path):
        _good, bad = _make(tmp_path, ROWS)
        rows = excel_reader.read_rows(bad, "S", {"ActiveIngredient": "A", "Strength": "B"}, 2)
        assert [(r["ActiveIngredient"], r["Strength"], r["SourceRow"]) for r in rows] == \
               [("Paracetamol", "500mg", 2), ("Amlodipin", "5mg", 3)]

    def test_cac_ham_doc_khac(self, tmp_path):
        _good, bad = _make(tmp_path, ROWS)
        assert excel_reader.list_sheets(bad) == ["S"]
        headers, rows = excel_reader.peek(bad, "S", n_rows=3)
        assert rows[1][:2] == ["Paracetamol", "500mg"]
        guess = excel_reader.guess_columns(bad, "S")
        assert guess["ActiveIngredient"] == "A" and guess["Strength"] == "B"

    def test_ket_qua_giong_het_file_tot(self, tmp_path):
        good, bad = _make(tmp_path, ROWS)
        cm = {"ActiveIngredient": "A", "Strength": "B"}
        assert excel_reader.read_rows(bad, "S", cm, 2) == excel_reader.read_rows(good, "S", cm, 2)

    def test_file_goc_khong_bi_sua(self, tmp_path):
        _good, bad = _make(tmp_path, ROWS)
        before = _sha(bad)
        excel_reader.read_rows(bad, "S", {"ActiveIngredient": "A"}, 2)
        assert _sha(bad) == before

    def test_import_master(self, tmp_path):
        from src.master_importer import read_master
        good = tmp_path / "m.xlsx"
        wb = openpyxl.Workbook(); ws = wb.active; ws.title = "Products"
        for _ in range(3):
            ws.append([None])
        ws.append([None, None, "P1", "Thuốc A", None, None, None, None, None, None, "Paracetamol", "500mg"])
        dv = DataValidation(type="list", formula1='"a,b"', errorStyle="information")
        ws.add_data_validation(dv); dv.add("A5")
        wb.save(good)
        bad = _corrupt(good, tmp_path / "mb.xlsx", b'errorStyle="information"', b'errorStyle="ifnormation"')
        rows, rejects, _stats = read_master(bad, "Products", 4)
        assert [r["ProductCode"] for r in rows] == ["P1"] and not rejects

    def test_template_export_bi_hong_van_mo_duoc(self, tmp_path):
        from src.core.exporter import export_with_template
        from src.core.matcher import MasterEntry, MasterIndex, match_row
        from src.core.normalize import norm_key
        from src.core.parser import parse_row
        _good, bad = _make(tmp_path, [], header=("Dòng", "Hoạt chất (file)", "Kết quả"))
        res = [match_row(parse_row(0, 2, "Paracetamol", "500mg"), MasterIndex([]), 0.97, 0.8)]
        out = tmp_path / "out.xlsx"
        export_with_template(res, bad, out)
        assert out.exists()


class TestKhongCheLoiThat:
    def test_file_tot_khong_tao_ban_sao(self, tmp_path):
        good, _bad = _make(tmp_path, ROWS)
        wb = openpyxl.Workbook(); wb.active.append(["x"]); clean = tmp_path / "clean.xlsx"; wb.save(clean)
        assert sanitized_copy(clean) is None

    def test_loi_thuc_su_van_duoc_nem_ra(self, tmp_path):
        good, _bad = _make(tmp_path, ROWS)
        wb = openpyxl.Workbook(); wb.active.append(["a", "b"]); clean = tmp_path / "clean.xlsx"; wb.save(clean)
        with pytest.raises(ValueError):                                   # cột "!!" sai -> lỗi của người dùng
            excel_reader.read_rows(clean, "Sheet", {"ActiveIngredient": "!!"}, 1)

    def test_sheet_khong_ton_tai_van_bao_dung(self, tmp_path):
        _good, bad = _make(tmp_path, ROWS)
        with pytest.raises(RuntimeError, match="Không có sheet"):
            excel_reader.read_rows(bad, "KhongCo", {"ActiveIngredient": "A"}, 2)

    def test_khong_phai_file_excel(self, tmp_path):
        p = tmp_path / "x.xlsx"; p.write_bytes(b"khong phai zip")
        assert sanitized_copy(p) is None
