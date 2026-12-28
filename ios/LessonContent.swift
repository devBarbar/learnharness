import SwiftUI
import WebKit

struct ContentHeight: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value += nextValue() }
}

private struct TypingDraft: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// The learner's text field has the keyboard, maybe with a dictation running in it.
    var typingDraft: Bool {
        get { self[TypingDraft.self] }
        set { self[TypingDraft.self] = newValue }
    }
}

/// A tap on a web page takes the keyboard away from the text field. In a lesson the learner is typing in, it must not.
private final class ProseWebView: WKWebView {
    var typingDraft = false
    override func becomeFirstResponder() -> Bool { typingDraft ? false : super.becomeFirstResponder() }
}

struct Prose: View {
    let entries: [Session.Entry]
    @State private var height: CGFloat = 1
    @AppStorage("expandWhy") private var expandWhy = false
    // Follow new messages, but keep the reading position during local interactions.
    @State private var followed: CGFloat = 1
    @State private var failed = false

    init(_ text: String, role: String = "assistant") {
        entries = [.init(role: role, text: text)]
    }
    var onPassage: ((URL) -> Void)?
    var onListen: ((String) -> Void)?
    var onDemo: ((String) -> Void)?
    init(entries: [Session.Entry], onListen: ((String) -> Void)? = nil, onDemo: ((String) -> Void)? = nil, onPassage: ((URL) -> Void)? = nil) {
        self.onListen = onListen
        self.onDemo = onDemo
        self.entries = entries
        self.onPassage = onPassage
    }

    var body: some View {
        if failed {
            Text(entries.map(\.text).joined(separator: "\n\n")).textSelection(.enabled)
        } else {
            LessonContent(document: .prose(entries), expandFeedback: UIDevice.current.userInterfaceIdiom == .phone ? expandWhy : nil,
                          onListen: onListen, onDemo: onDemo, onPassage: onPassage, onHeight: { next, follow in
                height = next
                if follow { followed = next }
            }, onError: { failed = true })
                .frame(maxWidth: .infinity).frame(height: height)
                .preference(key: ContentHeight.self, value: followed)
        }
    }
}

// One local document for the transcript. SwiftUI owns scrolling, the composer and grading controls.
struct LessonContent: UIViewRepresentable {
    enum Document: Equatable {
        case prose([Session.Entry])
        case plan(Session.Plan)

        var page: String {
            switch self {
            case .prose: return "prose"
            case .plan: return "plan"
            }
        }

        func demo(_ id: String) -> Session.Demo? {
            guard case .prose(let entries) = self else { return nil }
            return entries.lazy.compactMap(\.demo).first { $0.id == id }
        }

        func payload() throws -> Any {
            let data: Data
            switch self {
            case .prose(let entries):
                // The page asks for a demo by its id. Its code never enters the lesson's own page.
                data = try JSONEncoder().encode(entries.map { entry in
                    var entry = entry
                    entry.demo?.html = ""
                    return entry
                })
            case .plan(let plan): data = try JSONEncoder().encode(plan)
            }
            return try JSONSerialization.jsonObject(with: data)
        }
    }

    let document: Document
    var compact = false
    var expandFeedback: Bool?
    var onStudy: (() -> Void)?
    var onListen: ((String) -> Void)?
    var onDemo: ((String) -> Void)?
    var onPassage: ((URL) -> Void)?
    var onHeight: (_ height: CGFloat, _ follow: Bool) -> Void = { _, _ in }
    var onError: () -> Void = {}
    @ScaledMetric private var baseSize: CGFloat = 17
    @AppStorage("readSize") private var readSize = 1.0
    @Environment(\.typingDraft) private var typingDraft
    private var size: CGFloat { baseSize * CGFloat(readSize) }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(context.coordinator, name: "height")
        if onStudy != nil { config.userContentController.add(context.coordinator, name: "studyWeakest") }
        if onListen != nil { config.userContentController.add(context.coordinator, name: "listen") }
        if onDemo != nil { config.userContentController.add(context.coordinator, name: "demo") }
        let coordinator = context.coordinator
        config.setURLSchemeHandler(DemoPages { [weak coordinator] in coordinator?.parent.document.demo($0) }, forURLScheme: DemoPages.scheme)
        let view = ProseWebView(frame: .zero, configuration: config)
        view.typingDraft = typingDraft
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.navigationDelegate = context.coordinator
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        context.coordinator.load(view)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        (view as? ProseWebView)?.typingDraft = typingDraft
        let coordinator = context.coordinator
        let changed = coordinator.parent.document != document || coordinator.parent.size != size || coordinator.parent.expandFeedback != expandFeedback
        coordinator.parent = self
        if changed { coordinator.render(view) }
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "height")
        view.configuration.userContentController.removeScriptMessageHandler(forName: "listen")
        view.configuration.userContentController.removeScriptMessageHandler(forName: "demo")
        view.configuration.userContentController.removeScriptMessageHandler(forName: "studyWeakest")
        view.navigationDelegate = nil
        view.stopLoading()
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        var parent: LessonContent
        private var ready = false
        init(_ parent: LessonContent) { self.parent = parent }

        func load(_ view: WKWebView) {
            ready = false
            guard let url = Bundle.main.url(forResource: parent.document.page, withExtension: "html", subdirectory: "Renderer") else {
                DispatchQueue.main.async { self.parent.onError() }
                return
            }
            view.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        }

        func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
            ready = true
            render(view)
        }

        func webViewWebContentProcessDidTerminate(_ view: WKWebView) { load(view) }

        func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            parent.onError()
        }

        func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            parent.onError()
        }

        func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if action.navigationType == .linkActivated, let url = action.request.url, url.scheme == "lh-paper" {
                parent.onPassage?(url)
            }
            let demo = action.targetFrame?.isMainFrame == false && action.request.url?.scheme == DemoPages.scheme
            decisionHandler((demo || action.request.url?.isFileURL == true) && action.navigationType == .other ? .allow : .cancel)
        }

        func render(_ view: WKWebView) {
            guard ready else { return }
            do {
                let arguments: [String: Any] = ["content": try parent.document.payload(), "size": Double(parent.size), "compact": parent.compact,
                                                "expandFeedback": parent.expandFeedback as Any? ?? NSNull()]
                view.callAsyncJavaScript("window.render(content, size, compact, expandFeedback)", arguments: arguments, in: nil, in: .page) { [weak self] result in
                    if case .failure = result { self?.parent.onError() }
                }
            } catch { parent.onError() }
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame else { return }
            if message.name == "studyWeakest" {
                guard case .plan(let plan) = parent.document, plan.canStudy,
                      let weakest = plan.readiness?.weakest, message.body as? String == weakest else { return }
                parent.onStudy?()
                return
            }
            if message.name == "listen" {
                guard let key = message.body as? String, case .prose(let entries) = parent.document,
                      entries.contains(where: { $0.role == "assistant" && $0.speechKey == key }) else { return }
                parent.onListen?(key)
                return
            }
            if message.name == "demo" {
                guard let id = message.body as? String, parent.document.demo(id) != nil else { return }
                parent.onDemo?(id)
                return
            }
            let resized = message.body as? [String: Any]
            guard let height = (resized?["height"] ?? message.body) as? Double, height.isFinite else { return }
            parent.onHeight(max(1, CGFloat(height)), resized?["preservePosition"] as? Bool != true)
        }
    }
}

/// Serves the lesson's demos under an address of their own. They share nothing with the lesson page.
@MainActor final class DemoPages: NSObject, WKURLSchemeHandler {
    static let scheme = "lh-demo"
    static func url(_ id: String) -> URL? {
        var parts = URLComponents()
        parts.scheme = scheme
        parts.host = "lesson"
        parts.path = "/" + id
        return parts.url
    }

    private let find: (String) -> Session.Demo?
    init(find: @escaping (String) -> Session.Demo?) { self.find = find }

    func webView(_ view: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url, let demo = find(url.lastPathComponent) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let data = Data(demo.html.utf8)
        task.didReceive(URLResponse(url: url, mimeType: "text/html", expectedContentLength: data.count, textEncodingName: "utf-8"))
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ view: WKWebView, stop task: any WKURLSchemeTask) {}
}

/// One demo with the whole screen to itself.
struct DemoScreen: View {
    let title: String
    let demo: Session.Demo
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            DemoPage(demo: demo).ignoresSafeArea(edges: .bottom)
                .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
                .toolbar { Button("Done") { dismiss() } }
        }
    }
}

private struct DemoPage: UIViewRepresentable {
    let demo: Session.Demo

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let demo = demo
        config.setURLSchemeHandler(DemoPages { $0 == demo.id ? demo : nil }, forURLScheme: DemoPages.scheme)
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        if let url = DemoPages.url(demo.id) { view.load(URLRequest(url: url)) }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate {
        func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            decisionHandler(action.request.url?.scheme == DemoPages.scheme && action.navigationType == .other ? .allow : .cancel)
        }

        func webViewWebContentProcessDidTerminate(_ view: WKWebView) { view.reload() }
    }
}
