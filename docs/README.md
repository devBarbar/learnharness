# Documentation

## User guides

- [Session progress](getting-started.md#session-progress) and [learning evidence](learning-measurement.md) — start with a goal and read results across devices.

- [iPhone and iPad](ios.md) — pair the native app, resume lessons and practice over Tailscale.

- [Getting started](getting-started.md) — connections, models, sessions, dictation, files, and notes imports.
- [Keyboard shortcuts](keyboard.md) — defaults, rebinding, and navigation.
- [Claude Code](claude-code.md) — use an installed CLI and troubleshoot its connection.
- [Custom and local models](custom-providers.md) — configure an OpenAI-compatible endpoint.
- [Context, caching, and costs](compaction-accounting.md) — understand the session meters and advanced cache preferences.
- [Learning-data skill](../skills/learnharness/SKILL.md) — a read-only guide and standalone readers for local learning records.

## Development and maintenance

- [Development](development.md) — setup, configuration, safe local work, debugging, and checks.
- [Architecture](architecture.md) — runtime flows, storage, and integration boundaries.
- [Prompt composition](../src/agent/prompts/README.md) — source fragments and user overrides.
- [Tool-content recovery](tool-content-recovery.md) — display-only recovery of model-authored escaping defects.
- [Desktop builds and releases](desktop-release.md) — packaging, release gates, and updates.
- [Hosting on Hetzner Cloud](hetzner-host.md) — always-on Linux VPS over Tailscale, systemd deployment, and TestFlight targeting.
- [Hosting on MacBook](mac-host.md) — local MacBook server hosting, rollback, and client builds.

## Teaching method

[Henning Beck and Learning Harness](beck-understanding.md) covers the book, the tutor changes and a worked example.

[Ultralearning and Learning Harness](ultralearning.md) compares Scott Young’s principles to the teaching workflow before performance goals.

[The theory of learning and teaching](teaching-methodology.md) is the owner's theory underlying the teaching method. It is not a runtime specification or evidence of measured learning outcomes.

## History

[Archived design documents](archive/README.md) preserve earlier plans and decisions. They are not current specifications or instructions for development.

## About these docs

These guides follow the repository source. For a particular installed release, use the documentation at its Git tag and its release notes. Archived plans are historical; unmerged proposals are not documented as available features.
