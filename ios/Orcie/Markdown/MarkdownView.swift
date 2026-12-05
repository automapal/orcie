import SwiftUI
import UIKit

enum InlineText {
    static let allowedSchemes: Set<String> = ["http", "https"]
    static func attributed(_ s: String, linkColor: Color = Palette.accent) -> AttributedString {
        let s = s.replacingOccurrences(of: #"!\[([^\]]*)\]\(([^)\s]+)[^)]*\)"#, with: "[Image: $1]($2)", options: .regularExpression)
        var a = (try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(s)
        for run in a.runs {
            if run.inlinePresentationIntent?.contains(.code) == true {
                a[run.range].font = .system(.callout, design: .monospaced)
                a[run.range].backgroundColor = Palette.codeBackground
            }
        }
        for run in a.runs where run.link != nil && !allowedSchemes.contains(run.link?.scheme?.lowercased() ?? "") { a[run.range].link = nil }
        let plain = String(a.characters)
        if let det = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) {
            for m in det.matches(in: plain, range: NSRange(plain.startIndex..., in: plain)) {
                guard let url = m.url, ["http", "https"].contains(url.scheme?.lowercased() ?? ""), let r = Range(m.range, in: plain),
                      let lo = AttributedString.Index(r.lowerBound, within: a), let hi = AttributedString.Index(r.upperBound, within: a) else { continue }
                if a[lo..<hi].runs.contains(where: { $0.link != nil }) { continue }
                a[lo..<hi].link = url
            }
        }
        return a
    }
}

struct MarkdownView: View {
    let text: String
    private let assessment: MarkdownLimits.Assessment
    @State private var showFull = false
    init(_ text: String) { self.text = text; assessment = MarkdownLimits.assess(text) }

    var body: some View {
        switch assessment {
        case .ok(let blocks):
            VStack(alignment: .leading, spacing: 10) { ForEach(Array(blocks.enumerated()), id: \.offset) { _, b in block(b) } }
        case .tooLarge: PlainFallback(text: text, note: "This message is very large, so it is shown as plain text.", showFull: $showFull)
        case .tooComplex: PlainFallback(text: text, note: "This message is too complex to format, so it is shown as plain text.", showFull: $showFull)
        }
    }

    @ViewBuilder private func block(_ b: MDBlock) -> some View {
        switch b {
        case .heading(let level, let t):
            Text(InlineText.attributed(t)).font(Self.headingFont(level)).foregroundStyle(Palette.textPrimary)
                .padding(.top, level <= 2 ? 6 : 2).accessibilityAddTraits(.isHeader)
        case .paragraph(let t): Text(InlineText.attributed(t)).font(.body).lineSpacing(4).foregroundStyle(Palette.textPrimary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        case .list(let items): ListBlock(items: items)
        case .quote(let t):
            HStack(alignment: .top, spacing: 10) {
                RoundedRectangle(cornerRadius: 2).fill(Palette.accent.opacity(0.7)).frame(width: 4)
                Text(InlineText.attributed(t)).font(.body).lineSpacing(4).foregroundStyle(Palette.textSecondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            }.fixedSize(horizontal: false, vertical: true)
        case .code(let lang, let t): CodeBlock(lang: lang, text: t)
        case .table(let h, let rows): TableBlock(header: h, rows: rows)
        case .rule: Rectangle().fill(Palette.separator).frame(height: 1).padding(.vertical, 4)
        case .image(let alt, let url): ImageBlock(alt: alt, url: url)
        }
    }

    static func headingFont(_ level: Int) -> Font {
        switch level { case 1: return .title2.bold(); case 2: return .title3.bold(); case 3: return .headline; default: return .subheadline.bold() }
    }
}

private struct ListBlock: View {
    let items: [MDListItem]
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, it in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(it.marker).font(.body.monospacedDigit()).foregroundStyle(Palette.textSecondary).frame(minWidth: 20, alignment: .trailing)
                    Text(InlineText.attributed(it.text)).font(.body).lineSpacing(4).foregroundStyle(Palette.textPrimary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                }.padding(.leading, CGFloat(it.level) * 18)
            }
        }
    }
}

struct CodeBlock: View {
    let lang: String?, text: String
    @State private var copied = false
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(lang ?? "code").font(.caption).foregroundStyle(Palette.textSecondary)
                Spacer()
                Button { UIPasteboard.general.string = text; copied = true; DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { copied = false } } label: {
                    Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc").font(.caption.weight(.semibold))
                }.foregroundStyle(Palette.accent).frame(minHeight: 44).accessibilityLabel("Copy code")
            }.padding(.horizontal, 12).padding(.top, 2)
            ScrollView(.horizontal, showsIndicators: true) {
                Text(text).font(.system(.callout, design: .monospaced)).foregroundStyle(Palette.textPrimary).textSelection(.enabled)
                    .fixedSize(horizontal: true, vertical: true).padding(.horizontal, 12).padding(.bottom, 12)
            }
        }
        .background(Palette.codeBackground, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Palette.separator, lineWidth: 1))
    }
}

struct TableBlock: View {
    let header: [String]; let rows: [[String]]
    var body: some View {
        ScrollView(.horizontal, showsIndicators: true) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow { ForEach(Array(header.enumerated()), id: \.offset) { _, h in cell(h, bold: true).background { Rectangle().fill(Palette.codeBackground) } } }
                ForEach(Array(rows.enumerated()), id: \.offset) { _, r in
                    Divider().gridCellUnsizedAxes(.horizontal)
                    GridRow { ForEach(0..<header.count, id: \.self) { c in cell(c < r.count ? r[c] : "", bold: false) } }
                }
            }
            .overlay(Rectangle().stroke(Palette.separator, lineWidth: 1))
        }
    }
    private func cell(_ s: String, bold: Bool) -> some View {
        Text(InlineText.attributed(s)).font(bold ? .subheadline.bold() : .subheadline).foregroundStyle(Palette.textPrimary)
            .frame(minWidth: 64, maxWidth: 240, alignment: .leading).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 10).padding(.vertical, 8)
    }
}

struct PlainFallback: View {
    let text: String, note: String
    @Binding var showFull: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(note).font(.footnote).foregroundStyle(Palette.textSecondary)
            if showFull {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(MarkdownLimits.chunks(text).enumerated()), id: \.offset) { _, c in Text(verbatim: c).font(.body).foregroundStyle(Palette.textPrimary).textSelection(.enabled) }
                }
            } else {
                Text(verbatim: String(text.prefix(MarkdownLimits.previewChars))).font(.body).foregroundStyle(Palette.textPrimary).textSelection(.enabled)
                if text.count > MarkdownLimits.previewChars {
                    Button("Show full text") { showFull = true }.font(.subheadline.weight(.semibold)).foregroundStyle(Palette.accent).frame(minHeight: 44)
                }
            }
        }
    }
}

struct ImageBlock: View {
    let alt: String, url: String
    @State private var image: UIImage?
    @State private var loading = false
    @State private var failed = false
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let image {
                Image(uiImage: image).resizable().scaledToFit().frame(maxWidth: .infinity).clipShape(RoundedRectangle(cornerRadius: 8)).accessibilityLabel(alt.isEmpty ? "Image" : alt)
            } else if let u = ImageLoader.isLoadable(url) {
                Button {
                    loading = true; failed = false
                    Task { image = await ImageLoader.load(u); loading = false; failed = image == nil }
                } label: { Label(loading ? "Loading\u{2026}" : "Image: \(alt.isEmpty ? "untitled" : alt) (Load)", systemImage: "photo").font(.subheadline.weight(.semibold)) }
                    .disabled(loading).foregroundStyle(Palette.accent).frame(minHeight: 44)
                if failed { Text("Could not load the image.").font(.footnote).foregroundStyle(Palette.textSecondary) }
            } else {
                Text(verbatim: "Image: \(alt) (\(url)) is not loaded: only https images can be loaded.").font(.footnote).foregroundStyle(Palette.textSecondary).textSelection(.enabled)
            }
        }
    }
}
