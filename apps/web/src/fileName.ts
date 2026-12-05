// What the page shows of a file name and where it links (G5, QA's upload checklist). The server cleans names too; the page
// does it again so a name built to mislead (control or bidi characters) can't reorder or hide text even if the server misses one.
import { isValidId } from "./contract";

// C0 and C1 controls, bidi embeddings, overrides, isolates and marks, zero-width characters and the BOM.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁠-⁩﻿]/g;

/** The name as shown: hidden characters removed, runs of spaces made one, "file" if nothing is left. */
export function displayFileName(name: string): string {
  const clean = name.replace(/[\t\n\v\f\r]/g, " ").replace(HIDDEN, "").replace(/\s+/g, " ").trim();
  return clean === "" ? "file" : clean;
}

const FILE_URL = /^\/api\/files\/([^/?#%]+)$/;

/** Only an exact `/api/files/<id>` address is linked (no query, fragment, escapes or dot segments); anything else shows as text. */
export function attachmentHref(url: string): string | undefined {
  const m = FILE_URL.exec(url);
  return m && isValidId(m[1]) ? url : undefined;
}
