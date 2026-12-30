# Hosting Learning Harness on the MacBook

> For the always-on cloud host (recommended so iPhone and iPad work while the MacBook is closed), see [Hosting on Hetzner Cloud](hetzner-host.md).

The MacBook can run as a local server. Its login agent keeps the tutor and library available with both desktop windows closed. Keep the Mac awake, signed in and on Tailscale. After a reboot, sign in again. The Mac desktop connects on loopback. Windows opens an SSH tunnel to that same listener when the app starts. Reopen the Windows app after a network interruption.

## Server

From the Mac's synced main checkout run `bash scripts/deploy-mac.sh`. This builds the committed revision outside the cloud-synced checkout, runs the server smoke test and installs the login agent. Do not start a second server against the same files.

- Live library and notebook files are in `~/.local/share/learnharness/data`. The library's external course folder was copied to `~/.local/share/learnharness/sources`. Make future edits to those Mac files. The former Windows OneDrive library is a snapshot.
- Keep provider files beside the data directory, including `auth.json`. Keep the Planner Evidence configuration in `~/.config/learnharness/server.env` with mode 600. Use the production Railway address for evidence. Claude Code runs as the signed-in Mac user.
- The process listens on 127.0.0.1 port 3180. Tailscale Serve forwards only the restricted mobile and notebook surface on HTTPS port 8448. Keep 8443 reserved for the existing unrelated service.
- Check `launchctl print gui/$(id -u)/dev.barbar.learningharness.server | grep -E "state =|pid =|working directory|path ="` (filter output so environment secrets are never printed) and `~/Library/Logs/learningharness.log`. Check the local page at http://127.0.0.1:3180 and verify a remote request to /api/mobile without a token returns 403.
- Back up the Mac data and sources together. To roll back, stop the agent before restoring a snapshot. Reconcile any newer changes first.

### Version numbers and What’s new

`changelog.json` in the repository root is the list the apps show under **What’s new**. Its newest entry is the version of the release: the Mac shows it in Settings and `ios/testflight.sh` gives it to the TestFlight build. `package.json` keeps the number of the LearnHarness release this app is built on.

Before each release, add one entry at the top in the same commit as the change:

- `version`: the next number. Count the second part up by one, so 1.10 follows 1.9.
- `date`: the release day as `YYYY-MM-DD`.
- `points`: one short sentence for each thing the learner can now do or will notice. Leave out internal work.
- `app`: set it to `true` when the change needs a new TestFlight build, which is any change under `ios/`. Leave it out otherwise.

A release with `app` goes to both the Mac and TestFlight. A release without it only needs the Mac, and paired devices show the new entry at once. `npm test` checks the order and form of the file.

### Deploying a reviewed revision

Before deploying, compare `git rev-parse 'HEAD^{tree}'` with the reviewed tree and confirm the commit matches remote main. Record the current launch agent’s working directory and retain that release with its `.ready` file. Check free space on the data volume with `df -h ~/.local/share/learnharness`. Allow room for another full release, temporary build files and continued writes to the live library. The script builds again in the final release directory. After startup verify the agent’s working directory, the endpoints above and the effective prompts in the local `/api/settings/prompts` response against the reviewed files. Enabled overrides take precedence.

### Restoring the previous server code

If the new code fails and the data is compatible with the previous version, restore the recorded working directory without a rebuild. Check that the old release still has `.ready` and `.next/standalone/server.js`. Make a backup of `~/Library/LaunchAgents/dev.barbar.learningharness.server.plist`. In a copy, restore the previous `WorkingDirectory` ending in `.next/standalone` and validate it with `plutil -lint`. Stop the current agent with `launchctl bootout gui/$(id -u)/dev.barbar.learningharness.server` and confirm it has stopped. Replace the plist with the validated copy, preserving its permissions. Run `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.barbar.learningharness.server.plist` and repeat the service checks against the previous version. Leave the live library and credentials in place.

## Desktop clients

Run these in the corresponding checkout with npm dependencies installed. The client-only configuration omits the embedded server and the standalone app updater.

Windows requires OpenSSH with the host key already verified and key-based login working. Replace the SSH destination for a different account.

```powershell
npx --no-install electron-builder --config electron-client.yml --win nsis --x64 --publish never --config.extraMetadata.learningHost=barbarahmad@macbook-air-von-barbar
```

Install the resulting setup executable under `dist/client`. Windows paths cannot be read on the Mac. Choose folders in the Mac app, paste a Mac path or copy a document through the native mobile app.

For a local Mac build run

```sh
npx --no-install electron-builder --config electron-client.yml --mac dir --arm64 --publish never
codesign -fs - --deep "dist/client/mac-arm64/Barbar Learning Harness.app"
```

Quit the old app and replace it in Applications. This build is ad hoc signed for local use.

## iPhone and iPad

Build from the Mac with the same pairing ID on future releases of this library. This keeps the original Keychain account for the two devices paired before migration. Only the MacBook hostname is used for networking. For a new, unrelated library omit the pairing ID and pair afresh.

```sh
LEARNING_HOST=macbook-air-von-barbar.tail945cf5.ts.net LEARNING_PORT=8448 \
  LEARNING_PAIRING_ID=desktop-1dnvkh1.tail945cf5.ts.net \
  BUILD_NUMBER=$(date -u +%y%m%d%H%M) bash ios/testflight.sh --upload
```

Install the new build from TestFlight. If prompted, use Settings → iPad companion → iPhone and iPad app → Get code on either desktop. Safari storage is origin-specific. For the Safari notebook, create a new QR code, scan it and replace the old Home Screen shortcut.
