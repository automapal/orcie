// D140: the language picker (the sign-in page, Settings → Account). Each language is named in itself. Author: automapal-frontend-dev.
import { Fragment } from "react";
import { LOCALES, isLocale, setLocale, useLocale, useT, type Locale } from "./index";

/**
 * #337 [automapal-orcie-fe-2]: the word "Language" in each language, marked with its own lang. The picker is named in every
 * language (the current one first), so someone who can't read the page's language still finds it, and a screen reader says
 * each word in its own voice. Not from the word files: each word is in its own language whatever the page is in.
 */
const NATIVE: Record<Locale, string> = { en: "Language", "zh-CN": "语言" };

export function LanguagePicker({ onChange, testId = "language-picker" }: { onChange?: (l: (typeof LOCALES)[number]) => void; testId?: string }) {
  const locale = useLocale();
  const tr = useT();
  const others = LOCALES.filter((l) => l !== locale);
  return (
    <label className="language-picker">
      <span className="language-picker-label" data-testid={`${testId}-label`}>
        {tr("lang.label")}
        {others.map((l) => <Fragment key={l}>{" · "}<span lang={l}>{NATIVE[l]}</span></Fragment>)}
      </span>
      <select data-testid={testId} name="language" value={locale} onChange={(e) => { const v = e.target.value; if (isLocale(v)) { setLocale(v); onChange?.(v); } }}>
        {LOCALES.map((l) => <option key={l} value={l} lang={l}>{tr(`lang.${l}`)}</option>)}
      </select>
    </label>
  );
}
