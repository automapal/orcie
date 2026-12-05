import SwiftUI

@main
struct OrcieApp: App {
    @StateObject private var auth: AuthService
    @StateObject private var env: AppModel

    init() {
        let api = APIClient(builder: RequestBuilder(baseURL: AppEnvironment.baseURL), session: AppEnvironment.makeSession())
        _auth = StateObject(wrappedValue: AuthService(api: api, web: WebAuthSession()))
        _env = StateObject(wrappedValue: AppModel(api: api))
    }

    var body: some Scene {
        WindowGroup {
            ContentView().environmentObject(auth).environmentObject(env).task {
                FileFetcher.purgeTemp()
                await auth.restore()
                if AppEnvironment.devAutoLogin, auth.state == .signedOut { await auth.devSignIn(email: "owner@example.test", name: "Test Owner") }
            }
        }
    }
}

final class AppModel: ObservableObject { let api: APIClient; init(api: APIClient) { self.api = api } }
