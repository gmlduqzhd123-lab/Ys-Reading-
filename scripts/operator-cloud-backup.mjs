import fs from "node:fs";
import path from "node:path";
import { openBackupAccess as nativeMcp } from "./lib/backup-machine.mjs";
import { randomUUID } from "node:crypto";
import {
  defaultVault,
  vaultKey,
  projectRef,
  encryptBackup,
} from "./lib/operator-vault.mjs";
import { cloudKey } from "./lib/cloud-key.mjs";
import { decryptCloud } from "../supabase/functions/_shared/cloud-crypto.mjs";
import { prepareBackup, verifyRestore } from "./lib/operator-restore.mjs";
import { registrationDecision } from "./lib/cloud-registration.mjs";
import { backupTransportError, readBackupDiagnostic } from "./lib/backup-diagnostics.mjs";
const directory = defaultVault();
let m;
let stage = "local_vault";
try {
  const key = vaultKey(directory, { create: false }),
    derived = cloudKey(key);
  stage = "scoped_connection";
  m = await nativeMcp();
  if (
    (await m.call("get_project_url", {}))?.url !==
    `https://${projectRef}.supabase.co`
  )
    throw Error("PROJECT_SCOPE_MISMATCH");
  if (process.argv.includes("setup")) {
    const config = await m.request("cloud-config");
    registrationDecision(config?.public_key, derived.publicKey);
    const saved = await m.request("cloud-register", {
      publicKey: derived.publicKey,
    });
    if (saved?.accepted !== true) throw Error("RECOVERY_KEY_CHANGED_RETRY");
    console.log(
      JSON.stringify({ ok: true, configured: true, privateKeyExported: false }),
    );
  } else {
    stage = "cloud_manifest";
    const latest = await m.request("cloud-latest");
    if (!latest) throw Error("CLOUD_BACKUP_MISSING");
    if (latest.verified_at && !process.argv.includes("--force")) {
      console.log(JSON.stringify({ ok: true, skipped: true }));
    } else {
      stage = "cloud_download";
      const job = await m.request("cloud-download", {
        source: latest.id,
        request: randomUUID(),
      });
      const response = await fetch(
        `https://${projectRef}.supabase.co/functions/v1/cloud-backup`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ job: job.id }),
          redirect: "error",
          signal: AbortSignal.timeout(120000),
        },
      ).catch(cause => { throw backupTransportError("CLOUD_DOWNLOAD_FAILED", { cause }); });
      if (!response.ok) throw backupTransportError("CLOUD_DOWNLOAD_FAILED", { response });
      const raw = await response.text();
      const { createHash } = await import("node:crypto");
      if (createHash("sha256").update(raw).digest("hex") !== latest.digest)
        throw Error("CLOUD_DIGEST_MISMATCH");
      const value = await decryptCloud(raw, derived.privateJwk),
        repo = path.resolve(import.meta.dirname, ".."),
        files = fs
          .readdirSync(path.join(repo, "supabase/migrations"))
          .filter((n) => n.endsWith(".sql"))
          .map((name) => ({
            name,
            sql: fs.readFileSync(
              path.join(repo, "supabase/migrations", name),
              "utf8",
            ),
          }));
      stage = "restore_verification";
      const backup = prepareBackup(value.snapshot, files),
        guard = await m.request("privacy");
      const proof = await verifyRestore(backup, {
        projectRef,
        checkpoint: guard,
      });
      if (!proof.verified) throw Error("CLOUD_RESTORE_FAILED");
      fs.writeFileSync(path.join(directory, latest.id + ".bfcloud"), raw, {
        mode: 0o600,
      });
      fs.writeFileSync(
        path.join(directory, latest.id + ".cloud.bfbak"),
        encryptBackup(backup, key),
        { mode: 0o600 },
      );
      fs.writeFileSync(
        path.join(directory, "cloud-status.json"),
        JSON.stringify({
          ...proof,
          job: latest.id,
          cipherDigest: latest.digest,
          sourceCreatedAt: value.snapshot.createdAt ?? null,
          checkedAt: new Date().toISOString(),
        }),
        { mode: 0o600 },
      );
      stage = "verification_receipt";
      await m.request("cloud-verified", {
        id: latest.id,
        digest: latest.digest,
        verified: true,
      });
      console.log(
        JSON.stringify({
          ok: true,
          verified: true,
          tables: proof.tables,
          rows: proof.rows,
          operationalCutoverVerified: false,
        }),
      );
    }
  }
} catch (e) {
  console.log(
    JSON.stringify({
      ok: false,
      code: /^[A-Z_]+$/.test(e.message)
        ? e.message
        : "CLOUD_VERIFICATION_FAILED",
      stage,
      diagnostic: readBackupDiagnostic(e?.diagnostic),
    }),
  );
  process.exitCode = 1;
} finally {
  m?.close();
}
