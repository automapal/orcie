import SwiftUI

struct ContentView: View {
    @EnvironmentObject var auth: AuthService
    @EnvironmentObject var env: AppModel
    @Environment(\.scenePhase) private var scenePhase
    var body: some View {
        content.overlay { if scenePhase != .active { PrivacyCover() } }
    }
    @ViewBuilder private var content: some View {
        switch auth.state {
        case .signedOut, .signingIn: SignInView()
        case .mfa(let kind): MFAView(kind: kind)
        case .pending: StatusView(title: "Waiting for approval", text: "The owner has to approve your account before you can use Orcie.")
        case .signedIn(let me): HomeView(store: ChatStore(api: env.api, me: me)).id(me.id)
        }
    }
}

struct StatusView: View {
    @EnvironmentObject var auth: AuthService
    let title: String, text: String
    var body: some View {
        VStack(spacing: 12) {
            Text(title).font(.title2.bold())
            Text(text).multilineTextAlignment(.center).foregroundStyle(.secondary)
            Button("Sign out") { Task { await auth.signOut() } }
        }.padding()
    }
}

struct PrivacyCover: View {
    var body: some View {
        ZStack {
            Rectangle().fill(Palette.background)
            Image(systemName: "lock.fill").font(.system(size: 40)).foregroundStyle(Palette.textSecondary)
        }.ignoresSafeArea()
    }
}
