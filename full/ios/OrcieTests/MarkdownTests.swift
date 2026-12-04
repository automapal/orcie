import XCTest
import UIKit
@testable import Orcie

final class MarkdownBlocksTests: XCTestCase {
    static let report = """
    # Q4 Invoice Automation: Status Report

    Here is where things stand. **Short version:** live for 3 of 4 customers.

    ## 1. What shipped

    - Matching engine handles **partial payments**
    - New `retry_policy` for failed syncs
    - See the [full change list](https://github.com/example-org/very-long-repository-name/pull/1234/files?diff=split&w=1)
      - Nested: unit tests added
        and a wrapped continuation line

    ## 2. Open risks

    1. Bank file format changes on **Dec 1**
    2. Scanned PDFs
    10. Rate limit

    > Note from finance: sign-off needed.
    > Second quote line.

    | Customer | Status | Match rate |
    |---|:---:|---:|
    | Acme Corp | Live | 96.4% |
    | Umbrella | Blocked | n/a |

    ## 3. Needed from you

    ```bash
    orcie approve --threshold 500
    echo "## not a heading"
    ```

    Lines that continue
    | like this one are part of the same note.

    ---
    Done.
    """

    func testBlockSequence() {
        let b = MarkdownBlocks.parse(Self.report)
        let kinds = b.map { x -> String in
            switch x { case .heading(let l, _): return "h\(l)"; case .paragraph: return "p"; case .list: return "list"; case .quote: return "quote"; case .code: return "code"; case .table: return "table"; case .rule: return "rule"; case .image: return "image" }
        }
        XCTAssertEqual(kinds, ["h1", "p", "h2", "list", "h2", "list", "quote", "table", "h2", "code", "p", "rule", "p"])
    }
    func testHeadingText() {
        XCTAssertEqual(MarkdownBlocks.parse(Self.report).first, .heading(level: 1, text: "Q4 Invoice Automation: Status Report"))
        XCTAssertNil(MarkdownBlocks.heading("#nospace"))
        XCTAssertNil(MarkdownBlocks.heading("####### seven"))
    }
    func testBulletsNestingAndContinuation() {
        guard case .list(let items) = MarkdownBlocks.parse(Self.report)[3] else { return XCTFail() }
        XCTAssertEqual(items.map(\.level), [0, 0, 0, 1])
        XCTAssertEqual(items[1].text, "New `retry_policy` for failed syncs")
        XCTAssertTrue(items[2].text.contains("https://github.com/example-org/very-long-repository-name/pull/1234/files?diff=split&w=1"))
        XCTAssertEqual(items[3].text, "Nested: unit tests added and a wrapped continuation line")
    }
    func testOrderedListMarkers() {
        guard case .list(let items) = MarkdownBlocks.parse(Self.report)[5] else { return XCTFail() }
        XCTAssertEqual(items.map(\.marker), ["1.", "2.", "10."])
    }
    func testQuoteJoinsLines() {
        XCTAssertEqual(MarkdownBlocks.parse(Self.report)[6], .quote("Note from finance: sign-off needed.\nSecond quote line."))
    }
    func testTable() {
        XCTAssertEqual(MarkdownBlocks.parse(Self.report)[7], .table(header: ["Customer", "Status", "Match rate"], rows: [["Acme Corp", "Live", "96.4%"], ["Umbrella", "Blocked", "n/a"]]))
    }
    func testFencedCodeKeepsContentVerbatim() {
        XCTAssertEqual(MarkdownBlocks.parse(Self.report)[9], .code(lang: "bash", text: "orcie approve --threshold 500\necho \"## not a heading\""))
    }
    func testPipeContinuationLineBecomesPlainText() {
        XCTAssertEqual(MarkdownBlocks.parse(Self.report)[10], .paragraph("Lines that continue\nlike this one are part of the same note."))
    }
    func testUnclosedFenceTakesTheRest() {
        XCTAssertEqual(MarkdownBlocks.parse("```\nabc\ndef"), [.code(lang: nil, text: "abc\ndef")])
    }
    func testPipeLineWithoutSeparatorIsNotATable() {
        let b = MarkdownBlocks.parse("| a | b |\n| c | d |")
        XCTAssertEqual(b, [.paragraph("a | b |\nc | d |")])
    }
    func testBoldAsteriskLineIsNotAList() {
        XCTAssertEqual(MarkdownBlocks.parse("**Bold** start"), [.paragraph("**Bold** start")])
        XCTAssertEqual(MarkdownBlocks.parse("---\n"), [.rule])
    }
    func testLooseListWithBlankLinesStaysOneList() {
        guard case .list(let items)? = MarkdownBlocks.parse("- a\n\n- b\n\n- c").first else { return XCTFail() }
        XCTAssertEqual(items.count, 3)
    }
    func testPreviewIsPlainAndShort() {
        let p = MarkdownBlocks.preview(Self.report, limit: 80)
        XCTAssertLessThanOrEqual(p.count, 80)
        XCTAssertFalse(p.contains("#")); XCTAssertFalse(p.contains("**")); XCTAssertTrue(p.hasPrefix("Q4 Invoice Automation"))
        XCTAssertEqual(MarkdownBlocks.strip("see [docs](https://x.y/z) and `code` **b**"), "see docs and code b")
    }
    func testEmptyAndWhitespace() {
        XCTAssertEqual(MarkdownBlocks.parse(""), []); XCTAssertEqual(MarkdownBlocks.parse("  \n \n"), [])
    }
    func testBareURLBecomesLinkAndNeverHTML() {
        let a = InlineText.attributed("go to https://example.com/a/very/long/path?x=1 now <script>")
        XCTAssertEqual(a.runs.compactMap(\.link).first?.host, "example.com")
        XCTAssertTrue(String(a.characters).contains("<script>"))
        let b = InlineText.attributed("mail me at a@b.co or javascript:alert(1)")
        XCTAssertTrue(b.runs.compactMap(\.link).allSatisfy { InlineText.allowedSchemes.contains($0.scheme ?? "") })
        XCTAssertEqual(InlineText.allowedSchemes, ["http", "https"])
        let c = InlineText.attributed("[tap](javascript:alert(1)) [call](tel:123) [ok](https://example.com)")
        XCTAssertEqual(c.runs.compactMap(\.link).map(\.scheme), ["https"])
        let m = InlineText.attributed("[mail](mailto:a@b.co) a@b.co [app](orcie://auth?code=x) [f](file:///etc/passwd) [sms](sms:1)")
        XCTAssertTrue(m.runs.compactMap(\.link).isEmpty, "mailto, orcie, file and sms stay plain text")
    }
}

final class PaletteContrastTests: XCTestCase {
    func rgb(_ name: String, _ style: UIUserInterfaceStyle) -> (CGFloat, CGFloat, CGFloat) {
        let c = UIColor(named: name, in: Bundle.main, compatibleWith: UITraitCollection(userInterfaceStyle: style))!
            .resolvedColor(with: UITraitCollection(userInterfaceStyle: style))
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0; c.getRed(&r, green: &g, blue: &b, alpha: &a); return (r, g, b)
    }
    func lum(_ c: (CGFloat, CGFloat, CGFloat)) -> CGFloat {
        func f(_ v: CGFloat) -> CGFloat { v <= 0.03928 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
        return 0.2126 * f(c.0) + 0.7152 * f(c.1) + 0.0722 * f(c.2)
    }
    func ratio(_ a: String, _ b: String, _ s: UIUserInterfaceStyle) -> CGFloat {
        let l1 = lum(rgb(a, s)), l2 = lum(rgb(b, s)); return (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)
    }
    func testTextMeetsAAOnEverySurface() {
        for s in [UIUserInterfaceStyle.light, .dark] {
            for text in ["TextPrimary", "TextSecondary", "AccentColor"] {
                for bg in ["Background", "Surface", "OwnerBubble", "AgentBubble", "CodeBackground"] {
                    XCTAssertGreaterThanOrEqual(ratio(text, bg, s), 4.5, "\(text) on \(bg) in \(s == .dark ? "dark" : "light")")
                }
            }
            XCTAssertGreaterThanOrEqual(ratio("OnAccent", "AccentColor", s), 4.5, "badge text, \(s == .dark ? "dark" : "light")")
        }
    }
    func testNoPureBlackOnPureWhite() {
        let t = rgb("TextPrimary", .light), b = rgb("Background", .light)
        XCTAssertFalse(t == (0, 0, 0)); XCTAssertFalse(b == (1, 1, 1))
    }
    func testOwnerAndAgentBubblesDiffer() {
        for s in [UIUserInterfaceStyle.light, .dark] { XCTAssertNotEqual(rgb("OwnerBubble", s).0, rgb("AgentBubble", s).0) }
    }
}
