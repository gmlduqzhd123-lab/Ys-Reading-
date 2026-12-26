import { afterEach, expect, it, vi } from "vitest";
import { defaultApiKey } from "../supabase/functions/_shared/api-keys.mjs";

const publishable = "sb_publishable_" + "public_fixture";
const secret = "sb_secret_" + "server_fixture";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("selects the appropriate named key independently of JSON order", () => {
  const keys = JSON.stringify({ other: "other", default: publishable });
  expect(defaultApiKey(keys, "publishable")).toBe(publishable);
  expect(defaultApiKey(keys, "secret")).toBeNull();
  const admin = JSON.stringify({ default: secret });
  expect(defaultApiKey(admin, "secret")).toBe(secret);
  expect(defaultApiKey(admin, "publishable")).toBeNull();
});

it("rejects malformed, missing, legacy and unnamed keys without exposing input", () => {
  for (const value of [undefined, "", "null", "{", secret, "{}", "[]",
    JSON.stringify({ other: secret }), JSON.stringify({ default: 1 }),
    JSON.stringify({ default: "eyJ.old.fixture" }), JSON.stringify({ default: "sb_secret_" })]) {
    expect(defaultApiKey(value, "secret")).toBeNull();
    expect(defaultApiKey(value, "publishable")).toBeNull();
  }
});

async function backup(keyMap: string, rpc: typeof fetch) {
  let handle!: (request: Request) => Promise<Response>;
  const env: Record<string, string> = {
    SUPABASE_URL: "https://project.invalid",
    SUPABASE_SECRET_KEYS: keyMap,
  };
  vi.stubGlobal("fetch", rpc);
  vi.stubGlobal("Deno", {
    env: { get: (key: string) => env[key] },
    serve: (fn: typeof handle) => { handle = fn; },
  });
  await import("../supabase/functions/cloud-backup");
  return handle(new Request("https://project.invalid/functions/v1/cloud-backup", {
    method: "POST", body: JSON.stringify({ job: crypto.randomUUID() }),
  }));
}

it("checks a backup claim using the secret key and never discloses the key", async () => {
  const rpc = vi.fn<typeof fetch>(async () =>
    Response.json({ message: "BF_CLOUD_JOB_INVALID" }, { status: 400 }));
  const reply = await backup(JSON.stringify({ default: secret }), rpc);
  expect(rpc).toHaveBeenCalledOnce();
  const [url, options] = rpc.mock.calls[0];
  const request = new Request(url, options);
  expect(request.url).toBe("https://project.invalid/rest/v1/rpc/claim_cloud_backup_job");
  expect(request.headers.get("apikey")).toBe(secret);
  expect(reply.status).toBe(403);
  expect(await reply.json()).toEqual({ code: "JOB_UNAVAILABLE" });
});

it("refuses to start backup operations with a public or broken secret", async () => {
  const rpc = vi.fn<typeof fetch>();
  const reply = await backup(JSON.stringify({ default: publishable }), rpc);
  expect(rpc).not.toHaveBeenCalled();
  expect(reply.status).toBe(503);
  expect(await reply.json()).toEqual({ code: "CLOUD_CONFIGURATION_ERROR" });
});

it("distinguishes a rejected API key from an invalid job without returning upstream data", async () => {
  const reply = await backup(JSON.stringify({ default: secret }), async () =>
    Response.json({ message: "rejected " + secret }, { status: 401 }));
  expect(reply.status).toBe(503);
  expect(await reply.json()).toEqual({ code: "CLOUD_CONFIGURATION_ERROR" });
});
