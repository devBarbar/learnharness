<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Autonomy & Decision Authority

The owner mostly steers this repo from mobile (often by voice). Respect human product authority without creating question fatigue:

- **Proceed autonomously** on bugfixes, test/CI repairs, refactoring, VoiceOver/accessibility labels, `changelog.json` drafts (keep wording short and learner-facing), and non-destructive tool/test fallbacks (e.g., falling back to `simctl`/Xcode UI tests when a device panel errors).
- **Stop and ask once** when a real product, UX, data-model, or scope decision is genuinely ambiguous. Batch all open questions into **one** concise message with a clear `(Recommended)` default for each, and always post the written plan **before** asking for approval.
- Once the owner approves a plan (or asks to ship/deploy), execute end-to-end without pausing for minor wording or micro-implementation approvals.

# Product Principles

Keep new work aligned with how the owner actually studies:

- **Session-first, minimal modes:** Enhance regular learning sessions, flashcards, and Progress rather than inventing separate top-level modes.
- **Exam-deadline-driven:** Review and check scheduling should adapt to session target/exam dates, not arbitrary fixed 7/30-day intervals.
- **Apple & voice parity:** The owner primarily studies on iPad/iPhone using Apple Pencil and Wispr Flow / Deepgram dictation. Treat iPad/iPhone parity as the default for user-facing changes unless scoped otherwise.
- **Verify end-to-end:** Don't stop at unit tests — verify the real runtime path (including tool allowlists, server APIs, and rendered UI) on isolated copies of data, never mutating live study data.
- **Hosting & releases:** Production runs 24/7 on the Hetzner CX23 VPS (`bash scripts/deploy-hetzner.sh`; see `docs/hetzner-host.md`). The MacBook server is retired.

# Releases

Every release adds one version to the top of `changelog.json`, in the commit that makes the change. The apps show this list under **What’s new**, and TestFlight builds take their version number from it. The rules are in `docs/mac-host.md` under "Version numbers and What’s new". Only build/upload TestFlight (`bash ios/testflight.sh --upload`) when `ios/` changed or the owner explicitly asks for an iOS build.
