import Foundation
import UIKit
import ImageIO

enum Attach {
    static let maxBytes = 25 * 1024 * 1024      
    static let maxFiles = 10                    
    static let imageExtensions: Set<String> = ["png", "jpg", "jpeg", "gif", "webp"]

    static func sizeText(_ n: Int) -> String {
        n < 1024 ? "\(n) B" : n < 1_048_576 ? "\(Int((Double(n) / 1024).rounded())) KB" : String(format: "%.1f MB", Double(n) / 1_048_576)
    }
    static func isImage(_ name: String) -> Bool { imageExtensions.contains((name as NSString).pathExtension.lowercased()) }
    static func tooLarge(_ bytes: Int) -> Bool { bytes > maxBytes }
    static func tooLargeText(_ name: String) -> String { "\(name) is larger than 25 MB" }

    static func cleanName(_ s: String) -> String {
        let last = s.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
        let cleaned = String(String.UnicodeScalarView(last.unicodeScalars.filter { $0.value >= 32 && $0.value != 127 && !isInvisible($0) })).trimmingCharacters(in: CharacterSet(charactersIn: "."))
        return String(cleaned.prefix(120)).isEmpty ? "file" : String(cleaned.prefix(120))
    }
    static func isInvisible(_ u: Unicode.Scalar) -> Bool {
        switch u.value {
        case 0x200B...0x200F, 0x202A...0x202E, 0x2028, 0x2029, 0x2060...0x2064, 0x2066...0x2069, 0xFEFF, 0x00AD, 0x061C, 0x180E: return true
        default: return false
        }
    }
    static func displayName(_ s: String) -> String { cleanName(s) }
    static func jpegName(_ name: String) -> String {
        let base = (cleanName(name) as NSString).deletingPathExtension
        return (base.isEmpty ? "photo" : base) + ".jpg"
    }
    static func stamped(_ prefix: String, now: Date = Date()) -> String {
        let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyyMMdd-HHmmss"
        return "\(prefix)-\(f.string(from: now)).jpg"
    }
    static func normalizedImage(_ data: Data, name: String) -> (name: String, data: Data)? {
        if isImage(name), ["png", "jpg", "jpeg", "gif", "webp"].contains((name as NSString).pathExtension.lowercased()), sniffsAsKnownImage(data) { return (cleanName(name), data) }
        guard let img = ImageDecode.thumbnail(data, maxPixelSize: 4096), let jpeg = img.jpegData(compressionQuality: 0.9) else { return nil }
        return (jpegName(name), jpeg)
    }
    static func sniffsAsKnownImage(_ d: Data) -> Bool {
        let b = [UInt8](d.prefix(12))
        if b.starts(with: [0x89, 0x50, 0x4E, 0x47]) || b.starts(with: [0xFF, 0xD8, 0xFF]) || b.starts(with: Array("GIF8".utf8)) { return true }
        return b.count >= 12 && b.starts(with: Array("RIFF".utf8)) && Array(b[8..<12]) == Array("WEBP".utf8)
    }
}

struct UploadBody: Encodable, Equatable { var name: String; var data: String }

struct SendBody: Encodable, Equatable {
    var text: String
    var files: [String]?
    init(text: String, files: [String]? = nil) { self.text = text; self.files = files }
    static func make(text: String, fileIDs: [String], isMember: Bool) -> SendBody {
        isMember || fileIDs.isEmpty ? SendBody(text: text) : SendBody(text: text, files: Array(fileIDs.prefix(Attach.maxFiles)))
    }
}

enum FileRequest {
    static func upload(name: String, base64: String) -> (String, String, UploadBody) { ("POST", "/api/files", UploadBody(name: name, data: base64)) }
    static func download(_ id: String, inline: Bool = false) -> String { "/api/files/\(id.filter { $0.isHexDigit })\(inline ? "?inline=1" : "")" }
}

enum ImageDecode {
    static let maxReportedPixels = 40_000_000
    static let defaultMaxPixelSize = 2048

    static func reportedSize(_ data: Data) -> (w: Int, h: Int)? {
        guard let src = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let props = CGImageSourceCopyPropertiesAtIndex(src, 0, [kCGImageSourceShouldCache: false] as CFDictionary) as? [CFString: Any],
              let w = props[kCGImagePropertyPixelWidth] as? Int, let h = props[kCGImagePropertyPixelHeight] as? Int else { return nil }
        return (w, h)
    }
    static func thumbnail(_ data: Data, maxPixelSize: Int = defaultMaxPixelSize) -> UIImage? {
        guard let src = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              CGImageSourceGetCount(src) > 0,
              let size = reportedSize(data), size.w > 0, size.h > 0,
              size.w <= maxReportedPixels / size.h else { return nil }
        let opts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
            kCGImageSourceShouldCache: false,
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else { return nil }
        return UIImage(cgImage: cg)
    }
}
