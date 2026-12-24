import SwiftUI
import WebKit

struct Notebook: View {
    let client: Client
    let id: String
    let prompt: String?
    let label: String
    @Binding var draft: String
    @Binding var keepsKeyboard: Bool
    let finish: (String?, Int) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var typing = false
    @State private var showingPrompt = false
    @State private var working: String?
    @State private var issue: String?
    @State private var web: WKWebView?
    @State private var loadFailed = false
    @State private var confirmExit = false

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let prompt, showingPrompt {
                    ScrollView { Prose(prompt).padding() }.frame(maxHeight: 180)
                    Divider()
                }
                HStack(spacing: 4) {
                    DraftField(text: $draft, typing: $typing, label: label, takesKeyboard: keepsKeyboard)
                        .overlay(alignment: .topLeading) {
                            if draft.isEmpty {
                                Text(label).foregroundStyle(.placeholder).padding(.horizontal, 15).padding(.vertical, 11)
                                    .allowsHitTesting(false).accessibilityHidden(true)
                            }
                        }
                        .background(.background, in: RoundedRectangle(cornerRadius: 19))
                        .overlay(RoundedRectangle(cornerRadius: 19).stroke(.quaternary))
                    if typing {
                        Button("Hide keyboard", systemImage: "keyboard.chevron.compact.down") {
                            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                        }.labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
                    }
                }.padding(.horizontal).padding(.vertical, 8)
                if let working {
                    ProgressView(working).padding()
                } else if let issue {
                    Text(issue).font(.callout).foregroundStyle(.red).padding()
                }
                if loadFailed {
                    ContentUnavailableView {
                        Label("Notebook unavailable", systemImage: "wifi.exclamationmark")
                    } description: {
                        Text("Check Tailscale and make sure the MacBook is awake.")
                    } actions: {
                        Button("Retry") { loadFailed = false }
                    }
                } else {
                    NotebookSheet(client: client, id: id, typing: typing, web: $web, failed: $loadFailed)
                        .allowsHitTesting(working == nil)
                }
            }
            // The keyboard lies over the page. Resizing the page would move it under the pen.
            .ignoresSafeArea(.keyboard)
            .navigationTitle("Notebook").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") {
                        if loadFailed || web == nil { leave() }
                        else { Task { await close(transcribing: false) } }
                    }.disabled(working != nil)
                }
                ToolbarItemGroup(placement: .primaryAction) {
                    if prompt != nil {
                        Button { showingPrompt.toggle() } label: {
                            Label("Show question", systemImage: showingPrompt ? "text.bubble.fill" : "text.bubble")
                        }
                    }
                    Button("Transcribe") { Task { await close(transcribing: true) } }
                        .disabled(working != nil || loadFailed || web == nil)
                }
            }
            .confirmationDialog("Some writing may not have been saved.", isPresented: $confirmExit) {
                Button("Keep writing", role: .cancel) {}
                Button("Leave without saving", role: .destructive) { leave() }
            }
        }
        .interactiveDismissDisabled()
    }

    private func leave() {
        keepsKeyboard = typing
        dismiss()
    }

    private func close(transcribing: Bool) async {
        guard let web, working == nil else { return }
        working = "Saving your pages…"
        issue = nil
        defer { working = nil }
        do {
            let result: Any? = try await withCheckedThrowingContinuation { continuation in
                web.callAsyncJavaScript("return window.prepareNotebook ? await window.prepareNotebook() : null",
                                        arguments: [:], in: nil, in: .page) { result in
                    continuation.resume(with: result)
                }
            }
            guard let saved = result as? [String: Any], let pages = saved["pageIds"] as? [String],
                  let changed = saved["changed"] as? Int else {
                if !transcribing { leave(); return }
                throw Failure(error: "Wait for the notebook to finish opening.")
            }
            var transcript: String?
            if transcribing {
                guard !pages.isEmpty else { throw Failure(error: "Write something on the page first.") }
                working = "Reading your handwriting…"
                transcript = try await client.transcribe(id, pages: pages)
            }
            finish(transcript, changed)
            leave()
        } catch {
            if let error = error as? Failure { issue = error.error }
            else {
                issue = "Couldn’t save the notebook. Check the connection and try again."
                if !transcribing { confirmExit = true }
            }
        }
    }
}

/// The lesson's draft. Dictation keyboards such as Wispr Flow only record while a text field is active.
private struct DraftField: UIViewRepresentable {
    @Binding var text: String
    @Binding var typing: Bool
    let label: String
    let takesKeyboard: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextView {
        let view = DraftTextView()
        view.takesKeyboard = takesKeyboard
        view.text = text
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 11, left: 10, bottom: 11, right: 10)
        view.accessibilityLabel = label
        view.delegate = context.coordinator
        view.addInteraction(UIScribbleInteraction(delegate: context.coordinator))
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        if view.text != text { view.text = text }
    }

    // Two lines at any text size. A field that grows would shrink the page.
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 320, height: ceil((uiView.font?.lineHeight ?? 22) * 2) + 22)
    }

    final class Coordinator: NSObject, UITextViewDelegate, UIScribbleInteractionDelegate {
        let parent: DraftField
        init(_ parent: DraftField) { self.parent = parent }
        func textViewDidBeginEditing(_ view: UITextView) { parent.typing = true }
        func textViewDidEndEditing(_ view: UITextView) { parent.typing = false }
        func textViewDidChange(_ view: UITextView) { parent.text = view.text }
        // Handwriting belongs on the page.
        func scribbleInteraction(_ interaction: UIScribbleInteraction, shouldBeginAt location: CGPoint) -> Bool { false }
    }
}

private final class DraftTextView: UITextView {
    var takesKeyboard = false

    // A dictation started in the lesson goes on if this field takes the keyboard right away.
    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard takesKeyboard, window != nil else { return }
        takesKeyboard = false
        DispatchQueue.main.async { self.becomeFirstResponder() }
    }
}

/// A tap on a web page normally takes the keyboard, which would end a dictation in the draft.
/// This page takes it only for its own text field, the name of a chapter.
private final class NotebookWebView: WKWebView {
    var typingDraft = false {
        didSet {
            guard typingDraft, !oldValue else { return }
            fieldTouched = false
            evaluateJavaScript("document.activeElement?.blur()", in: nil, in: .defaultClient)
        }
    }
    // Has to be known before the field gets the focus. WebKit asks for the keyboard only once.
    var fieldTouched = false

    override func becomeFirstResponder() -> Bool {
        typingDraft && !fieldTouched ? false : super.becomeFirstResponder()
    }
}

private struct NotebookSheet: UIViewRepresentable {
    let client: Client
    let id: String
    let typing: Bool
    @Binding var web: WKWebView?
    @Binding var failed: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> NotebookWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "notebook")
        config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .defaultClient, name: "input")
        config.userContentController.addUserScript(WKUserScript(source: """
            for (const type of ["pointerdown", "pointercancel"]) addEventListener(type, event => webkit.messageHandlers.input
                .postMessage(type === "pointerdown" && event.target.matches("input:not([type=file]), textarea")), true);
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
        let view = NotebookWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.isScrollEnabled = false
        let mode = UIDevice.current.userInterfaceIdiom == .phone ? "finger" : "pencil"
        if let url = try? Client.url("/companion", fragment: mode) {
            view.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 25))
        } else { DispatchQueue.main.async { failed = true } }
        return view
    }

    func updateUIView(_ view: NotebookWebView, context: Context) { view.typingDraft = typing }

    static func dismantleUIView(_ view: NotebookWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeAllScriptMessageHandlers()
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.stopLoading()
    }

    @MainActor final class Coordinator: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
        let parent: NotebookSheet
        init(_ parent: NotebookSheet) { self.parent = parent }

        func allowed(_ url: URL?) -> Bool {
            guard let url else { return false }
            return url.scheme == "https" && url.host == Client.host && url.port == Client.port && url.path == "/companion"
        }

        func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            decisionHandler(allowed(action.request.url) && action.targetFrame?.isMainFrame == true ? .allow : .cancel)
        }

        func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) { parent.web = view }
        func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { parent.failed = true }
        func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { parent.failed = true }
        func webViewWebContentProcessDidTerminate(_ view: WKWebView) { parent.failed = true }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                                   replyHandler: @escaping (Any?, String?) -> Void) {
            let trusted = message.frameInfo.isMainFrame && allowed(message.frameInfo.request.url)
            if trusted, message.name == "input", let touched = message.body as? Bool {
                (message.webView as? NotebookWebView)?.fieldTouched = touched
                replyHandler(nil, nil)
                return
            }
            guard trusted, message.name == "notebook", let request = message.body as? [String: Any] else {
                replyHandler(nil, "Invalid notebook request.")
                return
            }
            Task {
                do { replyHandler(try await parent.client.notebook(parent.id, message: request), nil) }
                catch { replyHandler(nil, error.localizedDescription) }
            }
        }

        func webView(_ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
            guard var presenter = view.window?.rootViewController else { completionHandler(false); return }
            while let next = presenter.presentedViewController { presenter = next }
            let alert = UIAlertController(title: "Notebook", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "Delete", style: .destructive) { _ in completionHandler(true) })
            presenter.present(alert, animated: true)
        }
    }
}
