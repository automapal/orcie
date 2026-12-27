import { useId, type RefObject } from "react";
import { useT } from "./i18n";

export type PluginFormat = "mcp" | "openapi";
/** What Settings → Plugins passes to the form it shows for "Add a plugin by address". `focus`: the owner just switched the format,
 * so the form puts focus back on the checked choice when it opens instead of on its first field. */
export type PluginFormatProps = { value: PluginFormat; onChange: (to: PluginFormat) => void; focus?: boolean | undefined };

/**
 * #1464 [automapal-orcie-fe-3]: "Add a plugin by address" takes the address in one of two formats, MCP or OpenAPI. This is that
 * choice, a radio group with a legend, shown first in either form. MCP and OpenAPI are named only here: everywhere else the
 * page says "plugin". Each choice is described by a one-line hint, so a screen reader says what the format is.
 */
export function PluginFormatChoice({ value, onChange, inputRef }: PluginFormatProps & { inputRef: RefObject<HTMLInputElement | null> }) {
  const tr = useT();
  const id = useId();
  const choice = (f: PluginFormat) => (
    // The hint sits outside the label, so it describes the choice instead of being read again as part of its name.
    <div>
      <label className="check">
        <input type="radio" name={`${id}-format`} value={f} data-testid={`plugin-format-${f}`} checked={value === f}
          ref={value === f ? inputRef : undefined} aria-describedby={`${id}-${f}-hint`} onChange={() => onChange(f)} />
        {tr(f === "mcp" ? "connectors.add.mcp" : "connectors.add.openapi")}
      </label>
      <span className="field-hint" id={`${id}-${f}-hint`}>{tr(f === "mcp" ? "connectors.add.mcpHint" : "connectors.add.openapiHint")}</span>
    </div>
  );
  return (
    <fieldset className="vault-field plugin-format" data-testid="plugin-format">
      <legend>{tr("connectors.add.format")}</legend>
      {choice("mcp")}
      {choice("openapi")}
    </fieldset>
  );
}
