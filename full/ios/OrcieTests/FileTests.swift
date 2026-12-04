import XCTest
import UIKit
@testable import Orcie

final class FileTests: XCTestCase {
    func enc<T: Encodable>(_ v: T) throws -> [String: Any] { try JSONSerialization.jsonObject(with: JSONEncoder().encode(v)) as! [String: Any] }

    func testUploadBodyIsNameAndBase64() throws {
        let data = Data([0, 1, 2, 250, 255])
        let b = UploadBody(name: "a.bin", data: data.base64EncodedString())
        let j = try enc(b)
        XCTAssertEqual(j["name"] as? String, "a.bin"); XCTAssertEqual(Data(base64Encoded: j["data"] as! String), data)
        XCTAssertEqual(Set(j.keys), ["name", "data"])
        let (m, p, _) = FileRequest.upload(name: "a", base64: "")
        XCTAssertEqual(m, "POST"); XCTAssertEqual(p, "/api/files")
    }
    func testBase64OfLargePayloadRoundTrips() {
        let d = Data((0..<3_000_000).map { UInt8($0 & 0xFF) })
        XCTAssertEqual(Data(base64Encoded: d.base64EncodedString()), d)
    }
    func testSendBodyOwnerWithFilesMemberNever() throws {
        let owner = try enc(SendBody.make(text: "hi", fileIDs: ["a", "b"], isMember: false))
        XCTAssertEqual(owner["files"] as? [String], ["a", "b"]); XCTAssertEqual(owner["text"] as? String, "hi")
        let member = try enc(SendBody.make(text: "hi", fileIDs: ["a"], isMember: true))
        XCTAssertEqual(Set(member.keys), ["text"])                       
        let none = try enc(SendBody.make(text: "hi", fileIDs: [], isMember: false))
        XCTAssertEqual(Set(none.keys), ["text"])
        let many = try enc(SendBody.make(text: "", fileIDs: (0..<15).map(String.init), isMember: false))
        XCTAssertEqual((many["files"] as? [String])?.count, 10)           
        XCTAssertEqual(many["text"] as? String, "")
    }
    func testSizeTextMatchesWeb() {
        XCTAssertEqual(Attach.sizeText(512), "512 B"); XCTAssertEqual(Attach.sizeText(2048), "2 KB"); XCTAssertEqual(Attach.sizeText(3_145_728), "3.0 MB")
        XCTAssertTrue(Attach.tooLarge(25 * 1_048_576 + 1)); XCTAssertFalse(Attach.tooLarge(25 * 1_048_576))
        XCTAssertEqual(Attach.tooLargeText("big.zip"), "big.zip is larger than 25 MB")
    }
    func testNamesArePlainAndSafe() {
        XCTAssertEqual(Attach.cleanName("../../etc/passwd"), "passwd")
        XCTAssertEqual(Attach.cleanName("a\u{0}b\nc.txt"), "abc.txt")
        XCTAssertEqual(Attach.cleanName("..."), "file")
        XCTAssertEqual(Attach.cleanName(String(repeating: "x", count: 300)).count, 120)
        XCTAssertEqual(Attach.jpegName("IMG_0001.HEIC"), "IMG_0001.jpg")
        XCTAssertTrue(Attach.isImage("x.PNG")); XCTAssertTrue(Attach.isImage("x.webp")); XCTAssertFalse(Attach.isImage("x.svg")); XCTAssertFalse(Attach.isImage("x.pdf"))
    }
    func testDownloadPathOnlyHexIdsAndInline() {
        XCTAssertEqual(FileRequest.download("0123456789abcdef01234567"), "/api/files/0123456789abcdef01234567")
        XCTAssertEqual(FileRequest.download("0123456789abcdef01234567", inline: true), "/api/files/0123456789abcdef01234567?inline=1")
        XCTAssertEqual(FileRequest.download("../../x?y=1"), "/api/files/1")   
    }
    func testHEICLikeDataBecomesJPEGAndKnownFormatsPass() throws {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8)).image { c in UIColor.red.setFill(); c.fill(CGRect(x: 0, y: 0, width: 8, height: 8)) }
        let png = img.pngData()!
        let a = Attach.normalizedImage(png, name: "x.png"); XCTAssertEqual(a?.name, "x.png"); XCTAssertEqual(a?.data, png)
        let b = Attach.normalizedImage(png, name: "photo.heic")                       
        XCTAssertEqual(b?.name, "photo.jpg"); XCTAssertEqual(b.map { Array($0.data.prefix(3)) }, [0xFF, 0xD8, 0xFF])
        XCTAssertNil(Attach.normalizedImage(Data([1, 2, 3]), name: "x.heic"))
    }
    func testFileRefDecodesFromUploadResponse() throws {
        let r = try JSONDecoder().decode(FileRef.self, from: Data(#"{"id":"0123456789abcdef01234567","name":"a.txt","size":3}"#.utf8))
        XCTAssertEqual(r.size, 3)
    }
    @MainActor func testTooLargeServerMessageIsShown() {
        let e = APIClient.error(status: 400, data: Data(#"{"error":"file too large (max 25 MB)"}"#.utf8), retryAfter: nil)
        XCTAssertEqual(ChatStore.text(e), "file too large (max 25 MB)")
    }
}

import zlib
import ImageIO

final class FileSafetyTests: XCTestCase {
    func hugePNG(w: UInt32, h: UInt32) -> Data {
        func be(_ v: UInt32) -> [UInt8] { [UInt8(v >> 24), UInt8((v >> 16) & 255), UInt8((v >> 8) & 255), UInt8(v & 255)] }
        func chunk(_ type: String, _ body: [UInt8]) -> [UInt8] {
            let tb = Array(type.utf8) + body
            let crc = tb.withUnsafeBufferPointer { UInt32(crc32(0, $0.baseAddress, UInt32($0.count))) }
            return be(UInt32(body.count)) + tb + be(crc)
        }
        let ihdr = be(w) + be(h) + [8, 2, 0, 0, 0]                       
        let idat = realIDAT(w: Int(w), h: Int(h))
        return Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] + chunk("IHDR", ihdr) + chunk("IDAT", idat) + chunk("IEND", []))
    }
    func realIDAT(w: Int, h: Int) -> [UInt8] {
        guard h > 0, w <= 100_000_000 / h else { return [0x78, 0x9C, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01] }   
        var z = z_stream(); deflateInit_(&z, 9, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        var row = [UInt8](repeating: 0, count: 1 + w * 3), out = [UInt8](), buf = [UInt8](repeating: 0, count: 65536)
        for y in 0..<h {
            row.withUnsafeMutableBufferPointer { rp in
                z.next_in = rp.baseAddress; z.avail_in = UInt32(rp.count)
                repeat {
                    buf.withUnsafeMutableBufferPointer { bp in
                        z.next_out = bp.baseAddress; z.avail_out = UInt32(bp.count)
                        deflate(&z, y == h - 1 ? Z_FINISH : Z_NO_FLUSH)
                        out.append(contentsOf: bp[0..<(bp.count - Int(z.avail_out))])
                    }
                } while z.avail_out == 0
            }
        }
        deflateEnd(&z); return out
    }
    func testTinyPNGClaimingHugeDimensionsIsRefusedWithoutDecoding() {
        let d = hugePNG(w: 7_000, h: 7_000)                 
        XCTAssertLessThan(d.count, 200_000)    
        XCTAssertEqual(ImageDecode.reportedSize(d)?.w, 7_000)   
        XCTAssertNil(ImageDecode.thumbnail(d))
        XCTAssertNil(Attach.normalizedImage(d, name: "x.heic"))   
        XCTAssertNil(ImageDecode.thumbnail(hugePNG(w: 40_001, h: 1_000)))   
        XCTAssertNil(ImageDecode.thumbnail(hugePNG(w: 60_000, h: 60_000)))  
        XCTAssertNil(ImageDecode.thumbnail(hugePNG(w: 4_000_000_000, h: 4_000_000_000)))
    }
    func testNormalImageGivesBoundedThumbnail() {
        let big = UIGraphicsImageRenderer(size: CGSize(width: 6000, height: 300)).pngData { c in UIColor.blue.setFill(); c.fill(CGRect(x: 0, y: 0, width: 6000, height: 300)) }
        let t = ImageDecode.thumbnail(big)
        XCTAssertNotNil(t)
        let px = max(t!.size.width * t!.scale, t!.size.height * t!.scale)
        XCTAssertLessThanOrEqual(px, 2048)
        XCTAssertNil(ImageDecode.thumbnail(Data([1, 2, 3])))
    }
    func testBidiAndZeroWidthAreStrippedFromNames() {
        XCTAssertEqual(Attach.cleanName("photo\u{202E}gpj.exe"), "photogpj.exe")
        XCTAssertEqual(Attach.cleanName("a\u{2066}b\u{2069}c.txt"), "abc.txt")
        XCTAssertEqual(Attach.cleanName("in\u{200B}vo\u{200D}ice\u{FEFF}.pdf"), "invoice.pdf")
        XCTAssertEqual(Attach.displayName("\u{200E}\u{202A}x\u{202C}.png"), "x.png")
        XCTAssertEqual(Attach.cleanName("\u{202E}\u{200B}"), "file")
        for v in [0x202A, 0x202B, 0x202C, 0x202D, 0x202E, 0x2066, 0x2067, 0x2068, 0x2069, 0x200B, 0x200C, 0x200D] { XCTAssertTrue(Attach.isInvisible(Unicode.Scalar(UInt32(v))!)) }
        XCTAssertTrue(Attach.isImage(Attach.displayName("a.p\u{200B}ng")))   
    }

    @MainActor func testAtMostTwoUploadsRunAtOnce() async throws {
        SlowProtocol.reset()
        let cfg = URLSessionConfiguration.ephemeral; cfg.protocolClasses = [SlowProtocol.self]
        let api = APIClient(builder: RequestBuilder(baseURL: URL(string: "http://x.test")!, csrf: "c"), session: URLSession(configuration: cfg))
        let m = AttachmentsModel(api: api)
        m.addDebugSamples("a.txt:100,b.txt:100,c.txt:100,d.txt:100,e.txt:100")
        XCTAssertEqual(m.items.count, 5)
        XCTAssertLessThanOrEqual(m.runningUploads, AttachmentsModel.maxConcurrentUploads)
        for _ in 0..<100 where m.items.contains(where: { $0.isUploading }) { try await Task.sleep(nanoseconds: 100_000_000) }
        XCTAssertEqual(m.readyIDs.count, 5)
        XCTAssertEqual(SlowProtocol.total, 5)
        XCTAssertLessThanOrEqual(SlowProtocol.peak, 2)
        XCTAssertGreaterThanOrEqual(SlowProtocol.peak, 2)         
    }
}

final class SlowProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) static var current = 0, peak = 0, total = 0
    static func reset() { lock.lock(); current = 0; peak = 0; total = 0; lock.unlock() }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lock.lock(); Self.current += 1; Self.total += 1; Self.peak = max(Self.peak, Self.current); Self.lock.unlock()
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.25) {
            Self.lock.lock(); Self.current -= 1; Self.lock.unlock()
            let r = HTTPURLResponse(url: self.request.url!, statusCode: 201, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            self.client?.urlProtocol(self, didReceive: r, cacheStoragePolicy: .notAllowed)
            self.client?.urlProtocol(self, didLoad: Data(#"{"id":"0123456789abcdef01234567","name":"a","size":3}"#.utf8))
            self.client?.urlProtocolDidFinishLoading(self)
        }
    }
    override func stopLoading() {}
}
