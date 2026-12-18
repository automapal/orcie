# No default to Claude: the Hire form and the Resources dialog

[automapal-orcie-frontend] The real HireForm and ResourcesDialog in the app grid, with providers in the server's order: Claude first but not
signed in, then DeepSeek and OpenAI, both signed in. Each in en and zh-CN, light and dark, at 1280 and 390 px.

- `hire-*`: OpenAI, the first signed-in provider in the contract's order (claude, openai, openrouter, deepseek, gemini), is preselected along with its recommended model. DeepSeek comes next. Claude comes last, greyed, with "Sign in
  first", which opens Settings → AI providers.
- `resources-*`: the agent stays on its own provider (DeepSeek, now). The signed-in ones follow, and Claude is last as "(sign in first)",
  with a line that links to Settings → AI providers.

The fonts are Linux ones (DejaVu, Noto CJK).
