#!/bin/bash
# Decode the Mac's real list and check version order, dates and the TestFlight hint on macOS.
set -euo pipefail
cd "$(dirname "$0")/.."
script=$(mktemp -t lh-changelog).swift
trap 'rm -f "$script" "${script%.swift}"' EXIT
{
  echo 'import Foundation'
  sed -n '/^struct Changelog: /,/^}/p' Changelog.swift
  cat <<'SWIFT'
let file = URL(fileURLWithPath: CommandLine.arguments[1])
let real = try JSONDecoder().decode(Changelog.self, from: Data(contentsOf: file))
precondition(!real.versions.isEmpty && real.versions.allSatisfy { !$0.points.isEmpty })
for (newer, older) in zip(real.versions, real.versions.dropFirst()) {
    precondition(Changelog.isOlder(older.version, than: newer.version), "\(newer.version) must follow \(older.version)")
}
precondition(Changelog.isOlder("1.9", than: "1.10") && !Changelog.isOlder("1.10", than: "1.9"))
precondition(!Changelog.isOlder("1.0", than: "1") && Changelog.isOlder("1.99", than: "2.0"))
let sample = try JSONDecoder().decode(Changelog.self, from: Data(#"{"versions":[{"version":"1.12","date":"2026-12-29","app":true,"points":["Pens."]},{"version":"1.11","date":"2027-01-05","points":["Tutor."]},{"version":"1.10","date":"soon","app":true,"points":["List."]}]}"#.utf8))
precondition(sample.versions.map(\.day) == ["29 Dec 2026", "5 Jan 2027", "soon"])
precondition(sample.versions.map { $0.needsNewerApp(than: "1.10") } == [true, false, false])
precondition(sample.versions.map { $0.needsNewerApp(than: "1.12") } == [false, false, false])
precondition(sample.versions.map { $0.needsNewerApp(than: "1.0") } == [true, false, true])
let previous = Changelog(versions: Array(real.versions.dropFirst()))
precondition(previous.newest(comparedTo: real.versions).first?.id == real.versions.first?.id)
precondition(real.newest(comparedTo: previous.versions).first?.id == real.versions.first?.id)
precondition(real.newest(comparedTo: nil).count == real.versions.count)
print("Changelog decoding, version order, dates and the TestFlight hint passed")
SWIFT
} > "$script"
swift "$script" "$PWD/../changelog.json"
