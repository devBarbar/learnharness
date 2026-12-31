import SwiftUI
import UIKit

// Records how long the learner really works, for "Is it working?" in Progress.
// The desktop does the same in components/study-time.ts. Only the time and the
// session id leave the device, about once a minute.

/// Adds up active time from regular beats. All times are seconds on a clock that can’t be set
/// back, unlike the time of day.
struct StudyMeter {
    static let beat = 5.0
    /// Reading needs no touch for a while. Without any for longer, nobody may be there.
    static let idle = 180.0
    static let report = 60.0
    private static let start = ContinuousClock.now
    static var now: Double { (ContinuousClock.now - start) / .seconds(1) }
    private var active = 0.0
    private var before: Double
    private var paused = false

    init(_ now: Double) { before = now }

    /// `busy` while something is read aloud or dictated, which needs no touch either.
    mutating func beat(_ now: Double, touched: Double, busy: Bool) {
        let step = now - before
        before = now
        // A late beat means the device slept.
        paused = !(step <= 3 * Self.beat && (busy || now - touched < Self.idle))
        if !paused { active += step }
    }
    /// The seconds to report now, if they are worth a report. The server takes them
    /// as one stretch that ends now, so a pause ends it.
    mutating func take(ending: Bool) -> Int? {
        let seconds = active
        guard ending || paused || seconds >= Self.report else { return nil }
        active = 0
        return seconds >= 5 ? min(120, Int(seconds.rounded())) : nil
    }
}

/// When the learner last touched the screen or typed.
@MainActor private final class Attention: NSObject {
    static let shared = Attention()
    private(set) var touched = StudyMeter.now
    private override init() {
        super.init()
        // Keys, the on-screen keyboard and dictation apps never touch our window.
        for name in [UITextView.textDidChangeNotification, UITextField.textDidChangeNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(notice), name: name, object: nil)
        }
    }
    @objc func notice() { touched = StudyMeter.now }

    func watch() {
        notice()
        for window in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).flatMap(\.windows)
        where window.gestureRecognizers?.contains(where: { $0 is TouchNotice }) != true {
            window.addGestureRecognizer(TouchNotice())
        }
    }
}

/// Sees every touch and the pencil, then gives up at once, so it can't get in anyone's way.
private final class TouchNotice: UIGestureRecognizer {
    init() {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesEnded = false
    }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        Attention.shared.notice()
        state = .failed
    }
}

private struct StudyTime: ViewModifier {
    let client: Client
    let place: String
    let chat: String?
    let busy: () -> Bool
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content.task(id: "\(phase)\(chat ?? "")") { if phase == .active { await run() } }
    }

    private func run() async {
        Attention.shared.watch()
        var meter = StudyMeter(StudyMeter.now)
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(StudyMeter.beat))
            meter.beat(StudyMeter.now, touched: Attention.shared.touched, busy: busy())
            if let seconds = meter.take(ending: Task.isCancelled) { send(seconds) }
        }
    }
    /// On its own, because leaving the lesson ends the task that measured it.
    private func send(_ seconds: Int) {
        var body: [String: Any] = ["action": "study-time", "seconds": seconds, "where": place,
                                   "device": UIDevice.current.userInterfaceIdiom == .phone ? "iphone" : "ipad"]
        if let chat { body["chat"] = chat }
        Task { _ = try? await client.send(Receipt.self, body) }
    }
}

extension View {
    /// Two views of one lesson may both record. The server counts the same minute once.
    func recordsStudyTime(_ client: Client, _ place: String, chat: String? = nil, busy: @escaping () -> Bool = { false }) -> some View {
        modifier(StudyTime(client: client, place: place, chat: chat, busy: busy))
    }
}
