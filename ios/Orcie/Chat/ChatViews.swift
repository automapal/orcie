import SwiftUI
import UIKit
import PhotosUI

struct HomeView: View {
    @EnvironmentObject var auth: AuthService
    @StateObject var store: ChatStore
    @State private var showSettings = false
    @State private var path: [String] = AppEnvironment.devOpenConversation.map { [$0] } ?? []

    var body: some View {
        NavigationStack(path: $path) {
            List {
                section("Rooms", store.state.conversations.filter { $0.isRoom })
                Section {
                    ForEach(store.state.agents) { a in
                        let c = store.state.conversations.first { $0.id == "dm:\(a.name)" } ?? ConvSummary(id: "dm:\(a.name)", kind: "dm", title: a.name, members: [a.name])
                        row(c, offline: a.online == false)
                    }
                } header: { SectionHeader("Agents") }
                section("Agent DMs", store.state.conversations.filter { $0.isAgentPair })
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden).background(Palette.background)
            .navigationTitle("Orcie")
            .navigationDestination(for: String.self) { id in ConversationView(id: id, store: store) }
            .refreshable { await store.refresh() }
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button { showSettings = true } label: { Image(systemName: "gearshape").frame(minWidth: 44, minHeight: 44) }.accessibilityLabel("Settings") } }
            .sheet(isPresented: $showSettings) { SettingsView() }
            .overlay { if let e = store.lastError, store.state.conversations.isEmpty { Text(e).font(.body).foregroundStyle(Palette.textSecondary).padding() } }
        }
        .tint(Palette.accent)
        .task { store.start() }
        .onDisappear { store.stop() }
    }

    private func row(_ c: ConvSummary, offline: Bool) -> some View {
        NavigationLink(value: c.id) { ConvRow(c: c, store: store, offline: offline) }.listRowBackground(Palette.surface).listRowSeparatorTint(Palette.separator)
    }
    @ViewBuilder private func section(_ title: String, _ items: [ConvSummary]) -> some View {
        if !items.isEmpty { Section { ForEach(items) { row($0, offline: false) } } header: { SectionHeader(title) } }
    }
}

struct SectionHeader: View {
    let title: String
    init(_ t: String) { title = t }
    var body: some View { Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.textSecondary).textCase(nil).accessibilityAddTraits(.isHeader) }
}

enum RelativeTime {
    static func short(_ d: Date, now: Date = Date()) -> String {
        if now.timeIntervalSince(d) < 86400 * 6 { let f = RelativeDateTimeFormatter(); f.unitsStyle = .abbreviated; return f.localizedString(for: d, relativeTo: now) }
        let f = DateFormatter(); f.dateStyle = .short; f.timeStyle = .none; return f.string(from: d)
    }
}

struct ConvRow: View {
    let c: ConvSummary; @ObservedObject var store: ChatStore; let offline: Bool
    @Environment(\.colorScheme) private var scheme
    @ScaledMetric private var avatar: CGFloat = 40
    var body: some View {
        let unread = store.unread(c)
        let working = (store.typing[c.id] ?? []).sorted()
        HStack(alignment: .top, spacing: 12) {
            Text(c.isRoom ? "#" : String(c.displayTitle.first.map { String($0).uppercased() } ?? "?"))
                .font(.headline).foregroundStyle(Palette.textPrimary).frame(width: avatar, height: avatar)
                .background(Palette.avatar(c.displayTitle, dark: scheme == .dark), in: Circle()).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(c.displayTitle).font(.headline).foregroundStyle(offline ? Palette.textSecondary : Palette.textPrimary)
                if !working.isEmpty { Text("\(working.joined(separator: ", ")) working\u{2026}").font(.subheadline).foregroundStyle(Palette.accent) }
                else if let l = c.last { Text(MarkdownBlocks.preview(l.text)).font(.subheadline).foregroundStyle(Palette.textSecondary).lineLimit(2) }
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 6) {
                if let l = c.last { Text(RelativeTime.short(l.at)).font(.caption).foregroundStyle(Palette.textSecondary) }
                if unread > 0 { Text("\(unread)").font(.caption.bold()).foregroundStyle(Palette.onAccent).padding(.horizontal, 8).padding(.vertical, 2).background(Palette.accent, in: Capsule()) }
            }
        }
        .frame(minHeight: 56).padding(.vertical, 4)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(accessibility(unread: unread, working: working))
    }
    private func accessibility(unread: Int, working: [String]) -> String {
        var parts = [c.isRoom ? "Room \(c.displayTitle)" : c.displayTitle]
        if offline { parts.append("offline") }
        if unread > 0 { parts.append("\(unread) unread") }
        if !working.isEmpty { parts.append("\(working.joined(separator: ", ")) working") } else if let l = c.last { parts.append(MarkdownBlocks.preview(l.text, limit: 120)) }
        return parts.joined(separator: ", ")
    }
}

struct ConversationView: View {
    @EnvironmentObject var auth: AuthService
    let id: String
    @ObservedObject var store: ChatStore
    @StateObject private var model: ConversationModel
    @State private var draft = ""
    @State private var sending = false
    @StateObject private var attach: AttachmentsModel
    @StateObject private var fetcher: FileFetcher
    @State private var showFiles = false
    @State private var photoPicks: [PhotosPickerItem] = []
    @State private var showPhotos = false
    @State private var showCamera = false
    @FocusState private var focused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(id: String, store: ChatStore) {
        self.id = id; self.store = store
        _model = StateObject(wrappedValue: ConversationModel(id: id, store: store))
        _attach = StateObject(wrappedValue: AttachmentsModel(api: store.api))
        _fetcher = StateObject(wrappedValue: FileFetcher(api: store.api))
    }
    private var isMember: Bool { store.me.role == "member" }
    private var title: String { store.state.conversations.first { $0.id == id }?.displayTitle ?? id.replacingOccurrences(of: "dm:", with: "") }
    private var canSend: Bool { !(store.me.readOnly ?? false) && !(store.me.role == "member" && store.me.permissions?["send"] == false) }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if model.hasMore {
                        Button("Load earlier messages") {
                            let anchor = model.messages.first?.id
                            Task { await model.loadOlder(); if let anchor { proxy.scrollTo(anchor, anchor: .top) } } 
                        }.font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 44)
                    }
                    ForEach(Array(model.messages.enumerated()), id: \.element.id) { i, m in
                        MessageRow(m: m, prev: i > 0 ? model.messages[i - 1] : nil, logic: store.logic, fetcher: fetcher).id(m.id)
                    }
                    if let t = store.typing[id], !t.isEmpty {
                        Text("\(t.sorted().joined(separator: ", ")) working\u{2026}").font(.subheadline).foregroundStyle(Palette.textSecondary).padding(.horizontal, 16).padding(.vertical, 8)
                    }
                    Color.clear.frame(height: 1).id("bottom")
                }
                .frame(maxWidth: 720).frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .background(Palette.background)
            .onChange(of: model.messages.last?.seq) { _, _ in
                if reduceMotion { proxy.scrollTo("bottom") } else { withAnimation { proxy.scrollTo("bottom") } }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 0) {
                    if let e = model.error { Text(e).font(.footnote).foregroundStyle(Palette.accent).padding(.horizontal, 16).padding(.top, 6).frame(maxWidth: .infinity, alignment: .leading) }
                    if canSend { composer(proxy) } else { Text("Read only").font(.footnote).foregroundStyle(Palette.textSecondary).frame(maxWidth: .infinity, minHeight: 44) }
                }.background(Palette.surface.shadow(.drop(color: .black.opacity(0.06), radius: 3, y: -1)))
            }
        }
        .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
        .task {
            store.openConv = id
            store.onMessage = { conv, m in if conv == id { model.received(m) } }
            await model.load()
            #if DEBUG
            if let d = AppEnvironment.devAttach, !isMember {
                attach.addDebugSamples(d.spec)
                while attach.items.isEmpty || attach.isBusy { try? await Task.sleep(nanoseconds: 200_000_000) }
                if d.send, await model.send("Here are the files", fileIDs: attach.readyIDs) { attach.clear() }
            }
            #endif
        }
        .onDisappear { if store.openConv == id { store.openConv = nil; store.onMessage = nil } }
    }

    private var hasText: Bool { !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var canPost: Bool { (hasText || !attach.readyIDs.isEmpty) && !sending && !attach.isBusy && !attach.hasFailed }

    private func composer(_ proxy: ScrollViewProxy) -> some View {
        VStack(spacing: 0) {
            if !attach.items.isEmpty { PendingChips(model: attach).padding(.top, 6) }
            if let n = attach.notice { Text(n).font(.footnote).foregroundStyle(Palette.accent).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.top, 4).onTapGesture { attach.notice = nil } }
            HStack(alignment: .bottom, spacing: 8) {
                if !isMember { attachMenu }
                TextField("Message", text: $draft, axis: .vertical).font(.body).lineLimit(1...5).focused($focused)
                    .padding(.horizontal, 14).padding(.vertical, 10).frame(minHeight: 44)
                    .background(Palette.background, in: RoundedRectangle(cornerRadius: 22))
                    .overlay(RoundedRectangle(cornerRadius: 22).stroke(Palette.separator, lineWidth: 1))
                Button {
                    let text = draft, ids = attach.readyIDs, held = attach.items
                    draft = ""; sending = true
                    Task {
                        if await model.send(text, fileIDs: ids) { attach.clear() } else { draft = text; _ = held }
                        sending = false; proxy.scrollTo("bottom")
                    }
                } label: {
                    Image(systemName: "arrow.up.circle.fill").font(.system(size: 36)).foregroundStyle(canPost ? Palette.accent : Palette.textSecondary.opacity(0.45))
                        .frame(minWidth: 44, minHeight: 44)
                }
                .disabled(!canPost).accessibilityLabel("Send")
            }.padding(.horizontal, 12).padding(.vertical, 8)
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { attach.addFiles($0) }
        .photosPicker(isPresented: $showPhotos, selection: $photoPicks, maxSelectionCount: Attach.maxFiles, matching: .images)
        .onChange(of: photoPicks) { _, picks in if !picks.isEmpty { attach.addPhotos(picks); photoPicks = [] } }
        .fullScreenCover(isPresented: $showCamera) { CameraPicker { attach.addCamera($0) }.ignoresSafeArea() }
        .quickLookPreview($fetcher.previewURL)
        .alert("Can't open the file", isPresented: Binding(get: { fetcher.error != nil }, set: { if !$0 { fetcher.error = nil } })) { Button("OK") {} } message: { Text(fetcher.error ?? "") }
        .onAppear { attach.onError = { auth.handle($0) } }
    }

    private var attachMenu: some View {
        Menu {
            Button { showFiles = true } label: { Label("Files", systemImage: "folder") }
            Button { showPhotos = true } label: { Label("Photo Library", systemImage: "photo") }
            if CameraPicker.available { Button { showCamera = true } label: { Label("Camera", systemImage: "camera") } }
        } label: { Image(systemName: "paperclip").font(.system(size: 22)).foregroundStyle(Palette.accent).frame(minWidth: 44, minHeight: 44) }
        .accessibilityLabel("Attach a file")
    }
}

struct MessageRow: View {
    let m: Message; let prev: Message?; let logic: ChatLogic; @ObservedObject var fetcher: FileFetcher
    @Environment(\.colorScheme) private var scheme
    @ScaledMetric private var avatar: CGFloat = 34
    private static let time: DateFormatter = { let f = DateFormatter(); f.timeStyle = .short; return f }()
    private static let day: DateFormatter = { let f = DateFormatter(); f.dateStyle = .full; return f }()

    var body: some View {
        let newDay = prev.map { !Calendar.current.isDate($0.at, inSameDayAs: m.at) } ?? true
        VStack(alignment: .leading, spacing: 0) {
            if newDay { Text(Self.day.string(from: m.at)).font(.footnote.weight(.semibold)).foregroundStyle(Palette.textSecondary).frame(maxWidth: .infinity).padding(.vertical, 12).accessibilityAddTraits(.isHeader) }
            if m.isSystem {
                Text(m.text).font(.footnote).foregroundStyle(Palette.textSecondary).multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.vertical, 6).padding(.horizontal, 24)
            } else { bubbleRow(grouped: !newDay && ChatLogic.isGrouped(m, after: prev)) }
        }
    }

    private func bubbleRow(grouped: Bool) -> some View {
        let mine = logic.isMine(m)
        return HStack(alignment: .top, spacing: 10) {
            if grouped { Color.clear.frame(width: avatar, height: 1) }
            else {
                Text(logic.initial(m)).font(.subheadline.bold()).foregroundStyle(Palette.textPrimary).frame(width: avatar, height: avatar)
                    .background(Palette.avatar(logic.whoName(m) == "You" ? "you" : logic.whoName(m), dark: scheme == .dark), in: Circle()).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 6) {
                if !grouped {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(logic.whoName(m)).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.textPrimary)
                        Text(Self.time.string(from: m.at)).font(.caption).foregroundStyle(Palette.textSecondary)
                    }.accessibilityElement(children: .combine)
                }
                MarkdownView(m.text)
                if let files = m.files, !files.isEmpty { MessageFiles(files: files, fetcher: fetcher) }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(mine ? Palette.ownerBubble : Palette.agentBubble, in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(Palette.separator.opacity(mine ? 0 : 1), lineWidth: 1))
            .contextMenu { Button { UIPasteboard.general.string = m.text } label: { Label("Copy text", systemImage: "doc.on.doc") } }
        }
        .padding(.horizontal, 12).padding(.top, grouped ? 4 : 10)
    }
}
