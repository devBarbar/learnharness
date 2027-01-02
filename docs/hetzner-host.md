# Hosting Learning Harness on Hetzner Cloud

An always-on Ubuntu VPS on Hetzner Cloud (`cx23`, 2 vCPU, 4 GB RAM, 40 GB NVMe, Falkenstein `fsn1`) hosts the Learning Harness server 24/7 so iPhone, iPad, Mac, and Windows devices do not depend on the MacBook being awake.

## Architecture & Security

- **Server:** Hetzner Cloud `cx23` (`learnharness`), Ubuntu 24.04 LTS, Node.js 24 LTS, Claude Code CLI (`/usr/local/bin/claude`), dedicated non-root user `lh`.
- **Firewall (`learnharness-fw`):** Only key-only SSH (TCP `22`) and Tailscale WireGuard (UDP `41641`) are open publicly. No public HTTP/HTTPS ports are exposed.
- **Tailscale:** Joined as `learnharness.tail945cf5.ts.net` (`--operator=lh --ssh`). `tailscale serve` forwards HTTPS port `8448` to `127.0.0.1:3180`, preserving `Tailscale-User-Login` identity enforcement in `proxy.ts`.
- **Live data on VPS:**
  - Library & notebooks: `/home/lh/.local/share/learnharness/data`
  - External course folders: `/home/lh/.local/share/learnharness/sources` (also symlinked at `/Users/barbarahmad/.local/share/learnharness/sources` so existing Mac source paths keep working transparently)
  - Provider keys: `/home/lh/.local/share/learnharness/auth.json` (mode `0600`)
  - Extra server env (Planner Evidence, etc.): `/home/lh/.config/learnharness/server.env` (mode `0600`)
  - Releases: `/home/lh/releases/<short-sha>` with `.ready` marker
- **Systemd service:** `learnharness.service` runs `/home/lh/releases/<short-sha>/.next/standalone/server.js` bound strictly to `127.0.0.1:3180`.

## Deploying a new revision from `main`

From a clean local checkout on `main` with SSH alias `learnharness-vps` configured:

```sh
bash scripts/deploy-hetzner.sh
```

The script:
1. Confirms the local checkout is on `main` and streams `git archive HEAD` to `/home/lh/releases/<short-sha>`.
2. Runs `npm ci`, `npm run plugins:setup`, `npm run build`, `node scripts/build-server.mjs`, and `node scripts/smoke-server.mjs` on the VPS (reusing an existing `.ready` release if unchanged).
3. Updates `/etc/systemd/system/learnharness.service`, restarts `learnharness.service`, verifies `tailscale serve --bg --https=8448 http://127.0.0.1:3180`, checks `http://127.0.0.1:3180/`, and verifies unauthenticated `/api/mobile` returns `403`.

## Checking status & logs

```sh
ssh learnharness-vps 'systemctl status learnharness.service --no-pager'
ssh learnharness-vps 'journalctl -u learnharness.service -n 100 --no-pager'
ssh learnharness-vps 'tailscale serve status'
```

## Rolling back to a previous release

Previous releases remain under `/home/lh/releases/<old-sha>` with their `.ready` markers. Point `WorkingDirectory` and `ExecStart` in `/etc/systemd/system/learnharness.service` back to `/home/lh/releases/<old-sha>/.next/standalone`, then reload and restart:

```sh
ssh learnharness-vps 'sudo systemctl daemon-reload && sudo systemctl restart learnharness.service'
```

## Claude Code subscription auth on the VPS

`claude-code` runs as user `lh` on the VPS using your Claude subscription:

```sh
ssh -t learnharness-vps 'claude auth login'
# or verify status:
ssh learnharness-vps 'claude auth status'
```

Credentials persist under `/home/lh/.claude` across deployments and reboots.

## Antigravity on the VPS

The [Antigravity integration](antigravity-acp.md) runs Google's unmodified CLI as `lh`. The binary and its sign-in live outside the release directory. No Google credentials belong in Learning Harness, its environment file or the iOS app.

On a new host, install [Google's Linux CLI](https://antigravity.google/docs/getting-started/?tab=cli) as `lh` in `~/.local/bin/agy`. Set `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true` in `~/.config/learnharness/server.env` and restart the service once after changing that file. This makes the background service use the same headless sign-in as the SSH terminal even when a D-Bus session is present. Without it, SSH can report a successful login while the server finds no models.

To sign in or renew access, use [Google's SSH sign-in](https://antigravity.google/docs/install/) and enter the one-time code only in the CLI prompt.

```sh
ssh -t learnharness-vps 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true ~/.local/bin/agy login --no-browser'
ssh learnharness-vps 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true ~/.local/bin/agy login --status'
```

Enable **Settings → Providers → External CLI → Antigravity (ACP)**. Use **Check again** to verify the running server reports a model count. This check sends no lesson or prompt. Existing defaults and paired devices stay unchanged. See [choosing a tutor on iOS](ios.md#study).

Google can ask for account verification even when **Check again** lists models and the CLI reports a signed-in account. Run a small test in a private terminal to get Google's verification link from the official CLI. The test can use model quota. Keep the link private.

```sh
ssh learnharness-vps 'cd /tmp && AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true AGY_CLI_DISABLE_AUTO_UPDATE=true ~/.local/bin/agy --sandbox --no-server --model gemini-4-neon -p "Reply only OK without using any tools."'
```

Complete the Google prompt in your browser, then tap **Try again** in the lesson. The app keeps the original answer and waits for you to retry.

## Desktop & iOS clients

- **iPhone & iPad (TestFlight):** Build from the Mac keeping the original `LEARNING_PAIRING_ID` so existing Keychain pairing stays intact:

```sh
LEARNING_HOST=learnharness.tail945cf5.ts.net LEARNING_PORT=8448 \
  LEARNING_PAIRING_ID=desktop-1dnvkh1.tail945cf5.ts.net \
  BUILD_NUMBER=$(date -u +%y%m%d%H%M) bash ios/testflight.sh --upload
```

- **Mac desktop app:** Build the client with the SSH alias, so it uses the key and host key from `~/.ssh/config`. The app opens its own tunnel when it starts. Reopen it after the connection was lost, for example after a long sleep.

```sh
npx --no-install electron-builder --config electron-client.yml --mac dir --arm64 --publish never \
  --config.extraMetadata.learningHost=lh@learnharness-vps
codesign -fs - --deep "dist/client/mac-arm64/Barbar Learning Harness.app"
```

- **Windows desktop app:** Build it as in [Mac hosting](mac-host.md#desktop-clients) with the same `learningHost`. The PC needs the alias, the key and a verified host key.
- **Browser:** Open a tunnel with `ssh -N -L 3180:127.0.0.1:3180 learnharness-vps` and go to http://127.0.0.1:3180.
