import { ApiError } from "./api";

// The server's reasons are not a stable API, so the client shows its own text by status.
export function createErrorText(e: unknown, what: "agent" | "room"): string {
  if (e instanceof ApiError) {
    if (e.status === 400) return what === "agent" ? "The server did not accept that name, provider, CPU or memory. The CPU and memory may be more than this machine can give." : "The server did not accept that title.";
    if (e.status === 404) return "One of the chosen agents was not found.";
    if (e.status === 403 || e.status === 401) return "You are not allowed to do that.";
  }
  return `Could not create the ${what}. Try again.`;
}
