import Foundation

struct ChatLogic {
    var me: Me

    func isMine(_ m: Message) -> Bool {
        if let s = m.sender { return s.id == me.id }
        return m.from == "user" && me.role != "member"
    }
    func whoName(_ m: Message) -> String {
        if isMine(m) { return "You" }
        if let n = m.sender?.name { return n }
        return m.from == "user" ? "Owner" : m.from
    }
    func initial(_ m: Message) -> String {
        let n = m.sender?.name ?? (m.from == "user" ? (isMine(m) ? "Y" : "O") : m.from)
        return String(n.first.map { String($0).uppercased() } ?? "?")
    }
    func unread(_ c: ConvSummary, readAt: [String: Int], open: String?) -> Int {
        if c.id == open { return 0 }
        let seen = readAt[c.id] ?? 0
        return (c.inbound ?? []).filter { $0 > seen }.count
    }
    static func isGrouped(_ m: Message, after prev: Message?, calendar: Calendar = .current) -> Bool {
        guard let p = prev, !p.isSystem, !m.isSystem, p.from == m.from, p.sender?.id == m.sender?.id else { return false }
        return calendar.isDate(p.at, inSameDayAs: m.at) && m.at.timeIntervalSince(p.at) < 300
    }
    static func merge(_ messages: [Message], adding m: Message) -> [Message] {
        if messages.contains(where: { $0.seq == m.seq }) { return messages }
        return (messages + [m]).sorted { $0.seq < $1.seq }
    }
}
