# Mobile lessons and practice

The [Hetzner host](hetzner-host.md) serves the iPhone and iPad app and both desktops over Tailscale. You can close the desktop windows. The app keeps unsent drafts on the device and needs a connection to submit them.

## Pair a device

1. Open Barbar Learning Harness on either desktop. In Settings → iPad companion, enable the companion if needed.
2. Connect the phone or tablet to the same Tailscale account. Install Barbar Learning Harness through TestFlight.
3. In **iPhone and iPad app**, select **Get code**. Enter the eight digits in the native app and tap **Connect**. Repeat with a new code for each device. Leave Notebook pairing alone.
4. To remove an individual device locally, open **Study settings** and choose **Disconnect** under **Paired computer**. For a lost phone, choose **Revoke all** on Windows. This clears native grants and pending codes. It preserves the Safari notebook. Turning off the companion clears both types of access.

## Shared settings

Open the gear on iPhone or **Settings** in the iPad sidebar. Under **Reading**, choose System, Light or Dark and drag the slider to preview lesson text from 85% to 150%. Choose **All settings** to manage the rest. On a phone or narrow iPad, use the section menu at the top. On a wide screen use the sidebar. Changes are saved on the paired host. Reopen All settings after a server restart or after an hour. Each paired native device has permission to manage providers, file access, prompts, plugins and pairing. Only pair devices you trust. **Revoke all** includes the device you are using. Disabling the companion ends remote access until you turn it back on from a desktop.

**General** includes iPhone and iPad reading preferences. The quick controls under **Study settings** use the same values. **Keyboard** configures the desktop shortcuts. Use a hardware keyboard or enter a binding such as `mod+k` using the touch keyboard. The first existing desktop shortcut map seeds the shared shortcuts. Reading preferences initially use existing mobile choices where available. Desktop themes affect the shared settings page. Native lessons keep the mobile appearance and text sizing controls.

Actions that require the desktop, including browser sign-in on the host, opening local folders and restarting the app, still use the desktop. Provider keys stay on the paired host. Community plugins that use custom backend operations outside the settings interface may require desktop setup.

## Usage

On iPhone or iPad with TestFlight 1.11 or later, open the gear, choose **All settings**, then select **Usage** from the section menu or sidebar. Reopen All settings after the server updates. Switch between **Cost** and **Tokens** and choose 7, 30 or 90 days. Under **Folders** or **Sessions**, tap a session title to expand its lifetime estimate. Use the refresh button for recent activity. [API estimates](compaction-accounting.md#spending) include supported subscription and CLI calls.

## Study

If Antigravity asks for Google account verification, your last message stays in the session. Tap **Change tutor**, choose a model under a different provider, tap **Save**, then **Try again**. From the notebook, return to the lesson first. To keep using Antigravity, complete [verification on the server](hetzner-host.md#antigravity-on-the-vps) before trying again.

New sessions get [their name and folder from the tutor](getting-started.md#names-and-folders). What you change yourself stays. To add a folder of your own, tap **New folder** in **Library**. Tap the folder name to expand or collapse it. The number includes sessions in subfolders. Use the folder’s **…** menu to rename it or create a subfolder. Search matches session titles and folder paths, including collapsed folders.

Swipe left on a session or tap its title in the open lesson to **Rename session** or **Move to folder**. Choose **Unfiled** to move it back to the top level. You can also press and hold a recent session on Today or in the iPad sidebar. These changes use the same folders as Windows and leave the lesson’s recent activity date alone.

On Windows, click the open title or press **F2** to rename it. Click the folder beside the title, right-click a session and choose **Move to folder**, or drag it in the sidebar. Folder deletion stays on Windows and can also delete the sessions inside.

To delete a session, swipe left or press and hold its row in **Library**. Tap **Delete**, check the title, then confirm or cancel. Deletion is permanent across devices. Your knowledge graph stays intact.

**Today** starts with [what to do next](getting-started.md#what-to-do-next). Use **More ways to practise** to choose a problem, mixed practice, card review or reasoning review. On iPad, practice choices appear beside the sidebar. Recent sessions move back to Today when you hide it. **Library** searches saved sessions and folders. The app picks their cover illustrations locally.

**Progress** shows every subject, session, topic and idea in [one sky](getting-started.md#your-sky). Tap **Replay** to watch it grow, or drag the handle on the rim to move through dates. Tap a subject to move closer, then a session. Tap an idea to see related concepts, source lessons and your next exercise. Tap a row comparing **First try** with **Later** to see when you answered. **Solved alone** means the later attempt was graded independent.

**Cards** shows how many cards are due across all decks. Tap a deck to see its cards, or use its **…** menu to review that deck or add a card. Search includes deck names, questions and answers. Choose **Show answer** to rate your own answer and see the next intervals. **AI review** uses the configured speech and grading services and may incur charges. Enable Flashcards under **Core plugins** first.

Forgot the concept? After **Show answer**, tap **Explain this concept**. The card counts as **Again** and opens a new lesson with the question and answer already included. The tutor follows the language of the original lesson or notes, falling back to the card when needed. Go back to continue reviewing the same deck. Retrying a failed start keeps the original rating. The lesson stays in your library and uses your usual tutor model.

**What’s new** in Study settings lists [what each version added](getting-started.md#whats-new) beside the installed version. The app includes the release notes for that build and checks for newer ones on the server.

Open a saved lesson or tap **+** to start one. Write one sentence about what you want to be able to do and tap **Start**. That sends your sentence, and the first question arrives by itself. If sending fails, your sentence waits in the lesson’s text field. Open **Options** to choose lesson or practice, target date, tutor model, folder and sources. Turn on **Set a target date** for an exam, or leave it off for open-ended study. Change the date in the lesson’s **Progress** sheet. Successes and misses adjust the next check, with a final attempt the day before the target. Use the same language you use with the desktop tutor. For a quiz, select answers, optionally explain your reasoning, and use the send arrow. Tap **Confidence** to choose a percentage or **Clear** to leave it unset. Practice accepts multiple submissions until the tutor concludes the problem. Use **Next problem** to move on. **Review cards** uses the enabled Flashcards core plugin and reviews across all decks.

Choose **Tutor model** under **Options** when creating a session or tap the open session’s title to change it. Select a model, choose a **Thinking** level if offered, and tap **Save**. This changes only that session across devices. The desktop defaults stay the same.

For [Antigravity](hetzner-host.md#antigravity-on-the-vps), search for **antigravity** in **Tutor model** and select a model under that provider. The host checks your available models when you open the picker. If the first check after a restart is slow, reopen the picker in a few seconds. For a fresh check, open **All settings → Providers → External CLI → Antigravity (ACP) → Check again**. Antigravity is available for regular lessons and practice. Research courses require a tutor that supports the independent paper check.

Tap **Listen** below a tutor reply. Use the controls above the composer to pause, resume or stop. To hear new replies automatically while a lesson is open, tap its title and switch on **Read new replies aloud**. This follows the shared **Read aloud** switch, which defaults to off. The server uses the desktop speech service, voice, instructions and playback speed. New audio may incur OpenAI charges. The language follows the tutor’s text, independently of dictation. Cached replies keep their recorded voice. If a saved script was translated into another language, tapping **Listen** generates a new recording.

**Reasoning review** under **More ways to practise** uses the same [queue](spaced-reasoning.md) as the desktop. It gives you one application problem, or continues the one you started. Explain your reasoning by typing or using **Write**. After the verdict, tap **Back to reviews**. **Skip until tomorrow** below the open problem defers it without awarding credit. If another device has already changed the queue, refresh the library.

### Drafts and Try again

What you type, choose and rate stays on this device until it is sent, for each question, also after you close the app. When you send, the keyboard and the text field stay. Whatever you type or dictate while the tutor works becomes your next draft. On iPad scrolling leaves the keyboard open, so use the keyboard’s own key to hide it. On iPhone drag down.

If the connection drops while you send, the app checks whether your message arrived and puts it back in the text field only if it didn’t. If the tutor stops before replying, your message is already saved. Tap **Try again** and the tutor continues from it. You don’t answer twice.

**I don’t know** sends what you had written along and counts as 0%.

The library refreshes every 12 seconds while visible. An open session checks the server every five seconds, or every two seconds while busy. Pull to refresh sooner. An answer is refused if another question is open by then. Recheck drafts if you answered on another device. The paired server holds the live files.

Tap **Plan** in a session with a plan to see the same live topic map as on the desktop. The yellow highlight marks the current topic. Drag to move around after zooming in, pinch or use the zoom buttons, and tap **Fit** to see the whole map again. The outline in the conversation records the plan as first presented.

Lessons, questions, practice and flashcards use bundled Markdown and KaTeX for tables, callouts and math. Mermaid diagrams, the tutor’s figures and saved lesson images display inline. Interactive demos run inside the lesson. Tap **Full screen** below a demo for more room. It starts again from the beginning there. Each demo runs in its own frame without access to the lesson, the pairing or the server. The app does not load remote media in tutor text. Use the desktop for original file attachments and custom plugin activities.

Tap the microphone beside the draft to dictate, in the lesson or in the notebook. It needs no keyboard and goes on when you open or close the notebook. Tap it again to stop, or tap **Send**, which waits for your last words. If the server uses [Deepgram for dictation](getting-started.md#dictation), your words appear phrase by phrase. **DE** or **EN** beside the microphone is the language you speak in this session. Tap it to change it. The session keeps it, and a session you haven’t dictated in yet starts with the one you picked last. Before your first pick, the language chosen in server settings counts. The audio goes from your device straight to Deepgram with a token that soon expires, never the key. If the connection drops, the app keeps the recording and sends the missing part again. If it can’t reconnect, it says so and keeps the words it has. With any other engine the device recognizes your speech itself, in its own language. That needs a supported language and permission for speech recognition, and the words appear when you stop. A phone call, or leaving the app, ends the recording.

The **+** button in the draft tools opens handwriting and text import. Import text from a UTF-8 document, an unlocked PDF with selectable text or an image. Review the draft before sending. The original stays on your device. Choose files up to 20 MB, PDFs up to 250 pages and excerpts up to 30,000 UTF-16 units. The existing Safari notebook still follows the desktop window.

## Session progress

Tap the chart in a lesson to check your progress, pause or resume the lesson in **Continue learning**, or take a due check. **Take the check** also works while a question is open. The question is [set aside](getting-started.md#what-to-do-next) and comes back afterwards. If the target date has passed, tap **Keep reviewing without a date** to go on. Today offers a due check on its card. In **Progress**, choose a subject, a session and then a topic to see dated attempts, credit, confidence when available, and change since the first independent attempt. The server calculates these from your saved answers and tutor feedback. [How checks work](getting-started.md#session-progress).

Under **Teaching experiment**, use the **Method** menu to [compare teaching methods](getting-started.md#compare-teaching-methods) or choose the approach you want for new topics. The selection follows this session between iPhone, iPad and desktop.

Use **Cards** for review. Progress shows the last 14 study days of reviews and how many active cards you last rated Again. Existing course conversations and their papers remain accessible through the library.

## Answer by hand

Tap **Write** next to the draft tools on iPhone or in the toolbar on a wide iPad. You can also choose **Write in notebook** from the input menu. The notebook follows the lesson open in the app even if the desktop is showing a different one. Safari still follows the desktop. Both use the same saved pages. Finish saving before switching devices.

The notebook opens on the page you last wrote on. A new lesson starts with an empty page in an untitled chapter. **+** adds a page to the open chapter. The arrows turn the pages and lead on into the previous or next chapter. **Contents** lists the chapters with their pages and creates a chapter in a color you choose. **Earlier notes** keeps your existing endless sheets. See [notebook controls](ipad-companion.md#using-it).

In a roomy iPad window the page fills the available space. One line at its top holds **Done**, Contents, the arrows, **+**, the draft of your answer, **Send**, the question, **Transcribe** and the **⋯** menu. You see one page upright and two sideways. **Single page** and **Facing pages** in the **⋯** menu switch between them. A single page sideways is as wide as the screen, and you move it with a finger. On iPhone and in smaller iPad windows, the controls stay in bars above the page.

On iPad, write with Apple Pencil and move the sheet with your fingers. Enable **Finger drawing** in the **⋯** menu to draw by touch. This is on by default on iPhone. The speech bubble shows or hides the card with the current question or practice problem. If a question is waiting, the card is already open when you open the notebook. It steps aside while Contents or the **⋯** menu is open. Drag the handle to move it, or tap the chevron to collapse it. On iPhone and in small windows, tap the question strip to open it.

The field above the page is the draft of your answer. Tap it, start your dictation keyboard, for example Wispr Flow, and write while it records. The microphone at its end works without a keyboard. The cursor goes to the end of the draft, and a second tap places it elsewhere. Writing, changing pens and turning pages leave the keyboard open. A keyboard you opened in the lesson moves along into the notebook and back, so a running recording goes on. The page keeps its size: a docked keyboard covers its lower end, and you push the page up with one finger, or with two while finger drawing is on. The button beside the field hides the keyboard.

- **Send** saves your last strokes and sends the changed pages together with your draft. Handwriting alone is enough for a written question or a practice problem, and the lesson then shows “Handwritten answer”. For multiple choice, choose an option on the card. You stay on the page. The card shows that the tutor is reading, then the feedback, then the next question. You can also set your confidence or tap **I don’t know** there.
- If the pages can’t be used, the app says why and sends nothing. That happens when no page changed, a picture is missing or the tutor model can’t read images.
- If the tutor can’t read a line, it asks you to write it again.
- A check starts on a new page if the open one already has writing. The old page stays as it is.
- **Transcribe** saves your work and uses the desktop vision model to read changed pages, or the open page if nothing changed. This can incur model usage costs. The text is added to your draft, below what you said or typed. Correct it and tap the send arrow when ready.
- **Done** saves the pages and returns to the lesson without sending. Changed pages go with your next answer or practice submission as images when the tutor supports them. The lesson shows how many.
- Plain chat messages send text only. Notebook pages stay in the shared notebook.

### Name chapters on the page

Write the chapter's name on the faint line at the top of a page. When the pen has rested for 1.5 seconds, printed text replaces your handwriting and the name appears in **Contents**.

- On the first page of a chapter this renames the chapter. On a later page a new chapter starts, and the pages after it move along.
- To correct a word, write over it, or tap the name and type it. Writing beside the name adds to it.
- **Undo** brings back your handwriting and the old name. If you erase the name, the page joins the chapter before it. The first chapter becomes untitled.
- A page that already had writing at its top has no name line until you erase that writing.

The iPad or iPhone reads the name itself, in German and English. No model is called, so it costs nothing. From iOS 27 and iPadOS 27 on it gets more words right than before. The tutor receives the name as text with the page.

## Access and builds

The paired server binds to loopback. Tailscale Serve forwards mobile HTTPS on port 8448 (the unconfigured default is 8443). Mobile endpoints check the owner's Tailscale login. A code is held in server memory for five minutes and at most five guesses. Each successful exchange mints a fresh random device token. The desktop stores its hash and the app stores the token in device-only Keychain. The embedded sheet requests page operations through the native app, which pins them to the selected lesson and keeps the mobile token out of JavaScript. The native settings view uses a separate, temporary HTTP-only cookie and an allowlist of settings routes. Each request checks that the device is still paired. The Safari notebook grant cannot open settings. Mobile tutor messages use the same provider account and enabled tools as desktop messages.

Run `node scripts/build-ios-renderer.mjs` from the repository with npm dependencies installed before opening Xcode or copying the project to the Mac. It builds the local web assets and copies the release notes into `ios/Renderer`. The TestFlight script runs this step automatically in a full checkout.

For development, open `ios/LearningHarness.xcodeproj` on macOS and set `LEARNING_HOST` to the paired server’s Tailscale DNS name without protocol or port and set LEARNING_PORT to 8448. The target uses the existing Icon Composer file in `build/icon.icon`. For a Mac build, copy both folders including the generated renderer with that relative layout. Use LF endings for shell scripts.

```sh
bash ios/testflight.sh --upload
```

Omit `--upload` to export locally. The build takes its version number from the newest entry in `changelog.json` and its build number from the date. The script uses Xcode, Node and existing App Store Connect and distribution signing configuration in `~/.config/learnharness` or `~/.config/ai-life-planner`. It writes archives and exports to `~/Library/Caches/learnharness-ios/releases`. No signing keys are stored in the repository. App Store Connect must have an iOS record for `dev.barbar.learnharness`.

Use the client-only builds in [Mac hosting](mac-host.md) on both desktops.
