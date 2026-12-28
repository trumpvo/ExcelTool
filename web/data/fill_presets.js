/* Tab Điền mẫu — bộ trường có sẵn (spec web/SPEC_DIEN_MAU.md §20, task T013).
 * KHÔNG chứa dữ liệu thật: chỉ tên trường, nhãn, mô tả, quy tắc. Giá trị Bên B nằm ở Cấu hình (fill.fieldsets).
 *
 * Bộ trường = { id, name, schema, fields:[Field], profiles:[Profile], rules:[{id, text}] }  (spec §3)
 *   Field.source: pdf | user | derived | excel | saved.  Cùng tên trường ở nhiều hồ sơ PDF = cùng giá trị -> kiểm chéo.
 *   Profile: { id, label, pages, region:{y0,y1,x0,x1}, keys:{field: khoá ngắn gửi AI}, required:[field],
 *              hand:[field hay viết tay], filename_hint }
 */
(function (TX) {
  "use strict";

  const f = (name, label, type, source, extra = {}) => Object.assign({ name, label, type, source, required: true }, extra);
  const opt = { required: false };

  const FIELDS = [
    // ---- đọc từ PDF (§20.2)
    f("qd_so", "Số quyết định phê duyệt", "text", "pdf", { description: "Số của QĐ phê duyệt kết quả lựa chọn nhà thầu, thường viết tay" }),
    f("qd_ky_hieu", "Ký hiệu quyết định", "text", "pdf", { description: "Phần sau số, ví dụ QĐ-TTMS" }),
    f("qd_ngay", "Ngày quyết định phê duyệt", "date", "pdf", { description: "Ngày ký QĐ, thường viết tay" }),
    f("goi_thau_so", "Số gói thầu", "number", "pdf", { description: "Gói thầu số mấy (vd 1)" }),
    f("ma_hieu", "Mã hiệu gói thầu", "text", "pdf", { description: "Dạng ABC.25.01", pattern: "^[A-Z]{3}\\.\\d{2}\\.\\d{2}$" }),
    f("tct_so", "Số thư chấp thuận", "text", "pdf", { description: "Số thư chấp thuận HSĐX và trao thỏa thuận khung, thường viết tay" }),
    f("tct_ky_hieu", "Ký hiệu thư chấp thuận", "text", "pdf", { description: "Phần sau số, ví dụ TTMS-NVD" }),
    f("tct_ngay", "Ngày thư chấp thuận", "date", "pdf", { description: "Thường viết tay" }),
    f("nha_thau_ten", "Tên nhà thầu (trên thư chấp thuận)", "text", "pdf",
      { description: "Dòng 'Kính gửi'. Chỉ để kiểm chéo với Bên B trong cấu hình, không điền", fill: false }),
    f("qd_dc_so", "Số QĐ điều chỉnh", "text", "pdf", Object.assign({ description: "QĐ điều chỉnh được căn cứ (nếu có)", fill: false }, opt)),
    f("qd_dc_ngay", "Ngày QĐ điều chỉnh", "date", "pdf", Object.assign({ fill: false }, opt)),
    // TTK không bắt buộc (không phải hồ sơ nào cũng có file / có số TTK — chốt 2026-12-14)
    f("ttk_so", "Số thỏa thuận khung", "text", "pdf", opt),
    f("ttk_ngay", "Ngày ký thỏa thuận khung", "date", "pdf", Object.assign({ description: "Ngày thường viết tay" }, opt)),

    // ---- config cố định Bên B (§20.3)
    f("ben_b_ten", "Tên nhà thầu (Bên B)", "text", "saved"),
    f("ben_b_dia_chi", "Địa chỉ Bên B", "text", "saved"),
    f("ben_b_dien_thoai", "Điện thoại Bên B", "phone", "saved"),
    f("ben_b_fax", "Fax Bên B", "text", "saved", opt),
    f("ben_b_email", "E-mail Bên B", "email", "saved", opt),
    f("ben_b_tai_khoan", "Tài khoản Bên B (số TK + ngân hàng + chi nhánh)", "text", "saved"),
    f("ben_b_mst", "Mã số thuế Bên B", "mst", "saved"),
    f("ben_b_dai_dien", "Người đại diện Bên B (họ tên, không kèm Ông/Bà)", "text", "saved"),
    f("ben_b_chuc_vu", "Chức vụ người đại diện Bên B", "text", "saved"),
    // giấy ủy quyền ký HĐ: thiết lập ở Cấu hình (chốt 2026-12-14), tuỳ chọn
    f("uq_so", "Số giấy ủy quyền ký hợp đồng", "text", "saved", opt),
    f("uq_ngay", "Ngày giấy ủy quyền", "date", "saved", opt),

    // ---- user nhập (§20.4)
    f("hd_so", "Số hợp đồng đầy đủ", "text", "user", { description: "Nhập cả số, ví dụ 05/ABC 2026 – QĐ 99" }),
    f("hd_ngay_ky", "Ngày ký hợp đồng", "date", "user"),
    f("hd_hieu_luc", "Ngày hợp đồng có hiệu lực", "date", "user", { suggest: "hd_ngay_ky" }),
    f("thoi_han_thanh_toan", "Thời hạn thanh toán", "text", "user", { description: "Ví dụ 90 ngày. Điền ở Điều 5 mục 3 và ĐKC 15.1" }),
    f("thoi_gian_thang", "Thời gian thực hiện hợp đồng (tháng)", "number", "user", { description: "Thư chấp thuận ghi tối đa 36 tháng" }),

    // ---- suy ra (§20.5)
    f("hd_tu_ngay", "Hợp đồng từ ngày", "date", "derived", { derive: "concat(hd_ngay_ky)" }),
    f("hd_den_ngay", "Hợp đồng đến ngày", "date", "derived", { derive: "end_date(hd_ngay_ky, thoi_gian_thang)" }),
    f("gia_hd", "Giá hợp đồng (VNĐ) — dùng part 'words' cho bằng chữ", "money", "derived", { derive: "sum(ds_thuoc.thanh_tien)" }),

    // ---- danh sách từ Excel (§20.8) — 4 cột TODO chưa có nguồn: để trống, tô đỏ
    f("ds_thuoc", "Danh sách thuốc (Phụ lục bảng giá)", "list", "excel", {
      columns: [
        f("ten_thuoc", "Tên thuốc", "text", "excel", { hints: ["Tên thuốc, sinh phẩm", "Tên thuốc"] }),
        f("hoat_chat", "Tên hoạt chất", "text", "excel", { hints: ["Tên hoạt chất, thành phần", "Hoạt chất"] }),
        f("nong_do", "Nồng độ - hàm lượng", "text", "excel", { hints: ["Nồng độ/Hàm lượng", "Hàm lượng"] }),
        f("quy_cach", "Quy cách đóng gói", "text", "excel", { required: false, todo: true }),
        f("dang_bao_che", "Dạng bào chế", "text", "excel", { hints: ["Dạng bào chế"] }),
        f("duong_dung", "Đường dùng", "text", "excel", { hints: ["Đường dùng"] }),
        f("qc_bc_dd", "Quy cách, dạng bào chế, đường dùng", "text", "derived",
          { derive: 'join(", ", quy_cach, dang_bao_che, duong_dung)', hints: ["Quy cách đóng gói, Dạng bào chế, Đường dùng"] }),
        f("han_dung", "Hạn dùng (tuổi thọ)", "text", "excel", { required: false, todo: true }),
        f("gdklh", "GĐKLH hoặc GPNK", "text", "excel", { required: false, todo: true }),
        f("co_so_sx", "Cơ sở sản xuất - Nước sản xuất", "text", "excel", { required: false, todo: true }),
        f("dvt", "Đơn vị tính", "text", "excel", { hints: ["Đơn vị tính", "ĐVT"] }),
        f("so_luong", "Số lượng", "number", "excel", { hints: ["Tổng số lượng"] }),
        f("don_gia", "Đơn giá (có VAT)", "money", "excel", { hints: ["Đơn giá (VND)", "Đơn giá"] }),
        f("thanh_tien", "Thành tiền (có VAT)", "money", "excel", { hints: ["Thành tiền (VND)", "Thành tiền"], product_of: ["so_luong", "don_gia"] }),
        f("co_so_y_te", "Tên cơ sở y tế", "text", "excel", { hints: ["Đơn vị dự trù sau rà soát › Tên cơ sở y tế", "Tên cơ sở y tế"], fill: false }),
        f("ma_kcb", "Mã KCB", "text", "excel", { hints: ["Đơn vị dự trù sau rà soát › Mã KCB", "Mã KCB"], required: false, fill: false }),
      ],
      // không lọc mặc định (bỏ trường nhập tay ma_kcb, 2026-12-14): lọc theo Mã KCB thêm ở khung Excel bước 2 — được nhớ lại
      excel: { filters: [] },
    }),
  ];

  const PROFILES = [
    { id: "qd_phe_duyet", label: "Quyết định phê duyệt kết quả LCNT", pages: [1],
      region: { y0: 0.02, y1: 0.31, x0: 0.08, x1: 0.93 },
      keys: { qd_so: "so", qd_ky_hieu: "kh", qd_ngay: "ngay", goi_thau_so: "goi", ma_hieu: "mh" },
      required: ["qd_so", "qd_ngay", "goi_thau_so", "ma_hieu"], hand: ["qd_so", "qd_ngay"],
      filename_hint: "QĐ[ _.-]*(?<qd_so>\\d+)", name_hints: ["qd", "quyet dinh", "phe duyet"] },
    { id: "thu_chap_thuan", label: "Thư chấp thuận HSĐX và trao thỏa thuận khung", pages: [1],
      region: { y0: 0.02, y1: 0.405, x0: 0.08, x1: 0.93 },
      keys: { tct_so: "so", tct_ky_hieu: "kh", tct_ngay: "ngay", nha_thau_ten: "nt", qd_so: "qd", qd_ngay: "qdn",
        qd_dc_so: "dc", qd_dc_ngay: "dcn", goi_thau_so: "goi", ma_hieu: "mh" },
      required: ["tct_so", "tct_ngay", "qd_so", "qd_ngay", "goi_thau_so", "ma_hieu"], hand: ["tct_so", "tct_ngay"],
      filename_hint: "CV[ _.-]*(?<tct_so>\\d+)", name_hints: ["chap thuan", "cv"] },
    { id: "thoa_thuan_khung", label: "Thỏa thuận khung", pages: [1],
      region: { y0: 0.02, y1: 0.32, x0: 0.08, x1: 0.93 },
      keys: { ttk_so: "so", ttk_ngay: "ngay", goi_thau_so: "goi", ma_hieu: "mh", tct_so: "tct" },
      required: [], hand: ["ttk_ngay"],                                   // file TTK có thể thiếu thông tin: đọc được gì dùng nấy
      name_hints: ["ttk", "thoa thuan khung"] },
  ];

  // Rule tìm chỗ điền gửi AI (§6.3 R1–R7, §20.7 R8–R11). User sửa được ở Cấu hình.
  const RULES = [
    { id: "R1", text: "Chữ trong ngoặc tròn/vuông mang ý hướng dẫn điền là chỗ cần điền." },
    { id: "R2", text: "Chữ tô vàng là chỗ cần thay." },
    { id: "R3", text: "Chuỗi dấu chấm / gạch dưới sau một nhãn là chỗ cần điền." },
    { id: "R4", text: "Mục BÊN A (bên mua) giữ nguyên, không điền; trường Bên B chỉ điền vào mục BÊN B." },
    { id: "R5", text: "Không đụng vào chú thích (1), (2) và mục lục." },
    { id: "R6", text: "Giá trị CŨ đã điền sẵn trong mẫu (số/ngày quyết định, mã hiệu, số hợp đồng, ngày hiệu lực…) mà ứng với một trường cũng là chỗ cần thay." },
    { id: "R7", text: "Nhãn kết thúc bằng ':' mà sau đó trống là chỗ cần điền (chèn sau nhãn); chữ hướng dẫn trong [...] thì xoá." },
    { id: "R8", text: "Không dựa hoàn toàn vào tô màu — mẫu chỉ tô một phần; tô màu chỉ tăng độ tin cậy." },
    { id: "R9", text: "Số/ngày/mã của văn bản căn cứ (QĐ, thư chấp thuận, TTK) trong đoạn 'Căn cứ …' là giá trị cũ cần thay theo hồ sơ tương ứng." },
    { id: "R10", text: "Cùng một thông tin xuất hiện nhiều nơi (tên nhà thầu, giá HĐ, thời hạn thanh toán, số/ngày HĐ) → mọi nơi cùng một trường." },
    { id: "R11", text: "Khi chữ 'Công ty' đã có sẵn trước chỗ trống, chỉ điền phần còn lại của tên." },
  ];

  TX.fill_presets = {
    fieldsets: [{
      id: "hd_thuoc_ttms",
      name: "Hợp đồng cung cấp thuốc (TTMS, đàm phán giá)",
      schema: 1,
      fields: FIELDS,
      profiles: PROFILES,
      rules: RULES,
      // checklist (spec §9): C4 thứ tự ngày; same_package: trường số gói + mã hiệu
      checks: { date_order: ["qd_ngay", "tct_ngay", "ttk_ngay", "hd_ngay_ky", "hd_hieu_luc"],
                package: { no: "goi_thau_so", code: "ma_hieu" } },
    }],
  };
})(globalThis.TX);
