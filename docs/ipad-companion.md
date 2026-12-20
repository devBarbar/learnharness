# iPad companion

This page covers the Safari notebook. For the native iPhone and iPad app, see [Mobile lessons and practice](ios.md).

The iPad companion is a notebook on your iPad for the session open on the desktop. You write and sketch with the Apple Pencil (notes, mind maps, diagrams) or photograph paper notes. Every ink page is an endless sheet: it has no edges. **Every answer you send — multiple choice, free-form, dictated, or practice thinking — carries what changed in the notebook since your previous answer.** The teacher reads it as images. Plain chat messages never carry pages.

Free-form questions and practice problems can also be answered on the iPad: **Answer** transcribes your pages with the vision model, you correct the text, and **Send answer** submits it with the changed pages attached. Multiple-choice questions stay on the desktop.

For the shared MacBook server, use [Mac hosting](mac-host.md). Its dedicated port is 8448. After a host move, scan a fresh Safari pairing code and replace the old Home Screen shortcut.

## Setup for a standalone desktop

1. Install [Tailscale](https://tailscale.com) on the computer and the iPad, signed in to the **same account**. HTTPS certificates must be enabled for the tailnet (admin console → DNS → HTTPS Certificates).
2. In LearnHarness: **Settings → iPad companion**, switch it on.
3. Scan the QR code with the iPad camera and open the link in Safari, then **Share → Add to Home Screen**.

The app now runs `tailscale serve --bg --https=8443 http://127.0.0.1:<port>`. LearnHarness itself still listens only on loopback. Switching off removes **only** the 8443 entry (`tailscale serve --https=8443 off`) and invalidates the pairing. Your other `tailscale serve` routes are never touched.

While switched on, the app re-points the serve entry at its current port on every launch (the desktop picks a new port per launch). The pairing survives restarts, but the QR code is only shown again after **New code**, which also logs out the previously paired iPad.

## Using it

- **The paper owns the screen.** One slim bar on top holds the session title, the pager and **Answer**. The drawing tools float in a pill at the bottom and step aside when a stroke comes close. The question itself is read on the desktop.
- **Pencil draws, fingers move the sheet.** One finger drags it in any direction. Two fingers zoom, from 25% to 300%. A hand resting on the glass while the Pencil writes never leaves marks and never moves the sheet. A mouse wheel or trackpad moves it too (Ctrl + wheel zooms).
- **⋯ → Finger drawing** lets one finger draw; two fingers still drag and zoom. While it is on, a hand button sits beside the tools. Tap it to switch back.
- **⋯ → Show everything** zooms out until all the ink on the sheet is on screen.
- Tools: four pen colours, highlighter, stroke eraser, three widths (tap the dot), undo/redo. Pen widths belong to the sheet, so ink looks thicker when you zoom in. **⋯** also holds Add photo and Delete page. `‹ n / m ›` steps through pages, **+** adds one, and tapping `n / m` lists them all.
- Pages autosave about a second after you stop writing. A blue dot beside the page number, and on each page in the page list, means that page changed since your last answer and goes out with the next one.
- The notebook follows the session shown on the desktop. Each session has its own notebook.
- On the desktop, answered cards show previews of the pages that answer carried. Click a preview to open it full size.

## How pages reach the model

- A sheet reaches the model as **pictures that follow the ink**. Normally that is one picture: everything on the sheet, cropped to the ink with a small margin.
- A sheet is split only when its ink is wider than 3200 units or taller than 4400 units (twice the size of a page before sheets existed). It is cut into rows from the top, and a row that is too wide into columns from the left. A row cut goes through the last blank strip between two lines that still fits; a column cut goes through the widest blank strip. Writing added below or to the right therefore leaves the earlier pictures unchanged.
- Where the ink leaves no blank strip (a large drawing), the cut is forced and the next picture repeats the last 400 units. The model is told so.
- Pictures are at most 2000 px on their long side; larger ones are scaled down.
- A changed sheet is sent again as its one picture. Of a split sheet, an answer carries only the pictures that changed, labelled "picture 2 of 3".
- Pages live in `data/notebooks/<chatId>/`: `notebook.json` (pages, their pictures and versions), `<pageId>-v<version>-<n>.png` (one immutable picture) and `<pageId>-p<col>_<row>.strokes.json` (the current strokes). Strokes are stored in a grid of **parts**, each 1600 × 2200 units, a stroke with the part its first point lies in. This grid is for storage only and has nothing to do with the pictures. Saving uploads the strokes of the parts a change touched, and the pictures it reached.
- Two older shapes are still read and take the current one the next time you write on the page: a page written before sheets existed (`<pageId>.strokes.json`, `<pageId>-v<version>.png`), and a sheet saved on 2026-12-08, when the grid parts were themselves the pictures (`<pageId>-p<col>_<row>-v<version>.png`) and cut lines of writing apart. A sheet holds at most 400 parts and 400 pictures.
- At answer time the server attaches the pages and pictures whose version is newer than the last version sent. It stores **references** in the answer record and marks them sent after the answer is saved. A refused answer attaches nothing.
- Image bytes are loaded only when the request is built (`toLlmMessages`). Only the **three most recent** answers that carried pages keep their images in the model context. Older ones become a one-line note, because every turn resends the history.
- If the conversation model can't read images, the answer is sent with a note instead of the images, and the card shows a warning.
- Transcription (iPad answers only) uses the **vision** model slot. It reads the changed pictures, or every picture of the open page when nothing changed. Its cost is not yet shown in the session's cost meter.

## Security model

- The notebook surface through Tailscale consists of `/companion`, its assets and `/api/companion/*` (except `/api/companion/admin/*`). The separate native app uses `/api/mobile` and `/api/mobile/pair` with independent credentials. See `proxy.ts` and `src/server/companion/access.ts`.
- Companion API calls need the pairing token (256-bit, stored only as a SHA-256 hash in `data/companion.json`) **and** a `Tailscale-User-Login` equal to the computer owner's login. Devices shared into your tailnet by other people are refused even if they learn the URL.
- The token travels in the QR link's URL fragment, so it never appears in server logs. The page moves it into local storage and removes it from the address bar.
- A Safari notebook caller can only touch the session the desktop currently shows. The separately paired native app can request state, pages, files and transcription for an explicitly selected lesson. It submits answers through the native mobile API. Notebook file names are strictly validated, which rules out path traversal.

## Development

`npm run dev` works too: `next.config.ts` allows `**.ts.net` as a dev origin so the page's scripts load through Tailscale. Tests: `tests/companion-notebook.test.ts`.

The ink model, the storage grid and the picture layout (`sheetPictures`) are in `components/companion/ink.ts`. The sheet's drawing and pointer handling are in `components/companion/sheet.ts`: finished ink is drawn once into 512 px canvas tiles that are only moved while the sheet is dragged, and redrawn when the zoom changes.
