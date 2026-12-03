"""Tạo PDF thử cho tab PDF: Unicode, mã TCVN3 (giả lập font .VnTime), và ảnh scan.

Chạy: QT_QPA_PLATFORM=offscreen .venv/bin/python web/tools/make_test_pdfs.py web/tests/fixtures
"""
import sys
from pathlib import Path
from PySide6.QtCore import QMarginsF, QRectF, Qt
from PySide6.QtGui import QFont, QGuiApplication, QImage, QPageLayout, QPageSize, QPainter, QPdfWriter, QColor

out = Path(sys.argv[1]); app = QGuiApplication([])
U2T = {"à":"µ","á":"¸","ả":"¶","ã":"·","ạ":"¹","ă":"¨","ằ":"»","ắ":"¾","ẳ":"¼","ẵ":"½","ặ":"Æ","â":"©","ầ":"Ç","ấ":"Ê","ẩ":"È",
       "ẫ":"É","ậ":"Ë","đ":"®","è":"Ì","é":"Ð","ẻ":"Î","ẽ":"Ï","ẹ":"Ñ","ê":"ª","ề":"Ò","ế":"Õ","ể":"Ó","ễ":"Ô","ệ":"Ö","ì":"×",
       "í":"Ý","ỉ":"Ø","ĩ":"Ü","ị":"Þ","ò":"ß","ó":"ã","ỏ":"á","õ":"â","ọ":"ä","ô":"«","ồ":"å","ố":"è","ổ":"æ","ỗ":"ç","ộ":"é",
       "ơ":"¬","ờ":"ê","ớ":"í","ở":"ë","ỡ":"ì","ợ":"î","ù":"ï","ú":"ó","ủ":"ñ","ũ":"ò","ụ":"ô","ư":"­","ừ":"õ","ứ":"ø","ử":"ö",
       "ữ":"÷","ự":"ù","ỳ":"ú","ý":"ý","ỷ":"û","ỹ":"ü","ỵ":"þ"}
def tcvn3(s): return "".join(U2T.get(ch, ch) for ch in s.lower()) if any(ch in U2T for ch in s.lower()) else s

PAGES = [
    ["HỒ SƠ MỜI THẦU — Gói thầu thuốc generic", "Chương I. Chỉ dẫn nhà thầu", "Mục 1. Phạm vi gói thầu: cung cấp thuốc cho bệnh viện."],
    ["Bảng phạm vi cung cấp", "STT 1: Amlodipin 5mg, viên nén, hộp 30 viên", "STT 2: Meloxicam 7,5mg, viên nén", "Ghi chú: hàm lượng ghi theo dạng muối."],
    ["Yêu cầu kỹ thuật", "Nồng độ, hàm lượng phải đúng như danh mục.", "Thuốc Amlodipin phải có giấy phép lưu hành còn hiệu lực."],
    ["Tiêu chuẩn đánh giá", "Đánh giá theo phương pháp giá thấp nhất.", "Không chấp nhận hàm lượng khác danh mục."],
    ["Điều kiện hợp đồng", "Thời hạn giao hàng: 30 ngày.", "Ưu tiên thuốc sản xuất trong nước.",
     "Thời gian 2020-2021 - giai đoạn 1."],
    ["Phụ lục", "Rivaroxaban 15mg — Xarelto hoặc tương đương", "Hàm lượng Rivaroxaban: 15mg; 20mg."],
]

def write(path, transform, as_image=False):
    w = QPdfWriter(str(path)); w.setPageSize(QPageSize(QPageSize.A4)); w.setResolution(150)
    w.setPageLayout(QPageLayout(QPageSize(QPageSize.A4), QPageLayout.Portrait, QMarginsF(15, 15, 15, 15), QPageLayout.Millimeter))
    p = QPainter(w); font = QFont("Arial"); font.setPixelSize(28)
    for i, lines in enumerate(PAGES):
        if i: w.newPage()
        if as_image:
            img = QImage(1100, 1500, QImage.Format_RGB32); img.fill(QColor("white"))
            q = QPainter(img); q.setFont(font); q.setPen(QColor("black"))
            for j, t in enumerate(lines): q.drawText(40, 80 + j * 60, t)
            q.drawText(40, 1450, f"Trang {i + 1}"); q.end()
            p.drawImage(QRectF(0, 0, 1100, 1500), img)
        else:
            p.setFont(font)
            for j, t in enumerate(lines): p.drawText(40, 80 + j * 60, transform(t))
            p.drawText(40, 1450, transform(f"Trang {i + 1}"))
    p.end()
    print(path.name, path.stat().st_size, "bytes")

def write_tcvn3_raw(path):
    """PDF viết tay: font Helvetica WinAnsiEncoding, chữ là BYTE TCVN3 (0xAD = ư, 0xB5 = à…) — giống hồ sơ cũ
    dùng font .VnTime. Không dùng Qt cho file này: Qt không vẽ ký tự U+00AD (mã của chữ "ư")."""
    def enc(t):
        return "".join(U2T.get(ch, ch) for ch in t.lower()).encode("latin-1", "replace")
    def esc(b):
        return b.replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)")
    objs = {1: b"<< /Type /Catalog /Pages 2 0 R >>",
            3: b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"}
    kids, n = [], 4
    for i, lines in enumerate(PAGES):
        body = b"BT /F1 13 Tf 50 780 Td " + b" ".join(b"(" + esc(enc(t)) + b") Tj 0 -22 Td" for t in lines)
        body += b" ET BT /F1 11 Tf 50 40 Td (" + enc(f"Trang {i + 1}") + b") Tj ET"
        objs[n] = b"<< /Length %d >>stream\n" % len(body) + body + b"\nendstream"
        objs[n + 1] = (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
                       b"/Resources << /Font << /F1 3 0 R >> >> /Contents %d 0 R >>" % n)
        kids.append(n + 1)
        n += 2
    objs[2] = b"<< /Type /Pages /Kids [" + b" ".join(b"%d 0 R" % k for k in kids) + b"] /Count %d >>" % len(kids)
    data, offs = bytearray(b"%PDF-1.4\n"), {}
    for k in sorted(objs):
        offs[k] = len(data)
        data += b"%d 0 obj\n" % k + objs[k] + b"\nendobj\n"
    x, size = len(data), max(objs) + 1
    data += b"xref\n0 %d\n0000000000 65535 f \n" % size + b"".join(b"%010d 00000 n \n" % offs[k] for k in range(1, size))
    data += b"trailer << /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (size, x)
    path.write_bytes(bytes(data))
    print(path.name, len(data), "bytes")


write(out / "unicode.pdf", lambda t: t)
write_tcvn3_raw(out / "tcvn3.pdf")
write(out / "scan.pdf", lambda t: t, as_image=True)
