# Mobile lessons and practice

The native iPhone and iPad app uses the running Windows app as its server. The same saved sessions, tutor, model choices and flashcard scheduler serve both clients. The phone needs Tailscale, an awake Windows PC and a running desktop app. The Mac is only needed to build releases. No offline edits are queued.

## Pair a device

1. Open Barbar Learning Harness on Windows. In Settings → iPad companion, enable the companion if needed.
2. Connect the phone or tablet to the same Tailscale account. Install Barbar Learning Harness through TestFlight.
3. In **iPhone and iPad app**, select **Get code**. Enter the eight digits in the native app and tap **Connect**. Repeat with a new code for each device. Leave Notebook pairing alone.
4. To remove an individual device locally, use the computer menu in the app and choose **Disconnect**. For a lost phone, choose **Revoke all** on Windows. This clears native grants and pending codes. It preserves the Safari notebook. Turning off the companion clears both types of access.

## Study

In **Library**, tap **New folder** to group sessions by subject. Tap the folder name to expand or collapse it. The number includes sessions in subfolders. Use the folder’s **…** menu to rename it or create a subfolder. Search matches session titles and folder paths, including collapsed folders.

Swipe left on a session or tap its title in the open lesson to **Rename session** or **Move to folder**. Choose **Unfiled** to move it back to the top level. You can also press and hold a recent session on Today or in the iPad sidebar. These changes use the same folders as Windows and leave the lesson’s recent activity date alone.

On Windows, click the open title or press **F2** to rename it. Click the folder beside the title, right-click a session and choose **Move to folder**, or drag it in the sidebar. Folder deletion stays on Windows and can also delete the sessions inside.

To delete a session, swipe left or press and hold its row in **Library**. Tap **Delete**, check the title, then confirm or cancel. Deletion is permanent across devices. Your knowledge graph stays intact.

Use **Today** for the review queue, recent lessons and suggested practice. **Library** searches saved sessions. **Progress** opens the knowledge graph and attempt history. Select an idea to see related concepts, source lessons and your next exercise. **Cards** lets you create decks, add and edit cards, and review one deck or all decks. Enable Flashcards on Windows first. On iPad the sidebar keeps recent sessions within reach. Use the gear for reading size, appearance and the confidence summary.

Open a saved lesson or use + to create a lesson or practice session. For new sessions, type your first prompt after creating the session. Use the same language you use with the desktop tutor. For a quiz, select answers, optionally explain your reasoning, and use the send arrow. Practice accepts multiple submissions until the tutor concludes the problem. Use **Next problem** to move on. **Review cards** uses the enabled Flashcards core plugin and reviews across all decks.

**Spaced reasoning** on Today uses the same queue as the desktop home screen. Tap **Start** to get one application problem, or **Resume** to continue the open review on this device. Explain your reasoning by typing or using **Write**. After the verdict, tap **Back to reviews**. **Skip until tomorrow** defers the problem without awarding credit. If another device has already changed the queue, refresh the library. An older desktop server won’t offer this feature.

The library refreshes every 12 seconds while visible. An open session checks the server every five seconds, or every two seconds while busy. Pull to refresh sooner. A stale submission is refused. Recheck drafts if you answered on another device. Avoid editing the same OneDrive-backed files from a second desktop server at the same time.

Tap **Plan** in a session with a plan to see the same live topic map as on the desktop. The yellow highlight marks the current topic. Drag to move around after zooming in, pinch or use the zoom buttons, and tap **Fit** to see the whole map again. The outline in the conversation records the plan as first presented.

Lessons, questions, practice and flashcards use bundled Markdown and KaTeX for tables, callouts and math. The app does not load embedded remote media. Saved lesson images display inline. Use the desktop for interactive demos, original file attachments, custom plugin activities, provider configuration and plugin administration.

The + beside the draft opens dictation, handwriting and text import. On-device dictation requires a supported language and microphone and speech permissions. Import text from a UTF-8 document, an unlocked PDF with selectable text or an image. Review the draft before sending. The original stays on your device. Choose files up to 20 MB, PDFs up to 250 pages and excerpts up to 30,000 UTF-16 units. The existing Safari notebook still follows the desktop window.

## Research courses

Open **Research courses** from Today or the iPad sidebar. The paired desktop runs the [research and teaching workflow](getting-started.md#learn-from-scientific-papers). You can leave the phone or tablet while it searches. Return to the course to review the findings. Tap a finding to inspect its evidence or exclude the paper. The tutor uses only verified, approved papers. For a partial result, use **Retry incomplete checks** to keep your findings and retry interrupted papers. If nothing was verified, use **Search again** to adjust the limit and retry. Choose **Approve and start course** to open one continuous Teach chat.

Tap the diagram in the opening message or **Plan** in the toolbar to expand the live map. Tell the tutor which topic to explore. Use the book button to edit your course note, review papers, or request more research. Review proposed changes before adding papers. **Cited passages** opens the saved page or section on your device. The desktop also offers the original PDF.

Open the course on any paired device to continue. Older courses start with a recap if you have previous messages. Open **Course history** to read earlier lesson chats and notes.

You can only delete course chats with their course. Deletion permanently removes linked chats, saved papers, history, and course notes across devices. If research is running, stop it or wait for it to finish.

In **Research courses**, swipe left or press and hold the course, then tap **Delete**. Choose **Delete course, keep graph** to keep all graph contributions. Choose **Delete course and graph traces** to remove the course’s contributions. Topics shared with other sessions or imported notes stay.

## Answer by hand

Tap the pencil in the toolbar or choose **Write in notebook** from the input menu. The notebook follows the lesson open in the app even if the desktop is showing a different one. Safari still follows the desktop. Both use the same saved pages. Finish saving before switching devices.

On iPad, write with Apple Pencil and move the sheet with your fingers. Enable **Finger drawing** in the **…** menu to draw by touch. This is on by default on iPhone. The speech bubble shows or hides the current question or practice problem.

- **Transcribe** saves your work and uses the desktop vision model to read changed pages, or the open page if nothing changed. This can incur model usage costs. The text is added to your draft. Correct it and tap the send arrow when ready.
- **Done** saves the pages and returns to the lesson without transcription. You can type or select a quiz answer. Changed pages go with the next quiz answer or practice submission as images when the tutor supports them. For multiple choice, choose an option even when you’ve written your reasoning.
- Plain chat messages send text only. Notebook pages stay in the shared notebook.

## Access and builds

The desktop continues to bind to loopback. Tailscale Serve forwards HTTPS on port 8443. Mobile endpoints check the owner's Tailscale login. A code is held in server memory for five minutes and at most five guesses. Each successful exchange mints a fresh random device token. The desktop stores its hash and the app stores the token in device-only Keychain. The embedded sheet requests page operations through the native app, which pins them to the selected lesson and keeps the mobile token out of JavaScript. Mobile clients receive student-facing content and cannot invoke arbitrary plugin operations. Mobile tutor messages use the same provider account and enabled tools as desktop messages.

Run `node scripts/build-ios-renderer.mjs` from the repository with npm dependencies installed before opening Xcode or copying the project to the Mac. It builds the local web assets in `ios/Renderer`. The TestFlight script runs this step automatically in a full checkout.

For development, open `ios/LearningHarness.xcodeproj` on macOS and set `LEARNING_HOST` to the Windows Tailscale DNS name without protocol or port. The target uses the existing Icon Composer file in `build/icon.icon`. For a Mac build, copy both folders including the generated renderer with that relative layout. Use LF endings for shell scripts.

```sh
LEARNING_HOST=your-pc.your-tailnet.ts.net bash ios/testflight.sh --upload
```

Omit `--upload` to export locally. The script uses Xcode, Node and existing App Store Connect and distribution signing configuration in `~/.config/learnharness` or `~/.config/ai-life-planner`. It writes archives and exports to `~/Library/Caches/learnharness-ios/releases`. No signing keys are stored in the repository. App Store Connect must have an iOS record for `dev.barbar.learnharness`.

On Windows run `npm run build`, `node scripts/build-server.mjs`, and `node scripts/smoke-server.mjs --electron` before updating the installed Electron server. The desktop server and web assets must come from the same build.
