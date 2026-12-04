import XCTest
@testable import Orcie

final class PKCETests: XCTestCase {
    func testRFC7636Vector() {
        XCTAssertEqual(PKCE.challenge(for: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }
    func testVerifierShapeAndUniqueness() {
        let v = PKCE.makeVerifier()
        XCTAssertEqual(v.count, 43)
        XCTAssertNil(v.range(of: "[^A-Za-z0-9_-]", options: .regularExpression))
        XCTAssertNotEqual(v, PKCE.makeVerifier())
        XCTAssertEqual(PKCE.challenge(for: v).count, 43)
    }
    func testCodeParsing() {
        XCTAssertEqual(AuthService.code(from: URL(string: "orcie://auth?code=abc123")!), "abc123")
        XCTAssertNil(AuthService.code(from: URL(string: "orcie://auth?code=")!))
        XCTAssertNil(AuthService.code(from: URL(string: "orcie://auth")!))
        XCTAssertNil(AuthService.code(from: URL(string: "https://evil.example/auth?code=abc")!))
        XCTAssertNil(AuthService.code(from: URL(string: "orcie://other?code=abc")!))
    }
}

private final class FakeAPI: AuthAPI {
    var baseURL = URL(string: "https://orcie.example.com")!
    var exchangeResult: Result<ExchangeResponse, Error> = .success(.init(ok: true, csrf: "c1", status: "approved"))
    var meResults: [Result<Me, Error>] = []
    var mfaResult: Result<Void, Error> = .success(())
    var exchanges: [(String, String)] = []
    var csrf: String?
    func exchange(code: String, verifier: String) async throws -> ExchangeResponse { exchanges.append((code, verifier)); return try exchangeResult.get() }
    func me() async throws -> Me { try meResults.removeFirst().get() }
    func mfaVerify(code: String?, recovery: String?) async throws { try mfaResult.get() }
    var logoutResults: [Result<Void, Error>] = []
    var logoutCalls = 0
    func logout() async throws { logoutCalls += 1; if !logoutResults.isEmpty { try logoutResults.removeFirst().get() } }
    func setCSRF(_ token: String?) { csrf = token }
    func devLogin(email: String, name: String) async throws {}
}
private struct FakeWeb: WebAuthenticator {
    var result: Result<URL, Error>
    var seen: ((URL) -> Void)?
    func authenticate(url: URL, callbackScheme: String) async throws -> URL { seen?(url); return try result.get() }
}
private func me(_ status: String = "approved", csrf: String = "c2", mfaOk: Bool = true) -> Me { Me(id: 1, name: "O", role: "owner", status: status, readOnly: false, mfaOk: mfaOk, mfaRequired: true, mfaEnrolled: true, csrf: csrf, permissions: nil) }

@MainActor
final class AuthServiceTests: XCTestCase {
    func testHappyPathUsesChallengeAndVerifierOnce() async {
        let api = FakeAPI(); api.meResults = [.success(me())]
        var started: URL?
        let s = AuthService(api: api, web: FakeWeb(result: .success(URL(string: "orcie://auth?code=CODE1")!), seen: { started = $0 }))
        await s.signIn()
        XCTAssertEqual(s.state, .signedIn(me()))
        XCTAssertEqual(api.exchanges.count, 1)
        XCTAssertEqual(api.exchanges[0].0, "CODE1")
        let q = URLComponents(url: started!, resolvingAgainstBaseURL: false)!
        XCTAssertEqual(q.path, "/auth/google/start")
        XCTAssertEqual(q.queryItems?.first { $0.name == "app" }?.value, "1")
        XCTAssertEqual(q.queryItems?.first { $0.name == "challenge" }?.value, PKCE.challenge(for: api.exchanges[0].1))
        XCTAssertEqual(api.csrf, "c2")
    }
    func testOwnerNeedsMFAThenVerifies() async {
        let api = FakeAPI(); api.meResults = [.failure(APIError.mfa("verify")), .success(me())]
        let s = AuthService(api: api, web: FakeWeb(result: .success(URL(string: "orcie://auth?code=C")!)))
        await s.signIn()
        XCTAssertEqual(s.state, .mfa("verify"))
        await s.submitMFA(code: "123456")
        XCTAssertEqual(s.state, .signedIn(me()))
    }
    func testWrongMFACodeStaysOnMFA() async {
        let api = FakeAPI(); api.meResults = [.failure(APIError.mfa("verify"))]
        api.mfaResult = .failure(APIError.server(status: 403, message: "wrong code"))
        let s = AuthService(api: api, web: FakeWeb(result: .success(URL(string: "orcie://auth?code=C")!)))
        await s.signIn(); await s.submitMFA(code: "000000")
        XCTAssertEqual(s.state, .mfa("verify")); XCTAssertEqual(s.failure, .refused)
    }
    func testCancelledReturnsToSignedOutWithoutExchange() async {
        let api = FakeAPI()
        let s = AuthService(api: api, web: FakeWeb(result: .failure(NSError(domain: "com.apple.AuthenticationServices.WebAuthenticationSession", code: 1))))
        await s.signIn()
        XCTAssertEqual(s.state, .signedOut); XCTAssertEqual(s.failure, .cancelled); XCTAssertTrue(api.exchanges.isEmpty)
    }
    func testBadCallbackIsRefusedWithoutExchange() async {
        let api = FakeAPI()
        let s = AuthService(api: api, web: FakeWeb(result: .success(URL(string: "orcie://auth?error=denied")!)))
        await s.signIn()
        XCTAssertEqual(s.state, .signedOut); XCTAssertEqual(s.failure, .refused); XCTAssertTrue(api.exchanges.isEmpty)
    }
    func testExchangeFailureDoesNotRetry() async {
        let api = FakeAPI(); api.exchangeResult = .failure(APIError.rateLimited(retryAfter: 9))
        let s = AuthService(api: api, web: FakeWeb(result: .success(URL(string: "orcie://auth?code=C")!)))
        await s.signIn()
        XCTAssertEqual(api.exchanges.count, 1); XCTAssertEqual(s.failure, .rateLimited(9)); XCTAssertEqual(s.state, .signedOut)
    }
    func testPendingMember() async {
        let api = FakeAPI(); api.meResults = [.success(me("pending"))]
        let s = AuthService(api: api, web: FakeWeb(result: .success(URL(string: "orcie://auth?code=C")!)))
        await s.signIn()
        XCTAssertEqual(s.state, .pending(me("pending")))
    }
    func testRestoreSignedOutOn401() async {
        let api = FakeAPI(); api.meResults = [.failure(APIError.signedOut)]
        let s = AuthService(api: api, web: FakeWeb(result: .failure(APIError.badURL)))
        await s.restore(); XCTAssertEqual(s.state, .signedOut)
    }
    func testSignOutClearsCSRFAndState() async {
        let api = FakeAPI(); api.meResults = [.success(me())]
        let s = AuthService(api: api, web: FakeWeb(result: .success(URL(string: "orcie://auth?code=C")!)))
        await s.signIn(); await s.signOut()
        XCTAssertEqual(s.state, .signedOut); XCTAssertNil(api.csrf)
    }

    func testOwnerWithMfaOkFalseGoesToCodeScreenThenSignedIn() async {
        let api = FakeAPI(); api.meResults = [.success(me(mfaOk: false)), .success(me())]
        let s = AuthService(api: api, web: FakeWeb(result: .success(URL(string: "orcie://auth?code=C")!)))
        await s.signIn()
        XCTAssertEqual(s.state, .mfa("verify"))
        await s.submitMFA(code: "123456")
        XCTAssertEqual(s.state, .signedIn(me()))
    }
    func testNotEnrolledOwnerGetsEnrollMessageState() async {
        var m = me(mfaOk: false); m.mfaEnrolled = false
        let api = FakeAPI(); api.meResults = [.success(m)]
        let s = AuthService(api: api, web: FakeWeb(result: .success(URL(string: "orcie://auth?code=C")!)))
        await s.signIn()
        XCTAssertEqual(s.state, .mfa("enroll"))
    }
    func testRestoreWithUnverifiedOwnerSessionShowsCodeScreen() async {
        let api = FakeAPI(); api.meResults = [.success(me(mfaOk: false))]
        let s = AuthService(api: api, web: FakeWeb(result: .failure(APIError.badURL)))
        await s.restore(); XCTAssertEqual(s.state, .mfa("verify"))
    }
    func testMemberIsNotAskedForMfa() async {
        var m = me(); m.role = "member"; m.mfaOk = false; m.mfaRequired = false
        let api = FakeAPI(); api.meResults = [.success(m)]
        let s = AuthService(api: api, web: FakeWeb(result: .success(URL(string: "orcie://auth?code=C")!)))
        await s.signIn(); XCTAssertEqual(s.state, .signedIn(m))
    }
    func testMeDecodesLiveShape() throws {
        let j = #"{"id":1,"name":"Morgan","role":"owner","status":"approved","mfaOk":false,"mfaRequired":true,"mfaEnrolled":true,"csrf":"x","extra":1}"#
        let m = try JSONDecoder().decode(Me.self, from: Data(j.utf8))
        XCTAssertTrue(m.needsMFA); XCTAssertEqual(m.mfaEnrolled, true)
    }

    func testFailedLogoutRetriesOnceThenShowsNotice() async {
        let api = FakeAPI(); api.meResults = [.success(me())]
        api.logoutResults = [.failure(URLError(.notConnectedToInternet)), .failure(URLError(.notConnectedToInternet))]
        let s = AuthService(api: api, web: FakeWeb(result: .success(URL(string: "orcie://auth?code=C")!)))
        await s.signIn(); await s.signOut()
        XCTAssertEqual(api.logoutCalls, 2)
        XCTAssertEqual(s.state, .signedOut)
        XCTAssertEqual(s.signOutNotice, AuthService.logoutFailedNotice)
        XCTAssertTrue(AuthService.logoutFailedNotice.contains("People and access"))
    }
    func testLogoutSucceedsOnRetryHasNoNotice() async {
        let api = FakeAPI(); api.meResults = [.success(me())]
        api.logoutResults = [.failure(URLError(.timedOut)), .success(())]
        let s = AuthService(api: api, web: FakeWeb(result: .success(URL(string: "orcie://auth?code=C")!)))
        await s.signIn(); await s.signOut()
        XCTAssertEqual(api.logoutCalls, 2); XCTAssertNil(s.signOutNotice)
    }
    func testSignOutClearsReadCountersOnly() async {
        let d = UserDefaults.standard
        d.set(["room:a": 5], forKey: "orcie.readAt.1"); d.set(["x": 1], forKey: "orcie.readAt.2"); d.set(true, forKey: "orcie.hideNotificationText")
        let api = FakeAPI(); api.meResults = [.success(me())]
        let s = AuthService(api: api, web: FakeWeb(result: .success(URL(string: "orcie://auth?code=C")!)))
        await s.signIn(); await s.signOut()
        XCTAssertNil(d.object(forKey: "orcie.readAt.1")); XCTAssertNil(d.object(forKey: "orcie.readAt.2"))
        XCTAssertNotNil(d.object(forKey: "orcie.hideNotificationText")) 
    }
}

final class NotificationPrefTests: XCTestCase {
    func testDefaultsToHidden() {
        let d = UserDefaults(suiteName: "orcie.test.\(UUID().uuidString)")!
        XCTAssertTrue(Prefs.hideNotificationText(d))
        d.set(false, forKey: Prefs.hideNotificationTextKey); XCTAssertFalse(Prefs.hideNotificationText(d))
    }
    func testHiddenContentLeaksNothing() {
        let c = NotificationContent.make(conversation: "secret-room", sender: "alice", text: "the password is 1234", hideText: true)
        XCTAssertEqual(c, NotificationContent(title: "Orcie", body: "New message"))
    }
    func testShownContentTruncates() {
        let c = NotificationContent.make(conversation: "r", sender: "a", text: String(repeating: "x", count: 500), hideText: false)
        XCTAssertEqual(c.title, "a in r"); XCTAssertEqual(c.body.count, 140)
    }
}
