const types = new Set(["dns", "tls", "timeout", "network", "http"]);
const backupStages = new Set([
  "local_vault", "scoped_connection", "snapshot", "privacy_checkpoint",
  "archive_write", "restore_verification", "verification_receipt", "cloud_manifest", "cloud_download",
]);

export const readBackupStage = (value) => backupStages.has(value) ? value : null;

// Keep diagnostics suitable for local status files. Never retain exception
// messages, URL, headers, payload or response text from the transport.
export function readBackupDiagnostic(value) {
  if (!types.has(value?.kind)) return null;
  if (value.kind !== "http") return { kind: value.kind };
  return Number.isInteger(value.status) && value.status >= 100 && value.status <= 599
    ? { kind: "http", status: value.status }
    : null;
}

export function backupTransportError(message, { response, cause } = {}) {
  const diagnostic = readBackupDiagnostic({ kind: "http", status: response?.status }) ??
    { kind: networkKind(cause) };
  return Object.assign(Error(message), { diagnostic });
}

function networkKind(cause) {
  const code = String(cause?.cause?.code ?? cause?.code ?? "");
  if (/^E(?:NOTFOUND|AI_AGAIN|NODATA)$/.test(code)) return "dns";
  if (/^ERR_(?:TLS|SSL)_/.test(code) ||
    ["CERT_HAS_EXPIRED", "CERT_UNTRUSTED", "DEPTH_ZERO_SELF_SIGNED_CERT",
      "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE"].includes(code)) return "tls";
  if (["TimeoutError", "AbortError"].includes(cause?.name) ||
    /^(?:ETIMEDOUT|UND_ERR_.*_TIMEOUT)$/.test(code)) return "timeout";
  return "network";
}
