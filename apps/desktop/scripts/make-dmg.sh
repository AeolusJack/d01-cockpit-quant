#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

APP="dist/D-01 Cockpit-darwin-universal/D-01 Cockpit.app"
VERSION="$(node -p "require('./package.json').version")"
DMG="dist/D-01 Cockpit-${VERSION}-universal.dmg"

npm run package
codesign --force --deep --sign - "$APP"

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
ditto "$APP" "$STAGE/D-01 Cockpit.app"
ln -s /Applications "$STAGE/Applications"
cat > "$STAGE/安装说明.txt" <<TXT
D-01 Cockpit ${VERSION}（Intel + Apple Silicon 通用）

安装：把 D-01 Cockpit.app 拖到右侧 Applications 文件夹。
首次打开：若 macOS 提示“无法验证开发者”，在应用上右键 → 打开。
本应用未做 Apple 公证，仅供个人使用。

如果 DSH 里的 D-01 插件正在运行，本应用显示“只读”；
先停用/退出 DSH 里的 D-01，再启动本应用即可交易。
行情/合约上游接口被网络阻断时会显示 502，请检查网络或代理。
TXT

rm -f "$DMG"
hdiutil create -volname 'D-01 Cockpit' -srcfolder "$STAGE" -ov -format UDZO "$DMG"
echo "built $DMG"
