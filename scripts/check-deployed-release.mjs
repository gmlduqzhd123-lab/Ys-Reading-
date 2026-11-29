import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

const production = "https://reading-blush-zeta.vercel.app";
const commitId = /^[a-f0-9]{40}$/;

export async function checkDeployedRelease(expected, fetcher = fetch) {
  if (!commitId.test(expected ?? "")) throw Error("EXPECTED_COMMIT_INVALID");
  const read = async (path) => {
    const response = await fetcher(production + path, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    return { ok: response.ok, body: await response.json() };
  };
  const identify = (d) => d?.environment === "production" && d.sourceModified === false;
  const commit = (d) => commitId.test(d?.commit ?? "") ? d.commit : null;
  try {
    const current = await read("/api/health");
    if (!current.ok) return { code: "RELEASE_UNAVAILABLE", deployed: null };
    const deployed = commit(current.body);
    if (deployed !== expected || !identify(current.body)) return { code: "RELEASE_PENDING", deployed };

    const deep = await read("/api/health?deep=1");
    if (commit(deep.body) !== expected || !identify(deep.body))
      return { code: "RELEASE_PENDING", deployed: commit(deep.body) };
    const ready = deep.ok && deep.body.configured === true && deep.body.status === "ok" &&
      deep.body.checks?.database === true && deep.body.checks?.authentication === true;
    return { code: ready ? "RELEASE_VERIFIED" : "RELEASE_HEALTH_FAILED", deployed };
  } catch {
    return { code: "RELEASE_UNAVAILABLE", deployed: null };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const expected = process.env.GITHUB_SHA ?? process.argv[2];
  if (!commitId.test(expected ?? "")) {
    console.error("EXPECTED_COMMIT_INVALID");
    process.exitCode = 1;
  } else {
    const deadline = Date.now() + 15 * 60_000;
    let last = "";
    for (;;) {
      const result = await checkDeployedRelease(expected);
      const line = JSON.stringify({ ...result, expected });
      if (line !== last) console.log(line);
      last = line;
      if (result.code === "RELEASE_VERIFIED") break;
      if (Date.now() >= deadline) {
        console.error("PRODUCTION_VERIFICATION_TIMED_OUT");
        process.exitCode = 1;
        break;
      }
      await wait(15_000);
    }
  }
}
