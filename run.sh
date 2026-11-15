#!/bin/bash
# ToolExcel — chay tren macOS/Linux (dev)
cd "$(dirname "$0")" || exit 1
export PYTHONUTF8=1
[ -d .venv ] || { python3 -m venv .venv && .venv/bin/pip install -r requirements.txt; }
exec .venv/bin/python app.py
