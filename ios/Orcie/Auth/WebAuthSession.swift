import AuthenticationServices
import UIKit

final class WebAuthSession: NSObject, WebAuthenticator, ASWebAuthenticationPresentationContextProviding {
    @MainActor
    func authenticate(url: URL, callbackScheme: String) async throws -> URL {
        try await withCheckedThrowingContinuation { cont in
            let s = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme) { url, err in
                if let url { cont.resume(returning: url) } else { cont.resume(throwing: err ?? APIError.badResponse) }
            }
            s.prefersEphemeralWebBrowserSession = true
            s.presentationContextProvider = self
            if !s.start() { cont.resume(throwing: APIError.badResponse) }
        }
    }
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? ASPresentationAnchor()
    }
}
