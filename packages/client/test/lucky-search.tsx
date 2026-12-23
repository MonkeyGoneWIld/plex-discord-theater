// Manual/DOM fixture: npm run dev -w packages/client, then open
// /test/lucky-search.html. The "I'm Feeling Lucky" button beside the search:
// there while the empty field is in use and the owner has it on, for the host
// only; a press starts what the server gives, where it says, on the viewer's
// tracks; typing instead calls it off; a failure is said and can be dismissed.
// Verdicts are written above it. With ?look it only shows the page.
// Not part of the production entry.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

const json = (body: unknown, ms = 0, status = 200) => new Promise<Response>((resolve) => setTimeout(() =>
  resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })), ms));
let on = true;
let answer: () => Promise<Response> = () => json({ item: { ratingKey: "2112", title: "Episode 2", type: "episode", thumb: null }, positionMs: 700_000 }, 300);
const asked: string[] = [];
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const p = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
  if (p === "/api/lucky") {
    asked.push(init?.method ?? "GET");
    return init?.method === "POST" ? answer() : json({ on });
  }
  if (p === "/api/plex/sections") return json({ sections: [{ id: "1", title: "Movies", type: "movie" }, { id: "2", title: "TV Shows", type: "show" }] });
  if (p.startsWith("/api/plex/meta/")) {
    return json({ ratingKey: "2112", title: "Episode 2", type: "episode", partId: 5, audioTracks: [{ id: 11, language: "English", selected: true }], subtitleTracks: [], versions: [] }, 100);
  }
  if (p === "/api/plex/home") return json({ hubs: [] });
  if (p === "/api/plex/search") return json({ items: [], people: [] });
  if (p === "/api/history/settings") return json({ saveMode: "all" });
  if (p.startsWith("/api/history")) return json({ items: [], total: 0 });
  if (p === "/api/plex-account/status") return json({ linked: false });
  return json({ ok: true });
}) as typeof fetch;

const { Library } = await import("../src/components/Library");
const played: unknown[][] = [];
let show: (what: { host?: boolean; visible?: boolean }) => void = () => {};
function Harness() {
  const [what, setWhat] = useState({ host: true, visible: true });
  const [section, setSection] = useState("home");
  useEffect(() => { show = (w) => setWhat((had) => ({ ...had, ...w })); }, []);
  return <Library isHost={what.host} visible={what.visible} onSelect={() => {}} onPlay={(...a) => played.push([a[0].ratingKey, ...a.slice(1)])}
    activeSection={section} onActiveSectionChange={setSection} />;
}
createRoot(document.getElementById("root")!).render(<Harness />);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const input = () => document.querySelector<HTMLInputElement>("#root input")!;
const button = () => [...document.querySelectorAll<HTMLButtonElement>("#root button")].find((b) => /Lucky|Choosing/.test(b.textContent ?? ""));
const type = (text: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
  input().dispatchEvent(new Event("input", { bubbles: true }));
};
// Told directly: a page in the background is never given the focus.
const focus = (to: "in" | "out") => input().dispatchEvent(new FocusEvent(to === "in" ? "focusin" : "focusout", { bubbles: true }));
const said: string[] = [];
const check = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  said.push(ok ? `PASS ${name}` : `FAIL ${name}: got ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
};
async function run() {
  await wait(400);
  check("not there until the field is gone to", !!button(), false);
  focus("in"); await wait(60);
  check("there in the empty field", button()?.textContent, "I'm Feeling Lucky");
  type("du"); await wait(60);
  check("gone once something is typed", !!button(), false);
  type(""); await wait(60);
  check("back when it is emptied", !!button(), true);
  button()!.click(); await wait(60);
  focus("out"); await wait(60);
  check("says it is choosing, with the field left", button()?.textContent, "Choosing a title…");
  button()!.click();
  await wait(700);
  check("started once: the episode, where they are in it, on their tracks", played, [["2112", false, 700, null, 11, 0]]);
  check("and gone again", !!button(), false);
  focus("in"); await wait(60);
  button()!.click(); await wait(60);
  type("dune"); await wait(700);
  check("something typed instead: nothing starts", played.length, 1);
  type(""); await wait(60);
  button()!.click(); await wait(60);
  show({ visible: false }); await wait(700);
  check("another page opened instead: nothing starts", played.length, 1);
  show({ visible: true }); await wait(60);
  answer = () => json({ code: "lucky-nothing", error: "No title is available to play. Please try again later." }, 50, 404);
  button()!.click(); await wait(300);
  const alert = () => document.querySelector("#root [role=alert]");
  check("nothing to play: said", alert()?.querySelector("span")?.textContent, "No title is available to play. Please try again later.");
  alert()?.querySelector("button")?.click(); await wait(60);
  check("  until it is dismissed", !!alert(), false);
  show({ host: false }); await wait(60);
  check("a viewer has no such button", !!button(), false);
  show({ host: true }); await wait(60);
  answer = () => json({ code: "lucky-off", error: "This feature has been turned off." }, 50, 404);
  button()!.click(); await wait(300);
  on = false;
  check("turned off meanwhile: said, and the button gone", [alert()?.querySelector("span")?.textContent, !!button()], ["This feature has been turned off.", false]);
  focus("out"); await wait(60);
  on = true;
  // Asked again no sooner than 15 seconds after the last time.
  const real = Date.now;
  Date.now = () => real() + 20_000;
  focus("in"); await wait(200);
  Date.now = real;
  check("turned on again with the page open: there when the field is next gone to", !!button(), true);
  const count = played.length;
  button()!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })); await wait(700);
  check("the second click of a double click in the field is no press", played.length, count);
  document.getElementById("verdict")!.textContent = `${said.filter((s) => s.startsWith("PASS")).length} of ${said.length} passed\n${said.join("\n")}`;
}
if (new URLSearchParams(location.search).has("look")) document.getElementById("verdict")!.remove();
else void run();
