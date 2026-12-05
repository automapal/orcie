import Foundation

final class StubURLProtocol: URLProtocol {
    struct Reply { var status: Int; var body: String; var error: Bool = false }
    nonisolated(unsafe) static var replies: [Reply] = []
    nonisolated(unsafe) static var requestCount = 0
    private static let lock = NSLock()

    static func reset(_ r: [Reply]) { lock.lock(); replies = r; requestCount = 0; lock.unlock() }
    static func next() -> Reply? { lock.lock(); defer { lock.unlock() }; requestCount += 1; return replies.isEmpty ? nil : replies.removeFirst() }

    static func session() -> URLSession {
        let c = URLSessionConfiguration.ephemeral; c.protocolClasses = [StubURLProtocol.self]; return URLSession(configuration: c)
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let r = Self.next() else { client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost)); return }
        if r.error { client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost)); return }
        let resp = HTTPURLResponse(url: request.url!, statusCode: r.status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/event-stream"])!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(r.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
