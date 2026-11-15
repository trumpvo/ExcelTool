@echo off
REM ToolExcel — double-click file nay de chay (Windows)
cd /d "%~dp0"
set PYTHONUTF8=1
if not exist ".venv\Scripts\python.exe" (
    echo Chua co moi truong. Dang tao...
    python -m venv .venv || goto :err
    .venv\Scripts\python.exe -m pip install --upgrade pip
    .venv\Scripts\python.exe -m pip install -r requirements.txt || goto :err
)
.venv\Scripts\python.exe app.py
if errorlevel 1 goto :err
exit /b 0
:err
echo.
echo Co loi xay ra. Doc thong bao ben tren.
pause
exit /b 1
