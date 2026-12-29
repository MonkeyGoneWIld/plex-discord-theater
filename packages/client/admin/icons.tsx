/** The dashboard's icons: 24-unit outlines, drawn in the colour of the text around them. */
const PATHS: Record<string, string[]> = {
  now: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M10 8.5v7l6-3.5-6-3.5Z"],
  history: ["M3 12a9 9 0 1 0 3-6.7", "M3 4v4h4", "M12 7v5l3 2"],
  visits: ["M13 4h5a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-5", "M3 12h11", "m10.5 8.5 3.5 3.5-3.5 3.5"],
  graphs: ["M4 20V10", "M10 20V4", "M16 20v-7", "M22 20H2"],
  people: ["M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z", "M2.5 20a6.5 6.5 0 0 1 13 0", "M16 4.5a3.5 3.5 0 0 1 0 6.5", "M18 14.5a6 6 0 0 1 3.5 5.5"],
  places: ["M9 4 7 20", "M17 4l-2 16", "M4 9h17", "M3 15h17"],
  requests: ["M4 13h4l1.5 3h5L16 13h4", "M5.5 5h13L21 13v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5l2.5-8Z"],
  caches: ["M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z", "M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6", "M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"],
  logs: ["M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z", "m8 9 3 3-3 3", "M13 15h3"],
  system: ["M4 5h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z", "M4 12h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1Z", "M7 8.5h.5", "M7 15.5h.5"],
  settings: ["M4 7h10", "M18 7h2", "M4 17h2", "M10 17h10", "M16 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z", "M8 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"],
  film: ["M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z", "M7 4v16", "M17 4v16", "M3 9h4", "M3 15h4", "M17 9h4", "M17 15h4"],
  cast: ["M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8", "M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8", "M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16", "M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16", "M12 11.8a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2Z", "M7.5 17a4.6 4.6 0 0 1 9 0"],
  upload: ["M12 16V4", "m7 9 5-5 5 5", "M4 20h16"],
  users: ["M12 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z", "M5 20a7 7 0 0 1 14 0"],
  stream: ["M3 7h18", "M3 12h18", "M3 17h12"],
  split: ["M12 3v18", "M4 8l8-5 8 5", "M4 16l8 5 8-5"],
  pulse: ["M3 12h4l2.5-6 4 12L16 12h5"],
  hourglass: ["M6.5 3.5h11", "M6.5 20.5h11", "M8 3.5v3.2c0 2 4 3.6 4 5.3s-4 3.3-4 5.3v3.2", "M16 3.5v3.2c0 2-4 3.6-4 5.3s4 3.3 4 5.3v3.2"],
  clock: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M12 7v5l3 2"],
  check: ["m5 12.5 4.5 4.5L19 7.5"],
  help: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M9.6 9.6a2.5 2.5 0 0 1 4.9.7c0 1.7-2.5 2.1-2.5 3.6", "M12 16.6v.3"],
  info: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M12 11.2v5", "M12 7.8v.4"],
  chat: ["M12 19.5c4.7 0 8.5-3.3 8.5-7.5S16.7 4.5 12 4.5 3.5 7.8 3.5 12c0 1.7.6 3.2 1.7 4.5L4.4 20l3.8-1.3c1.1.5 2.4.8 3.8.8Z"],
  globe: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M3 12h18", "M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3Z"],
  calendar: ["M5 5.5h14a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1Z", "M4 10h16", "M8.5 3.5v4", "M15.5 3.5v4"],
  alert: ["M12 4 2.5 20h19L12 4Z", "M12 10v4", "M12 17v.5"],
  download: ["M12 4v12", "m7 11 5 5 5-5", "M4 20h16"],
  signout: ["M14 4h5a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-5", "M10 12H3", "m6 8-4 4 4 4"],
  chevron: ["m9 6 6 6-6 6"],
  back: ["M15 6 9 12l6 6"],
  search: ["M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Z", "m20 20-4-4"],
  close: ["M6 6l12 12", "M18 6 6 18"],
  filter: ["M4 6h16", "M7 12h10", "M10 18h4"],
  subtitles: ["M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z", "M7 11h6", "M15 11h2", "M7 15h3", "M12 15h5"],
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const paths = PATHS[name] ?? PATHS.film;
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {paths.map((d, i) => <path key={i} d={d} />)}
    </svg>
  );
}

/**
 * The icon Discord shows beside a channel's name: a speaker for a voice
 * channel, a hash for a text one, a broadcast for a stage, a megaphone for
 * an announcement channel, bubbles for a forum.
 */
const CHANNEL: Record<string, { fill?: string[]; stroke?: string[]; label: string }> = {
  voice: {
    fill: ["M11.38 3.22A1 1 0 0 1 13 4v16a1 1 0 0 1-1.62.78L6.65 17H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h2.65l4.73-3.78Z"],
    stroke: ["M16 8.8a4.6 4.6 0 0 1 0 6.4", "M19 5.8a9 9 0 0 1 0 12.4"],
    label: "Voice channel",
  },
  stage: {
    fill: ["M12 13a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2Z"],
    stroke: ["M7.4 15a6.3 6.3 0 1 1 9.2 0", "M4.5 18a10 10 0 1 1 15 0", "M12 13v8"],
    label: "Stage channel",
  },
  text: { stroke: ["M10 3 8 21", "M16.5 3l-2 18", "M4 8.5h17", "M3 15.5h17"], label: "Text channel" },
  thread: { stroke: ["M10 3 8 21", "M16.5 3l-2 18", "M4 8.5h17", "M3 15.5h17"], label: "Thread" },
  announcement: {
    fill: ["M18 4.2a1 1 0 0 1 1.5.86v13.88a1 1 0 0 1-1.5.86L12 16H9.5L10.6 20.4a1 1 0 0 1-.97 1.24H8.1a1 1 0 0 1-.96-.73L5.8 16H5a3 3 0 0 1-3-3v-2a3 3 0 0 1 3-3h7l6-3.8Z"],
    label: "Announcement channel",
  },
  forum: {
    stroke: ["M4 4h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H9l-4 3v-3H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z", "M19 8h1a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-1v3l-4-3h-4"],
    label: "Forum channel",
  },
};

export function ChannelIcon({ kind, size = 14 }: { kind: string; size?: number }) {
  const c = CHANNEL[kind];
  if (!c) return null;
  return (
    <svg className="icon channel-icon" width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={c.label} focusable="false">
      <title>{c.label}</title>
      {(c.fill ?? []).map((d, i) => <path key={`f${i}`} d={d} fill="currentColor" />)}
      {(c.stroke ?? []).map((d, i) => (
        <path key={`s${i}`} d={d} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </svg>
  );
}

/** The dashboard's mark: a play button on the app's amber, plain enough to read in a browser tab. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="8" fill="#e5a00d" />
      <path d="M10 8.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72l-12.5-7.5A1 1 0 0 0 10 8.5Z" fill="#14161b" />
    </svg>
  );
}
