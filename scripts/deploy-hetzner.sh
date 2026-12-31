#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(git branch --show-current)" == main ]] || { echo "Deploy from main." >&2; exit 1; }
HOST="${HETZNER_HOST:-learnharness-vps}"
# The build prints nothing for minutes. Without this the connection dies unnoticed, and the
# finished release never goes live.
ssh() { command ssh -o ServerAliveInterval=15 -o ServerAliveCountMax=8 "$@"; }
REV="$(git rev-parse --short HEAD)"
echo "Deploying $REV to $HOST..."

ssh "$HOST" "mkdir -p ~/releases/$REV"
if ! ssh "$HOST" "test -f ~/releases/$REV/.ready"; then
  git archive HEAD | ssh "$HOST" "tar -xf - -C ~/releases/$REV"
  ssh "$HOST" "bash -se" <<REMOTE
set -euo pipefail
cd "\$HOME/releases/$REV"
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --no-audit --no-fund
npm run plugins:setup
NODE_OPTIONS="--max-old-space-size=3072" npm run build
node scripts/build-server.mjs
node scripts/smoke-server.mjs
touch .ready
REMOTE
fi

ssh "$HOST" "bash -se" <<REMOTE
set -euo pipefail
test -s "\$HOME/.local/share/learnharness/data/companion.json"
test -s "\$HOME/.local/share/learnharness/auth.json"
test -s "\$HOME/.config/learnharness/server.env"
chmod 600 "\$HOME/.config/learnharness/server.env" "\$HOME/.local/share/learnharness/auth.json"

sudo tee /etc/systemd/system/learnharness.service >/dev/null <<EOF
[Unit]
Description=Learning Harness Server
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
Type=simple
User=lh
WorkingDirectory=/home/lh/releases/$REV/.next/standalone
EnvironmentFile=/home/lh/.config/learnharness/server.env
Environment=TZ=Europe/Berlin
Environment=HOSTNAME=127.0.0.1
Environment=PORT=3180
Environment=LH_COMPANION_PORT=8448
Environment=LH_DATA_DIR=/home/lh/.local/share/learnharness/data
Environment=LH_AUTH_FILE=/home/lh/.local/share/learnharness/auth.json
Environment=PATH=/usr/local/bin:/usr/bin:/bin:/home/lh/.local/bin
ExecStart=/usr/bin/node /home/lh/releases/$REV/.next/standalone/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now learnharness.service
sudo systemctl restart learnharness.service
tailscale serve --bg --https=8448 http://127.0.0.1:3180

for i in \$(seq 1 20); do
  if curl -fsS http://127.0.0.1:3180/ >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
curl -fsS http://127.0.0.1:3180/ >/dev/null
code=\$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3180/api/mobile)
[[ "\$code" == "403" ]] || { echo "Expected 403 on unauthenticated /api/mobile, got \$code" >&2; exit 1; }

# Prune older releases so the 40 GB VPS disk never fills up: keep current + 1 previous ready release.
keep_count="\${KEEP_RELEASES:-2}"
if [[ -d "\$HOME/releases" ]]; then
  kept=0
  for dir in \$(ls -1dt "\$HOME/releases"/* 2>/dev/null || true); do
    base=\$(basename "\$dir")
    if [[ "\$base" == "$REV" ]]; then
      kept=\$((kept + 1))
      continue
    fi
    if [[ -f "\$dir/.ready" && \$kept -lt \$keep_count ]]; then
      kept=\$((kept + 1))
      continue
    fi
    echo "Pruning old release: \$dir"
    rm -rf "\$dir"
  done
fi
echo "Serving ~/releases/$REV on https://learnharness.tail945cf5.ts.net:8448"
REMOTE
