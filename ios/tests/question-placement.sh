#!/bin/bash
# Exercise the notebook's drag math without requiring an iPad.
set -euo pipefail
cd "$(dirname "$0")/.."
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
{
  echo 'import CoreGraphics'
  sed -n '/^enum NotebookLayout {/,/^}/p' Notebook.swift
  sed -n '/^private struct QuestionPlacement {/,/^}/p' Notebook.swift
  cat <<'SWIFT'
precondition(NotebookLayout.fitsToolbar(CGSize(width: 1210, height: 834)))
precondition(NotebookLayout.fitsToolbar(CGSize(width: 834, height: 1210)))
precondition(!NotebookLayout.fitsToolbar(CGSize(width: 600, height: 834)))
precondition(!NotebookLayout.fitsToolbar(CGSize(width: 900, height: 390)))
let top = CGPoint(x: 0.5, y: 0)
let card = CGSize(width: 640, height: 404)
private let portrait = QuestionPlacement(space: CGSize(width: 800, height: 1004), card: card)
let middle = portrait.moved(top, by: CGSize(width: -40, height: 300))
precondition(middle == CGPoint(x: 0.25, y: 0.5))
let bottom = portrait.moved(middle, by: CGSize(width: 900, height: 900))
precondition(bottom == CGPoint(x: 1, y: 1))
precondition(portrait.moved(bottom, by: CGSize(width: -900, height: -900)) == .zero)
// A fresh drag starts at the edge, with no accumulated overshoot.
precondition(portrait.moved(bottom, by: CGSize(width: -80, height: -600)) == top)
private let landscape = QuestionPlacement(space: CGSize(width: 1140, height: 604), card: card)
precondition(landscape.moved(bottom, by: CGSize(width: -250, height: -100)) == CGPoint(x: 0.5, y: 0.5))
// If the keyboard leaves no vertical travel, preserve the saved height for dismissal.
private let tight = QuestionPlacement(space: CGSize(width: 800, height: 404), card: card)
precondition(tight.moved(bottom, by: CGSize(width: -80, height: -90)) == CGPoint(x: 0.5, y: 1))
private let narrow = QuestionPlacement(space: CGSize(width: 610, height: 704), card: card)
precondition(narrow.moved(top, by: CGSize(width: 100, height: 300)) == CGPoint(x: 0.5, y: 1))
print("Notebook question movement, limits and resizing passed")
SWIFT
} > "$dir/check.swift"
swift "$dir/check.swift"
