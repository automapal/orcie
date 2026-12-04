import Foundation
import SwiftUI
import PhotosUI
import QuickLook

@MainActor
final class AttachmentsModel: ObservableObject {
    struct Item: Identifiable, Equatable {
        enum State: Equatable { case uploading, ready(FileRef), failed(String) }
        let id = UUID()
        var name: String
        var size: Int
        var state: State
        var ref: FileRef? { if case .ready(let r) = state { return r } else { return nil } }
        var isUploading: Bool { state == .uploading }
    }
    @Published private(set) var items: [Item] = []
    @Published var notice: String?
    private var tasks: [UUID: Task<Void, Never>] = [:]
    static let maxConcurrentUploads = 2
    private var waiting: [(id: UUID, start: () -> Task<Void, Never>)] = []
    private let api: APIClient
    var onError: (Error) -> Void = { _ in }

    init(api: APIClient) { self.api = api }

    var readyIDs: [String] { items.compactMap { $0.ref?.id } }
    var isBusy: Bool { items.contains { $0.isUploading } }
    var hasFailed: Bool { items.contains { if case .failed = $0.state { return true } else { return false } } }

    func addFiles(_ result: Result<[URL], Error>) {
        guard case .success(let urls) = result else { return }
        for url in urls { add(name: Attach.cleanName(url.lastPathComponent), size: Self.fileSize(url)) { try Self.readFile(url) } }
    }
    func addPhotos(_ picks: [PhotosPickerItem]) {
        for p in picks {
            let heic = p.supportedContentTypes.contains { $0.conforms(to: .heic) || $0.conforms(to: .heif) }
            let ext = heic ? "heic" : (p.supportedContentTypes.first?.preferredFilenameExtension ?? "jpg")
            add(name: Attach.stamped("photo").replacingOccurrences(of: ".jpg", with: ".\(ext)"), size: 0) {
                guard let data = try await p.loadTransferable(type: Data.self) else { throw CocoaError(.fileReadUnknown) }
                return data
            }
        }
    }
    func addCamera(_ image: UIImage) {
        add(name: Attach.stamped("camera"), size: 0) { image.jpegData(compressionQuality: 0.85) ?? Data() }
    }

    #if DEBUG
    func addDebugSamples(_ spec: String) {
        for part in spec.split(separator: ",") {
            let bits = part.split(separator: ":").map(String.init); guard bits.count == 2 else { continue }
            let name = bits[0], kind = bits[1]
            add(name: name, size: 0) {
                if kind == "png" {
                    return UIGraphicsImageRenderer(size: CGSize(width: 240, height: 140)).image { c in
                        UIColor.systemTeal.setFill(); c.fill(CGRect(x: 0, y: 0, width: 240, height: 140))
                        UIColor.white.setFill(); c.fill(CGRect(x: 20, y: 20, width: 100, height: 100))
                    }.pngData()!
                }
                return Data((0..<(Int(kind) ?? 1024)).map { UInt8(65 + $0 % 26) })
            }
        }
    }
    #endif

    private func add(name: String, size: Int, load: @escaping @Sendable () async throws -> Data) {
        guard items.count < Attach.maxFiles else { notice = "You can attach up to \(Attach.maxFiles) files."; return }
        if Attach.tooLarge(size) { notice = Attach.tooLargeText(name); return }
        let item = Item(name: name, size: size, state: .uploading)
        items.append(item)
        let id = item.id, api = self.api
        waiting.append((id, { [weak self] in Task { [weak self] in
            do {
                let prepared: (String, Data) = try await Task.detached(priority: .userInitiated) {
                    var data = try await load()
                    var n = name
                    if Attach.isImage(n) || ["heic", "heif"].contains((n as NSString).pathExtension.lowercased()) {
                        if let norm = Attach.normalizedImage(data, name: n) { data = norm.data; n = norm.name }
                    }
                    try Task.checkCancellation()
                    guard !data.isEmpty else { throw UploadError.empty }
                    if Attach.tooLarge(data.count) { throw UploadError.tooLarge(n) }
                    return (n, data)
                }.value
                self?.update(id) { $0.name = prepared.0; $0.size = prepared.1.count }
                let b64 = await Task.detached { prepared.1.base64EncodedString() }.value
                try Task.checkCancellation()
                let ref: FileRef = try await api.post("/api/files", body: UploadBody(name: prepared.0, data: b64))
                self?.update(id) { $0.state = .ready(ref) }
            } catch is CancellationError {
            } catch let e as URLError where e.code == .cancelled {
            } catch {
                self?.fail(id, error)
            }
            self?.finished(id)
        } }))
        pump()
    }

    private func pump() {
        while tasks.count < Self.maxConcurrentUploads, !waiting.isEmpty {
            let next = waiting.removeFirst()
            tasks[next.id] = next.start()
        }
    }
    private func finished(_ id: UUID) { tasks[id] = nil; pump() }
    var runningUploads: Int { tasks.count }

    enum UploadError: Error { case empty, tooLarge(String) }

    private func update(_ id: UUID, _ f: (inout Item) -> Void) {
        guard let i = items.firstIndex(where: { $0.id == id }) else { return }
        f(&items[i])
    }
    private func fail(_ id: UUID, _ error: Error) {
        let text: String
        switch error {
        case UploadError.empty: text = "That file is empty."
        case UploadError.tooLarge(let n): text = Attach.tooLargeText(n)
        default: text = ChatStore.text(error)   
        }
        update(id) { $0.state = .failed(text) }
        notice = text
        onError(error)
    }

    func remove(_ id: UUID) { tasks[id]?.cancel(); tasks[id] = nil; waiting.removeAll { $0.id == id }; items.removeAll { $0.id == id }; pump() }
    func clear() { tasks.values.forEach { $0.cancel() }; tasks = [:]; waiting = []; items = [] }
    func retryFailedRemoval() { items.removeAll { if case .failed = $0.state { return true } else { return false } } }

    nonisolated static func fileSize(_ url: URL) -> Int { (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0 }
    nonisolated static func readFile(_ url: URL) throws -> Data {
        let scoped = url.startAccessingSecurityScopedResource(); defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        return try Data(contentsOf: url, options: .mappedIfSafe)
    }
}
