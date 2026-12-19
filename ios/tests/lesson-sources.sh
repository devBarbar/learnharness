#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
{
  echo 'import Foundation'
  sed -n '/^struct LessonSource: /,/^}/p; /^struct SourceDefaults: /,/^}/p; /^struct SourceDraft {/,/^}/p' LessonSources.swift
  cat <<'SWIFT'
let raw = #"{"revision":"r1","sources":[{"path":"D:\\Math\\Sets.pdf","directory":false}]}"#
let defaults = try JSONDecoder().decode(SourceDefaults.self, from: Data(raw.utf8))
var draft = SourceDraft(folderID: "math")
precondition(!draft.ready)
let offline = SourceDefaults(sources: defaults.sources, revision: "r1", unavailable: [defaults.sources[0].path])
draft.load(offline, editingDefaults: false)
precondition(draft.ready && draft.items.isEmpty && draft.unavailable.count == 1)
draft.add(defaults.sources[0])
precondition(draft.unavailable.isEmpty && draft.items.count == 1)
draft.load(offline, editingDefaults: true)
precondition(draft.items.count == 1)
draft.load(defaults, editingDefaults: false)
draft.add(defaults.sources[0])
precondition(draft.ready && draft.items.count == 1 && draft.items[0].name == "Sets.pdf")
draft.uploading = true
precondition(!draft.ready)
draft.uploading = false
draft.items = []
var request = [String: Any]()
draft.apply(to: &request)
precondition(request["folderId"] as? String == "math" && request["sourceRevision"] as? String == "r1")
precondition((request["sources"] as? [Any])?.isEmpty == true)
_ = try JSONSerialization.data(withJSONObject: request)
print("Folder defaults, overrides and upload gating passed")
SWIFT
} | swift -
