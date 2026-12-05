import Foundation

enum MarkdownLimits {
    static let maxMessageBytes = 100_000
    static let maxTableCells = 200
    static let maxNesting = 20
    static let previewChars = 4_000
    static let chunkChars = 4_000

    enum Assessment: Equatable {
        case ok([MDBlock])
        case tooLarge        
        case tooComplex      
    }

    static func assess(_ text: String) -> Assessment {
        if text.utf8.count > maxMessageBytes { return .tooLarge }
        let blocks = MarkdownBlocks.parse(text)
        for b in blocks {
            switch b {
            case .table(let h, let rows): if h.count * (rows.count + 1) > maxTableCells || rows.contains(where: { $0.count > maxTableCells }) { return .tooComplex }
            case .list(let items): if (items.map(\.level).max() ?? 0) + 1 > maxNesting { return .tooComplex }
            case .quote(let t): if quoteDepth(t) > maxNesting { return .tooComplex }
            default: break
            }
        }
        if quoteDepth(text) > maxNesting { return .tooComplex }
        return .ok(blocks)
    }

    static func quoteDepth(_ text: String) -> Int {
        var deepest = 0
        for line in text.split(separator: "\n", omittingEmptySubsequences: true) {
            var d = 0
            for ch in line { if ch == ">" { d += 1 } else if ch == " " { continue } else { break } }
            deepest = max(deepest, d); if deepest > maxNesting { return deepest }
        }
        return deepest
    }

    static func chunks(_ text: String, size: Int = chunkChars) -> [String] {
        var out: [String] = []; var cur = ""
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            var l = Substring(line)
            while l.count > size { if !cur.isEmpty { out.append(cur); cur = "" }; out.append(String(l.prefix(size))); l = l.dropFirst(size) }
            if cur.count + l.count + 1 > size { out.append(cur); cur = String(l) } else { cur += cur.isEmpty ? String(l) : "\n" + l }
        }
        if !cur.isEmpty { out.append(cur) }
        return out
    }
}
