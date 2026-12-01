import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { notifyRecoveryDrill } from "../scripts/notify-recovery-drill.mjs";

const marker = "<!-- bookforest-recovery-drill-v1 -->";
const owned = { number: 31, state: "open", user: { type: "Bot" }, body: marker };
const run = (id: number) => "https://github.com/gmlduqzhd123-lab/Ys-Reading-/actions/runs/" + id;

it("connects recovery notification to the portable restore step outcome", () => {
  const workflow = readFileSync(".github/workflows/browser-journey.yml", "utf8");
  expect(workflow).toMatch(/name: Verify portable backup and independent Auth restore\r?\n\s+id: portable_restore/);
  expect(workflow).toContain("portable-restore: ${{ steps.portable_restore.outcome }}");
  expect(workflow).toContain("DRILL_RESULT: ${{ needs.isolated-classroom.outputs.portable-restore }}");
});

it("treats issue #31's setup failure as unverified and leaves issues untouched", async () => {
  const api = vi.fn();
  for (const outcome of ["skipped", "cancelled", ""]) {
    expect(await notifyRecoveryDrill(outcome, run(46741336216), api)).toEqual({ drill: "unverified" });
  }
  expect(api).not.toHaveBeenCalled();
});

it("does not open a recovery issue for #32's mobile failure with a successful restore", async () => {
  const api = vi.fn().mockResolvedValue([]);
  expect(await notifyRecoveryDrill("success", run(46742922242), api)).toEqual({
    drill: "processed", created: false, recovered: 0,
  });
  expect(api).toHaveBeenCalledTimes(1);
});

it("opens only one actual recovery failure and closes it only after a successful restore", async () => {
  const api = vi.fn().mockResolvedValue([]);
  expect(await notifyRecoveryDrill("failure", run(1), api)).toMatchObject({ created: true, recovered: 0 });
  expect(api).toHaveBeenLastCalledWith("/issues", "POST", expect.objectContaining({
    body: expect.stringContaining(marker),
  }));
  api.mockClear().mockResolvedValue([owned]);
  expect(await notifyRecoveryDrill("failure", run(2), api)).toMatchObject({ created: false, recovered: 0 });
  expect(api).toHaveBeenCalledTimes(1);
  api.mockClear();
  expect(await notifyRecoveryDrill("success", run(3), api)).toMatchObject({ created: false, recovered: 1 });
  expect(api).toHaveBeenLastCalledWith("/issues/31", "PATCH", { state: "closed", state_reason: "completed" });
});
