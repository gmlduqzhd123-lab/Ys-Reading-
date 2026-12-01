import fs from "node:fs";
import { backupCheck } from "./lib/backup-check.mjs";

async function read(name) {
  try {
    const response = await fetch("https://reading-blush-zeta.vercel.app/api/" + name, {
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    });
    if (response.ok)
      return { ok: true, status: response.status, data: await response.json() };
  } catch {
    // A failing probe must leave the other target's evidence intact.
  }
  return null;
}

const [pc, server] = await Promise.all([
  read("backup-health"),
  read("cloud-backup-health"),
]);
const result = backupCheck(pc, server);
fs.writeFileSync("backup-result.json", JSON.stringify(result));
console.log(JSON.stringify(result));
// A silent PC needs attention; a still-verified backup is not a failed backup.
process.exitCode = result.healthy || result.warning ? 0 : 1;
