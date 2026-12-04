import XCTest
@testable import Orcie

final class SSEParserTests: XCTestCase {
    private func run(_ lines: [String]) -> [SSEEvent] {
        var p = SSEParser(); return lines.compactMap { p.feed(line: $0) }
    }
    func testDataEvent() {
        XCTAssertEqual(run(["data: {\"type\":\"state\"}", ""]), [SSEEvent(event: nil, data: "{\"type\":\"state\"}")])
    }
    func testPingCommentIgnored() {
        XCTAssertEqual(run([": ping", "", ": ping", ""]), [])
    }
    func testPingBetweenEvents() {
        XCTAssertEqual(run(["data: a", "", ": ping", "", "data: b", ""]).map(\.data), ["a", "b"])
    }
    func testMultiLineData() {
        XCTAssertEqual(run(["data: one", "data: two", ""]).first?.data, "one\ntwo")
    }
    func testCRLFAndNoSpace() {
        XCTAssertEqual(run(["data:x\r", "\r"]).first?.data, "x")
    }
    func testEventNameResets() {
        let e = run(["event: m", "data: 1", "", "data: 2", ""])
        XCTAssertEqual(e.map(\.event), ["m", nil])
    }
    func testIncompleteEventNotDispatched() {
        XCTAssertEqual(run(["data: partial"]), [])
    }
}
