import Foundation

enum AppEnvironment {
    static let productionBase = URL(string: "https://orcie.example.com")!
    static var baseURL: URL {
        #if DEBUG
        if let s = ProcessInfo.processInfo.environment["ORCIE_BASE_URL"], let u = URL(string: s) { return u }
        #endif
        return productionBase
    }
    static var devLoginEnabled: Bool {
        #if DEBUG
        return ProcessInfo.processInfo.environment["ORCIE_BASE_URL"] != nil
        #else
        return false
        #endif
    }
    static var devAutoLogin: Bool {
        #if DEBUG
        return ProcessInfo.processInfo.environment["ORCIE_DEV_AUTOLOGIN"] == "1" && devLoginEnabled
        #else
        return false
        #endif
    }
    static var devOpenConversation: String? {
        #if DEBUG
        let v = ProcessInfo.processInfo.environment["ORCIE_DEV_OPEN"]
        return devLoginEnabled && v?.isEmpty == false ? v : nil
        #else
        return nil
        #endif
    }
    static var devAttach: (spec: String, send: Bool)? {
        #if DEBUG
        guard devLoginEnabled, let v = ProcessInfo.processInfo.environment["ORCIE_DEV_ATTACH"], !v.isEmpty else { return nil }
        return (v, ProcessInfo.processInfo.environment["ORCIE_DEV_ATTACH_SEND"] == "1")
        #else
        return nil
        #endif
    }
    static func makeSession() -> URLSession {
        let c = URLSessionConfiguration.default
        c.httpCookieStorage = .shared
        c.httpCookieAcceptPolicy = .always
        c.httpAdditionalHeaders = ["User-Agent": "Orcie iOS/\(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0")"]
        return URLSession(configuration: c)
    }
}
