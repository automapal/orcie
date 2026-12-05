import XCTest
@testable import Orcie

final class EventStreamerTests: XCTestCase {
    let base = URL(string: "http://localhost:8080")!
    func streamer() -> EventStreamer {
        EventStreamer(builder: RequestBuilder(baseURL: base), session: StubURLProtocol.session(), baseDelay: 0.01, maxDelay: 0.02)
    }

    func testRealStreamBodyDispatchesEvents() async throws {
        let body = ": ping\n\ndata: {\"type\":\"state\"}\n\n: ping\n\ndata: {\"type\":\"message\",\"conv\":\"a\"}\n\n"
        var got = [String]()
        for try await e in SSELineReader.events(from: AsyncStream<UInt8> { c in body.utf8.forEach { c.yield($0) }; c.finish() }) { got.append(e.data) }
        XCTAssertEqual(got, ["{\"type\":\"state\"}", "{\"type\":\"message\",\"conv\":\"a\"}"])
    }

    func testEventsOverURLSessionAndReconnectAfterEnd() async throws {
        StubURLProtocol.reset([.init(status: 200, body: "data: one\n\n"), .init(status: 200, body: "data: two\n\n")])
        var got = [String](); let connects = Counter()
        for try await e in streamer().events(onConnect: { connects.inc() }) { got.append(e.data); if got.count == 2 { break } }
        XCTAssertEqual(got, ["one", "two"])
        XCTAssertEqual(connects.value, 2)
    }

    func testRetriesOnNetworkErrorAnd5xx() async throws {
        StubURLProtocol.reset([.init(status: 0, body: "", error: true), .init(status: 503, body: ""), .init(status: 200, body: "data: ok\n\n")])
        for try await e in streamer().events() { XCTAssertEqual(e.data, "ok"); break }
        XCTAssertEqual(StubURLProtocol.requestCount, 3)
    }

    func testUnauthorizedStopsWithoutRetry() async {
        StubURLProtocol.reset([.init(status: 401, body: "{}"), .init(status: 200, body: "data: late\n\n")])
        do { for try await _ in streamer().events() {}; XCTFail("should throw") }
        catch { XCTAssertEqual(error as? APIError, .signedOut) }
        XCTAssertEqual(StubURLProtocol.requestCount, 1)
    }

    func testForbiddenStopsWithMfa() async {
        StubURLProtocol.reset([.init(status: 403, body: "{}")])
        do { for try await _ in streamer().events() {}; XCTFail("should throw") }
        catch { XCTAssertEqual(error as? APIError, .mfa("verify")) }
        XCTAssertEqual(StubURLProtocol.requestCount, 1)
    }

    func testBackoffIsCapped() async throws {
        StubURLProtocol.reset(Array(repeating: .init(status: 500, body: ""), count: 5) + [.init(status: 200, body: "data: z\n\n")])
        let t0 = Date()
        for try await _ in streamer().events() { break }
        XCTAssertLessThan(Date().timeIntervalSince(t0), 2) 
    }

    func testDecodingFailureIsAPIError() {
        struct M: Decodable { let a: Int }
        XCTAssertThrowsError(try APIClient.decode(Data("{}".utf8)) as M) { XCTAssertEqual($0 as? APIError, .decoding) }
    }
}

final class Counter: @unchecked Sendable {
    private let l = NSLock(); private var n = 0
    func inc() { l.lock(); n += 1; l.unlock() }
    var value: Int { l.lock(); defer { l.unlock() }; return n }
}

final class StreamCapTests: XCTestCase {
    func testOverlongLineThrows() async {
        let body = "data: " + String(repeating: "x", count: SSELineReader.maxLineBytes + 10) + "\n\n"
        do {
            for try await _ in SSELineReader.events(from: AsyncStream<UInt8> { c in body.utf8.forEach { c.yield($0) }; c.finish() }) {}
            XCTFail("should throw")
        } catch { XCTAssertEqual(error as? APIError, .streamTooLarge) }
    }
    func testEventDataTotalIsCapped() async {
        let line = "data: " + String(repeating: "y", count: 60_000) + "\n"
        let body = String(repeating: line, count: 20) + "\n"
        do {
            for try await _ in SSELineReader.events(from: AsyncStream<UInt8> { c in body.utf8.forEach { c.yield($0) }; c.finish() }) {}
            XCTFail("should throw")
        } catch { XCTAssertEqual(error as? APIError, .streamTooLarge) }
    }
}
