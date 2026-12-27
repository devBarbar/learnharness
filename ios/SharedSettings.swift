import SwiftUI
import WebKit

struct SharedPreferences: Decodable {
    struct Reading: Decodable {
        let paperStyle: String?
        let readSize: Double?
        let showConfidence: Bool?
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
            for key in ["paperStyle", "readSize", "showConfidence"] {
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
            defaults.set(result.reading.showConfidence ?? true, forKey: "showConfidence")
            defaults.set(result.expandWhy ?? false, forKey: "expandWhy")
            autoRead = result.autoRead
            error = nil
        } catch {
            if ticket == revision && !Task.isCancelled { self.error = error.localizedDescription }
        }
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
