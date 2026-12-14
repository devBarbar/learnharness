import SwiftUI
import WebKit

struct Notebook: View {
    let client: Client
    let id: String
    let prompt: String?
    let finish: (String?, Int) -> Void
    @Environment(\.dismiss) private var dismiss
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
                if loadFailed {
                    ContentUnavailableView {
                        Label("Notebook unavailable", systemImage: "wifi.exclamationmark")
                    } description: {
                        Text("Check Tailscale and keep Learning Harness open on Windows.")
                    } actions: {
                        Button("Retry") { loadFailed = false }
                    }
                } else {
                    NotebookSheet(client: client, id: id, web: $web, failed: $loadFailed)
                        .allowsHitTesting(working == nil)
                }
                if let working {
                    ProgressView(working).padding()
                } else if let issue {
                    Text(issue).font(.callout).foregroundStyle(.red).padding()
                }
            }
            .navigationTitle("Notebook").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") {
                        if loadFailed || web == nil { dismiss() }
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
                Button("Leave without saving", role: .destructive) { dismiss() }
            }
        }
        .interactiveDismissDisabled()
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
                if !transcribing { dismiss(); return }
                throw Failure(error: "Wait for the notebook to finish opening.")
            }
            var draft: String?
            if transcribing {
                guard !pages.isEmpty else { throw Failure(error: "Write something on the page first.") }
                working = "Reading your handwriting…"
                draft = try await client.transcribe(id, pages: pages)
            }
            finish(draft, changed)
            dismiss()
        } catch {
            if let error = error as? Failure { issue = error.error }
            else {
                issue = "Couldn’t save the notebook. Check the connection and try again."
                if !transcribing { confirmExit = true }
            }
        }
    }
}

private struct NotebookSheet: UIViewRepresentable {
    let client: Client
    let id: String
    @Binding var web: WKWebView?
    @Binding var failed: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "notebook")
        let view = WKWebView(frame: .zero, configuration: config)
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

    func updateUIView(_ view: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "notebook", contentWorld: .page)
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.stopLoading()
    }

    @MainActor final class Coordinator: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
        let parent: NotebookSheet
        init(_ parent: NotebookSheet) { self.parent = parent }

        func allowed(_ url: URL?) -> Bool {
            guard let url else { return false }
            return url.scheme == "https" && url.host == Client.host && url.port == 8443 && url.path == "/companion"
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
            guard message.frameInfo.isMainFrame, allowed(message.frameInfo.request.url),
                  let request = message.body as? [String: Any] else {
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
