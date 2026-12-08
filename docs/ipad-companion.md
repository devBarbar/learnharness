# iPad companion

The iPad companion is a notebook on your iPad for the session open on the desktop. You write and sketch with the Apple Pencil (notes, mind maps, diagrams) or photograph paper notes. Every ink page is an endless sheet: it has no edges. **Every answer you send — multiple choice, free-form, dictated, or practice thinking — carries what changed in the notebook since your previous answer.** The teacher reads it as images. Plain chat messages never carry pages.

Free-form questions and practice problems can also be answered on the iPad: **Answer** transcribes your pages with the vision model, you correct the text, and **Send answer** submits it with the changed pages attached. Multiple-choice questions stay on the desktop.

## Setup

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

- A sheet is cut into a fixed grid of **parts**, each 1600 × 2200 units (the size of a page before sheets existed). Columns run right, rows run down, and both can be negative. Each part is a picture of its own, cropped to its ink.
- A part's picture reaches 100 units into its neighbours. A line written across a border is therefore whole in at least one picture, and can appear in two. The model is told so.
- An answer carries only the parts that changed since the last answer. Writing in one corner of a large sheet sends one picture, not the sheet.
- Pages live in `data/notebooks/<chatId>/`: `notebook.json` (pages, their parts and versions), and per part `<pageId>-p<col>_<row>.strokes.json` (its current strokes) and `<pageId>-p<col>_<row>-v<version>.png` (one immutable picture per version). A stroke is stored with the part its first point lies in. Saving uploads only the parts a change touched.
- A page written before sheets existed is kept as it was (`<pageId>.strokes.json`, `<pageId>-v<version>.png`) and becomes a sheet the next time you write on it. That save sends it once more, as part 0/0. A sheet holds at most 400 inked parts.
- At answer time the server attaches the pages and parts whose version is newer than the last version sent. It stores **references** in the answer record and marks them sent after the answer is saved. A refused answer attaches nothing.
- Image bytes are loaded only when the request is built (`toLlmMessages`). Only the **three most recent** answers that carried pages keep their images in the model context. Older ones become a one-line note, because every turn resends the history.
- If the conversation model can't read images, the answer is sent with a note instead of the images, and the card shows a warning.
- Transcription (iPad answers only) uses the **vision** model slot. It reads the changed parts, or every part of the open page when nothing changed. Its cost is not yet shown in the session's cost meter.

## Security model

- Requests arriving through Tailscale (a tailnet address, a `*.ts.net` host, or Tailscale identity headers) can reach **only** `/companion`, Next's static assets, and `/api/companion/*` (except `/api/companion/admin/*`). Everything else returns 404. See `proxy.ts` and `src/server/companion/access.ts`.
- Companion API calls need the pairing token (256-bit, stored only as a SHA-256 hash in `data/companion.json`) **and** a `Tailscale-User-Login` equal to the computer owner's login. Devices shared into your tailnet by other people are refused even if they learn the URL.
- The token travels in the QR link's URL fragment, so it never appears in server logs. The page moves it into local storage and removes it from the address bar.
- A remote caller can only touch the session the desktop currently shows. Notebook file names are strictly validated, which rules out path traversal.

## Development

`npm run dev` works too: `next.config.ts` allows `**.ts.net` as a dev origin so the page's scripts load through Tailscale. Tests: `tests/companion-notebook.test.ts`.

The ink model and the grid of parts are in `components/companion/ink.ts`. The sheet's drawing and pointer handling are in `components/companion/sheet.ts`: finished ink is drawn once into 512 px canvas tiles that are only moved while the sheet is dragged, and redrawn when the zoom changes.
