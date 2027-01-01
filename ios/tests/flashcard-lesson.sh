#!/bin/bash
# Exercise the same review requests and state transitions as the SwiftUI view.
set -euo pipefail
cd "$(dirname "$0")/.."
{
  echo 'import Foundation'
  sed -n '/^struct Review: /,/^}/p; /^struct Reveal: /p; /^struct Receipt: /p' Client.swift
  sed -n '/^private struct CardLesson: /,/^}/p; /^private struct CardGrade: /,/^}/p' Flashcards.swift
  cat <<'SWIFT'
private final class Fixture {
    let deckId: String?
    init(_ deck: String?) { deckId = deck }
    var review: Review?
    var reveal: Reveal?
    var grade: CardGrade?
    var issue, lessonIssue, sessionId: String?
    var working = false, response = ""
    var requests: [[String: Any]] = []
    var opened: [String] = []
    var reply: String?
    var client: Fixture { self }
    var audio: Fixture { self }
    func stop() {}
    func openLesson(_ id: String) { opened.append(id) }
    func send<T: Decodable>(_ type: T.Type, _ body: [String: Any]) async throws -> T {
        requests.append(body)
        guard let reply else { throw URLError(.timedOut) }
        return try JSONDecoder().decode(type, from: Data(reply.utf8))
    }
SWIFT
  sed -n '/^    private func run(_ action: /,/^    }$/p' Flashcards.swift
  cat <<'SWIFT'
    func check() async {
        reply = #"{"ticket":{"id":"first","question":"One?","propositionName":"First"},"remaining":2}"#
        await run("next-review")
        reply = #"{"answer":"One","intervals":{"1":60000}}"#
        await run("reveal-review")
        reply = nil
        await run("explain-review")
        precondition(lessonIssue != nil && issue == nil && opened.isEmpty && !working)
        reply = #"{"error":"Set up your tutor."}"#
        await run("explain-review")
        precondition(lessonIssue?.contains("Saved as Again") == true && reveal?.answer == "One")
        reply = #"{"id":"chat_lesson"}"#
        await run("explain-review")
        precondition(opened == ["chat_lesson"] && lessonIssue == nil && review == nil && reveal == nil)
        precondition(requests.suffix(3).allSatisfy { $0["ticketId"] as? String == "first" })
        reply = #"{"ticket":{"id":"second","question":"Two?","propositionName":"Second"},"remaining":1}"#
        if review == nil { await run("next-review") }
        precondition(review?.ticket?.id == "second" && reveal == nil && !working)
        precondition(requests.allSatisfy { $0["deckId"] as? String == deckId })
        precondition(requests.compactMap { $0["action"] as? String } ==
            ["next-review", "reveal-review", "explain-review", "explain-review", "explain-review", "next-review"])
    }
}
await Fixture("deck").check()
await Fixture(nil).check()
print("Flashcard lesson retries, deck return and whole-library return passed")
SWIFT
} | swift -
