import Foundation

protocol WebAuthenticator {
    func authenticate(url: URL, callbackScheme: String) async throws -> URL
}

protocol AuthAPI {
    var baseURL: URL { get }
    func exchange(code: String, verifier: String) async throws -> ExchangeResponse
    func me() async throws -> Me
    func mfaVerify(code: String?, recovery: String?) async throws
    func logout() async throws
    func setCSRF(_ token: String?)
    func devLogin(email: String, name: String) async throws
}

enum AuthState: Equatable {
    case signedOut
    case signingIn
    case mfa(String)              
    case pending(Me)              
    case signedIn(Me)
}

enum AuthFailure: Equatable { case cancelled, refused, rateLimited(Int), network, other }

@MainActor
final class AuthService: ObservableObject {
    @Published private(set) var state: AuthState = .signedOut
    @Published private(set) var failure: AuthFailure?
    @Published private(set) var signOutNotice: String?
    static let logoutFailedNotice = "Signed out on this phone. The session stays valid on the server until you revoke it in People and access."
    private let api: AuthAPI
    private let web: WebAuthenticator

    init(api: AuthAPI, web: WebAuthenticator) { self.api = api; self.web = web }

    func restore() async {
        do { try await loadMe() } catch { state = .signedOut }
    }

    func signIn() async {
        guard state == .signedOut else { return }
        failure = nil; signOutNotice = nil; state = .signingIn
        let verifier = PKCE.makeVerifier()
        var c = URLComponents(url: api.baseURL, resolvingAgainstBaseURL: false)!
        c.path = "/auth/google/start"
        c.queryItems = [URLQueryItem(name: "app", value: "1"), URLQueryItem(name: "challenge", value: PKCE.challenge(for: verifier))]
        do {
            let callback = try await web.authenticate(url: c.url!, callbackScheme: "orcie")
            guard let code = Self.code(from: callback) else { return fail(.refused) }
            let r = try await api.exchange(code: code, verifier: verifier)
            api.setCSRF(r.csrf)
            try await loadMe()
        } catch { fail(Self.failure(for: error)) }
    }

    func submitMFA(code: String? = nil, recovery: String? = nil) async {
        failure = nil
        do {
            try await api.mfaVerify(code: code, recovery: recovery)
            try await loadMe() 
        } catch { failure = Self.failure(for: error) }
    }

    func signOut() async {
        var serverEnded = false
        for _ in 0..<2 { do { try await api.logout(); serverEnded = true; break } catch {} }
        api.setCSRF(nil)
        HTTPCookieStorage.shared.cookies?.forEach { HTTPCookieStorage.shared.deleteCookie($0) }
        Self.clearLocalUserData()
        FileFetcher.purgeTemp()
        signOutNotice = serverEnded ? nil : Self.logoutFailedNotice
        state = .signedOut
    }

    static func clearLocalUserData(defaults: UserDefaults = .standard) {
        for k in defaults.dictionaryRepresentation().keys where k.hasPrefix("orcie.readAt.") { defaults.removeObject(forKey: k) }
    }

    func devSignIn(email: String, name: String) async {
        failure = nil; state = .signingIn
        do { try await api.devLogin(email: email, name: name); try await loadMe() } catch { fail(Self.failure(for: error)) }
    }

    private func loadMe() async throws {
        do {
            let me = try await api.me()
            api.setCSRF(me.csrf)
            if me.needsMFA { state = .mfa(me.mfaEnrolled == true ? "verify" : "enroll"); return }
            state = me.status == "approved" ? .signedIn(me) : .pending(me)
        } catch APIError.mfa(let kind) { state = .mfa(kind) }
    }

    func handle(_ error: Error) {
        switch error as? APIError {
        case .mfa(let kind)?: state = .mfa(kind)
        case .signedOut?: state = .signedOut
        default: break
        }
    }
    private func fail(_ f: AuthFailure) { failure = f; state = .signedOut }

    nonisolated static func code(from url: URL) -> String? {
        guard url.scheme == "orcie", url.host == "auth" else { return nil }
        return URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "code" }?.value.flatMap { $0.isEmpty ? nil : $0 }
    }

    nonisolated static func failure(for error: Error) -> AuthFailure {
        if let e = error as? APIError {
            switch e {
            case .rateLimited(let s): return .rateLimited(s)
            case .server, .signedOut: return .refused
            default: return .other
            }
        }
        if (error as? URLError) != nil { return .network }
        if (error as NSError).domain == "com.apple.AuthenticationServices.WebAuthenticationSession", (error as NSError).code == 1 { return .cancelled }
        return .other
    }
}
