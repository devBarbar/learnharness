# iPad companion

This page covers the Safari notebook. For the native iPhone and iPad app, see [Mobile lessons and practice](ios.md).

The iPad companion is a notebook on your iPad for the session open on the desktop. You write and sketch with the Apple Pencil (notes, mind maps, diagrams) or photograph paper notes. New pages have fixed edges and a permanent place in a chapter. **Every answer you send — multiple choice, free-form, dictated, or practice thinking — carries what changed in the notebook since your previous answer.** The teacher reads it as images. Plain chat messages never carry pages.

Free-form questions and practice problems can also be answered on the iPad: **Answer** transcribes your pages with the vision model, you correct the text, and **Send answer** submits it with the changed pages attached. Multiple-choice questions stay on the desktop.

For the shared MacBook server, use [Mac hosting](mac-host.md). Its dedicated port is 8448. After a host move, scan a fresh Safari pairing code and replace the old Home Screen shortcut.

## Setup for a standalone desktop

1. Install [Tailscale](https://tailscale.com) on the computer and the iPad, signed in to the **same account**. HTTPS certificates must be enabled for the tailnet (admin console → DNS → HTTPS Certificates).
2. In LearnHarness: **Settings → iPad companion**, switch it on.
3. Scan the QR code with the iPad camera and open the link in Safari, then **Share → Add to Home Screen**.

The app now runs `tailscale serve --bg --https=8443 http://127.0.0.1:<port>`. LearnHarness itself still listens only on loopback. Switching off removes **only** the 8443 entry (`tailscale serve --https=8443 off`) and invalidates the pairing. Your other `tailscale serve` routes are never touched.

While switched on, the app re-points the serve entry at its current port on every launch (the desktop picks a new port per launch). The pairing survives restarts, but the QR code is only shown again after **New code**, which also logs out the previously paired iPad.

## Using it

- Start in **Contents**. Name a chapter, choose a color and select **Create chapter**. Tap a chapter name to open its first page, or a number to go straight to that page. The contents icon returns here. In the iPhone and iPad app you can also [write the name on a page](ios.md#name-chapters-on-the-page). Safari shows such names but cannot read handwriting.
- Use **+** for each new question. Each chapter pairs pages 1 and 2, 3 and 4, and so on. Adding to another chapter or deleting an earlier page leaves the other pages in place. Deleting a chapter’s final page removes that chapter.
- Write on either side of the book. The colored underline marks the active page for undo, redo and deletion. Tap a page heading to select it. Use the page or book icon to switch between one page and a spread. Narrow screens start with one page.
- **Pencil draws, fingers move the paper.** Pinch to zoom in up to 3× and drag with a finger to move around the page. A mouse wheel or trackpad moves it too (Ctrl + wheel zooms). **Earlier notes** keeps all existing sheets at their original size, including ink outside a normal page.
- **⋯ → Finger drawing** lets one finger draw; two fingers still drag and zoom. While it is on, a hand button sits beside the tools. Tap it to switch back.
- **⋯ → Show everything** returns to the whole page or fits the ink on an earlier sheet.
- Tools: four pen colours, highlighter, stroke eraser, three widths (tap the dot), undo/redo. Pen widths belong to the sheet, so ink looks thicker when you zoom in. **⋯** also holds Add photo and Delete page. The arrows turn the pages and lead on into the previous or next chapter.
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
- The label before each picture names the page and its chapter, because a chapter's name is text and not part of the picture.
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

The name line of a page (its place, what counts as writing on it, which words new writing replaces) is in `components/companion/chapter-name.ts`. The app reads the strokes in `ios/Handwriting.swift`. When the notebook fills the iPad, the app sets `data-line` on `<html>`, and `components/companion/book.module.css` moves the page's own controls into the app's line.
