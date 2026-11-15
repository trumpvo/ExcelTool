# -*- mode: python ; coding: utf-8 -*-
# Build:  scripts/build_macos.sh   (hoặc: pyinstaller packaging/ToolExcel.spec --noconfirm)
import os
import sys
from PyInstaller.utils.hooks import collect_submodules, copy_metadata
ROOT = os.path.abspath(os.path.join(SPECPATH, ".."))

SEED = os.path.join(ROOT, "packaging", "seed", "toolexcel.db")
if not os.path.exists(SEED):
    raise SystemExit("Thiếu packaging/seed/toolexcel.db — chạy: python scripts/make_seed_db.py")

hidden = ["src.selftest"] + collect_submodules("keyring.backends") + collect_submodules("anthropic")
if sys.platform.startswith("win"):
    hidden += collect_submodules("win32ctypes")          # keyring -> Windows Credential Manager

a = Analysis(
    [os.path.join(ROOT, "app.py")],
    pathex=[ROOT],
    datas=[
        (os.path.join(ROOT, "src", "schema.sql"), "src"),
        (os.path.join(ROOT, "special_rules.json"), "."),
        (SEED, "seed"),                                  # DB master đóng sẵn
    ] + copy_metadata("keyring") + copy_metadata("anthropic"),
    hiddenimports=hidden,
    excludes=["pandas", "numpy", "tkinter", "pytest", "matplotlib", "scipy",
              "PySide6.QtWebEngineCore", "PySide6.QtWebEngineWidgets", "PySide6.QtQuick",
              "PySide6.QtQml", "PySide6.Qt3DCore", "PySide6.QtMultimedia", "PySide6.QtBluetooth"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name="ToolExcel",
          console=False, disable_windowed_traceback=False, argv_emulation=False)
coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name="ToolExcel")
if sys.platform == "darwin":
    app = BUNDLE(
        coll, name="ToolExcel.app", icon=None, bundle_identifier="vn.toolexcel.app",
        info_plist={
            "CFBundleName": "ToolExcel",
            "CFBundleDisplayName": "ToolExcel",
            "CFBundleShortVersionString": os.environ.get("TOOLEXCEL_VERSION", "0.1.0"),
            "NSHighResolutionCapable": True,
            "LSMinimumSystemVersion": "11.0",
        },
    )
# Windows / Linux: thư mục dist/ToolExcel/ (ToolExcel.exe + _internal/) — không cần bước BUNDLE
