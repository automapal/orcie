import Foundation

struct SSEEvent: Equatable {
    var event: String?
    var data: String
}

struct SSEParser {
    private var dataLines: [String] = []
    private var eventName: String?
    private var dataBytes = 0
    private(set) var overflowed = false

    mutating func feed(line rawLine: String) -> SSEEvent? {
        let line = rawLine.hasSuffix("\r") ? String(rawLine.dropLast()) : rawLine
        if line.isEmpty {
            defer { dataLines = []; eventName = nil; dataBytes = 0 }
            guard !dataLines.isEmpty else { return nil }
            return SSEEvent(event: eventName, data: dataLines.joined(separator: "\n"))
        }
        if line.hasPrefix(":") { return nil } 
        let name: String, value: String
        if let i = line.firstIndex(of: ":") {
            name = String(line[..<i])
            var v = line[line.index(after: i)...]
            if v.first == " " { v = v.dropFirst() }
            value = String(v)
        } else { name = line; value = "" }
        switch name {
        case "data":
            dataBytes += value.utf8.count
            if dataBytes > SSELineReader.maxEventBytes { overflowed = true; dataLines = []; dataBytes = 0; return nil }
            dataLines.append(value)
        case "event": eventName = value
        default: break 
        }
        return nil
    }
}
