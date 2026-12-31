const titles = (n: number) => `${n} ${n === 1 ? "title" : "titles"}`;

/** What a sync with Plex did, for the Account sync window. */
export function syncSummary({ imported, removed = 0, exported }: { imported: number; removed?: number; exported: number }): string {
  const did = [
    imported > 0 && `Updated ${titles(imported)} from Plex.`,
    removed > 0 && `Removed ${titles(removed)} no longer watched in Plex.`,
    exported > 0 && `Sent ${titles(exported)} to Plex.`,
  ].filter(Boolean);
  return did.join(" ") || "Everything is up to date.";
}
