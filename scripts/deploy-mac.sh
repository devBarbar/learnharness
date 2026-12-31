#!/bin/bash
set -euo pipefail
umask 077
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
cd "$(dirname "$0")/.."
[[ "$(git branch --show-current)" == main ]] || { echo "Deploy from main." >&2; exit 1; }
home="$HOME/.local/share/learnharness"
envfile="$HOME/.config/learnharness/server.env"
label="dev.barbar.learningharness.server"
plist="$HOME/Library/LaunchAgents/$label.plist"
log="$HOME/Library/Logs/learningharness.log"
domain="gui/$(id -u)"
test -s "$envfile"
chmod 600 "$envfile"
mkdir -p "$home/releases" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
release="$home/releases/$(git rev-parse --short HEAD)"
if [[ ! -f "$release/.ready" ]]; then
  mkdir -p "$release"
  git archive HEAD | tar -xf - -C "$release"
  (
    cd "$release"
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --no-audit --no-fund
    npm run plugins:setup
    npm run build
    node scripts/build-server.mjs
    node scripts/smoke-server.mjs
    touch .ready
  )
fi
test -s "$home/data/companion.json"
test -s "$home/auth.json"
cat > "$plist.new" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>WorkingDirectory</key><string>$release/.next/standalone</string>
  <key>ProgramArguments</key><array>
    <string>$(command -v node)</string>
    <string>--env-file=$envfile</string>
    <string>server.js</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOSTNAME</key><string>127.0.0.1</string>
    <key>PORT</key><string>3180</string>
    <key>LH_COMPANION_PORT</key><string>8448</string>
    <key>LH_DATA_DIR</key><string>$home/data</string>
    <key>LH_AUTH_FILE</key><string>$home/auth.json</string>
  </dict>
  <key>KeepAlive</key><true/>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$log</string>
  <key>StandardErrorPath</key><string>$log</string>
</dict></plist>
EOF
plutil -lint "$plist.new"
if launchctl print "$domain/$label" >/dev/null 2>&1; then
  launchctl bootout "$domain/$label" || true
  # Wait for the previous server to release port 3180 so the first bootstrap succeeds cleanly.
  for _ in $(seq 1 20); do
    if ! launchctl print "$domain/$label" >/dev/null 2>&1 && ! lsof -iTCP:3180 -sTCP:LISTEN -t >/dev/null 2>&1; then
      break
    fi
    sleep 0.5
  done
fi
mv "$plist.new" "$plist"
launchctl bootstrap "$domain" "$plist"
curl -fsS --retry 12 --retry-delay 2 --retry-connrefused --max-time 10 http://127.0.0.1:3180/ >/dev/null
# Prune older releases so the Mac SSD never fills up: keep current + 1 previous ready release.
keep_count="${KEEP_RELEASES:-2}"
kept=0
for dir in $(ls -1dt "$home/releases"/* 2>/dev/null || true); do
  if [[ "$dir" == "$release" ]]; then
    kept=$((kept + 1))
    continue
  fi
  if [[ -f "$dir/.ready" && $kept -lt $keep_count ]]; then
    kept=$((kept + 1))
    continue
  fi
  echo "Pruning old release: $dir"
  rm -rf "$dir"
done
# The companion service resumes its own Tailscale route after startup.
echo "Serving $release"
