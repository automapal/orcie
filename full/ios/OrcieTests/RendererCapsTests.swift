import XCTest
@testable import Orcie

final class RendererCapsTests: XCTestCase {
    func testHugeMessageIsNotParsedAndIsFast() {
        let big = String(repeating: "## heading\n- item with **bold**\n", count: 70_000) 
        XCTAssertGreaterThan(big.utf8.count, 2_000_000)
        let t0 = Date()
        XCTAssertEqual(MarkdownLimits.assess(big), .tooLarge)
        XCTAssertLessThan(Date().timeIntervalSince(t0), 0.5)
    }
    func testJustUnderTheByteCapStillRenders() {
        let ok = String(repeating: "a", count: MarkdownLimits.maxMessageBytes)
        if case .ok = MarkdownLimits.assess(ok) {} else { XCTFail() }
        XCTAssertEqual(MarkdownLimits.assess(ok + "a"), .tooLarge)
    }
    func testThousandCellTableFallsBack() {
        var t = "| a | b | c | d | e |\n|---|---|---|---|---|\n"
        for i in 0..<200 { t += "| \(i) | x | y | z | w |\n" } 
        XCTAssertEqual(MarkdownLimits.assess(t), .tooComplex)
    }
    func testTableAtTheCapRenders() {
        var t = "| a | b |\n|---|---|\n"
        for i in 0..<99 { t += "| \(i) | x |\n" } 
        if case .ok = MarkdownLimits.assess(t) {} else { XCTFail("exactly 200 cells is allowed") }
        if case .ok = MarkdownLimits.assess(t + "| 99 | x |\n") { XCTFail("201+ cells must fall back") }
    }
    func testFiftyDeepListFallsBack() {
        let deep = (0..<50).map { String(repeating: "  ", count: $0) + "- level \($0)" }.joined(separator: "\n")
        XCTAssertEqual(MarkdownLimits.assess(deep), .tooComplex)
    }
    func testListNestingAtTwentyIsAllowedTwentyOneIsNot() {
        func nested(_ n: Int) -> String { (0..<n).map { String(repeating: "  ", count: $0) + "- x" }.joined(separator: "\n") }
        if case .ok = MarkdownLimits.assess(nested(20)) {} else { XCTFail() }
        XCTAssertEqual(MarkdownLimits.assess(nested(21)), .tooComplex)
    }
    func testFiftyDeepQuoteFallsBack() {
        XCTAssertEqual(MarkdownLimits.assess(String(repeating: "> ", count: 50) + "deep"), .tooComplex)
        XCTAssertEqual(MarkdownLimits.assess(String(repeating: ">", count: 21) + " x"), .tooComplex)
        if case .ok = MarkdownLimits.assess(String(repeating: ">", count: 20) + " x") {} else { XCTFail() }
    }
    func testChunkingBoundsEveryPieceAndKeepsAllText() {
        let text = String(repeating: "x", count: 25_000) + "\nshort\n" + String(repeating: "line\n", count: 5000)
        let c = MarkdownLimits.chunks(text, size: 4000)
        XCTAssertTrue(c.allSatisfy { $0.count <= 4000 })
        XCTAssertEqual(c.joined().filter { $0 != "\n" }, text.filter { $0 != "\n" })
    }
    func testPreviewOfHugeMessageIsFast() {
        let big = String(repeating: "word ", count: 500_000)
        let t0 = Date(); let p = MarkdownBlocks.preview(big)
        XCTAssertLessThan(Date().timeIntervalSince(t0), 0.5); XCTAssertLessThanOrEqual(p.count, 200)
    }
}

final class ImageRuleTests: XCTestCase {
    func testStandaloneImageLineBecomesAnImageBlockNotText() {
        XCTAssertEqual(MarkdownBlocks.parse("![chart](https://example.com/c.png)"), [.image(alt: "chart", url: "https://example.com/c.png")])
        XCTAssertEqual(MarkdownBlocks.parse("![chart](https://example.com/c.png \"title\")"), [.image(alt: "chart", url: "https://example.com/c.png")])
        XCTAssertEqual(MarkdownBlocks.parse("text\n\n![x](http://tracker.example/p.gif)\n\nmore").count, 3)
    }
    func testOnlyHttpsCanBeLoaded() {
        XCTAssertNotNil(ImageLoader.isLoadable("https://example.com/a.png"))
        for bad in ["http://example.com/a.png", "javascript:alert(1)", "file:///etc/passwd", "data:image/png;base64,AAAA", "orcie://auth?code=x", "https://user:pw@example.com/a.png", "https://", "not a url", "//example.com/a.png"] {
            XCTAssertNil(ImageLoader.isLoadable(bad), bad)
        }
    }
    func testLoaderSessionHasNoCookiesCacheOrCredentials() {
        let c = ImageLoader.makeSession().configuration
        XCTAssertNil(c.httpCookieStorage); XCTAssertFalse(c.httpShouldSetCookies); XCTAssertNil(c.urlCache); XCTAssertNil(c.urlCredentialStorage)
    }
    func testLoaderRefusesNonHttpsWithoutAnyRequest() async {
        StubURLProtocol.reset([.init(status: 200, body: "x")])
        let img = await ImageLoader.load(URL(string: "http://example.com/a.png")!, session: StubURLProtocol.session())
        XCTAssertNil(img); XCTAssertEqual(StubURLProtocol.requestCount, 0)
    }
    func testInlineImageNeverBecomesAnImageAttachment() {
        let a = InlineText.attributed("look ![pixel](https://tracker.example/p.gif?uid=1) here")
        XCTAssertTrue(String(a.characters).contains("Image: pixel"))
        XCTAssertTrue(a.runs.allSatisfy { $0.imageURL == nil }, "no imageURL attribute, so nothing can fetch it")
    }
    func testPreviewOfImageLine() {
        XCTAssertEqual(MarkdownBlocks.preview("![diagram](https://x.y/z.png)"), "Image: diagram")
    }
}
