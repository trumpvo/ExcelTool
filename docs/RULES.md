# Quy tắc đối chiếu — rút từ data thật

> Nguồn: `HSMT.xlsx` sheet `BẢNG PHẠM VI CUNG CẤP, TIẾN ĐỘ ` (163 dòng, cột D/E)
> đối chiếu với `products.xlsx` sheet `Products` (748 dòng, cột K/L).
> Mọi con số dưới đây **đo trên data thật**, không ước lượng.

## 1. Hai nguồn có quy ước KHÁC NHAU

| | HSMT (input) | Master (products) |
|---|---|---|
| Tên hoạt chất | INN tiếng Việt, ngắn (tb 16 ký tự) | kèm dạng muối, dài |
| `(dưới dạng ...)` | **0%** | **23.5%** |
| `tương đương/ứng` | **0%** | 6.6% |
| Dấu tách thành phần | `+` (20.9%) | `;` (9.6%) |
| `/` trong cột hàm lượng | 30.1% — **gần như luôn là NỒNG ĐỘ** | 26.5% — **thường là DẤU TÁCH** |
| Thập phân `,` / `.` | 22.1% / 0.6% | 20.9% / 2.1% |

→ **Không thể dùng một bộ luật tách chuỗi chung cho cả hai.** `/` là điểm
khác biệt nguy hiểm nhất: `500mg/5ml` (HSMT) là nồng độ, `5mg/10mg` (master)
là hai thành phần.

## 2. Luật đã định nghĩa

### R1 — Phân biệt nồng độ với dấu tách
```
<số><đơn vị> / <số><đơn vị khác family>   -> NỒNG ĐỘ (tử/mẫu)
<số><đơn vị> / <số><đơn vị cùng family>   -> DẤU TÁCH (2 thành phần)
<số><đơn vị> / <từ đóng gói>              -> NỒNG ĐỘ, mẫu là quy cách
```
Ngoại lệ: mẫu số có từ đóng gói (`gói`, `lọ`, …) thì vẫn là nồng độ kể cả
cùng family — `12,380g/gói 20g`.
Mẫu số là đơn vị trần (`50mg/ml`) → mẫu = 1 đơn vị.
`x` và `×` tương đương `/` khi đứng trước quy cách: `0,064% x 30g`.

### R2 — Quy cách đóng gói ở cuối cột hàm lượng
Khi số cụm `<số+đơn vị>` **nhiều hơn** số hoạt chất và cụm cuối **không có
tên chất đi kèm** → cụm cuối là quy cách, không phải thành phần.
```
Glucose | 10%; 500ml          -> 1 thành phần 10%, chai 500ml
Hydrocortison | 2,5%, 15g     -> 1 thành phần 2,5%, tuýp 15g
Magnesi + Nhôm | 390mg; 336,6mg - 10ml  -> 2 thành phần, gói 10ml
```
Dấu `-` / `–` đứng trước quy cách được coi như dấu phân cách.

### R3 — Nhóm thành phần trong ngoặc
`( 5mg + 1mg)/1ml x 6ml` → lấy phần trong ngoặc làm danh sách thành phần,
phần sau là nồng độ + quy cách.

### R4 — Biến thể Latin hoá VN ↔ INN quốc tế
Bốn phép biến đổi: bỏ `-e` cuối, gộp phụ âm đôi, `ph→f`, `y→i`.
```
Amlodipin == Amlodipine    Amoxicilin == Amoxicillin
Ceftriaxon == Ceftriaxone  Cefalexin  == Cephalexin
```

**Bằng chứng an toàn:** kiểm trên **397 tên hoạt chất distinct** trong master
→ **0 trường hợp gộp nhầm hai thuốc khác nhau**. 17 "va chạm" tìm thấy đều là
*cùng một thuốc được chính master ghi hai kiểu* (`amlodipin` và `amlodipine`
cùng tồn tại trong master).

Luật này **KHÔNG** gộp: `Paracetamol`/`Acetaminophen`, `Vitamin C`/`Acid ascorbic`,
`Cefixim`/`Cefuroxim`, `Nifedipin`/`Nimodipin`.

### R5 — Dạng muối
Một bên ghi tên gốc, bên kia ghi kèm muối → coi là **cùng tên**, nhưng điểm
thấp hơn → rơi vào **CẦN DUYỆT**, không tự động khớp.
```
Salbutamol sulfat (HSMT)  ~  Salbutamol (dưới dạng salbutamol sulfat) (master)
Metformin (HSMT)          ~  Metformin hydrochloride (master)
```

### R6 — Thang điểm tên
| Mức | Điểm | Kết quả ở ngưỡng mặc định |
|---|---|---|
| Giống nguyên văn | 1.00 | MATCH |
| Giống sau chuẩn hoá | 1.00 | MATCH |
| Khớp qua `AliasMap` (người duyệt) | 1.00 | MATCH |
| **Latin hoá VN (R4)** | 0.92 | **CẦN DUYỆT** |
| **Bỏ dạng muối (R5)** | 0.85 | **CẦN DUYỆT** |

### R7 — Cổng hàm lượng (không nới)
Hàm lượng lệch → điểm luôn < 0.5 → không bao giờ lên tới vùng duyệt.
Không có tolerance nghiệp vụ. Quy đổi đơn vị trong cùng family
(`0,05mg` == `50mcg`), khác family không bao giờ bằng.

### R8 — Mẫu số nồng độ
Cùng hàm lượng nhưng **mẫu số khác** → hạ điểm xuống vùng duyệt.
`5mg/5ml` vs `5mg/2,5ml`: cùng 5mg nhưng nồng độ gấp đôi — người phải quyết.

### R9 — Blocking phải dùng khoá LỎNG
Lấy ứng viên bằng cả 3 khoá (chặt / Latin hoá / bỏ muối). Dùng khoá chặt thì
`Amlodipin` **không bao giờ** lấy được ứng viên `Amlodipine` để chấm điểm.

## 3. Kết quả đo được

| Chỉ số | Trước | Sau |
|---|---|---|
| Parse đủ tên + hàm lượng | 61.3% | **99.4%** |
| MATCH tự động (ngưỡng 0.97) | 9 | **11** |
| CẦN DUYỆT | 0 | **17** |
| MATCH ở ngưỡng 0.90 | 9 | **28** |

Phân rã 163 dòng:
```
MATCH + CẦN DUYỆT                                28  (17.2%)
Tên KHÔNG có trong master  -> câu trả lời ĐÚNG  115  (70.6%)
Tên khớp, hàm lượng khác   -> câu trả lời ĐÚNG   ~10 ( 6.1%)
Parse chưa được                                    1  ( 0.6%)
```

**Phần lớn NO_MATCH là kết quả đúng**, không phải lỗi: HSMT là danh mục mời
thầu của bệnh viện (163 mặt hàng), master là danh mục của một nhà cung cấp
(748 sản phẩm). Không trùng hết là chuyện bình thường — và việc tìm ra phần
trùng chính là mục đích của tool.

## 4. ⚠️ Còn phải hỏi trình dược viên

| # | Câu hỏi | Ảnh hưởng |
|---|---|---|
| **1** | `Salbutamol sulfat 5mg` (HSMT) và `Salbutamol 5mg` (master) — 5mg là của muối hay của base? Có được coi là khớp? | 17 dòng đang ở CẦN DUYỆT |
| **2** | `5mg/5ml` vs `5mg/2,5ml` — khác quy cách, có tính là cùng sản phẩm? | R8 |
| **3** | Latin hoá VN (R4) có được **tự động khớp** không, hay luôn phải người duyệt? | quyết MATCH 11 hay 28 |
| **4** | `Dạng bào chế` (cột G) và `Đường dùng` (cột F) có phải yếu tố phân biệt bắt buộc? Hiện **chưa dùng** | có thể làm chặt thêm |
| **5** | `Nhóm thuốc` (cột K: Nhóm 1–4) có ràng buộc gì khi đối chiếu? | chưa dùng |

## 5. Còn tồn

- `2 tỷ bào tử/g` (r28) — đơn vị sinh học `bào tử`, chưa hỗ trợ. 1 dòng.
- Master có **trùng lặp nội tại**: `amlodipin` và `amlodipine` là hai dòng khác
  nhau. Nên chuẩn hoá master lúc nạp.
- Ngưỡng 0.97/0.90 **chưa hiệu chuẩn** bằng tập gán nhãn tay.

## 6. Bổ sung — xử lý cột Strength của master (lần duyệt 1)

### R11 — Quy cách đóng gói: TÁCH khỏi hàm lượng, dùng làm ưu tiên 2
`... x 100ml`, `..., 50ml`, `... - 10ml`, `10% 250ml` là quy cách đóng gói của cả sản phẩm,
**không phải hàm lượng**. Parser tách nó ra thành `pack` riêng (không vứt đi):
```
652mg/ml (320mg I/ml) x 100ml   ->  hàm lượng 652mg/ml  (+ mốc 320mg/ml)   pack = 100ml
623,4mg/ml (tương ứng 300mg Iod), 50ml  ->  623,4mg/ml (+ mốc 300mg/ml)    pack = 50ml
```
Trước đây `, 50ml` bị đọc nhầm thành mẫu số: `623,4mg/50ml`.
Chỉ `ml / l / g / kg` (hoặc từ đóng gói) mới là quy cách. **`mg`, `mcg`, `IU`, `%` luôn là hàm lượng**.
Dòng có tách quy cách được ghi vết bằng cảnh báo `PACK_SIZE_EXTRACTED` (không bắt duyệt).

### R12 — Ngoặc chứa số lượng, đứng sau hàm lượng chính = mốc quy đổi
`652mg/ml (320mg I/ml)` → hàm lượng chính 652mg/ml, mốc quy đổi 320mg/ml.
`10mg/ml (1% w/v)` → hàm lượng chính 10mg/ml, mốc quy đổi 1%.
- Mốc quy đổi **mang theo mẫu số** (`320mg` **trên 1ml**), không chỉ con số.
- `(dưới dạng ...)` là dạng muối, không phải mốc quy đổi.
- Nội dung trong ngoặc, và vế sau `tương đương`, **không tham gia việc tách theo `/`**.
  Trước đây `652mg/ml (320mg I/ml)` bị chẻ thành 2 hàm lượng → `COUNT_MISMATCH`.

### R10 áp dụng cả cho mốc quy đổi
Mốc quy đổi đi qua đúng luật hai trục như hàm lượng chính: mốc `320mg/ml` (nồng độ)
**không** khớp với tổng `320mg`, nhưng khớp với `640mg/2ml`.

### Lỗi đã sửa cùng đợt
- `normalize_master` coi mọi dòng `ReviewStatus='OK'` là "người đã duyệt" và đóng băng
  kết quả cũ. Thực tế `OK` là máy tự gán. Giờ chỉ giữ dòng có `ReviewedAt`.
- Tên hoạt chất bị dính dấu `/` thừa (`Pembrolizumab /`, `Palivizumab /`, ...) → 8 dòng.
- `MasterEquivalent` thêm cột `PerAmount`, `PerUnit`, `RatioBase`
  (bảng dẫn xuất — `db.init_schema` tự drop và tạo lại khi thấy cấu trúc cũ).

## 7. THỨ TỰ ƯU TIÊN khi đối chiếu hàm lượng (người dùng chốt)

| Mức | Tiêu chí | Vai trò |
|---|---|---|
| **Tiên quyết** | hàm lượng chính (`623,4mg/ml`) | phải khớp — lệch là **loại** |
| **Ưu tiên 1** | mốc quy đổi (`tương ứng với 300mg Iod`) | chỉ **xếp hạng** các ứng viên đã qua tiên quyết |
| **Ưu tiên 2** | quy cách đóng gói (`, 50ml`) | chỉ **xếp hạng**, sau ưu tiên 1 |

Thứ tự sắp xếp ứng viên: `(điểm, eq_rank, pack_rank)`, mỗi rank là 2 = khớp · 1 = trung tính
(một bên không khai) · 0 = xung đột. Ưu tiên 1 và 2 **không bao giờ loại ai**, nhưng nếu ứng
viên tốt nhất vẫn khác input thì kết quả có cảnh báo.
```
input  623,4mg/ml, 100ml
  Ultravist 300  100ml   ✓ tiên quyết ✓ quy cách   -> xếp đầu
  Ultravist 300   50ml   ✓ tiên quyết ✗ quy cách   -> hạ hạng, KHÔNG loại
  Ultravist 370  100ml   ✗ tiên quyết              -> loại
```
**Khớp CHỈ qua mốc quy đổi** (hàm lượng chính lệch, vd input `300mg/ml` ↔ master
`623,4mg/ml (tương ứng 300mg Iod)`) **không bao giờ tự MATCH** → luôn CẦN DUYỆT,
kể cả khi hạ ngưỡng MATCH. Mốc quy đổi không ghi mẫu số thì thừa hưởng mẫu số của hàm lượng chính.

## 8. `%` ≡ mg/ml (người dùng chốt: chấp nhận cả hai cách viết)
`1%` ≡ `10mg/ml`, `10%` ≡ `100mg/ml` (quy ước w/v: 1% = 1g/100ml). Áp dụng cho cả hàm lượng
chính lẫn mốc quy đổi: `1% (10mg/ml)`, `10mg/ml (1% w/v)`, `10% 250ml` đều khớp cả hai kiểu input.
`%` là một nồng độ hoàn chỉnh nên `%` **không** có mẫu số: vế sau `5%/5g`, `5%/250ml` là quy cách.
Vẫn tuân R10: `1%` **không** khớp với hàm lượng tổng `10mg`.
> Chưa làm `%` w/w ↔ `mg/g` (vd `2,5g/100g ... 2,5% (w/w)`) vì chưa được chốt.

## 9. Khối lượng muối KHÔNG phải hàm lượng
Số trong `(dưới dạng ...)` là khối lượng của dạng muối, **không đếm vào hàm lượng**:
```
Ceftriaxon (dưới dạng 2386mg Ceftriaxon natri) | 2000mg  -> hàm lượng 2000mg, muối 2386mg
```
**Muối phức hợp** của nhóm `A và B (dưới dạng muối phức hợp A B natri)`: tách thành 2 hoạt chất,
hàm lượng theo thứ tự, muối dùng chung cho cả nhóm:
```
Sacubitril và Valsartan (dưới dạng muối phức hợp sacubitril valsartan natri)
48,6mg và 51,4mg (dưới dạng muối phức hợp ... natri 113,103mg)
   -> Sacubitril 48,6mg · Valsartan 51,4mg · muối "muối phức hợp sacubitril valsartan natri" (113,103mg)
```
Tách dấu `,` ở **ngoài ngoặc** cả ở cột tên: `Amlodipine (dưới dạng ...), Valsartan` → 2 hoạt chất.

## 10. Rule ĐẶC THÙ — chỉ so tên hoạt chất (`special_rules.json`, rule `SPECIAL_ANY_ONE`)
**MỘT loại rule duy nhất, không phân loại chức năng:**
> input chỉ cần trùng **1** hoạt chất trong danh sách của sản phẩm → **vào CẦN DUYỆT để người dùng xác nhận** (không tự MATCH),
> không kiểm tra hàm lượng, kèm cảnh báo `chỉ khớp 1/n hoạt chất (X), BỎ QUA hàm lượng — user cần XÁC NHẬN`.
> (Người dùng chốt: *match và bố trí cho user confirm lại*.) Xem mục 28.

Danh sách hoạt chất tự tách từ chuỗi `ActiveIngredient` (cột K) theo dấu phẩy. Master lưu **đúng 1 dòng**
cho mỗi ProductCode thuộc rule. Số lượng ở cột hàm lượng (`7g`, `200ml`, `30 viên`) là quy cách/số viên:
không đối chiếu, chỉ dùng xếp hạng ưu tiên 2.

Thêm sản phẩm mới = thêm nguyên chuỗi K vào `active_ingredients` rồi chạy lại `scripts/normalize_master.py`.

| Sản phẩm (ProductCode) | Số hoạt chất |
|---|---|
| Heliocare 360 (21240800) | 7 |
| Dermatix Ultra Gel 7G / 15G / Kids 5G (21259909, 21259910, 21265244, 21265245, 21278286) | 3 |
| Novophane Energizing Shampoo (21264543) | 8 |
| Novophane K Anti-Dandruff Shampoo (21266119) | 4 |
| Neoretin D.C K-Eye Contour (21269121) | 7 |
| Canesbalance Gel (21273368) | 7 |
| Heliocare 360 Pigment (21234215) | 5 |
| Glonacin 1.5 / 3.0 M.I.U — Spiramycin (21246005, 21246006) | 1 |
| Babyhaler — Buồng hỗ trợ hít thuốc (21221240) | 1 |
| Nourkrin Hair Growth+ — `Marilex®-P, 90µg D-Biotin` (21257081) | 2 |
| Varilrix — virus thủy đậu (21221248) | 1 (tên bỏ phần `≥ 10^3,3 PFU`) |

Rule khớp theo **nguyên chuỗi K**, nên một K ngắn như `Spiramycin` áp cho **mọi** sản phẩm có đúng K đó
(hiện: 2 dòng Glonacin). Một input nhiều hoạt chất chứa `Spiramycin` (vd `Spiramycin + Metronidazol`) cũng sẽ có
Glonacin trong danh sách ứng viên, dù ứng viên tốt nhất vẫn là sản phẩm tổ hợp đúng.

Hệ quả cần biết: vì mọi hoạt chất trong danh sách đều là điều kiện khớp ngang nhau, nên một hoạt chất
dùng chung (`Citric Acid`, `Vit C`, `Vit E`) sẽ khớp **nhiều** sản phẩm; và hoạt chất chung chung
(`Glycerin`, `Cyclic`, `Purified water`) cũng đủ để khớp. Đó là lý do luôn kèm cảnh báo.

## 11. Lỗi đã sửa cùng đợt
- Luật "bắt duyệt khi nồng độ khai trên 1 đơn vị vì thiếu quy cách" bị **gỡ**: quy cách chỉ là ưu tiên 2.
- `160mg` (hàm lượng thật của Valsartan) bị lấy làm quy cách khi cột tên không tách được hoạt chất.
- Kết quả đo trên master: `COUNT_MISMATCH` 39 → 21 · `COLUMN_CONFLICT` 13 → 2 · hàng đợi duyệt 170 → 125.

## 12. Ngoặc là ghi chú ÍT ưu tiên (người dùng chốt)
Nội dung trong `(...)` **không bao giờ sinh thành phần mới** và **không đếm vào hàm lượng chính**:
- Dấu `;` `+` `và` bên trong ngoặc **không tách**: `Pancreatin (tương đương Amylase + Lipase + Protease)` là MỘT hoạt chất.
  Ngoặc `tương đương <tên>` không có số lượng → **bỏ qua**.
- Ngoặc còn sót ở cột hàm lượng là ghi chú: `300mg ( 18000 đơn vị Ph.Eur + ... )` → hàm lượng `300mg`.
- Ngoặc có số lượng sau hàm lượng chính là **mốc quy đổi** (ưu tiên 1): `10mg (13,9mg)` → mốc 13,9mg gắn
  đúng vào hoạt chất cùng vị trí (`;` tách hoạt chất và hàm lượng theo thứ tự).
- Số trong `(dưới dạng ...)` là khối lượng muối: `284mg (dưới dạng Inclisiran natri 300mg)` → hàm lượng 284mg.

**`/ <thể tích>` đứng SAU ngoặc ghi chú là thông tin bổ trợ**, không phải mẫu số:
`Inclisiran 284mg (dưới dạng ... 300mg)/ 1,5ml` → 284mg (không phải 284mg/1,5ml); `1,5ml` lưu làm quy cách.
Chỉ áp dụng khi đã có hàm lượng chính NGOÀI ngoặc — `(5mg + 1mg)/1ml` (cả nhóm trong ngoặc) không đổi.

## 13. Đơn vị đặc thù `USP unit`
`4200 USP unit` → giữ nguyên hàm lượng `4200 usp`. Chỉ bằng nhau khi **cùng đơn vị**; không quy đổi sang IU/mg.

## 14. Hai cách viết NGANG HÀNG: `4.5% - 45mg ...`
`<số>% - <số>mg ...` → hàm lượng chính `4.5%`, kèm cách viết ngang hàng `45mg`; **phần còn lại bị loại**
(`(H-HA) + 45mg (L-HA)/2ml ...` là thành phần không liên quan). Input `4.5%`, `45mg` hay `45mg/ml` đều **MATCH**
(khác mốc quy đổi thường: khớp qua mốc quy đổi chỉ ra CẦN DUYỆT, khớp qua cách viết ngang hàng thì không).

## 15. Hai cách viết cùng một hàm lượng + quy cách đứng đầu
- `2,5g/100g gel 2,5% (w/w), 30g` → hàm lượng chính **`2,5%`**; nồng độ tổng `2,5g/100g` là cách viết
  **ngang hàng** (kèm mẫu số 100g); quy cách `30g`.
- `5g ; 0,05% (kl/kl)` → quy cách có thể đứng **đầu** (thứ tự ngược): hàm lượng `0,05%`, quy cách `5g`.
- Hạn chế đã biết: input `2,5g/100g` (hai vế cùng loại khối lượng) vẫn bị R1 đọc là hai hàm lượng tách nhau
  (như `5mg/10mg` của master). Input dạng `2,5%` thì khớp bình thường.

## 16. Lỗi nền tảng sửa cùng đợt
- `members_of` cắt nhầm dấu phẩy **thập phân** (`10^3,3`) thành hai hoạt chất, và nay bỏ phần hiệu lực `≥ ... PFU` khỏi tên.
- `_qtys_with_per` cắt mất mẫu số **dạng số** của mốc quy đổi (`(tương đương 40mg/2ml)` mất `/2ml`).
- Kết quả cuối trên master (không tính 16 sản phẩm rule đặc thù): `COUNT_MISMATCH` 39 → **0**,
  `COLUMN_CONFLICT` 13 → **2**, "không xác định được hàm lượng" 80 dòng → **0**, hàng đợi duyệt 170 → **79**.

## 17. Dấu `/` — chỉ cờ "mơ hồ" khi THỰC SỰ không rõ (người dùng chốt)
| Dạng | Xử lý |
|---|---|
| `2mg/ml`, `100mg/g` (số-đơn vị / đơn vị trần) | **nồng độ rõ ràng, giữ nguyên**. Hiển thị `2mg/ml` (không `2mg/1ml`); bên trong vẫn là 2mg trên 1ml để so sánh. |
| `27,5 mcg/ liều xịt`, `50mcg/nhát xịt`, `10mg/gói`, `30mg/ miếng dán` | **bỏ phần `/ liều xịt`...** (từ chỉ liều/đóng gói). Không bỏ khi theo sau có số: `/gói 20g` giữ `20g` làm quy cách. |
| `Perindopril ... /10 mg` (tên `/` số) | `/` nối tên với hàm lượng, không mơ hồ |
| `5mg/xyz` (đơn vị không nhận ra) | vẫn cờ mơ hồ — đây mới là ca thật sự cần người xem |

Tên hoạt chất **không còn dính `/mL`, `/ml`, `/ miếng dán`**: `Acid gadoteric /mL` → `Acid gadoteric`,
`Sugammadex /ml` → `Sugammadex`, `Bevacizumab /ml` → `Bevacizumab`... (7 sản phẩm).

## 18. Đơn vị `mol` — cách viết NGANG HÀNG
`279,3mg/mL tương đương 0,5mmol/ml` → hàm lượng chính `279,3mg/ml`, kèm `0,5mmol/ml` **ngang hàng**:
input viết kiểu nào cũng MATCH (kể cả `500mmol/L`). Khác `Iod 300mg/ml` (mốc phụ — chỉ ra CẦN DUYỆT):
mol là **cùng một chất** viết bằng đơn vị khác. Không quy đổi mol ↔ khối lượng (cần phân tử khối),
chỉ so mol với mol. Mốc ghi ở cả cột K lẫn cột L chỉ giữ một.

## 19. Cờ `750,000` bớt bắn thừa
Số bắt đầu bằng `0,` (`0,015`, `0,035`) không thể là dấu nghìn → không cảnh báo. Vẫn cảnh báo `750,000`, `20,205`, `5,390`.

## 20. Hai cột cùng ghi hàm lượng mà khác nhau: CỘT HÀM LƯỢNG THẮNG (người dùng chốt)
Số bóc từ cột hoạt chất (K) thường là khối lượng **muối** hoặc ghi chú, còn cột hàm lượng (L) là hàm lượng gốc:
```
Eltrombopag olamine 31,9mg (tương đương 25mg Eltrombopag) | 25mg   ->  25mg   (không phải 31,9mg)
Pantoprazole sodium sesquihydrate (...) 22,57mg            | 20mg   ->  20mg   (không phải 22,57mg)
```
- Chỉ ghi đè khi **khác nhau thật** (so sau khi quy đổi đơn vị: `1g` và `1000mg` là như nhau, không ghi đè) và
  ánh xạ theo vị trí được (số hoạt chất = số lượng ở cột L). Mẫu số nồng độ cũng theo cột L.
- Cột L trống thì giữ số của cột K.
- Ghi vết bằng cảnh báo `AMOUNT_FROM_STRENGTH_COLUMN` (không bắt duyệt). Cờ `COLUMN_CONFLICT` không còn được sinh ra.
- Mốc `(tương đương 25mg ...)` trong cột K vẫn giữ làm mốc quy đổi.

## 21. Số có dấu phẩy + đúng 3 chữ số: nghĩa phụ thuộc ĐƠN VỊ
Đã kiểm trên toàn bộ master + HSMT (58 lần xuất hiện):

| Đơn vị | Ví dụ thật | Hiểu là |
|---|---|---|
| `mg`, `g`, `%`, `ml`, `mmol` | `5,390mg` `11,120mg` `113,103mg` `20,205mg` `1,075g` `0,125g` | **số thập phân** |
| `IU` / `UI` | `750,000 IU` `65,000IU` `100,000IU` `1,000,000 IU` | **hàng nghìn** → `750000` |

Trước đây `750,000 iu` bị đọc thành `750 iu` (cả hai phía sai giống nhau nên vẫn khớp, nhưng giá trị lưu sai).
Cờ `AMBIGUOUS_3DIGIT_AFTER_COMMA` chỉ còn khi gặp đơn vị khác.

## 22. Tên có chữ số — chỉ cờ khi là SỐ ĐỨNG RIÊNG
Chữ số dính liền chữ hoặc dấu gạch là một phần của tên hóa học, không cờ:
`17β-Estradiol`, `Isosorbide-5-mononitrate`, `Carbomer 974p`, `Saccharomyces boulardii CNCM I-745`, `Vit B3`.
`Vitamin 500` (số đứng riêng) vẫn cờ vì có thể còn sót hàm lượng.

## 23. Các ca tổ hợp đã xác nhận (người dùng chốt)
- `Polycarbophil 2.00%, Carbomer 974p 4.2%, Mineral Oil 12.90%` → 3 hoạt chất, 3 hàm lượng.
- `17β-Estradiol; 17β-Estradiol + dydrogesteron | 1mg; 1mg + 10mg` (Femoston 1/10) → ca đặc biệt: **3 hoạt chất, 3 hàm lượng**.
- `Cyproterone acetate; Ethinylestradiol | 2mg; 0,035mg` → 2 hoạt chất, 2 hàm lượng theo cột hàm lượng.
- `Ivabradine (dưới dạng ... 5,390mg) 5mg | 5mg` → `5mg` theo cột hàm lượng gốc; `5,390mg` chỉ là khối lượng muối.
- `Spiramycin + Metronidazol | 750,000 iu + 125mg` → `750000 iu`, `125mg`.

**Hàng đợi duyệt của các thành phần ĐÃ bóc tách = 0** (170 → 0 trong ngày). Lưu ý: chưa tính 116 sản phẩm
chưa được bóc tách, xem mục 24.

## 24. Khoảng trống đã đóng gần hết: 116 sản phẩm master từng CHƯA được bóc tách (nay còn 7 — xem mục 27)
Cổng "tier D — mô tả tự do" (`tiering.classify`) đẩy sản phẩm sang chờ AI và **không tạo dòng thành phần nào**.
Hệ quả: chúng **không nằm trong hàng đợi duyệt** (hàng đợi chỉ đếm `MasterIngredient`) và **không bao giờ là ứng viên**
khi đối chiếu — kết quả NO_MATCH im lặng. AI chưa được cấu hình nên chưa có gì xử lý nhóm này.

| Nhóm (đo bằng cách thử bỏ cổng tier D, không đổi code) | Số sản phẩm |
|---|---|
| Bóc sạch ngay bằng luật hiện có (cổng D quá chặt: đếm cả mốc quy đổi vào số cụm, hoặc cột L có `Mỗi ... chứa:` còn cột K sạch) | 76 |
| Bóc sạch sau khi bỏ tiền tố `Mỗi tuýp 5g kem chứa:` ở cột hàm lượng | 3 |
| Vẫn không bóc được: vắc xin, liệt kê mỹ phẩm không hàm lượng, `;` đứng trước `(tương đương ...)` | 37 |

Ví dụ bị bỏ sót: Emla (`Lidocain; Prilocain`), Symbicort (`Budesonid, Formoterol`), Coversyl Plus, Viacoram, Sevorane.
"Bóc sạch" nghĩa là mọi hoạt chất có hàm lượng và không lệch số lượng — chưa phải "đã đúng", vẫn cần duyệt như các dòng khác.

## 25. Cổng tier D: kiểm tra SAU khi bóc, thay vì đoán TRƯỚC (áp dụng đối xứng cho master và input)
Dòng bị heuristic xếp "mô tả tự do" vẫn được thử bóc theo vài biến thể (nguyên trạng; bỏ tiền tố ở cột L; bỏ tiền tố ở
cả K và L), chỉ nhận khi `is_plausible`: mọi hoạt chất có hàm lượng · TÊN trông như tên hoạt chất (3-50 ký tự, không có
`chứa/mỗi/:/≥`) · số hoạt chất khớp một cách đếm hợp lý số hàm lượng. Nhận được thì ghi cảnh báo `FREEFORM_ACCEPTED_BY_VALIDATION`.

Luật chuẩn hoá mô tả dài (`_prepare_descriptive`), mỗi luật có test:
| Luật | Ví dụ |
|---|---|
| Bỏ tiền tố `Mỗi ... chứa:` **ở mọi vị trí** (không chỉ đầu chuỗi), `Viên màu ...:`, `1 lọ ...:` | Cyclo Progynova, Estraceptin, Feiba |
| Thể tích đứng **ngay sau** "mỗi" là **mẫu số nồng độ**; có từ chỉ vật chứa đứng trước (`Mỗi tuýp 5g`) thì là quy cách | `mỗi 5 mL ... chứa 600mg` = 600mg/5mL (Augmentin ES); `Mỗi ml chứa 0,25mmol` (Primovist) |
| Chỉ lấy **câu đầu** (bỏ câu lặp lại "Liều này tương ứng...") · bỏ `, tỷ lệ 14:1` | Trelegy, Augmentin ES |
| `chưa phóng thích` là **từ thật** (liều danh định), không phải gõ nhầm `chứa` | Trelegy |
| Ngoặc **đứng riêng** sau `;` gắn vào hoạt chất liền trước | Coveram: `Perindopril 5mg; (tương đương 3,395mg perindopril)` |
| Hoạt chất **dính liền** không dấu ngăn: tách sau `<số><đv>` khi theo sau là chữ hoa (chỉ mg/g/ml/IU..., **không** `%`, **không** trong ngoặc) | Glotadol Flu |
| `X g/100 g` là **nồng độ** (cách viết phần trăm); `(4%)` đi kèm là cách viết **ngang hàng** | Otipax |
| Cùng một nồng độ viết hai cách (`40mg/ml` ≡ `11,12mg/0,278ml`; `mg` ≡ `mmol`) là **ngang hàng** | Eylea, Primovist |
| `(tên gọi khác: ...)` là ghi chú, không thuộc tên | Primovist |
| `Diosmin 90% 450mg; ... hesperidin 10% 50mg` -> `Diosmin 450mg; Hesperidin 50mg` | Daflon, Henex |
| Đơn vị `U` | Feiba `500 U` |

## 26. Rule đặc thù cho họ D-H và Hồ sơ đại diện cho họ I (người dùng chốt)
- **Họ D (vitamin), E (vắc xin), F (dinh dưỡng), G (mỹ phẩm có thành phần)**: đưa vào `special_rules.json` — input chỉ
  cần trùng 1 hoạt chất, bỏ qua hàm lượng, kèm cảnh báo. Danh sách hoạt chất tách từ cột K: bỏ tiền tố, tách `,` `;` ` - `,
  bỏ số lượng, `nhãn: giá trị` lấy nhãn, bỏ ghi chú trong ngoặc.
- **Họ H (không có cột hoạt chất, 6 sản phẩm)**: nhận theo `product_codes`, ghi nhận là đặc thù nhưng **không có gì để so tên**
  nên không bao giờ khớp.
- **Họ I — Hồ sơ đại diện** (`representatives`): sản phẩm phức tạp được khai MỘT góc nhìn đơn giản {tên, hàm lượng, quy cách}
  giống cách HSMT viết, chạy qua **cùng bộ so khớp thường**. Chỉ dùng con số **ghi rõ trong tên sản phẩm**:
  Smoflipid 20% (100ml, 250ml) → `Nhũ dịch lipid 20%`; Aminosteril N-Hepa 8% → `Acid amin 8%`.
  **Không suy ra nồng độ bằng phép cộng**: cộng amino acid của Aminosteril ra 9,05 g/100ml trong khi tên ghi 8% (có muối acetat).

## 27. Kết quả đo và hệ quả của rule đặc thù
- Master: **674 OK · 65 không có data · 9 cần duyệt**; chưa bóc tách còn **7** (họ I chưa có hồ sơ: Vaminolact, Nephrosteril,
  Smofkabiven ×2, Aminomix, Volulyte, Ketosteril — cần người dùng đặt tên đại diện / nồng độ).
- HSMT: **11 → 31 MATCH** trong ngày. Trong 31: 15 `exact` + 9 `normalized` + **7 do rule đặc thù**.
- ⚠️ **Cả 7 khớp do rule đặc thù đều là khớp nhầm về dược lý**: r142 (kem Salicylic+betamethason → dầu gội), r145 (sắt+acid folic),
  r164-165 (vitamin B1+B6+B12), r166 (B6+magnesi), r167 (Vitamin C 1g), r168 (Vitamin E 400UI) → Elevit. Sáu dòng do họ D.
  Nguyên nhân: hoạt chất dùng chung (Vitamin C, E, B6, acid folic, sắt) nằm trong danh sách 17-18 chất của Elevit.
  Đều có cảnh báo `chỉ khớp 1/17 hoạt chất ... user cần XÁC NHẬN`. **Đã xử lý: các khớp này vào CẦN DUYỆT (mục 28).**

## 28. Khớp theo rule đặc thù → CẦN DUYỆT, người dùng xác nhận (người dùng chốt)
Rule đặc thù `SPECIAL_ANY_ONE` vẫn tìm ứng viên, nhưng **không bao giờ tự MATCH**: kết quả là `REVIEW`
(`Quyết bởi = special_rule`). Người dùng xác nhận bằng ô **Duyệt** có sẵn trên bảng (ACCEPT / REJECT / DEFER).

| Thành phần | Hành vi |
|---|---|
| Thứ tự ưu tiên | Cùng điểm 1.0 thì ứng viên **không cần duyệt đứng trước**: khớp chắc chắn (`exact`/`normalized`) **không bị** rule đặc thù lấn át. Ví dụ `Spiramycin + Metronidazol` vẫn MATCH Glogyl; Glonacin chỉ còn là ứng viên phụ. |
| Nhiều sản phẩm cùng khớp | Cảnh báo `N sản phẩm cùng khớp theo rule đặc thù — chọn đúng sản phẩm khi xác nhận`; cột **Các ứng viên** liệt kê đủ để chọn. |
| Mã sản phẩm | Dòng CẦN DUYỆT hiện mã ứng viên tốt nhất để biết đang xác nhận cái nào (mã chính thức `matched_code` chỉ có khi MATCH). |
| **Kết quả cuối** | `MATCH` giữ nguyên · REVIEW chưa quyết → `CHỜ XÁC NHẬN` · ACCEPT → `ĐÃ XÁC NHẬN` · REJECT → `ĐÃ LOẠI` · DEFER → `ĐỂ SAU`. Có trên bảng (tô xanh khi đã xác nhận) và trong file export. |

Kết quả trên HSMT: **24 MATCH** (15 `exact` + 9 `normalized`, đều là khớp thật) + **7 chờ xác nhận** (r142, r145, r164-168)
+ 132 NO_MATCH. Trước đó 7 dòng này nằm lẫn trong 31 MATCH.

## 29. Master chuẩn hoá là nguồn sự thật duy nhất; tự cập nhật (người dùng chốt hướng a)

- Matcher đọc `MasterIngredient / MasterEquivalent / MasterParseStatus / MasterSpecialRule`, KHÔNG bóc lại `ProductMaster`
  (0,03s thay vì 2,6s). Người duyệt sửa `MasterIngredient` (`ReviewStatus=FIXED`, `ReviewedAt` có giá trị) → lần đối chiếu sau dùng bản sửa.
- `MasterMeta` giữ dấu vân tay: `import_id`, `products_hash`, `parser_version`, `rules_hash`. Lệch bất kỳ khoá nào → `ensure_fresh` chuẩn hoá lại
  trước khi đối chiếu, giữ các dòng người đã duyệt có `SourceHash` không đổi.
- **Nâng cấp:** đổi hành vi parser/normalize → tăng `PARSER_VERSION` trong `master_store.py`. Sửa `special_rules.json` → tự nhận ra (hash).
- **Mọi đường nạp master** (UI, `scripts/import_master.py`) đi qua `master_store.import_and_normalize`. Nạp lại file ĐỒNG BỘ TẠI CHỖ
  (cập nhật dòng còn, xoá dòng biến mất cùng dữ liệu chuẩn hoá của nó) — không `DELETE` hết, vì sẽ vỡ khoá ngoại và mất công duyệt.
- Đường tham chiếu `MasterIndex.from_products` (bóc thẳng) giữ lại để so tương đương: 748 sản phẩm + 163 dòng HSMT cho kết quả GIỐNG HỆT.

## 30. Trạng thái mới (người dùng chốt)

- `INCOMPLETE` "INPUT THIẾU THÔNG TIN": input không có/không đọc được hàm lượng (hoặc không có hoạt chất) → không thể kết luận "không có trong master".
- `FOUND_NAME` "TÌM THẤY TÊN – CẦN ĐÁNH GIÁ": tên hoạt chất CÓ trong master nhưng chưa khớp. Ba loại: `SALT_ONLY` (tên chỉ khác dạng muối, hàm lượng KHỚP),
  `STRENGTH_DIFF` (tên khớp, hàm lượng khác), `SALT_AND_STRENGTH`. Không bao giờ tự MATCH. Khác số thành phần / tên khác hẳn vẫn là `NO_MATCH`.
- Duyệt `SALT_ONLY`: nút "Duyệt cùng tên" ghi `AliasMap` MỘT lần (chỉ nhận cặp thật sự chỉ khác dạng muối), áp cho mọi lần chạy sau, rồi đối chiếu lại.
- `RunCandidate`: mỗi cặp (dòng input, ứng viên) một dòng, kèm lý do — để truy vấn và đánh giá lại.
- AI KHÔNG đổi trạng thái nào: bước hỏi AI về tên chỉ ghi gợi ý vào cột Cảnh báo.
- Đo trên HSMT: 132 NO_MATCH cũ → 102 NO_MATCH + 29 FOUND_NAME (14 SALT_ONLY, 13 STRENGTH_DIFF, 2 SALT_AND_STRENGTH) + 1 INCOMPLETE.

## 31. Quyết định 2026-11-15 sau lần rà soát master (người dùng chốt)

1. **Hàm lượng là số NGOÀI ngoặc đơn.** `Edoxaban tosilate (dưới dạng edoxaban 15mg) 20,205mg` → hàm lượng
   = 20,205mg (15mg là ghi chú). Lixiana ×3 đã đúng, không đổi. (Xác nhận lại §9 và §12.)
2. **Vaccine: số hiệu serotype là một phần của TÊN.** `Huyết thanh tuýp 6B …` giữ nguyên chữ "tuýp" (trước đây bị
   coi là từ đóng gói và xoá); tiền tố nối câu `Cộng với` / `Cùng với` bị bỏ. Cờ "Tên còn lẫn số" không bắn cho
   `tuýp|type|serotype <số>`. Prevenar 13 (21245562): 14 thành phần, đều OK.
3. **Tổng vs nồng độ theo thể tích đóng gói → vẫn MATCH nhưng KÈM CẢNH BÁO "CẦN KIỂM TAY"** (nới R10 có điều kiện):
   `600mg/15ml` (một bên) vs `600mg` (bên kia), tử số bằng nhau → khớp; cột Cảnh báo ghi rõ để người dùng
   kiểm tay quy cách. Hai chiều đều áp dụng. Điều kiện: mẫu số là THỂ TÍCH và số lượng ≠ 1 (`mg/15ml`, `mg/100ml`).
   `20mg/ml` vs `20mg` vẫn KHÔNG khớp (mẫu số 1ml là nồng độ thật). Mọi cặp nồng độ-nồng độ và tổng-tổng giữ nguyên.
   Cài ở `matcher._mixed_total_equal` + `Candidate.check_notes`; không đổi trạng thái, không đổi điểm.
4. Lutax, Voluven, Phesgo: người dùng xác nhận chấp nhận như hiện tại.
5. `PARSER_VERSION` = `2026-11-15.1` → master tự chuẩn hoá lại khi mở/ chạy.
