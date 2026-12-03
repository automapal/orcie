import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { parseLocation } from "./routes";

// App shell is added in the next step; this entry only proves the static build and CSP-safe bootstrap.
const root = document.getElementById("root")!;
createRoot(root).render(<StrictMode><p>{parseLocation(window.location.pathname).kind}</p></StrictMode>);
