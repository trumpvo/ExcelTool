"""Điều phối toàn bộ luồng đối chiếu. Không biết gì về UI.

    đọc Excel -> parse (regex) -> AI parse phần còn lại -> match SQL
             -> AI phán tên vùng xám -> ghi RunResult

Nhận callback tiến độ; callback trả False thì dừng (nút Hủy trên UI).
Nhờ vậy cùng một code chạy được cả trên GUI lẫn CLI.
"""
from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Dict, List, Optional

from src.core import excel_reader
from src.core.ai_resolver import AiResolver
from src.core.matcher import MasterIndex, mark_duplicate_matches, match_row, score_pair
from src.core.models import (
    MatchResult, ParsedRow, ST_MATCH, ST_NO_MATCH, ST_REVIEW, ST_ERROR, ST_FOUND, ST_INCOMPLETE,
    TIER_FREEFORM, to_json,
)
from src.core.normalize import norm_key
from src.core.parser import parse_row
from src.core.settings import Settings

# callback(phase, done, total) -> True để chạy tiếp, False để hủy
Progress = Callable[[str, int, int], bool]


def _noop(phase: str, done: int, total: int) -> bool:
    return True


@dataclass
class RunOutcome:
    run_id: Optional[int] = None
    results: List[MatchResult] = field(default_factory=list)
    ai_stats: Dict[str, int] = field(default_factory=dict)
    cancelled: bool = False

    def counts(self) -> Dict[str, int]:
        c = {ST_MATCH: 0, ST_REVIEW: 0, ST_NO_MATCH: 0, ST_ERROR: 0, ST_INCOMPLETE: 0, ST_FOUND: 0}
        for r in self.results:
            c[r.status] = c.get(r.status, 0) + 1
        return c


def run_compare(conn: sqlite3.Connection, settings: Settings, path: Path,
                sheet: str, column_map: Dict[str, str], start_row: int,
                progress: Optional[Progress] = None,
                persist: bool = True) -> RunOutcome:
    cb = progress or _noop
    out = RunOutcome()

    # ---- 1. đọc file -------------------------------------------
    cb("Đọc file", 0, 1)
    rows = excel_reader.read_rows(path, sheet, column_map, start_row)
    if not cb("Đọc file", 1, 1):
        out.cancelled = True
        return out

    # ---- 2. parse bằng regex -----------------------------------
    parsed: List[ParsedRow] = []
    for i, r in enumerate(rows):
        parsed.append(parse_row(i, r["SourceRow"],
                                r.get("ActiveIngredient") or "",
                                r.get("Strength") or ""))
        if i % 50 == 0 and not cb("Phân tích", i, len(rows)):
            out.cancelled = True
            return out
    cb("Phân tích", len(rows), len(rows))

    # ---- 3. AI parse phần regex không xử được ------------------
    resolver = AiResolver(conn, settings.resolve_api_key(), settings.model,
                          settings.ai_batch_size, settings.max_tokens)
    if settings.ai_enabled:
        need_ai = [p for p in parsed
                   if p.tier == TIER_FREEFORM or not p.ok
                   or any(i.amount is None for i in p.ingredients)]
        if need_ai:
            cb("Hỏi AI (bóc tách)", 0, len(need_ai))
            fixed = resolver.parse_rows(
                need_ai,
                progress=lambda d, t: cb("Hỏi AI (bóc tách)", d, t))
            for p in parsed:
                got = fixed.get(p.row_id)
                if got and got[0]:
                    p.ingredients = got[0]
                    p.parse_source = "ai"
                    p.warnings.extend(got[1])
                elif got:
                    p.warnings.extend(got[1])
        out.ai_stats = dict(resolver.stats)

    # ---- 4. đối chiếu bằng SQL/RAM (0 token) -------------------
    cb("Đối chiếu", 0, len(parsed))
    index = MasterIndex.from_db(conn)
    results: List[MatchResult] = []
    for i, p in enumerate(parsed):
        results.append(match_row(p, index, settings.threshold_match,
                                 settings.threshold_review))
        if i % 50 == 0 and not cb("Đối chiếu", i, len(parsed)):
            out.cancelled = True
            out.results = results
            return out
    cb("Đối chiếu", len(parsed), len(parsed))
    mark_duplicate_matches(results)        # nhiều dòng tự khớp cùng 1 sản phẩm -> Cần duyệt

    # ---- 5. AI phán tên ở vùng xám ------------------------------
    if settings.ai_enabled and resolver.available:
        pairs, owner = [], {}
        for res in results:
            if res.status != ST_REVIEW or not res.candidates or not res.parsed:
                continue
            best = res.candidates[0]
            for ing in res.parsed.ingredients:
                for m in index.entries:
                    if m.product_code != best.product_code:
                        continue
                    for mi in m.parsed.ingredients:
                        if norm_key(ing.name) != norm_key(mi.name):
                            pairs.append((ing.name, mi.name))
                            owner.setdefault((ing.name, mi.name), []).append(res)
        if pairs:
            cb("Hỏi AI (tên)", 0, len(set(pairs)))
            verdicts = resolver.resolve_names(pairs)
            for pair, (same, reason, _ev) in verdicts.items():
                if not same:
                    continue
                # AI chỉ GỢI Ý. Quy tắc: tên sai là loại, không phán đoán -> KHÔNG đổi trạng thái;
                # người dùng thấy gợi ý trong cột Cảnh báo và tự quyết (xác nhận / duyệt AliasMap).
                for res in owner.get(pair, []):
                    res.warnings.append(f"AI gợi ý cùng tên: {pair[0]} ≈ {pair[1]} ({reason}) — CHƯA áp dụng, cần người xác nhận")
            cb("Hỏi AI (tên)", len(set(pairs)), len(set(pairs)))
        out.ai_stats = dict(resolver.stats)

    out.results = results
    if persist:
        out.run_id = _persist(conn, settings, path, sheet, column_map,
                              start_row, results)
    return out


def _persist(conn: sqlite3.Connection, s: Settings, path: Path, sheet: str,
             column_map: Dict[str, str], start_row: int,
             results: List[MatchResult]) -> int:
    counts = {ST_MATCH: 0, ST_REVIEW: 0, ST_NO_MATCH: 0, ST_ERROR: 0, ST_INCOMPLETE: 0, ST_FOUND: 0}
    for r in results:
        counts[r.status] = counts.get(r.status, 0) + 1
    imp = conn.execute(
        "SELECT ImportId FROM ImportLog ORDER BY ImportId DESC LIMIT 1").fetchone()
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")

    with conn:
        cur = conn.execute(
            """INSERT INTO RunLog (StartedAt,FinishedAt,SourcePath,SourceSha256,
                 SheetName,StartRow,ColumnMap,MasterImportId,RuleVersion,
                 PromptVersion,Model,RowsTotal,RowsMatch,RowsReview,RowsNoMatch,
                 RowsError,Notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (now, now, str(path), excel_reader.sha256_of(path), sheet, start_row,
             json.dumps(column_map, ensure_ascii=False),
             imp["ImportId"] if imp else None, s.rule_version, s.prompt_version,
             s.model, len(results), counts[ST_MATCH], counts[ST_REVIEW],
             counts[ST_NO_MATCH] + counts[ST_FOUND], counts[ST_ERROR] + counts[ST_INCOMPLETE],
             json.dumps({"status_counts": counts}, ensure_ascii=False)))   # RowsNoMatch gồm FOUND, RowsError gồm INCOMPLETE — chi tiết ở Notes
        run_id = cur.lastrowid
        conn.executemany(
            """INSERT INTO RunResult (RunId,SourceRow,RawIngredient,RawStrength,
                 Tier,ParsedJson,ParseSource,Status,Score,DecidedBy,MatchedCode,
                 CandidatesJson,Warnings) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            [(run_id, r.source_row,
              r.parsed.raw_ingredient if r.parsed else None,
              r.parsed.raw_strength if r.parsed else None,
              r.parsed.tier if r.parsed else "E",
              to_json(r.parsed) if r.parsed else None,
              r.parsed.parse_source if r.parsed else None,
              r.status, float(r.score), r.decided_by, r.matched_code,
              json.dumps([c.__dict__ for c in r.candidates],
                         ensure_ascii=False, default=str),
              json.dumps(r.warnings, ensure_ascii=False)) for r in results])
        conn.executemany(
            """INSERT INTO RunCandidate (RunId,SourceRow,Rank,ProductCode,Score,FoundKind,
                 NeedsReview,Reasons) VALUES (?,?,?,?,?,?,?,?)""",
            [(run_id, r.source_row, rank, c.product_code, float(c.score), c.found_kind or None,
              1 if c.needs_review else 0, json.dumps(c.reasons, ensure_ascii=False))
             for r in results for rank, c in enumerate(r.candidates, start=1)])
    return run_id
