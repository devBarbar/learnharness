import Foundation
import Security

struct Lesson: Decodable, Identifiable {
    let id, title, kind, updatedAt: String
    let busy, pending: Bool
    let folderId, courseId: String?
}

struct SessionFolder: Decodable, Identifiable {
    let id, name, path, accent: String
    let parentId: String?
}

struct ReasoningQueue: Decodable {
    let due, fresh: Int
    let resume: Bool
    let nextDate: String?
    let token: String?
}
struct Library: Decodable {
    let lessonSources: Bool?
    let lessons: [Lesson]
    let folders: [SessionFolder]?
    let reasoning: ReasoningQueue?
}
struct Created: Decodable { let id: String; let skippedSources: [String]? }
struct Grant: Decodable { let token: String }
struct Receipt: Decodable { let ok: Bool }
struct Failure: Decodable, LocalizedError {
    let error: String
    var errorDescription: String? { error }
}
/// No answer from the Mac. What was sent may still have arrived.
struct Unreachable: LocalizedError {
    var errorDescription: String? { "Can’t reach Learning Harness. Check Tailscale and your connection to the server." }
}

struct Session: Decodable {
    let tutorModel: TutorChoice?
    let modelVersion: String?
    let lessonSources: [LessonSource]?
    struct CourseBinding: Decodable { let courseId: String; let lessonId: String? }
    let course: CourseBinding?
    let readOnly: Bool?
    struct FeedbackDetail: Codable, Equatable {
        let id, kind: String
    }
    struct Entry: Codable, Equatable {
        let role, text: String
        var image: String? = nil
        var speechKey: String? = nil
        var demo: Demo? = nil
        var feedback: FeedbackDetail? = nil
    }
    struct Demo: Codable, Equatable, Identifiable {
        let id: String
        var html: String
    }
    struct Plan: Codable, Equatable {
        struct Node: Codable, Equatable { let id, title, status: String }
        struct Edge: Codable, Equatable { let from, to: String }
        let nodes: [Node]
        let edges: [Edge]
        struct Readiness: Codable, Equatable {
            struct Topic: Codable, Equatable {
                struct Attempt: Codable, Equatable {
                    let at: Double
                    let kind, result: String
                    let score: Int?
                }
                let id, title, level, next: String
                let score, change: Int?
                let practice: Int
                let latest, reason: String?
                let due: Double?
                let struggling, mock: Bool
                let attempts: [Attempt]
            }
            let topics: [Topic]
            let ended, pending: Bool
            let weakest: String?
        }
        var readiness: Readiness?
        var canStudy = false
        var readinessFailed = false

        enum CodingKeys: String, CodingKey { case nodes, edges, readiness, canStudy, readinessFailed }
        init(from decoder: Decoder) throws {
            let input = try decoder.container(keyedBy: CodingKeys.self)
            nodes = try input.decode([Node].self, forKey: .nodes)
            edges = try input.decode([Edge].self, forKey: .edges)
            readiness = try input.decodeIfPresent(Readiness.self, forKey: .readiness)
        }
    }
    struct Problem: Decodable { let id, statement: String }
    struct Question: Decodable {
        struct Option: Decodable { let value, label: String; let description: String? }
        let id, question, kind, mode: String
        let context: String?
        let options: [Option]
        /// When it was asked, in milliseconds. Only a check has it.
        let check: Double?
        /// The question this one continues after a check, and what was already written for it.
        let resumes, draft: String?
    }
    let title, revision: String
    let metadata: String?
    let folder: SessionFolder?
    let items: [Entry]
    let plan: Plan?
    let question: Question?
    let problem: Problem?
    let reasoning: String?
    let starter: String?
    let busy, desktopOnly, failed: Bool
    let failureReason: String?
    /// The tutor still owes an answer to the last message.
    let canRetry: Bool?
    /// Notebook pages that would go along with the next answer. Missing on an older desktop.
    let pages: Int?
    /// Deepgram is chosen for dictation on the Mac. Missing on an older desktop.
    let liveDictation: Bool?
    /// The language dictated in this session. Missing on an older desktop.
    let dictationLanguage: String?
    /// The question put aside for a check.
    let aside: String?
    /// The IDs of what this app sent lately. Missing on an older desktop.
    let arrived: [String]?

    /// What the next message answers. Nothing while the tutor works.
    var slot: String? {
        if busy || desktopOnly || readOnly == true { return nil }
        return question.map { $0.resumes ?? $0.id } ?? problem?.id ?? "chat"
    }
    /// The question or problem on the screen.
    var asked: String? { question?.id ?? problem?.id }
    /// Everything since the learner's last message.
    var reply: ArraySlice<Entry> { items[(items.lastIndex { $0.role == "user" }.map { $0 + 1 } ?? 0)...] }
    var action: String { question != nil ? "answer" : problem != nil ? "thinking" : "text" }
    /// Whether this can be sent now. Notebook pages answer a written question on their own.
    func accepts(_ draft: Draft, pages: Int? = nil) -> Bool {
        guard !busy, draft.text.utf16.count <= 32000 else { return false }
        if let question, question.mode != "text" { return !draft.choices.isEmpty }
        // An older desktop sends no page count and needs text.
        let written = asked != nil && course == nil && self.pages != nil && (pages ?? self.pages ?? 0) > 0
        return written || !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    /// Whether a draft that left this device without a reply was saved after all.
    func received(_ draft: Draft) -> Bool { draft.sent.map { arrived?.contains($0) == true } ?? false }
    /// What an answer still needs, when `accepts` says no.
    func missing(_ draft: Draft) -> String {
        if draft.text.utf16.count > 32000 { return "Shorten the text to 32,000 characters before sending." }
        if let question, question.mode != "text" { return "Choose an answer on the card first." }
        return asked == nil ? "Type a message first." : "Write or type your answer first."
    }
}

struct Review: Decodable {
    struct Card: Decodable { let id, question, propositionName: String }
    let ticket: Card?
    let remaining: Int
    let nextDue: Double?
}
struct Reveal: Decodable { let answer: String; let intervals: [String: Double] }

enum Keychain {
    static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: Bundle.main.bundleIdentifier!,
         kSecAttrAccount as String: Client.pairingID]
    }
    static func read() -> String? {
        var request = query
        request[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
    static func save(_ token: String?) throws {
        let q = query as CFDictionary
        let status: OSStatus
        if let token {
            let attrs: [String: Any] = [kSecValueData as String: Data(token.utf8),
                                      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
            let added = SecItemAdd(query.merging(attrs) { $1 } as CFDictionary, nil)
            status = added == errSecDuplicateItem ? SecItemUpdate(q, attrs as CFDictionary) : added
        } else {
            status = SecItemDelete(q)
            if status == errSecItemNotFound { return }
        }
        guard status == errSecSuccess else { throw Failure(error: "Couldn’t update the pairing in Keychain.") }
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct Client {
    static let host = Bundle.main.object(forInfoDictionaryKey: "LearningHost") as? String ?? ""
    static let port = Int(Bundle.main.object(forInfoDictionaryKey: "LearningPort") as? String ?? "") ?? 8443
    // A server move can preserve the original Keychain account for the same library.
    static var pairingID: String {
        let id = Bundle.main.object(forInfoDictionaryKey: "LearningPairingID") as? String ?? ""
        return id.isEmpty ? host : id
    }
    private static let transport = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
    let token: String

    static func url(_ path: String, query: [String: String] = [:], fragment: String? = nil) throws -> URL {
        var components = URLComponents()
        components.scheme = "https"
        components.host = Self.host
        guard (1024...65535).contains(Self.port) else { throw Failure(error: "Invalid Learning Harness port.") }
        components.port = Self.port
        components.path = path
        components.fragment = fragment
        if !query.isEmpty { components.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) } }
        guard Self.host.hasSuffix(".ts.net"), let url = components.url else {
            throw Failure(error: "This build needs the desktop Tailscale host configured.")
        }
        return url
    }

    func send<T: Decodable>(_ type: T.Type, _ body: [String: Any]? = nil, query: [String: String] = [:]) async throws -> T {
        let url = try Self.url(token == "pair" ? "/api/mobile/pair" : "/api/mobile", query: query)
        let reviewAI = ["grade-review", "speak-review"].contains(body?["action"] as? String ?? "")
        var request = URLRequest(url: url, timeoutInterval: reviewAI ? 90 : 30)
        request.setValue(token, forHTTPHeaderField: "X-LearnHarness-Mobile")
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await perform(request)
        try check(data, response)
        return try JSONDecoder().decode(type, from: data)
    }

    func preferences(_ patch: [String: Any]?) async throws -> SharedPreferences {
        var request = URLRequest(url: try Self.url("/api/settings/preferences"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        request.setValue(token, forHTTPHeaderField: "X-LearnHarness-Mobile")
        if let patch {
            request.httpMethod = "PATCH"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: patch)
        }
        let (data, response) = try await perform(request)
        try check(data, response)
        return try JSONDecoder().decode(SharedPreferences.self, from: data)
    }

    func previewCardFile<T: Decodable>(_ type: T.Type, file: URL) async throws -> T {
        try await upload(type, file: file, query: [:])
    }

    func copySource(_ file: URL) async throws -> LessonSource {
        try await upload(LessonSource.self, file: file, query: ["upload": "lesson"])
    }

    private func upload<T: Decodable>(_ type: T.Type, file: URL, query: [String: String]) async throws -> T {
        let boundary = UUID().uuidString
        let name = file.lastPathComponent.components(separatedBy: CharacterSet.controlCharacters
            .union(CharacterSet(charactersIn: "\"\\"))).joined(separator: "_")
        var body = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\nContent-Type: application/octet-stream\r\n\r\n".utf8)
        let scoped = file.startAccessingSecurityScopedResource()
        do {
            defer { if scoped { file.stopAccessingSecurityScopedResource() } }
            let handle = try FileHandle(forReadingFrom: file)
            defer { try? handle.close() }
            let limit = 25 * 1024 * 1024
            var remaining = limit
            while let bytes = try handle.read(upToCount: min(1024 * 1024, remaining + 1)), !bytes.isEmpty {
                guard bytes.count <= remaining else { throw Failure(error: "Choose a file up to 25 MiB.") }
                body.append(bytes)
                remaining -= bytes.count
            }
        }
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        var request = URLRequest(url: try Self.url("/api/mobile", query: query), timeoutInterval: 150)
        request.httpMethod = "POST"
        request.setValue(token, forHTTPHeaderField: "X-LearnHarness-Mobile")
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        let (data, response) = try await perform(request)
        try check(data, response)
        return try JSONDecoder().decode(type, from: data)
    }

    private func perform(_ request: URLRequest) async throws -> (Data, URLResponse) {
        let data: Data
        let response: URLResponse
        do { (data, response) = try await Self.transport.data(for: request) }
        catch {
            try Task.checkCancellation()
            throw Unreachable()
        }
        return (data, response)
    }

    private func check(_ data: Data, _ response: URLResponse) throws {
        let status = (response as? HTTPURLResponse)?.statusCode
        if status == 204 { throw Unchanged() }
        guard status == 200 else {
            throw (try? JSONDecoder().decode(Failure.self, from: data)) ?? Failure(error: "Check that the desktop app is up to date.")
        }
    }

    private func notebookRequest(_ id: String, _ resource: String, _ method: String,
                                 query: [String: String] = [:], body: Data? = nil) async throws -> (Data, URLResponse) {
        let url = try Self.url("/api/companion/" + resource, query: query)
        var request = URLRequest(url: url, timeoutInterval: resource == "transcribe" ? 150 : 45)
        request.httpMethod = method
        request.setValue(token, forHTTPHeaderField: "X-LearnHarness-Mobile")
        request.setValue(id, forHTTPHeaderField: "X-LearnHarness-Lesson")
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return try await perform(request)
    }

    // The web sheet can only manage pages. The token stays in URLSession and
    // only a native tap can request transcription or submit an answer.
    func notebook(_ id: String, message: [String: Any]) async throws -> [String: Any] {
        guard let resource = message["resource"] as? String, let method = message["method"] as? String,
              ["GET state", "GET page", "GET file", "PUT page", "DELETE page", "PUT chapter"].contains(method + " " + resource),
              let query = message["query"] as? [String: String], let body = message["body"] as? String else {
            throw Failure(error: "Unsupported notebook request.")
        }
        let (data, response) = try await notebookRequest(id, resource, method, query: query,
                                                         body: body.isEmpty ? nil : Data(body.utf8))
        let status = (response as? HTTPURLResponse)?.statusCode ?? 500
        if resource == "file", status == 200 {
            return ["status": status, "image": response.mimeType ?? "image/jpeg", "body": data.base64EncodedString()]
        }
        return ["status": status, "body": String(decoding: data, as: UTF8.self)]
    }

    func transcribe(_ id: String, pages: [String]) async throws -> String {
        struct Transcript: Decodable { let text: String }
        let body = try JSONSerialization.data(withJSONObject: ["chatId": id, "pageIds": pages] as [String: Any])
        let (data, response) = try await notebookRequest(id, "transcribe", "POST", body: body)
        try check(data, response)
        let text = try JSONDecoder().decode(Transcript.self, from: data).text
        guard !text.isEmpty else { throw Failure(error: "No writing was recognized. Try again or type your answer.") }
        return text
    }

    /// The way to Deepgram for one recording. The key stays on the Mac.
    func dictation(_ id: String, _ language: String?) async throws -> LiveSpeech.Grant {
        var body = ["action": "dictate"]
        // An older desktop knows one language for everything.
        if let language { body["id"] = id; body["language"] = language }
        return try await send(LiveSpeech.Grant.self, body)
    }

    struct Unchanged: Error {}
    func listen(id: String, key: String, receive: @MainActor (SpeechPart) -> Void) async throws {
        var request = URLRequest(url: try Self.url("/api/mobile"), timeoutInterval: 120)
        request.httpMethod = "POST"
        request.setValue(token, forHTTPHeaderField: "X-LearnHarness-Mobile")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["action": "listen", "id": id, "speechKey": key])
        try await readSpeech(request, retries: 20, receive: receive)
    }

    private func readSpeech(_ request: URLRequest, retries: Int, receive: @MainActor (SpeechPart) -> Void) async throws {
        let (bytes, response) = try await Self.transport.bytes(for: request)
        // Desktop auto-read may already be generating this reply. Wait for
        // its cached audio without retrying a failed or partial stream.
        if (response as? HTTPURLResponse)?.statusCode == 409, retries > 0 {
            bytes.task.cancel()
            try await Task.sleep(for: .seconds(2))
            return try await readSpeech(request, retries: retries - 1, receive: receive)
        }
        defer { bytes.task.cancel() }
        let decoder = JSONDecoder()
        for try await line in bytes.lines {
            try Task.checkCancellation()
            let data = Data(line.utf8)
            try check(data, response)
            let part = try decoder.decode(SpeechPart.self, from: data)
            if part.type == "done" { return }
            guard part.type == "chunk", part.audio != nil else {
                throw Failure(error: "Couldn’t prepare audio. Check Read aloud in Settings.")
            }
            await receive(part)
        }
        throw Failure(error: "Audio was interrupted. Try again.")
    }

    func session(_ id: String, previous: Session?) async throws -> Session {
        var query = ["id": id]
        if let previous {
            query["revision"] = previous.revision
            query["metadata"] = previous.metadata
            query["busy"] = String(previous.busy)
            query["failed"] = String(previous.failed)
        }
        return try await send(Session.self, query: query)
    }
}
