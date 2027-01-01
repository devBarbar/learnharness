import SwiftUI
import WebKit

/// 332 pt for Done and the page controls, up to 192 pt for the trailing
/// actions, and enough room for the draft, language and microphone.
enum NotebookLayout {
    static func fitsToolbar(_ window: CGSize) -> Bool {
        window.width >= 740 && window.height >= 500
    }
}

struct Notebook: View {
    let client: Client
    let id: String
    /// The lesson behind the page. It goes on while the notebook is open.
    let session: Session?
    let practice: Bool
    let sending: Bool
    let notice: String?
    let label: String
    @Binding var draft: Draft
    @Binding var keepsKeyboard: Bool
    @ObservedObject var voice: VoiceDraft
    let dictate: () -> Void
    let language: String?
    let speak: (String) -> Void
    let poll: () async -> Void
    let send: (_ action: String, _ skip: Bool, _ saving: (() async throws -> Int)?) async -> String?
    let finish: (String?) -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @State private var oneLine = false
    @State private var openedInitialTurn = false
    @State private var typing = false
    @State private var showingTurn = false
    /// The card follows the lesson from the first answer sent here.
    @State private var answered = false
    @State private var news = false
    @State private var questionPosition = CGPoint(x: 1, y: 0)
    @State private var working: String?
    @State private var issue: String?
    @State private var web: WKWebView?
    @State private var loadFailed = false
    @State private var aside = false
    @State private var confirmExit = false
    @State private var roomy = true
    /// A short question leaves the page its room.
    @State private var turnHeight: CGFloat = 280

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if !oneLine { bars }
                if loadFailed {
                    ContentUnavailableView {
                        Label("Notebook unavailable", systemImage: "wifi.exclamationmark")
                    } description: {
                        Text("Check Tailscale and your connection to the server.")
                    } actions: {
                        Button("Retry") { loadFailed = false }
                    }
                } else {
                    NotebookSheet(client: client, id: id, typing: typing, line: oneLine, web: $web, failed: $loadFailed, aside: $aside)
                        .allowsHitTesting(working == nil)
                }
            }
            .background { if oneLine { Self.paper } }
            // The keyboard lies over the page. Resizing the page would move it under the pen.
            .ignoresSafeArea(oneLine ? .all : .keyboard)
            // Only the floating controls follow the keyboard. Leave the paper in place.
            .overlay(alignment: .top) {
                if oneLine { line.ignoresSafeArea(.container, edges: .top) }
            }
            .background {
                GeometryReader { window in
                    Color.clear.onChange(of: window.size, initial: true) { _, size in
                        oneLine = UIDevice.current.userInterfaceIdiom == .pad && NotebookLayout.fitsToolbar(size)
                        roomy = size.width >= 900
                    }
                }.ignoresSafeArea()
            }
            .navigationTitle("Notebook").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done", action: done).disabled(working != nil) }
                ToolbarItemGroup(placement: .primaryAction) {
                    transcribeButton
                }
            }
            .toolbar(oneLine ? .hidden : .automatic, for: .navigationBar)
            .statusBarHidden(oneLine)
            .persistentSystemOverlays(oneLine ? .hidden : .automatic)
            .alert("Some writing may not have been saved.", isPresented: $confirmExit) {
                Button("Keep writing", role: .cancel) {}
                Button("Leave without saving", role: .destructive) { leave() }
            }
        }
        // The page is paper in both appearances, and so is everything lying on it.
        .environment(\.colorScheme, oneLine ? .light : colorScheme)
        .tint(StudyStyle.accent)
        .environment(\.typingDraft, typing)
        .interactiveDismissDisabled()
        .task(id: phase) { if phase == .active { await poll() } }
        // A sheet may be measured at its compact presentation size first.
        // Wait for both the usable canvas and the lesson before opening once.
        .onChange(of: oneLine && session?.asked != nil, initial: true) { _, ready in
            if ready && !openedInitialTurn {
                openedInitialTurn = true
                showingTurn = true
            }
        }
        .onChange(of: web) { _, _ in announce() }
        .onChange(of: session?.asked) { _, _ in announce() }
        .onChange(of: session?.items.count) { _, _ in if !showingTurn && answered { news = true } }
        .onChange(of: showingTurn) { _, showing in if showing { news = false } }
    }

    /// The page keeps with every stroke which question it was written for. A check starts on a new page.
    private func announce() {
        web?.callAsyncJavaScript("""
            window.notebookQuestion = question ?? undefined; window.notebookCheck = check ?? undefined;
            window.dispatchEvent(new Event("notebook-question"));
            """, arguments: ["question": session?.asked ?? NSNull() as Any, "check": session?.question?.check ?? NSNull() as Any],
            in: nil, in: .page)
    }

    private var busy: Bool { sending || session?.busy == true }
    private var hasTurn: Bool { session?.asked != nil || answered }

    private var turn: some View {
        LessonTurn(session: session, practice: practice, sending: sending, answered: answered, draft: $draft) { action, skip in
            Task { await submit(action, skip: skip) }
        }
    }

    private static let paper = Color(red: 1, green: 254 / 255, blue: 249 / 255)

    @ViewBuilder private var bars: some View {
        if hasTurn {
            Button { showingTurn.toggle() } label: {
                HStack(spacing: 8) {
                    if busy { ProgressView().controlSize(.small) }
                    else { Image(systemName: news ? "text.bubble.fill" : "text.bubble") }
                    Text(busy ? LessonTurn.waiting : news || (answered && session?.reply.isEmpty == false) ? "Feedback and next question" : "Question")
                        .lineLimit(1)
                    Spacer()
                    Image(systemName: "chevron.down").font(.caption.bold()).rotationEffect(.degrees(showingTurn ? 180 : 0))
                }.font(.subheadline.weight(.medium)).padding(.horizontal).frame(minHeight: 44).contentShape(Rectangle())
            }.accessibilityValue(showingTurn ? "Open" : "Closed")
            if showingTurn {
                ScrollView {
                    turn.padding([.horizontal, .bottom])
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { turnHeight = $0 }
                }.scrollDismissesKeyboard(.never).frame(height: min(280, turnHeight))
            }
            Divider()
        }
        HStack(spacing: 4) {
            field(lines: 2).background(.background, in: RoundedRectangle(cornerRadius: 19))
                .overlay(RoundedRectangle(cornerRadius: 19).stroke(.quaternary))
            languageSwitch(height: 44)
            micButton.frame(width: 44, height: 44)
            sendButton.buttonStyle(FullPlace()).frame(width: 44, height: 44)
            if typing { hideKeyboard }
        }.padding(.horizontal).padding(.vertical, 8)
        if let working {
            ProgressView(working).padding()
        } else if let text = issue ?? notice {
            Text(text).font(.callout).foregroundStyle(.red).padding()
        }
    }

    /// Everything in one line over the page. The page draws its own buttons in the two gaps:
    /// Contents, the arrows and + after Done, the menu at the end.
    private var line: some View {
        VStack(spacing: 8) {
            HStack(spacing: 0) {
                Button("Done", action: done).disabled(working != nil)
                    .font(.headline).frame(width: 72, height: 44).background(StudyStyle.wash, in: Capsule())
                    .frame(width: 96)
                HStack(spacing: 0) {
                    // Text with line breaks would show a slice of the line above and below.
                    field(lines: 1).mask { Rectangle().padding(.vertical, draft.text.contains("\n") ? 8 : 0) }
                    if typing { hideKeyboard }
                    // It is locked during a recording. The words need the room more.
                    if !voice.active { languageSwitch(height: 44) }
                    micButton.frame(width: 44, height: 44)
                }
                .background(.white).clipShape(Capsule())
                .overlay(Capsule().stroke(typing ? AnyShapeStyle(.tint) : AnyShapeStyle(.black.opacity(0.15)), lineWidth: 1.5))
                .padding(.leading, 236)
                sendButton.frame(width: 48)
                if hasTurn { turnButton.labelStyle(.iconOnly).frame(width: 48) }
                if roomy { transcribeButton.fixedSize(horizontal: true, vertical: false).padding(.leading, 4) }
                else { transcribeButton.labelStyle(.iconOnly).frame(width: 44) }
            }
            .buttonStyle(FullPlace())
            .padding(.trailing, 52).frame(height: 52).dynamicTypeSize(...DynamicTypeSize.xLarge)
            Group {
                if let working {
                    HStack(spacing: 8) { ProgressView(); Text(working) }
                } else if let issue {
                    Button { self.issue = nil } label: { Text(issue).foregroundStyle(.red) }
                } else if let notice { Text(notice).foregroundStyle(.red) }
            }
            .font(.callout).padding(.horizontal, 16).padding(.vertical, 10)
            .background(.white, in: RoundedRectangle(cornerRadius: 20)).shadow(color: .black.opacity(0.2), radius: 6, y: 2)
            if hasTurn, showingTurn {
                QuestionCard(position: $questionPosition, news: session?.items.count ?? 0, collapse: { showingTurn = false }) { turn }
                    .padding(.horizontal, 16)
                    // Leave room for the pen toolbar and its upward-opening width choices.
                    .padding(.bottom, 136)
                    .opacity(aside ? 0 : 1).allowsHitTesting(!aside).accessibilityHidden(aside)
            }
        }
    }

    private var turnButton: some View {
        Button { showingTurn.toggle() } label: {
            Label(showingTurn ? "Hide question" : news ? "Show feedback" : "Show question", systemImage: showingTurn ? "text.bubble.fill" : "text.bubble")
                .overlay(alignment: .topTrailing) { if news { Circle().fill(.red).frame(width: 9, height: 9) } }
        }.disabled(aside)
    }

    private var sendButton: some View {
        Button { Task { await submit(session?.action ?? "text") } } label: {
            if busy && !showingTurn { ProgressView() }
            else { Label("Send", systemImage: "arrow.up.circle.fill").labelStyle(.iconOnly).font(.title) }
        }.accessibilityLabel("Send").disabled(busy || working != nil || loadFailed || web == nil || session == nil)
    }

    private var transcribeButton: some View {
        Button("Transcribe", systemImage: "text.viewfinder") { Task { await close(transcribing: true) } }.labelStyle(.titleOnly)
            .disabled(working != nil || sending || loadFailed || web == nil)
    }

    private var micButton: some View {
        MicButton(voice: voice, start: dictate).font(.title3).buttonStyle(FullPlace())
    }

    @ViewBuilder private func languageSwitch(height: CGFloat) -> some View {
        if let language {
            LanguageSwitch(language: language, choose: speak).buttonStyle(FullPlace()).frame(width: 44, height: height).disabled(voice.active)
        }
    }

    private var hideKeyboard: some View {
        Button("Hide keyboard", systemImage: "keyboard.chevron.compact.down") {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }.labelStyle(.iconOnly).buttonStyle(FullPlace()).frame(width: 44, height: oneLine ? 40 : 44)
    }

    private func field(lines: Int) -> some View {
        DraftField(text: $draft.text, typing: $typing, label: label, lines: lines, takesKeyboard: keepsKeyboard)
            .overlay(alignment: lines == 1 ? .leading : .topLeading) {
                if draft.text.isEmpty {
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

    /// Saves the last strokes. Nothing comes back while the page is still opening.
    private func save(_ web: WKWebView) async throws -> (pages: [String], changed: Int)? {
        let result: Any? = try await withCheckedThrowingContinuation { continuation in
            web.callAsyncJavaScript("return window.prepareNotebook ? await window.prepareNotebook() : null",
                                    arguments: [:], in: nil, in: .page) { result in
                continuation.resume(with: result)
            }
        }
        guard let saved = result as? [String: Any], let pages = saved["pageIds"] as? [String],
              let changed = saved["changed"] as? Int else { return nil }
        return (pages, changed)
    }

    /// Sends the pages and what was typed. The page stays, and the learner can go on writing.
    private func submit(_ action: String, skip: Bool = false) async {
        guard let web, session != nil, !busy, working == nil else { return }
        issue = nil
        let before = answered
        answered = true
        showingTurn = showingTurn || oneLine
        let refusal = await send(action, skip, !["answer", "thinking", "text"].contains(action) ? nil : {
            guard let saved = try await save(web) else { throw Failure(error: "Wait for the notebook to finish opening.") }
            return saved.changed
        })
        guard let refusal else { return }
        answered = before
        showingTurn = true
        if refusal != notice { issue = refusal }
    }

    private func close(transcribing: Bool) async {
        guard let web, working == nil else { return }
        working = "Saving your pages…"
        issue = nil
        defer { working = nil }
        do {
            guard let pages = try await save(web)?.pages else {
                if !transcribing { leave(); return }
                throw Failure(error: "Wait for the notebook to finish opening.")
            }
            var transcript: String?
            if transcribing {
                guard !pages.isEmpty else { throw Failure(error: "Write something on the page first.") }
                working = "Reading your handwriting…"
                transcript = try await client.transcribe(id, pages: pages)
            }
            finish(transcript)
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

/// The open question, the tutor's feedback to the last answer, and everything needed to answer from the notebook.
private struct LessonTurn: View {
    static let waiting = "Your tutor is reading your answer…"
    let session: Session?
    let practice, sending, answered: Bool
    @Binding var draft: Draft
    let send: (_ action: String, _ skip: Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let session {
                if answered && !session.reply.isEmpty && !sending {
                    Prose(entries: Array(session.reply))
                    if session.asked != nil { Divider() }
                }
                if sending || session.busy { HStack(spacing: 10) { ProgressView(); Text(Self.waiting).foregroundStyle(.secondary) } }
                else if session.failed { FailedTurn(session: session, sending: sending) { send("retry", false) } }
                else if session.desktopOnly { Label("Continue this plugin activity on the desktop.", systemImage: "desktopcomputer") }
                else if let question = session.question { QuestionForm(question: question, draft: $draft) { send("answer", true) } }
                else if let problem = session.problem { Prose(problem.statement) }
                else if practice && session.reasoning == nil && !session.items.isEmpty {
                    Button("Next problem") { send("next", false) }.buttonStyle(.bordered)
                }
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct QuestionCard<Content: View>: View {
    @Binding var position: CGPoint
    /// Changes when something new is on the card. It then shows its beginning.
    let news: Int
    let collapse: () -> Void
    @ViewBuilder let content: () -> Content
    @GestureState private var drag = CGSize.zero
    @State private var textHeight: CGFloat = 1

    var body: some View {
        GeometryReader { area in
            let card = CGSize(width: min(460, area.size.width * 0.55),
                              height: max(0, min(area.size.height, 404, textHeight + 44 + 16)))
            let placement = QuestionPlacement(space: area.size, card: card)
            let current = placement.moved(position, by: drag)
            VStack(spacing: 0) {
                if textHeight > 1 {
                    HStack(spacing: 0) {
                        Capsule().fill(StudyStyle.secondary.opacity(0.48)).frame(width: 42, height: 5)
                            .padding(.leading, 44).frame(maxWidth: .infinity).frame(height: 44)
                            .contentShape(Rectangle())
                            .gesture(DragGesture(coordinateSpace: .global)
                                .updating($drag) { value, state, _ in state = value.translation }
                                .onEnded { position = placement.moved(position, by: $0.translation) })
                            .accessibilityElement()
                            .accessibilityLabel("Move question")
                            .accessibilityAction(named: "Move to top") { position.y = 0 }
                            .accessibilityAction(named: "Move to bottom") { position.y = 1 }
                            .accessibilityAction(named: "Move left") { position.x = 0 }
                            .accessibilityAction(named: "Move right") { position.x = 1 }
                        Button(action: collapse) {
                            Image(systemName: "chevron.up").font(.subheadline.bold()).frame(width: 44, height: 44)
                        }.accessibilityLabel("Hide question")
                    }
                }
                ScrollViewReader { reader in
                    ScrollView {
                        content()
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { textHeight = $0 }
                            .padding(.horizontal, 16).padding(.bottom, 16).id("card")
                    }
                    .scrollDismissesKeyboard(.never)
                    .onChange(of: news) { _, _ in reader.scrollTo("card", anchor: .top) }
                }
            }
            .frame(width: card.width, height: card.height)
            .background {
                RoundedRectangle(cornerRadius: 20).fill(StudyStyle.wash)
                    .shadow(color: .black.opacity(0.14), radius: 14, y: 4)
            }
            .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(StudyStyle.accent.opacity(0.18)) }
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
        // Spoken words arrive at the end. A caret further up stays where the learner is typing.
        let caret = field.selectedRange
        let follows = !field.isFirstResponder || caret.location >= (field.text as NSString).length
        field.text = text
        if !follows { field.selectedRange = caret }
        if let line = view as? OneLine { line.showCaret() }
        // The newest words stay in sight.
        else if follows { DispatchQueue.main.async { field.scrollRangeToVisible(NSRange(location: (field.text as NSString).length, length: 0)) } }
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
    /// The page shows its menu or Contents. The question card steps aside.
    @Binding var aside: Bool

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
        config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .defaultClient, name: "aside")
        config.userContentController.addUserScript(WKUserScript(source: """
            for (const type of ["pointerdown", "pointercancel"]) addEventListener(type, event => webkit.messageHandlers.input
                .postMessage(type === "pointerdown" && event.target.matches("input:not([type=file]), textarea")), true);
            addEventListener("notebook-aside", () => webkit.messageHandlers.aside.postMessage(document.documentElement.hasAttribute("data-aside")));
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
        config.userContentController.addUserScript(WKUserScript(source: Self.mark(line), injectionTime: .atDocumentStart,
                                                                forMainFrameOnly: true, in: .defaultClient))
        // Keep the guide behind the live canvas and out of saved ink, exported
        // images and handwriting recognition. Resizing only toggles data-line.
        config.userContentController.addUserScript(WKUserScript(source: """
            const guide = document.createElement('style');
            guide.textContent = '[data-line] div[style*="touch-action: none"]:has(> canvas) { background-image: radial-gradient(#1b625b25 .8px, transparent .9px) !important; background-size: 19px 19px !important; }';
            document.head.append(guide);
            """, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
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
            if trusted, message.name == "aside", let aside = message.body as? Bool {
                parent.aside = aside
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
