// D140: the components already on t(). The guard (test/d140-i18n.test.tsx) fails on any hard-coded UI words in them: JSX text
// with a letter, or a literal aria-label, title, placeholder, alt or label. Add a component here once it is converted.
export const CONVERTED: Readonly<Record<string, readonly string[]>> = {
  "src/SettingsPage.tsx": ["SettingsPage"],
  "src/SignedOut.tsx": ["SignedOut"],
  "src/i18n/LanguagePicker.tsx": ["LanguagePicker"],
  "src/Password.tsx": ["PasswordSignIn"],
  "src/DeepSeekKey.tsx": ["DeepSeekKey"],
  "src/GetStarted.tsx": ["GetStarted"],
  "src/MessageBox.tsx": ["MessageBox"],
  "src/TypingIndicator.tsx": ["TypingIndicator"],
  "src/MessagePane.tsx": ["MessagePane", "PendingItem"],
  "src/MessageItem.tsx": ["MessageItem", "DeliveryState"],
  "src/ChatHeader.tsx": ["ChatHeader", "PurposeLine", "ManagerAdd"],
  "src/AgentMenu.tsx": ["AgentMenu", "LayoffDialog"],
  "src/Sidebar.tsx": ["Sidebar", "Row", "Section", "NavRow", "AccountMenu"],
  "src/PauseControls.tsx": ["PauseBanner", "PauseButton"],
  "src/Doctor.tsx": ["CheckRow", "DoctorHomeBanner", "DoctorSection"],
  "src/PeoplePage.tsx": ["ResetLink", "EditAccess", "PeoplePage"],
  "src/Invites.tsx": ["Invites", "EditInvite"],
  "src/InviteLinks.tsx": ["InviteLinks"],
  "src/PasswordsPage.tsx": ["PasswordsPage", "FitName", "VaultForm", "GrantToggles", "CodeHostForm", "CodeHostShareForm"],
};
