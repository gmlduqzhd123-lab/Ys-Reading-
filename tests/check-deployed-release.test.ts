import { expect, it, vi } from "vitest";
import { checkDeployedRelease } from "../scripts/check-deployed-release.mjs";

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
