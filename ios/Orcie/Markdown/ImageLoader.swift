import UIKit

enum ImageLoader {
    static let maxBytes = 5 * 1024 * 1024
    static func isLoadable(_ s: String) -> URL? {
        guard let u = URL(string: s), u.scheme?.lowercased() == "https", u.host?.isEmpty == false, u.user == nil, u.password == nil else { return nil }
        return u
    }
    static func makeSession() -> URLSession {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieStorage = nil; c.httpShouldSetCookies = false; c.urlCache = nil; c.urlCredentialStorage = nil
        c.timeoutIntervalForRequest = 15; c.timeoutIntervalForResource = 30
        return URLSession(configuration: c)
    }
    static func load(_ url: URL, session: URLSession = makeSession()) async -> UIImage? {
        guard url.scheme?.lowercased() == "https" else { return nil }
        guard let (data, resp) = try? await session.data(from: url), let http = resp as? HTTPURLResponse, http.statusCode == 200,
              (http.value(forHTTPHeaderField: "Content-Type") ?? "").lowercased().hasPrefix("image/"), data.count <= maxBytes else { return nil }
        return UIImage(data: data)
    }
}
