#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .build
py="${PYTHON:-python3}"
export PYTHONDONTWRITEBYTECODE=1
"$py" -W error -m unittest discover -s ../../../model_serving/voice_control -p 'test_*.py'
"$py" -W error Tests/test_voice_probe.py
common=(-module-cache-path .build/Modules -swift-version 5 -parse-as-library -target "$(uname -m)-apple-macos14.0")
source Scripts/provider.sh
session=("${native[@]}" "$generated/PCMInput.swift" Sources/{Providers,NativeCommand,VisualPlanner,Freefall,Connection,DesktopSettings,Microphone,SpokenReply,Session}.swift)
function build_test {
    local test="$1"
    shift
    swiftc "${common[@]}" "$@" "Tests/$test.swift" -o ".build/$test"
}
build_test DesktopTests "${native[@]}"
.build/DesktopTests
build_test CapabilityTests "${native[@]}" Sources/NativeCommand.swift
.build/CapabilityTests
build_test LinkProbe "${native[@]}"
build_test PermissionTests "${native[@]}" Sources/PermissionGuide.swift Sources/OrbInstance.swift
.build/PermissionTests
build_test PlannerTests "${native[@]}" Sources/VisualPlanner.swift
.build/PlannerTests
build_test FreefallTests "${native[@]}" Sources/Freefall.swift
.build/FreefallTests
build_test SessionTests "${session[@]}" Tests/CloseFixture.swift Tests/SiteFixture.swift
AMPHION_VISION_URL=http://127.0.0.1:1/test AMPHION_VISION_MODEL=offline AMPHION_VISION_KEY='' .build/SessionTests
build_test WireTests "${session[@]}" Tests/SiteFixture.swift
"$py" Tests/test_wire.py .build/WireTests
if [[ "${RENDER:-0}" == 1 ]]; then
    build_test Render "${session[@]}" Sources/Orb.swift Sources/PermissionGuide.swift
    AMPHION_VISION_URL=http://127.0.0.1:1/test AMPHION_VISION_MODEL=offline AMPHION_VISION_KEY='' .build/Render .build

    app=.build/PortalTests.app
    mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
    "$py" Scripts/stage-portal.py "$app/Contents/Resources/Portal"
    cp Resources/Info.plist "$app/Contents/Info.plist"
    plutil -replace CFBundleExecutable -string PortalTests "$app/Contents/Info.plist"
    plutil -replace CFBundleIdentifier -string org.amphionlive.portal-test "$app/Contents/Info.plist"
    swiftc "${common[@]}" "${session[@]}" Sources/WebControls.swift Tests/PortalTests.swift -o "$app/Contents/MacOS/PortalTests"
    codesign --force --sign - "$app"
    "$app/Contents/MacOS/PortalTests"
fi
