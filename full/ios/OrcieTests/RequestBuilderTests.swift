import XCTest
@testable import Orcie

final class RequestBuilderTests: XCTestCase {
    let base = URL(string: "https://orcie.example.com")!
    func testGetHasNoOriginOrCSRF() throws {
        let r = try RequestBuilder(baseURL: base, csrf: "tok").request("GET", "/api/me")
        XCTAssertEqual(r.url?.absoluteString, "https://orcie.example.com/api/me")
        XCTAssertNil(r.value(forHTTPHeaderField: "X-CSRF"))
        XCTAssertNil(r.value(forHTTPHeaderField: "Origin"))
        XCTAssertNil(r.httpBody)
    }
    func testPostCarriesOriginCSRFAndJSON() throws {
        let r = try RequestBuilder(baseURL: base, csrf: "tok").request("POST", "/api/send", body: ["text": "hi"])
        XCTAssertEqual(r.value(forHTTPHeaderField: "Origin"), "https://orcie.example.com")
        XCTAssertEqual(r.value(forHTTPHeaderField: "X-CSRF"), "tok")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertEqual(String(data: r.httpBody!, encoding: .utf8), "{\"text\":\"hi\"}")
    }
    func testPostWithoutBodyIsEmptyObject() throws {
        let r = try RequestBuilder(baseURL: base).request("POST", "/auth/logout")
        XCTAssertEqual(String(data: r.httpBody!, encoding: .utf8), "{}")
        XCTAssertNil(r.value(forHTTPHeaderField: "X-CSRF"))
    }
    func testOriginDerivedFromLocalhostBase() throws {
        let b = RequestBuilder(baseURL: URL(string: "http://localhost:8080")!)
        XCTAssertEqual(b.origin, "http://localhost:8080")
    }
    func testEventStreamRequest() throws {
        let r = try RequestBuilder(baseURL: base).eventStream()
        XCTAssertEqual(r.value(forHTTPHeaderField: "Accept"), "text/event-stream")
        XCTAssertEqual(r.url?.path, "/api/events")
    }
    func testErrorMapping() {
        func e(_ s: Int, _ j: String, _ ra: String? = nil) -> APIError { APIClient.error(status: s, data: Data(j.utf8), retryAfter: ra) }
        XCTAssertEqual(e(401, "{}"), .signedOut)
        XCTAssertEqual(e(403, "{\"error\":\"2fa required\",\"mfa\":\"enroll\"}"), .mfa("enroll"))
        XCTAssertEqual(e(403, "{\"error\":\"2fa required\",\"mfa\":\"verify\"}"), .mfa("verify"))
        XCTAssertEqual(e(429, "{}", "7"), .rateLimited(retryAfter: 7))
        XCTAssertEqual(e(403, "{\"error\":\"nope\"}"), .server(status: 403, message: "nope"))
    }
}
