#!/bin/bash
# Đóng gói ToolExcel thành .app chạy trên macOS (kiến trúc của máy build: arm64 hoặc x86_64).
# Dùng: scripts/build_macos.sh [phiên-bản]
# Kết quả: dist/ToolExcel-<ver>-macos-<arch>.zip  (và dist/ToolExcel.app đã ký ad-hoc, giải nén từ zip)
set -euo pipefail
cd "$(dirname "$0")/.."
VER="${1:-0.1.0}"
ARCH="$(uname -m)"
export TOOLEXCEL_VERSION="$VER"
rm -rf build dist
.venv/bin/pyinstaller packaging/ToolExcel.spec --noconfirm --distpath dist --workpath build

# Ký và đóng zip ở thư mục tạm NGOÀI dự án: thư mục như ~/Documents (iCloud/Finder) cứ gắn lại
# xattr com.apple.FinderInfo vào .framework làm codesign từ chối.
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
ditto --noextattr --noqtn dist/ToolExcel.app "$STAGE/ToolExcel.app"
find "$STAGE/ToolExcel.app" -exec xattr -d com.apple.FinderInfo {} \; 2>/dev/null || true
codesign --force --deep --sign - "$STAGE/ToolExcel.app"      # ad-hoc: bắt buộc để arm64 chạy được
codesign --verify --deep --strict "$STAGE/ToolExcel.app"
ZIP="dist/ToolExcel-${VER}-macos-${ARCH}.zip"
ditto -c -k --keepParent "$STAGE/ToolExcel.app" "$ZIP"
rm -rf dist/ToolExcel.app dist/ToolExcel
ditto -x -k "$ZIP" dist/
echo "Xong: $ZIP"
