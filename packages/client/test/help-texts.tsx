// Manual fixture: npm run dev -w packages/client, then open
// /test/help-texts.html?show=people|viewer|asked|wait|plex|plex-linked|subtitles
// for the panels whose descriptions are behind a "?" (components/Help) — no
// Discord, no server. Not part of the production entry.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { PeoplePanel } from "../src/components/PeoplePanel";
import { PlexAccountButton } from "../src/components/PlexAccountButton";
import { SubtitleSettings } from "../src/components/SubtitleOffset";
import { ZoomPanel } from "../src/components/ZoomPanel";
import type { HostRequestView } from "../src/lib/hostRequest";

const show = new URLSearchParams(location.search).get("show") ?? "subtitles";
window.fetch = async (input) => {
  if (String(input).includes("plex")) {
    return Response.json(show === "plex-linked"
      ? { linked: true, account: { username: "viewer", email: null }, lastSyncAt: Date.now() - 60_000, lastSyncError: null }
      : { linked: false, lastSyncAt: null, lastSyncError: null });
  }
  return Response.json({});
};
const people = [
  { userId: "1", username: "host", isHost: true, isCoHost: false },
  { userId: "2", username: "viewer", isHost: false, isCoHost: false },
  { userId: "3", username: "another viewer", isHost: false, isCoHost: true },
];
const view = (o: Partial<HostRequestView>): HostRequestView =>
  ({ on: true, now: Date.now(), active: null, blocked: null, reclaimUntil: null, offset: 0, ...o });
const request = show === "asked" ? view({ active: { requesterId: "2", requesterName: "viewer", endsAt: Date.now() + 240_000 }, blocked: { why: "host" } as never })
  : show === "wait" ? view({ blocked: { why: "you-declined", until: Date.now() + 7_200_000 } as never }) : view({});

function Fixture() {
  const [offset, setOffset] = useState(0);
  const [zoom, setZoom] = useState(100);
  if (show.startsWith("plex")) return <PlexAccountButton onHistoryChanged={() => {}} onOpenExternalLink={() => false} />;
  if (show === "subtitles") {
    return (
      <div style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "flex-start", padding: 24 }}>
        <SubtitleSettings offsetMs={offset} onChange={setOffset} onClose={() => {}} />
        <SubtitleSettings offsetMs={offset} onChange={setOffset} onClose={() => {}} timingOnly="picture" />
        <ZoomPanel zoom={zoom} onChangeZoom={setZoom} onClose={() => {}} />
      </div>
    );
  }
  const host = show === "people" || show === "asked";
  return (
    <PeoplePanel participants={people as never} selfUserId={host ? "1" : "2"} isHost={host}
      onPromoteHost={() => {}} onSetCoHost={() => {}} onClose={() => {}} onInvite={async () => "unavailable" as never}
      sharePresenceDetails onSharePresenceDetails={() => {}}
      hostRequest={request} onRequestHost={() => {}} onAnswerHostRequest={() => {}} onReclaimHost={() => {}} />
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
if (show.startsWith("plex")) setTimeout(() => document.querySelector<HTMLButtonElement>("#root button")?.click(), 300);
