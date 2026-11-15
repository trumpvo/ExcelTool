# core-match — ghi chú

Files: `web/src/core/{special_rules,matcher,master_store,master_normalizer,alias_store}.js`,
test riêng `web/tests/core_match.cjs`.

## API (khác Python ở chỗ không có file/DB)

- `TX.special_rules.load_rules(data)` / `load_representatives(data)` nhận object special_rules.json
  (`null`/`{}` = không có rule). `load_representatives` trả `Map<ProductCode, Representative>`.
  Lỗi hợp lệ ném `Error` với đúng thông điệp Python (`special_rules.json: thiếu khối 'rule' có 'id'`, ...).
- `TX.master_normalizer.normalize_master(products, rulesData, {previous=null, keep_reviewed=true, now?})`
  -> `{stats, tables}`; `tables.{MasterIngredient, MasterEquivalent, MasterParseStatus, MasterSpecialRule}`
  là mảng object, khoá theo đúng thứ tự cột của `src/schema.sql` (MasterIngredient đủ 24 cột,
  ReviewedBy/ReviewedAt = null). `stats` = `{products, special, ingredients, ok, pending, skip,
  kept_reviewed, equivalents, products_ok, products_review, products_nodata}` (giống Python;
  `equivalents` chỉ đếm mốc MỚI bóc, mốc giữ lại từ dòng đã duyệt không tính — như Python).
  `now` (tuỳ chọn) ghi vào NormalizedAt/AppliedAt; mặc định giờ UTC dạng `2026-11-15T13:00:00+00:00`.
- `TX.master_normalizer.sha256_hex(str)` (UTF-8, đồng bộ), `source_hash(k, l)`.
- `TX.master_store.{PARSER_VERSION, load_parsed(tables) -> Map, load_special(tables, products, rulesData),
  products_hash(products)}`. `products_hash` = Python (đã so với golden). Không port `rules_hash`
  (Python băm BYTE của file, CRLF->LF); app muốn tương đương thì `sha256_hex(text.replace(/\r\n/g, "\n"))`
  trên nội dung file UTF-8 không BOM.
- `TX.matcher.MasterIndex.from_tables(products, tables, aliasRows, rulesData)`; `from_products(products,
  aliasRows, rulesData)` (đường tham chiếu, bóc thẳng). Cũng có `TX.matcher.from_tables(...)`.
  `index.alias` là `Map<string, Set<string>>`.
- `TX.alias_store.approve_alias(aliasRows, a, b, approved_by="user") -> bool` (đẩy dòng mới vào mảng;
  trùng (VariantNorm, MasterNorm) -> false), `approve_aliases(aliasRows, pairs, approved_by) -> số mới`,
  `rematch(index, results, th_match, th_review)` — NHẬN INDEX đã dựng lại (Python dựng từ conn).
  Dòng alias: `{VariantNorm, MasterNorm, VariantRaw, MasterRaw, ReasonCode:"salt_form", Source:"manual",
  ApprovedBy, ApprovedAt}` (không có AliasId).

## Chi tiết chuyển đổi đáng chú ý

- `{x!r}` của Python (lý do "tên khác: 'A' vs 'B'", "Tên còn lẫn số: '...'", "Đơn vị không quy đổi được:
  None") -> `TX.matcher._py_repr` (chọn nháy như Python, escape ký tự không in được). Ứng viên để dời
  sang `ns.js` (`py.repr`) nếu module khác cần.
- `json.dumps(..., ensure_ascii=False)` -> `master_normalizer._json_dumps` (dấu cách sau `,` như Python;
  `JSON.stringify` thì không).
- Sort ứng viên: comparator tuple `(-score, needs_review, bool(check_notes), -eq_rank, -pack_rank,
  product_code)` — có khoá cuối `product_code` như bản Python mới.
- `ORDER BY ProductCode` của SQLite (BINARY = thứ tự code point) -> `_cmp_cp` trong master_store.
- `members_of`: `find_quantities(...).span` dùng để cắt chuỗi JS — nhất quán miễn là normalize.js trả
  span theo cùng đơn vị với `String.prototype.slice` (code unit). Với chữ BMP thì trùng Python.
- `RE_HDR_MOI.sub(" ", t)` thay HẾT -> dựng bản có cờ `g` từ `TX.parser.RE_HDR_MOI`.

## Kiểm chứng

- golden: units.members_of, master_norm, match_iso, match, alias(.store/.rematch) 100% (công khai + --local).
- `web/tests/core_match.cjs`: keep_reviewed, from_tables ≡ from_products, AliasMap, load_rules, products_hash.
- Đối chiếu keep_reviewed với Python (một lần, script trong scratchpad): DB hạt giống, đánh dấu 115 dòng đã
  duyệt (FIXED/OK + ReviewedAt, có sửa Amount và RawText của mốc quy đổi, cả dòng special và PENDING), chuẩn hoá
  lại -> 4 bảng JS khớp Python từng dòng, đúng thứ tự, stats y hệt.

## Python: hành vi lạ đã giữ nguyên (không sửa)

- `normalize_master`: stats `equivalents` không tính mốc quy đổi của dòng được giữ (keep_reviewed).
- `normalize_master`: dòng rule đặc thù không bao giờ được "giữ công duyệt" (nhánh special `continue`
  trước khi xét `kept`) — sửa tay trên dòng special sẽ mất khi chuẩn hoá lại.
- `match_row`: tên thành phần `None` trong `", ".join(missing)` sẽ làm Python lỗi; JS ra chuỗi rỗng
  (không gặp trong dữ liệu).
