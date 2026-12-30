import Foundation

/// An answer that is not sent yet.
struct Draft: Codable, Equatable {
    var text = ""
    var choices: Set<String> = []
    /// Unset until the learner says how sure they are.
    var confidence: Int?
    /// Its ID on the way to the Mac. Set while nobody knows whether it arrived.
    var sent: String?

    var isEmpty: Bool { text.isEmpty && choices.isEmpty && confidence == nil }

    /// Spoken words go to the end, also while something is typed further up.
    mutating func hear(_ words: String) {
        text += (text.last.map(\.isWhitespace) ?? true ? "" : " ") + words
    }

    /// Writing that was here first stays in front.
    func followed(by later: Draft) -> Draft {
        var result = self
        result.text = [text, later.text].filter { !$0.isEmpty }.joined(separator: "\n")
        if choices.isEmpty { result.choices = later.choices }
        result.confidence = confidence ?? later.confidence
        result.sent = nil
        return result
    }
}

/// Drafts stay on this device until they are sent, also after the app is closed.
enum Drafts {
    private static func key(_ lesson: String, _ slot: String) -> String { "draft/" + lesson + "/" + slot }

    static func load(_ lesson: String, _ slot: String, from store: UserDefaults = .standard) -> Draft? {
        store.data(forKey: key(lesson, slot)).flatMap { try? JSONDecoder().decode(Draft.self, from: $0) }
    }

    static func save(_ draft: Draft, _ lesson: String, _ slot: String, in store: UserDefaults = .standard) {
        guard !draft.isEmpty, let data = try? JSONEncoder().encode(draft) else {
            store.removeObject(forKey: key(lesson, slot))
            return
        }
        store.set(data, forKey: key(lesson, slot))
    }
}

/// The lesson's text field and answer form. What is in it belongs to one question. Whatever is written while an
/// answer is on its way, or while the tutor works, belongs to what comes next.
struct Composer {
    static let next = "next"
    var draft = Draft()
    private(set) var slot = Composer.next

    /// Takes exactly what is there now. Later words are the next draft.
    mutating func take() -> (slot: String, draft: Draft) {
        defer { draft = Draft(); slot = Self.next }
        return (slot, draft)
    }

    /// It was not sent after all. Later words follow it, and are kept only there.
    mutating func giveBack(_ taken: (slot: String, draft: Draft), keep: (Draft, String) -> Void) {
        draft = taken.draft.followed(by: draft)
        if slot != taken.slot { keep(Draft(), slot) }
        slot = taken.slot
        keep(draft, slot)
    }

    /// The learner goes on without answering. What is in the field comes along.
    mutating func carry(keep: (Draft, String) -> Void) {
        guard slot != Self.next else { return }
        keep(Draft(), slot)
        slot = Self.next
        keep(draft, slot)
    }

    /// The lesson now waits for something else. `aside` is the question that was put aside for a check.
    /// Returns whether words written for another question are in the field now.
    mutating func move(to next: String?, aside: String?, stored: (String) -> Draft?, offered: String? = nil,
                       keep: (Draft, String) -> Void) -> Bool {
        guard let next, next != slot else { return false }
        let waiting = stored(next) ?? Draft(text: offered ?? "")
        let before = slot
        slot = next
        if before == aside {
            keep(draft, before)
            draft = waiting
            return false
        }
        // Choices and confidence never fit another question.
        let words = Draft(text: draft.text)
        draft = waiting.followed(by: words)
        keep(Draft(), before)
        return before != Self.next && !words.text.isEmpty
    }
}
