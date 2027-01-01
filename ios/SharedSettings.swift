import SwiftUI
import WebKit

struct SharedPreferences: Decodable {
    struct Reading: Decodable {
        let paperStyle: String?
        let readSize: Double?
    }
    let reading: Reading
    let autoRead: Bool
    let expandWhy: Bool?
}

@MainActor
final class PreferenceSync: ObservableObject {
    @Published var saving = false
    @Published var error: String?
    @Published var autoRead = false
    private var revision = 0
    private var seeded = false

    func refresh(_ client: Client) async {
        guard !saving else { return }
        let defaults = UserDefaults.standard
        var reading: [String: Any] = [:]
        if !seeded {
            for key in ["paperStyle", "readSize"] {
                reading[key] = defaults.object(forKey: key)
            }
        }
        let seed: [String: Any]? = reading.isEmpty ? nil : ["seed": true, "reading": reading]
        await sync(client, patch: seed)
    }

    func save(_ client: Client, _ patch: [String: Any]) {
        guard !saving else { return }
        saving = true
        Task {
            defer { saving = false }
            await sync(client, patch: patch)
        }
    }

    private func sync(_ client: Client, patch: [String: Any]?) async {
        revision += 1
        let ticket = revision
        do {
            let result = try await client.preferences(patch)
            guard ticket == revision, !Task.isCancelled else { return }
            seeded = true
            let defaults = UserDefaults.standard
            defaults.set(result.reading.paperStyle ?? "system", forKey: "paperStyle")
            defaults.set(result.reading.readSize ?? 1, forKey: "readSize")
            defaults.set(result.expandWhy ?? false, forKey: "expandWhy")
            autoRead = result.autoRead
            error = nil
        } catch {
            if ticket == revision && !Task.isCancelled { self.error = error.localizedDescription }
        }
    }
}

struct StudySettings: View {
    let client: Client
    let disconnect: () throws -> Void
    @ObservedObject var preferences: PreferenceSync
    @Environment(\.dismiss) private var dismiss
    @AppStorage("paperStyle") private var paperStyle = "system"
    @AppStorage("readSize") private var readSize = 1.0
    @ScaledMetric private var baseSize: CGFloat = 18
    @State private var draft: Double?
    @State private var signingOut = false
    @State private var error: String?

    private var scale: Double { draft ?? readSize }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    HStack {
                        Text("Study settings").font(.system(.largeTitle, design: .serif, weight: .bold)).foregroundStyle(StudyStyle.ink)
                            .accessibilityAddTraits(.isHeader)
                        Spacer()
                        Button("Done") { dismiss() }.buttonStyle(.bordered).buttonBorderShape(.capsule)
                            .font(.headline).frame(minHeight: 44)
                    }
                    reading.disabled(preferences.saving)
                    VStack(spacing: 0) {
                        NavigationLink { SharedSettingsScreen(client: client) } label: {
                            Label("All settings", systemImage: "slider.horizontal.3")
                            Spacer()
                            StudyChevron()
                        }.frame(minHeight: 54)
                        Divider()
                        NavigationLink { ChangelogScreen(client: client) } label: {
                            Label("What’s new", systemImage: "sparkles")
                            Spacer()
                            Text(ChangelogScreen.installed).foregroundStyle(StudyStyle.secondary)
                            StudyChevron()
                        }.frame(minHeight: 54)
                    }.padding(.horizontal, 16).background(StudyStyle.surface, in: RoundedRectangle(cornerRadius: 18))
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Paired computer").font(.headline).accessibilityAddTraits(.isHeader)
                        Label(Client.host, systemImage: "desktopcomputer")
                            .font(.subheadline).foregroundStyle(StudyStyle.secondary).textSelection(.enabled)
                        Button("Disconnect", role: .destructive) { signingOut = true }.foregroundStyle(.red).frame(minHeight: 44)
                            .confirmationDialog("Disconnect this device?", isPresented: $signingOut) {
                                Button("Disconnect", role: .destructive) {
                                    do { try disconnect() } catch { self.error = error.localizedDescription }
                                }
                            }
                        if let error { Text(error).foregroundStyle(.red) }
                    }
                }.padding(24)
            }.background(StudyStyle.paper).toolbar(.hidden, for: .navigationBar)
                .task { await preferences.refresh(client) }
        }.tint(StudyStyle.accent)
    }

    private var reading: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Reading").font(.title3.bold()).accessibilityAddTraits(.isHeader)
            ViewThatFits(in: .horizontal) {
                HStack { Text("Appearance").fixedSize(); Spacer(); appearance.frame(width: 264) }
                VStack(alignment: .leading) { Text("Appearance"); appearance }
            }
            HStack(spacing: 14) {
                StudyStamp(cover: .moon, size: 54)
                VStack(alignment: .leading, spacing: 4) {
                    Text("Orbital motion").font(.system(size: baseSize * scale * 1.1, weight: .bold, design: .serif))
                    Text("The Moon is always falling toward Earth.").font(.system(size: baseSize * scale))
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }.foregroundStyle(StudyStyle.ink).padding(16).background(StudyStyle.wash, in: RoundedRectangle(cornerRadius: 16))
            HStack {
                Text("Lesson text")
                Spacer()
                Text("\(Int((scale * 100).rounded()))%").monospacedDigit().foregroundStyle(StudyStyle.accent)
            }
            HStack {
                Text("A").font(.footnote).accessibilityHidden(true)
                Slider(value: Binding(get: { scale }, set: { draft = $0 }), in: 0.85...1.5, step: 0.05) { editing in
                    if !editing, let value = draft {
                        preferences.save(client, ["reading": ["readSize": min(1.5, max(0.85, value))]])
                    }
                }.accessibilityLabel("Lesson text").accessibilityValue("\(Int((scale * 100).rounded()))%")
                    .onChange(of: preferences.saving) { _, busy in if !busy { draft = nil } }
                Text("A").font(.title2).accessibilityHidden(true)
            }
            if let issue = preferences.error { Text(issue).foregroundStyle(.red) }
        }
    }

    private var appearance: some View {
        Picker("Appearance", selection: Binding(get: { paperStyle }, set: { preferences.save(client, ["reading": ["paperStyle": $0]]) })) {
            Text("System").tag("system")
            Text("Light").tag("light")
            Text("Dark").tag("dark")
        }.pickerStyle(.segmented)
    }
}

struct SharedSettingsScreen: View {
    let client: Client
    @State private var failure: String?
    @State private var attempt = 0
    @State private var loading = true

    var body: some View {
        ZStack {
            if let failure {
                ContentUnavailableView {
                    Label("Settings", systemImage: "gearshape")
                } description: {
                    Text(failure)
                } actions: {
                    Button("Try again") { loading = true; attempt += 1; self.failure = nil }
                }
            } else {
                SettingsWebView(client: client, loading: $loading, failure: $failure).id(attempt)
                if loading { ProgressView("Loading settings…") }
            }
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct SettingsWebView: UIViewRepresentable {
    let client: Client
    @Binding var loading: Bool
    @Binding var failure: String?

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.mediaTypesRequiringUserActionForPlayback = []
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = context.coordinator
        web.allowsLinkPreview = false
        do {
            let url = try Client.url("/mobile-settings")
            var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
            request.setValue(client.token, forHTTPHeaderField: "X-LearnHarness-Mobile")
            web.load(request)
        } catch { Task { @MainActor in failure = error.localizedDescription } }
        return web
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate {
        let parent: SettingsWebView
        init(_ parent: SettingsWebView) { self.parent = parent }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let url = action.request.url
            if action.targetFrame?.isMainFrame == true, url == (try? Client.url("/mobile-settings")),
               action.request.value(forHTTPHeaderField: "X-LearnHarness-Mobile") == parent.client.token {
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
            if action.navigationType == .linkActivated, let url, url.scheme == "https", url.host != Client.host {
                UIApplication.shared.open(url)
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            guard (response.response as? HTTPURLResponse)?.statusCode == 200 else {
                parent.failure = "Check your Tailscale account and pair this device again if needed."
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { parent.loading = false }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            parent.failure = error.localizedDescription
        }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            parent.failure = error.localizedDescription
        }
    }
}
