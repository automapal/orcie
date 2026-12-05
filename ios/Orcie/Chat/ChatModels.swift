import Foundation

struct Sender: Decodable, Equatable { var id: Int; var name: String; var role: String }
struct FileRef: Decodable, Equatable { var id: String; var name: String; var size: Int }

struct Message: Decodable, Equatable, Identifiable {
    var seq: Int
    var from: String
    var text: String
    var at: Date
    var sender: Sender?
    var files: [FileRef]?
    var id: Int { seq }

    enum CodingKeys: String, CodingKey { case seq, from, text, at, sender, files }
    init(seq: Int, from: String, text: String, at: Date, sender: Sender? = nil, files: [FileRef]? = nil) {
        self.seq = seq; self.from = from; self.text = text; self.at = at; self.sender = sender; self.files = files
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        seq = try c.decode(Int.self, forKey: .seq); from = try c.decode(String.self, forKey: .from)
        text = (try? c.decode(String.self, forKey: .text)) ?? ""
        at = Self.parseDate(try c.decode(String.self, forKey: .at)) ?? Date(timeIntervalSince1970: 0)
        sender = try? c.decodeIfPresent(Sender.self, forKey: .sender); files = try? c.decodeIfPresent([FileRef].self, forKey: .files)
    }
    static func parseDate(_ s: String) -> Date? {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: s) ?? ISO8601DateFormatter().date(from: s)
    }
    var isSystem: Bool { from == "system" }
}

struct AgentInfo: Decodable, Equatable, Identifiable {
    var name: String; var model: String?; var kind: String?; var online: Bool?
    var id: String { name }
}

struct ConvSummary: Decodable, Equatable, Identifiable {
    var id: String; var kind: String; var title: String; var members: [String]
    var last: Message?; var count: Int?; var inbound: [Int]?
    var isRoom: Bool { kind == "room" }
    var isAgentPair: Bool { id.contains("+") }
    var displayTitle: String { title.replacingOccurrences(of: " \u{2194} ", with: " & ") }
}

struct StateResponse: Decodable { var agents: [AgentInfo]; var conversations: [ConvSummary] }

struct Conversation: Decodable, Equatable {
    var id: String; var kind: String; var title: String; var members: [String]
    var messages: [Message]; var hasMore: Bool?
}


enum LiveEvent: Equatable {
    case state
    case message(conv: String, msg: Message)
    case typing(conv: String, agent: String, on: Bool)

    static func parse(_ data: String) -> LiveEvent? {
        guard let d = data.data(using: .utf8), let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let t = o["type"] as? String else { return nil }
        switch t {
        case "state": return .state
        case "message":
            guard let conv = o["conv"] as? String, let m = o["msg"], let md = try? JSONSerialization.data(withJSONObject: m), let msg = try? JSONDecoder().decode(Message.self, from: md) else { return nil }
            return .message(conv: conv, msg: msg)
        case "typing":
            guard let conv = o["conv"] as? String, let agent = o["agent"] as? String, let on = o["on"] as? Bool else { return nil }
            return .typing(conv: conv, agent: agent, on: on)
        default: return nil
        }
    }
}
