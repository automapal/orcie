import SwiftUI

enum Prefs {
    static let hideNotificationTextKey = "orcie.hideNotificationText"
    static func hideNotificationText(_ d: UserDefaults = .standard) -> Bool {
        d.object(forKey: hideNotificationTextKey) == nil ? true : d.bool(forKey: hideNotificationTextKey)
    }
}

struct NotificationContent: Equatable {
    var title: String
    var body: String
    static func make(conversation: String, sender: String, text: String, hideText: Bool) -> NotificationContent {
        hideText ? NotificationContent(title: "Orcie", body: "New message") : NotificationContent(title: "\(sender) in \(conversation)", body: String(text.prefix(140)))
    }
}

struct SettingsView: View {
    @EnvironmentObject var auth: AuthService
    @Environment(\.dismiss) private var dismiss
    @AppStorage(Prefs.hideNotificationTextKey) private var hideText = true
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Toggle("Hide message text in notifications", isOn: $hideText)
                } footer: { Text("When on, notifications just say \"New message\", so nothing private shows on the lock screen.") }
                Section { Button("Sign out", role: .destructive) { dismiss(); Task { await auth.signOut() } } }
            }
            .navigationTitle("Settings").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() } } }
        }
    }
}
