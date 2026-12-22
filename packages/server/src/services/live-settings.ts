/**
 * Settings changed while the server runs.
 *
 * Every setting is read from process.env, where the settings store
 * (settings-store.ts) puts what is saved in the dashboard. Most are read as
 * they are needed, so a change is in force from the next read. The rest are
 * worked out once and kept (a list as a Set, a size in bytes) or have
 * something running on them (the cache warmer's timer): those say here what
 * to do again when a setting of theirs changes.
 *
 * Nothing here reads a file or knows the store, so a module can be tested
 * with nothing but environment variables, as they always were.
 */
interface Listener {
  names: ReadonlySet<string>;
  fn: () => void;
}
const listeners: Listener[] = [];

/** Run `fn` whenever one of `names` changes. */
export function onSettings(names: readonly string[], fn: () => void): void {
  listeners.push({ names: new Set(names), fn });
}

/** Run `fn` now, and again whenever one of `names` changes. */
export function liveSettings(names: readonly string[], fn: () => void): void {
  fn();
  onSettings(names, fn);
}

/** `names` have changed in process.env: tell whoever goes by them, each once. */
export function settingsChanged(names: Iterable<string>): void {
  const changed = new Set(names);
  if (!changed.size) return;
  for (const l of listeners) {
    if (![...l.names].some((n) => changed.has(n))) continue;
    try {
      l.fn();
    } catch (err) {
      console.error("[Settings] a change couldn't be applied:", [...l.names].filter((n) => changed.has(n)).join(", "), err);
    }
  }
}
