#!/bin/bash
# Exercise the app's decoded models, visible tree and wire payloads on macOS.
set -euo pipefail
cd "$(dirname "$0")/.."
{
  echo 'import Foundation'
  sed -n '/^struct Lesson: /,/^}/p; /^struct SessionFolder: /,/^}/p' Client.swift
  sed -n '/^enum SessionEdit: /,/^}/p; /^enum LibraryRow: /,/^}/p' SessionFolders.swift
  cat <<'SWIFT'
let raw = #"[{"id":"a","title":"Sets","kind":"teach","updatedAt":"","busy":false,"pending":true,"folderId":"child"},{"id":"b","title":"Other","kind":"practice","updatedAt":"","busy":false,"pending":false}]"#
let lessons = try JSONDecoder().decode([Lesson].self, from: Data(raw.utf8))
let math = SessionFolder(id: "math", name: "Math", path: "Math", accent: "blue", parentId: nil)
let child = SessionFolder(id: "child", name: "Sets", path: "Math › Sets", accent: "pink", parentId: math.id)
let folders = [math, child]
let full = LibraryRow.rows(lessons, folders, collapsed: [])
precondition(full.map(\.id) == ["folder-math", "folder-child", "lesson-a", "unfiled", "lesson-b"])
let closed = LibraryRow.rows(lessons, folders, collapsed: ["math"])
precondition(closed.map(\.id) == ["folder-math", "unfiled", "lesson-b"])
guard case .folder(_, 0, 1) = closed.first else { fatalError("Nested count") }
let move = SessionEdit.move("b", "Other", nil).payload(name: "", destination: child.id)
let root = SessionEdit.move("a", "Sets", child.id).payload(name: "", destination: nil)
let create = SessionEdit.create(nil).payload(name: "OS", destination: nil)
let rename = SessionEdit.rename("a", "Sets").payload(name: "Relations", destination: nil)
precondition(move["previous"] is NSNull && move["parentId"] as? String == child.id)
precondition(root["parentId"] is NSNull && root["previous"] as? String == child.id)
precondition(create["parentId"] is NSNull && rename["previous"] as? String == "Sets")
_ = try JSONSerialization.data(withJSONObject: [move, root, create, rename])
print("Session folder rows, counts and edit requests passed")
SWIFT
} | swift -
