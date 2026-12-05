import Foundation

enum APIError: Error, Equatable {
    case badURL
    case streamTooLarge
    case badResponse
    case decoding
    case signedOut                      
    case mfa(String)                    
    case rateLimited(retryAfter: Int)   
    case server(status: Int, message: String)
}

final class APIClient {
    private(set) var builder: RequestBuilder
    private let session: URLSession

    init(builder: RequestBuilder, session: URLSession = .shared) {
        self.builder = builder
        self.session = session
    }

    func setCSRF(_ token: String?) { builder.csrf = token }

    @discardableResult
    func send(_ method: String, _ path: String, body: Encodable? = nil) async throws -> Data {
        let req = try builder.request(method, path, body: body)
        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse else { throw APIError.badResponse }
        if (200..<300).contains(http.statusCode) { return data }
        throw Self.error(status: http.statusCode, data: data, retryAfter: http.value(forHTTPHeaderField: "Retry-After"))
    }

    func get<T: Decodable>(_ path: String, as: T.Type = T.self) async throws -> T {
        try Self.decode(try await send("GET", path))
    }

    func post<T: Decodable>(_ path: String, body: Encodable? = nil, as: T.Type = T.self) async throws -> T {
        try Self.decode(try await send("POST", path, body: body))
    }

    static func decode<T: Decodable>(_ data: Data) throws -> T {
        do { return try JSONDecoder().decode(T.self, from: data) } catch { throw APIError.decoding }
    }

    func events(onConnect: @escaping @Sendable () -> Void = {}) -> AsyncThrowingStream<SSEEvent, Error> {
        EventStreamer(builder: builder, session: session).events(onConnect: onConnect)
    }

    static func error(status: Int, data: Data, retryAfter: String?) -> APIError {
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let message = obj?["error"] as? String ?? HTTPURLResponse.localizedString(forStatusCode: status)
        switch status {
        case 401: return .signedOut
        case 403 where message == "2fa required": return .mfa(obj?["mfa"] as? String == "enroll" ? "enroll" : "verify")
        case 429: return .rateLimited(retryAfter: Int(retryAfter ?? "") ?? 0)
        default: return .server(status: status, message: message)
        }
    }
}
