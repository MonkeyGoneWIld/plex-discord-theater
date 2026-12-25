/**
 * This load of the page, as the server knows it: it puts an id in the page as
 * it sends it (services/visits.ts there), which signing in and joining carry
 * back, so the dashboard shows the whole of it as one visit. Without the
 * dashboard there is none, and nothing here does anything.
 */
const id = typeof document === "undefined" ? "" : document.querySelector<HTMLMetaElement>('meta[name="theater-visit"]')?.content ?? "";

/** To go in the address of a request that is part of coming in. */
export function visitQuery(): Record<string, string> {
  return id ? { visit: id } : {};
}

/**
 * Something that kept this person out and that the server can't know of:
 * Discord refusing the sign-in, or the page not being in Discord. In the words
 * they are shown.
 */
export function reportVisitProblem(message: string): void {
  if (!id) return;
  void fetch("/api/visit", {
    method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ visit: id, message: message.slice(0, 300) }),
  }).catch(() => { /* the visit is shown without it */ });
}
