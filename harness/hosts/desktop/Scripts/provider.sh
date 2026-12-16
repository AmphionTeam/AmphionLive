# Sourced from the Desktop host directory. Never modify the dependency checkout.
upstream=ThirdParty/OpenSkydive/Sources/OpenGlide
if [[ ! -f "$upstream/Desktop.swift" ]]; then
    echo 'From the repository root, run git submodule update --init --depth 1 -- harness/hosts/desktop/ThirdParty/OpenSkydive' >&2
    exit 1
fi
# Keep the upstream window driver intact. Apply local identity and input guards
# to a private build copy, including when tests run concurrently with a build.
generated=$(mktemp -d "$PWD/.build/provider.XXXXXXXX")
cp "$upstream/Desktop.swift" "$upstream/SemanticTarget.swift" "$generated/"
patch -s -F 0 -p1 -d "$generated" < Patches/desktop.patch
# Only import the resampler. The remainder of AudioIO owns a speech output graph.
awk '/^@MainActor/ { exit } { print }' "$upstream/AudioIO.swift" > "$generated/PCMInput.swift"
grep -q '^final class PCMInput ' "$generated/PCMInput.swift"
native=("$generated/Desktop.swift" "$upstream/ScreenFingerprint.swift" "$generated/SemanticTarget.swift" Sources/AppProfile.swift Sources/AppControl.swift Sources/DesktopTools.swift Sources/Navigation.swift Sources/BrowserLinks.swift Sources/HandsFree.swift)
native+=(Sources/VideoPlayback.swift)
