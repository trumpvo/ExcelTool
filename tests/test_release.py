"""Bản release: DB master đóng sẵn, không ghi đè dữ liệu người dùng, chạy được khi chưa có API key."""
import json
import shutil
import sqlite3
from pathlib import Path

import pytest

import src.db as dbmod
from src.core.settings import Settings

SEED = Path(__file__).resolve().parent.parent / "packaging" / "seed" / "toolexcel.db"


@pytest.fixture
def frozen(monkeypatch, tmp_path):
    seed = tmp_path / "res" / "toolexcel.db"
    seed.parent.mkdir()
    c = sqlite3.connect(seed); c.execute("CREATE TABLE T(x)"); c.execute("INSERT INTO T VALUES ('seed')"); c.commit(); c.close()
    monkeypatch.setattr(dbmod, "FROZEN", True)
    monkeypatch.setattr(dbmod, "SEED_DB_PATH", seed)
    return seed


class TestDbDongSan:
    def test_lan_dau_chep_db_dong_san(self, frozen, tmp_path):
        target = tmp_path / "user" / "data" / "toolexcel.db"
        assert dbmod.seed_if_missing(target) is True
        assert sqlite3.connect(target).execute("SELECT x FROM T").fetchone()[0] == "seed"
        assert not list(target.parent.glob("*.seeding"))                # không để file tạm

    def test_khong_bao_gio_ghi_de_db_dang_dung(self, frozen, tmp_path):
        target = tmp_path / "user" / "toolexcel.db"
        target.parent.mkdir()
        c = sqlite3.connect(target); c.execute("CREATE TABLE U(y)"); c.execute("INSERT INTO U VALUES ('của người dùng')")
        c.commit(); c.close()
        assert dbmod.seed_if_missing(target) is False
        assert sqlite3.connect(target).execute("SELECT y FROM U").fetchone()[0] == "của người dùng"

    def test_chay_tu_ma_nguon_khong_seed(self, frozen, tmp_path, monkeypatch):
        monkeypatch.setattr(dbmod, "FROZEN", False)
        assert dbmod.seed_if_missing(tmp_path / "x.db") is False

    def test_khong_co_db_dong_san_thi_bo_qua(self, frozen, tmp_path, monkeypatch):
        monkeypatch.setattr(dbmod, "SEED_DB_PATH", tmp_path / "khong_co.db")
        assert dbmod.seed_if_missing(tmp_path / "y.db") is False


@pytest.mark.skipif(not SEED.exists(), reason="chưa tạo packaging/seed/toolexcel.db (scripts/make_seed_db.py)")
class TestThanhPhamHatGiong:
    def conn(self):
        c = sqlite3.connect(SEED); c.row_factory = sqlite3.Row
        return c

    def test_chi_co_master_khong_lan_du_lieu_chay_thu(self):
        c = self.conn()
        for t in ("RunLog", "RunResult", "RunCandidate", "InputSample", "AiCache"):
            assert c.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] == 0, t
        assert c.execute("SELECT COUNT(*) FROM ProductMaster").fetchone()[0] > 0

    def test_khong_lo_duong_dan_may_build(self):
        for (p,) in self.conn().execute("SELECT SourcePath FROM ImportLog"):
            assert "/" not in p and "\\" not in p, p

    def test_khong_cu_so_voi_parser_va_rule_hien_tai(self):
        """Đổi parser / special_rules.json mà quên tạo lại DB hạt giống -> test này nhắc."""
        from src.core.master_store import stale_reasons
        assert stale_reasons(self.conn()) == []


class TestChayKhiChuaCoApiKey:
    def test_khong_co_config_dung_mac_dinh(self, tmp_path):
        s = Settings.load(tmp_path / "khong_co.json")
        assert s.api_key == ""

    def test_config_hong_van_mo_duoc_va_giu_ban_hong(self, tmp_path):
        p = tmp_path / "config.json"
        p.write_text("{ không phải json", encoding="utf-8")
        s = Settings.load(p)
        assert s.api_key == "" and s.model
        assert (tmp_path / "config.json.bad").exists()

    def test_config_sai_kieu_van_mo_duoc(self, tmp_path):
        p = tmp_path / "config.json"
        p.write_text(json.dumps([1, 2]), encoding="utf-8")
        assert Settings.load(p).api_key == ""

    def test_khong_key_thi_resolver_khong_san_sang_va_pipeline_van_chay(self, monkeypatch, tmp_path):
        monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
        s = Settings()
        monkeypatch.setattr(Settings, "resolve_api_key", lambda self: None)
        from src.core.ai_resolver import AiResolver
        from src.db import connect, init_schema
        conn = connect(tmp_path / "t.db"); init_schema(conn)
        assert AiResolver(conn, s.resolve_api_key(), s.model, 40, 1000).available is False
