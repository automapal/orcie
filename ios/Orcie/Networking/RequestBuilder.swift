import Foundation

struct RequestBuilder {
    var baseURL: URL
    var origin: String
    var csrf: String?

    static let productionOrigin = "https://orcie.example.com"

    init(baseURL: URL, origin: String? = nil, csrf: String? = nil) {
        self.baseURL = baseURL
        if let origin { self.origin = origin } else {
            var c = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
            c.path = ""
            self.origin = c.string ?? Self.productionOrigin
        }
        self.csrf = csrf
    }

    func request(_ method: String, _ path: String, body: Encodable? = nil) throws -> URLRequest {
        guard let url = URL(string: path, relativeTo: baseURL)?.absoluteURL else { throw APIError.badURL }
        var r = URLRequest(url: url)
        r.httpMethod = method
        r.setValue("application/json", forHTTPHeaderField: "Accept")
        if method != "GET" && method != "HEAD" {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.setValue(origin, forHTTPHeaderField: "Origin")
            if let csrf, !csrf.isEmpty { r.setValue(csrf, forHTTPHeaderField: "X-CSRF") }
            r.httpBody = try body.map { try JSONEncoder().encode(AnyEncodable($0)) } ?? Data("{}".utf8)
        }
        return r
    }

    func eventStream() throws -> URLRequest {
        var r = try request("GET", "/api/events")
        r.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        r.timeoutInterval = 3600
        return r
    }
}

private struct AnyEncodable: Encodable {
    let value: Encodable
    init(_ v: Encodable) { value = v }
    func encode(to encoder: Encoder) throws { try value.encode(to: encoder) }
}
