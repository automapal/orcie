import Foundation

struct MDListItem: Equatable { var level: Int; var marker: String; var text: String }

enum MDBlock: Equatable {
    case heading(level: Int, text: String)
    case paragraph(String)
    case list([MDListItem])
    case quote(String)
    case code(lang: String?, text: String)
    case table(header: [String], rows: [[String]])
    case rule
    case image(alt: String, url: String) 
}

enum MarkdownBlocks {
    static func parse(_ source: String) -> [MDBlock] {
        let lines = source.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var out: [MDBlock] = []; var para: [String] = []; var i = 0
        func flush() { if !para.isEmpty { out.append(.paragraph(para.joined(separator: "\n"))); para = [] } }
        while i < lines.count {
            let line = lines[i], t = line.trimmingCharacters(in: .whitespaces)
            if t.isEmpty { flush(); i += 1; continue }
            if t.hasPrefix("```") || t.hasPrefix("~~~") {
                flush()
                let fence = String(t.prefix(3)); let lang = String(t.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                var body: [String] = []; i += 1
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(fence) { body.append(lines[i]); i += 1 }
                i += 1 
                out.append(.code(lang: lang.isEmpty ? nil : lang, text: body.joined(separator: "\n"))); continue
            }
            if let img = imageLine(t) { flush(); out.append(.image(alt: img.0, url: img.1)); i += 1; continue }
            if let h = heading(t) { flush(); out.append(.heading(level: h.0, text: h.1)); i += 1; continue }
            if isRule(t) { flush(); out.append(.rule); i += 1; continue }
            if t.hasPrefix(">") {
                flush(); var q: [String] = []
                while i < lines.count, lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(">") {
                    var l = lines[i].trimmingCharacters(in: .whitespaces).dropFirst(); if l.hasPrefix(" ") { l = l.dropFirst() }; q.append(String(l)); i += 1
                }
                out.append(.quote(q.joined(separator: "\n"))); continue
            }
            if t.hasPrefix("|"), i + 1 < lines.count, isSeparatorRow(lines[i + 1]) {
                flush(); let header = cells(t); var rows: [[String]] = []; i += 2
                while i < lines.count, lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("|") { rows.append(cells(lines[i])); i += 1 }
                out.append(.table(header: header, rows: rows)); continue
            }
            if listItem(line) != nil {
                flush(); var items: [MDListItem] = []
                while i < lines.count {
                    if let it = listItem(lines[i]) { items.append(it); i += 1; continue }
                    let l = lines[i]
                    if l.trimmingCharacters(in: .whitespaces).isEmpty {
                        if i + 1 < lines.count, listItem(lines[i + 1]) != nil { i += 1; continue }
                        break
                    }
                    if l.hasPrefix(" ") || l.hasPrefix("\t"), !items.isEmpty { items[items.count - 1].text += " " + l.trimmingCharacters(in: .whitespaces); i += 1; continue }
                    break
                }
                out.append(.list(items)); continue
            }
            para.append(t.hasPrefix("| ") ? String(t.dropFirst(2)) : (t.hasPrefix("|") ? String(t.dropFirst()) : line.trimmingCharacters(in: .init(charactersIn: " \t"))))
            i += 1
        }
        flush(); return out
    }

    static func imageLine(_ t: String) -> (String, String)? {
        guard t.hasPrefix("!["), t.hasSuffix(")"), let close = t.range(of: "](") else { return nil }
        let alt = String(t[t.index(t.startIndex, offsetBy: 2)..<close.lowerBound])
        let inner = String(t[close.upperBound..<t.index(before: t.endIndex)]).trimmingCharacters(in: .whitespaces)
        let url = inner.split(separator: " ", maxSplits: 1).first.map(String.init) ?? ""
        return url.isEmpty || alt.contains("]") ? nil : (alt, url)
    }

    static func heading(_ t: String) -> (Int, String)? {
        let hashes = t.prefix { $0 == "#" }.count
        guard (1...6).contains(hashes), t.dropFirst(hashes).hasPrefix(" ") else { return nil }
        return (hashes, t.dropFirst(hashes).trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "#")).trimmingCharacters(in: .whitespaces))
    }
    static func isRule(_ t: String) -> Bool {
        let s = t.replacingOccurrences(of: " ", with: ""); guard s.count >= 3, let f = s.first, "-*_".contains(f) else { return false }
        return s.allSatisfy { $0 == f }
    }
    static func cells(_ line: String) -> [String] {
        var t = line.trimmingCharacters(in: .whitespaces); if t.hasPrefix("|") { t.removeFirst() }; if t.hasSuffix("|") { t.removeLast() }
        return t.split(separator: "|", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
    }
    static func isSeparatorRow(_ line: String) -> Bool {
        let c = cells(line); return !c.isEmpty && c.allSatisfy { !$0.isEmpty && $0.allSatisfy { "-:".contains($0) } && $0.contains("-") }
    }
    static func listItem(_ line: String) -> MDListItem? {
        var spaces = 0; var idx = line.startIndex
        while idx < line.endIndex, line[idx] == " " || line[idx] == "\t" { spaces += line[idx] == "\t" ? 2 : 1; idx = line.index(after: idx) }
        let rest = line[idx...]
        if let f = rest.first, "-*+".contains(f), rest.dropFirst().hasPrefix(" ") {
            let text = rest.dropFirst(2).trimmingCharacters(in: .whitespaces)
            if text.isEmpty || isRule(String(rest)) { return nil }
            return MDListItem(level: spaces / 2, marker: "\u{2022}", text: text)
        }
        let digits = rest.prefix { $0.isNumber }
        if !digits.isEmpty, digits.count <= 3 {
            let after = rest.dropFirst(digits.count)
            if let p = after.first, ".)".contains(p), after.dropFirst().hasPrefix(" ") {
                return MDListItem(level: spaces / 2, marker: "\(digits).", text: after.dropFirst(2).trimmingCharacters(in: .whitespaces))
            }
        }
        return nil
    }

    static func preview(_ source: String, limit: Int = 200) -> String {
        var parts: [String] = []
        for b in parse(String(source.prefix(2000))) { 
            switch b {
            case .heading(_, let t), .paragraph(let t), .quote(let t): parts.append(strip(t))
            case .list(let items): parts.append(items.map { strip($0.text) }.joined(separator: " \u{00B7} "))
            case .code(_, let t): parts.append(t.split(separator: "\n").first.map(String.init) ?? "")
            case .table(let h, _): parts.append(h.joined(separator: " | "))
            case .rule: break
            case .image(let alt, _): parts.append("Image: \(alt)")
            }
            if parts.joined(separator: " ").count > limit { break }
        }
        return String(parts.joined(separator: " ").replacingOccurrences(of: "\n", with: " ").prefix(limit))
    }
    static func strip(_ s: String) -> String {
        var r = s
        for m in ["**", "__", "`"] { r = r.replacingOccurrences(of: m, with: "") }
        r = r.replacingOccurrences(of: #"\[([^\]]+)\]\([^)]+\)"#, with: "$1", options: .regularExpression)
        return r
    }
}
