import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { appendFile } from "node:fs/promises";

const production = "https://reading-blush-zeta.vercel.app";
const repository = "gmlduqzhd123-lab/Ys-Reading-";
const vercelProject = "https://vercel.com/gmlduqzhd123-labs-projects/reading";
const commitId = /^[a-f0-9]{40}$/;
const requiredChecks = ["check", "isolated-classroom"];
const checkFailures = new Set(["action_required", "cancelled", "failure", "neutral", "skipped", "stale", "startup_failure", "timed_out"]);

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

export async function readReleaseChecks(expected, token, fetcher = fetch) {
  if (!commitId.test(expected ?? "")) throw Error("EXPECTED_COMMIT_INVALID");
  const read = async (path) => {
    try {
      const response = await fetcher(`https://api.github.com/repos/${repository}/commits/${expected}${path}`, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + token,
          "X-GitHub-Api-Version": "2022-11-28",
        },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  };
  const [status, ...runs] = await Promise.all([
    read("/status"),
    ...requiredChecks.map(name => read(`/check-runs?filter=all&check_name=${name}&per_page=20`)),
  ]);
  const checks = runs.map((result, index) => {
    const name = requiredChecks[index];
    if (!Array.isArray(result?.check_runs)) return { name, state: "unavailable" };
    const check = result.check_runs
      .filter(run => run?.app?.slug === "github-actions" && run.name === name && run.head_sha === expected)
      .sort((first, second) => Number(second.id) - Number(first.id))[0];
    if (!check) return { name, state: "waiting" };
    const link = typeof check.details_url === "string" && check.details_url.startsWith(`https://github.com/${repository}/actions/runs/`)
      ? check.details_url.split(/[?#]/)[0] : "";
    const url = /\/actions\/runs\/\d+(?:\/job\/\d+)?$/.test(link) ? link : undefined;
    if (check.status !== "completed") return { name, state: "waiting", url };
    const state = check.conclusion === "success" ? "passed" : checkFailures.has(check.conclusion) ? "failed" : "unavailable";
    return { name, state, url, conclusion: state === "failed" ? check.conclusion : undefined };
  });
  const vercel = Array.isArray(status?.statuses) ? status.statuses.find(row => row?.context === "Vercel") : null;
  const suffix = typeof vercel?.target_url === "string" && vercel.target_url.startsWith(vercelProject + "/")
    ? vercel.target_url.slice(vercelProject.length + 1) : "";
  const deployment = {
    state: ["pending", "success", "failure", "error"].includes(vercel?.state) ? vercel.state : "unavailable",
    url: /^[A-Za-z0-9_-]{12,80}$/.test(suffix) ? `${vercelProject}/${suffix}` : `${vercelProject}/deployments`,
  };
  return { checks, deployment };
}

export function releaseStage(result, gate) {
  if (result.code !== "RELEASE_PENDING" || !gate) return result.code;
  if (gate.checks.some(check => check.state === "failed")) return "RELEASE_CHECK_FAILED";
  if (gate.checks.some(check => check.state === "unavailable")) return "RELEASE_CHECK_STATUS_UNAVAILABLE";
  if (gate.checks.some(check => check.state === "waiting")) return "RELEASE_WAITING_FOR_CHECKS";
  if (["failure", "error"].includes(gate.deployment.state)) return "RELEASE_VERCEL_FAILED";
  if (gate.deployment.state === "pending") return "RELEASE_WAITING_FOR_VERCEL";
  if (gate.deployment.state !== "success") return "RELEASE_VERCEL_STATUS_UNAVAILABLE";
  return "RELEASE_WAITING_FOR_DOMAIN";
}

const stageLabels = {
  RELEASE_VERIFIED: "운영 주소의 커밋·DB·인증 정상",
  RELEASE_UNAVAILABLE: "운영 주소에 연결하지 못함",
  RELEASE_PENDING: "운영 주소에서 배포를 기다리는 중",
  RELEASE_HEALTH_FAILED: "새 배포의 DB 또는 인증 검사 실패",
  RELEASE_CHECK_FAILED: "필수 GitHub 검사 실패",
  RELEASE_CHECK_STATUS_UNAVAILABLE: "필수 GitHub 검사 상태 조회 실패",
  RELEASE_WAITING_FOR_CHECKS: "필수 GitHub 검사 대기",
  RELEASE_VERCEL_FAILED: "Vercel 배포 상태 실패",
  RELEASE_WAITING_FOR_VERCEL: "필수 검사 완료 · Vercel 배포 대기",
  RELEASE_VERCEL_STATUS_UNAVAILABLE: "필수 검사 완료 · Vercel 상태 조회 실패",
  RELEASE_WAITING_FOR_DOMAIN: "Vercel 배포 성공 · 운영 주소 전환 대기",
};

async function writeReleaseSummary(expected, stage, gate) {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  const checks = (gate?.checks ?? []).map(check => {
    const label = check.url ? `[${check.name}](${check.url})` : check.name;
    const status = { unavailable: "조회 실패", waiting: "대기", passed: "통과", failed: "실패" }[check.state];
    return `- ${label} · ${status}${check.conclusion ? " (" + check.conclusion + ")" : ""}`;
  });
  const deployment = gate?.deployment ?? { state: "unavailable", url: vercelProject + "/deployments" };
  const deploymentStatus = { pending: "진행 중", success: "성공", failure: "실패", error: "오류", unavailable: "조회 실패" }[deployment.state];
  const markdown = [
    "## 책숲 운영 배포 확인",
    "",
    `${stageLabels[stage]} · \`${expected.slice(0, 7)}\``,
    "",
    ...checks,
    `- [Vercel 배포](${deployment.url}) · ${deploymentStatus}`,
    "",
  ].join("\n");
  await appendFile(process.env.GITHUB_STEP_SUMMARY, markdown, "utf8");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const expected = process.env.GITHUB_SHA ?? process.argv[2];
  if (!commitId.test(expected ?? "")) {
    console.error("EXPECTED_COMMIT_INVALID");
    process.exitCode = 1;
  } else {
    const token = process.env.GITHUB_ACTIONS === "true" && process.env.GITHUB_REPOSITORY === repository
      ? process.env.RELEASE_GITHUB_TOKEN : undefined;
    // CI checks may run for 30 minutes, plus runner startup and Vercel promotion.
    const deadline = Date.now() + (token ? 38 : 15) * 60_000;
    let last = "";
    let gate;
    let checkedAt = 0;
    for (;;) {
      const result = await checkDeployedRelease(expected);
      if (token && (result.code === "RELEASE_VERIFIED" || Date.now() - checkedAt >= 30000)) {
        gate = await readReleaseChecks(expected, token);
        checkedAt = Date.now();
      }
      const stage = releaseStage(result, gate);
      const line = JSON.stringify({ ...result, ...(token ? { stage, ...gate } : {}), expected });
      if (line !== last) console.log(line);
      last = line;
      const verified = stage === "RELEASE_VERIFIED";
      const timedOut = Date.now() >= deadline;
      if (verified || stage === "RELEASE_CHECK_FAILED" || timedOut) {
        if (!verified) {
          console.error(timedOut ? "PRODUCTION_VERIFICATION_TIMED_OUT" : stage);
          process.exitCode = 1;
        }
        if (token) await writeReleaseSummary(expected, stage, gate);
        break;
      }
      await wait(15_000);
    }
  }
}
