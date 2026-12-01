import { expect, it, vi } from "vitest";
import { checkDeployedRelease, readReleaseChecks, releaseStage } from "../scripts/check-deployed-release.mjs";

const expected = "a".repeat(40);
const previous = "b".repeat(40);
const release = { commit: expected, environment: "production", sourceModified: false };
const healthy = { ...release, configured: true, status: "ok", checks: { database: true, authentication: true } };

it("waits on a previous deployment without spending a deep health request", async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ ...release, commit: previous }));
  expect(await checkDeployedRelease(expected, fetcher)).toEqual({ code: "RELEASE_PENDING", deployed: previous });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("requires the exact production commit and successful database and Auth probes in the same response", async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json(release))
    .mockResolvedValueOnce(Response.json({ ...healthy, commit: previous }))
    .mockResolvedValueOnce(Response.json(release))
    .mockResolvedValueOnce(Response.json({ ...healthy, checks: { database: true, authentication: false } }))
    .mockResolvedValueOnce(Response.json(release))
    .mockResolvedValueOnce(Response.json(healthy));
  expect((await checkDeployedRelease(expected, fetcher)).code).toBe("RELEASE_PENDING");
  expect((await checkDeployedRelease(expected, fetcher)).code).toBe("RELEASE_HEALTH_FAILED");
  expect(await checkDeployedRelease(expected, fetcher)).toEqual({ code: "RELEASE_VERIFIED", deployed: expected });
});

const pending = { code: "RELEASE_PENDING", deployed: previous };
const checkPath = "https://github.com/gmlduqzhd123-lab/Ys-Reading-/actions/runs/123/job/456";
const deploymentPath = "https://vercel.com/gmlduqzhd123-labs-projects/reading/3R5x9LEYorTPn9NagmxszY2hsXXe";
const runs = (name: string, conclusion: string, overrides = {}) => ({
  name, conclusion, status: "completed", head_sha: expected, id: 4,
  app: { slug: "github-actions" }, details_url: checkPath, ...overrides,
});

it("reports waiting, failed checks, and a delayed domain without treating a badge as deployment proof", async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ statuses: [{ context: "Vercel", state: "pending", target_url: deploymentPath }] }))
    .mockResolvedValueOnce(Response.json({ check_runs: [runs("check", "success")] }))
    .mockResolvedValueOnce(Response.json({ check_runs: [] }));
  const gate = await readReleaseChecks(expected, "synthetic-ci-token", fetcher);
  expect(gate.deployment).toEqual({ state: "pending", url: deploymentPath });
  expect(gate.checks).toEqual([
    { name: "check", state: "passed", url: checkPath },
    { name: "isolated-classroom", state: "waiting" },
  ]);
  expect(releaseStage(pending, gate)).toBe("RELEASE_WAITING_FOR_CHECKS");
  gate.checks[1] = { name: "isolated-classroom", state: "failed", url: checkPath, conclusion: "failure" };
  expect(releaseStage(pending, gate)).toBe("RELEASE_CHECK_FAILED");
  gate.checks[1] = { name: "isolated-classroom", state: "passed", url: checkPath };
  expect(releaseStage(pending, gate)).toBe("RELEASE_WAITING_FOR_VERCEL");
  gate.deployment.state = "unavailable";
  expect(releaseStage(pending, gate)).toBe("RELEASE_VERCEL_STATUS_UNAVAILABLE");
  gate.deployment.state = "success";
  expect(releaseStage(pending, gate)).toBe("RELEASE_WAITING_FOR_DOMAIN");
  gate.deployment.state = "failure";
  expect(releaseStage(pending, gate)).toBe("RELEASE_VERCEL_FAILED");
  expect(releaseStage({ code: "RELEASE_HEALTH_FAILED", deployed: expected }, gate)).toBe("RELEASE_HEALTH_FAILED");
  expect(releaseStage({ code: "RELEASE_VERIFIED", deployed: expected }, gate)).toBe("RELEASE_VERIFIED");
});

it("uses the latest GitHub Actions check for the exact commit and keeps unsafe links out of the summary", async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ statuses: [{ context: "Vercel", state: "failure", target_url: "https://example.org/" }] }))
    .mockResolvedValueOnce(Response.json({ check_runs: [
      runs("check", "failure", { id: 1 }),
      runs("check", "failure", { id: 5, head_sha: previous }),
      runs("check", "failure", { id: 6, app: { slug: "unrelated" } }),
      runs("check", "failure", { id: 7, name: "check (pull request)" }),
      runs("check", "success", { details_url: checkPath + "?check_suite_focus=true" }),
    ] }))
    .mockResolvedValueOnce(new Response("", { status: 403 }));
  const gate = await readReleaseChecks(expected, "synthetic-ci-token", fetcher);
  expect(gate.checks).toEqual([
    { name: "check", state: "passed", url: checkPath },
    { name: "isolated-classroom", state: "unavailable" },
  ]);
  expect(gate.deployment.url).toBe("https://vercel.com/gmlduqzhd123-labs-projects/reading/deployments");
  expect(releaseStage(pending, gate)).toBe("RELEASE_CHECK_STATUS_UNAVAILABLE");
  for (const [url, options] of fetcher.mock.calls) {
    expect(url).toMatch(new RegExp("^https://api.github.com/repos/gmlduqzhd123-lab/Ys-Reading-/commits/" + expected));
    expect(options).toMatchObject({ redirect: "error", headers: { Authorization: "Bearer synthetic-ci-token" } });
  }
});
