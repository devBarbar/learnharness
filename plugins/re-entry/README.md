# Re-entry

A LearnHarness Core plugin that prompts learners to rebuild earlier reasoning chains from memory when returning to a teaching session after a break, and lets the prober cold-recheck prior chains from earlier sessions that a new goal depends on.

## Core plugin

Enable Re-entry in **Settings → Core plugins**. Writable plugin records live under `<learning data>/core-plugin-data/re-entry/`:

- `recall.jsonl` — append-only recall log.
- `state.json` — per-session pending gap and open items with frozen references.
- `settings.json` — configured gap length (12, 24, 48, or 72 hours; default 24).

## Development

In a LearnHarness checkout:

```sh
npm run sdk
npm install
npm run typecheck
npm test
npm run build
```

## License

AGPL-3.0-only.
