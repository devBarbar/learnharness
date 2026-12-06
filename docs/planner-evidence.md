# Planner Evidence

Planner Evidence tells a personal planner when you studied. The planner counts your active minutes and the answers you gave today and, once its bar is met, proves the study task by itself. This plugin only reports that something happened and when. No question, answer, verdict or any other transcript text leaves this computer.

## What it sends

After each saved turn, the plugin reads that session and reports three kinds of transcript events; while you write or add photos in the iPad companion notebook, it also reports throttled activity events:

| Kind | Counted for | Time |
| --- | --- | --- |
| `answer` | Each question you answered: quiz, probe, recall, explain, open questions, and questions from plugins such as Coding Questions. Right, wrong and "I don't know" all count the same. A skipped question does not count. | When you answered. |
| `conclusion` | Each practice problem that was concluded. A problem you dismissed does not count. | When it was concluded. |
| `message` | Each message you sent, including your thinking on a practice problem, a problem submission and *Next problem*. | When you sent it. |
| `activity` | iPad companion notebook page saves (ink strokes or uploaded photos), throttled to at most one event per minute. Counts toward active minutes only, not answers. | When the notebook page was saved. |

Each event is exactly three fields: an id, the kind and the time.

```json
{ "events": [{ "id": "lh:answer:chat_mvvf3o2p_d5401f77:msg_mvvn1qgz_eb7a92f6", "kind": "answer", "at": "2026-11-25T08:15:00.000Z" }] }
```

The id is built from the session id, the message id and the kind, so the same event always has the same id and the planner counts it once however often it arrives. Events are sent with their true times and are never added up here: the planner works out active time from the gaps between them.

Side questions, the teacher's messages and background work are not reported.

## Setting it up

The plugin needs two values in the server's environment. In development, put them in `.env.local` at the repository root (never in a tracked file) and restart the server:

| Variable | Purpose |
| --- | --- |
| `PLANNER_EVIDENCE_URL` | The planner's base URL, for example `https://planner.example`. Events go to `POST <url>/evidence/learning`. |
| `PLANNER_EVIDENCE_TOKEN` | The planner's evidence token, sent as `authorization: Bearer <token>`. It is never written to a file or a log by this plugin. |

Then open **Settings → Core plugins** and enable **Planner Evidence**.

Without both values the plugin does nothing. If only one is set, or the URL is not an `http(s)` URL, it says so once in the server log at startup and sends nothing.

Each request also carries this computer's time zone (`x-time-zone`), so the planner knows which day an event belongs to.

## When the planner cannot be reached

Sending happens in the background after a turn is saved; a turn never waits for the planner.

- Events that could not be sent stay pending and are retried after the next saved turn and when the server starts.
- A wrong token (`401`) or a planner without a configured token (`503`) keeps the events pending and is logged once.
- Events the planner cannot read (`400`) are logged and dropped.
- Events older than 48 hours are never sent, and pending ones are dropped at that age: the planner counts an event only on the day it happened.

Failures appear as one short line in the server log, prefixed `[planner-evidence]`.

## What is stored

Planner Evidence writes only to its own plugin data directory under `<learning data>/core-plugin-data/planner-evidence/`:

- `state.json` — the events waiting to be sent, and the ids and times of events from the last 48 hours that the planner accepted or refused, so each is sent once.

Your chats and knowledge graph are read-only to Planner Evidence and are never modified by it. Disabling it stops all sending and keeps this file.
