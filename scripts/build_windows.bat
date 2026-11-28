@echo off
REM ToolExcel - dong goi ban Windows (PyInstaller). CHAY TREN MAY WINDOWS (khong build cheo tu macOS).
REM Dung:  scripts\build_windows.bat [phien-ban]
REM Ket qua: dist\ToolExcel-<ver>-windows-x64.zip  (giai nen ra la chay: ToolExcel\ToolExcel.exe)
REM Yeu cau: Python 3.9+ (py launcher) va packaging\seed\toolexcel.db (tao bang scripts\make_seed_db.py)
setlocal enableextensions
cd /d "%~dp0\.."
set "VER=%~1"
if "%VER%"=="" set "VER=0.5.1"
set "TOOLEXCEL_VERSION=%VER%"
set PYTHONUTF8=1

if not exist packaging\seed\toolexcel.db (
  echo [LOI] Thieu packaging\seed\toolexcel.db. Tao tren may dev: python scripts\make_seed_db.py
  exit /b 1
)
if not exist .venv\Scripts\python.exe (
  py -3.9 -m venv .venv || py -3 -m venv .venv || (echo [LOI] Khong tao duoc venv. Cai Python 3.9+ & exit /b 1)
)
.venv\Scripts\python -m pip install --upgrade pip || exit /b 1
.venv\Scripts\python -m pip install -r requirements.txt -r requirements-build.txt || exit /b 1

REM Build KHONG chay test (test la viec cua nguoi phat trien, khong nam trong san pham).
REM Muon chay thu cong truoc khi build:  set RUN_TESTS=1
if defined RUN_TESTS (
  echo === Chay test ^(RUN_TESTS^) ===
  .venv\Scripts\python -m pip install -r requirements-dev.txt || exit /b 1
  .venv\Scripts\python -m pytest -q || (echo [LOI] Test that bai & exit /b 1)
)

echo === Build ===
if exist build rmdir /s /q build
if exist dist rmdir /s /q dist
.venv\Scripts\pyinstaller packaging\ToolExcel.spec --noconfirm --distpath dist --workpath build || exit /b 1

echo === Tu kiem ban dong goi (exe khong co console -> doc ket qua tu ma thoat + log) ===
start /wait "" "dist\ToolExcel\ToolExcel.exe" --selftest
set "RC=%ERRORLEVEL%"
if exist "%TEMP%\toolexcel_selftest.log" type "%TEMP%\toolexcel_selftest.log"
if not "%RC%"=="0" (echo [LOI] SELFTEST THAT BAI, ma %RC% & exit /b 1)

set "ZIP=dist\ToolExcel-%VER%-windows-x64.zip"
powershell -NoProfile -Command "Compress-Archive -Path 'dist\ToolExcel' -DestinationPath '%ZIP%' -Force" || exit /b 1
echo.
echo XONG: %ZIP%
exit /b 0
