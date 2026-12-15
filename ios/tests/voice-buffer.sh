#!/bin/bash
# Exercise the exact merge code on a Mac without microphone permissions.
set -euo pipefail
cd "$(dirname "$0")/.."
{
  echo 'import Foundation'
  sed -n '/^struct SpeechBuffer {/,/^}/p' Input.swift
  cat <<'SWIFT'
var buffer = SpeechBuffer()
func expect(_ next: String, _ start: Double, _ end: Double, _ time: Double, _ expected: String) {
    let value = buffer.receive(next, start:start, end:end, now:time)
    precondition(value == expected, value)
}
expect("I saw", 0, 1, 1, "I saw")
expect("I solved it", 0, 1.1, 1.1, "I solved it")
expect("by", 3, 3.2, 3.2, "I solved it by")
expect("by counting", 3, 4, 4, "I solved it by counting")
expect("I solved it by counting.", 0, 4, 4.1, "I solved it by counting.")
expect("Next", 0, 1, 7, "I solved it by counting. Next")
expect("", 0, 0, 8, "I solved it by counting. Next")
buffer = SpeechBuffer()
expect("so we differentiate", 0, 1.8, 2, "so we differentiate")
expect("so", 0, 0.3, 5, "so we differentiate so")
expect("so the slope is zero", 0, 1.7, 6, "so we differentiate so the slope is zero")
buffer = SpeechBuffer()
expect("x equals twenty five", 0, 2, 2, "x equals twenty five")
expect("x equals 25", 0, 2, 4, "x equals 25")
buffer = SpeechBuffer()
expect("the derivative is to", 0, 2, 2, "the derivative is to")
expect("the derivative is two x", 0, 2.4, 5, "the derivative is two x")
print("Transcript revisions, pauses, clock resets and cumulative finals passed")
SWIFT
} | swift -
