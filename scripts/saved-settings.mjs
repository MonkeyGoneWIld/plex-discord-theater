/**
 * The settings as the running server has them. They are saved in the data
 * folder and changed in the dashboard, so the container's own environment,
 * which is all `docker exec` gives a script, has none of them or old ones.
 * Imported first; a script's own --options still come before these.
 */
import fs from "node:fs";
import path from "node:path";

const dir = process.env.THUMB_CACHE_DIR || "/data";
try {
  const { values } = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8"));
  for (const [name, value] of Object.entries(values ?? {})) {
    if (/^[A-Z][A-Z0-9_]*$/.test(name) && typeof value === "string") process.env[name] = value;
  }
} catch (err) {
  // None yet, or run from outside the container: the environment is what there is.
  if (err.code !== "ENOENT") console.warn(`The saved settings couldn't be read (${err.code ?? err.message}); using the container's own.`);
}
