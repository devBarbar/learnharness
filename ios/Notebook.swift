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
    @Environment(\.colorScheme) private var colorScheme
    @State private var fillsScreen = Self.fills((UIApplication.shared.connectedScenes.first as? UIWindowScene)?.windows.first?.bounds.size)
    @State private var typing = false
    @State private var showingPrompt = false
    @State private var questionPosition = CGPoint(x: 0.5, y: 0)
    @State private var working: String?
    @State private var issue: String?
    @State private var web: WKWebView?
    @State private var loadFailed = false
    @State private var confirmExit = false

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if !fillsScreen { bars }
                if loadFailed {
                    ContentUnavailableView {
                        Label("Notebook unavailable", systemImage: "wifi.exclamationmark")
                    } description: {
                        Text("Check Tailscale and make sure the MacBook is awake.")
                    } actions: {
                        Button("Retry") { loadFailed = false }
                    }
                } else {
                    NotebookSheet(client: client, id: id, typing: typing, line: fillsScreen, web: $web, failed: $loadFailed)
                        .allowsHitTesting(working == nil)
                }
            }
            .background { if fillsScreen { Self.paper } }
            // The keyboard lies over the page. Resizing the page would move it under the pen.
            .ignoresSafeArea(fillsScreen ? .all : .keyboard)
            // Only the floating controls follow the keyboard. Leave the paper in place.
            .overlay(alignment: .top) {
                if fillsScreen { line.ignoresSafeArea(.container, edges: .top) }
            }
            .background {
                GeometryReader { window in
                    Color.clear.onChange(of: window.size) { _, size in fillsScreen = Self.fills(size) }
                }.ignoresSafeArea()
            }
            .navigationTitle("Notebook").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done", action: done).disabled(working != nil) }
                ToolbarItemGroup(placement: .primaryAction) {
                    if prompt != nil { questionButton }
                    transcribeButton
                }
            }
            .toolbar(fillsScreen ? .hidden : .automatic, for: .navigationBar)
            .statusBarHidden(fillsScreen)
            .persistentSystemOverlays(fillsScreen ? .hidden : .automatic)
            .alert("Some writing may not have been saved.", isPresented: $confirmExit) {
                Button("Keep writing", role: .cancel) {}
                Button("Leave without saving", role: .destructive) { leave() }
            }
        }
        // The page is paper in both appearances, and so is everything lying on it.
        .environment(\.colorScheme, fillsScreen ? .light : colorScheme)
        .interactiveDismissDisabled()
    }

    private static let paper = Color(red: 1, green: 254 / 255, blue: 249 / 255)

    /// An iPad this app has to itself. Beside another app the bars stay.
    private static func fills(_ window: CGSize?) -> Bool {
        let screen = UIScreen.main.bounds.size
        guard UIDevice.current.userInterfaceIdiom == .pad, let window else { return false }
        return min(window.width, window.height) == min(screen.width, screen.height)
            && max(window.width, window.height) == max(screen.width, screen.height)
    }

    @ViewBuilder private var bars: some View {
        if let prompt, showingPrompt {
            ScrollView { Prose(prompt).padding() }.frame(maxHeight: 180)
            Divider()
        }
        HStack(spacing: 4) {
            field(lines: 2).background(.background, in: RoundedRectangle(cornerRadius: 19))
                .overlay(RoundedRectangle(cornerRadius: 19).stroke(.quaternary))
            if typing { hideKeyboard }
        }.padding(.horizontal).padding(.vertical, 8)
        if let working {
            ProgressView(working).padding()
        } else if let issue {
            Text(issue).font(.callout).foregroundStyle(.red).padding()
        }
    }

    /// Everything in one line over the page. The page draws its own buttons in the two gaps:
    /// Contents, the arrows and + after Done, the menu at the end.
    private var line: some View {
        VStack(spacing: 8) {
            HStack(spacing: 0) {
                Button("Done", action: done).disabled(working != nil)
                    .frame(width: 68, height: 40).background(.black.opacity(0.06), in: Capsule())
                    .frame(width: 96)
                HStack(spacing: 0) {
                    // Text with line breaks would show a slice of the line above and below.
                    field(lines: 1).mask { Rectangle().padding(.vertical, draft.contains("\n") ? 8 : 0) }
                    if typing { hideKeyboard }
                }
                .background(.white).clipShape(Capsule())
                .overlay(Capsule().stroke(typing ? AnyShapeStyle(.tint) : AnyShapeStyle(.black.opacity(0.15)), lineWidth: 1.5))
                .padding(.leading, 236)
                if prompt != nil { questionButton.labelStyle(.iconOnly).frame(width: 48) }
                transcribeButton.fixedSize(horizontal: true, vertical: false).padding(.leading, prompt == nil ? 12 : 4)
            }
            .buttonStyle(FullPlace())
            .padding(.trailing, 52).frame(height: 52).dynamicTypeSize(...DynamicTypeSize.xLarge)
            Group {
                if let working {
                    HStack(spacing: 8) { ProgressView(); Text(working) }
                } else if let issue {
                    Button { self.issue = nil } label: { Text(issue).foregroundStyle(.red) }
                }
            }
            .font(.callout).padding(.horizontal, 16).padding(.vertical, 10)
            .background(.white, in: RoundedRectangle(cornerRadius: 20)).shadow(color: .black.opacity(0.2), radius: 6, y: 2)
            if let prompt, showingPrompt {
                QuestionCard(prompt: prompt, position: $questionPosition)
                    .padding(.horizontal, 16)
                    // Leave room for the pen toolbar and its upward-opening width choices.
                    .padding(.bottom, 136)
            }
        }
    }

    private var questionButton: some View {
        Button { showingPrompt.toggle() } label: {
            Label("Show question", systemImage: showingPrompt ? "text.bubble.fill" : "text.bubble")
        }
    }

    private var transcribeButton: some View {
        Button("Transcribe") { Task { await close(transcribing: true) } }
            .disabled(working != nil || loadFailed || web == nil)
    }

    private var hideKeyboard: some View {
        Button("Hide keyboard", systemImage: "keyboard.chevron.compact.down") {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }.labelStyle(.iconOnly).buttonStyle(FullPlace()).frame(width: 44, height: fillsScreen ? 40 : 44)
    }

    private func field(lines: Int) -> some View {
        DraftField(text: $draft, typing: $typing, label: label, lines: lines, takesKeyboard: keepsKeyboard)
            .overlay(alignment: lines == 1 ? .leading : .topLeading) {
                if draft.isEmpty {
                    Text(label).foregroundStyle(.placeholder).lineLimit(1).padding(.horizontal, 15).padding(.vertical, lines == 1 ? 0 : 11)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
    }

    private func done() {
        if loadFailed || web == nil { leave() }
        else { Task { await close(transcribing: false) } }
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

/// Keep the same fraction of the available travel as the page or question changes size.
private struct QuestionPlacement {
    let travel: CGSize

    init(space: CGSize, card: CGSize) {
        travel = CGSize(width: max(0, space.width - card.width), height: max(0, space.height - card.height))
    }

    func moved(_ position: CGPoint, by drag: CGSize) -> CGPoint {
        func fraction(_ start: CGFloat, _ delta: CGFloat, _ distance: CGFloat) -> CGFloat {
            distance > 0 ? min(1, max(0, start + delta / distance)) : start
        }
        return CGPoint(x: fraction(position.x, drag.width, travel.width),
                       y: fraction(position.y, drag.height, travel.height))
    }
}

private struct QuestionCard: View {
    let prompt: String
    @Binding var position: CGPoint
    @GestureState private var drag = CGSize.zero
    @State private var textHeight: CGFloat = 1

    var body: some View {
        GeometryReader { area in
            let card = CGSize(width: min(640, area.size.width),
                              height: min(area.size.height, 404, textHeight + 44 + 16))
            let placement = QuestionPlacement(space: area.size, card: card)
            let current = placement.moved(position, by: drag)
            VStack(spacing: 0) {
                if textHeight > 1 {
                    Capsule().fill(.secondary).frame(width: 40, height: 5)
                        .frame(maxWidth: .infinity).frame(height: 44)
                        .contentShape(Rectangle())
                        .gesture(DragGesture(coordinateSpace: .global)
                            .updating($drag) { value, state, _ in state = value.translation }
                            .onEnded { position = placement.moved(position, by: $0.translation) })
                        .accessibilityElement()
                        .accessibilityLabel("Move question")
                        .accessibilityAction(named: "Move to top") { position.y = 0 }
                        .accessibilityAction(named: "Move to bottom") { position.y = 1 }
                }
                ScrollView {
                    Prose(prompt)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { textHeight = $0 }
                        .padding(.horizontal, 16).padding(.bottom, 16)
                }
            }
            .frame(width: card.width, height: card.height)
            .background(.white, in: RoundedRectangle(cornerRadius: 16))
            .shadow(color: .black.opacity(0.25), radius: 14, y: 4)
            // Prose starts at one point while its local document loads.
            .opacity(textHeight > 1 ? 1 : 0)
            .allowsHitTesting(textHeight > 1)
            .accessibilityHidden(textHeight <= 1)
            .offset(x: current.x * placement.travel.width, y: current.y * placement.travel.height)
        }
    }
}

/// Takes the touch in all of its place. Beside the letters it would go through to the page below.
private struct FullPlace: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label.frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(Rectangle())
            .foregroundStyle(enabled ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
            .opacity(configuration.isPressed ? 0.3 : 1)
    }
}

/// The lesson's draft. Dictation keyboards such as Wispr Flow only record while a text field is active.
private struct DraftField: UIViewRepresentable {
    @Binding var text: String
    @Binding var typing: Bool
    let label: String
    /// Two under the bars, a single one in the line over the page.
    let lines: Int
    let takesKeyboard: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UIScrollView {
        let view = context.coordinator.field
        view.takesKeyboard = takesKeyboard
        view.text = text
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: lines == 1 ? 9 : 11, left: 10, bottom: lines == 1 ? 9 : 11, right: 10)
        view.accessibilityLabel = label
        view.delegate = context.coordinator
        view.addInteraction(UIScribbleInteraction(delegate: context.coordinator))
        return lines == 1 ? OneLine(view) : view
    }

    func updateUIView(_ view: UIScrollView, context: Context) {
        let field = context.coordinator.field
        guard field.text != text else { return }
        field.text = text
        (view as? OneLine)?.showCaret()
    }

    // The same height at any length. A field that grows would shrink or cover the page.
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UIScrollView, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 320, height: lines == 1 ? 40 : ceil((context.coordinator.field.font?.lineHeight ?? 22) * 2) + 22)
    }

    final class Coordinator: NSObject, UITextViewDelegate, UIScribbleInteractionDelegate {
        let parent: DraftField
        let field = DraftTextView()
        init(_ parent: DraftField) { self.parent = parent }
        func textViewDidBeginEditing(_ view: UITextView) {
            parent.typing = true
            // The tap that opens the field would put the next recording in the middle of the last one.
            DispatchQueue.main.async { view.selectedRange = NSRange(location: (view.text as NSString).length, length: 0) }
        }
        func textViewDidEndEditing(_ view: UITextView) { parent.typing = false }
        func textViewDidChange(_ view: UITextView) {
            parent.text = view.text
            (view.superview as? OneLine)?.showCaret()
        }
        func textViewDidChangeSelection(_ view: UITextView) { (view.superview as? OneLine)?.showCaret() }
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

/// A text view breaks its text at its own width. In here a line runs on to the right,
/// and the text before the caret stays in sight: the end of what was just said.
private final class OneLine: UIScrollView {
    private let field: UITextView
    private var fitted = CGSize.zero

    init(_ field: UITextView) {
        self.field = field
        super.init(frame: .zero)
        showsHorizontalScrollIndicator = false
        showsVerticalScrollIndicator = false
        maximumContentSizeCategory = .extraLarge
        overrideUserInterfaceStyle = .light
        field.isScrollEnabled = false
        addSubview(field)
    }

    required init?(coder: NSCoder) { nil }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard fitted != bounds.size else { return }
        fitted = bounds.size
        showCaret()
    }

    func showCaret() {
        let text = field.sizeThatFits(CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude))
        field.frame.size = CGSize(width: max(bounds.width, ceil(text.width)), height: max(bounds.height, ceil(text.height)))
        contentSize = field.frame.size
        let caret = field.caretRect(for: field.selectedTextRange?.end ?? field.endOfDocument).insetBy(dx: -16, dy: 0)
        var x = contentOffset.x
        if caret.minX < x || caret.maxX > x + bounds.width { x = caret.maxX - bounds.width }
        contentOffset = CGPoint(x: max(0, min(x, contentSize.width - bounds.width)),
                                y: max(0, min(caret.midY - bounds.height / 2, contentSize.height - bounds.height)))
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
    /// The app's controls and the page's share one line at the top of the page.
    let line: Bool
    @Binding var web: WKWebView?
    @Binding var failed: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    fileprivate static func mark(_ line: Bool) -> String {
        "document.documentElement.toggleAttribute('data-line', \(line)); dispatchEvent(new Event('resize'))"
    }

    func makeUIView(context: Context) -> NotebookWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "notebook")
        config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "handwriting")
        config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .defaultClient, name: "input")
        config.userContentController.addUserScript(WKUserScript(source: """
            for (const type of ["pointerdown", "pointercancel"]) addEventListener(type, event => webkit.messageHandlers.input
                .postMessage(type === "pointerdown" && event.target.matches("input:not([type=file]), textarea")), true);
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
        config.userContentController.addUserScript(WKUserScript(source: Self.mark(line), injectionTime: .atDocumentStart,
                                                                forMainFrameOnly: true, in: .defaultClient))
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

    func updateUIView(_ view: NotebookWebView, context: Context) {
        view.typingDraft = typing
        guard context.coordinator.line != line else { return }
        context.coordinator.line = line
        view.evaluateJavaScript(Self.mark(line), in: nil, in: .defaultClient)
    }

    static func dismantleUIView(_ view: NotebookWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeAllScriptMessageHandlers()
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.stopLoading()
    }

    @MainActor final class Coordinator: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
        let parent: NotebookSheet
        var line: Bool
        init(_ parent: NotebookSheet) { self.parent = parent; line = parent.line }

        func allowed(_ url: URL?) -> Bool {
            guard let url else { return false }
            return url.scheme == "https" && url.host == Client.host && url.port == Client.port && url.path == "/companion"
        }

        func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            decisionHandler(allowed(action.request.url) && action.targetFrame?.isMainFrame == true ? .allow : .cancel)
        }

        func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
            parent.web = view
            // The window may have changed its size while the page was loading.
            if line != parent.line { view.evaluateJavaScript(NotebookSheet.mark(line), in: nil, in: .defaultClient) }
        }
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
            if trusted, message.name == "handwriting", let strokes = message.body as? [[[Double]]] {
                Task { replyHandler(await Handwriting.text(strokes), nil) }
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
            guard let presenter = presenter(view) else { completionHandler(false); return }
            let alert = UIAlertController(title: "Notebook", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "Delete", style: .destructive) { _ in completionHandler(true) })
            presenter.present(alert, animated: true)
        }

        /// A tap on the page's name line. The page itself could not open the keyboard:
        /// WebKit allows that only after a click, and the drawing surface takes all touches.
        func webView(_ view: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
            guard let presenter = presenter(view) else { completionHandler(nil); return }
            let alert = UIAlertController(title: prompt, message: nil, preferredStyle: .alert)
            alert.addTextField {
                $0.text = defaultText
                $0.autocapitalizationType = .sentences
                $0.clearButtonMode = .always
            }
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
            let save = UIAlertAction(title: "Save", style: .default) { [weak alert] _ in completionHandler(alert?.textFields?.first?.text) }
            alert.addAction(save)
            alert.preferredAction = save
            presenter.present(alert, animated: true)
        }

        private func presenter(_ view: WKWebView) -> UIViewController? {
            var presenter = view.window?.rootViewController
            while let next = presenter?.presentedViewController { presenter = next }
            return presenter
        }
    }
}
