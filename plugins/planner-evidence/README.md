# Planner Evidence

A LearnHarness Core plugin that tells a personal planner when you studied, so the planner can prove a study task by itself. After each saved turn it sends one small event for every answer you gave, every practice problem that was concluded and every message you sent: an id, the kind (`answer`, `conclusion` or `message`) and the time. No question, answer, verdict or transcript text ever leaves this computer.

## Core plugin

1. Set both values in the server's environment (in development, in `.env.local` at the repository root), then restart the server:

   ```sh
   PLANNER_EVIDENCE_URL=https://planner.example
   PLANNER_EVIDENCE_TOKEN=<the planner's evidence token>
   ```

2. Enable Planner Evidence in **Settings → Core plugins**.

Without both values the plugin does nothing. Never put the token in a tracked file.

Events are sent to `POST <PLANNER_EVIDENCE_URL>/evidence/learning`. Writable plugin records live under `<learning data>/core-plugin-data/planner-evidence/`:

- `state.json` — events waiting to be sent, and the ids of events from the last 48 hours the planner accepted or refused.

See [`docs/planner-evidence.md`](../../docs/planner-evidence.md) for what is sent and when.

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
