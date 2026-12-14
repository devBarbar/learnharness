import Foundation
import Security

struct Lesson: Decodable, Identifiable {
    let id, title, kind, updatedAt: String
    let busy, pending: Bool
}

struct Library: Decodable { let lessons: [Lesson] }
struct Created: Decodable { let id: String }
struct Grant: Decodable { let token: String }
struct Receipt: Decodable { let ok: Bool }
struct Failure: Decodable, LocalizedError {
    let error: String
    var errorDescription: String? { error }
}

struct Session: Decodable {
    struct Entry: Codable, Equatable { let role, text: String }
    struct Plan: Codable, Equatable {
        struct Node: Codable, Equatable { let id, title, status: String }
        struct Edge: Codable, Equatable { let from, to: String }
        let nodes: [Node]
        let edges: [Edge]
    }
    struct Problem: Decodable { let id, statement: String }
    struct Question: Decodable {
        struct Option: Decodable { let value, label: String; let description: String? }
        let id, question, kind, mode: String
        let context: String?
        let options: [Option]
    }
    let title, revision: String
    let items: [Entry]
    let plan: Plan?
    let question: Question?
    let problem: Problem?
    let busy, desktopOnly, failed: Bool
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
         kSecAttrAccount as String: Client.host]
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
    private static let transport = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
    let token: String

    func send<T: Decodable>(_ type: T.Type, _ body: [String: Any]? = nil, query: [String: String] = [:]) async throws -> T {
        var components = URLComponents()
        components.scheme = "https"
        components.host = Self.host
        components.port = 8443
        components.path = token == "pair" ? "/api/mobile/pair" : "/api/mobile"
        if !query.isEmpty { components.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) } }
        guard Self.host.hasSuffix(".ts.net"), let url = components.url else {
            throw Failure(error: "This build needs the desktop Tailscale host configured.")
        }
        var request = URLRequest(url: url, timeoutInterval: 30)
        request.setValue(token, forHTTPHeaderField: "X-LearnHarness-Mobile")
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let data: Data
        let response: URLResponse
        do { (data, response) = try await Self.transport.data(for: request) }
        catch {
            try Task.checkCancellation()
            throw Failure(error: "Can’t reach Windows. Check Tailscale and keep Learning Harness open on the PC.")
        }
        let status = (response as? HTTPURLResponse)?.statusCode
        if status == 204 { throw Unchanged() }
        guard status == 200 else {
            throw (try? JSONDecoder().decode(Failure.self, from: data)) ?? Failure(error: "Check that the desktop app is up to date.")
        }
        return try JSONDecoder().decode(type, from: data)
    }

    struct Unchanged: Error {}
    func session(_ id: String, previous: Session?) async throws -> Session {
        var query = ["id": id]
        if let previous {
            query["revision"] = previous.revision
            query["busy"] = String(previous.busy)
            query["failed"] = String(previous.failed)
        }
        return try await send(Session.self, query: query)
    }
}
