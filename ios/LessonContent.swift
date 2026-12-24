import SwiftUI
import WebKit

struct ContentHeight: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value += nextValue() }
}

struct Prose: View {
    let entries: [Session.Entry]
    @State private var height: CGFloat = 1
    @State private var failed = false

    init(_ text: String, role: String = "assistant") {
        entries = [.init(role: role, text: text)]
    }
    var onPassage: ((URL) -> Void)?
    var onListen: ((String) -> Void)?
    init(entries: [Session.Entry], onListen: ((String) -> Void)? = nil, onPassage: ((URL) -> Void)? = nil) {
        self.onListen = onListen
        self.entries = entries
        self.onPassage = onPassage
    }

    var body: some View {
        if failed {
            Text(entries.map(\.text).joined(separator: "\n\n")).textSelection(.enabled)
        } else {
            LessonContent(document: .prose(entries), onListen: onListen, onPassage: onPassage, onHeight: { height = $0 }, onError: { failed = true })
                .frame(maxWidth: .infinity).frame(height: height)
                .preference(key: ContentHeight.self, value: height)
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

        func payload() throws -> Any {
            let data: Data
            switch self {
            case .prose(let entries): data = try JSONEncoder().encode(entries)
            case .plan(let plan): data = try JSONEncoder().encode(plan)
            }
            return try JSONSerialization.jsonObject(with: data)
        }
    }

    let document: Document
    var compact = false
    var onStudy: (() -> Void)?
    var onListen: ((String) -> Void)?
    var onPassage: ((URL) -> Void)?
    var onHeight: (CGFloat) -> Void = { _ in }
    var onError: () -> Void = {}
    @ScaledMetric private var baseSize: CGFloat = 17
    @AppStorage("readSize") private var readSize = 1.0
    private var size: CGFloat { baseSize * CGFloat(readSize) }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(context.coordinator, name: "height")
        if onStudy != nil { config.userContentController.add(context.coordinator, name: "studyWeakest") }
        if onListen != nil { config.userContentController.add(context.coordinator, name: "listen") }
        let view = WKWebView(frame: .zero, configuration: config)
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
        let coordinator = context.coordinator
        let changed = coordinator.parent.document != document || coordinator.parent.size != size
        coordinator.parent = self
        if changed { coordinator.render(view) }
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "height")
        view.configuration.userContentController.removeScriptMessageHandler(forName: "listen")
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
            decisionHandler(action.request.url?.isFileURL == true && action.navigationType == .other ? .allow : .cancel)
        }

        func render(_ view: WKWebView) {
            guard ready else { return }
            do {
                let arguments: [String: Any] = ["content": try parent.document.payload(), "size": Double(parent.size), "compact": parent.compact]
                view.callAsyncJavaScript("window.render(content, size, compact)", arguments: arguments, in: nil, in: .page) { [weak self] result in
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
            guard let height = message.body as? Double, height.isFinite else { return }
            parent.onHeight(max(1, CGFloat(height)))
        }
    }
}
