#!/bin/bash
# Exercise the picker, auto-read boundary and streamed MP3 decoding offline.
set -euo pipefail
cd "$(dirname "$0")/.."
{
  echo 'import Foundation'
  sed -n '/^struct TutorChoice: /,/^}/p; /^struct TutorCatalog: /,/^}/p' TutorModel.swift
  sed -n '/^struct NewTutorReplies {/,/^}/p; /^struct SpeechPart: /,/^}/p' TutorAudio.swift
  cat <<'SWIFT'
let decoder = JSONDecoder()
let catalog = try decoder.decode(TutorCatalog.self, from: Data(#"{"modelVersion":"v1","tutorModel":{"provider":"first","id":"same","thinkingLevel":"max"},"models":[{"provider":"second","id":"same","name":"Other","supportedLevels":["low","high"],"preferredLevel":"high"}]}"#.utf8))
let model = catalog.models[0]
precondition(!model.matches(catalog.tutorModel))
let selected = model.choice(using: catalog.tutorModel?.thinkingLevel)
precondition(selected.payload == ["provider":"second", "id":"same", "thinkingLevel":"high"])
precondition(model.choice(using: "low").thinkingLevel == "low")
var replies = NewTutorReplies()
precondition(replies.update(["old"], enabled: true).isEmpty)
precondition(replies.update(["old", "new", "new"], enabled: true) == ["new"])
precondition(replies.update(["new", "muted"], enabled: false).isEmpty)
precondition(replies.update(["old", "muted", "last"], enabled: true) == ["last"])
let part = try decoder.decode(SpeechPart.self, from: Data(#"{"type":"chunk","audio":"bXAz","speed":1.25}"#.utf8))
precondition(part.audio == Data("mp3".utf8) && part.speed == 1.25)
print("Tutor model selection, auto-read and speech decoding passed")
SWIFT
} | swift -
