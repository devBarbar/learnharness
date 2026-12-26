import SwiftUI

/// What each version added, as the Mac lists it in `changelog.json`.
struct Changelog: Decodable {
    struct Version: Decodable, Identifiable {
        let version, date: String
        /// Set when the changes reach this device only with a new TestFlight build.
        let app: Bool?
        let points: [String]
        var id: String { version }

        /// "2026-12-26" reads "26 Dec 2026", as on the Mac.
        var day: String {
            let parts = date.split(separator: "-").compactMap { Int($0) }
            let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
            guard parts.count == 3, months.indices.contains(parts[1] - 1) else { return date }
            return "\(parts[2]) \(months[parts[1] - 1]) \(parts[0])"
        }

        func needsNewerApp(than installed: String) -> Bool {
            app == true && Changelog.isOlder(installed, than: version)
        }
    }
    let versions: [Version]

    /// Parts compare as numbers, so 1.9 is older than 1.10.
    static func isOlder(_ a: String, than b: String) -> Bool {
        let left = a.split(separator: ".").map { Int($0) ?? 0 }, right = b.split(separator: ".").map { Int($0) ?? 0 }
        for index in 0..<max(left.count, right.count) {
            let l = index < left.count ? left[index] : 0, r = index < right.count ? right[index] : 0
            if l != r { return l < r }
        }
        return false
    }
}

struct ChangelogScreen: View {
    /// The same number as the newest version in the list when this build was made.
    static let installed = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    let client: Client
    @State private var versions: [Changelog.Version]?
    @State private var error: String?
    @State private var attempt = 0

    var body: some View {
        List {
            if let versions {
                ForEach(versions) { entry in
                    Section {
                        ForEach(entry.points, id: \.self) { point in
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text("•").foregroundStyle(.secondary).accessibilityHidden(true)
                                Text(point)
                            }
                        }
                        if entry.needsNewerApp(than: Self.installed) {
                            let device = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
                            Label("This \(device) has \(Self.installed). Install the newest build from TestFlight to get this.",
                                  systemImage: "info.circle")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    } header: {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text("Version \(entry.version)").font(.headline).foregroundStyle(.primary)
                            Text(entry.day).font(.subheadline)
                        }.textCase(nil)
                    }
                }
            } else if let error {
                Section {
                    Text(error).foregroundStyle(.red)
                    Button("Try again") { attempt += 1 }
                }
            } else {
                ProgressView("Loading…").frame(maxWidth: .infinity)
            }
        }
        .navigationTitle("What’s new").navigationBarTitleDisplayMode(.inline)
        .task(id: attempt) {
            error = nil
            do {
                let result = try await client.send(Changelog.self, query: ["view": "changelog"])
                if !Task.isCancelled { versions = result.versions }
            } catch is DecodingError {
                // A Mac from before this list answers with the library instead.
                if !Task.isCancelled { error = "The Mac doesn’t have this list yet. Update Learning Harness on the Mac." }
            } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        }
    }
}
