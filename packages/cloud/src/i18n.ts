/**
 * D140: the cloud's own pages (/signin, email sign-in, /auth/email/action, the confirm, approve and /link pages) in
 * Simplified Chinese when the browser asks for it, English otherwise. Only the pages' fixed text is translated; anything
 * a request or the registry supplies goes in through `{name}` slots, already escaped by the caller.
 */
export type Lang = "en" | "zh-CN";

/**
 * The page language for an Accept-Language header: the first language in the browser's order (by q, then position) that
 * this server has. Every zh tag gets zh-CN, as in the web app (docs/design/d140-i18n.md): Simplified Chinese is the only
 * Chinese there is, and a zh-TW browser reads it better than English. en* and * get English; nothing usable gets English too.
 */
export function langOf(header: string | string[] | undefined): Lang {
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (typeof raw !== "string" || !raw) return "en";
  const tags = raw.slice(0, 512).split(",").slice(0, 32).map((part, i) => {
    const [tag = "", ...params] = part.trim().split(";");
    let q = 1;
    for (const p of params) {
      if (!/^\s*q\s*=/i.test(p)) continue;
      // A malformed q value drops the tag rather than counting as q=1.
      const m = /^\s*q\s*=\s*([01](?:\.\d{0,3})?)\s*$/i.exec(p);
      q = m ? Number(m[1]) : 0;
    }
    return { tag: tag.trim().toLowerCase(), q, i };
  }).filter((t) => t.tag && t.q > 0 && t.q <= 1).sort((a, b) => b.q - a.q || a.i - b.i);
  for (const { tag } of tags) {
    if (tag === "zh" || tag.startsWith("zh-")) return "zh-CN";
    if (tag === "*" || tag === "en" || tag.startsWith("en-")) return "en";
  }
  return "en";
}

/** English text (the key, which may hold fixed HTML) to its Simplified Chinese. A key missing here shows in English. */
export const ZH: Readonly<Record<string, string>> = {
  // Titles and buttons
  "Orcie": "Orcie",
  "Sign in": "登录",
  "Sign in to this Orcie?": "登录这个 Orcie？",
  "Sign in with email": "用邮箱登录",
  "Email sign-in isn't available for this request. Use Continue with Google.": "此请求不支持邮箱登录。请使用「使用 Google 继续」。",
  "Continue with Google": "使用 Google 继续",
  "or": "或",
  "Code": "代码",
  "Connect your Orcie": "连接你的 Orcie",
  "Approve this Orcie?": "批准这个 Orcie？",
  "Approve this address?": "批准这个地址？",
  "Approved": "已批准",
  "Denied": "已拒绝",
  "Cancelled": "已取消",
  "Verify your email address": "验证你的邮箱地址",
  "Choose a new password": "设置新密码",
  "Cancel": "取消",
  "Continue": "继续",
  "Approve": "批准",
  "Deny": "拒绝",
  "Create account": "创建账户",
  "Forgot password": "忘记密码",
  "Verify my address": "验证我的地址",
  "Save": "保存",
  "Email": "邮箱",
  "Password": "密码",
  "New password": "新密码",
  // Sign-in
  "Sign in to {where} as {email}?": "以 {email} 的身份登录 {where}？",
  "It will see your email and name.": "它会看到你的邮箱和名字。",
  "Your password is passed on to Google (Identity Platform), which keeps it. Orcie never stores it.": "你的密码会交给 Google（Identity Platform）保管。Orcie 从不保存它。",
  "This sign-in link is not valid.": "这个登录链接无效。",
  "This sign-in has expired or was opened in another browser. Start again from your Orcie.": "这次登录已过期，或是在另一个浏览器中打开的。请在你的 Orcie 上重新开始。",
  "This sign-in has expired or was opened in another browser. Start again.": "这次登录已过期，或是在另一个浏览器中打开的。请重新开始。",
  "This sign-in has expired. Start again from your Orcie.": "这次登录已过期。请在你的 Orcie 上重新开始。",
  "Google sign-in was cancelled.": "Google 登录已取消。",
  "Google sign-in did not succeed. Start again.": "Google 登录没有成功。请重新开始。",
  "You were not signed in. You can close this page.": "你没有登录。可以关闭这个页面了。",
  // Email links
  "This link is not valid.": "这个链接无效。",
  "This link has expired or was already used.": "这个链接已过期或已被使用。",
  "Too many tries. Wait a few minutes, then try again.": "尝试次数过多。请等几分钟再试。",
  "Use a password of at least 6 characters. Open the link in the email again to retry.": "密码至少需要 6 个字符。请重新打开邮件中的链接再试。",
  "Your email address is verified. Go back to your Orcie and sign in again.": "你的邮箱地址已验证。请回到你的 Orcie 重新登录。",
  "Your password is changed. Go back to your Orcie and sign in.": "你的密码已更改。请回到你的 Orcie 登录。",
  // Registering an Orcie, and its address
  "This Orcie will be owned by {email}.": "这个 Orcie 将归 {email} 所有。",
  "An Orcie instance asks to be registered to your account{name}.": "一个 Orcie 实例请求注册到你的账户{name}。",
  " with the address {url}": "，地址为 {url}",
  "Its key begins with {fp}; check that your Orcie shows the same.": "它的密钥以 {fp} 开头；请确认你的 Orcie 上显示的相同。",
  "<b>Only continue if you just ran <code>orcie setup</code> yourself.</b> If you didn't, press Cancel.": "<b>只有在你刚刚亲自运行了 <code>orcie setup</code> 时才继续。</b>否则请按“取消”。",
  "<b>Only continue if you just started Connect on your own Orcie.</b> If you didn't, press Cancel.": "<b>只有在你刚刚在自己的 Orcie 上开始连接时才继续。</b>否则请按“取消”。",
  "Your Orcie {id} (key {key}) asks for the address": "你的 Orcie {id}（密钥 {key}）请求这个地址",
  "Anyone can reach its sign-in page there.": "任何人都能在那里打开它的登录页。",
  "The address {url} is approved. Your Orcie picks it up in a moment.": "地址 {url} 已批准。你的 Orcie 稍后就会用上它。",
  "Your Orcie is connected. You can close this page and go back to it.": "你的 Orcie 已连接。可以关闭这个页面，回到你的 Orcie。",
  "Your Orcie is registered. You can close this page and go back to it.": "你的 Orcie 已注册。可以关闭这个页面，回到你的 Orcie。",
  "The Orcie was not registered.": "这个 Orcie 没有注册。",
  "The address was not given.": "这个地址没有分配出去。",
  "This request has expired or was already answered.": "这个请求已过期或已处理。",
  "This request has expired or was already answered. Start again from your Orcie.": "这个请求已过期或已处理。请在你的 Orcie 上重新开始。",
  "This approval has expired. Start again from your Orcie.": "这次批准已过期。请在你的 Orcie 上重新开始。",
  "There is no such request.": "没有这个请求。",
  "This Orcie isn't registered to the account you signed in with.": "这个 Orcie 没有注册在你登录的账户下。",
  "This Orcie's key is already registered to another account.": "这个 Orcie 的密钥已注册在另一个账户下。",
  "This Orcie is no longer registered.": "这个 Orcie 已不再注册。",
  "Another Orcie has this address now.": "另一个 Orcie 已在使用这个地址。",
  "Another Orcie has this address now. Start again on your Orcie with another name.": "另一个 Orcie 已在使用这个地址。请在你的 Orcie 上换个名字重新开始。",
  "This address is held for its previous owner for 30 days.": "这个地址为原主人保留 30 天。",
  // /link
  "Enter the code your terminal shows.": "输入你的终端上显示的代码。",
  "This page has expired. Enter the code again.": "这个页面已过期。请重新输入代码。",
  "That code didn't work. Check it and try again; it is valid 10 minutes after your terminal shows it.": "这个代码无效。请检查后再试；代码在终端显示后 10 分钟内有效。",
  "Too many attempts right now, try again in {n} minute.": "现在尝试次数过多，请 {n} 分钟后再试。",
  "Too many attempts right now, try again in {n} minutes.": "现在尝试次数过多，请 {n} 分钟后再试。",
  "Too many wrong codes from here. Wait 10 minutes and try again.": "这里输错的代码过多。请等 10 分钟后再试。",
  "Refused.": "请求被拒绝。",
  // /account (#387)
  "Your Orcies": "你的 Orcie",
  "Sign out": "退出登录",
};

/** `en` in `lang`, with each `{name}` slot filled from `vars` (which the caller has already made safe for HTML). */
export function tr(lang: Lang, en: string, vars: Record<string, string> = {}): string {
  const text = lang === "zh-CN" ? ZH[en] ?? en : en;
  return text.replace(/\{(\w+)\}/g, (all, k: string) => Object.prototype.hasOwnProperty.call(vars, k) ? vars[k]! : all);
}

/** The email page script's messages, keyed by what POST /auth/email answers; `failed` is for anything else. */
export const EMAIL_MESSAGES: Readonly<Record<Lang, Readonly<Record<string, string>>>> = {
  en: {
    verify_sent: "Check your email for the link that verifies your address, then sign in.",
    unverified: "Your address isn't verified yet. We've sent you a new link: open it, then sign in again.",
    reset_sent: "If that address has an account, an email is on its way.",
    create_failed: "That account couldn't be created. Check the address, or use a longer password. If you already have an account, sign in or reset your password.",
    refused: "Email or password is wrong.",
    slow_down: "Too many tries. Wait a few minutes, then try again.",
    invalid: "Check the address, and use a password of at least 6 characters.",
    failed: "That didn't work. Start again from your Orcie.",
  },
  "zh-CN": {
    verify_sent: "请查收邮件，打开验证你地址的链接，然后登录。",
    unverified: "你的地址还没有验证。我们已给你发了新的链接：打开它，然后重新登录。",
    reset_sent: "如果这个地址有账户，邮件已经发出。",
    create_failed: "无法创建这个账户。请检查地址，或使用更长的密码。如果你已有账户，请登录或重设密码。",
    refused: "邮箱或密码错误。",
    slow_down: "尝试次数过多。请等几分钟再试。",
    invalid: "请检查地址，并使用至少 6 个字符的密码。",
    failed: "没有成功。请在你的 Orcie 上重新开始。",
  },
};

/** #387: the account page script's messages (the page's own lang attribute picks one). `{name}`, `{n}` are filled in the browser with textContent only. */
export const ACCOUNT_MESSAGES: Readonly<Record<Lang, Readonly<Record<string, string>>>> = {
  en: {
    loading: "Loading your Orcies…",
    empty: "No Orcie is linked to this account yet.",
    signed_in: "Signed in as {email}",
    no_name: "No public address",
    connected: "Connected",
    offline: "Not connected",
    last_seen: "Last seen {when}",
    never_seen: "Never seen",
    version: "Version {v}",
    linked: "Linked {when}",
    release: "Release address",
    unlink: "Unlink",
    release_for: "Release the address of {label}",
    unlink_for: "Unlink {label}",
    release_ask: "Release {name}? This Orcie stops answering at that address. The address stays held for you for 30 days.",
    unlink_ask: "Unlink this Orcie from your account? It loses its public address and can only link again from the Orcie itself.",
    cancel: "Cancel",
    working: "Working…",
    released: "Released {name}.",
    unlinked: "Unlinked.",
    already: "That address was already released.",
    gone: "That Orcie is no longer on this account.",
    failed: "That didn't work. Reload the page and try again.",
    unnamed: "Orcie {n}",
    signout_failed: "Signing out didn't work. Reload the page and try again.",
    member: "Member",
    open: "Open",
    open_for: "Open {label}",
  },
  "zh-CN": {
    loading: "正在加载你的 Orcie…",
    empty: "这个账户下还没有关联任何 Orcie。",
    signed_in: "已登录：{email}",
    no_name: "没有公开地址",
    connected: "已连接",
    offline: "未连接",
    last_seen: "最近一次在线：{when}",
    never_seen: "从未在线",
    version: "版本 {v}",
    linked: "关联于 {when}",
    release: "释放地址",
    unlink: "取消关联",
    release_for: "释放 {label} 的地址",
    unlink_for: "取消关联 {label}",
    release_ask: "释放 {name}？这个 Orcie 将不再通过该地址应答。该地址会为你保留 30 天。",
    unlink_ask: "从你的账户中取消关联这个 Orcie？它会失去公开地址，之后只能在这个 Orcie 上重新关联。",
    cancel: "取消",
    working: "正在处理…",
    released: "已释放 {name}。",
    unlinked: "已取消关联。",
    already: "这个地址已经释放。",
    gone: "这个 Orcie 已不在此账户下。",
    failed: "没有成功。请刷新页面后重试。",
    unnamed: "Orcie {n}",
    signout_failed: "退出没有成功。请刷新页面后重试。",
    member: "成员",
    open: "打开",
    open_for: "打开 {label}",
  },
};
