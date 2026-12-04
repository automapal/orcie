import Foundation

struct SSELineReader {
    static let maxLineBytes = 64 * 1024
    static let maxEventBytes = 1024 * 1024
    static func events<S: AsyncSequence>(from bytes: S) -> AsyncThrowingStream<SSEEvent, Error> where S.Element == UInt8 {
        AsyncThrowingStream { cont in
            let task = Task {
                do {
                    var parser = SSEParser()
                    var buf = [UInt8]()
                    for try await b in bytes {
                        if b == 0x0A {
                            let line = String(decoding: buf, as: UTF8.self); buf.removeAll(keepingCapacity: true)
                            if let ev = parser.feed(line: line) { cont.yield(ev) }
                            if parser.overflowed { throw APIError.streamTooLarge }
                        } else {
                            buf.append(b)
                            if buf.count > maxLineBytes { throw APIError.streamTooLarge }
                        }
                    }
                    cont.finish()
                } catch { cont.finish(throwing: error) }
            }
            cont.onTermination = { _ in task.cancel() }
        }
    }
}

struct EventStreamer {
    var builder: RequestBuilder
    var session: URLSession
    var baseDelay: TimeInterval = 1
    var maxDelay: TimeInterval = 30

    func events(onConnect: @escaping @Sendable () -> Void = {}) -> AsyncThrowingStream<SSEEvent, Error> {
        let this = self
        return AsyncThrowingStream { cont in
            let task = Task {
                var delay = this.baseDelay
                while !Task.isCancelled {
                    do {
                        let (bytes, resp) = try await this.session.bytes(for: try this.builder.eventStream())
                        guard let http = resp as? HTTPURLResponse else { throw APIError.badResponse }
                        switch http.statusCode {
                        case 200:
                            onConnect(); delay = this.baseDelay
                            for try await ev in SSELineReader.events(from: bytes) { cont.yield(ev) }
                        case 401: cont.finish(throwing: APIError.signedOut); return
                        case 403: cont.finish(throwing: APIError.mfa("verify")); return
                        default: break 
                        }
                    } catch is CancellationError { break }
                    catch APIError.streamTooLarge {  }
                    catch let e as APIError { cont.finish(throwing: e); return }
                    catch { if Task.isCancelled { break } } 
                    try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                    delay = min(delay * 2, this.maxDelay)
                }
                cont.finish()
            }
            cont.onTermination = { _ in task.cancel() }
        }
    }
}
