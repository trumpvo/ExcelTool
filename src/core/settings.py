"""Đọc/ghi cấu hình người dùng + lấy API key an toàn.

Thứ tự tìm API key (dừng ở cái đầu tiên có):
    1. biến môi trường ANTHROPIC_API_KEY
    2. keyring của OS (Windows Credential Manager / macOS Keychain)
    3. config.json  —  tiện nhưng key nằm trên đĩa dạng chữ

config.json KHÔNG bao giờ được commit (đã có trong .gitignore).
Key không bao giờ được log.
"""
from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, Optional

from src.config import FROZEN, PROJECT_ROOT

CONFIG_PATH = PROJECT_ROOT / "config.json"
KEYRING_SERVICE = "ToolExcel"
KEYRING_USER = "anthropic_api_key"
ENV_VAR = "ANTHROPIC_API_KEY"


@dataclass
class Settings:
    # --- AI ---
    model: str = "claude-opus-5"
    api_key: str = ""                 # để trống -> dùng env hoặc keyring
    ai_enabled: bool = True
    ai_batch_size: int = 40
    max_tokens: int = 16000

    # --- Ngưỡng đối chiếu ---
    # CHƯA HIỆU CHUẨN. Phải chỉnh bằng tập gán nhãn tay (xem tests/golden).
    threshold_match: float = 0.97     # >= -> MATCH tự động
    threshold_review: float = 0.80    # >= -> đưa người xem; < -> NO_MATCH

    # --- Input mặc định ---
    input_sheet: str = ""
    input_start_row: int = 2
    input_columns: Dict[str, str] = field(
        default_factory=lambda: {"ActiveIngredient": "", "Strength": ""})

    # --- Xuất báo cáo ---
    template_path: str = ""
    # bản đóng gói: thư mục dễ thấy (không chôn trong ~/Library); chạy từ mã nguồn: reports/ của dự án
    export_dir: str = str((Path.home() / "Documents" / "ToolExcel") if FROZEN else (PROJECT_ROOT / "reports"))

    rule_version: str = "v0.1"
    prompt_version: str = "p0.1"

    # -----------------------------------------------------------
    @classmethod
    def load(cls, path: Optional[Path] = None) -> "Settings":
        p = Path(path) if path else CONFIG_PATH
        if not p.exists():
            return cls()
        try:
            data: Dict[str, Any] = json.loads(p.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                raise ValueError("config.json phải là một đối tượng JSON")
        except (OSError, ValueError):
            # file hỏng (sửa tay sai, ghi dở...) -> chạy bằng mặc định, KHÔNG để app không mở được;
            # giữ lại bản hỏng để người dùng xem
            try:
                p.replace(p.with_suffix(".json.bad"))
            except OSError:
                pass
            return cls()
        known = {f for f in cls.__dataclass_fields__}
        try:
            return cls(**{k: v for k, v in data.items() if k in known})
        except TypeError:
            return cls()

    def save(self, path: Optional[Path] = None) -> Path:
        p = Path(path) if path else CONFIG_PATH
        data = asdict(self)
        p.write_text(json.dumps(data, ensure_ascii=False, indent=2),
                     encoding="utf-8")
        return p

    # -----------------------------------------------------------
    def resolve_api_key(self) -> Optional[str]:
        """Trả API key hoặc None. KHÔNG bao giờ log giá trị này."""
        env = os.environ.get(ENV_VAR)
        if env:
            return env.strip()
        try:
            import keyring
            v = keyring.get_password(KEYRING_SERVICE, KEYRING_USER)
            if v:
                return v.strip()
        except Exception:
            pass
        return self.api_key.strip() or None

    def key_source(self) -> str:
        """Nguồn key đang dùng — để hiện trên UI mà không lộ key."""
        if os.environ.get(ENV_VAR):
            return f"biến môi trường {ENV_VAR}"
        try:
            import keyring
            if keyring.get_password(KEYRING_SERVICE, KEYRING_USER):
                return "keyring của hệ điều hành"
        except Exception:
            pass
        return "config.json" if self.api_key.strip() else "CHƯA CÓ"

    @staticmethod
    def store_in_keyring(key: str) -> bool:
        try:
            import keyring
            keyring.set_password(KEYRING_SERVICE, KEYRING_USER, key)
            return True
        except Exception:
            return False
