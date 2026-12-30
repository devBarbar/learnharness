#!/bin/bash
set -euo pipefail
export PATH="/opt/homebrew/bin:$PATH"
cd "$(dirname "$0")"
if [[ -f ../scripts/build-ios-renderer.mjs ]]; then
  (cd .. && node scripts/build-ios-renderer.mjs)
fi
for asset in prose.html prose.js plan.html plan.js katex.min.css; do
  [[ -s "Renderer/$asset" ]] || { echo "Run node scripts/build-ios-renderer.mjs before copying ios to the Mac."; exit 1; }
done
LEARNING_HOST=${LEARNING_HOST:-learnharness.tail945cf5.ts.net}
[[ "$LEARNING_HOST" =~ ^[a-z0-9.-]+\.ts\.net$ ]] || exit 2
LEARNING_PORT=${LEARNING_PORT:-8448}
LEARNING_PAIRING_ID=${LEARNING_PAIRING_ID:-desktop-1dnvkh1.tail945cf5.ts.net}
[[ "$LEARNING_PORT" =~ ^[1-9][0-9]{3,4}$ && "$LEARNING_PORT" -ge 1024 && "$LEARNING_PORT" -le 65535 ]] || exit 2
[[ "$LEARNING_PAIRING_ID" =~ ^[a-z0-9.-]+\.ts\.net$ ]] || exit 2
CACHE="$HOME/Library/Caches/learnharness-ios"
CONFIG="$HOME/.config/learnharness"
SHARED="$HOME/.config/ai-life-planner"
API="$CONFIG/asc-api-key/config.json"
BASE="$CONFIG/ios-signing/manifest.json"
[[ -f "$API" ]] || API="$SHARED/asc-api-key/config.json"
[[ -f "$BASE" ]] || BASE="$SHARED/ios-signing/manifest.json"
read_field() { node -e 'process.stdout.write(require(process.argv[1])[process.argv[2]])' "$1" "$2"; }
KC=$(read_field "$BASE" keychainPath)
security unlock-keychain -p "$(cat "$(dirname "$KC")/keychain.pass")" "$KC"
node provision.mjs
MANIFEST="$CONFIG/ios-signing/manifest-appstore.json"
TEAM=$(read_field "$MANIFEST" teamId)
CERT=$(read_field "$MANIFEST" codeSignIdentity)
PROFILE=$(node -p 'require(process.argv[1]).targets["dev.barbar.learnharness"].name' "$MANIFEST")
BUILD=${BUILD_NUMBER:-$(date -u +%y%m%d%H%M)}
# TestFlight shows the number of the newest version in the changelog.
VERSION=1.0
if [[ -f ../changelog.json ]]; then
  VERSION=$(node -p 'require(process.argv[1]).versions[0].version' "$PWD/../changelog.json")
fi
[[ "$VERSION" =~ ^[1-9][0-9]*\.[0-9]+$ ]] || { echo "changelog.json needs a version like 1.10 at the top."; exit 2; }
OUT="$CACHE/releases/$BUILD"
mkdir -p "$OUT"
xcodebuild -project LearningHarness.xcodeproj -scheme LearningHarness -destination 'generic/platform=iOS' \
  -configuration Release -derivedDataPath "$CACHE/DerivedData" -archivePath "$OUT/App.xcarchive" \
  LEARNING_HOST="$LEARNING_HOST" LEARNING_PORT="$LEARNING_PORT" LEARNING_PAIRING_ID="$LEARNING_PAIRING_ID" \
  MARKETING_VERSION="$VERSION" CURRENT_PROJECT_VERSION="$BUILD" CODE_SIGN_STYLE=Manual \
  DEVELOPMENT_TEAM="$TEAM" CODE_SIGN_IDENTITY="$CERT" PROVISIONING_PROFILE_SPECIFIER="$PROFILE" archive
cat > "$OUT/Export.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>method</key><string>app-store-connect</string>
<key>signingStyle</key><string>manual</string>
<key>teamID</key><string>$TEAM</string>
<key>signingCertificate</key><string>$CERT</string>
<key>manageAppVersionAndBuildNumber</key><false/>
<key>provisioningProfiles</key><dict><key>dev.barbar.learnharness</key><string>$PROFILE</string></dict>
</dict></plist>
EOF
xcodebuild -exportArchive -archivePath "$OUT/App.xcarchive" -exportPath "$OUT/export" -exportOptionsPlist "$OUT/Export.plist"
echo "Exported $OUT/export/LearningHarness.ipa"
if [[ "${1:-}" == "--upload" ]]; then
  export API_PRIVATE_KEYS_DIR="$(dirname "$(read_field "$API" keyPath)")"
  xcrun altool --upload-app -f "$OUT/export/LearningHarness.ipa" -t ios \
    --apiKey "$(read_field "$API" keyId)" --apiIssuer "$(read_field "$API" issuerId)"
fi
