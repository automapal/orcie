import Foundation

@MainActor
final class ChatStore: ObservableObject {
    @Published private(set) var state = StateResponse(agents: [], conversations: [])
    @Published private(set) var typing: [String: Set<String>] = [:]
    @Published private(set) var readAt: [String: Int]
    @Published var openConv: String?
    @Published var lastError: String?
    let api: APIClient
    let me: Me
    private var eventTask: Task<Void, Never>?
    private let defaults: UserDefaults
    var logic: ChatLogic { ChatLogic(me: me) }
    var onMessage: ((String, Message) -> Void)?

    init(api: APIClient, me: Me, defaults: UserDefaults = .standard) {
        self.api = api; self.me = me; self.defaults = defaults
        let key = "orcie.readAt.\(me.id)"
        readAt = (defaults.dictionary(forKey: key) as? [String: Int]) ?? [:]
    }

    func refresh() async {
        do { state = try await api.get("/api/state") } catch { lastError = Self.text(error) }
    }

    func start() {
        guard eventTask == nil else { return }
        eventTask = Task { [weak self] in
            guard let self else { return }
            await self.refresh(); await self.syncTyping()
            do {
                for try await ev in self.api.events(onConnect: { [weak self] in Task { @MainActor in await self?.syncTyping() } }) {
                    if let e = LiveEvent.parse(ev.data) { await self.handle(e) }
                }
            } catch {  }
        }
    }
    func stop() { eventTask?.cancel(); eventTask = nil }

    func handle(_ e: LiveEvent) async {
        switch e {
        case .state: await refresh()
        case .message(let conv, let msg):
            onMessage?(conv, msg)
            if conv == openConv { markRead(conv, upTo: msg.seq) }
            await refresh()
        case .typing(let conv, let agent, let on):
            var s = typing[conv] ?? []
            if on { s.insert(agent) } else { s.remove(agent) }
            typing[conv] = s
        }
    }

    private func syncTyping() async {
        struct Act: Decodable { struct T: Decodable { var conv: String; var agent: String }; var typing: [T]? }
        guard let a: Act = try? await api.get("/api/activity") else { return }
        typing = [:]; for t in a.typing ?? [] { typing[t.conv, default: []].insert(t.agent) }
    }

    func unread(_ c: ConvSummary) -> Int { logic.unread(c, readAt: readAt, open: openConv) }
    var totalUnread: Int { state.conversations.reduce(0) { $0 + unread($1) } }

    func markRead(_ conv: String, upTo seq: Int) {
        guard seq > (readAt[conv] ?? 0) else { return }
        readAt[conv] = seq
        defaults.set(readAt, forKey: "orcie.readAt.\(me.id)")
    }

    static func text(_ e: Error) -> String {
        switch e as? APIError {
        case .rateLimited(let s)?: return "Too many requests. Try again in \(s) seconds."
        case .server(_, let m)?: return m
        case .signedOut?: return "You are signed out."
        default: return "Can't reach Orcie."
        }
    }
}

@MainActor
final class ConversationModel: ObservableObject {
    @Published private(set) var messages: [Message] = []
    @Published private(set) var hasMore = false
    @Published private(set) var loading = false
    @Published var error: String?
    let id: String
    private let store: ChatStore
    static let page = 60

    init(id: String, store: ChatStore) { self.id = id; self.store = store }

    func load() async {
        loading = true; defer { loading = false }
        do {
            let c: Conversation = try await store.api.get("/api/conversations/\(Self.enc(id))?limit=\(Self.page)")
            messages = c.messages; hasMore = c.hasMore ?? false
            if let last = messages.last?.seq { store.markRead(id, upTo: last) }
        } catch { self.error = ChatStore.text(error) }
    }

    func loadOlder() async {
        guard hasMore, !loading, let first = messages.first?.seq else { return }
        loading = true; defer { loading = false }
        do {
            let c: Conversation = try await store.api.get("/api/conversations/\(Self.enc(id))?limit=\(Self.page)&before=\(first)")
            messages = c.messages + messages; hasMore = c.hasMore ?? false
        } catch { self.error = ChatStore.text(error) }
    }

    func received(_ m: Message) { messages = ChatLogic.merge(messages, adding: m) }

    func send(_ text: String, fileIDs: [String] = []) async -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty || !fileIDs.isEmpty, !t.isEmpty || store.me.role != "member" else { return false }
        let body = SendBody.make(text: t, fileIDs: fileIDs, isMember: store.me.role == "member")
        do { _ = try await store.api.send("POST", "/api/conversations/\(Self.enc(id))/messages", body: body); return true }
        catch { self.error = ChatStore.text(error); return false }
    }

    nonisolated static func enc(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/+:"))) ?? s }
}
