import Foundation

extension APIClient: AuthAPI {
    var baseURL: URL { builder.baseURL }
    func exchange(code: String, verifier: String) async throws -> ExchangeResponse {
        try await post("/auth/app/exchange", body: ExchangeBody(code: code, verifier: verifier))
    }
    func me() async throws -> Me { try await get("/api/me") }
    func mfaVerify(code: String?, recovery: String?) async throws {
        try await send("POST", "/api/mfa/verify", body: CodeBody(code: code, recovery: recovery))
    }
    func logout() async throws { try await send("POST", "/auth/logout") }
    func devLogin(email: String, name: String) async throws {
        try await send("POST", "/auth/stub", body: ["email": email, "name": name])
    }
}
