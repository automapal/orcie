// Owner's report (HR's DM, "weird"): a long note from the agent menu ("HR now has 1 CPU, 2 GB. It moves to …") was squeezed
// into the header's right side. Inside a header the menu hands its note up through this context instead, and the header shows
// it as a slim banner under itself. Elsewhere (org chart cards) there is no provider and the menu shows it inline as before.
// Author: automapal-orcie-frontend.
import { createContext } from "react";

export interface HeaderNote { readonly text: string; readonly error: boolean }
export const HeaderNoteContext = createContext<((note: HeaderNote | undefined) => void) | undefined>(undefined);
