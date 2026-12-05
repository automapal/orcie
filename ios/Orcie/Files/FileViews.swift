import SwiftUI
import PhotosUI
import QuickLook
import UIKit

@MainActor
final class FileFetcher: ObservableObject {
    let api: APIClient
    @Published var previewURL: URL?
    @Published var busy: String?
    @Published var error: String?
    private static let cache = NSCache<NSString, UIImage>()
    init(api: APIClient) { self.api = api }

    func open(_ f: FileRef) async {
        guard busy == nil else { return }
        busy = f.id; defer { busy = nil }
        do {
            if f.size > Attach.maxBytes { throw URLError(.dataLengthExceedsMaximum) }
            let data = try await api.send("GET", FileRequest.download(f.id))
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("orcie-files", isDirectory: true).appendingPathComponent(UUID().uuidString, isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appendingPathComponent(Attach.displayName(f.name))
            try data.write(to: url, options: .completeFileProtection)
            previewURL = url
        } catch { self.error = ChatStore.text(error) }
    }
    func image(_ f: FileRef) async -> UIImage? {
        if let c = Self.cache.object(forKey: f.id as NSString) { return c }
        guard Attach.isImage(Attach.displayName(f.name)), f.size <= Attach.maxBytes else { return nil }
        guard let data = try? await api.send("GET", FileRequest.download(f.id, inline: true)) else { return nil }
        let img: UIImage? = await Task.detached { ImageDecode.thumbnail(data) }.value
        guard let img else { return nil }
        Self.cache.setObject(img, forKey: f.id as NSString)
        return img
    }
    nonisolated static func purgeTemp() { try? FileManager.default.removeItem(at: FileManager.default.temporaryDirectory.appendingPathComponent("orcie-files")) }
}

struct MessageFiles: View {
    let files: [FileRef]; @ObservedObject var fetcher: FileFetcher
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(files, id: \.id) { f in
                VStack(alignment: .leading, spacing: 6) {
                    Button { Task { await fetcher.open(f) } } label: {
                        HStack(spacing: 6) {
                            if fetcher.busy == f.id { ProgressView().controlSize(.small) } else { Image(systemName: "paperclip") }
                            Text(verbatim: "\(Attach.displayName(f.name)) (\(Attach.sizeText(f.size)))").font(.footnote).lineLimit(2).multilineTextAlignment(.leading)
                        }
                        .foregroundStyle(Palette.textPrimary).padding(.horizontal, 10).padding(.vertical, 8).frame(minHeight: 44, alignment: .leading)
                        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 10)).overlay(RoundedRectangle(cornerRadius: 10).stroke(Palette.separator))
                    }
                    .buttonStyle(.plain).accessibilityLabel("Attachment \(Attach.displayName(f.name)), \(Attach.sizeText(f.size))").accessibilityHint("Opens the file")
                    if Attach.isImage(Attach.displayName(f.name)) { InlineImage(file: f, fetcher: fetcher) }
                }
            }
        }
    }
}

struct InlineImage: View {
    let file: FileRef; @ObservedObject var fetcher: FileFetcher
    @State private var image: UIImage?
    var body: some View {
        Group {
            if let image { Image(uiImage: image).resizable().scaledToFit().frame(maxWidth: 320, maxHeight: 320).clipShape(RoundedRectangle(cornerRadius: 10)).accessibilityLabel("Image \(Attach.displayName(file.name))") }
            else { RoundedRectangle(cornerRadius: 10).fill(Palette.separator.opacity(0.4)).frame(width: 120, height: 80).overlay(ProgressView()).accessibilityHidden(true) }
        }.task { image = await fetcher.image(file) }
    }
}

struct PendingChips: View {
    @ObservedObject var model: AttachmentsModel
    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(model.items) { it in
                    HStack(spacing: 6) {
                        if it.isUploading { ProgressView().controlSize(.small) }
                        else if case .failed = it.state { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.red) }
                        else { Image(systemName: "paperclip") }
                        Text(verbatim: it.size > 0 ? "\(Attach.displayName(it.name)) (\(Attach.sizeText(it.size)))" : Attach.displayName(it.name)).font(.footnote).lineLimit(1).frame(maxWidth: 200, alignment: .leading)
                        Button { model.remove(it.id) } label: { Image(systemName: "xmark.circle.fill").frame(minWidth: 32, minHeight: 44) }
                            .accessibilityLabel(it.isUploading ? "Cancel upload of \(Attach.displayName(it.name))" : "Remove attachment \(Attach.displayName(it.name))")
                    }
                    .foregroundStyle(Palette.textPrimary).padding(.leading, 10).padding(.trailing, 2)
                    .background(Palette.background, in: Capsule()).overlay(Capsule().stroke(Palette.separator))
                    .accessibilityElement(children: .contain)
                }
            }.padding(.horizontal, 12)
        }.frame(minHeight: 44)
    }
}

struct CameraPicker: UIViewControllerRepresentable {
    let onImage: (UIImage) -> Void
    static var available: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }
    func makeUIViewController(context: Context) -> UIImagePickerController { let p = UIImagePickerController(); p.sourceType = .camera; p.delegate = context.coordinator; return p }
    func updateUIViewController(_ vc: UIImagePickerController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(onImage) }
    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let onImage: (UIImage) -> Void
        init(_ f: @escaping (UIImage) -> Void) { onImage = f }
        func imagePickerController(_ p: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let i = info[.originalImage] as? UIImage { onImage(i) }; p.dismiss(animated: true)
        }
        func imagePickerControllerDidCancel(_ p: UIImagePickerController) { p.dismiss(animated: true) }
    }
}
