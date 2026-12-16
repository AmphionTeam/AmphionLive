#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .build
source Scripts/provider.sh
app=".build/AmphionLive.app"
stage=$(mktemp -d "$PWD/.build/compile.XXXXXXXX")
bundle="$stage/AmphionLive.app"
mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
swiftc -module-cache-path .build/Modules -swift-version 5 -target "$(uname -m)-apple-macos14.0" \
  -parse-as-library -O -whole-module-optimization Sources/*.swift "$generated/"*.swift "$upstream/ScreenFingerprint.swift" -o "$bundle/Contents/MacOS/AmphionLive"
cp Resources/voice-{start,end}.wav "$bundle/Contents/Resources/"
"${PYTHON:-python3}" Scripts/stage-portal.py "$bundle/Contents/Resources/Portal"
cp Resources/Info.plist "$bundle/Contents/Info.plist"
cp ThirdParty/OpenSkydive/LICENSE "$bundle/Contents/Resources/LICENSE-OpenSkydive.txt"
if [[ -f Resources/Orb.icns ]]; then
    cp Resources/Orb.icns "$bundle/Contents/Resources/"
    plutil -insert CFBundleIconFile -string Orb "$bundle/Contents/Info.plist"
fi
codesign --force --sign - "$bundle"
codesign --verify --strict "$bundle"
# Replace the entire generated bundle so a stale binary or signature cannot survive.
if [[ -e "$app" ]]; then mv "$app" "$stage/previous.app"; fi
mv "$bundle" "$app"
AMPHION_QUICK_TOOLS=0 "$app/Contents/MacOS/AmphionLive" --tools > .build/desktop-tools.json
AMPHION_QUICK_TOOLS=0 "$app/Contents/MacOS/AmphionLive" --tools --hosted > .build/hosted-tools.json
AMPHION_QUICK_TOOLS=0 "$app/Contents/MacOS/AmphionLive" --tools --app Chrome > .build/chrome-tools.json
AMPHION_QUICK_TOOLS=0 "$app/Contents/MacOS/AmphionLive" --tools --app Finder > .build/finder-tools.json
AMPHION_QUICK_TOOLS=1 "$app/Contents/MacOS/AmphionLive" --tools > .build/fixed-tools.json
echo "Built $app"
