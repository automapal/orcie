// D140: the language picker (the sign-in page, Settings → Account). Each language is named in itself. Author: automapal-frontend-dev.
import { LOCALES, isLocale, setLocale, useLocale, useT } from "./index";

export function LanguagePicker({ onChange, testId = "language-picker" }: { onChange?: (l: (typeof LOCALES)[number]) => void; testId?: string }) {
  const locale = useLocale();
  const tr = useT();
  return (
    <label className="language-picker">
      <span className="language-picker-label">{tr("lang.label")}</span>
      <select data-testid={testId} value={locale} onChange={(e) => { const v = e.target.value; if (isLocale(v)) { setLocale(v); onChange?.(v); } }}>
        {LOCALES.map((l) => <option key={l} value={l} lang={l}>{tr(`lang.${l}`)}</option>)}
      </select>
    </label>
  );
}
