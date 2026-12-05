import SwiftUI

enum Palette {
    static let background = Color("Background")
    static let surface = Color("Surface")
    static let textPrimary = Color("TextPrimary")
    static let textSecondary = Color("TextSecondary")
    static let accent = Color("AccentColor")
    static let onAccent = Color("OnAccent")
    static let ownerBubble = Color("OwnerBubble")
    static let agentBubble = Color("AgentBubble")
    static let separator = Color("Separator")
    static let codeBackground = Color("CodeBackground")

    static func avatar(_ name: String, dark: Bool) -> Color {
        var h: UInt32 = 5381
        for u in name.unicodeScalars { h = (h &* 33) &+ u.value }
        return Color(hue: Double(h % 360) / 360, saturation: dark ? 0.45 : 0.30, brightness: dark ? 0.30 : 0.92)
    }
}
