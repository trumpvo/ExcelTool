-- ToolExcel — schema master data
-- Nguyên tắc: importer là WRITER DUY NHẤT của các bảng dưới đây.
--             Giá trị lưu nguyên văn từ file, chỉ chuẩn hoá khoảng trắng
--             (NBSP -> space, gộp space liên tiếp, strip). Không sửa nội dung.

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------
-- Bảng chính: danh mục sản phẩm chuẩn (master data)
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ProductMaster (
    ProductCode       TEXT    NOT NULL,   -- cột C  "Product Code"      — khoá chính
    ProductName       TEXT    NOT NULL,   -- cột D  "Product Name (Web)"
    ActiveIngredient  TEXT,               -- cột K  "Active Ingredient" — có thể rỗng
    Strength          TEXT,               -- cột L  "Strength"          — có thể rỗng

    -- truy vết: biết dòng này từ đâu ra, lần nạp nào
    SourceRow         INTEGER NOT NULL,   -- số dòng trong file Excel gốc
    ImportId          INTEGER NOT NULL,   -- -> ImportLog.ImportId

    PRIMARY KEY (ProductCode),
    FOREIGN KEY (ImportId) REFERENCES ImportLog(ImportId)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_pm_ingredient ON ProductMaster(ActiveIngredient);
CREATE INDEX IF NOT EXISTS idx_pm_name       ON ProductMaster(ProductName);

-- ---------------------------------------------------------------
-- Nhật ký nạp: mỗi lần import master là 1 dòng
-- Dùng để trả lời "data này nạp lúc nào, từ file nào, file đó có đổi không"
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ImportLog (
    ImportId      INTEGER PRIMARY KEY AUTOINCREMENT,
    ImportedAt    TEXT    NOT NULL,   -- ISO-8601 UTC
    SourcePath    TEXT    NOT NULL,
    SourceSha256  TEXT    NOT NULL,   -- vân tay file — đổi file là biết ngay
    SheetName     TEXT    NOT NULL,
    StartRow      INTEGER NOT NULL,
    ColumnMap     TEXT    NOT NULL,   -- JSON: {"ProductCode":"C",...}
    RowsRead      INTEGER NOT NULL,   -- số dòng đọc được từ file
    RowsInserted  INTEGER NOT NULL,   -- số dòng ghi vào ProductMaster
    RowsSkipped   INTEGER NOT NULL,   -- bỏ qua (rỗng / thiếu khoá / trùng khoá)
    Notes         TEXT                -- JSON: thống kê chuẩn hoá + cảnh báo
) STRICT;

-- ---------------------------------------------------------------
-- Dòng bị từ chối khi nạp — KHÔNG im lặng bỏ qua bao giờ
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ImportReject (
    RejectId    INTEGER PRIMARY KEY AUTOINCREMENT,
    ImportId    INTEGER NOT NULL,
    SourceRow   INTEGER NOT NULL,
    Reason      TEXT    NOT NULL,   -- EMPTY_ROW | MISSING_CODE | DUPLICATE_CODE | ...
    RawValues   TEXT    NOT NULL,   -- JSON nguyên văn 4 cột, để soi lại
    FOREIGN KEY (ImportId) REFERENCES ImportLog(ImportId)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_reject_import ON ImportReject(ImportId);

-- ===============================================================
-- Bí danh tên hoạt chất đã được NGƯỜI duyệt.
-- Chỉ chứa biến thể CÁCH VIẾT của cùng một tên (L1-L3).
-- KHÔNG chứa đồng nghĩa dược lý (Paracetamol != Acetaminophen).
-- ===============================================================
CREATE TABLE IF NOT EXISTS AliasMap (
    AliasId      INTEGER PRIMARY KEY AUTOINCREMENT,
    VariantNorm  TEXT NOT NULL,   -- tên trong file, đã normalize
    MasterNorm   TEXT NOT NULL,   -- tên trong master, đã normalize
    VariantRaw   TEXT NOT NULL,
    MasterRaw    TEXT NOT NULL,
    ReasonCode   TEXT NOT NULL,   -- whitespace|case|accent|spelling|abbreviation
    Source       TEXT NOT NULL,   -- manual | ai
    ApprovedBy   TEXT,
    ApprovedAt   TEXT NOT NULL,
    UNIQUE (VariantNorm, MasterNorm)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_alias_variant ON AliasMap(VariantNorm);

-- ===============================================================
-- Cache câu trả lời của AI. Key = hash(prompt_version + input).
-- Chạy lại cùng input -> không tốn token, không gọi mạng.
-- ===============================================================
CREATE TABLE IF NOT EXISTS AiCache (
    CacheKey      TEXT NOT NULL,
    Kind          TEXT NOT NULL,   -- parse | resolve_name
    PromptVersion TEXT NOT NULL,
    Model         TEXT NOT NULL,
    InputJson     TEXT NOT NULL,
    OutputJson    TEXT NOT NULL,
    CreatedAt     TEXT NOT NULL,
    PRIMARY KEY (CacheKey)
) STRICT;

-- ===============================================================
-- Mỗi lần chạy đối chiếu = 1 RunLog, kết quả từng dòng ở RunResult.
-- Giữ lại để truy vết: file nào, lúc nào, rule nào, ai duyệt gì.
-- ===============================================================
CREATE TABLE IF NOT EXISTS RunLog (
    RunId         INTEGER PRIMARY KEY AUTOINCREMENT,
    StartedAt     TEXT NOT NULL,
    FinishedAt    TEXT,
    SourcePath    TEXT NOT NULL,
    SourceSha256  TEXT NOT NULL,
    SheetName     TEXT NOT NULL,
    StartRow      INTEGER NOT NULL,
    ColumnMap     TEXT NOT NULL,
    MasterImportId INTEGER,          -- master dùng lúc đó
    RuleVersion   TEXT NOT NULL,
    PromptVersion TEXT NOT NULL,
    Model         TEXT,
    RowsTotal     INTEGER NOT NULL DEFAULT 0,
    RowsMatch     INTEGER NOT NULL DEFAULT 0,
    RowsReview    INTEGER NOT NULL DEFAULT 0,
    RowsNoMatch   INTEGER NOT NULL DEFAULT 0,
    RowsError     INTEGER NOT NULL DEFAULT 0,
    Notes         TEXT,
    FOREIGN KEY (MasterImportId) REFERENCES ImportLog(ImportId)
) STRICT;

CREATE TABLE IF NOT EXISTS RunResult (
    ResultId        INTEGER PRIMARY KEY AUTOINCREMENT,
    RunId           INTEGER NOT NULL,
    SourceRow       INTEGER NOT NULL,
    RawIngredient   TEXT,
    RawStrength     TEXT,
    Tier            TEXT NOT NULL,    -- A|B|C|D|E
    ParsedJson      TEXT,             -- cấu trúc sau parse
    ParseSource     TEXT,             -- regex | ai | failed
    Status          TEXT NOT NULL,    -- MATCH|REVIEW|NO_MATCH|ERROR
    Score           REAL,
    DecidedBy       TEXT,             -- exact|normalized|alias|ai|manual
    MatchedCode     TEXT,             -- -> ProductMaster.ProductCode
    CandidatesJson  TEXT,             -- top-N ứng viên + điểm
    Warnings        TEXT,             -- JSON list
    ReviewDecision  TEXT,             -- NULL | ACCEPT | REJECT | DEFER
    ReviewedAt      TEXT,
    FOREIGN KEY (RunId) REFERENCES RunLog(RunId)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_result_run    ON RunResult(RunId, Status);
CREATE INDEX IF NOT EXISTS idx_result_status ON RunResult(Status);

-- ===============================================================
-- Bảng TẠM để phân tích / test — không tham gia luồng chạy thật.
-- Dùng để soi hình thái data input thật trước khi chốt rule.
-- Ngoài D/E (hoạt chất, hàm lượng) còn giữ các cột ngữ cảnh
-- (đường dùng, dạng bào chế, nhóm thuốc) vì chúng có thể là
-- yếu tố phân biệt khi đối chiếu — xem phân tích trong reports/.
-- ===============================================================
CREATE TABLE IF NOT EXISTS InputSample (
    SampleId         INTEGER PRIMARY KEY AUTOINCREMENT,
    SourceFile       TEXT    NOT NULL,
    SourceSha256     TEXT    NOT NULL,
    SheetName        TEXT    NOT NULL,
    SourceRow        INTEGER NOT NULL,
    Stt              TEXT,
    LotCode          TEXT,            -- B Mã phần (Lô)
    DrugCode         TEXT,            -- C Mã thuốc
    ActiveIngredient TEXT,            -- D Tên hoạt chất      <- đối chiếu
    Strength         TEXT,            -- E Nồng độ/hàm lượng  <- đối chiếu
    Route            TEXT,            -- F Đường dùng
    DosageForm       TEXT,            -- G Dạng bào chế
    UnitOfMeasure    TEXT,            -- H Đơn vị tính
    DrugGroup        TEXT,            -- K Nhóm thuốc
    LoadedAt         TEXT    NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_sample_ing ON InputSample(ActiveIngredient);

-- ===============================================================
-- MasterIngredient — master đã BÓC TÁCH, 1 dòng = 1 thành phần.
--
-- Đây là bảng dùng để đối chiếu. ProductMaster giữ nguyên văn làm
-- nguồn chân lý; bảng này là dạng đã chuẩn hoá, có khoá tính sẵn
-- để index được (SQLite không index được hàm Python).
--
-- Số lưu dạng TEXT (chuỗi Decimal), KHÔNG dùng REAL — tránh sai số.
-- ===============================================================
CREATE TABLE IF NOT EXISTS MasterIngredient (
    ProductCode   TEXT    NOT NULL,
    SeqNo         INTEGER NOT NULL,   -- thứ tự thành phần trong sản phẩm

    NameRaw       TEXT    NOT NULL,   -- nguyên văn, không bao giờ sửa
    NameKey       TEXT    NOT NULL,   -- bỏ dấu + thường hoá        (chặt)
    NameLatinKey  TEXT    NOT NULL,   -- + Latin hoá VN  (R4)       (vừa)
    NameBaseKey   TEXT    NOT NULL,   -- + bỏ dạng muối  (R5)       (lỏng)
    SaltForm      TEXT,

    Amount        TEXT,               -- Decimal dạng chuỗi
    Unit          TEXT,
    AmountBase    TEXT,               -- quy về mcg / ml
    UnitFamily    TEXT,               -- mass | volume | iu | percent
    PerAmount     TEXT,               -- mẫu số nồng độ
    PerUnit       TEXT,
    PerBase       TEXT,
    RatioBase     TEXT,               -- AmountBase / PerBase

    Basis         TEXT    NOT NULL,   -- as_stated | base | salt
    ParseSource   TEXT    NOT NULL,   -- regex | ai | manual
    Warnings      TEXT,               -- JSON list

    ReviewStatus  TEXT    NOT NULL,   -- PENDING | OK | FIXED | SKIP
    ReviewNote    TEXT,
    ReviewedBy    TEXT,
    ReviewedAt    TEXT,

    SourceHash    TEXT    NOT NULL,   -- hash(ActiveIngredient+Strength)
                                      -- -> giữ công duyệt khi nạp lại master
    NormalizedAt  TEXT    NOT NULL,
    PRIMARY KEY (ProductCode, SeqNo),
    FOREIGN KEY (ProductCode) REFERENCES ProductMaster(ProductCode)
) STRICT;

CREATE INDEX IF NOT EXISTS ix_mi_key    ON MasterIngredient(NameKey);
CREATE INDEX IF NOT EXISTS ix_mi_latin  ON MasterIngredient(NameLatinKey);
CREATE INDEX IF NOT EXISTS ix_mi_base   ON MasterIngredient(NameBaseKey, AmountBase);
CREATE INDEX IF NOT EXISTS ix_mi_ratio  ON MasterIngredient(NameBaseKey, RatioBase);
CREATE INDEX IF NOT EXISTS ix_mi_review ON MasterIngredient(ReviewStatus);

-- Mốc quy đổi: "647mg/ml tương đương Iod 300mg/ml"
-- Cho phép khớp ở mốc quy đổi chứ không chỉ ở hàm lượng chính.
CREATE TABLE IF NOT EXISTS MasterEquivalent (
    ProductCode TEXT    NOT NULL,
    SeqNo       INTEGER NOT NULL,
    EqNo        INTEGER NOT NULL,
    NameRaw     TEXT,
    NameKey     TEXT,
    NameBaseKey TEXT,
    Amount      TEXT, Unit TEXT, AmountBase TEXT,
    PerAmount   TEXT, PerUnit TEXT,          -- mẫu số nồng độ: 320mg / 1ml
    RatioBase   TEXT,                        -- AmountBase / PerBase
    IsAlternative INTEGER NOT NULL DEFAULT 0,-- 1 = cách viết NGANG HÀNG hàm lượng chính
    RawText     TEXT    NOT NULL,
    PRIMARY KEY (ProductCode, SeqNo, EqNo),
    FOREIGN KEY (ProductCode, SeqNo)
        REFERENCES MasterIngredient(ProductCode, SeqNo)
) STRICT;

CREATE INDEX IF NOT EXISTS ix_me_base ON MasterEquivalent(NameBaseKey, AmountBase);

-- Trạng thái bóc tách ở cấp SẢN PHẨM (để biết sản phẩm nào không dùng được)
CREATE TABLE IF NOT EXISTS MasterParseStatus (
    ProductCode     TEXT    NOT NULL PRIMARY KEY,
    Tier            TEXT    NOT NULL,   -- A..E
    IngredientCount INTEGER NOT NULL,
    Status          TEXT    NOT NULL,   -- OK | NEEDS_REVIEW | NO_DATA
    Reasons         TEXT,               -- JSON list
    SourceHash      TEXT    NOT NULL,
    NormalizedAt    TEXT    NOT NULL,
    -- Quy cách đóng gói CẢ SẢN PHẨM ('x 100ml', ', 50ml'). Không phải hàm lượng.
    -- Là tiêu chí ƯU TIÊN 2 khi xếp hạng ứng viên.
    PackAmount      TEXT,
    PackUnit        TEXT,
    PackRaw         TEXT,
    FOREIGN KEY (ProductCode) REFERENCES ProductMaster(ProductCode)
) STRICT;

CREATE INDEX IF NOT EXISTS ix_mps_status ON MasterParseStatus(Status);

-- ===============================================================
-- Rule ĐẶC THÙ (mỹ phẩm / vitamin) — định nghĩa ở special_rules.json.
-- Sản phẩm thuộc rule chỉ có ĐÚNG 1 dòng trong MasterIngredient
-- (NameRaw = nguyên chuỗi ActiveIngredient); danh sách hoạt chất để
-- đối chiếu nằm ở cột Members.
-- ===============================================================
CREATE TABLE IF NOT EXISTS MasterSpecialRule (
    ProductCode   TEXT    NOT NULL PRIMARY KEY,
    RuleId        TEXT    NOT NULL,
    RuleType      TEXT    NOT NULL,     -- ANY_ONE | NAME_ONLY
    Members       TEXT    NOT NULL,     -- JSON list tên hoạt chất dùng để so
    SkipStrength  INTEGER NOT NULL,     -- 1 = loại trừ kiểm tra hàm lượng
    StrengthNote  TEXT,
    StrengthRaw   TEXT,                 -- cột L nguyên văn ('30 vien', '7g')
    PackAmount    TEXT,
    PackUnit      TEXT,
    Note          TEXT,
    AppliedAt     TEXT    NOT NULL,
    FOREIGN KEY (ProductCode) REFERENCES ProductMaster(ProductCode)
) STRICT;

-- ===============================================================
-- Dấu vân tay của lần CHUẨN HOÁ master gần nhất.
-- Matcher đọc MasterIngredient/Equivalent/ParseStatus/SpecialRule; bảng này cho
-- biết các bảng đó còn KHỚP với ProductMaster + parser + special_rules.json không.
-- Lệch ở bất kỳ khoá nào -> tự chuẩn hoá lại trước khi đối chiếu (master_store.ensure_fresh).
-- ===============================================================
CREATE TABLE IF NOT EXISTS MasterMeta (
    Key    TEXT NOT NULL PRIMARY KEY,   -- import_id | products_hash | parser_version | rules_hash | normalized_at
    Value  TEXT NOT NULL
) STRICT;

-- ===============================================================
-- Ứng viên của TỪNG dòng input trong một lần chạy (mỗi cặp input—sản phẩm 1 dòng).
-- Để truy vấn / đánh giá lại / người duyệt xem vì sao một sản phẩm bị loại.
-- ===============================================================
CREATE TABLE IF NOT EXISTS RunCandidate (
    RunId        INTEGER NOT NULL,
    SourceRow    INTEGER NOT NULL,
    Rank         INTEGER NOT NULL,        -- 1 = tốt nhất
    ProductCode  TEXT    NOT NULL,
    Score        REAL    NOT NULL,
    FoundKind    TEXT,                    -- SALT_ONLY | STRENGTH_DIFF | SALT_AND_STRENGTH | NULL
    NeedsReview  INTEGER NOT NULL DEFAULT 0,
    Reasons      TEXT,                    -- JSON list
    Decision     TEXT,                    -- NULL | ACCEPT | REJECT  (người duyệt, theo cặp)
    PRIMARY KEY (RunId, SourceRow, Rank),
    FOREIGN KEY (RunId) REFERENCES RunLog(RunId)
) STRICT;

CREATE INDEX IF NOT EXISTS ix_rc_product ON RunCandidate(ProductCode);
