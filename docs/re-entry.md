# Re-entry

Re-entry helps you check that earlier reasoning still holds when you come back to a lesson after a break, or when a new lesson builds on something you learned in an earlier session.

## What it does

- **Returning after a break:** When you return to a teaching session after a gap longer than your configured threshold (24 hours by default), the teacher briefly reminds you where the lesson stood and asks you to rebuild one or two earlier reasoning chains from this session from memory before moving on. Questions are open-ended (`ask_user_question` with no options), so you can type your answer or write it by hand on the iPad companion. You can always skip.
- **Starting a new session:** While probing a new session, the prober can inspect reasoning chains from your earlier teaching sessions (excluding imported notes). Only if the new goal depends on one of them, it may ask you to rebuild up to two chains cold before treating them as held.
- **Prioritizing what to check:** Earlier chains are ordered so items you skipped at the last re-entry come first, followed by chains previously missed or partial, never-asked chains where an earlier check was fragile (wrong, "I don't know", or confidence below 60%), remaining never-asked chains oldest first, and chains that previously held least recently checked first.
- **Compact transcript results:** Each recorded check appears inline in the transcript with its outcome (`Held`, `Partial`, `Missed`, or `Skipped`), the conclusion name, and any short note.

Your answer is compared with the chain stored in your knowledge graph. That reference is fixed before the question is asked, and the plugin reads your answer from the transcript itself, so neither side can be adjusted afterwards.

Re-entry runs in teaching sessions only (not practice sessions).

## Switching it on

1. Open **Settings → Core plugins**.
2. Enable **Re-entry**.
3. Open **Re-entry**'s settings page to change the **Gap length** (`12`, `24`, `48`, or `72` hours; default `24`).

Disabling Re-entry stops it from adding instructions or tools to future turns and keeps its saved records intact.

## What is stored

Re-entry writes only to its own plugin data directory under `<learning data>/core-plugin-data/re-entry/`:

- `recall.jsonl` — append-only log of recorded re-entry checks (format version, timestamp, session id, agent, trigger, gap hours for resume, item id, chain id, frozen conclusion and premises reference, answered question tool-call id, answer text plus whether it came from the iPad and whether notebook pages were attached, outcome, and optional note).
- `state.json` — per-session tracking of unhandled gaps and currently open re-entry items with their frozen references.
- `settings.json` — your selected gap length.

Your chats and knowledge graph are read-only to Re-entry and are never modified by it.
