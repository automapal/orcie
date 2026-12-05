import SwiftUI

func failureText(_ f: AuthFailure?) -> String? {
    switch f {
    case nil, .cancelled: return nil
    case .refused: return "Sign-in was refused. Try again, or ask the owner for access."
    case .rateLimited(let s): return s > 0 ? "Too many attempts. Try again in \(s) seconds." : "Too many attempts. Try again shortly."
    case .network: return "Can't reach Orcie. Check your connection."
    case .other: return "Something went wrong. Try again."
    }
}

struct SignInView: View {
    @EnvironmentObject var auth: AuthService
    var body: some View {
        VStack(spacing: 20) {
            Image(systemName: "bubble.left.and.bubble.right.fill").font(.system(size: 56)).foregroundStyle(.tint)
            Text("Orcie").font(.largeTitle.bold())
            Button { Task { await auth.signIn() } } label: {
                Text(auth.state == .signingIn ? "Signing in…" : "Sign in with Google").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent).controlSize(.large).disabled(auth.state == .signingIn)
            if let n = auth.signOutNotice { Text(n).font(.footnote).foregroundStyle(.orange).multilineTextAlignment(.center) }
            if let t = failureText(auth.failure) { Text(t).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center) }
            if AppEnvironment.devLoginEnabled {
                Button("Dev login (isolated test server)") { Task { await auth.devSignIn(email: "owner@example.test", name: "Test Owner") } }.font(.footnote)
            }
        }.padding(32)
    }
}

struct MFAView: View {
    @EnvironmentObject var auth: AuthService
    let kind: String
    @State private var text = ""
    @State private var useRecovery = false
    @State private var busy = false
    var body: some View {
        VStack(spacing: 16) {
            Text("Two-step verification").font(.title2.bold())
            if kind == "enroll" {
                Text("Set up your authenticator on the web version first (orcie.example.com), then come back.").multilineTextAlignment(.center).foregroundStyle(.secondary)
            } else {
                Text(useRecovery ? "Enter a recovery code (like abcd-efgh)." : "Enter the 6-digit code from your authenticator app.").multilineTextAlignment(.center).foregroundStyle(.secondary)
                TextField(useRecovery ? "abcd-efgh" : "123456", text: $text)
                    .textContentType(.oneTimeCode).keyboardType(useRecovery ? .asciiCapable : .numberPad)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .font(.title2.monospaced()).multilineTextAlignment(.center).textFieldStyle(.roundedBorder)
                Button { submit() } label: { Text("Verify").frame(maxWidth: .infinity) }
                    .buttonStyle(.borderedProminent).controlSize(.large).disabled(busy || text.isEmpty)
                Button(useRecovery ? "Use authenticator code" : "Use a recovery code") { useRecovery.toggle(); text = "" }.font(.footnote)
                if let f = auth.failure {
                    Text(f == .refused ? "That code didn't work." : (failureText(f) ?? "")).font(.footnote).foregroundStyle(.red)
                }
            }
            Button("Sign out") { Task { await auth.signOut() } }.font(.footnote)
        }.padding(32)
    }
    private func submit() {
        busy = true
        let t = text.trimmingCharacters(in: .whitespaces)
        Task { await (useRecovery ? auth.submitMFA(recovery: t) : auth.submitMFA(code: t)); busy = false; text = "" }
    }
}
