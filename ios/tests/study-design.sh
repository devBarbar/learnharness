#!/bin/bash
# Keep the atlas and the title-to-cover mapping in sync without an iOS device.
set -euo pipefail
cd "$(dirname "$0")/.."
{
  echo 'import Foundation'
  echo 'import ImageIO'
  sed -n '/^enum StudyCover: /,/^}/p' StudyDesign.swift
  cat <<'SWIFT'
let files = ["StudyPlates", "CardHorizon", "LunarHorizon", "BookVignette"]
for file in files {
    let path = "Artwork.xcassets/\(file).imageset/\(file).png"
    let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil)!
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil)!
    if file == "StudyPlates" {
        precondition(image.width == image.height && image.width / 4 >= 56 * 3)
        precondition(StudyCover.allCases.count == 16 && StudyCover.allCases.last?.rawValue == 15)
    } else {
        precondition(image.width >= 1000 && image.width > image.height * 2)
    }
}
precondition(StudyCover.subject("Schallwellen", id: "a") == .wave)
precondition(StudyCover.subject("Physik", id: "b") == .moon)
precondition(StudyCover.subject("BIOLOGY", id: "c") == .cell)
precondition(StudyCover.subject("Limits and continuity", id: "d") == .curve)
let neutral = StudyCover.subject("Untitled", id: "a-long-unrecognized-session-id-🌍")
precondition(neutral == StudyCover.subject("A new title", id: "a-long-unrecognized-session-id-🌍"))
print("Study illustrations, cover selection and stable fallbacks passed")
SWIFT
} | swift -
