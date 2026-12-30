#!/bin/bash
# Drafts: Send takes only what it sent, every draft stays with its question, and only its own ID says it arrived.
set -euo pipefail
cd "$(dirname "$0")/.."
script=$(mktemp -t lh-draft).swift
trap 'rm -f "$script" "${script%.swift}"' EXIT
{
  cat Draft.swift
  sed -n '/^struct SessionFolder: /,/^}/p; /^struct Session: /,/^}/p' Client.swift
  echo 'struct TutorChoice: Decodable {}; struct LessonSource: Decodable {}'
  cat <<'SWIFT'
let store = UserDefaults(suiteName: "lh-draft-test-\(ProcessInfo.processInfo.processIdentifier)")!
defer { store.dictionaryRepresentation().keys.filter { $0.hasPrefix("draft/") }.forEach(store.removeObject) }
func load(_ slot: String) -> Draft? { Drafts.load("one", slot, from: store) }
func keep(_ draft: Draft, _ slot: String) { Drafts.save(draft, "one", slot, in: store) }
@discardableResult func arrive(_ c: inout Composer, _ slot: String?, aside: String? = nil, offered: String? = nil) -> Bool {
    c.move(to: slot, aside: aside, stored: load, offered: offered, keep: keep)
}

// Dictated phrases follow what is there, with one space between.
var spoken = Draft()
spoken.hear("Also, die Ableitung")
spoken.hear("is two x.")
spoken.text += "\n"
spoken.hear("Next")
precondition(spoken.text == "Also, die Ableitung is two x.\nNext")

var c = Composer()
precondition(!arrive(&c, "q1") && c.slot == "q1")
c.draft = Draft(text: "First answer", choices: ["a"], confidence: 70)
let sent = c.take()
precondition(sent.slot == "q1" && sent.draft.text == "First answer" && c.draft.isEmpty)
// Dictated while the answer was on its way and the tutor worked: the next draft, without a warning.
c.draft.text = "And one more thing"
precondition(!arrive(&c, nil) && c.draft.text == "And one more thing")
precondition(!arrive(&c, "q2") && c.draft == Draft(text: "And one more thing"))
// Refused: the sent text comes back in front of what followed, with its choices.
_ = c.take()
c = Composer(); arrive(&c, "q1"); c.draft = sent.draft
let refused = c.take()
c.draft.text = "Later"
keep(c.draft, "next")
c.giveBack(refused, keep: keep)
precondition(load("q1") == c.draft && load("next") == nil, "later words are kept once")
precondition(c.slot == "q1" && c.draft == Draft(text: "First answer\nLater", choices: ["a"], confidence: 70))
// A background save of the same question changes nothing.
let before = c.draft
precondition(!arrive(&c, "q1") && c.draft == before)

// Put aside for a check, here or on another device. The check starts empty, the draft waits and returns.
precondition(!arrive(&c, "check", aside: "q1") && c.draft.isEmpty)
precondition(load("q1") == before)
_ = c.take()
precondition(!arrive(&c, "q1") && c.draft == before)
// Nothing here, but the draft was sent along from the other device.
var other = Composer()
keep(Draft(), "q9")
arrive(&other, "q9", offered: "Written on the iPad")
precondition(other.draft.text == "Written on the iPad")
// Answered on another device: the words stay, the choices don't, and the learner is told.
precondition(arrive(&c, "q3") && c.draft == Draft(text: "First answer\nLater"))
precondition(load("q1") == nil)

// "Next problem" and "Try again" take along what is in the field, without a warning.
c.carry(keep: keep)
precondition(load("q3") == nil && load("next")?.text == "First answer\nLater")
precondition(!arrive(&c, "q4") && c.draft.text == "First answer\nLater" && load("next") == nil)

// Nothing is dropped to make room.
for i in 0..<60 { Drafts.save(Draft(text: "\(i)"), "many", "q\(i)", in: store) }
precondition((0..<60).allSatisfy { Drafts.load("many", "q\($0)", from: store)?.text == "\($0)" })

// Whether something arrived: only its own ID counts, never its text or how many answers there are.
func session(_ items: [String], arrived: String?, mode: String = "text", pages: Int = 0) -> Session {
    let entries = items.map { "{\"role\":\"user\",\"text\":\"\($0)\"}" }.joined(separator: ",")
    let json = "{\"title\":\"t\",\"revision\":\"r\",\"items\":[\(entries)],\"busy\":false,\"desktopOnly\":false,\"failed\":false,\"pages\":\(pages)," +
        (arrived.map { "\"arrived\":[\($0)]," } ?? "") +
        "\"question\":{\"id\":\"q\",\"question\":\"Why?\",\"kind\":\"quiz\",\"mode\":\"\(mode)\",\"options\":[]}}"
    return try! JSONDecoder().decode(Session.self, from: Data(json.utf8))
}
let choice = Draft(choices: ["a"], sent: "id-choice"), words = Draft(text: "The same first line\nMine", sent: "id-words")
// Refused because another device started a check. "Set aside" and the new request are no receipt for the choice.
precondition(!session(["Set aside for a check", "Give me my next session checkpoint without hints."], arrived: "\"id-other\"").received(choice))
precondition(!session(["The same first line\\nTheirs"], arrived: "\"id-other\"").received(words))
// The reply was lost, but it was saved. Also when the app is opened again.
let reopened = try! JSONDecoder().decode(Draft.self, from: JSONEncoder().encode(words))
precondition(session([], arrived: "\"id-other\",\"id-words\"").received(reopened))
precondition(!session([], arrived: nil).received(words) && !session([], arrived: "\"id-words\"").received(Draft(text: "Never sent")))
precondition(words.followed(by: Draft()).sent == nil)

// Handwriting that came back with its question can be sent without another stroke.
let back = session([], arrived: nil, pages: 1)
precondition(back.accepts(Draft(), pages: max(0, back.pages ?? 0)) && !session([], arrived: nil).accepts(Draft(), pages: 0))
precondition(session([], arrived: nil, mode: "single-select").missing(Draft()) == "Choose an answer on the card first.")
print("Drafts stay with their question through sending, refusal, checks and other devices")
SWIFT
} > "$script"
swift "$script"
